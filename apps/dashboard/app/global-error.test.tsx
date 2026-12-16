import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import GlobalError from "./global-error";

// Source: Design System - Route-level states (unit UI1), T-UI1-3: the same
// content as the dashboard error page, with its own <html> and <body>. Rendered
// to static markup because it replaces the root layout.
describe("app/global-error.tsx (T-UI1-3)", () => {
  it("renders its own html and body with the fixed text, not the error message", () => {
    const html = renderToStaticMarkup(
      <GlobalError error={new Error("secret db failure")} reset={vi.fn()} />,
    );
    expect(html).toMatch(/^<html[\s>]/);
    expect(html).toContain("<body");
    expect(html).toContain("Something went wrong");
    expect(html).toContain("The page could not be loaded.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("secret db failure");
  });
});
