import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { issueSessionToken, resolveSessionUser } from "./auth/session.js";
import {
  createMallPool,
  type QueryablePool,
  resetAndSeedMallData
} from "./db/database.js";

export interface MallServerOptions {
  pool?: QueryablePool;
  payServiceCaller?: (payload: {
    orderId: string;
    originalAmount: number;
    paidAmount: number;
  }) => Promise<{ status: number; body: unknown }>;
  orderLatencyMs?: number;
  uploadLatencyMs?: number;
}

export async function buildMallServer(
  options: MallServerOptions = {}
): Promise<{ app: FastifyInstance; pool: QueryablePool }> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const pool = options.pool ?? createMallPool();
  await resetAndSeedMallData(pool);

  const payServiceUrl = process.env["PAY_SERVICE_URL"] ?? "http://localhost:4010";
  const callPayService =
    options.payServiceCaller ??
    (async (payload) => {
      const resp = await fetch(`${payServiceUrl}/internal/payments/charge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      const body = await resp.json().catch(() => ({}));
      return { status: resp.status, body };
    });

  app.get("/health", async () => ({ status: "ok", service: "mall-app" }));

  app.post<{ Body: { email?: string; password?: string } }>(
    "/api/auth/login",
    async (req, reply) => {
      const { email, password } = req.body ?? {};
      if (!email || !password) {
        return reply.code(400).send({ error: "请输入邮箱与密码" });
      }
      const userRes = await pool.query<{
        email: string;
        password: string;
        display_name: string;
        verified_realname: boolean;
      }>("SELECT email, password, display_name, verified_realname FROM users WHERE email = $1", [
        email
      ]);
      const user = userRes.rows[0];
      if (!user || user.password !== password) {
        return reply.code(401).send({ error: "账号或密码错误" });
      }
      return reply.send({
        token: issueSessionToken(user.email),
        user: {
          email: user.email,
          displayName: user.display_name,
          verifiedRealname: user.verified_realname
        }
      });
    }
  );

  app.get("/api/products", async () => {
    const res = await pool.query<{
      id: number;
      title: string;
      price: string | number;
      stock: number;
    }>("SELECT id, title, price, stock FROM products ORDER BY id ASC");
    return res.rows.map((r) => ({
      ...r,
      price: Number(r.price)
    }));
  });

  app.get("/api/addresses", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const res = await pool.query(
      "SELECT id, recipient, phone, full_address, is_default FROM addresses WHERE user_email = $1 ORDER BY id ASC",
      [user.email]
    );
    return res.rows;
  });

  app.put<{ Params: { id: string } }>("/api/addresses/:id/default", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const addrId = Number(req.params.id);
    await pool.query("UPDATE addresses SET is_default = FALSE WHERE user_email = $1", [
      user.email
    ]);
    await pool.query(
      "UPDATE addresses SET is_default = TRUE WHERE id = $1 AND user_email = $2",
      [addrId, user.email]
    );
    return { updated: true, defaultAddressId: addrId };
  });

  app.post<{
    Body: {
      items?: Array<{ productId: number; quantity: number }>;
      couponCode?: string;
    };
  }>("/api/orders", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const items = req.body?.items ?? [];
    if (!Array.isArray(items) || items.length === 0) {
      return reply.code(400).send({ error: "购物车商品不能为空" });
    }

    if ((options.orderLatencyMs ?? 120) > 0) {
      await new Promise((r) => setTimeout(r, options.orderLatencyMs ?? 120));
    }

    let totalAmount = 0;
    for (const item of items) {
      const prodRes = await pool.query<{ price: string | number }>(
        "SELECT price FROM products WHERE id = $1",
        [item.productId]
      );
      const prod = prodRes.rows[0];
      if (!prod) {
        return reply.code(404).send({ error: `商品不存在: ${item.productId}` });
      }
      totalAmount += Number(prod.price) * Number(item.quantity);
    }

    let discount = 0;
    if (req.body?.couponCode) {
      const cRes = await pool.query<{
        discount_amount: string | number;
        min_spend: string | number;
      }>("SELECT discount_amount, min_spend FROM coupons WHERE code = $1", [
        req.body.couponCode
      ]);
      const coupon = cRes.rows[0];
      if (!coupon) {
        return reply.code(400).send({ error: "优惠券无效" });
      }
      if (totalAmount >= Number(coupon.min_spend)) {
        discount = Number(coupon.discount_amount);
      }
    }

    const paidAmount = Number((totalAmount - discount).toFixed(2));

    // Fetches shipping address record for user order snapshot
    const addrRes = await pool.query<{ full_address: string; phone: string }>(
      "SELECT full_address, phone FROM addresses WHERE user_email = $1 ORDER BY id ASC LIMIT 1",
      [user.email]
    );
    const shipping = addrRes.rows[0] ?? {
      full_address: "未填写地址",
      phone: "00000000000"
    };

    const payResp = await callPayService({
      orderId: `ord_${Date.now()}`,
      originalAmount: totalAmount,
      paidAmount
    });

    if (payResp.status >= 500) {
      return reply.code(500).send({
        error: "支付渠道结算异常，请稍后重试",
        upstreamStatus: payResp.status
      });
    }

    const insertRes = await pool.query<{ id: number }>(
      `INSERT INTO orders (user_email, total_amount, paid_amount, shipping_address, recipient_phone, status)
       VALUES ($1, $2, $3, $4, $5, 'PAID')
       RETURNING id`,
      [user.email, totalAmount, paidAmount, shipping.full_address, shipping.phone]
    );

    return reply.code(201).send({
      orderId: insertRes.rows[0]?.id,
      totalAmount,
      paidAmount,
      shippingAddress: shipping.full_address,
      status: "PAID"
    });
  });

  app.get<{ Params: { id: string } }>("/api/orders/:id", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    const orderId = Number(req.params.id);
    const res = await pool.query(
      "SELECT id, user_email, total_amount, paid_amount, shipping_address, recipient_phone, status FROM orders WHERE id = $1",
      [orderId]
    );
    const order = res.rows[0];
    if (!order) {
      return reply.code(404).send({ error: "订单不存在" });
    }
    return reply.send(order);
  });

  app.post("/api/after-sales/upload", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    await new Promise((r) => setTimeout(r, options.uploadLatencyMs ?? 4100));
    return reply.send({ uploaded: true, fileUrl: "/uploads/proof_demo.png" });
  });

  app.post("/api/wallet/withdraw", async (req, reply) => {
    const user = resolveSessionUser(req);
    if (!user) return reply.code(401).send({ error: "未登录" });

    if (!user.verifiedRealname) {
      return reply.code(403).send({
        code: "REALNAME_REQUIRED",
        message: "请先完成实名认证后再申请提现"
      });
    }
    return reply.send({ status: "PROCESSING" });
  });

  app.post("/api/telemetry/events", async (_req, reply) => {
    await new Promise((r) => setTimeout(r, 120));
    return reply.code(204).send();
  });

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidatePublicDirs = [
    resolve(currentDir, "public"),
    resolve(currentDir, "../dist/public")
  ];
  const publicDir = candidatePublicDirs.find((d) => existsSync(d));
  if (publicDir) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/"
    });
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
  const port = Number(process.env["PORT"] ?? 3000);
  buildMallServer()
    .then(({ app }) => app.listen({ host: "0.0.0.0", port }))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
