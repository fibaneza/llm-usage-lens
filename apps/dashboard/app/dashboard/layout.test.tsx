import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithQueryClient } from "@/test/support/render-providers";

import DashboardLayout from "./layout";

// Source: Rules 40.4 and 60.12 (a failing section never breaks the page; every
// page still enforces access itself), Rule 60.17 (no silent failures: the error
// reaches OpenTelemetry), Phase 4R.5 review round 2 D2; Design System -
// Navigation (Sidebar) (slice B1). When the authorization read fails the layout
// fails closed: it passes the no-team (non-global) scope with no management
// flags, so the rail shows Usage (My usage only, B1-14) and nothing else
// (slice B2, B2-2), never the six organisation-level Usage items or NAV_GROUPS.
const recordException = vi.fn();
vi.mock("@opentelemetry/api", () => ({
  trace: { getActiveSpan: () => ({ recordException }) },
}));
const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock() }));
const scopeForMock = vi.fn();
vi.mock("@/lib/api/scoped-rollups", () => ({
  scopeFor: (...args: unknown[]) => scopeForMock(...args),
}));
// B2-1 / B2-2: the layout asks the one capability function for the Management
// and Settings flags and hands them to the client nav; audit shows when either
// source is readable.
const manageMock = vi.fn();
vi.mock("@/lib/manage-access", () => ({
  managementAccessFor: (...args: unknown[]) => manageMock(...args),
}));
const FLAGS_NONE = {
  global: false,
  team: false,
  teamUsage: false,
  litellm: false,
  users: false,
  audit: { app: false, gateway: false },
  settings: false,
};
const FLAGS_LEAD = { ...FLAGS_NONE, team: true, teamUsage: true };
const FLAGS_ADMIN = {
  global: true,
  team: true,
  teamUsage: true,
  litellm: true,
  users: true,
  audit: { app: true, gateway: true },
  settings: true,
};
const GLOBAL_SCOPE = {
  global: true,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
};
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
// The real AppSidebar renders, so the assertions read the nav the user sees.
// Only the header is stubbed; it exposes the scope it receives.
vi.mock("@/components/layout/AppHeader", () => ({
  AppHeader: ({
    scope,
  }: {
    scope?: {
      global: boolean;
      memberTeamId: string | null;
      teamScopes: ReadonlySet<string>;
      departmentScopes: ReadonlySet<string>;
    };
  }) => (
    <header
      data-testid="header"
      data-scope={
        scope === undefined
          ? "none"
          : JSON.stringify({
              global: scope.global,
              memberTeamId: scope.memberTeamId,
              teamScopes: [...scope.teamScopes],
              departmentScopes: [...scope.departmentScopes],
            })
      }
    >
      header
    </header>
  ),
}));

const NO_TEAM_HEADER_SCOPE = JSON.stringify({
  global: false,
  memberTeamId: null,
  teamScopes: [],
  departmentScopes: [],
});
const link = (name: string) => screen.queryByRole("link", { name });
const GATED = [
  "Overview",
  "Ranking",
  "Cost by department",
  "Cost by team",
  "Cost by service",
  "Cost by user",
];
const MANAGEMENT_LINKS = ["Users", "Team", "LiteLLM", "Audit", "Settings"];
function expectNoTeamRail() {
  expect(link("My usage")).toBeInTheDocument();
  for (const name of [...GATED, ...MANAGEMENT_LINKS, "Team usage"]) {
    expect(link(name), name).not.toBeInTheDocument();
  }
  expect(screen.getByTestId("header")).toHaveAttribute(
    "data-scope",
    NO_TEAM_HEADER_SCOPE,
  );
}

beforeEach(() => {
  recordException.mockClear();
  authMock.mockReset();
  scopeForMock.mockReset();
  manageMock.mockReset();
  manageMock.mockResolvedValue(FLAGS_NONE);
});

