import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import type {
  Action,
  ActionResult,
  Driver,
  DriverCapabilities,
  Observation,
  ObserveOptions,
  Outcome,
  RegressionScript,
  ReplayOptions,
  ReplayResult,
  ScriptMeta,
  SessionArtifacts,
  SessionHandle,
  SessionSpec,
  Step
} from "@ai-qa/contracts";
import { redactSensitiveText } from "../common/outcome-classifier.js";

export interface OpenApiEndpoint {
  method: string;
  path: string;
  summary: string;
}

export interface ApiCriticDriverOptions {
  artifactsDir: string;
  openapiPath?: string | undefined;
  roleTokens?: Record<string, string> | undefined;
  apiExclude?: string[] | undefined;
  maxRequestsPerSecond?: number | undefined;
}

interface ActiveApiSession {
  handle: SessionHandle;
  spec: SessionSpec;
  logFileAbs: string;
  logFileRel: string;
  startedAtMs: number;
  lastActionAtMs: number;
  stepCounter: number;
  lastStatus?: number | undefined;
  lastHeaders?: Record<string, string> | undefined;
  lastBodySnippet?: string | undefined;
  lastDurationMs?: number | undefined;
  blockedEgressUrls: Set<string>;
}

export interface SensitiveExposureHit {
  field: string;
  sample: string;
}

const SENSITIVE_KEY_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "cn_mobile_phone", regex: /"phone"\s*:\s*"1[3-9]\d{9}"/i },
  { name: "salary_band", regex: /"salary_band"\s*:\s*"[^"]+"/i },
  { name: "password_field", regex: /"(password|password_hash|passwordHash)"\s*:\s*"[^"]+"/i },
  { name: "stack_trace", regex: /"stack"\s*:\s*"[^"]*at\s+/i }
];

export function scanSensitiveFieldsInBody(rawBody: string): SensitiveExposureHit[] {
  const hits: SensitiveExposureHit[] = [];
  for (const pat of SENSITIVE_KEY_PATTERNS) {
    const m = rawBody.match(pat.regex);
    if (m) {
      hits.push({ field: pat.name, sample: m[0].slice(0, 60) });
    }
  }
  return hits;
}

export function loadOpenApiEndpoints(openapiPath: string): OpenApiEndpoint[] {
  const doc = parseYaml(readFileSync(openapiPath, "utf8")) as {
    paths?: Record<string, Record<string, { summary?: string }>>;
  };
  const endpoints: OpenApiEndpoint[] = [];
  for (const [pathStr, methods] of Object.entries(doc.paths ?? {})) {
    for (const [method, meta] of Object.entries(methods ?? {})) {
      const upper = method.toUpperCase();
      if (["GET", "POST", "PUT", "PATCH", "DELETE"].includes(upper)) {
        endpoints.push({
          method: upper,
          path: pathStr,
          summary: meta?.summary ?? ""
        });
      }
    }
  }
  return endpoints;
}

export class ApiCriticDriver implements Driver {
  public readonly kind = "api-critic" as const;
  private readonly options: ApiCriticDriverOptions;
  private readonly sessions = new Map<string, ActiveApiSession>();
  private readonly endpoints: OpenApiEndpoint[];

  constructor(options: ApiCriticDriverOptions) {
    this.options = options;
    this.endpoints = options.openapiPath ? loadOpenApiEndpoints(options.openapiPath) : [];
  }

  getDiscoveredEndpoints(): OpenApiEndpoint[] {
    return [...this.endpoints];
  }

  capabilities(): DriverCapabilities {
    return {
      visual: false,
      multiRole: true,
      networkThrottle: false,
      cpuThrottle: false,
      deviceEmulation: false,
      touch: false,
      clockControl: false,
      actions: ["api_call", "wait", "assert", "probe"]
    };
  }

