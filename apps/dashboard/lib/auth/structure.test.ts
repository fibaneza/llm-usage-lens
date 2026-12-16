import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source: implementation-phases - SV1, SV-D5 / T-SV1-5 (review S7); Rule 10.2.
// Every lib/auth module that imports the data layer (`@/lib/data`, static or
// dynamic) or `node:crypto` starts with `import "server-only"`, so a client
// import fails the build instead of leaking server code. No exception is
// needed today: the client components that touch lib/auth import only
// password-policy and master-oid (neither imports the data layer or crypto),
// and proxy.ts re-exports `auth` from the root auth.ts, not a lib/auth module.
const DIR = dirname(fileURLToPath(import.meta.url));

const isTest = (name: string) => /\.(test|spec)\.(ts|tsx)$/.test(name);
const files = readdirSync(DIR)
  .filter((name) => /\.(ts|tsx)$/.test(name) && !isTest(name))
  .sort();

const NEEDS_SERVER_ONLY = /@\/lib\/data|node:crypto/;
const SERVER_ONLY = /^\s*import\s+["']server-only["'];?/m;

describe("lib/auth server modules say server-only (SV-D5, T-SV1-5)", () => {
  it("scans the production modules", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('every module importing @/lib/data or node:crypto starts with import "server-only"', () => {
    const offenders = files.filter((name) => {
      const source = readFileSync(join(DIR, name), "utf8");
      if (!NEEDS_SERVER_ONLY.test(source)) return false;
      const firstCode = source
        .split("\n")
        .find((line) => line.trim() !== "" && !line.trim().startsWith("//"));
      return !SERVER_ONLY.test(source) || !/server-only/.test(firstCode ?? "");
    });
    expect(offenders).toEqual([]);
  });
});
