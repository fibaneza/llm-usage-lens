import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQueryState, parseAsString } from "nuqs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BOB,
  ORG_ROUTES,
  ORG_UNITS,
  UNUSED_TEAM,
  fail,
  memberItem,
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
import { expectFieldHelp } from "@/test/support/team-field-help";

import { MembersSection } from "./MembersSection";

// T-TM6: a write re-reads the lists and refreshes the page's server data.
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

// Source: docs/specs/2026-11-10-access-control.md - "Membership, admin scopes
// and lifecycle" (member: at most one team; Joiner: a work email becomes a
// pending item bound at first sign-in; Mover: atomic move, needs authority
// over both teams), "Permission matrix" (a team-scope admin may add and remove
// but not move), "Identity, SSO mapping and defaults" (SSO-sourced rows are
// read-only: "Managed in Entra"), "API routes (additions)" (/api/teams/[id]/
// members GET POST, .../[oid] DELETE {version}, /api/affiliations/[oid]/move).
// Design System - Settings Page. Rule 60.24: fetch stubbed.
//
// Module under test: `components/settings/access/MembersSection.tsx`
//   <MembersSection viewer={AccessViewer} />   (client component)
// - A native <select> labelled "Team" (options: team names from GET
//   /api/access/org-units - F10, the registry, not usage), first team
//   preselected.
// - Names come from the row itself (displayName + email, null when unknown -
//   F11), falling back to the oid; a scoped admin cannot read /api/identities.
// - Rows are table rows; icon buttons are labelled "Remove <name>" and
//   "Move <name>".
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

const MEMBERS_URL = "GET /api/teams/team-pay/members";

function routes(extra: Record<string, unknown> = {}) {
  return {
    ...ORG_ROUTES,
    [MEMBERS_URL]: page([
      memberItem(),
      memberItem({ oid: "oid-bob", source: "sso", version: 5 }),
    ]),
    "GET /api/teams/team-risk/members": page([]),
    "GET /api/access/pending": page([]),
    "GET /api/access/stale": page([]),
    ...extra,
  };
}

