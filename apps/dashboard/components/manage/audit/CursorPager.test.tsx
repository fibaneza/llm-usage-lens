import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { CursorPager } from "./CursorPager";

// Source: Design System - "Audit, round 4" (unit AD1, T-AD4): under the App
// table, Previous and Next with "Rows a-b" (no total: the cursor read has none);
// when a search stops at its scan limit the foot reads "Searched to <day>" with
// Continue; below md the controls wrap and targets are 44px
// (`max-md:min-h-touch` on the shared Button, Design System - Layout).
//
// Contract (components/manage/audit/CursorPager.tsx, "use client"), presentational:
//   props { firstRow: number; lastRow: number; hasPrevious: boolean;
//     hasNext: boolean; onPrevious(): void; onNext(): void;
//     searchedTo?: string; onContinue?(): void; busy?: boolean }
//   The caller owns the cursor trail; rows are 1-based and inclusive.
function setup(over: Partial<ComponentProps<typeof CursorPager>> = {}) {
  const onPrevious = vi.fn();
  const onNext = vi.fn();
  const onContinue = vi.fn();
  render(
    <CursorPager
      firstRow={1}
      lastRow={50}
      hasPrevious={false}
      hasNext
      onPrevious={onPrevious}
      onNext={onNext}
      onContinue={onContinue}
      {...over}
    />,
  );
  return { onPrevious, onNext, onContinue };
}

describe("CursorPager (T-AD4)", () => {
  it("shows 'Rows a-b' with Previous disabled on the first page", () => {
    setup();
    expect(screen.getByText("Rows 1–50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeEnabled();
  });

  it("disables Next on the last page and enables Previous", () => {
    setup({ firstRow: 51, lastRow: 70, hasPrevious: true, hasNext: false });
    expect(screen.getByText("Rows 51–70")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
  });

  it("calls onNext and onPrevious", async () => {
    const { onPrevious, onNext } = setup({ hasPrevious: true });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /next/i }));
    await user.click(screen.getByRole("button", { name: /previous/i }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrevious).toHaveBeenCalledTimes(1);
  });

  it("shows no total and no Searched-to foot without searchedTo", () => {
    setup();
    expect(screen.queryByText(/ of \d+/)).toBeNull();
    expect(screen.queryByText(/searched to/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("T-AD4: 'Searched to <day>' with Continue when the scan limit stopped the search", async () => {
    const { onContinue } = setup({ searchedTo: "2026-10-02" });
    expect(screen.getByText("Searched to 2026-10-02")).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("disables the buttons while a page is loading", () => {
    setup({ hasPrevious: true, searchedTo: "2026-10-02", busy: true });
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("T-AD4: the controls wrap and every button reaches the 44px touch floor below md", () => {
    setup({ hasPrevious: true, searchedTo: "2026-10-02" });
    for (const name of [/previous/i, /next/i, "Continue"]) {
      expect(screen.getByRole("button", { name }).className).toContain(
        "max-md:min-h-touch",
      );
    }
    expect(screen.getByRole("navigation").className).toContain("flex-wrap");
  });
});
