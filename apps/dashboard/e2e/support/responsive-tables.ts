import { expect, type Locator, type Page } from "@playwright/test";

// Source: docs/specs/2026-05-15-design-system.md - "Layout defects on small
// and medium screens (unit RV1)", RV-D7 and T-RV8. The measurement follows the
// sweep's class 7 (e2e/responsive-sweep.spec.ts, `measureInPage`): a line is a
// group of rectangles whose tops overlap, read from the text ranges and the
// controls of a cell. The mocks are the sweep's, trimmed to the four tables.

export const PROBE_TEAM = "team-payments";
export const LL_TEAM = "ll-111";
export const LL_USER = "u-ada";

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

// The user's case: a long name, a long address, no sign-in, every action.
const LONG_NAME =
  "Bartholomew Maximilian Featherstonehaugh-Cholmondeley the Third";
const LONG_EMAIL =
  "bartholomew.maximilian.featherstonehaugh-cholmondeley.the-third@very-long-subdomain.engineering.example.test";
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

// No real LiteLLM (Rule 60.24): every /api/litellm GET the four pages make.
export async function mockTableApis(page: Page): Promise<void> {
  const ok = (data: unknown) => ({ json: { data } });
  await page.context().route(/\/api\/litellm\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") return route.fallback();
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
      case "/api/litellm/users":
        return route.fulfill(ok(LL_USERS));
      // TeamPageContent reads the team's linked state from this route
      // (components/manage/TeamPageContent.tsx, useMeQuery); without it the
      // real route answers "not linked" and no Members tab renders.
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
            daily: [{ date: "2026-11-14", spend: 200.25 }],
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
            daily: [
              { date: "2026-10-01", spend: 2, requests: 20, tokens: 2000 },
            ],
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

export type RowReport = {
  row: string;
  height: number;
  limit: number;
  entityLines: number;
  otherCellsOverOneLine: { col: string; lines: number }[];
  actionNames: string[];
  unnamedActions: number;
  actionLines: number;
  actionSizes: { width: number; height: number }[];
};

// Measures each body row of the table in the page. `actionColumn` limits the
// buttons read to one column (by header text) when the row holds buttons the
// check does not name (the People table); `rowText` limits the rows read.
export async function measureRows(
  table: Locator,
  options: { actionColumn?: string; rowText?: string } = {},
): Promise<RowReport[]> {
  // A measurement taken while fonts load or the layout shifts flakes (CI,
  // D5 at 1024 and D6 at 768): wait for a body row and the fonts, then read
  // until two consecutive reads agree.
  await expect(table.locator("tbody tr").first()).toBeVisible();
  await table.evaluate(() => document.fonts.ready.then(() => undefined));
  let previous = "";
  let settled: RowReport[] = [];
  await expect
    .poll(
      async () => {
        const rows = await measureRowsOnce(table, options);
        const key = JSON.stringify(rows);
        const same = key === previous && rows.length > 0;
        previous = key;
        settled = rows;
        return same;
      },
      { message: "table layout did not settle", intervals: [100, 150, 250] },
    )
    .toBe(true);
  return settled;
}

async function measureRowsOnce(
  table: Locator,
  options: { actionColumn?: string; rowText?: string },
): Promise<RowReport[]> {
  return table.evaluate((el, opts) => {
    const round = (n: number) => Math.round(n * 10) / 10;
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cs = getComputedStyle(e);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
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
    const cellLines = (cell: Element) => {
      const rects: DOMRect[] = [];
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.textContent ?? "").trim() === "") continue;
        const parent = n.parentElement;
        if (!parent || !visible(parent) || parent.closest(".sr-only")) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        Array.from(range.getClientRects()).forEach((r) => {
          if (r.height > 1) rects.push(r);
        });
      }
      cell
        .querySelectorAll("button, svg, img, [role='progressbar']")
        .forEach((e) => {
          if (visible(e)) rects.push(e.getBoundingClientRect());
        });
      return lineCount(rects);
    };
    const heads = Array.from(el.querySelectorAll("thead th")).map(
      (h) => h.textContent?.trim() ?? "",
    );
    const rows = Array.from(el.querySelectorAll("tbody tr")).filter(visible);
    return rows
      .filter((row) => !opts.rowText || row.textContent?.includes(opts.rowText))
      .map((row): RowReport => {
        const cells = Array.from(row.children).filter((c) =>
          /^(td|th)$/i.test(c.tagName),
        );
        const first = cells[0];
        const cs = first ? getComputedStyle(first) : null;
        const lh = cs ? parseFloat(cs.lineHeight) || 20 : 20;
        const padY = cs
          ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
          : 0;
        const actionCellIndexes = opts.actionColumn
          ? [heads.indexOf(opts.actionColumn)]
          : cells.map((_c, i) => i);
        const buttons = cells
          .filter((_c, i) => actionCellIndexes.includes(i))
          .flatMap((c) => Array.from(c.querySelectorAll("button")))
          .filter(
            (b) =>
              visible(b) &&
              b.getAttribute("role") !== "progressbar" &&
              !b.closest(".sr-only"),
          );
        const names = buttons.map((b) =>
          (b.getAttribute("aria-label") ?? b.textContent ?? "").trim(),
        );
        return {
          row: (first?.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 40),
          height: round(row.getBoundingClientRect().height),
          limit: round(2 * lh + padY + 2),
          entityLines: first ? cellLines(first) : 0,
          otherCellsOverOneLine: cells
            .map((c, i) => ({
              col: heads[i] ?? String(i),
              lines: cellLines(c),
              bar: c.querySelector("[role='progressbar']") !== null,
            }))
            .filter(
              (c, i) =>
                i > 0 &&
                // RV-D7: a budget carries its bar beside or under the amount.
                c.lines > (c.bar ? 2 : 1),
            )
            .map(({ col, lines }) => ({ col, lines })),
          actionNames: names,
          unnamedActions: names.filter((n) => n === "").length,
          actionLines:
            buttons.length > 1
              ? lineCount(buttons.map((b) => b.getBoundingClientRect()))
              : buttons.length,
          actionSizes: buttons.map((b) => {
            const r = b.getBoundingClientRect();
            return { width: round(r.width), height: round(r.height) };
          }),
        };
      });
  }, options);
}

