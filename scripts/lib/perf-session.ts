// Forges an Auth.js session cookie for the PERF-0 baseline (testing guide -
// Performance baseline). Same technique as apps/dashboard/e2e/support/session.ts:
// the token is signed with the local server's AUTH_SECRET and verified by the
// server exactly as in production; only the Entra round-trip is skipped. The
// secret is read from the environment only and neither it nor the cookie is
// ever printed. Dev tooling outside Next.js (Rule 50.2 exception).
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

import { isLocalEndpoint } from "./dynamodb-local";

// Plain-http cookie name; the JWT salt must equal it.
export const SESSION_COOKIE_NAME = "authjs.session-token";

type JwtModule = {
  encode: (params: {
    token: Record<string, unknown>;
    secret: string;
    salt: string;
  }) => Promise<string>;
};

export async function forgeSessionCookie(
  authSecret: string | undefined,
  baseUrl: string,
): Promise<string> {
  if (!isLocalEndpoint(baseUrl)) {
    throw new Error(
      "Refusing to forge a session for a non-local base URL: the baseline targets a local server only.",
    );
  }
  if (!authSecret) {
    throw new Error(
      "AUTH_SECRET is required to forge a session cookie: set the same value the local server runs with (or set PERF_SESSION_COOKIE).",
    );
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const dashboardPkg = resolve(here, "../../apps/dashboard/package.json");
  const resolved = createRequire(dashboardPkg).resolve("next-auth/jwt");
  const { encode } = (await import(pathToFileURL(resolved).href)) as JwtModule;
  const value = await encode({
    token: {
      name: "Perf Baseline",
      email: "perf-baseline@example.test",
      sub: "perf-baseline",
      oid: "perf-baseline",
      tid: "perf-tenant",
      authMethod: "entra",
      roles: ["internal-admin"],
      signedInAt: Math.floor(Date.now() / 1000),
    },
    secret: authSecret,
    salt: SESSION_COOKIE_NAME,
  });
  return `${SESSION_COOKIE_NAME}=${value}`;
}
