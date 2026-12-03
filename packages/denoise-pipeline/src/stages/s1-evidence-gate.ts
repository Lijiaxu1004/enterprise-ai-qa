import { checkSeverityEvidenceRequirements } from "@ai-qa/contracts";
import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  severityRank
} from "../types.js";

const SPECULATIVE_OR_CODE_PATTERNS: RegExp[] = [
  /(可能是因为|应该是因为|大概是因为|猜测是|怀疑代码)/,
  /(后端代码|前端代码|源码里|SQL\s*语句|空指针|未加\s*mutex|代码逻辑错误|数据库索引)/i
];

function stripViolatingSentences(text: string): { cleaned: string; strippedCount: number } {
  const parts = text
    .split(/(?<=[。；;！!\n])/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) return { cleaned: text.trim(), strippedCount: 0 };

  let strippedCount = 0;
  const kept: string[] = [];
  for (const sentence of parts) {
    if (SPECULATIVE_OR_CODE_PATTERNS.some((p) => p.test(sentence))) {
      strippedCount += 1;
    } else {
      kept.push(sentence);
    }
  }
  return { cleaned: kept.join(" ").trim(), strippedCount };
}

/**
 * S1 证据门（纯规则）：
 * 1. 校验引用证据文件真实存在（若提供产物白名单）；
 * 2. 清洗 Critic 违规的源码推测或臆测句，清洗后 actual 为空直接拒绝；
 * 3. 强校验各等级必需证据，不足自动降级，降到 P3 仍不足则拒绝。
 */
export function runStage1EvidenceGate(
  candidates: DenoiseCandidate[],
  existingArtifactFiles?: ReadonlySet<string>
): { candidates: DenoiseCandidate[]; audit: DenoiseAuditEvent[] } {
  const audit: DenoiseAuditEvent[] = [];

  for (const c of candidates) {
    if (c.rejected) continue;
    const obs = c.observation;

    // 1. Check fabricated artifact references
    if (existingArtifactFiles) {
      const referencedFiles = [
        ...obs.evidence.screenshots,
        ...(obs.evidence.video_clip ? [obs.evidence.video_clip.file] : [])
      ];
      const missingRef = referencedFiles.find((f) => !existingArtifactFiles.has(f));
      if (missingRef) {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Fabricated or missing artifact file reference: ${missingRef}`;
        audit.push({
          stage: "S1",
          observationId: obs.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
        continue;
      }
    }

    // 2. Strip speculative / source-code guessing sentences
    const actualClean = stripViolatingSentences(obs.actual);
    const expectedClean = stripViolatingSentences(obs.expected);
    if (actualClean.strippedCount > 0 || expectedClean.strippedCount > 0) {
      obs.actual = actualClean.cleaned;
      if (expectedClean.cleaned.length > 0) {
        obs.expected = expectedClean.cleaned;
      }
      if (obs.actual.length === 0) {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = "Actual description contained only speculative or code-guessing statements";
        audit.push({
          stage: "S1",
          observationId: obs.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
        continue;
      }
      audit.push({
        stage: "S1",
        observationId: obs.observation_id,
        action: "flagged",
        reason: `Stripped ${actualClean.strippedCount + expectedClean.strippedCount} speculative/code-guessing sentence(s)`
      });
    }

    // 3. Enforce objective severity evidence matrix
    const isApiTarget =
      c.objectiveMeta.isApiOnlyTarget ?? obs.target_id.includes("api");
    const evCheck = checkSeverityEvidenceRequirements(
      c.severity,
      obs.steps,
      obs.evidence,
      isApiTarget
    );

    if (!evCheck.valid) {
      if (evCheck.maxAllowedSeverity === "reject") {
        c.rejected = true;
        c.status = "rejected";
        c.rejectReason = `Missing minimum evidence (${evCheck.missing.join(", ")})`;
        audit.push({
          stage: "S1",
          observationId: obs.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      } else if (severityRank(evCheck.maxAllowedSeverity) > severityRank(c.severity)) {
        const prev = c.severity;
        c.severity = evCheck.maxAllowedSeverity;
        audit.push({
          stage: "S1",
          observationId: obs.observation_id,
          action: "downgraded",
          fromSeverity: prev,
          toSeverity: c.severity,
          reason: `Missing evidence for ${prev}: ${evCheck.missing.join(", ")}`
        });
      }
    } else {
      audit.push({
        stage: "S1",
        observationId: obs.observation_id,
        action: "kept",
        reason: "Evidence requirements satisfied"
      });
    }
  }

  return { candidates, audit };
}
