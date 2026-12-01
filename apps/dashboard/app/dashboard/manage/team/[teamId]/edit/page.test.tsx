import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// TL1 (Design System - Team leads from the member list; the T-TM5 row is
// superseded 2026-12-01): the panel region is "Team leads", formerly "Team
// admins". Every role and visibility expectation below is unchanged.
// Sources: Design System - Team page, round 4 (unit TM2, 2026-11-27; agent
// decision D-R4-4): the Edit page /dashboard/manage/team/[teamId]/edit has a
// PageHeader with the breadcrumb Team > <name> > Edit, then one Panel each for
// Details (name and department; created teams; internal-admin,
// internal-org-admin), Add member, Team leads and Visibility; "a panel the
// caller may not use is absent"; "the route is the missing page for a caller
// with no access to the team"; T-TM5 (the missing page for a caller with no
// access to the team; a Lead in scope sees Add member, Team admins and
// Visibility and not Details; internal-auditor sees it read-only; every write
// is still decided by its route). Access Control - Enforcement item 2 (an
// unknown team and one outside the caller's scope are the same not-found
// page), Permission matrix (member, team-admin and visibility writes: a Lead
// in scope, internal-org-admin, internal-admin; Edit a created team:
// internal-admin and internal-org-admin only), Rule 50.4 (a stored grant
// counts), Rule 40.4 / 60.12 (each section its own Suspense + ErrorBoundary),
// Rule 60.7 (Server Component), Rule 60.24a (role tables complete: security).
//
// Contract for the developer (app/dashboard/manage/team/[teamId]/edit/page.tsx,
// default async Server Component, props { params: Promise<{ teamId }> }):
//  - Access resolution as the Team page (managementAccessFor(session).team
//    false -> notFound(); findTeamInScope null -> notFound(); the same outcome
//    for an unknown id, an out-of-scope id, no session).
//  - PageHeader breadcrumb: "Team" (/dashboard/manage/team), the team's name
//    (/dashboard/manage/team/<id>), "Edit" (the current page).
//  - Each panel is the real <Panel title boundaryTitle> wrapping a component of
//    components/manage/team-edit/ (named exports; the page mounts nothing else
//    on the page):
//      "Details"      <TeamDetailsSection entry global readOnly? />  (async)
//      "Add member"   <AddMemberPanel viewer teamId readOnly? />
//      "Team leads"  <TeamAdminsPanel viewer teamId readOnly? />
//      "Visibility"   <VisibilityPanel viewer teamId departmentId readOnly? />
//    Details only on a created team (kind "created": no AWS account), for a
//    caller who may edit it (isMatrixWriter) and, read-only, for the auditor.
//    Add member / Team leads / Visibility: accessCapabilities(viewer).members
//    / .teamAdmins / .visibility. The auditor has none of those: it gets the
//    page (not the missing page) with no writable panel; every panel it does
//    get has readOnly set. No panel is gated client-side only: each write is
//    decided by its route.
//  - No viewer (loadSettingsAccessViewer undefined) -> no Add member, Team
//    admins or Visibility panel.
const auth = vi.fn();
vi.mock("@/auth", () => ({ auth: () => auth() }));
vi.mock("server-only", () => ({}));
const loadAuthorization = vi.fn();
vi.mock("@/lib/data/access/authorization", () => ({
  loadAuthorization: (input: unknown) => loadAuthorization(input),
}));
vi.mock("@/env", () => ({
  env: { APP_ENV: "dev", AUTH_ACCESS_MODE: "enforce" },
}));
const CREATED = "appteam-00000000-0000-4000-8000-000000000001";
const CREATED_OPS = "appteam-00000000-0000-4000-8000-000000000002";
const DIRECTORY = [
  {
    teamId: "t1",
    teamName: "Payments",
    departmentId: "dept-eng",
    hasAwsAccount: true,
  },
  {
    teamId: "t2",
    teamName: "Risk",
    departmentId: "dept-ops",
    hasAwsAccount: true,
  },
  {
    teamId: "team-a",
    teamName: "Alpha",
    departmentId: "dept-eng",
    hasAwsAccount: true,
  },
  {
    teamId: "team-c",
    teamName: "Gamma",
    departmentId: "dept-ops",
    hasAwsAccount: true,
  },
  {
    teamId: CREATED,
    teamName: "Platform Guild",
    departmentId: "dept-eng",
    hasAwsAccount: false,
  },
  {
    teamId: CREATED_OPS,
    teamName: "Ops Guild",
    departmentId: "dept-ops",
    hasAwsAccount: false,
  },
];
vi.mock("@/lib/api/team-directory", () => ({
  findTeamEntry: async (teamId: string) =>
    DIRECTORY.find((e) => e.teamId === teamId) ?? null,
}));
// Design System - Section states, T-P5S2: a server-rendered section's Retry
// refreshes the route (SectionBoundary refreshOnRetry, passed through Panel).
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
const loadViewer = vi.fn();
vi.mock("@/lib/auth/settings-access", () => ({
  loadSettingsAccessViewer: (session: unknown) => loadViewer(session),
}));

