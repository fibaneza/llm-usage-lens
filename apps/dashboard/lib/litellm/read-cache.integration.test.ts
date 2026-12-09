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
  OTHER_TEAM_ID,
  OTHER_USER_ID,
  TEAM_ID,
  TOKEN_A,
  USER_ID,
  gatewayHandler,
} from "@/test/fakes/fake-litellm-gateway";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  testDoc,
} from "@/test/support/test-support";

// Source: implementation-phases - Performance and caching, T-PF3-2, T-PF3-3,
// T-PF3-4, T-PF3-6; LiteLLM spec - Caching, "Server read cache" (the cached
// list and TTLs; never-cached operations; negative matches, errors and outages
// never stored; a successful write evicts its team's and user's entries,
// resetUserSpend the user's across all teams (RS2); bypass; write paths never
// read the cache: LT13, LT14, LT18).
//
// Contract (lib/litellm/operations.ts + lib/api/request-memo.ts):
//  - The cache is used only on the READ PATH: a call inside a request-memo
//    scope (`runWithRequestMemo`, opened by withRoute for GET). A call outside a
//    scope (a POST handler, a script: a write path) neither reads nor fills it.
//  - `runWithRequestMemo(fn, { bypassCache: true })` marks the scope as a GET
//    carrying `Cache-Control: no-cache`; withRoute sets it from the request.
//  - The entry is the raw upstream body, stored only after it passes the
//    operation's schema (B1: a contract_drift body is never cached), keyed by
//    route template, parameters and query; the toggle/edition gate
//    and input parsing still run for every call.
//  - A write that resolves evicts the entries of its team and user; one that
//    throws evicts nothing.
const KEY = "sk-fake-key-000";
const D1 = "2026-11-01";
const D2 = "2026-11-14";
const MIN = 60_000;
const CTX = { actor: { oid: "oid-actor-1", email: "admin@company.com" } };
const T0 = new Date("2026-12-09T10:00:00.000Z");

type Ops = Record<string, (...a: unknown[]) => Promise<unknown>>;
type Row = {
  name: string;
  path: string;
  args?: unknown;
  ttl?: number;
  enterprise?: boolean;
};

const CACHED: Row[] = [
  { name: "listProxyModels", path: "/models", ttl: 5 * MIN },
  {
    name: "findUserByEmail",
    path: "/user/list",
    args: { email: "jane@company.com" },
    ttl: 5 * MIN,
  },
  {
    name: "getTeam",
    path: "/team/info",
    args: { litellmTeamId: TEAM_ID },
    ttl: MIN,
  },
  { name: "listProxyTeams", path: "/team/list", ttl: MIN },
  {
    name: "getTeamDailySpend",
    path: "/team/daily/activity/aggregated",
    args: { litellmTeamId: TEAM_ID, startDate: D1, endDate: D2 },
    ttl: MIN,
  },
  {
    name: "getUserDailySpend",
    path: "/user/daily/activity",
    args: { litellmUserId: USER_ID, startDate: D1, endDate: D2 },
    ttl: MIN,
  },
  {
    name: "getGlobalSpendReport",
    path: "/global/spend/report",
    args: { startDate: D1, endDate: D2 },
    ttl: MIN,
    enterprise: true,
  },
];
const NEVER: Row[] = [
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

async function rig(opts: { enterprise?: boolean; handler?: FakeHandler } = {}) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  const enterprise = opts.enterprise === true;
  await testDoc().send(
    new PutCommand({
      TableName: TEST_TABLE_NAME,
      Item: {
        PK: "LITELLM#CONFIG",
        SK: "CONNECTION",
        baseUrl: enterprise
          ? "https://litellm.test"
          : "http://litellm.test:4000",
        version: 1,
        updatedAt: "2026-11-14T10:00:00.000Z",
      },
    }),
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
    opts.handler ??
      gatewayHandler({ edition: enterprise ? "enterprise" : "oss" }),
  );
  vi.stubGlobal("fetch", fake.fetch);
  const ops = (await import("./operations")) as unknown as Ops;
  const memo = await import("@/lib/api/request-memo");
  const read = <T>(fn: () => Promise<T>, bypassCache = false) =>
    memo.runWithRequestMemo(fn, { bypassCache });
  const upstream = (method: string, path: string) =>
    fake.calls.filter((c) => c.method === method && c.path === path).length;
  return { ops, fake, read, upstream };
}

