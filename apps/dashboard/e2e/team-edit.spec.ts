import { expect, type Page, test } from "@playwright/test";

import { waitForAnimations } from "./support/animations";
import { expectNoBlockingViolations } from "./support/axe";
import { E2E_BASE_URL } from "./support/constants";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sources: Design System - Team page, round 4 (unit TM2, 2026-11-27): the Edit
// team dialog is retired; the Team page has one link, "Edit team" (or "Team
// settings" for a read-only caller), to /dashboard/manage/team/[teamId]/edit,
// whose panels are Details (name and department; created teams; internal-admin
// and internal-org-admin), Add member, Team admins and Visibility (T-TM5); a
// save shows its result without a reload (D-R4-5, T-TM6); axe at 375px and
// desktop, after animations (T-TM7). Team page, round 3 (unit TP1): Summary (T-TP1:
// name, department, kind, lead names, member count, LiteLLM team, budget
// resets) and Edit team (T-TP7, T-TP3: the Details form, now a panel of the Edit
// page: a registry team says "Edited in Settings -> AWS accounts" and has no
// Details; the stale-version path); Access Control - Edit a created team (the
// version the caller was shown; 409 when stale). The route's role table, 400
// and 404 cases run once in the route-contract suite and the route's own file
// (Rule 60.24a); the lead's journey is in team-edit-role-landing.spec.ts (the
// probe identities). The harness has no LiteLLM team (the fake gateway lists
// none), so the id and alias shown to a global role are proved in
// TeamSummaryPanel.test.tsx and the page test; here the unlinked state
// is read as admin. Each test creates its own team through the real route
// with a name unique to the run, so the seeded team names other specs use are
// never renamed; created teams are not cleaned up (the gate's fresh seed
// resets them), as in team-create.spec.ts. Only one department is seeded, so
// moving a team is covered by the route's integration test.
const DEPARTMENT_ID = "dept-engineering";
const REGISTRY_TEAM = { teamId: "team-payments", name: "Payments" };
const SEEDED_CREATED = {
  teamId: "appteam-00000000-0000-4000-8000-000000000001",
  name: "Platform Guild",
};
// Writes carry a same-origin Origin (Access Control - Enforcement item 6;
// T-TP7): a bare request from the test client is refused with 403.
const SAME_ORIGIN = { origin: E2E_BASE_URL };
const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

type Created = { teamId: string; name: string; version: number };

async function createTeam(page: Page, name: string): Promise<Created> {
  const response = await page.request.post("/api/teams", {
    headers: SAME_ORIGIN,
    data: { name, departmentId: DEPARTMENT_ID },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { data: Created };
  return body.data;
}

// The Team page reads /api/litellm/me in the browser (the harness has no
// LiteLLM team): answer it with this team, unlinked.
async function stubMe(page: Page, team: { teamId: string; name: string }) {
  await page.route(/\/api\/litellm\/me(\?|$)/, (route) =>
    route.fulfill({
      json: {
        data: {
          linked: false,
          enabledOperations: [],
          teams: [
            {
              teamId: team.teamId,
              teamName: team.name,
              linked: false,
              configurable: false,
            },
          ],
        },
      },
    }),
  );
}

async function openTeam(page: Page, team: { teamId: string; name: string }) {
  await stubMe(page, team);
  await page.goto(`/dashboard/manage/team/${team.teamId}`);
  await waitForHydration(page);
  await expect(page.getByRole("region", { name: "Summary" })).toBeVisible();
}

const editLink = (page: Page) => page.getByRole("link", { name: "Edit team" });
const editUrl = (team: { teamId: string }) =>
  `/dashboard/manage/team/${team.teamId}/edit`;
const panel = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

async function openEdit(page: Page, team: { teamId: string }) {
  await page.goto(editUrl(team));
  await waitForHydration(page);
  await expect(panel(page, "Add member")).toBeVisible();
}

test.describe("Team summary (T-TP1)", () => {
  test("an admin reads the name, department, kind, members and LiteLLM state of a team from an AWS account", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await openTeam(page, REGISTRY_TEAM);
    const summary = page.getByRole("region", { name: "Summary" });
    await expect(summary).toContainText(REGISTRY_TEAM.name);
    await expect(summary).toContainText("Engineering");
    await expect(summary).toContainText("From an AWS account");
    await expect(summary).toContainText("Not linked");
    await expect(summary).toContainText("Edited in Settings → AWS accounts");
  });

  test("a created team reads 'Created here' and the Summary panel has no edit control of its own", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Summary ${run}`);
    await openTeam(page, team);
    const summary = page.getByRole("region", { name: "Summary" });
    await expect(summary).toContainText(team.name);
    await expect(summary).toContainText("Created here");
    await expect(summary).not.toContainText("Edited in Settings");
    await expect(
      summary.getByRole("button", { name: "Edit team" }),
    ).toHaveCount(0);
  });
});

test.describe("Team page, one button (T-TM5)", () => {
  test("an admin has exactly one Edit team link, to the team's Edit page, and no access sections but the member list", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Button ${run}`);
    await openTeam(page, team);
    await expect(editLink(page)).toHaveCount(1);
    await expect(editLink(page)).toHaveAttribute("href", editUrl(team));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const name of [
      "Team leads",
      "Visibility",
      "Pending and stale access",
    ]) {
      await expect(panel(page, name)).toHaveCount(0);
    }
    // The add form moved to the Edit page (Design System - Team page, round 4).
    await expect(panel(page, "Add member")).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: /work email or upn/i }),
    ).toHaveCount(0);
    await editLink(page).click();
    await expect(page).toHaveURL(new RegExp(`${editUrl(team)}$`));
    await expect(panel(page, "Add member")).toBeVisible();
  });

  test("the auditor has the one link 'Team settings' and no 'Edit team'", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await openTeam(page, SEEDED_CREATED);
    await expect(editLink(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Team settings" })).toHaveCount(
      1,
    );
  });
});

