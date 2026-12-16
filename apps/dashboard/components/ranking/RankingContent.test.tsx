import type { RankingRow, RankingTab } from "@llm-usage-lens/shared";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OnUrlUpdateFunction } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inclusiveSpanDays, previousRange } from "@/lib/date-range";
import {
  apiError,
  apiResponse,
  NEVER,
  rankingBody,
  rankingRowFixture,
  stubApi,
} from "@/test/fakes/api-stubs";
import { expectEmptyState } from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";
import {
  betweenRange,
  expectScopeSafeEmptyText,
} from "@/test/support/usage-empty-states";

import { RankingContent } from "./RankingContent";
import {
  costFor,
  expectNoDeltaWhileCurrentHeld,
  FIRST,
} from "@/test/support/range-switch";
import { primaryQueryFor } from "@/lib/query/prefetch";
import { RankingBody } from "./RankingBody";

// Source: implementation-phases Phase 4.2 (tasks and Verify: "all 4 tabs load,
// sorting works, model filter updates results, CSV exports correctly"); Design
// System — Ranking Page and Component Inventory (EmptyState, Skeleton,
// CostEstimateIndicator); Data Model — RankingResponse / RankingQuery; Rules
// 20.3, 20.9, 20.12, 40.4, 60.12, 60.24. The page body is exercised through the
// real hooks, fetchApi and nuqs with a stubbed same-origin fetch.
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const PREVIOUS = previousRange(RANGE);
const URL_PARAMS = { searchParams: RANGE };
// Design System - Section states (T-P5S3): the empty sentence names the range.
const EMPTY_TITLE = `No usage ${betweenRange(RANGE)}`;

const SKELETON = '[data-slot="skeleton"]';

const row = rankingRowFixture;

// Costs sum to 1000, so % of Total reads 60.0 / 30.0 / 6.0 / 4.0. Invocation
// order (Data Science, Engineering, Legal, Marketing) differs from cost order
// in both directions so a re-sort is visible.
const DEPARTMENTS: RankingRow[] = [
  row({
    id: "dept-eng",
    name: "Engineering",
    cost: 600,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    invocations: 1_200,
  }),
  row({
    id: "dept-data",
    name: "Data Science",
    cost: 300,
    inputTokens: 400_000,
    outputTokens: 200_000,
    invocations: 2_500,
  }),
  row({
    id: "dept-mkt",
    name: "Marketing",
    cost: 60,
    inputTokens: 50_000,
    outputTokens: 20_000,
    invocations: 300,
  }),
  row({
    id: "dept-legal",
    name: "Legal",
    cost: 40,
    inputTokens: 30_000,
    outputTokens: 10_000,
    invocations: 800,
  }),
];

// Engineering +20.0%, Data Science -50.0%, Marketing has no previous match,
// Legal's previous cost is 0 (Rule 20.12: both show "—", never 0%).
const PREVIOUS_DEPARTMENTS: RankingRow[] = [
  row({ id: "dept-eng", name: "Engineering", cost: 500 }),
  row({ id: "dept-data", name: "Data Science", cost: 600 }),
  row({ id: "dept-legal", name: "Legal", cost: 0 }),
];

const NAMES = DEPARTMENTS.map((r) => r.name);

type TabData = { current: RankingRow[]; previous: RankingRow[] };

// Serves `current` for the URL's range and `previous` for the period just
// before it, echoing the requested tab like the real route does.
function rankingFor(
  data: Partial<Record<RankingTab, TabData>> = {},
): (url: URL) => Response {
  const byTab: Record<RankingTab, TabData> = {
    departments: { current: DEPARTMENTS, previous: PREVIOUS_DEPARTMENTS },
    teams: { current: [], previous: [] },
    services: { current: [], previous: [] },
    users: { current: [], previous: [] },
    ...data,
  };
  return (url) => {
    const tab = (url.searchParams.get("tab") ?? "departments") as RankingTab;
    const isPrevious = url.searchParams.get("dateFrom") === PREVIOUS.dateFrom;
    const rows = isPrevious ? byTab[tab].previous : byTab[tab].current;
    return apiResponse(rankingBody(tab, rows));
  };
}

function requestParams(urls: URL[]): Array<Record<string, string>> {
  return urls.map((url) => Object.fromEntries(url.searchParams));
}

async function loadedTable(): Promise<HTMLElement> {
  return screen.findByRole("table");
}

function dataRows(table: HTMLElement): HTMLElement[] {
  return within(table)
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("cell").length > 0);
}

function orderedNames(table: HTMLElement, known: string[] = NAMES): string[] {
  return dataRows(table).map(
    (r) => known.find((name) => r.textContent?.includes(name)) ?? "?",
  );
}

function rowFor(table: HTMLElement, name: string): HTMLElement {
  const found = dataRows(table).find((r) => r.textContent?.includes(name));
  if (!found) throw new Error(`no table row for "${name}"`);
  return found;
}

function header(name: RegExp): HTMLElement {
  return screen.getByRole("columnheader", { name });
}

function hasRankLabel(r: HTMLElement, rank: number): boolean {
  return (
    within(r).queryByLabelText(`Rank ${rank}`) !== null ||
    within(r).queryByText(`Rank ${rank}`) !== null
  );
}

