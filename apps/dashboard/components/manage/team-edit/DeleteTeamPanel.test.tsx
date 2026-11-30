import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";

import { DeleteTeamPanel } from "./DeleteTeamPanel";

// Sources: Design System - Team page, round 4, "Delete team" (unit TD1,
// 2026-11-27): the Edit page ends with a Delete team panel with one
// destructive outline button; the dialog reads "Delete <name>? This cannot be
// undone." and, when the team is not empty, lists what is left and has no
// confirm button; after a delete the browser opens the team list. Access
// Control - Delete a created team (T-TD4): DELETE /api/teams/[id] with the
// version the caller was shown; 409 TEAM_NOT_EMPTY names what is left ("2
// members, 1 pending invite"); a stale version is 409 CONFLICT. Rules 60.21,
// 60.24a. Who sees the panel (the two roles, a created team only) is decided by
// the Edit page and proved in its page test.
//
// Contract for the developer (components/manage/team-edit/DeleteTeamPanel.tsx,
// "use client", named export): <DeleteTeamPanel team={{ teamId, name, version }}
// /> renders a "Delete team" button; it opens a dialog (role dialog or
// alertdialog) reading "Delete <name>? This cannot be undone." with a Cancel
// button and a confirm button whose name contains "Delete". Confirm sends
// DELETE /api/teams/<teamId> with { version }. On success it calls
// router.push("/dashboard/manage/team") (and may refresh). On a 409
// TEAM_NOT_EMPTY the dialog shows the server's message and has no confirm
// button any more (Cancel/Close remain); nothing navigates. Any other failure
// shows the server's message in the dialog and does not navigate.
const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh, replace: vi.fn() }),
}));

const TEAM = {
  teamId: "appteam-00000000-0000-4000-8000-000000000001",
  name: "Platform Guild",
  version: 3,
};
const PATH = `/api/teams/${TEAM.teamId}`;

type Handler = (body: unknown) => Response;

function stub(handler: Handler) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      if (method !== "DELETE" || path !== PATH) {
        throw new Error(`unexpected ${method} ${path}`);
      }
      return handler(body);
    }),
  );
  return { deletes: () => calls.filter((c) => c.method === "DELETE") };
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<DeleteTeamPanel team={TEAM} />, { wrapper: wrap });
  return user();
}

const openButton = () => screen.getByRole("button", { name: "Delete team" });
async function dialog() {
  return waitFor(() => {
    const found =
      screen.queryByRole("alertdialog") ?? screen.queryByRole("dialog");
    if (!found) throw new Error("no dialog");
    return found;
  });
}
const confirmIn = (d: HTMLElement) =>
  within(d).queryByRole("button", { name: /delete/i });

beforeEach(() => {
  push.mockClear();
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DeleteTeamPanel (Delete team; T-TD4)", () => {
  it("shows one Delete team button and no dialog until it is pressed", () => {
    stub(() => apiResponse({ data: {} }));
    show();
    expect(openButton()).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the dialog reads 'Delete <name>? This cannot be undone.' with Cancel and a confirm button, and sends nothing yet", async () => {
    const api = stub(() => apiResponse({ data: {} }));
    const u = show();
    await u.click(openButton());
    const d = await dialog();
    expect(d).toHaveTextContent(
      "Delete Platform Guild? This cannot be undone.",
    );
    expect(within(d).getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(confirmIn(d)).not.toBeNull();
    expect(api.deletes()).toEqual([]);
  });

  it("Cancel closes the dialog and sends nothing", async () => {
    const api = stub(() => apiResponse({ data: {} }));
    const u = show();
    await u.click(openButton());
    const d = await dialog();
    await u.click(within(d).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(api.deletes()).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  });

  it("confirming sends DELETE /api/teams/<id> with the version shown, then opens the team list", async () => {
    const api = stub(() => apiResponse({ data: { teamId: TEAM.teamId } }));
    const u = show();
    await u.click(openButton());
    const d = await dialog();
    const confirm = confirmIn(d);
    if (!confirm) throw new Error("no confirm button");
    await u.click(confirm);
    await waitFor(() =>
      expect(api.deletes()).toEqual([
        { method: "DELETE", path: PATH, body: { version: 3 } },
      ]),
    );
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/dashboard/manage/team"),
    );
  });

  it("a 409 TEAM_NOT_EMPTY shows what is left and removes the confirm button; nothing navigates", async () => {
    stub(() => apiError(409, "TEAM_NOT_EMPTY", "2 members, 1 pending invite"));
    const u = show();
    await u.click(openButton());
    const d = await dialog();
    const confirm = confirmIn(d);
    if (!confirm) throw new Error("no confirm button");
    await u.click(confirm);
    // Review nit, Access Control - Delete a created team (T-TD4): the dialog
    // leads with what to do, then the server's counts.
    expect(
      await within(await dialog()).findByText(
        /Empty the team first:.*2 members, 1 pending invite/,
      ),
    ).toBeVisible();
    expect(confirmIn(await dialog())).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("another failure shows the server message in the dialog and does not navigate", async () => {
    stub(() => apiError(500, "INTERNAL_ERROR", "Server broke"));
    const u = show();
    await u.click(openButton());
    const d = await dialog();
    const confirm = confirmIn(d);
    if (!confirm) throw new Error("no confirm button");
    await u.click(confirm);
    expect(
      await within(await dialog()).findByText("Server broke"),
    ).toBeVisible();
    expect(push).not.toHaveBeenCalled();
  });
});
