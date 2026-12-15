import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  apiError,
  apiResponse,
  NEVER_SYNCED,
  teamsBody,
} from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { SyncTab } from "./SyncTab";

// Source: Design System "Settings Page" (unit D, 2026-11-16: the Sync and data
// tab holds Sync status and Data retention); Data Model / Rule 20.9 (a missing
// SyncStatus item is the "never synced" state); Rules 40.4 / 60.12 (one failing
// section never breaks the other). Module under test:
// `components/settings/SyncTab.tsx`   <SyncTab />
// Moved from SettingsContent.test.tsx (the sync and retention assertions).
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubSync(sync: () => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/sync-status") return sync();
      // Phase 4.9b (TG-D1): the Tag coverage section reads GET /api/teams.
      if (path === "/api/teams") return apiResponse(teamsBody([]));
      throw new Error(`unexpected fetch ${path}`);
    }),
  );
}

describe("SyncTab", () => {
  it("renders the Sync status and Data retention sections", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    expect(
      await screen.findByRole("heading", { name: /sync status/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /data retention/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/365 days/)).toBeInTheDocument();
  });

  // Design System -- Settings page, Tag coverage (Phase 4.9b, 2026-12-15): the
  // section sits between Sync status and Data retention.
  it("places the Tag coverage section between Sync status and Data retention", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    await screen.findByRole("heading", { name: /sync status/i });
    const names = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent?.trim());
    expect(names).toEqual(["Sync status", "Tag coverage", "Data retention"]);
  });

  // Rule 40.9 (a label not plain from its name carries a FieldHelp); Design
  // System -- Settings page, Tag coverage: the meter measures inference-profile
  // (service tag) discipline, not Cost Explorer tag activation.
  it("Rule 40.9: the Tag coverage section carries a FieldHelp 'About Tag coverage' saying it measures service-tag discipline, not Cost Explorer tag activation", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    const button = await screen.findByRole("button", {
      name: "About Tag coverage",
    });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(button);
    const text = await screen.findByText(/inference profile/i);
    expect(text).toBeVisible();
    expect(text.textContent).toMatch(/service/i);
    expect(text.textContent).toMatch(/tag/i);
    expect(text.textContent).toMatch(/Cost Explorer/);
    expect(text.textContent).toMatch(/not .*(activat|Cost Explorer)/i);
  });

  it("shows the neutral never-synced message, not an error", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    expect(
      await screen.findByText(/never synced|has not synced yet/i),
    ).toBeInTheDocument();
  });

  it("isolates a failing sync status from Data retention", async () => {
    stubSync(() => apiError(500, "INTERNAL_ERROR", "boom"));
    renderWithProviders(<SyncTab />);
    expect(await screen.findByText(/Couldn't load/i)).toBeInTheDocument();
    expect(screen.getByText(/365 days/)).toBeInTheDocument();
  });

  // Design System -- Section states (unit P5S2; T-P5S1, T-P5S2, T-P5S4), Rule
  // 20.9 / 60.17: a failed sync-status read is the section's "Couldn't load"
  // with Retry, never the never-synced message; Retry runs the read again; a
  // missing SyncStatus item is neutral, never an error and never a figure.
  it('T-P5S1: a failing sync status is "Couldn\'t load" with Retry and is not the never-synced message', async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubSync(() => apiError(500, "INTERNAL_ERROR", "boom"));
    renderWithProviders(<SyncTab />);
    expect(await screen.findByText(/Couldn't load/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/never synced|has not synced yet/i)).toBeNull();
  });

  it("T-P5S2: Retry runs the sync-status read again and the section then renders", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let reads = 0;
    stubSync(() =>
      ++reads === 1
        ? apiError(500, "INTERNAL_ERROR", "boom")
        : apiResponse({ data: NEVER_SYNCED }),
    );
    renderWithProviders(<SyncTab />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText(/never synced|has not synced yet/i),
    ).toBeInTheDocument();
    expect(reads).toBe(2);
  });

  it("T-P5S4: never synced is neutral: no error, no alert, no Retry, no figure", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    await screen.findByText(/never synced|has not synced yet/i);
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText(/accounts processed|0 of 0/i)).toBeNull();
  });

  it("does not render the Account registry or other groups", async () => {
    stubSync(() => apiResponse({ data: NEVER_SYNCED }));
    renderWithProviders(<SyncTab />);
    await screen.findByRole("heading", { name: /sync status/i });
    expect(
      screen.queryByRole("heading", { name: /account registry/i }),
    ).not.toBeInTheDocument();
  });
});
