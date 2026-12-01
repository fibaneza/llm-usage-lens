import type { ServiceListRow } from "@llm-usage-lens/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  apiError,
  apiResponse,
  serviceListRowFixture,
  servicesBody,
  stubApi,
} from "@/test/fakes/api-stubs";
import { orgShow } from "@/test/fakes/combined-stubs";
import {
  couldntLoad,
  expectEmptyState,
} from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";
import {
  betweenRange,
  expectScopeSafeEmptyText,
} from "@/test/support/usage-empty-states";

import { ServicesContent } from "./ServicesContent";

// Source: implementation-phases Phase 4.7 (services table: Service Name, Team,
// Department, Cost, Tokens, Invocations, % of Total; Team links to the team
// detail page; EmptyState); Data Model -- `ServicesResponseSchema` (one row per
// team and service, decided 2026-11-06) and "Non-model cost is account-level
// only" (model-usage note); Rules 20.3, 20.10, 40.4, 60.12, 60.17, 60.24.
// Module under test: `components/services/ServicesContent.tsx`, a client
// component with no props that reads the date range from the URL via nuqs and
// fetches /api/services.
const RANGE = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
const URL_PARAMS = { searchParams: RANGE };

const row = serviceListRowFixture;

const ROWS: ServiceListRow[] = [
  row({
    serviceName: "payments-api",
    teamId: "team-pay",
    teamName: "Payments",
    cost: 60,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    invocations: 1_200,
  }),
  row({
    serviceName: "ledger-svc",
    teamId: "team a/b",
    teamName: "Odd Id",
    departmentId: "dept-fin",
    departmentName: "Finance",
    cost: 30,
  }),
  row({
    serviceName: "_untagged",
    teamId: "team-pay",
    teamName: "Payments",
    cost: 10,
  }),
];

const servicesFor =
  (all: ServiceListRow[] = ROWS) =>
  () =>
    apiResponse(servicesBody(all));

