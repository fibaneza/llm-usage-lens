import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQueryStates } from "nuqs";
import type { OnUrlUpdateFunction } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveUrlRange } from "@/lib/date-range";
import { dateRangeSearchParams } from "@/lib/date-range-search-params";
import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { LiteLLMSection } from "./LiteLLMSection";
import { OrganisationSection } from "./OrganisationSection";

// Sources: docs/specs/2026-11-10-litellm.md -- Views by role (L3b:
// Organisation tab = totals across every linked team plus a per-team table of
// spend, budget, members; org-admin/Admin/Auditor), LT8 (LiteLLM-reported
// label), LD20 (UTC day buckets); Design System -- LiteLLM Page (states).
// Module under test: `components/litellm/OrganisationSection.tsx`, a client
// component with no props (suspense query, like the other sections), rendered
// inside <LiteLLMSection title="Organisation" reported>.
// Amended 2026-11-17 (docs/specs/2026-11-17-app-teams.md - Organisation view):
// two tables replace the per-linked-team table. Assumed GET /api/litellm/org data:
//   { totals: { spend }, daily: [{ date, spend }], enabledOperations,
//     litellmTeams: [{ litellmTeamId, alias, spend, maxBudget: number|null,
//                      memberCount, linkedAppTeam: { teamId, teamName } | null }],
//     appTeams: [{ teamId, teamName, spendSource, spend: number|null,
//                  reason?: "open-team", coverage? }] } (route tests are the contract)
// UI contract: tables named "LiteLLM teams" (alias, spend, budget, members,
// linked app team or "unlinked") and "App teams" (name, spend source "LiteLLM
// team" / "Sum of members", spend, coverage "<n> members: <m> matched, <u> not
// in LiteLLM, <p> pending"); the App teams label "Per app team. Rows overlap
// with each other and do not add up to the total."; the headline total is
// totals.spend; an open-team row has no spend and a link to
// /dashboard/team-usage?team=<teamId> (M2 Verify: the open-team row opens Team
// usage for that team; AT6); both lists empty -> "No teams".
// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Amended 2026-11-25 (Design System - LiteLLM teams tab, round 3, unit LP1,
// T-LP2/T-LP5; App Teams spec - Organisation view): the App teams table and its
// "Rows overlap" sentence are gone; GET /api/litellm/org still returns
// appTeams[] (the fixture keeps it). A linked app team's name in the LiteLLM
// teams table links to its team page; each LiteLLM team's name links to its page.
const ORG = {
  configured: true,
  totals: { spend: 1234.5 },
  daily: [{ date: "2026-11-14", spend: 100 }],
  enabledOperations: [],
  litellmTeams: [
    {
      litellmTeamId: "ll-1",
      alias: "Payments LLM",
      spend: 321.75,
      maxBudget: 500,
      memberCount: 7,
      linkedAppTeam: { teamId: "t1", teamName: "Payments" },
    },
    {
      litellmTeamId: "ll-2",
      alias: "Shared platform",
      spend: 12,
      maxBudget: null,
      memberCount: 3,
      linkedAppTeam: null,
    },
  ],
  appTeams: [
    {
      teamId: "t1",
      teamName: "Payments",
      spendSource: "litellm-team",
      spend: 321.75,
    },
    {
      teamId: "t2",
      teamName: "Risk",
      spendSource: "member-sum",
      spend: 4,
      coverage: { members: 3, matched: 2, unmatched: 1, pending: 1 },
    },
    {
      teamId: "t3",
      teamName: "Ops",
      spendSource: "member-sum",
      spend: null,
      reason: "open-team",
    },
  ],
};

function stub(response: () => Response) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      calls.push(new URL(String(input), "http://localhost").pathname);
      return Promise.resolve(response());
    }),
  );
  return calls;
}

function renderSection() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  return renderWithProviders(
    <LiteLLMSection title="Organisation" reported>
      <OrganisationSection />
    </LiteLLMSection>,
  );
}

// Unit OC1 (Design System -- LiteLLM Organisation spend chart, T-OC6): the
// tab opens with four tiles, then the panel "Spend over time", then the
// LiteLLM teams table; the daily table stands only as the panel's Table view.
// The lazy chart is a probe here (the chart has its own test, Rule 60.24a).
vi.mock("@/components/charts/LazyCharts", () => ({
  LazySpendTimelineChart: (props: { label: string }) => (
    <div role="img" aria-label={props.label} />
  ),
}));

