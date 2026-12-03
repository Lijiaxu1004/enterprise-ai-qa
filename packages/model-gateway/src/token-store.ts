import { randomBytes } from "node:crypto";
import type { CallerRole } from "./types.js";

export interface IssuedRunToken {
  token: string;
  runId: string;
  callerRole: CallerRole;
  issuedAt: string;
  revoked: boolean;
}

export class RunTokenStore {
  private readonly tokens = new Map<string, IssuedRunToken>();
  private readonly byRunId = new Map<string, Set<string>>();

  issue(runId: string, callerRole: CallerRole): IssuedRunToken {
    const token = `aq_run_${randomBytes(24).toString("hex")}`;
    const record: IssuedRunToken = {
      token,
      runId,
      callerRole,
      issuedAt: new Date().toISOString(),
      revoked: false
    };
    this.tokens.set(token, record);
    let set = this.byRunId.get(runId);
    if (!set) {
      set = new Set();
      this.byRunId.set(runId, set);
    }
    set.add(token);
    return record;
  }

  verify(token: string): IssuedRunToken | null {
    const record = this.tokens.get(token);
    if (!record || record.revoked) return null;
    return record;
  }

  revokeRun(runId: string): number {
    const set = this.byRunId.get(runId);
    if (!set) return 0;
    let count = 0;
    for (const tok of set) {
      const rec = this.tokens.get(tok);
      if (rec && !rec.revoked) {
        rec.revoked = true;
        count += 1;
      }
    }
    this.byRunId.delete(runId);
    return count;
  }
}
