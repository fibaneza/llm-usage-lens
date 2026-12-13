import { KeyRevealResponseSchema } from "@llm-usage-lens/shared";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BODY,
  CALLERS,
  DAY_MS,
  L7_TOGGLES,
  LTEAM,
  MEMBER_A_LUSER,
  NEW_KEY_VALUE,
  NEW_TOKEN,
  NOW,
  approvedRequest,
  auditWith,
  bodyOf,
  callsTo,
  decide,
  expectNotLogged,
  expectValueNeverStored,
  installKeyRequestFake,
  keyRequestAudit,
  listOwn,
  requestKey,
  requestRow,
  reveal,
  seedRequest,
  setCeiling,
  setToggles,
  setupKeyRequestSuite,
  spyOnLogs,
} from "@/test/support/key-request-support";
import { removeMember } from "@/lib/data/access/affiliations";
import { deleteTeamLink } from "@/lib/data/litellm/team-links";
import { installFakeOtel, recordedSpans } from "@/test/fakes/otel-fake";
import { ctxAt, ok } from "@/test/support/access-test-support";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 5
// ("Create and reveal once": the requester only, on their own approved request
// until revealExpiresAt; the server re-checks membership, link, both toggles,
// the privileged-target rule and the requested models and limits against the
// team as it is now; approved -> revealing is conditional; generateMemberKey
// with metadata.source "key-request"; one transaction revealing -> revealed +
// token id + audit; the value is in exactly that one response; a LiteLLM
// failure returns the request to approved and is audited failed; a request
// left in revealing cannot be revealed again), flow 7 (audit), flow 8 (order of
// checks); threats LT39, LT40, LT42, LT43, LT9, LT18; tests T-L7-1, T-L7-3,
// T-L7-5, T-L7-6, T-L7-7. The 401, Origin, no-store and 400 sweeps are the
// shared route-contract suite's.
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const failComplete = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/data/litellm/key-requests", async (importOriginal) => {
  const mod =
    await importOriginal<typeof import("@/lib/data/litellm/key-requests")>();
  return {
    ...mod,
    beginReveal: async (...args: Parameters<typeof mod.beginReveal>) => {
      const begun = await mod.beginReveal(...args);
      preNetwork.toggleFails = preNetwork.armToggleFailure;
      return begun;
    },
    completeReveal: (...args: Parameters<typeof mod.completeReveal>) =>
      failComplete.on
        ? Promise.reject(new Error("final write failed"))
        : mod.completeReveal(...args),
  };
});

// FU1 (T-FU1-5): a failing toggle read inside revealKeyRequest's gate (armed
// right after beginReveal, so the route's earlier toggle reads are unaffected).
const preNetwork = vi.hoisted(() => ({
  armToggleFailure: false,
  toggleFails: false,
}));
vi.mock("@/lib/data/litellm/toggles", async (importOriginal) => {
  const mod =
    await importOriginal<typeof import("@/lib/data/litellm/toggles")>();
  return {
    ...mod,
    getOperationToggles: () =>
      preNetwork.toggleFails
        ? Promise.reject(new Error("toggle read down"))
        : mod.getOperationToggles(),
  };
});
const STRAY_KEY_EVENT = "key-request.reveal.stray-key";
beforeAll(() => installFakeOtel());
beforeEach(() => {
  recordedSpans.length = 0;
  failComplete.on = false;
  preNetwork.armToggleFailure = false;
  preNetwork.toggleFails = false;
});
const strayEvents = () =>
  recordedSpans.flatMap((s) =>
    s.events.filter((e) => e.name === STRAY_KEY_EVENT),
  );
const expectNoValueRecorded = () => {
  const dump = JSON.stringify(
    recordedSpans.map((s) => ({
      name: s.name,
      attributes: s.attributes,
      events: s.events,
      exceptions: s.exceptions.map(String),
    })),
  );
  expect(dump).not.toContain(NEW_KEY_VALUE);
};

const state = setupKeyRequestSuite();
const MISSING = "00000000-0000-4000-8000-0000000000ff";
const generates = () => callsTo(state, "POST /key/generate");

