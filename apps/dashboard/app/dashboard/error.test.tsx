import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import DashboardError from "./error";

// Source: Design System - Route-level states (unit UI1), T-UI1-2: an Alert
// titled "Something went wrong", the line "The page could not be loaded.", and
// "Try again" calls reset(); the error's message is never rendered.
describe("app/dashboard/error.tsx (T-UI1-2)", () => {
  it("renders the fixed text and never the error message", () => {
    const error = Object.assign(new Error("secret db failure"), {
      digest: "d1",
    });
    render(<DashboardError error={error} reset={vi.fn()} />);
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(
      screen.getByText("The page could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/secret db failure/)).not.toBeInTheDocument();
  });

  it("Try again calls reset", async () => {
    const reset = vi.fn();
    render(<DashboardError error={new Error("x")} reset={reset} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
