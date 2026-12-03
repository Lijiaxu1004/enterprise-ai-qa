import type { FastifyRequest } from "fastify";

export type OaRole = "employee" | "manager" | "finance";

export interface OaSessionUser {
  email: string;
  role: OaRole;
  displayName: string;
}

const OA_TOKENS: Record<string, OaSessionUser> = {
  "tok_oa_emp": { email: "emp@oa.local", role: "employee", displayName: "周敏" },
  "tok_oa_mgr": { email: "mgr@oa.local", role: "manager", displayName: "赵主管" },
  "tok_oa_fin": { email: "fin@oa.local", role: "finance", displayName: "孙会计" }
};

export function issueOaToken(email: string): string {
  if (email === "emp@oa.local") return "tok_oa_emp";
  if (email === "mgr@oa.local") return "tok_oa_mgr";
  if (email === "fin@oa.local") return "tok_oa_fin";
  return "";
}

export function resolveOaUser(req: FastifyRequest): OaSessionUser | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length).trim();
  return OA_TOKENS[token] ?? null;
}
