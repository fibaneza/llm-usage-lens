import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ORG_ROUTES,
  ORG_UNITS,
  UNUSED_TEAM,
  adminScopeItem,
  memberItem,
  fail,
  ok,
  page,
  stubAccessApi,
} from "@/test/fakes/access-ui-stubs";
import {
  ADMIN,
  AUDITOR,
  DEPT_ADMIN,
  ORG_ADMIN,
  PLAIN_VIEWER,
  TEAM_ADMIN,
} from "@/test/fixtures/access-viewers";
import { renderWithProviders } from "@/test/support/render-providers";
import { TeamAdminsPanel } from "@/components/manage/team-edit/TeamAdminsPanel";

import { TeamAdminsSection } from "./TeamAdminsSection";
import type { AccessViewer } from "./types";

// The sections re-read after a write and may refresh the page (T-TM6).
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

// Source: docs/specs/2026-11-10-access-control.md - "Membership, admin scopes
// and lifecycle" (admin scopes: one or more teams and/or departments, each its
// own item), "Permission matrix" (team-scope grants: internal-admin, org-admin,
// and admins whose scope covers the team, never their own scope; department-
// scope grants: internal-admin and internal-org-admin only), "Identity, SSO
// mapping and defaults" (SSO-sourced scopes are read-only in the UI),
// "API routes (additions)" (/api/teams|departments/[id]/admins GET POST,
// .../[oid] DELETE {version}). Design System - Settings Page ("Team admins
// (team and department scopes)"). Rule 60.24.
//
// Module under test: `components/settings/access/TeamAdminsSection.tsx`
//   <TeamAdminsSection viewer={AccessViewer} />
// - Native <select> labelled "Scope": options "Team: <name>" for every team in
//   scope and, only when the viewer may grant department scopes (admin,
//   org-admin), "Department: <name>". First option preselected.
// - Add form (a department scope only, D-TL-5 as amended 2026-12-02): field
//   "Work email or UPN" + button "Add department admin".
// - Row action: icon button labelled "Revoke admin <name>".
// - Scope options come from GET /api/access/org-units (F10, registry-backed),
//   names from the row itself (F11), falling back to the oid.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function routes(extra: Record<string, unknown> = {}) {
  return {
    ...ORG_ROUTES,
    "GET /api/teams/team-pay/admins": page([
      adminScopeItem(),
      adminScopeItem({ oid: "oid-alice", source: "sso", version: 4 }),
    ]),
    "GET /api/departments/dept-eng/admins": page([
      adminScopeItem({
        oid: "oid-alice",
        scopeType: "department",
        scopeId: "dept-eng",
      }),
    ]),
    "GET /api/access/pending": page([]),
    // TL1 (D-TL-1): the section also reads the team's members.
    "GET /api/teams/team-pay/members": page([]),
    "GET /api/teams/team-risk/members": page([]),
    ...extra,
  };
}

