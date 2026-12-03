import type { RunMode } from "@ai-qa/contracts";

export type ParsedSlashCommand =
  | {
      kind: "run";
      mode?: RunMode | undefined;
      personas?: string[] | undefined;
    }
  | {
      kind: "resume";
      hint?: string | undefined;
    }
  | {
      kind: "ignore";
      findingId: string;
      reason: string;
    }
  | {
      kind: "stop";
    };

const PERSONA_ALIAS_MAP: Record<string, string> = {
  impatient: "impatient-mobile-user",
  novice: "novice-user",
  pm: "picky-pm",
  malicious: "malicious-input-user",
  privilege: "privilege-prober"
};

export function expandPersonaAlias(name: string): string {
  const key = name.trim().toLowerCase();
  return PERSONA_ALIAS_MAP[key] ?? key;
}

function extractFlagValue(rawArgs: string, flagName: string): string | undefined {
  const quotedRe = new RegExp(`--${flagName}=(?:"([^"]*)"|'([^']*)')`, "i");
  const qm = rawArgs.match(quotedRe);
  if (qm) {
    return (qm[1] ?? qm[2] ?? "").trim();
  }
  const plainRe = new RegExp(`--${flagName}=([^\\s]+)`, "i");
  const pm = rawArgs.match(plainRe);
  if (pm && pm[1]) {
    return pm[1].trim();
  }
  return undefined;
}

/**
 * 解析 PR / Issue 评论中的 /ai-qa Slash 指令。
 * 非指令评论返回 null。
 */
export function parseAiQaSlashCommand(commentBody: string): ParsedSlashCommand | null {
  const lines = commentBody
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const cmdLine = lines.find((l) => /^\/ai-qa\b/i.test(l));
  if (!cmdLine) return null;

  const rest = cmdLine.replace(/^\/ai-qa\s*/i, "").trim();
  const [sub = "", ...argParts] = rest.split(/\s+/);
  const subLower = sub.toLowerCase();
  const argsText = argParts.join(" ");

  if (subLower === "run") {
    const modeRaw = extractFlagValue(argsText, "mode")?.toUpperCase();
    const mode: RunMode | undefined =
      modeRaw === "L1" || modeRaw === "L2" || modeRaw === "L3" ? modeRaw : undefined;
    const personasRaw = extractFlagValue(argsText, "personas");
    const personas = personasRaw
      ? personasRaw
          .split(",")
          .map((p) => expandPersonaAlias(p))
          .filter(Boolean)
      : undefined;

    return {
      kind: "run",
      ...(mode ? { mode } : {}),
      ...(personas && personas.length > 0 ? { personas } : {})
    };
  }

  if (subLower === "resume") {
    const hint = extractFlagValue(argsText, "hint");
    return {
      kind: "resume",
      ...(hint ? { hint } : {})
    };
  }

  if (subLower === "ignore") {
    const bugMatch = argsText.match(/#?(BUG-\d+)/i);
    if (!bugMatch || !bugMatch[1]) return null;
    const findingId = bugMatch[1].toUpperCase();
    const reason = extractFlagValue(argsText, "reason") ?? "人工确认忽略";
    return { kind: "ignore", findingId, reason };
  }

  if (subLower === "stop") {
    return { kind: "stop" };
  }

  return null;
}
