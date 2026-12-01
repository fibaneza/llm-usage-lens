import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { LiteLLMSection } from "../LiteLLMSection";
import { KeysPanel } from "./KeysPanel";

// Sources: Design System -- Section states (unit P5S2, T-P5S3): a section that
// lists rows shows the shared EmptyState when there are none, not a bare
// paragraph; LiteLLM spec -- API routes (GET /api/litellm/teams/[id]/keys).
// The shared EmptyState is a probe: the section chooses its own sentence.
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const DETAIL = {
  connected: true,
  spendSource: "litellm-team",
  team: {
    alias: "Payments",
    spend: 321.75,
    maxBudget: 500,
    softBudget: 400,
    budgetDuration: "30d",
    models: ["claude-sonnet"],
    rpmLimit: null,
    tpmLimit: null,
  },
  daily: [],
  enabledOperations: [],
};

const KEY = {
  tokenId: "tok-1",
  keyAlias: "ci-key",
  models: ["claude-haiku"],
  maxBudget: 50,
  spend: 8.4,
  expires: "2026-12-01T13:00:00Z",
  blocked: false,
};

function stub(items: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/litellm/teams/t1/keys") {
        return Promise.resolve(
          apiResponse({ data: { connected: true, items } }),
        );
      }
      return Promise.resolve(apiResponse({ data: DETAIL }));
    }),
  );
}

function renderKeys() {
  return renderWithProviders(
    <LiteLLMSection title="Keys">
      <KeysPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />
    </LiteLLMSection>,
  );
}

describe("KeysPanel empty state (T-P5S3)", () => {
  it("T-P5S3: a team with no keys shows the EmptyState and no table", async () => {
    stub([]);
    renderKeys();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      /no keys/i,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
  });

  it("T-P5S3: a team with keys shows the table and no EmptyState", async () => {
    stub([KEY]);
    renderKeys();
    expect(await screen.findByText("ci-key")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });
});
