import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NavScope } from "@/lib/nav";

import { PageTitle } from "./PageTitle";

const mockUsePathname = vi.fn<() => string>();
vi.mock("next/navigation", () => ({ usePathname: () => mockUsePathname() }));

// Sources: Design System - Account Page (line 488: "The top-bar h1 reads
// 'Account'"; the route has no rail item, Navigation (Sidebar) table row
// "Account | Account | /dashboard/account"); Navigation (Sidebar) page titles
// (B1-5): a nav route's h1 is its pageTitle, nested routes included.
describe("PageTitle", () => {
  beforeEach(() => mockUsePathname.mockReset());

  it.each([
    ["/dashboard/account", "Account"],
    ["/dashboard/teams/team-1", "Cost by team"],
    ["/dashboard/me", "My usage"],
    // Slice B2 B2-2 / Design System routes table: the Management page titles.
    // M1 (MI-D1, MI-D2; Design System routes table): titles of the new order.
    ["/dashboard/manage/team", "Team management"],
    ["/dashboard/manage/litellm", "LiteLLM"],
    ["/dashboard/manage/litellm/teams", "LiteLLM"],
    ["/dashboard/manage/users", "Users"],
    ["/dashboard/manage/audit", "Audit log"],
  ])("%s reads %s as the page h1", (path, title) => {
    mockUsePathname.mockReturnValue(path);
    render(<PageTitle />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title);
  });

  // UI1 B1 / W2 (Design System - Route-level states; Account Page): with a scope
  // the off-rail Account route still reads "Account"; a route the caller's nav
  // does not list reads "Page not found", never its real title.
  describe("with a nav scope (UI1)", () => {
    const noAccess = {
      roles: [],
      isLead: false,
      isMember: false,
    } as unknown as NavScope;

    it("/dashboard/account reads Account for a scoped caller (B1)", () => {
      mockUsePathname.mockReturnValue("/dashboard/account");
      render(<PageTitle scope={noAccess} />);

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
        "Account",
      );
    });

    it("a hidden route reads Page not found, not its title (W2)", () => {
      mockUsePathname.mockReturnValue("/dashboard/manage/audit");
      render(<PageTitle scope={noAccess} />);

      const h1 = screen.getByRole("heading", { level: 1 });
      expect(h1).toHaveTextContent("Page not found");
      expect(h1).not.toHaveTextContent("Audit log");
    });
  });
});