describe("TeamAdminsSection", () => {
  it("lists a team's admins by name and marks SSO-sourced scopes read-only", async () => {
    stubAccessApi(routes());
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    const bob = await screen.findByRole("row", { name: /Bob Brown/ });
    expect(
      within(bob).getByRole("button", { name: "Revoke admin Bob Brown" }),
    ).toBeInTheDocument();
    const alice = screen.getByRole("row", { name: /Alice Adams/ });
    expect(within(alice).getByText(/managed in entra/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Revoke admin Alice Adams" }),
    ).not.toBeInTheDocument();
  });

  it("offers team and department scopes to an admin and loads a department's admins", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(routes());
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    const scope = screen.getByLabelText("Scope");
    expect(
      within(scope).getByRole("option", { name: "Team: Payments" }),
    ).toBeInTheDocument();
    await user.selectOptions(scope, "Department: Engineering");
    await screen.findByRole("row", { name: /Alice Adams/ });
    expect(api.to("GET /api/departments/dept-eng/admins")).toHaveLength(1);
  });

  // D37.
  it("takes its team and department scopes from /api/access/org-units, including a team with no usage, and never from /api/teams or /api/departments", async () => {
    const api = stubAccessApi(
      routes({
        "GET /api/access/org-units": {
          ...ORG_UNITS,
          teams: [...ORG_UNITS.teams, UNUSED_TEAM],
        },
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    const scope = screen.getByLabelText("Scope");
    expect(
      within(scope).getByRole("option", { name: "Team: Treasury" }),
    ).toBeInTheDocument();
    expect(
      within(scope).getByRole("option", { name: "Department: Finance" }),
    ).toBeInTheDocument();
    expect(api.to("GET /api/teams")).toEqual([]);
    expect(api.to("GET /api/departments")).toEqual([]);
  });

  // D37: a scoped admin cannot read the directory.
  it("shows the name with the email from the row when /api/identities is refused, and the oid when the row has no name", async () => {
    stubAccessApi(
      routes({
        "GET /api/identities": () => fail(403, "FORBIDDEN"),
        "GET /api/teams/team-pay/admins": page([
          adminScopeItem(),
          adminScopeItem({ oid: "oid-ghost", version: 1 }),
        ]),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={TEAM_ADMIN} />);
    const bob = await screen.findByRole("row", { name: /Bob Brown/ });
    expect(within(bob).getByText("bob@example.com")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /oid-ghost/ })).toBeInTheDocument();
  });

  it.each([
    ["a team-scope admin", TEAM_ADMIN],
    ["a department-scope admin", DEPT_ADMIN],
  ])("%s is not offered department scopes", async (_name, viewer) => {
    stubAccessApi(routes());
    renderWithProviders(<TeamAdminsSection viewer={viewer} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    const options = within(screen.getByLabelText("Scope")).getAllByRole(
      "option",
    );
    expect(options.map((o) => o.textContent)).not.toContainEqual(
      expect.stringMatching(/^Department:/),
    );
  });

  // D-TL-5 as amended 2026-12-02 (TL1 review W1, W3): the email form is for a
  // department scope only, and it says "team lead", never "admin".
  it("grants a department scope to a pending work email: 'Add department admin', then 'becomes a department admin at their first sign-in'", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "POST /api/departments/dept-eng/admins": () =>
          ok(
            {
              kind: "adminScope",
              emailOrUpn: "dana@example.com",
              scopeType: "department",
              scopeId: "dept-eng",
              createdBy: "oid-admin",
              createdAt: "2026-11-15T00:00:00.000Z",
              version: 1,
            },
            201,
          ),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    await user.type(
      screen.getByLabelText(/work email or upn/i),
      "dana@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Add department admin" }),
    );
    expect(
      await screen.findByText(
        "dana@example.com is pending and becomes a department admin at their first sign-in.",
      ),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/becomes an admin/i);
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/departments/dept-eng/admins",
        body: { emailOrUpn: "dana@example.com" },
      }),
    ]);
  });

  // D-TL-5 as amended 2026-12-02 (TL1 review W1): a team chosen in the picker
  // has no email field; a department keeps it under its heading.
  it("a team chosen in the Scope picker has no email field and no Add button; a department scope has the form under 'Invite someone who has no record yet'", async () => {
    const user = userEvent.setup();
    stubAccessApi(routes());
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    expect(screen.queryByLabelText(/work email or upn/i)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^add (admin|team lead)$/i }),
    ).toBeNull();
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    expect(
      await screen.findByText("Invite someone who has no record yet"),
    ).toBeVisible();
    expect(screen.getByLabelText("Work email or UPN")).toBeVisible();
  });

  it("grants a department scope to the department's route", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "POST /api/departments/dept-eng/admins": () =>
          ok(
            {
              kind: "adminScope",
              emailOrUpn: "dana@example.com",
              scopeType: "department",
              scopeId: "dept-eng",
              createdBy: "oid-admin",
              createdAt: "2026-11-15T00:00:00.000Z",
              version: 1,
            },
            201,
          ),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    await user.type(
      screen.getByLabelText(/work email or upn/i),
      "dana@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Add department admin" }),
    );
    await vi.waitFor(() =>
      expect(api.writes().map((c) => c.path)).toEqual([
        "/api/departments/dept-eng/admins",
      ]),
    );
  });

  it("validates the email before sending", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(routes());
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    await user.type(screen.getByLabelText(/work email or upn/i), "nope");
    await user.click(
      screen.getByRole("button", { name: "Add department admin" }),
    );
    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it("revokes an admin scope after confirmation, sending the item's version", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "DELETE /api/teams/team-pay/admins/oid-bob": () =>
          ok({ oid: "oid-bob", scopeId: "team-pay" }),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Revoke admin Bob Brown" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(api.writes()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() =>
      expect(api.writes()).toEqual([
        expect.objectContaining({
          method: "DELETE",
          path: "/api/teams/team-pay/admins/oid-bob",
          body: { version: 1 },
        }),
      ]),
    );
  });

  it("shows a permission message when the server refuses (own scope)", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      routes({
        "DELETE /api/teams/team-pay/admins/oid-bob": () =>
          fail(403, "FORBIDDEN"),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={TEAM_ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Revoke admin Bob Brown" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Revoke",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /permission|not allowed|can't/i,
    );
  });

  it("shows an empty state for a team with no admins", async () => {
    stubAccessApi(routes({ "GET /api/teams/team-pay/admins": page([]) }));
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    expect(await screen.findByText(/no (team )?admins/i)).toBeInTheDocument();
  });
});

// Unit TM1, D-TM2 (Design
// System - Management pages, Team, "List, then the team"): with the optional
// `teamId` prop the section has no "Scope" select and works on that team.
// Prop contract: `<TeamAdminsSection viewer teamId="team-risk" />`.
describe("TeamAdminsSection with a teamId prop (TM1 D-TM2)", () => {
  const riskAdmins = page([
    adminScopeItem({ oid: "oid-bob", scopeId: "team-risk", version: 7 }),
  ]);

  it("renders no Scope select and reads that team's admins, not the first team's", async () => {
    const api = stubAccessApi(
      routes({ "GET /api/teams/team-risk/admins": riskAdmins }),
    );
    renderWithProviders(
      <TeamAdminsSection viewer={ADMIN} teamId="team-risk" />,
    );
    await screen.findByRole("row", { name: /Bob Brown/ });
    expect(screen.queryByLabelText("Scope")).not.toBeInTheDocument();
    expect(api.to("GET /api/teams/team-risk/admins").length).toBeGreaterThan(0);
    expect(api.to("GET /api/teams/team-pay/admins")).toEqual([]);
    expect(api.to("GET /api/departments/dept-eng/admins")).toEqual([]);
  });

  // D-TM2 + T-TL2 (rewritten from "adds an admin on the route's team" by the
  // email form, removed from Team edit by D-TL-5): a lead is made on the
  // route's team, by the person's id.
  it("Team edit makes a member of the route's team a lead, by oid (D-TM2, T-TL2)", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "GET /api/teams/team-risk/admins": riskAdmins,
        "GET /api/teams/team-risk/members": page([
          memberItem({ oid: "oid-alice", teamId: "team-risk", signedIn: true }),
        ]),
        "POST /api/teams/team-risk/admins": () => ok({}, 201),
      }),
    );
    renderWithProviders(<TeamAdminsPanel viewer={ADMIN} teamId="team-risk" />);
    const row = await screen.findByRole("row", { name: /Alice Adams/ });
    await user.click(
      within(row).getByRole("button", { name: /make team lead/i }),
    );
    await vi.waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({
      method: "POST",
      path: "/api/teams/team-risk/admins",
      body: { oid: "oid-alice" },
    });
  });

  // Coordinator ruling: a team prop outside the shown scopes is still its own
  // team - the empty state names the team, not a missing-scope message.
  it("shows the empty state for a team with no admins", async () => {
    stubAccessApi(routes({ "GET /api/teams/team-risk/admins": page([]) }));
    renderWithProviders(
      <TeamAdminsSection viewer={ADMIN} teamId="team-risk" />,
    );
    expect(
      await screen.findByText(/no (team )?(admins|leads)|no members/i),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Scope")).not.toBeInTheDocument();
  });
});

