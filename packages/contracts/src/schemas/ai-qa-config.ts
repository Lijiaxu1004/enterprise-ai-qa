import { z } from "zod";
import { parse as parseYaml } from "yaml";

export const RunModeEnum = z.enum(["L1", "L2", "L3"]);
export type RunMode = z.infer<typeof RunModeEnum>;

export const DriverKindEnum = z.enum([
  "web-playwright",
  "h5-playwright",
  "api-critic",
  "mobile-app"
]);
export type DriverKind = z.infer<typeof DriverKindEnum>;

export const TargetConfigSchema = z.object({
  id: z.string().min(1),
  driver: DriverKindEnum,
  base_url: z.string().url(),
  viewport: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive()
    })
    .optional(),
  device: z.string().optional(),
  openapi_spec: z.string().optional(),
  api_exclude: z.array(z.string()).optional(),
  bridge_mocks: z.record(z.string(), z.unknown()).optional()
});
export type TargetConfig = z.infer<typeof TargetConfigSchema>;

export const AccountConfigSchema = z.object({
  role: z.string().min(1),
  username: z.string().min(1),
  password_env: z.string().min(1)
});
export type AccountConfig = z.infer<typeof AccountConfigSchema>;

export const DataProbeSchema = z.object({
  description: z.string().min(1),
  command: z.string().min(1),
  returns: z.enum(["number", "string", "boolean", "json"])
});
export type DataProbeConfig = z.infer<typeof DataProbeSchema>;

export const AiQaConfigSchema = z.object({
  version: z.literal("1.0"),
  project: z.object({
    name: z.string().min(1),
    default_mode: RunModeEnum.default("L2")
  }),
  sandbox: z.object({
    compose_file: z.string().min(1),
    healthcheck_urls: z.array(z.string().url()).min(1),
    startup_timeout_sec: z.number().int().positive().default(120),
    hooks: z
      .object({
        before_run: z.string().optional(),
        reset_between_rounds: z.string().optional(),
        after_run: z.string().optional()
      })
      .optional(),
    env_overrides: z.record(z.string(), z.string()).optional()
  }),
  targets: z.array(TargetConfigSchema).min(1),
  accounts: z.array(AccountConfigSchema).default([]),
  data_probes: z.record(z.string(), DataProbeSchema).optional(),
  business_guardrails: z.array(z.string().min(1)).default([]),
  repair: z
    .object({
      toolbox: z
        .object({
          service: z.string().min(1),
          workdir: z.string().default("/app")
        })
        .optional(),
      related_readonly_repos: z
        .array(
          z.object({
            repo: z.string().min(1),
            branch: z.string().default("main")
          })
        )
        .default([]),
      allowed_paths: z.array(z.string().min(1)).min(1),
      forbidden_paths: z.array(z.string().min(1)).default([]),
      verify_commands: z.array(z.string().min(1)).default([])
    })
    .optional(),
  limits: z
    .object({
      max_rounds: z.number().int().min(1).max(12).default(6),
      max_consecutive_same_issue: z.number().int().min(1).max(5).default(2),
      max_cost_usd: z.number().positive().default(15.0)
    })
    .default({
      max_rounds: 6,
      max_consecutive_same_issue: 2,
      max_cost_usd: 15.0
    })
});

export type AiQaConfig = z.infer<typeof AiQaConfigSchema>;

export function parseAiQaYaml(yamlText: string): AiQaConfig {
  const raw = parseYaml(yamlText);
  return AiQaConfigSchema.parse(raw);
}

const HIGH_RISK_CAPS = new Set([
  "SYS_ADMIN",
  "NET_ADMIN",
  "SYS_MODULE",
  "SYS_RAWIO",
  "SYS_PTRACE",
  "DAC_READ_SEARCH"
]);

export interface ComposeSecurityResult {
  safe: boolean;
  violations: string[];
}

/**
 * 子规格 04 第 1.3 节：启动沙箱前检查 docker-compose.qa.yml 是否包含越权或宿主机逃逸配置。
 */
export function validateComposeSecurity(composeYamlText: string): ComposeSecurityResult {
  const doc = parseYaml(composeYamlText) as Record<string, unknown> | null;
  const violations: string[] = [];

  if (!doc || typeof doc !== "object") {
    return { safe: false, violations: ["Invalid Docker Compose YAML structure"] };
  }

  const services = doc["services"];
  if (!services || typeof services !== "object") {
    return { safe: false, violations: ["Compose file must declare a services map"] };
  }

  for (const [svcName, svcRaw] of Object.entries(services as Record<string, unknown>)) {
    if (!svcRaw || typeof svcRaw !== "object") continue;
    const svc = svcRaw as Record<string, unknown>;

    if (svc["privileged"] === true) {
      violations.push(`Service "${svcName}" enables privileged: true`);
    }
    if (svc["network_mode"] === "host") {
      violations.push(`Service "${svcName}" uses network_mode: host`);
    }
    if (svc["pid"] === "host") {
      violations.push(`Service "${svcName}" uses pid: host`);
    }
    if (svc["ipc"] === "host") {
      violations.push(`Service "${svcName}" uses ipc: host`);
    }
    if (Array.isArray(svc["devices"]) && svc["devices"].length > 0) {
      violations.push(`Service "${svcName}" maps host devices`);
    }

    if (Array.isArray(svc["cap_add"])) {
      for (const cap of svc["cap_add"]) {
        const normalized = String(cap).toUpperCase().replace(/^CAP_/, "");
        if (HIGH_RISK_CAPS.has(normalized)) {
          violations.push(`Service "${svcName}" requests forbidden capability "${String(cap)}"`);
        }
      }
    }

    if (Array.isArray(svc["volumes"])) {
      for (const vol of svc["volumes"]) {
        const volStr = typeof vol === "string"
          ? vol
          : typeof vol === "object" && vol !== null && "source" in vol
            ? String((vol as Record<string, unknown>)["source"])
            : "";

        if (volStr.includes("docker.sock")) {
          violations.push(`Service "${svcName}" mounts docker.sock`);
        }
        const hostSource = volStr.split(":")[0] ?? "";
        if (
          hostSource.startsWith("/") ||
          /^[A-Za-z]:[\\/]/.test(hostSource) ||
          hostSource.includes("..")
        ) {
          violations.push(
            `Service "${svcName}" binds host path outside project root: "${volStr}"`
          );
        }
      }
    }
  }

  return {
    safe: violations.length === 0,
    violations
  };
}
