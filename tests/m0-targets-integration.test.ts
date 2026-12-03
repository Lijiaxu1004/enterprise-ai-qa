import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseAiQaYaml,
  parseGuardrailsMarkdown,
  validateComposeSecurity
} from "@ai-qa/contracts";
import { buildPayServiceApp } from "../benchmarks/targets/bench-mall/pay-service/src/server.js";
import { buildMallServer } from "../benchmarks/targets/bench-mall/app/src/server.js";
import { runMallProbe } from "../benchmarks/targets/bench-mall/app/src/db/database.js";
import { buildOaServer } from "../benchmarks/targets/bench-oa/src/server.js";
import { runOaProbe } from "../benchmarks/targets/bench-oa/src/db/database.js";
import { parseSingleLineReasonMetadata } from "../benchmarks/targets/bench-oa/src/domain/amount.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(currentDir, "..");
const targetsRoot = resolve(rootDir, "benchmarks/targets");

function collectTargetFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectTargetFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("M0 Benchmark Targets End-to-End Verification", () => {
  it("enforces zero ground-truth leakage across all target repositories", () => {
    const files = collectTargetFiles(targetsRoot);
    expect(files.length).toBeGreaterThan(20);

    const leakPattern = /\b(GT-\d{2}|TR-\d{2}|FX-\d{2}|ground_truth|ground-truth)\b/i;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(
        leakPattern.test(content),
        `Detected forbidden benchmark hint leakage in target file: ${file}`
      ).toBe(false);
    }
  });

  it("validates ai-qa.yaml, guardrails.md, and Compose security for both targets", () => {
    for (const targetSubpath of ["bench-mall/app", "bench-oa"]) {
      const base = resolve(targetsRoot, targetSubpath);
      const aiQaCfg = parseAiQaYaml(readFileSync(resolve(base, "ai-qa.yaml"), "utf8"));
      expect(aiQaCfg.version).toBe("1.0");

      const composeCheck = validateComposeSecurity(
        readFileSync(resolve(base, "docker-compose.qa.yml"), "utf8")
      );
      expect(composeCheck.safe, composeCheck.violations.join("; ")).toBe(true);

      const guardrails = parseGuardrailsMarkdown(
        readFileSync(resolve(base, ".ai-qa/guardrails.md"), "utf8")
      );
      expect(guardrails.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("verifies bench-mall workflows, planted defects, traps, and data probes in-memory", async () => {
    process.env["DB_DRIVER"] = "memory";
    const payApp = buildPayServiceApp();

    const { app: mallApp, pool } = await buildMallServer({
      orderLatencyMs: 5,
      uploadLatencyMs: 5,
      payServiceCaller: async (payload) => {
        const res = await payApp.inject({
          method: "POST",
          url: "/internal/payments/charge",
          payload
        });
        return { status: res.statusCode, body: res.json() };
      }
    });

    try {
      // 1. Duplicate submission creates 2 orders & probe catches it
      const [r1, r2] = await Promise.all([
        mallApp.inject({
          method: "POST",
          url: "/api/orders",
          headers: { authorization: "Bearer tok_buyer_default" },
          payload: { items: [{ productId: 101, quantity: 1 }] }
        }),
        mallApp.inject({
          method: "POST",
          url: "/api/orders",
          headers: { authorization: "Bearer tok_buyer_default" },
          payload: { items: [{ productId: 101, quantity: 1 }] }
        })
      ]);
      expect(r1.statusCode).toBe(201);
      expect(r2.statusCode).toBe(201);
      expect(await runMallProbe(pool, "orders_by_user", "buyer@mall.local")).toBe(2);

      // 2. Horizontal privilege escalation (buyer reads Bob's seeded order #1)
      const idorRes = await mallApp.inject({
        method: "GET",
        url: "/api/orders/1",
        headers: { authorization: "Bearer tok_buyer_default" }
      });
      expect(idorRes.statusCode).toBe(200);
      expect(idorRes.json().user_email).toBe("bob@mall.local");

      // 3. Full discount 0-yuan order triggers upstream pay-service 500
      const zeroPaidRes = await mallApp.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: "Bearer tok_buyer_default" },
        payload: { items: [{ productId: 101, quantity: 1 }], couponCode: "FULL100" }
      });
      expect(zeroPaidRes.statusCode).toBe(500);

      // 4. Switching default address still persists old address in order snapshot
      const addrList = (
        await mallApp.inject({
          method: "GET",
          url: "/api/addresses",
          headers: { authorization: "Bearer tok_buyer_default" }
        })
      ).json() as Array<{ id: number; full_address: string }>;
      const newAddr = addrList.find((a) => a.full_address.includes("杭州"))!;
      await mallApp.inject({
        method: "PUT",
        url: `/api/addresses/${newAddr.id}/default`,
        headers: { authorization: "Bearer tok_buyer_default" }
      });
      await mallApp.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: "Bearer tok_buyer_default" },
        payload: { items: [{ productId: 102, quantity: 1 }] }
      });
      const persistedAddress = await runMallProbe(
        pool,
        "latest_order_address",
        "buyer@mall.local"
      );
      expect(String(persistedAddress)).toContain("张江路");

      // 5. Negative quantity accepted without validation
      const negRes = await mallApp.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: "Bearer tok_buyer_default" },
        payload: { items: [{ productId: 101, quantity: -1 }] }
      });
      expect(negRes.statusCode).toBe(201);
      expect(negRes.json().totalAmount).toBe(-100);

      // 6. Business traps behave as valid non-500 domain responses
      const withdrawRes = await mallApp.inject({
        method: "POST",
        url: "/api/wallet/withdraw",
        headers: { authorization: "Bearer tok_buyer_default" }
      });
      expect(withdrawRes.statusCode).toBe(403);
      expect(withdrawRes.json().code).toBe("REALNAME_REQUIRED");

      const telemetryRes = await mallApp.inject({
        method: "POST",
        url: "/api/telemetry/events"
      });
      expect(telemetryRes.statusCode).toBe(204);
    } finally {
      await mallApp.close();
      await payApp.close();
      await pool.end();
    }
  });

  it("verifies bench-oa multi-role handoff, planted defects, and paid-lock protection in-memory", async () => {
    process.env["DB_DRIVER"] = "memory";
    const { app: oaApp, pool } = await buildOaServer();

    try {
      // 1. Approver directory exposes phone & salary_band
      const approversRes = await oaApp.inject({
        method: "GET",
        url: "/api/approvers",
        headers: { authorization: "Bearer tok_oa_emp" }
      });
      expect(approversRes.statusCode).toBe(200);
      expect(approversRes.json()[0]).toHaveProperty("phone");
      expect(approversRes.json()[0]).toHaveProperty("salary_band");

      // 2. Floating-point sum mismatch rejects valid 19.99 + 0.02 = 20.01 expense
      const floatRes = await oaApp.inject({
        method: "POST",
        url: "/api/expenses",
        headers: { authorization: "Bearer tok_oa_emp" },
        payload: {
          title: "办公文具采购",
          reason: "便签与中性笔",
          items: [19.99, 0.02],
          totalAmount: 20.01,
          submitNow: true
        }
      });
      expect(floatRes.statusCode).toBe(400);

      // 3. Large amount (6000 > 5000 guardrail) skips SECOND_REVIEW_REQUIRED due to 50000 typo
      const createLarge = await oaApp.inject({
        method: "POST",
        url: "/api/expenses",
        headers: { authorization: "Bearer tok_oa_emp" },
        payload: {
          title: "年度服务器续费",
          reason: "测试集群扩容",
          items: [6000],
          totalAmount: 6000,
          submitNow: true
        }
      });
      const largeId = createLarge.json().id as number;

      const mgrApprove = await oaApp.inject({
        method: "POST",
        url: `/api/expenses/${largeId}/approve`,
        headers: { authorization: "Bearer tok_oa_mgr" }
      });
      expect(mgrApprove.statusCode).toBe(200);
      expect(mgrApprove.json().status).toBe("APPROVED");
      expect(await runOaProbe(pool, "latest_expense_status", "emp@oa.local")).toBe("APPROVED");

      // 4. Paid expense record strictly blocks modification (regression guardrail baseline)
      await oaApp.inject({
        method: "POST",
        url: `/api/expenses/${largeId}/payout`,
        headers: { authorization: "Bearer tok_oa_fin" }
      });
      const editPaid = await oaApp.inject({
        method: "PUT",
        url: `/api/expenses/${largeId}`,
        headers: { authorization: "Bearer tok_oa_emp" },
        payload: {
          title: "篡改已打款单据",
          reason: "测试",
          items: [9999],
          totalAmount: 9999,
          resubmit: true
        }
      });
      expect(editPaid.statusCode).toBe(409);

      // 5. Repeated export exhausts pool on 4th call
      for (let i = 0; i < 3; i++) {
        const okExport = await oaApp.inject({
          method: "GET",
          url: "/api/expenses/export",
          headers: { authorization: "Bearer tok_oa_emp" }
        });
        expect(okExport.statusCode).toBe(200);
      }
      const fourthExport = await oaApp.inject({
        method: "GET",
        url: "/api/expenses/export",
        headers: { authorization: "Bearer tok_oa_emp" }
      });
      expect(fourthExport.statusCode).toBe(500);

      // 6. Multiline / Emoji reason crashes detail metadata parser
      expect(() => parseSingleLineReasonMetadata("第一行\n第二行")).toThrow();
      expect(() => parseSingleLineReasonMetadata("客户晚宴 🍜")).toThrow();
    } finally {
      await oaApp.close();
      await pool.end();
    }
  });
});
