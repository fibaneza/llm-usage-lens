import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// T-P5J6 (Design System - Journeys): a date-range change updates every section
// of the page and survives navigation. The Overview preset change is asserted
// by overview.spec.ts and the picker's URL by date-range.spec.ts; this journey
// changes the range on the department detail page (KPI, teams table, team
// chart, top users) and then navigates. /api reads are fulfilled from fixtures
// keyed on the requested range (Rule 60.24).
const OLD = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const NEW = { dateFrom: "2026-01-25", dateTo: "2026-01-28" };
const START = `/dashboard/departments/dept-eng?dateFrom=${OLD.dateFrom}&dateTo=${OLD.dateTo}`;

function team(teamId: string, teamName: string, cost: number) {
  return {
    teamId,
    teamName,
    departmentId: "dept-eng",
    departmentName: "Engineering",
    cost,
    modelCost: cost,
    nonModelCost: 0,
    inputTokens: cost * 1_000,
    outputTokens: cost * 500,
    invocations: cost,
    serviceCount: 1,
    userCount: 1,
    taggedTokens: cost * 1_000,
    totalTokens: cost * 1_500,
  };
}

function user(userId: string, cost: number) {
  return {
    userId,
    cost,
    costEstimated: true,
    inputTokens: 1_000,
    outputTokens: 500,
    invocations: 10,
  };
}

function detail(
  cost: number,
  teamId: string,
  teamName: string,
  userId: string,
  day: string,
) {
  return {
    departmentId: "dept-eng",
    departmentName: "Engineering",
    cost,
    modelCost: cost,
    nonModelCost: 0,
    inputTokens: cost * 1_000,
    outputTokens: cost * 500,
    invocations: cost,
    teamCount: 1,
    topModel: "claude-opus",
    nonModelByCategory: [],
    dailyTrend: [],
    teams: [team(teamId, teamName, cost)],
    teamTrend: [{ date: day, teams: [{ teamId, cost }] }],
    topUsers: [user(userId, cost)],
  };
}

const OLD_DETAIL = detail(600, "team-a", "Platform", "alice", "2026-01-19");
const NEW_DETAIL = detail(77, "team-b", "Research", "bob", "2026-01-27");
const PREVIOUS_DETAIL = detail(50, "team-a", "Platform", "alice", "2026-01-15");

async function mockApi(page: Page): Promise<URL[]> {
  const teamsRequests: URL[] = [];
  await page.route(/\/api\/sync-status(\?|$)/, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(/\/api\/departments\/dept-eng(\?|$)/, (route) => {
    const from = new URL(route.request().url()).searchParams.get("dateFrom");
    const body =
      from === OLD.dateFrom
        ? OLD_DETAIL
        : from === NEW.dateFrom
          ? NEW_DETAIL
          : PREVIOUS_DETAIL;
    return route.fulfill({ json: { data: body } });
  });
  await page.route(/\/api\/teams(\?|$)/, (route) => {
    teamsRequests.push(new URL(route.request().url()));
    return route.fulfill({
      json: { data: { teams: [team("team-b", "Research", 77)] } },
    });
  });
  await page.route(/\/api\/departments(\?|$)/, (route) =>
    route.fulfill({ json: { data: { departments: [] } } }),
  );
  return teamsRequests;
}

test.describe("T-P5J6 journey: a date-range change updates every section and survives navigation (Design System - Journeys)", () => {
  test("a picked range replaces every section, then carries to another page and back", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    await page.setViewportSize({ width: 1440, height: 900 });
    const teamsRequests = await mockApi(page);

    await page.goto(START);
    await waitForHydration(page);
    const total = page.getByRole("group", { name: "Total cost" });
    await expect(total).toContainText("$600.00");
    const teams = page.getByRole("region", { name: "Teams breakdown" });
    const users = page.getByRole("region", { name: "Top users" });
    await expect(teams).toContainText("Platform");
    await expect(users).toContainText("alice");

    await page.getByRole("button", { name: /custom date range/i }).click();
    await page
      .getByRole("button", { name: /January 25(st|nd|rd|th), 2026/ })
      .first()
      .click();
    await page
      .getByRole("button", { name: /January 28(st|nd|rd|th), 2026/ })
      .first()
      .click();

    await expect(page).toHaveURL(/dateFrom=2026-01-25/);
    await expect(total).toContainText("$77.00");
    await expect(teams).toContainText("Research");
    await expect(teams).not.toContainText("Platform");
    await expect(
      page.getByRole("region", { name: "Cost by team over time" }),
    ).toBeVisible();
    await expect(users).toContainText("bob");
    await expect(users).not.toContainText("alice");
    await expect(
      page.getByRole("button", {
        name: "Jan 25 – Jan 28 — custom date range",
      }),
    ).toBeVisible();

    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Cost by team", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/teams\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get("dateFrom")).toBe(NEW.dateFrom);
    expect(url.searchParams.get("dateTo")).toBe(NEW.dateTo);
    await expect(page.getByRole("link", { name: "Research" })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Jan 25 – Jan 28 — custom date range",
      }),
    ).toBeVisible();
    expect(
      teamsRequests.some(
        (request) =>
          request.searchParams.get("dateFrom") === NEW.dateFrom &&
          request.searchParams.get("dateTo") === NEW.dateTo,
      ),
    ).toBe(true);

    // Back returns to the department with the new range, not the old one.
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\/departments\/dept-eng\?/);
    expect(new URL(page.url()).searchParams.get("dateFrom")).toBe(NEW.dateFrom);
    await expect(total).toContainText("$77.00");
  });
});