describe("POST /api/litellm/key-requests/[id]/reveal: only the requester (LT39; T-L7-1, T-L7-5; complete, it is security)", () => {
  it.each([
    "admin",
    "orgAdmin",
    "teamAdminA",
    "deptAdminEng",
    "memberB",
    "auditor",
    "viewerNone",
  ] as const)(
    "%s on someone else's approved request is the missing-request 404, no LiteLLM call, the request stays approved",
    async (who) => {
      const id = await approvedRequest();
      const before = state.fake.calls.length;
      const other = await reveal(who, id);
      const missing = await reveal(who, MISSING);
      expect(other.status).toBe(404);
      expect(other.body.error.code).toBe("NOT_FOUND");
      expect(other.text).toBe(missing.text);
      expect(other.text).not.toContain(NEW_KEY_VALUE);
      expect(state.fake.calls).toHaveLength(before);
      expect((await requestRow(id))?.status).toBe("approved");
    },
  );

  it("the approver who approved it cannot reveal it either (LT39)", async () => {
    const made = await requestKey("memberA");
    await decide("teamAdminA", made.id, "approve");
    expect((await reveal("teamAdminA", made.id)).status).toBe(404);
    expect(generates()).toEqual([]);
  });

  it("a missing request is 404 NOT_FOUND for the would-be requester too", async () => {
    const out = await reveal("memberA", MISSING);
    expect(out.status).toBe(404);
  });
});

describe("POST .../reveal: only an approved, unexpired request can be revealed (flow 5, 6; T-L7-3, T-L7-5)", () => {
  const REQUEST_ID = "00000000-0000-4000-8000-0000000000d1";
  const hours = (n: number) => new Date(Date.parse(NOW) + n * 3_600_000);

  it.each([
    ["a pending request", { status: "pending" }],
    [
      "a rejected request",
      { status: "rejected", decidedBy: CALLERS.admin.oid },
    ],
    [
      "a revealed request (LT42: a replay)",
      {
        status: "revealed",
        tokenId: "tok-1",
        decidedBy: CALLERS.admin.oid,
        revealExpiresAt: hours(24).toISOString(),
      },
    ],
    [
      "a request left in revealing (fail closed)",
      {
        status: "revealing",
        decidedBy: CALLERS.admin.oid,
        revealExpiresAt: hours(24).toISOString(),
      },
    ],
    [
      "an expired pending request",
      { status: "pending", createdAt: "2026-11-01T00:00:00.000Z" },
    ],
    [
      "an approved request past revealExpiresAt",
      {
        status: "approved",
        decidedBy: CALLERS.admin.oid,
        decidedAt: "2026-11-01T00:00:00.000Z",
        revealExpiresAt: "2026-11-08T00:00:00.000Z",
      },
    ],
  ])(
    "%s is 409 CONFLICT for its requester, no LiteLLM call",
    async (_n, over) => {
      await seedRequest({ requestId: REQUEST_ID, ...over });
      const out = await reveal("memberA", REQUEST_ID);
      expect(out.status).toBe(409);
      expect(out.body.error.code).toBe("CONFLICT");
      expect(generates()).toEqual([]);
    },
  );

  it("an approved request is expired at revealExpiresAt, not revealable then (boundary)", async () => {
    const id = await approvedRequest();
    const due = Date.parse(String((await requestRow(id))?.revealExpiresAt));
    vi.setSystemTime(new Date(due));
    expect((await reveal("memberA", id)).status).toBe(409);
    expect(generates()).toEqual([]);
  });
});

