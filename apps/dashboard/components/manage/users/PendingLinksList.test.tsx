import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse, NEVER } from "@/test/fakes/api-stubs";
import { expectEmptyState } from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";

import { PendingLinksList } from "./PendingLinksList";

const stepUp = { entra: vi.fn(), credentials: vi.fn(), devLogin: vi.fn() };

// Source: Design System - "Sync from LiteLLM" (People known only from LiteLLM
// are listed in their own panel, "Not signed in yet", under the People table,
// read from GET /api/identities/pending-links, with their email and LiteLLM
// user id; admin and org-admin can Remove one; they are not rows of the People
// table; the per-person actions Invite and Add user are unit INV2) and Access
// Control - API routes (additions): GET 25 rows a page with an opaque cursor,
// DELETE { email, version }; Permission matrix (the auditor reads, only admin
// and org-admin remove). The route's own cases are in its route test
// (Rule 60.24a).
//
// Contract (components/manage/users/PendingLinksList.tsx):
//   <PendingLinksList canRemove={boolean} />
// A Panel (region) named "Not signed in yet". GET data is
// { items: { email, litellmUserId, version, createdAt }[], cursor? }. Each row
// shows the email and the LiteLLM user id; Remove is a button named
// "Remove <email>" that sends DELETE { email, version } and then reloads the
// list. "Show more" sends the cursor.
const item = (n: number) => ({
  email: `p${String(n).padStart(2, "0")}@example.com`,
  litellmUserId: `lu-${n}`,
  version: 1,
  createdAt: "2026-11-20T10:00:00.000Z",
});

type Call = { method: string; url: URL; body: unknown };

function stub(
  pages: Array<{ items: unknown[]; cursor?: string }>,
  del: Response | null = null,
) {
  const calls: Call[] = [];
  let gets = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.pathname === "/api/access/org-units") {
        return Promise.resolve(
          apiResponse({
            data: {
              departments: [{ id: "d", name: "Engineering" }],
              teams: [{ id: "team-a", name: "Team A", departmentId: "d" }],
            },
          }),
        );
      }
      if (method === "DELETE") {
        return Promise.resolve(
          del ?? apiResponse({ data: { email: "p01@example.com" } }),
        );
      }
      const page = pages[Math.min(gets, pages.length - 1)];
      gets += 1;
      return Promise.resolve(apiResponse({ data: page }));
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const region = () => screen.findByRole("region", { name: "Not signed in yet" });

