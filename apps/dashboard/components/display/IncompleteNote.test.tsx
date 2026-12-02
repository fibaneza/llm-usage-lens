import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { IncompleteNote } from "./IncompleteNote";

// Design System -- Price missing (unit PM1), PM-D2 / T-PM4: a sum that leaves
// out priced-less models says "incomplete" and the count, with text and an
// icon, never colour alone; with count 0 nothing is added.
describe("IncompleteNote (PM-D2, T-PM4)", () => {
  it("shows an icon, the word 'incomplete' and '1 model has no price today' for one model", () => {
    const { container } = render(<IncompleteNote count={1} />);

    expect(screen.getByText("incomplete")).toBeVisible();
    expect(screen.getByText("1 model has no price today")).toBeVisible();
    expect(container.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("pluralises the count: '3 models have no price today'", () => {
    render(<IncompleteNote count={3} />);

    expect(screen.getByText("incomplete")).toBeVisible();
    expect(screen.getByText("3 models have no price today")).toBeVisible();
  });

  it("renders nothing for a count of 0", () => {
    const { container } = render(<IncompleteNote count={0} />);

    expect(container).toBeEmptyDOMElement();
  });
});
