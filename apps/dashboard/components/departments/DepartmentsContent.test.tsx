import { MODEL_META, type DepartmentRow } from "@llm-usage-lens/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DateRangePicker } from "@/components/filters/DateRangePicker";
import { previousRange, resolvePreset } from "@/lib/date-range";
import {
  apiError,
  apiResponse,
  departmentRowFixture,
  departmentsBody,
  NEVER,
  stubApi,
} from "@/test/fakes/api-stubs";
import {
  couldntLoad,
  expectEmptyState,
} from "@/test/support/manage-section-states";
import { holdFetch } from "@/test/support/fetch-hold";
import { renderWithProviders } from "@/test/support/render-providers";
import {
  betweenRange,
  expectScopeSafeEmptyText,
} from "@/test/support/usage-empty-states";

import { DepartmentsContent } from "./DepartmentsContent";
import {
  costFor,
  expectNoDeltaWhileCurrentHeld,
  FIRST,
} from "@/test/support/range-switch";
import { DepartmentsBody } from "./DepartmentsBody";

// Source: implementation-phases Phase 4.3 (tasks and Verify: "links navigate
// to detail pages"; "Tests: empty state when no departments"); Data Model --
// Zod Validation Schemas (`teamCount`, `topModel` on the department row);
// Design System -- Navigation (Sidebar) table (Departments = "Departments
// table (cost, change, tokens, teams, top model) linking to detail", amended
// 2026-11-16), Responsive Tables, Page frame; design plan D-11 (cards
// retired), D-19 (search + Columns + Export on every list page); Rules 20.5,
// 20.12, 40.4, 60.12, 60.21, 60.24. The table is exercised through the real
// hooks, fetchApi and nuqs with a stubbed same-origin fetch. The module under
// test is `components/departments/DepartmentsContent.tsx`, a client component
// that takes no props and reads the global date range from the URL.
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const PREVIOUS = previousRange(RANGE);
const URL_PARAMS = { searchParams: RANGE };

const SKELETON = '[data-slot="skeleton"]';
const DETAIL_PREFIX = "/dashboard/departments/";

const row = departmentRowFixture;

// Cost order (the API order) is Engineering, Data Science, Marketing, Legal.
// Each row has its own top model so a row showing another row's model, or
// all of them, is visible. Legal has no model usage at all.
const DEPARTMENTS: DepartmentRow[] = [
  row({
    departmentId: "dept-eng",
    departmentName: "Engineering",
    cost: 600,
    modelCost: 550,
    nonModelCost: 50,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    invocations: 1_200,
    teamCount: 3,
    topModel: "claude-opus",
  }),
  row({
    departmentId: "dept-data",
    departmentName: "Data Science",
    cost: 300,
    modelCost: 300,
    inputTokens: 400_000,
    outputTokens: 200_000,
    invocations: 2_500,
    teamCount: 1,
    topModel: "claude-sonnet",
  }),
  row({
    departmentId: "dept-mkt",
    departmentName: "Marketing",
    cost: 60,
    modelCost: 60,
    inputTokens: 50_000,
    outputTokens: 25_000,
    invocations: 300,
    teamCount: 2,
    topModel: "claude-haiku",
  }),
  row({
    departmentId: "dept-legal",
    departmentName: "Legal",
    cost: 40,
    modelCost: 0,
    nonModelCost: 40,
    inputTokens: 0,
    outputTokens: 0,
    invocations: 0,
    teamCount: 1,
    topModel: null,
  }),
];

// Engineering +20.0%, Data Science -50.0%, Marketing has no previous match,
// Legal's previous cost is 0 (Rule 20.12: no badge, never 0% or Infinity).
// modelCost is deliberately unlike `cost` so a comparison on the wrong field
// shows.
const PREVIOUS_DEPARTMENTS: DepartmentRow[] = [
  row({
    departmentId: "dept-eng",
    departmentName: "Engineering",
    cost: 500,
    modelCost: 100,
  }),
  row({
    departmentId: "dept-data",
    departmentName: "Data Science",
    cost: 600,
    modelCost: 100,
  }),
  row({
    departmentId: "dept-legal",
    departmentName: "Legal",
    cost: 0,
    modelCost: 0,
  }),
];