// "Estimated" may be visible text, an aria-label or a title (a tooltip trigger).
function estimatedMarkers(root: HTMLElement): Element[] {
  const pattern = /estimated/i;
  return [...root.querySelectorAll("*")].filter(
    (el) =>
      pattern.test(el.getAttribute("aria-label") ?? "") ||
      pattern.test(el.getAttribute("title") ?? "") ||
      (el.children.length === 0 && pattern.test(el.textContent ?? "")),
  );
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("RankingContent — tabs", () => {
  it("renders Departments, Teams, Services and Users tabs with Departments selected by default", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(
      screen.getAllByRole("tab").map((tab) => tab.textContent?.trim()),
    ).toEqual(["Departments", "Teams", "Services", "Users"]);
    expect(screen.getByRole("tab", { name: "Departments" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Teams" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await loadedTable();
  });

  it("requests the current and previous range with tab, limit=100 and no model for 'all'", async () => {
    const stub = stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    await waitFor(() => {
      const requests = requestParams(stub.rankingRequests());
      expect(requests).toContainEqual(
        expect.objectContaining({
          ...RANGE,
          tab: "departments",
          limit: "100",
        }),
      );
      expect(requests).toContainEqual(
        expect.objectContaining({
          ...PREVIOUS,
          tab: "departments",
          limit: "100",
        }),
      );
    });
    for (const request of requestParams(stub.rankingRequests())) {
      expect(request).not.toHaveProperty("model");
    }
  });

  it("falls back to the last 30 days when the URL carries no usable range", async () => {
    const stub = stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />);
    await loadedTable();

    const spans = requestParams(stub.rankingRequests()).map((request) =>
      inclusiveSpanDays({
        dateFrom: request.dateFrom ?? "",
        dateTo: request.dateTo ?? "",
      }),
    );
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans.every((span) => span === 30)).toBe(true);
  });

  it("switching tab persists it in the URL and requests that tab", async () => {
    const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();
    const stub = stubApi({
      ranking: rankingFor({
        teams: {
          current: [row({ id: "team-platform", name: "Platform", cost: 80 })],
          previous: [],
        },
      }),
    });
    renderWithProviders(<RankingContent />, { ...URL_PARAMS, onUrlUpdate });
    await loadedTable();

    await userEvent.setup().click(screen.getByRole("tab", { name: "Teams" }));

    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("tab")).toBe(
        "teams",
      ),
    );
    expect(screen.getByRole("tab", { name: "Teams" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Platform")).toBeInTheDocument();
    expect(screen.queryByText("Engineering")).not.toBeInTheDocument();
    const requests = requestParams(stub.rankingRequests());
    expect(requests).toContainEqual(
      expect.objectContaining({ ...RANGE, tab: "teams", limit: "100" }),
    );
    expect(requests).toContainEqual(
      expect.objectContaining({ ...PREVIOUS, tab: "teams", limit: "100" }),
    );
  });

  it("opens on the tab named in the URL", async () => {
    const stub = stubApi({
      ranking: rankingFor({
        users: {
          current: [row({ id: "u1", name: "Alice Nguyen", cost: 10 })],
          previous: [],
        },
      }),
    });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, tab: "users" },
    });

    expect(await screen.findByText("Alice Nguyen")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Users" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      requestParams(stub.rankingRequests()).every((r) => r.tab === "users"),
    ).toBe(true);
  });

  it("treats an unknown tab in the URL as Departments", async () => {
    const stub = stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, tab: "bogus" },
    });
    await loadedTable();

    expect(screen.getByRole("tab", { name: "Departments" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      requestParams(stub.rankingRequests()).every(
        (r) => r.tab === "departments",
      ),
    ).toBe(true);
  });
});

describe("RankingContent — model filter", () => {
  it("shows the model named in the URL and sends it with both requests", async () => {
    const stub = stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, model: "claude-opus" },
    });
    await loadedTable();

    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
      "Claude Opus",
    );
    await waitFor(() => {
      const requests = requestParams(stub.rankingRequests());
      expect(requests).toContainEqual(
        expect.objectContaining({ ...RANGE, model: "claude-opus" }),
      );
      expect(requests).toContainEqual(
        expect.objectContaining({ ...PREVIOUS, model: "claude-opus" }),
      );
    });
  });

  it("defaults to All models and treats an unknown model in the URL as 'all'", async () => {
    const stub = stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, model: "bogus" },
    });
    await loadedTable();

    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
      "All models",
    );
    for (const request of requestParams(stub.rankingRequests())) {
      expect(request).not.toHaveProperty("model");
    }
  });

  // WCAG 2.4.3 (focus order); Design System -- Ranking Page (one-row toolbar).
  // Review round 1 B1: choosing a model must not unmount the focused trigger
  // while the next request is pending.
  it("keeps keyboard focus on the Model trigger while the next request is pending", async () => {
    const current = rankingFor();
    stubApi({
      ranking: (url) =>
        url.searchParams.has("model") ? NEVER() : current(url),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();
    const user = userEvent.setup();

    screen.getByRole("combobox", { name: "Model" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: "All models" });
    await user.keyboard("{ArrowDown}{Enter}");

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Model" }),
      ).not.toHaveTextContent("All models"),
    );
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveFocus();
  });
});

// Round 2 B1b: a selection change must not leave the previous selection's rows
// on screen as if they were the new one. Source: Design System -- States /
// Loading (a pending section shows a skeleton or a busy region, never stale
// data under new labels); WCAG 2.4.3 (focus order); Rule 60.24 (deferred
// promises, no timers).
describe("RankingContent — pending state after a selection change (Design System - States / Loading; WCAG 2.4.3)", () => {
  type Pending = { url: URL; resolve: (rows: RankingRow[]) => void };

  // Serves the default data until `held` matches, then parks that request
  // until the test resolves it.
  function holdWhen(held: (url: URL) => boolean) {
    const current = rankingFor();
    const pending: Pending[] = [];
    stubApi({
      ranking: (url) => {
        if (!held(url)) return current(url);
        const tab = (url.searchParams.get("tab") ??
          "departments") as RankingTab;
        return new Promise<Response>((resolve) => {
          pending.push({
            url,
            resolve: (rows) => resolve(apiResponse(rankingBody(tab, rows))),
          });
        });
      },
    });
    return pending;
  }

  async function chooseFirstModel(user: ReturnType<typeof userEvent.setup>) {
    screen.getByRole("combobox", { name: "Model" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: "All models" });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Model" }),
      ).not.toHaveTextContent("All models"),
    );
  }

  // Old rows may stay mounted only inside a busy region; otherwise they go.
  function expectPendingPresentation(container: HTMLElement) {
    const table = screen.queryByRole("table");
    if (table) {
      expect(table.closest('[aria-busy="true"]')).not.toBeNull();
    } else {
      expect(screen.queryByText("Engineering")).not.toBeInTheDocument();
      expect(container.querySelectorAll(SKELETON).length).toBeGreaterThan(0);
    }
  }

  function expectExportUnavailable() {
    const exportButton = screen.queryByRole("button", { name: /export csv/i });
    if (exportButton) expect(exportButton).toBeDisabled();
  }

  it("marks the old rows busy (or swaps in skeleton rows) and disables Export CSV while a model change is pending", async () => {
    const pending = holdWhen((url) => url.searchParams.has("model"));
    const view = renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    await chooseFirstModel(userEvent.setup());
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));

    expectPendingPresentation(view.container);
    expectExportUnavailable();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveFocus();
  });

  it("marks the old rows busy (or swaps in skeleton rows) and disables Export CSV while a tab change is pending", async () => {
    const pending = holdWhen((url) => url.searchParams.get("tab") === "teams");
    const view = renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    await userEvent.setup().click(screen.getByRole("tab", { name: "Teams" }));
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));

    expectPendingPresentation(view.container);
    expectExportUnavailable();
  });

  it("keeps focus on the Model trigger when the next result is empty (rows to empty transition)", async () => {
    const pending = holdWhen((url) => url.searchParams.has("model"));
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    await chooseFirstModel(userEvent.setup());
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    await act(async () => {
      for (const request of pending) request.resolve([]);
    });

    expect(await screen.findByText(EMPTY_TITLE)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveFocus();
  });

  it("shows no trend from the old selection's previous period while the new previous period is pending", async () => {
    const pending = holdWhen((url) => url.searchParams.has("model"));
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();
    await waitFor(() =>
      expect(
        within(rowFor(table, "Engineering")).getByRole("img", {
          name: "Up 20.0% vs previous period",
        }),
      ).toBeInTheDocument(),
    );

    await chooseFirstModel(userEvent.setup());
    await waitFor(() => expect(pending.length).toBeGreaterThan(1));

    // Only the new current range answers; its previous range stays pending.
    await act(async () => {
      for (const request of pending) {
        if (request.url.searchParams.get("dateFrom") === RANGE.dateFrom) {
          request.resolve(DEPARTMENTS);
        }
      }
    });

    const loaded = await loadedTable();
    expect(
      within(loaded).queryByRole("img", { name: /vs previous period/ }),
    ).not.toBeInTheDocument();
    expect(rowFor(loaded, "Engineering").lastElementChild).toHaveTextContent(
      "—",
    );
  });
});