const call = (r: Awaited<ReturnType<typeof rig>>, row: Row) =>
  r.ops[row.name]!(row.args);
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeAll(ensureTestTable);
beforeEach(clearTable);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("T-PF3-2 a read-path call of a cached operation", () => {
  it.each(CACHED.map((r) => [r.name, r] as const))(
    "%s: no upstream call inside its TTL, one after it",
    async (_n, row) => {
      const r = await rig({ enterprise: row.enterprise });
      await r.read(() => call(r, row));
      advance((row.ttl ?? 0) - 1);
      await r.read(() => call(r, row));
      expect(r.upstream("GET", row.path)).toBe(1);
      advance(2);
      await r.read(() => call(r, row));
      expect(r.upstream("GET", row.path)).toBe(2);
    },
  );

  it("a cached read returns the same parsed result as the upstream read", async () => {
    const r = await rig();
    const a = await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    const b = await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    expect(b).toEqual(a);
  });

  it("a negative findUserByEmail is never cached (T-PF3-2)", async () => {
    const r = await rig({ handler: gatewayHandler({ userExists: false }) });
    const row = CACHED[1]!;
    await r.read(() => call(r, row));
    await r.read(() => call(r, row));
    expect(r.upstream("GET", "/user/list")).toBe(2);
  });

  it("an upstream error and an outage are never cached (T-PF3-2)", async () => {
    let fail = true;
    const base = gatewayHandler();
    const r = await rig({
      // 401 is never retried by the client, so one failed call is one upstream call
      handler: (c, n) =>
        fail && c.path === "/team/list" ? { status: 401 } : base(c, n),
    });
    await expect(r.read(() => r.ops.listProxyTeams!())).rejects.toBeTruthy();
    expect(r.upstream("GET", "/team/list")).toBe(1);
    fail = false;
    await r.read(() => r.ops.listProxyTeams!()); // not served from the failure
    expect(r.upstream("GET", "/team/list")).toBe(2);
    await r.read(() => r.ops.listProxyTeams!()); // the success is cached
    expect(r.upstream("GET", "/team/list")).toBe(2);
  });

  it.each(NEVER.map((r) => [r.name, r] as const))(
    "%s (never cached): every call goes upstream (LT13, LT14, LT18)",
    async (_n, row) => {
      const r = await rig({ enterprise: row.enterprise });
      await r.read(() => call(r, row));
      await r.read(() => call(r, row));
      expect(r.upstream("GET", row.path)).toBe(2);
    },
  );

  it("confirmTeamExists (a link-time check) always goes upstream (LT13)", async () => {
    const r = await rig();
    await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    await r.read(() => r.ops.confirmTeamExists!({ litellmTeamId: TEAM_ID }));
    expect(r.upstream("GET", "/team/info")).toBe(2);
  });
});

