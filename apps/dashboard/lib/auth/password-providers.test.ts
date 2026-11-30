import { beforeEach, describe, expect, it, vi } from "vitest";

const authorizePasswordUser = vi.hoisted(() => vi.fn());
const completePasswordSetup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/password-credentials", () => ({ authorizePasswordUser }));
vi.mock("@/lib/auth/password-setup", () => ({ completePasswordSetup }));
const applyPasswordSignInLink = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/access/sign-in-sync", () => ({ applyPasswordSignInLink }));

import {
  createPasswordProvider,
  createPasswordSetupProvider,
} from "@/lib/auth/password-providers";

// Source: docs/specs/2026-11-10-access-control.md — "Password users" (Setup:
// the Auth.js `password-setup` provider; Sign-in: the `password` provider);
// R2b contract (factories registered in auth.ts at integration).
// Assumed: createPasswordProvider() / createPasswordSetupProvider() return an
// Auth.js Credentials provider whose authorize() delegates to
// authorizePasswordUser(credentials) / completePasswordSetup(parsed fields)
// and returns { id: oid, ...identity } or null. Setup credentials are
// { token, password } as strings (Access Control D38: no authenticator code).
type Provider = {
  id?: string;
  type?: string;
  authorize?: (c: unknown) => Promise<unknown>;
  options?: { authorize?: (c: unknown) => Promise<unknown> };
};
const authorizeOf = (p: Provider) => {
  const fn = p.options?.authorize ?? p.authorize;
  if (!fn) throw new Error("provider has no authorize");
  return fn;
};
const IDENTITY = {
  oid: "local:abc",
  tid: "local",
  email: "a@example.com",
  authMethod: "password",
};

beforeEach(() => {
  authorizePasswordUser.mockReset();
  completePasswordSetup.mockReset();
  applyPasswordSignInLink.mockReset();
});

describe("createPasswordProvider", () => {
  it("is a credentials provider with id `password`", () => {
    const p = createPasswordProvider() as Provider;
    expect(p.id).toBe("password");
    expect(p.type).toBe("credentials");
  });

  it("returns the identity as the Auth.js user, with id = oid", async () => {
    authorizePasswordUser.mockResolvedValue(IDENTITY);
    const creds = { email: "a@example.com", password: "x" };
    const user = await authorizeOf(createPasswordProvider() as Provider)(creds);
    expect(authorizePasswordUser).toHaveBeenCalledWith(creds);
    expect(user).toMatchObject({ id: "local:abc", ...IDENTITY });
  });

  it("returns null when the credentials are refused", async () => {
    authorizePasswordUser.mockResolvedValue(null);
    expect(
      await authorizeOf(createPasswordProvider() as Provider)({ email: "a" }),
    ).toBeNull();
  });
});

// Access Control - Match keys per sign-in mode: the link belongs to auth.ts signIn (once per
// sign-in, after the session is accepted), not to the provider's authorize,
// which also runs for refused and replayed attempts (T-SM4; Access Control -
// Match keys per sign-in mode).
describe("providers never apply the PENDING link themselves", () => {
  it.each([
    ["a refused password sign-in", null],
    ["an accepted password sign-in", IDENTITY],
  ])("%s", async (_n, result) => {
    authorizePasswordUser.mockResolvedValue(result);
    await authorizeOf(createPasswordProvider() as Provider)({
      email: "a@example.com",
      password: "x",
    });
    completePasswordSetup.mockResolvedValue({ ok: true, identity: IDENTITY });
    await authorizeOf(createPasswordSetupProvider() as Provider)({
      token: "t",
      password: "p",
    });
    expect(applyPasswordSignInLink).not.toHaveBeenCalled();
  });
});

describe("createPasswordSetupProvider", () => {
  it("is a credentials provider with id `password-setup`", () => {
    const p = createPasswordSetupProvider() as Provider;
    expect(p.id).toBe("password-setup");
    expect(p.type).toBe("credentials");
  });

  // D38 / T-AU2: password only; a posted secret or code is not forwarded.
  it("passes only token and password to completePasswordSetup, dropping a posted secret and code (D38)", async () => {
    completePasswordSetup.mockResolvedValue({ ok: true, identity: IDENTITY });
    const user = await authorizeOf(createPasswordSetupProvider() as Provider)({
      token: "t".repeat(43),
      password: "a long enough passphrase",
      totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      totpCode: "123456",
    });
    expect(completePasswordSetup.mock.calls[0]?.[0]).toEqual({
      token: "t".repeat(43),
      password: "a long enough passphrase",
    });
    expect(user).toMatchObject({ id: "local:abc", ...IDENTITY });
  });

  it("declares no authenticator credential field on either provider (D38)", () => {
    for (const p of [
      createPasswordProvider(),
      createPasswordSetupProvider(),
    ] as Array<{ options?: { credentials?: object }; credentials?: object }>) {
      const keys = Object.keys(p.options?.credentials ?? p.credentials ?? {});
      expect(keys.filter((k) => /totp/i.test(k))).toEqual([]);
    }
  });

  it("returns null for every refusal code", async () => {
    for (const code of ["INVALID_LINK", "WEAK_PASSWORD"]) {
      completePasswordSetup.mockResolvedValue({ ok: false, code });
      expect(
        await authorizeOf(createPasswordSetupProvider() as Provider)({
          token: "t",
          password: "p",
        }),
      ).toBeNull();
    }
  });

  it("returns null for a malformed payload without calling the setup module", async () => {
    expect(
      await authorizeOf(createPasswordSetupProvider() as Provider)({
        password: "p",
      }),
    ).toBeNull();
    expect(completePasswordSetup).not.toHaveBeenCalled();
  });
});
