import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source: implementation-phases - Performance and caching, T-PF1-2 (no file
// under lib/litellm/** or app/api/litellm/** calls getAllAccounts directly;
// they read getAllAccountsCached, as the Phase 4R write routes do); LiteLLM
// spec - Caching (the account list is the one cached read a write path may
// use; not authorization data, Data Model - Access Patterns).
const APP = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const isTest = (f: string) =>
  /\.(test|spec)\.(ts|tsx)$/.test(f) || /[\\/](__tests__|test)[\\/]/.test(f);

describe("LiteLLM code reads the account list through the cache (T-PF1-2)", () => {
  const files = [join(APP, "lib/litellm"), join(APP, "app/api/litellm")]
    .flatMap((d) => walk(d))
    .filter((f) => /\.(ts|tsx)$/.test(f) && !isTest(f));

  it("scans production files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("no file mentions getAllAccounts other than getAllAccountsCached", () => {
    const offenders = files
      .filter((f) => /\bgetAllAccounts\b/.test(readFileSync(f, "utf8")))
      .map((f) => relative(APP, f).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });
});
