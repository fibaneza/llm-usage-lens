import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// T-P5J5 (Design System - Journeys): Settings, create, edit and deactivate an
// account as internal-admin; the registry shows each step. settings.spec.ts
// asserts each dialog alone; this journey runs the three steps in one session
// and asserts the registry after each and where focus returns. /api/accounts
// is a stateful in-test registry served by page.route (Rule 60.24), so no
// table is written and nothing needs restoring.
const ACCOUNTS_URL = /\/api\/accounts(\?|$)/;
const ACCOUNT_ITEM_URL = /\/api\/accounts\/(\d{12})$/;
const STAMP = "2026-01-01T00:00:00.000Z";

type Row = {
  accountId: string;
  accountName: string;
  departmentId: string;
  departmentName: string;
  teamId: string;
  teamName: string;
  region: "ap-southeast-2";
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

const SEED: Row = {
  accountId: "123456789012",
  accountName: "Payments Prod",
  departmentId: "dept-eng",
  departmentName: "Engineering",
  teamId: "team-pay",
  teamName: "Payments",
  region: "ap-southeast-2",
  active: true,
  createdAt: STAMP,
  updatedAt: STAMP,
};

async function mockRegistry(page: Page): Promise<string[]> {
  const rows: Row[] = [{ ...SEED }];
  const writes: string[] = [];
  await page.route(/\/api\/sync-status(\?|$)/, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(ACCOUNTS_URL, (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON() as {
        accountId: string;
        accountName: string;
        departmentName: string;
        teamName: string;
      };
      writes.push("POST /api/accounts");
      const created: Row = {
        ...SEED,
        accountId: body.accountId,
        accountName: body.accountName,
        departmentName: body.departmentName,
        teamId: "team-journey",
        teamName: body.teamName,
      };
      rows.push(created);
      return route.fulfill({ status: 201, json: { data: created } });
    }
    return route.fulfill({ json: { data: rows } });
  });
  await page.route(ACCOUNT_ITEM_URL, (route) => {
    const request = route.request();
    const id = ACCOUNT_ITEM_URL.exec(new URL(request.url()).pathname)?.[1];
    const row = rows.find((r) => r.accountId === id);
    if (!row) {
      return route.fulfill({
        status: 404,
        json: { error: { code: "NOT_FOUND", message: "Not found" } },
      });
    }
    writes.push(`${request.method()} /api/accounts/${id}`);
    if (request.method() === "PATCH") {
      Object.assign(row, request.postDataJSON() as Partial<Row>);
    } else if (request.method() === "DELETE") {
      row.active = false;
    }
    return route.fulfill({ json: { data: row } });
  });
  return writes;
}

test.describe("T-P5J5 journey: settings account lifecycle as internal-admin (Design System - Journeys)", () => {
  test("create, edit and deactivate an account; the registry shows each step and focus returns", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await page.setViewportSize({ width: 1440, height: 900 });
    const writes = await mockRegistry(page);

    await page.goto("/dashboard/settings/accounts");
    await waitForHydration(page);
    const row = (name: string) =>
      page.getByRole("row").filter({ hasText: name });
    await expect(row("Payments Prod")).toContainText("Active");

    // Create.
    const add = page.getByRole("button", { name: /add account/i });
    await add.click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("AWS account ID", { exact: true })
      .fill("000000000000");
    await dialog
      .getByLabel("Account name", { exact: true })
      .fill("Journey Prod");
    await dialog
      .getByRole("combobox", { name: "Department" })
      .selectOption("Engineering");
    await dialog
      .getByRole("combobox", { name: "Team" })
      .selectOption("New team…");
    await dialog.getByLabel("Team name", { exact: true }).fill("Journeys");
    await dialog.getByRole("button", { name: "Add account" }).click();
    await expect(dialog.getByRole("status")).toContainText(
      "Added account Journey Prod.",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
    await expect(row("Journey Prod")).toContainText("Active");
    await expect(row("Journey Prod")).toContainText("Journeys");

    // Edit: the saved name replaces the old one in the registry.
    await page.getByRole("button", { name: "Edit Journey Prod" }).click();
    const sheet = page.getByRole("dialog");
    await sheet
      .getByLabel("Account name", { exact: true })
      .fill("Journey Renamed");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toBeHidden();
    await expect(row("Journey Renamed")).toContainText("Active");
    await expect(page.getByText("Journey Prod", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "Edit Journey Renamed" }),
    ).toBeFocused();

    // Deactivate: confirmation, then the row is marked inactive and loses the
    // Deactivate control.
    await page
      .getByRole("button", { name: "Deactivate Journey Renamed" })
      .click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("Journey Renamed");
    await confirm.getByRole("button", { name: "Deactivate" }).click();
    await expect(confirm).toBeHidden();
    await expect(row("Journey Renamed")).toContainText(/inactive/i);
    await expect(
      page.getByRole("button", { name: "Deactivate Journey Renamed" }),
    ).toHaveCount(0);
    await expect(row("Payments Prod")).toContainText("Active");

    expect(writes).toEqual([
      "POST /api/accounts",
      "PATCH /api/accounts/000000000000",
      "DELETE /api/accounts/000000000000",
    ]);
  });
});