// B2-1 / B2-2: the rail is the capability function's answer, per role.
describe("DashboardLayout management navigation (B2-1, B2-2)", () => {
  it("an admin's rail lists the four Management pages and Settings", async () => {
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue(GLOBAL_SCOPE);
    manageMock.mockResolvedValue(FLAGS_ADMIN);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    for (const name of ["Overview", ...MANAGEMENT_LINKS]) {
      expect(link(name), name).toBeInTheDocument();
    }
    // MI-D1 / MI-D7: Team usage shows where the teamUsage flag is true.
    expect(link("Team usage")).toBeInTheDocument();
    expect(link("Organisation")).not.toBeInTheDocument();
  });

  it("a lead's rail lists My usage and Team, with no Settings", async () => {
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue({
      ...GLOBAL_SCOPE,
      global: false,
      teamScopes: new Set(["team-a"]),
    });
    manageMock.mockResolvedValue(FLAGS_LEAD);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    expect(link("My usage")).toBeInTheDocument();
    expect(link("Team")).toBeInTheDocument();
    expect(link("Team usage")).toBeInTheDocument();
    for (const name of ["LiteLLM", "Users", "Audit", "Settings"]) {
      expect(link(name), name).not.toBeInTheDocument();
    }
  });

  it("Audit shows when only one audit source is readable", async () => {
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue(GLOBAL_SCOPE);
    manageMock.mockResolvedValue({
      ...FLAGS_ADMIN,
      audit: { app: false, gateway: true },
    });

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    expect(link("Audit")).toBeInTheDocument();
  });

  it("fails closed to My usage only, and records the error, when the capability read throws", async () => {
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue(GLOBAL_SCOPE);
    const failure = new Error("capability read down");
    manageMock.mockRejectedValue(failure);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    for (const name of MANAGEMENT_LINKS) {
      expect(link(name), name).not.toBeInTheDocument();
    }
    expect(recordException).toHaveBeenCalledWith(failure);
  });
});

describe("DashboardLayout authorization read failure (Access Control - Enforcement, fail closed; D2)", () => {
  it("fails closed to the no-team rail, and records the error, when scopeFor throws", async () => {
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    const failure = new Error("dynamodb down");
    scopeForMock.mockRejectedValue(failure);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    expect(screen.getByText("page body")).toBeInTheDocument();
    expectNoTeamRail();
    expect(recordException).toHaveBeenCalledWith(failure);
  });

  it("fails closed to the no-team rail, and records the error, when auth() throws", async () => {
    const failure = new Error("auth store down");
    authMock.mockRejectedValue(failure);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    expect(screen.getByText("page body")).toBeInTheDocument();
    expectNoTeamRail();
    expect(recordException).toHaveBeenCalledWith(failure);
  });

  it("leaves the signed-out path unchanged: no read, no error, unscoped rail", async () => {
    authMock.mockResolvedValue(null);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(scopeForMock).not.toHaveBeenCalled();
    expect(recordException).not.toHaveBeenCalled();
    expect(screen.getByTestId("header")).toHaveAttribute("data-scope", "none");
    // Goal 2.3 / B1 W2 fail-closed: no scope is the non-global view.
    expect(link("My usage")).toBeInTheDocument();
    for (const name of [
      "Overview",
      "Ranking",
      "Cost by team",
      "Team",
      "Audit",
      "Settings",
    ]) {
      expect(
        screen.queryByRole("link", { name }),
        name,
      ).not.toBeInTheDocument();
    }
  });
});

// Source: implementation-phases Performance and caching, T-PF2-4 (reviewer W3);
// Design System -- Caching Strategy, PERF-2: SyncInvalidator is mounted only for
// callers who see the sync status, so no one else gets the extra request.
describe("DashboardLayout sync-status request (T-PF2-4)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ data: { state: "never-synced" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () =>
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/sync-status"),
      );
  }

  it("T-PF2-4: a non-global layout makes no /api/sync-status request", async () => {
    const syncCalls = stubFetch();
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue({
      ...GLOBAL_SCOPE,
      global: false,
      teamScopes: new Set(["team-a"]),
    });
    manageMock.mockResolvedValue(FLAGS_LEAD);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );
    await screen.findByText("page body");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(syncCalls()).toHaveLength(0);
  });

  it("T-PF2-4: a global layout does read the sync status (the control for the case above)", async () => {
    const syncCalls = stubFetch();
    authMock.mockResolvedValue({ user: { oid: "u", roles: [] } });
    scopeForMock.mockResolvedValue(GLOBAL_SCOPE);
    manageMock.mockResolvedValue(FLAGS_ADMIN);

    renderWithQueryClient(
      await DashboardLayout({ children: <p>page body</p> }),
    );

    await waitFor(() => expect(syncCalls().length).toBeGreaterThan(0));
  });
});
