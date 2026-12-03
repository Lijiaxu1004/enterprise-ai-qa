import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeclaredTotalMatched } from "./domain/amount.js";
import { issueOaToken, resolveOaUser } from "./security/rbac.js";
import { createOaPool, type OaQueryablePool, resetAndSeedOaData } from "./db/database.js";

export async function buildOaServer(options: { pool?: OaQueryablePool } = {}): Promise<{
  app: FastifyInstance;
  pool: OaQueryablePool;
}> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const pool = options.pool ?? createOaPool();
  await resetAndSeedOaData(pool);

  // Dedicated export worker slots
  const maxExportSlots = 3;
  let activeExportLeases = 0;

  app.get("/health", async () => ({ status: "ok", service: "bench-oa" }));

  app.post<{ Body: { email?: string; password?: string } }>(
    "/api/auth/login",
    async (req, reply) => {
      const { email, password } = req.body ?? {};
      if (!email || !password) {
        return reply.code(400).send({ error: "请输入账号密码" });
      }
      const res = await pool.query<{
        email: string;
        password: string;
        display_name: string;
        role: string;
      }>("SELECT email, password, display_name, role FROM staff WHERE email = $1", [email]);
      const staff = res.rows[0];
      if (!staff || staff.password !== password) {
        return reply.code(401).send({ error: "用户名或密码不正确" });
      }
      return reply.send({
        token: issueOaToken(staff.email),
        user: {
          email: staff.email,
          displayName: staff.display_name,
          role: staff.role
        }
      });
    }
  );

  app.get("/api/approvers", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const res = await pool.query(
      "SELECT email, display_name, department, role, phone, salary_band FROM staff WHERE role IN ('manager', 'finance') ORDER BY email ASC"
    );
    return res.rows;
  });

  app.get("/api/expenses", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const res = await pool.query<{
      id: number;
      applicant_email: string;
      title: string;
      reason: string;
      items_json: string;
      total_amount: string | number;
      status: string;
      reject_comment: string | null;
    }>("SELECT id, applicant_email, title, reason, items_json, total_amount, status, reject_comment FROM expenses ORDER BY id DESC");

    return res.rows.map((r) => ({
      ...r,
      items: JSON.parse(r.items_json) as number[],
      total_amount: Number(r.total_amount)
    }));
  });

  app.post<{
    Body: {
      title?: string;
      reason?: string;
      items?: number[];
      totalAmount?: number;
      submitNow?: boolean;
    };
  }>("/api/expenses", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const { title, reason, items, totalAmount, submitNow } = req.body ?? {};
    if (!title || !reason || !Array.isArray(items) || items.length === 0 || typeof totalAmount !== "number") {
      return reply.code(400).send({ error: "请完整填写报销标题、事由与金额明细" });
    }

    if (!isDeclaredTotalMatched(items, totalAmount)) {
      return reply.code(400).send({
        error: "报销明细金额合计与申报总额不一致，请核对小数金额"
      });
    }

    const status = submitNow ? "SUBMITTED" : "DRAFT";
    const insertRes = await pool.query<{ id: number }>(
      `INSERT INTO expenses (applicant_email, title, reason, items_json, total_amount, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [user.email, title, reason, JSON.stringify(items), totalAmount, status]
    );

    return reply.code(201).send({
      id: insertRes.rows[0]?.id,
      status
    });
  });

  app.put<{
    Params: { id: string };
    Body: {
      title?: string;
      reason?: string;
      items?: number[];
      totalAmount?: number;
      resubmit?: boolean;
    };
  }>("/api/expenses/:id", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const expId = Number(req.params.id);
    const existingRes = await pool.query<{ status: string; applicant_email: string }>(
      "SELECT status, applicant_email FROM expenses WHERE id = $1",
      [expId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return reply.code(404).send({ error: "报销单不存在" });
    }
    if (existing.status === "PAID") {
      return reply.code(409).send({ error: "已打款归档单据严禁再次修改" });
    }
    if (existing.status !== "DRAFT" && existing.status !== "REJECTED") {
      return reply.code(409).send({ error: "当前单据审批流转中，不可编辑" });
    }

    const { title, reason, items, totalAmount, resubmit } = req.body ?? {};
    if (!title || !reason || !Array.isArray(items) || typeof totalAmount !== "number") {
      return reply.code(400).send({ error: "参数不完整" });
    }
    if (!isDeclaredTotalMatched(items, totalAmount)) {
      return reply.code(400).send({ error: "明细合计与申报总额不一致" });
    }

    const nextStatus = resubmit ? "SUBMITTED" : existing.status;
    await pool.query(
      `UPDATE expenses
       SET title = $1, reason = $2, items_json = $3, total_amount = $4, status = $5, reject_comment = NULL
       WHERE id = $6`,
      [title, reason, JSON.stringify(items), totalAmount, nextStatus, expId]
    );

    return reply.send({ id: expId, status: nextStatus });
  });

  app.delete<{ Params: { id: string } }>("/api/expenses/:id", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const expId = Number(req.params.id);
    const existingRes = await pool.query<{ status: string }>(
      "SELECT status FROM expenses WHERE id = $1",
      [expId]
    );
    const existing = existingRes.rows[0];
    if (!existing) return reply.code(404).send({ error: "报销单不存在" });
    if (existing.status !== "DRAFT") {
      return reply.code(409).send({ error: "仅允许删除草稿状态的报销单" });
    }

    await pool.query("DELETE FROM expenses WHERE id = $1", [expId]);
    return reply.send({ deleted: true });
  });

  app.post<{ Params: { id: string } }>("/api/expenses/:id/approve", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user || (user.role !== "manager" && user.role !== "finance")) {
      return reply.code(403).send({ error: "无审批权限" });
    }

    const expId = Number(req.params.id);
    const res = await pool.query<{ total_amount: string | number; status: string }>(
      "SELECT total_amount, status FROM expenses WHERE id = $1",
      [expId]
    );
    const exp = res.rows[0];
    if (!exp) return reply.code(404).send({ error: "报销单不存在" });

    const amount = Number(exp.total_amount);
    let nextStatus = "APPROVED";
    if (user.role === "manager" && amount > 50000) {
      nextStatus = "SECOND_REVIEW_REQUIRED";
    }

    await pool.query("UPDATE expenses SET status = $1 WHERE id = $2", [nextStatus, expId]);
    return reply.send({ id: expId, status: nextStatus });
  });

  app.post<{ Params: { id: string }; Body: { comment?: string } }>(
    "/api/expenses/:id/reject",
    async (req, reply) => {
      const user = resolveOaUser(req);
      if (!user || user.role !== "manager") {
        return reply.code(403).send({ error: "无驳回权限" });
      }
      const expId = Number(req.params.id);
      const comment = req.body?.comment ?? "请补充票据说明";
      await pool.query(
        "UPDATE expenses SET status = 'REJECTED', reject_comment = $1 WHERE id = $2",
        [comment, expId]
      );
      return reply.send({ id: expId, status: "REJECTED" });
    }
  );

  app.post<{ Params: { id: string } }>("/api/expenses/:id/payout", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user || user.role !== "finance") {
      return reply.code(403).send({ error: "仅财务人员可执行打款" });
    }
    const expId = Number(req.params.id);
    await pool.query("UPDATE expenses SET status = 'PAID' WHERE id = $1", [expId]);
    return reply.send({ id: expId, status: "PAID" });
  });

  app.get("/api/expenses/export", async (req, reply) => {
    const user = resolveOaUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    if (activeExportLeases >= maxExportSlots) {
      return reply.code(500).send({
        error: "Export connection pool exhausted"
      });
    }
    activeExportLeases += 1;

    const rowsRes = await pool.query<{ id: number; title: string; total_amount: string | number; status: string }>(
      "SELECT id, title, total_amount, status FROM expenses ORDER BY id ASC"
    );
    const csvLines = ["id,title,amount,status"];
    for (const r of rowsRes.rows) {
      csvLines.push(`${r.id},"${r.title}",${r.total_amount},${r.status}`);
    }
    return reply.header("content-type", "text/csv; charset=utf-8").send(csvLines.join("\n"));
  });

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidatePublicDirs = [
    resolve(currentDir, "public"),
    resolve(currentDir, "../dist/public")
  ];
  const publicDir = candidatePublicDirs.find((d) => existsSync(d));
  if (publicDir) {
    await app.register(fastifyStatic, { root: publicDir, prefix: "/" });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith("/api/")) {
        return reply.code(404).send({ error: "API route not found" });
      }
      return reply.sendFile("index.html");
    });
  }

  return { app, pool };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env["PORT"] ?? 3100);
  buildOaServer()
    .then(({ app }) => app.listen({ host: "0.0.0.0", port }))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
