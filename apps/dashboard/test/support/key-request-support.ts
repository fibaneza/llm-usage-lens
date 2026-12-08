import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { putIdentityLink } from "@/lib/data/access/identity-links";
import { ctxAt, ok } from "@/test/support/access-test-support";
import { createFakeLiteLLM } from "@/test/fakes/fake-litellm";
import { LUSER, signInWithRoles } from "@/test/fakes/fake-litellm-views";
import { seedSeenRoles, makeMember } from "@/test/support/budget-reset-support";
import {
  CALLERS,
  LTEAM,
  MEMBER_A_LUSER,
  NEW_KEY_VALUE,
  NEW_TOKEN,
  PEOPLE,
  auditWith,
  bodyOf,
  callsTo,
  expectError,
  expectNotLogged,
  expectValueNeverStored,
  send,
  setToggles,
  setupTeamWritesSuite,
  signInAs,
  spyOnLogs,
  stubLiteLLMEnv,
  teamWritesHandler,
  writeCalls,
} from "@/test/support/litellm-team-writes-support";
import type { Suite } from "@/test/fakes/fake-litellm-views";
import { TEST_TABLE_NAME, putRaw, testDoc } from "@/test/support/test-support";

// Test-only harness for the L7 key request suites (not imported by production
// code). Rule 60.22: DynamoDB Local, the real policy module, audit and data
// layer; only `@/auth` (mocked by each test file) and the in-process fake
// LiteLLM are injected (Rule 60.24).
// Source: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" (flow 1-9),
// "Data model additions" (KeyRequest keys), "Allowlist -> Writes" (requestKey,
// approveKeyRequest, rejectKeyRequest, revealKeyRequest: default OFF, LD10),
// "API routes", "L7 parameters"; Access Control - "Permission matrix".
// Pattern of budget-reset-support.ts (unit M4). Keys are written out as the
// spec names them, so the tests check the spec, not the code.

export {
  CALLERS,
  LTEAM,
  LUSER,
  MEMBER_A_LUSER,
  NEW_KEY_VALUE,
  NEW_TOKEN,
  PEOPLE,
  auditWith,
  bodyOf,
  callsTo,
  expectError,
  expectNotLogged,
  expectValueNeverStored,
  makeMember,
  send,
  setToggles,
  signInAs,
  spyOnLogs,
  writeCalls,
};

export const KEYREQ = "/api/litellm/key-requests";
export const DAY_MS = 86_400_000;
export const NOW = "2026-11-14T10:00:00.000Z";

// Every L7 toggle on (they default OFF, LD10) plus the key generation they
// share with the direct route.
export const L7_TOGGLES = {
  requestKey: true,
  approveKeyRequest: true,
  rejectKeyRequest: true,
  revealKeyRequest: true,
  generateMemberKey: true,
};

// What memberA asks for in the default case: within the member's limits
// (rpm 5, tpm 500, budget 10) and the team's (sonnet only), expiry within 90.
export const BODY = {
  teamId: "team-a",
  models: ["claude-sonnet"],
  rpmLimit: 3,
  expiryDays: 30,
  alias: "ci-key",
  reason: "For the CI runner",
};

// ---- route loaders (the environment is stubbed, then the module imported) ----

export const loadKeyRequests = async () => {
  stubLiteLLMEnv();
  return await import("@/app/api/litellm/key-requests/route");
};
export const loadApprove = async () => {
  stubLiteLLMEnv();
  return (await import("@/app/api/litellm/key-requests/[id]/approve/route"))
    .POST;
};
export const loadReject = async () => {
  stubLiteLLMEnv();
  return (await import("@/app/api/litellm/key-requests/[id]/reject/route"))
    .POST;
};
export const loadReveal = async () => {
  stubLiteLLMEnv();
  return (await import("@/app/api/litellm/key-requests/[id]/reveal/route"))
    .POST;
};
export const loadNotifications = async () => {
  stubLiteLLMEnv();
  return await import("@/app/api/notifications/route");
};
export const loadToggles = async () => {
  stubLiteLLMEnv();
  return await import("@/app/api/litellm/toggles/route");
};

// ---- suite setup -------------------------------------------------------------

// The L4 team-writes world (four linked teams, memberA in team-a linked to the
// LiteLLM user a1 with a membership budget 10, rpm 5, tpm 500; team: sonnet
// only, rpm 60), with every L7 toggle on and the last-seen roles the
// notification recipients are read from.
export function setupKeyRequestSuite(): Suite {
  const state = setupTeamWritesSuite();
  beforeEach(async () => {
    installKeyRequestFake(state);
    await setToggles(L7_TOGGLES);
    for (const name of [
      "teamAdminA",
      "deptAdminEng",
      "orgAdmin",
      "admin",
      "auditor",
      "viewerNone",
    ] as const) {
      const c = CALLERS[name];
      await seedSeenRoles(c.oid, c.email, [...c.roles]);
    }
  });
  return state;
}

