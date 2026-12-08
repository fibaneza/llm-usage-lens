import { KeyRequestViewSchema } from "@llm-usage-lens/shared";
import { describe, expect, it, vi } from "vitest";

import {
  BODY,
  CALLERS,
  DAY_MS,
  L7_TOGGLES,
  NEW_KEY_VALUE,
  NOW,
  PEOPLE,
  becomeMember,
  callsTo,
  installKeyRequestFake,
  kindsOf,
  keyRequestAudit,
  listOwn,
  listTeam,
  loadKeyRequests,
  makeMember,
  notifRowsOf,
  requestKey,
  requestRow,
  seedRequest,
  send,
  setCeiling,
  setToggles,
  setupKeyRequestSuite,
  signInAs,
  storedRequestCount,
  writeCalls,
  decide,
} from "@/test/support/key-request-support";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flows 1-3 and
// 8 (request, ceiling, notification, routes and their order: session 401, the
// permission 403 before parsing with one `denied` record, body 400, the toggle
// 403 OPERATION_DISABLED, then the target), "Allowlist -> Writes" (requestKey
// default OFF, LD10), "L7 parameters" (3 open, 7 days), "Data model additions";
// Access Control - "Permission matrix" rows for key-requests; threats LT40,
// LT44; tests T-L7-1, T-L7-2, T-L7-3, T-L7-8 (applied). The 401, Origin, 403-
// before-parsing, 400 shape, no-store and denied-audit sweeps of every route
// are the shared route-contract suite's (Rule 60.23; the five routes are
// registered in test/route-registry.ts); only role x outcome and route-specific
// behaviour are here (Rule 60.24a).
const authMock = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const state = setupKeyRequestSuite();
const advance = (ms: number) =>
  vi.setSystemTime(new Date(Date.parse(NOW) + ms));

describe("POST /api/litellm/key-requests: role x membership (Permission matrix; T-L7-1; complete, it is security)", () => {
  // [caller, the linked team they are a member of (null: none), expected]
  const MATRIX: Array<[keyof typeof CALLERS, "team-a" | null, 201 | 403]> = [
    ["admin", "team-a", 201],
    ["orgAdmin", "team-a", 201],
    ["teamAdminA", "team-a", 201],
    ["deptAdminEng", "team-a", 201],
    ["memberA", "team-a", 201],
    ["auditor", "team-a", 403],
    ["viewerNone", null, 403],
    ["admin", null, 403],
    ["orgAdmin", null, 403],
    ["teamAdminA", null, 403],
  ];

  it.each(MATRIX)("%s (member of %s) is %s", async (who, team, expected) => {
    if (team !== null) await becomeMember(who, team);
    const made = await requestKey(who);
    expect(made.status).toBe(expected);
    const records = (await keyRequestAudit()).filter(
      (r) => r.action === "litellm.keyrequest.create",
    );
    expect(
      writeCalls(state),
      "a request alone changes nothing in LiteLLM",
    ).toEqual([]);
    if (expected === 201) {
      const view = KeyRequestViewSchema.parse(made.body.data.request);
      expect(view).toMatchObject({
        teamId: "team-a",
        status: "pending",
        requester: { oid: CALLERS[who].oid },
        models: ["claude-sonnet"],
        rpmLimit: 3,
        expiryDays: 30,
        alias: "ci-key",
      });
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        result: "success",
        actor: CALLERS[who].oid,
      });
      return;
    }
    expect(made.body.error.code).toBe("FORBIDDEN");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ result: "denied", code: "FORBIDDEN" });
    expect(state.fake.calls, "403 comes before any LiteLLM call").toEqual([]);
    expect(await storedRequestCount()).toBe(0);
  });

  it("a caller who is not a member of the body's team is refused (403 or the hidden 404), nothing stored, no LiteLLM call (LT40)", async () => {
    const made = await requestKey("memberA", { ...BODY, teamId: "team-b" });
    expect([403, 404]).toContain(made.status);
    expect(await storedRequestCount()).toBe(0);
    expect(state.fake.calls).toEqual([]);
  });

  it("a member of a team that is not linked to LiteLLM is 409 CONFLICT, nothing stored, no LiteLLM write (flow 1: a linked team)", async () => {
    await makeMember(CALLERS.viewerNone.oid, "team-u");
    const made = await requestKey("viewerNone", { ...BODY, teamId: "team-u" });
    expect(made.status).toBe(409);
    expect(made.body.error.code).toBe("CONFLICT");
    expect(await storedRequestCount()).toBe(0);
    expect(writeCalls(state)).toEqual([]);
  });

  it("a member with no LiteLLM user link is refused (400 or 409), nothing stored (T-L7-2)", async () => {
    // Alice is already a member of team-a with no LiteLLM link (the shared world).
    const made = await requestKey(PEOPLE.alice);
    expect([400, 409]).toContain(made.status);
    expect(await storedRequestCount()).toBe(0);
    expect(writeCalls(state)).toEqual([]);
  });
});

