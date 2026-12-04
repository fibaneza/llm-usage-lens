import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SectionBoundary } from "@/components/display/SectionBoundary";
import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import {
  expectActionsOnOneLine,
  expectIconAction,
} from "@/test/support/icon-action";
import { renderWithProviders } from "@/test/support/render-providers";

import { LiteLLMTeamLinksSection } from "./LiteLLMTeamLinksSection";
import { LiteLLMTeamMembersPanel } from "./LiteLLMTeamMembersPanel";

// Sources: Design System - "Reset any LiteLLM user" (unit RS2, D-RS7): on
// Management -> LiteLLM -> LiteLLM teams a team row opens its members, each with
// Reset spend and Reset budget for Admin and org-admin; the auditor sees the list
// and no button; LiteLLM spec - API routes (GET
// /api/litellm/proxy-teams/[litellmTeamId]/members, D-RS6, T-RS8; the two POST
// member routes, D-RS4), D-RS2 (a control whose operation is off is absent),
// T-RS7. Route authorization and scoping are asserted with the routes.
//
// Contract (new module components/settings/litellm-panel/LiteLLMTeamMembersPanel.tsx):
//   LiteLLMTeamMembersPanel({ litellmTeamId, teamName, canReset }:
//     { litellmTeamId: string; teamName: string; canReset: boolean })
//   GETs /api/litellm/proxy-teams/${litellmTeamId}/members ->
//   { configured?: false, enabledOperations: string[], items: [{ userId,
//     email, spend?, maxBudget?: number|null, person: { oid, name }|null }] }
//   (spec row, agent decision 2026-11-23; also carries litellmTeamId)
//   and renders a table named `Members of ${teamName}` (row = member; shows
//   spend, budget, the app person or "Not linked"). With canReset, per row and
//   per enabled operation (resetMemberSpend / resetMemberBudget): a button
//   `Reset spend for ${label}` / `Reset budget for ${label}` (label = person.name,
//   else email) that opens an AlertDialog (Cancel, Confirm) and on
//   Confirm POSTs /api/litellm/proxy-teams/${litellmTeamId}/members/${userId}/reset-spend
//   or /reset-budget (no body).
// LiteLLMTeamLinksSection gains a table named "LiteLLM teams" with one row per
// `litellmTeams` entry and a button `Members of ${alias}` that shows the panel.
// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);
// RV1 (RV-D7): below md the members are a card list; the width is a mock, as
// in the other card tests.
const mobile = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile.on }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Call = { method: string; path: string };

const MEMBERS = {
  litellmTeamId: "ll-111",
  enabledOperations: ["resetMemberSpend", "resetMemberBudget"],
  items: [
    {
      userId: "ll-ada",
      email: "ada@example.test",
      spend: 6,
      maxBudget: 10,
      person: { oid: "oid-ada", name: "Ada Lovelace" },
    },
    {
      userId: "ll-zed",
      email: "zed@example.test",
      spend: 2,
      maxBudget: null,
      person: null,
    },
  ],
};

function stub(members: unknown = MEMBERS, post?: () => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, path });
      if (path === "/api/litellm/team-links") {
        return Promise.resolve(
          apiResponse({
            data: {
              items: [],
              configured: true,
              litellmTeams: [
                { litellmTeamId: "ll-111", alias: "Alpha" },
                { litellmTeamId: "ll-222", alias: "Beta" },
              ],
            },
          }),
        );
      }
      if (method === "POST") {
        return Promise.resolve(post?.() ?? apiResponse({ data: { ok: true } }));
      }
      if (path === "/api/litellm/proxy-teams/ll-111/members") {
        return Promise.resolve(
          members instanceof Object && "status" in members
            ? (members as Response)
            : apiResponse({ data: members }),
        );
      }
      return Promise.resolve(apiError(404, "NOT_FOUND", "unexpected " + path));
    }),
  );
  return calls;
}
const writes = (calls: Call[]) => calls.filter((c) => c.method === "POST");
const rowOf = (text: string) =>
  screen.getByRole("row", { name: new RegExp(text) });
