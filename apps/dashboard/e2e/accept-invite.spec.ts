import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";
import { mockApi, NOW } from "./support/settings-api";

// Sources: Access Control - "Accept a pending invite" (unit INV1: an admin
// binds a pending member invitation to a signed-in identity; unit TM2: the
// invite is a row of the member list and Approve is one confirmation dialog,
// no search box and no reason field, T-TM1, T-TM3), API routes
// (.../candidates, .../accept); Design System - Team page, round 4. Component and refusal cases live in
// AcceptInviteDialog.test.tsx / PendingAccessSection.test.tsx (Rule 60.24a);
// this covers the real shell once. Why mocked: the harness seeds no pending
// invite and a forged session cannot also be a signed-in candidate identity,
// and every Settings access spec fulfils /api/* from fixtures (Rule 60.24), so
// the two INV1 routes and the two lists they change are fulfilled here on top
// of mockApi (a later page.route wins).
const PEOPLE = "/dashboard/settings/access/people";
const BASE = "/api/teams/team-pay/members/pending/new.hire%40example.com";

async function mockInvite(page: Page) {
  await mockApi(page);
  let accepted: { oid: string } | null = null;
  const posts: unknown[] = [];
  const json = (data: unknown, status = 200) => ({ status, json: { data } });
  await page.route(/\/api\/access\/pending/, (route) =>
    route.fulfill(
      json({
        items: accepted
          ? []
          : [
              {
                kind: "affiliation",
                emailOrUpn: "new.hire@example.com",
                teamId: "team-pay",
                createdBy: "oid-admin",
                createdAt: NOW,
                version: 1,
              },
            ],
      }),
    ),
  );
  await page.route(/\/api\/teams\/team-pay\/members$/, (route) =>
    route.fulfill(
      json({
        items: accepted
          ? [
              {
                oid: "oid-jane",
                displayName: "Jane Doe",
                email: "new.hire@example.com",
                teamId: "team-pay",
                source: "ui",
                version: 1,
                createdAt: NOW,
                updatedAt: NOW,
                createdBy: "oid-admin",
              },
            ]
          : [],
      }),
    ),
  );
  await page.route(`**${BASE}/candidates*`, (route) =>
    route.fulfill(
      json({
        items: [
          {
            oid: "oid-jane",
            displayName: "Jane Doe",
            upn: "new.hire_example.com#EXT#@tenant.onmicrosoft.com",
            email: "new.hire@example.com",
            exact: false,
            signal: "email",
          },
        ],
      }),
    ),
  );
  await page.route(`**${BASE}/accept`, (route) => {
    const body = route.request().postDataJSON() as { oid: string };
    posts.push(body);
    accepted = body;
    return route.fulfill(json({ oid: body.oid, teamId: "team-pay" }));
  });
  return posts;
}

test.describe("accept a pending invite (INV1)", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
  });

  test("an admin approves the one candidate in a confirmation, with no reason, and the invite row becomes a member (T-TM1, T-TM3)", async ({
    page,
  }) => {
    const posts = await mockInvite(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(PEOPLE);
    await waitForHydration(page);

    const members = page.getByRole("region", { name: "Members" });
    await members
      .getByRole("button", { name: /^Approve new\.hire@example\.com/ })
      .click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(
      "Approve Jane Doe (new.hire@example.com)? They join Payments now.",
    );
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByRole("searchbox")).toHaveCount(0);
    await expect(dialog.getByLabel(/reason/i)).toHaveCount(0);
    expect(posts).toEqual([]);
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();

    await expect(members.getByRole("row", { name: /Jane Doe/ })).toBeVisible();
    await expect(
      members.getByRole("button", { name: /^Approve new\.hire/ }),
    ).toHaveCount(0);
    expect(posts).toEqual([{ oid: "oid-jane" }]);
  });

  // U-B1 (INV1 review): Design System - Layout (375 / 1440, no horizontal
  // overflow) and WCAG 2 A/AA; the confirmation dialog is the only new
  // surface and the smoke pass cannot see it.
  for (const width of [375, 1440]) {
    test(`the Approve confirmation at ${width}px: no serious or critical axe violation, no horizontal overflow`, async ({
      page,
    }) => {
      await mockInvite(page);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(PEOPLE);
      await waitForHydration(page);

      await page
        .getByRole("region", { name: "Members" })
        .getByRole("button", { name: /^Approve new\.hire@example\.com/ })
        .click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("They join Payments now.");

      const check = async () => {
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
        const overflow = await page.evaluate(() => ({
          page:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
          dialogs: [
            ...document.querySelectorAll("[role=dialog],[role=alertdialog]"),
          ]
            .map((el) => el.scrollWidth - el.clientWidth)
            .filter((d) => d > 0),
        }));
        expect(overflow.page).toBeLessThanOrEqual(0);
        expect(overflow.dialogs).toEqual([]);
      };

      await check();
    });
  }
});
