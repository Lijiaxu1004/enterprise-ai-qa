import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Loads KEY=VALUE entries from .env / deploy/.env into process.env without
 * overriding explicitly exported environment variables.
 */
export function loadLocalEnvFiles(cwd = process.cwd()): string[] {
  const candidates = [
    resolve(cwd, ".env"),
    resolve(cwd, "deploy/.env")
  ];
  const loaded: string[] = [];

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value && (process.env[key] === undefined || process.env[key] === "")) {
        process.env[key] = value;
      }
    }
    loaded.push(filePath);
  }

  return loaded;
}

export function maskSecret(val: string | undefined): string {
  if (!val) return "(not set)";
  if (val.length <= 8) return "****";
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}
