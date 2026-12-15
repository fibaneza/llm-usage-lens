import type { DepartmentDetailResponse } from "@llm-usage-lens/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { previousRange } from "@/lib/date-range";
import {
  apiError,
  apiResponse,
  departmentDetailBody,
  departmentDetailFixture,
  NEVER,
  stubApi,
} from "@/test/fakes/api-stubs";
import { expectEmptyState } from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";
import {
  betweenRange,
  expectScopeSafeEmptyText,
} from "@/test/support/usage-empty-states";

import { DepartmentDetailContent } from "./DepartmentDetailContent";
import {
  costFor,
  expectNoDeltaWhileCurrentHeld,
  FIRST,
} from "@/test/support/range-switch";
import { DepartmentDetailBody } from "./DepartmentDetailBody";

// Source: implementation-phases Phase 4.4 (four sections: header with
// DeltaBadge, sortable teams table via UsageTable, cost over time stacked by
// team via CostTrendChart groupBy "team", top users ranked list; "Tests:
// header stats calculation"; PeriodComparison "vs previous N days"); Data
// Model -- Zod Validation Schemas (`DepartmentDetailResponseSchema`); Rules
// 20.3 (per-user cost is estimated), 20.9/20.12 (no previous -> no badge,
// never 0), 40.4 and 60.12 (each section in its own Suspense + boundary),
// 60.24. Contract: `<DepartmentDetailContent id="dept-eng" />`, a client
// component; it reads the URL range, fetches `/api/departments/<id>` for the
// range and for `previousRange(range)` via `useDepartment`. Sections are
// `<section>` regions named "Teams breakdown", "Cost by team over time" and
// "Top users"; the header shows the department name as a heading and
// MetricCard groups "Total cost", "Tokens" and "Invocations".
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const PREVIOUS = previousRange(RANGE);
const URL_PARAMS = { searchParams: RANGE };
const SKELETON = '[data-slot="skeleton"]';
// Design System - Section states (T-P5S3): each empty sentence names the range.
const BETWEEN = betweenRange(RANGE);

const CURRENT: DepartmentDetailResponse = departmentDetailFixture({
  teamCount: 2,
  teams: [
    {
      teamId: "team-a",
      teamName: "Platform",
      departmentId: "dept-eng",
      departmentName: "Engineering",
      cost: 200,
      modelCost: 200,
      nonModelCost: 0,
      inputTokens: 300_000,
      outputTokens: 100_000,
      invocations: 400,
      serviceCount: 2,
      userCount: 3,
      taggedTokens: 0,
      totalTokens: 0,
    },
    {
      teamId: "team-b",
      teamName: "Research",
      departmentId: "dept-eng",
      departmentName: "Engineering",
      cost: 400,
      modelCost: 350,
      nonModelCost: 50,
      inputTokens: 700_000,
      outputTokens: 400_000,
      invocations: 800,
      serviceCount: 2,
      userCount: 3,
      taggedTokens: 0,
      totalTokens: 0,
    },
  ],
  teamTrend: [
    {
      date: "2026-01-19",
      teams: [
        { teamId: "team-a", cost: 90 },
        { teamId: "team-b", cost: 210 },
      ],
    },
    {
      date: "2026-01-20",
      teams: [
        { teamId: "team-a", cost: 110 },
        { teamId: "team-b", cost: 190 },
      ],
    },
  ],
  topUsers: [
    {
      userId: "alice",
      cost: 120,
      costEstimated: true,
      inputTokens: 100_000,
      outputTokens: 50_000,
      invocations: 100,
    },
    {
      userId: "bob",
      cost: 80,
      costEstimated: true,
      inputTokens: 60_000,
      outputTokens: 20_000,
      invocations: 60,
    },
  ],
});

const PREVIOUS_DETAIL = departmentDetailFixture({
  cost: 500,
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  invocations: 1_000,
});

