import { describe, expect, it, vi } from "vitest";

import {
  BASE_URL,
  DATES,
  HOST,
  expectError,
  setupViewsSuite,
  stubLiteLLMEnv,
} from "@/test/fakes/fake-litellm-views";
import { signInAs } from "@/test/fixtures/scope-fixtures";

// Source: implementation-phases - Performance and caching, T-PF3-4 (a GET with
// Cache-Control: no-cache bypasses and replaces, at most once per 10 s per key
// and task) and T-PF3-6 (the entry is scope-independent: authorization runs
// after the read on every request, T14; Access Control - Enforcement item 4);
// LiteLLM spec - Caching, "Server read cache".
//
// Contract: withRoute reads the GET's `Cache-Control` header and opens the
// request-memo scope with { bypassCache: true } when it contains `no-cache`.
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const state = setupViewsSuite();

const req = (path: string, noCache: boolean) =>
  new Request(`${BASE_URL}${path}`, {
    headers: {
      host: HOST,
      ...(noCache ? { "cache-control": "no-cache" } : {}),
    },
  });
const modelCalls = () =>
  state.fake.calls.filter((c) => c.path === "/models").length;
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("GET /api/litellm/models server read cache (T-PF3-2, T-PF3-4)", () => {
  async function load() {
    stubLiteLLMEnv();
    const { GET } = await import("../models/route");
    return (noCache = false) =>
      GET(req("/api/litellm/models", noCache), { params: Promise.resolve({}) });
  }

  it("a second GET within 5 minutes makes no upstream call; the response is the same", async () => {
    const get = await load();
    signInAs("admin");
    const first = await (await get()).json();
    advance(4 * 60_000);
    const second = await (await get()).json();
    expect(modelCalls()).toBe(1);
    expect(second).toEqual(first);
    advance(61_000);
    await get();
    expect(modelCalls()).toBe(2);
  });

  it("no-cache bypasses and replaces; a second inside 10 s gets the refreshed entry with no call; after 10 s a bypass is allowed again", async () => {
    const get = await load();
    signInAs("admin");
    await get();
    advance(1_000);
    await get(true);
    expect(modelCalls()).toBe(2);
    advance(5_000);
    await get(true);
    await get();
    expect(modelCalls()).toBe(2);
    advance(5_001);
    await get(true);
    expect(modelCalls()).toBe(3);
  });

  it("the bypass is not a way around authorization: a refused caller still gets 403 and no upstream call (T14)", async () => {
    const get = await load();
    signInAs("admin");
    await get();
    signInAs("memberA");
    const res = await get(true);
    await expectError(res, 403, "FORBIDDEN");
    expect(modelCalls()).toBe(1);
  });
});

describe("GET /api/litellm/teams/[teamId] one cached entry, scope applied per request (T-PF3-6, T14)", () => {
  async function load() {
    stubLiteLLMEnv();
    const { GET } = await import("../teams/[teamId]/route");
    return () =>
      GET(req(`/api/litellm/teams/team-a?${DATES}`, false), {
        params: Promise.resolve({ teamId: "team-a" }),
      });
  }
  const teamCalls = () =>
    state.fake.calls.filter(
      (c) =>
        c.path === "/team/info" || c.path === "/team/daily/activity/aggregated",
    ).length;

  it("an admin warms the entry; an out-of-scope caller still gets the hidden 404 with no upstream call; an in-scope lead is served from the entry", async () => {
    const get = await load();
    signInAs("admin");
    const warm = await get();
    expect(warm.status).toBe(200);
    const warmCalls = teamCalls();
    expect(warmCalls).toBeGreaterThan(0);

    signInAs("memberA");
    await expectError(await get(), 404, "NOT_FOUND");
    expect(teamCalls()).toBe(warmCalls);

    signInAs("teamAdminA");
    const lead = await get();
    expect(lead.status).toBe(200);
    expect(teamCalls()).toBe(warmCalls);
  });
});