test.describe("Edit page (T-TM5, T-TM7; T-TP3, T-TP7 moved here)", () => {
  for (const role of ["internal-admin", "internal-org-admin"]) {
    test(`${role}: the Edit page shows Details, Add member, Team admins and Visibility; renaming saves and the page shows the new name without a reload`, async ({
      page,
      context,
    }) => {
      await signInAsTestUser(context, { roles: [role] });
      const team = await createTeam(page, `E2E Edit ${role} ${run}`);
      await openEdit(page, team);

      const crumbs = page.getByRole("navigation", { name: /breadcrumb/i });
      await expect(crumbs).toContainText(team.name);
      for (const name of [
        "Details",
        "Add member",
        "Team leads",
        "Visibility",
      ]) {
        await expect(panel(page, name)).toBeVisible();
      }
      const details = panel(page, "Details");
      await expect(
        details.getByRole("textbox", { name: "Team name" }),
      ).toHaveValue(team.name);
      const renamed = `${team.name} renamed`;
      await details.getByRole("textbox", { name: "Team name" }).fill(renamed);
      await details.getByRole("button", { name: "Save" }).click();

      // D-R4-5 / T-TM6: the header re-reads, no reload.
      await expect(crumbs).toContainText(renamed);
      await crumbs.getByRole("link", { name: renamed }).click();
      await expect(page.getByRole("region", { name: "Summary" })).toContainText(
        renamed,
      );
    });
  }

  test("a name another team has shows the creation error on the field (T-TP3)", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Taken ${run}`);
    await openEdit(page, team);
    const details = panel(page, "Details");
    await details
      .getByRole("textbox", { name: "Team name" })
      .fill(REGISTRY_TEAM.name);
    await details.getByRole("button", { name: "Save" }).click();
    await expect(
      details.getByText("A team with this name already exists"),
    ).toBeVisible();
  });

  test("a stale version says the team changed and reloads the other person's name (T-TP3)", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const team = await createTeam(page, `E2E Stale ${run}`);
    await openEdit(page, team);
    const details = panel(page, "Details");
    await details
      .getByRole("textbox", { name: "Team name" })
      .fill(`${team.name} mine`);

    // A second person saves first, through the same route, with the version
    // this page also holds.
    const other = await page.request.patch(`/api/teams/${team.teamId}`, {
      headers: SAME_ORIGIN,
      data: {
        name: `${team.name} theirs`,
        departmentId: DEPARTMENT_ID,
        version: team.version,
      },
    });
    expect(other.status()).toBe(200);

    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByRole("alert")).toContainText(/team changed/i);
    await expect(
      page.getByRole("navigation", { name: /breadcrumb/i }),
    ).toContainText(`${team.name} theirs`);
  });

  test("a team from an AWS account has no Details panel; Add member, Team admins and Visibility are there for an admin", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await openEdit(page, REGISTRY_TEAM);
    await expect(panel(page, "Details")).toHaveCount(0);
    for (const name of ["Add member", "Team leads", "Visibility"]) {
      await expect(panel(page, name)).toBeVisible();
    }
  });

  test("the auditor opens the Edit page read-only: Details without Save, no Add member, Team admins or Visibility panel", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await page.goto(editUrl(SEEDED_CREATED));
    await waitForHydration(page);
    const details = panel(page, "Details");
    await expect(details).toBeVisible();
    await expect(details.getByRole("button", { name: "Save" })).toHaveCount(0);
    for (const name of ["Add member", "Team leads", "Visibility"]) {
      await expect(panel(page, name)).toHaveCount(0);
    }
  });

  test("a team that does not exist is the missing page", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const response = await page.goto(
      "/dashboard/manage/team/no-such-team/edit",
    );
    expect(response?.status()).toBe(404);
  });

  for (const width of [375, 1440]) {
    test(`axe is clean and nothing scrolls sideways at ${width}px on the Edit page, after animations (T-TM7)`, async ({
      page,
      context,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-admin"] });
      await page.setViewportSize({ width, height: 900 });
      const team = await createTeam(page, `E2E Axe ${width} ${run}`);
      await openEdit(page, team);
      await expect(panel(page, "Details")).toBeVisible();

      const size = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        size.scrollWidth,
        `Edit page overflows at ${width}px`,
      ).toBeLessThanOrEqual(size.clientWidth);
      await waitForAnimations(page);
      await expectNoBlockingViolations(page);
    });
  }
});

// Unit TL1, T-TL8 (Access Control - Team leads from the member list, D-TL-1,
// D-TL-2; Design System - Team leads from the member list): make a member a
// lead and back, by mouse and by keyboard; axe with the confirmation open at
// 375px and desktop. The members and admins reads and writes are answered by a
// small stateful stub for the one team (the harness holds no person to add
// through the real routes); the routes' own rules are tested in their route
// tests (T-TL6).
const PERSON = {
  oid: "oid-e2e-ann",
  displayName: "Ann Archer",
  email: "ann.archer@example.com",
};

async function stubLeads(page: Page, team: { teamId: string }) {
  let lead: { version: number } | null = null;
  const base = new RegExp(`/api/teams/${team.teamId}/(members|admins)`);
  await page.route(base, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const isMembers = url.pathname.endsWith("/members");
    if (isMembers && method === "GET") {
      return route.fulfill({
        json: {
          data: {
            items: [
              {
                ...PERSON,
                teamId: team.teamId,
                source: "ui",
                version: 2,
                signedIn: true,
                createdAt: "2026-11-10T09:00:00.000Z",
                updatedAt: "2026-11-10T09:00:00.000Z",
                createdBy: "oid-admin",
              },
            ],
          },
        },
      });
    }
    if (method === "GET") {
      return route.fulfill({
        json: {
          data: {
            items: lead
              ? [
                  {
                    ...PERSON,
                    scopeType: "team",
                    scopeId: team.teamId,
                    source: "ui",
                    version: lead.version,
                    createdAt: "2026-11-10T09:00:00.000Z",
                    createdBy: "oid-admin",
                  },
                ]
              : [],
          },
        },
      });
    }
    if (method === "POST") {
      expect(request.postDataJSON()).toEqual({ oid: PERSON.oid });
      lead = { version: 1 };
      return route.fulfill({ status: 201, json: { data: {} } });
    }
    expect(method).toBe("DELETE");
    expect(request.postDataJSON()).toEqual({ version: 1 });
    lead = null;
    return route.fulfill({ json: { data: { oid: PERSON.oid } } });
  });
}

const ann = (page: Page) =>
  panel(page, "Team leads").getByRole("row", { name: /Ann Archer/ });

test.describe("Team leads from the member list (T-TL8)", () => {
  for (const mode of ["mouse", "keyboard"] as const) {
    test(`an admin makes a member a team lead and back to a regular member, by ${mode}`, async ({
      page,
      context,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-admin"] });
      const team = await createTeam(page, `E2E Leads ${mode} ${run}`);
      await stubLeads(page, team);
      await page.goto(editUrl(team));
      await waitForHydration(page);
      await expect(panel(page, "Team leads")).toBeVisible();
      await expect(
        ann(page).getByText("Member", { exact: true }),
      ).toBeVisible();
      // No email field on Team edit (D-TL-5).
      await expect(
        panel(page, "Team leads").getByRole("textbox", { name: /email/i }),
      ).toHaveCount(0);

      const make = ann(page).getByRole("button", { name: /make team lead/i });
      if (mode === "mouse") await make.click();
      else {
        await make.focus();
        await page.keyboard.press("Enter");
      }
      await expect(
        ann(page).getByText("Team lead", { exact: true }),
      ).toBeVisible();
      await expect(panel(page, "Team leads").getByRole("status")).toContainText(
        "Ann Archer is now a team lead of",
      );

      const back = ann(page).getByRole("button", {
        name: /make regular member/i,
      });
      if (mode === "mouse") await back.click();
      else {
        await back.focus();
        await page.keyboard.press("Enter");
      }
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Ann Archer");
      const confirm = dialog.getByRole("button", {
        name: /^(revoke|make regular member)$/i,
      });
      if (mode === "mouse") await confirm.click();
      else {
        await confirm.focus();
        await page.keyboard.press("Enter");
      }
      await expect(
        ann(page).getByText("Member", { exact: true }),
      ).toBeVisible();
    });
  }

  for (const width of [375, 1440]) {
    test(`axe is clean at ${width}px with the confirmation open`, async ({
      page,
      context,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-admin"] });
      await page.setViewportSize({ width, height: 900 });
      const team = await createTeam(page, `E2E Leads axe ${width} ${run}`);
      await stubLeads(page, team);
      await page.goto(editUrl(team));
      await waitForHydration(page);
      await ann(page)
        .getByRole("button", { name: /make team lead/i })
        .click();
      await ann(page)
        .getByRole("button", { name: /make regular member/i })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await waitForAnimations(page);
      await expectNoBlockingViolations(page);
    });
  }
});
