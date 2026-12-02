import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { parseAsString, useQueryStates } from "nuqs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUDIT_ACTIONS } from "@llm-usage-lens/shared";

import { resolveUrlRange } from "@/lib/date-range";
import { dateRangeSearchParams } from "@/lib/date-range-search-params";
import {
  ALICE,
  auditItem,
  ok,
  page,
  stubAccessApi,
} from "@/test/fakes/access-ui-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { AuditLogSection } from "./AuditLogSection";

// Source: docs/specs/2026-11-10-access-control.md - "Audit log" (schema: actor
// oid or `system`, action, target (omitted only on `denied`), result success |
// failed | denied, category security | change, timestamp UTC; `denied`
// records carry the refusal `code`; audit-log views are themselves audited;
// before/after hold no secrets and are not displayed here), "API routes
// (additions)" (/api/audit GET internal-admin or internal-auditor), Rule 20.1
// (UTC); "Range, pages and search" (unit AD1, T-AD1, T-AD2: `dateFrom` and
// `dateTo` replace `day`; newest first by default; 50 a page with an opaque
// cursor; `q` 2-100; `searchedTo` with the cursor when the scan limit stops
// the request). Design System - "Audit, round 4" (T-AD4): the Day field is
// gone, the range and `q` come from the URL, Previous and Next with "Rows
// a-b", "Searched to <day>" with Continue, "No audit records in this range."
// and "Nothing matches.". Rule 60.24: time is controlled with fake timers.
//
// Module under test: `components/settings/access/AuditLogSection.tsx`
//   <AuditLogSection />   (read-only for every role that sees it)
// - No "Day" field. Request: dateFrom, dateTo (URL range, else the page
//   default), dir (default desc), q (URL `q`, when present), cursor.
// - Table: time (UTC), actor, action, target, result badge (Success / Failed /
//   Denied) and a "Security" badge for category security.
// - <CursorPager> under the table; the cursor trail is component state and is
//   reset when the range, the sort or `q` changes.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-15T12:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ROWS = [
  auditItem(),
  auditItem({
    action: "role.grant",
    category: "security",
    target: { type: "role", id: "oid-bob" },
    requestId: "req-2",
    timestamp: "2026-11-15T10:05:00.000Z",
  }),
  auditItem({
    action: "visibility.update",
    result: "denied",
    code: "FORBIDDEN",
    target: undefined as never,
    category: "security",
    actor: "oid-alice",
    requestId: "req-3",
    timestamp: "2026-11-15T10:06:00.000Z",
  }),
];

const RANGE = { dateFrom: "2026-10-01", dateTo: "2026-10-31" };
const sent = (search: string) => new URLSearchParams(search);

// A full page of 50 distinct records, then a short last page.
const FULL_ACTIONS = AUDIT_ACTIONS.filter((a) => a !== "affiliation.remove");
const FULL = Array.from({ length: 50 }, (_, i) =>
  auditItem({ action: FULL_ACTIONS[i], requestId: `req-full-${i}` }),
);
const FIRST_ACTION = new RegExp(
  `(?<![\\w.])${FULL_ACTIONS[0]!.replaceAll(".", "\\.")}(?![\\w.])`,
);
const LAST = [auditItem({ action: "affiliation.remove", requestId: "req-9" })];

// Answers by cursor: none -> FULL + c1; c1 -> LAST.
function pagedRoutes() {
  return {
    "GET /api/audit": (call: { search: string }) =>
      sent(call.search).get("cursor") === "c1"
        ? ok(page(LAST))
        : ok(page(FULL, "c1")),
    "GET /api/identities": page([ALICE]),
  };
}

function Controls() {
  const [, setRange] = useQueryStates(dateRangeSearchParams);
  const [, setQ] = useQueryStates({ q: parseAsString });
  const [, setSort] = useQueryStates({
    sort: parseAsString,
    dir: parseAsString,
  });
  return (
    <>
      <button
        onClick={() =>
          void setRange({ dateFrom: "2026-09-01", dateTo: "2026-09-10" })
        }
      >
        change range
      </button>
      <button onClick={() => void setQ({ q: "alice" })}>change q</button>
      <button onClick={() => void setSort({ sort: "time", dir: "asc" })}>
        change sort
      </button>
    </>
  );
}

