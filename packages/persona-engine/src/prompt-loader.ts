import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type PromptKey =
  | "spec_extractor"
  | "persona_fast_think"
  | "critic_slow_think"
  | "independent_judge"
  | "fixer_agent";

interface PromptManifestEntry {
  version: string;
  file: string;
}

type PromptManifest = Record<PromptKey, PromptManifestEntry>;

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultPromptsDir = resolve(currentDir, "../../../prompts");

export class PromptLibrary {
  private readonly promptsDir: string;
  private readonly manifest: PromptManifest;
  private readonly templates = new Map<PromptKey, { text: string; sha8: string; version: string }>();

  constructor(promptsDir = defaultPromptsDir) {
    this.promptsDir = promptsDir;
    this.manifest = JSON.parse(
      readFileSync(resolve(promptsDir, "manifest.json"), "utf8")
    ) as PromptManifest;

    for (const [key, entry] of Object.entries(this.manifest) as Array<
      [PromptKey, PromptManifestEntry]
    >) {
      const text = readFileSync(resolve(this.promptsDir, entry.file), "utf8");
      const sha8 = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
      this.templates.set(key, { text, sha8, version: entry.version });
    }
  }

  getTemplate(key: PromptKey): string {
    const item = this.templates.get(key);
    if (!item) throw new Error(`Prompt template "${key}" not found`);
    return item.text;
  }

  render(key: PromptKey, variables: Record<string, string>): string {
    let out = this.getTemplate(key);
    for (const [k, v] of Object.entries(variables)) {
      out = out.split(`{{${k}}}`).join(v);
    }
    return out;
  }

  getVersionFingerprints(): Record<string, string> {
    const versions: Record<string, string> = {};
    for (const [key, entry] of this.templates.entries()) {
      versions[key] = `${entry.version}#${entry.sha8}`;
    }
    return versions;
  }
}