const panel = (canReset: boolean) =>
  renderWithProviders(
    <LiteLLMTeamMembersPanel
      litellmTeamId="ll-111"
      teamName="Alpha"
      canReset={canReset}
    />,
  );

describe("LiteLLMTeamMembersPanel (RS2, T-RS7)", () => {
  it("lists each member with spend, budget and the app person or none (D-RS6)", async () => {
    stub();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    expect(rowOf("ada@example.test")).toHaveTextContent("$6.00");
    expect(rowOf("ada@example.test")).toHaveTextContent("Ada Lovelace");
    expect(rowOf("zed@example.test")).toHaveTextContent("No budget");
    expect(rowOf("zed@example.test")).not.toHaveTextContent("Ada Lovelace");
  });

  it("admin and org-admin (canReset): each member has Reset spend and Reset budget (D-RS7)", async () => {
    stub();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    for (const [row, label] of [
      ["ada@example.test", "Ada Lovelace"],
      ["zed@example.test", "zed@example.test"],
    ] as const) {
      expect(
        within(rowOf(row)).getByRole("button", {
          name: `Reset spend for ${label}`,
        }),
      ).toBeEnabled();
      expect(
        within(rowOf(row)).getByRole("button", {
          name: `Reset budget for ${label}`,
        }),
      ).toBeEnabled();
    }
  });

  it("the auditor (canReset false) sees the list and no button (D-RS7, T-RS7)", async () => {
    stub();
    panel(false);
    await screen.findByRole("table", { name: "Members of Alpha" });
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  it.each([
    ["resetMemberSpend", "Reset spend"],
    ["resetMemberBudget", "Reset budget"],
  ])(
    "while %s is off there is no '%s' button (D-RS2, T-RS7)",
    async (op, text) => {
      stub({
        ...MEMBERS,
        enabledOperations: MEMBERS.enabledOperations.filter((o) => o !== op),
      });
      panel(true);
      await screen.findByRole("table", { name: "Members of Alpha" });
      expect(
        screen.queryByRole("button", { name: new RegExp(`^${text}`) }),
      ).toBeNull();
    },
  );

  it.each([
    ["Reset spend", "reset-spend"],
    ["Reset budget", "reset-budget"],
  ])(
    "%s confirms in an AlertDialog and POSTs the LiteLLM-id member route, no body (D-RS4)",
    async (text, action) => {
      const calls = stub();
      const user = userEvent.setup();
      panel(true);
      await screen.findByRole("table", { name: "Members of Alpha" });
      await user.click(
        within(rowOf("zed@example.test")).getByRole("button", {
          name: `${text} for zed@example.test`,
        }),
      );
      const dialog = await screen.findByRole("alertdialog");
      expect(writes(calls)).toEqual([]);
      await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(writes(calls)).toHaveLength(1));
      expect(writes(calls)[0]?.path).toBe(
        `/api/litellm/proxy-teams/ll-111/members/ll-zed/${action}`,
      );
    },
  );

  // Rule 60 / RV-D7 (CI failure, e2e/reset-spend-users.spec.ts): a resize that
  // switches table <-> cards never closes an open row dialog.
  it.each([
    ["Reset spend", "reset-spend"],
    ["Reset budget", "reset-budget"],
  ])(
    "an open '%s' dialog survives the table -> cards switch and still confirms (RV-D7)",
    async (text, action) => {
      const calls = stub();
      const user = userEvent.setup();
      const ui = (
        <LiteLLMTeamMembersPanel
          litellmTeamId="ll-111"
          teamName="Alpha"
          canReset
        />
      );
      const view = renderWithProviders(ui);
      try {
        await screen.findByRole("table", { name: "Members of Alpha" });
        await user.click(
          within(rowOf("zed@example.test")).getByRole("button", {
            name: `${text} for zed@example.test`,
          }),
        );
        await screen.findByRole("alertdialog");
        mobile.on = true;
        view.rerender(
          <LiteLLMTeamMembersPanel
            litellmTeamId="ll-111"
            teamName="Alpha"
            canReset
          />,
        );
        await waitFor(() =>
          expect(
            screen.queryByRole("table", { hidden: true }),
          ).not.toBeInTheDocument(),
        );
        const dialog = screen.getByRole("alertdialog");
        expect(writes(calls)).toEqual([]);
        await user.click(
          within(dialog).getByRole("button", { name: "Confirm" }),
        );
        await waitFor(() => expect(writes(calls)).toHaveLength(1));
        expect(writes(calls)[0]?.path).toBe(
          `/api/litellm/proxy-teams/ll-111/members/ll-zed/${action}`,
        );
      } finally {
        mobile.on = false;
      }
    },
  );

  // Rule 60.30 (WCAG 2.4.3): focus returns to the control that opened a dialog.
  it.each([["Reset spend"], ["Reset budget"]])(
    "Escape closes the '%s' dialog and focus returns to its trigger (Rule 60.30)",
    async (text) => {
      stub();
      const user = userEvent.setup();
      panel(true);
      await screen.findByRole("table", { name: "Members of Alpha" });
      const name = `${text} for zed@example.test`;
      await user.click(
        within(rowOf("zed@example.test")).getByRole("button", { name }),
      );
      await screen.findByRole("alertdialog");
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(rowOf("zed@example.test")).getByRole("button", { name }),
        ),
      );
    },
  );

  // Rule 60.30: the layout switched while the dialog was open.
  it("after the table -> cards switch, Escape focuses the card's button with the same name (Rule 60.30)", async () => {
    stub();
    const user = userEvent.setup();
    const view = renderWithProviders(
      <LiteLLMTeamMembersPanel
        litellmTeamId="ll-111"
        teamName="Alpha"
        canReset
      />,
    );
    const name = "Reset spend for zed@example.test";
    try {
      await screen.findByRole("table", { name: "Members of Alpha" });
      await user.click(
        within(rowOf("zed@example.test")).getByRole("button", { name }),
      );
      await screen.findByRole("alertdialog");
      mobile.on = true;
      view.rerender(
        <LiteLLMTeamMembersPanel
          litellmTeamId="ll-111"
          teamName="Alpha"
          canReset
        />,
      );
      const list = await screen.findByRole("list", {
        name: "Members of Alpha",
        hidden: true,
      });
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(list).getByRole("button", { name }),
        ),
      );
    } finally {
      mobile.on = false;
    }
  });

  // R4 (review r1): the Settings dialog carries the D-RS9 text.
  it("the Reset spend confirm says usage history, cost data and the audit log do not change (D-RS9, R4)", async () => {
    const text = "Reset spend";
    stub();
    const user = userEvent.setup();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    await user.click(
      within(rowOf("zed@example.test")).getByRole("button", {
        name: `${text} for zed@example.test`,
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      /usage history, cost data and the audit log do not change/i,
    );
  });

  it("a refused reset shows the server's message (D-RS5 409)", async () => {
    stub(MEMBERS, () =>
      apiError(409, "PRIVILEGED_TARGET", "This LiteLLM user cannot be reset"),
    );
    const user = userEvent.setup();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    await user.click(
      screen.getByRole("button", { name: "Reset spend for zed@example.test" }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm",
      }),
    );
    expect(
      await screen.findByText(/This LiteLLM user cannot be reset/),
    ).toBeInTheDocument();
  });

  it("an empty team says so (States)", async () => {
    stub({ ...MEMBERS, items: [] });
    panel(true);
    expect(await screen.findByText(/no members/i)).toBeInTheDocument();
  });
});