describe("RankingContent — table", () => {
  it("shows Rank, Name, Cost, Input Tokens, Output Tokens, Invocations, % of Total and Trend columns", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent?.trim()),
    ).toEqual([
      "Rank",
      "Name",
      "Cost",
      "Input Tokens",
      "Output Tokens",
      "Invocations",
      "% of Total",
      "Trend",
    ]);
  });

  it("lists rows by cost descending, ranks them and marks Cost as the sorted column", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    expect(orderedNames(table)).toEqual([
      "Engineering",
      "Data Science",
      "Marketing",
      "Legal",
    ]);
    expect(header(/^Cost/)).toHaveAttribute("aria-sort", "descending");
    expect(hasRankLabel(rowFor(table, "Engineering"), 1)).toBe(true);
    expect(hasRankLabel(rowFor(table, "Data Science"), 2)).toBe(true);
    expect(hasRankLabel(rowFor(table, "Marketing"), 3)).toBe(true);
    expect(rowFor(table, "Legal").firstElementChild).toHaveTextContent("4");
  });

  // Design System -- Responsive Tables ("all columns", no horizontal scroll from
  // md up) and UX Standards (abbreviated large numbers, "$12.5K"): the table may
  // show either the full figure or a compact one, so both are accepted here. The
  // CSV stays raw (see "CSV export") and the cards keep the full figures.
  it("formats cost as USD and counts as full or abbreviated figures", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    const cells = within(rowFor(table, "Engineering"))
      .getAllByRole("cell")
      .map((cell) => cell.textContent?.trim() ?? "");
    const [, , cost, input, output, invocations] = cells;
    expect(cost).toMatch(/^\$600(\.00)?$/);
    expect(input).toMatch(/^(1,000,000|1(\.0)?\s?M)$/);
    expect(output).toMatch(/^(500,000|500(\.0)?\s?K)$/);
    expect(invocations).toMatch(/^(1,200|1\.2\s?K)$/);
  });

  it("computes % of Total as the row's cost over the sum of the returned rows", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    const expected: Record<string, [string, number]> = {
      Engineering: ["60.0%", 60],
      "Data Science": ["30.0%", 30],
      Marketing: ["6.0%", 6],
      Legal: ["4.0%", 4],
    };
    for (const [name, [text, value]] of Object.entries(expected)) {
      const r = rowFor(table, name);
      expect(within(r).getByText(text)).toBeInTheDocument();
      const meter = r.querySelector('[role="meter"], [role="progressbar"]');
      expect(meter).not.toBeNull();
      expect(Number(meter?.getAttribute("aria-valuenow"))).toBeCloseTo(
        value,
        1,
      );
    }
  });

  it("shows each row's change vs the previous period and '—' when there is no usable previous cost", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    await waitFor(() =>
      expect(
        within(rowFor(table, "Engineering")).getByRole("img", {
          name: "Up 20.0% vs previous period",
        }),
      ).toBeInTheDocument(),
    );
    expect(
      within(rowFor(table, "Data Science")).getByRole("img", {
        name: "Down 50.0% vs previous period",
      }),
    ).toBeInTheDocument();

    for (const name of ["Marketing", "Legal"]) {
      const r = rowFor(table, name);
      expect(r.lastElementChild).toHaveTextContent("—");
      expect(r.lastElementChild).not.toHaveTextContent("%");
      expect(
        within(r).queryByRole("img", { name: /vs previous period/ }),
      ).not.toBeInTheDocument();
      expect(r.textContent).not.toMatch(/NaN|Infinity/);
    }
  });

  it("matches previous-period rows by id, not by name", async () => {
    stubApi({
      ranking: rankingFor({
        departments: {
          current: DEPARTMENTS,
          previous: [
            row({ id: "dept-eng", name: "Eng (old name)", cost: 500 }),
          ],
        },
      }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    expect(
      await within(rowFor(table, "Engineering")).findByRole("img", {
        name: "Up 20.0% vs previous period",
      }),
    ).toBeInTheDocument();
  });

  it("keeps the table intact when the previous-period request fails", async () => {
    const current = rankingFor();
    const stub = stubApi({
      ranking: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? apiError(500)
          : current(url),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    await waitFor(() =>
      expect(
        requestParams(stub.rankingRequests()).some(
          (r) => r.dateFrom === PREVIOUS.dateFrom,
        ),
      ).toBe(true),
    );
    await flushPromises();

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(orderedNames(table)).toEqual(NAMES);
    for (const r of dataRows(table)) {
      expect(r.lastElementChild).toHaveTextContent("—");
    }
  });

  it("does not wait for the previous period before showing the table", async () => {
    const current = rankingFor();
    stubApi({
      ranking: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? NEVER()
          : current(url),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    expect(orderedNames(table)).toEqual(NAMES);
    expect(rowFor(table, "Engineering").lastElementChild).toHaveTextContent(
      "—",
    );
  });

  it("flags estimated costs on the users tab but not when costs are exact", async () => {
    stubApi({
      ranking: rankingFor({
        users: {
          current: [
            row({
              id: "u1",
              name: "Alice Nguyen",
              cost: 10,
              costEstimated: true,
            }),
            row({ id: "u2", name: "Bob Okafor", cost: 5, costEstimated: true }),
          ],
          previous: [],
        },
      }),
    });
    const view = renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, tab: "users" },
    });
    const usersTable = await loadedTable();
    expect(estimatedMarkers(usersTable).length).toBeGreaterThan(0);
    view.unmount();

    renderWithProviders(<RankingContent />, URL_PARAMS);
    const departmentsTable = await loadedTable();
    expect(estimatedMarkers(departmentsTable)).toHaveLength(0);
  });
});

describe("RankingContent — sorting, paging, search and columns", () => {
  it("re-sorts rows and updates aria-sort when a header is clicked", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();
    const user = userEvent.setup();

    await user.click(within(header(/^Cost/)).getByRole("button"));
    expect(header(/^Cost/)).toHaveAttribute("aria-sort", "ascending");
    expect(orderedNames(table)).toEqual([
      "Legal",
      "Marketing",
      "Data Science",
      "Engineering",
    ]);

    await user.click(within(header(/^Invocations/)).getByRole("button"));
    expect(header(/^Cost/)).toHaveAttribute("aria-sort", "none");
    const direction = header(/^Invocations/).getAttribute("aria-sort");
    expect(["ascending", "descending"]).toContain(direction);
    expect(orderedNames(table)).toEqual(
      direction === "ascending"
        ? ["Marketing", "Legal", "Engineering", "Data Science"]
        : ["Data Science", "Engineering", "Legal", "Marketing"],
    );
  });

  it("pages at 20 rows with Previous/Next", async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      row({
        id: `dept-${i}`,
        name: `Dept ${String(i + 1).padStart(2, "0")}`,
        cost: 1000 - i,
      }),
    );
    stubApi({
      ranking: rankingFor({ departments: { current: many, previous: [] } }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    expect(dataRows(table)).toHaveLength(20);
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /next/i }));

    expect(dataRows(table)).toHaveLength(5);
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(within(table).getByText("Dept 25")).toBeInTheDocument();
  });

  it("filters rows by name after the debounce and keeps % of Total relative to all returned rows", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText(/search/i), {
      target: { value: "eng" },
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(orderedNames(table)).toEqual(["Engineering"]);
    expect(
      within(rowFor(table, "Engineering")).getByText("60.0%"),
    ).toBeInTheDocument();
  });

  it("hides a column from the Columns menu", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Columns" }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Invocations" }),
    );

    expect(
      screen.queryByRole("columnheader", { name: /Invocations/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /^Cost/ })).toBeVisible();
  });
});

