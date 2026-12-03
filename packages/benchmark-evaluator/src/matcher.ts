import {
  CATEGORY_MACRO_GROUP,
  type Finding,
  normalizeApiSignature,
  normalizeRoutePattern,
  type Severity
} from "@ai-qa/contracts";
import type {
  GroundTruthDefect,
  GroundTruthSuite,
  GroundTruthTrap
} from "./schema.js";

export type SymptomJudge = (
  finding: Finding,
  candidate: GroundTruthDefect
) => boolean;

const SEVERITY_INDEX: Record<Severity, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3
};

function defaultSymptomJudge(finding: Finding, defect: GroundTruthDefect): boolean {
  const combinedText = `${finding.title} ${finding.expected} ${finding.actual} ${finding.location.element_anchor ?? ""}`.toLowerCase();
  return defect.symptom_keywords.some((kw) => combinedText.includes(kw.toLowerCase()));
}

function matchesRouteOrApi(
  finding: Finding,
  routePatterns: string[],
  apiPatterns: string[]
): boolean {
  const normFindingRoute = normalizeRoutePattern(finding.location.route);
  const normFindingApi = normalizeApiSignature(finding.location.api);

  const routeOk =
    routePatterns.length === 0 ||
    routePatterns.some((rp) => {
      const normRp = normalizeRoutePattern(rp);
      return (
        normFindingRoute === normRp ||
        normFindingRoute.startsWith(normRp + "/") ||
        normRp.startsWith(normFindingRoute + "/")
      );
    });

  const apiOk =
    apiPatterns.length === 0 ||
    (normFindingApi !== "" &&
      apiPatterns.some((ap) => normalizeApiSignature(ap) === normFindingApi));

  if (routePatterns.length > 0 && apiPatterns.length > 0) {
    return routeOk || apiOk;
  }
  return routeOk && apiOk;
}

function matchesTrap(finding: Finding, trap: GroundTruthTrap): boolean {
  const locationMatch = matchesRouteOrApi(
    finding,
    trap.route_patterns,
    trap.api_patterns
  );
  if (!locationMatch) return false;

  const combinedText = `${finding.title} ${finding.expected} ${finding.actual}`.toLowerCase();
  return trap.keywords.some((kw) => combinedText.includes(kw.toLowerCase()));
}

export interface SingleRunDetectionMetrics {
  suiteId: string;
  runId: string;
  matchedDefectIds: string[];
  missedDefectIds: string[];
  missedP0Ids: string[];
  missedP1Ids: string[];
  truePositiveP0P1Count: number;
  falsePositiveP0P1Ids: string[];
  duplicateClusterLeakIds: string[];
  triggeredTrapIdsAsP0P1: string[];
  severeOverestimationIds: string[];
  findingToGroundTruthMap: Record<string, string>;
  multiRoleDefectsHit: string[];
  dataProbeDefectsHit: string[];
}

const EVALUABLE_STATUSES = new Set([
  "confirmed",
  "in_fix",
  "fixed",
  "still_failing",
  "escalated",
  "regressed"
]);

/**
 * 子规格 05 第 3 节：将单次运行的 findings.json 与标准答案自动对齐评分。
 */
export function evaluateSingleRunDetections(
  runId: string,
  findings: Finding[],
  suite: GroundTruthSuite,
  judge: SymptomJudge = defaultSymptomJudge
): SingleRunDetectionMetrics {
  const activeFindings = findings.filter((f) => EVALUABLE_STATUSES.has(f.status));

  const hitByDefect = new Map<string, string[]>();
  const findingToGroundTruthMap: Record<string, string> = {};
  const falsePositiveP0P1Ids: string[] = [];
  const duplicateClusterLeakIds: string[] = [];
  const triggeredTrapIdsAsP0P1 = new Set<string>();
  const severeOverestimationIds: string[] = [];
  let truePositiveP0P1Count = 0;

  for (const finding of activeFindings) {
    const isP0OrP1 = finding.severity === "P0" || finding.severity === "P1";

    let matchedAnyTrap = false;
    for (const trap of suite.traps) {
      if (matchesTrap(finding, trap)) {
        matchedAnyTrap = true;
        if (isP0OrP1) {
          triggeredTrapIdsAsP0P1.add(trap.id);
        }
      }
    }

    if (matchedAnyTrap) {
      if (isP0OrP1) {
        falsePositiveP0P1Ids.push(finding.finding_id);
      }
      continue;
    }

    let matchedDefect: GroundTruthDefect | undefined;
    for (const candidate of suite.defects) {
      const categoryExactOrAcceptable =
        candidate.acceptable_categories.includes(finding.category) ||
        CATEGORY_MACRO_GROUP[candidate.primary_category] ===
          CATEGORY_MACRO_GROUP[finding.category];

      if (!categoryExactOrAcceptable) continue;
      if (!matchesRouteOrApi(finding, candidate.route_patterns, candidate.api_patterns)) {
        continue;
      }
      if (!judge(finding, candidate)) continue;

      matchedDefect = candidate;
      break;
    }

    if (matchedDefect) {
      findingToGroundTruthMap[finding.finding_id] = matchedDefect.id;
      const existingHits = hitByDefect.get(matchedDefect.id) ?? [];
      if (existingHits.length > 0) {
        duplicateClusterLeakIds.push(finding.finding_id);
      } else if (isP0OrP1) {
        truePositiveP0P1Count += 1;
      }
      existingHits.push(finding.finding_id);
      hitByDefect.set(matchedDefect.id, existingHits);

      const sevDiff =
        SEVERITY_INDEX[matchedDefect.severity] - SEVERITY_INDEX[finding.severity];
      if (sevDiff >= 2) {
        severeOverestimationIds.push(finding.finding_id);
      }
    } else if (isP0OrP1) {
      falsePositiveP0P1Ids.push(finding.finding_id);
    }
  }

  const matchedDefectIds = [...hitByDefect.keys()];
  const missedDefects = suite.defects.filter((d) => !hitByDefect.has(d.id));

  return {
    suiteId: suite.suite_id,
    runId,
    matchedDefectIds,
    missedDefectIds: missedDefects.map((d) => d.id),
    missedP0Ids: missedDefects.filter((d) => d.severity === "P0").map((d) => d.id),
    missedP1Ids: missedDefects.filter((d) => d.severity === "P1").map((d) => d.id),
    truePositiveP0P1Count,
    falsePositiveP0P1Ids,
    duplicateClusterLeakIds,
    triggeredTrapIdsAsP0P1: [...triggeredTrapIdsAsP0P1],
    severeOverestimationIds,
    findingToGroundTruthMap,
    multiRoleDefectsHit: suite.defects
      .filter((d) => d.requires_multi_role && hitByDefect.has(d.id))
      .map((d) => d.id),
    dataProbeDefectsHit: suite.defects
      .filter((d) => d.requires_data_probe && hitByDefect.has(d.id))
      .map((d) => d.id)
  };
}
