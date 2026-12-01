export type SortValue = string | number | null;

type SortOptions<T> = {
  key: string | null;
  dir: "asc" | "desc";
  columns: Record<string, (row: T) => SortValue>;
  name: (row: T) => string;
  id: (row: T) => string;
};

const collator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }
  return collator.compare(String(a), String(b));
}

// Design System -- "Sorting the Organisation tables (unit OS1)", OS-D3: a
// missing value is last in both directions; ties fall back to the name, then
// the id (always ascending); the sort is stable.
export function sortRows<T>(
  rows: readonly T[],
  { key, dir, columns, name, id }: SortOptions<T>,
): T[] {
  const read = key === null ? undefined : columns[key];
  if (!read) return [...rows];
  const sign = dir === "desc" ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: read(row) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value === b.value) {
          return (
            collator.compare(name(a.row), name(b.row)) ||
            collator.compare(id(a.row), id(b.row)) ||
            a.index - b.index
          );
        }
        return a.value === null ? 1 : -1;
      }
      return (
        sign * compareValues(a.value, b.value) ||
        collator.compare(name(a.row), name(b.row)) ||
        collator.compare(id(a.row), id(b.row)) ||
        a.index - b.index
      );
    })
    .map((entry) => entry.row);
}
