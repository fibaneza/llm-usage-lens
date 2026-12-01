import { describe, expect, it } from "vitest";

import { nextScheduledAt } from "./sync-status";

// System Architecture - Lambda Collector Flow step 7 and Collector code
// layout - Partial failure ("nextScheduledAt is the next UTC hour"); Data
// Model - Entity: SyncStatus (T-CL16).
describe("nextScheduledAt (T-CL16)", () => {
  it.each([
    ["mid-hour", "2026-12-01T09:30:12.345Z", "2026-12-01T10:00:00.000Z"],
    [
      "exactly on the hour: the next hour, never the same instant",
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T11:00:00.000Z",
    ],
    [
      "the last millisecond of the hour",
      "2026-12-01T09:59:59.999Z",
      "2026-12-01T10:00:00.000Z",
    ],
    [
      "the last hour of a UTC day: midnight of the next day",
      "2026-12-31T23:20:00.000Z",
      "2027-01-01T00:00:00.000Z",
    ],
  ])("%s", (_label, now, expected) => {
    expect(nextScheduledAt(new Date(now))).toBe(expected);
  });
});
