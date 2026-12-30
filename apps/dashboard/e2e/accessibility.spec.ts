import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { waitForAnimations } from "./support/animations";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Design System - Accessibility audit (unit P5A), T-P5A2, T-P5A3, T-P5A5,
// T-P5A6, built on the inventory recorded in Design System - Accessibility
// audit (findings F1-F5 and the accepted rows), and the shell's accessible names (T-P5L3; axe 4.14 tags label-content-name-mismatch
// wcag21a). Every scan here uses the WCAG 2.0/2.1/2.2 A and AA tags and fails
// on a violation of ANY impact: no rule is disabled, no region excluded, no
// serious/critical filter (the former floor is replaced, Rule 60.24a: one axe
// pass per page and role). LiteLLM Management views are scanned with data in
// litellm-a11y.spec.ts. Pages and surfaces are tables inside a few tests.

const AUDIT_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const TEAM_ID = "team-payments";
const MISSING_PAGE = "/dashboard/no-such-page";
const CREATED_TEAM_ID = "appteam-00000000-0000-4000-8000-000000000001";

async function violations(page: Page, label: string): Promise<string[]> {
  await waitForAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(AUDIT_TAGS).analyze();
  return results.violations.map(
    (v) =>
      `${label}: ${v.id} (${v.impact ?? "n/a"}) ${v.nodes
        .map((n) => n.target.join(" "))
        .join(" | ")}`,
  );
}

// T-P5A6 / T-P5A7: a page the role may open answers 200 and shows its h1; a
// page the role may not open (or that does not exist) answers 404 (Access
// Control - Navigation and landing by role: a hidden route is 404).
async function visit(
  page: Page,
  path: string,
  status: 200 | 404 = 200,
): Promise<void> {
  const response = await page.goto(path);
  expect(response?.status(), `${path} answers ${status}`).toBe(status);
  await waitForHydration(page).catch(() => undefined);
  if (status === 200) {
    await expect(
      page.getByRole("heading", { level: 1 }).first(),
      `${path} shows its h1`,
    ).toBeVisible();
  }
}

// F5 / T-P5A2: a walk starts only when the page is hydrated and ready: the
// shell hydrated (no catch), the h1 shown and no section still a skeleton, so
// async panels (Users "Not signed in yet") are in the DOM before Tab counts.
async function visitReady(page: Page, path: string): Promise<void> {
  const response = await page.goto(path);
  expect(response?.status(), `${path} loads`).toBeLessThan(400);
  await waitForHydration(page);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
}

// ---------------------------------------------------------------------------
// T-P5A6 -- axe on every page per role (inventory section a).
// ---------------------------------------------------------------------------
const USAGE_PAGES = [
  "/dashboard",
  "/dashboard/me",
  "/dashboard/team-usage",
  "/dashboard/ranking",
  "/dashboard/departments",
  "/dashboard/departments/dept-engineering",
  "/dashboard/teams",
  `/dashboard/teams/${TEAM_ID}`,
  "/dashboard/services",
  "/dashboard/users",
  "/dashboard/account",
];
const MANAGE_PAGES = [
  "/dashboard/manage/users",
  "/dashboard/manage/team",
  "/dashboard/manage/audit",
];
const SETTINGS_PAGES = [
  "/dashboard/settings/accounts",
  "/dashboard/settings/sync",
  "/dashboard/settings/litellm/connection",
  "/dashboard/settings/litellm/gateway",
  "/dashboard/settings/litellm/users",
  "/dashboard/settings/litellm/team-links",
  "/dashboard/settings/litellm/guardrails",
  "/dashboard/settings/access/people",
  "/dashboard/settings/access/visibility",
  "/dashboard/settings/access/roles",
  "/dashboard/settings/access/identities",
  "/dashboard/settings/access/sign-in",
];

