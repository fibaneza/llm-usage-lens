import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "@playwright/test";

import { E2E_BASE_URL } from "./support/constants";
import { deleteStoredIdentity, seedStoredIdentity } from "./support/identity";
import { waitForAnimations } from "./support/animations";
import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sweep tool, not a gate. Source: docs/specs/2026-05-15-design-system.md -
// "Layout defects on small and medium screens (unit RV1, 2026-12-03)":
// RV-D1 (the sweep: internal-admin, widths 375/768/1024, measurements and one
// full-page screenshot per page and width, dialogs and sheets opened), RV-D2
// (the defect classes, each a box measurement), RV-D4 (skipped unless
// E2E_SWEEP=1), RV-D5 (run locally, alone, inside the e2e lock, headless).
// Page list: temp/run-rv1/inventory.md. It asserts no pixels and never fails
// on a finding; it fails only when a page does not load.
//
//   E2E_SWEEP=1 [E2E_SWEEP_STAGE=A|B] pnpm --filter @llm-usage-lens/dashboard \
//     exec playwright test e2e/responsive-sweep.spec.ts --project chromium
const SWEEP = process.env.E2E_SWEEP === "1";
const STAGE = process.env.E2E_SWEEP_STAGE === "B" ? "B" : "A";
const RUN_DIR =
  process.env.RV1_RUN_DIR ??
  fileURLToPath(new URL("../../../temp/run-rv1", import.meta.url));
const SHOTS = join(RUN_DIR, "shots");
const MEASUREMENTS = join(RUN_DIR, "measurements.json");

const WIDTHS = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
] as const;
// The user's member-list case is also read at desktop widths (RV-D7).
const MEMBER_WIDTHS = [...WIDTHS, { width: 1440, height: 900 }] as const;

const PROBE_TEAM = "team-payments";
const UNLINKED_TEAM = "appteam-00000000-0000-4000-8000-000000000001";
const PERSON_OID = "e2e-rv1-person";
const LL_TEAM = "ll-111";
const LL_USER = "u-ada";

type PageDef = { route: string; anon?: boolean; sidebarSheet?: boolean };

const STAGE_A: PageDef[] = [
  { route: "/dashboard/teams", sidebarSheet: true },
  { route: `/dashboard/teams/${PROBE_TEAM}` },
  { route: "/dashboard/users" },
  { route: "/dashboard/team-usage" },
  { route: `/dashboard/team-usage?team=${PROBE_TEAM}` },
  { route: "/dashboard/manage/team" },
  { route: `/dashboard/manage/team/${PROBE_TEAM}` },
  { route: `/dashboard/manage/team/${PROBE_TEAM}?view=budgets` },
  { route: `/dashboard/manage/team/${PROBE_TEAM}?view=keys` },
  { route: `/dashboard/manage/team/${UNLINKED_TEAM}` },
  { route: `/dashboard/manage/team/${PROBE_TEAM}/edit` },
  { route: `/dashboard/manage/team/${UNLINKED_TEAM}/edit` },
  { route: "/dashboard/manage/users" },
  { route: `/dashboard/manage/users/${PERSON_OID}` },
  { route: "/dashboard/manage/litellm" },
  { route: "/dashboard/manage/litellm/organisation" },
  { route: "/dashboard/manage/litellm/teams" },
  { route: "/dashboard/manage/litellm/users" },
  { route: `/dashboard/manage/litellm/teams/${LL_TEAM}` },
  { route: `/dashboard/manage/litellm/users/${LL_USER}` },
];

const STAGE_B: PageDef[] = [
  { route: "/dashboard" },
  { route: "/dashboard/me" },
  { route: "/dashboard/ranking" },
  { route: "/dashboard/departments" },
  { route: "/dashboard/departments/dept-engineering" },
  { route: "/dashboard/services" },
  { route: "/dashboard/manage/audit" },
  { route: "/dashboard/account" },
  { route: "/dashboard/home" },
  { route: "/dashboard/litellm" },
  { route: "/dashboard/settings" },
  { route: "/dashboard/settings/accounts" },
  { route: "/dashboard/settings/sync" },
  { route: "/dashboard/settings/audit" },
  { route: "/dashboard/settings/litellm/connection" },
  { route: "/dashboard/settings/litellm/guardrails" },
  { route: "/dashboard/settings/litellm/gateway" },
  { route: "/dashboard/settings/litellm/team-links" },
  { route: "/dashboard/settings/litellm/users" },
  { route: "/dashboard/settings/access/people" },
  { route: "/dashboard/settings/access/visibility" },
  { route: "/dashboard/settings/access/roles" },
  { route: "/dashboard/settings/access/identities" },
  { route: "/dashboard/settings/access/sign-in" },
  { route: "/sign-in", anon: true },
  { route: "/account/setup" },
  { route: "/no-access" },
];

