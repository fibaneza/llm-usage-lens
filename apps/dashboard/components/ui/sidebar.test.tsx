import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Source: docs/specs/2026-11-10-access-control.md - BP-D12 and T40 (the one
// client-side cookie, sidebar_state, gets path=<prefix> when a base path is
// set so it is not sent to the other application on a shared host); without a
// prefix it stays path=/. Test of unit BP (components/ui/sidebar.tsx).
async function toggleAndCaptureCookie(prefix: string): Promise<string> {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_BASE_PATH", prefix);
  const { SidebarProvider } = await import("./sidebar");
  const written: string[] = [];
  vi.spyOn(document, "cookie", "set").mockImplementation((value) => {
    written.push(value);
  });
  render(
    <SidebarProvider>
      <div />
    </SidebarProvider>,
  );
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  const cookie = written.find((c) => c.startsWith("sidebar_state="));
  if (cookie === undefined) throw new Error("sidebar_state was not written");
  return cookie;
}

describe("sidebar_state cookie path (BP-D12, T40)", () => {
  it("is scoped to the base path when one is set", async () => {
    const cookie = await toggleAndCaptureCookie("/llm-lens");
    expect(cookie).toMatch(/;\s*path=\/llm-lens(;|$)/);
  });

  it("stays path=/ without a base path", async () => {
    const cookie = await toggleAndCaptureCookie("");
    expect(cookie).toMatch(/;\s*path=\/(;|$)/);
  });
});

// Design System - Accessibility audit, FU1-D2 (T-FU1-4; WCAG 1.3.1, axe
// landmark-banner-is-top-level): the inset is a plain div, never a <main>, so
// the top bar rendered inside it is a top-level banner. The page owns the one
// <main> (app/dashboard/layout.tsx).
describe("SidebarInset (T-FU1-4, FU1-D2)", () => {
  it("renders a div with data-slot=sidebar-inset and no main landmark", async () => {
    vi.resetModules();
    const { SidebarInset, SidebarProvider } = await import("./sidebar");
    const { container } = render(
      <SidebarProvider>
        <SidebarInset>
          <header>Top bar</header>
        </SidebarInset>
      </SidebarProvider>,
    );
    const inset = container.querySelector('[data-slot="sidebar-inset"]');
    expect(inset?.tagName).toBe("DIV");
    expect(container.querySelector("main")).toBeNull();
    expect(inset?.querySelector(":scope > header")).not.toBeNull();
  });
});
