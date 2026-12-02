import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { parseAsString, useQueryStates } from "nuqs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveUrlRange } from "@/lib/date-range";
import { dateRangeSearchParams } from "@/lib/date-range-search-params";
import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { AuditSection } from "./AuditSection";
import { LiteLLMSection } from "./LiteLLMSection";

// Sources: Design System -- Management pages ("the global date range applies
// to every Management page"), Date Filtering; Rule 20.1 (UTC days), 20.8 (90-day
// cap). /api/litellm/audit parses DateRangeQuerySchema, so the request must carry the URL
// range (nuqs dateFrom/dateTo via resolveUrlRange), else the route answers 400.
// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function urls() {
  const seen: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      seen.push(new URL(String(input), "http://localhost"));
      return Promise.resolve(
        apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable"),
      );
    }),
  );
  return seen;
}

function Change() {
  const [, set] = useQueryStates(dateRangeSearchParams);
  return (
    <button
      onClick={() => void set({ dateFrom: "2026-09-01", dateTo: "2026-09-10" })}
    >
      change range
    </button>
  );
}

function Subject() {
  return (
    <LiteLLMSection title="Audit">
      <AuditSection />
    </LiteLLMSection>
  );
}

const RANGE = { dateFrom: "2026-10-01", dateTo: "2026-10-31" };

describe("AuditSection date range", () => {
  it("sends the URL dateFrom and dateTo", async () => {
    const seen = urls();
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderWithProviders(<Subject />, { searchParams: RANGE });
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen[0]?.pathname).toBe("/api/litellm/audit");
    expect(seen[0]?.searchParams.get("dateFrom")).toBe("2026-10-01");
    expect(seen[0]?.searchParams.get("dateTo")).toBe("2026-10-31");
  });

  it("sends the default range when the URL has none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T10:00:00Z"));
    const expected = resolveUrlRange(null, null);
    const seen = urls();
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderWithProviders(<Subject />);
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen[0]?.searchParams.get("dateFrom")).toMatch(
      /^\d{4}-\d{2}-\d{2}$/,
    );
    expect(seen[0]?.searchParams.get("dateFrom")).toBe(expected.dateFrom);
    expect(seen[0]?.searchParams.get("dateTo")).toBe(expected.dateTo);
  });

  it("refetches with the new range when the URL range changes", async () => {
    const seen = urls();
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderWithProviders(
      <>
        <Change />
        <Subject />
      </>,
      { searchParams: RANGE },
    );
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    await act(async () => {
      screen.getByRole("button", { name: "change range" }).click();
    });
    await vi.waitFor(() =>
      expect(seen.at(-1)?.searchParams.get("dateFrom")).toBe("2026-09-01"),
    );
    expect(seen.at(-1)?.searchParams.get("dateTo")).toBe("2026-09-10");
  });
});