describe("LiteLLMTeamLinksSection LiteLLM teams table (RS2, T-RS7)", () => {
  it.each([
    ["admin or org-admin (canEdit)", true, true],
    ["the auditor (read-only)", false, false],
  ])(
    "a team row opens its members; %s: reset buttons %s (D-RS7)",
    async (_n, canEdit, buttons) => {
      const calls = stub();
      const user = userEvent.setup();
      renderWithProviders(<LiteLLMTeamLinksSection canEdit={canEdit} />);
      const table = await screen.findByRole("table", { name: "LiteLLM teams" });
      expect(within(table).getByText("Beta")).toBeInTheDocument();
      await user.click(
        within(table).getByRole("button", { name: "Members of Alpha" }),
      );
      await screen.findByRole("table", { name: "Members of Alpha" });
      expect(calls.map((c) => c.path)).toContain(
        "/api/litellm/proxy-teams/ll-111/members",
      );
      expect(
        screen.queryAllByRole("button", { name: /^Reset spend for/ }).length >
          0,
      ).toBe(buttons);
    },
  );
});

// Design System -- Section states (unit P5S2; T-P5S1, T-P5S2, T-P5S3), Rule
// 60.17: the members read's failure reaches a section boundary ("Couldn't
// load ..." with Retry, the server message not shown inline); no member is the
// shared EmptyState. The panel is rendered in a boundary, as the proxy team
// page's Members Panel and the teams table's inline panel give it one.
describe("LiteLLMTeamMembersPanel section states (T-P5S1..T-P5S3)", () => {
  const MEMBERS_PATH = "/api/litellm/proxy-teams/ll-111/members";
  const inBoundary = () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    return renderWithProviders(
      <SectionBoundary title="members">
        <LiteLLMTeamMembersPanel
          litellmTeamId="ll-111"
          teamName="Alpha"
          canReset
        />
      </SectionBoundary>,
    );
  };

  it('T-P5S1: a failing members read is "Couldn\'t load" with Retry, not an inline message or an empty state', async () => {
    stub(apiError(500, "INTERNAL_ERROR", "Members exploded"));
    inBoundary();
    expect(await screen.findByText(/couldn't load/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("Members exploded")).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("T-P5S2: Retry runs the members read again and the table then renders", async () => {
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), "http://localhost").pathname;
        if (path !== MEMBERS_PATH) {
          return Promise.resolve(apiError(404, "NOT_FOUND", "no stub"));
        }
        reads += 1;
        return Promise.resolve(
          reads === 1
            ? apiError(500, "INTERNAL_ERROR", "boom")
            : apiResponse({ data: MEMBERS }),
        );
      }),
    );
    inBoundary();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("table", { name: "Members of Alpha" }),
    ).toBeInTheDocument();
    expect(reads).toBe(2);
  });

  it("T-P5S3: a team with no member is the EmptyState and no table", async () => {
    stub({ ...MEMBERS, items: [] });
    inBoundary();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      /no members in alpha/i,
    );
    expect(screen.queryByRole("table")).toBeNull();
  });
});