describe("RankingContent — CSV export", () => {
  it("downloads the current sorted rows as ranking-<tab>-<dateFrom>-<dateTo>.csv with raw numbers", async () => {
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:ranking-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function click(this: HTMLAnchorElement) {
        downloads.push(this.download);
      },
    );
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();
    const user = userEvent.setup();

    await user.click(within(header(/^Cost/)).getByRole("button"));
    await user.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(downloads).toEqual([
      `ranking-departments-${RANGE.dateFrom}-${RANGE.dateTo}.csv`,
    ]);
    expect(blobs).toHaveLength(1);
    expect(blobs[0]?.type).toMatch(/^text\/csv/);
    const lines = (await blobs[0]?.text())
      ?.split(/\r?\n/)
      .filter((line) => line.length > 0);
    expect(lines).toHaveLength(5);
    const columns = (lines?.[0] ?? "").split(",");
    for (const name of ["Name", "Cost", "Input Tokens", "Invocations"]) {
      expect(columns).toContain(name);
    }
    const first = (lines?.[1] ?? "").split(",");
    expect(first[columns.indexOf("Name")]).toBe("Legal");
    expect(Number(first[columns.indexOf("Cost")])).toBe(40);
    expect(first[columns.indexOf("Input Tokens")]).toMatch(/^\d+$/);
    expect(Number(first[columns.indexOf("Input Tokens")])).toBe(30_000);
    expect((lines?.[4] ?? "").split(",")[columns.indexOf("Name")]).toBe(
      "Engineering",
    );
  });

  // Display formatting may abbreviate large numbers; the export never does.
  it("keeps large cost and token values as raw numbers, never abbreviated", async () => {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:ranking-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    stubApi({
      ranking: rankingFor({
        departments: {
          current: [
            row({
              id: "dept-big",
              name: "Enterprise Platform Engineering",
              cost: 123456.78,
              inputTokens: 98765432,
              outputTokens: 87654321,
              invocations: 12345678,
            }),
          ],
          previous: [],
        },
      }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Export CSV" }));

    const lines = (await blobs[0]?.text())
      ?.split(/\r?\n/)
      .filter((line) => line.length > 0);
    const columns = (lines?.[0] ?? "").split(",");
    const first = (lines?.[1] ?? "").split(",");
    expect(first[columns.indexOf("Cost")]).toBe("123456.78");
    expect(first[columns.indexOf("Input Tokens")]).toBe("98765432");
    expect(first[columns.indexOf("Output Tokens")]).toBe("87654321");
    expect(first[columns.indexOf("Invocations")]).toBe("12345678");
  });
});

// The ranking table is the shared UsageTable, with the CSV export supplied
// through its toolbar slot -- not a second table implementation (Design System
// -- Component Inventory, `UsageTable`, `ExportButton`).
describe("RankingContent — shared UsageTable", () => {
  it("renders exactly one UsageTable whose toolbar holds search, Columns and Export CSV above the table", async () => {
    stubApi({ ranking: rankingFor() });
    const view = renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    const roots = view.container.querySelectorAll('[data-slot="usage-table"]');
    expect(roots).toHaveLength(1);
    const root = roots[0] as HTMLElement;
    expect(root.contains(table)).toBe(true);
    const columns = within(root).getByRole("button", { name: "Columns" });
    const exportCsv = within(root).getByRole("button", { name: "Export CSV" });
    expect(within(root).getByLabelText(/search/i)).toBeInTheDocument();

    let toolbar: Element | null = exportCsv;
    while (toolbar && !toolbar.contains(columns))
      toolbar = toolbar.parentElement;
    expect(toolbar).not.toBeNull();
    expect(toolbar?.contains(table)).toBe(false);
  });
});

// Design System -- Responsive Tables: below md (768px) each row is a card; the
// controls, including Export CSV, stay available.
describe("RankingContent — mobile card layout (viewport below 768px)", () => {
  const originalWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 375,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: originalWidth,
    });
  });

  it("shows each department as a card, in cost order, and no table", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    const list = await screen.findByRole("list", { name: "Cost ranking" });
    const cards = within(list).getAllByRole("listitem");

    expect(
      cards.map(
        (card) =>
          NAMES.find((name) => (card.textContent ?? "").includes(name)) ?? "?",
      ),
    ).toEqual(["Engineering", "Data Science", "Marketing", "Legal"]);
    expect((cards[0]?.textContent ?? "").trimStart()).toMatch(/^Engineering/);
    expect(cards[0]).toHaveTextContent("$600.00");
    expect(cards[0]?.textContent).toMatch(/Invocations\W*1,200/);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  // Design System -- Responsive Tables (amended 2026-11-16): the Columns toggle
  // is hidden in card-list mode; search, Export CSV and Sort stay.
  it("keeps search, Export CSV and a Sort control available, without the Columns toggle", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await screen.findByRole("list", { name: "Cost ranking" });

    expect(screen.getByLabelText(/search/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Columns" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Export CSV" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /sort/i })).toBeInTheDocument();
  });

  it("still exports every row, with the table's columns, from the cards layout", async () => {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:ranking-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await screen.findByRole("list", { name: "Cost ranking" });

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Export CSV" }));

    expect(blobs).toHaveLength(1);
    const lines = (await blobs[0]?.text())
      ?.split(/\r?\n/)
      .filter((line) => line.length > 0);
    expect(lines).toHaveLength(5);
    const columns = (lines?.[0] ?? "").split(",");
    expect(columns).toContain("Input Tokens");
    expect((lines?.[1] ?? "").split(",")[columns.indexOf("Name")]).toBe(
      "Engineering",
    );
  });
});