// Source: docs/specs/2026-11-10-litellm.md - Audit, D-LF2; Design System -
// Management pages (Audit, Gateway source): the client maps 403
// OPERATION_UNAVAILABLE to the named Enterprise state; "LiteLLM unavailable"
// is for a real outage (503 LITELLM_UNAVAILABLE) only.
describe("AuditSection edition state (D-LF2)", () => {
  function answer(response: () => Response) {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(response())),
    );
  }

  it("shows the named Enterprise state on 403 OPERATION_UNAVAILABLE, not LiteLLM unavailable", async () => {
    answer(() =>
      apiError(403, "OPERATION_UNAVAILABLE", "Not available on this edition"),
    );
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(
      await screen.findByText("The LiteLLM audit log needs LiteLLM Enterprise"),
    ).toBeTruthy();
    expect(screen.queryByText("LiteLLM unavailable")).toBeNull();
  });

  it("still shows LiteLLM unavailable on a real outage (503 LITELLM_UNAVAILABLE)", async () => {
    answer(() =>
      apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable"),
    );
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(await screen.findByText("LiteLLM unavailable")).toBeTruthy();
    expect(
      screen.queryByText("The LiteLLM audit log needs LiteLLM Enterprise"),
    ).toBeNull();
  });

  it("renders entries, with neither state, on a 200", async () => {
    answer(() =>
      apiResponse({
        data: { items: [], page: 1, totalPages: 1, total: 0 },
      }),
    );
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(await screen.findByText("No audit entries.")).toBeTruthy();
    expect(screen.queryByText("LiteLLM unavailable")).toBeNull();
  });

  // Design System -- Section states (unit P5S2; T-P5S1, T-P5S3), Rule 60.17: a
  // range with no entry is the shared EmptyState, not a bare paragraph; a
  // failed read is the section's "Couldn't load" with Retry and never "No
  // audit entries.".
  it("T-P5S3: a range with no audit entry is the EmptyState and no table", async () => {
    answer(() =>
      apiResponse({
        data: { items: [], page: 1, totalPages: 1, total: 0 },
      }),
    );
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      "No audit entries.",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("T-P5S1: a failing audit read is \"Couldn't load audit\" with Retry, not 'No audit entries.'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer(() => apiError(500, "INTERNAL_ERROR", "boom"));
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(
      await screen.findByText(/couldn't load audit\./i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText("No audit entries.")).toBeNull();
  });
});

// Source: Design System - "Sorting in the other tables (unit SRT1, 2026-11-24;
// D-SR1)": the gateway audit table sorts by time with the shared
// `SortableHeader`, newest first by default; LiteLLM spec - API routes
// (`/api/litellm/audit` `dir`, default `desc`). The App source and the page
// composition are covered in components/manage/AuditPageContent.test.tsx.
describe("AuditSection sorting by time (unit SRT1, D-SR1)", () => {
  const ITEM = {
    id: "a1",
    updatedAt: "2026-11-15T13:00:00Z",
    changedBy: "ops@example.test",
    action: "update",
    tableName: "LiteLLM_TeamTable",
    objectId: "t1",
    changedFields: ["max_budget"],
    viaDashboard: false,
  };
  function seen() {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        urls.push(new URL(String(input), "http://localhost"));
        return Promise.resolve(
          apiResponse({
            data: { items: [ITEM], page: 1, totalPages: 1, total: 1 },
          }),
        );
      }),
    );
    return urls;
  }

  it("keeps the date range in the request next to the direction", async () => {
    const urls = seen();
    renderWithProviders(<Subject />, {
      searchParams: { ...RANGE, sort: "time", dir: "asc" },
    });
    await screen.findByRole("columnheader", { name: "Time" });
    expect(urls[0]?.searchParams.get("dateFrom")).toBe("2026-10-01");
    expect(urls[0]?.searchParams.get("dir")).toBe("asc");
  });

  it("refetches with the new direction when the URL direction changes", async () => {
    const urls = seen();
    renderWithProviders(<Subject />, { searchParams: RANGE });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Time" }));
    await vi.waitFor(() =>
      expect(urls.at(-1)?.searchParams.get("dir")).toBe("asc"),
    );
  });
});

