import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { OpenResetRequests } from "./OpenResetRequests";

// Source: docs/specs/2026-05-15-design-system.md "Time display (unit P5T)",
// T-P5T3 (the text is the same under any process zone) and T-P5T4; Rule 20.15
// (instants are shown in Sydney time with the zone label). The list used to
// format in the browser zone with date-fns. 2026-11-14T15:00Z is 15 Nov 02:00
// AEDT and 2026-11-21T15:00Z is 22 Nov 02:00 AEDT.
const VIEW = {
  id: "11111111-1111-4111-8111-111111111111",
  teamId: "t1",
  teamName: "Payments",
  requester: { oid: "oid-ada", displayName: "Ada", email: "ada@example.test" },
  reason: null,
  status: "open",
  createdAt: "2026-11-14T15:00:00.000Z",
  requestExpiresAt: "2026-11-21T15:00:00.000Z",
  decidedAt: null,
  decidedBy: null,
};

const originalTz = process.env.TZ;

afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OpenResetRequests requested and expires times (T-P5T3, T-P5T4, Rule 20.15)", () => {
  it.each(["America/Los_Angeles", "Asia/Kolkata", "UTC"])(
    "shows Sydney time with its zone label under the process zone %s",
    async (tz) => {
      process.env.TZ = tz;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => apiResponse({ data: { items: [VIEW], count: 1 } })),
      );
      renderWithProviders(<OpenResetRequests teamId="t1" canApprove />);
      expect(
        await screen.findByText(
          "Requested 15 Nov 2026, 02:00 AEDT · expires 22 Nov 2026, 02:00 AEDT",
        ),
      ).toBeVisible();
    },
  );
});
