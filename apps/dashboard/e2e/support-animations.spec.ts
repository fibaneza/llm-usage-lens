import { expect, type Page, test } from "@playwright/test";

import { waitForAnimations } from "./support/animations";
import { waitForHydration } from "./support/hydration";
import { openSettled, PAGE_GROUPS } from "./support/responsive-pages";
import { mockTableApis } from "./support/responsive-tables";
import { signInAsTestUser } from "./support/session";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Design System - accessibility (WCAG AA): axe scans wait for animations, but
// an infinite one (animate-pulse skeleton, animate-spin) must not hang the wait.
test("waitForAnimations returns while an infinite animation runs and waits for a finite one", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      @keyframes spin { to { transform: rotate(360deg); } }
      @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
      #inf { animation: spin 1s linear infinite; }
      #fin { animation: fade 300ms linear forwards; }
    </style>
    <div id="inf">x</div><div id="fin">y</div>`);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(2);

  const result = await Promise.race([
    waitForAnimations(page).then(() => "done"),
    new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000)),
  ]);
  expect(result).toBe("done");
  expect(
    await page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .every((a) => a.playState === "finished"),
    ),
  ).toBe(true);
});

// T-P5R5 - Design System, "Responsive checks (unit P5R)": with
// prefers-reduced-motion set, no animation or transition runs longer than the
// reduced-motion base rule allows (app/globals.css: 0.01ms, one iteration), on
// every page. The check reads the computed style of every element and of its
// ::before and ::after, and the running animations of the document. The
// Radix animate-in/out classes define no keyframes (no tw-animate-css), so
// they are not motion; the check does not depend on them (Design System -
// Responsive checks, P5R-D4).
const BASE_RULE_MS = 0.01;

type MotionReport = { reduced: boolean; offenders: string[] };

async function longMotion(page: Page): Promise<MotionReport> {
  return page.evaluate((limitMs) => {
    // Computed durations print as "1e-05s", "0.2s" or "200ms", comma-listed.
    const toMs = (list: string) =>
      list.split(",").map((part) => {
        const value = part.trim();
        return value.endsWith("ms")
          ? Number.parseFloat(value)
          : Number.parseFloat(value) * 1000;
      });
    const epsilon = 1e-6;
    const label = (el: Element, pseudo: string) =>
      `${el.tagName.toLowerCase()}${el.getAttribute("data-slot") ? `[${el.getAttribute("data-slot")}]` : ""}${pseudo}`;
    const offenders = new Set<string>();
    for (const el of document.querySelectorAll("*")) {
      for (const pseudo of ["", "::before", "::after"]) {
        const style = getComputedStyle(el, pseudo || null);
        // A duration only matters where something animates: a transition
        // property other than "none", an animation name other than "none".
        const checks: [string, string][] = [
          [
            "transition-duration",
            style.transitionProperty === "none"
              ? "0s"
              : style.transitionDuration,
          ],
          [
            "animation-duration",
            style.animationName === "none" ? "0s" : style.animationDuration,
          ],
        ];
        for (const [property, value] of checks) {
          const longest = Math.max(...toMs(value));
          if (longest > limitMs + epsilon) {
            offenders.add(`${label(el, pseudo)} ${property} ${value}`);
          }
        }
      }
    }
    for (const animation of document.getAnimations()) {
      const timing = animation.effect?.getComputedTiming();
      const end = Number(timing?.endTime ?? 0);
      if (end > limitMs + epsilon) {
        offenders.add(
          `running animation ${animation.constructor.name} endTime ${end}ms`,
        );
      }
    }
    return {
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      offenders: [...offenders],
    };
  }, BASE_RULE_MS);
}

async function expectReducedMotion(page: Page, where: string) {
  const report = await longMotion(page);
  expect(report.reduced, `${where}: the preference is emulated`).toBe(true);
  expect(report.offenders, where).toEqual([]);
}

test.describe("T-P5R5: prefers-reduced-motion on every page", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  for (const group of PAGE_GROUPS) {
    test(`${group.name} (${group.roles.join(", ")}): no motion longer than the base rule`, async ({
      context,
      page,
    }) => {
      await signInAsTestUser(context, { roles: [...group.roles] });
      await stubUsageSourceReads(context);
      if (group.mockLiteLLM) await mockTableApis(page);

      for (const path of group.pages) {
        await openSettled(page, path, group.shell);
        await expectReducedMotion(page, path);
      }
    });
  }

  test("the sign-in page", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(
      page.getByRole("heading", { name: "LLM Usage Lens" }),
    ).toBeVisible();
    await expectReducedMotion(page, "/sign-in");
  });

  // Interaction states: motion that only exists once something opens or
  // changes (the sheet slide, the sidebar width, a dialog, a hover).
  test.describe("states reached by interaction", () => {
    test.beforeEach(async ({ context }) => {
      await signInAsTestUser(context);
      await stubUsageSourceReads(context);
    });

    test("the mobile sidebar sheet, open", async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await openSettled(page, "/dashboard");
      await page.getByRole("button", { name: "Toggle Sidebar" }).click();
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
      await expectReducedMotion(page, "sidebar sheet open");
    });

    test("the desktop rail, collapsed, and a hovered link", async ({
      page,
    }) => {
      await openSettled(page, "/dashboard");
      await page.getByRole("button", { name: "Collapse", exact: true }).click();
      await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute(
        "data-state",
        "collapsed",
      );
      await page.getByRole("link", { name: "Ranking" }).hover();
      await expectReducedMotion(page, "rail collapsed, link hovered");
    });

    test("the command menu dialog, open", async ({ page }) => {
      await openSettled(page, "/dashboard");
      await waitForHydration(page);
      await page.getByRole("button", { name: /^Search/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectReducedMotion(page, "command menu open");
    });
  });
});
