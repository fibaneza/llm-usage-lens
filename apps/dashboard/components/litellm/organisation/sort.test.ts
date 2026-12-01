import { describe, expect, it } from "vitest";

import { sortRows, type SortValue } from "./sort";

// Source: Design System -- "Sorting the Organisation tables (unit OS1)",
// OS-D3 (order rules) and T-OS1 (one row per class). Contract the suite fixes:
// `sortRows(rows, { key, dir, columns, name, id })` returns a new array, never
// mutates `rows`; `columns[key]` reads the sort value of a row (string,
// number, or null for a missing value); a `key` that is null or not in
// `columns` returns the input order; "No limit" is passed in as Infinity.
type Row = { id: string; name: string; v: SortValue };

const row = (id: string, name: string, v: SortValue): Row => ({ id, name, v });
const order = (
  rows: Row[],
  key: string | null,
  dir: "asc" | "desc",
): string[] =>
  sortRows(rows, {
    key,
    dir,
    columns: { v: (r) => r.v },
    name: (r) => r.name,
    id: (r) => r.id,
  }).map((r) => r.id);

describe("sortRows (T-OS1, OS-D3)", () => {
  it("T-OS1: text compares without case and with numbers in natural order, both ways", () => {
    const rows = [
      row("a", "n", "team 10"),
      row("b", "n", "Team 2"),
      row("c", "n", "team 1"),
      row("d", "n", "Alpha"),
    ];
    expect(order(rows, "v", "asc")).toEqual(["d", "c", "b", "a"]);
    expect(order(rows, "v", "desc")).toEqual(["a", "b", "c", "d"]);
  });

  it("T-OS1: numbers compare as numbers, both ways", () => {
    const rows = [row("a", "n", 10), row("b", "n", 9), row("c", "n", 100)];
    expect(order(rows, "v", "asc")).toEqual(["b", "a", "c"]);
    expect(order(rows, "v", "desc")).toEqual(["c", "a", "b"]);
  });

  it("T-OS1: a missing value (null) is last in both directions", () => {
    const rows = [
      row("a", "n", null),
      row("b", "n", 5),
      row("c", "n", 1),
      row("d", "n", null),
    ];
    expect(order(rows, "v", "asc")).toEqual(["c", "b", "a", "d"]);
    expect(order(rows, "v", "desc")).toEqual(["b", "c", "a", "d"]);
    const text = [row("a", "n", null), row("b", "n", "x"), row("c", "n", "y")];
    expect(order(text, "v", "asc")).toEqual(["b", "c", "a"]);
    expect(order(text, "v", "desc")).toEqual(["c", "b", "a"]);
  });

  it("T-OS1: 'No limit' (Infinity) is above every amount, and two of them tie by name", () => {
    const rows = [
      row("a", "zeta", Infinity),
      row("b", "n", 500),
      row("c", "n", 1e12),
      row("d", "alpha", Infinity),
    ];
    expect(order(rows, "v", "asc")).toEqual(["b", "c", "d", "a"]);
    expect(order(rows, "v", "desc")[0]).toMatch(/^[ad]$/);
    expect(order(rows, "v", "desc").slice(2)).toEqual(["c", "b"]);
  });

  it("T-OS1: equal values tie by name, then id, and the sort is stable", () => {
    const rows = [
      row("2", "b", 7),
      row("9", "a", 7),
      row("1", "a", 7),
      row("5", "a", 7),
    ];
    expect(order(rows, "v", "asc")).toEqual(["1", "5", "9", "2"]);
    const same = [row("x", "a", 1), row("x", "a", 1), row("x", "a", 1)];
    const out = sortRows(same, {
      key: "v",
      dir: "asc",
      columns: { v: (r) => r.v },
      name: (r) => r.name,
      id: (r) => r.id,
    });
    expect(out.map((r) => r)).toEqual(same);
    expect(out[0]).toBe(same[0]);
    expect(out[2]).toBe(same[2]);
  });

  // OS1 review follow-up, Design System OS-D3 / OS-D6: two missing values tie
  // by name, then id (ascending), whichever the direction.
  it("T-OS1: two missing values (null) tie by name, then id, ascending in both directions (OS-D3)", () => {
    const rows = [
      row("b", "beta", null),
      row("z", "zeta", 5),
      row("a", "beta", null),
      row("c", "alpha", null),
    ];
    expect(order(rows, "v", "asc")).toEqual(["z", "c", "a", "b"]);
    expect(order(rows, "v", "desc")).toEqual(["z", "c", "a", "b"]);
  });

  it("T-OS1: a null or unknown key gives the input order, and the input is not mutated", () => {
    const rows = [row("c", "n", 3), row("a", "n", 1), row("b", "n", 2)];
    const before = [...rows];
    expect(order(rows, null, "asc")).toEqual(["c", "a", "b"]);
    expect(order(rows, "bogus", "desc")).toEqual(["c", "a", "b"]);
    order(rows, "v", "asc");
    expect(rows).toEqual(before);
  });
});