const NAMES = DEPARTMENTS.map((d) => d.departmentName);
const MODEL_NAMES = Object.values(MODEL_META).map((m) => m.displayName);

// Serves `current` for the URL's range and `previous` for the period just
// before it.
function departmentsFor(
  current: DepartmentRow[] = DEPARTMENTS,
  previous: DepartmentRow[] = PREVIOUS_DEPARTMENTS,
): (url: URL) => Response {
  return (url) =>
    apiResponse(
      departmentsBody(
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? previous
          : current,
      ),
    );
}

function requestParams(urls: URL[]): Array<Record<string, string>> {
  return urls.map((url) => Object.fromEntries(url.searchParams));
}

// Each department is a table row whose name cell links to its detail page.
function departmentLinks(): HTMLElement[] {
  return screen
    .queryAllByRole("link")
    .filter((link) => link.getAttribute("href")?.startsWith(DETAIL_PREFIX));
}

async function loadedLinks(): Promise<HTMLElement[]> {
  await waitFor(() => expect(departmentLinks().length).toBeGreaterThan(0));
  return departmentLinks();
}

async function rowFor(name: string): Promise<HTMLElement> {
  const links = await loadedLinks();
  const link = links.find((candidate) => textOf(candidate).includes(name));
  const tr = link?.closest("tr");
  if (!tr) throw new Error(`no department row for "${name}"`);
  return tr;
}

async function linkFor(name: string): Promise<HTMLElement> {
  const links = await loadedLinks();
  const found = links.find((link) => textOf(link).includes(name));
  if (!found) throw new Error(`no department link for "${name}"`);
  return found;
}

// Text of every text node joined by a space, so adjacent elements never fuse
// into one token ("$600.00" + "3 teams").
function textOf(element: HTMLElement): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    parts.push(node.textContent ?? "");
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function orderedNames(cards: HTMLElement[]): string[] {
  return cards.map(
    (card) => NAMES.find((name) => textOf(card).includes(name)) ?? "?",
  );
}

// The value in the row's "Teams" column, found through the column header.
function teamsCell(tr: HTMLElement): string {
  const table = tr.closest("table") as HTMLElement;
  const index = within(table)
    .getAllByRole("columnheader")
    .findIndex((header) => /^teams/i.test(header.textContent?.trim() ?? ""));
  expect(index).toBeGreaterThanOrEqual(0);
  return within(tr).getAllByRole("cell")[index]?.textContent?.trim() ?? "";
}

function expectTeamCount(tr: HTMLElement, count: number) {
  expect(teamsCell(tr)).toBe(String(count));
}

