import { createHash, randomBytes } from "node:crypto";

export const AGENT_TOKEN_PREFIX = "ac_";

/** 32 random bytes (256 bits), base64url, prefixed so it can never be
 *  confused with a Firebase ID token (a JWT). Shown once at issuance. */
export function generateAgentToken(): string {
  return AGENT_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isAgentToken(token: string): boolean {
  return token.startsWith(AGENT_TOKEN_PREFIX);
}
