import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resetDeniedAudit } from "@/lib/data/access/audit";
import {
  FOREIGN_TENANT,
  GUEST_UPN,
  JANE_OID,
  KEY,
  LL_USER,
  OTHER_OID,
  candidatesPath,
  installLiteLLM,
  linkIdentityToLiteLLMUser,
  seedLiteLLMConnection,
  seedAdminScopeInvite,
  seedInvite,
  seedSignedIn,
} from "@/test/support/invite-accept-support";
import {
  PEOPLE,
  auditToday,
  expectData,
  expectError,
  expectSameBody,
  invoke,
  nonAuditItems,
  seedMember,
  seedWorld,
  signInAs,
  type CallerName,
} from "@/test/support/matrix-route-support";
import {
  seedNoSignInPerson,
  seedRecordWithoutIdentity,
} from "@/test/support/no-sign-in-support";
import { partitionOf, recordCommands } from "@/test/support/command-log";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { GET } from "./route";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)" (Target: candidates are unaffiliated, signed-in, same-tenant
// identities whose UPN, guest UPN or stored email matches the key),
// "API routes" (GET .../candidates: no `q` from unit TM2; at most 10; oid,
// display name, UPN and email only), "Permission matrix" (accept a pending invite), T-INV1, T-INV5.
// The 401 and no-store cases come from the shared route-contract suite.
// INV2 additions cite "Placing a person by hand" (candidate rows carry `exact`
// and `signal`), T-IV2, T-IV3 and "API routes" (the candidates row).
// Decisions: `?q=` is ignored for every role (unit TM2); an unknown key, a key pending for another team, or a
// pending admin scope is the same 404 as an out-of-scope team.
// INV2: the candidate signal reads the LiteLLM user list (a GET on the in-process
// fake); the variables are set before `@/env` is first loaded.
vi.hoisted(() => {
  process.env.LITELLM_SERVICE_KEY = "sk-fake-key-000";
  process.env.LITELLM_ALLOWED_HOSTS = "litellm.test:4000";
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});
// The literal matches TENANT in invite-accept-support (a hoisted mock factory
// cannot read imports). A test clears `tenant.issuer` and restores it in
// afterEach to model "no Entra tenant configured".
const tenant = vi.hoisted(() => ({
  issuer:
    "https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0" as
      | string
      | undefined,
}));
const TENANT_ISSUER = tenant.issuer;
vi.mock("@/env", async (orig) => {
  const env = { ...(await orig<typeof import("@/env")>()).env };
  Object.defineProperty(env, "AUTH_MICROSOFT_ENTRA_ID_ISSUER", {
    get: () => tenant.issuer,
    enumerable: true,
  });
  return { env };
});

type Signal = "upn" | "guest-upn" | "email" | "litellm-link";
type Candidate = {
  oid: string;
  displayName: string | null;
  upn: string | null;
  email: string | null;
  exact: boolean;
  signal: Signal | null;
};
const NOBODY = "nobody@example.com";

const read = (team: string, key: string, query = "") =>
  invoke(GET, {
    method: "GET",
    path: `${candidatesPath(team, key)}${query}`,
    params: { id: team, key },
  });
const items = async (res: Response) =>
  (await expectData<{ items: Candidate[] }>(res)).items;

beforeAll(ensureTestTable);
afterEach(() => {
  tenant.issuer = TENANT_ISSUER;
});
beforeEach(async () => {
  await clearTable();
  resetDeniedAudit();
  await seedWorld();
  await seedSignedIn(JANE_OID, {
    upn: "jane.doe@company.com",
    email: KEY,
    displayName: "Jane Doe",
  });
  await seedInvite(KEY, "team-a");
  signInAs("admin");
});

const ALLOWED: CallerName[] = [
  "admin",
  "orgAdmin",
  "teamAdminA",
  "deptAdminEng",
];
const REFUSED: CallerName[] = ["memberA", "memberB", "viewerNone", "auditor"];