describe("POST .../reveal: the key is created exactly once and returned once (flow 5; LT9, LT39, LT42; T-L7-6)", () => {
  it("makes exactly one POST /key/generate with the requested values and metadata.source key-request, and answers with the value, no-store", async () => {
    const made = await requestKey("memberA", {
      ...BODY,
      maxBudget: 5,
      budgetDuration: "30d",
      tpmLimit: 100,
    });
    await decide("teamAdminA", made.id, "approve");
    const out = await reveal("memberA", made.id);
    expect(out.status).toBe(200);
    expect(out.res.headers.get("cache-control")).toBe("private, no-store");
    expect(KeyRevealResponseSchema.parse(out.body.data)).toMatchObject({
      key: NEW_KEY_VALUE,
      tokenId: NEW_TOKEN,
    });
    expect(out.text.split(NEW_KEY_VALUE)).toHaveLength(2);

    expect(generates()).toHaveLength(1);
    expect(bodyOf(generates()[0])).toMatchObject({
      team_id: LTEAM["team-a"],
      user_id: MEMBER_A_LUSER,
      models: ["claude-sonnet"],
      max_budget: 5,
      budget_duration: "30d",
      rpm_limit: 3,
      tpm_limit: 100,
      duration: "30d",
      key_alias: "ci-key",
      metadata: { source: "key-request", dashboardTeamId: "team-a" },
    });
  });

  it("moves the request to revealed with the token id and writes the reveal record and the key-generation record, none with the value", async () => {
    const spies = spyOnLogs();
    const id = await approvedRequest();
    const out = await reveal("memberA", id);
    expect(out.status).toBe(200);
    expect(await requestRow(id)).toMatchObject({
      status: "revealed",
      tokenId: NEW_TOKEN,
    });
    const reveals = (await keyRequestAudit()).filter(
      (r) => r.action === "litellm.keyrequest.reveal",
    );
    expect(reveals).toHaveLength(1);
    expect(reveals[0]).toMatchObject({
      result: "success",
      actor: CALLERS.memberA.oid,
    });
    expect(await auditWith("litellm.key.")).toHaveLength(1);
    await expectValueNeverStored(NEW_KEY_VALUE, state);
    expectNotLogged(spies, NEW_KEY_VALUE);
  });

  it("the value is in that one response only: the list, the approver's list and a second reveal never carry it", async () => {
    const id = await approvedRequest();
    expect((await reveal("memberA", id)).status).toBe(200);
    const own = await listOwn("memberA");
    expect(own.text).not.toContain(NEW_KEY_VALUE);
    expect(own.body.data.items[0]).toMatchObject({
      id,
      status: "revealed",
      tokenId: NEW_TOKEN,
    });
    const second = await reveal("memberA", id);
    expect(second.status).toBe(409);
    expect(second.text).not.toContain(NEW_KEY_VALUE);
    expect(generates()).toHaveLength(1);
  });

  it("two simultaneous reveals create one key: one 200, one 409, one POST /key/generate (LT42)", async () => {
    const id = await approvedRequest();
    const [a, b] = await Promise.all([
      reveal("memberA", id),
      reveal("memberA", id),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(generates()).toHaveLength(1);
    const winner = a.status === 200 ? a : b;
    const loser = a.status === 200 ? b : a;
    expect(winner.text).toContain(NEW_KEY_VALUE);
    expect(loser.text).not.toContain(NEW_KEY_VALUE);
  });

  it("reads the team again at the reveal (never the stored request alone; LT40)", async () => {
    const id = await approvedRequest();
    const before = callsTo(state, "GET /team/info").length;
    await reveal("memberA", id);
    expect(callsTo(state, "GET /team/info").length).toBeGreaterThan(before);
  });

  it("a ceiling lowered after the request does not stop its reveal: the ceiling applies to new requests (T-L7-8)", async () => {
    const made = await requestKey("memberA", { ...BODY, expiryDays: 60 });
    await decide("teamAdminA", made.id, "approve");
    await setCeiling(30);
    expect((await reveal("memberA", made.id)).status).toBe(200);
    expect(bodyOf(generates()[0])).toMatchObject({ duration: "60d" });
  });
});

describe("POST .../reveal: a LiteLLM failure fails closed and is audited (flow 5, 7; LT42; T-L7-6; l7-fixes C1)", () => {
  it.each([400, 403])(
    "a definite %s refusal on /key/generate returns the request to approved, audits `failed`, shows no value, and the reveal can be tried again (C1)",
    async (status) => {
      const id = await approvedRequest();
      installKeyRequestFake(
        state,
        {},
        { failWrite: { path: /^\/key\/generate$/, status } },
      );
      const failed = await reveal("memberA", id);
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(failed.text).not.toContain(NEW_KEY_VALUE);
      expect(failed.text).not.toContain("upstream boom");
      expect((await requestRow(id))?.status).toBe("approved");
      const records = (await keyRequestAudit()).filter(
        (r) => r.action === "litellm.keyrequest.reveal",
      );
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        result: "failed",
        actor: CALLERS.memberA.oid,
      });
      expect(strayEvents()).toEqual([]);

      installKeyRequestFake(state);
      const retry = await reveal("memberA", id);
      expect(retry.status).toBe(200);
      expect((await requestRow(id))?.status).toBe("revealed");
    },
  );

  // l7-fixes C1 (LT42): a 5xx (a proxy's 502/504 included) may follow a created
  // key, so it is ambiguous like a timeout: the request stays revealing.
  it.each([500, 502])(
    "an ambiguous %s on /key/generate leaves the request revealing: no value, a second reveal is 409, exactly one generate call (C1, LT42)",
    async (status) => {
      const id = await approvedRequest();
      installKeyRequestFake(
        state,
        {},
        { failWrite: { path: /^\/key\/generate$/, status } },
      );
      const failed = await reveal("memberA", id);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(failed.text).not.toContain(NEW_KEY_VALUE);
      expect(failed.text).not.toContain("upstream boom");
      expect((await requestRow(id))?.status).toBe("revealing");
      const own = await listOwn("memberA");
      expect(own.body.data.items[0]).toMatchObject({ id, status: "revealed" });
      expect(own.body.data.items[0].tokenId).toBeNull();

      const again = await reveal("memberA", id);
      expect(again.status).toBe(409);
      expect(again.text).not.toContain(NEW_KEY_VALUE);
      expect(generates()).toHaveLength(1);
      expect((await requestRow(id))?.status).toBe("revealing");
    },
  );

  // l7-fixes C2 (LT42, LT39): an operator record the key may exist. The record
  // is a span event `STRAY_KEY_EVENT` on the request's span with attributes
  // requestId (the key request's id), reason, and tokenId when LiteLLM
  // answered; never the value.
  it("an ambiguous 5xx emits the stray-key event naming the request id, reason `ambiguous`, no tokenId, never the value (C2, LT42, LT39)", async () => {
    const id = await approvedRequest();
    installKeyRequestFake(
      state,
      {},
      { failWrite: { path: /^\/key\/generate$/, status: 502 } },
    );
    await reveal("memberA", id);
    const events = strayEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.attributes).toMatchObject({
      requestId: id,
      reason: "ambiguous",
    });
    expect(events[0]?.attributes).not.toHaveProperty("tokenId");
    expectNoValueRecorded();
  });

  it("a key issued but the final write failing: 5xx, no value in the response, the request stays revealing, and the stray-key event names the request id and the LiteLLM token id (C2, LT42, LT39)", async () => {
    const id = await approvedRequest();
    failComplete.on = true;
    const out = await reveal("memberA", id);
    failComplete.on = false;
    expect(out.status).toBeGreaterThanOrEqual(500);
    expect(out.text).not.toContain(NEW_KEY_VALUE);
    expect((await requestRow(id))?.status).toBe("revealing");
    expect(generates()).toHaveLength(1);
    const events = strayEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.attributes).toMatchObject({
      requestId: id,
      tokenId: NEW_TOKEN,
      reason: "complete-failed",
    });
    expectNoValueRecorded();
    expect((await reveal("memberA", id)).status).toBe(409);
    expect(generates()).toHaveLength(1);
  });

  // FU1 (T-FU1-5; LiteLLM spec - Key requests (L7), As built): an error before
  // /key/generate is sent is definite - the request returns to approved, the
  // reveal is audited failed, no stray-key event. The status is the one the
  // cause already mapped to (a ZodError and an unclassified error are both 500).
  // The ZodError branch is proved in lib/litellm/operation-gates.integration.test.ts
  // (the route's own checks refuse every input the schema refuses, so only the
  // toggle read can be driven from here).
  it("a failing toggle read inside the gate (before /key/generate is sent) is definite: back to approved, audited failed, no call, no stray-key event (T-FU1-5, LT42)", async () => {
    const id = await approvedRequest();
    preNetwork.armToggleFailure = true;
    const failed = await reveal("memberA", id);
    preNetwork.armToggleFailure = false;
    preNetwork.toggleFails = false;
    expect(failed.status).toBe(500);
    expect(failed.text).not.toContain(NEW_KEY_VALUE);
    expect(generates()).toEqual([]);
    expect((await requestRow(id))?.status).toBe("approved");
    const records = (await keyRequestAudit()).filter(
      (r) => r.action === "litellm.keyrequest.reveal",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      result: "failed",
      actor: CALLERS.memberA.oid,
    });
    expect(strayEvents()).toEqual([]);
  });

  // T-FU1-5: an answer that fails its schema is LiteLLMError contract_drift,
  // which stays ambiguous: the key may exist.
  it("an answer that fails its schema stays ambiguous: revealing, one generate call, one stray-key event (T-FU1-5, LT42)", async () => {
    const id = await approvedRequest();
    installKeyRequestFake(state);
    const real = state.fake.fetch;
    vi.stubGlobal("fetch", (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/key/generate")) {
        await real(input, init);
        return Response.json({ unexpected: true }, { status: 200 });
      }
      return real(input, init);
    }) as typeof fetch);
    const out = await reveal("memberA", id);
    expect(out.status).toBeGreaterThanOrEqual(500);
    expect(out.text).not.toContain(NEW_KEY_VALUE);
    expect((await requestRow(id))?.status).toBe("revealing");
    expect(generates()).toHaveLength(1);
    expect(strayEvents()).toHaveLength(1);
    expect(strayEvents()[0]?.attributes).toMatchObject({
      requestId: id,
      reason: "ambiguous",
    });
  });

  it("a LiteLLM outage while reading the team is 503 LITELLM_UNAVAILABLE, no key call, the request stays approved", async () => {
    const id = await approvedRequest();
    installKeyRequestFake(state, { outage: true });
    const out = await reveal("memberA", id);
    expect(out.status).toBe(503);
    expect(out.body.error.code).toBe("LITELLM_UNAVAILABLE");
    expect(generates()).toEqual([]);
    expect((await requestRow(id))?.status).toBe("approved");
  });
});

