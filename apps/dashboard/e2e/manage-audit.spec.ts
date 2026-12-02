import { expect, type Page, test } from "@playwright/test";

import { expectNoBlockingViolations } from "./support/axe";
import { waitForAnimations } from "./support/animations";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sources: Design System - "Audit, round 4" (unit AD1, T-AD5): page forward and
// back with Previous and Next ("Rows a-b" on the App source, LiteLLM's range
// and total on the Gateway source), the "Search audit" box (500 ms, URL `q`,
// cleared when the source changes), "Searched to <day>" with Continue, for both
// reading roles (`internal-admin`, `internal-auditor`; Access Control -
// "Range, pages and search": roles unchanged), axe at 375px and desktop once
// animations finish. Behaviour detail is in the component tests (Rule 60.24a);
// this covers the real shell. Both audit reads are fulfilled from fixtures in
// the browser (Rule 60.24), so no 50-record seed is needed.
const FULL = Array.from({ length: 50 }, (_, i) => ({
  actor: "oid-admin",
  action: "visibility.update",
  category: "change",
  target: { type: "team", id: `team-${i}` },
  result: "success",
  timestamp: `2026-11-15T10:${String(i).padStart(2, "0")}:00.000Z`,
  requestId: `req-${i}`,
}));
const LAST = {
  actor: "oid-admin",
  action: "affiliation.remove",
  category: "change",
  target: { type: "affiliation", id: "oid-alice" },
  result: "success",
  timestamp: "2026-11-14T09:00:00.000Z",
  requestId: "req-last",
};
const MATCH = { ...LAST, action: "role.grant", requestId: "req-match" };

const GATEWAY_ENTRY = {
  id: "g1",
  updatedAt: "2026-11-15T13:00:00Z",
  changedBy: "ops@example.test",
  action: "update",
  tableName: "LiteLLM_TeamTable",
  changedFields: ["max_budget"],
  viaDashboard: false,
};

type Seen = { app: URL[]; gateway: URL[] };

async function mockAudit(page: Page): Promise<Seen> {
  const seen: Seen = { app: [], gateway: [] };
  await page.route(/\/api\/sync-status(\?|$)/, (route) =>
    route.fulfill({ json: { data: { state: "never-synced" } } }),
  );
  await page.route(/\/api\/audit(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    seen.app.push(url);
    const cursor = url.searchParams.get("cursor");
    const q = url.searchParams.get("q");
    if (q === "later" && !cursor) {
      return route.fulfill({
        json: { data: { items: [], cursor: "c9", searchedTo: "2026-10-02" } },
      });
    }
    if (q === "later") {
      return route.fulfill({ json: { data: { items: [MATCH] } } });
    }
    if (q) return route.fulfill({ json: { data: { items: [MATCH] } } });
    return route.fulfill({
      json: {
        data:
          cursor === "c1" ? { items: [LAST] } : { items: FULL, cursor: "c1" },
      },
    });
  });
  await page.route(/\/api\/litellm\/audit(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    seen.gateway.push(url);
    const number = Number(url.searchParams.get("page") ?? "1");
    return route.fulfill({
      json: {
        data: {
          items: [
            { ...GATEWAY_ENTRY, id: `g${number}`, objectId: `obj-${number}` },
          ],
          page: number,
          totalPages: 3,
          total: 120,
        },
      },
    });
  });
  return seen;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await waitForHydration(page);
}