// Unit TM2, T-TM1 (Access Control - "Invites in the member list": a pending
// admin invite is a row of the team admins list, marked "Invited — not an
// admin yet", with Cancel only; INV1 accepts member invites only; Design
// System - "Team page, round 4"). The invites come from GET /api/access/pending
// WITHOUT ?teamId= (the team filter keeps member invitations only), narrowed to
// the list's scope in the page; Cancel invite is the existing pending delete,
// DELETE /api/teams|departments/<id>/admins/<email> { version }.
const adminInvite = (over: Record<string, unknown> = {}) => ({
  kind: "adminScope",
  emailOrUpn: "lead@example.com",
  scopeType: "team",
  scopeId: "team-pay",
  createdBy: "oid-admin",
  // 15:00 UTC is already the next day in Sydney (Rule 20.15, T-P5T4).
  createdAt: "2026-11-12T15:00:00.000Z",
  version: 1,
  ...over,
});
const memberInvite = (over: Record<string, unknown> = {}) => ({
  kind: "affiliation",
  emailOrUpn: "new.hire@example.com",
  teamId: "team-pay",
  createdBy: "oid-admin",
  createdAt: "2026-11-10T09:00:00.000Z",
  version: 1,
  ...over,
});
// Like the real route: ?teamId= keeps member invitations only.
const pendingRoute = (items: () => unknown[]) => (call: { search: string }) => {
  const teamId = new URLSearchParams(call.search).get("teamId");
  const all = items() as { kind: string; teamId?: string }[];
  return ok(
    page(
      teamId === null
        ? all
        : all.filter((i) => i.kind === "affiliation" && i.teamId === teamId),
    ),
  );
};
const LEAD = /^lead@example\.com/;

describe("TeamAdminsSection invites in the admins list (T-TM1)", () => {
  it("lists a team's admin invites with 'Invited — not a team lead yet' and the Sydney date with its zone label; not other scopes' nor member invites", async () => {
    stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() => [
          adminInvite(),
          adminInvite({
            emailOrUpn: "other@example.com",
            scopeId: "team-risk",
          }),
          memberInvite(),
        ]),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: LEAD });
    expect(row).toHaveTextContent("Invited — not a team lead yet");
    expect(row).toHaveTextContent("13 Nov 2026 AEDT");
    expect(screen.getByRole("row", { name: /Bob Brown/ })).toBeVisible();
    expect(
      screen.queryByRole("row", { name: /other@example\.com/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("row", { name: /new\.hire@/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("table")).toHaveLength(1);
  });

  it("offers Cancel invite and never Approve on an admin invite", async () => {
    stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() => [adminInvite()]),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: LEAD });
    expect(
      within(row).getByRole("button", { name: /cancel invite/i }),
    ).toBeVisible();
    expect(
      within(row).queryByRole("button", { name: /approve|accept/i }),
    ).not.toBeInTheDocument();
  });

  // D-R4-1 (the stale mark covers both invite lists), T-TM1: an admin invite
  // older than 30 days carries "Stale", read from GET /api/access/stale as the
  // member list does; a fresh one does not.
  it("marks an admin invite older than 30 days 'Stale' (from the stale read) and only that one (D-R4-1, T-TM1)", async () => {
    stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() => [
          adminInvite(),
          adminInvite({
            emailOrUpn: "old.lead@example.com",
            createdAt: "2026-09-01T09:00:00.000Z",
          }),
        ]),
        "GET /api/access/stale": page([
          {
            reason: "pending",
            kind: "adminScope",
            subject: "old.lead@example.com",
            scopeType: "team",
            scopeId: "team-pay",
            since: "2026-09-01T09:00:00.000Z",
          },
        ]),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} teamId="team-pay" />);
    const old = await screen.findByRole("row", { name: /old\.lead@/ });
    await waitFor(() => expect(old).toHaveTextContent("Stale"));
    expect(screen.getByRole("row", { name: LEAD })).not.toHaveTextContent(
      "Stale",
    );
  });

  it("a scope with invites and no admins shows the invites, not the empty state", async () => {
    stubAccessApi(
      routes({
        "GET /api/teams/team-risk/admins": page([]),
        "GET /api/access/pending": pendingRoute(() => [
          adminInvite({ scopeId: "team-risk" }),
        ]),
      }),
    );
    renderWithProviders(
      <TeamAdminsSection viewer={ADMIN} teamId="team-risk" />,
    );
    expect(await screen.findByRole("row", { name: LEAD })).toBeVisible();
    expect(screen.queryByText(/no admins/i)).not.toBeInTheDocument();
  });

  it("with the Scope chooser: a department's admin invites show for that scope only", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() => [
          adminInvite(),
          adminInvite({
            emailOrUpn: "dean@example.com",
            scopeType: "department",
            scopeId: "dept-eng",
          }),
        ]),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: LEAD });
    expect(
      screen.queryByRole("row", { name: /dean@example\.com/ }),
    ).not.toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    expect(
      await screen.findByRole("row", { name: /dean@example\.com/ }),
    ).toBeVisible();
    expect(screen.queryByRole("row", { name: LEAD })).not.toBeInTheDocument();
  });

  it("a failing invites read leaves the admins listed", async () => {
    stubAccessApi(
      routes({ "GET /api/access/pending": () => fail(500, "INTERNAL") }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} teamId="team-pay" />);
    expect(await screen.findByRole("row", { name: /Bob Brown/ })).toBeVisible();
  });
});

