import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/support/render-providers";

import { MemberSpendTable, type MemberSum } from "./MemberSumDetail";

// Sources: Design System - "Team page member list (unit TMV1)", TMV-D1 (Role
// and Joined), TMV-D2 (Sydney date with zone label, Rule 20.15), TMV-D3
// coordinator ruling (the member-sum table of the Team page's Spend panel gets
// the columns and the sort as an OPT-IN, so Cost by team's sum of members -
// TeamSumOfMembers, TeamsLiteLLMPanel - renders exactly as before), TMV-D4
// (one SortableHeader, URL keys msort / mdir, missing last), TMV-D6 and
// T-TMV2, T-TMV3, T-TMV4, T-TMV6; App Teams - Member sum step 4 (an unmatched
// member is "not in LiteLLM", never $0).
//
// Contract: <MemberSpendTable members teamPageColumns /> - the boolean prop
// `teamPageColumns` (default false) adds the Role and Joined columns and makes
// Member, Role, Joined and Spend sortable. Rows carry optional `role` and
// `joinedAt` from the member-sum schema.
const MEMBERS: MemberSum["members"] = [
  {
    oid: "oid-u1",
    name: "Una One",
    matched: true,
    spend: 3.5,
    role: "lead",
    joinedAt: "2026-11-03T10:00:00Z",
  },
  {
    oid: "oid-u2",
    name: "Dos Two",
    matched: true,
    spend: 0.5,
    role: "member",
    joinedAt: "2026-10-01T00:00:00Z",
  },
  { oid: "oid-u3", name: "Tres Three", matched: false },
];
const NAMES = ["Una One", "Dos Two", "Tres Three"];
const bodyOrder = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => NAMES.find((n) => r.textContent?.includes(n)));
const cellsOf = (name: string) =>
  within(screen.getByRole("row", { name: new RegExp(name) }))
    .getAllByRole("cell")
    .map((c) => c.textContent ?? "");

describe("MemberSpendTable without the opt-in (Cost by team sum of members; TMV-D3 ruling)", () => {
  it("renders as today: Member and Spend only, no Role or Joined, no sort buttons, the rows' order", () => {
    renderWithProviders(<MemberSpendTable members={MEMBERS} />);

    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["Member", "Spend"]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(bodyOrder()).toEqual(NAMES);
    expect(cellsOf("Una One")).toEqual(["Una One", "$3.50"]);
    expect(cellsOf("Tres Three")[1]).toMatch(/not in LiteLLM/i);
  });

  it("ignores msort in the URL (the order stays the rows')", () => {
    renderWithProviders(<MemberSpendTable members={MEMBERS} />, {
      searchParams: { msort: "spend", mdir: "asc" },
    });
    expect(bodyOrder()).toEqual(NAMES);
  });
});

describe("MemberSpendTable with teamPageColumns (Team page, unlinked team; T-TMV2, T-TMV3, T-TMV4, T-TMV6)", () => {
  it("T-TMV2 / T-TMV3: shows Role (Team lead / Member / —) and Joined (Sydney date with zone / —) after Member", () => {
    renderWithProviders(<MemberSpendTable members={MEMBERS} teamPageColumns />);

    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["Member", "Role", "Joined", "Spend"]);
    expect(cellsOf("Una One").slice(0, 3)).toEqual([
      "Una One",
      "Team lead",
      "3 Nov 2026 AEDT",
    ]);
    expect(cellsOf("Dos Two").slice(0, 3)).toEqual([
      "Dos Two",
      "Member",
      "1 Oct 2026 AEST",
    ]);
    expect(cellsOf("Tres Three").slice(0, 3)).toEqual(["Tres Three", "—", "—"]);
  });

  it("T-TMV4: spend is the figure the row already had; an unmatched member stays 'not in LiteLLM', never $0", () => {
    renderWithProviders(<MemberSpendTable members={MEMBERS} teamPageColumns />);

    expect(cellsOf("Una One")[3]).toBe("$3.50");
    expect(cellsOf("Tres Three")[3]).toMatch(/not in LiteLLM/i);
    expect(cellsOf("Tres Three")[3]).not.toContain("$");
  });

  it("T-TMV6: Member, Role, Joined and Spend are sort buttons with aria-sort; with no parameter the order is the rows'", () => {
    renderWithProviders(<MemberSpendTable members={MEMBERS} teamPageColumns />);

    expect(bodyOrder()).toEqual(NAMES);
    for (const label of ["Member", "Role", "Joined", "Spend"]) {
      const header = screen.getByRole("columnheader", { name: label });
      expect(within(header).getByRole("button", { name: label })).toBeVisible();
      expect(header).toHaveAttribute("aria-sort", "none");
    }
  });

  it("T-TMV6: a click on Spend sorts ascending with the missing figure last, writes msort/mdir, and a second click reverses", async () => {
    const onUrlUpdate = vi.fn();
    const u = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithProviders(
      <MemberSpendTable members={MEMBERS} teamPageColumns />,
      {
        onUrlUpdate,
      },
    );
    const spend = () => screen.getByRole("columnheader", { name: "Spend" });

    await u.click(within(spend()).getByRole("button"));
    await vi.waitFor(() =>
      expect(bodyOrder()).toEqual(["Dos Two", "Una One", "Tres Three"]),
    );
    expect(spend()).toHaveAttribute("aria-sort", "ascending");
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        queryString: expect.stringMatching(/msort=spend/),
      }),
    );

    await u.click(within(spend()).getByRole("button"));
    await vi.waitFor(() =>
      expect(bodyOrder()).toEqual(["Una One", "Dos Two", "Tres Three"]),
    );
    expect(onUrlUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        queryString: expect.stringMatching(/mdir=desc/),
      }),
    );
  });

  it("T-TMV6: msort=joined orders by the instant, a row with no joined date last", () => {
    renderWithProviders(
      <MemberSpendTable members={MEMBERS} teamPageColumns />,
      {
        searchParams: { msort: "joined", mdir: "asc" },
      },
    );
    expect(bodyOrder()).toEqual(["Dos Two", "Una One", "Tres Three"]);
  });
});
