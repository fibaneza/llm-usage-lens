import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  apiError,
  apiResponse,
  stubApi,
  teamRowFixture,
  teamsBody,
} from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { TagCoverage } from "./TagCoverage";

// Source: implementation-phases Phase 4.9b -- TG-D1 (reuses GET /api/teams;
// rows carry taggedTokens / totalTokens, already scope-filtered), TG-D2 (the
// 30d preset range, shown as a label; no range control), TG-D3 (No usage, not
// 0%); design-system Settings page -- Tag coverage (one TagCoverageBar per
// team, sorted by totalTokens descending); Rules 40.4 / 60.12. Module under
// test: `components/settings/TagCoverage.tsx` <TagCoverage /> (client, no
// props, reads `/api/teams?dateFrom&dateTo` through `useTeams`).
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TagCoverage", () => {
  it("TG-D1/TG-D2: renders one meter per team, sorted by totalTokens descending, from the 30d range", async () => {
    const api = stubApi({
      teams: () =>
        apiResponse(
          teamsBody([
            teamRowFixture({
              teamId: "t-small",
              teamName: "Small",
              taggedTokens: 50,
              totalTokens: 100,
            }),
            teamRowFixture({
              teamId: "t-big",
              teamName: "Big",
              taggedTokens: 900,
              totalTokens: 1000,
            }),
            teamRowFixture({
              teamId: "t-mid",
              teamName: "Mid",
              taggedTokens: 100,
              totalTokens: 500,
            }),
          ]),
        ),
    });
    renderWithProviders(<TagCoverage />);

    const meters = await screen.findAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-label") ?? "")).toEqual([
      expect.stringContaining("Big"),
      expect.stringContaining("Mid"),
      expect.stringContaining("Small"),
    ]);
    expect(meters.map((m) => m.getAttribute("aria-valuenow"))).toEqual([
      "90",
      "20",
      "50",
    ]);

    const [req] = api.teamsRequests();
    expect(req).toBeDefined();
    if (!req) throw new Error("no teams request recorded");
    const from = req.searchParams.get("dateFrom");
    const to = req.searchParams.get("dateTo");
    expect(from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const days =
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000 +
      1;
    expect(days).toBe(30);
  });

  // Design System -- Settings page, Tag coverage: ties in totalTokens keep a
  // stable order, teamName ascending.
  it("TG-D1: teams tied on totalTokens sort by teamName ascending", async () => {
    stubApi({
      teams: () =>
        apiResponse(
          teamsBody([
            teamRowFixture({
              teamId: "t-z",
              teamName: "Zulu",
              taggedTokens: 1,
              totalTokens: 100,
            }),
            teamRowFixture({
              teamId: "t-a",
              teamName: "Alpha",
              taggedTokens: 2,
              totalTokens: 100,
            }),
            teamRowFixture({
              teamId: "t-m",
              teamName: "Mike",
              taggedTokens: 3,
              totalTokens: 100,
            }),
          ]),
        ),
    });
    renderWithProviders(<TagCoverage />);
    const meters = await screen.findAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-label") ?? "")).toEqual([
      expect.stringContaining("Alpha"),
      expect.stringContaining("Mike"),
      expect.stringContaining("Zulu"),
    ]);
  });

  it("TG-D2: shows the range as a UTC label", async () => {
    stubApi({
      teams: () =>
        apiResponse(
          teamsBody([teamRowFixture({ teamId: "a", teamName: "A" })]),
        ),
    });
    renderWithProviders(<TagCoverage />);
    await screen.findByRole("meter");
    expect(screen.getByText(/last 30 days/i)).toBeInTheDocument();
    expect(screen.getByText(/UTC/)).toBeInTheDocument();
  });

  it("TG-D3: a team with no usage is listed as No usage, not as a meter", async () => {
    stubApi({
      teams: () =>
        apiResponse(
          teamsBody([
            teamRowFixture({
              teamId: "a",
              teamName: "Active",
              taggedTokens: 5,
              totalTokens: 10,
            }),
            teamRowFixture({
              teamId: "i",
              teamName: "Idle",
              taggedTokens: 0,
              totalTokens: 0,
            }),
          ]),
        ),
    });
    renderWithProviders(<TagCoverage />);
    await screen.findByRole("meter");
    expect(screen.getAllByRole("meter")).toHaveLength(1);
    expect(screen.getByText("Idle")).toBeInTheDocument();
    expect(screen.getByText("No usage")).toBeInTheDocument();
  });

  it("shows an empty state when the caller sees no teams", async () => {
    stubApi({ teams: () => apiResponse(teamsBody([])) });
    renderWithProviders(<TagCoverage />);
    expect(await screen.findByText(/no teams/i)).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("Rules 40.4/60.12: a failed read is Couldn't load with Retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubApi({ teams: () => apiError(500, "INTERNAL_ERROR", "boom") });
    renderWithProviders(<TagCoverage />);
    expect(await screen.findByText(/Couldn't load/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
