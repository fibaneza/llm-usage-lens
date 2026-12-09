import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resetDeniedAudit } from "@/lib/data/access/audit";
import { createFakeLiteLLM } from "@/test/fakes/fake-litellm";
import { viewsHandler } from "@/test/fakes/fake-litellm-views";
import { seedLiteLLMConnection } from "@/test/support/invite-accept-support";
import { resetFakeCache } from "@/test/fakes/next-cache-fake";
import { CALL_BUDGETS } from "@/test/call-budgets";
import { countCalls } from "@/test/support/call-budget";
import { rollups } from "@/test/fixtures/scope-fixtures";
import { SESSIONS, invoke } from "@/test/support/governance-route-support";
import { seedWorld } from "@/test/support/matrix-route-support";
import { ROUTE_REGISTRY, type RouteEntry } from "@/test/route-registry";
import {
  clearTable,
  ensureTestTable,
  loadFixtures,
} from "@/test/support/test-support";

// PERF-0 baseline: the budgets in test/call-budgets.ts are the measured counts
// of this suite; later PERF units lower them, never raise them (T-PF0-2).
// Source: implementation-phases - Performance and caching, T-PF0-1, T-PF0-2;
// Rule 60.24 (counts asserted, never timings). Set CALL_BUDGET_REPORT=<file>
// to write the measured counts as JSON (used to refresh the table).
const h = vi.hoisted(() => {
  vi.stubEnv("LITELLM_SERVICE_KEY", "sk-call-budget-sentinel-0001");
  vi.stubEnv("LITELLM_ALLOWED_HOSTS", "litellm.test:4000");
  return { authMock: vi.fn() };
});
vi.mock("@/auth", () => ({ auth: h.authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.fakeNextCache;
});

const API_DIR = join(__dirname, "..");
const reads = ROUTE_REGISTRY.filter((e) => e.method === "GET");

type Handler = (
  request: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;

const fill = (pattern: string, params: Record<string, string>) =>
  pattern.replace(/\[(\w+)\]/g, (_m, name: string) =>
    encodeURIComponent(params[name] ?? name),
  );

// The registry's ranking query has no required `tab`, so it answers 400 and
// would count nothing; measure the real read.
const QUERY_OVERRIDES: Record<string, string> = {
  "GET ranking/route.ts": "dateFrom=2026-10-01&dateTo=2026-10-03&tab=teams",
};

const measured: Record<
  string,
  { dynamo: number; litellm: number; status: number }
> = {};

beforeAll(ensureTestTable);
beforeEach(async () => {
  vi.stubGlobal("fetch", createFakeLiteLLM(viewsHandler()).fetch);
  resetFakeCache();
  h.authMock.mockReset();
  const admin = SESSIONS.admin;
  h.authMock.mockResolvedValue({
    user: {
      oid: admin.oid,
      name: admin.name,
      roles: [...admin.roles],
      authTime: Math.floor(Date.now() / 1000),
    },
  });
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  await loadFixtures({ rollups: rollups() });
  // A stored connection, so LiteLLM routes reach the upstream (the baseline
  // would otherwise count the `not_configured` short-circuit as zero calls).
  await seedLiteLLMConnection();
});

async function measure(entry: RouteEntry) {
  const mod = (await import(/* @vite-ignore */ join(API_DIR, entry.file))) as {
    GET: Handler;
  };
  const params = entry.params.valid;
  const query = QUERY_OVERRIDES[entry.key] ?? entry.query;
  const { result, counts } = await countCalls(() =>
    invoke(mod.GET, {
      method: "GET",
      path: `${fill(entry.pattern, params)}${query ? `?${query}` : ""}`,
      params,
    }),
  );
  await result.text();
  return { status: result.status, counts };
}

describe("per-route call budget (T-PF0-2)", () => {
  it("has a budget for every GET route in the registry and no stale budget", () => {
    const keys = reads.map((e) => e.key).sort();
    expect(Object.keys(CALL_BUDGETS).sort()).toEqual(keys);
  });

  it.each(reads.map((e) => [e.key, e] as const))(
    "%s stays within its DynamoDB and LiteLLM call budget (cold, internal-admin)",
    async (key, entry) => {
      const { status, counts } = await measure(entry);
      // A 400 would mean the route never read anything (a bad fixture query).
      expect(status, key).not.toBe(400);
      expect(status, key).toBeLessThan(500);
      measured[key] = {
        dynamo: counts.dynamo,
        litellm: counts.litellm,
        status,
      };
      const budget = CALL_BUDGETS[key];
      expect(budget, `${key} has no budget`).toBeDefined();
      if (!budget) return;
      expect(counts.dynamo, `${key} DynamoDB commands`).toBeLessThanOrEqual(
        budget.dynamo,
      );
      expect(counts.litellm, `${key} LiteLLM calls`).toBeLessThanOrEqual(
        budget.litellm,
      );
    },
  );
});

// Writes the measured counts when CALL_BUDGET_REPORT is set (not a test case).
afterAll(() => {
  const file = process.env.CALL_BUDGET_REPORT;
  if (file) writeFileSync(file, JSON.stringify(measured, null, 2));
});
