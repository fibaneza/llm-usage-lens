import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  render as rtlRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { withNuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NavScope } from "@/lib/nav";
import { queryKeys } from "@/lib/query/keys";
import { CommandMenu } from "./CommandMenu";

const mockPush = vi.fn<(href: string) => void>();
const mockUseSearchParams = vi.fn<() => URLSearchParams>();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockUseSearchParams(),
}));

// Fail closed (Design System - Layout; Rule 10.3): a bare render is the
// non-global view, so the quick-jump tests below that need Usage items pass a
// global scope explicitly.
const GLOBAL: NavScope = {
  global: true,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
};

// P5C (Design System - CommandMenu with real data): the menu reads through
// TanStack Query, so every render sits in the providers the app layout
// supplies. The URL the menu sees is `url` (useSearchParams and nuqs agree).
let url = "";
let client = new QueryClient();
function setUrl(query: string) {
  url = query;
  mockUseSearchParams.mockReturnValue(new URLSearchParams(query));
}
function render(ui: ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Nuqs = withNuqsTestingAdapter({
    searchParams: url,
    hasMemory: true,
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <Nuqs>{children}</Nuqs>
      </QueryClientProvider>
    );
  }
  return rtlRender(ui, { wrapper: Wrapper });
}

type Handler = (url: URL) => { status?: number; body: unknown } | undefined;
let requested: string[] = [];
let handlers: Handler[] = [];
function stubFetch(...extra: Handler[]) {
  requested = [];
  handlers = extra;
  vi.stubGlobal("fetch", (async (input: RequestInfo | URL) => {
    const u = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    requested.push(`${u.pathname}${u.search}`);
    for (const h of handlers) {
      const hit = h(u);
      if (hit) {
        return new Response(JSON.stringify(hit.body), {
          status: hit.status ?? 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  }) as typeof fetch);
}

describe("CommandMenu", () => {
  beforeEach(() => {
    mockPush.mockClear();
    setUrl("");
    // Default: every list route answers empty, so the existing cases see only
    // the page entries.
    stubFetch(listsHandler({}));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders a search trigger with the ⌘K hint", () => {
    render(<CommandMenu scope={GLOBAL} />);

    expect(screen.getByText("Search…")).toBeInTheDocument();
    expect(screen.getByText("⌘K")).toBeInTheDocument();
  });

  // Design System — Accessible names on the shell (D-P-1, T-P5L1/T-P5L2):
  // the name begins with the visible text, then states the purpose.
  it("the search button's accessible name begins with its visible text and states the purpose (D-P-1)", () => {
    render(<CommandMenu scope={GLOBAL} />);

    expect(
      screen.getByRole("button", { name: /search/i }),
    ).toHaveAccessibleName("Search… ⌘K — search pages");
  });

  it("opens the dialog when the trigger is clicked", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /search/i }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("opens the dialog on Cmd+K", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.keyboard("{Meta>}k{/Meta}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("opens the dialog on Ctrl+K", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Control>}k{/Control}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  // Design System - Accessibility audit, T-P5A2: each dialog returns focus
  // to its opener.
  describe("returns focus to its opener (T-P5A2)", () => {
    it("Escape after opening from the Search trigger focuses the trigger again", async () => {
      const user = userEvent.setup();
      render(<CommandMenu scope={GLOBAL} />);
      const trigger = screen.getByRole("button", { name: /^search/i });

      await user.click(trigger);
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      await waitFor(() => expect(trigger).toHaveFocus());
    });

    it.each([
      ["Ctrl+K", "{Control>}k{/Control}"],
      ["Cmd+K", "{Meta>}k{/Meta}"],
    ])(
      "Escape after %s returns focus to the previously focused element",
      async (_name, keys) => {
        const user = userEvent.setup();
        render(
          <>
            <button type="button">Elsewhere</button>
            <CommandMenu scope={GLOBAL} />
          </>,
        );
        const other = screen.getByRole("button", { name: "Elsewhere" });
        other.focus();
        expect(other).toHaveFocus();

        await user.keyboard(keys);
        await screen.findByRole("dialog");
        await user.keyboard("{Escape}");

        await waitFor(() =>
          expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
        );
        await waitFor(() => expect(other).toHaveFocus());
      },
    );
  });

  it("navigates to Overview and closes when that item is selected", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Meta>}k{/Meta}");
    const dialog = await screen.findByRole("dialog");

    const overview = await screen.findByRole("option", { name: /overview/i });
    await user.click(overview);

    expect(mockPush).toHaveBeenCalledWith("/dashboard");
    expect(dialog).not.toBeInTheDocument();
  });

  // A second destination — guards against a hardcoded push("/dashboard").
  it("navigates to Cost by team when that item is selected", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Meta>}k{/Meta}");
    const dialog = await screen.findByRole("dialog");

    const teams = await screen.findByRole("option", {
      name: "Cost by team",
    });
    await user.click(teams);

    expect(mockPush).toHaveBeenCalledWith("/dashboard/teams");
    expect(mockPush).not.toHaveBeenCalledWith("/dashboard");
    expect(dialog).not.toBeInTheDocument();
  });

  // Verify-checklist: navigate between pages — a Services destination jump.
  it("navigates to Cost by service when that item is selected", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog");

    const services = await screen.findByRole("option", {
      name: "Cost by service",
    });
    await user.click(services);

    expect(mockPush).toHaveBeenCalledWith("/dashboard/services");
  });

  // Issue #75 — a quick-jump must carry the active date range, like the sidebar.
  it("carries the active date range onto the destination", async () => {
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams("dateFrom=2026-01-01&dateTo=2026-01-31"),
    );
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Meta>}k{/Meta}");
    await screen.findByRole("dialog");

    const ranking = await screen.findByRole("option", { name: /ranking/i });
    await user.click(ranking);

    expect(mockPush).toHaveBeenCalledWith(
      "/dashboard/ranking?dateFrom=2026-01-01&dateTo=2026-01-31",
    );
  });

  it("toggles the dialog closed on a second Cmd+K", async () => {
    const user = userEvent.setup();
    render(<CommandMenu scope={GLOBAL} />);

    await user.keyboard("{Meta>}k{/Meta}");
    const dialog = await screen.findByRole("dialog");

    await user.keyboard("{Meta>}k{/Meta}");

    expect(dialog).not.toBeInTheDocument();
  });

  // Design System - Navigation (Sidebar): the sidebar, PageTitle and
  // CommandMenu share one filter, navGroupsFor (slice B1, B1-8); an item the
  // caller may not see is absent. Settings is one of the filtered items (B1-7),
  // not a separately appended entry.
  describe("shares the sidebar's filter", () => {
    const scope = (over: Partial<NavScope> = {}): NavScope => ({
      global: false,
      memberTeamId: null,
      teamScopes: new Set<string>(),
      departmentScopes: new Set<string>(),
      ...over,
    });
    // MI-D1: Overview, My usage, Team usage (per the teamUsage flag, MI-D7),
    // then the organisation-level items.
    const USAGE = [
      "Overview",
      "My usage",
      "Team usage",
      "Ranking",
      "Cost by department",
      "Cost by team",
      "Cost by service",
      "Cost by user",
    ];

    async function optionNames(s?: NavScope) {
      const user = userEvent.setup();
      render(<CommandMenu scope={s} />);
      await user.keyboard("{Meta>}k{/Meta}");
      await screen.findByRole("dialog");
      return screen.getAllByRole("option").map((o) => o.textContent);
    }

    // Design System - Layout (fail closed); Rule 10.3: no scope is the
    // non-global view, never the full set.
    it("lists only the non-global destinations when no scope is given", async () => {
      expect(await optionNames()).toEqual(["My usage"]);
    });

    const ADMIN_FLAGS = {
      team: true,
      teamUsage: true,
      litellm: true,
      users: true,
      audit: true,
      settings: true,
    };

    it("lists the same destinations as the sidebar for an admin (B2-2)", async () => {
      expect(
        await optionNames(scope({ global: true, management: ADMIN_FLAGS })),
      ).toEqual([...USAGE, "Users", "Team", "LiteLLM", "Audit", "Settings"]);
    });

    it("omits Audit for an org admin (B2-2)", async () => {
      expect(
        await optionNames(
          scope({
            global: true,
            management: { ...ADMIN_FLAGS, audit: false },
          }),
        ),
      ).toEqual([...USAGE, "Users", "Team", "LiteLLM", "Settings"]);
    });

    it("lists only My usage for a user (B1-14, B2-2)", async () => {
      expect(await optionNames(scope({ memberTeamId: "team-a" }))).toEqual([
        "My usage",
      ]);
    });

    it("lists My usage, Team usage and Team for a lead (B2-2, MI-D7)", async () => {
      expect(
        await optionNames(
          scope({
            teamScopes: new Set(["team-a"]),
            management: {
              team: true,
              teamUsage: true,
              litellm: false,
              users: false,
              audit: false,
              settings: false,
            },
          }),
        ),
      ).toEqual(["My usage", "Team usage", "Team"]);
    });

    it("opens a destination from the filtered list with the date range carried", async () => {
      mockUseSearchParams.mockReturnValue(
        new URLSearchParams("dateFrom=2026-01-01&dateTo=2026-01-31"),
      );
      const user = userEvent.setup();
      render(<CommandMenu scope={scope({ memberTeamId: "team-a" })} />);
      await user.keyboard("{Meta>}k{/Meta}");
      await screen.findByRole("dialog");

      await user.click(await screen.findByRole("option", { name: "My usage" }));

      expect(mockPush).toHaveBeenCalledWith(
        "/dashboard/me?dateFrom=2026-01-01&dateTo=2026-01-31",
      );
    });
  });
});

