import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source: implementation-phases - SV1, SV-D3 / T-SV1-3 (review S3, S4): the
// budget-reset, budget-reset-request and notifications read paths call
// getAllAccountsCached(), not the uncached getAllAccounts() with its Scan
// fallback. The account registry is account metadata, not authorization data
// (Rule 60.10). Behaviour is proved for budget-resets in
// app/api/budget-resets/route.cached-registry.integration.test.ts; this
// structural check covers the other paths, whose cache hit needs a full
// notification / request world. The teams POST and PATCH reads are
// deliberately NOT listed: they read the registry per request, never cached
// (DP-D2, "Rule 60.10 (DP-D2)" comment in app/api/teams/route.ts).
const API = join(dirname(fileURLToPath(import.meta.url)), "..");

const READ_PATHS = [
  "budget-resets/route.ts",
  "budget-reset-requests/route.ts",
  "budget-reset-requests/decision.ts",
  "notifications/route.ts",
];

describe("read paths use the cached account registry (SV-D3, T-SV1-3)", () => {
  it.each(READ_PATHS)(
    "%s calls getAllAccountsCached, never getAllAccounts",
    (rel) => {
      const source = readFileSync(join(API, rel), "utf8");
      expect(source).toMatch(/\bgetAllAccountsCached\b/);
      expect(source).not.toMatch(/\bgetAllAccounts\b(?!Cached)/);
    },
  );
});