type PanelProps = {
  teamId?: string;
  departmentId?: string;
  readOnly?: boolean;
  entry?: { teamId: string };
  global?: boolean;
};
const stubPanel = (id: string) =>
  function Stub(props: PanelProps) {
    return (
      <div
        data-testid={id}
        data-team={props.teamId ?? props.entry?.teamId ?? ""}
        data-department={props.departmentId ?? ""}
        data-readonly={String(props.readOnly === true)}
        data-global={props.global === undefined ? "" : String(props.global)}
      />
    );
  };
const details = vi.fn(stubPanel("details"));
const visibility = vi.fn(stubPanel("visibility"));
vi.mock("@/components/manage/team-edit/TeamDetailsSection", () => ({
  TeamDetailsSection: async (props: PanelProps) => details(props),
}));
vi.mock("@/components/manage/team-edit/DeleteTeamSection", () => ({
  DeleteTeamSection: async (props: PanelProps) =>
    stubPanel("delete-team")(props),
}));
vi.mock("@/components/manage/team-edit/AddMemberPanel", () => ({
  AddMemberPanel: (props: PanelProps) => stubPanel("add-member")(props),
}));
vi.mock("@/components/manage/team-edit/TeamAdminsPanel", () => ({
  TeamAdminsPanel: (props: PanelProps) => stubPanel("team-admins")(props),
}));
vi.mock("@/components/manage/team-edit/VisibilityPanel", () => ({
  VisibilityPanel: (props: PanelProps) => visibility(props),
}));

import { renderWithProviders } from "@/test/support/render-providers";

import TeamEditPage from "./page";

const open = async (teamId = "t1") =>
  TeamEditPage({ params: Promise.resolve({ teamId }) });

const as = (roles: string[], authorization: Record<string, unknown> = {}) => {
  auth.mockResolvedValue({ user: { oid: "o", roles, authMethod: "entra" } });
  loadAuthorization.mockResolvedValue({
    appEnv: "dev",
    roleGrants: [],
    ...authorization,
  });
  const scoped = Array.isArray(authorization.adminScopes)
    ? authorization.adminScopes
    : [];
  // The viewer carries the effective roles: the claim plus the roles
  // loadWriteActor resolves (stored grants, the legacy Admin alias outside prod;
  // lib/auth/settings-access.ts).
  const grants = Array.isArray(authorization.roleGrants)
    ? (authorization.roleGrants as { role: string }[]).map((g) => g.role)
    : [];
  loadViewer.mockResolvedValue({
    roles: [
      ...new Set([
        ...roles,
        ...grants,
        ...(roles.includes("Admin") ? ["internal-admin"] : []),
      ]),
    ],
    authMethod: "entra",
    adminScopes: scoped,
  });
};

const teamLead = (scopeId: string) => ({
  adminScopes: [{ source: "manual", scopeType: "team", scopeId }],
});
const deptLead = (scopeId: string) => ({
  adminScopes: [{ source: "manual", scopeType: "department", scopeId }],
});

