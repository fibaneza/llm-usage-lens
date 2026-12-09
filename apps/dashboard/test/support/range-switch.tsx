import {
  act,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { expect } from "vitest";

import { previousRange, type DateRange } from "@/lib/date-range";
import { holdFetch } from "@/test/support/fetch-hold";

// Test-only: PERF-2 (T-PF2-3, Design System — Caching Strategy, "PERF-2 agent
// decisions": a change badge compares the current period with the previous one
// only when NEITHER is placeholder data). Two ranges far enough apart that the
// previous period of the second is not the first (nothing cached).
export const FIRST: DateRange = {
  dateFrom: "2026-01-11",
  dateTo: "2026-01-20",
};
export const SECOND: DateRange = {
  dateFrom: "2026-02-11",
  dateTo: "2026-02-20",
};

export const CURRENT_COST = { first: 120, second: 300, previous: 100 } as const;

// First range 120, second 300, any previous period 100: a badge that mixes the
// first range's data with the second range's previous period reads +20%.
export function costFor(url: URL): number {
  const from = url.searchParams.get("dateFrom");
  if (from === FIRST.dateFrom) return CURRENT_COST.first;
  if (from === SECOND.dateFrom) return CURRENT_COST.second;
  return CURRENT_COST.previous;
}

export const deltaBadges = () =>
  screen.queryAllByRole("img", { name: /vs previous period/ });

const timerTick = () => new Promise<void>((r) => setTimeout(r, 0));

const isRange = (url: URL, pathPrefix: string, range: DateRange) =>
  url.pathname.startsWith(pathPrefix) &&
  url.searchParams.get("dateFrom") === range.dateFrom &&
  url.searchParams.get("dateTo") === range.dateTo;

// Renders `ui(FIRST)` (the caller has stubbed the API with `costFor`), waits for
// a badge, switches to SECOND while the current-range request is held and the
// previous-range request resolves, asserts no badge, then releases the current
// request and asserts the badge returns (so the absence was not just "pending").
export async function expectNoDeltaWhileCurrentHeld(
  view: RenderResult,
  ui: (range: DateRange) => ReactElement,
  pathPrefix: string,
): Promise<void> {
  await waitFor(() => expect(deltaBadges().length).toBeGreaterThan(0));

  const current = holdFetch((url) => isRange(url, pathPrefix, SECOND));
  const previous = holdFetch((url) =>
    isRange(url, pathPrefix, previousRange(SECOND)),
  );
  view.rerender(ui(SECOND));
  await current.arrived;
  await previous.arrived;
  await act(async () => {
    previous.release();
    await previous.settled;
    // TanStack Query notifies observers on a zero-delay timer, then React renders.
    await timerTick();
    await timerTick();
    await timerTick();
  });
  expect(deltaBadges()).toHaveLength(0);

  await act(async () => {
    current.release();
    await current.settled;
  });
  await waitFor(() => expect(deltaBadges().length).toBeGreaterThan(0));
}
