import { describe, expect, it, vi } from "vitest";

import {
  BODY,
  CALLERS,
  decide,
  defineDecisionContract,
  requestKey,
  requestRow,
  setupKeyRequestSuite,
  setToggles,
  L7_TOGGLES,
  writeCalls,
} from "@/test/support/key-request-support";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4
// ("Reject takes an optional reason. The requester is notified."), flow 7
// (audit litellm.keyrequest.reject), flow 8 (order: session, permission before
// parsing, body 400, toggle 403); Access Control BR7 (the reason is plain
// text, at most 280 characters, never copied into notifications); tests
// T-L7-1, T-L7-4. The shared decision contract covers the role table, the
// requester refusal, the race and the toggles.
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const state = setupKeyRequestSuite();

defineDecisionContract(state, "reject");

describe("POST /api/litellm/key-requests/[id]/reject: the optional reason (flow 4; BR7)", () => {
  it("stores the reason and shows it in the view; no LiteLLM call", async () => {
    const made = await requestKey("memberA");
    const done = await decide("teamAdminA", made.id, "reject", {
      reason: "Use the shared key",
    });
    expect(done.status).toBe(200);
    expect(done.body.data.request).toMatchObject({
      status: "rejected",
      rejectReason: "Use the shared key",
      decidedBy: { oid: CALLERS.teamAdminA.oid },
    });
    expect(await requestRow(made.id)).toMatchObject({
      status: "rejected",
      rejectReason: "Use the shared key",
    });
    expect(writeCalls(state)).toEqual([]);
  });

  it("with no body at all, or an empty one, the reason is absent, never null", async () => {
    const a = await requestKey("memberA");
    expect((await decide("admin", a.id, "reject")).status).toBe(200);
    const b = await requestKey("memberA", { ...BODY, alias: "second" });
    expect((await decide("admin", b.id, "reject", {})).status).toBe(200);
    expect(await requestRow(a.id)).not.toHaveProperty("rejectReason");
    expect(await requestRow(b.id)).not.toHaveProperty("rejectReason");
  });

  it.each([
    ["a reason over 280 characters", { reason: "x".repeat(281) }],
    ["a reason with a control character", { reason: "a\u0000b" }],
    ["a field outside the schema", { reason: "ok", status: "approved" }],
  ])(
    "%s is 400 BAD_REQUEST and the request stays pending",
    async (_n, body) => {
      const made = await requestKey("memberA");
      const done = await decide("admin", made.id, "reject", body);
      expect(done.status).toBe(400);
      expect(done.body.error.code).toBe("BAD_REQUEST");
      expect((await requestRow(made.id))?.status).toBe("pending");
    },
  );

  it("order: a malformed body is 400 even while the toggle is off", async () => {
    const made = await requestKey("memberA");
    await setToggles({ ...L7_TOGGLES, rejectKeyRequest: false });
    const done = await decide("admin", made.id, "reject", {
      reason: "x".repeat(281),
    });
    expect(done.status).toBe(400);
  });
});
