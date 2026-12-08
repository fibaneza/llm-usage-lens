import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// T-P5J4 (Design System - Journeys): Department -> detail -> team detail and
// back, with the date range kept. Single-page link and breadcrumb hrefs are
// asserted by departments, department-detail, teams and team-detail specs; this
// journey follows them in one browser session. Every /api read is fulfilled
// from fixtures (Rule 60.24).
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const START = `/dashboard/departments?dateFrom=${RANGE.dateFrom}&dateTo=${RANGE.dateTo}`;

const TOKENS = {
  inputTokens: 1_000,
  outputTokens: 500,
  invocations: 10,
};

const DEPARTMENT_ROW = {
  departmentId: "dept-eng",
  departmentName: "Engineering",
  cost: 600,
  modelCost: 600,
  nonModelCost: 0,
  ...TOKENS,
  teamCount: 1,
  topModel: "claude-opus",
};

const TEAM_ROW = {
  teamId: "team-a",
  teamName: "Platform",
  departmentId: "dept-eng",
  departmentName: "Engineering",
  cost: 600,
  modelCost: 600,
  nonModelCost: 0,
  ...TOKENS,
  serviceCount: 1,
  userCount: 1,
};

const DEPARTMENT_DETAIL = {
  ...DEPARTMENT_ROW,
  nonModelByCategory: [],
  dailyTrend: [],
  teams: [TEAM_ROW],
  teamTrend: [],
  topUsers: [],
};

const TEAM_DETAIL = {
  ...TEAM_ROW,
  nonModelByCategory: [],
  accounts: [],
  dailyTrend: [],
  byModel: [],
  services: [],
  users: [],
};

// Every API read the four pages make, with the range of each recorded so the
// journey can prove no page fell back to its default range.
async function mockApi(page: Page): Promise<URL[]> {
  const seen: URL[] = [];
  const record = (route: { request(): { url(): string } }) => {
    seen.push(new URL(route.request().url()));
  };
  await page.route(/\/api\/sync-status(\?|$)/, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(/\/api\/departments(\?|$)/, (route) => {
    record(route);
    return route.fulfill({
      json: { data: { departments: [DEPARTMENT_ROW] } },
    });
  });
  await page.route(/\/api\/departments\/dept-eng(\?|$)/, (route) => {
    record(route);
    return route.fulfill({ json: { data: DEPARTMENT_DETAIL } });
  });
  await page.route(/\/api\/teams(\?|$)/, (route) => {
    record(route);
    return route.fulfill({ json: { data: { teams: [TEAM_ROW] } } });
  });
  await page.route(/\/api\/teams\/team-a(\?|$)/, (route) => {
    record(route);
    return route.fulfill({ json: { data: TEAM_DETAIL } });
  });
  return seen;
}

function expectRange(url: string) {
  const parsed = new URL(url);
  expect(parsed.searchParams.get("dateFrom")).toBe(RANGE.dateFrom);
  expect(parsed.searchParams.get("dateTo")).toBe(RANGE.dateTo);
}

test.describe("T-P5J4 journey: department -> detail -> team detail and back, range kept (Design System - Journeys)", () => {
  test("follows the drill-down and back with the range in every URL and every request", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    await page.setViewportSize({ width: 1440, height: 900 });
    const seen = await mockApi(page);

    await page.goto(START);
    await waitForHydration(page);
    await page.getByRole("link", { name: "Engineering" }).click();

    await expect(page).toHaveURL(/\/dashboard\/departments\/dept-eng\?/);
    expectRange(page.url());
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(
      page.getByRole("heading", { name: "Engineering" }).first(),
    ).toBeVisible();

    await breadcrumb.getByRole("link", { name: "Departments" }).click();
    await expect(page).toHaveURL(/\/dashboard\/departments\?/);
    expectRange(page.url());
    await expect(page.getByRole("link", { name: "Engineering" })).toBeVisible();

    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Cost by team", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/teams\?/);
    expectRange(page.url());

    await page.getByRole("link", { name: "Platform" }).click();
    await expect(page).toHaveURL(/\/dashboard\/teams\/team-a\?/);
    expectRange(page.url());
    await expect(
      page.getByRole("heading", { name: "Platform" }).first(),
    ).toBeVisible();

    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Teams" })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/teams\?/);
    expect(new URL(page.url()).pathname).toBe("/dashboard/teams");
    expectRange(page.url());

    // Browser Back returns to the team detail, still on the same range.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\/teams\/team-a\?/);
    expectRange(page.url());
    await expect(
      page.getByRole("heading", { name: "Platform" }).first(),
    ).toBeVisible();

    // No page fell back to the default 30-day range: every current-period
    // request that carried a range used the journey's, or its previous period.
    const ranged = seen.filter((url) => url.searchParams.has("dateFrom"));
    expect(ranged.length).toBeGreaterThan(0);
    for (const url of ranged) {
      expect(["2026-01-11", "2026-01-01"]).toContain(
        url.searchParams.get("dateFrom"),
      );
    }
  });
});