const EMPTY = departmentDetailFixture({
  cost: 0,
  modelCost: 0,
  nonModelCost: 0,
  inputTokens: 0,
  outputTokens: 0,
  invocations: 0,
  teamCount: 0,
  topModel: null,
});

function detailFor(
  current: DepartmentDetailResponse = CURRENT,
  previous: DepartmentDetailResponse = PREVIOUS_DETAIL,
): (url: URL) => Response {
  return (url) =>
    apiResponse(
      departmentDetailBody(
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? previous
          : current,
      ),
    );
}

function params(urls: URL[]): Array<Record<string, string>> {
  return urls.map((u) => Object.fromEntries(u.searchParams));
}

function section(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

async function loaded() {
  await screen.findByRole("heading", { name: "Engineering" });
}

function rowNames(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.textContent ?? "");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DepartmentDetailContent -- requests", () => {
  it("fetches this department for the URL range and the period just before it", async () => {
    const stub = stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    await waitFor(() => {
      const r = params(stub.departmentDetailRequests());
      expect(r).toContainEqual(RANGE);
      expect(r).toContainEqual(PREVIOUS);
    });
    expect(
      stub
        .departmentDetailRequests()
        .every((u) => u.pathname === "/api/departments/dept-eng"),
    ).toBe(true);
  });

  it("URL-encodes the department id in the request path", async () => {
    const stub = stubApi({ departmentDetail: detailFor() });
    renderWithProviders(
      <DepartmentDetailContent id="dept/ops & co" />,
      URL_PARAMS,
    );

    await waitFor(() =>
      expect(stub.departmentDetailRequests().length).toBeGreaterThan(0),
    );
    expect(stub.departmentDetailRequests()[0]?.pathname).toBe(
      `/api/departments/${encodeURIComponent("dept/ops & co")}`,
    );
  });
});

