import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CACHED_OPERATIONS,
  READ_CACHE_LIMITS,
  clearReadCache,
  evictTeam,
  evictUser,
  readCacheStats,
  readThrough,
} from "./read-cache";

// Source: implementation-phases - Performance and caching, T-PF3-1 ... T-PF3-5;
// LiteLLM spec - Caching, "Server read cache"; Design System - Caching Strategy
// (LiteLLM read cache row; Refresh bullet: minimum refresh interval); LT13,
// LT14, LT18 (never-cached reads).
//
// Contract for the developer (lib/litellm/read-cache.ts, import "server-only"):
//   CACHED_OPERATIONS: Readonly<Record<name, ttlMs>>   the exact spec list
//   READ_CACHE_LIMITS = { maxEntries: 500, maxBytes: 32 * 1024 * 1024,
//     maxEntryBytes: 1024 * 1024, minRefreshIntervalMs: 10_000 }
//   readThrough<T>(op, key, fetch: () => Promise<T>, options?: {
//     bypass?: boolean;                // Cache-Control: no-cache on the GET
//     cacheable?: (body: T) => boolean; // false -> returned, not stored
//     teams?: readonly string[]; users?: readonly string[]; // eviction tags
//   }): Promise<T>
//     - a fresh entry for (op, key) is returned with no fetch call;
//     - otherwise fetch runs, and a resolved body is stored (a rejection never);
//     - bypass: fetch runs and replaces the entry, but a bypass for the same
//       key inside minRefreshIntervalMs of its last bypass gets the entry;
//       a bypass with no entry fetches (and counts as that key's refresh).
//   evictTeam(id) / evictUser(id): drop every entry tagged with that id.
//   clearReadCache(): empties everything (tests).
//   readCacheStats(): { entries, bytes }  bytes = JSON body byte length.
//   The clock is Date.now() (tests fake Date only; no sleeps).
const MIN = 60_000;
const T0 = new Date("2026-12-09T10:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  clearReadCache();
});
afterEach(() => {
  vi.useRealTimers();
});

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const counted = <T>(body: T) => {
  const fn = vi.fn(async () => body);
  return fn;
};

describe("T-PF3-1 the cached list is exactly the LiteLLM spec - Caching list", () => {
  it("CACHED_OPERATIONS holds exactly these operations with these TTLs; anything else is uncached", () => {
    expect({ ...CACHED_OPERATIONS }).toEqual({
      listProxyModels: 5 * MIN,
      findUserByEmail: 5 * MIN,
      getTeam: MIN,
      listProxyTeams: MIN,
      getTeamDailySpend: MIN,
      getUserDailySpend: MIN,
      getGlobalSpendReport: MIN,
    });
    for (const never of [
      "getKey",
      "listKeys",
      "getUser",
      "searchUsers",
      "listSpendLogs",
      "listProxyAuditLog",
    ]) {
      expect(Object.keys(CACHED_OPERATIONS)).not.toContain(never);
    }
  });

  it("the limits are 500 entries, 32 MB, 1 MB per body, 10 s between bypasses (T-PF3-4, T-PF3-5)", () => {
    expect({ ...READ_CACHE_LIMITS }).toEqual({
      maxEntries: 500,
      maxBytes: 32 * 1024 * 1024,
      maxEntryBytes: 1024 * 1024,
      minRefreshIntervalMs: 10_000,
    });
  });
});