for (const role of ["internal-admin", "internal-auditor"] as const) {
  test.describe(`Management -> Audit pages and search, ${role}`, () => {
    test.beforeEach(async ({ context }) => {
      await signInAsTestUser(context, { roles: [role] });
    });

    test("T-AD5: the App source pages forward and back with Rows a-b, newest first, no Day field", async ({
      page,
    }) => {
      const seen = await mockAudit(page);
      await open(page, "/dashboard/manage/audit");
      await expect(page.getByText("Rows 1–50")).toBeVisible();
      // T-AD5: no control named "Day". Exact, because the range presets
      // ("Last 7 days", "Last 30 days", "Last 90 days") contain "day".
      await expect(page.getByLabel("Day", { exact: true })).toHaveCount(0);
      expect(seen.app[0]?.searchParams.get("dir")).toBe("desc");
      expect(seen.app[0]?.searchParams.get("dateFrom")).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
      await expect(
        page.getByRole("button", { name: "Previous" }),
      ).toBeDisabled();

      await page.getByRole("button", { name: "Next" }).click();
      await expect(
        page.getByRole("row", { name: /affiliation\.remove/ }),
      ).toBeVisible();
      await expect(page.getByText("Rows 51–51")).toBeVisible();
      await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();

      await page.getByRole("button", { name: "Previous" }).click();
      await expect(page.getByText("Rows 1–50")).toBeVisible();
      await expect(
        page.getByRole("button", { name: /load more/i }),
      ).toHaveCount(0);
    });

    test("T-AT4: an audit Time cell shows seconds and the zone label", async ({
      page,
    }) => {
      await mockAudit(page);
      await open(page, "/dashboard/manage/audit");
      await expect(page.getByText("Rows 1–50")).toBeVisible();
      await expect(
        page
          .getByRole("cell")
          .filter({
            hasText: /\d{1,2} \w{3} \d{4}, \d{2}:\d{2}:\d{2} AE[DS]T/,
          })
          .first(),
      ).toBeVisible();
    });

    test("T-AD5: searching the App source writes q to the URL and sends it; Continue follows 'Searched to'", async ({
      page,
    }) => {
      const seen = await mockAudit(page);
      await open(page, "/dashboard/manage/audit");
      await expect(page.getByText("Rows 1–50")).toBeVisible();

      const box = page.getByRole("searchbox", { name: "Search audit" });
      await box.fill("later");
      await expect(page).toHaveURL(/[?&]q=later/);
      await expect(page.getByText("Searched to 2026-10-02")).toBeVisible();
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(
        page.getByRole("row", { name: /role\.grant/ }),
      ).toBeVisible();
      expect(
        seen.app.some(
          (u) =>
            u.searchParams.get("q") === "later" &&
            u.searchParams.get("cursor") === "c9",
        ),
      ).toBe(true);
    });

    test("T-AD5: the Gateway source pages with LiteLLM's total and a source change clears the search", async ({
      page,
    }) => {
      const seen = await mockAudit(page);
      await open(page, "/dashboard/manage/audit?source=gateway&q=ops");
      await expect(page.getByText(/1–50 of 120 rows/)).toBeVisible();
      expect(seen.gateway[0]?.searchParams.get("q")).toBe("ops");
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.getByText(/51–100 of 120 rows/)).toBeVisible();
      expect(seen.gateway.at(-1)?.searchParams.get("page")).toBe("2");
      await page.getByRole("button", { name: "Previous" }).click();
      await expect(page.getByText(/1–50 of 120 rows/)).toBeVisible();

      await page.getByRole("button", { name: "App" }).click();
      await expect(page).toHaveURL(/source=app/);
      await expect(page).not.toHaveURL(/[?&]q=/);
      await expect(
        page.getByRole("searchbox", { name: "Search audit" }),
      ).toHaveValue("");
    });

    for (const [label, width, height] of [
      ["375px", 375, 800],
      ["desktop", 1440, 900],
    ] as const) {
      test(`T-AD5: axe finds no serious or critical violations at ${label}, App and Gateway`, async ({
        page,
      }) => {
        await mockAudit(page);
        await page.setViewportSize({ width, height });
        await open(page, "/dashboard/manage/audit");
        await expect(page.getByText("Rows 1–50")).toBeVisible();
        await waitForAnimations(page);
        await expectNoBlockingViolations(page);

        await page.getByRole("button", { name: "Gateway" }).click();
        await expect(page.getByText(/1–50 of 120 rows/)).toBeVisible();
        await waitForAnimations(page);
        await expectNoBlockingViolations(page);
      });
    }
  });
}