describe("DepartmentDetailContent -- header", () => {
  it("shows the department name, total cost, tokens (input + output) and invocations", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(screen.getByRole("group", { name: "Total cost" })).toHaveTextContent(
      "$600.00",
    );
    expect(screen.getByRole("group", { name: "Tokens" })).toHaveTextContent(
      /1,500,000|1\.5M/,
    );
    expect(
      screen.getByRole("group", { name: "Invocations" }),
    ).toHaveTextContent(/1,200|1\.2K/);
  });

  it("shows the 'Bedrock service charges only' scope note in the page header, above the KPI row (Design System -- Department Detail Page, 2026-11-16; Data Model -- Dashboard impact (v1))", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const note = screen.getByText(/bedrock service charges only/i);
    const totalCost = screen.getByRole("group", { name: "Total cost" });
    expect(totalCost).not.toContainElement(note);
    expect(
      note.compareDocumentPosition(totalCost) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("leads with a breadcrumb 'Departments / <name>' whose first crumb links to the list with the date range carried (Design System -- Page frame; DPD-04)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    const link = within(crumbs).getByRole("link", { name: "Departments" });
    const href = new URL(link.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe("/dashboard/departments");
    expect(href.searchParams.get("dateFrom")).toBe(RANGE.dateFrom);
    expect(href.searchParams.get("dateTo")).toBe(RANGE.dateTo);
    expect(within(crumbs).getByText("Engineering")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("names the department with an h2 entity title; the page h1 stays in the top bar (Design System -- Page frame; DPD-04)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      screen.getByRole("heading", { level: 2, name: "Engineering" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });

  it("renders the PeriodComparison as a compact strip inside the KPI row, not as a separate block (Design System -- Department Detail Page)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const kpiRow = screen.getByRole("group", { name: "Total cost" })
      .parentElement as HTMLElement;
    expect(
      within(kpiRow).getByRole("group", { name: /period comparison/i }),
    ).toBeInTheDocument();
    expect(
      within(kpiRow).getByRole("group", { name: "Invocations" }),
    ).toBeInTheDocument();
  });

  it("shows a DeltaBadge per stat vs the previous period", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    // cost 600 vs 500 = +20.0%, tokens 1.5M vs 2M = -25.0%, calls 1200 vs 1000 = +20.0%
    expect(
      await within(
        screen.getByRole("group", { name: "Total cost" }),
      ).findByRole("img", {
        name: "Up 20.0% vs previous period",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Tokens" })).getByRole("img", {
        name: "Down 25.0% vs previous period",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Invocations" })).getByRole(
        "img",
        {
          name: "Up 20.0% vs previous period",
        },
      ),
    ).toBeInTheDocument();
  });

  it("shows the PeriodComparison with the caption from the range length (10 days)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const comparison = await screen.findByRole("group", {
      name: /period comparison/i,
    });
    expect(
      within(comparison).getByText("vs previous 10 days"),
    ).toBeInTheDocument();
    expect(within(comparison).getByText("$500.00")).toBeInTheDocument();
  });

  it("shows no badge when the previous request fails, and keeps the page without an alert", async () => {
    const ok = detailFor();
    stubApi({
      departmentDetail: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? apiError(500)
          : ok(url),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Total cost" }),
      ).toHaveTextContent("$600.00"),
    );
    expect(
      screen.queryByRole("img", { name: /vs previous period/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows no badge when the previous cost is 0", async () => {
    stubApi({
      departmentDetail: detailFor(
        CURRENT,
        departmentDetailFixture({
          cost: 0,
          inputTokens: 0,
          outputTokens: 0,
          invocations: 0,
        }),
      ),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      screen.queryByRole("img", { name: /vs previous period/ }),
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
  });
});

describe("DepartmentDetailContent -- teams table", () => {
  it("lists one row per team with its figures", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const table = within(section("Teams breakdown")).getByRole("table");
    const rows = rowNames(table);
    expect(rows).toHaveLength(2);
    expect(table).toHaveTextContent("Platform");
    expect(table).toHaveTextContent("Research");
    expect(table).toHaveTextContent("$400.00");
    expect(table).toHaveTextContent("$200.00");
  });

  it("starts sorted by cost descending and re-sorts when the Cost header is clicked", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();
    const table = within(section("Teams breakdown")).getByRole("table");

    expect(rowNames(table)[0]).toContain("Research");
    const cost = within(table).getByRole("columnheader", { name: /^Cost/ });
    expect(cost).toHaveAttribute("aria-sort", "descending");

    await userEvent.setup().click(within(cost).getByRole("button"));

    expect(cost).toHaveAttribute("aria-sort", "ascending");
    expect(rowNames(table)[0]).toContain("Platform");
  });

  it("shows an empty message and no table when the department has no teams", async () => {
    stubApi({
      departmentDetail: detailFor(departmentDetailFixture({ teams: [] })),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const region = section("Teams breakdown");
    expect(within(region).queryByRole("table")).not.toBeInTheDocument();
    // T-P5S3: an EmptyState, not a bare paragraph; T-P5S5: scope-safe text.
    expectEmptyState(`No teams with usage ${BETWEEN}`, region);
    expectScopeSafeEmptyText(region);
  });
});

describe("DepartmentDetailContent -- cost over time by team", () => {
  it("renders the stacked team trend chart", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      await within(section("Cost by team over time")).findByRole("img", {
        name: "Cost trend by team, stacked area chart",
      }),
    ).toBeInTheDocument();
  });

  it("shows the chart empty state, not an error, when there is no team trend", async () => {
    stubApi({
      departmentDetail: detailFor(departmentDetailFixture({ teamTrend: [] })),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const region = section("Cost by team over time");
    expect(
      await within(region).findByText(`No cost by team ${BETWEEN}`),
    ).toBeInTheDocument();
    // T-P5S3: the chart's empty is an EmptyState naming the range.
    expectEmptyState(`No cost by team ${BETWEEN}`, region);
    expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("DepartmentDetailContent -- top users", () => {
  it("lists users ranked in the API order with rank labels", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const region = section("Top users");
    const text = region.textContent ?? "";
    expect(text.indexOf("alice")).toBeGreaterThan(-1);
    expect(text.indexOf("alice")).toBeLessThan(text.indexOf("bob"));
    expect(within(region).getByText("Rank 1")).toBeInTheDocument();
    expect(within(region).getByText("Rank 2")).toBeInTheDocument();
    expect(region).toHaveTextContent("$120.00");
  });

  it("marks every user's cost as estimated (Rule 20.3)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      within(section("Top users")).getAllByText(/^Estimated$/i),
    ).toHaveLength(2);
  });

  it("shows an empty message when there are no users", async () => {
    stubApi({
      departmentDetail: detailFor(departmentDetailFixture({ topUsers: [] })),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expectEmptyState(`No users with usage ${BETWEEN}`, section("Top users"));
    expectScopeSafeEmptyText(section("Top users"));
  });
});

// Design System -- Layout, Panels and density (2026-11-16): every section is a
// Panel -- a card-surface region named by its heading (DPD-10; Rule 60.12).
describe("DepartmentDetailContent -- sections are Panels", () => {
  it.each(["Teams breakdown", "Cost by team over time", "Top users"])(
    "renders %s as a Panel region with a card-title heading",
    async (name) => {
      stubApi({ departmentDetail: detailFor() });
      renderWithProviders(
        <DepartmentDetailContent id="dept-eng" />,
        URL_PARAMS,
      );
      await loaded();

      const region = section(name);
      expect(region).toHaveAttribute("data-slot", "card");
      expect(
        within(region).getByRole("heading", { name, level: 2 }),
      ).toHaveAttribute("data-slot", "card-title");
    },
  );
});

describe("DepartmentDetailContent -- loading, empty, not found and errors", () => {
  it("shows skeletons and no alert while loading", () => {
    stubApi({ departmentDetail: NEVER });
    const view = renderWithProviders(
      <DepartmentDetailContent id="dept-eng" />,
      URL_PARAMS,
    );

    expect(view.container.querySelectorAll(SKELETON).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows one empty state, and no tables or alert, when the department has no rollups in range", async () => {
    stubApi({ departmentDetail: detailFor(EMPTY, EMPTY) });
    const view = renderWithProviders(
      <DepartmentDetailContent id="dept-eng" />,
      URL_PARAMS,
    );

    expect(await screen.findByText(`No usage ${BETWEEN}`)).toBeInTheDocument();
    expectEmptyState(`No usage ${BETWEEN}`);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(view.container.querySelectorAll(SKELETON)).toHaveLength(0);
  });

  it("shows a not-found message, without Retry, for an unknown department (404)", async () => {
    stubApi({
      departmentDetail: () =>
        apiError(404, "NOT_FOUND", "Department x not found"),
    });
    renderWithProviders(<DepartmentDetailContent id="x" />, URL_PARAMS);

    expect(
      await screen.findByText(/department not found/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /retry/i }),
    ).not.toBeInTheDocument();
  });

  it("shows an alert with Retry when the request fails, and recovers on Retry", async () => {
    let failing = true;
    const ok = detailFor();
    stubApi({ departmentDetail: (url) => (failing ? apiError(500) : ok(url)) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);

    const alerts = await screen.findAllByRole("alert");
    expect(alerts[0]).toHaveTextContent(/couldn.t load/i);

    failing = false;
    await userEvent.setup().click(
      within(alerts[0] as HTMLElement).getByRole("button", {
        name: /retry/i,
      }),
    );

    await loaded();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// Design System - Section states, T-P5S1: one read feeds every section, so the
// section that can fail on its own is the non-blocking previous period; it
// never costs the page its sections (Rule 40.4, 60.12).
describe("DepartmentDetailContent -- failure isolation (T-P5S1)", () => {
  it("a failing previous-period read leaves every section rendering, with no alert", async () => {
    const ok = detailFor();
    stubApi({
      departmentDetail: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? apiError(500)
          : ok(url),
    });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    for (const name of [
      "Teams breakdown",
      "Cost by team over time",
      "Top users",
    ]) {
      expect(section(name)).toBeInTheDocument();
    }
    expect(
      within(section("Teams breakdown")).getByRole("table"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// Design System -- Price missing (unit PM1), PM-D2 and PM-D3 / T-PM4, T-PM5: the
// Total cost KPI and a team's cost are sums ("incomplete" and the count); no
// change vs the previous period is shown for cost while it is incomplete
// (PM-D6); the cost-by-team chart carries its note.
describe("DepartmentDetailContent -- price missing (PM-D2, PM-D3, PM-D6, T-PM4, T-PM5)", () => {
  const FLAGGED: DepartmentDetailResponse = {
    ...CURRENT,
    priceMissingCount: 1,
    teams: [
      {
        ...(CURRENT.teams[1] as DepartmentDetailResponse["teams"][number]),
        priceMissingCount: 1,
      },
      CURRENT.teams[0] as DepartmentDetailResponse["teams"][number],
    ],
    teamTrend: [
      {
        date: "2026-01-20",
        teams: [{ teamId: "team-b", cost: 190, priceMissingCount: 1 }],
      },
    ],
  };

  it("Total cost shows the amount, 'incomplete' and the count, and no change for cost; tokens keep theirs", async () => {
    stubApi({ departmentDetail: detailFor(FLAGGED) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const total = screen.getByRole("group", { name: "Total cost" });
    expect(total).toHaveTextContent("$600.00");
    expect(total).toHaveTextContent("incomplete");
    expect(total).toHaveTextContent("1 model has no price today");
    expect(
      within(total).queryByRole("img", { name: /vs previous period/ }),
    ).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Cost" })).queryByRole("img", {
        name: /vs previous period/,
      }),
    ).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Tokens" })).getByRole("img", {
        name: /vs previous period/,
      }),
    ).toBeVisible();
  });

  it("marks only the flagged team's cost in the teams table as incomplete", async () => {
    stubApi({ departmentDetail: detailFor(FLAGGED) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const table = within(section("Teams breakdown")).getByRole("table");
    const rows = within(table).getAllByRole("row");
    const research = rows.find((r) => r.textContent?.includes("Research"));
    const platform = rows.find((r) => r.textContent?.includes("Platform"));
    expect(research).toHaveTextContent("incomplete");
    expect(platform).not.toHaveTextContent("incomplete");
  });

  it("shows the chart note on the cost-by-team chart", async () => {
    stubApi({ departmentDetail: detailFor(FLAGGED) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      await within(section("Cost by team over time")).findByText(
        "A model with no price today has no point in this chart.",
        {},
        { timeout: 5000 },
      ),
    ).toBeVisible();
  });
});

// Coordinator ruling 2026-12-02 (PM1 review, W7; PM-D3 strict): a team's point
// is absent on a day it has a flagged model, so the teamTrend itself carries no
// flag; the chart note still shows from the department's count.
describe("DepartmentDetailContent -- team trend with a flagged day (W7, PM-D3)", () => {
  it("shows the chart note when a team has no point on the flagged day", async () => {
    const gap: DepartmentDetailResponse = {
      ...CURRENT,
      priceMissingCount: 1,
      teamTrend: [
        {
          date: "2026-01-19",
          teams: [
            { teamId: "team-a", cost: 90 },
            { teamId: "team-b", cost: 210 },
          ],
        },
        { date: "2026-01-20", teams: [{ teamId: "team-a", cost: 110 }] },
      ],
    };
    stubApi({ departmentDetail: detailFor(gap) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    expect(
      await within(section("Cost by team over time")).findByText(
        "A model with no price today has no point in this chart.",
        {},
        { timeout: 5000 },
      ),
    ).toBeVisible();
  });

  it("shows no note when the department has no flagged model", async () => {
    stubApi({ departmentDetail: detailFor(CURRENT) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();
    await within(section("Cost by team over time")).findByRole("img", {
      name: /Cost trend by team/,
    });
    expect(
      within(section("Cost by team over time")).queryByText(
        /has no point in this chart/,
      ),
    ).toBeNull();
  });
});

// Design System -- Department Detail Page (DTL1): each team name in the teams
// breakdown links to /dashboard/teams/<encoded id> and carries the URL date
// range, as Cost by team does (withDateRange).
describe("DepartmentDetailContent -- Design System -- Department Detail Page (DTL1) team links", () => {
  const ODD_ID = "team/x & y";
  const withOddTeam = departmentDetailFixture({
    teamCount: 2,
    teams: [
      ...CURRENT.teams.slice(0, 1),
      { ...CURRENT.teams[1]!, teamId: ODD_ID, teamName: "Odd Team" },
    ],
  });

  function hrefOf(name: string): URL {
    const link = within(section("Teams breakdown")).getByRole("link", {
      name,
    });
    return new URL(link.getAttribute("href") ?? "", "http://localhost");
  }

  it("links each team name to its detail page with the URL range kept", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    for (const [name, id] of [
      ["Platform", "team-a"],
      ["Research", "team-b"],
    ] as const) {
      const href = hrefOf(name);
      expect(href.pathname).toBe(`/dashboard/teams/${id}`);
      expect(href.searchParams.get("dateFrom")).toBe(RANGE.dateFrom);
      expect(href.searchParams.get("dateTo")).toBe(RANGE.dateTo);
    }
  });

  it("URL-encodes a team id that needs it", async () => {
    stubApi({ departmentDetail: detailFor(withOddTeam) });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, URL_PARAMS);
    await loaded();

    const link = within(section("Teams breakdown")).getByRole("link", {
      name: "Odd Team",
    });
    expect(link.getAttribute("href")).toMatch(
      new RegExp(`^/dashboard/teams/${encodeURIComponent(ODD_ID)}\\?`),
    );
  });

  it("carries a different custom from/to range unchanged", async () => {
    const custom = { dateFrom: "2026-02-01", dateTo: "2026-02-14" };
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />, {
      searchParams: custom,
    });
    await loaded();

    const href = hrefOf("Platform");
    expect(href.searchParams.get("dateFrom")).toBe(custom.dateFrom);
    expect(href.searchParams.get("dateTo")).toBe(custom.dateTo);
  });

  it("adds no range params when the URL has none (default preset)", async () => {
    stubApi({ departmentDetail: detailFor() });
    renderWithProviders(<DepartmentDetailContent id="dept-eng" />);
    await loaded();

    expect(
      within(section("Teams breakdown"))
        .getByRole("link", { name: "Platform" })
        .getAttribute("href"),
    ).toBe("/dashboard/teams/team-a");
  });
});

// Source: implementation-phases Performance and caching, T-PF2-3 (blocker B2);
// Design System — Caching Strategy, "PERF-2 agent decisions".
describe("DepartmentDetailBody -- placeholder data (T-PF2-3)", () => {
  it("T-PF2-3: shows no delta while the current range is placeholder and only the previous range has resolved", async () => {
    stubApi({
      departmentDetail: (url) =>
        apiResponse(
          departmentDetailBody(departmentDetailFixture({ cost: costFor(url) })),
        ),
    });
    const ui = (range: typeof FIRST) => (
      <DepartmentDetailBody id="dept-eng" range={range} urlRange={{}} />
    );
    const view = renderWithProviders(ui(FIRST));
    await expectNoDeltaWhileCurrentHeld(view, ui, "/api/departments/");
  });
});