describe("PendingLinksList (Design System - Sync from LiteLLM)", () => {
  it("lists each person with email and LiteLLM user id in a panel of its own, reading the pending-links route", async () => {
    const calls = stub([{ items: [item(1), item(2)] }]);
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    expect(
      await within(panel).findByText("p01@example.com"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("lu-1")).toBeInTheDocument();
    expect(within(panel).getByText("p02@example.com")).toBeInTheDocument();
    expect(calls[0]?.url.pathname).toBe("/api/identities/pending-links");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("says nobody is waiting when there are no pending people (empty state)", async () => {
    stub([{ items: [] }]);
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    expect(
      await within(panel).findByText(/nobody|no one/i),
    ).toBeInTheDocument();
    expect(within(panel).queryAllByRole("listitem")).toHaveLength(0);
  });

  // Design System - Section states, T-P5S3 (inventory row 2).
  it("T-P5S3: no pending people is an EmptyState, and the load is a skeleton, not a 'Loading…' line", async () => {
    stub([{ items: [] }]);
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    await within(panel).findByText("Nobody is waiting to sign in.");
    expectEmptyState("Nobody is waiting to sign in.", panel);
  });

  it("T-P5S3: while the read is pending the panel shows a skeleton, not 'Loading…' text", async () => {
    vi.stubGlobal("fetch", vi.fn(NEVER));
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    expect(within(panel).queryByText("Loading…")).toBeNull();
    expect(panel.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it("pages with Show more, sending the opaque cursor", async () => {
    const calls = stub([
      {
        items: Array.from({ length: 25 }, (_v, i) => item(i)),
        cursor: "CUR1",
      },
      { items: [item(25)] },
    ]);
    renderWithProviders(<PendingLinksList canRemove={false} />);
    const panel = await region();
    await within(panel).findByText("p00@example.com");
    await userEvent.click(
      within(panel).getByRole("button", { name: /show more/i }),
    );
    expect(
      await within(panel).findByText("p25@example.com"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("p00@example.com")).toBeInTheDocument();
    expect(calls[1]?.url.searchParams.get("cursor")).toBe("CUR1");
    expect(
      within(panel).queryByRole("button", { name: /show more/i }),
    ).toBeNull();
  });

  it("an admin's Remove sends DELETE { email, version } and reloads the list without the person", async () => {
    const calls = stub([{ items: [item(1), item(2)] }, { items: [item(2)] }]);
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    await userEvent.click(
      within(panel).getByRole("button", { name: "Remove p01@example.com" }),
    );
    await waitFor(() =>
      expect(within(panel).queryByText("p01@example.com")).toBeNull(),
    );
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.url.pathname).toBe("/api/identities/pending-links");
    expect(del?.body).toEqual({ email: "p01@example.com", version: 1 });
    expect(within(panel).getByText("p02@example.com")).toBeInTheDocument();
  });

  it("a refused Remove (stale version) shows the error and keeps the person", async () => {
    stub(
      [{ items: [item(1)] }],
      apiResponse(
        { error: { code: "CONFLICT", message: "Changed, reload" } },
        409,
      ),
    );
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    await userEvent.click(
      within(panel).getByRole("button", { name: "Remove p01@example.com" }),
    );
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Changed, reload",
    );
    expect(within(panel).getByText("p01@example.com")).toBeInTheDocument();
  });

  it("the auditor reads: the rows show and no Remove button is offered (Permission matrix)", async () => {
    stub([{ items: [item(1)] }]);
    renderWithProviders(<PendingLinksList canRemove={false} />);
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    expect(within(panel).queryByRole("button", { name: /remove/i })).toBeNull();
  });

  // S20 (Access Control — LiteLLM user sync): sso_user_id is compared
  // server-side only, never returned, logged or shown. The panel parses with
  // the shared strict schema (Rule 10.4), so a payload carrying the key fails
  // the parse: the panel shows its error state, renders no row data, and
  // neither the SSO value nor the field name reaches the rendered document.
  it("never shows an SSO reference: a payload carrying one fails the strict parse and renders no row (S20)", async () => {
    stub([{ items: [{ ...item(1), sso_user_id: "SSO-SENTINEL-9" }] }]);
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    expect(await within(panel).findByRole("alert")).toBeInTheDocument();
    expect(within(panel).queryByText("p01@example.com")).toBeNull();
    expect(within(panel).queryByText("lu-1")).toBeNull();
    expect(document.body.textContent).not.toContain("SSO-SENTINEL-9");
    expect(document.body.textContent).not.toContain("sso_user_id");
  });

  // Access Control - LiteLLM user sync, ~line 1033, S20: a placeholder keyed
  // by an SSO reference has no email in the row; the panel shows its LiteLLM
  // user id and Remove addresses it by that id. Contract: the row is
  // { litellmUserId, version, createdAt } with no `email`; the Remove button is
  // named "Remove <litellmUserId>" and sends DELETE { litellmUserId, version }.
  it("a row with no email shows its LiteLLM user id and Remove sends { litellmUserId, version } (S20)", async () => {
    const noEmail = {
      litellmUserId: "lu-sso-7",
      version: 3,
      createdAt: "2026-11-20T10:00:00.000Z",
    };
    const calls = stub(
      [{ items: [noEmail, item(2)] }, { items: [item(2)] }],
      apiResponse({ data: { litellmUserId: "lu-sso-7" } }),
    );
    renderWithProviders(<PendingLinksList canRemove />);
    const panel = await region();
    expect(await within(panel).findByText("lu-sso-7")).toBeInTheDocument();
    expect(within(panel).getByText("p02@example.com")).toBeInTheDocument();
    expect(panel.textContent).not.toContain("undefined");
    await userEvent.click(
      within(panel).getByRole("button", { name: "Remove lu-sso-7" }),
    );
    await waitFor(() =>
      expect(within(panel).queryByText("lu-sso-7")).toBeNull(),
    );
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.body).toEqual({ litellmUserId: "lu-sso-7", version: 3 });
  });
});

// INV2 / T-SM5: Design System - Management -> Users, "Not signed in yet"
// (INV2, 2026-11-24: "with SSO the row offers Invite; without SSO it offers
// Add user (the existing dialog, email filled in, internal-admin) and Invite
// with the hint 'Joins at first SSO sign-in'") and Access Control - "The two
// sign-in modes", SM6 (Add user with the hint "Add them as a user to let them
// sign in") and SM8 (Invite stays available in password mode). The component
// receives flags as props and never reads the Entra variable.
//
// Contract additions to <PendingLinksList>: optional props
//   steps?: AddUserSteps  (team = may Invite; password = may Add user)
//   sso?: boolean         (Entra sign-in configured; default true)
//   authMethod?, stepUp?  (passed to the Add user dialog)
// Without `steps` no placement action is offered. A row with no email (a
// placeholder keyed by an SSO reference) offers none either.
describe("PendingLinksList placement actions per sign-in mode (INV2, T-SM5)", () => {
  const ADMIN = { password: true, team: true, link: true };
  const ORG_ADMIN = { password: false, team: true, link: true };
  const AUDITOR = { password: false, team: false, link: false };
  const show = (props: {
    steps: typeof ADMIN;
    sso: boolean;
    canRemove?: boolean;
  }) =>
    renderWithProviders(
      <PendingLinksList
        canRemove={props.canRemove ?? true}
        steps={props.steps}
        sso={props.sso}
        authMethod="entra"
        stepUp={stepUp}
      />,
    );

  it("SSO mode: the row offers Invite and no Add user, even for an admin (SM6)", async () => {
    stub([{ items: [item(1)] }]);
    show({ steps: ADMIN, sso: true });
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    expect(
      within(panel).getByRole("button", { name: "Invite p01@example.com" }),
    ).toBeVisible();
    expect(
      within(panel).queryByRole("button", { name: /add user/i }),
    ).toBeNull();
    expect(within(panel).queryByText(/joins at first sso/i)).toBeNull();
  });

  it("password mode, admin: Add user (email filled in) and Invite with the hint 'Joins at first SSO sign-in' (SM6, SM8)", async () => {
    stub([{ items: [item(1)] }]);
    show({ steps: ADMIN, sso: false });
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    expect(
      within(panel).getByText("Add them as a user to let them sign in"),
    ).toBeVisible();
    expect(within(panel).getByText("Joins at first SSO sign-in")).toBeVisible();
    expect(
      within(panel).getByRole("button", { name: "Invite p01@example.com" }),
    ).toBeVisible();
    await userEvent.click(
      within(panel).getByRole("button", { name: "Add user p01@example.com" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/work email/i)).toHaveValue(
      "p01@example.com",
    );
  });

  it("password mode, org-admin: Invite with the hint but no Add user (Add user is internal-admin only)", async () => {
    stub([{ items: [item(1)] }]);
    show({ steps: ORG_ADMIN, sso: false });
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    expect(
      within(panel).getByRole("button", { name: "Invite p01@example.com" }),
    ).toBeVisible();
    expect(within(panel).getByText("Joins at first SSO sign-in")).toBeVisible();
    expect(
      within(panel).queryByRole("button", { name: /add user/i }),
    ).toBeNull();
  });

  it("the auditor reads the rows and gets no Invite or Add user in either mode (T-IV5)", async () => {
    stub([{ items: [item(1)] }]);
    show({ steps: AUDITOR, sso: false, canRemove: false });
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    expect(
      within(panel).queryByRole("button", { name: /invite|add user/i }),
    ).toBeNull();
    expect(within(panel).queryByText(/joins at first sso/i)).toBeNull();
  });

  it("a placeholder with no email offers neither action", async () => {
    stub([
      {
        items: [
          {
            litellmUserId: "lu-sso-7",
            version: 3,
            createdAt: "2026-11-20T10:00:00.000Z",
          },
        ],
      },
    ]);
    show({ steps: ADMIN, sso: false });
    const panel = await region();
    await within(panel).findByText("lu-sso-7");
    expect(
      within(panel).queryByRole("button", { name: /invite|add user/i }),
    ).toBeNull();
  });

  it("Invite opens the team picker for that email; confirming POSTs { emailOrUpn } to the chosen team", async () => {
    const calls = stub([{ items: [item(1)] }]);
    show({ steps: ORG_ADMIN, sso: true });
    const panel = await region();
    await within(panel).findByText("p01@example.com");
    const u = userEvent.setup({ pointerEventsCheck: 0 });
    await u.click(
      within(panel).getByRole("button", { name: "Invite p01@example.com" }),
    );
    const dialog = await screen.findByRole("dialog");
    const select = await within(dialog).findByRole("combobox", {
      name: "Team",
    });
    await within(select).findByRole("option", { name: "Team A" });
    await u.selectOptions(select, "Team A");
    await u.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await u.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm",
      }),
    );
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        url: expect.objectContaining({ pathname: "/api/teams/team-a/members" }),
        body: { emailOrUpn: "p01@example.com" },
      }),
    );
  });
});

