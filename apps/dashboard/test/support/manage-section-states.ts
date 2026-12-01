import { expect } from "vitest";

// Test-only helpers for the Management section-state cases (Design System -
// Section states; T-P5S1, T-P5S3, T-P5S5; unit P5S2, G1).

// The title of `EmptyState` (components/display/EmptyState.tsx) is a <p> with
// these classes. A bare muted <p> is not an empty state.
const TITLE = "p.font-semibold.text-foreground";

export function emptyStateTitles(root: ParentNode = document.body): string[] {
  return Array.from(root.querySelectorAll(TITLE)).map(
    (el) => el.textContent?.trim() ?? "",
  );
}

// The empty sentence renders as the EmptyState title, not as a plain <p>.
export function expectEmptyState(
  text: string | RegExp,
  root: ParentNode = document.body,
): void {
  const titles = emptyStateTitles(root);
  const found = titles.some((t) =>
    typeof text === "string" ? t === text : text.test(t),
  );
  expect(
    found,
    `EmptyState title ${String(text)} in [${titles.join(" | ")}]`,
  ).toBe(true);
}

// The section's error state: "Couldn't load <title>." (with a Retry button).
export const couldntLoad = (title: string) => `Couldn't load ${title}.`;