// Data Model spec -- Non-model cost is account-level only: `nonModel` has no
// byUser / byService breakdown, so the user and service views exclude it and
// "show a 'model usage only' note so the gap is not mistaken for missing data".
// Department and team totals use rollup `cost`, which includes nonModel, so
// those tabs carry no note.
describe("RankingContent — 'model usage only' note", () => {
  const NOTE = /model usage only/i;
  const ATTRIBUTED_TABS = ["users", "services"] as const;
  const ROLLUP_TABS = ["departments", "teams"] as const;

  const POPULATED = {
    users: {
      current: [row({ id: "u1", name: "Alice Nguyen", cost: 10 })],
      previous: [],
    },
    services: {
      current: [row({ id: "s1", name: "chatbot", cost: 10 })],
      previous: [],
    },
    teams: {
      current: [row({ id: "t1", name: "Platform", cost: 10 })],
      previous: [],
    },
  };

  // The element that holds the explanation: the nearest ancestor of the note's
  // headline that also names guardrail and provisioned charges, without having
  // swallowed the tab strip or the table.
  function explanation(): HTMLElement {
    const [headline] = screen.getAllByText(NOTE);
    let el: HTMLElement | null = headline ?? null;
    while (
      el &&
      !(
        /guardrail/i.test(el.textContent ?? "") &&
        /provisioned/i.test(el.textContent ?? "")
      )
    ) {
      el = el.parentElement;
    }
    if (!el) throw new Error("no element explains guardrail and provisioned");
    return el;
  }

  it.each(ATTRIBUTED_TABS)(
    "shows a visible 'model usage only' note above the %s table",
    async (tab) => {
      stubApi({ ranking: rankingFor({ [tab]: POPULATED[tab] }) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab },
      });
      const table = await loadedTable();

      const [note] = await screen.findAllByText(NOTE);
      if (!note) throw new Error("no 'model usage only' note");
      expect(note).toBeVisible();
      expect(
        note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );

  it.each(ATTRIBUTED_TABS)(
    "explains on the %s tab that guardrail and provisioned charges are not attributed to users or services",
    async (tab) => {
      stubApi({ ranking: rankingFor({ [tab]: POPULATED[tab] }) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab },
      });
      await loadedTable();
      await screen.findAllByText(NOTE);

      const region = explanation();
      expect(region).toBeVisible();
      expect(region.textContent).toMatch(/guardrail/i);
      expect(region.textContent).toMatch(/provisioned/i);
      expect(region.textContent).toMatch(/users?/i);
      expect(region.textContent).toMatch(/services?/i);
      expect(within(region).queryByRole("tablist")).not.toBeInTheDocument();
      expect(within(region).queryByRole("table")).not.toBeInTheDocument();
    },
  );

  // Data Model spec -- Non-Model Charges: `nonModel` covers Guardrails,
  // Provisioned Throughput, model storage, Custom Model Import, Knowledge Bases
  // and more, so the note names the category rather than listing only two.
  it.each(ATTRIBUTED_TABS)(
    "names the broader 'non-model charges' category on the %s tab and still cites guardrail and provisioned",
    async (tab) => {
      stubApi({ ranking: rankingFor({ [tab]: POPULATED[tab] }) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab },
      });
      await loadedTable();
      await screen.findAllByText(NOTE);

      const region = explanation();
      expect(region.textContent).toMatch(/non-model charges/i);
      expect(region.textContent).toMatch(/guardrail/i);
      expect(region.textContent).toMatch(/provisioned/i);
      expect(region.textContent).toMatch(/account-level/i);
    },
  );

  // Design System -- Layout, Page frame / design plan G2: ModelUsageNote is the
  // shared one-line Alert; it keeps role=note (RK-04), so it never counts as a
  // role=alert error.
  it("renders the note as the shared Alert while keeping role=note", async () => {
    stubApi({ ranking: rankingFor({ users: POPULATED.users }) });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, tab: "users" },
    });
    await loadedTable();

    const note = await screen.findByRole("note");
    expect(note).toHaveAttribute("data-slot", "alert");
    expect(note).toHaveTextContent(NOTE);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(ROLLUP_TABS)("shows no such note on the %s tab", async (tab) => {
    stubApi({
      ranking: rankingFor(tab === "teams" ? { teams: POPULATED.teams } : {}),
    });
    renderWithProviders(<RankingContent />, {
      searchParams: { ...RANGE, tab },
    });
    await loadedTable();
    await flushPromises();

    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it.each(ATTRIBUTED_TABS)(
    "keeps the note visible on the %s tab while the table is in its empty state",
    async (tab) => {
      stubApi({ ranking: rankingFor() });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab },
      });

      expect(await screen.findByText(EMPTY_TITLE)).toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      const notes = await screen.findAllByText(NOTE);
      expect(notes[0]).toBeVisible();
    },
  );

  it.each(ROLLUP_TABS)(
    "shows no note on the %s tab in its empty state either",
    async (tab) => {
      stubApi({
        ranking: rankingFor({ [tab]: { current: [], previous: [] } }),
      });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab },
      });

      await screen.findByText(EMPTY_TITLE);
      await flushPromises();

      expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    },
  );

  it("appears when switching to Users and goes away when switching back to Departments", async () => {
    stubApi({ ranking: rankingFor({ users: POPULATED.users }) });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "Users" }));
    expect(await screen.findByText("Alice Nguyen")).toBeInTheDocument();
    expect((await screen.findAllByText(NOTE))[0]).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Departments" }));
    expect(await screen.findByText("Engineering")).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });
});

