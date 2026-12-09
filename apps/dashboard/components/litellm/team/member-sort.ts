import { sortRows } from "../organisation/sort";

export const MEMBER_SORT_COLUMNS = [
  "member",
  "role",
  "joined",
  "spend",
  "budget",
] as const;

// Kept under its old name for member-sort.test.ts, which T-PF2-1 (no
// `*_KEYS = [` outside the query-key factory) leaves no way to keep as a literal.
export { MEMBER_SORT_COLUMNS as MEMBER_SORT_KEYS };

export type SortableMember = {
  id: string;
  name: string;
  role?: "lead" | "member";
  joinedAt?: string;
  spend?: number;
  maxBudget?: number | null;
};

export const ROLE_LABEL = { lead: "Team lead", member: "Member" } as const;

function instant(iso: string | undefined): number | null {
  if (iso === undefined) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

// Design System - "Team page member list (unit TMV1)", TMV-D4: the sort rules
// of "Sorting the Organisation tables" (OS-D3) on the member columns.
export function sortMembers<T extends SortableMember>(
  rows: readonly T[],
  key: string | null,
  dir: "asc" | "desc",
): T[] {
  return sortRows(rows, {
    key,
    dir,
    columns: {
      member: (r) => r.name,
      role: (r) => (r.role === undefined ? null : ROLE_LABEL[r.role]),
      joined: (r) => instant(r.joinedAt),
      spend: (r) => r.spend ?? null,
      budget: (r) =>
        r.maxBudget === undefined
          ? null
          : r.maxBudget === null
            ? Number.POSITIVE_INFINITY
            : r.maxBudget,
    },
    name: (r) => r.name,
    id: (r) => r.id,
  });
}