describe("MembersSection", () => {
  // D37: the picker lists the account registry
  // scoped to the caller, so a team with no recent usage is selectable.
  it("takes its teams from /api/access/org-units, including a team with no usage, and never from /api/teams", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "GET /api/access/org-units": {
          ...ORG_UNITS,
          teams: [...ORG_UNITS.teams, UNUSED_TEAM],
        },
        "GET /api/teams/team-new/members": page([]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    const select = screen.getByLabelText("Team");
    expect(
      within(select).getByRole("option", { name: "Treasury" }),
    ).toBeInTheDocument();
    await user.selectOptions(select, "Treasury");
    expect(await screen.findByText(/no members/i)).toBeInTheDocument();
    expect(api.to("GET /api/teams")).toEqual([]);
  });

  // D37: a scoped admin cannot read the people
  // directory, so the row's own displayName and email are shown.
  it("shows the name with the email from the row when /api/identities is refused, and the oid when the row has no name", async () => {
    stubAccessApi(
      routes({
        "GET /api/identities": () => fail(403, "FORBIDDEN"),
        [MEMBERS_URL]: page([
          memberItem(),
          memberItem({ oid: "oid-ghost", version: 1 }),
        ]),
      }),
    );
    renderWithProviders(<MembersSection viewer={TEAM_ADMIN} />);
    const alice = await screen.findByRole("row", { name: /Alice Adams/ });
    expect(within(alice).getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /oid-ghost/ })).toBeInTheDocument();
  });

  it("lists the first team's members by name, with the source of each", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    const alice = await screen.findByRole("row", { name: /Alice Adams/ });
    expect(within(alice).getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByLabelText("Team")).toHaveDisplayValue("Payments");
    expect(screen.getByRole("row", { name: /Bob Brown/ })).toBeInTheDocument();
  });

  it("marks an SSO-sourced member 'Managed in Entra' and offers no Remove or Move for it", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    const bob = await screen.findByRole("row", { name: /Bob Brown/ });
    expect(within(bob).getByText(/managed in entra/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove Bob Brown" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Move Bob Brown" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove Alice Adams" }),
    ).toBeInTheDocument();
  });

  it("shows an empty state for a team with no members and loads another team on change", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    await user.selectOptions(screen.getByLabelText("Team"), "Risk");
    expect(await screen.findByText(/no members/i)).toBeInTheDocument();
    expect(api.to("GET /api/teams/team-risk/members")).toHaveLength(1);
  });

  it("shows a 'no teams' state when there is no team to manage", async () => {
    stubAccessApi(
      routes({
        "GET /api/access/org-units": { ...ORG_UNITS, teams: [] },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    expect(await screen.findByText(/no teams/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add member" }),
    ).not.toBeInTheDocument();
  });

  it("adds a pending member by work email and says they are bound at first sign-in", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "POST /api/teams/team-pay/members": () =>
          ok(
            {
              kind: "affiliation",
              emailOrUpn: "dana@example.com",
              teamId: "team-pay",
              createdBy: "oid-admin",
              createdAt: "2026-11-15T00:00:00.000Z",
              version: 1,
            },
            201,
          ),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "dana@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Add member" }));
    expect(
      await screen.findByText(/dana@example\.com.*(pending|first sign-in)/is),
    ).toBeInTheDocument();
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/teams/team-pay/members",
        body: { emailOrUpn: "dana@example.com" },
      }),
    ]);
    expect(api.to(MEMBERS_URL).length).toBeGreaterThan(1);
  });

  it("submits the add form with Enter (keyboard reachable)", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "POST /api/teams/team-pay/members": () =>
          ok(
            {
              kind: "affiliation",
              emailOrUpn: "dana@example.com",
              teamId: "team-pay",
              createdBy: "x",
              createdAt: "2026-11-15T00:00:00.000Z",
              version: 1,
            },
            201,
          ),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "dana@example.com{Enter}",
    );
    await screen.findByText(/dana@example\.com/);
    expect(api.writes()).toHaveLength(1);
  });

  it("rejects an invalid email inline without sending a request", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    const field = screen.getByLabelText("Work email or UPN");
    await user.type(field, "not-an-email");
    await user.click(screen.getByRole("button", { name: "Add member" }));
    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(api.writes()).toEqual([]);
  });

  it("shows the server sentence of a 409 ALREADY_AFFILIATED (error registry, TD1)", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      routes({
        "POST /api/teams/team-pay/members": () =>
          fail(
            409,
            "ALREADY_AFFILIATED",
            "Dana is already a member of Payments. Use Move instead.",
          ),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "dana@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Add member" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Dana is already a member of Payments. Use Move instead.",
    );
    expect(alert).not.toHaveTextContent("ALREADY_AFFILIATED");
  });

  it("removes a member only after confirming, sending the item's version", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "DELETE /api/teams/team-pay/members/oid-alice": () =>
          ok({ oid: "oid-alice", teamId: "team-pay" }),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Alice Adams" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Alice Adams");
    expect(api.writes()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await vi.waitFor(() =>
      expect(api.writes()).toEqual([
        expect.objectContaining({
          method: "DELETE",
          path: "/api/teams/team-pay/members/oid-alice",
          body: { version: 2 },
        }),
      ]),
    );
  });

  it("Cancel on the remove dialog sends nothing", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Alice Adams" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it("shows the reload message on a stale-version conflict while removing", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      routes({
        "DELETE /api/teams/team-pay/members/oid-alice": () =>
          fail(409, "CONFLICT"),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Alice Adams" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/reload/i);
  });

  it("moves a member to another team with the version and the source team", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "POST /api/affiliations/oid-alice/move": () =>
          ok(memberItem({ teamId: "team-risk", version: 3 })),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await user.click(
      await screen.findByRole("button", { name: "Move Alice Adams" }),
    );
    const dialog = await screen.findByRole("dialog");
    const destination = within(dialog).getByLabelText("Destination team");
    expect(
      within(destination).queryByRole("option", { name: "Payments" }),
    ).not.toBeInTheDocument();
    await user.selectOptions(destination, "Risk");
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await vi.waitFor(() =>
      expect(api.writes()).toEqual([
        expect.objectContaining({
          method: "POST",
          path: "/api/affiliations/oid-alice/move",
          body: { fromTeamId: "team-pay", toTeamId: "team-risk", version: 2 },
        }),
      ]),
    );
  });

  it("a team-scope admin can add and remove but is not offered Move", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={TEAM_ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    expect(
      screen.getByRole("button", { name: "Remove Alice Adams" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add member" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Move Alice Adams" }),
    ).not.toBeInTheDocument();
  });

  it("falls back to the oid when the identity is unknown", async () => {
    stubAccessApi(
      routes({
        "GET /api/identities": page([BOB]),
        [MEMBERS_URL]: page([memberItem({ oid: "oid-ghost" })]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    expect(
      await screen.findByRole("row", { name: /oid-ghost/ }),
    ).toBeInTheDocument();
  });
});

// Unit C1 item 7: on the Team page the access sections follow the page's team
// picker, whose state is `?team=` (Design System - Management pages, Team page
// views and links: the page is one team's view; the picker is the one chooser).
describe("MembersSection follows the page's selected team (?team=)", () => {
  it("opens on the team in ?team=, not the first registry team", async () => {
    const api = stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />, {
      searchParams: { team: "team-risk" },
    });
    expect(await screen.findByLabelText("Team")).toHaveDisplayValue("Risk");
    expect(api.to("GET /api/teams/team-risk/members").length).toBeGreaterThan(
      0,
    );
    expect(api.to(MEMBERS_URL)).toEqual([]);
  });

  it("switches team when the page's picker changes ?team= after mount", async () => {
    stubAccessApi(routes());
    let setTeam: (team: string) => unknown = () => undefined;
    function PagePicker() {
      const [, set] = useQueryState("team", parseAsString);
      setTeam = set;
      return null;
    }
    renderWithProviders(
      <>
        <PagePicker />
        <MembersSection viewer={ADMIN} />
      </>,
    );
    await screen.findByRole("row", { name: /Alice Adams/ });
    await act(async () => {
      await setTeam("team-risk");
    });
    expect(await screen.findByLabelText("Team")).toHaveDisplayValue("Risk");
  });

  it("ignores a ?team= that is not in its list and keeps the first team", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />, {
      searchParams: { team: "team-nope" },
    });
    expect(await screen.findByLabelText("Team")).toHaveDisplayValue("Payments");
  });
});

