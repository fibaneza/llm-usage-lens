import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import {
  expectActionsOnOneLine,
  expectIconAction,
} from "@/test/support/icon-action";
import { renderWithProviders } from "@/test/support/render-providers";

import { MembersPanel } from "./MembersPanel";

// Sources: Design System - Management pages (*Confirm destructive actions*:
// "reset spend and remove member open an AlertDialog that names the person and
// the effect - 'Sets j.lee's spend to $0.00. Recorded in the audit log.' - with
// Cancel focused first and the destructive confirm button; the bulk reset's
// dialog states the member count ('Resets spend for 12 members to $0.00.
// Recorded in the audit log.')"; *Budget as a bar*: a BudgetBar under each
// member budget and the member toolbar's 'Near or over budget' filter (>= 80%);
// *Bulk reset*: "calls the existing per-member reset route once per member
// (each audited), shown only when `resetMemberSpend` is enabled; no new route
// and no LiteLLM call of the page's own"); LiteLLM spec - Writes
// (resetMemberSpend, removeTeamMember; toggle default off, LD10); slice B2
// brief B2-5, B2-6 (the coordinator approved editing MembersPanel; its props
// stay { teamId, capabilities }). Component tests assert rendering and the
// request made through the stubbed fetch layer (Rule 60.24); the routes' own
// scoping and audit are tested with the routes. The panel's other controls
// (add, limits, disable) are covered in TeamPageContent.test.tsx.
//
// Contract additions to components/litellm/team/MembersPanel.tsx:
//   - each member row renders <BudgetBar spend maxBudget /> (role=progressbar);
//   - a toolbar toggle button "Near or over budget" with aria-pressed, off by
//     default; on, only rows whose spend / maxBudget >= 0.8 remain (members with
//     no budget or no spend figure are excluded);
//   - a button "Reset spend for all members" above the table, rendered only when
//     resetMemberSpend is enabled and the table has members;
//   - the AlertDialog descriptions quoted above (the team name is the team
//     detail's alias).
const ALL_OPS = [
  "addTeamMember",
  "removeTeamMember",
  "setMemberBudget",
  "setMemberLimits",
  "resetMemberSpend",
  "resetMemberBudget",
  "disableMember",
  "enableMember",
];

const member = (
  oid: string,
  name: string,
  spend: number | undefined,
  maxBudget: number | null,
) => ({
  userId: `u-${oid}`,
  oid,
  name,
  email: `${oid}@example.test`,
  spend,
  maxBudget,
  rpmLimit: null,
  tpmLimit: null,
});

const MEMBERS = {
  connected: true,
  candidates: [],
  items: [
    member("ada", "Ada Lovelace", 77.1, 150),
    member("bob", "Bob Builder", 130, 150),
    member("cy", "Cy Poe", 40, 40),
    member("dee", "Dee Nolimit", 10, null),
  ],
};

const detail = (ops: string[]) => ({
  connected: true,
  spendSource: "litellm-team",
  team: {
    alias: "Payments",
    spend: 321.75,
    maxBudget: 500,
    softBudget: 400,
    budgetDuration: "30d",
    models: ["claude-sonnet"],
    rpmLimit: null,
    tpmLimit: null,
  },
  daily: [],
  enabledOperations: ops,
});

type Call = { method: string; path: string; search: string };

function stub(
  ops: string[] = ALL_OPS,
  overrides: Record<string, () => Response> = {},
) {
  const calls: Call[] = [];
  const routes: Record<string, () => Response> = {
    "GET /api/litellm/teams/t1": () => apiResponse({ data: detail(ops) }),
    "GET /api/litellm/teams/t1/members": () => apiResponse({ data: MEMBERS }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname;
      const method = init?.method ?? "GET";
      calls.push({ method, path, search: url.search });
      const route = routes[`${method} ${path}`];
      if (!route) throw new Error(`unexpected ${method} ${path}`);
      return route();
    }),
  );
  const writes = () => calls.filter((c) => c.method !== "GET");
  return { calls, writes };
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const renderPanel = () =>
  renderWithProviders(
    <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
  );
const resetUrl = (oid: string) =>
  `/api/litellm/teams/t1/members/${oid}/reset-spend`;
const rowOf = (name: string) =>
  screen.getByRole("row", { name: new RegExp(name) });

// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MembersPanel budget bars (Budget as a bar)", () => {
  it("shows a BudgetBar with the percentage under each budgeted member, and 'No limit' for one without", async () => {
    stub();
    renderPanel();
    await screen.findByText("Ada Lovelace");

    const ada = within(rowOf("Ada Lovelace")).getByRole("progressbar");
    expect(ada).toHaveAttribute("data-state", "neutral");
    expect(within(rowOf("Ada Lovelace")).getByText("51%")).toBeInTheDocument();
    expect(
      within(rowOf("Bob Builder")).getByRole("progressbar"),
    ).toHaveAttribute("data-state", "warning");
    expect(within(rowOf("Cy Poe")).getByRole("progressbar")).toHaveAttribute(
      "data-state",
      "destructive",
    );
    expect(within(rowOf("Dee Nolimit")).getByText("No limit")).toBeVisible();
    expect(
      within(rowOf("Dee Nolimit")).queryByRole("progressbar"),
    ).not.toBeInTheDocument();
  });
});