// ---- the fake LiteLLM: every fixture caller is a member of every LiteLLM team ----

// LiteLLM user ids of the callers other than memberA (who is a1 in the shared
// world). Each is a team member with memberA's membership budget and limits,
// so a requester of any role has a LiteLLM link in a linked team (flow 1). The
// ids differ from the emails: the link is stored, never composed (LD13).
const EXTRA_KEYS = [
  "viewerNone",
  "memberB",
  "teamAdminA",
  "deptAdminEng",
  "orgAdmin",
  "auditor",
  "admin",
] as const;
export const luserOf = (who: keyof typeof CALLERS | "carol") => `lu-${who}`;
const EXTRA_USERS = [...EXTRA_KEYS, "carol"] as const;

export function installKeyRequestFake(
  state: Suite,
  opts: Parameters<typeof teamWritesHandler>[0] = {},
  extra: {
    failWrite?: { path: RegExp; status: number };
    // The LiteLLM team lists no member at all.
    noMembers?: boolean;
  } = {},
) {
  const { failWrite, noMembers } = extra;
  const inner = teamWritesHandler(opts);
  state.fake = createFakeLiteLLM((call, attempt) => {
    if (failWrite && call.method === "POST" && failWrite.path.test(call.path)) {
      return { status: failWrite.status, body: { error: "upstream boom" } };
    }
    const reply = inner(call, attempt);
    if (
      `${call.method} ${call.path}` !== "GET /team/info" ||
      typeof reply === "string" ||
      !reply.body
    ) {
      return reply;
    }
    const body = reply.body as {
      team_id: string;
      team_info: { members_with_roles: Array<Record<string, unknown>> };
      team_memberships: Array<Record<string, unknown>>;
    };
    const template = body.team_memberships[0] ?? {};
    if (noMembers) {
      return {
        status: reply.status,
        body: {
          ...body,
          team_info: { ...body.team_info, members_with_roles: [] },
          team_memberships: [],
        },
      };
    }
    return {
      status: reply.status,
      body: {
        ...body,
        team_info: {
          ...body.team_info,
          members_with_roles: [
            ...body.team_info.members_with_roles,
            ...EXTRA_USERS.map((k) => ({
              user_id: luserOf(k),
              user_email: `${luserOf(k)}@company.com`,
              role: "user",
            })),
          ],
        },
        team_memberships: [
          ...body.team_memberships,
          ...EXTRA_USERS.map((k) => ({ ...template, user_id: luserOf(k) })),
        ],
      },
    };
  });
  vi.stubGlobal("fetch", state.fake.fetch);
}

// The stored ceiling lives on the toggles item (Data model additions; flow 2).
export async function setCeiling(days: number | null) {
  await putRaw({
    PK: "LITELLM#CONFIG",
    SK: "TOGGLES",
    version: 1,
    toggles: L7_TOGGLES,
    ...(days === null ? {} : { keyRequestMaxExpiryDays: days }),
    updatedAt: NOW,
  });
}

// ---- people --------------------------------------------------------------------

type Person = { oid: string; email: string };

// A signed-in person who is not one of the fixture callers (e.g. Alice).
export async function signInPerson(person: Person) {
  const { auth } = await import("@/auth");
  (auth as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
    user: {
      oid: person.oid,
      email: person.email,
      roles: ["internal-viewer"],
      tid: "t",
      authMethod: "entra",
    },
  });
}

type Caller = keyof typeof CALLERS | Person;
const signIn = async (who: Caller) => {
  if (typeof who === "string") signInAs(who);
  else await signInPerson(who);
};
export const oidOf = (who: Caller) =>
  typeof who === "string" ? CALLERS[who].oid : who.oid;

// A dashboard member of `teamId` with a stored LiteLLM user link (memberA
// already is both; Alice is a member with no link, so she is not passed here).
export async function becomeMember(
  who: keyof typeof CALLERS | typeof PEOPLE.carol,
  teamId = "team-a",
) {
  if (who === "memberA") return;
  const person =
    typeof who === "string"
      ? { oid: CALLERS[who].oid, email: CALLERS[who].email, key: who }
      : { oid: who.oid, email: who.email, key: "carol" as const };
  await makeMember(person.oid, teamId);
  ok(
    await putIdentityLink(
      {
        oid: person.oid,
        usageIdentities: [person.email],
        aliases: [],
        litellmUserId: luserOf(person.key),
        version: null,
      },
      ctxAt(undefined, `req-link-${person.oid}`),
    ),
  );
}

