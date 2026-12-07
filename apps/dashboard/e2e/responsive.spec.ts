import { expect, test } from "@playwright/test";

import { NAV_ITEMS } from "../lib/nav";
import { expectNoBlockingViolations } from "./support/axe";
import { collectConsoleErrors } from "./support/console-errors";
import { deleteStoredIdentity, seedStoredIdentity } from "./support/identity";
import { waitForHydration } from "./support/hydration";
import {
  expectRowsAreOneRow,
  LL_TEAM,
  measureCards,
  measureRows,
  mockTableApis,
  PROBE_TEAM,
} from "./support/responsive-tables";
import { signInAsTestUser } from "./support/session";
import {
  expectScrollsInOwnWrapper,
  expectWholeWords,
  measureWords,
} from "./support/word-breaks";
import { stubUsageSourceReads } from "./support/usage-source-stubs";

// Source: docs/specs/2026-11-10-litellm.md - "Combined usage and My usage
// (L6)". Pages now mount the combined sections; with a stored LiteLLM
// connection and no gateway, /api/litellm/combined/* answers 503 and the
// browser logs it as a console error. These specs are about the shell, so the
// combined routes answer the hidden head (packages/shared/src/schemas/combined.ts).

// The design-system breakpoints (Rule 40.6). Heights are incidental — the
// checks below are about horizontal behaviour.
const BREAKPOINTS = [
  { label: "mobile", width: 375, height: 812 },
  { label: "tablet", width: 768, height: 1024 },
  { label: "laptop", width: 1024, height: 768 },
  { label: "desktop", width: 1440, height: 900 },
  { label: "wide", width: 1920, height: 1080 },
] as const;

// Smoke-level responsive gate: no page may scroll horizontally at any
// breakpoint (implementation-phases spec — Phase 5 "Responsive testing").
// Chart resizing and touch-target sizes remain Phase 5 checks.
test.describe("responsive breakpoints", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
  });

  for (const breakpoint of BREAKPOINTS) {
    test(`no horizontal scroll at ${breakpoint.width}px (${breakpoint.label})`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: breakpoint.width,
        height: breakpoint.height,
      });
      // Viewport-dependent hydration mismatches (e.g. the sidebar's mobile
      // sheet vs desktop rail) only occur at some widths, so every breakpoint
      // also fails on any console error and uncaught exception.
      const clientErrors = collectConsoleErrors(page);
      page.on("pageerror", (error) => clientErrors.push(error.message));

      for (const item of NAV_ITEMS) {
        await page.goto(item.href);
        await waitForHydration(page);
        // The top-bar <h1> renders at every breakpoint (the sidebar collapses
        // to an overlay on mobile, but the header never does).
        await expect(
          page.getByRole("heading", { level: 1, name: item.pageTitle }),
        ).toBeVisible();

        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          overflow.scrollWidth,
          `${item.href} overflows horizontally at ${breakpoint.width}px`,
        ).toBeLessThanOrEqual(overflow.clientWidth);
      }

      expect(clientErrors).toEqual([]);
    });
  }
});

// Design System -- Layout -> Structure: the content area is fluid (no
// page-level max-width). The content container is as wide as the SidebarInset,
// with gutters of 16px below 768, 24px from 768 and 32px from 1440. The
// container is the element that follows the top bar inside the inset.
test.describe("fluid content container", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
  });

  for (const [width, gutter] of [
    [375, 16],
    [767, 16],
    [768, 24],
    [1024, 24],
    [1439, 24],
    [1440, 32],
    [1920, 32],
  ] as const) {
    test(`container fills the inset with ${gutter}px gutters at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard");
      await waitForHydration(page);

      const inset = page.locator('[data-slot="sidebar-inset"]');
      const container = inset.locator(":scope > header + *");
      await expect(container).toHaveCount(1);
      await expect(container).toBeVisible();

      const insetBox = await inset.boundingBox();
      const containerBox = await container.boundingBox();
      if (!insetBox || !containerBox) throw new Error("no layout box");
      expect(Math.abs(containerBox.width - insetBox.width)).toBeLessThanOrEqual(
        1,
      );

      const style = await container.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          maxWidth: cs.maxWidth,
          paddingLeft: cs.paddingLeft,
          paddingRight: cs.paddingRight,
        };
      });
      expect(style.maxWidth).toBe("none");
      expect(style.paddingLeft).toBe(`${gutter}px`);
      expect(style.paddingRight).toBe(`${gutter}px`);
    });
  }
});

// Slice B1 surfaces (implementation-phases Phase 5 Slice B tests: no horizontal
// scroll at 375 / 768 / 1024 / 1440): the shell for a non-global caller (the
// "user" role, a viewer with no team) on My usage and the Account page, which
// the NAV_ITEMS loop above (a global reader; Account is not a rail item) does
// not reach.
test.describe("responsive breakpoints - slice B1 shell for a user", () => {
  for (const breakpoint of BREAKPOINTS.filter((b) => b.width <= 1440)) {
    test(`My usage and Account have no horizontal scroll at ${breakpoint.width}px`, async ({
      context,
      page,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-viewer"] });
      await page.setViewportSize({
        width: breakpoint.width,
        height: breakpoint.height,
      });

      for (const path of ["/dashboard/me", "/dashboard/account"]) {
        await page.goto(path);
        await waitForHydration(page);
        await expect(
          page.getByRole("heading", { level: 1 }).first(),
        ).toBeVisible();

        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          overflow.scrollWidth,
          `${path} overflows horizontally at ${breakpoint.width}px`,
        ).toBeLessThanOrEqual(overflow.clientWidth);
      }
    });
  }
});

test.describe("responsive breakpoints - sign-in", () => {
  for (const breakpoint of BREAKPOINTS) {
    test(`sign-in has no horizontal scroll at ${breakpoint.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: breakpoint.width,
        height: breakpoint.height,
      });
      await page.goto("/sign-in");
      await expect(
        page.getByRole("heading", { name: "LLM Usage Lens" }),
      ).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `/sign-in overflows horizontally at ${breakpoint.width}px`,
      ).toBeLessThanOrEqual(overflow.clientWidth);
    });
  }
});

