import { describe, expect, it, vi } from "vitest";

import {
  CALLERS,
  DAY_MS,
  NEW_KEY_VALUE,
  NOW,
  callsTo,
  decide,
  defineDecisionContract,
  listOwn,
  requestKey,
  requestRow,
  setupKeyRequestSuite,
  writeCalls,
} from "@/test/support/key-request-support";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4
// (approve is one conditional write pending -> approved, makes no LiteLLM call
// and its response carries no key; the approval sets revealExpiresAt = approval
// time + 7 days), flow 7 (audit litellm.keyrequest.approve); threats LT39,
// LT41; tests T-L7-1, T-L7-3, T-L7-4. The role table, the requester refusal,
// the race, the toggles, the re-reads and the notification are the shared
// decision contract (test/support/key-request-support.ts).
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const state = setupKeyRequestSuite();

defineDecisionContract(state, "approve");

describe("POST /api/litellm/key-requests/[id]/approve: what the approval writes (flow 4; T-L7-4)", () => {
  it("sets decidedBy, decidedAt and revealExpiresAt = approval + 7 days, bumps the version, and shows them in the view", async () => {
    const made = await requestKey("memberA");
    vi.setSystemTime(new Date(Date.parse(NOW) + 60_000));
    const done = await decide("teamAdminA", made.id, "approve");
    expect(done.status).toBe(200);
    const approvedAt = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect(done.body.data.request).toMatchObject({
      status: "approved",
      decidedAt: approvedAt,
      revealExpiresAt: new Date(
        Date.parse(approvedAt) + 7 * DAY_MS,
      ).toISOString(),
    });
    expect(await requestRow(made.id)).toMatchObject({
      status: "approved",
      decidedBy: CALLERS.teamAdminA.oid,
      version: 2,
    });
  });

  it("makes no LiteLLM write and no key call, and the response has no key (LT39)", async () => {
    const made = await requestKey("memberA");
    const done = await decide("admin", made.id, "approve");
    expect(writeCalls(state)).toEqual([]);
    expect(callsTo(state, "POST /key/generate")).toEqual([]);
    expect(done.text).not.toContain(NEW_KEY_VALUE);
    expect(done.text).not.toMatch(/sk-/);
  });

  it("an approved request that is not revealed within 7 days reads as expired in the list (T-L7-3)", async () => {
    const made = await requestKey("memberA");
    await decide("teamAdminA", made.id, "approve");
    vi.setSystemTime(new Date(Date.parse(NOW) + 7 * DAY_MS + 1000));
    const own = await listOwn("memberA");
    expect(own.body.data.items[0]).toMatchObject({
      id: made.id,
      status: "expired",
    });
  });
});