// Permission matrix rows "Grant or remove a team-scope internal-team-admin"
// (admin, org-admin any team; a department admin and a team lead for teams in
// scope; never the others). Complete (Rule 60.24a); the route decides again.
describe("TeamAdminsSection Cancel invite by role (T-TM1, permission matrix)", () => {
  const MAY: Record<string, { pay: boolean; risk: boolean }> = {
    "internal-admin": { pay: true, risk: true },
    "internal-org-admin": { pay: true, risk: true },
    "a team lead of team-pay": { pay: true, risk: false },
    "a department admin of dept-eng": { pay: true, risk: false },
    "internal-auditor": { pay: false, risk: false },
    "a viewer without a scope": { pay: false, risk: false },
  };
  const ROLES = [
    ["internal-admin", ADMIN],
    ["internal-org-admin", ORG_ADMIN],
    ["a team lead of team-pay", TEAM_ADMIN],
    ["a department admin of dept-eng", DEPT_ADMIN],
    ["internal-auditor", AUDITOR],
    ["a viewer without a scope", PLAIN_VIEWER],
  ] as const;
  const cases = ROLES.flatMap(([name, viewer]) =>
    (["team-pay", "team-risk"] as const).map(
      (team) => [name, team, viewer] as const,
    ),
  );

  it.each(cases)(
    "%s on %s: Cancel invite only where allowed; the invite row is always listed",
    async (name, team, viewer) => {
      stubAccessApi(
        routes({
          "GET /api/teams/team-risk/admins": page([]),
          "GET /api/access/pending": pendingRoute(() => [
            adminInvite({ scopeId: team }),
          ]),
        }),
      );
      renderWithProviders(<TeamAdminsSection viewer={viewer} teamId={team} />);
      const row = await screen.findByRole("row", { name: LEAD });
      expect(
        within(row).queryByRole("button", { name: /cancel invite/i }) !== null,
      ).toBe(MAY[name]?.[team === "team-pay" ? "pay" : "risk"]);
    },
  );
});

describe("TeamAdminsSection Cancel invite and re-read (T-TM1, T-TM6)", () => {
  it("asks first; confirming sends the pending delete with the invite's version and the row leaves without a reload", async () => {
    const user = userEvent.setup();
    let cancelled = false;
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() =>
          cancelled ? [] : [adminInvite({ version: 6 })],
        ),
        "DELETE /api/teams/team-pay/admins/lead@example.com": () => {
          cancelled = true;
          return ok({ oid: "lead@example.com" });
        },
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: LEAD });
    await user.click(
      within(row).getByRole("button", { name: /cancel invite/i }),
    );
    const dialog = await screen.findByRole("dialog");
    // D-TL-5 (2026-12-02): the cancel dialog says "team lead", never "admin".
    expect(dialog).toHaveTextContent(/will not become a team lead/i);
    expect(dialog).not.toHaveTextContent(/become an admin/i);
    expect(api.writes()).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel invite" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("row", { name: LEAD })).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/teams/team-pay/admins/lead@example.com",
        body: { version: 6 },
      }),
    ]);
  });

  it("a department admin invite is cancelled at the department's route", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() => [
          adminInvite({
            emailOrUpn: "dean@example.com",
            scopeType: "department",
            scopeId: "dept-eng",
            version: 2,
          }),
        ]),
        "DELETE /api/departments/dept-eng/admins/dean@example.com": () =>
          ok({ oid: "dean@example.com" }),
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await user.selectOptions(
      await screen.findByLabelText("Scope"),
      "Department: Engineering",
    );
    const row = await screen.findByRole("row", { name: /dean@example\.com/ });
    await user.click(
      within(row).getByRole("button", { name: /cancel invite/i }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel invite",
      }),
    );
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({
      path: "/api/departments/dept-eng/admins/dean@example.com",
      body: { version: 2 },
    });
  });

  it("Add department admin (department scope) shows the new invite at once: the invites and the admins are read again", async () => {
    const user = userEvent.setup();
    let added = false;
    const invite = () =>
      adminInvite({
        emailOrUpn: "dana@example.com",
        scopeType: "department",
        scopeId: "dept-eng",
      });
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": pendingRoute(() =>
          added ? [invite()] : [],
        ),
        "POST /api/departments/dept-eng/admins": () => {
          added = true;
          return ok(invite(), 201);
        },
      }),
    );
    renderWithProviders(<TeamAdminsSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    await user.selectOptions(
      screen.getByLabelText("Scope"),
      "Department: Engineering",
    );
    await screen.findByRole("row", { name: /Alice Adams/ });
    const adminsBefore = api.to("GET /api/departments/dept-eng/admins").length;
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "dana@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Add department admin" }),
    );
    const row = await screen.findByRole("row", { name: /dana@example\.com/ });
    expect(row).toHaveTextContent("Invited — not a team lead yet");
    expect(
      api.to("GET /api/departments/dept-eng/admins").length,
    ).toBeGreaterThan(adminsBefore);
  });
});

