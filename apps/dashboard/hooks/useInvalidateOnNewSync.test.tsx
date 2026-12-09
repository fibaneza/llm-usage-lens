import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { queryKeys } from "@/lib/query/keys";
import {
  apiResponse,
  NEVER_SYNCED,
  syncedFixture,
} from "@/test/fakes/api-stubs";
import { macrotask } from "@/test/support/fetch-hold";

import { useInvalidateOnNewSync } from "./useInvalidateOnNewSync";

// Source: implementation-phases — Performance and caching, T-PF2-4; Design
// System — Caching Strategy ("Rollup queries are also invalidated when the sync
// status reports a new run"; "rollups change only on a sync"). Contract:
// `useInvalidateOnNewSync()` (hooks/useInvalidateOnNewSync.ts) reads the shared
// sync-status query (key `queryKeys.syncStatus.all`) and, when its `lastRunAt`
// changes from a value it has already seen, invalidates `queryKeys.rollups.all`
// once. The first value, an unchanged value and a never-synced answer
// invalidate nothing. Authorization data is never cached by this (Rule 60.10):
// access and LiteLLM keys are untouched.
const ROLLUP = [...queryKeys.rollups.all, "overview", { dateFrom: "a" }];
const LITELLM = [...queryKeys.litellm.all, "team-links"];
const ACCESS = [...queryKeys.access.all, "org-units"];

const RUN_A = syncedFixture({ lastRunAt: "2026-01-20T10:00:00.000Z" });
const RUN_B = syncedFixture({ lastRunAt: "2026-01-20T11:00:00.000Z" });

afterEach(() => {
  vi.unstubAllGlobals();
});

function setup(first: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => apiResponse(first)),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  for (const key of [ROLLUP, LITELLM, ACCESS]) {
    client.setQueryData(key, { seeded: true });
  }
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  renderHook(() => useInvalidateOnNewSync(), { wrapper });
  return { client, invalidate };
}

const invalidated = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryState(key)?.isInvalidated === true;

const rollupInvalidations = (invalidate: { mock: { calls: unknown[][] } }) =>
  invalidate.mock.calls.filter(
    ([filters]) =>
      JSON.stringify((filters as { queryKey?: unknown })?.queryKey) ===
      JSON.stringify(queryKeys.rollups.all),
  );

describe("useInvalidateOnNewSync (T-PF2-4)", () => {
  it("T-PF2-4: the first sync-status load invalidates nothing", async () => {
    const { client, invalidate } = setup({ data: RUN_A });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.syncStatus.all)).toEqual(RUN_A),
    );
    await macrotask();

    expect(invalidated(client, ROLLUP)).toBe(false);
    expect(rollupInvalidations(invalidate)).toHaveLength(0);
  });

  it("T-PF2-4: a new lastRunAt invalidates the rollup queries once, and no other family", async () => {
    const { client, invalidate } = setup({ data: RUN_A });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.syncStatus.all)).toEqual(RUN_A),
    );

    client.setQueryData(queryKeys.syncStatus.all, RUN_B);

    await waitFor(() => expect(invalidated(client, ROLLUP)).toBe(true));
    expect(invalidated(client, LITELLM)).toBe(false);
    expect(invalidated(client, ACCESS)).toBe(false);
    expect(invalidated(client, queryKeys.syncStatus.all)).toBe(false);
    expect(rollupInvalidations(invalidate)).toHaveLength(1);
  });

  it("T-PF2-4: an unchanged lastRunAt (a refetch of the same run) invalidates nothing more", async () => {
    const { client, invalidate } = setup({ data: RUN_A });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.syncStatus.all)).toEqual(RUN_A),
    );
    client.setQueryData(queryKeys.syncStatus.all, RUN_B);
    await waitFor(() =>
      expect(rollupInvalidations(invalidate)).toHaveLength(1),
    );

    client.setQueryData(queryKeys.syncStatus.all, structuredClone(RUN_B));
    await macrotask();
    await macrotask();

    expect(rollupInvalidations(invalidate)).toHaveLength(1);
  });

  it("T-PF2-4: a never-synced answer (Rule 20.9) has no lastRunAt and invalidates nothing", async () => {
    const { client, invalidate } = setup({ data: NEVER_SYNCED });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.syncStatus.all)).toEqual(
        NEVER_SYNCED,
      ),
    );
    await macrotask();

    expect(invalidated(client, ROLLUP)).toBe(false);
    expect(rollupInvalidations(invalidate)).toHaveLength(0);
  });
});
