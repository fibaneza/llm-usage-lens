import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { TeamLinkRow } from "@/components/settings/litellm-panel/TeamLinkRow";
import { fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

// Source: implementation-phases - Performance and caching, T-PF3-4 (the refetch
// after a LiteLLM write carries Cache-Control: no-cache); LiteLLM spec -
// Caching, "Server read cache".
const headerOf = (init: RequestInit | undefined) =>
  new Headers(init?.headers).get("Cache-Control");

function Probe() {
  useQuery({
    queryKey: queryKeys.litellm.teamLinks,
    queryFn: () =>
      fetchApi("/api/litellm/team-links", z.object({ n: z.number() })),
  });
  return null;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("T-PF3-4 settings write: the team-links refetch after an unlink", () => {
  it("sends no-cache on the refetch, not on the first load", async () => {
    const fn = vi.fn<typeof fetch>(async (_i, init) =>
      Response.json({
        data: init?.method === "DELETE" ? { teamId: "t1" } : { n: 1 },
      }),
    );
    vi.stubGlobal("fetch", fn);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <Probe />
        <ul>
          <TeamLinkRow
            link={{ teamId: "t1", litellmTeamId: "lt1" } as never}
            canEdit
          />
        </ul>
      </QueryClientProvider>,
    );
    const gets = () => fn.mock.calls.filter(([, i]) => i?.method !== "DELETE");
    await waitFor(() => expect(gets()).toHaveLength(1));
    expect(headerOf(gets()[0]?.[1])).toBeNull();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Unlink t1" }));
    await user.click(screen.getByRole("button", { name: "Confirm unlink" }));
    await waitFor(() => expect(gets()).toHaveLength(2));
    expect(headerOf(gets()[1]?.[1])).toBe("no-cache");
  });
});