describe("RankingContent — loading, empty and error states", () => {
  it("shows a skeleton and no table while the ranking is loading", () => {
    stubApi({ ranking: NEVER });
    const view = renderWithProviders(<RankingContent />, URL_PARAMS);

    expect(view.container.querySelectorAll(SKELETON).length).toBeGreaterThan(0);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });

  it("T-P5S3: shows the empty state, naming the range, when no rows come back", async () => {
    stubApi({
      ranking: rankingFor({ departments: { current: [], previous: [] } }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    expect(await screen.findByText(EMPTY_TITLE)).toBeInTheDocument();
    expect(screen.queryByText("Engineering")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // An EmptyState (not a bare paragraph) that is scope-safe (T-P5S3, T-P5S5).
    expectEmptyState(EMPTY_TITLE);
    expectScopeSafeEmptyText();
  });

  it("shows an alert with Retry when the ranking fails, and recovers on Retry", async () => {
    let failing = true;
    const ok = rankingFor();
    stubApi({ ranking: (url) => (failing ? apiError(500) : ok(url)) });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn.t load/i);
    expect(screen.getByRole("tablist")).toBeInTheDocument();

    failing = false;
    await userEvent
      .setup()
      .click(within(alert).getByRole("button", { name: /retry/i }));

    const table = await loadedTable();
    expect(orderedNames(table)).toEqual(NAMES);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // Behaviour preservation (ui-inventory RK-*; goal rule "every control and
  // filter that exists today still exists and does the same thing"): on main
  // the Model filter sat outside the section boundary and survived a failed
  // ranking request.
  it("keeps the Model filter present and usable when the ranking request fails (RK model filter preserved)", async () => {
    const stub = stubApi({ ranking: () => apiError(500) });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn.t load/i);
    expect(
      within(alert).getByRole("button", { name: /retry/i }),
    ).toBeInTheDocument();

    const filter = screen.getByRole("combobox", { name: "Model" });
    expect(filter).toBeEnabled();

    const user = userEvent.setup();
    await user.click(filter);
    await user.click(
      await screen.findByRole("option", { name: "Claude Opus" }),
    );

    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
      "Claude Opus",
    );
    await waitFor(() => {
      expect(requestParams(stub.rankingRequests())).toContainEqual(
        expect.objectContaining({ ...RANGE, model: "claude-opus" }),
      );
    });
  });
});

// Design System -- UX Standards ("abbreviated large numbers, $12.5K") and
// Responsive Tables: the desktop table abbreviates figures and keeps the full
// value in `title`; the mobile cards sit outside the compact format and show
// full figures and the full "Estimated" badge.
describe("RankingContent -- figure format by layout", () => {
  const LARGE: RankingRow[] = [
    row({
      id: "u-big",
      name: "Bartholomew Wellington-Smythe",
      cost: 123_456.78,
      costEstimated: true,
      inputTokens: 98_765_432,
      outputTokens: 87_654_321,
      invocations: 12_345_678,
    }),
    row({
      id: "u-small",
      name: "Small Spender",
      cost: 999.5,
      costEstimated: true,
      inputTokens: 900,
      outputTokens: 800,
      invocations: 700,
    }),
  ];
  const USERS = { users: { current: LARGE, previous: [] } };

  function titled(root: HTMLElement, title: string): HTMLElement | null {
    return root.querySelector<HTMLElement>(`[title="${title}"]`);
  }

  describe("desktop table", () => {
    it("shows compact figures with the full value in the title for large values", async () => {
      stubApi({ ranking: rankingFor(USERS) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab: "users" },
      });
      const table = await loadedTable();
      const big = rowFor(table, "Bartholomew");

      const cost = titled(big, "$123,456.78");
      expect(cost).toHaveTextContent("$123.5K");
      const input = titled(big, "98,765,432");
      expect(input).toHaveTextContent("98.8M");
      expect(titled(big, "87,654,321")).toHaveTextContent("87.7M");
      expect(titled(big, "12,345,678")).toHaveTextContent("12.3M");
      expect(big.textContent).not.toContain("$123,456.78");
    });

    it("keeps cents and adds no title for a cost under $1,000", async () => {
      stubApi({ ranking: rankingFor(USERS) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab: "users" },
      });
      const small = rowFor(await loadedTable(), "Small Spender");

      expect(small).toHaveTextContent("$999.50");
      expect(titled(small, "$999.50")).toBeNull();
    });

    it("shortens the Estimated badge to a visible 'Est.' that keeps the full name", async () => {
      stubApi({ ranking: rankingFor(USERS) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab: "users" },
      });
      const big = rowFor(await loadedTable(), "Bartholomew");

      expect(within(big).getByText("Est.")).toBeVisible();
      expect(within(big).getByText("Estimated")).toBeInTheDocument();
      expect(estimatedMarkers(big).length).toBeGreaterThan(0);
    });
  });

  describe("mobile cards (viewport 375px)", () => {
    const originalWidth = window.innerWidth;

    beforeEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 375,
      });
    });

    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
    });

    it("shows full figures for values of $1,000 and over, and the full Estimated badge", async () => {
      stubApi({ ranking: rankingFor(USERS) });
      renderWithProviders(<RankingContent />, {
        searchParams: { ...RANGE, tab: "users" },
      });
      const list = await screen.findByRole("list", { name: "Cost ranking" });
      const card = within(list)
        .getAllByRole("listitem")
        .find((el) => el.textContent?.includes("Bartholomew"));
      if (!card) throw new Error("no card for Bartholomew");

      expect(card).toHaveTextContent("$123,456.78");
      expect(card.textContent).not.toContain("$123.5K");
      expect(card).toHaveTextContent("98,765,432");
      expect(card.textContent).not.toContain("98.8M");
      expect(within(card).getByText("Estimated")).toBeVisible();
      expect(within(card).queryByText("Est.")).not.toBeInTheDocument();
    });
  });
});

