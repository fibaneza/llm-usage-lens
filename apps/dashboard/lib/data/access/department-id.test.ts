import type { AccountMeta, AppTeam } from "@llm-usage-lens/shared";
import { describe, expect, it, vi } from "vitest";

import { isBadRequestError } from "@/lib/api/respond";
import { makeAccount } from "@/test/support/test-support";

import { departmentIdFor } from "./department-id";

// respond.ts imports @/auth (next-auth), which the unit project cannot load.
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ auth: () => Promise.resolve(null) }));

// Source: docs/specs/2026-05-15-data-model.md - "Departments (unit DP1,
// 2026-12-02)": DP-D2 (the one name-to-id function: NFC, trim, collapsed
// spaces, lower-case for matching and the slug; a match gives the existing id
// AND the existing name; otherwise `dept-<slug>`, then -2, -3 ... unique against
// both lists and against the reserved ids; a name with no [a-z0-9] is 400, no
// fallback id) and DP-D3 (step-0 decision: `reservedIds` is a per-candidate
// check `isReserved(id)`, never read for a name that matches an existing
// department). Access Control - "Name a new department", T-DP6, T-DP-T1,
// T-DP-T3.
//
// Contract: departmentIdFor(name, accounts, appTeams, isReserved) resolves to
// { departmentId, departmentName, created }; `created` is true only when a new
// id was made (DP-D6 audit). A symbol-only name rejects with the BadRequestError
// of lib/api/respond.ts (-> 400) and the message below.
const NO_LETTER = "Department name must contain a letter or digit";

const account = (n: number, departmentId: string, departmentName: string) =>
  makeAccount(n, { departmentId, departmentName });