describe("POST .../reveal: checked again at the reveal against the world as it is now (flow 5; LT40, LT43; T-L7-7)", () => {
  const untouched = async (id: string) => {
    expect(generates()).toEqual([]);
    expect((await requestRow(id))?.status).toBe("approved");
  };

  it.each(["proxy_admin", "proxy_admin_viewer"])(
    "a requester whose LiteLLM user is %s is 409 PRIVILEGED_TARGET, no /key/generate call, one denied record (LT18, LT43)",
    async (role) => {
      const id = await approvedRequest();
      installKeyRequestFake(state, { roles: { [MEMBER_A_LUSER]: role } });
      const out = await reveal("memberA", id);
      expect(out.status).toBe(409);
      expect(out.body.error.code).toBe("PRIVILEGED_TARGET");
      await untouched(id);
      const denied = (await auditWith("litellm.")).filter(
        (r) => r.result === "denied" && r.code === "PRIVILEGED_TARGET",
      );
      expect(denied).toHaveLength(1);
    },
  );

  it.each([
    ["the team's rpm limit fell below the request", { rpm_limit: 2 }],
    [
      "the team no longer has the requested model",
      { models: ["claude-haiku"] },
    ],
    ["the team's budget fell below the request", { max_budget: 1 }],
  ])("%s: 409 CONFLICT, nothing created", async (_n, team) => {
    const made = await requestKey("memberA", { ...BODY, maxBudget: 5 });
    await decide("teamAdminA", made.id, "approve");
    installKeyRequestFake(state, { team });
    const out = await reveal("memberA", made.id);
    expect(out.status).toBe(409);
    expect(out.body.error.code).toBe("CONFLICT");
    await untouched(made.id);
  });

  it("a requester who left the dashboard team is 409 CONFLICT, nothing created", async () => {
    const id = await approvedRequest();
    ok(
      await removeMember(
        { oid: CALLERS.memberA.oid, teamId: "team-a", version: 1 },
        ctxAt(undefined, "req-rm"),
      ),
    );
    const out = await reveal("memberA", id);
    expect(out.status).toBe(409);
    await untouched(id);
  });

  it("a requester who is no longer a member of the LiteLLM team is refused (404 or 409), nothing created", async () => {
    const id = await approvedRequest();
    installKeyRequestFake(state, {}, { noMembers: true });
    const out = await reveal("memberA", id);
    expect([404, 409]).toContain(out.status);
    await untouched(id);
  });

  it("a team unlinked since the approval is 409 CONFLICT, nothing created", async () => {
    const id = await approvedRequest();
    await deleteTeamLink("team-a", ctxAt(undefined, "req-unlink"));
    const out = await reveal("memberA", id);
    expect(out.status).toBe(409);
    await untouched(id);
  });
});