function hrefOf(link: HTMLElement): URL {
  return new URL(link.getAttribute("href") ?? "", "http://localhost");
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DepartmentsContent -- departments table", () => {
  it("renders one table row per department", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const cards = await loadedLinks();

    expect(cards).toHaveLength(DEPARTMENTS.length);
  });

  it("keeps the API order (cost descending) rather than re-sorting", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(orderedNames(await loadedLinks())).toEqual([
      "Engineering",
      "Data Science",
      "Marketing",
      "Legal",
    ]);
  });

  it("renders exactly the rows it is given, whatever their number", async () => {
    stubApi({
      departments: departmentsFor([
        row({ departmentId: "d1", departmentName: "Alpha" }),
        row({ departmentId: "d2", departmentName: "Beta" }),
        row({ departmentId: "d3", departmentName: "Gamma" }),
        row({ departmentId: "d4", departmentName: "Delta" }),
        row({ departmentId: "d5", departmentName: "Epsilon" }),
        row({ departmentId: "d6", departmentName: "Zeta" }),
        row({ departmentId: "d7", departmentName: "Eta" }),
      ]),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(await loadedLinks()).toHaveLength(7);
  });

  it("shows a department's name, total cost, total tokens, team count and top model", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const engineering = textOf(await rowFor("Engineering"));

    expect(engineering).toContain("Engineering");
    expect(engineering).toContain("$600.00");
    // Input + output = 1,500,000; the abbreviated form is acceptable too.
    expect(engineering).toMatch(/1,500,000|1\.5M/);
    expectTeamCount(await rowFor("Engineering"), 3);
    expect(engineering).toContain(MODEL_META["claude-opus"].displayName);
  });

  it("shows every row its own figures, not another department's", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const data = await rowFor("Data Science");
    const marketing = await rowFor("Marketing");

    expect(textOf(data)).toContain("$300.00");
    expect(textOf(data)).toMatch(/600,000|600K/);
    expectTeamCount(data, 1);
    expect(textOf(data)).toContain(MODEL_META["claude-sonnet"].displayName);
    expect(textOf(data)).not.toContain(MODEL_META["claude-opus"].displayName);

    expect(textOf(marketing)).toContain("$60.00");
    expect(textOf(marketing)).toMatch(/75,000|75K/);
    expectTeamCount(marketing, 2);
    expect(textOf(marketing)).toContain(MODEL_META["claude-haiku"].displayName);
    expect(textOf(marketing)).not.toContain(
      MODEL_META["claude-sonnet"].displayName,
    );
  });

  it("names the top model from the shared model table, including the 'other' bucket", async () => {
    stubApi({
      departments: departmentsFor(
        [
          row({
            departmentId: "dept-misc",
            departmentName: "Miscellaneous",
            topModel: "other",
          }),
        ],
        [],
      ),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const misc = textOf(await rowFor("Miscellaneous"));

    expect(misc).toContain(MODEL_META.other.displayName);
    expect(misc).not.toContain("claude-");
  });

  it("shows a neutral text, never a model name, when topModel is null", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const legal = await rowFor("Legal");
    const text = textOf(legal);

    for (const modelName of MODEL_NAMES) {
      expect(text).not.toContain(modelName);
    }
    expect(text).not.toMatch(/null|undefined|NaN|Infinity/);
    expect(text).toMatch(/—|no model usage|no usage|none|n\/a/i);
    expectTeamCount(legal, 1);
    expect(text).toContain("$40.00");
  });

  it("shows zero tokens as 0 for a department with no token usage", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const legal = textOf(await rowFor("Legal"));

    expect(legal).toMatch(/\b0\b/);
    expect(legal).not.toMatch(/NaN|undefined/);
  });

  it("never shows the department id as the row's name", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const engineering = textOf(await rowFor("Engineering"));

    expect(engineering).not.toContain("dept-eng");
  });
});

describe("DepartmentsContent -- requests", () => {
  it("requests the current range from the URL and the period just before it, with only the range params", async () => {
    const stub = stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    await waitFor(() => {
      const requests = requestParams(stub.departmentsRequests());
      expect(requests).toContainEqual(RANGE);
      expect(requests).toContainEqual(PREVIOUS);
    });
  });

  it("falls back to the last 30 days when the URL carries no range", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-01-20T12:00:00Z"),
    });
    const thirty = resolvePreset("30d");
    const stub = stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />);
    await loadedLinks();

    expect(thirty).toEqual({ dateFrom: "2025-12-22", dateTo: "2026-01-20" });
    await waitFor(() => {
      const requests = requestParams(stub.departmentsRequests());
      expect(requests).toContainEqual(thirty);
      expect(requests).toContainEqual(previousRange(thirty));
    });
  });

  it("falls back to the last 30 days when the URL range is malformed", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-01-20T12:00:00Z"),
    });
    const stub = stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, {
      searchParams: { dateFrom: "not-a-date", dateTo: "2026-13-45" },
    });
    await loadedLinks();

    await waitFor(() =>
      expect(requestParams(stub.departmentsRequests())).toContainEqual({
        dateFrom: "2025-12-22",
        dateTo: "2026-01-20",
      }),
    );
    expect(
      requestParams(stub.departmentsRequests()).some(
        (r) => r.dateFrom === "not-a-date",
      ),
    ).toBe(false);
  });

  it("caps a URL range longer than 90 days (Rule 20.8) before requesting it", async () => {
    const stub = stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, {
      searchParams: { dateFrom: "2025-01-01", dateTo: "2026-01-20" },
    });
    await loadedLinks();

    await waitFor(() =>
      expect(requestParams(stub.departmentsRequests())).toContainEqual({
        dateFrom: "2025-10-23",
        dateTo: "2026-01-20",
      }),
    );
    expect(
      requestParams(stub.departmentsRequests()).some(
        (r) => r.dateFrom === "2025-01-01",
      ),
    ).toBe(false);
  });
});

