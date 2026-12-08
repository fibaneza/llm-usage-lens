import { expect, type Page, test } from "@playwright/test";

import { collectConsoleErrors } from "./support/console-errors";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Design System - Journeys, T-P5J3 (unit P5J) and Ranking Page (unit RTH1,
// user 2026-12-09): Ranking, each tab by click and by keyboard, the URL
// follows, back restores. Per-tab rows and requests, sort, filter, CSV and axe
// are asserted in ranking.spec.ts and are not repeated (Rule 60.24a); this
// journey adds keyboard selection (Design System - Component Inventory, Tabs:
// Arrow/Home/End) and what the browser history does. A tab change pushes a
// history entry, so Back steps to the previous tab, and coming back from
// another page reopens the last tab. The model filter keeps replacing its
// entry and is not asserted here.
const RANKING_URL = /\/api\/ranking(\?|$)/;
const SYNC_STATUS_URL = /\/api\/sync-status(\?|$)/;
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const PAGE_URL = `/dashboard/ranking?dateFrom=${RANGE.dateFrom}&dateTo=${RANGE.dateTo}`;

type Tab = "departments" | "teams" | "services" | "users";

// Valid RankingResponseSchema rows (packages/shared - api-responses.ts).
const NAMES: Record<Tab, string> = {
  departments: "Engineering",
  teams: "Platform",
  services: "chatbot",
  users: "Alice Nguyen",
};

async function mockApi(page: Page): Promise<void> {
  await page.route(SYNC_STATUS_URL, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(RANKING_URL, async (route) => {
    const url = new URL(route.request().url());
    const tab = (url.searchParams.get("tab") ?? "departments") as Tab;
    await route.fulfill({
      json: {
        data: {
          tab,
          rows: [
            {
              id: `${tab}-1`,
              name: NAMES[tab],
              cost: 100,
              costEstimated: tab === "users" || tab === "services",
              inputTokens: 1000,
              outputTokens: 500,
              invocations: 10,
            },
          ],
        },
      },
    });
  });
}

const TABS: ReadonlyArray<{ label: string; tab: Tab }> = [
  { label: "Departments", tab: "departments" },
  { label: "Teams", tab: "teams" },
  { label: "Services", tab: "services" },
  { label: "Users", tab: "users" },
];

test.describe("T-P5J3 ranking journey (Design System - Journeys)", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
  });

  test("tabs by keyboard follow the URL, and coming back from another page reopens the last tab (push history)", async ({
    page,
  }) => {
    const consoleErrors = collectConsoleErrors(page);
    await mockApi(page);

    await page.goto(PAGE_URL);
    await waitForHydration(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Cost ranking" }),
    ).toBeVisible();
    const tablist = page.getByRole("tablist", { name: "Ranking by" });
    const tabs = tablist.getByRole("tab");
    await expect(tabs).toHaveText(TABS.map(({ label }) => label));

    // Keyboard: ArrowRight moves focus and selects, URL and rows follow.
    await tabs.first().focus();
    for (const { label, tab } of TABS.slice(1)) {
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("tab", { name: label })).toBeFocused();
      await expect(page.getByRole("tab", { name: label })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page).toHaveURL(new RegExp(`[?&]tab=${tab}(&|$)`));
      await expect(page.locator("main").getByRole("table")).toContainText(
        NAMES[tab],
      );
    }

    // Home and End jump to the ends.
    await page.keyboard.press("Home");
    await expect(page.getByRole("tab", { name: "Departments" })).toBeFocused();
    await expect(page).toHaveURL(/[?&]tab=departments(&|$)/);
    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "Users" })).toBeFocused();
    await expect(page).toHaveURL(/[?&]tab=users(&|$)/);

    // A click after keyboard use moves selection and URL the same way.
    await page.getByRole("tab", { name: "Teams" }).click();
    await expect(page).toHaveURL(/[?&]tab=teams(&|$)/);
    await expect(page.getByRole("tab", { name: "Teams" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Leave for another page; one Back lands on the last tab (push history
    // leaves the tab entry on top), with the range and rows restored.
    await page
      .getByRole("link", { name: "Overview", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Cost overview" }),
    ).toBeVisible();
    await page.goBack();
    await waitForHydration(page);
    await expect(page).toHaveURL(/[?&]tab=teams(&|$)/);
    await expect(page).toHaveURL(new RegExp(`dateFrom=${RANGE.dateFrom}`));
    await expect(page.getByRole("tab", { name: "Teams" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("main").getByRole("table")).toContainText(
      NAMES.teams,
    );

    expect(consoleErrors).toEqual([]);
  });

  test("Back steps through the tabs in reverse order (RTH1: tab changes push history)", async ({
    page,
  }) => {
    const consoleErrors = collectConsoleErrors(page);
    await mockApi(page);

    await page.goto(PAGE_URL);
    await waitForHydration(page);
    await expect(
      page.getByRole("tab", { name: "Departments" }),
    ).toHaveAttribute("aria-selected", "true");

    const tabParam = (url: URL) => url.searchParams.get("tab") ?? "departments";
    const table = page.locator("main").getByRole("table");

    // Two tab changes: one by click, one by keyboard.
    await page.getByRole("tab", { name: "Teams" }).click();
    await expect(page).toHaveURL(/[?&]tab=teams(&|$)/);
    await page.getByRole("tab", { name: "Teams" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Services" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page).toHaveURL(/[?&]tab=services(&|$)/);
    await expect(table).toContainText(NAMES.services);

    // Back returns to Teams: selection, URL and rows.
    await page.goBack();
    await expect(page).toHaveURL((url) => tabParam(url) === "teams");
    await expect(page.getByRole("tab", { name: "Teams" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(table).toContainText(NAMES.teams);

    // Back again returns to the first tab, Departments.
    await page.goBack();
    await expect(page).toHaveURL((url) => tabParam(url) === "departments");
    await expect(page).toHaveURL(new RegExp(`dateFrom=${RANGE.dateFrom}`));
    await expect(
      page.getByRole("tab", { name: "Departments" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(table).toContainText(NAMES.departments);

    expect(consoleErrors).toEqual([]);
  });
});
