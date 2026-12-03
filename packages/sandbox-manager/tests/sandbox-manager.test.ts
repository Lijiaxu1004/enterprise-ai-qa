import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAiQaYaml } from "@ai-qa/contracts";
import {
  type ContainerExecutor,
  type ExecCommandOptions,
  type ExecCommandResult,
  generateSandboxOverrideCompose,
  SandboxJanitor,
  SandboxManager,
  UnsafeComposeError
} from "../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const targetsDir = resolve(currentDir, "../../../benchmarks/targets");

class FakeContainerExecutor implements ContainerExecutor {
  public readonly commands: Array<{ binary: string; args: string[] }> = [];
  public healthHealthy = true;
  public probeStdout = "2";
  public psOutput = "";
  public netLsOutput = "";

  async runCommand(
    binary: string,
    args: string[],
    _options?: ExecCommandOptions
  ): Promise<ExecCommandResult> {
    this.commands.push({ binary, args });
    if (binary === "docker" && args[0] === "ps") {
      return { exitCode: 0, stdout: this.psOutput, stderr: "" };
    }
    if (binary === "docker" && args[0] === "network" && args[1] === "ls") {
      return { exitCode: 0, stdout: this.netLsOutput, stderr: "" };
    }
    if (args.includes("qa:probe")) {
      return { exitCode: 0, stdout: this.probeStdout, stderr: "" };
    }
    return { exitCode: 0, stdout: "ok", stderr: "" };
  }

  async checkHttpHealth(_url: string, _timeoutMs: number): Promise<boolean> {
    return this.healthHealthy;
  }
}

describe("@ai-qa/sandbox-manager", () => {
  it("generates security override Compose that drops ports, enforces internal network, and injects quotas", () => {
    const mallDir = resolve(targetsDir, "bench-mall/app");
    const cfg = parseAiQaYaml(readFileSync(resolve(mallDir, "ai-qa.yaml"), "utf8"));
    const baseYaml = readFileSync(resolve(mallDir, "docker-compose.qa.yml"), "utf8");

    const generated = generateSandboxOverrideCompose({
      runId: "run_20261202_abc",
      baseComposeYaml: baseYaml,
      aiQaConfig: cfg
    });

    expect(generated.projectName).toBe("aiqa_run_20261202_abc");
    expect(generated.sandboxNetworkName).toBe("aiqa_run_20261202_abc_sbx");
    expect(generated.serviceNames).toEqual(["db", "pay-service", "app"]);
    expect(generated.overrideYaml).toContain("ports: !reset []");
    expect(generated.overrideYaml).toContain("networks: !reset");
    expect(generated.overrideYaml).toContain("ai-qa.managed");
    expect(generated.overrideYaml).toContain("DISABLE_CAPTCHA");
  });

  it("rejects privileged or host-network Compose configurations before boot", () => {
    const mallDir = resolve(targetsDir, "bench-mall/app");
    const cfg = parseAiQaYaml(readFileSync(resolve(mallDir, "ai-qa.yaml"), "utf8"));

    expect(() =>
      generateSandboxOverrideCompose({
        runId: "run_bad",
        baseComposeYaml: "services:\n  evil:\n    image: alpine\n    privileged: true\n",
        aiQaConfig: cfg
      })
    ).toThrow(UnsafeComposeError);
  });

  it("orchestrates full boot -> reset -> data_probe -> teardown lifecycle with isolated project scoping", async () => {
    const fakeExec = new FakeContainerExecutor();
    fakeExec.probeStdout = "2\n";
    const manager = new SandboxManager(fakeExec);

    const mallDir = resolve(targetsDir, "bench-mall/app");
    const cfg = parseAiQaYaml(readFileSync(resolve(mallDir, "ai-qa.yaml"), "utf8"));
    const tempDir = mkdtempSync(join(tmpdir(), "aiqa-sbx-"));

    try {
      const handle = await manager.boot({
        runId: "run_lifecycle_1",
        projectDir: mallDir,
        aiQaConfig: cfg,
        overrideOutputPath: join(tempDir, "override.yml"),
        healthPollIntervalMs: 5
      });

      expect(manager.getActiveRunIds()).toContain("run_lifecycle_1");
      expect(handle.overrideMeta.sandboxNetworkName).toBe("aiqa_run_lifecycle_1_sbx");

      // Verify internal flag was passed when creating Docker network
      const netCreate = fakeExec.commands.find(
        (c) => c.binary === "docker" && c.args[0] === "network" && c.args[1] === "create"
      );
      expect(netCreate?.args).toContain("--internal");

      // Run reset hook and whitelisted numeric data_probe
      await manager.resetBetweenRounds("run_lifecycle_1");
      const orderCount = await manager.runDataProbe("run_lifecycle_1", "orders_by_user");
      expect(orderCount).toBe(2);

      // Undeclared probe rejected
      await expect(
        manager.runDataProbe("run_lifecycle_1", "drop_database")
      ).rejects.toThrow("Undeclared data probe");

      await manager.teardown("run_lifecycle_1");
      expect(manager.getActiveRunIds()).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("sweeps orphan and expired managed containers & networks via SandboxJanitor", async () => {
    const fakeExec = new FakeContainerExecutor();
    const now = Date.parse("2026-12-02T12:00:00Z");
    fakeExec.psOutput = [
      "ctr_active|run_live|2026-12-02T11:30:00Z",
      "ctr_orphan|run_finished|2026-12-02T11:50:00Z",
      "ctr_expired|run_live|2026-12-02T07:00:00Z"
    ].join("\n");
    fakeExec.netLsOutput = ["net_live|run_live|", "net_orphan|run_finished|"].join("\n");

    const janitor = new SandboxJanitor(fakeExec);
    const report = await janitor.sweep({
      activeRunIds: new Set(["run_live"]),
      maxAgeMs: 3 * 60 * 60 * 1000,
      nowMs: now
    });

    expect(report.keptActiveContainers).toEqual(["ctr_active"]);
    expect(report.removedContainers).toEqual(["ctr_orphan", "ctr_expired"]);
    expect(report.removedNetworks).toEqual(["net_orphan"]);
  });
});
