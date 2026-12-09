import { describe, expect, it } from "vitest";

import { queryKeys } from "./keys";
import { departmentsQueryOptions, overviewQueryOptions } from "./options";
import { primaryQueryFor } from "./prefetch";

// Source: implementation-phases — Performance and caching, T-PF2-5; Design
// System — Caching Strategy ("Prefetch on intent: a sidebar link prefetches its
// page's primary query on hover and focus ... one query per link, not the whole
// page"). Contract: `primaryQueryFor(href, searchParams?)` in
// `lib/query/prefetch.ts` takes a nav `href` (a path, no query string) and the
// current URL search params, and returns the options object of the one query
// the page needs first (the same object its hook uses, so the prefetch fills
// the entry the page reads) or `null` when the page has none.
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const PARAMS = new URLSearchParams(RANGE);

describe("primaryQueryFor (T-PF2-5)", () => {
  it("T-PF2-5: Overview's primary query is the overview rollup for the active range", () => {
    expect(primaryQueryFor("/dashboard", PARAMS)?.queryKey).toEqual(
      overviewQueryOptions(RANGE).queryKey,
    );
  });

  it("T-PF2-5: a list page's primary query is its own rollup for the active range", () => {
    expect(primaryQueryFor("/dashboard/departments", PARAMS)?.queryKey).toEqual(
      departmentsQueryOptions(RANGE).queryKey,
    );
  });

  it.each([
    "/dashboard/ranking",
    "/dashboard/teams",
    "/dashboard/services",
    "/dashboard/users",
  ])("T-PF2-5: %s has a rollup primary query", (href) => {
    const options = primaryQueryFor(href, PARAMS);
    expect(options?.queryKey[0]).toBe(queryKeys.rollups.all[0]);
    expect(options?.staleTime).toBe(10 * 60_000);
  });

  it("T-PF2-5: without a URL range it still returns a query, for the default range", () => {
    expect(primaryQueryFor("/dashboard")).not.toBeNull();
  });

  it.each(["/dashboard/settings", "/dashboard/manage/audit"])(
    "T-PF2-5: %s has no primary query",
    (href) => {
      expect(primaryQueryFor(href, PARAMS)).toBeNull();
    },
  );

  it("T-PF2-5: an unknown path has no primary query", () => {
    expect(primaryQueryFor("/dashboard/nope", PARAMS)).toBeNull();
  });
});
