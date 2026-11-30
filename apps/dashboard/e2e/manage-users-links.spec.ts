import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { waitForAnimations } from "./support/animations";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { withStoredLiteLLMConnection } from "../test/fixtures/e2e-litellm-connection";
import { withLiteLLMStateLock } from "../test/fixtures/e2e-litellm-state-lock";

// Sources: Design System - Management improvements, Users (D15), LiteLLM users
// tab (D16a), User link states (D16) and Dev sign-in as a lead (D14, team lead
// since 2026-11-18); Access Control - Dev login (the option exists only where
// the dev login does), threat T-MI2; implementation-phases M3 Verify. Detail
// is in the component and route tests (Rule 60.24a); this covers the real
// shell, the sign-in form and the stored-scope landing. LiteLLM and the
// directory are fulfilled from fixtures (Rule 60.24). The team lead scope
// comes from `pnpm db:seed` (the seed stores local:team-lead@localhost with a
// team admin scope), the state the E2E database is in.
const DIRECTORY = {
  items: [
    {
      oid: "oid-ada",
      displayName: "Ada Lovelace",
      email: "ada@example.test",
      authMethod: "entra",
      memberTeamId: null,
      litellm: { state: "linked", litellmUserId: "ll-ada" },
      linkVersion: 2,
      match: null,
    },
    {
      oid: "oid-bob",
      displayName: "Bob Barker",
      email: "bob@example.test",
      authMethod: "entra",
      memberTeamId: null,
      litellm: { state: "none" },
      linkVersion: 0,
      match: { litellmUserId: "ll-bob", email: "bob@example.test" },
    },
  ],
};

// The Users page decides `litellmConfigured` on the server from the stored
// connection (LiteLLM spec LD37). The harness has no way to clear a connection
// (no DELETE route, no e2e helper), and saving one would leak into later specs
// that expect the CI state (testing guide - E2E without LiteLLM), so these
// specs never change it: each reads the state and runs only the case that
// matches, whatever ran earlier in the run. The dev-login spec stores the fake
// LiteLLM connection in a local run; a fresh table (CI) has none.
async function litellmIsConfigured(context: BrowserContext) {
  await signInAsTestUser(context, { roles: ["internal-admin"] });
  const res = await context.request.get("/api/litellm/connection");
  expect(res.ok()).toBe(true);
  const { baseUrl } = (await res.json()).data as { baseUrl: string | null };
  await context.clearCookies();
  return baseUrl !== null;
}

// Project standard (accessibility.spec.ts): WCAG 2 A/AA, serious or critical.
async function expectNoBlockingViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(
    results.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.target.join(" ")),
      })),
  ).toEqual([]);
}

async function noHorizontalScroll(page: Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  );
}

async function mockDirectory(page: Page) {
  await page.route(/\/api\/identities\/directory/, (route) =>
    route.fulfill({ json: { data: DIRECTORY } }),
  );
}