describe("T-PF3-3 a successful write evicts its team's and user's entries", () => {
  async function warm(r: Awaited<ReturnType<typeof rig>>) {
    await r.read(async () => {
      await r.ops.getTeam!({ litellmTeamId: TEAM_ID });
      await r.ops.getTeam!({ litellmTeamId: OTHER_TEAM_ID });
      await r.ops.getUserDailySpend!({
        litellmUserId: USER_ID,
        startDate: D1,
        endDate: D2,
      });
      await r.ops.getUserDailySpend!({
        litellmUserId: OTHER_USER_ID,
        startDate: D1,
        endDate: D2,
      });
    });
  }
  const reread = (r: Awaited<ReturnType<typeof rig>>) =>
    r.read(async () => {
      await r.ops.getTeam!({ litellmTeamId: TEAM_ID });
      await r.ops.getTeam!({ litellmTeamId: OTHER_TEAM_ID });
      await r.ops.getUserDailySpend!({
        litellmUserId: USER_ID,
        startDate: D1,
        endDate: D2,
      });
      await r.ops.getUserDailySpend!({
        litellmUserId: OTHER_USER_ID,
        startDate: D1,
        endDate: D2,
      });
    });

  it("setTeamBudget evicts that team's entries only", async () => {
    const r = await rig();
    await warm(r);
    await r.ops.setTeamBudget!({ litellmTeamId: TEAM_ID, maxBudget: 50 }, CTX);
    await reread(r);
    expect(r.upstream("GET", "/team/info")).toBe(3); // TEAM_ID again, OTHER cached
    expect(r.upstream("GET", "/user/daily/activity")).toBe(2);
  });

  it("setMemberBudget evicts its team's and its user's entries, not another user's", async () => {
    const r = await rig();
    await warm(r);
    await r.ops.setMemberBudget!(
      { litellmTeamId: TEAM_ID, litellmUserId: USER_ID, maxBudgetInTeam: 5 },
      CTX,
    );
    await reread(r);
    expect(r.upstream("GET", "/team/info")).toBe(3);
    expect(r.upstream("GET", "/user/daily/activity")).toBe(3); // USER_ID only
  });

  it("resetUserSpend evicts the user's entries across all teams (RS2); an unrelated user's stay", async () => {
    const r = await rig();
    // resetUserSpend is off by default (LD10): enable its toggle.
    await testDoc().send(
      new PutCommand({
        TableName: TEST_TABLE_NAME,
        Item: {
          PK: "LITELLM#CONFIG",
          SK: "TOGGLES",
          version: 1,
          toggles: { resetUserSpend: true },
          updatedAt: "2026-11-14T10:00:00.000Z",
        },
      }),
    );
    await warm(r);
    await r.ops.resetUserSpend!({ litellmUserId: USER_ID }, CTX);
    await reread(r);
    // both teams list USER_ID as a member in the fake, so both are re-read
    expect(r.upstream("GET", "/team/info")).toBe(4);
    expect(r.upstream("GET", "/user/daily/activity")).toBe(3); // OTHER_USER_ID cached
  });

  it("a failed write evicts nothing", async () => {
    const base = gatewayHandler();
    const r = await rig({
      handler: (c, n) =>
        c.method === "POST" && c.path === "/team/update"
          ? { status: 500, body: { detail: "boom" } }
          : base(c, n),
    });
    await warm(r);
    await expect(
      r.ops.setTeamBudget!({ litellmTeamId: TEAM_ID, maxBudget: 50 }, CTX),
    ).rejects.toBeTruthy();
    await reread(r);
    expect(r.upstream("GET", "/team/info")).toBe(2);
    expect(r.upstream("GET", "/user/daily/activity")).toBe(2);
  });
});

describe("T-PF3-4 bypass inside a read scope (Design System - Refresh)", () => {
  it("a no-cache scope goes upstream and replaces the entry; a second inside 10 s gets it with no call; after 10 s it goes upstream again", async () => {
    const r = await rig();
    const row = CACHED[3]!; // listProxyTeams
    await r.read(() => call(r, row));
    advance(1_000);
    await r.read(() => call(r, row), true);
    expect(r.upstream("GET", row.path)).toBe(2);
    advance(5_000);
    await r.read(() => call(r, row), true);
    await r.read(() => call(r, row)); // plain read: the refreshed entry
    expect(r.upstream("GET", row.path)).toBe(2);
    advance(5_001);
    await r.read(() => call(r, row), true);
    expect(r.upstream("GET", row.path)).toBe(3);
  });

  it("a bypass never reaches a never-cached operation's cache: it has none (LT13)", async () => {
    const r = await rig();
    const row = NEVER[0]!;
    await r.read(() => call(r, row), true);
    await r.read(() => call(r, row), true);
    expect(r.upstream("GET", row.path)).toBe(2);
  });
});

