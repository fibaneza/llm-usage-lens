import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyRequestView, NotificationView } from "@llm-usage-lens/shared";

import { NotificationList } from "./NotificationList";

// Source: docs/specs/2026-05-15-design-system.md "Time display (unit P5T)",
// T-P5T4; Rule 20.15 (instants are shown in Sydney time with the zone label):
// a relative time ("5 minutes ago") keeps its text and carries the Sydney
// time in its title. 2026-11-14T15:00Z is 15 Nov 02:00 AEDT, so a UTC slice
// would show the wrong day.
const item = (over: Partial<NotificationView> = {}): NotificationView =>
  ({
    id: "2026-11-14T15:00:00.000Z#r1",
    kind: "budget-reset.approved",
    createdAt: "2026-11-14T15:00:00.000Z",
    read: true,
    teamId: "t1",
    requestId: "r1",
    request: null,
    canDecide: false,
    ...over,
  }) as NotificationView;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-14T15:05:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("NotificationList time (T-P5T4, Rule 20.15)", () => {
  it("keeps the relative text and puts the Sydney time with its zone label in the title", () => {
    render(<NotificationList items={[item()]} />);
    const rel = screen.getByText("5 minutes ago");
    const titled = rel.closest("[title]") ?? rel.querySelector("[title]");
    expect(titled).not.toBeNull();
    expect(titled).toHaveAttribute("title", "15 Nov 2026, 02:00 AEDT");
  });
});

// Source: docs/specs/2026-11-10-litellm.md - Key requests (L7) flow 3, 4, 9:
// the bell tells deciders who asked for a key in which team (link to the
// team's Keys view) and the requester that it was approved or rejected (link
// to My usage). `keyRequest` is the re-read view, null once it is unreadable.
const keyRequest = (over: Partial<KeyRequestView> = {}): KeyRequestView => ({
  id: "11111111-1111-4111-8111-111111111111",
  teamId: "team-1",
  teamName: "Platform",
  requester: { oid: "oid-r", displayName: "Rita Requester", email: null },
  models: ["claude-sonnet"],
  maxBudget: null,
  budgetDuration: null,
  rpmLimit: null,
  tpmLimit: null,
  expiryDays: 30,
  alias: null,
  reason: null,
  status: "pending",
  createdAt: "2026-11-14T15:00:00.000Z",
  requestExpiresAt: "2026-11-21T15:00:00.000Z",
  decidedAt: null,
  decidedBy: null,
  rejectReason: null,
  revealExpiresAt: null,
  tokenId: null,
  ...over,
});
const keyItem = (
  kind:
    | "key-request.requested"
    | "key-request.approved"
    | "key-request.rejected",
  over: Record<string, unknown> = {},
): NotificationView =>
  item({
    kind,
    teamId: "team-1",
    keyRequest: keyRequest(),
    ...over,
  } as Partial<NotificationView>);

describe("NotificationList key requests (L7 flow 9)", () => {
  it("requested: names the requester and the team and links to the team's Keys view", () => {
    render(<NotificationList items={[keyItem("key-request.requested")]} />);
    expect(
      screen.getByText(/Rita Requester.*key.*Platform/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/dashboard/manage/team/team-1?view=keys",
    );
  });

  it("approved: tells the requester which team's key was approved and links to My usage", () => {
    render(
      <NotificationList
        items={[
          keyItem("key-request.approved", {
            keyRequest: keyRequest({ status: "approved" }),
          }),
        ]}
      />,
    );
    expect(
      screen.getByText(/key request.*Platform.*approved/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/dashboard/me");
  });

  it("rejected: says rejected, shows the reason as text, links to My usage", () => {
    render(
      <NotificationList
        items={[
          keyItem("key-request.rejected", {
            keyRequest: keyRequest({
              status: "rejected",
              rejectReason: "Use the shared key",
            }),
          }),
        ]}
      />,
    );
    expect(
      screen.getByText(/key request.*Platform.*rejected/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Use the shared key")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/dashboard/me");
  });

  it("an unreadable key request (null) still renders a generic line with no name and no decision buttons (BR8 pattern)", () => {
    render(
      <NotificationList
        items={[keyItem("key-request.requested", { keyRequest: null })]}
      />,
    );
    expect(screen.getByText(/key requested/i)).toBeInTheDocument();
    expect(screen.queryByText(/Rita Requester/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
