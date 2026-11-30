import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TeamCreateTrigger } from "./TeamCreateTrigger";

// Sources: Design System - Team page, round 4 (unit TM2, 2026-11-27): "A write
// shows its result without a reload" (the user, 2026-11-27; D-R4-5; T-TM6):
// after New team the team list on screen is re-read, and only then does the
// browser go to the new team's page; "List, then the team" (D-TM4): New team
// opens the created team's page. The list is a Server Component's data, so the
// re-read is router.refresh().
const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push, replace: vi.fn() }),
}));
vi.mock("./TeamCreateDialog", () => ({
  TeamCreateDialog: ({
    onCreated,
  }: {
    onCreated: (team: { teamId: string }) => void;
  }) => (
    <button type="button" onClick={() => onCreated({ teamId: "appteam-1 /x" })}>
      create
    </button>
  ),
}));

let client: QueryClient;
function show() {
  client = new QueryClient();
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<TeamCreateTrigger />, { wrapper: wrap });
}

beforeEach(() => {
  refresh.mockClear();
  push.mockClear();
});

describe("TeamCreateTrigger (T-TM6, D-TM4)", () => {
  it("refreshes the team list before it navigates to the new team's page (D-R4-5)", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "create" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(
      "/dashboard/manage/team/appteam-1%20%2Fx",
    );
    const [refreshOrder] = refresh.mock.invocationCallOrder;
    const [pushOrder] = push.mock.invocationCallOrder;
    expect(refreshOrder).toBeLessThan(pushOrder ?? 0);
  });

  it("re-reads the LiteLLM me, org-unit and access queries the new team changes (D-R4-5)", async () => {
    show();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await userEvent.click(screen.getByRole("button", { name: "create" }));
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(["litellm", "me"]);
    expect(keys).toContainEqual(["access"]);
  });
});