// --- P5C fixtures: the list routes the pages read (data-model - API Routes) ---
const totals = {
  cost: 1,
  modelCost: 1,
  nonModelCost: 0,
  inputTokens: 1,
  outputTokens: 1,
  invocations: 1,
};
const dept = (id: string, name: string) => ({
  departmentId: id,
  departmentName: name,
  ...totals,
  teamCount: 1,
  topModel: null,
});
const team = (id: string, name: string) => ({
  teamId: id,
  teamName: name,
  departmentId: "dept-eng",
  departmentName: "Engineering",
  ...totals,
  serviceCount: 1,
  userCount: 1,
  taggedTokens: 0,
  totalTokens: 0,
});
const attribution = {
  cost: 1,
  costEstimated: true as const,
  inputTokens: 1,
  outputTokens: 1,
  invocations: 1,
};
const owner = {
  teamId: "team-a",
  teamName: "Alpha",
  departmentId: "dept-eng",
  departmentName: "Engineering",
};
const service = (name: string) => ({
  serviceName: name,
  ...attribution,
  ...owner,
});
const person = (id: string) => ({ userId: id, ...attribution, ...owner });

type Lists = {
  departments?: unknown[];
  teams?: unknown[];
  services?: unknown[];
  users?: unknown[];
  orgUnits?: { teams: unknown[]; departments: unknown[] };
  // Route paths that answer 500 with an error body.
  fail?: string[];
};
function listsHandler(l: Lists): Handler {
  return (u) => {
    if (l.fail?.includes(u.pathname)) {
      return {
        status: 500,
        body: { error: { code: "INTERNAL", message: "boom" } },
      };
    }
    const body = (data: unknown) => ({ body: { data } });
    switch (u.pathname) {
      case "/api/departments":
        return body({ departments: l.departments ?? [] });
      case "/api/teams":
        return body({ teams: l.teams ?? [] });
      case "/api/services":
        return body({ services: l.services ?? [] });
      case "/api/users":
        return body({ users: l.users ?? [] });
      case "/api/access/org-units":
        return body(l.orgUnits ?? { teams: [], departments: [] });
      default:
        return undefined;
    }
  };
}
const RANGE = "dateFrom=2026-01-01&dateTo=2026-01-31";
const PARAMS = { dateFrom: "2026-01-01", dateTo: "2026-01-31" };
const base = (over: Partial<NavScope> = {}): NavScope => ({
  global: false,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
  ...over,
});
const MGMT_OFF = {
  team: false,
  teamUsage: false,
  litellm: false,
  users: false,
  audit: false,
  settings: false,
};
const READER = base({ global: true, management: MGMT_OFF });
const LEAD = base({
  teamScopes: new Set(["team-a"]),
  management: { ...MGMT_OFF, team: true, teamUsage: true },
});
const USER = base({ memberTeamId: "team-a" });
const listPaths = () => requested.map((r) => r.split("?")[0]);