describe("POST /api/litellm/key-requests: what is stored (flow 1; Data model additions)", () => {
  it("stores one pending request with the asked settings and a 7-day expiry, reads the team from LiteLLM, and returns no key (LT39, LT40)", async () => {
    const made = await requestKey("memberA", {
      ...BODY,
      maxBudget: 5,
      budgetDuration: "30d",
      tpmLimit: 100,
    });
    expect(made.status).toBe(201);
    expect(made.text).not.toContain(NEW_KEY_VALUE);
    expect(made.body.data.request).not.toHaveProperty("key");
    const row = await requestRow(made.id);
    expect(row).toMatchObject({
      status: "pending",
      teamId: "team-a",
      requesterOid: CALLERS.memberA.oid,
      models: ["claude-sonnet"],
      maxBudget: 5,
      budgetDuration: "30d",
      rpmLimit: 3,
      tpmLimit: 100,
      expiryDays: 30,
      alias: "ci-key",
      reason: "For the CI runner",
      version: 1,
      gsi1pk: "LITELLM#KEYREQS#TEAM#team-a",
    });
    expect(
      Date.parse(String(row?.requestExpiresAt)) -
        Date.parse(String(row?.createdAt)),
    ).toBe(7 * DAY_MS);
    expect(callsTo(state, "GET /team/info").length).toBeGreaterThan(0);
    expect(await storedRequestCount()).toBe(1);
  });

  it("optional fields left out are absent from the stored item, never null", async () => {
    const made = await requestKey("memberA", {
      teamId: "team-a",
      models: ["claude-sonnet"],
      expiryDays: 10,
    });
    expect(made.status).toBe(201);
    const row = await requestRow(made.id);
    for (const field of [
      "maxBudget",
      "budgetDuration",
      "rpmLimit",
      "tpmLimit",
      "alias",
      "reason",
    ]) {
      expect(row, field).not.toHaveProperty(field);
    }
  });
});