// ---------------------------------------------------------------------------
// Unit TL1 (Access Control - Team leads from the member list, D-TL-1..D-TL-6,
// T-TL1..T-TL5; Design System - Team leads from the member list). Team edit
// renders <TeamAdminsPanel viewer teamId /> (no email form); Settings -> Access
// renders <TeamAdminsSection viewer teamId /> (the `?team=` fallback has the
// list and the search and, since D-TL-5 as amended 2026-12-02, no email field). Contract the suite fixes:
// - AccessViewer gains `oid` (the caller's id; sources.md) so the caller's own
//   row has no action (D-TL-3).
// - One table of every member and every lead merged by person; a Role Badge
//   "Team lead" or "Member"; "Managed in Entra" beside an SSO lead.
// - Row buttons: "Make team lead", "Make regular member", "Remove as lead".
// - The search is an input labelled "Search people" (D-TL-4).
// - The members come from GET /api/teams/<id>/members.
// ---------------------------------------------------------------------------
const asCaller = (viewer: AccessViewer, oid: string): AccessViewer => ({
  ...viewer,
  oid,
});

const person = (oid: string, displayName: string) => ({
  oid,
  displayName,
  email: `${displayName.split(" ")[0]?.toLowerCase()}@example.com`,
});
const memberRow = (oid: string, displayName: string, version = 2) =>
  memberItem({ ...person(oid, displayName), version, signedIn: true });
const leadRow = (
  oid: string,
  displayName: string,
  over: Partial<{ source: "ui" | "sso"; version: number }> = {},
) => adminScopeItem({ ...person(oid, displayName), ...over });

// Alice: member. Bob: member and ui lead (v1). Dee: member and SSO lead.
// Eli: ui lead, not a member (v3). Cara: member and ui lead - the caller.
function teamState() {
  const state = {
    members: [
      memberRow("oid-alice", "Alice Adams"),
      memberRow("oid-bob", "Bob Brown"),
      memberRow("oid-dee", "Dee Dale"),
      memberRow("oid-cara", "Cara Cole"),
    ],
    admins: [
      leadRow("oid-bob", "Bob Brown"),
      leadRow("oid-dee", "Dee Dale", { source: "sso", version: 4 }),
      leadRow("oid-eli", "Eli Ernst", { version: 3 }),
      leadRow("oid-cara", "Cara Cole", { version: 6 }),
    ],
  };
  return {
    state,
    routes: (extra: Record<string, unknown> = {}) =>
      routes({
        "GET /api/teams/team-pay/members": () => ok(page(state.members)),
        "GET /api/teams/team-pay/admins": () => ok(page(state.admins)),
        "POST /api/teams/team-pay/admins": (call: { body: unknown }) => {
          const oid = (call.body as { oid: string }).oid;
          const m = state.members.find((x) => x.oid === oid);
          state.admins.push(
            leadRow(oid, m?.displayName ?? "Zed Zane", { version: 1 }),
          );
          return ok({}, 201);
        },
        "DELETE /api/teams/team-pay/admins/oid-bob": () => {
          state.admins = state.admins.filter((a) => a.oid !== "oid-bob");
          return ok({ oid: "oid-bob", scopeId: "team-pay" });
        },
        "DELETE /api/teams/team-pay/admins/oid-eli": () => {
          state.admins = state.admins.filter((a) => a.oid !== "oid-eli");
          return ok({ oid: "oid-eli", scopeId: "team-pay" });
        },
        ...extra,
      }),
  };
}
const rowOf = (name: RegExp) => screen.findByRole("row", { name });
const CONFIRM = /^(revoke|make regular member|remove as lead)$/i;
const AS_ADMIN = asCaller(ADMIN, "oid-admin");

describe("Team leads table (T-TL1; D-TL-1, D-TL-3)", () => {
  it("is one table of every member and every lead, merged by person, each with its Role", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    expect(
      within(await rowOf(/Alice Adams/)).getByText("Member"),
    ).toBeVisible();
    expect(
      within(await rowOf(/Bob Brown/)).getByText("Team lead"),
    ).toBeVisible();
    expect(
      within(await rowOf(/Eli Ernst/)).getByText("Team lead"),
    ).toBeVisible();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    // Bob is a member and a lead: one row, not two.
    expect(screen.getAllByRole("row", { name: /Bob Brown/ })).toHaveLength(1);
  });

  it("offers Make team lead on a member, Make regular member on a lead who is a member, Remove as lead on a lead who is not", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const button = (row: HTMLElement, name: RegExp) =>
      within(row).queryByRole("button", { name });
    const alice = await rowOf(/Alice Adams/);
    expect(button(alice, /make team lead/i)).toBeVisible();
    expect(button(alice, /make regular member|remove as lead/i)).toBeNull();
    const bob = await rowOf(/Bob Brown/);
    expect(button(bob, /make regular member/i)).toBeVisible();
    expect(button(bob, /make team lead/i)).toBeNull();
    const eli = await rowOf(/Eli Ernst/);
    expect(button(eli, /remove as lead/i)).toBeVisible();
    expect(button(eli, /make regular member/i)).toBeNull();
  });

  it("an SSO lead reads 'Managed in Entra' and has no action (D-TL-3)", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const dee = await rowOf(/Dee Dale/);
    expect(within(dee).getByText(/managed in entra/i)).toBeVisible();
    expect(within(dee).getByText("Team lead")).toBeVisible();
    expect(within(dee).queryByRole("button")).toBeNull();
  });

  it("the caller's own row has no action, whatever the role (D-TL-3: never on one's own scope)", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel
        viewer={asCaller(TEAM_ADMIN, "oid-cara")}
        teamId="team-pay"
      />,
    );
    const cara = await rowOf(/Cara Cole/);
    expect(within(cara).getByText("Team lead")).toBeVisible();
    expect(within(cara).queryByRole("button")).toBeNull();
    // Other rows keep their action for the same caller.
    expect(
      within(await rowOf(/Alice Adams/)).getByRole("button", {
        name: /make team lead/i,
      }),
    ).toBeVisible();
  });

  it("Settings -> Access with a team: the same merged list (D-TL-5)", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsSection viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const alice = await rowOf(/Alice Adams/);
    expect(within(alice).getByText("Member")).toBeVisible();
    expect(
      within(alice).getByRole("button", { name: /make team lead/i }),
    ).toBeVisible();
  });
});

