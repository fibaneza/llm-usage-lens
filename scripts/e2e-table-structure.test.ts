import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import {
  E2E_PROBE_TABLE,
  E2E_TABLE,
} from "../apps/dashboard/e2e/support/constants";

// Testing guide - E2E table (unit ET1): ET-D1, T-ET1. Reads files, so it
// misses under `vitest --changed`; run it by name.
const DASHBOARD = join(__dirname, "..", "apps", "dashboard");
const DIRS = ["e2e", "probe", join("test", "fixtures")].map((d) =>
  join(DASHBOARD, d),
);
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(["node_modules", ".next", ".next-probe-litellm"]);

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (CODE.test(name)) out.push(full);
  }
  return out;
}
const files = DIRS.flatMap(filesUnder);
const rel = (f: string) => relative(DASHBOARD, f);
const CONSTANTS = join(DASHBOARD, "e2e", "support", "constants.ts");

describe("the e2e table name (ET-D1, T-ET1)", () => {
  it("E2E_TABLE is bedrock-usage-e2e, not the default table", () => {
    expect(E2E_TABLE).not.toBe("bedrock-usage");
    expect(E2E_TABLE).toBe("bedrock-usage-e2e");
    expect(E2E_PROBE_TABLE).toBe("bedrock-usage-probe-r5");
  });

  it("no file under e2e/, probe/ or test/fixtures/ holds the default table name as a literal", () => {
    expect(files.length).toBeGreaterThan(10);
    const offenders = files
      .filter((f) => /["'`]bedrock-usage["'`]/.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("only e2e/support/constants.ts holds a table-name literal (ET-D1: no other file holds a table name)", () => {
    const offenders = files
      .filter(
        (f) =>
          f !== CONSTANTS &&
          /["'`]bedrock-usage(?:-[a-z0-9-]+)?["'`]/.test(
            readFileSync(f, "utf8"),
          ),
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it.each([
    ["test", "fixtures", "e2e-identity-seed.ts"],
    ["test", "fixtures", "e2e-password-user-seed.ts"],
    ["test", "fixtures", "e2e-litellm-connection-seed.ts"],
    ["probe", "probe-constants.ts"],
  ])("%s takes its table from e2e/support/constants.ts", (...path) => {
    const source = readFileSync(join(DASHBOARD, ...path), "utf8");
    expect(source).toMatch(/from\s+["'][^"']*e2e\/support\/constants["']/);
    expect(source).toMatch(/\bE2E_TABLE\b/);
  });
});
