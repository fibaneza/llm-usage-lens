import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";

import { TeamDetailsPanel } from "./TeamDetailsPanel";

// Sources: Design System - Team page, round 4 (unit TM2, 2026-11-27): the
// Details panel of the Edit page is the form of the retired Edit team dialog
// (name and department; the same PATCH; T-TM5) and a write re-reads what is on
// screen without a reload (D-R4-5, T-TM6); Team page, round 3 (unit TP1), Edit
// team: name 1-80 characters trimmed, the department picker of New team,
// PATCH /api/teams/[id] (T-TP3); Access Control - Edit a created team (the
// body carries the version the caller was shown; a stale version is 409; a
// name another team has is the creation route's 409 CONFLICT "A team with this
// name already exists"); Data Model - AppTeam (name 1-80 trimmed); Rules
// 60.21, 60.24a. Cases moved from TeamEditDialog.test.tsx (the dialog is
// deleted); the dialog-only cases (open, Cancel, Escape, focus return) have no
// counterpart on a page.
//
// Contract for the developer (components/manage/team-edit/TeamDetailsPanel.tsx,
// "use client", named export): <TeamDetailsPanel team={{ teamId, name,
// departmentId, version }} /> renders the form only (the Edit page wraps it in
// its Panel "Details"): fields labelled "Team name" and "Department"
// (departments from GET /api/access/org-units), pre-filled, and a "Save"
// button. Save PATCHes /api/teams/<teamId> with { name (trimmed), departmentId,
// version }. Success calls router.refresh() and invalidates the ["access"]
// queries; the form stays on the page. The version of the next Save is the one
// the PATCH returned. A 409 with the creation route's duplicate-name message
// shows it on the name field; any other 409 shows a role="alert" saying the
// team changed and calls router.refresh(). With `readOnly` (the auditor, T-TM5:
// "sees it read-only") the name and department are shown but cannot be changed,
// there is no Save button and nothing is sent (the Department select is
// disabled).
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

const TEAM = {
  teamId: "appteam-00000000-0000-4000-8000-000000000001",
  name: "Platform Guild",
  departmentId: "dept-eng",
  version: 3,
};
const UNITS = {
  teams: [],
  departments: [
    { id: "dept-eng", name: "Engineering" },
    { id: "dept-ops", name: "Operations" },
  ],
};
const UPDATED = {
  teamId: TEAM.teamId,
  name: "Renamed",
  departmentId: "dept-ops",
  departmentName: "Operations",
  createdBy: "oid-admin",
  createdAt: "2026-11-18T01:00:00.000Z",
  version: 4,
};
const PATH = `/api/teams/${TEAM.teamId}`;

type Handler = (body: unknown) => Response;

function stub(overrides: Record<string, Handler> = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const routes: Record<string, Handler> = {
    "GET /api/access/org-units": () => apiResponse({ data: UNITS }),
    [`PATCH ${PATH}`]: () => apiResponse({ data: UPDATED }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const route = routes[`${method} ${path}`];
      if (!route) throw new Error(`unexpected ${method} ${path}`);
      return route(body);
    }),
  );
  return { patches: () => calls.filter((c) => c.method === "PATCH") };
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

let client: QueryClient;

async function show(readOnly = false) {
  const u = user();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<TeamDetailsPanel team={TEAM} readOnly={readOnly} />, {
    wrapper: wrap,
  });
  if (!readOnly) await screen.findByRole("option", { name: "Operations" });
  return u;
}
const nameBox = () => screen.getByRole("textbox", { name: "Team name" });
const departmentBox = () =>
  screen.getByRole("combobox", { name: "Department" });
const save = () => screen.getByRole("button", { name: "Save" });

