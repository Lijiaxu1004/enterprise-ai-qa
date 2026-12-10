export type CliCommandName = "run" | "fix" | "report" | "init" | "doctor" | "list" | "help";

export interface ParsedCliArgs {
  command: CliCommandName;
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

const MULTI_VALUE_FLAGS = new Set(["focus", "allow-host", "allow-path", "forbid-path", "verify"]);
const BOOLEAN_FLAGS = new Set([
  "help",
  "h",
  "version",
  "v",
  "open",
  "no-open",
  "mock",
  "json",
  "force",
  "ping",
  "vision",
  "no-vision",
  "include-p2",
  "reverify",
  "allow-dirty",
  "legacy-single-shot"
]);

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const val = body.slice(eqIdx + 1);
        appendFlag(flags, key, val);
      } else if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          appendFlag(flags, body, next);
          i += 1;
        } else {
          flags[body] = true;
        }
      }
    } else if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          appendFlag(flags, key, next);
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  if (flags["help"] || flags["h"] || positionals.length === 0) {
    return { command: "help", positionals, flags };
  }

  const first = positionals[0]!;
  const rest = positionals.slice(1);
  if (
    first === "run" ||
    first === "fix" ||
    first === "report" ||
    first === "init" ||
    first === "doctor" ||
    first === "list" ||
    first === "help"
  ) {
    return { command: first, positionals: rest, flags };
  }

  // Convenience shorthand: `ai-qa https://example.com` -> `ai-qa run https://example.com`
  if (/^https?:\/\//i.test(first)) {
    return { command: "run", positionals: [first, ...rest], flags };
  }

  return { command: "help", positionals, flags };
}

function appendFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string,
  value: string
): void {
  if (MULTI_VALUE_FLAGS.has(key)) {
    const prev = flags[key];
    if (Array.isArray(prev)) {
      prev.push(value);
    } else if (typeof prev === "string") {
      flags[key] = [prev, value];
    } else {
      flags[key] = [value];
    }
    return;
  }
  flags[key] = value;
}

export function getStringFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string
): string | undefined {
  const v = flags[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v[0];
  return undefined;
}

export function getMultiFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string
): string[] {
  const v = flags[key];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [v];
  return [];
}

export function getBoolFlag(
  flags: Record<string, string | boolean | string[]>,
  key: string
): boolean {
  return flags[key] === true;
}

export function renderHelpText(): string {
  return [
    "Enterprise AI QA CLI (v2.2.0)",
    "Autonomous Persona Blind Testing · S1–S7 Denoise · L2/L3 Local Self-Healing · 4-View Report",
    "",
    "Usage:",
    "  ai-qa <command> [options]",
    "",
    "Commands:",
    "  run <url>       Run L1 autonomous QA against any live PC Web or Mobile H5 URL",
    "  fix <repo-dir>  Run L2 diagnosis or L3 isolated-branch auto-fix from an L1 run bundle",
    "  report [runId]  Open the 4-view read-only report viewer (defaults to latest run)",
    "  list            List saved QA runs in the artifacts directory",
    "  init [dir]      Generate ai-qa.yaml and .ai-qa/guardrails.md in a project",
    "  doctor          Check Node, local Chrome/Playwright, and configured LLM API keys",
    "",
    "Run Options:",
    "  --target <web|h5>         Target viewport/driver (default: web)",
    "  --personas <list>         Personas: pm,novice,mobile,malicious,security (default: pm,novice)",
    "  --focus <text>            Focus goal/feature to test (repeatable)",
    "  --user <username>         Optional login username for pre-login capture",
    "  --pass <password>         Optional login password (or use --pass-env <VAR>)",
    "  --pass-env <ENV_VAR>      Read login password from an environment variable",
    "  --max-steps <n>           Max exploration steps per persona (default: 8)",
    "  --budget <usd>            Hard USD budget limit via HTTP 402 breaker (default: 2.0)",
    "  --allow-host <hostname>   Extra allowed egress hostname (repeatable)",
    "  --artifacts <dir>         Artifacts output directory (default: ./artifacts)",
    "  --vision / --no-vision    Attach real PNG screenshots to Critic & Judge (auto when vision model configured)",
    "  --open                    Auto-launch report-web in browser when run finishes",
    "  --port <n>                Port for report-web (default: 8080)",
    "  --mock                    Use offline mock LLM routing (CI / smoke tests)",
    "  --json                    Emit machine-readable JSON summary to stdout",
    "",
    "Fix Options (L2 / L3):",
    "  --run <runId>             Source L1 run ID (defaults to latest run in --artifacts)",
    "  --mode <L2|L3>            L2 = read-only root-cause diagnosis; L3 = isolated-branch fix (default: L3)",
    "  --branch <name>           Target local git branch for L3 fixes (default: ai-qa/fix-<runId>)",
    "  --max-tickets <n>         Max defects to process per round (default: 3)",
    "  --max-attempts <n>        Max fix attempts per ticket (default: 3)",
    "  --include-p2              Include P2 tickets in addition to P0/P1",
    "  --allow-path <glob>       Extra writable path glob (repeatable; overrides default if no ai-qa.yaml)",
    "  --forbid-path <glob>      Extra forbidden path glob (repeatable)",
    "  --verify <cmd>            Whitelisted verify command (repeatable; overrides/supplements ai-qa.yaml)",
    "  --allow-dirty             Allow L3 execution even if git working tree has uncommitted changes",
    "  --reverify                Re-run L1 verification against --reverify-url after L3 commits",
    "  --reverify-url <url>      Target URL for post-fix re-verification (defaults to run_state target URL)",
    "",
    "Examples:",
    "  ai-qa doctor --ping",
    "  ai-qa run http://localhost:3000 --focus \"checkout flow\" --open",
    "  ai-qa fix ./my-app --run run_123 --mode L2",
    "  ai-qa fix ./my-app --run run_123 --open",
    "  ai-qa report"
  ].join("\n");
}