// RV1 (Design System - "Layout defects on small and medium screens", RV-D7,
// T-RV9; defects.md D7): from md up the Reset spend and Reset budget actions
// are icon buttons that keep the names above (`Reset spend for ${label}`), with
// a tooltip, on one non-wrapping line. Below md (375: the table hid Budget and
// Actions behind a sideways scroll) the members are cards: a list named
// `Members of ${teamName}` whose items hold the member's address as the title,
// the Dashboard user, Spend and Budget as label and value pairs, and the
// actions in one non-wrapping row at the bottom, under the same names.
describe("LiteLLMTeamMembersPanel row actions (RV-D7, T-RV9, D7)", () => {
  it.each([
    ["Reset spend for Ada Lovelace", "Reset spend"],
    ["Reset budget for Ada Lovelace", "Reset budget"],
  ])("%s is an icon button with the tooltip '%s'", async (name, text) => {
    stub();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    expectIconAction(
      within(rowOf("ada@example.test")).getByRole("button", { name }),
      text,
    );
  });

  it("both actions of a row share one non-wrapping group (D7: Actions cell 2 lines at 768)", async () => {
    stub();
    panel(true);
    await screen.findByRole("table", { name: "Members of Alpha" });
    const row = rowOf("ada@example.test");
    const spend = within(row).getByRole("button", {
      name: "Reset spend for Ada Lovelace",
    });
    const budget = within(row).getByRole("button", {
      name: "Reset budget for Ada Lovelace",
    });
    expectActionsOnOneLine(spend);
    expect(spend.closest(".flex-nowrap")).toBe(budget.closest(".flex-nowrap"));
  });
});

