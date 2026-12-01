import { formatSydneyTime } from "./sydney-time";

// The last run is an instant: Australia/Sydney with its zone label (Rule 20.15).
export function formatLastRun(lastRunAt: string): string {
  return formatSydneyTime(lastRunAt);
}
