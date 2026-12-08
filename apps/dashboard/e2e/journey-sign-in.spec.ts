import { expect, test } from "@playwright/test";

import { E2E_BASE_URL } from "./support/constants";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Design System - Journeys, T-P5J1 (unit P5J): sign-in, the gate redirects, a
// forged session lands on the role's page, sign-out returns to the gate.
// What a lower layer already proves is not repeated (Rule 60.24a): the gate
// redirect of /dashboard (smoke.spec.ts), the 8-hour lifetime
// (session-lifetime.spec.ts), per-role landing and sidebar
// (role-landing.spec.ts). Only the main-project sign-out and the gate after it
// were unproved (base-path.spec.ts covers the prefixed project).
const SESSION_COOKIE = "authjs.session-token";

test.describe("T-P5J1 sign-in journey (Design System - Journeys)", () => {
  test("gate on a deep link, then a forged session on the role's page, then sign-out back at the gate", async ({
    browser,
  }) => {
    // A visitor without a session is stopped on a deep page, not only on /dashboard.
    const visitor = await browser.newContext({ baseURL: E2E_BASE_URL });
    const visitorPage = await visitor.newPage();
    await visitorPage.goto("/dashboard/ranking");
    await expect(visitorPage).toHaveURL(/\/sign-in/);
    await expect(
      visitorPage.getByRole("heading", { name: "LLM Usage Lens" }),
    ).toBeVisible();
    await visitor.close();

    // The same person with a forged session, in a fresh context (no role swap
    // in a used context), lands on the role's page: Cost overview for a global role.
    const context = await browser.newContext({ baseURL: E2E_BASE_URL });
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await stubUsageSourceReads(context);
    const page = await context.newPage();
    await page.goto("/dashboard");
    await waitForHydration(page);
    await expect(page).toHaveURL(/\/dashboard(\?|$)/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Cost overview" }),
    ).toBeVisible();

    // Sign out from the user menu returns to the gate and ends the session.
    await page.getByRole("button", { name: /open user menu/i }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(
      page.getByRole("heading", { name: "LLM Usage Lens" }),
    ).toBeVisible();
    expect(
      (await context.cookies()).filter(({ name }) => name === SESSION_COOKIE),
    ).toEqual([]);

    // The gate holds afterwards: a dashboard page is no longer reachable.
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/sign-in/);
    await page.goto("/dashboard/ranking");
    await expect(page).toHaveURL(/\/sign-in/);

    await context.close();
  });
});
