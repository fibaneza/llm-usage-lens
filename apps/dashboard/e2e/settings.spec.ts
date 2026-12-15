import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { collectConsoleErrors } from "./support/console-errors";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Phase 4.9 Settings (implementation-phases -- Phase 4.9: account registry
// with Add Dialog / Edit Sheet / Deactivate confirmation, admin-only controls,
// sync status, data retention; Data Model -- API Routes, TTL and Data
// Retention; System Architecture -- Authentication & Access; Rule 60.24).
// /api/accounts and /api/sync-status are fulfilled from fixtures.
const ACCOUNTS_URL = /\/api\/accounts(\?|$)/;
const ACCOUNT_ITEM_URL = /\/api\/accounts\/\d{12}$/;
const SYNC_STATUS_URL = /\/api\/sync-status(\?|$)/;

const ACCOUNTS = [
  {
    accountId: "123456789012",
    accountName: "Payments Prod",
    departmentId: "dept-eng",
    departmentName: "Engineering",
    teamId: "team-pay",
    teamName: "Payments",
    region: "ap-southeast-2",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  },
  {
    accountId: "111122223333",
    accountName: "Legacy Sandbox",
    departmentId: "dept-eng",
    departmentName: "Engineering",
    teamId: "team-old",
    teamName: "Old",
    region: "ap-southeast-2",
    active: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  },
];

async function mockApi(page: Page) {
  await page.route(SYNC_STATUS_URL, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(ACCOUNTS_URL, (route) =>
    route.fulfill({ json: { data: ACCOUNTS } }),
  );
}

async function noHorizontalScroll(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
}

async function openSettings(page: Page) {
  await page.goto("/dashboard/settings/accounts");
  await waitForHydration(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Payments Prod")).toBeVisible();
}

test.describe("settings page -- admin", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
  });

  // Unit D: the registry (AWS accounts tab) and sync status plus retention
  // (Sync and data tab) are separate routes now.
  test("the AWS accounts tab shows the registry with the inactive account marked, no console errors", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    const consoleErrors = collectConsoleErrors(page);
    await mockApi(page);
    await openSettings(page);

    await expect(
      page.getByRole("row").filter({ hasText: "Legacy Sandbox" }),
    ).toContainText(/inactive/i);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  // Design System - "Sorting in the other tables (unit SRT1, 2026-11-24;
  // D-SR1)": the AWS accounts registry sorts in the browser with the one
  // SortableHeader; the sort lives in the URL, so a real reload keeps it.
  test("a header click sorts the registry, writes sort and dir to the URL and a reload keeps it (unit SRT1; D-SR1)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);
    const name = page.getByRole("columnheader", { name: "Name", exact: true });
    const firstName = () =>
      page.getByRole("row").nth(1).getByRole("cell").nth(1);
    await expect(firstName()).toHaveText("Payments Prod");
    await name.getByRole("button").click();
    await expect(page).toHaveURL(/sort=name/);
    await expect(name).toHaveAttribute("aria-sort", "ascending");
    await expect(firstName()).toHaveText("Legacy Sandbox");
    await page.reload();
    await waitForHydration(page);
    await expect(
      page.getByRole("columnheader", { name: "Name", exact: true }),
    ).toHaveAttribute("aria-sort", "ascending");
    await expect(firstName()).toHaveText("Legacy Sandbox");
  });

  // Phase 4.9b, Design System -- Settings page, Tag coverage (Rule 70.11):
  // the section renders on the Sync and data tab.
  test("the Sync and data tab shows the Tag coverage section with a meter or an empty state", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await page.goto("/dashboard/settings/sync");
    await waitForHydration(page);

    await expect(
      page.getByRole("heading", { level: 2, name: "Tag coverage" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("meter")
        .or(page.getByText(/No usage|No teams/))
        .first(),
    ).toBeVisible();
  });

  test("the Sync and data tab shows sync status and retention, no console errors", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    const consoleErrors = collectConsoleErrors(page);
    await mockApi(page);
    await page.goto("/dashboard/settings/sync");
    await waitForHydration(page);

    await expect(
      page.getByText(/never synced|has not synced yet/i),
    ).toBeVisible();
    await expect(page.getByText(/365 days/)).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Account registry" }),
    ).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("Add account opens a dialog; invalid input shows field errors", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);

    await page.getByRole("button", { name: /add account/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("AWS account ID", { exact: true }).fill("123");
    await dialog.getByRole("button", { name: "Add account" }).click();
    await expect(
      dialog.getByLabel("AWS account ID", { exact: true }),
    ).toHaveAttribute("aria-invalid", "true");
  });

  // D-ST5 (Design System - Settings, Accounts): ids are
  // generated by the server; only the 12-digit AWS account ID is typed.
  test("Add account asks for names, not Department ID or Team ID; the typed field is the AWS account ID", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);

    await page.getByRole("button", { name: /add account/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByLabel("AWS account ID", { exact: true }),
    ).toBeVisible();
    // AF-D2: one Department select and one Team select, no name field beside
    // a pick, no "Existing ..." label.
    await expect(
      dialog.getByRole("combobox", { name: "Department" }),
    ).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Team" })).toBeVisible();
    await expect(
      dialog.getByLabel("Department name", { exact: true }),
    ).toHaveCount(0);
    await expect(dialog.getByLabel("Team name", { exact: true })).toHaveCount(
      0,
    );
    await expect(dialog.getByLabel(/existing (department|team)/i)).toHaveCount(
      0,
    );
    await expect(
      dialog.getByLabel("Department ID", { exact: true }),
    ).toHaveCount(0);
    await expect(dialog.getByLabel("Team ID", { exact: true })).toHaveCount(0);
  });

  test("Edit opens a Sheet with the account ID read-only", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);

    await page.getByRole("button", { name: "Edit Payments Prod" }).click();
    const sheet = page.getByRole("dialog");
    await expect(
      sheet.getByLabel("AWS account ID", { exact: true }),
    ).toHaveValue("123456789012");
    await expect(
      sheet.getByLabel("AWS account ID", { exact: true }),
    ).toHaveAttribute("readonly", "");
  });

  test("Deactivate confirms, then sends DELETE", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    const deletes: string[] = [];
    await page.route(ACCOUNT_ITEM_URL, (route) => {
      deletes.push(
        `${route.request().method()} ${new URL(route.request().url()).pathname}`,
      );
      return route.fulfill({
        json: { data: { ...ACCOUNTS[0], active: false } },
      });
    });
    await openSettings(page);

    await page
      .getByRole("button", { name: "Deactivate Payments Prod" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Payments Prod");
    expect(deletes).toEqual([]);
    await dialog.getByRole("button", { name: "Deactivate" }).click();
    await expect
      .poll(() => deletes)
      .toEqual(["DELETE /api/accounts/123456789012"]);
  });

  // Design System - Add account (unit AF1, AF-D2..AF-D4), T-AF8: add an
  // account to an existing department and a new team; the status line names
  // only the new team; the registry row shows the account.
  test("T-AF8: adds an account to an existing department and a new team; the registry row shows it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const created: Record<string, unknown>[] = [];
    await page.route(SYNC_STATUS_URL, (route) =>
      route.fulfill({ json: { data: { state: "never-synced" } } }),
    );
    await page.route(ACCOUNTS_URL, (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        created.push(body);
        return route.fulfill({
          status: 201,
          json: {
            data: {
              ...ACCOUNTS[0],
              accountId: body.accountId,
              accountName: body.accountName,
              teamId: "team-brand-new",
              teamName: body.teamName,
            },
          },
        });
      }
      const added = created.map((body) => ({
        ...ACCOUNTS[0],
        accountId: body.accountId,
        accountName: body.accountName,
        teamId: "team-brand-new",
        teamName: body.teamName,
      }));
      return route.fulfill({ json: { data: [...ACCOUNTS, ...added] } });
    });
    await openSettings(page);

    await page.getByRole("button", { name: /add account/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("AWS account ID", { exact: true })
      .fill("000000000000");
    await dialog
      .getByLabel("Account name", { exact: true })
      .fill("Brand New Prod");
    await dialog
      .getByRole("combobox", { name: "Department" })
      .selectOption("Engineering");
    await dialog
      .getByRole("combobox", { name: "Team" })
      .selectOption("New team…");
    await dialog.getByLabel("Team name", { exact: true }).fill("Brand New");
    await dialog.getByRole("button", { name: "Add account" }).click();

    const status = dialog.getByRole("status");
    await expect(status).toContainText("Added account Brand New Prod.");
    await expect(status).toContainText("New team Brand New.");
    await expect(status).not.toContainText("New department");
    expect(created).toEqual([
      {
        accountId: "000000000000",
        accountName: "Brand New Prod",
        departmentName: "Engineering",
        teamName: "Brand New",
        region: "ap-southeast-2",
      },
    ]);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Brand New Prod")).toBeVisible();
  });

  // Standing gate for a new interaction (Design System - Layout, breakpoints
  // 375 / 1440): axe (serious/critical) and no horizontal scroll with the Add
  // dialog and the Edit sheet open.
  for (const width of [375, 1440]) {
    test(`Add account dialog at ${width}px: no serious or critical axe violations and no horizontal scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);
      await openSettings(page);
      await page.getByRole("button", { name: /add account/i }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(
        page.getByLabel("AWS account ID", { exact: true }),
      ).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        results.violations.filter((v) =>
          ["serious", "critical"].includes(v.impact ?? ""),
        ),
      ).toEqual([]);
      expect(await noHorizontalScroll(page)).toBe(true);
    });

    test(`Edit account sheet at ${width}px: no serious or critical axe violations and no horizontal scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page);
      await openSettings(page);
      await page.getByRole("button", { name: "Edit Payments Prod" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(
        page.getByLabel("Account name", { exact: true }),
      ).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        results.violations.filter((v) =>
          ["serious", "critical"].includes(v.impact ?? ""),
        ),
      ).toEqual([]);
      expect(await noHorizontalScroll(page)).toBe(true);
    });
  }

  test("has no serious or critical axe violations", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);
    const results = await new AxeBuilder({ page }).analyze();
    expect(
      results.violations.filter((v) =>
        ["serious", "critical"].includes(v.impact ?? ""),
      ),
    ).toEqual([]);
  });
});

test.describe("settings page -- non-admin", () => {
  test("is read-only: registry visible, no write controls", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context);
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page);
    await openSettings(page);

    await expect(
      page.getByRole("button", { name: /add account/i }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^edit/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /deactivate/i })).toHaveCount(
      0,
    );
  });
});