describe("Make team lead (T-TL2; D-TL-1)", () => {
  it("posts { oid } to the team's admins route, the role changes at once, no pending item, no invitation text", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const alice = await rowOf(/Alice Adams/);
    await user.click(
      within(alice).getByRole("button", { name: /make team lead/i }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("row", { name: /Alice Adams/ })).getByText(
          "Team lead",
        ),
      ).toBeVisible(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/teams/team-pay/admins",
        body: { oid: "oid-alice" },
      }),
    ]);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Alice Adams is now a team lead of Payments",
    );
    expect(document.body).not.toHaveTextContent(/invit/i);
  });

  it("a refusal shows its sentence and the role stays", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      teamState().routes({
        "POST /api/teams/team-pay/admins": () => fail(403, "FORBIDDEN"),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Alice Adams/)).getByRole("button", {
        name: /make team lead/i,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/permission/i);
    expect(
      within(screen.getByRole("row", { name: /Alice Adams/ })).getByText(
        "Member",
      ),
    ).toBeVisible();
  });

  // Design System - Team leads: "works with a keyboard". Every action is a
  // button reached by Tab.
  it("the action is a button reachable by Tab and runs with Enter (keyboard)", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const alice = await rowOf(/Alice Adams/);
    const target = within(alice).getByRole("button", {
      name: /make team lead/i,
    });
    for (let i = 0; i < 40 && document.activeElement !== target; i += 1) {
      await user.tab();
    }
    expect(target).toHaveFocus();
    await user.keyboard("{Enter}");
    await vi.waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]?.body).toEqual({ oid: "oid-alice" });
  });
});

describe("Make regular member and Remove as lead (T-TL3; D-TL-2)", () => {
  it("Make regular member asks first, naming the person; confirming sends DELETE with the version and the role changes", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Bob Brown/)).getByRole("button", {
        name: /make regular member/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Bob Brown");
    expect(api.writes()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("row", { name: /Bob Brown/ })).getByText(
          "Member",
        ),
      ).toBeVisible(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/teams/team-pay/admins/oid-bob",
        body: { version: 1 },
      }),
    ]);
    // D-TL-5 (TL1 review W2): the status line follows every change of role.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Bob Brown is no longer a team lead of Payments",
    );
  });

  it("Remove as lead on a lead who is not a member: the same confirmation, DELETE with the version, the row leaves", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Eli Ernst/)).getByRole("button", {
        name: /remove as lead/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Eli Ernst");
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /Eli Ernst/ }),
      ).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/teams/team-pay/admins/oid-eli",
        body: { version: 3 },
      }),
    ]);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Eli Ernst is no longer a team lead of Payments",
    );
  });

  it("cancelling the confirmation writes nothing", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Bob Brown/)).getByRole("button", {
        name: /make regular member/i,
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(api.writes()).toEqual([]);
  });

  it("a stale version (409) shows the conflict sentence in the dialog and the lists are read again", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      teamState().routes({
        "DELETE /api/teams/team-pay/admins/oid-bob": () =>
          fail(409, "CONFLICT"),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Bob Brown/)).getByRole("button", {
        name: /make regular member/i,
      }),
    );
    const readsBefore = api.to("GET /api/teams/team-pay/admins").length;
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /changed since you loaded it/i,
    );
    await waitFor(() =>
      expect(api.to("GET /api/teams/team-pay/admins").length).toBeGreaterThan(
        readsBefore,
      ),
    );
  });
});

