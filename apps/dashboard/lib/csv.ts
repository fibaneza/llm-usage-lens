export type CsvColumn<T> = {
  header: string;
  value: (row: T) => string | number;
};

const NEEDS_QUOTING = /[",;\t\r\n]/;

// A plain decimal (a signed money amount) is a number, not a formula (LT46).
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

// A formula after a ";" or tab inside the cell (LT46).
const EMBEDDED_FORMULA = /[;\t][=+\-@]/;

function escapeField(value: string | number): string {
  // OWASP CSV injection: a text cell a spreadsheet would read as a formula gets
  // a leading apostrophe; numbers are written raw.
  const text =
    typeof value === "string" &&
    !PLAIN_NUMBER.test(value) &&
    (FORMULA_PREFIX.test(value) || EMBEDDED_FORMULA.test(value))
      ? `'${value}`
      : String(value);
  return NEEDS_QUOTING.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// RFC 4180: CRLF record separator; a field with a comma, quote or line break is
// quoted and embedded quotes are doubled. Numbers are written raw.
export function toCsv<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const header = columns.map((column) => escapeField(column.header));
  const records = rows.map((row) =>
    columns.map((column) => escapeField(column.value(row))).join(","),
  );
  return [header.join(","), ...records].join("\r\n");
}

export const PRICE_MISSING_TEXT = "Price missing";

// Design System -- Price missing (unit PM1), PM-D6: a sum keeps its number and
// gains a "Models without a price" column, present only when a row has a count
// above 0.
export function withPriceMissingColumn<T>(
  columns: CsvColumn<T>[],
  rows: readonly T[],
  countOf: (row: T) => number | undefined,
): CsvColumn<T>[] {
  if (!rows.some((row) => (countOf(row) ?? 0) > 0)) return columns;
  return [
    ...columns,
    {
      header: "Models without a price",
      value: (row) => countOf(row) ?? 0,
    },
  ];
}
