import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Design System -- Section states (units P5S1, P5S2; 2026-12-01), T-P5S6:
// every Usage page that fetches in the browser shows each section's empty
// state, one sentence naming what is empty and the range (T-P5S3), when the
// read answers with no rows. The `/api/*` reads are fulfilled with empty
// answers (Rule 60.24: no real data). Not the error state and not a skeleton
// that never ends: no alert, no Retry, no skeleton once the page settles.
// Groups B and C (Ranking, departments, teams, services, users).
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const QUERY = `dateFrom=${RANGE.dateFrom}&dateTo=${RANGE.dateTo}`;
const BETWEEN = `between ${RANGE.dateFrom} and ${RANGE.dateTo}`;

const SYNC_STATUS_URL = /\/api\/sync-status(\?|$)/;
const RANKING_URL = /\/api\/ranking(\?|$)/;
const DEPARTMENTS_URL = /\/api\/departments(\?|$)/;
const DEPARTMENT_URL = /\/api\/departments\/dept-eng(\?|$)/;
const TEAMS_URL = /\/api\/teams(\?|$)/;
const TEAM_URL = /\/api\/teams\/team-a(\?|$)/;
const SERVICES_URL = /\/api\/services(\?|$)/;
const USERS_URL = /\/api\/users(\?|$)/;

// A detail with usage but no rows in any section: the section-level empty case.
const DEPARTMENT_NO_ROWS = {
  departmentId: "dept-eng",
  departmentName: "Engineering",
  cost: 600,
  modelCost: 550,
  nonModelCost: 50,
  inputTokens: 1_000_000,
  outputTokens: 500_000,
  invocations: 1_200,
  teamCount: 0,
  topModel: null,
  nonModelByCategory: [],
  teams: [],
  dailyTrend: [],
  topUsers: [],
  teamTrend: [],
};

const TEAM_NO_ROWS = {
  teamId: "team-a",
  teamName: "Platform",
  departmentId: "dept-eng",
  departmentName: "Engineering",
  cost: 600,
  modelCost: 550,
  nonModelCost: 50,
  inputTokens: 1_000_000,
  outputTokens: 500_000,
  invocations: 1_200,
  serviceCount: 0,
  userCount: 0,
  taggedTokens: 1_000_000,
  totalTokens: 1_500_000,
  nonModelByCategory: [],
  accounts: [],
  dailyTrend: [],
  byModel: [],
  services: [],
  users: [],
};

async function open(page: Page, path: string) {
  await page.goto(`${path}?${QUERY}`);
  await waitForHydration(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

// The page has settled into its empty states: no error, no Retry.
async function expectNoError(page: Page) {
  await expect(
    page.getByRole("alert").filter({ hasText: /couldn.t load/i }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);
}

test.describe("empty states on the Usage pages (T-P5S6)", () => {
  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route(SYNC_STATUS_URL, (route) =>
      route.fulfill({ json: { data: { state: "never-synced" } } }),
    );
  });

  test("Ranking: no rows says no usage for the range, no table and no error (T-P5S3)", async ({
    page,
  }) => {
    await page.route(RANKING_URL, (route) =>
      route.fulfill({ json: { data: { tab: "departments", rows: [] } } }),
    );
    await open(page, "/dashboard/ranking");

    await expect(page.getByText(`No usage ${BETWEEN}`)).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expectNoError(page);
  });

  test("Cost by department: no departments says so for the range (T-P5S3)", async ({
    page,
  }) => {
    await page.route(DEPARTMENTS_URL, (route) =>
      route.fulfill({ json: { data: { departments: [] } } }),
    );
    await open(page, "/dashboard/departments");

    await expect(
      page.getByText(`No departments with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expectNoError(page);
  });

  test("Department detail: Teams breakdown, Cost by team over time and Top users each say what is empty for the range (T-P5S3)", async ({
    page,
  }) => {
    await page.route(DEPARTMENT_URL, (route) =>
      route.fulfill({ json: { data: DEPARTMENT_NO_ROWS } }),
    );
    await open(page, "/dashboard/departments/dept-eng");

    await expect(
      page
        .getByRole("region", { name: "Teams breakdown" })
        .getByText(`No teams with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Cost by team over time" })
        .getByText(`No cost by team ${BETWEEN}`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Top users" })
        .getByText(`No users with usage ${BETWEEN}`),
    ).toBeVisible();
    await expectNoError(page);
  });

  test("Cost by team: no teams says so for the range; the Bedrock panel shows no error (T-P5S3)", async ({
    page,
  }) => {
    await page.route(DEPARTMENTS_URL, (route) =>
      route.fulfill({ json: { data: { departments: [] } } }),
    );
    await page.route(TEAMS_URL, (route) =>
      route.fulfill({ json: { data: { teams: [] } } }),
    );
    await open(page, "/dashboard/teams");

    await expect(
      page
        .getByRole("region", { name: "Bedrock" })
        .getByText(`No teams with usage ${BETWEEN}`),
    ).toBeVisible();
    await expectNoError(page);
  });

  test("Team detail: Services breakdown, Users breakdown and Model usage each say what is empty for the range (T-P5S3)", async ({
    page,
  }) => {
    await page.route(TEAM_URL, (route) =>
      route.fulfill({ json: { data: TEAM_NO_ROWS } }),
    );
    await open(page, "/dashboard/teams/team-a");

    await expect(
      page
        .getByRole("region", { name: "Services breakdown" })
        .getByText(`No services with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Users breakdown" })
        .getByText(`No users with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Model usage" })
        .getByText(`No model usage ${BETWEEN}`),
    ).toBeVisible();
    await expectNoError(page);
  });

  test("Cost by service: no services says so for the range (T-P5S3)", async ({
    page,
  }) => {
    await page.route(SERVICES_URL, (route) =>
      route.fulfill({ json: { data: { services: [] } } }),
    );
    await open(page, "/dashboard/services");

    await expect(
      page.getByText(`No services with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expectNoError(page);
  });

  test("Cost by user: no users says so for the range; the LiteLLM panel says 'No LiteLLM users' (T-P5S3)", async ({
    page,
  }) => {
    await page.route(USERS_URL, (route) =>
      route.fulfill({ json: { data: { users: [] } } }),
    );
    await open(page, "/dashboard/users");

    await expect(
      page
        .getByRole("region", { name: "Bedrock" })
        .getByText(`No users with usage ${BETWEEN}`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "LiteLLM" })
        .getByText("No LiteLLM users"),
    ).toBeVisible();
    await expectNoError(page);
  });
});