function dataRows(table: HTMLElement): HTMLElement[] {
  return within(table)
    .getAllByRole("row")
    .filter((r) => within(r).queryAllByRole("cell").length > 0);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ServicesContent -- table", () => {
  it("renders the seven columns and one row per team and service", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");

    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim() ?? "");
    for (const name of [
      /^Service Name/,
      /^Team/,
      /^Department/,
      /^Cost/,
      /^Tokens/,
      /^Invocations/,
      /^% of Total/,
    ]) {
      expect(headers.some((h) => name.test(h))).toBe(true);
    }
    const rows = dataRows(table);
    expect(rows).toHaveLength(3);
    const pay = rows.find((r) => r.textContent?.includes("payments-api"));
    expect(pay).toHaveTextContent("Payments");
    expect(pay).toHaveTextContent("Engineering");
    expect(within(pay as HTMLElement).getByText("1.5M")).toHaveAttribute(
      "title",
      "1,500,000",
    );
  });

  it("requests /api/services with the URL date range", async () => {
    const stub = stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    await screen.findByRole("table");
    expect(
      stub
        .servicesRequests()
        .every(
          (u) =>
            u.searchParams.get("dateFrom") === RANGE.dateFrom &&
            u.searchParams.get("dateTo") === RANGE.dateTo,
        ),
    ).toBe(true);
  });

  it("shows _untagged as 'Untagged', never the raw key", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Untagged")).toBeInTheDocument();
    expect(within(table).queryByText("_untagged")).not.toBeInTheDocument();
  });

  it("computes % of Total as row cost over the sum of all rows", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");
    const meters = within(table).getAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-valuetext")).sort()).toEqual([
      "10.0%",
      "30.0%",
      "60.0%",
    ]);
  });

  it("marks every cost as an estimate", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");
    for (const r of dataRows(table)) {
      expect(r.textContent).toMatch(/est/i);
    }
  });

  it("links each team to its detail page, carrying the date range", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    await screen.findByRole("table");

    const href = screen
      .getAllByRole("link", { name: "Payments" })[0]
      ?.getAttribute("href");
    expect(href).toContain("/dashboard/teams/team-pay");
    expect(href).toContain("dateFrom=2026-01-11");
    expect(href).toContain("dateTo=2026-01-20");
    expect(
      screen.getByRole("link", { name: "Odd Id" }).getAttribute("href"),
    ).toContain("/dashboard/teams/team%20a%2Fb");
  });

  it("sorts by cost descending by default and toggles aria-sort on click", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");
    const cost = screen.getByRole("columnheader", { name: /^Cost/ });
    expect(cost).toHaveAttribute("aria-sort", "descending");
    expect(dataRows(table)[0]).toHaveTextContent("payments-api");

    await userEvent.setup().click(within(cost).getByRole("button"));
    expect(cost).toHaveAttribute("aria-sort", "ascending");
    expect(dataRows(table)[0]).toHaveTextContent("Untagged");
  });

  // Layout amended by M5 (Design System -- Source panels): the page description
  // is the PageHeader above the panels; the note leads the Bedrock panel.
  it("shows the model-usage-only note as a role=note inside the Bedrock panel, above the toolbar (Design System -- Services Page, 2026-11-16; M5)", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    await screen.findByRole("table");
    const bedrock = screen.getByRole("region", { name: "Bedrock" });
    const note = within(bedrock).getByRole("note");

    expect(note).toHaveTextContent(/model usage only/i);
    expect(
      note.compareDocumentPosition(screen.getByRole("searchbox")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

// Design System -- Services Page (2026-11-16): "the toolbar has Search,
// Columns and Export CSV like Ranking"; SH-70, SH-73.
describe("ServicesContent -- toolbar", () => {
  it("puts search, Columns and Export CSV in the table toolbar above the table", async () => {
    stubApi({ services: servicesFor() });
    const view = renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");

    const root = view.container.querySelector(
      '[data-slot="usage-table"]',
    ) as HTMLElement;
    const toolbar = within(root)
      .getByRole("button", {
        name: "Export CSV",
      })
      .closest('[data-slot="table-toolbar"]') as HTMLElement;
    expect(toolbar).not.toBeNull();
    expect(within(toolbar).getByRole("searchbox")).toBeInTheDocument();
    expect(
      within(toolbar).getByRole("button", { name: "Columns" }),
    ).toBeInTheDocument();
    expect(toolbar.contains(table)).toBe(false);
  });

  it("filters the rows by service name from the search box", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");

    await userEvent.setup().type(screen.getByRole("searchbox"), "ledger");

    await waitFor(() => expect(dataRows(table)).toHaveLength(1));
    expect(dataRows(table)[0]).toHaveTextContent("ledger-svc");
  });
});

describe("ServicesContent -- states", () => {
  it("shows a no-services EmptyState when the API returns none", async () => {
    stubApi({ services: servicesFor([]) });
    renderWithProviders(<ServicesContent />, URL_PARAMS);

    expect(await screen.findByText(/no services/i)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    // T-P5S3: the sentence names the range; T-P5S5: it implies no hidden rows.
    expectEmptyState(`No services with usage ${betweenRange(RANGE)}`);
    expectScopeSafeEmptyText();
  });

  it("keeps the table and adds a notice above it when every row is untagged", async () => {
    stubApi({
      services: servicesFor([
        row({ serviceName: "_untagged", teamId: "team-pay", cost: 5 }),
        row({ serviceName: "_untagged", teamId: "team-b", cost: 3 }),
      ]),
    });
    renderWithProviders(<ServicesContent />, URL_PARAMS);

    const table = await screen.findByRole("table");
    expect(dataRows(table)).toHaveLength(2);
    expect(within(table).getAllByText("Untagged")).toHaveLength(2);
    // SV-02: the notice is a status message, not an alert.
    expect(screen.getByRole("status")).toHaveTextContent(
      /no usage carries a service tag/i,
    );
    expect(screen.queryByText(/no services/i)).not.toBeInTheDocument();
  });

  it("shows no untagged notice when some rows carry a service tag", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    await screen.findByRole("table");
    expect(
      screen.queryByText(/no usage carries a service tag/i),
    ).not.toBeInTheDocument();
  });

  it("shows 0.0% for every row when the total cost is zero", async () => {
    stubApi({
      services: servicesFor([
        row({ serviceName: "a", teamId: "t1", cost: 0 }),
        row({ serviceName: "b", teamId: "t2", cost: 0 }),
      ]),
    });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const table = await screen.findByRole("table");
    const meters = within(table).getAllByRole("meter");
    expect(meters).toHaveLength(2);
    for (const m of meters) {
      expect(m).toHaveAttribute("aria-valuetext", "0.0%");
    }
  });

  it("shows an error with Retry, and Retry refetches", async () => {
    let fail = true;
    const stub = stubApi({
      services: () => (fail ? apiError(500) : apiResponse(servicesBody(ROWS))),
    });
    renderWithProviders(<ServicesContent />, URL_PARAMS);

    // The Bedrock figure and the Bedrock panel are separate boundaries (D17),
    // so one failed read shows a Retry in each; use the panel's.
    const retry = await within(
      await screen.findByRole("region", { name: "Bedrock" }),
    ).findByRole("button", { name: /retry/i });
    const before = stub.servicesRequests().length;
    fail = false;
    await userEvent.setup().click(retry);

    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(stub.servicesRequests().length).toBeGreaterThan(before);
  });

  it("shows a loading skeleton while the request is pending", () => {
    stubApi({ services: () => new Promise<Response>(() => {}) as never });
    const { container } = renderWithProviders(<ServicesContent />, URL_PARAMS);
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });
});

// Source: Design System - "Source panels on Cost by team, Cost by user and
// Cost by service" (D17 two labelled panels in their own boundaries, no
// mixed table or CSV; D18 three figures; D19 + Q7 = no: the LiteLLM panel
// says "LiteLLM does not report cost by service." and never maps a key alias
// or tag to a service); M5-D1; LT-MI4; implementation-phases M5 Verify.
describe("ServicesContent -- source panels (M5)", () => {
  const DOWN = () => apiError(503, "LITELLM_UNAVAILABLE", "down");

  it("D17: Bedrock (AWS-billed) holds the service table; LiteLLM (LiteLLM-reported) holds the honest gap line and no service rows (D19, Q7)", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const bedrock = await screen.findByRole("region", { name: "Bedrock" });
    const litellm = await screen.findByRole("region", { name: "LiteLLM" });
    expect(within(bedrock).getByText("AWS-billed")).toBeVisible();
    expect(await within(bedrock).findByRole("table")).toBeVisible();
    expect(within(litellm).getByText("LiteLLM-reported")).toBeVisible();
    expect(
      await within(litellm).findByText(
        "LiteLLM does not report cost by service.",
      ),
    ).toBeVisible();
    expect(within(litellm).queryByText("payments-api")).toBeNull();
    expect(within(litellm).queryByText("Untagged")).toBeNull();
  });

  it("M5-D1 + D18: the Bedrock figure is the table total ($100.00), model usage only; Combined is the server's combined (LT-MI4)", async () => {
    const stub = stubApi({
      services: servicesFor(),
      combinedOrganisation: () => apiResponse({ data: orgShow() }),
    });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const figure = await screen.findByTestId("source-figure-bedrock");
    await waitFor(() => expect(figure).toHaveTextContent("$100.00"));
    expect(figure).toHaveTextContent(/model usage only/i);
    expect(
      within(await screen.findByTestId("source-figure-combined")).getByTestId(
        "combined-total",
      ),
    ).toHaveTextContent("$16.20");
    // One shared read serves the figures and the LiteLLM panel.
    expect(stub.combinedRequests()).toHaveLength(1);
  });

  it("D17 outage: a 503 on the combined read leaves the Bedrock figure and table working", async () => {
    stubApi({ services: servicesFor(), combinedOrganisation: DOWN });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const bedrock = await screen.findByRole("region", { name: "Bedrock" });
    expect(await within(bedrock).findByRole("table")).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId("source-figure-bedrock")).toHaveTextContent(
        "$100.00",
      ),
    );
  });

  // Review m5-r1 Q-B1: per-service cost is a proportional estimate (Rule 20.3),
  // so the headline figure that sums it carries the mark.
  it("Q-B1 + Rule 20.3: the Bedrock figure carries the Estimated mark", async () => {
    stubApi({ services: servicesFor() });
    renderWithProviders(<ServicesContent />, URL_PARAMS);
    const bedrock = await screen.findByTestId("source-figure-bedrock");
    await waitFor(() => expect(bedrock).toHaveTextContent("$100.00"));
    expect(bedrock).toHaveTextContent(/estimated/i);
  });
});

