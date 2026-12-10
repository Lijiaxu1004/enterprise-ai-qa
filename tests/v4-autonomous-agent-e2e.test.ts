import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type FixTicketPayload } from "@ai-qa/contracts";
import {
  FixerRunner,
  LocalScopedToolboxRunner,
  ReActCodingAgentAdapter
} from "@ai-qa/fixer-agent";
import {
  GatewayBudgetExceededError,
  type ModelGatewayClient,
  ReActAgentLoop,
  ToolPermissionDeniedError,
  ToolRegistry
} from "@ai-qa/persona-engine";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("V4.0 Autonomous ReAct Agent & Repo-Investigating Fixer E2E", () => {
  it("enforces mode-based tool isolation (L1 cannot see or invoke L2/L3 source tools)", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "browser_observe",
      description: "Observe black-box DOM",
      requiredMode: "L1",
      inputSchema: z.object({}),
      execute: async () => ({ url: "http://localhost:3000" })
    });
    registry.register({
      name: "read_repo_file",
      description: "Read source file",
      requiredMode: "L2",
      inputSchema: z.object({ file: z.string() }),
      execute: async () => ({ content: "secret" })
    });
    registry.register({
      name: "run_whitelisted_verify",
      description: "Run verify command",
      requiredMode: "L3",
      inputSchema: z.object({ command: z.string() }),
      execute: async () => ({ exit_code: 0 })
    });

    expect(registry.describeAllowedTools("L1").map((t) => t.name)).toEqual(["browser_observe"]);
    expect(registry.describeAllowedTools("L2").map((t) => t.name)).toEqual([
      "browser_observe",
      "read_repo_file"
    ]);
    expect(registry.describeAllowedTools("L3").map((t) => t.name)).toEqual([
      "browser_observe",
      "read_repo_file",
      "run_whitelisted_verify"
    ]);

    await expect(
      registry.invoke("L1", "read_repo_file", { file: "src/app.ts" })
    ).rejects.toBeInstanceOf(ToolPermissionDeniedError);
  });

  it("triggers loop_breaker on 3 identical tool calls and propagates HTTP 402 budget exceeded", async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "ping",
      description: "Ping",
      requiredMode: "L1",
      inputSchema: z.object({ id: z.number() }),
      execute: async ({ id }) => ({ pong: id })
    });

    const loopGw: ModelGatewayClient = {
      async complete() {
        return {
          text: JSON.stringify({
            thought: "keep calling same tool",
            action: "tool_call",
            tool_name: "ping",
            tool_args: { id: 1 }
          }),
          usage: { inputTokens: 10, outputTokens: 10 },
          costUsd: 0.001,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };

    const loop = new ReActAgentLoop(loopGw);
    const res = await loop.run({
      tier: "fast",
      mode: "L1",
      systemPrompt: "sys",
      initialObjective: "obj",
      registry,
      finalSchema: z.object({ done: z.boolean() }),
      maxIterations: 8
    });
    expect(res.stopReason).toBe("loop_breaker");
    expect(res.trace).toHaveLength(3);

    const budgetGw: ModelGatewayClient = {
      async complete() {
        throw new GatewayBudgetExceededError("run_402", 2.1, 2.0);
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };
    await expect(
      new ReActAgentLoop(budgetGw).run({
        tier: "fast",
        mode: "L1",
        systemPrompt: "sys",
        initialObjective: "obj",
        registry,
        finalSchema: z.object({ done: z.boolean() })
      })
    ).rejects.toBeInstanceOf(GatewayBudgetExceededError);
  });

  it("investigates a 60-file repository via search_repo_code + read_repo_file and commits an L3 fix", async () => {
    const repoDir = createTempDir("v4-react-fix-");
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "qa-bot@example.com"], {
      cwd: repoDir,
      stdio: "pipe"
    });
    execFileSync("git", ["config", "user.name", "AI QA Bot"], {
      cwd: repoDir,
      stdio: "pipe"
    });

    // Create 60 decoy files exceeding single-shot 14KB truncation
    mkdirSync(join(repoDir, "src", "decoys"), { recursive: true });
    for (let i = 0; i < 60; i++) {
      writeFileSync(
        join(repoDir, "src", "decoys", `decoy_${String(i).padStart(2, "0")}.ts`),
        `export const decoy${i} = "${"x".repeat(400)}";\n`,
        "utf8"
      );
    }

    mkdirSync(join(repoDir, "src", "services"), { recursive: true });
    writeFileSync(
      join(repoDir, "src", "services", "discount.mjs"),
      "export function applyDiscount(price) {\n  return price + 10;\n}\n",
      "utf8"
    );
    writeFileSync(
      join(repoDir, "verify.mjs"),
      [
        'import { applyDiscount } from "./src/services/discount.mjs";',
        "if (applyDiscount(100) !== 80) {",
        '  console.error("Expected 80, got", applyDiscount(100));',
        "  process.exit(1);",
        "}",
        'console.log("DISCOUNT_OK");'
      ].join("\n"),
      "utf8"
    );

    execFileSync("git", ["add", "-A"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "chore: initial 60-file repo"], {
      cwd: repoDir,
      stdio: "pipe"
    });

    const observedToolCalls: string[] = [];
    let turn = 0;
    const scriptedGateway: ModelGatewayClient = {
      async complete(req) {
        turn += 1;
        const userJson = JSON.parse(String(req.messages[1]?.content ?? "{}")) as {
          history?: Array<{ tool?: string; observation?: { output?: { content?: string; matches?: Array<{ file: string }> } } }>;
        };
        if (turn === 1) {
          return {
            text: JSON.stringify({
              thought: "Search for applyDiscount across the 60-file repo",
              action: "tool_call",
              tool_name: "search_repo_code",
              tool_args: { query: "applyDiscount" }
            }),
            usage: { inputTokens: 50, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        if (turn === 2) {
          const matchedFile =
            userJson.history?.[0]?.observation?.output?.matches?.find((m) =>
              m.file.includes("discount")
            )?.file ?? "src/services/discount.mjs";
          return {
            text: JSON.stringify({
              thought: `Read ${matchedFile} to inspect implementation`,
              action: "tool_call",
              tool_name: "read_repo_file",
              tool_args: { file: matchedFile, startLine: 1, endLine: 20 }
            }),
            usage: { inputTokens: 60, outputTokens: 20 },
            costUsd: 0.001,
            latencyMs: 1,
            model: "mock",
            provider: "mock",
            usedFallback: false
          };
        }
        const readContent = userJson.history?.[1]?.observation?.output?.content ?? "";
        expect(readContent).toContain("return price + 10;");
        return {
          text: JSON.stringify({
            thought: "Found root cause in src/services/discount.mjs; submit minimal patch",
            action: "final",
            final_output: {
              action: "fixed",
              root_cause: "applyDiscount added 10 instead of applying 20% discount (price * 0.8).",
              edits: [
                {
                  file: "src/services/discount.mjs",
                  search: "return price + 10;",
                  replace: "return price * 0.8;"
                }
              ]
            }
          }),
          usage: { inputTokens: 80, outputTokens: 40 },
          costUsd: 0.002,
          latencyMs: 1,
          model: "mock",
          provider: "mock",
          usedFallback: false
        };
      },
      async embed() {
        return {
          vectors: [],
          model: "mock",
          provider: "mock",
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          latencyMs: 1
        };
      }
    };

    const toolbox = new LocalScopedToolboxRunner(repoDir, ["node verify.mjs"]);
    const agent = new ReActCodingAgentAdapter(scriptedGateway, {
      toolbox,
      onTraceStep: (t) => {
        if (t.toolName) observedToolCalls.push(t.toolName);
      }
    });

    const payload: FixTicketPayload = {
      schema_version: "1.0",
      run_id: "run_v4_test",
      round: 1,
      repair_scope: {
        writable_repo: "sample-shop",
        allowed_paths: ["src/**"],
        forbidden_paths: ["verify.mjs"],
        readonly_repos: []
      },
      tickets: [
        {
          ticket_id: "BUG-001",
          fingerprint: "fp_112233445566",
          severity: "P0",
          category: "wrong_result",
          title: "Discount calculation adds 10 instead of subtracting 20%",
          expected: "applyDiscount(100) === 80",
          actual: "applyDiscount(100) === 110",
          steps: [{ index: 0, action: "navigate", target: "/checkout", value: null }],
          evidence_summary: { screenshots: [], console_errors: [], network: [] },
          location_hint: { route: "/checkout" },
          previous_attempts: []
        }
      ]
    };

    const runner = new FixerRunner();
    const fixResult = await runner.runRound({
      mode: "L3",
      payload,
      writableRepoDir: repoDir,
      branchName: "ai-qa/fix-v4",
      codingAgent: agent,
      toolbox
    });

    expect(observedToolCalls).toEqual(["search_repo_code", "read_repo_file"]);
    expect(fixResult.per_ticket[0]?.action).toBe("fixed");
    expect(fixResult.commits).toHaveLength(1);
    expect(fixResult.verify).toEqual([{ command: "node verify.mjs", exit_code: 0 }]);
    expect(fixResult.scope_violations).toEqual([]);
    expect(readFileSync(join(repoDir, "src", "services", "discount.mjs"), "utf8")).toContain(
      "return price * 0.8;"
    );
  });
});