describe("DepartmentsContent -- change vs the previous period (DeltaBadge)", () => {
  it("shows each row's change against the same department's previous cost", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    const engineering = await rowFor("Engineering");

    await waitFor(() =>
      expect(
        within(engineering).getByRole("img", {
          name: "Up 20.0% vs previous period",
        }),
      ).toBeInTheDocument(),
    );
    expect(
      within(await rowFor("Data Science")).getByRole("img", {
        name: "Down 50.0% vs previous period",
      }),
    ).toBeInTheDocument();
  });

  it("shows no badge when the department has no previous cost or a previous cost of 0", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    const engineering = await rowFor("Engineering");
    await waitFor(() =>
      expect(
        within(engineering).getByRole("img", { name: /vs previous period/ }),
      ).toBeInTheDocument(),
    );

    for (const name of ["Marketing", "Legal"]) {
      const card = await rowFor(name);
      expect(
        within(card).queryByRole("img", { name: /vs previous period/ }),
      ).not.toBeInTheDocument();
      expect(textOf(card)).not.toMatch(/NaN|Infinity|0\.0%/);
    }
  });

  it("matches previous-period rows by department id, not by name", async () => {
    stubApi({
      departments: departmentsFor(DEPARTMENTS, [
        row({
          departmentId: "dept-eng",
          departmentName: "Eng (old name)",
          cost: 500,
        }),
        row({
          departmentId: "dept-other",
          departmentName: "Data Science",
          cost: 1_000,
        }),
      ]),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(
      await within(await rowFor("Engineering")).findByRole("img", {
        name: "Up 20.0% vs previous period",
      }),
    ).toBeInTheDocument();
    expect(
      within(await rowFor("Data Science")).queryByRole("img", {
        name: /vs previous period/,
      }),
    ).not.toBeInTheDocument();
  });

  it("compares total cost (model plus non-model), not model cost alone", async () => {
    stubApi({
      departments: departmentsFor(
        [
          row({
            departmentId: "dept-eng",
            departmentName: "Engineering",
            cost: 600,
            modelCost: 100,
            nonModelCost: 500,
          }),
        ],
        [
          row({
            departmentId: "dept-eng",
            departmentName: "Engineering",
            cost: 500,
            modelCost: 500,
            nonModelCost: 0,
          }),
        ],
      ),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(
      await within(await rowFor("Engineering")).findByRole("img", {
        name: "Up 20.0% vs previous period",
      }),
    ).toBeInTheDocument();
  });

  it("keeps the rows intact, without badges or an alert, when the previous-period request fails", async () => {
    const current = departmentsFor();
    const stub = stubApi({
      departments: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? apiError(500)
          : current(url),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    await waitFor(() =>
      expect(
        requestParams(stub.departmentsRequests()).some(
          (r) => r.dateFrom === PREVIOUS.dateFrom,
        ),
      ).toBe(true),
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(orderedNames(departmentLinks())).toEqual(NAMES);
    expect(
      screen.queryAllByRole("img", { name: /vs previous period/ }),
    ).toHaveLength(0);
  });

  it("does not wait for the previous period before showing the rows", async () => {
    const current = departmentsFor();
    stubApi({
      departments: (url) =>
        url.searchParams.get("dateFrom") === PREVIOUS.dateFrom
          ? NEVER()
          : current(url),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(orderedNames(await loadedLinks())).toEqual(NAMES);
    expect(
      screen.queryAllByRole("img", { name: /vs previous period/ }),
    ).toHaveLength(0);
  });
});

describe("DepartmentsContent -- links to the department detail page", () => {
  it("makes every row a link to its department's detail route", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const cards = await loadedLinks();

    expect(cards.map((link) => hrefOf(link).pathname)).toEqual([
      "/dashboard/departments/dept-eng",
      "/dashboard/departments/dept-data",
      "/dashboard/departments/dept-mkt",
      "/dashboard/departments/dept-legal",
    ]);
  });

  it("carries the global date range in each row's link", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    for (const link of await loadedLinks()) {
      const { searchParams } = hrefOf(link);
      expect(searchParams.get("dateFrom")).toBe(RANGE.dateFrom);
      expect(searchParams.get("dateTo")).toBe(RANGE.dateTo);
    }
  });

  it("carries only the date range, not page-local params", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, {
      searchParams: { ...RANGE, tab: "users", sort: "cost" },
    });

    for (const link of await loadedLinks()) {
      expect([...hrefOf(link).searchParams.keys()].sort()).toEqual([
        "dateFrom",
        "dateTo",
      ]);
    }
  });

  it("links without a literal 'null' or 'undefined' when the URL has no range", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />);

    const cards = await loadedLinks();

    for (const card of cards) {
      const href = card.getAttribute("href") ?? "";
      expect(href).toMatch(/^\/dashboard\/departments\/dept-/);
      expect(href).not.toMatch(/null|undefined/);
    }
  });

  it("URL-encodes the department id in the path", async () => {
    stubApi({
      departments: departmentsFor(
        [
          row({
            departmentId: "dept/ops & co",
            departmentName: "Ops and Co",
          }),
        ],
        [],
      ),
    });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const card = await linkFor("Ops and Co");

    expect(hrefOf(card).pathname).toBe(
      `/dashboard/departments/${encodeURIComponent("dept/ops & co")}`,
    );
    expect(hrefOf(card).searchParams.get("dateFrom")).toBe(RANGE.dateFrom);
  });

  it("gives each row link an accessible name that contains the department name", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    for (const name of NAMES) {
      const link = screen.getByRole("link", { name: new RegExp(name) });
      expect(link.getAttribute("href")).toMatch(/^\/dashboard\/departments\//);
    }
  });

  it("keeps one link per row, none nested", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    for (const link of await loadedLinks()) {
      const tr = link.closest("tr") as HTMLElement;
      expect(within(tr).getAllByRole("link")).toHaveLength(1);
    }
  });

  it("leaves the rows keyboard-reachable (links, not click handlers on a div)", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const [first] = await loadedLinks();
    const user = userEvent.setup();
    // The toolbar (search, Columns, Export) precedes the table in tab order
    // (Design System -- Page frame, "Toolbars are one row").
    for (let step = 0; step < 10 && document.activeElement !== first; step++) {
      await user.tab();
    }

    expect(first?.tagName).toBe("A");
    expect(first).toHaveFocus();
  });
});

