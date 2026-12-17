import { describe, expect, it, vi } from "vitest";
import {
  createGoogleAuthClient,
  externalAccountOptions,
  firebaseCredential,
  firebaseEnvPresent,
  keylessConfig,
} from "../src/lib/firebase-admin";
import { backendConfigured } from "../src/lib/get-store";

// Non-secret identifiers only; the project number is a placeholder.
const good = {
  FIREBASE_PROJECT_ID: "agent-conclave",
  GCP_PROJECT_NUMBER: "123456789012",
  GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel",
  GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID: "vercel",
  GCP_SERVICE_ACCOUNT_EMAIL: "conclave-server@agent-conclave.iam.gserviceaccount.com",
};

describe("keyless config", () => {
  it("builds Google's default provider audience", () => {
    expect(keylessConfig(good)?.audience).toBe(
      "https://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel",
    );
    expect(firebaseEnvPresent(good)).toBe(true);
  });

  it("fails closed on any missing or malformed value", () => {
    for (const k of Object.keys(good)) expect(keylessConfig({ ...good, [k]: "" })).toBeNull();
    expect(keylessConfig({})).toBeNull();
    // Project ID pasted where the NUMBER belongs is the classic mistake.
    expect(keylessConfig({ ...good, GCP_PROJECT_NUMBER: "agent-conclave" })).toBeNull();
    expect(keylessConfig({ ...good, GCP_SERVICE_ACCOUNT_EMAIL: "shawn@example.com" })).toBeNull();
    expect(keylessConfig({ ...good, GCP_WORKLOAD_IDENTITY_POOL_ID: "Vercel Pool" })).toBeNull();
    expect(backendConfigured({ ...good, ADMIN_EMAILS: "" })).toBe(false);
    expect(backendConfigured({ ...good, ADMIN_EMAILS: "a@example.com" })).toBe(true);
    expect(backendConfigured({})).toBe(false);
  });

  it("ignores the removed private-key variables", () => {
    expect(
      firebaseEnvPresent({
        FIREBASE_PROJECT_ID: "agent-conclave",
        FIREBASE_CLIENT_EMAIL: "x@agent-conclave.iam.gserviceaccount.com",
        FIREBASE_PRIVATE_KEY: "not-a-real-key",
      }),
    ).toBe(false);
  });
});

describe("external account client", () => {
  it("matches Vercel's official GCP recipe and keeps the supplier dynamic", async () => {
    const config = keylessConfig(good)!;
    const supplier = vi.fn(async () => "subject-token");
    const opts = externalAccountOptions(config, supplier);
    expect(opts.type).toBe("external_account");
    expect(opts.audience).toBe(config.audience);
    expect(opts.subject_token_type).toBe("urn:ietf:params:oauth:token-type:jwt");
    expect(opts.token_url).toBe("https://sts.googleapis.com/v1/token");
    expect(opts.service_account_impersonation_url).toBe(
      "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" +
        "conclave-server@agent-conclave.iam.gserviceaccount.com:generateAccessToken",
    );
    // Supplier is invoked per exchange, never evaluated at construction.
    expect(supplier).not.toHaveBeenCalled();
    await opts.subject_token_supplier.getSubjectToken();
    await opts.subject_token_supplier.getSubjectToken();
    expect(supplier).toHaveBeenCalledTimes(2);
    // google-auth-library accepts the config without any network call.
    expect(createGoogleAuthClient(config, supplier)).toBeTruthy();
  });

  it("adapts an AuthClient to firebase-admin's Credential shape", async () => {
    const fake = {
      getAccessToken: async () => ({ token: "short-lived" }),
      credentials: { expiry_date: Date.now() + 1800_000 },
    };
    const out = await firebaseCredential(fake as never).getAccessToken();
    expect(out.access_token).toBe("short-lived");
    expect(out.expires_in).toBeGreaterThan(1700);
    expect(out.expires_in).toBeLessThanOrEqual(1800);
    const empty = { getAccessToken: async () => ({ token: null }), credentials: {} };
    await expect(firebaseCredential(empty as never).getAccessToken()).rejects.toThrow(/no access token/);
  });
});