describe("LiteLLMTeamMembersPanel cards below md (RV-D7, D7)", () => {
  const cards = async () => {
    mobile.on = true;
    stub();
    panel(true);
    const list = await screen.findByRole("list", { name: "Members of Alpha" });
    const item = (text: string) =>
      within(list)
        .getAllByRole("listitem")
        .find((li) => li.textContent?.includes(text)) as HTMLElement;
    return { list, item };
  };
  afterEach(() => {
    mobile.on = false;
  });

  it("renders one card per member and no table", async () => {
    const { list, item } = await cards();
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const ada = item("ada@example.test");
    expect(within(ada).getByText("ada@example.test")).toBeVisible();
    for (const label of ["Dashboard user", "Spend", "Budget"]) {
      expect(within(ada).getByText(label)).toBeVisible();
    }
    expect(ada).toHaveTextContent("Ada Lovelace");
    expect(ada).toHaveTextContent("$6.00");
    expect(ada).toHaveTextContent("$10.00");
    expect(item("zed@example.test")).toHaveTextContent("Not linked");
    expect(item("zed@example.test")).toHaveTextContent("No budget");
  });

  it("each card's actions keep their names and share one non-wrapping row", async () => {
    const { item } = await cards();
    const ada = item("ada@example.test");
    const spend = within(ada).getByRole("button", {
      name: "Reset spend for Ada Lovelace",
    });
    const budget = within(ada).getByRole("button", {
      name: "Reset budget for Ada Lovelace",
    });
    expectActionsOnOneLine(spend);
    expect(spend.closest(".flex-nowrap")).toBe(budget.closest(".flex-nowrap"));
  });

  it("the auditor's cards carry no action button (T-RS7)", async () => {
    mobile.on = true;
    stub();
    panel(false);
    await screen.findByRole("list", { name: "Members of Alpha" });
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  it("a card's Reset spend still confirms and POSTs the LiteLLM-id route (D-RS4)", async () => {
    const { item } = await cards();
    // `cards` stubbed fetch; read the calls through the stubbed global.
    const user = userEvent.setup();
    await user.click(
      within(item("zed@example.test")).getByRole("button", {
        name: "Reset spend for zed@example.test",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(([, init]) => init?.method === "POST")
          .map(([url]) => String(url)),
      ).toEqual(["/api/litellm/proxy-teams/ll-111/members/ll-zed/reset-spend"]),
    );
  });
});

// Design System - RV-D7 (2a): the card's definition grid is one column under
// 480px and two from there; its action scroller has vertical padding so focus
// rings are not clipped (Rule 60.30).
describe("LiteLLMTeamMembersPanel card layout (RV-D7, Rule 60.30)", () => {
  afterEach(() => {
    mobile.on = false;
  });

  it("the card dl is one column below 480px and two from min-[480px]", async () => {
    mobile.on = true;
    stub();
    panel(true);
    const list = await screen.findByRole("list", { name: "Members of Alpha" });
    const dl = list.querySelector("dl") as HTMLElement;
    expect(dl).toHaveClass("grid-cols-1", "min-[480px]:grid-cols-2");
    expect(dl).not.toHaveClass("grid-cols-2");
  });

  it("the card's action scroller carries vertical padding (focus ring not clipped)", async () => {
    mobile.on = true;
    stub();
    panel(true);
    const list = await screen.findByRole("list", { name: "Members of Alpha" });
    const button = within(list).getAllByRole("button", {
      name: /^Reset spend for /,
    })[0] as HTMLElement;
    const scroller = button.closest(".overflow-x-auto") as HTMLElement;
    expect(scroller.className).toMatch(/(^|\s)(py-1|p-1)(\s|$)/);
  });
});
