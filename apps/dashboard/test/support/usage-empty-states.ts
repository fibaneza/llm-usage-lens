import { expect } from "vitest";

import { emptyStateTitles } from "./manage-section-states";

// Test-only helpers for the Usage section-state cases (Design System - Section
// states; T-P5S3, T-P5S5; unit P5S1).

// The range clause every ranged Usage empty sentence ends with (T-P5S3: one
// sentence says what is empty and for which range). Days are UTC (Rule 20.1).
export const betweenRange = (range: { dateFrom: string; dateTo: string }) =>
  `between ${range.dateFrom} and ${range.dateTo}`;

// T-P5S5: for a caller with a scope the empty text is that of a truly empty
// list. No empty-state sentence or description may say or imply that rows
// exist outside the caller's scope.
const SCOPE_LEAK =
  /outside|other (teams|departments|users|services)|not (allowed|permitted)|permission|restricted|hidden|no access|only (your|the teams)/i;

export function expectScopeSafeEmptyText(
  root: ParentNode = document.body,
): void {
  const text = Array.from(
    root.querySelectorAll("p.font-semibold.text-foreground"),
  )
    .map((title) => title.parentElement?.textContent ?? "")
    .join(" | ");
  expect(
    emptyStateTitles(root).length,
    "an EmptyState is on screen",
  ).toBeGreaterThan(0);
  expect(text).not.toMatch(SCOPE_LEAK);
}
