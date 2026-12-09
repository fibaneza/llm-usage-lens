import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { globalRolesOf, resolveScope } from "@/lib/auth/policy";
import { INTERNAL_VIEWER_ROLE } from "@/lib/auth/roles";
import type { PolicySession } from "@/lib/auth/policy";
import {
  CURSOR_SECRET,
  OID_A,
  ctxAt,
  ok,
} from "@/test/support/access-test-support";
import { getDocumentClient } from "@/lib/dynamodb";
import { clearTable, ensureTestTable } from "@/test/support/test-support";

import { loadAuthorization, loadWriteActor } from "./authorization";
import { createGroupMapping } from "./group-mappings";
import { META_SK, identPk } from "./keys";
import { createPasswordUser } from "./password-users";
import { grantRole, listRoleGrants, revokeRole } from "./role-grants";
import { getItem } from "./store";

// Source: docs/specs/2026-11-10-access-control.md - "Enforcement" item 1,
// "Effective global roles ... Fix, 2026-11-18": effective global roles are the
// token claims union the stored ROLEGRANT items for every caller, read per
// request and never cached; the legacy `Admin` alias stays gated outside
// APP_ENV=prod; group mappings never grant global roles (T4).
const ctx = ctxAt();
const sessionWith = (roles?: unknown): PolicySession => ({
  user: { oid: OID_A, email: "a@example.com", roles },
});

async function effectiveRoles(
  session: PolicySession,
  appEnv: "dev" | "prod" = "dev",
) {
  const loaded = await loadAuthorization({
    appEnv,
    session,
    teamIds: [],
    departmentIds: [],
  });
  return globalRolesOf(session, appEnv, loaded.roleGrants);
}

const sorted = (roles: readonly string[] | null) => [...(roles ?? [])].sort();

beforeAll(ensureTestTable);
beforeEach(clearTable);

