import { describe, expect, it, vi } from "vitest";

import { createAppTeam } from "@/lib/data/access/app-teams";
import { putTeamLink } from "@/lib/data/litellm/team-links";
import { ctxAt, ok } from "@/test/support/access-test-support";
import {
  call,
  setupViewsSuite,
  stubLiteLLMEnv,
} from "@/test/fakes/fake-litellm-views";
import { signInAs } from "@/test/fixtures/scope-fixtures";

// Source: implementation-phases - SV1, SV-D4 / T-SV1-4 (review S5): the
// orphans route's getTeam calls (one per team link) go through runBounded
// with the limit used elsewhere (5), so at most 5 LiteLLM calls are in
// flight. getTeam is replaced by a counter that settles on a macrotask turn
// (no wall-clock wait, Rule 60.24). The route's own contract is
// route.integration.test.ts.
const LIMIT = 5;
const LINKS = 12;
const flight = vi.hoisted(() => ({ current: 0, peak: 0, calls: 0 }));
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});
vi.mock("@/lib/litellm/operations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/litellm/operations")>();
  return {
    ...actual,
    getTeam: async () => {
      flight.calls += 1;
      flight.current += 1;
      flight.peak = Math.max(flight.peak, flight.current);
      await new Promise<void>((resolve) => setImmediate(resolve));
      flight.current -= 1;
      return { team_info: { members_with_roles: [] }, team_memberships: [] };
    },
  };
});

setupViewsSuite();

describe("GET /api/litellm/orphans fan-out (SV-D4, T-SV1-4)", () => {
  it(`keeps at most ${LIMIT} getTeam calls in flight across ${LINKS} team links`, async () => {
    for (let i = 0; i < LINKS; i += 1) {
      const { teamId } = ok(
        await createAppTeam(
          {
            name: `Guild ${i}`,
            departmentId: "dept-eng",
            departmentName: "Engineering",
          },
          ctxAt(undefined, `req-sv1-orph-${i}`),
        ),
      );
      ok(
        await putTeamLink(
          { teamId, litellmTeamId: `lt-sv1-${i}`, version: null },
          ctxAt(undefined, `req-sv1-orph-link-${i}`),
        ),
      );
    }
    signInAs("admin");
    stubLiteLLMEnv();
    const { GET } = await import("./route");
    const { res } = await call(GET, "/api/litellm/orphans");
    expect(res.status).toBe(200);
    expect(flight.calls).toBeGreaterThanOrEqual(LINKS);
    expect(flight.peak).toBeLessThanOrEqual(LIMIT);
  });
});
