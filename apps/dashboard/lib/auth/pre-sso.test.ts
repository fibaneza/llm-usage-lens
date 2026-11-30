import { describe, expect, it } from "vitest";

import {
  AuthConfigError,
  resolveSignInProviders,
} from "@/lib/auth/auth-config";

// Source: docs/specs/2026-11-10-access-control.md — "Pre-SSO mode" (D19): prod
// may run without Entra only when the master user is configured (D38: no authenticator code).
const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA";
const base = {
  nodeEnv: "production",
  appEnv: "prod",
  masterUsername: "breakglass",
  masterPasswordHash: HASH,
};

describe("resolveSignInProviders: Pre-SSO prod", () => {
  it("still rejects a partially configured Entra in prod", () => {
    expect(() =>
      resolveSignInProviders({
        ...base,
        entraId: "client-id",
      }),
    ).toThrow(AuthConfigError);
  });

  it("still rejects dev login in prod", () => {
    expect(() =>
      resolveSignInProviders({
        ...base,
        devLogin: "true",
      }),
    ).toThrow(AuthConfigError);
  });
});

// Access Control D38 / T-AU4: prod with the master user alone (no secret) is valid.
describe("resolveSignInProviders: master user alone in prod (D38)", () => {
  it("accepts the master user without an authenticator secret", () => {
    expect(resolveSignInProviders(base)).toMatchObject({
      entra: false,
      master: true,
    });
  });

  it("still fails prod with neither Entra nor the master user (T21)", () => {
    expect(() =>
      resolveSignInProviders({ nodeEnv: "production", appEnv: "prod" }),
    ).toThrow(AuthConfigError);
  });
});
