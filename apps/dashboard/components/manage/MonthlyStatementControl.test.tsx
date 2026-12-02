import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/support/render-providers";

import { MonthlyStatementControl } from "./MonthlyStatementControl";

// Source: docs/specs/2026-11-10-litellm.md - "Monthly statement (L8)", UI (a
// Monthly statement control on Management -> Team: a NativeSelect of the last
// 12 months with a visible label and a Download CSV button), Route (month
// YYYY-MM); test T-L8-8; Design System - NativeSelect, accessibility (visible
// label). Who sees the control is the page's job (page.test.tsx, T-L8-8);
// this file covers the control itself. Rule 60.24a: one layer per behaviour.
//
// Contract for the developer (components/manage/MonthlyStatementControl.tsx):
//   <MonthlyStatementControl currentMonth="2026-12" /> (no props; "use client" or server-safe). A
//   labelled <NativeSelect> (visible label "Monthly statement" or "Month") with
//   12 options: the current UTC month and the 11 before it, newest first,
//   option value YYYY-MM. The default is last month (the usual finance
//   download). Beside it a link named "Download CSV" whose href ends with
//   /api/finance/statement?month=<selected value>; changing the select updates it.
describe("MonthlyStatementControl (T-L8-8)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T10:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("has a visible label for the month select", () => {
    renderWithProviders(<MonthlyStatementControl currentMonth="2026-12" />);
    const select = screen.getByRole("combobox", { name: /month/i });
    expect(select).toBeVisible();
    const id = select.getAttribute("id");
    expect(id).toBeTruthy();
    expect(document.querySelector(`label[for="${id}"]`)).toBeVisible();
  });

  it("lists the last 12 months, the current one first, with YYYY-MM values", () => {
    renderWithProviders(<MonthlyStatementControl currentMonth="2026-12" />);
    const options = within(
      screen.getByRole("combobox", { name: /month/i }),
    ).getAllByRole("option");
    expect(options.map((o) => o.getAttribute("value"))).toEqual([
      "2026-12",
      "2026-11",
      "2026-10",
      "2026-09",
      "2026-08",
      "2026-07",
      "2026-06",
      "2026-05",
      "2026-04",
      "2026-03",
      "2026-02",
      "2026-01",
    ]);
  });

  it("offers a Download CSV link to the statement route for last month by default", () => {
    renderWithProviders(<MonthlyStatementControl currentMonth="2026-12" />);
    const link = screen.getByRole("link", { name: /download csv/i });
    expect(link.getAttribute("href")).toMatch(
      /\/api\/finance\/statement\?month=2026-11$/,
    );
  });

  it("points the link at the month the person picks", async () => {
    const user = userEvent.setup();
    renderWithProviders(<MonthlyStatementControl currentMonth="2026-12" />);
    await user.selectOptions(
      screen.getByRole("combobox", { name: /month/i }),
      "2026-03",
    );
    expect(
      screen.getByRole("link", { name: /download csv/i }).getAttribute("href"),
    ).toMatch(/\/api\/finance\/statement\?month=2026-03$/);
  });

  it("rolls the list over a year end (January lists the December before)", () => {
    renderWithProviders(<MonthlyStatementControl currentMonth="2027-01" />);
    const values = within(screen.getByRole("combobox", { name: /month/i }))
      .getAllByRole("option")
      .map((o) => o.getAttribute("value"));
    expect(values[0]).toBe("2027-01");
    expect(values[1]).toBe("2026-12");
    expect(values[11]).toBe("2026-02");
  });

  // L8 review round 1 (docs/specs/2026-11-10-litellm.md, Route: the month is a
  // UTC calendar month; the server decides what "now" is, so the list cannot
  // disagree with the route's 400 on a skewed browser clock). Assumed seam:
  // the required prop `currentMonth` ("YYYY-MM", UTC) from the page.
  it("builds the 12 options from the server-provided month, not the browser clock", () => {
    vi.setSystemTime(new Date("2027-05-20T10:00:00.000Z")); // a skewed browser
    renderWithProviders(<MonthlyStatementControl currentMonth="2026-11" />);
    const values = within(screen.getByRole("combobox", { name: /month/i }))
      .getAllByRole("option")
      .map((o) => o.getAttribute("value"));
    expect(values).toHaveLength(12);
    expect(values[0]).toBe("2026-11");
    expect(values[11]).toBe("2025-12");
    expect(
      screen.getByRole("link", { name: /download csv/i }).getAttribute("href"),
    ).toMatch(/\/api\/finance\/statement\?month=2026-10$/);
  });
});