// ---------------------------------------------------------------------------
// LiteLLM fixtures (Rule 60.24: no real LiteLLM; the shapes follow
// packages/shared/src/schemas/litellm-views.ts and the other specs' mocks).
// ---------------------------------------------------------------------------
const ALL_OPS = [
  "addTeamMember",
  "removeTeamMember",
  "resetMemberSpend",
  "resetUserSpend",
  "resetMemberBudget",
  "disableMember",
  "enableMember",
  "setMemberBudget",
  "setMemberLimits",
  "getUserDailySpend",
  "generateMemberKey",
  "setTeamBudget",
  "setTeamModels",
];
const LONG_NAME =
  "Bartholomew Maximilian Featherstonehaugh-Cholmondeley the Third";
const LONG_EMAIL =
  "bartholomew.maximilian.featherstonehaugh-cholmondeley.the-third@very-long-subdomain.engineering.example.test";
const DAYS = Array.from(
  { length: 30 },
  (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`,
);
const dailyRow = (date: string, i: number) => ({
  date,
  spend: 2 + (i % 5),
  requests: 20 * (1 + (i % 5)),
  tokens: 2000 * (1 + (i % 5)),
});

// The user's case (RV-D2 class 7): a long name, a long address, no sign-in,
// every row action; plus a LiteLLM-only member and one who can be placed.
const MEMBERS = [
  {
    userId: "u-long",
    oid: "oid-long",
    name: LONG_NAME,
    email: LONG_EMAIL,
    spend: 148.2,
    maxBudget: 150,
    rpmLimit: null,
    tpmLimit: null,
    role: "lead",
    joinedAt: "2026-11-03T10:00:00Z",
    signedIn: false,
  },
  {
    userId: "u-ada",
    oid: "oid-ada",
    name: "Ada Lovelace",
    email: "ada@example.test",
    spend: 77.1,
    maxBudget: 150,
    rpmLimit: 60,
    tpmLimit: 100000,
    role: "member",
    joinedAt: "2026-10-01T00:00:00Z",
    signedIn: true,
  },
  {
    userId: "u-ext",
    email: "external.contractor@partner.example.test",
    spend: 12,
    maxBudget: null,
    rpmLimit: null,
    tpmLimit: null,
  },
  {
    userId: "u-place",
    email: "placeable.person@example.test",
    spend: 3,
    maxBudget: 20,
    rpmLimit: null,
    tpmLimit: null,
    identityOid: "oid-place",
    identityName: "Placeable Person",
    identityEmail: "placeable.person@example.test",
  },
];

const ORG = {
  configured: true,
  totals: {
    spend: 4200,
    requests: 52000,
    tokens: 5_200_000,
    successfulRequests: 51990,
    failedRequests: 10,
  },
  daily: DAYS.map(dailyRow),
  dailyByTeam: [1, 2, 3].map((n) => ({
    litellmTeamId: `ll-${n}`,
    alias: `Team ${n}`,
    daily: DAYS.map(dailyRow),
  })),
  dailyByModel: [1, 2, 3].map((n) => ({
    name: n === 3 ? `provider/${"long-model-name-".repeat(5)}v1` : `model-${n}`,
    daily: DAYS.map(dailyRow),
  })),
  otherModels: { count: 0, daily: [] },
  dailyUnattributed: [],
  enabledOperations: ["resetMemberSpend"],
  litellmTeams: [
    {
      litellmTeamId: LL_TEAM,
      alias: "Payments LLM",
      spend: 1500,
      requests: 12000,
      tokens: 1_200_000,
      maxBudget: 2000,
      memberCount: 4,
      linkedAppTeam: { teamId: PROBE_TEAM, name: "Payments" },
    },
    {
      litellmTeamId: "ll-2",
      alias: "Shared platform with a rather long alias for the table",
      spend: 400,
      requests: 3000,
      tokens: 300_000,
      maxBudget: null,
      memberCount: 2,
      linkedAppTeam: null,
    },
  ],
  appTeams: [],
};

const LL_USERS = {
  page: 1,
  pageSize: 25,
  hasMore: false,
  enabledOperations: ["resetMemberSpend", "resetUserSpend"],
  mayLink: true,
  callerLitellmUserId: null,
  users: [
    {
      key: "oid-ada",
      linkState: "linked",
      appUser: {
        oid: "oid-ada",
        displayName: "Ada Lovelace",
        email: "ada@example.test",
        version: 1,
      },
      litellmUser: {
        userId: LL_USER,
        email: "ada@example.test",
        spend: 77.1,
        maxBudget: 150,
        teams: [{ teamId: LL_TEAM, teamName: "Payments LLM" }],
      },
    },
  ],
};

async function mockLiteLLM(page: Page): Promise<void> {
  const ok = (data: unknown) => ({ json: { data } });
  await page.context().route(/\/api\/litellm\//, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const get = route.request().method() === "GET";
    if (!get) return route.fallback();
    if (path.startsWith("/api/litellm/combined/")) {
      return route.fulfill(
        ok({
          visibility: "hidden",
          configured: true,
          gatewayConfigured: false,
        }),
      );
    }
    switch (path) {
      case "/api/litellm/org":
        return route.fulfill(ok(ORG));
      case "/api/litellm/users":
        return route.fulfill(ok(LL_USERS));
      case `/api/litellm/users/${LL_USER}`:
        return route.fulfill(
          ok({
            userId: LL_USER,
            email: "ada@example.test",
            spend: 77.1,
            maxBudget: 150,
            daily: DAYS.map(dailyRow),
            enabledOperations: ["resetMemberSpend", "resetUserSpend"],
            teams: [
              {
                litellmTeamId: LL_TEAM,
                alias: "Payments LLM",
                appTeam: { teamId: PROBE_TEAM, name: "Payments" },
              },
            ],
            appUser: {
              oid: "oid-ada",
              name: "Ada Lovelace",
              email: "ada@example.test",
              appTeam: { teamId: PROBE_TEAM, name: "Payments" },
            },
          }),
        );
      case "/api/litellm/me":
        return route.fulfill(
          ok({
            linked: false,
            enabledOperations: ALL_OPS,
            teams: [
              {
                teamId: PROBE_TEAM,
                teamName: "Payments",
                linked: true,
                configurable: true,
              },
            ],
          }),
        );
      case `/api/litellm/teams/${PROBE_TEAM}`:
        return route.fulfill(
          ok({
            connected: true,
            spendSource: "litellm-team",
            team: {
              alias: "Payments",
              spend: 321.75,
              maxBudget: 500,
              softBudget: null,
              budgetDuration: "30d",
              models: ["claude-sonnet"],
              rpmLimit: null,
              tpmLimit: null,
            },
            daily: [
              { date: "2026-11-14", spend: 200.25 },
              { date: "2026-11-15", spend: 121.5 },
            ],
            enabledOperations: ALL_OPS,
          }),
        );
      case `/api/litellm/teams/${PROBE_TEAM}/members`:
        return route.fulfill(
          ok({
            connected: true,
            litellmTeamId: LL_TEAM,
            items: MEMBERS,
            candidates: [
              { oid: "oid-cy", name: "Cy Poe", email: "cy@example.test" },
            ],
          }),
        );
      case `/api/litellm/teams/${PROBE_TEAM}/keys`:
        return route.fulfill(ok({ connected: true, items: [] }));
      case "/api/litellm/models":
        return route.fulfill(ok({ items: ["claude-sonnet", "claude-haiku"] }));
      case "/api/litellm/toggles":
        return route.fulfill(
          ok({ version: 0, edition: "oss", ssoEnabled: false, operations: {} }),
        );
      case `/api/litellm/proxy-teams/${LL_TEAM}`:
        return route.fulfill(
          ok({
            litellmTeamId: LL_TEAM,
            alias: "Payments LLM",
            spend: 321.75,
            maxBudget: 500,
            budgetResetAt: "2026-12-01T00:00:00Z",
            memberCount: 2,
            models: ["claude-sonnet", "claude-haiku"],
            enabledOperations: [
              "getTeam",
              "resetMemberSpend",
              "resetMemberBudget",
            ],
            linkedAppTeam: {
              teamId: PROBE_TEAM,
              name: "Payments",
              leads: [{ name: "Grace Hopper" }],
            },
          }),
        );
      case `/api/litellm/proxy-teams/${LL_TEAM}/daily`:
        return route.fulfill(
          ok({
            litellmTeamId: LL_TEAM,
            daily: DAYS.map(dailyRow),
            enabledOperations: ["getTeamDailySpend"],
          }),
        );
      case `/api/litellm/proxy-teams/${LL_TEAM}/members`:
        return route.fulfill(
          ok({
            litellmTeamId: LL_TEAM,
            enabledOperations: ["resetMemberSpend", "resetMemberBudget"],
            items: [
              {
                userId: "ll-ada",
                email: "ada@example.test",
                spend: 6,
                maxBudget: 10,
                person: { oid: "oid-ada", name: "Ada Lovelace" },
              },
              {
                userId: "ll-zed",
                email: "zed@example.test",
                spend: 2,
                maxBudget: null,
                person: null,
              },
            ],
          }),
        );
      default:
        return route.fallback();
    }
  });
}

// ---------------------------------------------------------------------------
// The in-page measurements (RV-D2 classes 1-5 and 7). Self-contained: it is
// serialised into the browser. Class 6 (what the user names) is the member
// list of the first test; it is read through class 7.
// ---------------------------------------------------------------------------
type MeasureArg = { rootSelector: string | null; verbose: boolean };

function measureInPage({ rootSelector, verbose }: MeasureArg) {
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const scope: Element =
    (rootSelector
      ? Array.from(document.querySelectorAll(rootSelector)).pop()
      : null) ?? document.body;
  const round = (n: number) => Math.round(n * 10) / 10;

  const sel = (el: Element): string => {
    const id = el.id ? `#${el.id}` : "";
    const slot = el.getAttribute("data-slot");
    const cls =
      typeof el.className === "string" && el.className.trim() !== ""
        ? el.className
            .trim()
            .split(/\s+/)
            .slice(0, 3)
            .map((c) => `.${c}`)
            .join("")
        : "";
    return `${el.tagName.toLowerCase()}${id}${slot ? `[data-slot=${slot}]` : ""}${cls}`;
  };
  const skip = (el: Element) =>
    el.closest(
      "nextjs-portal, [data-nextjs-toast], [data-nextjs-dev-tools-button], script, style",
    ) !== null;
  const isSrOnly = (el: Element) => {
    const r = el.getBoundingClientRect();
    return el.closest(".sr-only") !== null || (r.width <= 1 && r.height <= 1);
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const text = (el: Element, n = 60) =>
    (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  // The nearest ancestor whose overflow-x is not visible.
  const clipper = (el: Element) => {
    let p = el.parentElement;
    while (p) {
      const ox = getComputedStyle(p).overflowX;
      if (ox !== "visible") return { el: p, kind: ox };
      p = p.parentElement;
    }
    return null;
  };
  const outermost = (els: Element[]) =>
    els.filter((el) => !els.some((o) => o !== el && o.contains(el)));

  const all = Array.from(scope.querySelectorAll("*")).filter(
    (el) => !skip(el) && !(el instanceof SVGElement && el.tagName !== "svg"),
  );
  const shown = all.filter(visible);

  // Class 1: the document scrolls sideways.
  const c1Offenders = outermost(
    shown.filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.right <= vw + 1 || isSrOnly(el)) return false;
      if (getComputedStyle(el).position === "fixed") return false;
      return clipper(el) === null;
    }),
  )
    .slice(0, 10)
    .map((el) => ({
      selector: sel(el),
      right: round(el.getBoundingClientRect().right),
      width: round(el.getBoundingClientRect().width),
      text: text(el),
    }));
  const c1 = {
    documentScrollsSideways: doc.scrollWidth > doc.clientWidth,
    scrollWidth: doc.scrollWidth,
    clientWidth: doc.clientWidth,
    offenders: c1Offenders,
  };

  // Class 2: past the viewport's right edge and hidden by an ancestor,
  // except inside a table's own horizontal scroller.
  const c2 = outermost(
    shown.filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.right <= vw + 1 || isSrOnly(el)) return false;
      if (getComputedStyle(el).position === "fixed") return false;
      const c = clipper(el);
      return c !== null && (c.kind === "hidden" || c.kind === "clip");
    }),
  )
    .slice(0, 15)
    .map((el) => {
      const r = el.getBoundingClientRect();
      const c = clipper(el);
      return {
        selector: sel(el),
        right: round(r.right),
        viewport: vw,
        hiddenBy: c ? sel(c.el) : null,
        text: text(el),
      };
    });

  // Class 3: two interactive elements overlap.
  const interactive = Array.from(
    scope.querySelectorAll(
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="tab"], [role="combobox"], [role="switch"], [role="checkbox"]',
    ),
  ).filter(
    (el) =>
      !skip(el) &&
      visible(el) &&
      !isSrOnly(el) &&
      el.closest('[aria-hidden="true"]') === null,
  );
  const c3: Record<string, unknown>[] = [];
  for (let i = 0; i < interactive.length && c3.length < 20; i += 1) {
    for (let j = i + 1; j < interactive.length && c3.length < 20; j += 1) {
      const a = interactive[i];
      const b = interactive[j];
      if (!a || !b || a.contains(b) || b.contains(a)) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w > 2 && h > 2) {
        c3.push({
          a: sel(a),
          aText: text(a, 40) || a.getAttribute("aria-label"),
          b: sel(b),
          bText: text(b, 40) || b.getAttribute("aria-label"),
          overlapWidth: round(w),
          overlapHeight: round(h),
        });
      }
    }
  }

  // Class 4: text cut by overflow hidden with no ellipsis rule.
  const c4 = shown
    .filter((el) => {
      if (
        ["html", "body", "svg", "canvas", "input", "img"].includes(
          el.tagName.toLowerCase(),
        )
      )
        return false;
      if (el.getAttribute("data-slot") === "skeleton" || isSrOnly(el))
        return false;
      if (text(el, 1) === "") return false;
      const cs = getComputedStyle(el);
      const hidX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const hidY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      const cutX =
        hidX &&
        cs.textOverflow !== "ellipsis" &&
        el.scrollWidth > el.clientWidth + 1;
      const clamp = cs.getPropertyValue("-webkit-line-clamp");
      const cutY =
        hidY &&
        (clamp === "" || clamp === "none") &&
        cs.textOverflow !== "ellipsis" &&
        el.scrollHeight > el.clientHeight + 1;
      return cutX || cutY;
    })
    .slice(0, 20)
    .map((el) => ({
      selector: sel(el),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      text: text(el),
    }));

  // Class 5: tab lists and wrapping action bars whose items wrap or fall
  // outside the bar.
  const lineCount = (rects: DOMRect[]) => {
    const sorted = [...rects].sort((x, y) => x.top - y.top);
    const lines: { bottom: number }[] = [];
    for (const r of sorted) {
      const last = lines[lines.length - 1];
      if (last && r.top < last.bottom - 2)
        last.bottom = Math.max(last.bottom, r.bottom);
      else lines.push({ bottom: r.bottom });
    }
    return lines.length;
  };
  const barCandidates = shown.filter((el) => {
    if (el.getAttribute("role") === "tablist") return true;
    const cs = getComputedStyle(el);
    if (cs.display !== "flex" && cs.display !== "inline-flex") return false;
    const kids = Array.from(el.children).filter(visible);
    if (kids.length < 2) return false;
    return (
      cs.flexWrap.startsWith("wrap") &&
      kids.filter(
        (k) =>
          k.matches("button, a[href], [role='tab']") ||
          k.querySelector("button, a[href], [role='tab']"),
      ).length >= 2
    );
  });
  const c5 = barCandidates
    .map((bar) => {
      const kids = Array.from(bar.children).filter(visible);
      const br = bar.getBoundingClientRect();
      const lines = lineCount(kids.map((k) => k.getBoundingClientRect()));
      const outside = kids
        .filter((k) => {
          const r = k.getBoundingClientRect();
          return (
            r.right > br.right + 1 ||
            r.left < br.left - 1 ||
            r.bottom > br.bottom + 1
          );
        })
        .map((k) => ({ selector: sel(k), text: text(k, 30) }));
      const cs = getComputedStyle(bar);
      const clips = cs.overflowX !== "visible" || cs.overflowY !== "visible";
      const isTablist = bar.getAttribute("role") === "tablist";
      return {
        selector: sel(bar),
        isTablist,
        items: kids.length,
        lines,
        outside,
        clippedByBar: clips && outside.length > 0,
        flagged: outside.length > 0 || (isTablist && lines > 1),
      };
    })
    .filter((b) => b.flagged)
    .slice(0, 15);

  // Class 7: a table row is one row (RV-D7). Entity cell = the first cell.
  const cellLines = (cell: Element, selectorLeaf: string | null) => {
    const rects: DOMRect[] = [];
    if (selectorLeaf) {
      cell.querySelectorAll(selectorLeaf).forEach((e) => {
        if (visible(e)) rects.push(e.getBoundingClientRect());
      });
    } else {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.textContent ?? "").trim() === "") continue;
        const parent = n.parentElement;
        if (parent && !visible(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        Array.from(range.getClientRects()).forEach((r) => {
          if (r.height > 1) rects.push(r);
        });
      }
      cell
        .querySelectorAll(
          "button, a[href], svg, img, [role='progressbar'], progress",
        )
        .forEach((e) => {
          if (visible(e)) rects.push(e.getBoundingClientRect());
        });
    }
    return lineCount(rects);
  };
  const lineHeightOf = (el: Element) => {
    const cs = getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight);
    return Number.isNaN(lh) ? parseFloat(cs.fontSize) * 1.3 : lh;
  };
  const tables = Array.from(scope.querySelectorAll("table"))
    .filter((t) => visible(t) && !skip(t))
    .map((table) => {
      const heads = Array.from(table.querySelectorAll("thead th")).map((h) =>
        text(h, 30),
      );
      const rows = Array.from(table.querySelectorAll("tbody tr")).filter(
        visible,
      );
      const labelled =
        table.getAttribute("aria-label") ??
        table.closest("[role='region']")?.getAttribute("aria-label") ??
        table.querySelector("caption")?.textContent?.trim() ??
        null;
      const rowHeights: { row: string; height: number }[] = [];
      const tallRows: Record<string, unknown>[] = [];
      const multiLineCells: Record<string, unknown>[] = [];
      const wrappedActions: Record<string, unknown>[] = [];
      const rowDetails: Record<string, unknown>[] = [];
      for (const row of rows.slice(0, 40)) {
        const cells = Array.from(row.children).filter((c) =>
          /^(td|th)$/i.test(c.tagName),
        );
        const first = cells[0];
        if (!first) continue;
        const height = round(row.getBoundingClientRect().height);
        const cs = getComputedStyle(first);
        const lh = lineHeightOf(first);
        const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const label = text(first, 40);
        rowHeights.push({ row: label, height });
        const perCell = cells.map((c, i) => {
          const lines = cellLines(c, null);
          const actions = Array.from(
            c.querySelectorAll("button, a[href]"),
          ).filter(visible);
          const actionLines =
            actions.length > 1
              ? lineCount(actions.map((a) => a.getBoundingClientRect()))
              : actions.length;
          return {
            col: heads[i] ?? String(i),
            index: i,
            lines,
            actions: actions.length,
            actionLines,
            height: round(c.getBoundingClientRect().height),
            text: text(c, 50),
          };
        });
        if (height > 2 * lh + padY + 2) {
          tallRows.push({
            row: label,
            height,
            lineHeight: round(lh),
            paddingY: round(padY),
            limit: round(2 * lh + padY),
          });
        }
        perCell.forEach((c) => {
          if (c.index === 0 && c.lines > 2)
            multiLineCells.push({ row: label, ...c, entity: true });
          if (c.index > 0 && c.lines > 1)
            multiLineCells.push({ row: label, ...c });
          if (c.actions > 1 && c.actionLines > 1)
            wrappedActions.push({ row: label, ...c });
        });
        if (verbose) rowDetails.push({ row: label, height, cells: perCell });
      }
      const heights = rowHeights.map((r) => r.height);
      return {
        selector: sel(table),
        label: labelled,
        columns: heads,
        rows: rows.length,
        rowHeightMin: heights.length ? Math.min(...heights) : null,
        rowHeightMax: heights.length ? Math.max(...heights) : null,
        rowHeights,
        tallRows,
        multiLineCells,
        wrappedActions,
        ...(verbose ? { rowDetails } : {}),
      };
    });

  return {
    h1: document.querySelector("h1")?.textContent?.trim() ?? null,
    title: document.title,
    menuTriggers: document.querySelectorAll('button[aria-haspopup="menu"]')
      .length,
    c1,
    c2,
    c3,
    c4,
    c5,
    c7: tables,
    counts: {
      c1: c1.offenders.length + (c1.documentScrollsSideways ? 1 : 0),
      c2: c2.length,
      c3: c3.length,
      c4: c4.length,
      c5: c5.length,
      c7: tables.reduce(
        (n, t) =>
          n +
          t.tallRows.length +
          t.multiLineCells.length +
          t.wrappedActions.length,
        0,
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
const slugOf = (s: string) =>
  s
    .replace(/^\/(dashboard\/)?/, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "root";

function record(entry: Record<string, unknown>): void {
  mkdirSync(SHOTS, { recursive: true });
  const list: unknown[] = existsSync(MEASUREMENTS)
    ? (JSON.parse(readFileSync(MEASUREMENTS, "utf8")) as unknown[])
    : [];
  list.push(entry);
  writeFileSync(MEASUREMENTS, `${JSON.stringify(list, null, 2)}\n`);
}

const DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

async function settle(page: Page, hydrate: boolean): Promise<boolean> {
  let hydrated = !hydrate;
  if (hydrate) {
    hydrated = await waitForHydration(page).then(
      () => true,
      () => false,
    );
  }
  await page
    .getByRole("heading", { level: 1 })
    .first()
    .waitFor({ timeout: 8000 })
    .catch(() => undefined);
  await expect(page.locator('[data-slot="skeleton"]'))
    .toHaveCount(0, { timeout: 12_000 })
    .catch(() => undefined);
  await waitForAnimations(page).catch(() => undefined);
  return hydrated;
}

async function sweepPage(
  page: Page,
  def: PageDef,
  options: {
    widths?: readonly { width: number; height: number }[];
    dialogs?: boolean;
    verbose?: boolean;
    slugSuffix?: string;
  } = {},
): Promise<string[]> {
  const failures: string[] = [];
  const slug = `${slugOf(def.route)}${options.slugSuffix ?? ""}`;
  const hydrate = def.route.startsWith("/dashboard");
  for (const { width, height } of options.widths ?? WIDTHS) {
    const base = {
      route: def.route,
      stage: STAGE,
      width,
      at: new Date().toISOString(),
    };
    try {
      await page.setViewportSize({ width, height });
      const response = await page.goto(def.route, { waitUntil: "load" });
      const hydrated = await settle(page, hydrate);
      const shot = join(SHOTS, `${slug}-${width}.png`);
      const measured = await page.evaluate(measureInPage, {
        rootSelector: null,
        verbose: options.verbose ?? false,
      });
      await page.screenshot({ path: shot, fullPage: true });
      record({
        ...base,
        status: response?.status() ?? null,
        finalUrl: page.url().replace(E2E_BASE_URL, ""),
        hydrated,
        screenshot: shot,
        ...measured,
      });
    } catch (error) {
      failures.push(`${def.route} @${width}: ${String(error).slice(0, 200)}`);
      record({ ...base, loadFailure: String(error).slice(0, 400) });
      continue;
    }
    if (options.dialogs === false) continue;
    try {
      await sweepDialogs(page, def, slug, width, def.sidebarSheet === true);
    } catch (error) {
      record({ ...base, dialogSweepFailure: String(error).slice(0, 400) });
    }
  }
  return failures;
}

async function openAndMeasure(
  page: Page,
  trigger: ReturnType<Page["locator"]>,
  entryBase: Record<string, unknown>,
  shot: string,
  expectSelector: string,
): Promise<void> {
  await trigger.click({ timeout: 4000 });
  await page.locator(expectSelector).first().waitFor({ timeout: 4000 });
  await waitForAnimations(page).catch(() => undefined);
  const measured = await page.evaluate(measureInPage, {
    rootSelector: expectSelector,
    verbose: false,
  });
  await page.screenshot({ path: shot });
  record({ ...entryBase, screenshot: shot, ...measured });
  await page.keyboard.press("Escape");
  await expect(page.locator(expectSelector)).toHaveCount(0, { timeout: 4000 });
}

async function sweepDialogs(
  page: Page,
  def: PageDef,
  slug: string,
  width: number,
  sidebarSheet: boolean,
): Promise<void> {
  const base = { route: def.route, stage: STAGE, width };
  if (sidebarSheet) {
    const trigger = page.locator('[data-slot="sidebar-trigger"]').first();
    if (await trigger.isVisible()) {
      try {
        await openAndMeasure(
          page,
          trigger,
          { ...base, dialog: "sidebar-sheet" },
          join(SHOTS, `${slug}-sidebar-sheet-${width}.png`),
          '[data-slot="sheet-content"], [data-sidebar="sidebar"][data-mobile="true"], [role="dialog"][data-state="open"]',
        );
      } catch (error) {
        record({
          ...base,
          dialog: "sidebar-sheet",
          failure: String(error).slice(0, 300),
        });
      }
    }
  }
  // Every Radix dialog or alert-dialog trigger, one per distinct label: a row
  // of N members offers N "Remove" buttons, the first stands for the class.
  const triggers = page.locator('button[aria-haspopup="dialog"]');
  const count = await triggers.count();
  const seen = new Set<string>();
  const picks: { index: number; key: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = triggers.nth(i);
    if (!(await t.isVisible()) || !(await t.isEnabled())) continue;
    const label = (
      (await t.innerText()).trim() ||
      (await t.getAttribute("aria-label")) ||
      `trigger-${i}`
    )
      .replace(/\s+/g, " ")
      .slice(0, 50);
    if (seen.has(label)) continue;
    seen.add(label);
    picks.push({ index: i, key: label });
  }
  for (const { index, key } of picks.slice(0, 14)) {
    const dialogSlug = slugOf(key).slice(0, 40);
    try {
      await openAndMeasure(
        page,
        triggers.nth(index),
        { ...base, dialog: key },
        join(SHOTS, `${slug}-${dialogSlug}-${width}.png`),
        DIALOG_SELECTOR,
      );
    } catch (error) {
      record({ ...base, dialog: key, failure: String(error).slice(0, 300) });
      // A stuck dialog would hide the next trigger: reload to a clean page.
      await page.goto(def.route, { waitUntil: "load" }).catch(() => undefined);
      await settle(page, def.route.startsWith("/dashboard"));
    }
  }
}

test.describe("responsive sweep (RV1, RV-D1)", () => {
  test.skip(!SWEEP, "tool: set E2E_SWEEP=1 (RV-D4)");
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    if (!existsSync(MEASUREMENTS)) writeFileSync(MEASUREMENTS, "[]\n");
    appendFileSync(
      join(RUN_DIR, "sweep.log"),
      `${new Date().toISOString()} start stage ${STAGE}\n`,
    );
    if (STAGE === "A") {
      await seedStoredIdentity({
        oid: PERSON_OID,
        email: "rv1.person.with.a.long.address@example.test",
        displayName: "RV1 Person With A Rather Long Display Name",
        lastSeenRoles: [],
      });
    }
  });

  test.afterAll(async () => {
    if (STAGE === "A") await deleteStoredIdentity(PERSON_OID);
  });

  test.beforeEach(async ({ context, page }) => {
    await signInAsTestUser(context, { roles: ["internal-admin"] });
    await mockLiteLLM(page);
  });

  // RV-D2 class 6/7, the user's case, first: the Team page member list with a
  // long name, a long address, no sign-in and every action.
  test("team page member list rows (class 7, the user's case)", async ({
    page,
  }) => {
    test.skip(STAGE !== "A", "stage A");
    test.setTimeout(240_000);
    const failures = await sweepPage(
      page,
      { route: `/dashboard/manage/team/${PROBE_TEAM}?view=members` },
      {
        widths: MEMBER_WIDTHS,
        dialogs: false,
        verbose: true,
        slugSuffix: "-member-rows",
      },
    );
    expect.soft(failures).toEqual([]);
  });

  for (const def of STAGE === "A" ? STAGE_A : STAGE_B) {
    test(`${def.route}`, async ({ page, browser }) => {
      test.setTimeout(300_000);
      let target = page;
      if (def.anon) {
        const context = await browser.newContext({ baseURL: E2E_BASE_URL });
        target = await context.newPage();
      }
      const failures = await sweepPage(target, def);
      if (def.anon) await target.context().close();
      expect.soft(failures).toEqual([]);
    });
  }
});
