import { normalizeRoutePattern, type Persona } from "@ai-qa/contracts";
import type { ExplorationGoal } from "./spec-extractor.js";

export interface RouteCoverageEntry {
  visits: number;
  personas: string[];
}

export interface GoalCoverageEntry {
  attempts: number;
  completed: number;
  abandoned: number;
}

export interface AbandonmentEvent {
  goalId: string;
  personaId: string;
  route: string;
  stepIndex: number;
  frustration: number;
  reason: string;
}

export interface CoverageSnapshot {
  routes: Record<string, RouteCoverageEntry>;
  goals: Record<string, GoalCoverageEntry>;
  forms: Record<string, { boundary_inputs_tried: boolean }>;
  abandonments: AbandonmentEvent[];
}

/**
 * 子规格 03 第 3 节：run 级多人格覆盖账本，避免所有人格扎堆同一页面并输出放弃漏斗。
 */
export class CoverageLedger {
  private readonly routes = new Map<string, { visits: number; personas: Set<string> }>();
  private readonly goals = new Map<string, GoalCoverageEntry>();
  private readonly forms = new Map<string, { boundary_inputs_tried: boolean }>();
  private readonly abandonments: AbandonmentEvent[] = [];
  private readonly knownRoutes = new Set<string>();

  constructor(initialGoals: ExplorationGoal[], knownRoutes: string[] = []) {
    for (const g of initialGoals) {
      this.goals.set(g.id, { attempts: 0, completed: 0, abandoned: 0 });
    }
    for (const r of knownRoutes) {
      const norm = normalizeRoutePattern(r);
      this.knownRoutes.add(norm);
      this.routes.set(norm, { visits: 0, personas: new Set() });
    }
  }

  addDiscoveredRoutes(rawRoutes: string[]): string[] {
    const added: string[] = [];
    for (const r of rawRoutes) {
      const norm = normalizeRoutePattern(r);
      if (!this.knownRoutes.has(norm)) {
        this.knownRoutes.add(norm);
        if (!this.routes.has(norm)) {
          this.routes.set(norm, { visits: 0, personas: new Set() });
        }
        added.push(norm);
      }
    }
    return added;
  }

  getRouteCoverageSummary(): {
    discovered: string[];
    visited: string[];
    unvisited: string[];
  } {
    const discovered: string[] = [];
    const visited: string[] = [];
    const unvisited: string[] = [];
    for (const [route, stats] of this.routes.entries()) {
      discovered.push(route);
      if (stats.visits > 0) {
        visited.push(route);
      } else {
        unvisited.push(route);
      }
    }
    return { discovered, visited, unvisited };
  }

  recordRouteVisit(rawRoute: string, personaId: string): void {
    const norm = normalizeRoutePattern(rawRoute);
    this.knownRoutes.add(norm);
    let entry = this.routes.get(norm);
    if (!entry) {
      entry = { visits: 0, personas: new Set() };
      this.routes.set(norm, entry);
    }
    entry.visits += 1;
    entry.personas.add(personaId);
  }

  recordFormBoundaryTried(formName: string): void {
    this.forms.set(formName, { boundary_inputs_tried: true });
  }

  recordGoalStart(goalId: string): void {
    const entry = this.goals.get(goalId) ?? { attempts: 0, completed: 0, abandoned: 0 };
    entry.attempts += 1;
    this.goals.set(goalId, entry);
  }

  recordGoalCompleted(goalId: string): void {
    const entry = this.goals.get(goalId) ?? { attempts: 1, completed: 0, abandoned: 0 };
    entry.completed += 1;
    this.goals.set(goalId, entry);
  }

  recordGoalAbandoned(event: AbandonmentEvent): void {
    const entry = this.goals.get(event.goalId) ?? { attempts: 1, completed: 0, abandoned: 0 };
    entry.abandoned += 1;
    this.goals.set(event.goalId, entry);
    this.abandonments.push({
      ...event,
      route: normalizeRoutePattern(event.route)
    });
  }

  /**
   * 为指定人格选择下一个覆盖度最低的适配目标：
   * 1. 高优先级目标至少覆盖 2 个人格；
   * 2. 优先匹配人格的 preferred_targets；
   * 3. 优先分配 attempts 最少的目标。
   */
  pickNextGoalForPersona(
    persona: Persona,
    goals: ExplorationGoal[],
    alreadyAttemptedByPersona: ReadonlySet<string>
  ): ExplorationGoal | null {
    const candidates = goals.filter((g) => !alreadyAttemptedByPersona.has(g.id));
    if (candidates.length === 0) return null;

    const preferredSet = new Set(persona.behavior.preferred_targets);

    const scoreGoal = (g: ExplorationGoal): number => {
      const stats = this.goals.get(g.id) ?? { attempts: 0, completed: 0, abandoned: 0 };
      let score = 0;
      if (g.priority === "high" && stats.attempts < 2) score += 100;
      else if (g.priority === "high") score += 40;
      else if (g.priority === "medium") score += 20;

      if (g.targets.some((t) => preferredSet.has(t))) score += 30;
      score -= stats.attempts * 25;
      return score;
    };

    const sorted = [...candidates].sort((a, b) => scoreGoal(b) - scoreGoal(a));
    return sorted[0] ?? null;
  }

  buildCoverageHint(personaId: string): string {
    const unvisited: string[] = [];
    for (const [route, stats] of this.routes.entries()) {
      if (stats.visits === 0 || !stats.personas.has(personaId)) {
        unvisited.push(route);
      }
    }
    if (unvisited.length === 0) {
      return "主路径已有访问记录，请重点探索异常边界输入与非常规回退路径。";
    }
    return `以下页面或入口尚未被当前人格覆盖，请优先依次切换探索：${unvisited.slice(0, 8).join("、")}`;
  }

  snapshot(): CoverageSnapshot {
    const routesObj: Record<string, RouteCoverageEntry> = {};
    for (const [route, stats] of this.routes.entries()) {
      routesObj[route] = {
        visits: stats.visits,
        personas: [...stats.personas]
      };
    }

    const goalsObj: Record<string, GoalCoverageEntry> = {};
    for (const [id, stats] of this.goals.entries()) {
      goalsObj[id] = { ...stats };
    }

    const formsObj: Record<string, { boundary_inputs_tried: boolean }> = {};
    for (const [name, stats] of this.forms.entries()) {
      formsObj[name] = { ...stats };
    }

    return {
      routes: routesObj,
      goals: goalsObj,
      forms: formsObj,
      abandonments: [...this.abandonments]
    };
  }
}
