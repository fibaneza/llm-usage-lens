import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { mockApi, SETUP_LINK, SETUP_TOKEN } from "./support/settings-api";

// Unit TM2 (Access Control - "Invites in the member list", T-TM1; Design System -
// Team page, round 4, Settings -> Access -> People): the section "Pending and
// stale access" is retired; a pending member invite is a row of the Members
// list ("Invited - not a member yet", with its team's stale mark), so the People
// tab holds Members and Team admins only, for every role.
//
// Source: docs/specs/2026-11-10-access-control.md - "Permission matrix",
// "API routes (additions)" (reads: internal-admin and internal-auditor on the
// admin-only sections), "Password users" (Setup D22: the link is shown in one
// response only and never in a URL), "Recent authentication" (D28: 'Confirm
// it's you'; no draft in the URL; no auto-replay), design-system "Settings
// Page" (Access sections, now split over the Access sub-tabs
// /dashboard/settings/access/<people|visibility|roles|identities|sign-in> and
// the Audit tab /dashboard/settings/audit, unit D 2026-11-16; forms meet the
// axe / keyboard floor), implementation-phases Phase 4R.4 Verify. Rewritten
// per tab from the single-page spec: every old per-role visibility and
// interaction assertion is kept on the tab that now owns the section (the
// whole-page axe per tab lives in settings-tabs.spec.ts; the old include-based
// access axe test moved there). Rule 60.24: every /api/* call is fulfilled
// from fixtures (support/settings-api.ts). The sessions are forged like every
// e2e session (e2e/support/session.ts, no auth bypass). The server resolves
// admin scopes from DynamoDB Local (none are seeded), so the table must exist,
// as for e2e/account-setup.spec.ts.
const BASE = "/dashboard/settings";
const PEOPLE = `${BASE}/access/people`;
const VISIBILITY = `${BASE}/access/visibility`;
const ROLES = `${BASE}/access/roles`;
const IDENTITIES = `${BASE}/access/identities`;
const SIGN_IN = `${BASE}/access/sign-in`;
// B2-3: the Audit log and Access review left Settings; the App source of
// Management -> Audit renders the same sections (Design System - Management
// pages, Audit).
const AUDIT = "/dashboard/manage/audit";

async function open(page: Page, path: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path);
  await waitForHydration(page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 2, name, exact: true });
// TM2: the retired section; asserted absent, never present.
const PENDING = "Pending and stale access";
// D-ST6: the export is on the Audit page twice - a header action (outside any
// section) and the Access review section's own link (inside its region).
const EXPORT_LINK = /export access review \(csv\)/i;
// The header action precedes every section in the DOM, so it is the first
// match; the section link is scoped by its region.
const headerExport = (page: Page) =>
  page.getByRole("link", { name: EXPORT_LINK }).first();
const sectionExport = (page: Page) =>
  page
    .getByRole("region", { name: "Access review" })
    .getByRole("link", { name: EXPORT_LINK });

// Which sections each tab shows for an admin (Design System sub-tab table).
const ADMIN_TABS: [string, string[]][] = [
  [PEOPLE, ["Members", "Team admins"]],
  [VISIBILITY, ["Visibility"]],
  [ROLES, ["Group mappings", "Role grants"]],
  [IDENTITIES, ["Identity links", "Identity mapping"]],
  [SIGN_IN, ["Password users", "Per-user approval"]],
  [AUDIT, ["Audit log", "Access review"]],
];
const ALL_HEADINGS = ADMIN_TABS.flatMap(([, names]) => names);

