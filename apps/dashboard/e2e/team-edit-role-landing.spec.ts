import { expect, test, type Page } from "@playwright/test";

import {
  PROBE_ROLES,
  PROBE_TEAM,
  seedRoleProbe,
  type ProbeRole,
} from "../test/fixtures/role-probe-seed";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sources: Design System - Team page, round 4 (unit TM2, 2026-11-27; T-TM5,
// T-TM7): the Edit page /dashboard/manage/team/[teamId]/edit for a Lead in scope
// has Add member, Team admins and Visibility and not Details; a team out of the
// caller's scope, and a caller with no team access, get the missing page; the
// Team page keeps the one link ("Edit team", or "Team settings" read-only).
// Team page, round 3 (unit TP1): Summary (T-TP1: a lead sees "Linked" or "Not
// linked" and never the LiteLLM team id, ruling Q-B1) and Edit team (T-TP7:
// the Details form, absent for a lead); Access Control - Edit a created team
// (leads may not edit: Q-R3-2). The Lead's scope lives in the
// role-probe table, so this spec is named to run in that project (PROBE_SPEC
// in playwright.config.ts); the admin and org-admin journeys are in
// team-edit.spec.ts. The fake gateway lists no LiteLLM team, so the lead's
// state reads "Not linked"; that no id ever reaches a lead is asserted on the
// props in the page test.
test.beforeAll(seedRoleProbe);

const GUILD_ID = "appteam-00000000-0000-4000-8000-000000000001";

const byName = (name: string): ProbeRole => {
  const role = PROBE_ROLES.find((r) => r.name === name);
  if (!role) throw new Error(`unknown probe role ${name}`);
  return role;
};

const editUrl = (teamId: string) => `/dashboard/manage/team/${teamId}/edit`;
const panel = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

async function openAs(
  page: Page,
  context: Parameters<typeof signInAsTestUser>[0],
  role: ProbeRole,
  teamId: string,
  teamName: string,
) {
  await signInAsTestUser(context, { oid: role.oid, roles: role.roles });
  await page.route(/\/api\/litellm\/me(\?|$)/, (route) =>
    route.fulfill({
      json: {
        data: {
          linked: false,
          enabledOperations: [],
          teams: [{ teamId, teamName, linked: false, configurable: false }],
        },
      },
    }),
  );
  await page.goto(`/dashboard/manage/team/${teamId}`);
  await waitForHydration(page);
  await expect(page.getByRole("region", { name: "Summary" })).toBeVisible();
}

test.describe("Team summary and the one button for a lead (T-TP1, T-TM5)", () => {
  test("a team lead reads the summary of their team; the one link opens the Edit page without Details", async ({
    page,
    context,
  }) => {
    await openAs(page, context, byName("team-admin"), PROBE_TEAM, "Payments");
    const summary = page.getByRole("region", { name: "Summary" });
    await expect(summary).toContainText("Payments");
    await expect(summary).toContainText("From an AWS account");
    await expect(summary).toContainText("Not linked");
    await expect(page.getByRole("button", { name: "Edit team" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("link", { name: "Edit team" })).toHaveCount(1);
    await page.getByRole("link", { name: "Edit team" }).click();
    await expect(page).toHaveURL(new RegExp(`${editUrl(PROBE_TEAM)}$`));
    for (const name of ["Add member", "Team admins", "Visibility"]) {
      await expect(panel(page, name)).toBeVisible();
    }
    await expect(panel(page, "Details")).toHaveCount(0);
    // Delete team is for internal-admin and internal-org-admin (Access Control
    // - Delete a created team, T-TD4).
    await expect(panel(page, "Delete team")).toHaveCount(0);
  });

  test("a department lead opens the Edit page of a created team of the department: no Details panel (T-TP7)", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, {
      oid: byName("department-admin").oid,
      roles: byName("department-admin").roles,
    });
    await page.goto(editUrl(GUILD_ID));
    await waitForHydration(page);
    await expect(panel(page, "Add member")).toBeVisible();
    await expect(panel(page, "Details")).toHaveCount(0);
  });
});

// T-TM5 (security): the Edit page is the missing page for a caller with no
// access to the team, with the status the Team page gives.
test.describe("the Edit page is the missing page without access (T-TM5)", () => {
  test("a team lead opening a team outside its scope gets 404", async ({
    context,
    page,
  }) => {
    const lead = byName("team-admin");
    await signInAsTestUser(context, { oid: lead.oid, roles: lead.roles });
    const response = await page.goto(editUrl(GUILD_ID));
    expect(response?.status()).toBe(404);
  });

  for (const name of ["member", "viewer-no-team"]) {
    test(`${name} gets 404 on the Edit page of the probe team`, async ({
      context,
      page,
    }) => {
      const role = byName(name);
      await signInAsTestUser(context, { oid: role.oid, roles: role.roles });
      const response = await page.goto(editUrl(PROBE_TEAM));
      expect(response?.status()).toBe(404);
    });
  }

  test("the auditor opens the Edit page read-only: no Add member, Team admins or Visibility", async ({
    context,
    page,
  }) => {
    const role = byName("internal-auditor");
    await signInAsTestUser(context, { oid: role.oid, roles: role.roles });
    const response = await page.goto(editUrl(PROBE_TEAM));
    expect(response?.status()).toBe(200);
    await waitForHydration(page);
    for (const name of ["Add member", "Team admins", "Visibility"]) {
      await expect(panel(page, name)).toHaveCount(0);
    }
  });
});
