import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationView } from "@llm-usage-lens/shared";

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
