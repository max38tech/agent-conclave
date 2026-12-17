import { describe, expect, it, vi } from "vitest";
import {
  createGoogleAuthClient,
  externalAccountOptions,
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
  it("builds the two distinct audience formats", () => {
    const c = keylessConfig(good)!;
    // STS exchange parameter: schemeless full resource name.
    expect(c.stsAudience).toBe(
      "//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel",
    );
    // OIDC token aud claim: Google default audience with https://.
    expect(c.tokenAudience).toBe(
      "https://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/vercel",
    );
    expect(c.stsAudience).not.toBe(c.tokenAudience);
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
  it("uses STS audience in options, token audience in supplier, dynamic per exchange", async () => {
    const config = keylessConfig(good)!;
    const supplier = vi.fn(async () => "subject-token");
    const opts = externalAccountOptions(config, supplier);
    expect(opts.type).toBe("external_account");
    expect(opts.audience).toBe(config.stsAudience);
    expect(opts.audience.startsWith("//iam.googleapis.com/")).toBe(true);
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
    expect(supplier).toHaveBeenCalledWith(config.tokenAudience);
    expect(supplier).not.toHaveBeenCalledWith(config.stsAudience);
    // google-auth-library accepts the config without any network call.
    expect(createGoogleAuthClient(config, supplier)).toBeTruthy();
  });
});
