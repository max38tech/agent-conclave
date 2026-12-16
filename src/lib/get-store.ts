import { notConfigured } from "./errors";
import { firebaseEnvPresent } from "./firebase-admin";
import { FirestoreStore } from "./firestore-store";
import { MemoryStore } from "./memory-store";
import type { Store } from "./store";

let cached: Store | null = null;

/**
 * Fail closed:
 * - MemoryStore only when CONCLAVE_STORE=memory AND not production.
 * - Otherwise Firebase env is required; without it every API returns 503.
 * There is no silent fallback and no open-auth mode.
 */
export function getStore(env: Record<string, string | undefined> = process.env): Store {
  if (cached) return cached;
  if (env.CONCLAVE_STORE === "memory") {
    if (env.NODE_ENV === "production") {
      throw notConfigured("CONCLAVE_STORE=memory is refused in production. Configure Firebase (docs/SETUP.md).");
    }
    cached = new MemoryStore();
    return cached;
  }
  if (!firebaseEnvPresent(env)) throw notConfigured();
  cached = new FirestoreStore();
  return cached;
}

export function backendConfigured(env: Record<string, string | undefined> = process.env): boolean {
  if (env.CONCLAVE_STORE === "memory") return env.NODE_ENV !== "production";
  return firebaseEnvPresent(env) && Boolean(env.ADMIN_EMAILS);
}
