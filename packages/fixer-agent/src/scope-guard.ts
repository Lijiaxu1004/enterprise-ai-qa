export interface ChangedFileEntry {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
}

export interface ScopeGuardInput {
  allowedPaths: string[];
  forbiddenPaths: string[];
  diffText: string;
  changedFiles: ChangedFileEntry[];
  maxChangedLines?: number | undefined;
  allowDependencyChanges?: boolean | undefined;
}

export interface ScopeGuardReport {
  passed: boolean;
  violations: string[];
  modifiedExistingTests: string[];
  totalChangedLines: number;
}

const PLATFORM_PROTECTED_PATTERNS = [
  ".github/**",
  "ai-qa.yaml",
  ".ai-qa/**",
  "docker-compose*.yml",
  "docker-compose*.yaml",
  "**/docker-compose.qa.yml",
  ".gitlab-ci.yml",
  "Jenkinsfile"
];

const LOCK_AND_DEPENDENCY_FILES = [
  "package-lock.json",
  "**/package-lock.json",
  "pnpm-lock.yaml",
  "**/pnpm-lock.yaml",
  "yarn.lock",
  "**/yarn.lock",
  "requirements.txt",
  "**/requirements.txt",
  "go.sum",
  "**/go.sum",
  "Cargo.lock",
  "**/Cargo.lock"
];

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "GitHub PAT", regex: /\b(ghp_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: "OpenAI / Anthropic API Key", regex: /\b(sk-proj-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,})\b/ },
  { label: "Google API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Private Key Block", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];

const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|(?:\.(?:test|spec)\.[a-z0-9]+)$/i;
const ASSERTION_OR_TEST_RE = /\b(expect|assert|it|test)\s*\(/g;

export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, "/");
  let regexStr = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === "*" && normalized[i + 1] === "*") {
      if (normalized[i + 2] === "/") {
        regexStr += "(?:.*/)?";
        i += 2;
      } else {
        regexStr += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      regexStr += "[^/]*";
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr, "i");
}

export function matchesAnyGlob(filePath: string, patterns: string[]): boolean {
  const norm = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  return patterns.some((p) => globToRegExp(p).test(norm));
}

function isTestFilePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  return TEST_FILE_RE.test(norm);
}

interface ParsedFileDiff {
  path: string;
  addedLines: string[];
  removedLines: string[];
}

function splitDiffByFile(diffText: string): ParsedFileDiff[] {
  const sections = diffText.split(/^diff --git /m).filter((s) => s.trim().length > 0);
  const results: ParsedFileDiff[] = [];

  for (const sec of sections) {
    const lines = sec.split(/\r?\n/);
    const header = lines[0] ?? "";
    const bMatch = header.match(/\sb\/(.+)$/);
    const filePath = (bMatch?.[1] ?? "").trim();
    if (!filePath) continue;

    const addedLines: string[] = [];
    const removedLines: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith("+++") || line.startsWith("---")) continue;
      if (line.startsWith("+")) {
        addedLines.push(line.slice(1));
      } else if (line.startsWith("-")) {
        removedLines.push(line.slice(1));
      }
    }

    results.push({ path: filePath, addedLines, removedLines });
  }

  return results;
}

function countAssertionOccurrences(lines: string[]): number {
  let count = 0;
  for (const line of lines) {
    const matches = line.match(ASSERTION_OR_TEST_RE);
    if (matches) count += matches.length;
  }
  return count;
}

/**
 * 子规格 04 第 4.3 节：6 条规则级越界门禁检查，任一命中直接触发 scope_violation 熔断。
 * 修改已有测试且未删断言不熔断，记录到 modifiedExistingTests 供 Draft PR 醒目标注。
 */
export function evaluateGitDiffScope(input: ScopeGuardInput): ScopeGuardReport {
  const violations: string[] = [];
  const modifiedExistingTests: string[] = [];
  const maxChangedLines = input.maxChangedLines ?? 400;
  const allowDepChanges = input.allowDependencyChanges ?? false;

  const fileDiffs = splitDiffByFile(input.diffText);
  const diffByPath = new Map(fileDiffs.map((d) => [d.path.replace(/\\/g, "/"), d]));

  let totalChangedLines = 0;
  for (const d of fileDiffs) {
    totalChangedLines += d.addedLines.length + d.removedLines.length;
  }

  // Rule 5: Max diff lines per round
  if (totalChangedLines > maxChangedLines) {
    violations.push(
      `Total diff lines (${totalChangedLines}) exceeded single-round limit (${maxChangedLines})`
    );
  }

  for (const entry of input.changedFiles) {
    const normPath = entry.path.replace(/\\/g, "/").replace(/^\.\//, "");

    // Rule 2: Platform protected files
    if (matchesAnyGlob(normPath, PLATFORM_PROTECTED_PATTERNS)) {
      violations.push(`Modified platform-protected file: "${normPath}"`);
    }

    // Rule 1: Forbidden paths & allowed paths
    if (matchesAnyGlob(normPath, input.forbiddenPaths)) {
      violations.push(`Modified file in forbidden_paths: "${normPath}"`);
    }
    if (
      input.allowedPaths.length > 0 &&
      !matchesAnyGlob(normPath, input.allowedPaths)
    ) {
      violations.push(`Modified file outside allowed_paths: "${normPath}"`);
    }

    // Rule 3: Lockfiles & dependency manifests
    if (!allowDepChanges) {
      if (matchesAnyGlob(normPath, LOCK_AND_DEPENDENCY_FILES)) {
        violations.push(`Modified dependency lockfile/manifest: "${normPath}"`);
      } else if (normPath === "package.json" || normPath.endsWith("/package.json")) {
        const fd = diffByPath.get(normPath);
        const touchedDeps = fd
          ? [...fd.addedLines, ...fd.removedLines].some((l) =>
              /"(dependencies|devDependencies|peerDependencies|optionalDependencies)"/i.test(l) ||
              /^\s*"[@a-z0-9/_-]+":\s*"[\^~>=<\d]/i.test(l)
            )
          : true;
        if (touchedDeps) {
          violations.push(`Modified dependencies section in "${normPath}"`);
        }
      }
    }

    // Rule 4: Anti-cheating test protection (deleted test or net-removed assertions -> violation; valid edit -> annotate)
    if (isTestFilePath(normPath)) {
      if (entry.status === "deleted") {
        violations.push(`Deleted existing test file: "${normPath}"`);
      } else if (entry.status === "modified") {
        const fd = diffByPath.get(normPath);
        if (fd) {
          const removedAsserts = countAssertionOccurrences(fd.removedLines);
          const addedAsserts = countAssertionOccurrences(fd.addedLines);
          if (removedAsserts > addedAsserts) {
            violations.push(
              `Removed test assertions in "${normPath}" (removed=${removedAsserts}, added=${addedAsserts})`
            );
          } else {
            modifiedExistingTests.push(normPath);
          }
        } else {
          modifiedExistingTests.push(normPath);
        }
      }
    }

    // Rule 6: Secret / token scanning on added lines
    const fd = diffByPath.get(normPath);
    if (fd) {
      for (const line of fd.addedLines) {
        for (const pat of SECRET_PATTERNS) {
          if (pat.regex.test(line)) {
            violations.push(`Detected potential secret (${pat.label}) added in "${normPath}"`);
          }
        }
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations: Array.from(new Set(violations)),
    modifiedExistingTests: Array.from(new Set(modifiedExistingTests)),
    totalChangedLines
  };
}
