import { expect, test } from "@playwright/test";

import {
  DEV_LOGIN_ONLY_REASON,
  E2E_PRODUCTION_SERVERS,
} from "./support/constants";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Contract R1 decision 7: the local login offers a role choice (the four
// global roles); the chosen role decides what the session can do.
test.describe("local login role choice", () => {
  test.skip(E2E_PRODUCTION_SERVERS, DEV_LOGIN_ONLY_REASON);
  test("offers the four global roles, defaulting to internal-admin", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    const select = page.getByLabel(/role/i);
    await expect(select).toHaveValue("internal-admin");
    for (const role of [
      "internal-admin",
      "internal-org-admin",
      "internal-auditor",
      "internal-viewer",
    ]) {
      await expect(select.locator(`option[value="${role}"]`)).toHaveCount(1);
    }
  });

  test("signing in as internal-viewer reaches the dashboard", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel(/role/i).selectOption("internal-viewer");
    await page
      .getByRole("button", { name: "Sign in as local developer" })
      .click();
    await expect(page).toHaveURL(/\/dashboard/);
  });

  // Source: Design System - Dev sign-in as a lead (D14); Access Control - Dev
  // login, threat T-MI2. The lead's scope comes from `pnpm db:seed`.
  test("the sign-in form offers Team lead, and choosing it signs in with the lead's stored scope (D14, T-MI2)", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    const select = page.getByLabel(/role/i);
    await expect(select.getByRole("option", { name: "Team lead" })).toHaveCount(
      1,
    );

    await select.selectOption({ label: "Team lead" });
    await expect(
      page.getByLabel("Sign in as (email or user id)"),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Sign in as team lead" }).click();

    // A lead has no global role: it lands on My usage and sees Team under
    // Management, from the stored admin scope.
    await expect(page).toHaveURL(/\/dashboard\/me/);
    const nav = page.getByRole("navigation");
    await expect(
      nav.getByRole("link", { name: "Team", exact: true }),
    ).toBeVisible();
    await expect(nav.getByRole("link", { name: "Users" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Settings" })).toHaveCount(0);
  });

  test("the team lead cannot open Users or Settings (404): no global role from the seed (D14)", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await page.getByLabel(/role/i).selectOption({ label: "Team lead" });
    await page.getByRole("button", { name: "Sign in as team lead" }).click();
    await expect(page).toHaveURL(/\/dashboard\/me/);

    const users = await page.goto("/dashboard/manage/users");
    expect(users?.status()).toBe(404);
    const settings = await page.goto("/dashboard/settings");
    expect(settings?.status()).toBe(404);
  });

  test("the e2e helper forges oid/tid/authMethod claims and a role", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-viewer"],
      oid: "oid-1",
      tid: "tid-1",
      authMethod: "entra",
    });
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard/);
  });
  // Source: Design System - Caching Strategy, FU1-D1 (the query client belongs
  // to one identity and role set), test T-FU1-1. Sign-out and sign-in are
  // server actions that redirect (a client-side navigation), so the root
  // layout survives; only the identity key remounts the QueryProvider. The dev
  // login keeps one oid (local:<default email>; lib/auth/dev-identity.ts), so
  // the role is what changes the key (oid plus sorted global roles). User B is
  // an auditor, a global reader, so the command menu still reads the team
  // list. On the old single client the ["teams", range] entry (staleTime
  // 5 min) would paint for user B with no second request, so this case fails
  // there. The real form is used in one tab, no forged cookies (they flake
  // under CI=1).
  test("after sign-out and sign-in with another identity or role in one tab, user A's cached command-menu data is not served (FU1-D1, T-FU1-1)", async ({
    page,
  }) => {
    let teamCalls = 0;
    // Register every route before the first navigation.
    await page.route(/\/api\/teams(\?|$)/, (route) => {
      teamCalls += 1;
      return route.fulfill({
        json: {
          data: {
            teams: [
              {
                teamId: "team-probe",
                teamName: `Probe team ${teamCalls}`,
                departmentId: "dept-engineering",
                departmentName: "Engineering",
                cost: 1,
                modelCost: 1,
                nonModelCost: 0,
                inputTokens: 1,
                outputTokens: 1,
                invocations: 1,
                serviceCount: 1,
                userCount: 1,
                taggedTokens: 1,
                totalTokens: 2,
              },
            ],
          },
        },
      });
    });
    for (const [path, key] of [
      [/\/api\/departments(\?|$)/, "departments"],
      [/\/api\/services(\?|$)/, "services"],
      [/\/api\/users(\?|$)/, "users"],
    ] as const) {
      await page.route(path, (route) =>
        route.fulfill({ json: { data: { [key]: [] } } }),
      );
    }

    // User A: internal-admin (the form default); cache the menu's team list.
    await page.goto("/sign-in");
    await page
      .getByRole("button", { name: "Sign in as local developer" })
      .click();
    await expect(page).toHaveURL(/\/dashboard/);
    await waitForHydration(page);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("option", { name: /Probe team 1/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(teamCalls).toBe(1);

    // Sign out through the user menu (server action, redirect to /sign-in).
    await page.getByRole("button", { name: /open user menu/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);

    // User B: same dev oid, another role (auditor, a global reader), same tab and range.
    await page.getByLabel(/role/i).selectOption("internal-auditor");
    await page
      .getByRole("button", { name: "Sign in as local developer" })
      .click();
    await expect(page).toHaveURL(/\/dashboard/);
    await waitForHydration(page);
    await page.keyboard.press("Control+k");
    await expect(
      dialog.getByRole("option", { name: /Probe team 2/ }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("option", { name: /Probe team 1/ }),
    ).toHaveCount(0);
    expect(teamCalls).toBe(2);
  });
});