// T-RV8 at md and up: a row is at most two lines high, the entity cell holds
// at most two lines, every other cell one, the actions share one line, each is
// named, and each is a 32px icon button (a fine pointer; RV-D7).
export function expectRowsAreOneRow(
  rows: RowReport[],
  options: { minRows: number },
): void {
  expect(rows.length).toBeGreaterThanOrEqual(options.minRows);
  for (const r of rows) {
    expect
      .soft(r.height, `row "${r.row}" height (limit ${r.limit})`)
      .toBeLessThanOrEqual(r.limit);
    expect
      .soft(r.entityLines, `row "${r.row}" entity cell lines`)
      .toBeLessThanOrEqual(2);
    expect
      .soft(r.otherCellsOverOneLine, `row "${r.row}" other cells`)
      .toEqual([]);
    expect
      .soft(r.actionLines, `row "${r.row}" action lines`)
      .toBeLessThanOrEqual(1);
    expect.soft(r.unnamedActions, `row "${r.row}" unnamed buttons`).toBe(0);
    for (const size of r.actionSizes) {
      expect
        .soft(size.height, `row "${r.row}" button height`)
        .toBeGreaterThanOrEqual(31);
      expect.soft(size.height).toBeLessThanOrEqual(33);
      expect
        .soft(size.width, `row "${r.row}" icon button width`)
        .toBeLessThanOrEqual(40);
    }
  }
}

// Below md each card holds its actions in one row.
export async function measureCards(
  list: Locator,
): Promise<{ card: string; actionLines: number; unnamed: number }[]> {
  return list.evaluate((el) => {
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
    return Array.from(el.querySelectorAll(":scope > li")).map((li) => {
      const buttons = Array.from(li.querySelectorAll("button")).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !b.closest(".sr-only");
      });
      return {
        card: (li.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
        actionLines: buttons.length
          ? lineCount(buttons.map((b) => b.getBoundingClientRect()))
          : 0,
        unnamed: buttons.filter(
          (b) =>
            (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === "",
        ).length,
      };
    });
  });
}
