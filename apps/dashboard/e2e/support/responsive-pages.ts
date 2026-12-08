import { expect, type Page } from "@playwright/test";

import { waitForHydration } from "./hydration";
import { LL_TEAM, LL_USER, PROBE_TEAM } from "./responsive-tables";

// Design System - Responsive checks (unit P5R): the page inventory the
// T-P5R1, T-P5R4 and T-P5R5 specs walk. Pages come from the accessibility
// audit's role matrix (e2e/accessibility.spec.ts, T-P5A6) plus the detail,
// edit and LiteLLM route pages RV1 found (T-RV2). A redirecting entry URL
// (/dashboard/home, /dashboard/litellm, /dashboard/settings) lands on a page
// already listed, so it is not listed twice.

export const P5R_WIDTHS = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
] as const;

const CREATED_TEAM_ID = "appteam-00000000-0000-4000-8000-000000000001";
export const DEPARTMENT_PAGE = "/dashboard/departments/dept-engineering";
export const TEAM_PAGE = `/dashboard/teams/${PROBE_TEAM}`;

export type PageGroup = {
  name: string;
  roles: readonly string[];
  pages: readonly string[];
  // false for pages outside the dashboard shell (no sidebar, no top bar).
  shell?: boolean;
  // The group's pages read the LiteLLM API (Rule 60.24: no real LiteLLM).
  mockLiteLLM?: boolean;
};

export const PAGE_GROUPS: readonly PageGroup[] = [
  {
    name: "admin usage pages",
    roles: ["internal-admin"],
    pages: [
      "/dashboard",
      "/dashboard/me",
      "/dashboard/team-usage",
      "/dashboard/ranking",
      "/dashboard/departments",
      DEPARTMENT_PAGE,
      "/dashboard/teams",
      TEAM_PAGE,
      "/dashboard/services",
      "/dashboard/users",
      "/dashboard/account",
    ],
  },
  {
    name: "admin management pages",
    roles: ["internal-admin"],
    pages: [
      "/dashboard/manage/users",
      "/dashboard/manage/team",
      "/dashboard/manage/audit",
      `/dashboard/manage/team/${PROBE_TEAM}`,
      `/dashboard/manage/team/${PROBE_TEAM}?view=budgets`,
      `/dashboard/manage/team/${PROBE_TEAM}?view=keys`,
      `/dashboard/manage/team/${CREATED_TEAM_ID}`,
      `/dashboard/manage/team/${CREATED_TEAM_ID}/edit`,
    ],
  },
  {
    name: "admin LiteLLM pages",
    roles: ["internal-admin"],
    mockLiteLLM: true,
    pages: [
      "/dashboard/manage/litellm/organisation",
      "/dashboard/manage/litellm/teams",
      "/dashboard/manage/litellm/users",
      `/dashboard/manage/litellm/teams/${LL_TEAM}`,
      `/dashboard/manage/litellm/users/${LL_USER}`,
    ],
  },
  {
    name: "admin settings pages",
    roles: ["internal-admin"],
    pages: [
      "/dashboard/settings/accounts",
      "/dashboard/settings/sync",
      "/dashboard/settings/litellm/connection",
      "/dashboard/settings/litellm/gateway",
      "/dashboard/settings/litellm/users",
      "/dashboard/settings/litellm/team-links",
      "/dashboard/settings/litellm/guardrails",
      "/dashboard/settings/access/people",
      "/dashboard/settings/access/visibility",
      "/dashboard/settings/access/roles",
      "/dashboard/settings/access/identities",
      "/dashboard/settings/access/sign-in",
    ],
  },
  {
    // The nav loop in responsive.spec.ts covers the auditor on the rail; the
    // detail pages are not rail items.
    name: "auditor detail pages",
    roles: ["internal-auditor"],
    pages: [DEPARTMENT_PAGE, TEAM_PAGE],
  },
  {
    name: "org-admin pages",
    roles: ["internal-org-admin"],
    pages: [
      "/dashboard/manage/users",
      "/dashboard/manage/team",
      "/dashboard/settings/litellm/connection",
      "/dashboard/settings/litellm/team-links",
    ],
  },
  {
    name: "pages outside the shell",
    roles: ["internal-admin"],
    shell: false,
    pages: ["/account/setup", "/no-access"],
  },
];

// A page is settled when it answered, the shell hydrated (shell pages), the
// first heading shows and no section is still a skeleton (web-first, never a
// fixed wait; Rule 60.24).
export async function openSettled(
  page: Page,
  path: string,
  shell = true,
): Promise<void> {
  const response = await page.goto(path);
  expect(response?.status(), `${path} loads`).toBeLessThan(400);
  if (shell) {
    await waitForHydration(page);
    await expect(
      page.getByRole("heading", { level: 1 }).first(),
      `${path} shows its h1`,
    ).toBeVisible();
  } else {
    await expect(page.locator("main").first(), `${path} shows`).toBeVisible();
  }
  await expect(
    page.locator('[data-slot="skeleton"]'),
    `${path} has no skeleton left`,
  ).toHaveCount(0);
}
