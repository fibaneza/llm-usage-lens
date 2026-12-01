import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { OpenResetRequests } from "./OpenResetRequests";

// Source: docs/specs/2026-05-15-design-system.md "Time display (unit P5T)",
// T-P5T3 (the text is the same under any process zone) and T-P5T4; Rule 20.15
// (instants are shown in Sydney time with the zone label). The list used to
// format in the browser zone with date-fns. 2026-11-14T15:00Z is 15 Nov 02:00
// AEDT and 2026-11-21T15:00Z is 22 Nov 02:00 AEDT.
// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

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

// Design System -- Section states (unit P5S2; T-P5S3, T-P5S5); Access Control
// -- Enforcement (a scoped caller's empty state is the text of a truly empty
// list: nothing says or implies that rows exist outside the scope); LiteLLM
// spec -- Budget reset requests (the list route returns only in-scope rows).
describe("OpenResetRequests empty state (T-P5S3, T-P5S5)", () => {
  const empty = (body: unknown) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => apiResponse({ data: body })),
    );
    return renderWithProviders(<OpenResetRequests teamId="t1" canApprove />);
  };

  it('T-P5S3: no open request is the EmptyState "No open requests.", under the section heading', async () => {
    empty({ items: [], count: 0 });
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      "No open requests.",
    );
    expect(
      screen.getByRole("heading", { name: "Budget reset requests" }),
    ).toBeInTheDocument();
  });

  it("T-P5S3: open requests show the list and no EmptyState", async () => {
    empty({ items: [VIEW], count: 1 });
    await screen.findByText("Ada");
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  // LiteLLM spec MG-D12 / Q-W2: the auditor (in scope, not a decider) "sees only
  // the counts": the route answers { items: [], count } and the count is shown.
  // A count of 0 or none is the EmptyState. The out-of-scope caller never gets
  // here: the route answers 404 (T-P5S5, next describe).
  it.each([
    ["no count", { items: [] }],
    ["count 0", { items: [], count: 0 }],
  ])(
    'T-P5S3 / MG-D12: an empty list with %s is the EmptyState "No open requests."',
    async (_name, body) => {
      empty(body);
      const state = await screen.findByTestId("empty-state");
      expect(state.textContent).toBe("No open requests.");
    },
  );

  it.each([
    [3, "3 open requests."],
    [1, "1 open request."],
  ])(
    "MG-D12 / Q-W2: an in-scope non-decider answered { items: [], count: %i } sees the count %j",
    async (count, text) => {
      empty({ items: [], count });
      expect(await screen.findByText(text)).toBeVisible();
      expect(screen.queryByTestId("empty-state")).toBeNull();
    },
  );

  it("T-P5S5: an out-of-scope caller (route 404) sees nothing, no hint", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        apiResponse(
          { error: { code: "not_found", message: "Not found" } },
          404,
        ),
      ),
    );
    const { container } = renderWithProviders(
      <OpenResetRequests teamId="t1" canApprove />,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-slot="skeleton"]')).toBeNull(),
    );
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText(/open request/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