describe("AuditLogSection", () => {
  it("T-AD4: has no Day field, sends the URL range newest first and lists the records as served", async () => {
    const api = stubAccessApi({
      "GET /api/audit": page(ROWS),
      "GET /api/identities": page([ALICE]),
    });
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    const rows = await screen.findAllByRole("row");
    expect(screen.queryByLabelText("Day")).toBeNull();
    const query = sent(api.to("GET /api/audit")[0]!.search);
    expect(query.get("dateFrom")).toBe("2026-10-01");
    expect(query.get("dateTo")).toBe("2026-10-31");
    expect(query.get("dir")).toBe("desc");
    expect(query.has("day")).toBe(false);
    expect(query.has("q")).toBe(false);
    expect(query.has("cursor")).toBe(false);
    const body = rows.slice(1).map((r) => r.textContent ?? "");
    expect(body[0]).toMatch(/affiliation\.add/);
    expect(body[2]).toMatch(/visibility\.update/);
  });

  it("T-AD4: with no range in the URL it sends the page default range", async () => {
    const expected = resolveUrlRange(null, null);
    const api = stubAccessApi({
      "GET /api/audit": page(ROWS),
      "GET /api/identities": page([ALICE]),
    });
    renderWithProviders(<AuditLogSection />);
    await screen.findAllByRole("row");
    const query = sent(api.to("GET /api/audit")[0]!.search);
    expect(query.get("dateFrom")).toBe(expected.dateFrom);
    expect(query.get("dateTo")).toBe(expected.dateTo);
  });

  it("T-AD4: the URL direction is sent (?sort=time&dir=asc)", async () => {
    const api = stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, sort: "time", dir: "asc" },
    });
    await screen.findAllByRole("row");
    expect(sent(api.to("GET /api/audit")[0]!.search).get("dir")).toBe("asc");
  });

  // Rule 20.15, T-P5T4: an audit instant is shown in Sydney time, the cell
  // carries the zone label, so the header is plain "Time".
  it("shows the time in Sydney time with its zone label, the result and the security category", async () => {
    stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />);
    const grant = await screen.findByRole("row", { name: /role\.grant/ });
    expect(
      within(grant).getByText("15 Nov 2026, 21:05:00 AEDT"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: /^Time$/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Time \(UTC\)/ }),
    ).not.toBeInTheDocument();
    expect(within(grant).getByText("Success")).toBeInTheDocument();
    expect(within(grant).getByText("Security")).toBeInTheDocument();
    const denied = screen.getByRole("row", { name: /visibility\.update/ });
    expect(within(denied).getByText("Denied")).toBeInTheDocument();
    expect(within(denied).getByText(/FORBIDDEN|forbidden/)).toBeInTheDocument();
  });

  // AT-D1, T-AT3: two records of the same minute read differently.
  it("T-AT3: the Time cell shows seconds, so two records of one minute differ", async () => {
    stubAccessApi({
      "GET /api/audit": page([
        auditItem({ timestamp: "2026-11-15T10:05:09.000Z", requestId: "s1" }),
        auditItem({
          action: "role.grant",
          timestamp: "2026-11-15T10:05:41.000Z",
          requestId: "s2",
        }),
      ]),
    });
    renderWithProviders(<AuditLogSection />);
    expect(
      await screen.findByText("15 Nov 2026, 21:05:09 AEDT"),
    ).toBeInTheDocument();
    expect(screen.getByText("15 Nov 2026, 21:05:41 AEDT")).toBeInTheDocument();
  });

  it("renders a denied record that has no target without crashing", async () => {
    stubAccessApi({ "GET /api/audit": page([ROWS[2]]) });
    renderWithProviders(<AuditLogSection />);
    expect(
      await screen.findByRole("row", { name: /visibility\.update/ }),
    ).toBeInTheDocument();
  });

  it("T-AD4: an empty range says 'No audit records in this range.'", async () => {
    stubAccessApi({ "GET /api/audit": page([]) });
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    expect(
      await screen.findByText("No audit records in this range."),
    ).toBeVisible();
    expect(screen.queryByText("Nothing matches.")).toBeNull();
  });

  it("T-AD4: an empty search says 'Nothing matches.'", async () => {
    stubAccessApi({ "GET /api/audit": page([]) });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "zzz" },
    });
    expect(await screen.findByText("Nothing matches.")).toBeVisible();
    expect(screen.queryByText("No audit records in this range.")).toBeNull();
  });

  it("T-AD4 / T-AD2: the URL q is sent as q", async () => {
    const api = stubAccessApi({
      "GET /api/audit": page(ROWS),
      "GET /api/identities": page([ALICE]),
    });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "role.grant" },
    });
    await screen.findAllByRole("row");
    expect(sent(api.to("GET /api/audit")[0]!.search).get("q")).toBe(
      "role.grant",
    );
  });

  it("T-AD4: refetches when the URL range changes", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(
      <>
        <Controls />
        <AuditLogSection />
      </>,
      { searchParams: RANGE },
    );
    await screen.findByRole("row", { name: /role\.grant/ });
    await user.click(screen.getByRole("button", { name: "change range" }));
    await vi.waitFor(() =>
      expect(
        api
          .to("GET /api/audit")
          .some((c) => sent(c.search).get("dateFrom") === "2026-09-01"),
      ).toBe(true),
    );
  });

  it("T-AD4 / T-AD1: Previous and Next page with the opaque cursor and show 'Rows a-b'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = stubAccessApi(pagedRoutes());
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    expect(await screen.findByText("Rows 1–50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /next/i }));
    expect(
      await screen.findByRole("row", { name: /affiliation\.remove/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Rows 51–51")).toBeInTheDocument();
    // A page replaces the previous one (no accumulating "Load more" list).
    expect(screen.queryByRole("row", { name: FIRST_ACTION })).toBeNull();
    expect(
      api
        .to("GET /api/audit")
        .some((c) => sent(c.search).get("cursor") === "c1"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /previous/i }));
    expect(await screen.findByText("Rows 1–50")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: FIRST_ACTION })).toBeInTheDocument();
  });

  it("T-AD4: there is no Load more any more", async () => {
    stubAccessApi(pagedRoutes());
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    await screen.findByText("Rows 1–50");
    expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
  });

  it("T-AD4: a short single page has Previous and Next both disabled", async () => {
    stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    await screen.findByRole("row", { name: /role\.grant/ });
    expect(screen.getByText("Rows 1–3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
  });

  // Cursor trail reset (Design System - Audit, round 4): the trail is
  // component state and goes when the range, the sort or q changes.
  describe.each([
    ["range", "change range"],
    ["sort", "change sort"],
    ["q", "change q"],
  ])("T-AD4: the cursor trail resets when the %s changes", (_what, button) => {
    it("returns to the first page without a cursor", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const api = stubAccessApi(pagedRoutes());
      renderWithProviders(
        <>
          <Controls />
          <AuditLogSection />
        </>,
        { searchParams: RANGE },
      );
      await screen.findByText("Rows 1–50");
      await user.click(screen.getByRole("button", { name: /next/i }));
      await screen.findByText("Rows 51–51");
      const before = api.to("GET /api/audit").length;
      await user.click(screen.getByRole("button", { name: button }));
      expect(await screen.findByText("Rows 1–50")).toBeInTheDocument();
      const after = api.to("GET /api/audit").slice(before);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((c) => !sent(c.search).has("cursor"))).toBe(true);
      expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();
    });
  });

  it("T-AD2 / T-AD4: a search stopped by the scan limit shows 'Searched to <day>' and Continue follows the cursor", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = stubAccessApi({
      "GET /api/audit": (call: { search: string }) =>
        sent(call.search).get("cursor") === "c9"
          ? ok(page([auditItem({ action: "role.revoke", requestId: "r-l" })]))
          : ok({ ...page([], "c9"), searchedTo: "2026-10-02" }),
      "GET /api/identities": page([ALICE]),
    });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "later" },
    });
    expect(await screen.findByText("Searched to 2026-10-02")).toBeVisible();
    // Not a final "nothing": the search may continue.
    expect(screen.queryByText("Nothing matches.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByRole("row", { name: /role\.revoke/ }),
    ).toBeInTheDocument();
    expect(
      api
        .to("GET /api/audit")
        .some(
          (c) =>
            sent(c.search).get("cursor") === "c9" &&
            sent(c.search).get("q") === "later",
        ),
    ).toBe(true);
    expect(screen.queryByText(/searched to/i)).toBeNull();
  });

  // AD1 review B1: "How AD1 builds it" - an empty page with a cursor is valid
  // (a request ended on its 31-partition limit with older days left).
  it("T-AD4 (How AD1 builds it): an empty page with a cursor shows the pager, Next enabled, no Rows and no empty state", async () => {
    stubAccessApi({ "GET /api/audit": page([], "older") });
    renderWithProviders(<AuditLogSection />, { searchParams: RANGE });
    const next = await screen.findByRole("button", { name: /next/i });
    expect(next).toBeEnabled();
    expect(screen.queryByText(/^Rows /)).toBeNull();
    expect(screen.queryByText("No audit records in this range.")).toBeNull();
    expect(screen.queryByText("Nothing matches.")).toBeNull();
  });

  it("T-AD4: an empty page with no cursor shows the empty state, with or without q", async () => {
    stubAccessApi({ "GET /api/audit": page([]) });
    const first = renderWithProviders(<AuditLogSection />, {
      searchParams: RANGE,
    });
    expect(
      await screen.findByText("No audit records in this range."),
    ).toBeVisible();
    first.unmount();
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "zzz" },
    });
    expect(await screen.findByText("Nothing matches.")).toBeVisible();
  });

  // AD1 review B3: the server trims q (2-100), so the client trims first.
  it("T-AD2 (review B3): a q of one character after trimming is not sent and raises no error", async () => {
    const api = stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "a " },
    });
    await screen.findAllByRole("row");
    expect(api.to("GET /api/audit").length).toBeGreaterThan(0);
    expect(
      api.to("GET /api/audit").every((c) => !sent(c.search).has("q")),
    ).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("T-AD2 (review B3): a q of 'ab ' is sent trimmed as 'ab'", async () => {
    const api = stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "ab " },
    });
    await screen.findAllByRole("row");
    expect(sent(api.to("GET /api/audit")[0]!.search).get("q")).toBe("ab");
  });

  // AD1 review B5: Design System - Audit, round 4 (T-AD4), FieldHelp on "Searched to".
  it("T-AD4 (review B5): 'Searched to <day>' has a FieldHelp that explains the 2,000-record stop", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    stubAccessApi({
      "GET /api/audit": {
        ...page([], "c9"),
        searchedTo: "2026-10-02",
      },
      "GET /api/identities": page([ALICE]),
    });
    renderWithProviders(<AuditLogSection />, {
      searchParams: { ...RANGE, q: "later" },
    });
    await screen.findByText("Searched to 2026-10-02");
    await user.click(
      screen.getByRole("button", { name: /^About Searched to/ }),
    );
    expect(
      await screen.findByText(
        "The search stopped after 2,000 records; Continue searches older days",
      ),
    ).toBeVisible();
  });

  it("offers no write controls", async () => {
    stubAccessApi({ "GET /api/audit": page(ROWS) });
    renderWithProviders(<AuditLogSection />);
    await screen.findByRole("row", { name: /role\.grant/ });
    expect(
      screen.queryByRole("button", { name: /delete|edit|remove|add/i }),
    ).not.toBeInTheDocument();
  });
});