describe("DepartmentsContent -- loading, empty and error states", () => {
  it("shows skeletons and no rows, alert or empty state while the request is pending", () => {
    stubApi({ departments: NEVER });
    const view = renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(view.container.querySelectorAll(SKELETON).length).toBeGreaterThan(0);
    expect(departmentLinks()).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryAllByText(/\bno (departments?|usage)/i)).toHaveLength(0);
  });

  it("removes the skeletons once the rows have loaded", async () => {
    stubApi({ departments: departmentsFor() });
    const view = renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    await loadedLinks();

    expect(view.container.querySelectorAll(SKELETON)).toHaveLength(0);
  });

  it("shows an empty state, no rows and no alert when there are no departments", async () => {
    stubApi({ departments: departmentsFor([], []) });
    const view = renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    expect(
      (await screen.findAllByText(/\bno (departments?|usage|data|cost)/i))
        .length,
    ).toBeGreaterThan(0);
    expect(departmentLinks()).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(view.container.querySelectorAll(SKELETON)).toHaveLength(0);
  });

  it("shows an alert with Retry when the request fails, and recovers on Retry", async () => {
    let failing = true;
    const ok = departmentsFor();
    stubApi({ departments: (url) => (failing ? apiError(500) : ok(url)) });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn.t load/i);
    expect(departmentLinks()).toHaveLength(0);

    failing = false;
    await userEvent
      .setup()
      .click(within(alert).getByRole("button", { name: /retry/i }));

    expect(orderedNames(await loadedLinks())).toEqual(NAMES);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// Design System - Section states (T-P5S1, T-P5S3, T-P5S5).
describe("DepartmentsContent -- section states", () => {
  it("T-P5S3: no departments is an EmptyState sentence naming the range, and says nothing about rows outside the scope (T-P5S5)", async () => {
    stubApi({ departments: departmentsFor([], []) });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    await screen.findByText(`No departments with usage ${betweenRange(RANGE)}`);
    expectEmptyState(`No departments with usage ${betweenRange(RANGE)}`);
    expectScopeSafeEmptyText();
  });

  it('T-P5S1: a failing read shows "Couldn\'t load the departments." with Retry inside the section; the page header stays', async () => {
    stubApi({ departments: () => apiError(500) });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(couldntLoad("the departments"));
    expect(
      within(alert).getByRole("button", { name: /retry/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/cost, change, tokens and top model/i),
    ).toBeInTheDocument();
  });
});

describe("DepartmentsContent -- the date range drives the table", () => {
  it("clears an errored table when the date range changes, without a Retry click", async () => {
    const seven = resolvePreset("7d");
    const okFrom = [seven.dateFrom, previousRange(seven).dateFrom];
    const sevenData = [
      row({
        departmentId: "dept-mkt",
        departmentName: "Marketing",
        cost: 77.7,
      }),
    ];
    stubApi({
      departments: (url) =>
        okFrom.includes(url.searchParams.get("dateFrom") ?? "")
          ? apiResponse(departmentsBody(sevenData))
          : apiError(500),
    });
    renderWithProviders(
      <>
        <DateRangePicker />
        <DepartmentsContent />
      </>,
      URL_PARAMS,
    );
    await screen.findByRole("alert");

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /7d — last 7 days/i }));

    const card = await rowFor("Marketing");
    expect(textOf(card)).toContain("$77.70");
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
  });

  it("refetches and re-renders the rows for a new range", async () => {
    const seven = resolvePreset("7d");
    const sevenData = [
      row({
        departmentId: "dept-mkt",
        departmentName: "Marketing",
        cost: 77.7,
      }),
    ];
    const stub = stubApi({
      departments: (url) =>
        apiResponse(
          departmentsBody(
            url.searchParams.get("dateFrom") === seven.dateFrom
              ? sevenData
              : DEPARTMENTS,
          ),
        ),
    });
    renderWithProviders(
      <>
        <DateRangePicker />
        <DepartmentsContent />
      </>,
    );
    expect(orderedNames(await loadedLinks())).toEqual(NAMES);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /7d — last 7 days/i }));

    await waitFor(() => {
      const requests = requestParams(stub.departmentsRequests());
      expect(requests).toContainEqual(seven);
      expect(requests).toContainEqual(previousRange(seven));
    });
    await waitFor(() => expect(departmentLinks()).toHaveLength(1));
    expect(textOf(await rowFor("Marketing"))).toContain("$77.70");
    expect(screen.queryByText("Engineering")).not.toBeInTheDocument();
    // The row links follow the new range too.
    expect(
      hrefOf(await linkFor("Marketing")).searchParams.get("dateFrom"),
    ).toBe(seven.dateFrom);
  });

  // T-PF2-3 (implementation-phases — Performance and caching; Design System —
  // Caching Strategy: "Date-range changes keep the previous data on screen ...
  // with the 'updating' state the Ranking page shows"): the previous rows stay,
  // the region is marked busy (`aria-busy`), and no skeleton replaces them.
  it("T-PF2-3: keeps the previous rows with the updating state while a new range is pending", async () => {
    const seven = resolvePreset("7d");
    stubApi({
      departments: (url) =>
        apiResponse(
          departmentsBody(
            url.searchParams.get("dateFrom") === seven.dateFrom
              ? [
                  row({
                    departmentId: "dept-mkt",
                    departmentName: "Marketing",
                    cost: 77.7,
                  }),
                ]
              : DEPARTMENTS,
          ),
        ),
    });
    const { container } = renderWithProviders(
      <>
        <DateRangePicker />
        <DepartmentsContent />
      </>,
    );
    expect(orderedNames(await loadedLinks())).toEqual(NAMES);
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();

    const hold = holdFetch(
      (url) =>
        url.pathname === "/api/departments" &&
        url.searchParams.get("dateFrom") === seven.dateFrom,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /7d — last 7 days/i }));
    await hold.arrived;

    expect(orderedNames(departmentLinks())).toEqual(NAMES);
    expect(container.querySelector(SKELETON)).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    hold.release();
    await waitFor(() => expect(departmentLinks()).toHaveLength(1));
    expect(textOf(await rowFor("Marketing"))).toContain("$77.70");
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });
});

