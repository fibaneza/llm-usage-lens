import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DateRangePicker } from "@/components/filters/DateRangePicker";
import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import { couldntLoad } from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";

import { MeContent } from "./MeContent";

// Design System - Section states (unit P5S1), T-P5S2: a new date range clears
// a failed section without a Retry click. "Your access" shows the caller's own
// reset count for the URL range (LiteLLM spec - MG-D9, MG-D10), so its
// boundary must reset when the range changes (its resetKeys carry the range).
// The Combined card is replaced here: two sibling Suspense boundaries
// (CombinedMeCard, MyUsageContent) suspending on new query keys inside act()
// re-suspend forever, as act flushes synchronously and the fetches never
// resolve. A test-harness artifact (not a production loop); outside act it
// does not happen.
vi.mock("@/components/litellm/combined/CombinedMeCard", () => ({
  CombinedMeCard: () => null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const ME = {
  oid: "oid-1",
  email: "a1@company.com",
  roles: ["internal-viewer"],
  usageIdentities: ["a1@company.com"],
  global: false,
  memberTeamId: "team-a",
  memberTeamVisible: true,
  teamScopes: [] as string[],
  departmentScopes: [] as string[],
};
const EMPTY_USAGE = {
  totals: { cost: 0, inputTokens: 0, outputTokens: 0, invocations: 0 },
  daily: [],
  byModel: [],
};

describe("MeContent section states (T-P5S2)", () => {
  it("T-P5S2: a new date range clears a failed 'your access' section without a Retry click", async () => {
    let meCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input), "http://localhost");
        if (pathname === "/api/me") {
          meCalls += 1;
          return meCalls === 1 ? apiError(500) : apiResponse({ data: ME });
        }
        if (pathname === "/api/me/usage") {
          return apiResponse({ data: EMPTY_USAGE });
        }
        if (pathname === "/api/litellm/me") {
          return apiResponse({
            data: { linked: false, teams: [], enabledOperations: [] },
          });
        }
        return apiError(404, "NOT_FOUND", "unexpected");
      }),
    );
    renderWithProviders(
      <>
        <DateRangePicker />
        <MeContent />
      </>,
      { searchParams: { dateFrom: "2026-01-11", dateTo: "2026-01-20" } },
    );
    await screen.findByText(couldntLoad("your access"));

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /7d — last 7 days/i }));

    await waitFor(() =>
      expect(screen.queryByText(couldntLoad("your access"))).toBeNull(),
    );
  });
});