// Resolves the async Server Components inside a returned tree (as a server
// would) so jsdom can render it; a component that rejects becomes one that
// throws, so the nearest boundary around it decides what the page shows.
async function settled(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => settled(n)));
  if (!isValidElement(node)) return node;
  const element = node as React.ReactElement<Record<string, unknown>>;
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(element.props)) {
    props[key] =
      key === "children" || isValidElement(value) || Array.isArray(value)
        ? await settled(value as ReactNode)
        : value;
  }
  const type = element.type as unknown;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    try {
      return await settled(
        await (type as (p: unknown) => Promise<ReactNode>)(element.props),
      );
    } catch (error) {
      const Thrower = () => {
        throw error;
      };
      return <Thrower />;
    }
  }
  return cloneElement(element, props);
}

const show = async (teamId = "t1") =>
  renderWithProviders(<>{await settled(await open(teamId))}</>);
const panel = (name: string) => screen.queryByRole("region", { name });
const PANELS = [
  "Details",
  "Add member",
  "Team leads",
  "Visibility",
  "Delete team",
] as const;
const present = () => PANELS.filter((name) => panel(name) !== null);

beforeEach(() => {
  as(["internal-viewer"]);
  details.mockImplementation(stubPanel("details"));
  visibility.mockImplementation(stubPanel("visibility"));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("TeamEditPage access (T-TM5; Enforcement item 2)", () => {
  it("is a Server Component (Rule 60.7)", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "page.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/^\s*["']use client["']/m);
  });

  // Hidden means absent and 404 - the same outcome as the Team page.
  it.each([
    ["a Viewer", ["internal-viewer"], {}],
    ["no role claim", [], {}],
    [
      "a plain team member (affiliation, no admin scope)",
      ["internal-viewer"],
      { affiliation: { teamId: "t1", departmentId: "dept-eng" } },
    ],
    [
      "a Lead whose only scope is suspended (sso, groupsOverage)",
      ["internal-viewer"],
      {
        identity: { groupsOverage: true },
        adminScopes: [{ source: "sso", scopeType: "team", scopeId: "t1" }],
      },
    ],
  ])("%s gets notFound() (404 parity)", async (_n, roles, authorization) => {
    as(roles, authorization);
    await expect(open("t1")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("no session gets notFound()", async () => {
    auth.mockResolvedValue(null);
    await expect(open("t1")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("a team Lead opening a team outside its team scopes gets notFound(), the same outcome as an unknown id", async () => {
    as(["internal-viewer"], teamLead("t1"));
    const outOfScope = await open("t2").catch((e: Error) => e.message);
    const unknown = await open("no-such-team").catch((e: Error) => e.message);
    expect(outOfScope).toBe("NEXT_NOT_FOUND");
    expect(unknown).toBe(outOfScope);
    expect(details).not.toHaveBeenCalled();
  });

  it("a department Lead opens a team of its department and not one of another department", async () => {
    as(["internal-viewer"], deptLead("dept-eng"));
    await show("team-a");
    expect(panel("Add member")).toBeInTheDocument();
    await expect(open("team-c")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(open(CREATED_OPS)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each([
    ["an admin", ["internal-admin"]],
    ["an org-admin", ["internal-org-admin"]],
    ["the auditor", ["internal-auditor"]],
  ])(
    "%s may open any known team (global reader) and an unknown id is notFound()",
    async (_n, roles) => {
      as(roles);
      await show("t2");
      expect(
        screen.getByRole("navigation", { name: /breadcrumb/i }),
      ).toBeVisible();
      await expect(open("no-such-team")).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );
});

describe("TeamEditPage header (D-R4-4)", () => {
  it("shows the breadcrumb Team > the team's name > Edit with the first two as links", async () => {
    as(["internal-admin"]);
    await show("t1");
    const crumbs = screen.getByRole("navigation", { name: /breadcrumb/i });
    expect(within(crumbs).getByRole("link", { name: "Team" })).toHaveAttribute(
      "href",
      "/dashboard/manage/team",
    );
    expect(
      within(crumbs).getByRole("link", { name: "Payments" }),
    ).toHaveAttribute("href", "/dashboard/manage/team/t1");
    expect(within(crumbs).getByText("Edit")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

// T-TM5 role x panel table, complete (Rule 60.24a). Guard: page.tsx derives each
// panel from accessCapabilities(viewer) (components/settings/access/
// capabilities.ts), isMatrixWriter(roles) (lib/auth/write-policy.ts) and the
// directory entry's hasAwsAccount (planned); the routes decide every write.
describe("TeamEditPage panels by role (T-TM5)", () => {
  // Delete team (unit TD1; Design System - Delete team, Access Control - Delete
  // a created team): internal-admin and internal-org-admin on a created team
  // only, last on the page (T-TD4).
  const ALL = [
    "Details",
    "Add member",
    "Team leads",
    "Visibility",
    "Delete team",
  ];
  const LEAD = ["Add member", "Team leads", "Visibility"];

  it.each([
    ["an internal-admin", ["internal-admin"], {}, CREATED, ALL],
    ["an internal-org-admin", ["internal-org-admin"], {}, CREATED, ALL],
    ["the legacy Admin alias outside prod", ["Admin"], {}, CREATED, ALL],
    [
      "a stored internal-org-admin grant on a viewer claim (Rule 50.4)",
      ["internal-viewer"],
      { roleGrants: [{ role: "internal-org-admin" }] },
      CREATED,
      ALL,
    ],
    [
      "a team Lead (no Details)",
      ["internal-viewer"],
      teamLead(CREATED),
      CREATED,
      LEAD,
    ],
    [
      "a department Lead (no Details)",
      ["internal-viewer"],
      deptLead("dept-eng"),
      CREATED,
      LEAD,
    ],
    [
      "an internal-admin on a team from an AWS account (Details is for created teams)",
      ["internal-admin"],
      {},
      "t1",
      LEAD,
    ],
    [
      "an internal-org-admin on a team from an AWS account",
      ["internal-org-admin"],
      {},
      "t1",
      LEAD,
    ],
    [
      "a team Lead on its AWS-account team",
      ["internal-viewer"],
      teamLead("t1"),
      "t1",
      LEAD,
    ],
  ])("%s sees %j", async (_n, roles, authorization, teamId, expected) => {
    as(roles, authorization);
    await show(teamId);
    expect(present()).toEqual(expected);
  });

  it("every panel is the page's own region with the panel's component inside (Rule 40.4, 60.12)", async () => {
    as(["internal-admin"]);
    await show(CREATED);
    expect(
      within(screen.getByRole("region", { name: "Details" })).getByTestId(
        "details",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Add member" })).getByTestId(
        "add-member",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Team leads" })).getByTestId(
        "team-admins",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Visibility" })).getByTestId(
        "visibility",
      ),
    ).toBeInTheDocument();
  });

  it("the Delete team panel is the page's own region with the delete section inside, built for the team (T-TD4)", async () => {
    as(["internal-admin"]);
    await show(CREATED);
    const region = screen.getByRole("region", { name: "Delete team" });
    expect(within(region).getByTestId("delete-team")).toHaveAttribute(
      "data-team",
      CREATED,
    );
  });

  it("gives every panel the route's team and Visibility the team's department", async () => {
    as(["internal-admin"]);
    await show("team-a");
    for (const id of ["add-member", "team-admins", "visibility"]) {
      expect(screen.getByTestId(id)).toHaveAttribute("data-team", "team-a");
    }
    expect(screen.getByTestId("visibility")).toHaveAttribute(
      "data-department",
      "dept-eng",
    );
  });

  it.each([
    ["an admin", ["internal-admin"], "true"],
    ["an org-admin", ["internal-org-admin"], "true"],
  ])(
    "%s: the Details section is built with the global flag (the LiteLLM id only for global roles, Q-B1)",
    async (_n, roles, flag) => {
      as(roles);
      await show(CREATED);
      expect(screen.getByTestId("details")).toHaveAttribute(
        "data-global",
        flag,
      );
    },
  );

  it("mounts no Add member, Team leads or Visibility panel when the viewer cannot be resolved", async () => {
    as(["internal-admin"]);
    loadViewer.mockResolvedValue(undefined);
    await show(CREATED);
    expect(panel("Add member")).toBeNull();
    expect(panel("Team leads")).toBeNull();
    expect(panel("Visibility")).toBeNull();
  });
});

// T-TM5: "internal-auditor sees it read-only". The auditor has no write
// capability (capabilities.members / teamAdmins / visibility are false), so it
// gets the page and only read-only panels: the Details of a created team with
// readOnly set, and no Add member, Team leads or Visibility panel.
describe("TeamEditPage read-only auditor (T-TM5)", () => {
  beforeEach(() => as(["internal-auditor"]));

  it("opens the page (not the missing page) and mounts no writable panel", async () => {
    await show("t1");
    expect(
      screen.getByRole("navigation", { name: /breadcrumb/i }),
    ).toBeVisible();
    expect(panel("Add member")).toBeNull();
    expect(panel("Team leads")).toBeNull();
    expect(panel("Visibility")).toBeNull();
    expect(panel("Details")).toBeNull();
  });

  it("a created team's Details is read-only for the auditor", async () => {
    await show(CREATED);
    expect(present()).toEqual(["Details"]);
    expect(screen.getByTestId("details")).toHaveAttribute(
      "data-readonly",
      "true",
    );
  });

  it("an admin's Details is not read-only", async () => {
    as(["internal-admin"]);
    await show(CREATED);
    expect(screen.getByTestId("details")).toHaveAttribute(
      "data-readonly",
      "false",
    );
  });
});

// Rule 40.4, 60.12 (each page section has its own Suspense + ErrorBoundary: one
// failing or slow section never breaks or delays the page).
describe("TeamEditPage section isolation (Rule 40.4, 60.12)", () => {
  it("a failing section shows its own error and the other panels still render", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    visibility.mockImplementation(() => {
      throw new Error("dynamo down");
    });
    as(["internal-admin"]);
    await show(CREATED);
    expect(
      within(screen.getByRole("region", { name: "Visibility" })).getByRole(
        "alert",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("details")).toBeInTheDocument();
    expect(screen.getByTestId("add-member")).toBeInTheDocument();
    expect(screen.getByTestId("team-admins")).toBeInTheDocument();
    quiet.mockRestore();
  });

  it("a failing Details read shows its own error and leaves the other panels", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    details.mockRejectedValueOnce(new Error("dynamo down") as never);
    as(["internal-admin"]);
    await show(CREATED);
    expect(
      within(screen.getByRole("region", { name: "Details" })).getByRole(
        "alert",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("add-member")).toBeInTheDocument();
    quiet.mockRestore();
  });

  // Design System - Section states, T-P5S1 (inventory rows 19, 23).
  it('T-P5S1: a failing Details read says "Couldn\'t load details." with Retry, not an empty state', async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    details.mockRejectedValueOnce(new Error("dynamo down") as never);
    as(["internal-admin"]);
    await show(CREATED);
    const region = screen.getByRole("region", { name: "Details" });
    expect(
      within(region).getByText("Couldn't load details."),
    ).toBeInTheDocument();
    expect(
      within(region).getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();
    quiet.mockRestore();
  });

  it("Retry on a failed Details read runs the server read again (router.refresh)", async () => {
    // Design System - Section states, T-P5S2: Retry runs the read again.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    refresh.mockClear();
    details.mockRejectedValueOnce(new Error("dynamo down") as never);
    as(["internal-admin"]);
    await show(CREATED);
    const region = screen.getByRole("region", { name: "Details" });
    await userEvent.click(
      within(region).getByRole("button", { name: "Retry" }),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  it("the page does not wait for the Details read: it returns while the section is still pending", async () => {
    details.mockReturnValueOnce(new Promise(() => {}) as never);
    as(["internal-admin"]);
    const outcome = await Promise.race([
      open(CREATED).then(() => "returned"),
      new Promise((done) => setImmediate(() => done("waited"))),
    ]);
    expect(outcome).toBe("returned");
  });
});
