import type { ModelPricing, TokenUsage } from "./types.js";

export interface RunBudgetState {
  runId: string;
  limitUsd: number;
  spentUsd: number;
  callCount: number;
  inputTokens: number;
  outputTokens: number;
  exceeded: boolean;
}

export type BudgetExceededCallback = (state: RunBudgetState) => void;

export function calculateCostUsd(usage: TokenUsage, pricing: ModelPricing): number {
  const inputCost = (usage.inputTokens / 1_000_000) * pricing.inputPerMillionUsd;
  const outputCost = (usage.outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return Number((inputCost + outputCost).toFixed(6));
}

export class BudgetTracker {
  private readonly runs = new Map<string, RunBudgetState>();
  private readonly onExceeded?: BudgetExceededCallback | undefined;

  constructor(onExceeded?: BudgetExceededCallback) {
    this.onExceeded = onExceeded;
  }

  registerRun(runId: string, limitUsd: number): RunBudgetState {
    const existing = this.runs.get(runId);
    if (existing) {
      existing.limitUsd = limitUsd;
      existing.exceeded = existing.spentUsd >= existing.limitUsd;
      return { ...existing };
    }
    const state: RunBudgetState = {
      runId,
      limitUsd,
      spentUsd: 0,
      callCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      exceeded: false
    };
    this.runs.set(runId, state);
    return { ...state };
  }

  /**
   * 调用前硬性预检：只要当前累计已达或超出上限（或预估最低费用将超出上限），立即拒绝。
   */
  canSpend(runId: string, estimatedMinCostUsd = 0): { allowed: boolean; state: RunBudgetState } {
    const state = this.runs.get(runId);
    if (!state) {
      throw new Error(`Budget not registered for run "${runId}"`);
    }
    const allowed =
      !state.exceeded && state.spentUsd + estimatedMinCostUsd <= state.limitUsd;
    if (!allowed && !state.exceeded) {
      state.exceeded = true;
      this.onExceeded?.({ ...state });
    }
    return { allowed, state: { ...state } };
  }

  recordUsage(runId: string, usage: TokenUsage, costUsd: number): RunBudgetState {
    const state = this.runs.get(runId);
    if (!state) {
      throw new Error(`Budget not registered for run "${runId}"`);
    }
    state.spentUsd = Number((state.spentUsd + costUsd).toFixed(6));
    state.callCount += 1;
    state.inputTokens += usage.inputTokens;
    state.outputTokens += usage.outputTokens;

    if (state.spentUsd >= state.limitUsd && !state.exceeded) {
      state.exceeded = true;
      this.onExceeded?.({ ...state });
    }
    return { ...state };
  }

  getState(runId: string): RunBudgetState | null {
    const s = this.runs.get(runId);
    return s ? { ...s } : null;
  }
}
