import { PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createFakeLiteLLM } from "@/test/fakes/fake-litellm";
import type { FakeHandler } from "@/test/fakes/fake-litellm";
import {
  TEAM_ID,
  TOKEN_A,
  USER_ID,
  gatewayHandler,
} from "@/test/fakes/fake-litellm-gateway";
import { macrotask } from "@/test/support/fetch-hold";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  testDoc,
} from "@/test/support/test-support";

// Source: implementation-phases - Performance and caching, T-PF1-5; LiteLLM
// spec - Caching, "In-flight sharing (PERF-1)": identical concurrent GETs share
// one upstream call only when they are read-path calls of an operation on the
// cached list (listProxyModels, findUserByEmail, getTeam, listProxyTeams,
// getTeamDailySpend, getUserDailySpend, getGlobalSpendReport); nothing is kept
// after the call settles; a write path never joins an in-flight read; the
// never-cached operations (getKey, listKeys, getUser, searchUsers,
// listSpendLogs, listProxyAuditLog) are never shared (LT13, LT14, LT18).
//
// Contract (lib/litellm/operations.ts, read helper):
//  - A call is on the READ PATH when it runs inside a request-memo scope
//    (`runWithRequestMemo`, which withRoute opens for GET only: T-PF1-1). A
//    call made outside a scope is on a write path (a POST handler, a script).
//  - Only a read-path call of a cached-list operation registers or joins an
//    in-flight call, keyed by operation + arguments. A write-path call neither
//    registers nor joins. The entry is removed when the call settles, resolved
//    or rejected.
//  - The toggle / edition gate still runs for every caller; the connection
//    is read by the call that goes upstream, and a joiner shares it.
const KEY = "sk-fake-key-000";
const D1 = "2026-11-01";
const D2 = "2026-11-14";
const TOGGLES_SK = "TOGGLES";

type Ops = Record<string, (input?: unknown) => Promise<unknown>>;
type Row = {
  name: string;
  path: string;
  args?: unknown;
  other?: unknown;
  enterprise?: boolean;
};

const CACHED: Row[] = [
  { name: "listProxyModels", path: "/models" },
  {
    name: "findUserByEmail",
    path: "/user/list",
    args: { email: "jane@company.com" },
    other: { email: "bob@company.com" },
  },
  {
    name: "getTeam",
    path: "/team/info",
    args: { litellmTeamId: TEAM_ID },
    other: { litellmTeamId: "22222222-2222-4222-8222-222222222222" },
  },
  { name: "listProxyTeams", path: "/team/list" },
  {
    name: "getTeamDailySpend",
    path: "/team/daily/activity/aggregated",
    args: { litellmTeamId: TEAM_ID, startDate: D1, endDate: D2 },
    other: { litellmTeamId: TEAM_ID, startDate: D1, endDate: "2026-11-13" },
  },
  {
    name: "getUserDailySpend",
    path: "/user/daily/activity",
    args: { litellmUserId: USER_ID, startDate: D1, endDate: D2 },
    other: { litellmUserId: USER_ID, startDate: D1, endDate: "2026-11-13" },
  },
  {
    name: "getGlobalSpendReport",
    path: "/global/spend/report",
    args: { startDate: D1, endDate: D2 },
    enterprise: true,
  },
];
const NEVER_CACHED: Row[] = [
  { name: "getKey", path: "/key/info", args: { tokenId: TOKEN_A } },
  { name: "listKeys", path: "/key/list", args: { litellmTeamId: TEAM_ID } },
  { name: "getUser", path: "/user/info", args: { litellmUserId: USER_ID } },
  { name: "searchUsers", path: "/user/list", args: { search: "Jane" } },
  {
    name: "listSpendLogs",
    path: "/spend/logs/v2",
    args: { litellmTeamId: TEAM_ID, startDate: D1, endDate: D2 },
  },
  {
    name: "listProxyAuditLog",
    path: "/audit",
    args: { startDate: D1, endDate: D2 },
    enterprise: true,
  },
];

