import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { notConfigured } from "./errors";

export function firebaseEnvPresent(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY);
}

let cached: App | null = null;

export function getAdminApp(): App {
  if (cached) return cached;
  const existing = getApps()[0];
  if (existing) {
    cached = existing;
    return existing;
  }
  if (!firebaseEnvPresent()) throw notConfigured();
  cached = initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      // Vercel env values commonly carry literal \n sequences.
      privateKey: process.env.FIREBASE_PRIVATE_KEY!.replace(/\\n/g, "\n"),
    }),
  });
  return cached;
}