const team = (
  n: number,
  departmentId: string,
  departmentName: string,
): AppTeam => ({
  teamId: `appteam-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  name: `Team ${n}`,
  departmentId,
  departmentName,
  createdBy: "00000000-0000-4000-8000-0000000000aa",
  createdAt: "2026-12-02T00:00:00.000Z",
  version: 1,
});

const free = () => vi.fn<(id: string) => Promise<boolean>>(async () => false);
const reservedSet = (...ids: string[]) =>
  vi.fn(async (id: string) => ids.includes(id));

const run = (
  name: string,
  accounts: AccountMeta[] = [],
  appTeams: AppTeam[] = [],
  isReserved: (id: string) => Promise<boolean> = free(),
) => departmentIdFor(name, accounts, appTeams, isReserved);

describe("departmentIdFor - a new department (DP-D2)", () => {
  it.each([
    ["a plain name", "Research Lab", "dept-research-lab"],
    ["symbols between words", "Research & Dev", "dept-research-dev"],
    ["digits", "R&D 2026", "dept-r-d-2026"],
    ["non-ASCII letters are not slug characters", "Café", "dept-caf"],
    ["inner runs of spaces", "Data   Lab", "dept-data-lab"],
  ])(
    "%s: the id is dept-<slug>, the name is kept as typed, created is true",
    async (_label, typed, id) => {
      expect(await run(typed)).toEqual({
        departmentId: id,
        departmentName: typed,
        created: true,
      });
    },
  );

  it("an id used by an account is skipped: -2, then -3 (DP-D2)", async () => {
    const accounts = [account(1, "dept-research-dev", "Research & Dev")];
    expect(await run("research dev", accounts)).toMatchObject({
      departmentId: "dept-research-dev-2",
      created: true,
    });
    expect(
      await run("Research/Dev", [
        ...accounts,
        account(2, "dept-research-dev-2", "Research Dev!"),
      ]),
    ).toMatchObject({ departmentId: "dept-research-dev-3", created: true });
  });

  it("an id used by a created team is skipped (DP-D2: unique against both lists)", async () => {
    const appTeams = [team(1, "dept-ops-lab", "Ops-Lab")];
    expect(await run("Ops Lab!", [], appTeams)).toMatchObject({
      departmentId: "dept-ops-lab-2",
      created: true,
    });
  });
});

describe("departmentIdFor - a reserved id is skipped (DP-D3, T-DP6, T-DP-T1)", () => {
  it("a reserved dept-<slug> gives -2", async () => {
    const isReserved = reservedSet("dept-x");
    expect(await run("X", [], [], isReserved)).toEqual({
      departmentId: "dept-x-2",
      departmentName: "X",
      created: true,
    });
    expect(isReserved).toHaveBeenCalledWith("dept-x");
  });

  it("consecutive reserved ids are all skipped: -3", async () => {
    expect(
      await run("X", [], [], reservedSet("dept-x", "dept-x-2")),
    ).toMatchObject({ departmentId: "dept-x-3" });
  });

  it("a reserved id and an id used by an account or a team are skipped together", async () => {
    const accounts = [account(1, "dept-x", "X!")];
    const appTeams = [team(1, "dept-x-2", "X?")];
    expect(
      await run("x", accounts, appTeams, reservedSet("dept-x-3")),
    ).toMatchObject({ departmentId: "dept-x-4" });
  });

  it("the check is asked per candidate: a free first candidate asks once", async () => {
    const isReserved = free();
    await run("Finance", [], [], isReserved);
    expect(isReserved).toHaveBeenCalledTimes(1);
  });

  it("a name that matches an existing department reads no reserved id (DP-D3: matches read none)", async () => {
    const isReserved = free();
    await run(
      "finance",
      [account(1, "dept-finance", "Finance")],
      [],
      isReserved,
    );
    await run("FINANCE", [], [team(1, "dept-finance", "Finance")], isReserved);
    expect(isReserved).not.toHaveBeenCalled();
  });
});

describe("departmentIdFor - a name that matches gives the existing id and name (DP-D2, T-DP2, T-DP-T3)", () => {
  const existing = [account(1, "dept-finance", "Finance & Risk")];
  it.each([
    ["other case", "FINANCE & risk"],
    ["outer spaces", "   Finance & Risk  "],
    ["collapsed inner spaces", "Finance   &   Risk"],
    ["the same name", "Finance & Risk"],
  ])("%s", async (_label, typed) => {
    expect(await run(typed, existing)).toEqual({
      departmentId: "dept-finance",
      departmentName: "Finance & Risk",
      created: false,
    });
  });

  it("NFD and NFC spellings are one department: the NFC account name matches an NFD typed name", async () => {
    const nfc = "Café Team";
    const nfd = "Café Team";
    expect(nfc).not.toBe(nfd);
    const result = await run(nfd, [account(1, "dept-caf-team", nfc)]);
    expect(result).toEqual({
      departmentId: "dept-caf-team",
      departmentName: nfc,
      created: false,
    });
  });

  it("the match is found in the created teams' list too, with that list's stored name", async () => {
    expect(
      await run(" new   LAB", [], [team(1, "dept-new-lab", "New Lab")]),
    ).toEqual({
      departmentId: "dept-new-lab",
      departmentName: "New Lab",
      created: false,
    });
  });
});

describe("departmentIdFor - a name of only symbols is 400 and makes no id (DP-D2: no fallback id)", () => {
  it.each([
    ["punctuation", "!!!"],
    ["dashes and spaces", " - - "],
    ["non-ASCII letters only", "éè"],
    ["emoji", "\u{1F680}"],
  ])("%s", async (_label, typed) => {
    const isReserved = free();
    const failure = await run(
      typed,
      [account(1, "dept-x", "X")],
      [],
      isReserved,
    )
      .then(() => null)
      .catch((error: unknown) => error);
    expect(isBadRequestError(failure)).toBe(true);
    expect((failure as { firstMessage: string }).firstMessage).toBe(NO_LETTER);
    expect(isReserved).not.toHaveBeenCalled();
  });

  it("two different symbol-only names never both get an id", async () => {
    for (const typed of ["!!!", "???"]) {
      await expect(run(typed)).rejects.toSatisfy(isBadRequestError);
    }
  });
});
