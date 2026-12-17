import { Firestore } from "@google-cloud/firestore";
import { getVercelOidcToken } from "@vercel/oidc";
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
 * firebase-admin is not a dependency at all: human ID tokens are verified
 * with `jose` against Google's public keys (see auth.ts). The filename is
 * kept for history; this module is only the keyless Google/Firestore client.
 *
 * Token freshness: the AuthClient/Firestore objects are cached per warm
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
  /** STS token-exchange `audience` parameter: full resource name WITHOUT
   *  scheme (`//iam.googleapis.com/projects/.../providers/...`). Google STS
   *  rejects the https:// form with invalid_request. */
  stsAudience: string;
  /** Vercel OIDC subject token's `aud` claim: Google's default provider
   *  audience WITH https://. With allowedAudiences empty Google accepts the
   *  canonical provider name with or without HTTPS; Vercel's custom-audience
   *  docs use the https:// form. These two strings are NOT interchangeable. */
  tokenAudience: string;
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
  const providerResource =
    `//iam.googleapis.com/projects/${projectNumber}/locations/global` +
    `/workloadIdentityPools/${poolId}/providers/${providerId}`;
  return {
    projectId,
    projectNumber,
    poolId,
    providerId,
    serviceAccountEmail,
    stsAudience: providerResource,
    tokenAudience: `https:${providerResource}`,
  };
}

export function firebaseEnvPresent(env: Record<string, string | undefined> = process.env): boolean {
  return keylessConfig(env) !== null;
}

export type SubjectTokenSupplier = (tokenAudience: string) => Promise<string>;

/** ExternalAccountClient options. NOTE: Vercel's custom-audience GCP example
 *  (as of 2026-12) reuses the https:// audience for both fields, which live
 *  Google STS rejects; its standard example and Google's STS reference use
 *  the schemeless // resource name for the exchange. Exported for tests. */
export function externalAccountOptions(config: KeylessConfig, supplier?: SubjectTokenSupplier) {
  return {
    type: "external_account" as const,
    audience: config.stsAudience,
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    service_account_impersonation_url:
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/` +
      `${config.serviceAccountEmail}:generateAccessToken`,
    subject_token_supplier: {
      // Called by google-auth-library on every token (re)exchange, so the
      // Vercel token always comes from the request being handled.
      getSubjectToken: () =>
        (supplier ?? ((audience: string) => getVercelOidcToken({ audience })))(config.tokenAudience),
    },
  };
}

export function createGoogleAuthClient(config: KeylessConfig, supplier?: SubjectTokenSupplier): AuthClient {
  const client = ExternalAccountClient.fromJSON(externalAccountOptions(config, supplier));
  if (!client) throw notConfigured("Keyless Google auth config was rejected. See docs/SETUP.md.");
  return client;
}

let cachedClient: AuthClient | null = null;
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

export function getFirestoreDb(): Firestore {
  cachedDb ??= new Firestore({
    projectId: requireConfig().projectId,
    authClient: getGoogleAuthClient(),
  });
  return cachedDb;
}
