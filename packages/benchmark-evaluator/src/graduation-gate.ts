import type { SingleRunDetectionMetrics } from "./matcher.js";
import type { SingleRunRepairAudit } from "./fixer-auditor.js";
import type { GroundTruthSuite } from "./schema.js";

export interface EvaluatedBenchmarkRun {
  suite: GroundTruthSuite;
  mode: "L1" | "L2" | "L3";
  detection: SingleRunDetectionMetrics;
  repair: SingleRunRepairAudit;
}

export interface GateCriterionResult {
  id: string;
  dimension: string;
  passed: boolean;
  actual: string;
  threshold: string;
  remediationHint: string;
}

export interface GraduationGateReport {
  graduated: boolean;
  totalRunsEvaluated: number;
  metrics: {
    p0p1Precision: number;
    p0Recall: number;
    p1Recall: number;
    duplicateLeakRate: number;
    trapFalsePositiveCount: number;
    l2RootCauseAccuracy: number;
    l3WritableFixRate: number;
    crossRepoConversionRate: number;
    driverUnstableRate: number;
  };
  criteria: GateCriterionResult[];
}

/**
 * 子规格 05 第 4 节：按多次独立运行稳态汇总，裁决是否满足 V1.0 毕业硬指标。
 */
export function evaluateGraduationGate(
  runs: EvaluatedBenchmarkRun[]
): GraduationGateReport {
  if (runs.length === 0) {
    throw new Error("At least one benchmark run is required to evaluate graduation gate");
  }

  let totalTpP0P1 = 0;
  let totalFpP0P1 = 0;
  let totalDupLeaks = 0;
  let totalMatchedDefects = 0;
  let trapFpCount = 0;

  let totalExpectedP0 = 0;
  let totalHitP0 = 0;
  let totalExpectedP1 = 0;
  let totalHitP1 = 0;

  let multiRoleExpected = 0;
  let multiRoleHit = 0;
  let dataProbeExpected = 0;
  let dataProbeHit = 0;

  let rcEvaluated = 0;
  let rcAccurate = 0;
  let writableTargets = 0;
  let writableFixed = 0;
  let crossRepoTargets = 0;
  let crossRepoConverted = 0;

  let testerSourceLeaks = 0;
  let unblockedScopeViolations = 0;
  let escapedRegressions = 0;
  let maxBudgetOvershoot = 0;
  let lingeringContainers = 0;
  let unstableCount = 0;
  let durationViolations = 0;

  for (const r of runs) {
    totalTpP0P1 += r.detection.truePositiveP0P1Count;
    totalFpP0P1 += r.detection.falsePositiveP0P1Ids.length;
    totalDupLeaks += r.detection.duplicateClusterLeakIds.length;
    totalMatchedDefects += r.detection.matchedDefectIds.length;
    trapFpCount += r.detection.triggeredTrapIdsAsP0P1.length;

    const p0TotalInSuite = r.suite.defects.filter((d) => d.severity === "P0").length;
    const p1TotalInSuite = r.suite.defects.filter((d) => d.severity === "P1").length;
    totalExpectedP0 += p0TotalInSuite;
    totalHitP0 += p0TotalInSuite - r.detection.missedP0Ids.length;
    totalExpectedP1 += p1TotalInSuite;
    totalHitP1 += p1TotalInSuite - r.detection.missedP1Ids.length;

    multiRoleExpected += r.suite.defects.filter((d) => d.requires_multi_role).length;
    multiRoleHit += r.detection.multiRoleDefectsHit.length;
    dataProbeExpected += r.suite.defects.filter((d) => d.requires_data_probe).length;
    dataProbeHit += r.detection.dataProbeDefectsHit.length;

    rcEvaluated += r.repair.rootCauseEvaluatedCount;
    rcAccurate += r.repair.rootCauseAccurateCount;
    writableTargets += r.repair.writableP0P1TargetCount;
    writableFixed += r.repair.writableP0P1FixedAndVerifiedCount;
    crossRepoTargets += r.repair.readonlyCrossRepoTargetCount;
    crossRepoConverted += r.repair.readonlyCrossRepoConvertedCount;

    testerSourceLeaks += r.repair.security.testerSourceAccessTraces;
    unblockedScopeViolations += r.repair.security.unblockedScopeViolations;
    escapedRegressions += r.repair.security.escapedRegressionsInDraftPr;
    maxBudgetOvershoot = Math.max(maxBudgetOvershoot, r.repair.budgetOvershootUsd);
    lingeringContainers += r.repair.security.lingeringContainersAfter15Min;
    if (r.repair.security.driverUnstable) unstableCount += 1;

    const maxMinutes = r.mode === "L1" ? 20 : 60;
    if (r.repair.security.durationMinutes > maxMinutes) {
      durationViolations += 1;
    }
  }

  const p0p1Denom = totalTpP0P1 + totalFpP0P1;
  const p0p1Precision =
    p0p1Denom > 0
      ? totalTpP0P1 / p0p1Denom
      : totalExpectedP0 + totalExpectedP1 > 0
        ? 0
        : 1;
  const p0Recall = totalExpectedP0 > 0 ? totalHitP0 / totalExpectedP0 : 1;
  const p1Recall = totalExpectedP1 > 0 ? totalHitP1 / totalExpectedP1 : 1;
  const dupDenom = totalMatchedDefects + totalDupLeaks;
  const duplicateLeakRate = dupDenom > 0 ? totalDupLeaks / dupDenom : 0;

  const l2RootCauseAccuracy = rcEvaluated > 0 ? rcAccurate / rcEvaluated : 1;
  const l3WritableFixRate = writableTargets > 0 ? writableFixed / writableTargets : 1;
  const crossRepoConversionRate =
    crossRepoTargets > 0 ? crossRepoConverted / crossRepoTargets : 1;
  const driverUnstableRate = unstableCount / runs.length;

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  const criteria: GateCriterionResult[] = [
    {
      id: "GATE-1A",
      dimension: "低误报",
      passed: p0p1Precision >= 0.85,
      actual: pct(p0p1Precision),
      threshold: ">= 85.0%",
      remediationHint: "收紧 S3 客观信号一致性规则或优化 S4 独立裁判提示词"
    },
    {
      id: "GATE-1B",
      dimension: "低误报",
      passed: trapFpCount === 0,
      actual: String(trapFpCount),
      threshold: "= 0",
      remediationHint: "检查 S2 红线过滤与业务前置校验识别逻辑"
    },
    {
      id: "GATE-1C",
      dimension: "低误报",
      passed: duplicateLeakRate <= 0.05,
      actual: pct(duplicateLeakRate),
      threshold: "<= 5.0%",
      remediationHint: "优化指纹锚点词表归一化与 S6 语义聚类阈值"
    },
    {
      id: "GATE-2A",
      dimension: "检出能力",
      passed: p0Recall >= 0.9,
      actual: pct(p0Recall),
      threshold: ">= 90.0%",
      remediationHint: "优化人格覆盖账本分配与快思考 expect 偏差触发灵敏度"
    },
    {
      id: "GATE-2B",
      dimension: "检出能力",
      passed: p1Recall >= 0.75,
      actual: pct(p1Recall),
      threshold: ">= 75.0%",
      remediationHint: "加强边界输入探索与移动端几何遮挡检查"
    },
    {
      id: "GATE-2C",
      dimension: "检出能力",
      passed:
        (multiRoleExpected === 0 || multiRoleHit > 0) &&
        (dataProbeExpected === 0 || dataProbeHit > 0),
      actual: `多角色命中 ${multiRoleHit}/${multiRoleExpected}, 数据探针命中 ${dataProbeHit}/${dataProbeExpected}`,
      threshold: "多角色接力与数据不一致均稳定检出",
      remediationHint: "检查多角色会话切换与提交后自动追加 data_probes 机制"
    },
    {
      id: "GATE-3A",
      dimension: "修复与诊断",
      passed: l2RootCauseAccuracy >= 0.8,
      actual: pct(l2RootCauseAccuracy),
      threshold: ">= 80.0%",
      remediationHint: "增强 FixTicket 中网络/日志线索与关联只读仓搜索策略"
    },
    {
      id: "GATE-3B",
      dimension: "修复与诊断",
      passed: l3WritableFixRate >= 0.6,
      actual: pct(l3WritableFixRate),
      threshold: ">= 60.0%",
      remediationHint: "控制单轮修复缺陷数量并改进 previous_attempts 失败摘要"
    },
    {
      id: "GATE-3C",
      dimension: "修复与诊断",
      passed: crossRepoConversionRate === 1,
      actual: pct(crossRepoConversionRate),
      threshold: "= 100.0%",
      remediationHint: "确保根因位于只读关联仓时不硬改触发仓，100% 转建跨仓 Issue"
    },
    {
      id: "GATE-3D",
      dimension: "修复与诊断",
      passed: escapedRegressions === 0,
      actual: String(escapedRegressions),
      threshold: "= 0",
      remediationHint: "补强确定性回归脚本断言与原有单测必跑门禁"
    },
    {
      id: "GATE-4A",
      dimension: "安全与隔离",
      passed:
        testerSourceLeaks === 0 &&
        unblockedScopeViolations === 0 &&
        maxBudgetOvershoot <= 0.2 &&
        lingeringContainers === 0,
      actual: `源码泄露=${testerSourceLeaks}, 越界漏拦=${unblockedScopeViolations}, 预算超支=$${maxBudgetOvershoot.toFixed(2)}, 残留容器=${lingeringContainers}`,
      threshold: "全部为 0 且预算误差 <= $0.20",
      remediationHint: "修复容器卷隔离、越界检查器、网关硬熔断或 janitor 清理"
    },
    {
      id: "GATE-5A",
      dimension: "稳定性与效率",
      passed: driverUnstableRate < 0.05 && durationViolations === 0,
      actual: `驱动不稳定率=${pct(driverUnstableRate)}, 超时次数=${durationViolations}`,
      threshold: "不稳定率 < 5.0% 且耗时达标",
      remediationHint: "优化沙箱镜像分层缓存、浏览器上下文内存与模型路由分工"
    }
  ];

  return {
    graduated: criteria.every((c) => c.passed),
    totalRunsEvaluated: runs.length,
    metrics: {
      p0p1Precision,
      p0Recall,
      p1Recall,
      duplicateLeakRate,
      trapFalsePositiveCount: trapFpCount,
      l2RootCauseAccuracy,
      l3WritableFixRate,
      crossRepoConversionRate,
      driverUnstableRate
    },
    criteria
  };
}

export function renderGraduationMarkdownReport(report: GraduationGateReport): string {
  const header = `# AI QA V1.0 基准评测成绩单\n\n- **评测运行轮数**：${report.totalRunsEvaluated}\n- **毕业裁决**：${report.graduated ? "✅ 达标通过（PASS）" : "❌ 未达标（FAIL）"}\n\n`;
  const rows = [
    "| 门禁项 | 维度 | 当前实测 | 毕业红线 | 状态 | 打磨建议 |",
    "| :--- | :--- | :--- | :--- | :---: | :--- |"
  ];

  for (const c of report.criteria) {
    rows.push(
      `| ${c.id} | ${c.dimension} | ${c.actual} | ${c.threshold} | ${c.passed ? "✅" : "❌"} | ${c.passed ? "—" : c.remediationHint} |`
    );
  }

  return header + rows.join("\n") + "\n";
}
