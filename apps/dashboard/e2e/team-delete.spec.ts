import { expect, type Page, test } from "@playwright/test";

import { waitForAnimations } from "./support/animations";
import { expectNoBlockingViolations } from "./support/axe";
import { E2E_BASE_URL } from "./support/constants";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sources: Design System - Team page, round 4, "Delete team" (unit TD1,
// 2026-11-27): the Edit page ends with a Delete team panel for internal-admin
// and internal-org-admin on a created team, with one destructive outline
// button; the dialog reads "Delete <name>? This cannot be undone." and, when
// the team is not empty, lists what is left and has no confirm button; after a
// delete the browser opens the team list. Access Control - Delete a created
// team (T-TD4: the panel is shown to the two roles on a created team; the
// dialog lists what blocks; after a delete the team list shows no such team);
// axe with the dialog open at 375px (T-TM7 practice). The route's role table,
// 400/404/409 cases and the race run in the route and data-access tests
// (Rule 60.24a); a lead never sees the panel (page test; the lead's journey is
// in team-edit-role-landing.spec.ts). Each test creates its own team through
// the real route with a name unique to the run, as team-edit.spec.ts does.
const DEPARTMENT_ID = "dept-engineering";
const REGISTRY_TEAM = { teamId: "team-payments", name: "Payments" };
const SAME_ORIGIN = { origin: E2E_BASE_URL };
const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const LIST_URL = "/dashboard/manage/team";

type Created = { teamId: string; name: string; version: number };

async function createTeam(page: Page, name: string): Promise<Created> {
  const response = await page.request.post("/api/teams", {
    headers: SAME_ORIGIN,
    data: { name, departmentId: DEPARTMENT_ID },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { data: Created }).data;
}

const panel = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

async function openEdit(page: Page, team: { teamId: string }) {
  await page.goto(`/dashboard/manage/team/${team.teamId}/edit`);
  await waitForHydration(page);
  await expect(panel(page, "Add member")).toBeVisible();
}

const dialog = (page: Page) =>
  page.getByRole("dialog").or(page.getByRole("alertdialog"));

test.describe("Delete team (T-TD4)", () => {
  for (const role of ["internal-admin", "internal-org-admin"]) {
    test(`${role} deletes an empty created team and lands on the team list without it`, async ({
      page,
      context,
    }) => {
      await signInAsTestUser(context, { roles: [role] });
      const team = await createTeam(page, `E2E Delete ${role} ${run}`);
      await openEdit(page, team);
      await expect(panel(page, "Delete team")).toBeVisible();
      await panel(page, "Delete team")
        .getByRole("button", { name: "Delete team" })
        .click();
      await expect(dialog(page)).toContainText(
        `Delete ${team.name}? This cannot be undone.`,
      );
      await dialog(page)
        .getByRole("button", { name: /delete/i })
        .click();
      await expect(page).toHaveURL(new RegExp(`${LIST_URL}$`));
      await waitForHydration(page);
      await expect(page.getByText(team.name)).toHaveCount(0);
    });
  }

  test("a team with a member lists what is left in the dialog and offers no confirm button", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Delete blocked ${run}`);
    const added = await page.request.post(`/api/teams/${team.teamId}/members`, {
      headers: SAME_ORIGIN,
      data: { emailOrUpn: `blocked-${run}@company.com` },
    });
    expect([200, 201]).toContain(added.status());
    await openEdit(page, team);
    await panel(page, "Delete team")
      .getByRole("button", { name: "Delete team" })
      .click();
    await dialog(page)
      .getByRole("button", { name: /delete/i })
      .click();
    await expect(dialog(page)).toContainText(/1 pending invite|1 member/);
    await expect(
      dialog(page).getByRole("button", { name: /delete/i }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(/\/edit$/);
  });

  test("a team from an AWS account has no Delete team panel", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await openEdit(page, REGISTRY_TEAM);
    await expect(panel(page, "Delete team")).toHaveCount(0);
  });

  test("the auditor opens the Edit page read-only: no Delete team panel", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Delete auditor ${run}`);
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await page.goto(`/dashboard/manage/team/${team.teamId}/edit`);
    await waitForHydration(page);
    await expect(panel(page, "Delete team")).toHaveCount(0);
  });

  test("axe is clean with the delete dialog open at 375px, after animations (T-TM7)", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await page.setViewportSize({ width: 375, height: 900 });
    const team = await createTeam(page, `E2E Delete axe ${run}`);
    await openEdit(page, team);
    await panel(page, "Delete team")
      .getByRole("button", { name: "Delete team" })
      .click();
    await expect(dialog(page)).toBeVisible();
    await waitForAnimations(page);
    await expectNoBlockingViolations(page);
  });
});