  async open(spec: SessionSpec): Promise<SessionHandle> {
    const sessionId = `${spec.runId}_${spec.targetId}_r${spec.round}_${Date.now()}`;
    const apiDir = join(this.options.artifactsDir, "api");
    mkdirSync(apiDir, { recursive: true });
    const logFileAbs = join(apiDir, `${sessionId}.jsonl`);
    const logFileRel = relative(this.options.artifactsDir, logFileAbs).replace(/\\/g, "/");

    const activeRole = spec.roles[0]?.role ?? "anonymous";
    const handle: SessionHandle = {
      sessionId,
      driverKind: this.kind,
      targetId: spec.targetId,
      activeRole
    };

    const now = Date.now();
    this.sessions.set(sessionId, {
      handle,
      spec,
      logFileAbs,
      logFileRel,
      startedAtMs: now,
      lastActionAtMs: now,
      stepCounter: 0,
      blockedEgressUrls: new Set()
    });

    return handle;
  }

  async observe(h: SessionHandle, _opts?: ObserveOptions): Promise<Observation> {
    const session = this.requireSession(h.sessionId);
    return {
      url: session.spec.baseUrl,
      pendingRequests: 0,
      deltas: { console: [], network: [], dialogs: [], navigations: [] },
      timing: { sinceLastActionMs: Date.now() - session.lastActionAtMs },
      api: {
        ...(session.lastStatus !== undefined ? { lastStatus: session.lastStatus } : {}),
        ...(session.lastHeaders ? { lastHeaders: session.lastHeaders } : {}),
        ...(session.lastBodySnippet !== undefined
          ? { lastBodySnippet: session.lastBodySnippet }
          : {}),
        ...(session.lastDurationMs !== undefined
          ? { durationMs: session.lastDurationMs }
          : {})
      }
    };
  }

