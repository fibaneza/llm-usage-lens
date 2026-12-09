import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import type { NavScope } from "@/lib/nav";
import {
  apiResponse,
  departmentsBody,
  overviewFixture,
  stubApi,
} from "@/test/fakes/api-stubs";
import { macrotask } from "@/test/support/fetch-hold";
import { renderWithQueryClient } from "@/test/support/render-providers";

import { AppSidebar } from "./AppSidebar";

// Source: implementation-phases — Performance and caching, T-PF2-5; Design
// System — Caching Strategy ("Prefetch on intent: a sidebar link prefetches its
// page's primary query on hover and focus, so the request starts before the
// click; it prefetches one query per link, not the whole page"). The primary
// query's staleTime (10 minutes, T-PF2-2) is what keeps a repeat hover from
// refetching. Rule 60.24: no real network, no sleeps.
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/settings",
  useSearchParams: () =>
    new URLSearchParams("dateFrom=2026-01-11&dateTo=2026-01-20"),
}));

const SCOPE: NavScope = {
  global: true,
  memberTeamId: null,
  teamScopes: new Set<string>(),
  departmentScopes: new Set<string>(),
  management: {
    team: true,
    teamUsage: true,
    litellm: true,
    users: true,
    audit: true,
    settings: true,
  },
};

let fetchSpy: ReturnType<typeof vi.fn>;
let stub: ReturnType<typeof stubApi>;

beforeEach(() => {
  stub = stubApi({
    departments: () => apiResponse(departmentsBody([])),
    overview: () => apiResponse({ data: overviewFixture() }),
  });
  fetchSpy = vi.fn(globalThis.fetch);
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderSidebar() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  renderWithQueryClient(
    <SidebarProvider>
      <AppSidebar scope={SCOPE} />
    </SidebarProvider>,
    client,
  );
}

describe("AppSidebar prefetch on intent (T-PF2-5)", () => {
  it("T-PF2-5: hovering a link prefetches its page's primary query for the active range, once", async () => {
    renderSidebar();
    const user = userEvent.setup();

    await user.hover(screen.getByRole("link", { name: "Cost by department" }));

    await waitFor(() => expect(stub.departmentsRequests()).toHaveLength(1));
    const [url] = stub.departmentsRequests();
    expect(url?.searchParams.get("dateFrom")).toBe("2026-01-11");
    expect(url?.searchParams.get("dateTo")).toBe("2026-01-20");
    // One query per link, not the page's other reads.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("T-PF2-5: hovering the same link again within the stale time does not refetch", async () => {
    renderSidebar();
    const user = userEvent.setup();
    const link = screen.getByRole("link", { name: "Cost by department" });

    await user.hover(link);
    await waitFor(() => expect(stub.departmentsRequests()).toHaveLength(1));
    await macrotask();
    await user.unhover(link);
    await user.hover(link);
    await macrotask();
    await macrotask();

    expect(stub.departmentsRequests()).toHaveLength(1);
  });

  it("T-PF2-5: focusing a link (keyboard) prefetches its primary query", async () => {
    renderSidebar();

    act(() => screen.getByRole("link", { name: "Overview" }).focus());

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/api/overview");
  });

  it.each(["Settings", "Audit"])(
    "T-PF2-5: hovering or focusing %s, which has no primary query, fetches nothing",
    async (name) => {
      renderSidebar();
      const link = screen.getByRole("link", { name });

      await userEvent.setup().hover(link);
      act(() => link.focus());
      await macrotask();
      await macrotask();

      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});
