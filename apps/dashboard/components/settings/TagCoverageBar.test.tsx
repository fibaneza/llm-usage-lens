import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TagCoverageBar } from "./TagCoverageBar";

// Source: design-system -- component inventory `TagCoverageBar` (Phase 4.9b,
// 2026-12-15): role="meter", aria-valuenow the whole-number percentage, the
// team name as its label, the percentage printed; implementation-phases TG-D3
// (taggedTokens / totalTokens rounded down; totalTokens 0 is "No usage", never
// 0%). Module under test: `components/settings/TagCoverageBar.tsx`
// <TagCoverageBar teamName taggedTokens totalTokens />.
describe("TagCoverageBar", () => {
  it("renders a meter labelled by the team name with the printed percentage", () => {
    render(
      <TagCoverageBar
        teamName="Payments"
        taggedTokens={750}
        totalTokens={1000}
      />,
    );
    const meter = screen.getByRole("meter", { name: /Payments/ });
    expect(meter).toHaveAttribute("aria-valuenow", "75");
    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("TG-D3: rounds down, so 99.6% reads 99% and never 100%", () => {
    render(
      <TagCoverageBar
        teamName="Ledger"
        taggedTokens={996}
        totalTokens={1000}
      />,
    );
    expect(screen.getByRole("meter", { name: /Ledger/ })).toHaveAttribute(
      "aria-valuenow",
      "99",
    );
    expect(screen.getByText("99%")).toBeInTheDocument();
    expect(screen.queryByText("100%")).toBeNull();
  });

  it("TG-D3: fully tagged is 100% and fully untagged is 0%", () => {
    const { rerender } = render(
      <TagCoverageBar teamName="A" taggedTokens={10} totalTokens={10} />,
    );
    expect(screen.getByRole("meter", { name: /A/ })).toHaveAttribute(
      "aria-valuenow",
      "100",
    );
    rerender(<TagCoverageBar teamName="A" taggedTokens={0} totalTokens={10} />);
    expect(screen.getByRole("meter", { name: /A/ })).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    expect(screen.getByText("0%")).toBeInTheDocument();
  });

  it("TG-D3: totalTokens 0 shows 'No usage' with no meter and no percentage", () => {
    render(<TagCoverageBar teamName="Idle" taggedTokens={0} totalTokens={0} />);
    expect(screen.getByText("Idle")).toBeInTheDocument();
    expect(screen.getByText("No usage")).toBeInTheDocument();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/%/)).toBeNull();
  });
});
