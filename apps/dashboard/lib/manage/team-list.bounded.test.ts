import { describe, expect, it, vi } from "vitest";

// Source: implementation-phases - SV1, SV-D4 / T-SV1-4 (review S5): the member
// query per team goes through runBounded with the limit used elsewhere
// (IDENTITY_READ_CONCURRENCY = 5 in lib/manage/team-summary.ts), so at most 5
// member reads are in flight. No wall-clock waits: each read settles on a
// macrotask turn (Rule 60.24).
const TEAMS = 12;
const LIMIT = 5;
const flight = vi.hoisted(() => ({ current: 0, peak: 0 }));

vi.mock("@/lib/api/team-directory", () => ({
  listTeamDirectory: async () =>
    Array.from({ length: 12 }, (_, i) => ({
      teamId: `team-${i}`,
      teamName: `Team ${String(i).padStart(2, "0")}`,
      departmentId: "dept-eng",
      departmentName: "Engineering",
      hasAwsAccount: true,
    })),
}));
vi.mock("@/lib/data/litellm/team-links", () => ({
  listTeamLinks: async () => [],
}));
vi.mock("@/lib/data/access/team-member-lookup", () => ({
  listAllTeamMemberOids: async () => {
    flight.current += 1;
    flight.peak = Math.max(flight.peak, flight.current);
    await new Promise<void>((resolve) => setImmediate(resolve));
    flight.current -= 1;
    return ["oid-1", "oid-2"];
  },
}));

import { listTeamRows } from "./team-list";

describe("listTeamRows fan-out (SV-D4, T-SV1-4)", () => {
  it(`keeps at most ${LIMIT} member reads in flight and still counts every team`, async () => {
    const rows = await listTeamRows(() => true);
    expect(rows).toHaveLength(TEAMS);
    expect(rows.every((r) => r.memberCount === 2)).toBe(true);
    expect(flight.peak).toBeGreaterThan(0);
    expect(flight.peak).toBeLessThanOrEqual(LIMIT);
  });
});
