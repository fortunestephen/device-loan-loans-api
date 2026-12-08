import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { authenticate, requireRole, VerifyOptions } from "../src/lib/auth.js";
import { AppError, User } from "../src/lib/types.js";

// A fake Auth0: we make our own key pair, sign tokens with it, and give the
// verifier the matching public key instead of fetching Auth0's JWKS.

let options: VerifyOptions;
let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "test", alg: "RS256" };
  options = {
    issuer: "https://test.eu.auth0.com/",
    audience: "https://deviceloan-api",
    getKey: createLocalJWKSet({ keys: [jwk] }),
    rolesClaim: "https://deviceloan/roles",
    emailClaim: "https://deviceloan/email",
  };
});

function token(claims: Record<string, unknown> = {}, opts: { key?: CryptoKey; aud?: string; exp?: string | number } = {}) {
  return new SignJWT({ "https://deviceloan/roles": ["student"], "https://deviceloan/email": "a@b.com", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject("auth0|123")
    .setIssuer("https://test.eu.auth0.com/")
    .setAudience(opts.aud ?? "https://deviceloan-api")
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(opts.key ?? privateKey);
}

async function status(promise: Promise<unknown>) {
  try {
    await promise;
    return 200;
  } catch (e) {
    return (e as AppError).status;
  }
}

describe("authenticate", () => {
  it("accepts a valid token and reads id, email and roles", async () => {
    const user = await authenticate(`Bearer ${await token()}`, options);
    expect(user).toEqual({ id: "auth0|123", email: "a@b.com", roles: ["student"] });
  });

  it("rejects a missing header with 401", async () => {
    expect(await status(authenticate(null, options))).toBe(401);
  });

  it("rejects a token signed by someone else", async () => {
    expect(await status(authenticate(`Bearer ${await token({}, { key: otherKey })}`, options))).toBe(401);
  });

  it("rejects a token for a different API", async () => {
    expect(await status(authenticate(`Bearer ${await token({}, { aud: "https://other-api" })}`, options))).toBe(401);
  });

  it("rejects an expired token", async () => {
    const expired = await token({}, { exp: Math.floor(Date.now() / 1000) - 60 });
    expect(await status(authenticate(`Bearer ${expired}`, options))).toBe(401);
  });

  it("ignores roles it does not know", async () => {
    const user = await authenticate(`Bearer ${await token({ "https://deviceloan/roles": ["admin", "staff"] })}`, options);
    expect(user.roles).toEqual(["staff"]);
  });
});

describe("requireRole", () => {
  const student: User = { id: "1", email: "", roles: ["student"] };

  it("lets the right role through", () => {
    expect(() => requireRole(student, "student")).not.toThrow();
  });

  it("returns 403 for the wrong role", () => {
    try {
      requireRole(student, "staff");
      expect.fail("should throw");
    } catch (e) {
      expect((e as AppError).status).toBe(403);
    }
  });
});
