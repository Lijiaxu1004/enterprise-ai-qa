import type { Category } from "@ai-qa/contracts";

export type GithubFeedbackAction =
  | "slash_ignore"
  | "issue_not_planned"
  | "issue_closed_by_pr"
  | "fix_pr_merged";

export interface FeedbackSample {
  project: string;
  category: Category;
  personaId: string;
  action: GithubFeedbackAction;
  timestamp: string;
}

export interface CalibrationAdjustment {
  scope: "project_category" | "persona_category";
  key: string;
  sampleSize: number;
  precision: number;
  tightened: boolean;
  policy: "normal" | "require_p2_reproduction_or_downgrade" | "lower_initial_severity";
}

/**
 * 子规格 03 第 8 节：准确率校准飞轮。
 * 滑动窗口 20 条样本：低于 60% 自动收紧，恢复 >= 80% 自动放宽。
 */
export class CalibrationTracker {
  private readonly samples: FeedbackSample[] = [];
  private readonly tightenedState = new Map<string, boolean>();
  private readonly windowSize: number;

  constructor(windowSize = 20) {
    this.windowSize = windowSize;
  }

  record(sample: FeedbackSample): void {
    this.samples.push(sample);
  }

  private isTruePositive(action: GithubFeedbackAction): boolean {
    return action === "issue_closed_by_pr" || action === "fix_pr_merged";
  }

  private evaluateKey(
    scope: "project_category" | "persona_category",
    key: string,
    matched: FeedbackSample[]
  ): CalibrationAdjustment {
    const windowSamples = matched.slice(-this.windowSize);
    const tpCount = windowSamples.filter((s) => this.isTruePositive(s.action)).length;
    const precision = windowSamples.length > 0 ? tpCount / windowSamples.length : 1;

    const prevTightened = this.tightenedState.get(key) ?? false;
    let tightened = prevTightened;

    if (windowSamples.length >= this.windowSize) {
      if (!prevTightened && precision < 0.6) {
        tightened = true;
      } else if (prevTightened && precision >= 0.8) {
        tightened = false;
      }
      this.tightenedState.set(key, tightened);
    }

    const policy: CalibrationAdjustment["policy"] = !tightened
      ? "normal"
      : scope === "project_category"
        ? "require_p2_reproduction_or_downgrade"
        : "lower_initial_severity";

    return {
      scope,
      key,
      sampleSize: windowSamples.length,
      precision: Number(precision.toFixed(3)),
      tightened,
      policy
    };
  }

  evaluateProjectCategory(project: string, category: Category): CalibrationAdjustment {
    const key = `${project}::${category}`;
    const matched = this.samples.filter(
      (s) => s.project === project && s.category === category
    );
    return this.evaluateKey("project_category", key, matched);
  }

  evaluatePersonaCategory(personaId: string, category: Category): CalibrationAdjustment {
    const key = `${personaId}::${category}`;
    const matched = this.samples.filter(
      (s) => s.personaId === personaId && s.category === category
    );
    return this.evaluateKey("persona_category", key, matched);
  }
}
