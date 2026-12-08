import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Calendar } from "./calendar";

// Design System - Accessibility audit (unit P5A), F3 and WCAG 2.5.3 (Label in
// Name): a day button's accessible name begins with its visible day number and
// still carries the full date.
describe("Calendar day buttons", () => {
  it("name each day starting with the visible day number, then the full date", () => {
    render(
      <Calendar mode="single" month={new Date(2026, 10, 1)} showOutsideDays={false} />,
    );

    const day = screen.getByRole("button", {
      name: /^29, Sunday, November 29th, 2026/,
    });
    expect(day).toHaveTextContent(/^29$/);
    for (const button of screen.getAllByRole("gridcell").flatMap((cell) => [
      ...cell.querySelectorAll("button"),
    ])) {
      const visible = (button.textContent ?? "").trim();
      expect(button.getAttribute("aria-label")?.startsWith(`${visible},`)).toBe(
        true,
      );
    }
  });

  it("appends 'selected' to the selected day's name", () => {
    render(
      <Calendar
        mode="single"
        month={new Date(2026, 10, 1)}
        selected={new Date(2026, 10, 29)}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "29, Sunday, November 29th, 2026, selected",
      }),
    ).toBeInTheDocument();
  });
});