beforeEach(() => {
  refresh.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TeamDetailsPanel read-only (T-TM5)", () => {
  it("shows the labelled name and department, cannot be edited, has no Save button and sends nothing", async () => {
    const api = stub();
    const u = await show(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(nameBox()).toHaveValue("Platform Guild");
    await u.type(nameBox(), "!");
    expect(nameBox()).toHaveValue("Platform Guild");
    expect(departmentBox()).toBeDisabled();
    expect(api.patches()).toEqual([]);
  });
});

describe("TeamDetailsPanel (Edit page, Details; T-TM5, T-TP3)", () => {
  it("shows the name and department pre-filled and a Save button", async () => {
    stub();
    await show();
    expect(nameBox()).toHaveValue("Platform Guild");
    expect(departmentBox()).toHaveDisplayValue("Engineering");
    expect(save()).toBeInTheDocument();
  });

  it("Save sends { name trimmed, departmentId, version } to PATCH /api/teams/<id>, then refreshes the page data", async () => {
    const api = stub();
    const u = await show();
    await u.clear(nameBox());
    await u.type(nameBox(), "  Renamed  ");
    await u.selectOptions(departmentBox(), "Operations");
    await u.click(save());
    await waitFor(() =>
      expect(api.patches()).toEqual([
        {
          method: "PATCH",
          path: PATH,
          body: { name: "Renamed", departmentId: "dept-ops", version: 3 },
        },
      ]),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // D-R4-5, T-TM6: the access lists on screen and the pickers re-read.
  it("a saved change invalidates the access queries so the lists on screen re-read (D-R4-5, T-TM6)", async () => {
    stub();
    const u = await show();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await u.type(nameBox(), "!");
    await u.click(save());
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["access"] }),
    );
  });

  // Access Control - Edit a created team: the version the caller was shown.
  it("a second Save sends the version the first Save returned, not the one the page opened with (T-TP3)", async () => {
    const api = stub();
    const u = await show();
    await u.type(nameBox(), "!");
    await u.click(save());
    await waitFor(() => expect(api.patches()).toHaveLength(1));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await u.type(nameBox(), "?");
    await u.click(save());
    await waitFor(() => expect(api.patches()).toHaveLength(2));
    expect(api.patches()[1]?.body).toMatchObject({ version: 4 });
  });

  it("an empty name is refused inline and nothing is sent", async () => {
    const api = stub();
    const u = await show();
    await u.clear(nameBox());
    await u.click(save());
    expect(await screen.findByText("Enter a team name")).toBeVisible();
    expect(api.patches()).toEqual([]);
  });

  it("a name over 80 characters is refused inline and nothing is sent (Data Model - AppTeam)", async () => {
    const api = stub();
    const u = await show();
    await u.clear(nameBox());
    await u.click(nameBox());
    await u.paste("x".repeat(81));
    await u.click(save());
    expect(await screen.findByText("Use 80 characters or fewer")).toBeVisible();
    expect(api.patches()).toEqual([]);
  });

  it("a taken name (409 with the creation message) shows the creation error on the name field and does not refresh (T-TP3)", async () => {
    stub({
      [`PATCH ${PATH}`]: () =>
        apiError(409, "CONFLICT", "A team with this name already exists"),
    });
    const u = await show();
    await u.clear(nameBox());
    await u.type(nameBox(), "Payments");
    await u.click(save());
    expect(
      await screen.findByText("A team with this name already exists"),
    ).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a stale version (any other 409) says the team changed and reloads the page data (T-TP3)", async () => {
    stub({
      [`PATCH ${PATH}`]: () =>
        apiError(409, "CONFLICT", "The resource changed or conflicts"),
    });
    const u = await show();
    await u.clear(nameBox());
    await u.type(nameBox(), "Renamed");
    await u.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(/team changed/i);
    expect(
      screen.queryByText("A team with this name already exists"),
    ).toBeNull();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  // T-DP10, T-DP5 (Access Control - Name a new department, DP-D5; the panel is
  // the Edit page's form, open to admin and org-admin alike: the page decides).
  it("the Department select ends with 'New department…'; choosing it shows one 'Department name' field and Save sends { name, departmentName, version }, never a departmentId (T-DP10)", async () => {
    const api = stub();
    const u = await show();
    expect(
      within(departmentBox())
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Engineering", "Operations", "New department…"]);
    expect(
      screen.queryByRole("textbox", { name: "Department name" }),
    ).toBeNull();
    await u.selectOptions(departmentBox(), "New department…");
    expect(
      screen.getAllByRole("textbox", { name: "Department name" }),
    ).toHaveLength(1);
    await u.type(
      screen.getByRole("textbox", { name: "Department name" }),
      "  Customer Care ",
    );
    await u.click(save());
    await waitFor(() => expect(api.patches()).toHaveLength(1));
    const body = api.patches()[0]?.body as Record<string, unknown>;
    expect(body).toEqual({
      name: "Platform Guild",
      departmentName: "Customer Care",
      version: 3,
    });
    expect("departmentId" in body).toBe(false);
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("an empty department name is refused inline and nothing is sent (T-DP10)", async () => {
    const api = stub();
    const u = await show();
    await u.selectOptions(departmentBox(), "New department…");
    await u.click(save());
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(api.patches()).toEqual([]);
  });

  it("another failure shows the server message and does not refresh", async () => {
    stub({
      [`PATCH ${PATH}`]: () => apiError(500, "INTERNAL_ERROR", "Server broke"),
    });
    const u = await show();
    await u.type(nameBox(), "!");
    await u.click(save());
    expect(await screen.findByText("Server broke")).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });
});