describe("T-PF3-2 TTL, and what is never stored", () => {
  it.each([
    ["getTeam", MIN],
    ["listProxyModels", 5 * MIN],
  ] as const)(
    "%s: no fetch inside its TTL, one fetch after it",
    async (op, ttl) => {
      const fetch = counted({ n: 1 });
      await readThrough(op, "k", fetch);
      advance(ttl - 1);
      expect(await readThrough(op, "k", fetch)).toEqual({ n: 1 });
      expect(fetch).toHaveBeenCalledTimes(1);
      advance(2);
      await readThrough(op, "k", fetch);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it("keys differ by operation and by key (method, route, parameters, query)", async () => {
    const fetch = counted({ n: 1 });
    await readThrough("getTeam", "a", fetch);
    await readThrough("getTeam", "b", fetch);
    await readThrough("listProxyTeams", "a", fetch);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("an error is never cached: the next call fetches again", async () => {
    const fetch = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("outage"))
      .mockResolvedValue({ ok: true });
    await expect(readThrough("getTeam", "k", fetch)).rejects.toThrow("outage");
    expect(await readThrough("getTeam", "k", fetch)).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a body the caller marks not cacheable (negative findUserByEmail) is returned and not stored", async () => {
    const fetch = counted({ users: [] });
    const opts = { cacheable: (b: { users: unknown[] }) => b.users.length > 0 };
    await readThrough("findUserByEmail", "k", fetch, opts);
    await readThrough("findUserByEmail", "k", fetch, opts);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readCacheStats().entries).toBe(0);
  });
});

describe("T-PF3-3 eviction by team and by user", () => {
  it("evictTeam drops only that team's entries; evictUser only that user's", async () => {
    const fetch = counted({ n: 1 });
    await readThrough("getTeam", "t1", fetch, { teams: ["t1"], users: ["u1"] });
    await readThrough("getTeam", "t2", fetch, { teams: ["t2"], users: ["u1"] });
    await readThrough("getUserDailySpend", "u2", fetch, { users: ["u2"] });
    expect(readCacheStats().entries).toBe(3);

    evictTeam("t1");
    expect(readCacheStats().entries).toBe(2);
    evictUser("u1"); // across all of the user's teams (RS2)
    expect(readCacheStats().entries).toBe(1);
    await readThrough("getUserDailySpend", "u2", fetch, { users: ["u2"] });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe("T-PF3-4 bypass: replace, at most once per 10 s per key (Design System - Refresh)", () => {
  it("a bypass fetches and replaces the entry; a second inside 10 s gets the refreshed entry; after 10 s it fetches again", async () => {
    let n = 0;
    const fetch = vi.fn(async () => ({ n: (n += 1) }));
    await readThrough("getTeam", "k", fetch); // n=1
    advance(1_000);
    expect(await readThrough("getTeam", "k", fetch, { bypass: true })).toEqual({
      n: 2,
    });
    advance(5_000);
    expect(await readThrough("getTeam", "k", fetch, { bypass: true })).toEqual({
      n: 2,
    });
    expect(await readThrough("getTeam", "k", fetch)).toEqual({ n: 2 });
    expect(fetch).toHaveBeenCalledTimes(2);
    advance(5_001);
    expect(await readThrough("getTeam", "k", fetch, { bypass: true })).toEqual({
      n: 3,
    });
  });

  it("the interval is per key: a bypass of another key is allowed at once", async () => {
    const fetch = counted({ n: 1 });
    await readThrough("getTeam", "a", fetch, { bypass: true });
    await readThrough("getTeam", "b", fetch, { bypass: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a failed bypass keeps no entry and rejects", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("outage"));
    await expect(
      readThrough("getTeam", "k", fetch, { bypass: true }),
    ).rejects.toThrow("outage");
    expect(readCacheStats().entries).toBe(0);
  });
});

describe("T-PF3-5 caps: 500 entries, 32 MB, 1 MB per body, least recently used first", () => {
  it("never holds more than 500 entries; a read refreshes recency, so the least recently used goes first", async () => {
    const fetch = counted({ n: 1 });
    for (let i = 0; i < 500; i += 1)
      await readThrough("getTeam", `k${i}`, fetch);
    expect(readCacheStats().entries).toBe(500);
    await readThrough("getTeam", "k0", fetch); // touch k0
    await readThrough("getTeam", "k500", fetch); // evicts k1, not k0
    expect(readCacheStats().entries).toBe(500);
    fetch.mockClear();
    await readThrough("getTeam", "k0", fetch);
    expect(fetch).not.toHaveBeenCalled();
    await readThrough("getTeam", "k1", fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("a body over 1 MB is returned and not stored; one at 1 MB is stored", async () => {
    const big = { s: "x".repeat(1024 * 1024) }; // JSON bytes > 1 MB
    const fetchBig = counted(big);
    expect(await readThrough("getTeam", "big", fetchBig)).toBe(big);
    await readThrough("getTeam", "big", fetchBig);
    expect(fetchBig).toHaveBeenCalledTimes(2);
    expect(readCacheStats().entries).toBe(0);

    const ok = { s: "x".repeat(1024 * 1024 - 64) };
    await readThrough("getTeam", "ok", counted(ok));
    expect(readCacheStats().entries).toBe(1);
  });

  it("the stored bodies never exceed 32 MB: the oldest entries go first", async () => {
    const body = { s: "x".repeat(1_000_000) };
    const fetch = counted(body);
    for (let i = 0; i < 40; i += 1)
      await readThrough("getTeam", `k${i}`, fetch);
    const stats = readCacheStats();
    expect(stats.bytes).toBeLessThanOrEqual(READ_CACHE_LIMITS.maxBytes);
    expect(stats.entries).toBeLessThan(40);
    fetch.mockClear();
    await readThrough("getTeam", "k39", fetch); // newest kept
    expect(fetch).not.toHaveBeenCalled();
    await readThrough("getTeam", "k0", fetch); // oldest dropped
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("T-PF3-3 an eviction during an in-flight read (W1; LiteLLM spec - Server read cache)", () => {
  it("a fetch begun before evictTeam and settled after it is returned but not stored", async () => {
    let release: (v: string) => void = () => {};
    const held = new Promise<string>((r) => (release = r));
    const first = readThrough("getTeam", "k", () => held, { teams: ["t1"] });
    evictTeam("t1");
    release("pre-write");
    await expect(first).resolves.toBe("pre-write");
    const next = counted("post-write");
    await expect(
      readThrough("getTeam", "k", next, { teams: ["t1"] }),
    ).resolves.toBe("post-write");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("an eviction of an unrelated team does not stop the store", async () => {
    let release: (v: string) => void = () => {};
    const held = new Promise<string>((r) => (release = r));
    const first = readThrough("getTeam", "k2", () => held, { teams: ["t1"] });
    evictTeam("other");
    release("body");
    await first;
    const next = counted("again");
    await expect(
      readThrough("getTeam", "k2", next, { teams: ["t1"] }),
    ).resolves.toBe("body");
    expect(next).not.toHaveBeenCalled();
  });
});