const ORG_OC1 = {
  ...ORG,
  totals: { spend: 1234.5, requests: 2469, tokens: 5_000_000 },
  daily: [
    { date: "2026-11-14", spend: 100, requests: 200, tokens: 400_000 },
    { date: "2026-11-15", spend: 50, requests: 100, tokens: 300_000 },
  ],
  dailyByTeam: [
    {
      litellmTeamId: "ll-1",
      alias: "Payments LLM",
      daily: [
        { date: "2026-11-14", spend: 100, requests: 200, tokens: 400_000 },
      ],
    },
  ],
};

describe("OrganisationSection -- OC1 chart tab (T-OC6)", () => {
  it("T-OC6: no daily table by default; the tiles, the panel and the teams table come in that order", async () => {
    stub(() => apiResponse({ data: ORG_OC1 }));
    renderSection();
    const teams = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.queryByText("Daily spend by UTC day")).toBeNull();

    const tile = screen.getByRole("group", { name: "Total spend" });
    expect(tile).toHaveTextContent("$1,234.50");
    expect(
      screen.getByRole("group", { name: "Average cost per request" }),
    ).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: "Spend over time" });
    const following = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(tile.compareDocumentPosition(heading) & following).toBeTruthy();
    expect(heading.compareDocumentPosition(teams) & following).toBeTruthy();
  });

  it("T-OC6: 'LiteLLM not configured' and 'No teams' show no tiles and no panel", async () => {
    stub(() =>
      apiResponse({
        data: {
          ...ORG_OC1,
          configured: false,
          litellmTeams: [],
          dailyByTeam: [],
        },
      }),
    );
    const first = renderSection();
    await screen.findByText(/LiteLLM not configured/i);
    expect(screen.queryByRole("group", { name: "Total spend" })).toBeNull();
    expect(screen.queryByText("Spend over time")).toBeNull();
    first.unmount();

    stub(() => apiResponse({ data: { ...ORG_OC1, litellmTeams: [] } }));
    renderSection();
    await screen.findByText(/no teams/i);
    expect(screen.queryByText("Spend over time")).toBeNull();
  });

  it("T-OC6: 'LiteLLM unavailable' shows no tiles and no panel", async () => {
    stub(() => apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable"));
    renderSection();
    await screen.findByText(/LiteLLM unavailable/i);
    expect(screen.queryByText("Spend over time")).toBeNull();
    expect(screen.queryByRole("group", { name: "Total spend" })).toBeNull();
  });
});

// Design System -- LiteLLM Organisation spend chart, "By model" (unit OC3,
// T-OC17): a "Models" panel under the chart, in its own Panel (Rule 60.12);
// without a breakdown it says "Not reported by LiteLLM".
const MODEL_DAY = { spend: 40, requests: 100, tokens: 10_000 };
const ORG_OC3 = {
  ...ORG_OC1,
  dailyByModel: [
    { name: "gpt-4o", daily: [{ date: "2026-11-14", ...MODEL_DAY }] },
    {
      name: "claude-3-5-sonnet",
      daily: [{ date: "2026-11-14", ...MODEL_DAY, spend: 20 }],
    },
  ],
  otherModels: { count: 0, daily: [] },
  dailyUnattributed: [],
};

