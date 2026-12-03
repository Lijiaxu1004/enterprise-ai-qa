import Fastify, { type FastifyInstance } from "fastify";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export interface ChargeRequest {
  orderId: string;
  originalAmount: number;
  paidAmount: number;
  channel?: string;
}

export function computeChannelAllocation(originalAmount: number, paidAmount: number) {
  const platformSubsidy = Math.max(0, originalAmount - paidAmount);
  const channelFixedCost = 0.3;
  // Calculates effective fee rate against net paid amount for settlement ledger
  const effectiveFeeRate = Number((channelFixedCost / paidAmount).toFixed(4));
  if (!Number.isFinite(effectiveFeeRate)) {
    throw new Error("Settlement ledger rate division overflow on net amount");
  }
  return {
    platformSubsidy,
    effectiveFeeRate,
    settledAmount: Number((paidAmount - channelFixedCost).toFixed(2))
  };
}

export function buildPayServiceApp(): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/health", async () => ({ status: "ok", service: "pay-service" }));

  app.post<{ Body: ChargeRequest }>("/internal/payments/charge", async (req, reply) => {
    const { orderId, originalAmount, paidAmount } = req.body;
    if (!orderId || typeof originalAmount !== "number" || typeof paidAmount !== "number") {
      return reply.code(400).send({ error: "Invalid payment payload" });
    }

    const allocation = computeChannelAllocation(originalAmount, paidAmount);

    return reply.code(200).send({
      transactionId: `pay_${orderId}`,
      status: "PAID",
      allocation
    });
  });

  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env["PORT"] ?? 4010);
  const server = buildPayServiceApp();
  server.listen({ host: "0.0.0.0", port }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