describe("GET .../pending/[key]/candidates - role x action matrix", () => {
  it.each(ALLOWED)(
    "%s reads { data: { items } } with the matching candidate and only oid, displayName, upn, email",
    async (caller) => {
      signInAs(caller);
      const rows = await items(await read("team-a", KEY));
      expect(rows).toEqual([
        {
          oid: JANE_OID,
          displayName: "Jane Doe",
          upn: "jane.doe@company.com",
          email: KEY,
          // Placing a person by hand; T-IV2: the stored email alone is not exact.
          exact: false,
          signal: "email",
        },
      ]);
      const text = JSON.stringify(rows);
      for (const internal of [
        "failedAttempts",
        "lockedUntil",
        "tid",
        "roles",
      ]) {
        expect(text).not.toContain(internal);
      }
    },
  );

  it.each([
    ["teamAdminA", "team-b"],
    ["deptAdminEng", "team-c"],
  ] as const)(
    "%s reading %s (out of scope) gets the same 404 as a missing key (T-INV5)",
    async (caller, team) => {
      await seedInvite(`oos-${team}@example.com`, team);
      signInAs(caller);
      const outOfScope = await expectError(
        await read(team, `oos-${team}@example.com`),
        404,
        "NOT_FOUND",
      );
      signInAs("admin");
      const missing = await expectError(
        await read("team-a", NOBODY),
        404,
        "NOT_FOUND",
      );
      expectSameBody(outOfScope, missing, team, NOBODY);
    },
  );

  it.each(REFUSED)(
    "%s (no accept permission) gets 403 FORBIDDEN and no data",
    async (caller) => {
      signInAs(caller);
      const res = await expectError(
        await read("team-a", KEY),
        403,
        "FORBIDDEN",
      );
      expect(JSON.stringify(res)).not.toContain(JANE_OID);
    },
  );

  it("a read writes nothing and no audit record", async () => {
    const before = await nonAuditItems();
    await items(await read("team-a", KEY));
    expect(await nonAuditItems()).toEqual(before);
    expect(await auditToday()).toEqual([]);
  });
});

describe("candidate set (T-INV1)", () => {
  it("matches by UPN, guest UPN or stored email, and nothing else: not an affiliated identity, another tenant, a look-alike guest or an unrelated person", async () => {
    const byUpn = "00000000-0000-4000-8000-0000000003e1";
    const byGuest = "00000000-0000-4000-8000-0000000003e2";
    await seedSignedIn(byUpn, { upn: KEY.toUpperCase() });
    await seedSignedIn(byGuest, { upn: GUEST_UPN });
    const affiliated = "00000000-0000-4000-8000-0000000003e3";
    await seedSignedIn(affiliated, { upn: KEY });
    await seedMember(affiliated, "team-c");
    await seedSignedIn("00000000-0000-4000-8000-0000000003e4", {
      upn: KEY,
      tid: FOREIGN_TENANT,
    });
    await seedSignedIn("00000000-0000-4000-8000-0000000003e5", {
      upn: "jane_example.com.evil#EXT#@contoso.onmicrosoft.com",
    });
    await seedSignedIn(PEOPLE.bob.oid, { upn: "bob@company.com" });
    signInAs("teamAdminA");
    const rows = await items(await read("team-a", KEY));
    expect(rows.map((r) => r.oid).sort()).toEqual(
      [JANE_OID, byUpn, byGuest].sort(),
    );
  });

  it("with no Entra tenant configured the read is { items: [] } for a lead and an admin (fail closed; Accept a pending invite, Details: no-tenant decision)", async () => {
    tenant.issuer = undefined;
    for (const caller of ["teamAdminA", "admin"] as const) {
      signInAs(caller);
      expect(await items(await read("team-a", KEY))).toEqual([]);
    }
    expect(await items(await read("team-a", KEY, "?q=jane"))).toEqual([]);
  });

  it("returns at most 10 rows", async () => {
    for (let i = 0; i < 12; i += 1) {
      await seedSignedIn(
        `00000000-0000-4000-8000-${String(600 + i).padStart(12, "0")}`,
        { upn: `m${i}@company.com`, email: KEY },
      );
    }
    expect((await items(await read("team-a", KEY))).length).toBe(10);
  });

  it("is never cached: a person who joins a team drops out on the next read", async () => {
    expect((await items(await read("team-a", KEY))).length).toBe(1);
    await seedMember(JANE_OID, "team-c");
    expect(await items(await read("team-a", KEY))).toEqual([]);
  });

  it("an unknown key, a key pending for another team and a pending admin scope are the same 404", async () => {
    await seedInvite("other@example.com", "team-b");
    await seedAdminScopeInvite("scope@example.com", "team", "team-a");
    const unknown = await expectError(
      await read("team-a", NOBODY),
      404,
      "NOT_FOUND",
    );
    const otherTeam = await expectError(
      await read("team-a", "other@example.com"),
      404,
      "NOT_FOUND",
    );
    const scopeOnly = await expectError(
      await read("team-a", "scope@example.com"),
      404,
      "NOT_FOUND",
    );
    expectSameBody(unknown, otherTeam, "nobody", "other@");
    expectSameBody(unknown, scopeOnly, "scope@");
  });

  it.each(["a\u0001b", "k".repeat(300)])(
    "400 BAD_REQUEST for a malformed path key %j",
    async (key) => {
      await expectError(await read("team-a", key), 400, "BAD_REQUEST");
    },
  );
});