// Source: Design System - "Audit, round 4" (unit AD1, T-AD4): the Gateway source
// pages with the shared `Pagination` on LiteLLM's own page and totals (50 rows
// a page, the page is not in the URL), and the page's search `q` goes to the
// request; LiteLLM spec - API routes (`/api/litellm/audit` takes `q` and `page`,
// T-AD3). The page index goes back to the first page when the range, the sort
// or `q` changes. The App source's cursor pager is in AuditLogSection.test.tsx.
describe("AuditSection pages and search (unit AD1, T-AD4)", () => {
  const ENTRY = {
    id: "a1",
    updatedAt: "2026-11-15T13:00:00Z",
    changedBy: "ops@example.test",
    action: "update",
    tableName: "LiteLLM_TeamTable",
    objectId: "t1",
    changedFields: ["max_budget"],
    viaDashboard: false,
  };

  function paged() {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        urls.push(url);
        const number = Number(url.searchParams.get("page") ?? "1");
        return Promise.resolve(
          apiResponse({
            data: {
              items: [
                { ...ENTRY, id: `a${number}`, objectId: `obj-p${number}` },
              ],
              page: number,
              totalPages: 3,
              total: 120,
            },
          }),
        );
      }),
    );
    return urls;
  }

  function Controls() {
    const [, setRange] = useQueryStates(dateRangeSearchParams);
    const [, setQ] = useQueryStates({ q: parseAsString });
    return (
      <>
        <button
          onClick={() =>
            void setRange({ dateFrom: "2026-09-01", dateTo: "2026-09-10" })
          }
        >
          change range
        </button>
        <button onClick={() => void setQ({ q: "ops" })}>change q</button>
      </>
    );
  }

  it("shows LiteLLM's range and total with Previous and Next, and no cursor pager", async () => {
    paged();
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(await screen.findByText(/1–50 of 120 rows/)).toBeVisible();
    expect(screen.getByText("Page 1 of 3")).toBeVisible();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.queryByText(/^Rows /)).toBeNull();
    expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
  });

  it("Next requests page 2 and Previous goes back", async () => {
    const urls = paged();
    const user = userEvent.setup();
    renderWithProviders(<Subject />, { searchParams: RANGE });
    await screen.findByText(/1–50 of 120 rows/);
    await user.click(screen.getByRole("button", { name: /next/i }));
    expect(await screen.findByText(/51–100 of 120 rows/)).toBeVisible();
    expect(await screen.findByText("obj-p2")).toBeInTheDocument();
    expect(urls.at(-1)?.searchParams.get("page")).toBe("2");
    expect(urls.at(-1)?.searchParams.get("dateFrom")).toBe("2026-10-01");
    await user.click(screen.getByRole("button", { name: /previous/i }));
    expect(await screen.findByText("obj-p1")).toBeInTheDocument();
  });

  it("T-AD3 / T-AD4: sends the URL q as q, and none when there is no search", async () => {
    const urls = paged();
    const { unmount } = renderWithProviders(<Subject />, {
      searchParams: RANGE,
    });
    await screen.findByText(/of 120 rows/);
    expect(urls.every((u) => !u.searchParams.has("q"))).toBe(true);
    unmount();
    urls.length = 0;
    renderWithProviders(<Subject />, {
      searchParams: { ...RANGE, q: "ops" },
    });
    await screen.findByText(/of 120 rows/);
    expect(urls[0]?.searchParams.get("q")).toBe("ops");
    expect(urls[0]?.searchParams.has("search")).toBe(false);
  });

  // AD1 review B3: the server trims q (2-100), so the client trims first.
  it("T-AD3 (review B3): a q of one character after trimming is not sent; 'ab ' is sent as 'ab'", async () => {
    const urls = paged();
    const { unmount } = renderWithProviders(<Subject />, {
      searchParams: { ...RANGE, q: "a " },
    });
    await screen.findByText(/of 120 rows/);
    expect(urls.every((u) => !u.searchParams.has("q"))).toBe(true);
    unmount();
    urls.length = 0;
    renderWithProviders(<Subject />, {
      searchParams: { ...RANGE, q: "ab " },
    });
    await screen.findByText(/of 120 rows/);
    expect(urls[0]?.searchParams.get("q")).toBe("ab");
  });

  describe.each([
    ["range", "change range"],
    ["q", "change q"],
  ])("goes back to the first page when the %s changes", (_what, button) => {
    it("requests page 1 again", async () => {
      const urls = paged();
      const user = userEvent.setup();
      renderWithProviders(
        <>
          <Controls />
          <Subject />
        </>,
        { searchParams: RANGE },
      );
      await screen.findByText(/1–50 of 120 rows/);
      await user.click(screen.getByRole("button", { name: /next/i }));
      await screen.findByText(/51–100 of 120 rows/);
      const before = urls.length;
      await user.click(screen.getByRole("button", { name: button }));
      expect(await screen.findByText(/1–50 of 120 rows/)).toBeVisible();
      const after = urls.slice(before);
      expect(after.length).toBeGreaterThan(0);
      expect(
        after.every((u) => (u.searchParams.get("page") ?? "1") === "1"),
      ).toBe(true);
    });
  });

  it("goes back to the first page when the sort direction changes", async () => {
    const urls = paged();
    const user = userEvent.setup();
    renderWithProviders(<Subject />, { searchParams: RANGE });
    await screen.findByText(/1–50 of 120 rows/);
    await user.click(screen.getByRole("button", { name: /next/i }));
    await screen.findByText(/51–100 of 120 rows/);
    await user.click(screen.getByRole("button", { name: "Time" }));
    expect(await screen.findByText(/1–50 of 120 rows/)).toBeVisible();
    expect(urls.at(-1)?.searchParams.get("dir")).toBe("asc");
    expect(urls.at(-1)?.searchParams.get("page") ?? "1").toBe("1");
  });
});

// Source: Design System - "Time display" (unit AT1; AT-D1, T-AT3): the LiteLLM
// audit list shows its time with seconds.
describe("AuditSection time with seconds (unit AT1, T-AT3)", () => {
  it("shows seconds, so two entries of one minute read differently", async () => {
    const base = {
      changedBy: "ops@example.test",
      action: "update",
      tableName: "LiteLLM_TeamTable",
      changedFields: ["max_budget"],
      viaDashboard: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          apiResponse({
            data: {
              items: [
                {
                  ...base,
                  id: "t1",
                  objectId: "o1",
                  updatedAt: "2026-11-15T13:00:09Z",
                },
                {
                  ...base,
                  id: "t2",
                  objectId: "o2",
                  updatedAt: "2026-11-15T13:00:41Z",
                },
              ],
              page: 1,
              totalPages: 1,
              total: 2,
            },
          }),
        ),
      ),
    );
    renderWithProviders(<Subject />, { searchParams: RANGE });
    expect(
      (await screen.findAllByText("16 Nov 2026, 00:00:09 AEDT")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("16 Nov 2026, 00:00:41 AEDT").length,
    ).toBeGreaterThan(0);
  });
});
