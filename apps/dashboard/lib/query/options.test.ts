import { describe, expect, it } from "vitest";
import { z } from "zod";

import { queryKeys } from "./keys";
import {
  departmentQueryOptions,
  LITELLM_STALE_TIME_MS,
  litellmQueryOptions,
  overviewQueryOptions,
  QUERY_GC_TIME_MS,
  rankingQueryOptions,
  ROLLUP_STALE_TIME_MS,
  syncStatusQueryOptions,
} from "./options";

// Source: implementation-phases — Performance and caching, T-PF2-2; Design
// System — Caching Strategy, Client rows (gcTime 30 minutes; staleTime 10
// minutes for rollup-derived queries, 60 seconds for LiteLLM queries; the
// sync-status read keeps its 5-minute refresh, SyncStatus cache).
// Contract for the factory (PERF-2): `queryKeys` in `./keys` roots rollup keys
// at `["rollups", ...]`, LiteLLM at `["litellm", ...]`, access at
// `["access", ...]` and sync status at `["sync-status"]`, so an invalidation by
// prefix reaches exactly one family; `./options` holds one options object per
// resource.
const PARAMS = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };

describe("query key roots (T-PF2-4 prefix contract)", () => {
  it("roots each family at its own prefix", () => {
    expect(queryKeys.rollups.all).toEqual(["rollups"]);
    expect(queryKeys.litellm.all).toEqual(["litellm"]);
    expect(queryKeys.access.all).toEqual(["access"]);
    // RefreshButton (RF1) tells the sync-status read apart by its first segment.
    expect(queryKeys.syncStatus.all).toEqual(["sync-status"]);
  });
});

describe("query option timings (T-PF2-2)", () => {
  it("T-PF2-2: the cache time is 30 minutes and the stale times 10 minutes and 60 seconds", () => {
    expect(QUERY_GC_TIME_MS).toBe(30 * 60_000);
    expect(ROLLUP_STALE_TIME_MS).toBe(10 * 60_000);
    expect(LITELLM_STALE_TIME_MS).toBe(60_000);
  });

  it.each([
    ["overview", overviewQueryOptions(PARAMS)],
    ["ranking", rankingQueryOptions({ ...PARAMS, tab: "teams", limit: "100" })],
    ["department detail", departmentQueryOptions("dept-eng", PARAMS)],
  ])(
    "T-PF2-2: the %s options are rollup-derived: stale after 10 minutes, keyed under rollups",
    (_name, options) => {
      expect(options.staleTime).toBe(10 * 60_000);
      expect(options.queryKey[0]).toBe("rollups");
      expect(typeof options.queryFn).toBe("function");
    },
  );

  it("T-PF2-2: LiteLLM options are stale after 60 seconds and keyed under litellm", () => {
    const options = litellmQueryOptions(
      ["team-links"],
      "/api/litellm/team-links",
      z.unknown(),
    );
    expect(options.staleTime).toBe(60_000);
    expect(options.queryKey).toEqual(["litellm", "team-links"]);
  });

  it("T-PF2-2: the sync-status read keeps its 5-minute refresh and sits outside the rollups family", () => {
    const options = syncStatusQueryOptions();
    expect(options.queryKey).toEqual(queryKeys.syncStatus.all);
    expect(options.staleTime).toBe(300_000);
  });

  it("a key carries every parameter, so two ranges never share an entry (Rule 20.1)", () => {
    const a = rankingQueryOptions({ ...PARAMS, tab: "teams", limit: "100" });
    const b = rankingQueryOptions({
      ...PARAMS,
      dateTo: "2026-01-21",
      tab: "teams",
      limit: "100",
    });
    expect(a.queryKey).not.toEqual(b.queryKey);
  });
});