test.describe("mobile sidebar sheet", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
  });

  // Guards the hydrated-flag gating in components/ui/sidebar.tsx: the sheet
  // must open on a first click once hydrated, at 375px from load and after a
  // 1440 -> 375 resize.
  test("opens the sidebar sheet at 375px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard");
    await waitForHydration(page);

    await page.getByRole("button", { name: "Toggle Sidebar" }).click();

    await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
  });

  test("opens the sidebar sheet after resizing from 1440px to 375px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForHydration(page);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Toggle Sidebar" }).click();

    await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
  });
});

// WAI-ARIA modal dialog pattern for the mobile sheet: Escape dismisses it and
// focus returns to the control that opened it; following a nav link navigates
// and closes it, since the layout (and so the sheet's open state) persists
// across client-side navigations (design-system — Layout → Sidebar: overlay on
// mobile). The whole block also fails on any console error or uncaught
// exception, like the breakpoint checks above.
test.describe("mobile sidebar sheet - dismissal", () => {
  let clientErrors: string[];

  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    await page.setViewportSize({ width: 375, height: 812 });
    clientErrors = collectConsoleErrors(page);
    page.on("pageerror", (error) => clientErrors.push(error.message));
  });

  test.afterEach(() => {
    expect(clientErrors).toEqual([]);
  });

  // The only "Toggle Sidebar" button at 375px: the sheet's rail is `hidden
  // sm:flex`, and the closed sheet renders no nodes.
  const sidebarTrigger = (page: import("@playwright/test").Page) =>
    page.getByRole("button", { name: "Toggle Sidebar" });

  test("closes on Escape and returns focus to the sidebar trigger", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await waitForHydration(page);

    const trigger = sidebarTrigger(page);
    await trigger.click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await expect(sheet).toBeVisible();

    await page.keyboard.press("Escape");

    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("closes the sheet and navigates when a nav link is clicked", async ({
    page,
  }) => {
    // Compile the destination before the click so the dev server's first-hit
    // compile does not race the assertions (Rule 60.24 - no sleeps).
    await page.request.get("/dashboard/ranking");
    await page.goto("/dashboard");
    await waitForHydration(page);

    await sidebarTrigger(page).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await expect(sheet).toBeVisible();

    await sheet.getByRole("link", { name: "Ranking" }).click();

    await expect(page).toHaveURL(/\/dashboard\/ranking(\?|$)/);
    // Sheet first: while a modal is open Radix marks the rest of the page
    // aria-hidden, so a role query for the heading cannot see it.
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 1, name: "Cost ranking" }),
    ).toBeVisible();
  });

  test("closes the sheet and navigates when the Administration Settings link is clicked", async ({
    page,
  }) => {
    await page.request.get("/dashboard/settings");
    await page.goto("/dashboard");
    await waitForHydration(page);

    await sidebarTrigger(page).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await expect(sheet).toBeVisible();

    await sheet.getByRole("link", { name: "Settings" }).click();

    await expect(page).toHaveURL(/\/dashboard\/settings\/accounts(\?|$)/);
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 1, name: "Settings" }),
    ).toBeVisible();
  });

  test("reopens on the first trigger click after navigating from the sheet", async ({
    page,
  }) => {
    await page.request.get("/dashboard/ranking");
    await page.goto("/dashboard");
    await waitForHydration(page);

    await sidebarTrigger(page).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await sheet.getByRole("link", { name: "Ranking" }).click();
    await expect(page).toHaveURL(/\/dashboard\/ranking(\?|$)/);
    await expect(sheet).toBeHidden();

    await sidebarTrigger(page).click();

    await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
  });
});