describe("POST .../reveal: toggles and order (flow 8; LD10; T-L7-1)", () => {
  it.each([
    [
      "revealKeyRequest is switched off",
      { ...L7_TOGGLES, revealKeyRequest: false },
    ],
    [
      "generateMemberKey is switched off",
      { ...L7_TOGGLES, generateMemberKey: false },
    ],
    [
      "revealKeyRequest was never switched on (LD10 default off)",
      { generateMemberKey: true },
    ],
  ])(
    "403 OPERATION_DISABLED when %s: no key call, the request stays approved",
    async (_n, toggles) => {
      const id = await approvedRequest();
      await setToggles(toggles);
      const out = await reveal("memberA", id);
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe("OPERATION_DISABLED");
      expect(generates()).toEqual([]);
      expect((await requestRow(id))?.status).toBe("approved");
    },
  );

  it("order: a malformed id is 400 even while the toggle is off", async () => {
    await setToggles({});
    expect((await reveal("memberA", "not-a-uuid")).status).toBe(400);
  });

  it("the window is exactly 7 days after the approval: a reveal 6 days later still works", async () => {
    const id = await approvedRequest();
    vi.setSystemTime(new Date(Date.parse(NOW) + 6 * DAY_MS));
    expect((await reveal("memberA", id)).status).toBe(200);
  });
});