describe("OrganisationSection -- Models panel (T-OC17)", () => {
  it("T-OC17: the Models panel is its own region below the chart panel, with the models table", async () => {
    stub(() => apiResponse({ data: ORG_OC3 }));
    renderSection();
    const models = await screen.findByRole("region", { name: "Models" });
    const heading = screen.getByRole("heading", { name: "Spend over time" });
    expect(
      heading.compareDocumentPosition(models) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(models).not.toContainElement(heading);
    const table = within(models).getByRole("table", { name: "Models" });
    expect(within(table).getByText("gpt-4o")).toBeInTheDocument();
    expect(within(table).getByText("claude-3-5-sonnet")).toBeInTheDocument();
  });

  it("T-OC17: an answer without dailyByModel gives the Models panel 'Not reported by LiteLLM' and no table in it", async () => {
    stub(() => apiResponse({ data: ORG_OC1 }));
    renderSection();
    const models = await screen.findByRole("region", { name: "Models" });
    expect(
      within(models).getByText("Not reported by LiteLLM"),
    ).toBeInTheDocument();
    expect(within(models).queryByRole("table")).toBeNull();
  });

  it("T-OC17: 'LiteLLM not configured' shows no Models panel", async () => {
    stub(() =>
      apiResponse({
        data: { ...ORG_OC3, configured: false, litellmTeams: [] },
      }),
    );
    renderSection();
    await screen.findByText(/LiteLLM not configured/i);
    expect(screen.queryByRole("region", { name: "Models" })).toBeNull();
  });
});

describe("OrganisationSection (L3b Organisation tab)", () => {
  it("shows org totals in USD labelled LiteLLM-reported (LT8)", async () => {
    stub(() => apiResponse({ data: ORG }));
    renderSection();
    const region = await screen.findByRole("region", { name: "Organisation" });
    expect(await within(region).findByText("$1,234.50")).toBeInTheDocument();
    expect(
      within(region).getAllByText("LiteLLM-reported").length,
    ).toBeGreaterThan(0);
    expect(within(region).getByText(/UTC days?/i)).toBeInTheDocument();
  });

  it("the 'LiteLLM teams' table lists every proxy team with alias, spend, budget, members and the linked app team or 'unlinked' (Organisation view)", async () => {
    stub(() => apiResponse({ data: ORG }));
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    const linked = within(table).getByRole("row", { name: /Payments LLM/ });
    expect(within(linked).getByText("$321.75")).toBeInTheDocument();
    expect(within(linked).getByText("$500.00")).toBeInTheDocument();
    expect(within(linked).getByText("7")).toBeInTheDocument();
    expect(within(linked).getByText("Payments")).toBeInTheDocument();
    const shared = within(table).getByRole("row", {
      name: /Shared platform/,
    });
    expect(within(shared).getByText(/no limit/i)).toBeInTheDocument();
    expect(within(shared).getByText(/unlinked/i)).toBeInTheDocument();
  });

  it("T-LP2: no App teams table or card list and no 'Rows overlap' sentence, though appTeams[] is in the answer (Design System - LiteLLM team page, T-LP2)", async () => {
    stub(() => apiResponse({ data: ORG }));
    renderSection();
    await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(screen.queryByRole("table", { name: "App teams" })).toBeNull();
    expect(screen.queryByRole("list", { name: "App teams" })).toBeNull();
    expect(screen.queryByText(/rows overlap/i)).toBeNull();
    expect(screen.queryByText(/per app team/i)).toBeNull();
    // App-only teams (no LiteLLM team) have no row anywhere on the tab.
    expect(screen.queryByText("Risk")).toBeNull();
    expect(screen.queryByText("Ops")).toBeNull();
    expect(
      screen.queryByRole("link", { name: /open the team page/i }),
    ).toBeNull();
  });

  it("the headline total is the LiteLLM teams' total from the response, never a sum of the app team rows (AT5)", async () => {
    stub(() => apiResponse({ data: ORG }));
    renderSection();
    const region = await screen.findByRole("region", { name: "Organisation" });
    expect(await within(region).findByText("$1,234.50")).toBeInTheDocument();
    // 321.75 + 4 would be 325.75 if the app rows were added up.
    expect(within(region).queryByText("$325.75")).toBeNull();
  });

  // T-LP2: "a linked app team's name links to its team page" (App Teams spec -
  // Organisation view, amended 2026-11-25). An unlinked team names no team page.
  it("T-LP2: the LiteLLM teams table links a linked app team's name to /dashboard/manage/team/<teamId>; an unlinked row has no such link", async () => {
    stub(() => apiResponse({ data: ORG }));
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    const linked = within(table).getByRole("row", { name: /Payments LLM/ });
    expect(
      within(linked).getByRole("link", { name: "Payments" }),
    ).toHaveAttribute("href", "/dashboard/manage/team/t1");
    const shared = within(table).getByRole("row", { name: /Shared platform/ });
    expect(within(shared).getByText(/unlinked/i)).toBeInTheDocument();
    expect(
      within(shared)
        .queryAllByRole("link")
        .map((l) => l.getAttribute("href")),
    ).not.toContain(expect.stringContaining("/dashboard/manage/team/"));
  });

  // T-LP5: the team names link to the LiteLLM team page.
  it("T-LP5: each LiteLLM team's name links to /dashboard/manage/litellm/teams/<encoded id>", async () => {
    stub(() =>
      apiResponse({
        data: {
          ...ORG,
          litellmTeams: [
            ...ORG.litellmTeams,
            {
              litellmTeamId: "ll/odd id",
              alias: "Odd team",
              spend: 1,
              maxBudget: null,
              memberCount: 1,
              linkedAppTeam: null,
            },
          ],
        },
      }),
    );
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(
      within(table).getByRole("link", { name: "Payments LLM" }),
    ).toHaveAttribute("href", "/dashboard/manage/litellm/teams/ll-1");
    expect(
      within(table).getByRole("link", { name: "Shared platform" }),
    ).toHaveAttribute("href", "/dashboard/manage/litellm/teams/ll-2");
    expect(
      within(table).getByRole("link", { name: "Odd team" }),
    ).toHaveAttribute("href", "/dashboard/manage/litellm/teams/ll%2Fodd%20id");
  });

  describe("in the card layout (below md)", () => {
    const originalWidth = window.innerWidth;
    beforeEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 375,
      });
    });
    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
      });
    });

    it("T-LP2/T-LP5: each LiteLLM team card links its name to the team's page and its app team to the Team page", async () => {
      stub(() => apiResponse({ data: ORG }));
      renderSection();
      const cards = await screen.findByRole("list", { name: "LiteLLM teams" });
      const items = within(cards).getAllByRole("listitem");
      expect(items).toHaveLength(2);
      expect(
        within(items[0]!).getByRole("link", { name: "Payments LLM" }),
      ).toHaveAttribute("href", "/dashboard/manage/litellm/teams/ll-1");
      expect(
        within(items[0]!).getByRole("link", { name: "Payments" }),
      ).toHaveAttribute("href", "/dashboard/manage/team/t1");
      expect(screen.queryByRole("list", { name: "App teams" })).toBeNull();
    });

    // L5b review warning, LD37 in the card layout (docs/specs/2026-11-10-
    // litellm.md LD37; Design System - LiteLLM Page, States).
    it("LD37: configured:false shows 'LiteLLM not configured' and no card list at all (the App teams cards are gone, T-LP2)", async () => {
      stub(() =>
        apiResponse({
          data: {
            configured: false,
            totals: { spend: 0 },
            daily: [],
            litellmTeams: [],
            appTeams: [
              {
                teamId: "t1",
                teamName: "Payments",
                spendSource: "litellm-team",
                spend: null,
              },
            ],
            enabledOperations: [],
          },
        }),
      );
      renderSection();
      expect(
        await screen.findByText(/LiteLLM not configured/i),
      ).toBeInTheDocument();
      expect(screen.queryByRole("list")).toBeNull();
    });
  });

  it("shows an empty state when there is no team at all", async () => {
    stub(() =>
      apiResponse({
        data: {
          configured: true,
          totals: { spend: 0 },
          daily: [],
          litellmTeams: [],
          appTeams: [],
          enabledOperations: [],
        },
      }),
    );
    renderSection();
    expect(await screen.findByText(/no teams/i)).toBeInTheDocument();
  });

  it("T-LP2: configured, no LiteLLM team but app teams in the answer still shows 'No teams' (the app teams are not shown)", async () => {
    stub(() =>
      apiResponse({
        data: { ...ORG, litellmTeams: [], totals: { spend: 0 }, daily: [] },
      }),
    );
    renderSection();
    expect(await screen.findByText(/no teams/i)).toBeInTheDocument();
    expect(screen.queryByText("Risk")).toBeNull();
  });

  // LD37 (docs/specs/2026-11-10-litellm.md); Design System - LiteLLM Page,
  // States: `configured: false` shows "LiteLLM not configured" in place of the
  // LiteLLM teams table and still lists the app teams with "Not available".
  describe("LiteLLM not configured (LD37; Design System - LiteLLM Page, States)", () => {
    const UNCONFIGURED = {
      configured: false,
      totals: { spend: 0 },
      daily: [],
      litellmTeams: [],
      appTeams: [
        {
          teamId: "t1",
          teamName: "Payments",
          spendSource: "litellm-team",
          spend: null,
        },
        {
          teamId: "t2",
          teamName: "Risk",
          spendSource: "member-sum",
          spend: null,
        },
      ],
      enabledOperations: [],
    };

    it("shows 'LiteLLM not configured' instead of the LiteLLM teams table, with no error and no 'No teams'", async () => {
      stub(() => apiResponse({ data: UNCONFIGURED }));
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      renderWithProviders(
        <LiteLLMSection title="Organisation" reported>
          <OrganisationSection />
        </LiteLLMSection>,
      );
      expect(
        await screen.findByText(/LiteLLM not configured/i),
      ).toBeInTheDocument();
      expect(screen.queryByRole("table", { name: "LiteLLM teams" })).toBeNull();
      expect(screen.queryByText(/no teams/i)).toBeNull();
      expect(screen.queryByText(/LiteLLM unavailable/i)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(errors).not.toHaveBeenCalled();
    });

    it("T-LP2: no App teams table, no 'Not available' cell and no figure: the App teams table is gone", async () => {
      stub(() => apiResponse({ data: UNCONFIGURED }));
      renderSection();
      await screen.findByText(/LiteLLM not configured/i);
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByText(/not available/i)).toBeNull();
      expect(screen.queryByText("Risk")).toBeNull();
    });
  });

  it("shows an inline 'LiteLLM unavailable' on a 503 (Design System -- LiteLLM Page, States)", async () => {
    stub(() => apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable"));
    renderSection();
    expect(await screen.findByText(/LiteLLM unavailable/i)).toBeInTheDocument();
  });

  // T-LP2: the per-app-team "Budget resets" column (M4, MG-D10) lived in the
  // removed App teams table, so its read (GET /api/budget-resets) goes with it.
  it("T-LP2: requests GET /api/litellm/org only; no Budget resets column and no GET /api/budget-resets", async () => {
    const calls = stub(() => apiResponse({ data: ORG }));
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(new Set(calls)).toEqual(new Set(["/api/litellm/org"]));
    expect(
      within(table).queryByRole("columnheader", { name: "Budget resets" }),
    ).toBeNull();
  });

  // Design System -- Management pages ("the global date range applies to every
  // Management page"), Date Filtering; Rule 20.1 (UTC days), 20.8 (90-day cap):
  // the org request carries the URL range, which DateRangeQuerySchema requires.
  describe("global date range (Design System -- Management pages)", () => {
    function urls() {
      const seen: URL[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          seen.push(new URL(String(input), "http://localhost"));
          return Promise.resolve(
            apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable"),
          );
        }),
      );
      return seen;
    }

    it("sends the URL dateFrom and dateTo", async () => {
      const seen = urls();
      vi.spyOn(console, "error").mockImplementation(() => {});
      renderWithProviders(
        <LiteLLMSection title="Organisation" reported>
          <OrganisationSection />
        </LiteLLMSection>,
        { searchParams: { dateFrom: "2026-10-01", dateTo: "2026-10-31" } },
      );
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      expect(seen[0]?.searchParams.get("dateFrom")).toBe("2026-10-01");
      expect(seen[0]?.searchParams.get("dateTo")).toBe("2026-10-31");
    });

    it("sends the default range when the URL has none", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-17T10:00:00Z"));
      const expected = resolveUrlRange(null, null);
      const seen = urls();
      renderSection();
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      expect(seen[0]?.searchParams.get("dateFrom")).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
      expect(seen[0]?.searchParams.get("dateFrom")).toBe(expected.dateFrom);
      expect(seen[0]?.searchParams.get("dateTo")).toBe(expected.dateTo);
    });

    it("refetches with the new range when the URL range changes", async () => {
      const seen = urls();
      vi.spyOn(console, "error").mockImplementation(() => {});
      function Change() {
        const [, set] = useQueryStates(dateRangeSearchParams);
        return (
          <button
            onClick={() =>
              void set({ dateFrom: "2026-09-01", dateTo: "2026-09-10" })
            }
          >
            change range
          </button>
        );
      }
      renderWithProviders(
        <>
          <Change />
          <LiteLLMSection title="Organisation" reported>
            <OrganisationSection />
          </LiteLLMSection>
        </>,
        { searchParams: { dateFrom: "2026-10-01", dateTo: "2026-10-31" } },
      );
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      await act(async () => {
        screen.getByRole("button", { name: "change range" }).click();
      });
      await vi.waitFor(() =>
        expect(seen.at(-1)?.searchParams.get("dateFrom")).toBe("2026-09-01"),
      );
      expect(seen.at(-1)?.searchParams.get("dateTo")).toBe("2026-09-10");
    });
  });
});

