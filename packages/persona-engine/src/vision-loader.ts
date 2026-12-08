import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import type { MessageContentPart } from "@ai-qa/model-gateway";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};

export interface LoadVisionPartsOptions {
  artifactsDir?: string | undefined;
  maxImages?: number | undefined;
  maxBytesPerImage?: number | undefined;
}

/**
 * Safely reads screenshot artifacts from disk into base64 image parts for multimodal LLMs.
 * Rejects path traversal outside artifactsDir and caps image count & byte size.
 */
export function loadEvidenceImageParts(
  screenshotPaths: string[],
  options: LoadVisionPartsOptions = {}
): {
  parts: MessageContentPart[];
  attachedFiles: string[];
} {
  if (!options.artifactsDir || screenshotPaths.length === 0) {
    return { parts: [], attachedFiles: [] };
  }

  const rootAbs = resolve(options.artifactsDir);
  const maxImages = options.maxImages ?? 3;
  const maxBytes = options.maxBytesPerImage ?? 3 * 1024 * 1024;
  const parts: MessageContentPart[] = [];
  const attachedFiles: string[] = [];

  // Prefer the most recent screenshots when there are more than maxImages
  const uniquePaths = Array.from(new Set(screenshotPaths)).slice(-maxImages);

  for (const rel of uniquePaths) {
    const cleanRel = rel.replace(/\\/g, "/").trim();
    if (!cleanRel || cleanRel.includes("..")) continue;

    const absPath = resolve(rootAbs, cleanRel);
    if (!absPath.startsWith(rootAbs + sep) && absPath !== rootAbs) continue;
    if (!existsSync(absPath)) continue;

    try {
      const st = statSync(absPath);
      if (!st.isFile() || st.size === 0 || st.size > maxBytes) continue;

      const mimeType = MIME_BY_EXT[extname(absPath).toLowerCase()] ?? "image/png";
      const data = readFileSync(absPath).toString("base64");
      parts.push({
        type: "image_base64",
        mimeType,
        data
      });
      attachedFiles.push(cleanRel);
    } catch {
      // Ignore unreadable screenshot without failing the run
    }
  }

  return { parts, attachedFiles };
}

/**
 * Safely parses JSON returned by LLMs, stripping optional ```json markdown fences.
 */
export function parseModelJsonSafe(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned) as unknown;
}