test.describe("settings access tabs - internal-admin", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
  });

  for (const [path, names] of ADMIN_TABS) {
    test(`${path} shows its own sections and no other tab's`, async ({
      page,
    }) => {
      await mockApi(page);
      await open(page, path);
      for (const name of names) {
        await expect(heading(page, name)).toBeVisible();
      }
      for (const name of ALL_HEADINGS.filter((n) => !names.includes(n))) {
        await expect(heading(page, name)).toHaveCount(0);
      }
    });
  }

  test("People lists the member rows", async ({ page }) => {
    await mockApi(page);
    await open(page, PEOPLE);
    await expect(
      page.getByRole("row", { name: /Alice Adams/ }).first(),
    ).toBeVisible();
  });

  test("Roles and mapping lists the role grants", async ({ page }) => {
    await mockApi(page);
    await open(page, ROLES);
    await expect(page.getByText("Finance reporting owner")).toBeVisible();
  });

  test("Sign-in lists the password users and the password sign-in switch", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, SIGN_IN);
    await expect(
      page.getByRole("row", { name: /carol@example\.com/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("switch", { name: "Password sign-in" }),
    ).toBeChecked();
  });

  test("Audit offers the access review export", async ({ page }) => {
    await mockApi(page);
    await open(page, AUDIT);
    await expect(page.getByRole("link", { name: EXPORT_LINK })).toHaveCount(2);
    await expect(headerExport(page)).toHaveAttribute(
      "href",
      "/api/access-review",
    );
    await expect(sectionExport(page)).toHaveAttribute(
      "href",
      "/api/access-review",
    );
  });

  // D-ST6 ( Design System - Audit page header): the export is a header
  // action, above the sections, as a secondary (not filled primary) control.
  test("the export sits in the Audit page header above the sections, not as a filled primary", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, AUDIT);
    const exportLink = headerExport(page);
    const log = heading(page, "Audit log");
    const linkBox = await exportLink.boundingBox();
    const logBox = await log.boundingBox();
    expect(linkBox && logBox && linkBox.y < logBox.y).toBe(true);
    await expect(exportLink).not.toHaveAttribute("data-variant", "default");
    await expect(heading(page, "Access review")).toBeVisible();
  });

  // D-ST2 ( Design System - Identity pickers): a search box, at least 2
  // characters, results by name or email, picked with the keyboard or mouse.
  test("the Identity links Person picker is a search box that finds a person by name", async ({
    page,
  }) => {
    await mockApi(page);
    const queries: string[] = [];
    await page.route(/\/api\/identities\/directory(\?|$)/, (route) => {
      const q = new URL(route.request().url()).searchParams.get("q") ?? "";
      queries.push(q);
      return route.fulfill({
        json: {
          data: {
            items: [
              {
                oid: "oid-alice",
                displayName: "Alice Adams",
                email: "alice@example.com",
                authMethod: "entra",
                memberTeamId: null,
                litellm: { state: "none" },
                linkVersion: 0,
              },
            ],
          },
        },
      });
    });
    await open(page, IDENTITIES);
    const search = page.getByRole("combobox", { name: "Person" });
    await search.fill("a");
    await expect.poll(() => queries.length).toBe(0);
    await search.fill("ali");
    await page
      .getByRole("option", { name: "Alice Adams (alice@example.com)" })
      .click();
    expect(queries).toEqual(["ali"]);
    // D-ST2: the picked person's editor loaded (Alice's usage identity).
    await expect(
      page.getByRole("region", { name: "Identity links" }).getByRole("button", {
        name: "Remove usage identity alice@example.com",
      }),
    ).toBeVisible();
  });

  // Standing gate for a new interaction (Design System - Layout, 375 / 1440;
  // Identity pickers, D-ST2): the open search result list is axe clean and
  // does not widen the page.
  for (const width of [375, 1440]) {
    test(`the Identity links search results at ${width}px: no serious or critical axe violations and no horizontal scroll`, async ({
      page,
    }) => {
      await mockApi(page);
      await page.route(/\/api\/identities\/directory(\?|$)/, (route) =>
        route.fulfill({
          json: {
            data: {
              items: [
                {
                  oid: "oid-alice",
                  displayName: "Alice Adams With A Rather Long Display Name",
                  email: "alice.adams.with.a.long.address@example.com",
                  authMethod: "entra",
                  memberTeamId: null,
                  litellm: { state: "none" },
                  linkVersion: 0,
                },
              ],
            },
          },
        }),
      );
      await open(page, IDENTITIES);
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole("combobox", { name: "Person" }).fill("ali");
      await expect(page.getByRole("option").first()).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        results.violations.filter((v) =>
          ["serious", "critical"].includes(v.impact ?? ""),
        ),
      ).toEqual([]);
      const fits = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(fits).toBe(true);
    });
  }

  test("a pending invitation is a row of the Members list, marked as not a member yet, and there is no Pending and stale access section (T-TM1)", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, PEOPLE);
    await expect(heading(page, PENDING)).toHaveCount(0);
    await expect(page.getByRole("region", { name: PENDING })).toHaveCount(0);
    const members = page.getByRole("region", { name: "Members" });
    const invite = members.getByRole("row", { name: /new\.hire@example\.com/ });
    await expect(invite).toContainText("Invited — not a member yet");
    await expect(
      invite.getByRole("button", { name: /^Approve/ }),
    ).toBeVisible();
    await expect(
      invite.getByRole("button", { name: /^Cancel invite/ }),
    ).toBeVisible();
    // The accepted member stays a plain row.
    await expect(
      members.getByRole("row", { name: /Alice Adams/ }).first(),
    ).not.toContainText("Invited");
  });

  test("an old #pending-access link opens the member list (T-TM1; Design System - Settings Page)", async ({
    page,
  }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PEOPLE}#pending-access`);
    await waitForHydration(page);
    await expect(heading(page, "Members")).toBeVisible();
    await expect(heading(page, PENDING)).toHaveCount(0);
  });

  test("the Members team picker lists a registry team that has no usage (F10)", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, PEOPLE);
    await expect(heading(page, "Members")).toBeVisible();
    await expect(
      page
        .getByLabel("Team", { exact: true })
        .first()
        .getByRole("option", { name: "Treasury" }),
    ).toHaveCount(1);
  });

  test("Create password user opens by keyboard, traps focus, closes on Escape and is axe clean", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, SIGN_IN);
    const trigger = page.getByRole("button", { name: "Create password user" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Work email")).toBeVisible();
    const results = await new AxeBuilder({ page })
      .include("[role='dialog']")
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      results.violations.filter((v) =>
        ["serious", "critical"].includes(v.impact ?? ""),
      ),
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("the setup link is shown once, never in the URL, and is gone after Done", async ({
    page,
  }) => {
    await mockApi(page);
    await open(page, SIGN_IN);
    const urlBefore = page.url();
    await page.getByRole("button", { name: "Create password user" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Work email").fill("gina@example.com");
    await dialog.getByLabel("Display name").fill("Gina Grey");
    await dialog.getByRole("button", { name: "Create user" }).click();
    const linkDialog = page.getByRole("dialog", { name: /setup link/i });
    await expect(linkDialog.getByLabel("Setup link")).toHaveValue(SETUP_LINK);
    expect(page.url()).toBe(urlBefore);
    await expect(page.locator("a[href*='account/setup']")).toHaveCount(0);
    await linkDialog.getByRole("button", { name: "Done" }).click();
    await expect(linkDialog).toBeHidden();
    await expect(page.locator("body")).not.toContainText(SETUP_TOKEN);
    expect(
      await page.evaluate(() =>
        JSON.stringify([
          ...Object.entries(localStorage),
          ...Object.entries(sessionStorage),
        ]),
      ),
    ).not.toContain(SETUP_TOKEN);
  });

  test("a role grant that needs re-authentication asks 'Confirm it's you' and never replays or leaks the draft", async ({
    page,
  }) => {
    const seen = await mockApi(page);
    await open(page, ROLES);
    const urlBefore = page.url();
    await page.getByRole("button", { name: "Grant role" }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("Person")
      .selectOption({ label: "Alice Adams (alice@example.com)" });
    await dialog.getByLabel("Role").selectOption({ label: "Org admin" });
    await dialog.getByLabel("Reason").fill("Finance reporting owner");
    await dialog.getByRole("button", { name: "Grant" }).click();
    const confirm = page.getByRole("dialog", { name: /confirm it's you/i });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByRole("button", { name: "Confirm with Microsoft" }),
    ).toBeVisible();
    expect(page.url()).toBe(urlBefore);
    expect(
      seen.filter((s) => s.method === "POST" && s.path === "/api/role-grants"),
    ).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
  });
});

// Access Control spec - "Recent authentication" (D33): creating a password
// user with a stale authTime asks 'Confirm it's you', never replays the write
// and keeps no draft in the URL or storage.
test.describe("settings access tabs - stale sign-in", () => {
  test("creating a password user with a stale authTime asks 'Confirm it's you' and does not replay", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-admin"],
      authTime: Math.floor(Date.now() / 1000) - 3600,
    });
    const seen = await mockApi(page, { reauthPasswordCreate: true });
    await open(page, SIGN_IN);
    const urlBefore = page.url();
    await page.getByRole("button", { name: "Create password user" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Work email").fill("gina@example.com");
    await dialog.getByLabel("Display name").fill("Gina Grey");
    await dialog.getByRole("button", { name: "Create user" }).click();
    const confirm = page.getByRole("dialog", { name: /confirm it's you/i });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByRole("button", { name: "Confirm with Microsoft" }),
    ).toBeVisible();
    expect(page.url()).toBe(urlBefore);
    expect(
      seen.filter(
        (s) => s.method === "POST" && s.path === "/api/password-users",
      ),
    ).toHaveLength(1);
    await expect(page.getByLabel("Setup link")).toHaveCount(0);
    const stored = await page.evaluate(() =>
      JSON.stringify([
        ...Object.entries(localStorage),
        ...Object.entries(sessionStorage),
      ]),
    );
    expect(stored).not.toContain("gina@example.com");
  });
});

test.describe("settings access tabs - other roles", () => {
  test("internal-auditor sees the configuration tabs read-only and no matrix sections", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await mockApi(page);

    // Roles and mapping, Identities, Sign-in and Audit: sections visible.
    for (const [path, names] of ADMIN_TABS.filter(
      ([p]) => p !== PEOPLE && p !== VISIBILITY,
    )) {
      await open(page, path);
      for (const name of names) {
        await expect(heading(page, name)).toBeVisible();
      }
    }
    // TM2: no Pending and stale access section any more. D-TM2e (Access
    // Control - "The auditor keeps its read of invites"): People shows the
    // auditor the merged Members list read-only, with no add form, and no
    // Team admins list.
    await open(page, PEOPLE);
    await expect(heading(page, "Members")).toBeVisible();
    for (const name of ["Team admins", PENDING]) {
      await expect(heading(page, name)).toHaveCount(0);
    }
    for (const name of ["Add member", "Approve", "Cancel invite", "Remove"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    }
    await expect(
      page.getByRole("textbox", { name: "Work email or UPN" }),
    ).toHaveCount(0);
    // No write controls on any tab.
    for (const path of [ROLES, IDENTITIES, SIGN_IN]) {
      await open(page, path);
      for (const name of [
        "Grant role",
        "Create password user",
        "Add mapping",
        "Record approval",
        "Save links",
      ]) {
        await expect(page.getByRole("button", { name })).toHaveCount(0);
      }
    }
    await open(page, SIGN_IN);
    await expect(
      page.getByRole("switch", { name: "Password sign-in" }),
    ).toBeDisabled();
    await open(page, AUDIT);
    // D-ST6: read-only roles still see the header export.
    await expect(headerExport(page)).toBeVisible();
  });

  test("internal-org-admin sees Members, Team admins and Visibility only", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-org-admin"] });
    await mockApi(page);
    await open(page, PEOPLE);
    for (const name of ["Members", "Team admins"]) {
      await expect(heading(page, name)).toBeVisible();
    }
    await expect(heading(page, PENDING)).toHaveCount(0);
    await open(page, VISIBILITY);
    await expect(heading(page, "Visibility")).toBeVisible();
    // The configuration tabs are not rendered in the tab rows.
    for (const name of ["Roles and mapping", "Identities", "Sign-in"]) {
      await expect(page.getByRole("tab", { name })).toHaveCount(0);
    }
    await expect(page.getByRole("tab", { name: "Audit" })).toHaveCount(0);
  });

  // B2-10: Settings is closed to a user; the access sections never render.
  test("internal-viewer without a scope gets the 404 on every Settings route and sees no access section", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-viewer"] });
    await mockApi(page);
    for (const path of [`${BASE}/accounts`, PEOPLE, SIGN_IN]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
      for (const name of [...ALL_HEADINGS, PENDING]) {
        await expect(heading(page, name)).toHaveCount(0);
      }
    }
  });
});
