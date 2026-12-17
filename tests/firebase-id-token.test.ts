import { generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyFirebaseIdTokenWithKey } from "../src/lib/auth";

// Real cryptography, no network: tokens are signed with locally generated
// RSA keypairs and verified through the same code path production uses,
// with the public key injected instead of Google's remote JWKS.

const PROJECT = "agent-conclave";
let privateKey: CryptoKey;
let publicKey: CryptoKey;
let otherPrivateKey: CryptoKey;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair("RS256"));
  ({ privateKey: otherPrivateKey } = await generateKeyPair("RS256"));
});

interface Overrides {
  aud?: string;
  iss?: string;
  sub?: string | null;
  iatOffset?: number;
  expOffset?: number;
  authTimeOffset?: number;
  kid?: string | null;
  key?: CryptoKey;
}

async function mint(o: Overrides = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({
    email: "owner@example.com",
    name: "Shawn Example",
    auth_time: now + (o.authTimeOffset ?? -60),
  })
    .setProtectedHeader({
      alg: "RS256",
      ...(o.kid === null ? {} : { kid: o.kid ?? "test-key-1" }),
    })
    .setAudience(o.aud ?? PROJECT)
    .setIssuer(o.iss ?? `https://securetoken.google.com/${PROJECT}`)
    .setIssuedAt(now + (o.iatOffset ?? -60))
    .setExpirationTime(now + (o.expOffset ?? 3600));
  if (o.sub !== null) jwt.setSubject(o.sub ?? "firebase-uid-123");
  return jwt.sign(o.key ?? privateKey);
}

const verify = (token: string) => verifyFirebaseIdTokenWithKey(token, PROJECT, publicKey);

describe("Firebase ID token verification (jose)", () => {
  it("accepts a valid RS256 token and returns email/name", async () => {
    await expect(verify(await mint())).resolves.toEqual({
      email: "owner@example.com",
      name: "Shawn Example",
    });
  });

  it("rejects wrong audience and wrong issuer", async () => {
    await expect(verify(await mint({ aud: "another-project" }))).rejects.toThrow();
    await expect(
      verify(await mint({ iss: "https://securetoken.google.com/another-project" })),
    ).rejects.toThrow();
  });

  it("rejects expired tokens and future iat / auth_time", async () => {
    await expect(verify(await mint({ expOffset: -3600 }))).rejects.toThrow();
    await expect(verify(await mint({ iatOffset: 3600 }))).rejects.toThrow();
    await expect(verify(await mint({ authTimeOffset: 3600 }))).rejects.toThrow(/auth_time/);
  });

  it("rejects missing/empty sub and missing kid", async () => {
    await expect(verify(await mint({ sub: null }))).rejects.toThrow();
    await expect(verify(await mint({ sub: " " }))).rejects.toThrow(/sub/);
    await expect(verify(await mint({ kid: null }))).rejects.toThrow(/kid/);
  });

  it("rejects a token signed by a different key", async () => {
    await expect(verify(await mint({ key: otherPrivateKey }))).rejects.toThrow();
  });

  it("rejects a non-RS256 algorithm", async () => {
    const now = Math.floor(Date.now() / 1000);
    const hs256 = await new SignJWT({ email: "owner@example.com", auth_time: now - 60 })
      .setProtectedHeader({ alg: "HS256", kid: "test-key-1" })
      .setAudience(PROJECT)
      .setIssuer(`https://securetoken.google.com/${PROJECT}`)
      .setSubject("firebase-uid-123")
      .setIssuedAt(now - 60)
      .setExpirationTime(now + 3600)
      .sign(new Uint8Array(32).fill(7));
    await expect(verify(hs256)).rejects.toThrow(/RS256/);
  });
});