// WCAG 4.1.2 (Rule 60.30): in the sheet the content is always expanded and the
// footer toggle closes it, so it is named "Collapse" even after the user
// collapsed the desktop rail and then narrowed the window. The sidebar state
// is not read from the cookie on load, so the collapse must happen in-session
// at desktop width.
test.describe("mobile sidebar sheet - rail toggle name", () => {
  let clientErrors: string[];

  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
    clientErrors = collectConsoleErrors(page);
    page.on("pageerror", (error) => clientErrors.push(error.message));
  });

  test.afterEach(() => {
    expect(clientErrors).toEqual([]);
  });

  test("is named Collapse in the sheet from load at 375px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard");
    await waitForHydration(page);

    await page.getByRole("button", { name: "Toggle Sidebar" }).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });

    await expect(
      sheet.getByRole("button", { name: "Collapse", exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Expand", exact: true }),
    ).toHaveCount(0);
  });

  test("stays Collapse in the sheet after collapsing the rail at 1440px and resizing to 375px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForHydration(page);
    await page.getByRole("button", { name: "Collapse", exact: true }).click();
    await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute(
      "data-state",
      "collapsed",
    );
    await expect(
      page.getByRole("button", { name: "Expand", exact: true }),
    ).toBeVisible();

    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Toggle Sidebar" }).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });

    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Collapse", exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Expand", exact: true }),
    ).toHaveCount(0);

    await sheet.getByRole("button", { name: "Collapse", exact: true }).click();

    await expect(sheet).toBeHidden();
  });
});

type Box = { x: number; y: number; width: number; height: number };