// Source: Access Control - "Accept a pending invite" (Target: superseded
// 2026-11-27 by "Approve, a confirmation", unit TM2: the target is always a
// server-computed candidate), "API routes" (the candidates row: no `q`), T-TM2,
// T-R4-1. Decision: a `q` is ignored, as it already was for a lead, so every
// role gets the key candidates and no directory person.
describe("no ?q= directory search for any role (T-TM2, T-R4-1)", () => {
  beforeEach(async () => {
    await seedSignedIn(OTHER_OID, {
      upn: "robert@company.com",
      email: "robert@company.com",
      displayName: "Robert Roe",
    });
  });

  it.each(["admin", "orgAdmin", "teamAdminA", "deptAdminEng"] as const)(
    "%s with ?q= gets the key candidates only: q is ignored and no directory person leaks",
    async (caller) => {
      signInAs(caller);
      const rows = await items(await read("team-a", KEY, "?q=robert"));
      expect(rows.map((r) => r.oid)).toEqual([JANE_OID]);
      expect(JSON.stringify(rows)).not.toContain("Robert");
    },
  );

  it.each(["admin", "orgAdmin"] as const)(
    "%s gets the same rows with and without ?q= (T-TM2)",
    async (caller) => {
      signInAs(caller);
      const plain = await items(await read("team-a", KEY));
      const withQ = await items(await read("team-a", KEY, "?q=sam"));
      expect(withQ).toEqual(plain);
    },
  );
});

