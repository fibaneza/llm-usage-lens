import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { PriceMissing } from "./PriceMissing";

// Design System -- Price missing (unit PM1), PM-D1 / T-PM3: one model's cell,
// row or KPI shows the text "Price missing" with a FieldHelp, never `$0.00`.
const HELP =
  "No list price is recorded for this model yet. The cost appears once Cost Explorer reports it.";

describe("PriceMissing (PM-D1, T-PM3)", () => {
  it("shows the text 'Price missing' and never a dollar amount", () => {
    const { container } = render(<PriceMissing />);

    expect(screen.getByText("Price missing")).toBeVisible();
    expect(container).not.toHaveTextContent("$");
  });

  it("carries a FieldHelp 'About price missing' that opens the explanation on a click", async () => {
    render(<PriceMissing />);
    const help = screen.getByRole("button", { name: "About price missing" });

    expect(screen.queryByText(HELP)).toBeNull();
    await userEvent.setup().click(help);

    expect(await screen.findByText(HELP)).toBeVisible();
  });
});