async function storeConnection(baseUrl: string) {
  await testDoc().send(
    new PutCommand({
      TableName: TEST_TABLE_NAME,
      Item: {
        PK: "LITELLM#CONFIG",
        SK: "CONNECTION",
        baseUrl,
        version: 1,
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    }),
  );
}

type Rig = Awaited<ReturnType<typeof rig>>;

// Fresh module graph per scenario; the fake answers valid bodies and every
// upstream GET to `path` is held until release() (all of them, so two calls
// that are NOT shared both arrive).
async function rig(row: Row, handler?: FakeHandler) {
  vi.resetModules();
  const enterprise = row.enterprise === true;
  await storeConnection(
    enterprise ? "https://litellm.test" : "http://litellm.test:4000",
  );
  for (const [k, v] of Object.entries({
    APP_ENV: enterprise ? "prod" : "dev",
    AUTH_ACCESS_MODE: "enforce",
    LITELLM_ALLOWED_HOSTS: enterprise ? "litellm.test" : "litellm.test:4000",
    LITELLM_SERVICE_KEY: KEY,
  })) {
    vi.stubEnv(k, v);
  }
  const fake = createFakeLiteLLM(
    handler ?? gatewayHandler({ edition: enterprise ? "enterprise" : "oss" }),
  );

  let arrivals = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const waiters: Array<{ n: number; resolve: () => void }> = [];
  vi.stubGlobal("fetch", (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.pathname === row.path) {
      arrivals += 1;
      for (const w of waiters) if (arrivals >= w.n) w.resolve();
      await gate;
    }
    return fake.fetch(input, init);
  }) as typeof fetch);

  const ops = (await import("./operations")) as unknown as Ops;
  const { runWithRequestMemo } = await import("@/lib/api/request-memo");
  const { getDocumentClient } = await import("@/lib/dynamodb");

  // Resolves when `n` toggle reads have completed: every caller has passed
  // the gate and is at (or past) the point where it joins or goes upstream.
  let toggleReads = 0;
  const toggleWaiters: Array<{ n: number; resolve: () => void }> = [];
  const client = getDocumentClient();
  const original = client.send.bind(client) as (c: unknown) => Promise<unknown>;
  vi.spyOn(client, "send").mockImplementation((async (command: object) => {
    const out = await original(command);
    const key = (command as { input?: { Key?: { SK?: string } } }).input?.Key;
    if (command.constructor.name === "GetCommand" && key?.SK === TOGGLES_SK) {
      toggleReads += 1;
      for (const w of toggleWaiters) if (toggleReads >= w.n) w.resolve();
    }
    return out;
  }) as unknown as typeof client.send);

  return {
    ops,
    fake,
    scope: <T>(fn: () => Promise<T>) => runWithRequestMemo(fn),
    release: () => release(),
    upstream: () => fake.calls.filter((c) => c.path === row.path).length,
    arrived: (n: number) =>
      arrivals >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ n, resolve })),
    gatesPassed: (n: number) =>
      toggleReads >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => toggleWaiters.push({ n, resolve })),
  };
}

const call = (r: Rig, row: Row, args = row.args) => r.ops[row.name]!(args);

beforeAll(ensureTestTable);
beforeEach(clearTable);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("in-flight sharing of cacheable read-path calls (T-PF1-5)", () => {
  it.each(CACHED.map((r) => [r.name, r] as const))(
    "%s: two concurrent read-path calls with the same arguments make one upstream call; the next call after settle goes upstream again",
    async (_name, row) => {
      const r = await rig(row);
      const a = r.scope(() => call(r, row));
      await r.arrived(1);
      const b = r.scope(() => call(r, row));
      await r.gatesPassed(2);
      await macrotask();
      r.release();
      await Promise.all([a, b]);
      expect(r.upstream()).toBe(1);
      // The in-flight entry is gone after settle; the PERF-3 read cache would
      // serve the next call inside its TTL, so clear it to prove the map only.
      (await import("./read-cache")).clearReadCache();
      await r.scope(() => call(r, row));
      expect(r.upstream()).toBe(2);
    },
  );

  it.each(
    CACHED.filter((r) => r.other !== undefined).map(
      (r) => [r.name, r] as const,
    ),
  )("%s: different arguments never share", async (_name, row) => {
    const r = await rig(row);
    const a = r.scope(() => call(r, row));
    await r.arrived(1);
    const b = r.scope(() => call(r, row, row.other));
    await r.arrived(2);
    r.release();
    await Promise.all([a, b]);
    expect(r.upstream()).toBe(2);
  });

  it.each(NEVER_CACHED.map((r) => [r.name, r] as const))(
    "%s (never cached): two concurrent read-path calls make one upstream call each (LT13, LT14, LT18)",
    async (_name, row) => {
      const r = await rig(row);
      const a = r.scope(() => call(r, row));
      const b = r.scope(() => call(r, row));
      await r.arrived(2);
      r.release();
      await Promise.all([a, b]);
      expect(r.upstream()).toBe(2);
    },
  );

  it("a write-path call (no request scope) never joins an in-flight read-path call (LT13, LT14, LT18)", async () => {
    const row = CACHED[2]!;
    const r = await rig(row);
    const read = r.scope(() => call(r, row));
    await r.arrived(1);
    const write = call(r, row);
    await r.arrived(2);
    r.release();
    await Promise.all([read, write]);
    expect(r.upstream()).toBe(2);
  });

  it("a read-path call never joins an in-flight write-path call", async () => {
    const row = CACHED[2]!;
    const r = await rig(row);
    const write = call(r, row);
    await r.arrived(1);
    const read = r.scope(() => call(r, row));
    await r.arrived(2);
    r.release();
    await Promise.all([read, write]);
    expect(r.upstream()).toBe(2);
  });

  it("a rejected shared call rejects both callers and is not kept: the next call goes upstream", async () => {
    const row = CACHED[2]!;
    let failing = true;
    const r = await rig(row, (c) =>
      failing && c.path === row.path
        ? { status: 404, body: { detail: "nope" } }
        : gatewayHandler()(c, 1),
    );
    const a = r.scope(() => call(r, row));
    await r.arrived(1);
    const b = r.scope(() => call(r, row));
    await r.gatesPassed(2);
    await macrotask();
    r.release();
    const both = await Promise.allSettled([a, b]);
    expect(both.map((x) => x.status)).toEqual(["rejected", "rejected"]);
    expect(r.upstream()).toBe(1);
    failing = false;
    await expect(r.scope(() => call(r, row))).resolves.toBeDefined();
    expect(r.upstream()).toBe(2);
  });

  it("the toggle gate still runs for every sharing caller", async () => {
    const row = CACHED[2]!;
    const r = await rig(row);
    const a = r.scope(() => call(r, row));
    await r.arrived(1);
    const b = r.scope(() => call(r, row));
    await r.gatesPassed(2);
    r.release();
    await Promise.all([a, b]);
    expect(r.upstream()).toBe(1);
  });
});