// Source: Access Control - "Placing a person by hand": the dialog preselects a
// target only when its UPN equals the invite key, or it is the identity linked
// to the LiteLLM user that has this email; the link is a candidate signal, never
// a bind key and never a new candidate (the set stays INV1's, so the accept
// route is unchanged); T-IV2 (an unverified LiteLLM email never selects),
// "API routes" (the candidates row: `exact`, `signal`), LiteLLM LD37 (a gateway
// that is not configured is a handled state), threat R1 (the boolean `exact`
// is all of the link that reaches the caller).
describe("candidate signal and exact (Placing a person by hand; T-IV2)", () => {
  const UPN_OID = "00000000-0000-4000-8000-0000000003e1";
  const GUEST_OID = "00000000-0000-4000-8000-0000000003e2";
  const byOid = (rows: Candidate[], oid: string) =>
    rows.find((r) => r.oid === oid);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signals: a UPN equal to the key is exact (upn); a guest UPN and a stored email alone are not exact (guest-upn, email)", async () => {
    await seedSignedIn(UPN_OID, { upn: KEY.toUpperCase() });
    await seedSignedIn(GUEST_OID, { upn: GUEST_UPN });
    signInAs("teamAdminA");
    const rows = await items(await read("team-a", KEY));
    expect(byOid(rows, UPN_OID)).toMatchObject({
      exact: true,
      signal: "upn",
    });
    expect(byOid(rows, GUEST_OID)).toMatchObject({
      exact: false,
      signal: "guest-upn",
    });
    expect(byOid(rows, JANE_OID)).toMatchObject({
      exact: false,
      signal: "email",
    });
  });

  describe("with LiteLLM configured", () => {
    beforeEach(async () => {
      await seedLiteLLMConnection();
    });

    it("an identity linked to the LiteLLM user with the key's email is exact (litellm-link), and only it", async () => {
      const fake = installLiteLLM([{ id: LL_USER, email: KEY }]);
      await linkIdentityToLiteLLMUser(JANE_OID, LL_USER);
      await seedSignedIn(OTHER_OID, { email: KEY, upn: "other@company.com" });
      signInAs("admin");
      const rows = await items(await read("team-a", KEY));
      expect(byOid(rows, JANE_OID)).toMatchObject({
        exact: true,
        signal: "litellm-link",
      });
      expect(byOid(rows, OTHER_OID)).toMatchObject({
        exact: false,
        signal: "email",
      });
      expect(fake.calls.length).toBeGreaterThan(0);
      expect(fake.calls.every((c) => c.method === "GET")).toBe(true);
    });

    it("a LiteLLM user with the key's email that no identity holds makes nobody exact (T-IV2: the LiteLLM email alone never selects)", async () => {
      installLiteLLM([{ id: LL_USER, email: KEY }]);
      signInAs("teamAdminA");
      const rows = await items(await read("team-a", KEY));
      expect(rows.map((r) => r.oid)).toEqual([JANE_OID]);
      expect(rows[0]).toMatchObject({ exact: false, signal: "email" });
    });

    it("the link adds no candidate: an identity linked to that user but matching the key by nothing stays out, so a lead's set is never widened (T-IV1, T-IV2)", async () => {
      installLiteLLM([{ id: LL_USER, email: KEY }]);
      await seedSignedIn(OTHER_OID, {
        upn: "other@company.com",
        email: "other@company.com",
      });
      await linkIdentityToLiteLLMUser(OTHER_OID, LL_USER);
      for (const caller of ["teamAdminA", "admin"] as const) {
        signInAs(caller);
        const rows = await items(await read("team-a", KEY));
        expect(rows.map((r) => r.oid)).toEqual([JANE_OID]);
      }
    });

    it("a lead gets the boolean and the signal only: no LiteLLM user id, no LiteLLM email field, nothing beyond the six row fields (threat R1)", async () => {
      installLiteLLM([{ id: LL_USER, email: KEY }]);
      await linkIdentityToLiteLLMUser(JANE_OID, LL_USER);
      signInAs("teamAdminA");
      const res = await read("team-a", KEY);
      const text = await res.clone().text();
      expect(text).not.toContain(LL_USER);
      expect(text).not.toContain("litellmUserId");
      const rows = await items(res);
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
        ["displayName", "email", "exact", "oid", "signal", "upn"].sort(),
      );
    });
  });

  it("with LiteLLM not configured the read still answers 200 with no litellm-link signal and no gateway call (LD37)", async () => {
    const fake = installLiteLLM([{ id: LL_USER, email: KEY }]);
    await linkIdentityToLiteLLMUser(JANE_OID, LL_USER);
    signInAs("teamAdminA");
    const rows = await items(await read("team-a", KEY));
    expect(rows).toEqual([
      expect.objectContaining({ oid: JANE_OID, exact: false, signal: "email" }),
    ]);
    expect(fake.calls).toEqual([]);
  });
});

