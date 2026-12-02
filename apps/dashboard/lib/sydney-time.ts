// Rule 20.15 / LiteLLM spec LD20: instants are shown in Australia/Sydney with
// the zone abbreviation (AEDT in summer, AEST in winter).
// en-AU renders "July"/"Sept" for the short month, so the name is fixed here.
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const FORMATTER = Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Sydney",
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

// A bare UTC day (no time part) is not an instant: it is never shifted (Rule 20.1).
function partsOf(iso: string | null) {
  if (iso === null || BARE_DAY.test(iso)) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = FORMATTER.formatToParts(date);
  return (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
}

export function formatSydneyTime(iso: string | null): string {
  const part = partsOf(iso);
  if (part === null) return "-";
  return `${Number(part("day"))} ${MONTHS[Number(part("month")) - 1] ?? ""} ${part("year")}, ${part("hour")}:${part("minute")} ${part("timeZoneName")}`;
}

// Same zone, label and fallback as formatSydneyTime, with seconds (AT-D1).
export function formatSydneyTimeSeconds(iso: string | null): string {
  const part = partsOf(iso);
  if (part === null) return "-";
  return `${Number(part("day"))} ${MONTHS[Number(part("month")) - 1] ?? ""} ${part("year")}, ${part("hour")}:${part("minute")}:${part("second")} ${part("timeZoneName")}`;
}

// Date only, still with the zone label (Rule 20.15).
export function formatSydneyDate(iso: string | null, missing = "-"): string {
  const part = partsOf(iso);
  if (part === null) return missing;
  return `${Number(part("day"))} ${MONTHS[Number(part("month")) - 1] ?? ""} ${part("year")} ${part("timeZoneName")}`;
}

export function sydneyTitle(iso: string): string {
  return formatSydneyTime(iso);
}
