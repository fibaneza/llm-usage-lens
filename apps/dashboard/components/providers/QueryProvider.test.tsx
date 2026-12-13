import { useQuery, useQueryClient } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QueryProvider } from "@/components/providers/QueryProvider";
import { useAccounts } from "@/hooks/useAccounts";
import { useSyncStatus } from "@/hooks/useSyncStatus";

// Source: Phase 3.3 contract — QueryProvider + client hooks; Rule 10.1 (hooks
// fetch same-origin Route Handlers); Rule 20.9 (never-synced is data);
// Rule 60.24 (stubbed fetch).
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryProvider>{children}</QueryProvider>
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("QueryProvider + hooks", () => {
  it("useSyncStatus resolves the never-synced state through the provider", async () => {
    const fn = vi.fn<typeof fetch>(async () =>
      Response.json({ data: { state: "never-synced" } }),
    );
    vi.stubGlobal("fetch", fn);
    const { result } = renderHook(() => useSyncStatus(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({ state: "never-synced" });
    expect(String(fn.mock.calls[0]?.[0])).toContain("/api/sync-status");
  });

  it("useSyncStatus surfaces an API error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: { code: "UNAUTHORIZED", message: "no" } },
          { status: 401 },
        ),
      ),
    );
    const { result } = renderHook(() => useSyncStatus(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });
  });

  it("useAccounts resolves an empty list", async () => {
    const fn = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    vi.stubGlobal("fetch", fn);
    const { result } = renderHook(() => useAccounts(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
    expect(String(fn.mock.calls[0]?.[0])).toContain("/api/accounts");
  });

  it("T-PF2-2: keeps an unused query in memory for 30 minutes (Design System — Caching Strategy, Client gcTime)", () => {
    const { result } = renderHook(() => useQueryClient(), { wrapper });
    expect(result.current.getDefaultOptions().queries?.gcTime).toBe(
      30 * 60_000,
    );
  });
});

// Source: implementation-phases Performance and caching, T-PF2-2 (reviewer B3);
// Design System -- Caching Strategy ("rollup reads 10 min, LiteLLM reads 60 s"):
// a query that does not use the options factory (a LiteLLM-keyed read written
// inline, the command menu's rollup reads) still gets its family's stale time
// from the provider's query defaults.
describe("QueryProvider -- stale time per key family (T-PF2-2)", () => {
  it('T-PF2-2: a ["litellm", ...] key resolves a 60 s stale time', () => {
    const { result } = renderHook(() => useQueryClient(), { wrapper });
    expect(
      result.current.defaultQueryOptions({
        queryKey: ["litellm", "team", "t1"],
      }).staleTime,
    ).toBe(60_000);
  });

  it('T-PF2-2: a ["rollups", ...] key resolves a 10 min stale time', () => {
    const { result } = renderHook(() => useQueryClient(), { wrapper });
    expect(
      result.current.defaultQueryOptions({
        queryKey: ["rollups", "overview", { dateFrom: "2026-01-01" }],
      }).staleTime,
    ).toBe(10 * 60_000);
  });

  it("T-PF2-2: any other key keeps the 5 min default", () => {
    const { result } = renderHook(() => useQueryClient(), { wrapper });
    expect(
      result.current.defaultQueryOptions({ queryKey: ["access", "members"] })
        .staleTime,
    ).toBe(5 * 60_000);
  });
});

// Design System - Caching Strategy, FU1-D1 (T-FU1-1; security): the root
// layout keys the provider by identity, so a different key is a new client.
// Data cached for A is never served to B, "anon" starts empty, and going back
// to A does not restore A's entries.
describe("QueryProvider keyed by identity (T-FU1-1, FU1-D1)", () => {
  function Probe() {
    const { data, isPending } = useQuery({
      queryKey: ["who-am-i"],
      queryFn: async () => {
        const res = await fetch("/api/who");
        return ((await res.json()) as { data: string }).data;
      },
    });
    return <p>{isPending ? "pending" : `data:${data}`}</p>;
  }

  function stubWho() {
    let current = "A";
    const fn = vi.fn<typeof fetch>(async () =>
      Response.json({ data: current }),
    );
    vi.stubGlobal("fetch", fn);
    return {
      fn,
      setCurrent: (who: string) => {
        current = who;
      },
    };
  }

  const tree = (key: string) => (
    <QueryProvider key={key}>
      <Probe />
    </QueryProvider>
  );

  it("user A's cached answer is not served to user B: B starts pending and fetches", async () => {
    const who = stubWho();
    const { rerender } = render(tree("oid-a"));
    expect(await screen.findByText("data:A")).toBeInTheDocument();
    expect(who.fn).toHaveBeenCalledTimes(1);

    who.setCurrent("B");
    rerender(tree("oid-b"));
    expect(screen.queryByText("data:A")).toBeNull();
    expect(screen.getByText("pending")).toBeInTheDocument();
    expect(await screen.findByText("data:B")).toBeInTheDocument();
    expect(who.fn).toHaveBeenCalledTimes(2);
  });

  it("signing out (key 'anon') starts empty, and signing back in as A does not restore A's entries", async () => {
    const who = stubWho();
    const { rerender } = render(tree("oid-a"));
    expect(await screen.findByText("data:A")).toBeInTheDocument();

    rerender(tree("anon"));
    expect(screen.queryByText("data:A")).toBeNull();
    expect(screen.getByText("pending")).toBeInTheDocument();
    await screen.findByText("data:A");

    who.setCurrent("A2");
    rerender(tree("oid-a"));
    expect(screen.queryByText("data:A")).toBeNull();
    expect(screen.getByText("pending")).toBeInTheDocument();
    expect(await screen.findByText("data:A2")).toBeInTheDocument();
  });
});