// Source: docs/specs/2026-11-10-access-control.md - "Approve without a sign-in"
// D-AP-3 (a local: identity whose user record's sign-in email equals the key is
// a candidate, with a tenant configured and without one; never an sso-bound
// user, the master user or a dev login; a lead still sees only unaffiliated
// ones), T-AP7. The full predicate table is the data-layer suite's
// (pending.accept.integration.test.ts); here: the route's rows and callers.
describe("local: candidates (T-AP7; D-AP-3)", () => {
  const LK = "local.person@example.com";
  beforeEach(async () => {
    await seedInvite(LK, "team-a");
  });

  it.each(
    (["admin", "orgAdmin", "teamAdminA", "deptAdminEng"] as const).flatMap(
      (caller) =>
        (["configured", "none"] as const).map(
          (state) => [caller, state] as const,
        ),
    ),
  )(
    "%s reads a person without a sign-in whose sign-in email is the key as a candidate, Entra tenant %s: oid, displayName, upn null, email (T-AP7)",
    async (caller, state) => {
      const oid = await seedNoSignInPerson(LK, { displayName: "Local Person" });
      if (state === "none") tenant.issuer = undefined;
      signInAs(caller);
      const rows = await items(await read("team-a", LK));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        oid,
        displayName: "Local Person",
        upn: null,
        email: LK,
      });
    },
  );

  it.each(["admin", "teamAdminA"] as const)(
    "%s does not read another email, an sso-bound user, the master user, a dev login or an affiliated local: person (T-AP7)",
    async (caller) => {
      await seedNoSignInPerson("someone.else@example.com");
      await seedNoSignInPerson(LK, { status: "sso-bound" });
      await seedNoSignInPerson(LK, {
        authMethod: "master",
        withoutUserRecord: true,
      });
      await seedNoSignInPerson(LK, {
        authMethod: "local",
        withoutUserRecord: true,
      });
      const affiliated = await seedNoSignInPerson("member.local@example.com");
      await seedMember(affiliated, "team-c");
      await seedInvite("member.local@example.com", "team-a");
      signInAs(caller);
      expect(await items(await read("team-a", LK))).toEqual([]);
      expect(
        await items(await read("team-a", "member.local@example.com")),
      ).toEqual([]);
    },
  );

  it("a read writes nothing and never reveals the record's status or credentials (T-AP7)", async () => {
    await seedNoSignInPerson(LK);
    signInAs("teamAdminA");
    const before = await nonAuditItems();
    const res = await read("team-a", LK);
    const text = JSON.stringify(await res.json());
    expect(await nonAuditItems()).toEqual(before);
    for (const leak of [
      "no-sign-in",
      "status",
      "passwordHash",
      "expectedUpn",
    ]) {
      expect(text).not.toContain(leak);
    }
  });
});

// Unit AP2 - Access Control, "Approve a person the app already holds": D-AP2-1
// (a user record keyed by the invite key whose status is not sso-bound is a
// candidate whether or not its identity record exists; the candidate shows the
// record's display name and "Never signed in", the wire field being
// `signedIn: false` as on the member row), T-APH-1. The accept route shares the
// rule (its file). Placeholders only (Rule 50.9).
describe("held person candidates (T-APH-1; D-AP2-1)", () => {
  const HELD = "held.person@example.com";
  const HELD_NAME = "Held Person";
  const OTHER = "someone.else@example.com";

  beforeEach(async () => {
    await seedInvite(HELD, "team-a");
  });

  it.each(ALLOWED)(
    "%s reads a user record with no identity record as one candidate: its own local: id, the record's display name and email, no UPN, signedIn false (never signed in), nothing else (T-APH-1; D-AP2-1)",
    async (caller) => {
      const oid = await seedRecordWithoutIdentity(HELD, {
        displayName: HELD_NAME,
      });
      signInAs(caller);
      expect(await items(await read("team-a", HELD))).toEqual([
        {
          oid,
          displayName: HELD_NAME,
          upn: null,
          email: HELD,
          exact: false,
          signal: "email",
          signedIn: false,
        },
      ]);
    },
  );

  it.each(["enabled", "disabled", "no-sign-in"] as const)(
    "a held person whose status is %s is a candidate, with and without an Entra tenant (D-AP2-1: any status but sso-bound)",
    async (status) => {
      const oid = await seedRecordWithoutIdentity(HELD, { status });
      expect(
        (await items(await read("team-a", HELD))).map((r) => r.oid),
      ).toEqual([oid]);
      tenant.issuer = undefined;
      expect(
        (await items(await read("team-a", HELD))).map((r) => r.oid),
      ).toEqual([oid]);
    },
  );

  it("the key is matched lower-cased whatever the case of the path (D-AP-3 unchanged)", async () => {
    const oid = await seedRecordWithoutIdentity(HELD);
    expect(
      (await items(await read("team-a", HELD.toUpperCase()))).map((r) => r.oid),
    ).toEqual([oid]);
  });

  it("a held person and a signed-in Entra identity that both match the key are both listed (D-AP2-1 adds a candidate, never replaces one)", async () => {
    const oid = await seedRecordWithoutIdentity(HELD);
    await seedSignedIn(OTHER_OID, { upn: HELD, displayName: "Entra Person" });
    const rows = await items(await read("team-a", HELD));
    expect(rows.map((r) => r.oid).sort()).toEqual([oid, OTHER_OID].sort());
  });

  it("a person who has an identity record is listed once, not twice, whether or not the user record exists (no duplicate row for one person)", async () => {
    const oid = await seedNoSignInPerson(HELD, { displayName: HELD_NAME });
    expect((await items(await read("team-a", HELD))).map((r) => r.oid)).toEqual(
      [oid],
    );
  });

  it.each([
    [
      "an sso-bound user record with no identity record",
      () => seedRecordWithoutIdentity(HELD, { status: "sso-bound" }),
    ],
    [
      "a user record under another address with no identity record",
      () => seedRecordWithoutIdentity(OTHER),
    ],
    [
      "a user record whose reserved sign-in name is the key but whose address is another",
      () => seedRecordWithoutIdentity(OTHER, { expectedUpn: HELD }),
    ],
  ] as const)(
    "%s is not a candidate (D-AP2-1: keyed by the invite key, not sso-bound)",
    async (_name, seed) => {
      await seed();
      expect(await items(await read("team-a", HELD))).toEqual([]);
    },
  );

  it("a held person who already has a member team is not listed (the candidates are unaffiliated, for every role)", async () => {
    const oid = await seedRecordWithoutIdentity(HELD);
    await seedMember(oid, "team-c");
    for (const caller of ["admin", "teamAdminA"] as const) {
      signInAs(caller);
      expect(await items(await read("team-a", HELD))).toEqual([]);
    }
  });

  it("the read writes nothing and no audit record, and shows no status, credential or reservation (T-APH-T1; T-APH-T2)", async () => {
    await seedRecordWithoutIdentity(HELD, { displayName: HELD_NAME });
    signInAs("teamAdminA");
    const before = await nonAuditItems();
    const res = await read("team-a", HELD);
    const text = JSON.stringify(await res.json());
    expect(await nonAuditItems()).toEqual(before);
    expect(await auditToday()).toEqual([]);
    for (const leak of ["enabled", "status", "passwordHash", "expectedUpn"]) {
      expect(text).not.toContain(leak);
    }
  });
});