// Design System -- Layout, Page frame and Ranking Page: the page opens with a
// one-line description, the tabs strip is the shared PageTabs, and one toolbar
// row holds search, the Model filter, then Columns and Export CSV.
describe("RankingContent — compact workspace page frame", () => {
  it("opens with a one-line description above the tabs and no entity title (list page; Rule 40.9)", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    const description = screen.getByText(/department, team, service or user/i);
    const tablist = screen.getByRole("tablist", { name: "Ranking by" });
    expect(
      description.compareDocumentPosition(tablist) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("uses the shared PageTabs strip and keeps the ranking-tabpanel panel labelled by the active tab (RK-02)", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    expect(screen.getByRole("tablist", { name: "Ranking by" })).toHaveAttribute(
      "data-slot",
      "tabs-list",
    );
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "ranking-tabpanel");
    expect(panel).toHaveAccessibleName("Departments");
  });

  it("moves between tabs with Arrow keys (wrapping), Home and End (RK-02)", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();
    const user = userEvent.setup();
    const selected = (name: string) =>
      waitFor(() =>
        expect(screen.getByRole("tab", { name })).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      );

    await user.click(screen.getByRole("tab", { name: "Departments" }));
    await user.keyboard("{ArrowLeft}");
    await selected("Users");
    await user.keyboard("{Home}");
    await selected("Departments");
    await user.keyboard("{End}");
    await selected("Users");
  });

  it("holds search, the Model filter, Columns and Export CSV in one toolbar row, in that order (Rule 40.9)", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    const toolbar = table
      .closest('[data-slot="usage-table"]')
      ?.querySelector<HTMLElement>('[data-slot="table-toolbar"]');
    if (!toolbar) throw new Error("no table toolbar");
    const search = within(toolbar).getByLabelText(/search/i);
    const model = within(toolbar).getByRole("combobox", { name: "Model" });
    const columns = within(toolbar).getByRole("button", { name: "Columns" });
    const exportCsv = within(toolbar).getByRole("button", {
      name: "Export CSV",
    });
    const follows = (before: Node, after: Node) =>
      (before.compareDocumentPosition(after) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;
    expect(follows(search, model)).toBe(true);
    expect(follows(model, columns)).toBe(true);
    expect(follows(columns, exportCsv)).toBe(true);
  });

  // RK-03 / RK-09: the filter is the way out of an empty or slow model view.
  it("keeps the Model filter available while the ranking loads", () => {
    stubApi({ ranking: NEVER });
    renderWithProviders(<RankingContent />, URL_PARAMS);

    expect(screen.getByRole("combobox", { name: "Model" })).toBeInTheDocument();
  });

  it("keeps the Model filter available when the period has no rows", async () => {
    stubApi({
      ranking: rankingFor({ departments: { current: [], previous: [] } }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await screen.findByText(EMPTY_TITLE);

    expect(screen.getByRole("combobox", { name: "Model" })).toBeInTheDocument();
  });

  // Design System -- Table spec: numeric columns are right-aligned in the mono
  // face with tabular figures, header included; Name stays left.
  it("right-aligns Cost, token and invocation columns in the mono face, header and cells", async () => {
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();
    const cells = within(rowFor(table, "Engineering")).getAllByRole("cell");

    for (const [name, index] of [
      [/cost/i, 2],
      [/input tokens/i, 3],
      [/output tokens/i, 4],
      [/invocations/i, 5],
    ] as const) {
      expect(header(name)).toHaveClass("text-right", "font-mono");
      expect(cells[index]).toHaveClass("text-right", "font-mono");
    }
    expect(header(/^name/i)).not.toHaveClass("text-right");
    expect(cells[1]).not.toHaveClass("text-right");
  });
});

// Design System -- Price missing (unit PM1): PM-D1 (a one-model cost cell reads
// "Price missing" with its help, never $0.00, and sorts last), PM-D2 (a sum adds
// "incomplete" and the count and shows no change vs the previous period) and
// PM-D6 (CSV: the text in a one-model cell; a sum keeps its number and gains a
// "Models without a price" column) / T-PM3, T-PM4.
describe("RankingContent — price missing (PM-D1, PM-D2, PM-D6, T-PM3, T-PM4)", () => {
  const MODEL_URL = { searchParams: { ...RANGE, model: "claude-haiku" } };
  const FILTERED: RankingRow[] = [
    row({ id: "dept-eng", name: "Engineering", cost: 600 }),
    row({ id: "dept-ops", name: "Operations", cost: 0, priceMissing: true }),
    row({ id: "dept-zero", name: "Zero spend", cost: 0 }),
  ];
  const FILTERED_NAMES = ["Engineering", "Operations", "Zero spend"];
  const SUMS: RankingRow[] = [
    row({
      id: "dept-eng",
      name: "Engineering",
      cost: 600,
      priceMissingCount: 1,
    }),
    row({ id: "dept-data", name: "Data Science", cost: 300 }),
  ];

  function captureCsv(): Blob[] {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:ranking-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    return blobs;
  }

  async function exportedLines(blobs: Blob[]): Promise<string[][]> {
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Export CSV" }));
    return ((await blobs[0]?.text()) ?? "")
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.split(","));
  }

  it("shows 'Price missing' with its help in the flagged row's cost cell, never $0.00, and sorts it last in both directions", async () => {
    stubApi({
      ranking: rankingFor({ departments: { current: FILTERED, previous: [] } }),
    });
    renderWithProviders(<RankingContent />, MODEL_URL);
    const table = await loadedTable();

    const flagged = rowFor(table, "Operations");
    expect(within(flagged).getByText("Price missing")).toBeVisible();
    expect(
      within(flagged).getByRole("button", { name: "About price missing" }),
    ).toBeVisible();
    expect(flagged).not.toHaveTextContent("$0.00");
    expect(orderedNames(table, FILTERED_NAMES)).toEqual([
      "Engineering",
      "Zero spend",
      "Operations",
    ]);

    await userEvent.setup().click(within(header(/^Cost/)).getByRole("button"));

    expect(orderedNames(table, FILTERED_NAMES)).toEqual([
      "Zero spend",
      "Engineering",
      "Operations",
    ]);
  });

  it("adds 'incomplete' and the count to a sum, drops its change vs the previous period, and leaves a complete row as it was", async () => {
    stubApi({
      ranking: rankingFor({
        departments: {
          current: SUMS,
          previous: [
            row({ id: "dept-eng", name: "Engineering", cost: 500 }),
            row({ id: "dept-data", name: "Data Science", cost: 600 }),
          ],
        },
      }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    const table = await loadedTable();

    const incomplete = rowFor(table, "Engineering");
    expect(incomplete).toHaveTextContent("$600.00");
    expect(incomplete).toHaveTextContent("incomplete");
    expect(incomplete).toHaveTextContent("1 model has no price today");
    expect(
      within(incomplete).queryByRole("img", { name: /vs previous period/ }),
    ).toBeNull();
    const complete = rowFor(table, "Data Science");
    expect(complete).not.toHaveTextContent("incomplete");
    expect(
      within(complete).getByRole("img", { name: /vs previous period/ }),
    ).toBeVisible();
  });

  // Coordinator ruling 2026-12-02 (PM1 review, B2): with a model filter a partly
  // flagged row has the priced sum and a count, and no priceMissing.
  it("with a model filter, a partly flagged row shows its priced amount and 'incomplete' with the count, not 'Price missing' (B2, PM-D1, PM-D6)", async () => {
    stubApi({
      ranking: rankingFor({
        departments: {
          current: [
            row({
              id: "dept-eng",
              name: "Engineering",
              cost: 30,
              priceMissingCount: 1,
            }),
            row({
              id: "dept-ops",
              name: "Operations",
              cost: 0,
              priceMissing: true,
            }),
          ],
          previous: [],
        },
      }),
    });
    renderWithProviders(<RankingContent />, MODEL_URL);
    const table = await loadedTable();

    const partly = rowFor(table, "Engineering");
    expect(partly).toHaveTextContent("$30.00");
    expect(partly).toHaveTextContent("incomplete");
    expect(partly).toHaveTextContent("1 model has no price today");
    expect(partly).not.toHaveTextContent("Price missing");
    expect(rowFor(table, "Operations")).toHaveTextContent("Price missing");
  });

  it("CSV: a one-model cost cell reads 'Price missing', not 0", async () => {
    const blobs = captureCsv();
    stubApi({
      ranking: rankingFor({ departments: { current: FILTERED, previous: [] } }),
    });
    renderWithProviders(<RankingContent />, MODEL_URL);
    await loadedTable();

    const [head = [], ...records] = await exportedLines(blobs);

    const flagged = records.find(
      (r) => r[head.indexOf("Name")] === "Operations",
    );
    expect(flagged?.[head.indexOf("Cost")]).toBe("Price missing");
  });

  it("CSV: a sum keeps its number and gains a 'Models without a price' column only when a row is incomplete", async () => {
    const blobs = captureCsv();
    stubApi({
      ranking: rankingFor({ departments: { current: SUMS, previous: [] } }),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    const [head = [], ...records] = await exportedLines(blobs);

    const eng = records.find((r) => r[head.indexOf("Name")] === "Engineering");
    expect(eng?.[head.indexOf("Cost")]).toBe("600");
    expect(eng?.[head.indexOf("Models without a price")]).toBe("1");
    const data = records.find(
      (r) => r[head.indexOf("Name")] === "Data Science",
    );
    expect(data?.[head.indexOf("Models without a price")]).toBe("0");
  });

  it("CSV: no 'Models without a price' column when every row is complete (count 0 adds nothing)", async () => {
    const blobs = captureCsv();
    stubApi({ ranking: rankingFor() });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await loadedTable();

    const [head = []] = await exportedLines(blobs);

    expect(head).not.toContain("Models without a price");
  });
});

// Source: implementation-phases Performance and caching, T-PF2-3 (blocker B2);
// Design System — Caching Strategy, "PERF-2 agent decisions".
describe("RankingBody -- placeholder data (T-PF2-3)", () => {
  it("T-PF2-3: shows no Trend badge while the current range is placeholder and only the previous range has resolved", async () => {
    stubApi({
      ranking: (url) =>
        apiResponse(
          rankingBody("departments", [
            rankingRowFixture({
              id: "dept-eng",
              name: "Engineering",
              cost: costFor(url),
            }),
          ]),
        ),
    });
    const ui = (range: typeof FIRST) => (
      <RankingBody
        range={range}
        tab="departments"
        model={null}
        modelFilter={null}
      />
    );
    const view = renderWithProviders(ui(FIRST));
    await expectNoDeltaWhileCurrentHeld(view, ui, "/api/ranking");
  });
});

// Reviewer W2 / T-PF2-5: with no tab in the URL, the page's first ranking
// request is exactly the one the sidebar prefetch warms.
describe("RankingContent -- default request equals the prefetch key (T-PF2-5)", () => {
  it("T-PF2-5: the page's default request carries the prefetch's tab and limit", async () => {
    const api = stubApi({
      ranking: () => apiResponse(rankingBody("departments", [])),
    });
    renderWithProviders(<RankingContent />, URL_PARAMS);
    await waitFor(() =>
      expect(api.rankingRequests().length).toBeGreaterThan(0),
    );

    const prefetched = primaryQueryFor(
      "/dashboard/ranking",
      new URLSearchParams(RANGE),
    )?.queryKey[2] as Record<string, string>;
    const sent = api
      .rankingRequests()
      .find((u) => u.searchParams.get("dateFrom") === RANGE.dateFrom);
    expect(Object.fromEntries(sent?.searchParams ?? [])).toEqual(prefetched);
  });
});