// Design System - "Top bar responsiveness ... amended 2026-12-08, unit RV1
// part 2b, D4": from md up the bar is one row while the title and controls
// fit; when they do not, the controls move to a second row under the title.
// The title is never cut, nothing overlaps or is hidden. Returns the mode and
// asserts the shape of whichever mode the bar is in; `strictOneRow` (1280 and
// 1440, where the controls fit) forbids the two-row mode. The border
// alignment with the sidebar header applies to the one-row bar only.
function expectBarShape(
  hb: Box,
  title: Box,
  controls: Box[],
  strictOneRow: boolean,
  // Controls that sit beside the title in either mode (the sync badge:
  // layout "h1 page title · sync").
  titleRowControls: Box[] = [],
): "one-row" | "two-row" {
  const mid = (b: Box) => b.y + b.height / 2;
  const inside = (b: Box) => {
    expect(b.x).toBeGreaterThanOrEqual(hb.x - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(hb.x + hb.width + 1);
    expect(b.y).toBeGreaterThanOrEqual(hb.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(hb.y + hb.height + 1);
  };
  for (const b of [title, ...titleRowControls, ...controls]) inside(b);
  for (const t of titleRowControls) {
    expect(
      Math.abs(mid(title) - mid(t)),
      "title-row control shares the title's row",
    ).toBeLessThanOrEqual(Math.max(2, (t.height - title.height) / 2 + 2));
    const overlapX =
      Math.min(title.x + title.width, t.x + t.width) - Math.max(title.x, t.x);
    expect(
      overlapX,
      "title-row control does not overlap the title",
    ).toBeLessThanOrEqual(1);
  }
  if (hb.height <= 57) {
    for (const c of controls) {
      expect(Math.abs(mid(title) - mid(c))).toBeLessThanOrEqual(
        Math.max(2, (c.height - title.height) / 2 + 2),
      );
    }
    return "one-row";
  }
  expect(strictOneRow, "controls fit on one row at this width").toBe(false);
  // Two rows: the title (and the sync badge) on the first, every other
  // control on the second.
  for (const c of controls) {
    expect(c.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  }
  return "two-row";
}

// Top bar: below `md` it may wrap; from 768px up it is one row while the
// title and controls fit, else two rows (title, then controls); in the one-row
// case its bottom border lines up with the sidebar header's (design-system -
// Top bar responsiveness, amended 2026-12-08 RV1 2b D4; Rule 40.6).
test.describe("top bar layout", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
  });

  for (const width of [768, 900, 1023, 1024, 1280, 1440]) {
    test(`header is one row, or title then controls on two rows, at ${width}px (RV1 2b D4)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const header = page
        .locator("header")
        .filter({ has: page.getByRole("heading", { level: 1 }) });
      await expect(header).toBeVisible();
      // The picker sits under Suspense; boundingBox() does not auto-wait.
      const picker = header.getByRole("button", { name: /last 30 days/i });
      await expect(picker).toBeVisible();

      const sidebarHeader = page.locator('[data-slot="sidebar-header"]');
      await expect(sidebarHeader.first()).toBeVisible();
      const [h, title, pickerBox, sh] = await Promise.all([
        header.boundingBox(),
        header.getByRole("heading", { level: 1 }).boundingBox(),
        picker.boundingBox(),
        sidebarHeader.first().boundingBox(),
      ]);
      if (!h || !title || !pickerBox || !sh) throw new Error("no layout box");

      const mode = expectBarShape(h, title, [pickerBox], width >= 1280);
      // Header and sidebar-header bottom borders align (one-row bar only).
      if (mode === "one-row") {
        expect(
          Math.abs(h.y + h.height - (sh.y + sh.height)),
        ).toBeLessThanOrEqual(1);
      }
    });
  }

  test("header may wrap at 375px without horizontal scroll", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
});

// M4 fix (top bar stays one row at 768px with the bell): the page title h1 must
// not be squeezed to nothing by the controls beside it (design-system - Layout;
// Rule 40.6, 768px breakpoint). Visits the same NAV_ITEMS pages as the
// breakpoint loop above.
test.describe("top bar title at 768px", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
    await stubUsageSourceReads(context);
  });

  test("the page title h1 is visible with a non-zero width on every nav page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    for (const item of NAV_ITEMS) {
      await page.goto(item.href);
      await waitForHydration(page);
      const title = page
        .locator("header")
        .getByRole("heading", { level: 1, name: item.pageTitle });
      await expect(title, `${item.href} title`).toBeVisible();
      const box = await title.boundingBox();
      if (!box) throw new Error(`no layout box for ${item.href} title`);
      expect(box.width, `${item.href} title width`).toBeGreaterThan(0);
    }
  });
});

// Sync status, date filter, search and account menu stay reachable in the top
// bar from `md` up; tight widths may use compact forms but never drop them
// (design-system — Layout → Structure, Status & Feedback; Rule 40.6).
// Stable accessible names the implementation must expose:
//   SyncStatusBadge -> an element with aria-label starting "Sync status"
//   SyncCountdown   -> an element with aria-label starting "Next sync"
test.describe("top bar controls", () => {
  test.beforeEach(async ({ context }) => {
    await signInAsTestUser(context);
  });

  const header = (page: import("@playwright/test").Page) =>
    page
      .locator("header")
      .filter({ has: page.getByRole("heading", { level: 1 }) });

  async function expectNoDocumentOverflow(
    page: import("@playwright/test").Page,
  ) {
    const o = await page.evaluate(() => ({
      s: document.documentElement.scrollWidth,
      c: document.documentElement.clientWidth,
    }));
    expect(o.s).toBeLessThanOrEqual(o.c);
  }

  for (const width of [768, 1024, 1279, 1280, 1440]) {
    test(`all top bar controls are visible at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const h = header(page);
      await expect(h).toBeVisible();
      await expect(
        h.getByRole("button", { name: /last 30 days/i }),
      ).toBeVisible();
      await expect(h.getByRole("button", { name: /^Search/ })).toBeVisible();
      await expect(
        h.getByRole("button", { name: /open user menu/i }),
      ).toBeVisible();
      await expect(h.getByLabel(/^Sync status/)).toBeVisible();
      await expect(h.getByLabel(/^Next sync/)).toBeVisible();
    });
  }

  // ARIA roles (WAI-ARIA timer pattern): the countdown is a `timer`, which is
  // implicitly aria-live="off" so it does not announce every tick; the sync
  // badge stays a `status` live region. The countdown must not be a `status`.
  for (const width of [768, 1024, 1440]) {
    test(`countdown is a timer and the sync badge a status at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const h = header(page);
      await expect(h.getByRole("timer", { name: /^Next sync/ })).toBeVisible();
      await expect(
        h.getByRole("status", { name: /^Sync status/ }),
      ).toBeVisible();
      await expect(h.getByRole("status", { name: /^Next sync/ })).toHaveCount(
        0,
      );
    });
  }

  for (const width of [768, 900, 1023, 1024, 1279, 1280, 1440]) {
    test(`one row or title-then-controls rows, no overflow, aligned border (one row) at ${width}px (RV1 2b D4)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const h = header(page);
      await expect(
        h.getByRole("button", { name: /last 30 days/i }),
      ).toBeVisible();
      const sidebarHeader = page
        .locator('[data-slot="sidebar-header"]')
        .first();
      await expect(sidebarHeader).toBeVisible();
      const badge = h.getByLabel(/^Sync status/);
      const countdown = h.getByLabel(/^Next sync/);
      await expect(badge).toBeVisible();
      await expect(countdown).toBeVisible();

      const [hb, sh, bb, cb] = await Promise.all([
        h.boundingBox(),
        sidebarHeader.boundingBox(),
        badge.boundingBox(),
        countdown.boundingBox(),
      ]);
      if (!hb || !sh || !bb || !cb) throw new Error("no layout box");
      const titleBox = await h.getByRole("heading", { level: 1 }).boundingBox();
      if (!titleBox) throw new Error("no title box");
      const mode = expectBarShape(hb, titleBox, [cb], width >= 1280, [bb]);
      if (mode === "one-row") {
        expect(
          Math.abs(hb.y + hb.height - (sh.y + sh.height)),
        ).toBeLessThanOrEqual(1);
      }
      await expectNoDocumentOverflow(page);
    });
  }

  // Below md the bar may wrap, but the countdown stays shown from sm (640px).
  for (const width of [640, 700, 767]) {
    test(`countdown is visible without overflow at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const h = header(page);
      await expect(
        h.getByRole("button", { name: /last 30 days/i }),
      ).toBeVisible();
      await expect(h.getByLabel(/^Next sync/)).toBeVisible();
      await expectNoDocumentOverflow(page);
    });
  }

  for (const width of [768, 1024, 1279, 1440]) {
    test(`search trigger advertises its shortcut at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const search = header(page).getByRole("button", { name: /^Search/ });
      await expect(search).toBeVisible();
      await expect(search).toHaveAttribute(
        "aria-keyshortcuts",
        "Meta+K Control+K",
      );
      await expect(search).toHaveAttribute("title", "Search (⌘K)");
    });
  }

  // Design system — Layout: the search trigger shows its "Search…" label and
  // ⌘K hint from 1440px and is icon-only (a 36px square) below. Checks the
  // rendered result, since Tailwind v4 rule order can defeat a `min-[1440px]:`
  // variant against `md:`.
  for (const width of [1440, 1600]) {
    test(`search trigger shows its label and hint at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const search = header(page).getByRole("button", { name: /^Search/ });
      await expect(search).toBeVisible();
      await expect(search.getByText("Search…")).toBeVisible();
      await expect(search.getByText("⌘K", { exact: true })).toBeVisible();
      const box = await search.boundingBox();
      if (!box) throw new Error("no layout box");
      expect(box.width).toBeGreaterThan(36);
    });
  }

  for (const width of [768, 1024, 1279, 1439]) {
    test(`search trigger is icon-only at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      const search = header(page).getByRole("button", { name: /^Search/ });
      await expect(search).toBeVisible();
      await expect(search.getByText("Search…")).toBeHidden();
      await expect(search.getByText("⌘K", { exact: true })).toBeHidden();
      const box = await search.boundingBox();
      if (!box) throw new Error("no layout box");
      expect(Math.abs(box.width - 36)).toBeLessThanOrEqual(2);
    });
  }

  // Sync status text labels appear from `lg` (1024px); icon-only at `md`.
  // The header reads /api/sync-status since Phase 4.1 (implementation-phases —
  // "Connect SyncStatusBadge and SyncCountdown to real data"), so the response
  // is fulfilled from fixtures: the labels must not depend on whatever
  // DynamoDB Local holds (Rule 60.24; same pattern as overview.spec.ts).
  const SYNC_STATUS_URL = /\/api\/sync-status(\?|$)/;
  const NEVER_SYNCED_BODY = { data: { state: "never-synced" } };

  function syncedBody(minutesAhead = 42) {
    // Half a minute of slack so the label reads the same whole-minute value
    // regardless of how quickly the page loads.
    const next = new Date(Date.now() + (minutesAhead * 60 + 30) * 1000);
    return {
      data: {
        state: "synced",
        status: {
          lastRunAt: new Date(next.getTime() - 3_600_000).toISOString(),
          nextScheduledAt: next.toISOString(),
          status: "success",
          accountsTotal: 5,
          accountsSuccess: 5,
          accountsFailed: 0,
          errors: [],
          durationMs: 12_000,
        },
      },
    };
  }

  async function stubSyncStatus(
    page: import("@playwright/test").Page,
    body: unknown,
  ) {
    await page.route(SYNC_STATUS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        json: body,
      }),
    );
  }

  for (const width of [1024, 1440]) {
    test(`sync status shows its text labels at ${width}px when never synced`, async ({
      page,
    }) => {
      await stubSyncStatus(page, NEVER_SYNCED_BODY);
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      await waitForHydration(page);
      const h = header(page);
      await expect(h.getByText("No sync yet")).toBeVisible();
      await expect(h.getByText("Next sync —")).toBeVisible();
      await expect(
        h.getByRole("timer", { name: "Next sync: pending" }),
      ).toBeVisible();
    });

    test(`sync status shows its text labels at ${width}px when synced`, async ({
      page,
    }) => {
      await stubSyncStatus(page, syncedBody());
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/dashboard");
      await waitForHydration(page);
      const h = header(page);
      await expect(h.getByText("Success", { exact: true })).toBeVisible();
      await expect(h.getByText(/^Next sync in \d+ min$/)).toBeVisible();
    });
  }

  test("sync status is icon-only at 768px", async ({ page }) => {
    await stubSyncStatus(page, NEVER_SYNCED_BODY);
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto("/dashboard");
    await waitForHydration(page);
    const h = header(page);
    // The never-synced view is on screen (its aria-label proves the stub
    // landed), yet neither visible text label renders below `lg`.
    await expect(h.getByLabel("Sync status: no sync yet")).toBeVisible();
    await expect(h.getByText("No sync yet")).toBeHidden();
    await expect(h.getByText("Next sync —")).toBeHidden();
  });

  test("synced sync status is icon-only at 768px", async ({ page }) => {
    await stubSyncStatus(page, syncedBody());
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto("/dashboard");
    await waitForHydration(page);
    const h = header(page);
    await expect(
      // Rule 20.15, T-P5T4: the last run is shown in Sydney time with its zone label.
      h.getByLabel(
        /^Sync status: success, last run .*\d{2}:\d{2} (AEDT|AEST)$/,
      ),
    ).toBeVisible();
    await expect(h.getByText("Success", { exact: true })).toBeHidden();
    await expect(h.getByText(/^Next sync in \d+ min$/)).toBeHidden();
  });
});

