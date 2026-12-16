import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DATES,
  call,
  setupViewsSuite,
  stubLiteLLMEnv,
} from "@/test/fakes/fake-litellm-views";
import { createAppTeam } from "@/lib/data/access/app-teams";
import { ctxAt, ok } from "@/test/support/access-test-support";
import { signInAs } from "@/test/fixtures/scope-fixtures";

// Source: implementation-phases - SV1, SV-D4 / T-SV1-4 (review S5): the org
// route's per-team membership reads for unlinked teams go through runBounded
// with the limit used elsewhere (5, READ_CONCURRENCY in this route), so at
// most 5 are in flight. Each read settles on a macrotask turn, no wall-clock
// wait (Rule 60.24). The route's own contract is route.integration.test.ts.
const LIMIT = 5;
const flight = vi.hoisted(() => ({ current: 0, peak: 0, reads: 0 }));
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});
vi.mock("@/lib/data/access/team-member-lookup", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/data/access/team-member-lookup")
    >();
  return {
    ...actual,
    listAllTeamMemberOids: async (teamId: string) => {
      flight.reads += 1;
      flight.current += 1;
      flight.peak = Math.max(flight.peak, flight.current);
      await new Promise<void>((resolve) => setImmediate(resolve));
      flight.current -= 1;
      return actual.listAllTeamMemberOids(teamId);
    },
  };
});

setupViewsSuite();
beforeEach(() => {
  flight.current = 0;
  flight.peak = 0;
  flight.reads = 0;
});

describe("GET /api/litellm/org fan-out (SV-D4, T-SV1-4)", () => {
  it(`reads the unlinked teams' members with at most ${LIMIT} in flight`, async () => {
    for (let i = 0; i < 12; i += 1) {
      ok(
        await createAppTeam(
          {
            name: `Guild ${i}`,
            departmentId: "dept-eng",
            departmentName: "Engineering",
          },
          ctxAt(undefined, `req-sv1-org-${i}`),
        ),
      );
    }
    signInAs("admin");
    stubLiteLLMEnv();
    const { GET } = await import("./route");
    const { res } = await call(GET, `/api/litellm/org?${DATES}`);
    expect(res.status).toBe(200);
    expect(flight.reads).toBeGreaterThanOrEqual(12);
    expect(flight.peak).toBeLessThanOrEqual(LIMIT);
  });
});