describe("People search (T-TL4; D-TL-4)", () => {
  const DIRECTORY = "GET /api/identities/directory";
  const dirRow = (oid: string, displayName: string) => ({
    ...person(oid, displayName),
    authMethod: "entra" as const,
    memberTeamId: null,
    litellm: { state: "none" as const },
    linkVersion: 0,
  });
  const search = () => screen.queryByLabelText(/search people/i);

  it.each([
    ["internal-admin", ADMIN, true],
    ["internal-org-admin", ORG_ADMIN, true],
    ["a team lead", TEAM_ADMIN, false],
    ["a department admin", DEPT_ADMIN, false],
    ["internal-auditor", AUDITOR, false],
  ] as const)(
    "%s: the search is shown only for the two admin roles; a lead's page makes no directory request",
    async (_name, viewer, shown) => {
      const api = stubAccessApi(
        teamState().routes({ [DIRECTORY]: () => ok(page([])) }),
      );
      renderWithProviders(
        <TeamAdminsPanel
          viewer={asCaller(viewer, "oid-x")}
          teamId="team-pay"
        />,
      );
      await rowOf(/Alice Adams/);
      expect(search() !== null).toBe(shown);
      expect(api.to(DIRECTORY)).toEqual([]);
    },
  );

  it("starts at 2 characters, shows at most 8 results, each with Make team lead; a result outside the team is made a lead by oid", async () => {
    const user = userEvent.setup();
    const t = teamState();
    // The table holds only an SSO lead, so every "Make team lead" is a result.
    t.state.members = [];
    t.state.admins = [leadRow("oid-dee", "Dee Dale", { source: "sso" })];
    const results = Array.from({ length: 10 }, (_v, i) =>
      dirRow(`oid-p${i}`, `Person ${String.fromCharCode(65 + i)}`),
    );
    results[0] = dirRow("oid-zed", "Zed Zane");
    const api = stubAccessApi(
      t.routes({
        [DIRECTORY]: () => ok(page(results)),
        "POST /api/teams/team-pay/admins": () => ok({}, 201),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await rowOf(/Dee Dale/);
    const input = screen.getByLabelText(/search people/i);
    await user.type(input, "z");
    expect(api.to(DIRECTORY)).toEqual([]);
    await user.type(input, "e");
    await screen.findByText(/Zed Zane/);
    for (const call of api.to(DIRECTORY)) {
      expect(
        new URLSearchParams(call.search).get("q")?.length,
      ).toBeGreaterThanOrEqual(2);
    }
    expect(
      screen.getAllByRole("button", { name: /make team lead/i }),
    ).toHaveLength(8);
    const item = screen
      .getAllByRole("listitem")
      .find((li) => li.textContent?.includes("Zed Zane"));
    expect(item).toBeDefined();
    await user.click(
      within(item as HTMLElement).getByRole("button", {
        name: /make team lead/i,
      }),
    );
    await vi.waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({
      method: "POST",
      path: "/api/teams/team-pay/admins",
      body: { oid: "oid-zed" },
    });
  });
});

describe("Invitations on Team edit and in Settings (T-TL5; D-TL-5)", () => {
  it("Team edit has no email field and no Add admin / Add team lead button", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await rowOf(/Alice Adams/);
    expect(screen.queryByLabelText(/email|upn/i)).toBeNull();
    expect(screen.queryByRole("textbox", { name: /email|upn/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /add (admin|team lead)/i }),
    ).not.toBeInTheDocument();
  });

  it("with no pending lead invitation, nothing about invitations renders", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await rowOf(/Alice Adams/);
    expect(document.body).not.toHaveTextContent(/invit/i);
  });

  it("an existing pending lead invitation stays listed with Cancel invite", async () => {
    stubAccessApi(
      teamState().routes({
        "GET /api/access/pending": pendingRoute(() => [adminInvite()]),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const row = await screen.findByRole("row", { name: LEAD });
    expect(
      within(row).getByRole("button", { name: /cancel invite/i }),
    ).toBeVisible();
  });

  // Rewritten 2026-12-02 (TL1 review W1; D-TL-5 as amended): it asserted the
  // email form with a team chosen. A team shows the list and the search and no
  // email field; the field stays only for a department scope (picker case above).
  it("Settings -> Access with a team chosen (?team=) shows the list and the search and no email field (D-TL-5, amended 2026-12-02)", async () => {
    stubAccessApi(teamState().routes());
    renderWithProviders(
      <TeamAdminsSection viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await rowOf(/Alice Adams/);
    expect(screen.getByLabelText("Search people")).toBeVisible();
    expect(screen.queryByLabelText(/email|upn/i)).toBeNull();
    expect(
      screen.queryByText("Invite someone who has no record yet"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /add (admin|team lead)/i }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Unit TL2 (D-TL-7..D-TL-9; T-TL9..T-TL12): one row per person. A pending lead
// invitation for a member's email shows on that member's row, never as a row of
// its own. Alice (alice@example.com) is a member, not a lead; Bob is a member
// and a lead. The invitation is cancelled by the existing pending delete,
// DELETE /api/teams/team-pay/admins/<emailOrUpn> { version }.
// ---------------------------------------------------------------------------
const PENDING_TEXT = "Lead invitation pending";
const OLD_TEXT = /invited — not a team lead yet/i;
const ALICE_CANCEL = "DELETE /api/teams/team-pay/admins/Alice@Example.com";

function invitedState(invites: Record<string, unknown>[]) {
  const t = teamState();
  const live = { invites: [...invites] };
  return {
    ...t,
    live,
    routes: (extra: Record<string, unknown> = {}) =>
      t.routes({
        "GET /api/access/pending": pendingRoute(() => live.invites),
        ...extra,
      }),
  };
}
const aliceInvite = (over: Record<string, unknown> = {}) =>
  adminInvite({ emailOrUpn: "Alice@Example.com", version: 5, ...over });

describe("One row per person (T-TL9; D-TL-7)", () => {
  it.each([
    ["the same case", "alice@example.com"],
    ["another case", "ALICE@Example.COM"],
    ["outer spaces", "  alice@example.com  "],
  ])(
    "a member with a pending lead invitation (%s) is one row reading 'Lead invitation pending', with no invitation row",
    async (_label, emailOrUpn) => {
      stubAccessApi(invitedState([aliceInvite({ emailOrUpn })]).routes());
      renderWithProviders(
        <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
      );
      const alice = await rowOf(/Alice Adams/);
      expect(within(alice).getByText("Member")).toBeVisible();
      expect(within(alice).getByText(PENDING_TEXT)).toBeVisible();
      expect(screen.getAllByRole("row", { name: /alice/i })).toHaveLength(1);
      expect(screen.queryByText(OLD_TEXT)).toBeNull();
      expect(
        screen.queryByRole("button", { name: /cancel invite alice/i }),
      ).toBeNull();
    },
  );
});

describe("Make team lead on a row with an invitation (T-TL10; D-TL-8)", () => {
  it("posts { oid }, then deletes the matching invitation with its version; the row reads Team lead with no invitation text", async () => {
    const user = userEvent.setup();
    const t = invitedState([aliceInvite()]);
    const api = stubAccessApi(
      t.routes({
        [ALICE_CANCEL]: () => {
          t.live.invites = [];
          return ok({ oid: "Alice@Example.com" });
        },
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const alice = await rowOf(/Alice Adams/);
    await user.click(
      within(alice).getByRole("button", { name: /make team lead/i }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("row", { name: /Alice Adams/ })).getByText(
          "Team lead",
        ),
      ).toBeVisible(),
    );
    await waitFor(() =>
      expect(api.writes()).toEqual([
        expect.objectContaining({
          method: "POST",
          path: "/api/teams/team-pay/admins",
          body: { oid: "oid-alice" },
        }),
        expect.objectContaining({
          method: "DELETE",
          path: "/api/teams/team-pay/admins/Alice@Example.com",
          body: { version: 5 },
        }),
      ]),
    );
    await waitFor(() => expect(screen.queryByText(PENDING_TEXT)).toBeNull());
    expect(screen.queryByText(OLD_TEXT)).toBeNull();
  });

  it("a failed cancel shows its message and the role still reads Team lead (the grant stands)", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      invitedState([aliceInvite()]).routes({
        [ALICE_CANCEL]: () => fail(403, "FORBIDDEN"),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    await user.click(
      within(await rowOf(/Alice Adams/)).getByRole("button", {
        name: /make team lead/i,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/permission/i);
    expect(
      within(screen.getByRole("row", { name: /Alice Adams/ })).getByText(
        "Team lead",
      ),
    ).toBeVisible();
    expect(api.writes().map((w) => w.method)).toEqual(["POST", "DELETE"]);
  });
});

describe("Cancel invitation on a member's row (T-TL11; D-TL-8)", () => {
  it("deletes only the invitation, with its version; the person stays a member", async () => {
    const user = userEvent.setup();
    const t = invitedState([aliceInvite()]);
    const api = stubAccessApi(
      t.routes({
        [ALICE_CANCEL]: () => {
          t.live.invites = [];
          return ok({ oid: "Alice@Example.com" });
        },
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const alice = await rowOf(/Alice Adams/);
    await user.click(
      within(alice).getByRole("button", { name: /cancel invitation/i }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(api.writes()).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: /^cancel invit/i }),
    );
    await waitFor(() => expect(screen.queryByText(PENDING_TEXT)).toBeNull());
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/teams/team-pay/admins/Alice@Example.com",
        body: { version: 5 },
      }),
    ]);
    const after = screen.getByRole("row", { name: /Alice Adams/ });
    expect(within(after).getByText("Member")).toBeVisible();
  });
});

describe("Other invitation matches (T-TL12; D-TL-9)", () => {
  it("an invitation matching an existing lead is not shown, and is cancelled with that row's next change (Make regular member)", async () => {
    const user = userEvent.setup();
    const t = invitedState([
      adminInvite({ emailOrUpn: "bob@example.com", version: 8 }),
    ]);
    const api = stubAccessApi(
      t.routes({
        "DELETE /api/teams/team-pay/admins/bob@example.com": () => {
          t.live.invites = [];
          return ok({ oid: "bob@example.com" });
        },
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const bob = await rowOf(/Bob Brown/);
    expect(within(bob).getByText("Team lead")).toBeVisible();
    expect(screen.queryByText(PENDING_TEXT)).toBeNull();
    expect(screen.queryByText(OLD_TEXT)).toBeNull();
    expect(screen.getAllByRole("row", { name: /bob/i })).toHaveLength(1);
    await user.click(
      within(bob).getByRole("button", { name: /make regular member/i }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: CONFIRM }));
    await waitFor(() =>
      expect(api.writes()).toEqual([
        expect.objectContaining({
          method: "DELETE",
          path: "/api/teams/team-pay/admins/oid-bob",
          body: { version: 1 },
        }),
        expect.objectContaining({
          method: "DELETE",
          path: "/api/teams/team-pay/admins/bob@example.com",
          body: { version: 8 },
        }),
      ]),
    );
  });

  it("an invitation matching nobody keeps its own row with Cancel invite, beside a matched one", async () => {
    stubAccessApi(
      invitedState([]).routes({
        "GET /api/access/pending": pendingRoute(() => [
          aliceInvite(),
          adminInvite(),
        ]),
      }),
    );
    renderWithProviders(
      <TeamAdminsPanel viewer={AS_ADMIN} teamId="team-pay" />,
    );
    const own = await screen.findByRole("row", { name: LEAD });
    expect(
      within(own).getByRole("button", { name: /cancel invite/i }),
    ).toBeVisible();
    expect(within(own).getByText(OLD_TEXT)).toBeVisible();
    expect(
      within(await rowOf(/Alice Adams/)).getByText(PENDING_TEXT),
    ).toBeVisible();
  });
});