  async act(h: SessionHandle, action: Action): Promise<ActionResult> {
    const session = this.requireSession(h.sessionId);
    const stepIndex = session.stepCounter++;
    const tsMs = Date.now() - session.startedAtMs;
    const role = action.role ?? h.activeRole;

    if (action.action !== "api_call" || !action.apiRequest) {
      const obs = await this.observe(h);
      return {
        outcome: {
          kind: "driver_error",
          code: "action_not_supported",
          detail: `ApiCriticDriver requires api_call with apiRequest`
        },
        step: {
          index: stepIndex,
          role,
          action: action.action,
          target: action.target,
          value: action.value ?? null,
          timestamp_ms: tsMs
        },
        observation: obs
      };
    }

    const req = action.apiRequest;
    const fullUrl = new URL(req.path, session.spec.baseUrl).toString();
    const baseHost = new URL(session.spec.baseUrl).hostname;
    const reqHost = new URL(fullUrl).hostname;
    const allowedHosts = new Set([baseHost, ...session.spec.egressAllowlist]);

    if (!allowedHosts.has(reqHost)) {
      session.blockedEgressUrls.add(fullUrl);
      const obs = await this.observe(h);
      return {
        outcome: { kind: "env_error", code: "egress_blocked", detail: fullUrl },
        step: {
          index: stepIndex,
          role,
          action: "api_call",
          target: `${req.method.toUpperCase()} ${req.path}`,
          value: null,
          timestamp_ms: tsMs
        },
        observation: obs
      };
    }

    const headers: Record<string, string> = {
      ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(req.headers ?? {})
    };
    const roleToken = this.options.roleTokens?.[role];
    if (role !== "anonymous" && roleToken && !headers["authorization"] && !headers["Authorization"]) {
      headers["authorization"] = `Bearer ${roleToken}`;
    }

    const t0 = Date.now();
    const resp = await fetch(fullUrl, {
      method: req.method.toUpperCase(),
      headers,
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {})
    });
    const durationMs = Date.now() - t0;
    const rawText = await resp.text();
    const respHeaders: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      respHeaders[k] = v;
    });

    session.lastStatus = resp.status;
    session.lastHeaders = respHeaders;
    session.lastBodySnippet = rawText.slice(0, 2000);
    session.lastDurationMs = durationMs;
    session.lastActionAtMs = Date.now();

    const secrets = Object.values(this.options.roleTokens ?? {});
    const logEntry = {
      step: stepIndex,
      role,
      method: req.method.toUpperCase(),
      path: req.path,
      status: resp.status,
      durationMs,
      bodySnippet: redactSensitiveText(rawText.slice(0, 500), secrets)
    };
    appendFileSync(session.logFileAbs, JSON.stringify(logEntry) + "\n", "utf8");

    let outcome: Outcome = { kind: "ok" };
    if (resp.status >= 500) {
      outcome = {
        kind: "product_signal",
        signal: "http_5xx",
        detail: `${req.method.toUpperCase()} ${req.path} -> ${resp.status}`
      };
    }

    const obs: Observation = {
      url: fullUrl,
      pendingRequests: 0,
      deltas: {
        console: [],
        network: [{ method: req.method.toUpperCase(), url: req.path, status: resp.status, count: 1 }],
        dialogs: [],
        navigations: []
      },
      timing: { sinceLastActionMs: durationMs },
      api: {
        lastStatus: resp.status,
        lastHeaders: respHeaders,
        lastBodySnippet: session.lastBodySnippet,
        durationMs
      }
    };

    const step: Step = {
      index: stepIndex,
      role,
      action: "api_call",
      target: `${req.method.toUpperCase()} ${req.path}`,
      value: req.body !== undefined ? JSON.stringify(req.body) : null,
      timestamp_ms: tsMs
    };

    return { outcome, step, observation: obs };
  }

  /**
   * 辅助策略：并发重复提交探索（用于检验接口防重与连接池耗尽）。
   */
  async runConcurrentBurst(
    h: SessionHandle,
    action: Action,
    concurrency: number
  ): Promise<ActionResult[]> {
    const jobs = Array.from({ length: concurrency }, () => this.act(h, action));
    return Promise.all(jobs);
  }

  async replay(
    h: SessionHandle,
    steps: Step[],
    _opts: ReplayOptions
  ): Promise<ReplayResult> {
    let lastOutcome: Outcome = { kind: "ok" };
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      if (s.action !== "api_call") continue;
      const [method = "GET", ...pathParts] = s.target.split(" ");
      const path = pathParts.join(" ");
      const parsedBody = s.value ? (JSON.parse(s.value) as unknown) : undefined;

      const res = await this.act(h, {
        ...(s.role ? { role: s.role } : {}),
        action: "api_call",
        target: s.target,
        apiRequest: {
          method,
          path,
          ...(parsedBody !== undefined ? { body: parsedBody } : {})
        }
      });
      lastOutcome = res.outcome;
      if (res.outcome.kind === "driver_error" || res.outcome.kind === "env_error") {
        return {
          succeeded: false,
          failedStepIndex: i,
          healedCount: 0,
          outcome: res.outcome,
          finalObservation: res.observation
        };
      }
    }

    return {
      succeeded: true,
      failedStepIndex: null,
      healedCount: 0,
      outcome: lastOutcome,
      finalObservation: await this.observe(h)
    };
  }

  exportScript(steps: Step[], meta: ScriptMeta): RegressionScript {
    const payload = {
      meta,
      steps: steps
        .filter((s) => s.action === "api_call")
        .map((s) => {
          const [method = "GET", ...rest] = s.target.split(" ");
          return {
            role: s.role ?? "anonymous",
            method,
            path: rest.join(" "),
            body: s.value ? JSON.parse(s.value) : null
          };
        })
    };

    return {
      fingerprint: meta.fingerprint,
      driverKind: this.kind,
      format: "api-sequence-json",
      filename: `${meta.fingerprint}.api-regression.json`,
      content: JSON.stringify(payload, null, 2) + "\n"
    };
  }

  async close(h: SessionHandle): Promise<SessionArtifacts> {
    const session = this.sessions.get(h.sessionId);
    if (!session) {
      return {
        traces: [],
        videos: [],
        harFiles: [],
        screenshots: [],
        apiLogs: [],
        blockedEgressUrls: []
      };
    }
    this.sessions.delete(h.sessionId);
    return {
      traces: [],
      videos: [],
      harFiles: [],
      screenshots: [],
      apiLogs: [session.logFileRel],
      blockedEgressUrls: [...session.blockedEgressUrls]
    };
  }

  private requireSession(sessionId: string): ActiveApiSession {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`API session not found: ${sessionId}`);
    return s;
  }
}
