import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PriceMissingChartNote } from "./PriceMissingChartNote";

// Design System -- Price missing (unit PM1), PM-D3 / T-PM5: the chart's note
// says a model with no price has no point.
describe("PriceMissingChartNote (PM-D3, T-PM5)", () => {
  it("says a model with no price today has no point in the chart", () => {
    render(<PriceMissingChartNote />);

    expect(
      screen.getByText(
        "A model with no price today has no point in this chart.",
      ),
    ).toBeVisible();
  });
});