// Design System -- Navigation (Sidebar) table, Departments row (2026-11-16):
// a table with the columns "cost, change, tokens, teams, top model" after the
// department name; the table is the shared UsageTable, so it carries the list
// toolbar (D-19: search + Columns + Export CSV) and sorts by cost descending.
describe("DepartmentsContent -- table structure and toolbar", () => {
  it("renders a table captioned Departments with the name, cost, change, tokens, teams and top-model columns", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    const table = screen.getByRole("table", { name: "Departments" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.trim() ?? "");
    for (const name of [
      /^Department/i,
      /^Cost/,
      /^Change/,
      /^Tokens/,
      /^Teams/,
      /^Top model/i,
    ]) {
      expect(headers.some((header) => name.test(header))).toBe(true);
    }
    expect(
      within(table).getByRole("columnheader", { name: /^Cost/ }),
    ).toHaveAttribute("aria-sort", "descending");
  });

  it("puts search, Columns and Export CSV in the table toolbar (D-19, SH-70, SH-73)", async () => {
    stubApi({ departments: departmentsFor() });
    const view = renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    const root = view.container.querySelector(
      '[data-slot="usage-table"]',
    ) as HTMLElement;
    expect(root).not.toBeNull();
    expect(within(root).getByRole("searchbox")).toBeInTheDocument();
    expect(
      within(root).getByRole("button", { name: "Columns" }),
    ).toBeInTheDocument();
    expect(
      within(root).getByRole("button", { name: "Export CSV" }),
    ).toBeInTheDocument();
  });

  it("filters the rows by department name from the search box (D-19)", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    await userEvent.setup().type(screen.getByRole("searchbox"), "Data");

    await waitFor(() => expect(departmentLinks()).toHaveLength(1));
    expect(departmentLinks()[0]).toHaveTextContent("Data Science");
  });
});

