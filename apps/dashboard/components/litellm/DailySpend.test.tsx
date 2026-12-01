import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { expectEmptyState } from "@/test/support/manage-section-states";

import { DailySpend } from "./DailySpend";

// Design System - Section states (unit P5S1), T-P5S3: a section that lists
// rows and has none shows an EmptyState, not a bare muted paragraph. This one
// component serves My usage, Team usage and the Management pages, so it is
// proved once here (Rule 60.24a). The title keeps "No daily spend reported"
// so existing text queries still find it; a range may follow it.
describe("DailySpend empty state (T-P5S3)", () => {
  it("T-P5S3: no daily rows render an EmptyState, and the table is absent", () => {
    render(<DailySpend daily={[]} />);

    expectEmptyState(/^No daily spend reported/);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("T-P5S3: with rows it shows the UTC-day table and no empty state", () => {
    render(<DailySpend daily={[{ date: "2026-01-11", spend: 2 }]} />);

    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText(/No daily spend reported/)).toBeNull();
  });
});