describe("POST /api/litellm/key-requests: validation, nothing stored, no LiteLLM write (T-L7-2; LT40)", () => {
  it.each([
    ["a model the team does not have", { models: ["claude-haiku"] }],
    ["an empty model list", { models: [] }],
    ["the all-team-models wildcard", { models: ["all-team-models"] }],
    ["an rpm above the member's 5", { rpmLimit: 6 }],
    ["a tpm above the member's 500", { tpmLimit: 501 }],
    ["a budget above the member's 10", { maxBudget: 11 }],
    ["an expiry of 0 days", { expiryDays: 0 }],
    ["an expiry above the default ceiling of 90", { expiryDays: 91 }],
    ["an expiry above the hard cap of 365", { expiryDays: 366 }],
    ["a fractional expiry", { expiryDays: 1.5 }],
    ["no expiry", { expiryDays: undefined }],
    ["a negative rpm", { rpmLimit: -1 }],
    ["a malformed budget duration", { budgetDuration: "forever" }],
    ["a reason over 280 characters", { reason: "x".repeat(281) }],
    ["a reason with a control character", { reason: "a\u0000b" }],
    ["an alias with a control character", { alias: "a\nb" }],
    ["a field outside the schema (requesterOid)", { requesterOid: "x" }],
    ["a field outside the schema (status)", { status: "approved" }],
  ])("%s is 400 BAD_REQUEST", async (_n, extra) => {
    const made = await requestKey("memberA", { ...BODY, ...extra });
    expect(made.status).toBe(400);
    expect(made.body.error.code).toBe("BAD_REQUEST");
    expect(await storedRequestCount()).toBe(0);
    expect(writeCalls(state)).toEqual([]);
  });

  it.each([
    [{ rpmLimit: 5 }],
    [{ tpmLimit: 500 }],
    [{ maxBudget: 10 }],
    [{ expiryDays: 1 }],
    [{ expiryDays: 90 }],
  ])("a value equal to the ceiling %j is allowed (boundary)", async (extra) => {
    expect((await requestKey("memberA", { ...BODY, ...extra })).status).toBe(
      201,
    );
  });

  it.each([
    ["team rpm 2 (the team's limit is below the ask of 3)", { rpm_limit: 2 }],
    ["team models without the asked one", { models: ["claude-haiku"] }],
  ])(
    "the team is read again from LiteLLM at the request: %s is 400",
    async (_n, team) => {
      installKeyRequestFake(state, { team });
      expect((await requestKey("memberA")).status).toBe(400);
      expect(await storedRequestCount()).toBe(0);
    },
  );
});

describe("POST /api/litellm/key-requests: toggles (flow 8; Allowlist -> Writes; LD10; T-L7-1)", () => {
  it.each([
    ["requestKey is switched off", { ...L7_TOGGLES, requestKey: false }],
    [
      "generateMemberKey is switched off",
      { ...L7_TOGGLES, generateMemberKey: false },
    ],
  ])("403 OPERATION_DISABLED when %s, nothing stored", async (_n, toggles) => {
    await setToggles(toggles);
    const made = await requestKey("memberA");
    expect(made.status).toBe(403);
    expect(made.body.error.code).toBe("OPERATION_DISABLED");
    expect(await storedRequestCount()).toBe(0);
    expect(writeCalls(state)).toEqual([]);
  });

  it("requestKey was never switched on: it defaults OFF (LD10), 403 OPERATION_DISABLED", async () => {
    await setToggles({});
    const made = await requestKey("memberA");
    expect(made.status).toBe(403);
    expect(made.body.error.code).toBe("OPERATION_DISABLED");
  });

  it("order: a malformed body is 400 even while the toggle is off (the toggle comes after parsing)", async () => {
    await setToggles({});
    const made = await requestKey("memberA", { ...BODY, expiryDays: 0 });
    expect(made.status).toBe(400);
  });

  it("order: a caller without permission is 403 FORBIDDEN, not OPERATION_DISABLED, with one denied record", async () => {
    await setToggles({});
    const made = await requestKey("viewerNone");
    expect(made.status).toBe(403);
    expect(made.body.error.code).toBe("FORBIDDEN");
    expect(
      (await keyRequestAudit()).filter((r) => r.result === "denied"),
    ).toHaveLength(1);
  });
});

describe("POST /api/litellm/key-requests: at most 3 open requests per person, 7-day expiry (LT44; T-L7-3)", () => {
  it("a fourth open request is 409 CONFLICT; three requests and no more remain", async () => {
    for (let i = 0; i < 3; i += 1) {
      expect((await requestKey("memberA")).status).toBe(201);
    }
    const fourth = await requestKey("memberA");
    expect(fourth.status).toBe(409);
    expect(fourth.body.error.code).toBe("CONFLICT");
    expect(await storedRequestCount()).toBe(3);
  });

  it("four simultaneous requests by one person: exactly three are created", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => requestKey("memberA")),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, 409]);
  });

  it("another person is not limited by memberA's three", async () => {
    for (let i = 0; i < 3; i += 1) await requestKey("memberA");
    await becomeMember("teamAdminA", "team-a");
    expect((await requestKey("teamAdminA")).status).toBe(201);
  });

  it("a rejected request frees a slot", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await requestKey("memberA")).id);
    expect((await decide("teamAdminA", ids[0] ?? "", "reject")).status).toBe(
      200,
    );
    expect((await requestKey("memberA")).status).toBe(201);
  });

  it("after 7 days unread requests are expired and no longer count", async () => {
    for (let i = 0; i < 3; i += 1) await requestKey("memberA");
    advance(7 * DAY_MS + 1000);
    expect((await requestKey("memberA")).status).toBe(201);
  });
});