describe("MembersPanel 'Near or over budget' filter (>= 80%)", () => {
  it("is off by default (every member listed) and, when on, keeps only members at 80% or more", async () => {
    stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");
    const toggle = screen.getByRole("button", { name: "Near or over budget" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("row")).toHaveLength(5);

    await u.click(toggle);

    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Ada Lovelace")).not.toBeInTheDocument();
    expect(screen.queryByText("Dee Nolimit")).not.toBeInTheDocument();
    expect(screen.getByText("Bob Builder")).toBeInTheDocument();
    expect(screen.getByText("Cy Poe")).toBeInTheDocument();

    await u.click(toggle);
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });
});

describe("MembersPanel confirmation wording (Confirm destructive actions)", () => {
  it.each([
    ["Reset spend for Ada Lovelace", "Sets Ada Lovelace's spend to $0.00."],
    [
      "Remove Ada Lovelace",
      "Removes Ada Lovelace from Payments. Recorded in the audit log.",
    ],
  ])(
    "%s names the person and the effect, with Cancel focused first and a destructive Confirm",
    async (button, wording) => {
      stub();
      const u = user();
      renderPanel();
      await u.click(await screen.findByRole("button", { name: button }));

      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(wording);
      await waitFor(() =>
        expect(
          within(dialog).getByRole("button", { name: "Cancel" }),
        ).toHaveFocus(),
      );
      expect(
        within(dialog).getByRole("button", { name: "Confirm" }),
      ).toBeInTheDocument();
    },
  );
});

describe("MembersPanel bulk reset (Bulk reset, agent decision B2)", () => {
  it("states the member count, and calls the existing per-member reset route once per member only after Confirm", async () => {
    const reply = () => apiResponse({ data: { ok: true } });
    const api = stub(ALL_OPS, {
      [`POST ${resetUrl("ada")}`]: reply,
      [`POST ${resetUrl("bob")}`]: reply,
      [`POST ${resetUrl("cy")}`]: reply,
      [`POST ${resetUrl("dee")}`]: reply,
    });
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for all members",
      }),
    );

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      "Resets spend for 4 members to $0.00. Recorded in the audit log.",
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ).toHaveFocus(),
    );
    expect(api.writes()).toEqual([]);

    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(api.writes()).toHaveLength(4));
    expect(
      api
        .writes()
        .map((c) => `${c.method} ${c.path}`)
        .sort(),
    ).toEqual(
      ["ada", "bob", "cy", "dee"].map((oid) => `POST ${resetUrl(oid)}`),
    );
  });

  // MG-D8 (amended 2026-11-18): no bulk trigger; the bulk reset is a UI loop
  // over the per-member direct route, so no call carries a trigger parameter.
  it("bulk reset calls the per-member direct route once per member with no trigger parameter (MG-D8, amended 2026-11-18)", async () => {
    const reply = () => apiResponse({ data: { ok: true } });
    const api = stub(ALL_OPS, {
      [`POST ${resetUrl("ada")}`]: reply,
      [`POST ${resetUrl("bob")}`]: reply,
      [`POST ${resetUrl("cy")}`]: reply,
      [`POST ${resetUrl("dee")}`]: reply,
    });
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for all members",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(4));
    expect(
      api
        .writes()
        .map((c) => c.path)
        .sort(),
    ).toEqual(["ada", "bob", "cy", "dee"].map((oid) => resetUrl(oid)));
    for (const call of api.writes()) expect(call.search).toBe("");
  });

  it("a single member's reset carries no trigger (recorded as direct; MG-D8)", async () => {
    const api = stub(ALL_OPS, {
      [`POST ${resetUrl("ada")}`]: () => apiResponse({ data: { ok: true } }),
    });
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for Ada Lovelace",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]?.search).toBe("");
  });

  // Rule 60 / RV-D7 (CI failure, e2e/reset-spend-users.spec.ts): a resize that
  // switches table <-> cards never closes an open row dialog.
  it("an open Reset spend dialog survives the table -> cards switch and still confirms (RV-D7)", async () => {
    const api = stub(ALL_OPS, {
      [`POST ${resetUrl("ada")}`]: () => apiResponse({ data: { ok: true } }),
    });
    const u = user();
    const view = renderPanel();
    const original = window.innerWidth;
    try {
      await u.click(
        await screen.findByRole("button", {
          name: "Reset spend for Ada Lovelace",
        }),
      );
      await screen.findByRole("alertdialog");
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 500,
      });
      view.rerender(
        <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("table", { hidden: true }),
        ).not.toBeInTheDocument(),
      );
      const dialog = screen.getByRole("alertdialog");
      expect(api.writes()).toHaveLength(0);
      await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      expect(api.writes()[0]?.path).toBe(resetUrl("ada"));
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  // Rule 60 / RV-D7: the same holds for the form and content row dialogs.
  it("an open Edit limits dialog survives the table -> cards switch and still submits (RV-D7)", async () => {
    const api = stub(ALL_OPS, {
      "PATCH /api/litellm/teams/t1/members/ada/budget": () =>
        apiResponse({ data: { ok: true } }),
    });
    const u = user();
    const view = renderPanel();
    const original = window.innerWidth;
    try {
      await u.click(
        await screen.findByRole("button", {
          name: "Edit limits for Ada Lovelace",
        }),
      );
      await screen.findByRole("dialog", {
        name: "Edit limits for Ada Lovelace",
      });
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 500,
      });
      view.rerender(
        <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("table", { hidden: true }),
        ).not.toBeInTheDocument(),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Edit limits for Ada Lovelace",
      });
      await u.type(within(dialog).getByLabelText("Member budget (USD)"), "200");
      await u.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      expect(api.writes()[0]?.path).toBe(
        "/api/litellm/teams/t1/members/ada/budget",
      );
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  it("an open Daily spend dialog survives the table -> cards switch and still shows its content (RV-D7)", async () => {
    stub([...ALL_OPS, "getUserDailySpend"], {
      "GET /api/litellm/users/u-ada": () =>
        apiResponse({
          data: {
            userId: "u-ada",
            email: "ada@example.test",
            spend: 77.1,
            maxBudget: 150,
            daily: [{ date: "2026-11-03", spend: 2.5 }],
            enabledOperations: ["getUserDailySpend"],
          },
        }),
    });
    const u = user();
    const view = renderPanel();
    const original = window.innerWidth;
    try {
      await u.click(
        await screen.findByRole("button", {
          name: "Daily spend for Ada Lovelace",
        }),
      );
      await screen.findByRole("dialog", {
        name: "Daily spend for Ada Lovelace",
      });
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 500,
      });
      view.rerender(
        <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      );
      const dialog = screen.getByRole("dialog", {
        name: "Daily spend for Ada Lovelace",
      });
      await waitFor(() =>
        expect(
          screen
            .queryAllByRole("table", { hidden: true })
            .filter((t) => !dialog.contains(t)),
        ).toHaveLength(0),
      );
      const days = await within(dialog).findByRole("table", {
        name: "Daily spend by UTC day",
      });
      expect(within(days).getByText("2026-11-03")).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  // Rule 60.30 (WCAG 2.4.3): focus returns to the control that opened a dialog.
  it.each([
    ["Reset spend for Ada Lovelace", "alertdialog"],
    ["Reset budget for Ada Lovelace", "alertdialog"],
    ["Edit limits for Ada Lovelace", "dialog"],
    ["Daily spend for Ada Lovelace", "dialog"],
  ] as const)(
    "Escape closes the '%s' dialog and focus returns to its trigger (Rule 60.30)",
    async (name, role) => {
      stub([...ALL_OPS, "getUserDailySpend"]);
      const u = user();
      renderPanel();
      await u.click(await screen.findByRole("button", { name }));
      await screen.findByRole(role);
      await u.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole(role)).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(rowOf("Ada Lovelace")).getByRole("button", { name }),
        ),
      );
    },
  );

  // Rule 60.30: the layout switched while the dialog was open.
  it("after the table -> cards switch, Escape focuses the card's button with the same name (Rule 60.30)", async () => {
    stub(ALL_OPS);
    const u = user();
    const view = renderPanel();
    const original = window.innerWidth;
    const name = "Reset budget for Ada Lovelace";
    try {
      await u.click(await screen.findByRole("button", { name }));
      await screen.findByRole("alertdialog");
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 500,
      });
      view.rerender(
        <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      );
      const list = await screen.findByRole("list", {
        name: "Team members",
        hidden: true,
      });
      await u.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(list).getAllByRole("button", { name })[0],
        ),
      );
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  it("Cancel closes the dialog and calls no route", async () => {
    const api = stub();
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for all members",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");

    await u.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([]);
  });

  it("is absent when resetMemberSpend is not enabled (absent, not dead)", async () => {
    stub(["addTeamMember", "removeTeamMember"]);
    renderPanel();
    await screen.findByText("Ada Lovelace");

    expect(
      screen.queryByRole("button", { name: "Reset spend for all members" }),
    ).not.toBeInTheDocument();
  });

  it("is absent for a team with no members", async () => {
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({ data: { connected: true, candidates: [], items: [] } }),
    });
    renderPanel();
    await screen.findByText(/no members/i);

    expect(
      screen.queryByRole("button", { name: "Reset spend for all members" }),
    ).not.toBeInTheDocument();
  });

  it("shows the server message in an alert when a member's reset fails", async () => {
    const ok = () => apiResponse({ data: { ok: true } });
    stub(ALL_OPS, {
      [`POST ${resetUrl("ada")}`]: ok,
      [`POST ${resetUrl("bob")}`]: () =>
        apiError(403, "FORBIDDEN", "Reset spend is not enabled"),
      [`POST ${resetUrl("cy")}`]: ok,
      [`POST ${resetUrl("dee")}`]: ok,
    });
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for all members",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");

    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Reset spend is not enabled",
    );
  });
});

