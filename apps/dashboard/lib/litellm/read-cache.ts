import "server-only";

// Source: docs/specs/2026-11-10-litellm.md - Caching, "Server read cache"
// (PERF-3); Design System - Caching Strategy (LiteLLM read cache row, Refresh:
// minimum refresh interval); LT13, LT14, LT18. In memory, per task. An entry is
// the raw upstream body as a JSON string (so a hit hands out a fresh object and
// no caller can corrupt the entry); it is scope-independent, authorization runs
// after the read (Access Control - Enforcement item 4).
const MIN = 60_000;

export const CACHED_OPERATIONS = {
  listProxyModels: 5 * MIN,
  findUserByEmail: 5 * MIN,
  getTeam: MIN,
  listProxyTeams: MIN,
  getTeamDailySpend: MIN,
  getUserDailySpend: MIN,
  getGlobalSpendReport: MIN,
} as const;

export type CachedOperation = keyof typeof CACHED_OPERATIONS;

export const READ_CACHE_LIMITS = {
  maxEntries: 500,
  maxBytes: 32 * 1024 * 1024,
  maxEntryBytes: 1024 * 1024,
  minRefreshIntervalMs: 10_000,
} as const;

type Entry = {
  json: string;
  bytes: number;
  storedAt: number;
  ttl: number;
  teams: ReadonlySet<string>;
  users: ReadonlySet<string>;
};

type Tags<T> = readonly string[] | ((body: T) => readonly string[]);

// Map order is recency order: a read re-inserts, the oldest is first.
const entries = new Map<string, Entry>();
const lastBypass = new Map<string, number>();
let totalBytes = 0;

// Eviction generations (W1): an evict stamps its tag with a global version; a
// read that began before the stamp and settles after it must not store a
// pre-write body. Stamps are kept only while a fetch is in flight.
let version = 0;
let inFlightFetches = 0;
const stamps = new Map<string, number>();

function stamp(tag: string): void {
  version += 1;
  if (inFlightFetches > 0) stamps.set(tag, version);
}

function staleSince(started: number, e: Pick<Entry, "teams" | "users">) {
  if (version === started) return false;
  for (const t of e.teams)
    if ((stamps.get(`t:${t}`) ?? 0) > started) return true;
  for (const u of e.users)
    if ((stamps.get(`u:${u}`) ?? 0) > started) return true;
  return false;
}

function drop(key: string): void {
  const e = entries.get(key);
  if (!e) return;
  entries.delete(key);
  totalBytes -= e.bytes;
}

function hit(key: string, now: number): Entry | undefined {
  const e = entries.get(key);
  if (!e) return undefined;
  if (now - e.storedAt >= e.ttl) {
    drop(key);
    return undefined;
  }
  entries.delete(key);
  entries.set(key, e);
  return e;
}

function store<T>(
  key: string,
  ttl: number,
  body: T,
  opts: { teams?: Tags<T>; users?: Tags<T> },
  started: number,
): void {
  const json = JSON.stringify(body);
  if (json === undefined) return;
  const bytes = Buffer.byteLength(json);
  drop(key);
  if (bytes > READ_CACHE_LIMITS.maxEntryBytes) return;
  const tags = (t: Tags<T> | undefined) =>
    new Set(typeof t === "function" ? t(body) : (t ?? []));
  const entry: Entry = {
    json,
    bytes,
    storedAt: Date.now(),
    ttl,
    teams: tags(opts.teams),
    users: tags(opts.users),
  };
  if (staleSince(started, entry)) return;
  entries.set(key, entry);
  totalBytes += bytes;
  for (const oldest of entries.keys()) {
    if (
      entries.size <= READ_CACHE_LIMITS.maxEntries &&
      totalBytes <= READ_CACHE_LIMITS.maxBytes
    ) {
      break;
    }
    drop(oldest);
  }
}

export async function readThrough<T>(
  op: CachedOperation,
  key: string,
  fetch: () => Promise<T>,
  options: {
    bypass?: boolean;
    cacheable?: (body: T) => boolean;
    teams?: Tags<T>;
    users?: Tags<T>;
  } = {},
): Promise<T> {
  const k = `${op}:${key}`;
  const now = Date.now();
  if (options.bypass) {
    const last = lastBypass.get(k);
    if (
      last !== undefined &&
      now - last < READ_CACHE_LIMITS.minRefreshIntervalMs
    ) {
      const e = hit(k, now);
      if (e) return JSON.parse(e.json) as T;
    }
    if (lastBypass.size > READ_CACHE_LIMITS.maxEntries * 2) {
      for (const [other, at] of lastBypass) {
        if (now - at >= READ_CACHE_LIMITS.minRefreshIntervalMs) {
          lastBypass.delete(other);
        }
      }
    }
    lastBypass.set(k, now);
  } else {
    const e = hit(k, now);
    if (e) return JSON.parse(e.json) as T;
  }
  const started = version;
  inFlightFetches += 1;
  try {
    const body = await fetch();
    if (!options.cacheable || options.cacheable(body)) {
      store(k, CACHED_OPERATIONS[op], body, options, started);
    }
    return body;
  } finally {
    inFlightFetches -= 1;
    if (inFlightFetches === 0) stamps.clear();
  }
}

function evictWhere(pick: (e: Entry) => boolean): void {
  for (const [key, e] of entries) if (pick(e)) drop(key);
}

export function evictTeam(id: string): void {
  stamp(`t:${id}`);
  evictWhere((e) => e.teams.has(id));
}

export function evictUser(id: string): void {
  stamp(`u:${id}`);
  evictWhere((e) => e.users.has(id));
}

export function clearReadCache(): void {
  entries.clear();
  lastBypass.clear();
  stamps.clear();
  totalBytes = 0;
}

export function readCacheStats(): { entries: number; bytes: number } {
  return { entries: entries.size, bytes: totalBytes };
}