// Source: implementation-phases - Performance and caching, T-PF1-4 (the
// candidates' identity items are read with BatchGetItem, at most one command
// per 100 keys, not one GetItem per candidate); closes the LD26 follow-up.
describe("candidate identity reads are batched (T-PF1-4)", () => {
  const MORE = [1, 2, 3].map(
    (n) => `00000000-0000-4000-8000-${String(700 + n).padStart(12, "0")}`,
  );
  const candidateOids = [JANE_OID, ...MORE];
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  beforeEach(async () => {
    for (const [i, oid] of MORE.entries()) {
      await seedSignedIn(oid, { upn: `m${i}@company.com`, email: KEY });
    }
    signInAs("admin");
  });

  const perCandidateGets = (
    commands: Awaited<ReturnType<typeof recordCommands>>["commands"],
  ) =>
    commands.filter(
      (c) =>
        c.name === "GetCommand" &&
        candidateOids.some((oid) => partitionOf(c) === `IDENT#${oid}`),
    );
  const batches = (
    commands: Awaited<ReturnType<typeof recordCommands>>["commands"],
  ) => commands.filter((c) => c.name === "BatchGetCommand");

  it("reads the affiliation of every candidate with BatchGetItem and no GetItem per candidate", async () => {
    const { result, commands } = await recordCommands(() =>
      read("team-a", KEY),
    );
    const rows = await items(result);
    expect(rows.map((r) => r.oid).sort()).toEqual([...candidateOids].sort());
    expect(perCandidateGets(commands)).toEqual([]);
    expect(batches(commands).length).toBeGreaterThanOrEqual(1);
    // 4 candidates: one command per 100 keys, per kind of item read.
    expect(batches(commands).length).toBeLessThanOrEqual(2);
  });

  it("reads the candidates' identity links with BatchGetItem too, and the litellm-link signal is unchanged", async () => {
    await seedLiteLLMConnection();
    installLiteLLM([{ id: LL_USER, email: KEY }]);
    await linkIdentityToLiteLLMUser(JANE_OID, LL_USER);
    const { result, commands } = await recordCommands(() =>
      read("team-a", KEY),
    );
    const rows = await items(result);
    expect(rows.find((r) => r.oid === JANE_OID)).toMatchObject({
      exact: true,
      signal: "litellm-link",
    });
    expect(perCandidateGets(commands)).toEqual([]);
    expect(batches(commands).length).toBeLessThanOrEqual(2);
  });
});