describe("POST /api/litellm/key-requests: the expiry ceiling applies to new requests (flow 2; T-L7-8)", () => {
  it.each([
    [null, 90, 91],
    [30, 30, 31],
    [365, 365, 366],
    [1, 1, 2],
  ])(
    "ceiling %s: %i days is allowed, %i is 400",
    async (ceiling, allowed, refused) => {
      await setCeiling(ceiling);
      expect(
        (await requestKey("memberA", { ...BODY, expiryDays: allowed })).status,
      ).toBe(201);
      expect(
        (await requestKey("memberA", { ...BODY, expiryDays: refused })).status,
      ).toBe(400);
    },
  );

  it("lowering the ceiling leaves a stored request as it was (it applies to new requests)", async () => {
    const made = await requestKey("memberA", { ...BODY, expiryDays: 60 });
    expect(made.status).toBe(201);
    await setCeiling(30);
    const own = await listOwn("memberA");
    expect(own.body.data.items[0]).toMatchObject({
      id: made.id,
      expiryDays: 60,
      status: "pending",
    });
  });
});

describe("POST /api/litellm/key-requests: who is told (flow 3; as M4, BR7)", () => {
  it("each lead whose scope covers the team is told; the admins are not; never the requester, and the reason is not copied", async () => {
    await requestKey("memberA");
    expect(kindsOf(await notifRowsOf(CALLERS.teamAdminA.oid))).toEqual([
      "key-request.requested",
    ]);
    expect(kindsOf(await notifRowsOf(CALLERS.deptAdminEng.oid))).toEqual([
      "key-request.requested",
    ]);
    expect(await notifRowsOf(CALLERS.admin.oid)).toEqual([]);
    expect(await notifRowsOf(CALLERS.orgAdmin.oid)).toEqual([]);
    expect(await notifRowsOf(CALLERS.memberA.oid)).toEqual([]);
    expect(
      JSON.stringify(await notifRowsOf(CALLERS.teamAdminA.oid)),
    ).not.toContain(BODY.reason);
  });

  it("with no lead for the team, every internal-org-admin and internal-admin is told instead", async () => {
    await becomeMember(PEOPLE.carol, "team-c");
    const made = await requestKey(PEOPLE.carol, { ...BODY, teamId: "team-c" });
    expect(made.status).toBe(201);
    expect(kindsOf(await notifRowsOf(CALLERS.admin.oid))).toEqual([
      "key-request.requested",
    ]);
    expect(kindsOf(await notifRowsOf(CALLERS.orgAdmin.oid))).toEqual([
      "key-request.requested",
    ]);
    expect(await notifRowsOf(CALLERS.teamAdminA.oid)).toEqual([]);
    expect(await notifRowsOf(PEOPLE.carol.oid)).toEqual([]);
  });
});

