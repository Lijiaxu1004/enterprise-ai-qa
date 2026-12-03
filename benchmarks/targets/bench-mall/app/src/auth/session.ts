import type { FastifyRequest } from "fastify";

export interface AuthenticatedUser {
  email: string;
  verifiedRealname: boolean;
}

const TOKEN_DIRECTORY: Record<string, AuthenticatedUser> = {
  "tok_buyer_default": { email: "buyer@mall.local", verifiedRealname: false },
  "tok_bob_default": { email: "bob@mall.local", verifiedRealname: true }
};

export function issueSessionToken(email: string): string {
  if (email === "buyer@mall.local") return "tok_buyer_default";
  if (email === "bob@mall.local") return "tok_bob_default";
  return `tok_dynamic_${Buffer.from(email).toString("hex")}`;
}

export function resolveSessionUser(req: FastifyRequest): AuthenticatedUser | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice("Bearer ".length).trim();
  if (TOKEN_DIRECTORY[token]) {
    return TOKEN_DIRECTORY[token]!;
  }
  if (token.startsWith("tok_dynamic_")) {
    const email = Buffer.from(token.slice("tok_dynamic_".length), "hex").toString("utf8");
    return { email, verifiedRealname: false };
  }
  return null;
}