describe("T-PF3-6 (SEC) write paths never read from the cache - LT13, LT14, LT18", () => {
  it("a call outside a read scope goes upstream even when a read scope has the entry warm, and does not fill the cache", async () => {
    const r = await rig();
    await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    await r.ops.getTeam!({ litellmTeamId: TEAM_ID });
    await r.ops.getTeam!({ litellmTeamId: TEAM_ID });
    expect(r.upstream("GET", "/team/info")).toBe(3);

    const cold = await rig();
    await cold.ops.getTeam!({ litellmTeamId: TEAM_ID }); // write path: not stored
    await cold.read(() => cold.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    expect(cold.upstream("GET", "/team/info")).toBe(2);
  });

  it("addTeamMember's user lookup stays live after a warm findUserByEmail (privileged-target check)", async () => {
    const r = await rig();
    await r.read(() => r.ops.findUserByEmail!({ email: "jane@company.com" }));
    expect(r.upstream("GET", "/user/list")).toBe(1);
    await r.ops.addTeamMember!(
      { litellmTeamId: TEAM_ID, email: "jane@company.com" },
      CTX,
    );
    expect(r.upstream("GET", "/user/list")).toBe(2);
  });

  it("a write-path read after a warm entry sees a changed upstream value at once (a budget check never uses a stale body)", async () => {
    let spend = 1;
    const base = gatewayHandler();
    const r = await rig({
      handler: (c, n) => {
        const reply = base(c, n);
        if (
          c.path === "/team/info" &&
          reply !== "hang" &&
          reply !== "network-error"
        ) {
          const b = reply.body as { team_info: { spend: number } };
          return {
            ...reply,
            body: { ...b, team_info: { ...b.team_info, spend } },
          };
        }
        return reply;
      },
    });
    await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    spend = 99;
    const live = (await r.ops.getTeam!({ litellmTeamId: TEAM_ID })) as {
      team_info: { spend: number };
    };
    expect(live.team_info.spend).toBe(99);
  });
});

describe("T-PF3-2 a body that fails the schema is never cached (B1)", () => {
  it("a drifted 2xx is not stored: the next read goes upstream and a valid body is then cached", async () => {
    let drift = true;
    const base = gatewayHandler();
    const r = await rig({
      handler: (c, n) =>
        drift && c.path === "/team/list"
          ? { status: 200, body: { unexpected: "shape" } }
          : base(c, n),
    });
    await expect(r.read(() => r.ops.listProxyTeams!())).rejects.toBeTruthy();
    expect(r.upstream("GET", "/team/list")).toBe(1);
    drift = false;
    await r.read(() => r.ops.listProxyTeams!());
    expect(r.upstream("GET", "/team/list")).toBe(2);
    await r.read(() => r.ops.listProxyTeams!());
    expect(r.upstream("GET", "/team/list")).toBe(2);
  });
});

describe("T-PF3-3 a read in flight across a write is not stored (W1)", () => {
  it("a read-path fetch that started before a write and settled after its eviction is not cached", async () => {
    const r = await rig();
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    let hold = true;
    const real = r.fake.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await real(input, init); // the pre-write body
        if (hold && String(input).includes("/team/info")) {
          hold = false;
          await gate;
        }
        return res;
      },
    );
    const held = r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    await vi.waitFor(() => expect(r.upstream("GET", "/team/info")).toBe(1));
    await r.ops.setTeamBudget!({ litellmTeamId: TEAM_ID, maxBudget: 50 }, CTX);
    release();
    await held;
    const before = r.upstream("GET", "/team/info");
    await r.read(() => r.ops.getTeam!({ litellmTeamId: TEAM_ID }));
    expect(r.upstream("GET", "/team/info")).toBe(before + 1);
  });
});