describe("MembersPanel bulk reset counts only members with an oid (Bulk reset, agent decision B2)", () => {
  const withoutOid = (name: string) => ({
    ...member("x", name, 5, 10),
    oid: undefined,
  });
  const open = async (items: unknown[]) => {
    const ok = () => apiResponse({ data: { ok: true } });
    const api = stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({ data: { connected: true, candidates: [], items } }),
      [`POST ${resetUrl("ada")}`]: ok,
      [`POST ${resetUrl("bob")}`]: ok,
      [`POST ${resetUrl("cy")}`]: ok,
    });
    const u = user();
    renderPanel();
    await u.click(
      await screen.findByRole("button", {
        name: "Reset spend for all members",
      }),
    );
    return { api, u, dialog: await screen.findByRole("alertdialog") };
  };

  it("counts and resets only members that have an oid; one member reads '1 member'", async () => {
    const { api, u, dialog } = await open([
      member("ada", "Ada Lovelace", 77.1, 150),
      withoutOid("No Oid"),
    ]);
    expect(dialog).toHaveTextContent(
      "Resets spend for 1 member to $0.00. Recorded in the audit log.",
    );
    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST ${resetUrl("ada")}`,
    ]);
  });

  it("pluralises 3 members and skips the member without an oid", async () => {
    const { api, u, dialog } = await open([
      member("ada", "Ada Lovelace", 77.1, 150),
      withoutOid("No Oid"),
      member("bob", "Bob Builder", 130, 150),
      member("cy", "Cy Poe", 40, 40),
    ]);
    expect(dialog).toHaveTextContent(
      "Resets spend for 3 members to $0.00. Recorded in the audit log.",
    );
    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(3));
    expect(
      api
        .writes()
        .map((c) => c.path)
        .sort(),
    ).toEqual(["ada", "bob", "cy"].map(resetUrl));
  });
});

// ---- Slice B2b. Sources: Design System - Management pages, *Team page views
// and links* ("Member search on Members: a labelled search box ('Search
// members') filtering the loaded member rows client-side by name or email,
// case-insensitive; 'No members match' when nothing matches. No new request.";
// "G1 - member daily spend: on a linked team, each LiteLLM member row has a
// 'Daily spend' action that opens that person's daily spend for the selected
// range, read through the existing GET /api/litellm/users/[litellmUserId] ...
// LD23 cap applies. No new route"); LiteLLM spec - Gateway allowlist
// (getUserDailySpend; a control for a disabled operation is absent, not dead).
// Contract (MembersPanel.tsx, both the table and the card layout):
//   - a `searchbox` named "Search members" above the rows, shown when the team
//     has members; it ANDs with the "Near or over budget" toggle;
//   - when `getUserDailySpend` is in the team detail's enabledOperations each
//     row has a button, accessible name `Daily spend for <name>` (visible text
//     "Daily spend"); it requests GET /api/litellm/users/<member.userId>?
//     dateFrom=..&dateTo=.. (the URL range, Rule 20.8) and the result shows the
//     member's daily rows in the DailySpend table "Daily spend by UTC day";
//     the action is absent when the operation is not enabled.
describe("MembersPanel member search (Slice B2b)", () => {
  const searchbox = () =>
    screen.getByRole("searchbox", { name: "Search members" });
  const listed = () =>
    ["Ada Lovelace", "Bob Builder", "Cy Poe", "Dee Nolimit"].filter(
      (name) => screen.queryByText(name) !== null,
    );

  it("filters by name, case-insensitively, and shows every member again when cleared", async () => {
    stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");

    await u.type(searchbox(), "BOB");
    expect(listed()).toEqual(["Bob Builder"]);

    await u.clear(searchbox());
    expect(listed()).toHaveLength(4);
  });

  it("filters by email as well", async () => {
    stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");

    await u.type(searchbox(), "cy@Example");
    expect(listed()).toEqual(["Cy Poe"]);
  });

  it("says 'No members match' when nothing matches, and lists no row", async () => {
    stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");

    await u.type(searchbox(), "zzz");
    expect(screen.getByText(/no members match/i)).toBeInTheDocument();
    expect(listed()).toEqual([]);
  });

  it("filters the loaded rows without a new request", async () => {
    const api = stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");
    const before = api.calls.length;

    await u.type(searchbox(), "ada");

    expect(listed()).toEqual(["Ada Lovelace"]);
    expect(api.calls).toHaveLength(before);
  });

  it("combines with 'Near or over budget': both must match", async () => {
    stub();
    const u = user();
    renderPanel();
    await screen.findByText("Ada Lovelace");

    await u.click(screen.getByRole("button", { name: "Near or over budget" }));
    expect(listed()).toEqual(["Bob Builder", "Cy Poe"]);
    await u.type(searchbox(), "cy");
    expect(listed()).toEqual(["Cy Poe"]);
    await u.clear(searchbox());
    await u.type(searchbox(), "ada");
    expect(screen.getByText(/no members match/i)).toBeInTheDocument();
  });

  describe("in the card layout (below md)", () => {
    const originalWidth = window.innerWidth;
    beforeEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 375,
      });
    });
    afterEach(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
      });
    });

    it("filters the cards too", async () => {
      stub();
      const u = user();
      renderPanel();
      const cards = await screen.findByRole("list", { name: "Team members" });

      await u.type(searchbox(), "dee");

      expect(within(cards).getAllByRole("listitem")).toHaveLength(1);
      expect(within(cards).getByText("Dee Nolimit")).toBeInTheDocument();
    });
  });
});

describe("MembersPanel member daily spend (Slice B2b, G1)", () => {
  const DAILY = {
    userId: "u-ada",
    email: "ada@example.test",
    spend: 77.1,
    maxBudget: 150,
    daily: [
      { date: "2026-11-02", spend: 1.25 },
      { date: "2026-11-03", spend: 2.5 },
    ],
    enabledOperations: ["getUserDailySpend"],
  };

  function stubDaily(ops: string[]) {
    const api = stub(ops, {
      "GET /api/litellm/users/u-ada": () => apiResponse({ data: DAILY }),
    });
    const urls: URL[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        urls.push(new URL(String(input), "http://localhost"));
        return base(input, init);
      }),
    );
    return { api, urls };
  }

  it("each row offers 'Daily spend' when getUserDailySpend is enabled", async () => {
    stubDaily([...ALL_OPS, "getUserDailySpend"]);
    renderPanel();
    await screen.findByText("Ada Lovelace");
    for (const name of [
      "Ada Lovelace",
      "Bob Builder",
      "Cy Poe",
      "Dee Nolimit",
    ]) {
      expect(
        screen.getByRole("button", { name: `Daily spend for ${name}` }),
      ).toBeInTheDocument();
    }
  });

  it("the action is absent, not dead, when getUserDailySpend is not enabled", async () => {
    stub();
    renderPanel();
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByRole("button", { name: /daily spend/i })).toBeNull();
  });

  it("opens the member's daily spend for the URL range through the existing user route, and lists the UTC days", async () => {
    const { urls } = stubDaily([...ALL_OPS, "getUserDailySpend"]);
    const u = user();
    renderWithProviders(
      <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      { searchParams: { dateFrom: "2026-11-01", dateTo: "2026-11-14" } },
    );
    await u.click(
      await screen.findByRole("button", {
        name: "Daily spend for Ada Lovelace",
      }),
    );

    const table = await screen.findByRole("table", {
      name: "Daily spend by UTC day",
    });
    expect(within(table).getByText("2026-11-03")).toBeInTheDocument();
    expect(within(table).getByText("$2.50")).toBeInTheDocument();
    const request = urls.find(
      (url) => url.pathname === "/api/litellm/users/u-ada",
    );
    expect(request?.searchParams.get("dateFrom")).toBe("2026-11-01");
    expect(request?.searchParams.get("dateTo")).toBe("2026-11-14");
  });

  // Review W1: under the Organisation cap (LD23) members carry no `spend`
  // (the panel shows "Hidden until per-user reporting is approved"); the
  // per-user route omits `daily` too, so the action is hidden, not misleading.
  it("hides the Daily spend action when per-user cost is hidden (spend omitted; LD23)", async () => {
    stub([...ALL_OPS, "getUserDailySpend"], {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            candidates: [],
            items: [
              member("ada", "Ada Lovelace", undefined, 150),
              member("bob", "Bob Builder", undefined, null),
            ],
          },
        }),
    });
    renderPanel();
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByRole("button", { name: /daily spend/i })).toBeNull();
  });

  it("reads nothing for a member until the action is used", async () => {
    const { urls } = stubDaily([...ALL_OPS, "getUserDailySpend"]);
    renderPanel();
    await screen.findByText("Ada Lovelace");
    expect(
      urls.some((url) => url.pathname.startsWith("/api/litellm/users")),
    ).toBe(false);
  });
});

// Review W4: a row with no available action renders nothing for MemberActions
// (no empty wrapper span), as before the G1 change.
describe("MembersPanel member actions with no operation enabled (LiteLLM spec - Allowlist, Writes)", () => {
  it("leaves the actions cell empty: no empty span", async () => {
    stub([]);
    renderPanel();
    await screen.findByText("Ada Lovelace");
    const row = rowOf("Ada Lovelace");
    const cells = within(row).getAllByRole("cell");
    const lastCell = cells[cells.length - 1];
    expect(lastCell).toBeDefined();
    if (!lastCell) throw new Error("no actions cell");
    expect(lastCell).toBeEmptyDOMElement();
    expect(lastCell.querySelector("span:empty")).toBeNull();
  });
});

// Source: Design System - "LiteLLM members with no app membership (unit RS1;
// D6-D7)": a LiteLLM member with no `oid` shows the muted note "Not a member of
// this team in the dashboard - add them to reset or manage." and no row
// actions; a caller who may write members (the members response carries the
// `candidates` key, Access: Lead in scope / org-admin / Admin) also gets a
// placement action; an Auditor (no `candidates` key) gets the note only.
// INV2 (Design System - Members panel, "Placing a person by hand"; Access
// Control - "Placing a person by hand") supersedes RS1 D6's single "Add to
// team", which always created an invite: the action now follows the row's
// `state`, and the `unknown` state is "Invite" with the same body
// { emailOrUpn }. The rows below therefore carry `state: "unknown"`.
describe("MembersPanel members with no app membership (RS1 D6; INV2 Invite)", () => {
  const NOTE =
    "Not a member of this team in the dashboard — add them to reset or manage.";
  const outsider = {
    userId: "ext-1",
    email: "ext1@example.test",
    spend: 5,
    maxBudget: 10,
    rpmLimit: null,
    tpmLimit: null,
    state: "unknown",
  };
  const membersWith = (extra: Record<string, unknown>) => ({
    "GET /api/litellm/teams/t1/members": () =>
      apiResponse({
        data: {
          connected: true,
          items: [member("ada", "Ada Lovelace", 77.1, 150), outsider],
          ...extra,
        },
      }),
  });
  const outsiderRow = () =>
    screen.findByRole("row", { name: /ext1@example\.test/ });

  // RS2 (D-RS7) supersedes RS1's "no reset action": the note stays and the row
  // gains Reset spend and Reset budget; remove, disable and edit stay absent.
  it("shows the exact muted note and no remove, disable or edit action on the row", async () => {
    stub(ALL_OPS, membersWith({ candidates: [] }));
    renderPanel();
    const row = await outsiderRow();

    expect(within(row).getByText(NOTE)).toBeVisible();
    expect(
      within(row).queryByRole("button", {
        name: /remove|disable|enable|edit/i,
      }),
    ).not.toBeInTheDocument();
    expect(within(rowOf("Ada Lovelace")).queryByText(NOTE)).toBeNull();
  });

  // Source: Design System - "LiteLLM members with no app membership" (coordinator
  // ruling R3, 2026-11-18; Access Control D27 precedent; relabelled "Invite" by
  // INV2, Access Control - "Placing a person by hand"): the email comes from
  // LiteLLM and is not verified, so "Invite" opens a confirm AlertDialog
  // naming the email and the team (the team detail's alias), Cancel focused
  // first; nothing is sent until Confirm, and Cancel or Escape send nothing.
  const addStub = () =>
    stub(ALL_OPS, {
      ...membersWith({ candidates: [] }),
      "POST /api/teams/t1/members": () =>
        apiResponse({ data: { ok: true } }, 201),
    });
  const openAddDialog = async (u: ReturnType<typeof user>) => {
    const row = await outsiderRow();
    await u.click(
      within(row).getByRole("button", {
        name: "Invite ext1@example.test",
      }),
    );
    return screen.findByRole("alertdialog");
  };

  it("'Invite' opens a confirm dialog naming the email and the team, Cancel focused first, and sends nothing yet (R3; INV2)", async () => {
    const api = addStub();
    const u = user();
    renderPanel();
    const dialog = await openAddDialog(u);

    expect(dialog).toHaveTextContent("ext1@example.test");
    expect(dialog).toHaveTextContent("Payments");
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ).toHaveFocus(),
    );
    expect(
      within(dialog).getByRole("button", { name: "Confirm" }),
    ).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it("Confirm POSTs { emailOrUpn } to the app-team members route (R3, D6; INV2 Invite)", async () => {
    const api = addStub();
    const u = user();
    renderPanel();
    const dialog = await openAddDialog(u);

    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({
      method: "POST",
      path: "/api/teams/t1/members",
    });
    const sent = vi
      .mocked(fetch)
      .mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body;
    expect(JSON.parse(String(sent))).toEqual({
      emailOrUpn: "ext1@example.test",
    });
  });

  it("Cancel closes the dialog and sends nothing (R3)", async () => {
    const api = addStub();
    const u = user();
    renderPanel();
    const dialog = await openAddDialog(u);

    await u.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([]);
  });

  it("Escape closes the dialog and sends nothing (R3)", async () => {
    const api = addStub();
    const u = user();
    renderPanel();
    await openAddDialog(u);

    await u.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(api.writes()).toEqual([]);
  });

  it("shows no placement action on a member that has an oid", async () => {
    stub(ALL_OPS, membersWith({ candidates: [] }));
    renderPanel();
    await outsiderRow();

    expect(
      within(rowOf("Ada Lovelace")).queryByRole("button", {
        name: /invite|add to team|approve/i,
      }),
    ).not.toBeInTheDocument();
  });

  // T-IV5: a reader's response carries no state and no candidates key.
  it("a read-only caller (no candidates key, no state) sees the note but no action (T-IV5)", async () => {
    const { state: _state, ...bare } = outsider;
    void _state;
    stub(["getUserDailySpend"], {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            items: [member("ada", "Ada Lovelace", 77.1, 150), bare],
          },
        }),
    });
    renderPanel();
    const row = await outsiderRow();

    expect(within(row).getByText(NOTE)).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: /invite|add to team|approve/i,
      }),
    ).not.toBeInTheDocument();
  });
});

// RS2 (Design System - "Reset any LiteLLM user", D-RS7; LiteLLM LD39).
// Contract: the connected members response carries `litellmTeamId` (the LiteLLM
// team the app team is linked to; absent when unlinked). A member with no `oid`
// keeps RS1's note and gains "Reset spend for ${email}" and "Reset budget for
// ${email}" (shown by resetMemberSpend / resetMemberBudget in the team detail's
// enabledOperations), each an AlertDialog (Cancel first, Confirm) that POSTs
// /api/litellm/proxy-teams/${litellmTeamId}/members/${userId}/reset-spend or
// /reset-budget. Every member row's reset-spend dialog, when resetUserSpend is
// enabled, offers a radio "User spend (all of LiteLLM)" next to the default
// "This team only"; confirming with it selected POSTs
// /api/litellm/users/${userId}/reset-spend instead, and the dialog says it
// clears spend across all of the person's teams.
describe("MembersPanel RS2: resets for members with no app membership and the user-level option", () => {
  const OPS = [...ALL_OPS, "resetUserSpend"];
  const outsider = {
    userId: "ext-1",
    email: "ext1@example.test",
    spend: 5,
    maxBudget: 10,
    rpmLimit: null,
    tpmLimit: null,
  };
  const data = {
    connected: true,
    litellmTeamId: "ll-t1",
    candidates: [],
    items: [member("ada", "Ada Lovelace", 77.1, 150), outsider],
  };
  const proxy = (action: string) =>
    `/api/litellm/proxy-teams/ll-t1/members/ext-1/${action}`;
  const withMembers = (extra: Record<string, () => Response> = {}) => ({
    "GET /api/litellm/teams/t1/members": () => apiResponse({ data }),
    ...extra,
  });
  const outsiderRow = () =>
    screen.findByRole("row", { name: /ext1@example\.test/ });

  it.each([
    ["Reset spend", "reset-spend"],
    ["Reset budget", "reset-budget"],
  ])(
    "%s on an unlinked member POSTs the LiteLLM-id member route only after Confirm (D-RS4)",
    async (text, action) => {
      const api = stub(OPS, {
        ...withMembers(),
        [`POST ${proxy(action)}`]: () => apiResponse({ data: { ok: true } }),
      });
      const u = user();
      renderPanel();
      const row = await outsiderRow();
      await u.click(
        within(row).getByRole("button", {
          name: `${text} for ext1@example.test`,
        }),
      );
      const dialog = await screen.findByRole("alertdialog");
      expect(api.writes()).toEqual([]);
      await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      expect(api.writes()[0]).toMatchObject({
        method: "POST",
        path: proxy(action),
      });
    },
  );

  // R1 (Design System - "Reset any LiteLLM user"): the baseline has both reset
  // operations off, so the absent button proves "no member operation and no
  // user operation -> no button" (control absent while off).
  it.each([
    ["resetMemberSpend", "Reset spend"],
    ["resetMemberBudget", "Reset budget"],
  ])(
    "no %s operation and no resetUserSpend: the unlinked row has no '%s' button (R1)",
    async (op, text) => {
      stub(
        ALL_OPS.filter((o) => o !== op),
        withMembers(),
      );
      renderPanel();
      const row = await outsiderRow();
      expect(
        within(row).queryByRole("button", { name: new RegExp(`^${text} for`) }),
      ).toBeNull();
    },
  );

  it.each([
    ["a linked member", "Ada Lovelace", "u-ada"],
    ["an unlinked member", "ext1@example.test", "ext-1"],
  ])(
    "%s: the reset-spend dialog offers 'User spend (all of LiteLLM)' and confirming it POSTs the user route (D-RS7)",
    async (_n, name, userId) => {
      const api = stub(OPS, {
        ...withMembers(),
        [`POST /api/litellm/users/${userId}/reset-spend`]: () =>
          apiResponse({ data: { ok: true } }),
      });
      const u = user();
      renderPanel();
      await outsiderRow();
      const row = screen.getByRole("row", { name: new RegExp(name) });
      await u.click(
        within(row).getByRole("button", { name: `Reset spend for ${name}` }),
      );
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(/all of (their|the person's) teams/i);
      await u.click(
        within(dialog).getByRole("radio", {
          name: "User spend (all of LiteLLM)",
        }),
      );
      await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      expect(api.writes()[0]).toMatchObject({
        method: "POST",
        path: `/api/litellm/users/${userId}/reset-spend`,
      });
    },
  );

  it("without selecting it the dialog resets this team only: the existing route (D-RS7)", async () => {
    const api = stub(OPS, {
      ...withMembers(),
      [`POST ${resetUrl("ada")}`]: () => apiResponse({ data: { ok: true } }),
    });
    const u = user();
    renderPanel();
    await outsiderRow();
    await u.click(
      within(rowOf("Ada Lovelace")).getByRole("button", {
        name: "Reset spend for Ada Lovelace",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]?.path).toBe(resetUrl("ada"));
  });

  it("no resetUserSpend operation: the dialog has no user-level option (control absent while off)", async () => {
    stub(ALL_OPS, withMembers());
    const u = user();
    renderPanel();
    await outsiderRow();
    await u.click(
      within(rowOf("Ada Lovelace")).getByRole("button", {
        name: "Reset spend for Ada Lovelace",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).queryByRole("radio", {
        name: "User spend (all of LiteLLM)",
      }),
    ).toBeNull();
  });

  // R4 (review r1, D-RS9): the member-level description, user-level or not.
  it.each([
    ["without resetUserSpend", ALL_OPS],
    ["with resetUserSpend", OPS],
  ])(
    "the reset-spend confirm %s says usage history, cost data and the audit log do not change (D-RS9, R4)",
    async (_n, ops) => {
      stub(ops, withMembers());
      const u = user();
      renderPanel();
      await outsiderRow();
      await u.click(
        within(rowOf("Ada Lovelace")).getByRole("button", {
          name: "Reset spend for Ada Lovelace",
        }),
      );
      expect(await screen.findByRole("alertdialog")).toHaveTextContent(
        /usage history, cost data and the audit log do not change/i,
      );
    },
  );

  // R1 (coordinator ruling, review r1; Q-W1): the 2x2 toggle table. The row
  // button shows when either operation is on; "This team only" and its POST
  // need resetMemberSpend; the user-level option and its POST need
  // resetUserSpend. With resetUserSpend alone the dialog has no "This team
  // only" option and Confirm POSTs the user route.
  const BASE = ALL_OPS.filter((o) => o !== "resetMemberSpend");
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    "resetMemberSpend=%s resetUserSpend=%s: each reset control shows exactly when its own operation is on (R1)",
    async (memberOn, userOn) => {
      const ops = [
        ...BASE,
        ...(memberOn ? ["resetMemberSpend"] : []),
        ...(userOn ? ["resetUserSpend"] : []),
      ];
      const api = stub(ops, {
        ...withMembers(),
        [`POST ${resetUrl("ada")}`]: () => apiResponse({ data: { ok: true } }),
        "POST /api/litellm/users/u-ada/reset-spend": () =>
          apiResponse({ data: { ok: true } }),
      });
      const u = user();
      renderPanel();
      await outsiderRow();
      const trigger = within(rowOf("Ada Lovelace")).queryByRole("button", {
        name: "Reset spend for Ada Lovelace",
      });
      if (!memberOn && !userOn) {
        expect(trigger).toBeNull();
        return;
      }
      expect(trigger).not.toBeNull();
      if (!trigger) return;
      await u.click(trigger);
      const dialog = await screen.findByRole("alertdialog");
      const teamOnly = within(dialog).queryByRole("radio", {
        name: "This team only",
      });
      const userLevel = within(dialog).queryByRole("radio", {
        name: "User spend (all of LiteLLM)",
      });
      expect(teamOnly !== null).toBe(memberOn && userOn);
      expect(userLevel !== null).toBe(userOn);
      if (userOn && !memberOn) {
        await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await waitFor(() => expect(api.writes()).toHaveLength(1));
        expect(api.writes()[0]?.path).toBe(
          "/api/litellm/users/u-ada/reset-spend",
        );
      }
      if (memberOn && !userOn) {
        await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await waitFor(() => expect(api.writes()).toHaveLength(1));
        expect(api.writes()[0]?.path).toBe(resetUrl("ada"));
      }
    },
  );

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    "resetMemberSpend=%s resetUserSpend=%s: the unlinked row's Reset spend shows when either is on (R1)",
    async (memberOn, userOn) => {
      const ops = [
        ...BASE,
        ...(memberOn ? ["resetMemberSpend"] : []),
        ...(userOn ? ["resetUserSpend"] : []),
      ];
      stub(ops, withMembers());
      renderPanel();
      const row = await outsiderRow();
      const button = within(row).queryByRole("button", {
        name: "Reset spend for ext1@example.test",
      });
      expect(button !== null).toBe(memberOn || userOn);
    },
  );
});

// INV2: Design System - Members panel, "Placing a person by hand", and Access
// Control - "Placing a person by hand". For a caller who may write members each
// row carries `state` (`signed-in`, `invited`, `unknown`) and the matching
// action: Invite (unknown; { emailOrUpn }), Add to team (signed-in with no
// team; { oid }), Approve (invited and signed in; opens the accept
// dialog; the label was "Approve and add" until unit TM2, 2026-11-27). Each confirm names the person and the team, Cancel focused first.
//
// Contract additions to the members response rows (packages/shared
// LiteLLMMembersResponseSchema, route members/route.ts), member writers only:
//   state: "signed-in" | "invited" | "unknown";
//   identityOid: the signed-in identity to place (state "signed-in"), with
//   identityName and identityEmail so the confirm names the person (review B1
//   of unit INV2; Access Control - Same person, T-IV2);
// pending key to approve (state "invited").
// The response may carry `truncated: true` (review W1; Rule 60.17).
describe("MembersPanel placing a person by hand (INV2)", () => {
  const row = (extra: Record<string, unknown>): Record<string, unknown> => ({
    userId: "ext-x",
    email: "x@example.test",
    spend: 1,
    maxBudget: 10,
    rpmLimit: null,
    tpmLimit: null,
    ...extra,
  });
  const unknown = row({
    userId: "ext-1",
    email: "ext1@example.test",
    state: "unknown",
  });
  const signedIn = row({
    userId: "ext-2",
    email: "sam@example.test",
    state: "signed-in",
    identityOid: "oid-sam",
    identityName: "Sam Rowe",
    identityEmail: "sam.rowe@corp.example.com",
  });
  const invited = row({
    userId: "ext-3",
    email: "ivy@example.test",
    state: "invited",
  });
  const CAND = {
    oid: "oid-ivy",
    displayName: "Ivy Chen",
    upn: "ivy@example.test",
    email: "ivy@example.test",
    exact: true,
    signal: "upn",
  };
  const candidates = () => apiResponse({ data: { items: [CAND] } });
  const withRows = () =>
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            candidates: [],
            items: [
              member("ada", "Ada Lovelace", 77.1, 150),
              unknown,
              signedIn,
              invited,
            ],
          },
        }),
      "POST /api/teams/t1/members": () =>
        apiResponse({ data: { ok: true } }, 201),
      "GET /api/teams/t1/members/pending/ivy%40example.test/candidates":
        candidates,
      "GET /api/teams/t1/members/pending/ivy@example.test/candidates":
        candidates,
    });
  const rowByEmail = (email: string) =>
    screen.findByRole("row", { name: new RegExp(email.replace(".", "\\.")) });
  const body = () =>
    JSON.parse(
      String(
        vi.mocked(fetch).mock.calls.find(([, i]) => i?.method === "POST")?.[1]
          ?.body,
      ),
    );

  it("each state offers its own action and no other", async () => {
    withRows();
    renderPanel();
    const names = (r: HTMLElement) =>
      within(r)
        .queryAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "")
        .filter((n) => /invite|add to team|approve/i.test(n));
    expect(names(await rowByEmail("ext1@example.test"))).toEqual([
      "Invite ext1@example.test",
    ]);
    expect(names(await rowByEmail("sam@example.test"))).toEqual([
      "Add to team — sam@example.test",
    ]);
    expect(names(await rowByEmail("ivy@example.test"))).toEqual([
      "Approve ivy@example.test",
    ]);
  });

  it("'Add to team' confirms with the person and the team, Cancel focused first, then sends { oid }", async () => {
    const api = withRows();
    const u = user();
    renderPanel();
    const r = await rowByEmail("sam@example.test");
    await u.click(
      within(r).getByRole("button", { name: "Add to team — sam@example.test" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("sam@example.test");
    expect(dialog).toHaveTextContent("Payments");
    // B1: the dialog names the identity that will be added (name and email),
    // and says the LiteLLM email is not verified (T-IV2).
    expect(dialog).toHaveTextContent("Sam Rowe");
    expect(dialog).toHaveTextContent("sam.rowe@corp.example.com");
    expect(dialog).toHaveTextContent(/not verified/i);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ).toHaveFocus(),
    );
    expect(api.writes()).toEqual([]);

    await u.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({
      method: "POST",
      path: "/api/teams/t1/members",
    });
    expect(body()).toEqual({ oid: "oid-sam" });
  });

  // Rule 60.17, review W1 of unit INV2: a cut identity list is said, not hidden.
  it.each([
    [true, true],
    [false, false],
  ])(
    "truncated: %s in the response shows the truncation note: %s (W1)",
    async (truncated, shown) => {
      stub(ALL_OPS, {
        "GET /api/litellm/teams/t1/members": () =>
          apiResponse({
            data: {
              connected: true,
              candidates: [],
              truncated,
              items: [signedIn],
            },
          }),
      });
      renderPanel();
      await rowByEmail("sam@example.test");
      expect(screen.queryByText(/truncated/i) !== null).toBe(shown);
    },
  );

  it("'Approve' opens the confirmation for the invite key and team, and sends nothing yet (T-TM3)", async () => {
    const api = withRows();
    const u = user();
    renderPanel();
    const r = await rowByEmail("ivy@example.test");
    await u.click(
      within(r).getByRole("button", {
        name: "Approve ivy@example.test",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: /approve/i });
    expect(dialog).toHaveTextContent("ivy@example.test");
    expect(dialog).toHaveTextContent("Payments");
    expect(
      await within(dialog).findByText(
        /Approve Ivy Chen \(ivy@example\.test\)\? They join Payments now/,
      ),
    ).toBeVisible();
    expect(api.writes()).toEqual([]);
  });

  it("no action and no state shown to a reader: a response without state or candidates offers none (T-IV5)", async () => {
    const { state: _s, ...bare } = signedIn;
    void _s;
    stub(["getUserDailySpend"], {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            items: [member("ada", "Ada Lovelace", 77.1, 150), bare],
          },
        }),
    });
    renderPanel();
    await rowByEmail("sam@example.test");
    expect(
      screen.queryByRole("button", {
        name: /invite|add to team|approve/i,
      }),
    ).not.toBeInTheDocument();
  });

  it("a 403 from the add route is shown as an error and nothing else is written (T-IV6)", async () => {
    const api = stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: { connected: true, candidates: [], items: [signedIn] },
        }),
      "POST /api/teams/t1/members": () =>
        apiResponse(
          { error: { code: "FORBIDDEN", message: "Insufficient permission" } },
          403,
        ),
    });
    const u = user();
    renderPanel();
    const r = await rowByEmail("sam@example.test");
    await u.click(
      within(r).getByRole("button", { name: "Add to team — sam@example.test" }),
    );
    await u.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm",
      }),
    );
    expect(await screen.findByText(/insufficient permission/i)).toBeVisible();
    expect(api.writes()).toHaveLength(1);
  });
});

// Unit AP1 (Access Control - Approve without a sign-in, D-AP-7, T-AP8; Design
// System - Team page, round 4): a member whose identity has no last sign-in
// reads "Not signed in yet" in the row. Contract: a members response row may
// carry `signedIn: boolean` (false = never signed in; never the sign-in time).
describe("MembersPanel Not signed in yet (T-AP8)", () => {
  it("a member with signedIn false shows 'Not signed in yet'; one who signed in does not", async () => {
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            candidates: [],
            items: [
              {
                ...member("pat", "Pat Quinn", 3, 10),
                signedIn: false,
              },
              {
                ...member("ada", "Ada Lovelace", 77.1, 150),
                signedIn: true,
              },
            ],
          },
        }),
    });
    renderPanel();
    await screen.findByText("Pat Quinn");
    expect(rowOf("Pat Quinn")).toHaveTextContent("Not signed in yet");
    expect(rowOf("Ada Lovelace")).not.toHaveTextContent("Not signed in yet");
  });
});

// Design System -- Section states (unit P5S2, T-P5S3): a team with no members
// is the shared EmptyState, not a bare paragraph; a read that fails is the
// section's error (Rule 60.17), never this empty state.
describe("MembersPanel empty state (T-P5S3)", () => {
  it("T-P5S3: a team with no members shows the EmptyState and no table", async () => {
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({ data: { connected: true, candidates: [], items: [] } }),
    });
    renderPanel();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      /no members in this team/i,
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("T-P5S3: a team with members shows no EmptyState", async () => {
    stub();
    renderPanel();
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });
});

// Source: Design System - "Team page member list (unit TMV1)", TMV-D1 (Role:
// Team lead or Member, "—" for a row with no app membership), TMV-D2 (Joined
// as a Sydney date with its zone label, Rule 20.15; "—" when absent), TMV-D3
// (Spend as before; a spend hidden by the cap keeps its words, never 0; LD23), TMV-D4 (every column
// but Actions sorts with the one SortableHeader; URL keys `msort` / `mdir`;
// "No limit" is the largest budget; no parameter keeps today's order), TMV-D5
// (below md the cards follow the order, show Role and Joined, no sort
// control) and T-TMV2, T-TMV3, T-TMV4, T-TMV6. The sort function itself is
// proved in member-sort.test.ts (T-TMV5).
describe("MembersPanel role, joined and sorting (TMV1; T-TMV2, T-TMV3, T-TMV4, T-TMV6)", () => {
  const withApp = (
    oid: string,
    name: string,
    spend: number | undefined,
    maxBudget: number | null,
    role: "lead" | "member",
    joinedAt: string,
  ) => ({ ...member(oid, name, spend, maxBudget), role, joinedAt });
  const liteOnly = () => {
    const row: Record<string, unknown> = member("cy", "Cy Poe", 40, 40);
    delete row.oid;
    return row;
  };
  // 2026-11-03T10:00Z is 3 Nov 21:00 AEDT; 2026-10-01T00:00Z is 1 Oct 10:00
  // AEST (summer time starts on Sunday 4 Oct 2026); 2026-08-15T03:00Z is AEST.
  const TMV_MEMBERS = {
    connected: true,
    candidates: [],
    items: [
      withApp("ada", "Ada Lovelace", 77.1, 150, "lead", "2026-11-03T10:00:00Z"),
      withApp("bob", "Bob Builder", 130, 150, "member", "2026-10-01T00:00:00Z"),
      liteOnly(),
      withApp(
        "dee",
        "Dee Nolimit",
        undefined,
        null,
        "member",
        "2026-08-15T03:00:00Z",
      ),
    ],
  };
  const NAMES = ["Ada Lovelace", "Bob Builder", "Cy Poe", "Dee Nolimit"];
  const stubTmv = () =>
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({ data: TMV_MEMBERS }),
    });
  const render = (searchParams: Record<string, string> = {}) =>
    renderWithProviders(
      <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      { searchParams },
    );
  const cells = (name: string) =>
    within(rowOf(name))
      .getAllByRole("cell")
      .map((c) => c.textContent ?? "");
  const tableOrder = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => NAMES.find((n) => r.textContent?.includes(n)));
  const listOrder = () =>
    within(screen.getByRole("list", { name: "Team members" }))
      .getAllByRole("listitem")
      .map((li) => NAMES.find((n) => li.textContent?.includes(n)));

  it("T-TMV2: Role shows Team lead and Member, and a LiteLLM-only row shows —", async () => {
    stubTmv();
    render();
    await screen.findByText("Ada Lovelace");

    expect(screen.getByRole("columnheader", { name: /Role/ })).toBeVisible();
    expect(cells("Ada Lovelace")[1]).toBe("Team lead");
    expect(cells("Bob Builder")[1]).toBe("Member");
    expect(cells("Cy Poe")[1]).toBe("—");
  });

  // TMV-D1 (amended 2026-12-02): a scope holder with no membership record.
  it("T-TMV2: a row with role lead and no joinedAt shows Team lead and Joined — (TMV-D1)", async () => {
    stub(ALL_OPS, {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            connected: true,
            candidates: [],
            items: [
              { ...member("ada", "Ada Lovelace", 77.1, 150), role: "lead" },
            ],
          },
        }),
    });
    render();
    await screen.findByText("Ada Lovelace");

    expect(cells("Ada Lovelace")[1]).toBe("Team lead");
    expect(cells("Ada Lovelace")[2]).toBe("—");
  });

  it("T-TMV3: Joined is the Sydney date with its zone label, and — when absent", async () => {
    stubTmv();
    render();
    await screen.findByText("Ada Lovelace");

    expect(cells("Ada Lovelace")[2]).toBe("3 Nov 2026 AEDT");
    expect(cells("Bob Builder")[2]).toBe("1 Oct 2026 AEST");
    expect(cells("Cy Poe")[2]).toBe("—");
  });

  // TMV-D3 agent decision 2026-12-02: a spend the Organisation cap hides
  // (LD23) keeps "Hidden until per-user reporting is approved"; never $0.
  it("T-TMV4: Spend is the figure the row already had, and a spend hidden by the cap keeps its words (LD23; TMV-D3), never $0", async () => {
    stubTmv();
    render();
    await screen.findByText("Ada Lovelace");

    expect(cells("Ada Lovelace")[3]).toBe("$77.10");
    expect(cells("Bob Builder")[3]).toBe("$130.00");
    expect(cells("Dee Nolimit")[3]).toBe(
      "Hidden until per-user reporting is approved",
    );
    expect(cells("Dee Nolimit")[3]).not.toContain("$0");
  });

  it("T-TMV6: with no parameter the order is today's, and every column but Actions is a sort button with aria-sort", async () => {
    stubTmv();
    render();
    await screen.findByText("Ada Lovelace");

    expect(tableOrder()).toEqual(NAMES);
    for (const label of ["Member", "Role", "Joined", "Spend", "Budget"]) {
      const header = screen.getByRole("columnheader", { name: label });
      expect(within(header).getByRole("button", { name: label })).toBeVisible();
      expect(header).toHaveAttribute("aria-sort", "none");
    }
    expect(
      within(screen.getByRole("columnheader", { name: "Actions" })).queryByRole(
        "button",
      ),
    ).toBeNull();
  });

  it("T-TMV6: a header click sorts the rows in the browser and writes msort and mdir to the URL; a second click reverses", async () => {
    stubTmv();
    const onUrlUpdate = vi.fn();
    const u = user();
    renderWithProviders(
      <MembersPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />,
      { onUrlUpdate },
    );
    await screen.findByText("Ada Lovelace");
    const joined = () => screen.getByRole("columnheader", { name: "Joined" });

    await u.click(within(joined()).getByRole("button"));
    await vi.waitFor(() =>
      expect(tableOrder()).toEqual([
        "Dee Nolimit",
        "Bob Builder",
        "Ada Lovelace",
        "Cy Poe",
      ]),
    );
    expect(joined()).toHaveAttribute("aria-sort", "ascending");
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        queryString: expect.stringMatching(/msort=joined/),
      }),
    );

    await u.click(within(joined()).getByRole("button"));
    await vi.waitFor(() =>
      expect(tableOrder()).toEqual([
        "Ada Lovelace",
        "Bob Builder",
        "Dee Nolimit",
        "Cy Poe",
      ]),
    );
    expect(joined()).toHaveAttribute("aria-sort", "descending");
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        queryString: expect.stringMatching(/mdir=desc/),
      }),
    );
    expect(
      onUrlUpdate.mock.calls.every(
        ([update]) => !/(^|[?&])(sort|dir)=/.test(update.queryString),
      ),
    ).toBe(true);
  });

  it.each([
    ["spend", "asc", ["Cy Poe", "Ada Lovelace", "Bob Builder", "Dee Nolimit"]],
    ["spend", "desc", ["Bob Builder", "Ada Lovelace", "Cy Poe", "Dee Nolimit"]],
    ["budget", "asc", ["Cy Poe", "Ada Lovelace", "Bob Builder", "Dee Nolimit"]],
    [
      "budget",
      "desc",
      ["Dee Nolimit", "Ada Lovelace", "Bob Builder", "Cy Poe"],
    ],
  ] as const)(
    "T-TMV6: msort=%s mdir=%s in the URL orders the table (missing spend last; No limit the largest budget)",
    async (key, dir, expected) => {
      stubTmv();
      render({ msort: key, mdir: dir });
      await screen.findByText("Ada Lovelace");

      expect(tableOrder()).toEqual([...expected]);
    },
  );

  it("T-TMV6 / TMV-D5: below md the cards follow the order, show Role and Joined, and carry no sort control", async () => {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 500,
    });
    try {
      stubTmv();
      render({ msort: "joined", mdir: "desc" });
      await screen.findByText("Ada Lovelace");

      expect(screen.queryByRole("table")).toBeNull();
      expect(listOrder()).toEqual([
        "Ada Lovelace",
        "Bob Builder",
        "Dee Nolimit",
        "Cy Poe",
      ]);
      const ada = within(screen.getByRole("list", { name: "Team members" }))
        .getAllByRole("listitem")
        .find((li) => li.textContent?.includes("Ada Lovelace"))!;
      expect(within(ada).getByText("Role")).toBeVisible();
      expect(within(ada).getByText("Team lead")).toBeVisible();
      expect(within(ada).getByText("Joined")).toBeVisible();
      expect(within(ada).getByText("3 Nov 2026 AEDT")).toBeVisible();
      expect(screen.queryByRole("columnheader")).toBeNull();
      for (const label of ["Member", "Role", "Joined", "Spend", "Budget"]) {
        expect(screen.queryByRole("button", { name: label })).toBeNull();
      }
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });
});

// RV1 (Design System - "Layout defects on small and medium screens", RV-D7,
// T-RV9; defects.md D1): from md up each row action of the member list is an
// icon button that keeps the accessible name its text button had, carries a
// tooltip (title) naming the action, and the actions never wrap. The names
// are the ones the tests above already find, so none of them is edited.
describe("MembersPanel row actions as icon buttons (RV-D7, T-RV9, D1)", () => {
  const ACTIONS = [
    ["Daily spend for Ada Lovelace", "Daily spend"],
    ["Remove Ada Lovelace", "Remove"],
    ["Reset spend for Ada Lovelace", "Reset spend"],
    ["Reset budget for Ada Lovelace", "Reset budget"],
    ["Disable Ada Lovelace", "Disable"],
    ["Enable Ada Lovelace", "Enable"],
    ["Edit limits for Ada Lovelace", "Edit limits"],
  ] as const;

  it.each(ACTIONS)(
    "%s is an icon button named as before with the tooltip '%s'",
    async (name, text) => {
      stub([...ALL_OPS, "getUserDailySpend"]);
      renderPanel();
      await screen.findByRole("button", { name });
      const button = within(rowOf("Ada Lovelace")).getByRole("button", {
        name,
      });
      expectIconAction(button, text);
    },
  );

  it("the actions of a row share one non-wrapping group (D1: Actions cell 2 lines)", async () => {
    stub([...ALL_OPS, "getUserDailySpend"]);
    renderPanel();
    const button = await screen.findByRole("button", {
      name: "Reset spend for Ada Lovelace",
    });
    expectActionsOnOneLine(button);
    for (const [name] of ACTIONS) {
      expect(
        within(rowOf("Ada Lovelace"))
          .getByRole("button", { name })
          .closest(".flex-nowrap"),
      ).toBe(button.closest(".flex-nowrap"));
    }
  });

  it("a member outside the dashboard keeps its actions on one line too (D1)", async () => {
    stub([...ALL_OPS, "getUserDailySpend"], {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            ...MEMBERS,
            litellmTeamId: "ll-1",
            items: [
              ...MEMBERS.items,
              {
                userId: "u-ext1",
                email: "ext1@example.test",
                spend: 3,
                maxBudget: null,
                rpmLimit: null,
                tpmLimit: null,
              },
            ],
          },
        }),
    });
    renderPanel();
    const button = await screen.findByRole("button", {
      name: "Reset budget for ext1@example.test",
    });
    expectActionsOnOneLine(button);
  });

  it("the member cell is a primary line and one muted line; 'Not signed in yet' is a badge on the primary line (RV-D7)", async () => {
    stub([...ALL_OPS, "getUserDailySpend"], {
      "GET /api/litellm/teams/t1/members": () =>
        apiResponse({
          data: {
            ...MEMBERS,
            items: [
              { ...member("ada", "Ada Lovelace", 77.1, 150), signedIn: false },
            ],
          },
        }),
    });
    renderPanel();
    await screen.findByRole("button", { name: "Reset spend for Ada Lovelace" });
    const cell = within(rowOf("Ada Lovelace"))
      .getByText("Not signed in yet")
      .closest("td");
    expect(cell).not.toBeNull();
    const badge = within(cell as HTMLElement).getByText("Not signed in yet");
    const email = within(cell as HTMLElement).getByText("ada@example.test");
    const name = within(cell as HTMLElement).getByText("Ada Lovelace");
    // The name and the badge share a line that does not hold the address.
    let line = name.parentElement;
    while (line && !line.contains(badge)) line = line.parentElement;
    expect(line).not.toBe(cell);
    expect(line).not.toContainElement(email);
  });
});

// Rule 60.30 / RV-D7 (2a): the card's action scroller has vertical padding so
// focus rings are not clipped.
describe("MembersPanel card action scroller (Rule 60.30)", () => {
  it("carries vertical padding", async () => {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 500,
    });
    try {
      stub([...ALL_OPS, "getUserDailySpend"]);
      renderPanel();
      const list = await screen.findByRole("list", { name: "Team members" });
      const button = within(list).getAllByRole("button", {
        name: /^Reset spend for /,
      })[0] as HTMLElement;
      const scroller = button.closest(".overflow-x-auto") as HTMLElement;
      expect(scroller.className).toMatch(/(^|\s)(py-1|p-1)(\s|$)/);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });
});
