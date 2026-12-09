import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "@/auth";
import {
  CALLERS,
  RANGE,
  get,
  seedOrg,
  signInAs,
  type CallerName,
} from "@/test/fixtures/scope-fixtures";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { GET as getOverview } from "@/app/api/overview/route";

import { loadOverview } from "./overview-loader";

// Source: implementation-phases - Performance and caching, T-PF4-1 (the route
// body is a loader shared with the page; the route's response is unchanged) and
// T-PF4-2 (SEC: the prefetch applies the route's session, scope and visibility
// filtering; a lead's prefetched data equals the lead's route response);
// Access Control - Enforcement; Rule 60.10 (authorization read per request).
// Real policy inputs from DynamoDB Local; only the session is mocked.
//
// Contract: `loadOverview({ session, range: { dateFrom, dateTo }, accountId? })`
// resolves to the parsed OverviewResponse - exactly the route's `data`.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});

beforeAll(ensureTestTable);
beforeEach(async () => {
  const { resetFakeCache } = await import("@/test/fakes/next-cache-fake");
  resetFakeCache();
  await clearTable();
  await seedOrg();
});

const RANGE_PARTS = { dateFrom: "2026-10-01", dateTo: "2026-10-03" };

async function sessionOf(name: CallerName) {
  signInAs(name);
  const session = await auth();
  if (!session) throw new Error("test session missing");
  return session;
}

describe("loadOverview (T-PF4-1, T-PF4-2)", () => {
  // SEC matrix: every caller kind, because scope filtering must be identical.
  it.each(Object.keys(CALLERS) as CallerName[])(
    "T-PF4-2 SEC: %s - loader output equals the route's data",
    async (name) => {
      const session = await sessionOf(name);

      const { res, body } = await get(getOverview, `/api/overview?${RANGE}`);
      const loaded = await loadOverview({ session, range: RANGE_PARTS });

      expect(res.status).toBe(200);
      expect(loaded).toEqual(body.data);
    },
  );

  it("T-PF4-1: admin sees non-empty data and a lead sees strictly less", async () => {
    const admin = await loadOverview({
      session: await sessionOf("admin"),
      range: RANGE_PARTS,
    });
    const lead = await loadOverview({
      session: await sessionOf("teamAdminA"),
      range: RANGE_PARTS,
    });

    expect(admin.totalCost).toBeGreaterThan(0);
    expect(lead.totalCost).toBeLessThan(admin.totalCost);
  });

  it("T-PF4-1: the route response keeps the { data } shape and no-store header", async () => {
    await sessionOf("admin");

    const { res, body } = await get(getOverview, `/api/overview?${RANGE}`);

    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(Object.keys(body)).toEqual(["data"]);
  });
});
