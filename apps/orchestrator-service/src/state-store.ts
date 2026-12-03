import pg from "pg";
import { newDb } from "pg-mem";
import {
  type Finding,
  FindingSchema,
  type RunState,
  RunStateSchema
} from "@ai-qa/contracts";
import type { FeedbackSample } from "@ai-qa/denoise-pipeline";

export interface PlatformSqlPool {
  query<R extends pg.QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[]; rowCount: number | null }>;
  end(): Promise<void>;
}

export function createPlatformPool(): PlatformSqlPool {
  const driver = process.env["DB_DRIVER"];
  const connStr = process.env["DATABASE_URL"];

  if (driver === "memory" || !connStr) {
    const mem = newDb();
    const adapter = mem.adapters.createPg();
    const MemPool = adapter.Pool;
    return new MemPool() as unknown as PlatformSqlPool;
  }

  return new pg.Pool({ connectionString: connStr });
}

const TERMINAL_OR_PAUSED_STATES = new Set<RunState["state"]>([
  "Completed",
  "Suspended",
  "EnvFailed",
  "Superseded"
]);

/**
 * 生产级状态持久化仓库（支持 PostgreSQL 16 与 pg-mem 内存模式），内置重启崩溃恢复。
 */
export class RunStateRepository {
  constructor(private readonly pool: PlatformSqlPool) {}

  async initSchema(): Promise<void> {
    const existing = await this.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    );
    const tables = new Set(existing.rows.map((r) => r.table_name));

    if (!tables.has("ai_qa_runs")) {
      await this.pool.query(`
        CREATE TABLE ai_qa_runs (
          run_id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          pr_number INTEGER,
          mode TEXT NOT NULL,
          state TEXT NOT NULL,
          current_round INTEGER NOT NULL,
          state_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }

    if (!tables.has("ai_qa_findings")) {
      await this.pool.query(`
        CREATE TABLE ai_qa_findings (
          run_id TEXT PRIMARY KEY,
          findings_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }

    if (!tables.has("ai_qa_feedback_samples")) {
      await this.pool.query(`
        CREATE TABLE ai_qa_feedback_samples (
          id SERIAL PRIMARY KEY,
          project TEXT NOT NULL,
          category TEXT NOT NULL,
          persona_id TEXT NOT NULL,
          action TEXT NOT NULL,
          recorded_at TEXT NOT NULL
        );
      `);
    }
  }

  async upsertRunState(state: RunState): Promise<void> {
    const validated = RunStateSchema.parse(state);
    const nowIso = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO ai_qa_runs (run_id, repo, pr_number, mode, state, current_round, state_json, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (run_id) DO UPDATE SET
         state = EXCLUDED.state,
         current_round = EXCLUDED.current_round,
         state_json = EXCLUDED.state_json,
         updated_at = EXCLUDED.updated_at`,
      [
        validated.run_id,
        validated.trigger.repo,
        validated.trigger.pr_number,
        validated.mode,
        validated.state,
        validated.current_round,
        JSON.stringify(validated),
        nowIso
      ]
    );
  }

  async getRunState(runId: string): Promise<RunState | null> {
    const res = await this.pool.query<{ state_json: string }>(
      "SELECT state_json FROM ai_qa_runs WHERE run_id = $1",
      [runId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return RunStateSchema.parse(JSON.parse(row.state_json));
  }

  async listActiveRunIds(): Promise<Set<string>> {
    const res = await this.pool.query<{ run_id: string; state: string }>(
      "SELECT run_id, state FROM ai_qa_runs"
    );
    const active = new Set<string>();
    for (const r of res.rows) {
      if (!TERMINAL_OR_PAUSED_STATES.has(r.state as RunState["state"])) {
        active.add(r.run_id);
      }
    }
    return active;
  }

  /**
   * 子规格 04 第 6 节：orchestrator 进程重启故障恢复。
   * 将中断时尚未进入终态/挂起态的 run 安全置为 Suspended（保留最近完整轮次记录），等待人工或自动恢复。
   */
  async recoverInterruptedRuns(): Promise<string[]> {
    const res = await this.pool.query<{ run_id: string; state_json: string }>(
      "SELECT run_id, state_json FROM ai_qa_runs"
    );
    const recoveredIds: string[] = [];

    for (const row of res.rows) {
      const parsed = RunStateSchema.parse(JSON.parse(row.state_json));
      if (TERMINAL_OR_PAUSED_STATES.has(parsed.state)) continue;

      parsed.state = "Suspended";
      parsed.circuit_breaker = {
        tripped: true,
        reason: "run_timeout",
        finding_ids: parsed.circuit_breaker.finding_ids
      };
      await this.upsertRunState(parsed);
      recoveredIds.push(parsed.run_id);
    }

    return recoveredIds;
  }

  async saveFindings(runId: string, findings: Finding[]): Promise<void> {
    const validated = findings.map((f) => FindingSchema.parse(f));
    const nowIso = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO ai_qa_findings (run_id, findings_json, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (run_id) DO UPDATE SET
         findings_json = EXCLUDED.findings_json,
         updated_at = EXCLUDED.updated_at`,
      [runId, JSON.stringify(validated), nowIso]
    );
  }

  async getFindings(runId: string): Promise<Finding[]> {
    const res = await this.pool.query<{ findings_json: string }>(
      "SELECT findings_json FROM ai_qa_findings WHERE run_id = $1",
      [runId]
    );
    const row = res.rows[0];
    if (!row) return [];
    const arr = JSON.parse(row.findings_json) as unknown[];
    return arr.map((item) => FindingSchema.parse(item));
  }

  async recordFeedbackSample(sample: FeedbackSample): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_qa_feedback_samples (project, category, persona_id, action, recorded_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        sample.project,
        sample.category,
        sample.personaId,
        sample.action,
        sample.timestamp
      ]
    );
  }
}