// Design System - Section states, T-P5S1: each source section fails alone.
describe("ServicesContent -- failure isolation (T-P5S1)", () => {
  it("a failing Bedrock read shows its own error with Retry; the LiteLLM panel keeps its gap line and the header stays", async () => {
    stubApi({ services: () => apiError(500) });
    renderWithProviders(<ServicesContent />, URL_PARAMS);

    const bedrock = await screen.findByRole("region", { name: "Bedrock" });
    expect(await within(bedrock).findByRole("alert")).toHaveTextContent(
      couldntLoad("the services"),
    );
    const litellm = screen.getByRole("region", { name: "LiteLLM" });
    expect(
      await within(litellm).findByText(
        "LiteLLM does not report cost by service.",
      ),
    ).toBeVisible();
    expect(within(litellm).queryByRole("alert")).toBeNull();
    expect(
      screen.getByText(/cost and usage by service tag/i),
    ).toBeInTheDocument();
  });

  it("a failing LiteLLM read shows one error in the LiteLLM panel (not two nested ones); the Bedrock table keeps rendering", async () => {
    stubApi({
      services: servicesFor(),
      combinedOrganisation: () => apiError(500),
    });
    renderWithProviders(<ServicesContent />, URL_PARAMS);

    const bedrock = await screen.findByRole("region", { name: "Bedrock" });
    expect(await within(bedrock).findByRole("table")).toBeVisible();
    expect(within(bedrock).queryByRole("alert")).toBeNull();
    const litellm = screen.getByRole("region", { name: "LiteLLM" });
    await within(litellm).findByRole("alert");
    expect(
      within(litellm).getAllByText(couldntLoad("the LiteLLM figures")),
    ).toHaveLength(1);
  });
});
