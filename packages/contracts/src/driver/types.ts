import type { DriverKind } from "../schemas/ai-qa-config.js";
import type { Perturbation } from "../schemas/persona.js";
import type {
  ActionType,
  ConsoleEvidenceSchema,
  NetworkEvidenceSchema,
  ResolvedLocator,
  Step
} from "../schemas/observation-and-finding.js";
import type { z } from "zod";

export type ConsoleEntry = z.infer<typeof ConsoleEvidenceSchema>;
export type NetworkEntry = z.infer<typeof NetworkEvidenceSchema>;

export interface DriverCapabilities {
  visual: boolean;
  multiRole: boolean;
  networkThrottle: boolean;
  cpuThrottle: boolean;
  deviceEmulation: boolean;
  touch: boolean;
  clockControl: boolean;
  actions: ActionType[];
}

export type AuthStrategy =
  | { type: "storage_state"; file: string }
  | { type: "ui_login" }
  | { type: "token"; header: string; envVar: string }
  | { type: "anonymous" };

export interface RoleSession {
  role: string;
  auth: AuthStrategy;
}

export interface SessionSpec {
  runId: string;
  round: number;
  targetId: string;
  baseUrl: string;
  roles: RoleSession[];
  perturbation?: Perturbation;
  egressAllowlist: string[];
  seed: number;
  frozenClock?: string;
}

export interface SessionHandle {
  sessionId: string;
  driverKind: DriverKind;
  targetId: string;
  activeRole: string;
}

export interface ObserveOptions {
  includeScreenshot?: boolean;
  maxA11yTokens?: number;
}

export interface A11yNode {
  role: string;
  name: string;
  disabled?: boolean;
  value?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  children?: A11yNode[];
}

export interface ApiObservation {
  lastStatus?: number;
  lastHeaders?: Record<string, string>;
  lastBodySnippet?: string;
  durationMs?: number;
}

export interface Observation {
  url?: string;
  title?: string;
  screenshot?: string;
  a11yTree?: A11yNode[];
  visibleText?: string;
  pendingRequests: number;
  deltas: {
    console: ConsoleEntry[];
    network: NetworkEntry[];
    dialogs: string[];
    navigations: string[];
  };
  timing: {
    sinceLastActionMs: number;
    lastPaintMs?: number;
  };
  api?: ApiObservation;
}

export interface Action {
  role?: string;
  action: ActionType;
  target: string;
  value?: string | null;
  inputMode?: "replace" | "append" | "paste";
  apiRequest?: {
    method: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
  };
}

export type DriverErrorCode =
  | "locate_failed"
  | "action_not_supported"
  | "browser_crashed"
  | "model_timeout";

export type EnvErrorCode =
  | "sandbox_unhealthy"
  | "auth_expired"
  | "egress_blocked"
  | "probe_failed";

export type ProductSignal =
  | "http_5xx"
  | "console_error"
  | "uncaught_exception"
  | "blank_page"
  | "no_feedback_timeout"
  | "unexpected_dialog"
  | "navigation_loop"
  | "assert_failed";

export type Outcome =
  | { kind: "ok" }
  | { kind: "product_signal"; signal: ProductSignal; detail?: string }
  | { kind: "driver_error"; code: DriverErrorCode; detail?: string }
  | { kind: "env_error"; code: EnvErrorCode; detail?: string };

export interface ActionResult {
  outcome: Outcome;
  step: Step;
  resolved?: ResolvedLocator;
  observation: Observation;
}

export interface ReplayOptions {
  allowVisualHeal: boolean;
  perturbation?: Perturbation;
}

export interface ReplayResult {
  succeeded: boolean;
  failedStepIndex: number | null;
  healedCount: number;
  outcome: Outcome;
  finalObservation: Observation;
}

export interface ScriptMeta {
  findingId: string;
  fingerprint: string;
  title: string;
  runId: string;
  round: number;
}

export interface RegressionScript {
  fingerprint: string;
  driverKind: DriverKind;
  format: "playwright-ts" | "api-sequence-json";
  filename: string;
  content: string;
}

export interface SessionArtifacts {
  traces: string[];
  videos: string[];
  harFiles: string[];
  screenshots: string[];
  apiLogs: string[];
  blockedEgressUrls: string[];
}

export interface Driver {
  readonly kind: DriverKind;
  capabilities(): DriverCapabilities;
  open(spec: SessionSpec): Promise<SessionHandle>;
  observe(h: SessionHandle, opts?: ObserveOptions): Promise<Observation>;
  act(h: SessionHandle, action: Action): Promise<ActionResult>;
  replay(h: SessionHandle, steps: Step[], opts: ReplayOptions): Promise<ReplayResult>;
  exportScript(steps: Step[], meta: ScriptMeta): RegressionScript;
  close(h: SessionHandle): Promise<SessionArtifacts>;
}