async function openMenu(scope: NavScope, query = RANGE) {
  setUrl(query);
  const user = userEvent.setup();
  render(<CommandMenu scope={scope} />);
  await user.keyboard("{Meta>}k{/Meta}");
  await screen.findByRole("dialog");
  return user;
}
const group = (name: string) => screen.findByRole("group", { name });

describe("CommandMenu with real data (P5C)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    mockPush.mockClear();
  });

  // T-P5C1 / P5C-D1: nothing is fetched before the first open.
  it("makes no request before the menu is opened (T-P5C1, P5C-D1)", () => {
    stubFetch(listsHandler({}));
    setUrl(RANGE);
    render(<CommandMenu scope={READER} />);

    expect(requested).toEqual([]);
  });

  // T-P5C1 / P5C-D1: one request per visible group, the pages' query keys.
  it("on the first open requests each list once, with the pages' query keys (T-P5C1)", async () => {
    stubFetch(
      listsHandler({
        departments: [dept("dept-eng", "Engineering")],
        teams: [team("team-a", "Alpha")],
        services: [service("chat")],
        users: [person("ada@example.com")],
      }),
    );
    const user = await openMenu(READER);
    await group("Teams");

    for (const key of ["departments", "teams", "services", "users"] as const) {
      expect(requested).toContain(`/api/${key}?${RANGE}`);
      expect(client.getQueryData(queryKeys.rollups[key](PARAMS))).toBeDefined();
    }
    expect(requested).toHaveLength(4);

    // Closing and reopening reuses the cache: no second request per group.
    await user.keyboard("{Meta>}k{/Meta}");
    await user.keyboard("{Meta>}k{/Meta}");
    await screen.findByRole("dialog");
    expect(requested).toHaveLength(4);
  });

  // T-PF2-2 (reviewer B3); Design System -- Caching Strategy: rollup reads stay
  // fresh for 10 min. The test client has no provider defaults, so the menu's
  // reads must carry the stale time themselves (the shared options factories).
  it("the menu's four rollup reads use the 10 min rollup stale time (T-PF2-2)", async () => {
    stubFetch(
      listsHandler({
        departments: [dept("dept-eng", "Engineering")],
        teams: [team("team-a", "Alpha")],
        services: [service("chat")],
        users: [person("ada@example.com")],
      }),
    );
    await openMenu(READER);
    await group("Teams");

    for (const key of ["departments", "teams", "services", "users"] as const) {
      const query = client
        .getQueryCache()
        .find({ queryKey: queryKeys.rollups[key](PARAMS) });
      expect(query?.observers[0]?.options.staleTime, key).toBe(10 * 60_000);
    }
  });

  // P5C-D1 / Rule 40.5: the menu's own range falls back like the pages' do.
  it("without a range in the URL asks for the default range the pages use (T-P5C1)", async () => {
    stubFetch(listsHandler({ teams: [team("team-a", "Alpha")] }));
    await openMenu(READER, "");
    await group("Teams");

    const asked = requested.find((r) => r.startsWith("/api/teams?"));
    expect(asked).toMatch(
      /^\/api\/teams\?dateFrom=\d{4}-\d\d-\d\d&dateTo=\d{4}-\d\d-\d\d$/,
    );
    const params = Object.fromEntries(
      new URL(asked ?? "", "http://x").searchParams,
    );
    expect(client.getQueryData(queryKeys.rollups.teams(params))).toBeDefined();
  });

  // Rule 40.5 / Design System - Caching Strategy: nothing in browser storage.
  it("stores nothing in browser storage (Rule 40.5)", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    stubFetch(listsHandler({ teams: [team("team-a", "Alpha")] }));
    await openMenu(READER);
    await group("Teams");

    expect(set).not.toHaveBeenCalled();
  });

  describe("groups by role (T-P5C2, P5C-D2)", () => {
    it("a global reader gets Pages, Departments, Teams, Services and Users", async () => {
      stubFetch(
        listsHandler({
          departments: [dept("dept-eng", "Engineering")],
          teams: [team("team-a", "Alpha")],
          services: [service("chat")],
          users: [person("ada@example.com")],
        }),
      );
      await openMenu(READER, `${RANGE}`);

      for (const name of ["Departments", "Teams", "Services"]) {
        await group(name);
      }
      expect(
        await screen.findByRole("option", { name: /Engineering/ }),
      ).toBeVisible();
      expect(listPaths().sort()).toEqual([
        "/api/departments",
        "/api/services",
        "/api/teams",
        "/api/users",
      ]);
      expect(requested.some((r) => r.includes("org-units"))).toBe(false);
    });

    it("a lead gets Pages and the teams of Management → Team, from org-units only", async () => {
      stubFetch(
        listsHandler({
          orgUnits: {
            teams: [{ id: "team-a", name: "Alpha", departmentId: "dept-eng" }],
            departments: [{ id: "dept-eng", name: "Engineering" }],
          },
        }),
      );
      await openMenu(LEAD);
      const teams = await group("Teams");

      expect(
        within(teams).getByRole("option", { name: /Alpha/ }),
      ).toBeVisible();
      expect(listPaths()).toEqual(["/api/access/org-units"]);
      expect(client.getQueryData(["access", "org-units"])).toBeDefined();
      for (const hidden of ["Departments", "Services", "Users"]) {
        expect(screen.queryByRole("group", { name: hidden })).toBeNull();
      }
      expect(screen.getByRole("option", { name: "My usage" })).toBeVisible();
    });

    it("a user gets Pages only and no request is made", async () => {
      stubFetch(listsHandler({}));
      await openMenu(USER);

      expect(screen.getByRole("option", { name: "My usage" })).toBeVisible();
      for (const hidden of ["Departments", "Teams", "Services", "Users"]) {
        expect(screen.queryByRole("group", { name: hidden })).toBeNull();
      }
      expect(requested).toEqual([]);
    });

    it("no scope fails closed: Pages only and no request", async () => {
      stubFetch(listsHandler({}));
      setUrl(RANGE);
      const user = userEvent.setup();
      render(<CommandMenu />);
      await user.keyboard("{Meta>}k{/Meta}");
      await screen.findByRole("dialog");

      expect(requested).toEqual([]);
    });
  });

  describe("an entry's link (T-P5C3, P5C-D3)", () => {
    beforeEach(() => {
      stubFetch(
        listsHandler({
          departments: [dept("dept-eng", "Engineering")],
          teams: [team("team-a", "Alpha")],
          services: [service("chat-service")],
          users: [person("ada@example.com")],
          orgUnits: {
            teams: [{ id: "team-b", name: "Beta", departmentId: "dept-eng" }],
            departments: [],
          },
        }),
      );
    });

    it("a department opens its detail page with the date range", async () => {
      const user = await openMenu(READER);
      await user.click(
        await screen.findByRole("option", { name: /Engineering/ }),
      );

      expect(mockPush).toHaveBeenCalledWith(
        `/dashboard/departments/dept-eng?${RANGE}`,
      );
    });

    it("a team opens its detail page with the date range", async () => {
      const user = await openMenu(READER);
      const teams = await group("Teams");
      await user.click(within(teams).getByRole("option", { name: /Alpha/ }));

      expect(mockPush).toHaveBeenCalledWith(`/dashboard/teams/team-a?${RANGE}`);
    });

    it("for a lead a team opens Management → Team's team page with the date range", async () => {
      const user = await openMenu(LEAD);
      const teams = await group("Teams");
      await user.click(
        await within(teams).findByRole("option", { name: /Beta/ }),
      );

      expect(mockPush).toHaveBeenCalledWith(
        `/dashboard/manage/team/team-b?${RANGE}`,
      );
    });

    it("a service opens the Cost by service list with the date range (agent decision, 2026-12-08)", async () => {
      const user = await openMenu(READER);
      const services = await group("Services");
      await user.click(
        await within(services).findByRole("option", { name: /chat-service/ }),
      );

      expect(mockPush).toHaveBeenCalledWith(`/dashboard/services?${RANGE}`);
    });

    it("a user opens the Cost by user list with the date range (agent decision, 2026-12-08)", async () => {
      const user = await openMenu(READER);
      await user.keyboard("ad");
      const users = await group("Users");
      await user.click(
        await within(users).findByRole("option", { name: /ada@example.com/ }),
      );

      expect(mockPush).toHaveBeenCalledWith(`/dashboard/users?${RANGE}`);
    });

    it("an entry shows its name and its kind (P5C-D3)", async () => {
      await openMenu(READER);
      const teams = await group("Teams");
      const option = await within(teams).findByRole("option", {
        name: /Alpha/,
      });

      expect(option).toHaveTextContent(/Alpha/);
      expect(option).toHaveTextContent(/team/i);
    });

    it("selecting an entry closes the menu", async () => {
      const user = await openMenu(READER);
      const dialog = screen.getByRole("dialog");
      await user.click(
        await screen.findByRole("option", { name: /Engineering/ }),
      );

      expect(dialog).not.toBeInTheDocument();
    });
  });

  describe("size (T-P5C4, P5C-D4)", () => {
    const many = [
      ...Array.from({ length: 12 }, (_, i) =>
        team(`team-a${i}`, `Alpha ${i + 1}`),
      ),
      team("team-b1", "Beta 1"),
      team("team-b2", "Beta 2"),
    ];

    it("shows at most 8 entries per group and the line 'n more: keep typing'", async () => {
      stubFetch(listsHandler({ teams: many }));
      await openMenu(READER);
      const teams = await group("Teams");
      await within(teams).findAllByRole("option");

      expect(within(teams).getAllByRole("option")).toHaveLength(8);
      expect(within(teams).getByText("6 more: keep typing")).toBeVisible();
    });

    it("typing narrows the matches and the line follows the count", async () => {
      stubFetch(listsHandler({ teams: many }));
      const user = await openMenu(READER);
      await group("Teams");
      await user.keyboard("Alpha");

      const teams = await group("Teams");
      await waitFor(() =>
        expect(within(teams).getByText("4 more: keep typing")).toBeVisible(),
      );
      await user.keyboard(" 12");
      await waitFor(() =>
        expect(within(teams).queryByText(/more: keep typing/)).toBeNull(),
      );
      expect(within(teams).getAllByRole("option")).toHaveLength(1);
      expect(within(teams).getByRole("option")).toHaveTextContent(/Alpha 12/);
    });

    it("a group of exactly 8 has no 'more' line", async () => {
      stubFetch(listsHandler({ teams: many.slice(0, 8) }));
      await openMenu(READER);
      const teams = await group("Teams");
      await within(teams).findAllByRole("option");

      expect(within(teams).getAllByRole("option")).toHaveLength(8);
      expect(within(teams).queryByText(/more: keep typing/)).toBeNull();
    });

    it("the users group shows nothing until 2 characters are typed", async () => {
      stubFetch(
        listsHandler({
          teams: [team("team-a", "Alpha")],
          users: [person("ada@example.com"), person("alan@example.com")],
        }),
      );
      const user = await openMenu(READER);
      await group("Teams");

      expect(screen.queryByRole("group", { name: "Users" })).toBeNull();
      expect(
        screen.queryByRole("option", { name: /ada@example.com/ }),
      ).toBeNull();

      await user.keyboard("a");
      expect(
        screen.queryByRole("option", { name: /ada@example.com/ }),
      ).toBeNull();

      await user.keyboard("d");
      expect(
        await screen.findByRole("option", { name: /ada@example.com/ }),
      ).toBeVisible();
    });
  });

  describe("states (T-P5C5, P5C-D5)", () => {
    it("shows a loading status per group while its request is pending", async () => {
      vi.stubGlobal(
        "fetch",
        (() => new Promise<Response>(() => undefined)) as typeof fetch,
      );
      await openMenu(READER);

      for (const name of ["Departments", "Teams", "Services"]) {
        const g = await group(name);
        expect(
          within(g).getByRole("status", {
            name: `Loading ${name.toLowerCase()}`,
          }),
        ).toBeVisible();
      }
      // The pages are still searchable meanwhile.
      expect(screen.getByRole("option", { name: "Overview" })).toBeVisible();
    });

    it("one group failing shows 'Could not load <group>' and the others still work", async () => {
      stubFetch(
        listsHandler({
          teams: [team("team-a", "Alpha")],
          departments: [dept("dept-eng", "Engineering")],
          fail: ["/api/services"],
        }),
      );
      await openMenu(READER);

      const services = await group("Services");
      expect(
        await within(services).findByText("Could not load services"),
      ).toBeVisible();
      expect(
        await within(await group("Teams")).findByRole("option", {
          name: /Alpha/,
        }),
      ).toBeVisible();
      expect(
        await within(await group("Departments")).findByRole("option", {
          name: /Engineering/,
        }),
      ).toBeVisible();
      expect(screen.queryByText("Could not load teams")).toBeNull();
    });

    // T-FU1-8 (FU1-D3; P5C nits): the placeholder names what the menu searches,
    // and a group's error line is a live status, so it is announced.
    it("the input's placeholder is 'Search pages, teams, users…' (T-FU1-8, FU1-D3)", async () => {
      stubFetch(listsHandler({}));
      await openMenu(READER);

      expect(
        screen.getByPlaceholderText("Search pages, teams, users…"),
      ).toBeVisible();
    });

    it("a failing group's error line is a status element and the other groups still render (T-FU1-8, FU1-D3)", async () => {
      stubFetch(
        listsHandler({
          teams: [team("team-a", "Alpha")],
          fail: ["/api/services"],
        }),
      );
      await openMenu(READER);

      const line = await screen.findByText("Could not load services");
      expect(line.closest('[role="status"]')).not.toBeNull();
      expect(
        await within(await group("Teams")).findByRole("option", {
          name: /Alpha/,
        }),
      ).toBeVisible();
    });

    it("a lead's failing org-units read shows 'Could not load teams'", async () => {
      stubFetch(listsHandler({ fail: ["/api/access/org-units"] }));
      await openMenu(LEAD);

      expect(await screen.findByText("Could not load teams")).toBeVisible();
      expect(screen.getByRole("option", { name: "My usage" })).toBeVisible();
    });

    it("a query that matches nothing shows 'No results found.'", async () => {
      stubFetch(listsHandler({ teams: [team("team-a", "Alpha")] }));
      const user = await openMenu(READER);
      await group("Teams");
      await user.keyboard("zzzzqq");

      expect(await screen.findByText("No results found.")).toBeVisible();
    });
  });
});