test.describe("Management -> Users (D15, D16)", () => {
  test("an admin sees the people list with link states and an Add user dialog with the password step, no serious axe violation at 375 (D15, D16)", async ({
    context,
    page,
  }) => {
    // D-R4-8 (Access Control - Recent authentication): with the password step
    // offered and the session not recent, the step-up comes before the form.
    // This case is about the form, so the sign-in is recent.
    await signInAsTestUser(context, {
      roles: ["internal-admin"],
      authTime: Math.floor(Date.now() / 1000),
    });
    await mockDirectory(page);
    await page.goto("/dashboard/manage/users");
    await waitForHydration(page);

    const people = page.getByRole("region", { name: "People" });
    await expect(people.getByText("Ada Lovelace")).toBeVisible();
    await expect(people.getByText("Linked")).toBeVisible();
    await expect(people.getByText("Bob Barker")).toBeVisible();

    await people.getByRole("button", { name: "Add user" }).click();
    const dialog = page.getByRole("dialog", { name: "Add user" });
    await expect(dialog.getByLabel("Work email")).toBeVisible();
    await expect(dialog.getByLabel("Team (optional)")).toBeVisible();
    await expect(dialog.getByLabel("Create a password sign-in")).toBeChecked();

    await page.setViewportSize({ width: 375, height: 800 });
    await expectNoBlockingViolations(page);
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  // Not configured (the CI state, testing guide - E2E without LiteLLM): the
  // page decides on the server: no link control, no match request, no LiteLLM
  // call (LD37). Runs only where the server reports not configured.
  test("with LiteLLM not configured an unlinked person has no link control and no match is requested (LD37)", async ({
    context,
    page,
  }) => {
    await withLiteLLMStateLock(async () => {
      test.skip(
        await litellmIsConfigured(context),
        "a LiteLLM connection is stored (an earlier spec saved one); this case runs on a fresh table, as in CI",
      );
      // dev-login and reset-spend-users change the connection on other workers;
      // the whole case holds the cross-worker LiteLLM state lock, so neither
      // transition (not configured -> configured, or back) can happen while it
      // runs (RS1 review U-W1). The catch stays for a spec that does not take
      // the lock: a failure with the state changed is not a defect.
      try {
        await signInAsTestUser(context, { roles: ["internal-org-admin"] });
        const includes: (string | null)[] = [];
        await page.route(/\/api\/identities\/directory/, (route) => {
          includes.push(
            new URL(route.request().url()).searchParams.get("include"),
          );
          return route.fulfill({ json: { data: DIRECTORY } });
        });
        const writes: string[] = [];
        await page.route(/\/litellm-link$/, (route) => {
          writes.push(route.request().method());
          return route.fulfill({ status: 500, json: {} });
        });
        await page.goto("/dashboard/manage/users");
        await waitForHydration(page);

        const bob = page.getByRole("row", { name: /Bob Barker/ });
        await expect(bob).toContainText("LiteLLM not configured");
        await expect(bob.getByRole("button", { name: /link/i })).toHaveCount(0);
        expect(includes).not.toContain("litellmMatch");
        expect(writes).toEqual([]);
      } catch (error) {
        test.skip(
          await litellmIsConfigured(context),
          "a LiteLLM connection was saved by another spec during this test",
        );
        throw error;
      }
    });
  });

  test("an auditor reads the people list and gets neither Add user nor a link control", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await mockDirectory(page);
    await page.goto("/dashboard/manage/users");
    await waitForHydration(page);

    const people = page.getByRole("region", { name: "People" });
    await expect(people.getByText("Ada Lovelace")).toBeVisible();
    await expect(people.getByRole("button", { name: /add user/i })).toHaveCount(
      0,
    );
    await expect(people.getByRole("button", { name: /link/i })).toHaveCount(0);
  });
});

// Design System - Users, round 3 (unit UP1; T-UP2): no "Match found" badge, a
// match shows the LiteLLM email and Link. The page decides litellmConfigured on
// the server, so the case stores the e2e connection for its run under the state
// lock and restores it, so it runs on a fresh seed (CI) too.
test.describe("Management -> Users: a match row (UP1, T-UP2)", () => {
  for (const [role, linkable] of [
    ["internal-admin", true],
    ["internal-org-admin", true],
    ["internal-auditor", false],
  ] as const) {
    test(`${role}: a match row shows the email, no 'Match found' badge, and ${linkable ? "a Link button that opens the confirm dialog" : "no Link button"}`, async ({
      browser,
      context,
      page,
    }) => {
      await withStoredLiteLLMConnection(browser, async () => {
        await signInAsTestUser(context, { roles: [role] });
        await mockDirectory(page);
        await page.goto("/dashboard/manage/users");
        await waitForHydration(page);
        const bob = page.getByRole("row", { name: /Bob Barker/ });
        await expect(bob).toBeVisible();
        await expect(bob.getByText(/match found/i)).toHaveCount(0);
        await expect(bob.getByText("bob@example.test").last()).toBeVisible();
        await expect(bob.getByRole("button", { name: /^link /i })).toHaveCount(
          linkable ? 1 : 0,
        );
        if (linkable) {
          await bob.getByRole("button", { name: /^link /i }).click();
          await expect(page.getByRole("alertdialog")).toContainText(
            "Bob Barker",
          );
        }
      });
    });
  }
});

test.describe("Management -> LiteLLM -> LiteLLM users list (D16a)", () => {
  // Design System - LiteLLM users tab, D-LF4 and T-LF5: no linked-account
  // column; each row keeps Unlink or Link; the linked account is on the
  // LiteLLM user page the user cell links to (LiteLLM user page, T-LP8, T-LP9).
  test("lists users without a linked-account column; a person not in LiteLLM reads 'Not in LiteLLM', never $0; the user page shows the link", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await page.route(/\/api\/litellm\/team-links/, (route) =>
      route.fulfill({ json: { data: { items: [] } } }),
    );
    await page.route(/\/api\/litellm\/users(\?|$)/, (route) =>
      route.fulfill({
        json: {
          data: {
            page: 1,
            pageSize: 25,
            hasMore: false,
            enabledOperations: ["createUser"],
            mayLink: true,
            users: [
              {
                key: "oid-ada",
                linkState: "linked",
                appUser: {
                  oid: "oid-ada",
                  displayName: "Ada Lovelace",
                  email: "ada@example.test",
                  version: 2,
                },
                litellmUser: {
                  userId: "ll-ada",
                  email: "ada@example.test",
                  spend: 12.5,
                  maxBudget: 100,
                  teams: [],
                },
              },
              {
                key: "oid-bob",
                linkState: "none",
                appUser: {
                  oid: "oid-bob",
                  displayName: "Bob Barker",
                  email: "bob@example.test",
                  version: 0,
                },
                litellmUser: null,
              },
            ],
          },
        },
      }),
    );
    await page.route(/\/api\/litellm\/users\/ll-ada(\?|$)/, (route) =>
      route.fulfill({
        json: {
          data: {
            userId: "ll-ada",
            email: "ada@example.test",
            spend: 12.5,
            maxBudget: 100,
            daily: [],
            enabledOperations: ["createUser"],
            teams: [],
            appUser: {
              oid: "oid-ada",
              name: "Ada Lovelace",
              email: "ada@example.test",
              appTeam: null,
            },
          },
        },
      }),
    );
    await page.goto("/dashboard/manage/litellm/users");
    await waitForHydration(page);

    const bob = page.getByRole("row", { name: /Bob Barker/ });
    await expect(bob).toContainText("Not in LiteLLM");
    await expect(bob).not.toContainText("$0");
    const ada = page.getByRole("row", { name: /Ada Lovelace/ });
    await expect(ada).toContainText("$12.50");
    await expect(
      bob.getByRole("button", { name: "Create LiteLLM user", exact: true }),
    ).toBeVisible();

    await expect(page.getByRole("columnheader", { name: /link/i })).toHaveCount(
      0,
    );
    await expect(page.getByRole("table")).not.toContainText("Linked");
    await expect(ada.getByRole("button", { name: /unlink/i })).toBeVisible();

    await ada.getByRole("link", { name: "Ada Lovelace" }).click();
    await expect(page).toHaveURL(
      /\/dashboard\/manage\/litellm\/users\/ll-ada(\?.*)?$/,
    );
    // The linked account is in the page's linked dashboard user region (T-LP8).
    const account = page.getByRole("region", { name: "Linked dashboard user" });
    await expect(
      account.getByRole("link", { name: "Ada Lovelace" }),
    ).toBeVisible();
    await expect(account).toContainText("ada@example.test");

    // LF1 UI review WARN 2 (Design System - Layout, Rule 40.6): the page
    // open at 375 has no serious axe violation and no horizontal scroll.
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(account).toBeVisible();
    await waitForAnimations(page);
    await expectNoBlockingViolations(page);
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test("an auditor reads the list and gets no Link, Unlink or Create LiteLLM user control (D-LF4, Access Control - LiteLLM user links)", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await page.route(/\/api\/litellm\/team-links/, (route) =>
      route.fulfill({ json: { data: { items: [] } } }),
    );
    await page.route(/\/api\/litellm\/users(\?|$)/, (route) =>
      route.fulfill({
        json: {
          data: {
            page: 1,
            pageSize: 25,
            hasMore: false,
            enabledOperations: ["createUser"],
            mayLink: false,
            users: [
              {
                key: "oid-bob",
                linkState: "none",
                appUser: {
                  oid: "oid-bob",
                  displayName: "Bob Barker",
                  email: "bob@example.test",
                  version: 0,
                },
                litellmUser: null,
              },
            ],
          },
        },
      }),
    );
    await page.goto("/dashboard/manage/litellm/users");
    await waitForHydration(page);
    const bob = page.getByRole("row", { name: /Bob Barker/ });
    await expect(bob).toBeVisible();
    await expect(bob.getByRole("button", { name: /link/i })).toHaveCount(0);
  });
});

// LiteLLM spec - the LW1 paragraph after `createUser` (~276-298: "The 'Create
// and link' button is absent ... the list response's `enabledOperations`";
// SSO enabled removes `createUser` from it) and tests T-LW1 / T-LW2; Design
// System ~633 and ~652 (Create LiteLLM user follows the gate; Link to an existing
// user stays). The list is fulfilled, so the result never depends on a stored
// connection (Rule 60.24).
function unlinkedUsersList(enabledOperations: string[]) {
  return {
    data: {
      page: 1,
      pageSize: 25,
      hasMore: false,
      enabledOperations,
      mayLink: true,
      users: [
        {
          key: "oid-bob",
          linkState: "none",
          appUser: {
            oid: "oid-bob",
            displayName: "Bob Barker",
            email: "bob@example.test",
            version: 0,
          },
          litellmUser: null,
        },
      ],
    },
  };
}

async function stubUsersTab(page: Page, enabledOperations: string[]) {
  await page.route(/\/api\/litellm\/team-links/, (route) =>
    route.fulfill({ json: { data: { items: [] } } }),
  );
  await page.route(/\/api\/litellm\/users(\?|$)/, (route) =>
    route.fulfill({ json: unlinkedUsersList(enabledOperations) }),
  );
}

// Below md the list is cards (listitem), from md a table (row).
function bobRow(page: Page, width: number) {
  return width < 768
    ? page.getByRole("listitem").filter({ hasText: "Bob Barker" })
    : page.getByRole("row", { name: /Bob Barker/ });
}

test.describe("Management -> LiteLLM users: Create LiteLLM user follows the gate (LW1, T-LW1, T-LW2)", () => {
  test("SSO on (enabledOperations without createUser): no Create LiteLLM user, Link to an existing user stays; axe and no scroll at 375 and 1440 (T-LW1)", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await stubUsersTab(page, []);
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard/manage/litellm/users");
      await waitForHydration(page);
      const bob = bobRow(page, width);
      await expect(bob).toBeVisible();
      await expect(
        bob.getByRole("button", {
          name: "Link to an existing LiteLLM user",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Create LiteLLM user", exact: true }),
      ).toHaveCount(0);
      await expectNoBlockingViolations(page);
      expect(await noHorizontalScroll(page)).toBe(true);
    }
  });

  test("SSO off (createUser enabled): Create LiteLLM user, confirmed, sends exactly one POST /api/litellm/users with the oid (T-LW2)", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await stubUsersTab(page, ["createUser"]);
    const posts: unknown[] = [];
    await page.route(/\/api\/litellm\/users$/, (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.fallback();
      posts.push(req.postDataJSON());
      return route.fulfill({
        json: {
          data: {
            oid: "oid-bob",
            litellmUserId: "ll-bob",
            created: true,
            version: 1,
          },
        },
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard/manage/litellm/users");
    await waitForHydration(page);

    const bob = bobRow(page, 1440);
    await bob
      .getByRole("button", { name: "Create LiteLLM user", exact: true })
      .click();
    const confirm = page.getByRole("alertdialog", {
      name: "Create a LiteLLM user and link?",
    });
    await expect(confirm).toBeVisible();
    expect(posts).toEqual([]);
    await confirm
      .getByRole("button", { name: "Create LiteLLM user", exact: true })
      .click();
    await expect(confirm).toHaveCount(0);
    expect(posts).toEqual([{ oid: "oid-bob" }]);
  });
});

// Deterministic in both modes: the list and the search are fulfilled, so the
// result never depends on a stored connection (Rule 60.24).
test.describe("Management -> LiteLLM users: link to an existing user (D16, T-MI1)", () => {
  test("picking a user needs a reason, shows the audit notice, and sends a manual link with the reason; axe and no scroll at 375 with the dialog open", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-admin"],
      oid: "oid-e2e-admin",
    });
    await page.route(/\/api\/litellm\/team-links/, (route) =>
      route.fulfill({ json: { data: { items: [] } } }),
    );
    let searchQuery: string | null = null;
    await page.route(/\/api\/litellm\/users(\?|$)/, (route) => {
      const q = new URL(route.request().url()).searchParams.get("q");
      if (q !== null) {
        searchQuery = q;
        return route.fulfill({
          json: {
            data: {
              page: 1,
              pageSize: 25,
              hasMore: false,
              enabledOperations: ["createUser"],
              mayLink: true,
              users: [
                {
                  userId: "ll-robert",
                  email: "robert.barker@other.example.test",
                  spend: 0,
                  maxBudget: null,
                  teams: [],
                },
              ],
            },
          },
        });
      }
      return route.fulfill({
        json: {
          data: {
            page: 1,
            pageSize: 25,
            hasMore: false,
            enabledOperations: ["createUser"],
            mayLink: true,
            users: [
              {
                key: "oid-bob",
                linkState: "none",
                appUser: {
                  oid: "oid-bob",
                  displayName: "Bob Barker",
                  email: "bob@example.test",
                  version: 3,
                },
                litellmUser: null,
              },
            ],
          },
        },
      });
    });
    const bodies: Record<string, unknown>[] = [];
    await page.route(/\/api\/identities\/oid-bob\/litellm-link$/, (route) => {
      bodies.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({
        json: {
          data: { oid: "oid-bob", litellmUserId: "ll-robert", version: 4 },
        },
      });
    });

    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto("/dashboard/manage/litellm/users");
    await waitForHydration(page);
    // Below md the list is cards (listitem), not table rows.
    const bob = page.getByRole("listitem").filter({ hasText: "Bob Barker" });
    // The state is in the detail, not in the row (D-LF4).
    await expect(bob).not.toContainText("No LiteLLM user with that email");
    await expectNoBlockingViolations(page);

    await bob
      .getByRole("button", {
        name: "Link to an existing LiteLLM user",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Link to an existing LiteLLM user",
    });
    await expect(dialog).toContainText("recorded in the audit log");

    await dialog.getByLabel("Search LiteLLM users").fill("robert");
    await dialog.getByRole("radio", { name: /robert\.barker/ }).check();
    expect(searchQuery).toBe("robert");

    // No reason yet: the write is refused in the form and nothing is sent.
    await dialog.getByRole("button", { name: "Link user" }).click();
    await expect(dialog).toContainText("Give a reason");
    expect(bodies).toEqual([]);

    await expectNoBlockingViolations(page);
    expect(await noHorizontalScroll(page)).toBe(true);

    await dialog.getByLabel("Reason").fill("Contractor uses a personal email");
    await dialog.getByRole("button", { name: "Link user" }).click();
    await expect(dialog).toHaveCount(0);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      litellmUserId: "ll-robert",
      mode: "manual",
      reason: "Contractor uses a personal email",
      version: 3,
    });
  });
});
