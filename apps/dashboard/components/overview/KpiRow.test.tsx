import { afterEach, describe, it, vi } from "vitest";

import { apiResponse, overviewFixture, stubApi } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";
import {
  costFor,
  expectNoDeltaWhileCurrentHeld,
  FIRST,
} from "@/test/support/range-switch";

import { KpiRow } from "./KpiRow";

// Source: implementation-phases Performance and caching, T-PF2-3 (reviewer
// blocker B2); Design System — Caching Strategy, "PERF-2 agent decisions": a
// change badge uses the previous period only when neither the current nor the
// previous read is placeholder data.
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("KpiRow — placeholder data (T-PF2-3)", () => {
  it("T-PF2-3: shows no Total Cost delta while the current range is placeholder and only the previous range has resolved", async () => {
    stubApi({
      overview: (url) =>
        apiResponse({ data: overviewFixture({ totalCost: costFor(url) }) }),
    });
    const ui = (range: typeof FIRST) => <KpiRow range={range} />;
    const view = renderWithProviders(ui(FIRST));
    await expectNoDeltaWhileCurrentHeld(view, ui, "/api/overview");
  });
});