// Sources: Design System -- LiteLLM Organisation spend chart, the 2026-11-26
// comparison (T-OC12): the LiteLLM teams table gains Share (team spend / total
// spend, one decimal and "%", a thin aria-hidden bar; "—" with no spend),
// Requests and Tokens (grouped integers, "—" when absent); Requests and Tokens
// carry `hidden lg:table-cell`; the cards below md show all three.
const team = (
  n: number,
  spend: number,
  extra: { requests?: number; tokens?: number } = {},
) => ({
  litellmTeamId: `ll-${n}`,
  alias: `Team ${n}`,
  spend,
  maxBudget: null,
  memberCount: 1,
  linkedAppTeam: null,
  ...extra,
});
const orgWith = (
  spend: number,
  litellmTeams: ReturnType<typeof team>[],
): typeof ORG_OC1 => ({
  ...ORG_OC1,
  totals: { ...ORG_OC1.totals, spend },
  litellmTeams,
});

function cellOf(table: HTMLElement, row: string, header: string) {
  const heads = within(table).getAllByRole("columnheader");
  const index = heads.findIndex((h) => h.textContent?.trim() === header);
  const tr = within(table).getByRole("row", { name: new RegExp(row) });
  return Array.from(tr.querySelectorAll("th,td"))[index] as HTMLElement;
}