// Unit UP2, T-UP14 (Access Control - LiteLLM user sync, Not signed in yet:
// search and state; Design System - Users, round 4). The route's own bounds
// of `q` (2-100, 400 otherwise) are tested in its route test.
//
// Contract: the list reads through useInfiniteQuery with the key
// ["manage","users","pending-links", q]; one SearchInput (500 ms, minimum 2
// characters) sends `q`; an empty answer for a search says "No one matches.";
// a row with `hasPasswordUser: true` shows "User added - setup pending" (with
// an em dash) and no Add user button.
describe("PendingLinksList search and state (T-UP14)", () => {
  const ADMIN = { password: true, team: true, link: true };
  const withPassword = { ...item(2), hasPasswordUser: true };

  function stubSearch(all: unknown[]) {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        urls.push(url);
        const q = url.searchParams.get("q");
        const items = q
          ? all.filter((row) => JSON.stringify(row).includes(q))
          : all;
        return Promise.resolve(apiResponse({ data: { items } }));
      }),
    );
    return urls;
  }

  const fakeTimers = () =>
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
  const typer = () =>
    userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      delay: null,
    });
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
  const qs = (urls: URL[]) =>
    urls.flatMap((u) => u.searchParams.get("q") ?? []);

  it("one search box; typing 'p01' sends one request with q after the debounce, and narrows the list", async () => {
    fakeTimers();
    try {
      const urls = stubSearch([item(1), item(2)]);
      renderWithProviders(<PendingLinksList canRemove />);
      const panel = await region();
      await within(panel).findByText("p02@example.com");
      expect(within(panel).getAllByRole("searchbox")).toHaveLength(1);
      await typer().type(within(panel).getByRole("searchbox"), "p01");
      expect(qs(urls)).toEqual([]);
      await settle();
      await vi.waitFor(() => expect(qs(urls)).toEqual(["p01"]));
      await vi.waitFor(() =>
        expect(within(panel).queryByText("p02@example.com")).toBeNull(),
      );
      expect(within(panel).getByText("p01@example.com")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("one character sends no q (minimum 2)", async () => {
    fakeTimers();
    try {
      const urls = stubSearch([item(1)]);
      renderWithProviders(<PendingLinksList canRemove />);
      const panel = await region();
      await within(panel).findByText("p01@example.com");
      await typer().type(within(panel).getByRole("searchbox"), "p");
      await settle();
      expect(qs(urls)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a search with no match says 'No one matches.', not the no-search empty text", async () => {
    fakeTimers();
    try {
      stubSearch([item(1)]);
      renderWithProviders(<PendingLinksList canRemove />);
      const panel = await region();
      await within(panel).findByText("p01@example.com");
      expect(within(panel).queryByText("No one matches.")).toBeNull();
      await typer().type(within(panel).getByRole("searchbox"), "zz");
      await settle();
      expect(await within(panel).findByText("No one matches.")).toBeVisible();
      expect(within(panel).queryByText(/nobody is waiting/i)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads through TanStack Query under the key ['manage','users','pending-links', q]", async () => {
    fakeTimers();
    try {
      stubSearch([item(1)]);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <PendingLinksList canRemove />
        </QueryClientProvider>,
      );
      const panel = await region();
      await within(panel).findByText("p01@example.com");
      const key = ["manage", "users", "pending-links"];
      expect(client.getQueryCache().findAll({ queryKey: key })).toHaveLength(1);
      await typer().type(within(panel).getByRole("searchbox"), "p01");
      await settle();
      await vi.waitFor(() =>
        expect(
          client.getQueryCache().find({ queryKey: [...key, "p01"] }),
        ).toBeDefined(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a row whose email has a password user shows 'User added - setup pending' and no Add user; another row keeps Add user (password mode)", async () => {
    stubSearch([item(1), withPassword]);
    renderWithProviders(
      <PendingLinksList
        canRemove
        steps={ADMIN}
        sso={false}
        authMethod="entra"
        stepUp={stepUp}
      />,
    );
    const panel = await region();
    const added = (await within(panel).findByText("p02@example.com")).closest(
      "li",
    ) as HTMLElement;
    expect(
      within(added).getByText("User added \u2014 setup pending"),
    ).toBeVisible();
    expect(
      within(added).queryByRole("button", { name: /add user/i }),
    ).toBeNull();
    const other = within(panel).getByText("p01@example.com").closest("li");
    expect(
      within(other as HTMLElement).getByRole("button", {
        name: "Add user p01@example.com",
      }),
    ).toBeVisible();
    expect(
      within(other as HTMLElement).queryByText(/setup pending/i),
    ).toBeNull();
  });
});