const ROLE_PAGES: readonly [string, readonly string[], readonly string[]][] = [
  [
    "internal-admin",
    ["internal-admin"],
    [
      ...USAGE_PAGES,
      ...MANAGE_PAGES,
      `/dashboard/manage/team/${CREATED_TEAM_ID}/edit`,
      ...SETTINGS_PAGES,
      MISSING_PAGE,
    ],
  ],
  [
    "internal-org-admin",
    ["internal-org-admin"],
    [
      "/dashboard",
      "/dashboard/me",
      "/dashboard/account",
      ...MANAGE_PAGES.slice(0, 2),
      "/dashboard/settings/litellm/connection",
      "/dashboard/settings/litellm/team-links",
    ],
  ],
  ["internal-auditor", ["internal-auditor"], [...USAGE_PAGES, ...MANAGE_PAGES]],
  [
    "member (internal-viewer)",
    ["internal-viewer"],
    // Rule 40.10 / Design System - Navigation (Sidebar): Management -> Team
    // shows only for a global reader or a Lead (lib/manage-access.ts); the
    // seeded member is neither, so the route is 404 (see HIDDEN_PAGES).
    ["/dashboard/me", "/dashboard/account", "/dashboard/manage/team"],
  ],
];

// Rule 40.10: an item the caller may not see is absent and its route is 404.
const HIDDEN_PAGES: Readonly<Record<string, readonly string[]>> = {
  "member (internal-viewer)": ["/dashboard/manage/team"],
};