describe("OrganisationSection -- OC2 teams table (T-OC12)", () => {
  it("T-OC12: Share is the team's part of the total spend with one decimal and a percent sign; Requests and Tokens are grouped integers", async () => {
    stub(() =>
      apiResponse({
        data: orgWith(100, [
          team(1, 50, { requests: 1234, tokens: 5_000_000 }),
          team(2, 30, { requests: 10, tokens: 20 }),
          team(3, 20),
        ]),
      }),
    );
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(cellOf(table, "Team 1", "Share")).toHaveTextContent("50.0%");
    expect(cellOf(table, "Team 2", "Share")).toHaveTextContent("30.0%");
    expect(cellOf(table, "Team 1", "Requests")).toHaveTextContent("1,234");
    expect(cellOf(table, "Team 1", "Tokens")).toHaveTextContent("5,000,000");
    // Absent figures read "—", never 0.
    expect(cellOf(table, "Team 3", "Requests")).toHaveTextContent("—");
    expect(cellOf(table, "Team 3", "Tokens")).toHaveTextContent("—");
  });

  it("T-OC12: the Share column sums to 100 % within rounding (thirds)", async () => {
    stub(() =>
      apiResponse({ data: orgWith(3, [team(1, 1), team(2, 1), team(3, 1)]) }),
    );
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    const shares = [1, 2, 3].map((n) =>
      Number(cellOf(table, `Team ${n}`, "Share").textContent?.replace("%", "")),
    );
    expect(shares.every((s) => s === 33.3)).toBe(true);
    expect(
      Math.abs(shares.reduce((a, b) => a + b, 0) - 100),
    ).toBeLessThanOrEqual(0.05 * shares.length);
  });

  it("T-OC12: Share is '—' for every team when the total spend is 0, with no NaN or Infinity", async () => {
    stub(() => apiResponse({ data: orgWith(0, [team(1, 0), team(2, 0)]) }));
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    for (const n of [1, 2]) {
      const share = cellOf(table, `Team ${n}`, "Share");
      expect(share).toHaveTextContent("—");
      expect(share).not.toHaveTextContent(/NaN|Infinity|%/);
    }
  });

  it("T-OC12: the Share bar is decorative (aria-hidden)", async () => {
    stub(() => apiResponse({ data: orgWith(100, [team(1, 50)]) }));
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    const bar = cellOf(table, "Team 1", "Share").querySelector(
      '[aria-hidden="true"]',
    );
    expect(bar).not.toBeNull();
  });

  it("T-OC12: the Requests and Tokens header and cells carry hidden lg:table-cell; Share does not", async () => {
    stub(() =>
      apiResponse({
        data: orgWith(100, [team(1, 50, { requests: 1, tokens: 2 })]),
      }),
    );
    renderSection();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    for (const header of ["Requests", "Tokens"]) {
      const head = within(table).getByRole("columnheader", { name: header });
      expect(head).toHaveClass("hidden", "lg:table-cell");
      expect(cellOf(table, "Team 1", header)).toHaveClass(
        "hidden",
        "lg:table-cell",
      );
    }
    expect(
      within(table).getByRole("columnheader", { name: "Share" }),
    ).not.toHaveClass("hidden");
  });

  describe("in the card layout (below md)", () => {
    const originalWidth = window.innerWidth;
    beforeEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 375,
      });
    });
    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
      });
    });

    it("T-OC12: each card shows Share, Requests and Tokens", async () => {
      stub(() =>
        apiResponse({
          data: orgWith(100, [
            team(1, 50, { requests: 1234, tokens: 5_000_000 }),
          ]),
        }),
      );
      renderSection();
      const cards = await screen.findByRole("list", { name: "LiteLLM teams" });
      const card = within(cards).getAllByRole("listitem")[0]!;
      for (const term of ["Share", "Requests", "Tokens"]) {
        expect(within(card).getByText(term)).toBeInTheDocument();
      }
      expect(card).toHaveTextContent("50.0%");
      expect(card).toHaveTextContent("1,234");
      expect(card).toHaveTextContent("5,000,000");
    });
  });
});

