import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Finding, FixResult, FixTicketItem } from "@ai-qa/contracts";

export interface SiteKnowledge {
  schema_version: "1.0";
  projectKey: string;
  updatedAt: string;
  discoveredRoutes: string[];
  loginHints: {
    lastSuccessfulUrl?: string | undefined;
    lastAttemptedAt?: string | undefined;
  };
  highRiskRoutes: Record<
    string,
    {
      defectCount: number;
      lastSeenAt: string;
    }
  >;
}

export interface EpisodicCase {
  id: string;
  kind: "defect_confirmed" | "fix_succeeded" | "fix_failed" | "guardrail_suppressed";
  route: string;
  fingerprint: string;
  summary: string;
  changedFiles: string[];
  createdAt: string;
  embedding?: number[] | undefined;
}

function sanitizeProjectKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "default";
}

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff/_-]+/)
    .filter((t) => t.length >= 2);
  return new Set(tokens);
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * V4.0 Phase 2：项目级长期记忆体（.ai-qa/memory / artifacts/memory/<projectKey>）。
 * 持久化站点路由图谱、登录线索、高风险路由与历史缺陷/修复经验，支持关键词+向量混合召回。
 */
export class ProjectMemoryStore {
  public readonly memoryDir: string;
  private readonly siteKnowledgePath: string;
  private readonly episodesPath: string;
  public readonly projectKey: string;

  constructor(baseDir: string, projectKey: string) {
    this.projectKey = sanitizeProjectKey(projectKey);
    this.memoryDir = resolve(baseDir, "memory", this.projectKey);
    this.siteKnowledgePath = join(this.memoryDir, "site_knowledge.json");
    this.episodesPath = join(this.memoryDir, "episodic_cases.jsonl");
  }

  private ensureDir(): void {
    mkdirSync(this.memoryDir, { recursive: true });
  }

  loadSiteKnowledge(): SiteKnowledge {
    if (!existsSync(this.siteKnowledgePath)) {
      return {
        schema_version: "1.0",
        projectKey: this.projectKey,
        updatedAt: new Date(0).toISOString(),
        discoveredRoutes: [],
        loginHints: {},
        highRiskRoutes: {}
      };
    }
    try {
      return JSON.parse(readFileSync(this.siteKnowledgePath, "utf8")) as SiteKnowledge;
    } catch {
      return {
        schema_version: "1.0",
        projectKey: this.projectKey,
        updatedAt: new Date(0).toISOString(),
        discoveredRoutes: [],
        loginHints: {},
        highRiskRoutes: {}
      };
    }
  }

