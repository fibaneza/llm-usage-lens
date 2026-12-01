import { describe, expect, it } from "vitest";

import { formatLastRun } from "./format-last-run";
import { formatSydneyTime } from "./sydney-time";

// Source: docs/specs/2026-05-15-design-system.md SyncStatusBadge row and
// "Time display (unit P5T)"; Rule 20.15: the last run is an instant, shown in
// Australia/Sydney with its zone label, never "UTC".
describe("formatLastRun", () => {
  it.each(["2026-12-01T03:05:00Z", "2026-07-01T00:00:00Z"])(
    "equals formatSydneyTime for %s",
    (iso) => {
      expect(formatLastRun(iso)).toBe(formatSydneyTime(iso));
    },
  );

  it("carries AEDT in summer and AEST in winter, never UTC (Rule 20.15)", () => {
    expect(formatLastRun("2026-12-01T03:05:00Z")).toMatch(/AEDT$/);
    expect(formatLastRun("2026-07-01T00:00:00Z")).toMatch(/AEST$/);
    expect(formatLastRun("2026-12-01T03:05:00Z")).not.toContain("UTC");
  });
});
