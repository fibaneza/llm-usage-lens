import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  teamPath,
  useTeamWrite,
} from "@/components/litellm/team/use-team-write";
import { fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Source: implementation-phases - Performance and caching, T-PF3-4 (the refetch
// after a LiteLLM write carries Cache-Control: no-cache, so the server read
// cache is bypassed; a plain load never does); Design System - Caching
// Strategy, Refresh; LiteLLM spec - Caching, "Server read cache".
const TEAM = "team-1";
const headerOf = (init: RequestInit | undefined) =>
  new Headers(init?.headers).get("Cache-Control");

function setup() {
  const fn = vi.fn<typeof fetch>(async (_input, init) =>
    Response.json({ data: init?.method === "POST" ? { ok: true } : { n: 1 } }),
  );
  vi.stubGlobal("fetch", fn);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({
      write: useTeamWrite(TEAM),
      read: useQuery({
        queryKey: queryKeys.litellm.team(TEAM),
        queryFn: () =>
          fetchApi(`/api/litellm/teams/${TEAM}`, z.object({ n: z.number() })),
      }),
    }),
    { wrapper },
  );
  const gets = () => fn.mock.calls.filter(([, i]) => i?.method !== "POST");
  return { fn, result, gets };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("T-PF3-4 the refetch after a LiteLLM write bypasses the server cache", () => {
  it("a successful write's refetch of the team read sends no-cache; the first load and a later plain load do not", async () => {
    const { result, gets } = setup();
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true));
    expect(headerOf(gets()[0]?.[1])).toBeNull();

    await act(async () => {
      await result.current.write.write(
        teamPath(TEAM, "/budget"),
        "POST",
        { maxBudget: 5 },
        ["detail"],
      );
    });
    expect(gets()).toHaveLength(2);
    expect(headerOf(gets()[1]?.[1])).toBe("no-cache");

    // the round is closed: a later plain refetch is a normal load
    await act(async () => {
      await result.current.read.refetch();
    });
    expect(gets()).toHaveLength(3);
    expect(headerOf(gets()[2]?.[1])).toBeNull();
  });
});
