import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { type AiQaConfig, validateComposeSecurity } from "@ai-qa/contracts";

export class UnsafeComposeError extends Error {
  constructor(public readonly violations: string[]) {
    super(`Docker Compose security check failed:\n- ${violations.join("\n- ")}`);
    this.name = "UnsafeComposeError";
  }
}

export interface SandboxOverrideOptions {
  runId: string;
  baseComposeYaml: string;
  aiQaConfig: AiQaConfig;
  defaultCpuLimit?: string | undefined;
  defaultMemoryLimit?: string | undefined;
  createdAtIso?: string | undefined;
}

export interface GeneratedSandboxOverride {
  projectName: string;
  sandboxNetworkName: string;
  serviceNames: string[];
  overrideYaml: string;
}

export function sanitizeRunIdentifier(runId: string): string {
  return runId.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
}

/**
 * 子规格 04 第 2.2 节：生成与被测项目 Compose 叠加的安全覆盖文件。
 * 强制剥离端口映射、接入 internal 断网网络、施加资源上限、注入管理标签与 env_overrides。
 */
export function generateSandboxOverrideCompose(
  options: SandboxOverrideOptions
): GeneratedSandboxOverride {
  const security = validateComposeSecurity(options.baseComposeYaml);
  if (!security.safe) {
    throw new UnsafeComposeError(security.violations);
  }

  const parsed = parseYaml(options.baseComposeYaml) as {
    services?: Record<string, unknown>;
  };
  const serviceNames = Object.keys(parsed.services ?? {});
  if (serviceNames.length === 0) {
    throw new UnsafeComposeError(["Compose file defines zero services"]);
  }

  const safeId = sanitizeRunIdentifier(options.runId);
  const projectName = `aiqa_${safeId}`;
  const sandboxNetworkName = `aiqa_${safeId}_sbx`;
  const createdAt = options.createdAtIso ?? new Date().toISOString();
  const cpuLimit = options.defaultCpuLimit ?? "2.0";
  const memLimit = options.defaultMemoryLimit ?? "2G";

  const overrideServices: Record<string, unknown> = {};
  for (const svcName of serviceNames) {
    overrideServices[svcName] = {
      ports: [],
      networks: ["sandbox_net"],
      labels: {
        "ai-qa.managed": "true",
        "ai-qa.run": options.runId,
        "ai-qa.created_at": createdAt
      },
      deploy: {
        resources: {
          limits: {
            cpus: cpuLimit,
            memory: memLimit
          }
        }
      },
      ...(options.aiQaConfig.sandbox.env_overrides &&
      Object.keys(options.aiQaConfig.sandbox.env_overrides).length > 0
        ? { environment: { ...options.aiQaConfig.sandbox.env_overrides } }
        : {})
    };
  }

  const overrideDoc = {
    services: overrideServices,
    networks: {
      sandbox_net: {
        name: sandboxNetworkName,
        external: true
      }
    }
  };

  // Use Compose v2 !reset tag for ports and networks so base compose host ports are completely dropped
  const rawYaml = stringifyYaml(overrideDoc);
  const overrideYaml = rawYaml
    .replace(/^(\s+)ports:\s*\[\]/gm, "$1ports: !reset []")
    .replace(/^(\s+)networks:\r?\n(\s+)- sandbox_net/gm, "$1networks: !reset\n$2- sandbox_net");

  return {
    projectName,
    sandboxNetworkName,
    serviceNames,
    overrideYaml
  };
}
