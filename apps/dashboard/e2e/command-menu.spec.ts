import { expect, test } from "@playwright/test";

import { expectNoBlockingViolations } from "./support/axe";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Source: Design System - CommandMenu with real data (unit P5C, T-P5C6): open
// the menu with the keyboard, type a team name, Enter opens that team's page;
// axe on the open menu. The list routes are fulfilled from fixtures so the
// assertions do not depend on the seeded range (Rule 60.24); the team is the
// default seed's "Payments" (id team-payments), so its detail page is real.
// Group, request and state rules are proved in CommandMenu.test.tsx (Rule
// 60.24a: one layer per behaviour).
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const START = `/dashboard?dateFrom=${RANGE.dateFrom}&dateTo=${RANGE.dateTo}`;
const totals = {
  cost: 10,
  modelCost: 10,
  nonModelCost: 0,
  inputTokens: 1,
  outputTokens: 1,
  invocations: 1,
};

test.describe("command menu with real data (T-P5C6)", () => {
  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    await context.route(/\/api\/teams(\?|$)/, (route) =>
      route.fulfill({
        json: {
          data: {
            teams: [
              {
                teamId: "team-payments",
                teamName: "Payments",
                departmentId: "dept-engineering",
                departmentName: "Engineering",
                ...totals,
                serviceCount: 1,
                userCount: 1,
                taggedTokens: 1,
                totalTokens: 2,
              },
            ],
          },
        },
      }),
    );
    for (const [path, key] of [
      [/\/api\/departments(\?|$)/, "departments"],
      [/\/api\/services(\?|$)/, "services"],
      [/\/api\/users(\?|$)/, "users"],
    ] as const) {
      await context.route(path, (route) =>
        route.fulfill({ json: { data: { [key]: [] } } }),
      );
    }
    await page.goto(START);
    await waitForHydration(page);
  });

  test("Ctrl+K, a team name and Enter open the team page with the date range", async ({
    page,
  }) => {
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await page.keyboard.type("Payments");
    const option = dialog.getByRole("option", { name: /Payments/ });
    await expect(option).toBeVisible();
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(
      new RegExp(
        `/dashboard/teams/team-payments\\?dateFrom=${RANGE.dateFrom}&dateTo=${RANGE.dateTo}$`,
      ),
    );
    await expect(dialog).toBeHidden();
  });

  test("the open menu, with real entries, has no blocking axe violation", async ({
    page,
  }) => {
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("option", { name: /Payments/ }),
    ).toBeVisible();

    await expectNoBlockingViolations(page);
  });

  // T-P5A2, WCAG 2.4.3 (Design System - Accessibility audit, command menu
  // focus return): the menu is opened by state, so it restores the element
  // focused before the shortcut.
  test("Ctrl+K then Escape returns focus to the element focused before", async ({
    page,
  }) => {
    const before = page.getByRole("button", { name: "Refresh data" });
    await before.focus();
    await expect(before).toBeFocused();

    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await expect(before).toBeFocused();
  });
});
