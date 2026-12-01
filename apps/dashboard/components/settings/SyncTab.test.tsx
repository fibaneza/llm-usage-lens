import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse, NEVER_SYNCED } from "@/test/fakes/api-stubs";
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
