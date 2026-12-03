import {
  type DenoiseAuditEvent,
  type DenoiseCandidate,
  type ReproducerExecutorFn
} from "../types.js";

function stepsContainWriteAction(candidate: DenoiseCandidate): boolean {
  const obs = candidate.observation;
  if (obs.location.api && /^(POST|PUT|PATCH|DELETE)\s/i.test(obs.location.api)) {
    return true;
  }
  return obs.steps.some(
    (s) =>
      (s.action === "api_call" && /^(POST|PUT|PATCH|DELETE)\s/i.test(s.target)) ||
      ((s.action === "click" || s.action === "tap") &&
        /(提交|下单|删除|支付|审批|驳回|打款|保存|确认)/i.test(s.target))
  );
}

/**
 * S5 确定性复现（执行真实 Driver.replay）：
 * - P0 必须 2/2 稳定复现；1/2 降级为 P1 flaky；0/2 拒绝；
 * - P1 必须 >= 1/2 复现（1/2 标 flaky）；0/2 拒绝；
 * - 遇到 driver_error 最多重试 2 次，仍失败标 unverified（进报告但不进自动修复）。
 */
export async function runStage5DeterministicReproducer(
  candidates: DenoiseCandidate[],
  reproducer?: ReproducerExecutorFn
): Promise<{ candidates: DenoiseCandidate[]; audit: DenoiseAuditEvent[] }> {
  const audit: DenoiseAuditEvent[] = [];

  for (const c of candidates) {
    if (c.rejected) continue;
    if (c.severity !== "P0" && c.severity !== "P1") {
      c.reproduction = { attempts: 0, succeeded: 0, verdict: "not_required" };
      c.status = "confirmed";
      continue;
    }

    if (!reproducer) {
      c.reproduction = { attempts: 0, succeeded: 0, verdict: "not_required" };
      c.status = "unverified";
      c.flags.push("no_reproducer_attached");
      audit.push({
        stage: "S5",
        observationId: c.observation.observation_id,
        action: "flagged",
        reason: "No reproducer executor attached; marked unverified"
      });
      continue;
    }

    const requiresStateReset = stepsContainWriteAction(c);
    let completedAttempts = 0;
    let succeededCount = 0;
    let driverRetriesUsed = 0;
    let abortedDueToDriverError = false;

    while (completedAttempts < 2) {
      const outcome = await reproducer({
        candidate: c,
        attemptIndex: completedAttempts,
        requiresStateReset
      });

      if (outcome.driverError) {
        driverRetriesUsed += 1;
        if (driverRetriesUsed > 2) {
          abortedDueToDriverError = true;
          break;
        }
        continue;
      }

      completedAttempts += 1;
      if (outcome.reproduced) {
        succeededCount += 1;
      }
    }

    if (abortedDueToDriverError) {
      c.reproduction = {
        attempts: completedAttempts,
        succeeded: succeededCount,
        verdict: "not_reproduced"
      };
      c.status = "unverified";
      audit.push({
        stage: "S5",
        observationId: c.observation.observation_id,
        action: "flagged",
        reason: "Reproducer encountered repeated driver errors; marked unverified"
      });
      continue;
    }

    if (c.severity === "P0") {
      if (succeededCount >= 2) {
        c.reproduction = { attempts: 2, succeeded: 2, verdict: "stable" };
        c.status = "confirmed";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "kept",
          reason: "P0 stably reproduced 2/2 times"
        });
      } else if (succeededCount === 1) {
        c.severity = "P1";
        c.reproduction = { attempts: 2, succeeded: 1, verdict: "flaky" };
        c.status = "flaky";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "downgraded",
          fromSeverity: "P0",
          toSeverity: "P1",
          reason: "P0 only reproduced 1/2 times; downgraded to P1 flaky"
        });
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.reproduction = { attempts: 2, succeeded: 0, verdict: "not_reproduced" };
        c.rejectReason = "P0 failed to reproduce (0/2)";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
    } else {
      // P1: 2/2 stable confirmed, 1/2 flaky, 0/2 rejected
      if (succeededCount >= 2) {
        c.reproduction = { attempts: 2, succeeded: 2, verdict: "stable" };
        c.status = "confirmed";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "kept",
          reason: "P1 stably reproduced 2/2 times"
        });
      } else if (succeededCount === 1) {
        c.reproduction = { attempts: 2, succeeded: 1, verdict: "flaky" };
        c.status = "flaky";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "flagged",
          reason: "P1 reproduced 1/2 times; marked flaky"
        });
      } else {
        c.rejected = true;
        c.status = "rejected";
        c.reproduction = { attempts: 2, succeeded: 0, verdict: "not_reproduced" };
        c.rejectReason = "P1 failed to reproduce (0/2)";
        audit.push({
          stage: "S5",
          observationId: c.observation.observation_id,
          action: "rejected",
          reason: c.rejectReason
        });
      }
    }
  }

  return { candidates, audit };
}