// ---- requests ------------------------------------------------------------------

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function requestKey(
  as: Caller = "memberA",
  body: unknown = BODY,
): Promise<{ status: number; body: Body; text: string; id: string }> {
  await signIn(as);
  const { POST } = await loadKeyRequests();
  const {
    res,
    body: parsed,
    text,
  } = await send(POST, {
    method: "POST",
    path: KEYREQ,
    params: {},
    body,
  });
  return {
    status: res.status,
    body: parsed,
    text,
    id: String(parsed.data?.request?.id ?? ""),
  };
}

export async function decide(
  as: Caller,
  id: string,
  verb: "approve" | "reject",
  body?: unknown,
) {
  await signIn(as);
  const post = verb === "approve" ? await loadApprove() : await loadReject();
  const {
    res,
    body: parsed,
    text,
  } = await send(post, {
    method: "POST",
    path: `${KEYREQ}/${id}/${verb}`,
    params: { id },
    ...(body === undefined ? {} : { body }),
  });
  return { status: res.status, body: parsed, text, res };
}

export async function reveal(as: Caller, id: string) {
  await signIn(as);
  const post = await loadReveal();
  const { res, body, text } = await send(post, {
    method: "POST",
    path: `${KEYREQ}/${id}/reveal`,
    params: { id },
  });
  return { status: res.status, body, text, res };
}

export async function listOwn(as: Caller = "memberA") {
  await signIn(as);
  const { GET } = await loadKeyRequests();
  const { res, body, text } = await send(GET, {
    method: "GET",
    path: KEYREQ,
    params: {},
  });
  return { status: res.status, body, text, res };
}

export async function listTeam(as: Caller, teamId: string) {
  await signIn(as);
  const { GET } = await loadKeyRequests();
  const { res, body, text } = await send(GET, {
    method: "GET",
    path: `${KEYREQ}?teamId=${teamId}`,
    params: {},
  });
  return { status: res.status, body, text, res };
}

// memberA asks and teamAdminA approves: the request every reveal case starts
// from.
export async function approvedRequest(): Promise<string> {
  const made = await requestKey("memberA");
  if (made.status !== 201) throw new Error(`create ${made.status}`);
  const done = await decide("teamAdminA", made.id, "approve");
  if (done.status !== 200) throw new Error(`approve ${done.status}`);
  return made.id;
}

// A stored request written by the test (keys and fields as the Data Model spec
// names them), for cases that need a state or a requester the routes cannot
// reach.
export async function seedRequest(
  over: Record<string, unknown> & { requestId: string },
) {
  const createdAt = String(over.createdAt ?? NOW);
  const status = String(over.status ?? "pending");
  const teamId = String(over.teamId ?? "team-a");
  await putRaw({
    PK: `LITELLM#KEYREQ#${over.requestId}`,
    SK: "META",
    gsi1pk: `LITELLM#KEYREQS#TEAM#${teamId}`,
    gsi1sk: `${status}#${createdAt}`,
    teamId,
    requesterOid: CALLERS.memberA.oid,
    models: ["claude-sonnet"],
    expiryDays: 30,
    status,
    createdAt,
    requestExpiresAt: new Date(
      Date.parse(createdAt) + 7 * DAY_MS,
    ).toISOString(),
    version: 1,
    ...over,
  });
}

// ---- table reads ----------------------------------------------------------------

async function queryPk(pk: string): Promise<Record<string, unknown>[]> {
  const res = await testDoc().send(
    new QueryCommand({
      TableName: TEST_TABLE_NAME,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": pk },
    }),
  );
  return res.Items ?? [];
}
export const requestRow = async (id: string) =>
  (await queryPk(`LITELLM#KEYREQ#${id}`))[0];
export const notifRowsOf = (oid: string) => queryPk(`NOTIF#${oid}`);
export const kindsOf = (rows: Record<string, unknown>[]) =>
  rows.map((r) => String(r.kind)).sort();

export async function auditActions(day = "2026-11-14") {
  const { listAuditRecords } = await import("@/lib/data/access/audit");
  return await listAuditRecords(day);
}
export const keyRequestAudit = async () =>
  (await auditActions()).filter((r) =>
    r.action.startsWith("litellm.keyrequest."),
  );