test.describe("T-P5A6: axe, WCAG 2.0/2.1/2.2 A and AA, any impact, every page per role", () => {
  for (const [name, roles, pages] of ROLE_PAGES) {
    test(`${name}: every page has no violation (LiteLLM Management views: litellm-a11y.spec.ts)`, async ({
      page,
      context,
    }) => {
      test.setTimeout(240_000);
      await signInAsTestUser(context, { roles: [...roles] });
      const found: string[] = [];
      for (const path of pages) {
        const hidden = (HIDDEN_PAGES[name] ?? []).includes(path);
        await visit(page, path, hidden || path === MISSING_PAGE ? 404 : 200);
        if (!hidden) found.push(...(await violations(page, path)));
      }
      expect(found).toEqual([]);
    });
  }

  // W1 / T-P5A6: the matrix proves 404 for what a role may not open, not only
  // the 200s (Access Control - Enforcement: an unauthorised page is hidden).
  test("a member (internal-viewer) gets 404 for Management users and Settings", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-viewer"] });
    for (const path of [
      "/dashboard/manage/users",
      "/dashboard/settings/accounts",
    ]) {
      await visit(page, path, 404);
    }
  });

  test("signed out: sign-in and no-access have no violation", async ({
    page,
  }) => {
    const found: string[] = [];
    for (const path of ["/sign-in", "/no-access"]) {
      await page.goto(path);
      await expect(page.locator("main, h1").first()).toBeVisible();
      found.push(...(await violations(page, path)));
    }
    expect(found).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T-P5A6 + T-P5A2 -- every overlay: open by keyboard, focus moves inside, axe
// on the open state, Escape closes it and focus returns to the opener
// (inventory section b). Dialogs that already have their own walk
// (litellm-a11y.spec.ts Team dialogs, settings-access.spec.ts Create password
// user, FieldHelp T-UP3) keep it there.
// ---------------------------------------------------------------------------
type Surface = {
  name: string;
  roles: string[];
  path: string;
  width?: number;
  // Pins the browser clock before the visit, so a scan that depends on
  // "today" (the calendar's today cell) does not depend on the run date.
  now?: string;
  opener: (page: Page) => Locator;
  popup: (page: Page) => Locator;
};

// T-P5A2 / T-P5A7, WCAG 2.4.3: the last three rows are mounted by state, with
// no DialogTrigger; focus must still return to the control that opened them
// (Design System - Accessibility audit, F4 and the shared content).
const SURFACES: readonly Surface[] = [
  {
    name: "user menu",
    roles: ["internal-auditor"],
    path: "/dashboard",
    opener: (p) => p.getByRole("button", { name: /open user menu/ }),
    popup: (p) => p.getByRole("menu"),
  },
  {
    name: "notifications popover",
    roles: ["internal-auditor"],
    path: "/dashboard",
    opener: (p) => p.getByRole("button", { name: /^Notifications/ }),
    popup: (p) => p.getByRole("dialog"),
  },
  {
    name: "command menu",
    roles: ["internal-auditor"],
    path: "/dashboard",
    opener: (p) => p.getByRole("button", { name: /^Search/ }),
    popup: (p) => p.getByRole("dialog"),
  },
  // Design System - Accessibility audit, T-P5A2 (CI red 2026-12-30): the
  // two-month calendar repeats the range end, also today, as an outside day
  // in the next month's first week; that cell is selected and must keep AA
  // contrast. The clock and the range are pinned so every run scans it.
  {
    name: "custom date range popover",
    roles: ["internal-auditor"],
    path: "/dashboard?dateFrom=2026-12-03&dateTo=2026-12-30",
    now: "2026-12-30T10:00:00Z",
    opener: (p) => p.getByRole("button", { name: /custom date range/i }),
    popup: (p) => p.getByRole("dialog"),
  },
  {
    name: "column toggle menu",
    roles: ["internal-auditor"],
    path: "/dashboard/users",
    opener: (p) => p.getByRole("button", { name: "Columns" }),
    popup: (p) => p.getByRole("menu"),
  },
  {
    name: "mobile sidebar sheet",
    roles: ["internal-viewer"],
    path: "/dashboard/me",
    width: 375,
    opener: (p) => p.getByRole("button", { name: "Toggle Sidebar" }),
    popup: (p) => p.getByRole("dialog", { name: "Sidebar" }),
  },
  {
    name: "Add account dialog",
    roles: ["internal-admin"],
    path: "/dashboard/settings/accounts",
    opener: (p) => p.getByRole("button", { name: "Add account" }),
    popup: (p) => p.getByRole("dialog"),
  },
  {
    name: "New team dialog",
    roles: ["internal-admin"],
    path: "/dashboard/manage/team",
    opener: (p) => p.getByRole("button", { name: "New team" }),
    popup: (p) => p.getByRole("dialog"),
  },
  {
    name: "Edit account sheet (opened by state)",
    roles: ["internal-admin"],
    path: "/dashboard/settings/accounts",
    opener: (p) => p.getByRole("button", { name: /^Edit / }).first(),
    popup: (p) => p.getByRole("dialog", { name: "Edit account" }),
  },
  {
    name: "Deactivate account dialog (opened by state)",
    roles: ["internal-admin"],
    path: "/dashboard/settings/accounts",
    opener: (p) => p.getByRole("button", { name: /^Deactivate / }).first(),
    popup: (p) => p.getByRole("dialog", { name: "Deactivate account" }),
  },
  {
    name: "Grant role dialog, Settings - Access (opened by state)",
    roles: ["internal-admin"],
    path: "/dashboard/settings/access/roles",
    opener: (p) => p.getByRole("button", { name: "Grant role" }),
    popup: (p) => p.getByRole("dialog", { name: "Grant role" }),
  },
];

test.describe("T-P5A2 / T-P5A6: overlays open by keyboard, axe-clean, focus returns on Escape", () => {
  for (const surface of SURFACES) {
    test(surface.name, async ({ page, context }) => {
      await signInAsTestUser(context, { roles: surface.roles });
      await page.setViewportSize({ width: surface.width ?? 1280, height: 900 });
      if (surface.now) await page.clock.setFixedTime(new Date(surface.now));
      await visit(page, surface.path);

      const opener = surface.opener(page);
      await opener.focus();
      await expect(opener).toBeFocused();
      await page.keyboard.press("Enter");

      const popup = surface.popup(page);
      await expect(popup).toBeVisible();
      await expect
        .poll(() => popup.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);

      expect(await violations(page, `${surface.name} (open)`)).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(popup).toBeHidden();
      await expect(opener).toBeFocused();
    });
  }
});

// T-P5A2 / Accessibility audit F1: the shared DropdownMenu is non-modal, so
// the page behind an open menu still scrolls.
test("T-P5A2 (F1): the page still scrolls while the user menu is open", async ({
  page,
  context,
}) => {
  await signInAsTestUser(context, { roles: ["internal-auditor"] });
  await page.setViewportSize({ width: 1280, height: 500 });
  await visit(page, "/dashboard");
  await page.getByRole("button", { name: /open user menu/ }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  const lock = await page.evaluate(
    () =>
      getComputedStyle(document.body).overflow === "hidden" ||
      document.body.hasAttribute("data-scroll-locked"),
  );
  expect(lock, "the open menu does not lock page scroll").toBe(false);
});

// T-P5A4: forced-colors mode keeps a visible focus outline (2px or more).
test("T-P5A4: a focused control keeps a 2px outline in forced-colors mode", async ({
  page,
  context,
}) => {
  await signInAsTestUser(context, { roles: ["internal-auditor"] });
  await page.emulateMedia({ forcedColors: "active" });
  await visit(page, "/dashboard");
  await page.getByRole("button", { name: /open user menu/ }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as Element);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(outline.style).not.toBe("none");
  expect(outline.width).toBeGreaterThanOrEqual(2);
});

// ---------------------------------------------------------------------------
// T-P5A2 -- on a page, Tab reaches every tabbable element, in DOM order (no
// positive tabindex), and focus is never trapped: it wraps back to the start.
// ---------------------------------------------------------------------------
const KEYBOARD_PAGES: readonly [string, string[], string][] = [
  ["Overview", ["internal-auditor"], "/dashboard"],
  ["My usage", ["internal-viewer"], "/dashboard/me"],
  ["Cost by user", ["internal-auditor"], "/dashboard/users"],
  ["Team management", ["internal-admin"], "/dashboard/manage/team"],
  ["Users", ["internal-admin"], "/dashboard/manage/users"],
  ["Settings accounts", ["internal-admin"], "/dashboard/settings/accounts"],
];

test.describe("T-P5A2: Tab reaches every interactive element and nothing traps focus", () => {
  for (const [name, roles, path] of KEYBOARD_PAGES) {
    test(name, async ({ page, context }) => {
      await signInAsTestUser(context, { roles });
      await page.setViewportSize({ width: 1280, height: 900 });
      await visitReady(page, path);
      await waitForAnimations(page);

      const tabbable = await page.evaluate(() => {
        const selector =
          'a[href], button, input:not([type="hidden"]):not([type="radio"]), select, textarea, summary, [tabindex], [contenteditable="true"]';
        const visible = (el: Element) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== "hidden" &&
            style.display !== "none" &&
            !el.closest("[inert], [aria-hidden='true']")
          );
        };
        const all = [...document.querySelectorAll<HTMLElement>(selector)];
        const reachable = all.filter(
          (el) =>
            visible(el) &&
            el.tabIndex >= 0 &&
            !(el as HTMLButtonElement).disabled,
        );
        const w = window as unknown as { __p5aVisited: Set<Element> };
        w.__p5aVisited = new Set();
        document.addEventListener("focusin", (event) => {
          if (event.target instanceof Element) w.__p5aVisited.add(event.target);
        });
        (window as unknown as { __p5aTabbable: HTMLElement[] }).__p5aTabbable =
          reachable;
        return {
          count: reachable.length,
          positive: all.filter((el) => el.tabIndex > 0).length,
        };
      });
      expect(tabbable.count).toBeGreaterThan(3);
      // A positive tabindex breaks the DOM-order (sensible) tab order.
      expect(tabbable.positive).toBe(0);

      // Start from the document, then Tab one full lap plus a margin.
      await page.evaluate(() =>
        (document.activeElement as HTMLElement)?.blur(),
      );
      let wrapped = false;
      for (let i = 0; i < tabbable.count + 6; i += 1) {
        await page.keyboard.press("Tab");
        const atStart = await page.evaluate(() => {
          const w = window as unknown as {
            __p5aVisited: Set<Element>;
            __p5aTabbable: HTMLElement[];
          };
          return (
            w.__p5aVisited.size > 1 &&
            document.activeElement === w.__p5aTabbable[0]
          );
        });
        const onBody = await page.evaluate(
          () => document.activeElement === document.body,
        );
        if (atStart || onBody) {
          wrapped = true;
          break;
        }
      }

      const missed = await page.evaluate(() => {
        const w = window as unknown as {
          __p5aVisited: Set<Element>;
          __p5aTabbable: HTMLElement[];
        };
        return w.__p5aTabbable
          .filter((el) => !w.__p5aVisited.has(el))
          .map(
            (el) =>
              `${el.tagName.toLowerCase()} ${
                el.getAttribute("aria-label") ??
                (el.textContent ?? "").trim().slice(0, 40)
              }`,
          );
      });
      expect(missed).toEqual([]);
      expect(wrapped, "focus leaves the page back to the start").toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------
// T-P5A3 -- accessible names: icon-only buttons and links, charts, timers and
// status indicators (the axe run above covers the rest).
// ---------------------------------------------------------------------------
const NAME_PAGES: readonly string[] = [
  "/dashboard",
  "/dashboard/me",
  "/dashboard/teams",
  "/dashboard/users",
  "/dashboard/manage/team",
  "/dashboard/manage/users",
  "/dashboard/settings/accounts",
];

test.describe("T-P5A3: accessible names", () => {
  test("every icon-only control, chart and status indicator has a name", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    const unnamed: string[] = [];
    for (const path of NAME_PAGES) {
      await visit(page, path);
      await waitForAnimations(page);
      const found = await page.evaluate(() => {
        const named = (el: Element) =>
          Boolean(
            el.getAttribute("aria-label")?.trim() ||
            el.getAttribute("aria-labelledby") ||
            el.getAttribute("title")?.trim() ||
            (el.textContent ?? "").trim() ||
            el.querySelector("img[alt]:not([alt=''])"),
          );
        const out: string[] = [];
        for (const el of document.querySelectorAll(
          'button, [role="button"], a[href], [role="img"], [role="timer"], [role="progressbar"], [role="meter"]',
        )) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (!named(el)) {
            out.push(
              `${el.tagName.toLowerCase()}[${el.getAttribute("role") ?? ""}] ${el.className.toString().slice(0, 60)}`,
            );
          }
        }
        // A drawn chart must sit inside a named image (role=img + label) or a
        // figure with a caption.
        for (const svg of document.querySelectorAll("svg.recharts-surface")) {
          const host = svg.closest('[role="img"], figure');
          const label =
            host?.getAttribute("aria-label")?.trim() ||
            host?.querySelector("figcaption")?.textContent?.trim();
          if (!label) out.push("chart without a named role=img or figure");
        }
        return out;
      });
      unnamed.push(...found.map((item) => `${path}: ${item}`));
    }
    expect(unnamed).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T-P5A5 -- live regions: a dynamic update is announced by exactly one live
// region, and SyncCountdown is a silent timer.
// ---------------------------------------------------------------------------
test.describe("T-P5A5: live regions", () => {
  test("a refresh click changes the text of exactly one live region", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await visit(page, "/dashboard");
    const button = page.getByRole("button", { name: "Refresh data" });
    await expect(button).toBeVisible();
    // T-P5A5 (Design System - Accessibility audit): settle the sync badge
    // before the baseline, or its loading -> settled change reads as a second
    // changed region.
    await expect(
      page.getByRole("status", { name: /^Sync status:/ }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("status", { name: "Sync status: loading" }),
    ).toHaveCount(0);

    type LiveLog = Map<
      Element,
      { identity: string; refresh: boolean; texts: string[] }
    >;
    await page.evaluate(() => {
      const live =
        '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
      const text = (el: Element) => (el.textContent ?? "").trim();
      // RefreshButton renders its sr-only role=status span right after the
      // button inside one fragment (Design System - Caching Strategy, Refresh).
      const refreshButton = document.querySelector(
        'button[aria-label="Refresh data"]',
      );
      const isRefresh = (el: Element) =>
        el.getAttribute("role") === "status" &&
        refreshButton?.nextElementSibling === el;
      const identify = (el: Element) =>
        `${el.tagName.toLowerCase()} role=${el.getAttribute("role") ?? ""} aria-live=${el.getAttribute("aria-live") ?? ""} aria-label=${el.getAttribute("aria-label") ?? ""} ${el.outerHTML.slice(0, 80)}`;
      const log: LiveLog = new Map();
      for (const el of document.querySelectorAll(live)) {
        log.set(el, {
          identity: identify(el),
          refresh: isRefresh(el),
          texts: [text(el)],
        });
      }
      (window as unknown as { __p5aLive: LiveLog }).__p5aLive = log;
      new MutationObserver((records) => {
        for (const record of records) {
          const node =
            record.target instanceof Element
              ? record.target
              : record.target.parentElement;
          const region = node?.closest(live);
          if (!region) continue;
          const entry = log.get(region) ?? {
            identity: identify(region),
            refresh: isRefresh(region),
            texts: [],
          };
          log.set(region, entry);
          const now = text(region);
          if (entry.texts[entry.texts.length - 1] !== now) {
            entry.texts.push(now);
          }
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        // SyncStatusBadge re-renders its aria-label; a changed attribute
        // with the same text must not count as an announcement.
        attributes: true,
      });
    });

    const changedRegions = () =>
      page.evaluate(() =>
        [
          ...(
            window as unknown as {
              __p5aLive: Map<
                Element,
                { identity: string; refresh: boolean; texts: string[] }
              >;
            }
          ).__p5aLive.values(),
        ].filter((entry) => entry.texts.length > 1),
      );

    await button.click();
    await expect.poll(changedRegions).not.toHaveLength(0);
    await expect(
      page.getByRole("button", { name: "Refresh data" }),
    ).not.toHaveAttribute("aria-busy", "true");

    // The announced text, not DOM churn, is what a screen reader reads: the
    // one changed region is RefreshButton's role=status announcer, and it
    // announces "Refreshing…" then "Updated" (Design System - Caching
    // Strategy, Refresh; Accessibility audit, T-P5A5).
    const changed = await changedRegions();
    expect(changed).toHaveLength(1);
    expect(changed[0]?.refresh, changed[0]?.identity).toBe(true);
    const texts = changed[0]?.texts ?? [];
    expect(texts[0]).toBe("");
    expect(texts[texts.length - 1]).toBe("Updated");
    expect(texts.every((t) => ["", "Refreshing…", "Updated"].includes(t))).toBe(
      true,
    );
  });

  test("SyncCountdown is a timer that is not a live region and sits in none", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-auditor"] });
    await page.setViewportSize({ width: 1280, height: 900 });
    await visit(page, "/dashboard");
    const timer = page.getByRole("timer");
    await expect(timer).toBeVisible();
    await expect(timer).toHaveAccessibleName(/^Next sync/);

    const state = await timer.evaluate((el) => ({
      live: el.getAttribute("aria-live"),
      role: el.getAttribute("role"),
      inLiveRegion: Boolean(
        el.parentElement?.closest(
          '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
        ),
      ),
      holdsLiveRegion: Boolean(
        el.querySelector(
          '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]',
        ),
      ),
    }));
    expect(state.role).toBe("timer");
    expect([null, "off"]).toContain(state.live);
    expect(state.inLiveRegion).toBe(false);
    expect(state.holdsLiveRegion).toBe(false);
  });
});

// Slice B1 surfaces at the four project breakpoints (implementation-phases
// Phase 5 Slice B tests: "axe clean and no horizontal scroll at 375 / 768 /
// 1024 / 1440"; Design System - Navigation (Sidebar), Layout). the role matrix above
// covers the pages at the default viewport; these cover what
// they cannot: the shell as a non-global caller (a viewer with no team, the
// "user" role: Usage (My usage only), Management and Administration) on My usage, the
// open mobile sheet, the Account page, and the sign-in page at every width.
const B1_WIDTHS = [375, 768, 1024, 1440] as const;

async function expectNoBlockingViolations(
  page: import("@playwright/test").Page,
) {
  await waitForAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(AUDIT_TAGS).analyze();
  expect(
    results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

test.describe("accessibility (axe) - slice B1 surfaces", () => {
  for (const width of B1_WIDTHS) {
    test(`My usage shell for a user is clean at ${width}px`, async ({
      context,
      page,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-viewer"] });
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard/me");
      await waitForHydration(page);
      await expect(
        page.getByRole("heading", { level: 1, name: "My usage" }),
      ).toBeVisible();

      await expectNoBlockingViolations(page);
    });

    // BL2 (round-1 review): the admin's Overview.
    test(`Overview shell for an admin is clean at ${width}px`, async ({
      context,
      page,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-admin"] });
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard");
      await waitForHydration(page);
      await expect(
        page.getByRole("heading", { level: 1, name: "Cost overview" }),
      ).toBeVisible();

      await expectNoBlockingViolations(page);
    });

    // BL2: the admin's sidebar. The sheet exists only below the 768px mobile
    // breakpoint (hooks/use-mobile.ts); at 768+ the expanded rail is the
    // equivalent surface.
    test(`admin sidebar (${width < 768 ? "open sheet" : "expanded rail"}) is clean at ${width}px`, async ({
      context,
      page,
    }) => {
      await signInAsTestUser(context, { roles: ["internal-admin"] });
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard");
      await waitForHydration(page);
      if (width < 768) {
        await page.getByRole("button", { name: "Toggle Sidebar" }).click();
        await expect(
          page.getByRole("dialog", { name: "Sidebar" }),
        ).toBeVisible();
      }
      const nav = page.getByRole("navigation", { name: "Primary" });
      for (const label of ["Usage", "Management", "Administration"]) {
        await expect(nav.getByText(label, { exact: true })).toBeVisible();
      }

      await expectNoBlockingViolations(page);
    });

    test(`Account page is clean at ${width}px`, async ({ context, page }) => {
      await signInAsTestUser(context, { roles: ["internal-viewer"] });
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard/account");
      await waitForHydration(page);
      await expect(
        page.getByRole("heading", { name: "Account" }),
      ).toBeVisible();

      await expectNoBlockingViolations(page);
    });

    test(`sign-in page is clean at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/sign-in");
      await expect(
        page.getByRole("heading", { level: 1, name: "LLM Usage Lens" }),
      ).toBeVisible();

      await expectNoBlockingViolations(page);
    });
  }

  test("the open mobile sidebar sheet is clean for a user at 375px", async ({
    context,
    page,
  }) => {
    await signInAsTestUser(context, { roles: ["internal-viewer"] });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard/me");
    await waitForHydration(page);
    await page.getByRole("button", { name: "Toggle Sidebar" }).click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await expect(sheet).toBeVisible();
    const nav = sheet.getByRole("navigation", { name: "Primary" });
    // B1-14: the Usage group is present and holds only My usage.
    await expect(nav.getByText("Usage", { exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "My usage" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Overview" })).toHaveCount(0);
    // B2-2: a user has no Management or Administration item, so neither group
    // is rendered.
    await expect(nav.getByText("Management", { exact: true })).toHaveCount(0);
    await expect(nav.getByText("Administration", { exact: true })).toHaveCount(
      0,
    );

    await expectNoBlockingViolations(page);
  });
});

// Slice B2 surfaces at the four project breakpoints (implementation-phases
// Phase 5 Slice B tests: "axe clean and no horizontal scroll at 375 / 768 /
// 1024 / 1440"; Design System - Management pages). the role matrix above reaches each
// Management page once, as the default auditor, at the default viewport; this
// adds every width as an admin (write controls rendered) for the pages whose
// layout is new, and the Settings page frame.
const B2_PAGES: readonly [string, string][] = [
  ["/dashboard/manage/team", "Team management"],
  // Unit TM1: the team page opened from the list (team-payments is seeded;
  // an unknown id is 404).
  ["/dashboard/manage/team/team-payments", "Team management"],
  ["/dashboard/manage/litellm/organisation", "LiteLLM"],
  ["/dashboard/manage/users", "Users"],
  ["/dashboard/manage/audit", "Audit log"],
  ["/dashboard/me", "My usage"],
  ["/dashboard/settings/accounts", "Settings"],
];

test.describe("accessibility (axe) - slice B2 surfaces", () => {
  for (const [path, heading] of B2_PAGES) {
    for (const width of B1_WIDTHS) {
      test(`${path} is axe-clean with no horizontal scroll at ${width}px`, async ({
        context,
        page,
      }) => {
        await signInAsTestUser(context, { roles: ["internal-admin"] });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await waitForHydration(page);
        await expect(
          page.getByRole("heading", { level: 1, name: heading }),
        ).toBeVisible();

        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          overflow.scrollWidth,
          `${path} overflows horizontally at ${width}px`,
        ).toBeLessThanOrEqual(overflow.clientWidth);

        await expectNoBlockingViolations(page);
      });
    }
  }
});
