import { expect } from "vitest";

// Design System - "Layout defects on small and medium screens (unit RV1)",
// RV-D7 and T-RV9: from md up a row action is an icon button that keeps the
// accessible name its text button had, carries a tooltip naming the action
// (a native `title` equal to the old visible text), keeps that text for
// assistive technology and the existing text queries in an `sr-only` span, and
// sits in a group that never wraps. jsdom has no layout, so the group is
// observed by its class (`flex-nowrap`), the same classes the sweep measures.

export function expectIconAction(button: HTMLElement, text: string): void {
  expect(button.querySelector("svg"), `${text}: icon`).not.toBeNull();
  expect(button, `${text}: tooltip`).toHaveAttribute("title", text);
  const hidden = button.querySelector(".sr-only");
  expect(hidden, `${text}: sr-only text`).not.toBeNull();
  expect(hidden).toHaveTextContent(text);
  expect(button.textContent?.trim(), `${text}: no visible text`).toBe(text);
}

export function expectActionsOnOneLine(button: HTMLElement): void {
  const cell = button.closest("td,li");
  expect(cell, "actions sit in a table cell or card").not.toBeNull();
  const group = button.closest(".flex-nowrap");
  expect(group, "actions group is flex-nowrap").not.toBeNull();
  expect(cell?.contains(group)).toBe(true);
  expect(cell?.querySelector(".flex-wrap"), "no wrapping group").toBeNull();
}
