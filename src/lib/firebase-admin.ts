import { Firestore } from "@google-cloud/firestore";
import { getVercelOidcToken } from "@vercel/oidc";
import { getApps, initializeApp, type App, type Credential } from "firebase-admin/app";
import { ExternalAccountClient, type AuthClient } from "google-auth-library";
import { notConfigured } from "./errors";

/**
 * Keyless production auth: Vercel OIDC -> Google Cloud Workload Identity
 * Federation -> short-lived impersonated service-account token.
 *
 * There is deliberately NO service-account private-key path. The iteratori.io
 * organization policy blocks key creation, and a long-lived key is exactly
 * what this design avoids. The four GCP_* values below are non-secret
 * identifiers (see docs/SETUP.md); the trust boundary is the workload
 * identity provider's issuer/audience/attribute condition plus the exact
 * subject principal granted roles/iam.workloadIdentityUser.
 *
 * Why Firestore is constructed directly instead of via firebase-admin:
 * firebase-admin's getFirestore() only accepts a certificate (private key)
 * or Application Default Credentials and throws `invalid-credential` for a
 * custom Credential. `@google-cloud/firestore` is the same client
 * firebase-admin wraps, and it accepts a google-auth-library `authClient`.
 * firebase-admin is still used for Auth ID-token verification.
 *
 * Token freshness: the AuthClient/Firestore/App objects are cached per warm
 * function instance, but no token string is. google-auth-library caches the
 * short-lived Google access token internally and, when it expires, calls
 * the subject-token supplier again — which calls getVercelOidcToken() at
 * that moment, reading the current request's x-vercel-oidc-token (or, in
 * local dev, VERCEL_OIDC_TOKEN). Never hoist a token value to module scope.
 */

export const KEYLESS_ENV_VARS = [
  "FIREBASE_PROJECT_ID",
  "GCP_PROJECT_NUMBER",
  "GCP_WORKLOAD_IDENTITY_POOL_ID",
  "GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID",
  "GCP_SERVICE_ACCOUNT_EMAIL",
] as const;

export interface KeylessConfig {
  projectId: string;
  projectNumber: string;
  poolId: string;
  providerId: string;
  serviceAccountEmail: string;
  /** Google's recommended default provider audience. The Vercel OIDC token
   *  is requested with this as its custom `aud`, so a token minted for this
   *  provider cannot be replayed at another one. */
  audience: string;
}

const clean = (v: string | undefined) => v?.trim() || undefined;

/** Parse + validate the non-secret keyless config. Returns null (fail
 *  closed) if anything is missing or malformed — never a partial config. */
export function keylessConfig(
  env: Record<string, string | undefined> = process.env,
): KeylessConfig | null {
  const projectId = clean(env.FIREBASE_PROJECT_ID);
  const projectNumber = clean(env.GCP_PROJECT_NUMBER);
  const poolId = clean(env.GCP_WORKLOAD_IDENTITY_POOL_ID);
  const providerId = clean(env.GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID);
  const serviceAccountEmail = clean(env.GCP_SERVICE_ACCOUNT_EMAIL);
  if (!projectId || !projectNumber || !poolId || !providerId || !serviceAccountEmail) return null;
  // Project NUMBER, not ID: the provider resource name requires digits.
  if (!/^\d+$/.test(projectNumber)) return null;
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(poolId) || !/^[a-z0-9][a-z0-9-]{2,31}$/.test(providerId)) return null;
  if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(serviceAccountEmail)) return null;
  return {
    projectId,
    projectNumber,
    poolId,
    providerId,
    serviceAccountEmail,
    audience:
      `https://iam.googleapis.com/projects/${projectNumber}/locations/global` +
      `/workloadIdentityPools/${poolId}/providers/${providerId}`,
  };
}

export function firebaseEnvPresent(env: Record<string, string | undefined> = process.env): boolean {
  return keylessConfig(env) !== null;
}

export type SubjectTokenSupplier = () => Promise<string>;

/** ExternalAccountClient options, exactly per Vercel's official GCP guide
 *  (custom/default-audience example). Exported for tests. */
export function externalAccountOptions(config: KeylessConfig, supplier?: SubjectTokenSupplier) {
  return {
    type: "external_account" as const,
    audience: config.audience,
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    service_account_impersonation_url:
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/` +
      `${config.serviceAccountEmail}:generateAccessToken`,
    subject_token_supplier: {
      // Called by google-auth-library on every token (re)exchange, so the
      // Vercel token always comes from the request being handled.
      getSubjectToken: supplier ?? (() => getVercelOidcToken({ audience: config.audience })),
    },
  };
}

export function createGoogleAuthClient(config: KeylessConfig, supplier?: SubjectTokenSupplier): AuthClient {
  const client = ExternalAccountClient.fromJSON(externalAccountOptions(config, supplier));
  if (!client) throw notConfigured("Keyless Google auth config was rejected. See docs/SETUP.md.");
  return client;
}

/** Adapt a google-auth-library client to firebase-admin's Credential
 *  interface ({ access_token, expires_in }). */
export function firebaseCredential(client: AuthClient): Credential {
  return {
    async getAccessToken() {
      const { token } = await client.getAccessToken();
      if (!token) throw new Error("Keyless Google auth returned no access token");
      const expiry = client.credentials.expiry_date;
      const expires_in = expiry ? Math.max(0, Math.floor((expiry - Date.now()) / 1000)) : 3600;
      return { access_token: token, expires_in };
    },
  };
}

let cachedClient: AuthClient | null = null;
let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;

function requireConfig(): KeylessConfig {
  const config = keylessConfig();
  if (!config) throw notConfigured();
  return config;
}

export function getGoogleAuthClient(): AuthClient {
  cachedClient ??= createGoogleAuthClient(requireConfig());
  return cachedClient;
}

export function getAdminApp(): App {
  if (cachedApp) return cachedApp;
  const existing = getApps()[0];
  if (existing) {
    cachedApp = existing;
    return existing;
  }
  const config = requireConfig();
  cachedApp = initializeApp({
    projectId: config.projectId,
    credential: firebaseCredential(getGoogleAuthClient()),
  });
  return cachedApp;
}

export function getFirestoreDb(): Firestore {
  cachedDb ??= new Firestore({
    projectId: requireConfig().projectId,
    authClient: getGoogleAuthClient(),
  });
  return cachedDb;
}
