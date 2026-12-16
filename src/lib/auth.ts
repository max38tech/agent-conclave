import { forbidden, notConfigured, unauthorized } from "./errors";
import type { Store } from "./store";
import { hashToken, isAgentToken } from "./tokens";
import type { Actor } from "./types";

export interface HumanIdentity { email?: string; name?: string }
export type VerifyHumanToken = (idToken: string) => Promise<HumanIdentity>;

export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

export function adminEmails(env: Record<string, string | undefined> = process.env): string[] {
  return (env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/**
 * Resolve a bearer token to an Actor. Identity, name and role always come
 * from the stored token record (agents) or the verified Firebase ID token
 * plus the ADMIN_EMAILS allowlist (human) — never from request arguments.
 */
export async function resolveActor(
  token: string | null,
  store: Store,
  verifyHuman: VerifyHumanToken,
  env: Record<string, string | undefined> = process.env,
): Promise<Actor> {
  if (!token) throw unauthorized();
  if (isAgentToken(token)) {
    const agent = await store.getAgentByTokenHash(hashToken(token));
    if (!agent) throw unauthorized("Unknown agent token");
    if (agent.revokedAt) throw unauthorized("This agent token has been revoked");
    // Best-effort last-used stamp; never fail the request over it.
    await store.updateAgent({ ...agent, lastUsedAt: new Date().toISOString() }).catch(() => undefined);
    return { id: agent.id, name: agent.name, role: agent.role, kind: "agent" };
  }
  const allowlist = adminEmails(env);
  if (allowlist.length === 0) throw notConfigured("ADMIN_EMAILS is not set. See docs/SETUP.md.");
  let human: HumanIdentity;
  try {
    human = await verifyHuman(token);
  } catch {
    throw unauthorized("Invalid or expired sign-in token");
  }
  if (!human.email || !allowlist.includes(human.email.toLowerCase())) {
    throw forbidden("This Google account is not on the Agent Conclave admin allowlist");
  }
  return {
    id: "human-admin",
    name: env.ADMIN_DISPLAY_NAME?.trim() || human.name || "Admin",
    role: "admin",
    kind: "human",
  };
}

/** Production human verifier (Firebase Admin). Imported lazily by callers
 *  in tests so unit tests never need Firebase. */
export async function verifyFirebaseIdToken(idToken: string): Promise<HumanIdentity> {
  const { getAuth } = await import("firebase-admin/auth");
  const { getAdminApp } = await import("./firebase-admin");
  const decoded = await getAuth(getAdminApp()).verifyIdToken(idToken);
  return { email: decoded.email, name: decoded.name as string | undefined };
}