// Design System - "Layout defects on small and medium screens (unit RV1)",
// RV-D7 and T-RV1/T-RV8 (defects.md D1, D5, D6, D7: class 7, a table row is
// one row). At 768 and 1024, in the member list of the Team page, the People
// table, the LiteLLM users table and the members of a LiteLLM team: each body
// row is at most two text lines high (the entity cell may hold a second line,
// every other cell holds one), the row's actions share one line, each is a
// named 32px icon button. At 375 each card's actions share one line. Seeded
// as the sweep is: a member with a long name, a long address, no sign-in and
// every action.
const PERSON_OID = "e2e-rv1-tables-person";
const PERSON_NAME = "RV1 Tables Person With A Rather Long Display Name";
const TABLE_WIDTHS = [
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
] as const;

test.describe("table rows are one row (RV-D7, T-RV1, T-RV8)", () => {
  test.beforeAll(async () => {
    await seedStoredIdentity({
      oid: PERSON_OID,
      email: "rv1.tables.person.with.a.long.address@example.test",
      displayName: PERSON_NAME,
      lastSeenRoles: [],
    });
  });
  test.afterAll(async () => {
    await deleteStoredIdentity(PERSON_OID);
  });
  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await mockTableApis(page);
  });

  for (const size of TABLE_WIDTHS) {
    test.describe(`at ${size.width}px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size);
      });

      test("D1 team page member list: rows are one row, actions icon buttons on one line", async ({
        page,
      }) => {
        await page.goto(`/dashboard/manage/team/${PROBE_TEAM}?view=members`);
        await waitForHydration(page);
        const table = page.getByRole("table", { name: "Team members" });
        await expect(table).toBeVisible();
        const rows = await measureRows(table);
        expectRowsAreOneRow(rows, { minRows: 4 });
        // Every action of the seeded long member keeps its name.
        const long = rows.find((r) => r.row.startsWith("Bartholomew"));
        expect(long?.actionNames).toEqual(
          expect.arrayContaining([
            "Daily spend for Bartholomew Maximilian Featherstonehaugh-Cholmondeley the Third",
            expect.stringMatching(/^Reset spend for /),
            expect.stringMatching(/^Reset budget for /),
            expect.stringMatching(/^Remove /),
            expect.stringMatching(/^Edit limits for /),
          ]),
        );
        await expectNoBlockingViolations(page);
      });

      test("D5 manage users People table: the Team cell is one line with Add to team beside it", async ({
        page,
      }) => {
        await page.goto("/dashboard/manage/users");
        await waitForHydration(page);
        const table = page.getByRole("table", { name: "People" });
        await expect(table).toBeVisible();
        await expect(
          table.getByRole("button", {
            name: `Add to team \u2014 ${PERSON_NAME}`,
          }),
        ).toBeVisible();
        const rows = await measureRows(table, {
          actionColumn: "Team",
          rowText: PERSON_NAME,
        });
        expectRowsAreOneRow(rows, { minRows: 1 });
        expect(rows[0]?.actionNames).toEqual([
          `Add to team \u2014 ${PERSON_NAME}`,
        ]);
        await expectNoBlockingViolations(page);
      });

      test("D6 LiteLLM users table: Unlink and Reset spend share one line", async ({
        page,
      }) => {
        await page.goto("/dashboard/manage/litellm/users");
        await waitForHydration(page);
        const table = page.getByRole("table", { name: "LiteLLM users" });
        await expect(table).toBeVisible();
        const rows = await measureRows(table);
        expectRowsAreOneRow(rows, { minRows: 1 });
        expect(rows[0]?.actionNames).toEqual(
          expect.arrayContaining(["Reset spend for Ada Lovelace"]),
        );
        expect(rows[0]?.actionNames.some((n) => /^unlink/i.test(n))).toBe(true);
        await expectNoBlockingViolations(page);
      });

      test("D7 LiteLLM team members table: Reset spend and Reset budget share one line", async ({
        page,
      }) => {
        await page.goto(`/dashboard/manage/litellm/teams/${LL_TEAM}`);
        await waitForHydration(page);
        const table = page.getByRole("table", { name: /^Members of/ });
        await expect(table).toBeVisible();
        const rows = await measureRows(table);
        expectRowsAreOneRow(rows, { minRows: 2 });
        expect(rows[0]?.actionNames).toEqual([
          "Reset spend for Ada Lovelace",
          "Reset budget for Ada Lovelace",
        ]);
        await expectNoBlockingViolations(page);
      });
    });
  }

  test.describe("at 375px (cards below md)", () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
    });

    test("D1 member cards: each card's actions share one line", async ({
      page,
    }) => {
      await page.goto(`/dashboard/manage/team/${PROBE_TEAM}?view=members`);
      await waitForHydration(page);
      const list = page.getByRole("list", { name: "Team members" });
      await expect(list).toBeVisible();
      const cards = await measureCards(list);
      expect(cards.length).toBeGreaterThanOrEqual(4);
      for (const card of cards) {
        expect
          .soft(card.actionLines, `card "${card.card}" action lines`)
          .toBeLessThanOrEqual(1);
        expect
          .soft(card.unnamed, `card "${card.card}" unnamed buttons`)
          .toBe(0);
      }
      await expectNoBlockingViolations(page);
    });

    test("D7 LiteLLM team members are cards, not a table; each card's actions share one line", async ({
      page,
    }) => {
      await page.goto(`/dashboard/manage/litellm/teams/${LL_TEAM}`);
      await waitForHydration(page);
      const list = page.getByRole("list", { name: /^Members of/ });
      await expect(list).toBeVisible();
      await expect(
        page.getByRole("table", { name: /^Members of/ }),
      ).toHaveCount(0);
      const cards = await measureCards(list);
      expect(cards).toHaveLength(2);
      for (const card of cards) {
        expect
          .soft(card.actionLines, `card "${card.card}" action lines`)
          .toBeLessThanOrEqual(1);
        expect
          .soft(card.unnamed, `card "${card.card}" unnamed buttons`)
          .toBe(0);
      }
      await expectNoBlockingViolations(page);
    });

    test("D5 manage users People page has no blocking axe violation at 375px", async ({
      page,
    }) => {
      await page.goto("/dashboard/manage/users");
      await waitForHydration(page);
      await expect(page.getByText(PERSON_NAME).first()).toBeVisible();
      await expectNoBlockingViolations(page);
    });

    test("D6 LiteLLM users page has no blocking axe violation at 375px", async ({
      page,
    }) => {
      await page.goto("/dashboard/manage/litellm/users");
      await waitForHydration(page);
      await expect(page.getByText("Ada Lovelace").first()).toBeVisible();
      await expectNoBlockingViolations(page);
    });
  });
});

// Unit RV1 part 2b - Design System, "Layout defects on small and medium
// screens (unit RV1)": RV-D2/RV-D3 (entity names stay whole words, rows at
// most two lines, a wide table scrolls in its own wrapper), RV-D6 (D4 top bar,
// D8 tab-row fade hint), RV-D7. Tests T-RV1, T-RV3, T-RV4, T-RV5, T-RV8.
const P2B_OID = "e2e-rv1-2b-person";
const P2B_NAME = "RV1 Person With A Rather Long Display Name";

test.describe("RV1 2b: whole-word entity cells and the top bar", () => {
  test.beforeAll(async () => {
    await seedStoredIdentity({
      oid: P2B_OID,
      email: "rv1.person.with.a.long.address@example.test",
      displayName: P2B_NAME,
      lastSeenRoles: [],
    });
  });
  test.afterAll(async () => {
    await deleteStoredIdentity(P2B_OID);
  });
  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await mockTableApis(page);
  });

  for (const size of TABLE_WIDTHS) {
    test.describe(`at ${size.width}px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size);
      });

      test("D2 Cost by user: User cell at most 2 lines, whole words, table scrolls in its wrapper (RV-D2, RV-D3)", async ({
        page,
      }) => {
        await page.goto("/dashboard/users");
        await waitForHydration(page);
        const table = page.getByRole("table", { name: "Users" }).first();
        await expect(table).toBeVisible();
        expectWholeWords(await measureWords(table));
        await expectScrollsInOwnWrapper(table);
      });

      test("D3b team detail: service and user names are whole words, rows at most 2 lines (RV-D3)", async ({
        page,
      }) => {
        await page.goto(`/dashboard/teams/${PROBE_TEAM}`);
        await waitForHydration(page);
        for (const name of [
          "Services used by this team",
          "Users in this team",
        ]) {
          const table = page.getByRole("table", { name });
          await expect(table).toBeVisible();
          expectWholeWords(await measureWords(table));
        }
      });

      for (const route of [
        `/dashboard/manage/team/${PROBE_TEAM}`,
        "/dashboard/teams",
        "/dashboard/users",
      ]) {
        test(`D4 top bar ${route}: sync badge visible, title not cut, nothing overlaps (RV-D6, T-RV5)`, async ({
          page,
        }) => {
          await page.goto(route);
          await waitForHydration(page);
          const header = page
            .locator("header")
            .filter({ has: page.getByRole("heading", { level: 1 }) });
          const title = header.getByRole("heading", { level: 1 });
          const badge = header.getByLabel(/^Sync status/);
          const picker = header.getByRole("button", { name: /last 30 days/i });
          const search = header.getByRole("button", { name: /^Search/ });
          const menu = header.getByRole("button", { name: /open user menu/i });
          for (const c of [title, badge, picker, search, menu]) {
            await expect(c).toBeVisible();
          }
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          // Title is not cut by an ellipsis: its full text fits its box.
          await expect
            .poll(() =>
              title.evaluate((el) => el.scrollWidth <= el.clientWidth),
            )
            .toBe(true);
          const hb = await header.boundingBox();
          const boxes = await Promise.all(
            [title, badge, picker, search, menu].map((c) => c.boundingBox()),
          );
          if (!hb || boxes.some((b) => !b)) throw new Error("no layout box");
          const named = ["title", "badge", "picker", "search", "menu"];
          boxes.forEach((b, i) => {
            if (!b) return;
            expect(
              b.x,
              `${named[i]} left inside the bar`,
            ).toBeGreaterThanOrEqual(hb.x - 1);
            expect(
              b.x + b.width,
              `${named[i]} right inside the bar`,
            ).toBeLessThanOrEqual(hb.x + hb.width + 1);
          });
          for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
              const a = boxes[i];
              const b = boxes[j];
              if (!a || !b) continue;
              const overlapX =
                Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
              const overlapY =
                Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
              expect(
                overlapX > 1 && overlapY > 1,
                `${named[i]} overlaps ${named[j]}`,
              ).toBe(false);
            }
          }
        });
      }
    });
  }

  test("D3 Cost by team at 768px: team names are whole words on one line (RV-D3)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/dashboard/teams");
    await waitForHydration(page);
    const table = page.getByRole("table", { name: "Teams" }).first();
    await expect(table).toBeVisible();
    const rows = await measureWords(table);
    expectWholeWords(rows, 2);
    for (const row of rows) {
      const name = row.cells[0];
      expect.soft(name?.lines, `team "${name?.text}" lines`).toBe(1);
    }
    await expectScrollsInOwnWrapper(table);
  });

  test("D8 LiteLLM route tabs at 375px: fade hint while the row scrolls, all three tabs reachable (RV-D6, T-RV4)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard/manage/litellm/users");
    await waitForHydration(page);
    const list = page.getByRole("tablist", { name: /litellm/i }).first();
    await expect(list).toBeVisible();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const viewportWidth = viewport?.width ?? 0;
    const scrollable = await list.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    if (scrollable) {
      // Contract: an aria-hidden element carrying data-scroll-fade, in the
      // tabs' own container, present while the row can scroll further.
      const hint = page.locator('[data-scroll-fade][aria-hidden="true"]');
      await expect(hint.first()).toBeAttached();
    }
    for (const tab of await list.getByRole("tab").all()) {
      await tab.scrollIntoViewIfNeeded();
      // RV-D6, T-RV4: reachable horizontally. A ratio-1 viewport check is
      // wrong here: each trigger has -mb-px so its underline overlaps the
      // row's bottom border, and the overflow-x scroller clips that 1px
      // vertically (ratio 37/38).
      const box = await tab.boundingBox();
      const bar = await list.boundingBox();
      expect(box).not.toBeNull();
      expect(bar).not.toBeNull();
      if (box && bar) {
        expect(box.x).toBeGreaterThanOrEqual(bar.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
        expect(box.x).toBeGreaterThanOrEqual(-0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth + 0.5);
      }
    }
    await expect(list.getByRole("tab")).toHaveCount(3);
  });

  test("D9 profile display name breaks only between words at 768px (RV-D3)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(`/dashboard/manage/users/${P2B_OID}`);
    await waitForHydration(page);
    const value = page.locator("dd").filter({ hasText: P2B_NAME }).first();
    await expect(value).toBeVisible();
    const [report] = await measureWords(value, "element");
    expect(report?.cells[0]?.brokenTokens).toEqual([]);
  });
});