// Design System -- Section states (unit P5S2; T-P5S1, T-P5S2, T-P5S3), Rule
// 60.17 (a failed read is never an empty state): the Organisation read's
// failure is the section's "Couldn't load organisation." with Retry; Retry
// runs the read again; no team is the shared EmptyState, "not configured" is
// neutral (Rule 20.9 spirit; LD37).
describe("OrganisationSection section states (T-P5S1..T-P5S3)", () => {
  function failThenSucceed() {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls += 1;
        return Promise.resolve(
          calls === 1
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : apiResponse({ data: ORG }),
        );
      }),
    );
    return () => calls;
  }

  it('T-P5S1: a failing read shows "Couldn\'t load organisation." with Retry, not an empty state', async () => {
    stub(() => apiError(500, "INTERNAL_ERROR", "boom"));
    renderSection();
    expect(
      await screen.findByText("Couldn't load organisation."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Organisation" })).toBeTruthy();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("T-P5S2: Retry runs the read again and the section then renders", async () => {
    const calls = failThenSucceed();
    renderSection();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("table", { name: "LiteLLM teams" }),
    ).toBeInTheDocument();
    expect(calls()).toBe(2);
  });

  it("T-P5S3: configured with no LiteLLM team is the EmptyState, not an error or a blank", async () => {
    stub(() =>
      apiResponse({
        data: { ...ORG, litellmTeams: [], totals: { spend: 0 }, daily: [] },
      }),
    );
    renderSection();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      /no teams/i,
    );
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
  });

  it("T-P5S4 / LD37: 'LiteLLM not configured' stays a neutral message, never an error", async () => {
    stub(() =>
      apiResponse({
        data: { ...ORG, configured: false, litellmTeams: [], daily: [] },
      }),
    );
    renderSection();
    expect(
      await screen.findByText(/LiteLLM not configured/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// Sources: Design System -- "Sorting the Organisation tables (unit OS1)",
// OS-D2 (header keys teamsSort / teamsDir; a first click ascending, a second
// descending; no or unknown key = the route's order), OS-D3 (text without
// case and natural numbers; a missing value last both ways; "No limit" above
// every amount), OS-D5 (cards follow the URL's order); T-OS2, T-OS6.
// Keys: alias, spend, share, requests, tokens, budget, members, appTeam.
const OS_TEAMS = [
  {
    ...team(1, 30, { requests: 5, tokens: 500 }),
    alias: "beta",
    memberCount: 2,
    linkedAppTeam: { teamId: "t-z", teamName: "Zed" },
  },
  {
    ...team(2, 10, { tokens: 100 }),
    alias: "Alpha 10",
    maxBudget: 100,
    memberCount: 9,
  },
  {
    ...team(3, 20, { requests: 50 }),
    alias: "alpha 2",
    maxBudget: 50,
    memberCount: 1,
    linkedAppTeam: { teamId: "t-a", teamName: "Acme" },
  },
];
const ROUTE_ORDER = ["beta", "Alpha 10", "alpha 2"];

function renderOs(
  searchParams: Record<string, string> = {},
  onUrlUpdate?: OnUrlUpdateFunction,
) {
  stub(() =>
    apiResponse({
      data: {
        ...ORG_OC1,
        totals: { ...ORG_OC1.totals, spend: 60 },
        litellmTeams: OS_TEAMS,
      },
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  return renderWithProviders(
    <LiteLLMSection title="Organisation" reported>
      <OrganisationSection />
    </LiteLLMSection>,
    { searchParams, ...(onUrlUpdate ? { onUrlUpdate } : {}) },
  );
}

const teamOrder = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0]?.textContent?.trim());
const cardOrder = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((li) => within(li).getAllByRole("link")[0]?.textContent?.trim());

describe("OrganisationSection -- sorting the LiteLLM teams table (T-OS2)", () => {
  it("T-OS2: with no parameters the rows are in the route's order", async () => {
    renderOs();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(teamOrder(table)).toEqual(ROUTE_ORDER);
  });

  it("T-OS2: an unknown teamsSort gives the route's order, and sort / dir are not this table's", async () => {
    renderOs({
      teamsSort: "bogus",
      teamsDir: "desc",
      sort: "spend",
      dir: "asc",
    });
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(teamOrder(table)).toEqual(ROUTE_ORDER);
  });

  it("T-OS2: teamsSort and teamsDir in the URL restore the order and aria-sort", async () => {
    renderOs({ teamsSort: "spend", teamsDir: "desc" });
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(teamOrder(table)).toEqual(["beta", "alpha 2", "Alpha 10"]);
    expect(
      within(table).getByRole("columnheader", { name: "Spend" }),
    ).toHaveAttribute("aria-sort", "descending");
    expect(
      within(table).getByRole("columnheader", { name: "Alias" }),
    ).toHaveAttribute("aria-sort", "none");
  });

  // Each header: first click ascending, second descending (OS-D2). Expected
  // orders follow OS-D3: Requests / Tokens / App team have a missing value
  // that stays last both ways; Budget's null is "No limit", above every amount.
  it.each([
    ["Alias", "alias", ["alpha 2", "Alpha 10", "beta"]],
    ["Spend", "spend", ["Alpha 10", "alpha 2", "beta"]],
    ["Share", "share", ["Alpha 10", "alpha 2", "beta"]],
    ["Requests", "requests", ["beta", "alpha 2", "Alpha 10"]],
    ["Tokens", "tokens", ["Alpha 10", "beta", "alpha 2"]],
    ["Budget", "budget", ["alpha 2", "Alpha 10", "beta"]],
    ["Members", "members", ["alpha 2", "beta", "Alpha 10"]],
    ["App team", "appTeam", ["alpha 2", "beta", "Alpha 10"]],
  ] as const)(
    "T-OS2: the %s header sorts ascending, then descending, with aria-sort and teamsSort / teamsDir",
    async (name, key, asc) => {
      const updates = vi.fn();
      renderOs({}, updates);
      const table = await screen.findByRole("table", { name: "LiteLLM teams" });
      const head = within(table).getByRole("columnheader", { name });
      const user = userEvent.setup();
      await user.click(within(head).getByRole("button", { name }));
      expect(head).toHaveAttribute("aria-sort", "ascending");
      expect(teamOrder(table)).toEqual(asc);
      let params = updates.mock.lastCall?.[0].searchParams as URLSearchParams;
      expect(params.get("teamsSort")).toBe(key);
      expect(params.get("teamsDir")).toBe("asc");
      expect(params.has("sort")).toBe(false);

      await user.click(within(head).getByRole("button", { name }));
      expect(head).toHaveAttribute("aria-sort", "descending");
      params = updates.mock.lastCall?.[0].searchParams as URLSearchParams;
      expect(params.get("teamsDir")).toBe("desc");
      // A missing value stays last in both directions; the rest reverse.
      const missing = {
        requests: "Alpha 10",
        tokens: "alpha 2",
        appTeam: "Alpha 10",
      }[key as string];
      const reversed = [...asc].reverse();
      const expected = missing
        ? [...reversed.filter((n) => n !== missing), missing]
        : reversed;
      expect(teamOrder(table)).toEqual(expected);
    },
  );

  it("T-OS2: a right-aligned numeric header stays right-aligned and the lg-only columns keep their hidden class", async () => {
    renderOs();
    const table = await screen.findByRole("table", { name: "LiteLLM teams" });
    expect(
      within(table).getByRole("columnheader", { name: "Spend" }),
    ).toHaveClass("text-right");
    expect(
      within(table).getByRole("columnheader", { name: "Requests" }),
    ).toHaveClass("hidden", "lg:table-cell", "text-right");
  });

  describe("in the card layout (below md; T-OS6)", () => {
    const originalWidth = window.innerWidth;
    beforeEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 375,
      });
    });
    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
      });
    });

    it("T-OS6: the team cards follow the URL's order and carry no sort control", async () => {
      renderOs({ teamsSort: "spend", teamsDir: "asc" });
      const list = await screen.findByRole("list", { name: "LiteLLM teams" });
      expect(cardOrder(list)).toEqual(["Alpha 10", "alpha 2", "beta"]);
      expect(screen.queryByRole("columnheader")).toBeNull();
      expect(within(list).queryByRole("button")).toBeNull();
    });

    it("T-OS6: with no parameters the cards are in the route's order", async () => {
      renderOs();
      const list = await screen.findByRole("list", { name: "LiteLLM teams" });
      expect(cardOrder(list)).toEqual(ROUTE_ORDER);
    });
  });
});
