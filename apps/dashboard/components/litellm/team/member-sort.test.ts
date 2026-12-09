import { describe, expect, it } from "vitest";

import {
  MEMBER_SORT_COLUMNS,
  sortMembers,
  type SortableMember,
} from "./member-sort";

// Source: Design System - "Team page member list (unit TMV1)", TMV-D4 (the
// rules of "Sorting the Organisation tables", OS-D3: text without case and
// with natural numbers; dates and money as numbers; a missing value last in
// both directions; "No limit" as the largest budget; ties by name, then id,
// always ascending; stable) and T-TMV5 (one row per class).
//
// Contract for components/litellm/team/member-sort.ts (pure, no React):
//   MEMBER_SORT_COLUMNS = ["member", "role", "joined", "spend", "budget"]
//   sortMembers(rows, key, dir) -> new array, rows never mutated; a null or
//   unknown key returns the input order. A row is SortableMember:
//   { id, name, role?: "lead" | "member", joinedAt?: ISO instant,
//     spend?: number, maxBudget?: number | null }. `role` sorts by its label
//   ("Member" < "Team lead"); `maxBudget: null` is "No limit" (Infinity),
//   while an absent spend / role / joinedAt is missing (last both ways).
const row = (
  id: string,
  over: Partial<SortableMember> = {},
): SortableMember => ({ id, name: id, ...over });
const order = (
  rows: SortableMember[],
  key: string | null,
  dir: "asc" | "desc",
) => sortMembers(rows, key, dir).map((r) => r.id);

describe("sortMembers (T-TMV5, TMV-D4, OS-D3)", () => {
  it("lists the five sortable columns, never Actions (TMV-D4)", () => {
    expect([...MEMBER_SORT_COLUMNS]).toEqual([
      "member",
      "role",
      "joined",
      "spend",
      "budget",
    ]);
  });

  it("T-TMV5 text: the member name compares without case and with numbers in natural order, both ways", () => {
    const rows = [
      row("a", { name: "user 10" }),
      row("b", { name: "User 2" }),
      row("c", { name: "alice" }),
    ];
    expect(order(rows, "member", "asc")).toEqual(["c", "b", "a"]);
    expect(order(rows, "member", "desc")).toEqual(["a", "b", "c"]);
  });

  it("T-TMV5 text: the role sorts by its label, Member before Team lead", () => {
    const rows = [row("a", { role: "lead" }), row("b", { role: "member" })];
    expect(order(rows, "role", "asc")).toEqual(["b", "a"]);
    expect(order(rows, "role", "desc")).toEqual(["a", "b"]);
  });

  it("T-TMV5 date: joined compares as an instant, not as text (an offset form sorts by its real time)", () => {
    const rows = [
      row("late", { joinedAt: "2026-11-01T23:00:00.000Z" }),
      // 2026-11-01T13:00:00Z: later as text, earlier as an instant.
      row("early", { joinedAt: "2026-11-02T00:00:00.000+11:00" }),
      row("latest", { joinedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    expect(order(rows, "joined", "asc")).toEqual(["early", "late", "latest"]);
    expect(order(rows, "joined", "desc")).toEqual(["latest", "late", "early"]);
  });

  it("T-TMV5 money: spend compares as a number (9 < 10 < 100), both ways", () => {
    const rows = [
      row("a", { spend: 10 }),
      row("b", { spend: 9 }),
      row("c", { spend: 100 }),
    ];
    expect(order(rows, "spend", "asc")).toEqual(["b", "a", "c"]);
    expect(order(rows, "spend", "desc")).toEqual(["c", "a", "b"]);
  });

  it("T-TMV5 missing: an absent spend, role or joined is last in both directions", () => {
    const spend = [
      row("none-1"),
      row("hi", { spend: 5 }),
      row("lo", { spend: 1 }),
      row("none-2"),
    ];
    expect(order(spend, "spend", "asc")).toEqual([
      "lo",
      "hi",
      "none-1",
      "none-2",
    ]);
    expect(order(spend, "spend", "desc")).toEqual([
      "hi",
      "lo",
      "none-1",
      "none-2",
    ]);
    const joined = [
      row("none"),
      row("a", { joinedAt: "2026-01-01T00:00:00.000Z" }),
      row("b", { joinedAt: "2026-02-01T00:00:00.000Z" }),
    ];
    expect(order(joined, "joined", "asc")).toEqual(["a", "b", "none"]);
    expect(order(joined, "joined", "desc")).toEqual(["b", "a", "none"]);
    const role = [row("none"), row("m", { role: "member" })];
    expect(order(role, "role", "asc")).toEqual(["m", "none"]);
    expect(order(role, "role", "desc")).toEqual(["m", "none"]);
  });

  it("T-TMV5 No limit: a null maxBudget is the largest budget (last ascending, first descending), and two of them tie by name", () => {
    const rows = [
      row("nolimit-b", { name: "Bea", maxBudget: null }),
      row("big", { maxBudget: 1_000_000 }),
      row("small", { maxBudget: 10 }),
      row("nolimit-a", { name: "Abe", maxBudget: null }),
    ];
    expect(order(rows, "budget", "asc")).toEqual([
      "small",
      "big",
      "nolimit-a",
      "nolimit-b",
    ]);
    expect(order(rows, "budget", "desc")).toEqual([
      "nolimit-a",
      "nolimit-b",
      "big",
      "small",
    ]);
  });

  it("T-TMV5 ties: equal values fall back to the name, then the id, always ascending, and the sort is stable", () => {
    const rows = [
      row("id-2", { name: "Sam", spend: 3 }),
      row("id-9", { name: "Amy", spend: 3 }),
      row("id-1", { name: "Sam", spend: 3 }),
    ];
    expect(order(rows, "spend", "asc")).toEqual(["id-9", "id-1", "id-2"]);
    expect(order(rows, "spend", "desc")).toEqual(["id-9", "id-1", "id-2"]);
  });

  it("T-TMV5 no sort: a null or unknown key keeps the input order and never mutates the input", () => {
    const rows = [row("c"), row("a"), row("b")];
    const copy = [...rows];
    expect(order(rows, null, "asc")).toEqual(["c", "a", "b"]);
    expect(order(rows, "actions", "desc")).toEqual(["c", "a", "b"]);
    expect(rows).toEqual(copy);
  });
});
