import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { get, seedOrg, signInAs } from "@/test/fixtures/scope-fixtures";
import { RANGE_Q, seedLedger } from "@/test/support/budget-reset-support";
import { resetFakeCache } from "@/test/fakes/next-cache-fake";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { GET } from "./route";

// Source: implementation-phases - SV1, SV-D3 / T-SV1-3 (S4): the read path
// reads the account registry through getAllAccountsCached, so two requests
// make one registry read (cache stubbed with the in-memory fake, as the
// other cached-read tests do). Registry reads are counted by wrapping
// getAllAccounts, which the cached read calls on a miss.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});
const registryReads = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/data/account-meta", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/data/account-meta")>();
  return {
    ...actual,
    getAllAccounts: async () => {
      registryReads.count += 1;
      return actual.getAllAccounts();
    },
  };
});

beforeAll(ensureTestTable);
beforeEach(async () => {
  resetFakeCache();
  registryReads.count = 0;
  await clearTable();
  await seedOrg();
  await seedLedger();
});

describe("GET /api/budget-resets account registry (SV-D3, T-SV1-3)", () => {
  it("two requests read the account registry once", async () => {
    signInAs("admin");
    const first = await get(GET, `/api/budget-resets?${RANGE_Q}`);
    const second = await get(GET, `/api/budget-resets?${RANGE_Q}`);
    expect(first.res.status).toBe(200);
    expect(second.res.status).toBe(200);
    expect(registryReads.count).toBe(1);
  });
});
