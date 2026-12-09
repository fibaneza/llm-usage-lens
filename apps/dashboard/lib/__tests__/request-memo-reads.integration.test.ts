import { PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { jsonData, withRoute } from "@/lib/api/respond";
import { runWithRequestMemo } from "@/lib/api/request-memo";
import {
  loadAuthorization,
  loadGrantedRoles,
} from "@/lib/data/access/authorization";
import { getIdentityLink } from "@/lib/data/access/identity-links";
import { getLiteLLMConnection } from "@/lib/data/litellm/connection";
import { getOperationToggles } from "@/lib/data/litellm/toggles";
import { getTeamLink, listTeamLinks } from "@/lib/data/litellm/team-links";
import { partitionOf, recordCommands } from "@/test/support/command-log";
import type { LoggedCommand } from "@/test/support/command-log";
import {
  TEST_TABLE_NAME,
  clearTable,
  ensureTestTable,
  putRaw,
  testDoc,
} from "@/test/support/test-support";

// Source: implementation-phases - Performance and caching, T-PF1-1 (a memoised
// read runs once per key inside one GET; outside a scope every time) and
// T-PF1-6 (authorization reads still happen on every request); Design System -
// Caching Strategy, "Server, one request" (the LiteLLM connection item,
// operation toggles, team links, role grants, the identity link, the caller's
// scope); Access Control - Enforcement item 4 (authorization data is read per
// request, never shared between requests).
//
// Contract: getLiteLLMConnection, getOperationToggles, listTeamLinks,
// getTeamLink(teamId), loadGrantedRoles(oid) (and the ROLEGRANT read inside
// loadAuthorization / loadWriteActor) and getIdentityLink(oid) go through
// memo(<fixed key per function + arguments>, read) from lib/api/request-memo.
vi.mock("@/auth", () => ({ auth: vi.fn() }));

const OID = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const TEAM = "team-a";

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  await putRaw({
    PK: "LITELLM#CONFIG",
    SK: "CONNECTION",
    baseUrl: "http://litellm.test:4000",
    version: 1,
    updatedAt: "2026-11-14T10:00:00.000Z",
  });
  await putRaw({
    PK: "LITELLM#CONFIG",
    SK: "TOGGLES",
    version: 1,
    toggles: {},
    updatedAt: "2026-11-14T10:00:00.000Z",
  });
});
afterEach(() => vi.restoreAllMocks());

const on = (cmds: LoggedCommand[], pk: string) =>
  cmds.filter((c) => partitionOf(c) === pk);
const roleQueries = (cmds: LoggedCommand[], oid: string) =>
  cmds.filter(
    (c) =>
      c.name === "QueryCommand" &&
      partitionOf(c) === `IDENT#${oid}` &&
      (c.input.ExpressionAttributeValues as Record<string, unknown>)[":sk"] ===
        "ROLEGRANT#",
  );

const READS: Array<
  [string, () => Promise<unknown>, (c: LoggedCommand[]) => number]
> = [
  [
    "getLiteLLMConnection",
    () => getLiteLLMConnection(),
    (c) => on(c, "LITELLM#CONFIG").length,
  ],
  [
    "getOperationToggles",
    () => getOperationToggles(),
    (c) => on(c, "LITELLM#CONFIG").length,
  ],
  [
    "listTeamLinks",
    () => listTeamLinks(),
    (c) => c.filter((x) => x.input.IndexName !== undefined).length,
  ],
  [
    "getTeamLink",
    () => getTeamLink(TEAM),
    (c) => on(c, `LITELLM#TEAMLINK#${TEAM}`).length,
  ],
  [
    "loadGrantedRoles",
    () => loadGrantedRoles(OID),
    (c) => roleQueries(c, OID).length,
  ],
  [
    "getIdentityLink",
    () => getIdentityLink(OID),
    (c) => on(c, `IDENT#${OID}`).length,
  ],
];

describe("memoised reads inside one request (T-PF1-1)", () => {
  it.each(READS)("%s reads once inside a scope", async (_name, read, count) => {
    const { commands } = await recordCommands(() =>
      runWithRequestMemo(async () => {
        await read();
        await read();
        await Promise.all([read(), read()]);
      }),
    );
    expect(count(commands)).toBe(1);
  });

  it.each(READS)(
    "%s reads every time outside a scope",
    async (_name, read, count) => {
      const { commands } = await recordCommands(async () => {
        await read();
        await read();
      });
      expect(count(commands)).toBe(2);
    },
  );

  it("role grants of two different oids are two reads", async () => {
    const { commands } = await recordCommands(() =>
      runWithRequestMemo(async () => {
        await loadGrantedRoles(OID);
        await loadGrantedRoles(OTHER);
      }),
    );
    expect(roleQueries(commands, OID)).toHaveLength(1);
    expect(roleQueries(commands, OTHER)).toHaveLength(1);
  });

  it("loadAuthorization reads the caller's role grants and identity link once per request, however often the scope is resolved", async () => {
    const request = {
      appEnv: "dev" as const,
      session: { user: { oid: OID, roles: ["internal-admin"] } },
      teamIds: [],
      departmentIds: [],
    };
    const { commands } = await recordCommands(() =>
      runWithRequestMemo(async () => {
        await loadAuthorization(request);
        await loadAuthorization(request);
      }),
    );
    expect(roleQueries(commands, OID)).toHaveLength(1);
    expect(
      on(commands, `IDENT#${OID}`).filter((c) => c.name === "GetCommand"),
    ).toHaveLength(1);
  });
});

describe("authorization data is read on every request (T-PF1-6, Access Control - Enforcement item 4)", () => {
  const ctx = { params: Promise.resolve({}) };
  const handler = withRoute(async () => {
    const first = await loadGrantedRoles(OID);
    await loadGrantedRoles(OID);
    return jsonData({ roles: first });
  });

  it("two sequential GETs each read the role grants once", async () => {
    const { auth } = await import("@/auth");
    vi.mocked(auth as unknown as () => Promise<unknown>).mockResolvedValue({
      user: { oid: OID, name: "t" },
    });
    const { commands } = await recordCommands(async () => {
      await handler(new Request("http://localhost/api/x"), ctx);
      await handler(new Request("http://localhost/api/x"), ctx);
    });
    expect(roleQueries(commands, OID)).toHaveLength(2);
  });

  it("a grant written between two GETs is seen by the second", async () => {
    const { auth } = await import("@/auth");
    vi.mocked(auth as unknown as () => Promise<unknown>).mockResolvedValue({
      user: { oid: OID, name: "t" },
    });
    const body = async (res: Response) =>
      (await res.json()) as { data: { roles: string[] } };
    const before = await body(
      await handler(new Request("http://localhost/api/x"), ctx),
    );
    expect(before.data.roles).toEqual([]);
    await testDoc().send(
      new PutCommand({
        TableName: TEST_TABLE_NAME,
        Item: {
          PK: `IDENT#${OID}`,
          SK: "ROLEGRANT#internal-org-admin",
          role: "internal-org-admin",
          oid: OID,
          reason: "seed for the per-request read test",
          grantedBy: "seed",
          grantedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        },
      }),
    );
    const after = await body(
      await handler(new Request("http://localhost/api/x"), ctx),
    );
    expect(after.data.roles).toEqual(["internal-org-admin"]);
  });
});