  loadEpisodes(): EpisodicCase[] {
    if (!existsSync(this.episodesPath)) return [];
    const lines = readFileSync(this.episodesPath, "utf8").split(/\r?\n/);
    const items: EpisodicCase[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        items.push(JSON.parse(trimmed) as EpisodicCase);
      } catch {
        // skip corrupted line
      }
    }
    return items;
  }

  appendEpisode(ep: EpisodicCase): void {
    this.ensureDir();
    appendFileSync(this.episodesPath, JSON.stringify(ep) + "\n", "utf8");
  }

  recordExplorationOutcome(input: {
    discoveredRoutes?: string[] | undefined;
    loginSucceededUrl?: string | undefined;
    findings?: Finding[] | undefined;
    suppressedGuardrails?: Array<{ observationId: string; ruleId: string; title: string }> | undefined;
  }): SiteKnowledge {
    this.ensureDir();
    const prev = this.loadSiteKnowledge();
    const now = new Date().toISOString();

    const routeSet = new Set([...prev.discoveredRoutes, ...(input.discoveredRoutes ?? [])]);
    const highRisk = { ...prev.highRiskRoutes };

    const existingIds = new Set(
      this.loadEpisodes().map((e) => `${e.kind}:${e.fingerprint}`)
    );

    for (const f of input.findings ?? []) {
      const r = f.location.route || "/";
      const prevRisk = highRisk[r] ?? { defectCount: 0, lastSeenAt: now };
      highRisk[r] = {
        defectCount: prevRisk.defectCount + 1,
        lastSeenAt: now
      };
      routeSet.add(r);

      const dedupKey = `defect_confirmed:${f.fingerprint}`;
      if (!existingIds.has(dedupKey)) {
        existingIds.add(dedupKey);
        this.appendEpisode({
          id: `ep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          kind: "defect_confirmed",
          route: r,
          fingerprint: f.fingerprint,
          summary: `[${f.severity}] ${f.title} | expected: ${f.expected} | actual: ${f.actual}`,
          changedFiles: [],
          createdAt: now
        });
      }
    }

    for (const sg of input.suppressedGuardrails ?? []) {
      const dedupKey = `guardrail_suppressed:${sg.ruleId}:${sg.title}`;
      if (!existingIds.has(dedupKey)) {
        existingIds.add(dedupKey);
        this.appendEpisode({
          id: `ep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          kind: "guardrail_suppressed",
          route: "/",
          fingerprint: sg.ruleId,
          summary: `Suppressed false-positive (${sg.ruleId}): ${sg.title}`,
          changedFiles: [],
          createdAt: now
        });
      }
    }

    const updated: SiteKnowledge = {
      schema_version: "1.0",
      projectKey: this.projectKey,
      updatedAt: now,
      discoveredRoutes: Array.from(routeSet).slice(0, 60),
      loginHints: {
        ...prev.loginHints,
        ...(input.loginSucceededUrl
          ? { lastSuccessfulUrl: input.loginSucceededUrl, lastAttemptedAt: now }
          : {})
      },
      highRiskRoutes: highRisk
    };
    writeFileSync(this.siteKnowledgePath, JSON.stringify(updated, null, 2) + "\n", "utf8");
    return updated;
  }

  recordFixOutcome(input: {
    fixResult: FixResult;
    tickets: FixTicketItem[];
  }): number {
    const ticketById = new Map(input.tickets.map((t) => [t.ticket_id, t]));
    const now = new Date().toISOString();
    let written = 0;

    for (const item of input.fixResult.per_ticket) {
      const ticket = ticketById.get(item.ticket_id);
      const kind =
        item.action === "fixed"
          ? "fix_succeeded"
          : item.action === "cannot_fix" || item.action === "out_of_scope"
            ? "fix_failed"
            : null;
      if (!kind) continue;

      this.appendEpisode({
        id: `ep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        kind,
        route: ticket?.location_hint.route ?? "/",
        fingerprint: ticket?.fingerprint ?? item.ticket_id,
        summary: `${ticket?.title ?? item.ticket_id} -> ${item.action}: ${item.root_cause}`,
        changedFiles: item.changed_files,
        createdAt: now
      });
      written += 1;
    }

    return written;
  }

  recallRelevantEpisodes(
    queryText: string,
    limit = 5,
    queryVector?: number[]
  ): EpisodicCase[] {
    const all = this.loadEpisodes();
    if (all.length === 0) return [];

    const queryTokens = tokenizeForSimilarity(queryText);
    const scored = all.map((ep, idx) => {
      const epTokens = tokenizeForSimilarity(`${ep.route} ${ep.summary} ${ep.changedFiles.join(" ")}`);
      let overlap = 0;
      for (const tok of queryTokens) {
        if (epTokens.has(tok)) overlap += 1;
      }
      const lexicalScore = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
      const vecScore =
        queryVector && ep.embedding ? Math.max(0, cosineSimilarity(queryVector, ep.embedding)) : 0;
      const recencyBoost = (idx + 1) / (all.length * 10);
      return {
        ep,
        score: lexicalScore * 0.7 + vecScore * 0.3 + recencyBoost
      };
    });

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((s) => s.ep);
  }

  buildExplorationMemoryHint(): string {
    const site = this.loadSiteKnowledge();
    const highRiskEntries = Object.entries(site.highRiskRoutes)
      .sort((a, b) => b[1].defectCount - a[1].defectCount)
      .slice(0, 4);
    const recentEpisodes = this.loadEpisodes().slice(-4);

    if (
      site.discoveredRoutes.length === 0 &&
      highRiskEntries.length === 0 &&
      recentEpisodes.length === 0
    ) {
      return "";
    }

    const parts: string[] = [];
    if (highRiskEntries.length > 0) {
      parts.push(
        `历史高风险页面：${highRiskEntries.map(([r, s]) => `${r}(${s.defectCount}次缺陷)`).join("、")}`
      );
    }
    if (recentEpisodes.length > 0) {
      parts.push(
        `历史经验：${recentEpisodes.map((e) => `[${e.kind}] ${e.route}: ${e.summary.slice(0, 80)}`).join("；")}`
      );
    }
    return parts.join(" | ");
  }

  buildFixMemoryHint(ticket: FixTicketItem): string {
    const recalled = this.recallRelevantEpisodes(
      `${ticket.location_hint.route} ${ticket.title} ${ticket.expected} ${ticket.actual}`,
      4
    );
    if (recalled.length === 0) return "";
    return recalled
      .map(
        (e) =>
          `[${e.kind}] route=${e.route}${e.changedFiles.length > 0 ? ` files=${e.changedFiles.join(",")}` : ""}: ${e.summary}`
      )
      .join("\n");
  }
}
