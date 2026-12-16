import { expect, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Source: docs/specs/2026-05-15-design-system.md - Route-level states (unit
// UI1): document title (T-UI1-4, WCAG 2.4.2) and skip link (T-UI1-5, WCAG 2.4.1).
test.describe("route-level states (unit UI1)", () => {
  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await stubUsageSourceReads(context);
    await page.goto("/dashboard/ranking");
    await waitForHydration(page);
  });

  test("T-UI1-4: the document title is the page title plus the app name", async ({
    page,
  }) => {
    await expect(page).toHaveTitle("Cost ranking · LLM Usage Lens");
  });

  test("T-UI1-5: the first Tab stop is Skip to content and it focuses the main region", async ({
    page,
  }) => {
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
  });
});