// Design System -- Responsive Tables / design plan D-11: below md the table
// becomes a card list driven by the same columns, so every department is still
// reachable by its link.
describe("DepartmentsContent -- mobile card list (viewport below 768px)", () => {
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

  it("shows one list item per department, titled by its detail link, and no table", async () => {
    stubApi({ departments: departmentsFor() });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const list = await screen.findByRole("list", { name: "Departments" });
    const items = within(list).getAllByRole("listitem");

    expect(items).toHaveLength(DEPARTMENTS.length);
    expect(
      within(items[0] as HTMLElement).getByRole("link", {
        name: "Engineering",
      }),
    ).toHaveAttribute(
      "href",
      expect.stringContaining("/dashboard/departments/dept-eng"),
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

// Design System -- Price missing (unit PM1), PM-D2 and PM-D6 / T-PM4: a
// department's cost is a sum; with a model that has no price it shows the
// amount, "incomplete" and the count, and no change vs the previous period; the
// CSV keeps the number and gains a "Models without a price" column.
describe("DepartmentsContent — price missing (PM-D2, PM-D6, T-PM4)", () => {
  const FLAGGED = [
    { ...(DEPARTMENTS[0] as DepartmentRow), priceMissingCount: 1 },
    ...DEPARTMENTS.slice(1),
  ];

  it("adds 'incomplete' and the count to the flagged department and drops its change; a complete department keeps both as before", async () => {
    stubApi({ departments: departmentsFor(FLAGGED) });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);

    const flagged = await rowFor("Engineering");
    expect(flagged).toHaveTextContent("$600.00");
    expect(flagged).toHaveTextContent("incomplete");
    expect(flagged).toHaveTextContent("1 model has no price today");
    expect(
      within(flagged).queryByRole("img", { name: /vs previous period/ }),
    ).toBeNull();
    const complete = await rowFor("Data Science");
    expect(complete).not.toHaveTextContent("incomplete");
    expect(
      within(complete).getByRole("img", { name: /vs previous period/ }),
    ).toBeVisible();
  });

  it("CSV: keeps the number and adds a 'Models without a price' column with the count", async () => {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return "blob:departments-test";
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    stubApi({ departments: departmentsFor(FLAGGED) });
    renderWithProviders(<DepartmentsContent />, URL_PARAMS);
    await loadedLinks();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Export CSV" }));

    const [head = [], ...records] = ((await blobs[0]?.text()) ?? "")
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.split(","));
    const eng = records.find(
      (r) => r[head.indexOf("Department")] === "Engineering",
    );
    expect(eng?.[head.indexOf("Cost")]).toBe("600");
    expect(eng?.[head.indexOf("Models without a price")]).toBe("1");
  });
});

// Source: implementation-phases Performance and caching, T-PF2-3 (blocker B2);
// Design System — Caching Strategy, "PERF-2 agent decisions" (a badge needs
// neither period to be placeholder data).
describe("DepartmentsBody -- placeholder data (T-PF2-3)", () => {
  it("T-PF2-3: shows no Change badge while the current range is placeholder and only the previous range has resolved", async () => {
    stubApi({
      departments: (url) =>
        apiResponse(
          departmentsBody([
            departmentRowFixture({
              departmentId: "dept-eng",
              departmentName: "Engineering",
              cost: costFor(url),
            }),
          ]),
        ),
    });
    const ui = (range: typeof FIRST) => (
      <DepartmentsBody range={range} urlRange={{}} />
    );
    const view = renderWithProviders(ui(FIRST));
    await expectNoDeltaWhileCurrentHeld(view, ui, "/api/departments");
  });

  // Design System -- Caching Strategy, PERF-2 agent decisions (reviewer W1).
  it("T-PF2-3: while placeholder, Export CSV is disabled", async () => {
    stubApi({
      departments: () =>
        apiResponse(
          departmentsBody([
            departmentRowFixture({
              departmentId: "dept-eng",
              departmentName: "Engineering",
            }),
          ]),
        ),
    });
    const ui = (range: typeof FIRST) => (
      <DepartmentsBody range={range} urlRange={{}} />
    );
    const view = renderWithProviders(ui(FIRST));
    await screen.findByRole("link", { name: "Engineering" });
    expect(screen.getByRole("button", { name: /export/i })).toBeEnabled();

    const hold = holdFetch(
      (url) =>
        url.pathname === "/api/departments" &&
        url.searchParams.get("dateFrom") === SECOND_FROM,
    );
    view.rerender(ui({ dateFrom: SECOND_FROM, dateTo: "2026-02-20" }));
    await hold.arrived;
    expect(screen.getByRole("button", { name: /export/i })).toBeDisabled();
    hold.release();
  });

  it("T-PF2-3: while placeholder, the empty state does not claim the old data's emptiness for the new range", async () => {
    stubApi({ departments: () => apiResponse(departmentsBody([])) });
    const ui = (range: typeof FIRST) => (
      <DepartmentsBody range={range} urlRange={{}} />
    );
    const view = renderWithProviders(ui(FIRST));
    await screen.findByText(/No departments with usage between 2026-01-11/);

    const hold = holdFetch(
      (url) =>
        url.pathname === "/api/departments" &&
        url.searchParams.get("dateFrom") === SECOND_FROM,
    );
    view.rerender(ui({ dateFrom: SECOND_FROM, dateTo: "2026-02-20" }));
    await hold.arrived;
    expect(
      screen.queryByText(/No departments with usage between 2026-02-11/),
    ).toBeNull();
    hold.release();
    await screen.findByText(/No departments with usage between 2026-02-11/);
  });
});
const SECOND_FROM = "2026-02-11";
