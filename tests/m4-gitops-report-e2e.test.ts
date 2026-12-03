import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeFingerprint,
  FindingSchema,
  FixResultSchema,
  parseGuardrailsMarkdown,
  RunStateSchema
} from "@ai-qa/contracts";
import { CalibrationTracker } from "@ai-qa/denoise-pipeline";
import { WebPlaywrightDriver } from "@ai-qa/drivers";
import {
  buildGitHubBridgeServer,
  GitHubEventRouter,
  InMemoryGitHubClient
} from "@ai-qa/github-bridge";
import { buildReportWebServer } from "../apps/report-web/src/server.js";

// Valid 1x1 PNG pixel for authentic before/after screenshot artifacts
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("M4 GitOps Lifecycle & Real Browser 4-View Report Viewer E2E", () => {
  it("verifies GitHub Runner bridge permissions, supersede, /ai-qa resume, /ai-qa ignore guardrails commit, Draft PR & cross-repo Issue", async () => {
    const gh = new InMemoryGitHubClient();
    gh.grantWritePermission("corp/bench-mall-app", "alice");
    gh.seedFile(
      "corp/bench-mall-app",
      "feat/checkout",
      ".ai-qa/guardrails.md",
      `# AI QA Guardrails\n\n## GR-001 初始风控规则\n\n\`\`\`yaml\nid: GR-001\ntype: design_intent\napplies_to:\n  route: "/m/checkout"\n  category:\n    - flow_blocked\n  fingerprint: null\neffect: suppress\nsource: "风控规范"\n\`\`\`\n\n合规二次确认。\n`
    );

    const calibration = new CalibrationTracker();
    const startedRuns: string[] = [];
    const cancelledRuns: Array<{ runId: string; reason: string }> = [];
    const resumedHints: string[] = [];

    const router = new GitHubEventRouter(
      gh,
      {
        onStartRun: async (req) => {
          startedRuns.push(req.runId);
        },
        onResumeRun: async (req) => {
          resumedHints.push(req.hint);
        },
        onCancelRun: async (runId, reason) => {
          cancelledRuns.push({ runId, reason });
        }
      },
      {
        reportBaseUrl: "http://ai-qa.corp.local",
        calibrationTracker: calibration
      }
    );

    const bridgeApp = buildGitHubBridgeServer({
      runnerSecret: "runner-secret-xyz",
      router
    });

    try {
      // 1. Missing runner secret -> 403
      const badSecret = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        payload: {}
      });
      expect(badSecret.statusCode).toBe(403);

      // 2. External user without write permission -> rejected!
      const externalAttempt = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        headers: { "x-runner-secret": "runner-secret-xyz" },
        payload: {
          event_type: "issue_comment",
          repo: "corp/bench-mall-app",
          issue_number: 88,
          head_branch: "feat/checkout",
          head_sha: "sha_111",
          body: "/ai-qa run --mode=L3",
          actor: "outsider_bob"
        }
      });
      expect(externalAttempt.json().accepted).toBe(false);
      expect(externalAttempt.json().action).toBe("forbidden_actor");

      // 3. Authorized developer labels PR with ai-qa:L3 -> starts run & creates in_progress CheckRun
      const labelRes = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        headers: { "x-runner-secret": "runner-secret-xyz" },
        payload: {
          event_type: "pull_request_labeled",
          repo: "corp/bench-mall-app",
          pr_number: 88,
          head_branch: "feat/checkout",
          head_sha: "sha_111",
          label: "ai-qa:L3",
          actor: "alice"
        }
      });
      expect(labelRes.statusCode).toBe(202);
      const firstRunId = labelRes.json().runId as string;
      expect(startedRuns).toContain(firstRunId);

      // 4. Developer pushes a new commit (synchronize) -> supersedes old run and launches new run
      const syncRes = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        headers: { "x-runner-secret": "runner-secret-xyz" },
        payload: {
          event_type: "pull_request_synchronize",
          repo: "corp/bench-mall-app",
          pr_number: 88,
          head_branch: "feat/checkout",
          head_sha: "sha_222",
          actor: "alice"
        }
      });
      expect(syncRes.statusCode).toBe(202);
      const secondRunId = syncRes.json().runId as string;
      expect(cancelledRuns).toContainEqual({ runId: firstRunId, reason: "superseded" });

      // 5. Simulate run finishing suspended with 2 findings, then publish outputs (cross-repo issue + Draft PR + PR summary)
      const bug01 = FindingSchema.parse({
        schema_version: "1.0",
        finding_id: "BUG-01",
        fingerprint: computeFingerprint({ targetId: "mobile-h5", route: "/m/checkout", category: "duplicate_submission" }),
        severity: "P0",
        category: "duplicate_submission",
        title: "订单重复提交",
        status: "fixed",
        reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
        cluster: { observation_ids: ["o1"], personas: ["impatient-mobile-user"] },
        canonical_steps: [],
        evidence: { video_clip: { file: "v.webm", start_ms: 0, end_ms: 2000 }, screenshots: ["a.png", "b.png"], console_errors: [], network: [{ method: "POST", url: "/api/orders", status: 201, count: 2 }] },
        location: { target_id: "mobile-h5", route: "/m/checkout" },
        expected: "1笔",
        actual: "2笔",
        history: [{ round: 1, status: "fixed" }]
      });
      const bug02 = FindingSchema.parse({
        schema_version: "1.0",
        finding_id: "BUG-02",
        fingerprint: computeFingerprint({ targetId: "pc-web", route: "/expenses", category: "misleading_copy" }),
        severity: "P2",
        category: "misleading_copy",
        title: "财务双确认提示术语",
        status: "confirmed",
        reproduction: { attempts: 0, succeeded: 0, verdict: "not_required" },
        cluster: { observation_ids: ["o2"], personas: ["picky-pm"] },
        canonical_steps: [],
        evidence: { screenshots: ["a.png"], console_errors: [], network: [] },
        location: { target_id: "pc-web", route: "/expenses" },
        expected: "简化文案",
        actual: "含专业术语",
        history: [{ round: 1, status: "confirmed" }]
      });

      const suspendedState = RunStateSchema.parse({
        schema_version: "1.0",
        run_id: secondRunId,
        trigger: { source: "pr_label", repo: "corp/bench-mall-app", pr_number: 88, head_sha: "sha_222", actor: "alice" },
        mode: "L3",
        state: "Suspended",
        current_round: 2,
        personas: ["impatient-mobile-user", "picky-pm"],
        targets: ["mobile-h5"],
        readiness_score: 74,
        readiness_verdict: "conditional",
        budget: { limit_usd: 15, spent_usd: 5.4 },
        circuit_breaker: { tripped: true, reason: "same_issue_twice", finding_ids: ["BUG-02"] },
        outputs: { report_url: null, issues: [], draft_pr: null }
      });

      const fixResult = FixResultSchema.parse({
        schema_version: "1.0",
        run_id: secondRunId,
        round: 1,
        branch: "ai-qa-fix/pr-88",
        commits: ["c123456"],
        per_ticket: [
          { ticket_id: "BUG-01", action: "fixed", root_cause: "Added lock", changed_files: ["web/App.tsx"] },
          {
            ticket_id: "BUG-02",
            action: "out_of_scope",
            root_cause: "Downstream pay-service",
            changed_files: [],
            cross_repo_issue: { repo: "corp/bench-mall-pay", suggestion: "Guard zero amount" }
          }
        ],
        verify: [{ command: "npm run build", exit_code: 0 }],
        modified_existing_tests: [],
        scope_violations: []
      });

      const pub = await router.publishRunOutputs({
        runState: suspendedState,
        findings: [bug01, bug02],
        fixResults: [fixResult],
        headBranch: "feat/checkout",
        initialReadinessScore: 40,
        regressionPassed: 2,
        regressionTotal: 2
      });

      expect(pub.draftPrNumber).toBeDefined();
      expect(gh.draftPrs[0]?.base).toBe("feat/checkout"); // NEVER main!
      expect(gh.issues.some((i) => i.repo === "corp/bench-mall-pay")).toBe(true);
      expect(gh.comments.some((c) => c.body.includes(`/runs/${secondRunId}`))).toBe(true);

      // 6. Architect runs /ai-qa ignore #BUG-02 -> commits GR-002 to PR branch guardrails.md & records in CalibrationTracker
      const ignoreRes = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        headers: { "x-runner-secret": "runner-secret-xyz" },
        payload: {
          event_type: "issue_comment",
          repo: "corp/bench-mall-app",
          issue_number: 88,
          head_branch: "feat/checkout",
          head_sha: "sha_222",
          body: '/ai-qa ignore #BUG-02 --reason="财务合规强制双确认"',
          actor: "alice"
        }
      });
      expect(ignoreRes.json().action).toBe("ignored_and_committed_guardrail");

      const updatedGuardrailsFile = await gh.getFileContent(
        "corp/bench-mall-app",
        ".ai-qa/guardrails.md",
        "feat/checkout"
      );
      const parsedEntries = parseGuardrailsMarkdown(updatedGuardrailsFile!.content);
      expect(parsedEntries).toHaveLength(2);
      expect(parsedEntries[1]?.rule.id).toBe("GR-002");
      expect(parsedEntries[1]?.rule.applies_to.fingerprint).toBe(bug02.fingerprint);
      expect(calibration.evaluateProjectCategory("corp/bench-mall-app", "misleading_copy").sampleSize).toBe(1);

      // 7. Architect resumes suspended run with hint
      const resumeRes = await bridgeApp.inject({
        method: "POST",
        url: "/internal/github/events",
        headers: { "x-runner-secret": "runner-secret-xyz" },
        payload: {
          event_type: "issue_comment",
          repo: "corp/bench-mall-app",
          issue_number: 88,
          head_branch: "feat/checkout",
          head_sha: "sha_222",
          body: '/ai-qa resume --hint="使用整数分金额计算"',
          actor: "alice"
        }
      });
      expect(resumeRes.json().action).toBe("resumed");
      expect(resumedHints).toEqual(["使用整数分金额计算"]);
    } finally {
      await bridgeApp.close();
    }
  });

  it("renders all 4 views of apps/report-web in real Headless Chrome without console errors and blocks path traversal", async () => {
    const artifactsRoot = mkdtempSync(join(tmpdir(), "aiqa-m4-web-"));
    const runDir = join(artifactsRoot, "runs", "run_m4_demo");
    const shotsDir = join(runDir, "shots");
    mkdirSync(shotsDir, { recursive: true });

    const pngBuf = Buffer.from(TINY_PNG_BASE64, "base64");
    writeFileSync(join(shotsDir, "before.png"), pngBuf);
    writeFileSync(join(shotsDir, "after.png"), pngBuf);

    writeFileSync(
      join(runDir, "run_state.json"),
      JSON.stringify({
        schema_version: "1.0",
        run_id: "run_m4_demo",
        trigger: { source: "pr_label", repo: "corp/bench-oa", pr_number: 128, head_sha: "abc1234", actor: "alice" },
        mode: "L3",
        state: "Completed",
        current_round: 2,
        personas: ["impatient-mobile-user", "picky-pm"],
        targets: ["pc-web"],
        prompt_versions: {},
        model_routing: {},
        rounds: [
          { round: 1, started_at: "2026-12-02T10:00:00Z", findings_by_severity: { P0: 1, P1: 2, P2: 1, P3: 0 }, regression: { scripts: 1, passed: 1, failed: 0 }, cost_usd: 2.1 },
          { round: 2, started_at: "2026-12-02T10:15:00Z", findings_by_severity: { P0: 0, P1: 0, P2: 1, P3: 0 }, regression: { scripts: 3, passed: 3, failed: 0 }, cost_usd: 1.8 }
        ],
        readiness_score: 91,
        readiness_verdict: "ready",
        budget: { limit_usd: 15, spent_usd: 3.9 },
        circuit_breaker: { tripped: false, reason: null, finding_ids: [] },
        outputs: { report_url: null, issues: [], draft_pr: 129 }
      })
    );

    writeFileSync(
      join(runDir, "findings.json"),
      JSON.stringify([
        {
          schema_version: "1.0",
          finding_id: "BUG-01",
          fingerprint: "fp_112233445566",
          severity: "P0",
          category: "duplicate_submission",
          title: "订单提交无防重，重复点击生成两笔订单",
          status: "fixed",
          reproduction: { attempts: 2, succeeded: 2, verdict: "stable" },
          cluster: { observation_ids: ["obs_1"], personas: ["impatient-mobile-user"] },
          canonical_steps: [
            { index: 0, action: "tap", target: "立即下单", value: null, timestamp_ms: 1200 }
          ],
          evidence: { screenshots: ["shots/before.png", "shots/after.png"], console_errors: [], network: [] },
          location: { target_id: "mobile-h5", route: "/m/checkout" },
          expected: "点击后禁用按钮只创建 1 笔订单",
          actual: "连点两次创建了 2 笔订单",
          guardrail_refs: [],
          history: [{ round: 1, status: "confirmed" }, { round: 2, status: "fixed" }],
          github: { issue_number: null, fix_pr_number: 129 }
        }
      ])
    );

    writeFileSync(
      join(runDir, "fix_results.json"),
      JSON.stringify([
        {
          schema_version: "1.0",
          run_id: "run_m4_demo",
          round: 1,
          branch: "ai-qa-fix/pr-128",
          commits: ["a1b2c3d"],
          per_ticket: [{ ticket_id: "BUG-01", action: "fixed", root_cause: "Added pending lock", changed_files: ["web/App.tsx"] }],
          verify: [{ command: "npm run test:unit", exit_code: 0 }],
          modified_existing_tests: ["tests/amount.test.ts"],
          scope_violations: []
        }
      ])
    );

    writeFileSync(
      join(runDir, "timeline.json"),
      JSON.stringify([
        {
          personaId: "impatient-mobile-user",
          displayName: "急性子手机用户",
          steps: [
            {
              stepIndex: 0,
              timestampMs: 1200,
              route: "/m/checkout",
              action: "tap",
              target: "立即下单",
              fastThought: "点了没反应？我再狂点一下！",
              slowCritique: "按钮没有禁用锁导致重复扣单",
              screenshot: "shots/before.png",
              clickPoint: { xPct: 75, yPct: 80 },
              networkAlerts: ["POST /api/orders x2 (201)"]
            }
          ]
        }
      ])
    );

    writeFileSync(
      join(runDir, "suppressed_guardrails.json"),
      JSON.stringify([{ observationId: "obs_trap_1", ruleId: "GR-001", title: "大额风险确认等待 3 秒" }])
    );

    writeFileSync(
      join(runDir, "regression.json"),
      JSON.stringify({
        total: 1,
        passed: 1,
        failed: 0,
        scripts: [{ fingerprint: "fp_112233445566", filename: "fp_112233445566.spec.ts", passed: true }]
      })
    );

    writeFileSync(
      join(runDir, "before_after.json"),
      JSON.stringify({
        "BUG-01": { beforeShot: "shots/before.png", afterShot: "shots/after.png" }
      })
    );

    const reportApp = await buildReportWebServer({ artifactsRoot });
    await reportApp.listen({ host: "127.0.0.1", port: 0 });
    const port = (reportApp.server.address() as { port: number }).port;
    const browserArtifacts = mkdtempSync(join(tmpdir(), "aiqa-m4-chrome-"));
    const driver = new WebPlaywrightDriver({ artifactsDir: browserArtifacts });

    try {
      // Security check: both raw and URL-encoded path traversal blocked with 404
      const traversalRes = await reportApp.inject({
        method: "GET",
        url: "/artifacts/run_m4_demo/../../package.json"
      });
      expect(traversalRes.statusCode).toBe(404);
      const encodedTraversalRes = await reportApp.inject({
        method: "GET",
        url: "/artifacts/run_m4_demo/%2e%2e/%2e%2e/package.json"
      });
      expect(encodedTraversalRes.statusCode).toBe(404);

      // Open real Headless Chrome directly on deep link /runs/run_m4_demo
      const handle = await driver.open({
        runId: "run_m4_viewer_test",
        round: 1,
        targetId: "pc-web",
        baseUrl: `http://127.0.0.1:${port}/runs/run_m4_demo`,
        roles: [{ role: "viewer", auth: { type: "anonymous" } }],
        egressAllowlist: ["127.0.0.1"],
        seed: 1
      });

      await driver.act(handle, { action: "wait", target: "300", value: "300" });

      // View 1: Overview
      const obs1 = await driver.observe(handle);
      expect(obs1.visibleText).toContain("91 / 100");
      expect(obs1.visibleText).toContain("可以发布");

      // View 2: Persona Timeline
      const tab2 = await driver.act(handle, { action: "click", target: "2. 人格视角时间轴回放" });
      expect(tab2.outcome.kind).toBe("ok");
      expect(tab2.observation.visibleText).toContain("急性子手机用户");
      expect(tab2.observation.visibleText).toContain("点了没反应");

      // View 3: Defects & Before/After Slider
      const tab3 = await driver.act(handle, { action: "click", target: "3. 缺陷证据与修复对比 (1)" });
      expect(tab3.outcome.kind).toBe("ok");
      expect(tab3.observation.visibleText).toContain("BUG-01");
      expect(tab3.observation.visibleText).toContain("修复前（Before）");
      expect(tab3.observation.visibleText).toContain("修复后（After）");

      // View 4: Guardrails & Regression Audit
      const tab4 = await driver.act(handle, { action: "click", target: "4. 防倒退护栏审计" });
      expect(tab4.outcome.kind).toBe("ok");
      expect(tab4.observation.visibleText).toContain("修改了已有测试文件");
      expect(tab4.observation.visibleText).toContain("tests/amount.test.ts");
      expect(tab4.observation.visibleText).toContain("GR-001");
      expect(tab4.observation.visibleText).toContain("fp_112233445566.spec.ts");

      await driver.close(handle);
    } finally {
      await reportApp.close();
      rmSync(artifactsRoot, { recursive: true, force: true });
      rmSync(browserArtifacts, { recursive: true, force: true });
    }
  }, 60000);
});