describe("loadAuthorization effective global roles", () => {
  it("auditor claim + stored internal-org-admin grant yields both", async () => {
    ok(
      await grantRole(
        { oid: OID_A, role: "internal-org-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(
      sorted(await effectiveRoles(sessionWith(["internal-auditor"]))),
    ).toEqual(["internal-auditor", "internal-org-admin"]);
  });

  it("internal-org-admin claim + stored internal-admin grant yields both", async () => {
    ok(
      await grantRole(
        { oid: OID_A, role: "internal-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(
      sorted(await effectiveRoles(sessionWith(["internal-org-admin"]))),
    ).toEqual(["internal-admin", "internal-org-admin"]);
  });

  it("no global claim + a stored grant yields the granted role", async () => {
    ok(
      await grantRole(
        { oid: OID_A, role: "internal-org-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(sorted(await effectiveRoles(sessionWith()))).toContain(
      "internal-org-admin",
    );
  });

  it("a claim with no grant yields the claim only", async () => {
    expect(
      sorted(await effectiveRoles(sessionWith(["internal-org-admin"]))),
    ).toEqual(["internal-org-admin"]);
  });

  it("a grant revoked between two calls is gone on the second (never cached)", async () => {
    const session = sessionWith(["internal-auditor"]);
    const grant = ok(
      await grantRole(
        { oid: OID_A, role: "internal-org-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(await effectiveRoles(session)).toContain("internal-org-admin");
    ok(
      await revokeRole(
        { oid: OID_A, role: "internal-org-admin", version: grant.version },
        ctxAt(ctx.now, "req-2"),
      ),
    );
    expect(
      ok(await listRoleGrants({ cursorSecret: CURSOR_SECRET })).items,
    ).toEqual([]);
    expect(sorted(await effectiveRoles(session))).toEqual(["internal-auditor"]);
  });

  it("a grant stored between two calls appears on the second", async () => {
    const session = sessionWith(["internal-auditor"]);
    expect(sorted(await effectiveRoles(session))).toEqual(["internal-auditor"]);
    ok(
      await grantRole(
        { oid: OID_A, role: "internal-org-admin", reason: "cover" },
        ctxAt(ctx.now, "req-2"),
      ),
    );
    expect(sorted(await effectiveRoles(session))).toEqual([
      "internal-auditor",
      "internal-org-admin",
    ]);
  });

  it.each([
    ["dev", ["internal-admin"]],
    ["prod", ["internal-viewer"]],
  ] as const)(
    "legacy Admin claim in %s maps as before (alias off in prod)",
    async (appEnv, expected) => {
      expect(
        sorted(await effectiveRoles(sessionWith(["Admin"]), appEnv)),
      ).toEqual(expected);
    },
  );

  it("a group mapping for the caller never yields a global role (T4)", async () => {
    ok(
      await createGroupMapping(
        {
          groupId: "11111111-1111-4111-8111-111111111111",
          target: { type: "team", id: "team-payments" },
          scopedRole: "member",
        },
        ctx,
      ),
    );
    expect(sorted(await effectiveRoles(sessionWith()))).toEqual([
      "internal-viewer",
    ]);
  });
});

describe("loadWriteActor effective global roles", () => {
  // Same spec line: claims union stored ROLEGRANTs for every caller.
  const actorRoles = async (session: PolicySession) =>
    sorted((await loadWriteActor({ appEnv: "dev", session }))?.roles ?? null);

  it("internal-org-admin claim + stored internal-admin grant carries both", async () => {
    ok(
      await grantRole(
        { oid: OID_A, role: "internal-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(await actorRoles(sessionWith(["internal-org-admin"]))).toEqual([
      "internal-admin",
      "internal-org-admin",
    ]);
  });

  it("a grant revoked between two calls is gone on the second (never cached)", async () => {
    const session = sessionWith(["internal-auditor"]);
    const grant = ok(
      await grantRole(
        { oid: OID_A, role: "internal-org-admin", reason: "cover" },
        ctx,
      ),
    );
    expect(await actorRoles(session)).toContain("internal-org-admin");
    ok(
      await revokeRole(
        { oid: OID_A, role: "internal-org-admin", version: grant.version },
        ctxAt(ctx.now, "req-2"),
      ),
    );
    expect(await actorRoles(session)).toEqual(["internal-auditor"]);
  });
});

// T-UP10 / T-R4-2, Access Control - Password users, "Identity at creation": the
// record written at creation grants nothing - no role, no team, no scope. The
// guard is that loadAuthorization reads grants (ROLEGRANT#), the affiliation
// and ADMINSCOPE# items, never the identity record's fields.
describe("loadAuthorization for a person added by hand and not signed in yet (T-UP10)", () => {
  it("the identity exists and the person has no global role, no team, no lead scope and no write permission", async () => {
    const { user } = ok(
      await createPasswordUser(
        { email: "fresh@example.com", displayName: "Fresh" },
        ctx,
      ),
    );
    const stored = await getItem(identPk(user.oid), META_SK);
    expect(stored).toBeDefined();
    expect(stored).not.toHaveProperty("lastSignInAt");

    const session: PolicySession = {
      user: { oid: user.oid, email: "fresh@example.com", roles: [] },
    };
    const loaded = await loadAuthorization({
      appEnv: "dev",
      session,
      teamIds: [],
      departmentIds: [],
    });
    expect(loaded.roleGrants).toEqual([]);
    expect(loaded.affiliation).toBeNull();
    expect(loaded.adminScopes).toEqual([]);
    // The one role every session gets is the default viewer, not a grant.
    expect(sorted(globalRolesOf(session, "dev", loaded.roleGrants))).toEqual([
      INTERNAL_VIEWER_ROLE,
    ]);
    const scope = resolveScope(loaded);
    expect(scope.global).toBe(false);
    expect(scope.memberTeamId).toBeNull();
    expect([...scope.teamScopes, ...scope.departmentScopes]).toEqual([]);

    const actor = await loadWriteActor({ appEnv: "dev", session });
    expect(actor?.roles ?? []).toEqual([INTERNAL_VIEWER_ROLE]);
    expect([
      ...(actor?.teamScopes ?? []),
      ...(actor?.departmentScopes ?? []),
    ]).toEqual([]);
  });
});

// T-PF1-3 (implementation-phases - Performance and caching): the visibility
// read starts without waiting for the affiliation and admin-scope reads.
// Ordering is observed on the document client; the affiliation and admin-scope
// reads are held back by a few macrotasks (no wall-clock wait, Rule 60.24).
describe("loadAuthorization read order (T-PF1-3)", () => {
  it("starts the visibility read before the affiliation and admin-scope reads finish, and still returns the visibility", async () => {
    const events: string[] = [];
    const client = getDocumentClient();
    const original = client.send.bind(client) as (
      c: unknown,
    ) => Promise<unknown>;
    const spy = vi.spyOn(client, "send").mockImplementation(((
      command: object,
    ) => {
      const name = command.constructor.name;
      const input = (command as { input: Record<string, unknown> }).input;
      const values = input.ExpressionAttributeValues as
        | Record<string, unknown>
        | undefined;
      const label =
        name === "BatchGetCommand"
          ? "visibility"
          : name === "GetCommand" &&
              (input.Key as { SK?: string }).SK === "AFFILIATION"
            ? "affiliation"
            : name === "QueryCommand" && values?.[":sk"] === "ADMINSCOPE#"
              ? "adminscope"
              : null;
      if (label === null) return original(command);
      events.push(`start:${label}`);
      return (async () => {
        if (label !== "visibility") {
          for (let i = 0; i < 5; i += 1) {
            await new Promise<void>((r) => setImmediate(r));
          }
        }
        try {
          return await original(command);
        } finally {
          events.push(`end:${label}`);
        }
      })();
    }) as unknown as typeof client.send);
    try {
      const loaded = await loadAuthorization({
        appEnv: "dev",
        session: sessionWith([INTERNAL_VIEWER_ROLE]),
        teamIds: ["team-a"],
        departmentIds: [],
      });
      expect(loaded.visibility.teams.get("team-a")?.version).toBe(0);
    } finally {
      spy.mockRestore();
    }
    const visibilityStart = events.indexOf("start:visibility");
    expect(visibilityStart).toBeGreaterThanOrEqual(0);
    expect(visibilityStart).toBeLessThan(events.indexOf("end:affiliation"));
    expect(visibilityStart).toBeLessThan(events.indexOf("end:adminscope"));
  });
});
