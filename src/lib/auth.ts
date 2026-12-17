import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTVerifyGetKey,
  type KeyInput,
} from "jose";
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
 * Server-side diagnostics for human sign-in failures. Firebase's error code
 * and message are the useful part (for example, an audience error names the
 * expected and actual project IDs, which are not secret). Never log the
 * submitted token or an email address, even if an upstream error echoes one.
 */
function logHumanVerificationFailure(error: unknown, token: string): void {
  const record = typeof error === "object" && error !== null
    ? error as { code?: unknown; message?: unknown }
    : {};
  const redact = (value: string) => value
    .split(token).join("[redacted-token]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-token]");
  const code = typeof record.code === "string" && record.code.trim()
    ? redact(record.code.trim())
    : "unknown";
  const message = typeof record.message === "string" && record.message.trim()
    ? redact(record.message.trim())
    : "Unknown verification error";
  console.error(`[auth] Human sign-in token verification failed (code: ${code}): ${message}`);
}

function logFirebaseProjectMismatch(env: Record<string, string | undefined>): void {
  const serverProjectId = env.FIREBASE_PROJECT_ID?.trim();
  const clientProjectId = env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
  if (serverProjectId && clientProjectId && serverProjectId !== clientProjectId) {
    console.error(
      "[auth] Firebase project ID mismatch: " +
      `FIREBASE_PROJECT_ID=${serverProjectId} ` +
      `NEXT_PUBLIC_FIREBASE_PROJECT_ID=${clientProjectId}`,
    );
  }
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
  logFirebaseProjectMismatch(env);
  let human: HumanIdentity;
  try {
    human = await verifyHuman(token);
  } catch (error) {
    logHumanVerificationFailure(error, token);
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

/**
 * Production human verifier: Firebase ID tokens verified directly with
 * `jose`, per Firebase's official third-party JWT verification docs
 * (https://firebase.google.com/docs/auth/admin/verify-id-tokens).
 *
 * firebase-admin is deliberately not used: on Vercel its Auth entry point
 * failed to load at all (ERR_REQUIRE_ESM through jwks-rsa, 2026-12-17), and
 * verification needs only Google's public keys plus the project ID. The
 * JWKS below is Google's JWK-set form of the securetoken keys those docs
 * name; createRemoteJWKSet caches them per warm instance and refetches on
 * rotation / unknown kid.
 *
 * No revocation check is performed — the same as the previous
 * verifyIdToken() default (checkRevoked=false). Firebase ID tokens live
 * about an hour, and the ADMIN_EMAILS allowlist is re-checked per request.
 */
export const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

/** Small allowance for clock skew between Google and this server. */
const CLOCK_TOLERANCE_SECONDS = 5;

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function firebaseJwks() {
  cachedJwks ??= createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
  return cachedJwks;
}

function invalidIdToken(message: string): Error {
  return Object.assign(new Error(message), { code: "auth/invalid-id-token" });
}

/** Verify against an injected key/resolver — exported so tests can use a
 *  locally generated RSA keypair with no network. */
export async function verifyFirebaseIdTokenWithKey(
  idToken: string,
  projectId: string,
  key: KeyInput | JWTVerifyGetKey,
): Promise<HumanIdentity> {
  const header = decodeProtectedHeader(idToken);
  if (header.alg !== "RS256") throw invalidIdToken('Firebase ID token "alg" must be RS256');
  if (typeof header.kid !== "string" || !header.kid.trim()) {
    throw invalidIdToken('Firebase ID token is missing a "kid"');
  }
  const { payload } = await jwtVerify(idToken, key, {
    algorithms: ["RS256"],
    audience: projectId,
    issuer: `https://securetoken.google.com/${projectId}`,
    requiredClaims: ["exp", "iat", "aud", "iss", "sub", "auth_time"],
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
  });
  // jose has checked the signature, alg, aud, iss and exp/iat timing.
  // Re-state the remaining Firebase constraints explicitly.
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw invalidIdToken('Firebase ID token "sub" must be a non-empty string');
  }
  for (const claim of ["iat", "auth_time"] as const) {
    const value = payload[claim];
    if (typeof value !== "number" || !Number.isFinite(value) || value > now + CLOCK_TOLERANCE_SECONDS) {
      throw invalidIdToken(`Firebase ID token "${claim}" must be in the past`);
    }
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= now - CLOCK_TOLERANCE_SECONDS) {
    throw invalidIdToken('Firebase ID token "exp" must be in the future');
  }
  return {
    email: typeof payload.email === "string" ? payload.email : undefined,
    name: typeof payload.name === "string" ? payload.name : undefined,
  };
}

export async function verifyFirebaseIdToken(idToken: string): Promise<HumanIdentity> {
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (!projectId) throw notConfigured("FIREBASE_PROJECT_ID is not set. See docs/SETUP.md.");
  return verifyFirebaseIdTokenWithKey(idToken, projectId, firebaseJwks());
}