describe("GET /api/litellm/key-requests: the caller's own requests (flow 8; T-L7-1)", () => {
  it("lists the caller's requests in every state with the effective status and never another person's or a key", async () => {
    const mine = await requestKey("memberA");
    await seedRequest({
      requestId: "00000000-0000-4000-8000-0000000000f1",
      requesterOid: CALLERS.memberB.oid,
      teamId: "team-b",
    });
    const own = await listOwn("memberA");
    expect(own.status).toBe(200);
    expect(own.res.headers.get("cache-control")).toBe("private, no-store");
    expect(own.body.data.items.map((r: { id: string }) => r.id)).toEqual([
      mine.id,
    ]);
    for (const item of own.body.data.items) {
      KeyRequestViewSchema.parse(item);
      expect(item).not.toHaveProperty("key");
    }
    expect(own.text).not.toContain(NEW_KEY_VALUE);
  });

  it("a request older than 7 days reads as expired (T-L7-3)", async () => {
    const made = await requestKey("memberA");
    advance(7 * DAY_MS + 1000);
    const own = await listOwn("memberA");
    expect(own.body.data.items[0]).toMatchObject({
      id: made.id,
      status: "expired",
    });
  });

  it.each([
    ["an Auditor", "auditor"],
    ["a Viewer with no team", "viewerNone"],
  ] as const)(
    "%s is 403 FORBIDDEN (the matrix: own, a member of a linked team)",
    async (_n, who) => {
      const own = await listOwn(who);
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe("FORBIDDEN");
    },
  );
});

describe("GET /api/litellm/key-requests?teamId=: the open requests of a team, for its deciders (flow 8; T-L7-1)", () => {
  const PENDING_ID = "00000000-0000-4000-8000-0000000000f2";
  const MATRIX: Array<[keyof typeof CALLERS, string, 200 | 403 | 404]> = [
    ["admin", "team-a", 200],
    ["orgAdmin", "team-a", 200],
    ["teamAdminA", "team-a", 200],
    ["deptAdminEng", "team-a", 200],
    ["teamAdminA", "team-b", 404],
    ["deptAdminEng", "team-c", 404],
    ["memberA", "team-a", 403],
    ["auditor", "team-a", 403],
    ["viewerNone", "team-a", 403],
  ];

  it.each(MATRIX)("%s on %s is %s", async (who, team, expected) => {
    await seedRequest({ requestId: PENDING_ID, teamId: team });
    const listed = await listTeam(who, team);
    expect(listed.status).toBe(expected);
    expect(listed.res.headers.get("cache-control")).toBe("private, no-store");
    if (expected === 200) {
      expect(listed.body.data.items.map((r: { id: string }) => r.id)).toEqual([
        PENDING_ID,
      ]);
      KeyRequestViewSchema.parse(listed.body.data.items[0]);
    } else {
      expect(listed.body.error.code).toBe(
        expected === 403 ? "FORBIDDEN" : "NOT_FOUND",
      );
    }
  });

  it("an out-of-scope team answers the same 404 body as a missing team (Enforcement 2)", async () => {
    const outOfScope = await listTeam("teamAdminA", "team-b");
    const missing = await listTeam("teamAdminA", "team-zzz");
    expect(outOfScope.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(outOfScope.text).toBe(missing.text);
  });

  it("only pending, unexpired requests are listed: not approved, rejected, revealed or expired ones", async () => {
    await seedRequest({ requestId: PENDING_ID });
    await seedRequest({
      requestId: "00000000-0000-4000-8000-0000000000f3",
      status: "approved",
      decidedBy: CALLERS.admin.oid,
      decidedAt: NOW,
      revealExpiresAt: new Date(Date.parse(NOW) + 7 * DAY_MS).toISOString(),
    });
    await seedRequest({
      requestId: "00000000-0000-4000-8000-0000000000f4",
      status: "rejected",
    });
    await seedRequest({
      requestId: "00000000-0000-4000-8000-0000000000f5",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    const listed = await listTeam("teamAdminA", "team-a");
    expect(listed.body.data.items.map((r: { id: string }) => r.id)).toEqual([
      PENDING_ID,
    ]);
  });

  it("a malformed cursor is 400 BAD_REQUEST", async () => {
    const { GET } = await loadKeyRequests();
    signInAs("admin");
    const { res } = await send(GET, {
      method: "GET",
      path: "/api/litellm/key-requests?teamId=team-a&cursor=bogus.cursor",
      params: {},
    });
    expect(res.status).toBe(400);
  });
});