// Unit TM1, D-TM2 (Design
// System - Management pages, Team, "List, then the team"): with the optional
// `teamId` prop the section uses that team, renders no team chooser and
// ignores ?team=. Without it, the cases above (the chooser and the ?team=
// fallback) stay as they are. Prop contract: `<MembersSection viewer teamId />`.
describe("MembersSection with a teamId prop (TM1 D-TM2)", () => {
  it("uses the route's team and renders no team chooser", async () => {
    const api = stubAccessApi(
      routes({
        "GET /api/teams/team-risk/members": page([
          memberItem({ oid: "oid-bob", teamId: "team-risk" }),
        ]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-risk" />);
    await screen.findByRole("row", { name: /Bob Brown/ });
    expect(screen.queryByLabelText("Team")).not.toBeInTheDocument();
    expect(api.to(MEMBERS_URL)).toEqual([]);
  });

  // D-TM2: ?team= is only the fallback for callers without the prop.
  it("ignores ?team= when the prop is given", async () => {
    const api = stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />, {
      searchParams: { team: "team-risk" },
    });
    await screen.findByRole("row", { name: /Alice Adams/ });
    expect(api.to("GET /api/teams/team-risk/members")).toEqual([]);
  });

  // D-TM2: the add-member write targets the route's team.
  it("adds a member on the route's team", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(
      routes({
        "GET /api/teams/team-risk/members": page([]),
        "POST /api/teams/team-risk/members": () => ok({}, 201),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-risk" />);
    await screen.findByText(/no members/i);
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "new.hire@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Add member" }));
    expect(
      await screen.findByText(/new\.hire@example\.com is pending/),
    ).toBeVisible();
    expect(api.writes()[0]).toMatchObject({
      method: "POST",
      path: "/api/teams/team-risk/members",
      body: { emailOrUpn: "new.hire@example.com" },
    });
  });
});

// Design System - Team page, round 3 (unit TP1), FieldHelp table, T-TP6: the
// add-member field carries its help. Guard: MembersSection.tsx (FormField
// "Work email or UPN") renders <FieldHelp field="Work email or UPN (new member)">.
describe("MembersSection FieldHelp (T-TP6)", () => {
  it("the add-member field has the help 'Work email or UPN (new member)' with the spec text, and keeps its label", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    expect(screen.getByLabelText("Work email or UPN")).toBeInTheDocument();
    await expectFieldHelp("Work email or UPN (new member)");
  });

  // Design System - FieldHelp (`aria-label="About <field>"`), T-TM7: the help
  // trigger's name must not contain the submit button's name, or assistive tech
  // (and name-matching tools) hear two "Add member" buttons in the form.
  it("only the submit button's accessible name contains 'Add member'", async () => {
    stubAccessApi(routes());
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    const named = screen.getAllByRole("button", { name: /add member/i });
    expect(named).toHaveLength(1);
    expect(named[0]).toHaveAttribute("type", "submit");
  });
});

// Unit TM2, T-TM1 (Access Control - "Invites in the member list"; Design
// System - "Team page, round 4", One member list): the member list is also the
// team's pending member invites, read from GET /api/access/pending?teamId=
// (member invitations only, filtered on the server) and GET /api/access/stale
// (the stale mark). An invite row: the email, the badge "Invited — not a
// member yet", the invite date (UTC), "Stale" from the stale read, Approve for
// a caller of the accept-invite matrix row and Cancel invite (the existing
// pending delete, DELETE /api/teams/<id>/members/<email> { version }).
const invite = (over: Record<string, unknown> = {}) => ({
  kind: "affiliation",
  emailOrUpn: "new.hire@example.com",
  teamId: "team-pay",
  createdBy: "oid-admin",
  // 15:00 UTC is already the next day in Sydney (Rule 20.15, T-P5T4).
  createdAt: "2026-11-10T15:00:00.000Z",
  version: 1,
  ...over,
});
const adminInvite = (over: Record<string, unknown> = {}) =>
  invite({
    kind: "adminScope",
    emailOrUpn: "lead@example.com",
    teamId: undefined,
    scopeType: "team",
    scopeId: "team-pay",
    ...over,
  });
const staleInvite = {
  reason: "pending",
  kind: "affiliation",
  subject: "old.hire@example.com",
  teamId: "team-pay",
  since: "2026-09-01T09:00:00.000Z",
};

// Like the real route: with ?teamId= only that team's member invitations.
function pendingRoute(items: () => unknown[]) {
  return (call: { search: string }) => {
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
}
const inviteRoutes = (items: unknown[], extra: Record<string, unknown> = {}) =>
  routes({
    "GET /api/access/pending": pendingRoute(() => items),
    ...extra,
  });
const inviteRow = (email: RegExp) => screen.getByRole("row", { name: email });
const NEW_HIRE = /new\.hire@example\.com/;

describe("MembersSection invites in the member list (T-TM1)", () => {
  it("lists the members and the team's invites in one table, an invite marked 'Invited — not a member yet' with its Sydney date", async () => {
    stubAccessApi(
      inviteRoutes([
        invite(),
        invite({ emailOrUpn: "risk.hire@example.com", teamId: "team-risk" }),
        adminInvite(),
      ]),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    expect(row).toHaveTextContent("Invited — not a member yet");
    expect(row).toHaveTextContent("11 Nov 2026 AEDT");
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getByRole("row", { name: /Alice Adams/ })).toBeVisible();
    expect(
      within(screen.getByRole("row", { name: /Alice Adams/ })).queryByText(
        /Invited/,
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("row", { name: /risk\.hire@/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("row", { name: /lead@example\.com/ }),
    ).not.toBeInTheDocument();
  });

  it("reads the team's invites with ?teamId= and the stale list, not the whole organisation", async () => {
    const api = stubAccessApi(inviteRoutes([invite()]));
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    await screen.findByRole("row", { name: NEW_HIRE });
    expect(api.to("GET /api/access/pending").length).toBeGreaterThan(0);
    for (const call of api.to("GET /api/access/pending")) {
      expect(new URLSearchParams(call.search).get("teamId")).toBe("team-pay");
    }
    expect(api.to("GET /api/access/stale").length).toBeGreaterThan(0);
  });

  it("follows the chooser: another team's invites show after the pick", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      inviteRoutes([
        invite(),
        invite({ emailOrUpn: "risk.hire@example.com", teamId: "team-risk" }),
      ]),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} />);
    await screen.findByRole("row", { name: NEW_HIRE });
    await user.selectOptions(screen.getByLabelText("Team"), "Risk");
    expect(
      await screen.findByRole("row", { name: /risk\.hire@/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("row", { name: NEW_HIRE }),
    ).not.toBeInTheDocument();
  });

  it("marks an invite older than 30 days 'Stale' (from the stale read) and only that one", async () => {
    stubAccessApi(
      inviteRoutes([invite(), invite({ emailOrUpn: "old.hire@example.com" })], {
        "GET /api/access/stale": page([staleInvite]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const old = await screen.findByRole("row", { name: /old\.hire@/ });
    expect(old).toHaveTextContent("Stale");
    expect(inviteRow(NEW_HIRE)).not.toHaveTextContent("Stale");
  });

  it("a team with invites and no members shows the invites, not the empty state", async () => {
    stubAccessApi(
      inviteRoutes([invite({ teamId: "team-risk" })], {
        "GET /api/teams/team-risk/members": page([]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-risk" />);
    expect(await screen.findByRole("row", { name: NEW_HIRE })).toBeVisible();
    expect(screen.queryByText(/no members/i)).not.toBeInTheDocument();
  });

  it("a team with neither members nor invites keeps the empty state", async () => {
    stubAccessApi(inviteRoutes([]));
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-risk" />);
    expect(await screen.findByText(/no members/i)).toBeVisible();
  });

  it("follows the cursor of the invites read: invites on a later page are listed", async () => {
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": (call: { search: string }) =>
          call.search.includes("cursor=next-1")
            ? ok(page([invite({ emailOrUpn: "second.page@example.com" })]))
            : ok(page([invite()], "next-1")),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    expect(
      await screen.findByRole("row", { name: /second\.page@/ }),
    ).toBeVisible();
    expect(screen.getByRole("row", { name: NEW_HIRE })).toBeVisible();
    expect(api.to("GET /api/access/pending")).toHaveLength(2);
  });

  it("a failing invites read leaves the members listed", async () => {
    stubAccessApi(
      routes({ "GET /api/access/pending": () => fail(500, "INTERNAL") }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    expect(
      await screen.findByRole("row", { name: /Alice Adams/ }),
    ).toBeVisible();
  });

  it("a stale read that fails still lists the invites, unmarked", async () => {
    stubAccessApi(
      inviteRoutes([invite()], {
        "GET /api/access/stale": () => fail(500, "INTERNAL"),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    expect(await screen.findByRole("row", { name: NEW_HIRE })).toBeVisible();
  });
});

// Permission matrix, "Accept a pending invite" row (INV1) and the member
// removal row: admin and org-admin any team, a lead for a team in scope, a
// department admin for the teams of its department; the auditor and a viewer
// never. The matrix is complete (Rule 60.24a). The routes decide again.
describe("MembersSection invite actions by role (T-TM1, permission matrix)", () => {
  const ROLES = [
    ["internal-admin", ADMIN],
    ["internal-org-admin", ORG_ADMIN],
    ["a team lead of team-pay", TEAM_ADMIN],
    ["a department admin of dept-eng", DEPT_ADMIN],
    ["internal-auditor", AUDITOR],
    ["a viewer without a scope", PLAIN_VIEWER],
  ] as const;
  const MAY: Record<string, { pay: boolean; risk: boolean }> = {
    "internal-admin": { pay: true, risk: true },
    "internal-org-admin": { pay: true, risk: true },
    "a team lead of team-pay": { pay: true, risk: false },
    "a department admin of dept-eng": { pay: true, risk: false },
    "internal-auditor": { pay: false, risk: false },
    "a viewer without a scope": { pay: false, risk: false },
  };
  const cases = ROLES.flatMap(([name, viewer]) =>
    (["team-pay", "team-risk"] as const).map(
      (team) => [name, team, viewer] as const,
    ),
  );

  it.each(cases)(
    "%s on %s: Approve and Cancel invite only where allowed; the invite row is always listed",
    async (name, team, viewer) => {
      stubAccessApi(
        inviteRoutes([invite({ teamId: team })], {
          "GET /api/teams/team-risk/members": page([]),
        }),
      );
      renderWithProviders(<MembersSection viewer={viewer} teamId={team} />);
      const row = await screen.findByRole("row", { name: NEW_HIRE });
      const may = MAY[name]?.[team === "team-pay" ? "pay" : "risk"];
      expect(
        within(row).queryByRole("button", { name: /^approve/i }) !== null,
      ).toBe(may);
      expect(
        within(row).queryByRole("button", { name: /cancel invite/i }) !== null,
      ).toBe(may);
    },
  );

  // Access Control - D-TM2e ("The auditor keeps its read of invites"), D-R4-4,
  // T-TM1: the auditor sees members and invite rows, read-only.
  it("internal-auditor sees the members and the invite rows (badge, Sydney date, Stale) and no action control (D-TM2e, D-R4-4, T-TM1)", async () => {
    stubAccessApi(
      inviteRoutes([invite(), invite({ emailOrUpn: "old.hire@example.com" })], {
        "GET /api/access/stale": page([staleInvite]),
      }),
    );
    renderWithProviders(<MembersSection viewer={AUDITOR} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    expect(row).toHaveTextContent("Invited — not a member yet");
    expect(row).toHaveTextContent("11 Nov 2026 AEDT");
    expect(screen.getByRole("row", { name: /old\.hire@/ })).toHaveTextContent(
      "Stale",
    );
    expect(screen.getByRole("row", { name: /Alice Adams/ })).toBeVisible();
    for (const name of [
      /approve/i,
      /cancel invite/i,
      /^move /i,
      /^remove /i,
      /add member/i,
    ]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText("Work email or UPN")).toBeNull();
  });

  it("labels the action 'Approve', never 'Approve and add' or 'Accept invite' (T-TM3 label)", async () => {
    stubAccessApi(inviteRoutes([invite()]));
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    expect(
      within(row).getByRole("button", { name: /^approve/i }),
    ).toHaveTextContent(/^Approve$/);
    expect(screen.queryByText(/approve and add/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/accept invite/i)).not.toBeInTheDocument();
  });

  it("sends nothing on render: no write until a button is confirmed", async () => {
    const api = stubAccessApi(inviteRoutes([invite()]));
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    await screen.findByRole("row", { name: NEW_HIRE });
    expect(api.writes()).toEqual([]);
  });
});

// T-TM3 + T-TM6: Approve opens the confirmation for the invite's key and the
// section's team (candidates read), the accept posts { oid }, and the member
// list and the invite list re-read at once: the invite becomes a member row.
describe("MembersSection Approve (T-TM3, T-TM6)", () => {
  const CAND =
    "GET /api/teams/team-pay/members/pending/new.hire@example.com/candidates";
  const ACCEPT =
    "POST /api/teams/team-pay/members/pending/new.hire@example.com/accept";
  const jane = {
    oid: "oid-jane",
    displayName: "Jane Doe",
    upn: "new.hire@example.com",
    email: "new.hire@example.com",
    exact: true,
    signal: "upn",
  };

  it("Approve opens the confirmation for the invite's team and key; Approve there posts { oid }; the row becomes a member without a reload and the page refreshes", async () => {
    const user = userEvent.setup();
    let accepted = false;
    const api = stubAccessApi(
      routes({
        [MEMBERS_URL]: () =>
          ok(
            page([
              memberItem(),
              ...(accepted
                ? [
                    memberItem({
                      oid: "oid-jane",
                      displayName: "Jane Doe",
                      email: "new.hire@example.com",
                    }),
                  ]
                : []),
            ]),
          ),
        "GET /api/access/pending": () => ok(page(accepted ? [] : [invite()])),
        [CAND]: { items: [jane] },
        [ACCEPT]: () => {
          accepted = true;
          return ok({ oid: "oid-jane", teamId: "team-pay" });
        },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    await user.click(within(row).getByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/They join Payments now/);
    expect(api.writes()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    const member = await screen.findByRole("row", { name: /Jane Doe/ });
    expect(member).not.toHaveTextContent(/Invited/);
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /^new\.hire@/ }),
      ).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({ method: "POST", body: { oid: "oid-jane" } }),
    ]);
    expect(refresh).toHaveBeenCalled();
  });
});

describe("MembersSection Cancel invite (T-TM1, T-TM6)", () => {
  const DELETE_INVITE =
    "DELETE /api/teams/team-pay/members/new.hire@example.com";

  it("asks first; confirming sends the pending delete with the invite's version, the row leaves without a reload", async () => {
    const user = userEvent.setup();
    let cancelled = false;
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": () =>
          ok(page(cancelled ? [] : [invite({ version: 4 })])),
        [DELETE_INVITE]: () => {
          cancelled = true;
          return ok({ oid: "new.hire@example.com", teamId: "team-pay" });
        },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    await user.click(
      within(row).getByRole("button", { name: /cancel invite/i }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(api.writes()).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel invite" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: NEW_HIRE }),
      ).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/teams/team-pay/members/new.hire@example.com",
        body: { version: 4 },
      }),
    ]);
    expect(api.to("GET /api/access/pending").length).toBeGreaterThan(1);
  });

  it("dismissing the confirmation sends nothing and keeps the row", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi(inviteRoutes([invite()]));
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    await user.click(
      within(row).getByRole("button", { name: /cancel invite/i }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
    expect(screen.getByRole("row", { name: NEW_HIRE })).toBeVisible();
  });
});

// T-TM6 / T-TM4 (Access Control - "Invites in the member list"): Add member
// shows the new invite in the list without a reload, and a second add for the
// same email says so ("already has a pending invite", not "belongs to a team").
describe("MembersSection after Add member (T-TM6, T-TM4)", () => {
  it("the new invite appears in the list at once: the invites and the members are read again", async () => {
    const user = userEvent.setup();
    let added = false;
    const api = stubAccessApi(
      routes({
        "GET /api/access/pending": () =>
          ok(page(added ? [invite({ emailOrUpn: "dana@example.com" })] : [])),
        "POST /api/teams/team-pay/members": () => {
          added = true;
          return ok(invite({ emailOrUpn: "dana@example.com" }), 201);
        },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    await screen.findByRole("row", { name: /Alice Adams/ });
    const membersBefore = api.to(MEMBERS_URL).length;
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "dana@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Add member" }));
    const row = await screen.findByRole("row", { name: /dana@example\.com/ });
    expect(row).toHaveTextContent("Invited — not a member yet");
    expect(api.to(MEMBERS_URL).length).toBeGreaterThan(membersBefore);
  });

  it("a 409 ALREADY_INVITED shows the server sentence about the pending invite (error registry, TD1)", async () => {
    const user = userEvent.setup();
    stubAccessApi(
      inviteRoutes([invite()], {
        "POST /api/teams/team-pay/members": () =>
          fail(
            409,
            "ALREADY_INVITED",
            "new.hire@example.com already has a pending invite to Payments.",
          ),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    await screen.findByRole("row", { name: NEW_HIRE });
    await user.type(
      screen.getByLabelText("Work email or UPN"),
      "new.hire@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Add member" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "new.hire@example.com already has a pending invite to Payments.",
    );
    expect(alert).not.toHaveTextContent(/move/i);
    expect(alert).not.toHaveTextContent("ALREADY_INVITED");
  });
});

// T-TM6: every other write of the list re-reads it too; the page's server
// data (the Summary's member count) changes with a removal.
describe("MembersSection re-reads after Remove (T-TM6)", () => {
  it("removing a member drops the row without a reload and refreshes the page", async () => {
    const user = userEvent.setup();
    let removed = false;
    const api = stubAccessApi(
      routes({
        [MEMBERS_URL]: () =>
          ok(
            page(
              removed
                ? []
                : [memberItem(), memberItem({ oid: "oid-bob", source: "ui" })],
            ),
          ),
        "DELETE /api/teams/team-pay/members/oid-alice": () => {
          removed = true;
          return ok({ oid: "oid-alice", teamId: "team-pay" });
        },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Alice Adams" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove",
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /Alice Adams/ }),
      ).not.toBeInTheDocument(),
    );
    expect(api.to(MEMBERS_URL).length).toBeGreaterThan(1);
    expect(refresh).toHaveBeenCalled();
  });
});

// Unit AP1 (Access Control - Approve without a sign-in, D-AP-7, T-AP8;
// Design System - Team page, round 4, "Approve without a sign-in", T-AP10).
// Contract for the team members read: a member row may carry
// `signedIn: boolean` (false = the identity never signed in; never the time); the row
// then shows the text "Not signed in yet" (text, never colour alone).
describe("MembersSection approve without a sign-in (T-AP8, T-AP10)", () => {
  const CAND =
    "GET /api/teams/team-pay/members/pending/new.hire@example.com/candidates";
  const ACCEPT =
    "POST /api/teams/team-pay/members/pending/new.hire@example.com/accept";

  it("a member whose identity never signed in shows 'Not signed in yet'; a member who did, and an SSO member, do not (T-AP8)", async () => {
    stubAccessApi(
      routes({
        [MEMBERS_URL]: page([
          memberItem({
            oid: "local:pat",
            displayName: "Pat Quinn",
            email: "pat@example.com",
            signedIn: false,
          }),
          memberItem({ signedIn: true }),
        ]),
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const pat = await screen.findByRole("row", { name: /Pat Quinn/ });
    expect(pat).toHaveTextContent("Not signed in yet");
    expect(
      screen.getByRole("row", { name: /Alice Adams/ }),
    ).not.toHaveTextContent("Not signed in yet");
  });

  it("with nobody signed in, Approve explains, takes an optional Name, posts { withoutSignIn: true, displayName } and the row becomes a member 'Not signed in yet' without a reload (T-AP8, T-AP10)", async () => {
    const user = userEvent.setup();
    let accepted = false;
    const api = stubAccessApi(
      routes({
        [MEMBERS_URL]: () =>
          ok(
            page([
              memberItem(),
              ...(accepted
                ? [
                    memberItem({
                      oid: "local:new-hire",
                      displayName: "New Hire",
                      email: "new.hire@example.com",
                      signedIn: false,
                    }),
                  ]
                : []),
            ]),
          ),
        "GET /api/access/pending": () => ok(page(accepted ? [] : [invite()])),
        [CAND]: { items: [] },
        [ACCEPT]: () => {
          accepted = true;
          return ok({ oid: "local:new-hire", teamId: "team-pay" });
        },
      }),
    );
    renderWithProviders(<MembersSection viewer={ADMIN} teamId="team-pay" />);
    const row = await screen.findByRole("row", { name: NEW_HIRE });
    await user.click(within(row).getByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(
      /has not signed in yet\. Approve to add them/,
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /^name/i }),
      "New Hire",
    );
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    const member = await screen.findByRole("row", { name: /New Hire/ });
    expect(member).toHaveTextContent("Not signed in yet");
    expect(member).not.toHaveTextContent(/Invited/);
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        body: { withoutSignIn: true, displayName: "New Hire" },
      }),
    ]);
    expect(refresh).toHaveBeenCalled();
  });
});
