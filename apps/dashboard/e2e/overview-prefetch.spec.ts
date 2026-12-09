import { expect, test } from "@playwright/test";

import { INTERNAL_ADMIN_ROLE } from "../lib/auth/roles";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// PERF-4 (implementation-phases - Performance and caching, T-PF4-1; Design
// System - Caching Strategy, "Server prefetch"): the Overview's first paint is
// filled by the server through the shared loader, so the browser makes no
// /api/overview request for the URL range or its comparison period; changing
// the range still fetches from the browser. Runs against the real seed, as a
// global reader.
test.describe("overview server prefetch (T-PF4-1)", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context, { roles: [INTERNAL_ADMIN_ROLE] });
  });

  test("first paint shows the KPIs with no browser /api/overview request", async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/overview") {
        requests.push(request.url());
      }
    });

    await page.goto("/dashboard");
    await waitForHydration(page);

    await expect(
      page
        .getByRole("region", { name: "Total Cost", exact: true })
        .or(page.getByRole("group", { name: "Total Cost", exact: true })),
    ).toBeVisible();
    // Next's route announcer is a role="alert" outside <main>.
    await expect(
      page.locator("main > :not(header)").getByRole("alert"),
    ).toHaveCount(0);
    expect(requests).toEqual([]);
  });

  test("changing the preset still fetches the new range from the browser", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await waitForHydration(page);

    const request = page.waitForRequest(
      (r) => new URL(r.url()).pathname === "/api/overview",
    );
    await page.getByRole("button", { name: /last 7 days/i }).click();

    await request;
  });
});