// Whole-table scan of everything written for a request: a convenient "nothing
// stored" probe for the refusal cases.
export async function storedRequestCount(): Promise<number> {
  const rows = await testDoc().send(
    new ScanCommand({
      TableName: TEST_TABLE_NAME,
      FilterExpression: "begins_with(PK, :p)",
      ExpressionAttributeValues: { ":p": "LITELLM#KEYREQ#" },
    }),
  );
  return rows.Count ?? 0;
}

export { signInWithRoles };

// ---- the decision contract shared by approve and reject ----------------------

const OTHER_TEAM_REQUEST = "00000000-0000-4000-8000-0000000000e1";
const OWN_REQUEST = "00000000-0000-4000-8000-0000000000e2";
const MISSING = "00000000-0000-4000-8000-0000000000ff";

const OFF_TOGGLE = {
  approve: "approveKeyRequest",
  reject: "rejectKeyRequest",
} as const;

// Registered once per decision route (approve, reject). Sources: LiteLLM spec -
// "Key requests (L7)" flow 4 (the callers of generateMemberKey on that team,
// never the requester; the server reads the request again), flow 8 (order of
// checks), Access Control - "Permission matrix" (the approve/reject row),
// threats LT41, tests T-L7-1 and T-L7-4. The 401, 403-before-parsing, 400,
// no-store and denied-audit sweeps are the shared route-contract suite's.
export function defineDecisionContract(
  state: Suite,
  verb: "approve" | "reject",
) {
  const toggle = OFF_TOGGLE[verb];
  const doneStatus = verb === "approve" ? "approved" : "rejected";
  const action = `litellm.keyrequest.${verb}`;
  const records = async () =>
    (await keyRequestAudit()).filter((r) => r.action === action);

  describe(`POST /api/litellm/key-requests/[id]/${verb}: role x outcome (flow 4; T-L7-1, T-L7-4; complete, it is security)`, () => {
    const MATRIX: Array<[keyof typeof CALLERS, 200 | 403]> = [
      ["admin", 200],
      ["orgAdmin", 200],
      ["teamAdminA", 200],
      ["deptAdminEng", 200],
      ["memberB", 403],
      ["auditor", 403],
      ["viewerNone", 403],
    ];

    it.each(MATRIX)("%s on a team-a request is %s", async (who, expected) => {
      await becomeMember("memberA");
      const made = await requestKey("memberA");
      expect(made.status).toBe(201);
      const done = await decide(who, made.id, verb);
      expect(done.status).toBe(expected);
      expect(writeCalls(state), "no LiteLLM write").toEqual([]);
      expect(done.text).not.toContain(NEW_KEY_VALUE);
      if (expected === 200) {
        expect(done.body.data.request).toMatchObject({
          id: made.id,
          status: doneStatus,
          decidedBy: { oid: CALLERS[who].oid },
        });
        expect(done.body.data.request).not.toHaveProperty("key");
        expect(await records()).toHaveLength(1);
        expect((await records())[0]).toMatchObject({
          result: "success",
          actor: CALLERS[who].oid,
        });
        expect((await requestRow(made.id))?.status).toBe(doneStatus);
        return;
      }
      expect(done.body.error.code).toBe("FORBIDDEN");
      const denied = (await records()).filter((r) => r.result === "denied");
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ code: "FORBIDDEN" });
      expect((await requestRow(made.id))?.status).toBe("pending");
    });

    it.each([
      ["teamAdminA", "team-b"],
      ["deptAdminEng", "team-c"],
    ] as const)(
      "%s on a %s request is the missing-request 404, the request untouched (LT41 neighbour; flow 8)",
      async (who, team) => {
        await seedRequest({
          requestId: OTHER_TEAM_REQUEST,
          teamId: team,
          requesterOid: CALLERS.memberB.oid,
        });
        const outOfScope = await decide(who, OTHER_TEAM_REQUEST, verb);
        const missing = await decide(who, MISSING, verb);
        expect(outOfScope.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(outOfScope.text).toBe(missing.text);
        expect((await requestRow(OTHER_TEAM_REQUEST))?.status).toBe("pending");
      },
    );

    it.each(["teamAdminA", "deptAdminEng", "orgAdmin", "admin"] as const)(
      "%s never %ss their own request: 403 FORBIDDEN with one denied record, the request stays pending (LT41)",
      async (who) => {
        await seedRequest({
          requestId: OWN_REQUEST,
          requesterOid: CALLERS[who].oid,
        });
        const done = await decide(who, OWN_REQUEST, verb);
        expect(done.status).toBe(403);
        expect(done.body.error.code).toBe("FORBIDDEN");
        expect(
          (await records()).filter((r) => r.result === "denied"),
        ).toHaveLength(1);
        expect((await requestRow(OWN_REQUEST))?.status).toBe("pending");
      },
    );

    it("two deciders at once: one wins (200), the other is 409 CONFLICT, one audit record (T-L7-4: two approvers, one wins)", async () => {
      const made = await requestKey("memberA");
      const [a, b] = await Promise.all([
        decide("admin", made.id, verb),
        decide("orgAdmin", made.id, verb),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await records()).toHaveLength(1);
    });

    it("an approve racing a reject: exactly one wins and the item holds that state", async () => {
      const made = await requestKey("memberA");
      const other = verb === "approve" ? "reject" : "approve";
      const [a, b] = await Promise.all([
        decide("admin", made.id, verb),
        decide("orgAdmin", made.id, other),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect((await requestRow(made.id))?.status).toBe(
        a.status === 200
          ? doneStatus
          : verb === "approve"
            ? "rejected"
            : "approved",
      );
    });

    it.each([
      ["already decided", async (id: string) => decide("admin", id, "reject")],
      [
        "older than 7 days (expired)",
        async () => {
          vi.setSystemTime(new Date(Date.parse(NOW) + 7 * DAY_MS + 1000));
        },
      ],
    ])("a request %s is 409 CONFLICT (T-L7-3)", async (_n, prepare) => {
      const made = await requestKey("memberA");
      await prepare(made.id);
      const done = await decide("teamAdminA", made.id, verb);
      expect(done.status).toBe(409);
      expect(done.body.error.code).toBe("CONFLICT");
    });

    it(
      "the requester is told once: key-request." +
        doneStatus +
        ", with neither the reason nor a key in the row (flow 4; BR7)",
      async () => {
        const made = await requestKey("memberA");
        await decide(
          "teamAdminA",
          made.id,
          verb,
          verb === "reject" ? { reason: "Use the shared key" } : undefined,
        );
        const rows = await notifRowsOf(CALLERS.memberA.oid);
        expect(kindsOf(rows)).toEqual([`key-request.${doneStatus}`]);
        expect(JSON.stringify(rows)).not.toContain("Use the shared key");
        expect(JSON.stringify(rows)).not.toContain(BODY.reason);
        expect(JSON.stringify(rows)).not.toContain(NEW_KEY_VALUE);
      },
    );

    it.each([
      [`${toggle} is switched off`, { ...L7_TOGGLES, [toggle]: false }],
      [
        "generateMemberKey is switched off",
        { ...L7_TOGGLES, generateMemberKey: false },
      ],
      [`${toggle} was never switched on (LD10 default off)`, {}],
    ])(
      "403 OPERATION_DISABLED when %s, the request stays pending",
      async (_n, toggles) => {
        const made = await requestKey("memberA");
        await setToggles(toggles);
        const done = await decide("admin", made.id, verb);
        expect(done.status).toBe(403);
        expect(done.body.error.code).toBe("OPERATION_DISABLED");
        expect((await requestRow(made.id))?.status).toBe("pending");
      },
    );

    it("order: a malformed id is 400 even while the toggle is off (parsing before the toggle)", async () => {
      await setToggles({});
      const done = await decide("admin", "not-a-uuid", verb);
      expect(done.status).toBe(400);
    });

    it("a missing request is 404 NOT_FOUND for an admin", async () => {
      const done = await decide("admin", MISSING, verb);
      expect(done.status).toBe(404);
      expect(done.body.error.code).toBe("NOT_FOUND");
    });

    it("the server reads again: a team unlinked since the request is 409 CONFLICT and the request stays pending (flow 4; LT40)", async () => {
      const made = await requestKey("memberA");
      const { deleteTeamLink } = await import("@/lib/data/litellm/team-links");
      await deleteTeamLink("team-a", ctxAt(undefined, "req-unlink"));
      const done = await decide("admin", made.id, verb);
      expect(done.status).toBe(409);
      expect((await requestRow(made.id))?.status).toBe("pending");
    });

    it("the server reads again: a requester who left the team since is 409 CONFLICT (flow 4)", async () => {
      const made = await requestKey("memberA");
      const { removeMember } = await import("@/lib/data/access/affiliations");
      ok(
        await removeMember(
          { oid: CALLERS.memberA.oid, teamId: "team-a", version: 1 },
          ctxAt(undefined, "req-rm"),
        ),
      );
      const done = await decide("admin", made.id, verb);
      expect(done.status).toBe(409);
      expect((await requestRow(made.id))?.status).toBe("pending");
    });
  });
}
