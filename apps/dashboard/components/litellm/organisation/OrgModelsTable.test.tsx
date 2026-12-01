import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/support/render-providers";

import { OrgModelsTable } from "./OrgModelsTable";

// Sources: Design System -- LiteLLM Organisation spend chart, "By model" (unit
// OC3, T-OC17): a "Models" panel under the chart lists the model names: Model
// (monospace, truncated, the full name in `title`; the series colour mark when
// the chart draws it), Spend, Share, Requests, Tokens; the ten largest by
// spend, the rest as one row "n more models"; cards below `md`; without a
// breakdown "Not reported by LiteLLM"; an empty name reads "(no model name)"
// (LiteLLM spec -- Reads, The model breakdown); the colour mark is on the
// first eight names only, in --color-llm-model-1..8 (Design System -- Chart
// Colors (Per LiteLLM model name)); Share as the LiteLLM teams table (T-OC12:
// one decimal, a thin bar, "—" when the total is 0).
// Contract: <OrgModelsTable dailyByModel otherModels? totalSpend /> in a Panel
// titled "Models"; the table is named "Models"; below md a list named "Models".
// The shared EmptyState is a probe (Design System -- Section states, T-P5S3).
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

const D1 = "2026-11-14";
const D2 = "2026-11-15";

// `dailyByModel` arrives in the answer's order: largest range spend first.
const named = (name: string, spend: number, requests = 1, tokens = 10) => ({
  name,
  daily: [
    { date: D1, spend: spend / 2, requests, tokens },
    { date: D2, spend: spend / 2, requests, tokens },
  ],
});
const TWELVE = Array.from({ length: 12 }, (_, i) =>
  named(`model-${i + 1}`, (13 - i) * 10, (i + 1) * 100, (i + 1) * 5000),
);
// 12 names: 130 + 120 + ... + 20 = 900 spend.
const OTHER = {
  count: 3,
  daily: [
    { date: D1, spend: 5, requests: 7, tokens: 70 },
    { date: D2, spend: 5, requests: 8, tokens: 30 },
  ],
};

function models(props: Partial<Parameters<typeof OrgModelsTable>[0]> = {}) {
  return renderWithProviders(
    <OrgModelsTable
      dailyByModel={TWELVE}
      otherModels={OTHER}
      totalSpend={1000}
      {...props}
    />,
  );
}

// The row whose first cell is exactly `name`.
function rowOf(name: string) {
  const row = screen
    .getAllByRole("row")
    .find(
      (r) => within(r).queryAllByRole("cell")[0]?.textContent?.trim() === name,
    );
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe("OrgModelsTable (T-OC17)", () => {
  it("T-OC17: a 'Models' panel with the table named 'Models' and the columns Model, Spend, Share, Requests and Tokens", () => {
    models();
    expect(screen.getByRole("heading", { name: "Models" })).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Models" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent?.trim()),
    ).toEqual(["Model", "Spend", "Share", "Requests", "Tokens"]);
  });

  it("T-OC17: the rows follow the answer's spend order, the ten largest, then one 'n more models' row", () => {
    models();
    const table = screen.getByRole("table", { name: "Models" });
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]?.textContent?.trim());
    expect(names.slice(0, 10)).toEqual(
      Array.from({ length: 10 }, (_, i) => `model-${i + 1}`),
    );
    expect(names).toHaveLength(11);
    // model-11 and model-12 plus the 3 names past thirty.
    expect(names[10]).toMatch(/^5 more models/);
  });

  it("T-OC17: a row shows the name's range spend, share of the total (one decimal), requests and tokens as grouped integers", () => {
    models();
    const row = rowOf("model-1");
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => c.textContent?.trim());
    // model-1: spend 130 of 1000; requests 100 x 2 days; tokens 5000 x 2 days.
    expect(cells[0]).toBe("model-1");
    expect(cells[1]).toBe("$130.00");
    expect(cells[2]).toBe("13.0%");
    expect(cells[3]).toBe("200");
    expect(cells[4]).toBe("10,000");
  });

  it("T-OC17: the 'n more models' row sums the rest of the list and otherModels", () => {
    models();
    const row = screen.getByRole("row", { name: /more models/ });
    const cells = within(row)
      .getAllByRole("cell")
      .map((c) => c.textContent?.trim());
    // model-11 (30) + model-12 (20) + otherModels (10) = 60; requests 2200 +
    // 2400 + 15; tokens 110_000 + 120_000 + 100.
    expect(cells[1]).toBe("$60.00");
    expect(cells[2]).toBe("6.0%");
    expect(cells[3]).toBe("4,615");
    expect(cells[4]).toBe("230,100");
  });

  it("T-OC17: with ten names or fewer and no otherModels there is no 'more models' row", () => {
    models({ dailyByModel: TWELVE.slice(0, 10), otherModels: undefined });
    expect(screen.queryByRole("row", { name: /more models/ })).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(1 + 10);
  });

  it("T-OC17: the colour mark is aria-hidden, in the series token, only on the eight names the chart draws", () => {
    models();
    const mark = (name: string) =>
      rowOf(name).querySelector(
        '[aria-hidden="true"][style*="--color-llm-model-"]',
      );
    for (let n = 1; n <= 8; n += 1) {
      const el = mark(`model-${n}`);
      expect(el, `model-${n}`).not.toBeNull();
      expect(el?.getAttribute("style")).toContain(`--color-llm-model-${n})`);
    }
    expect(mark("model-9")).toBeNull();
    expect(mark("model-10")).toBeNull();
    expect(
      screen
        .getByRole("row", { name: /more models/ })
        .querySelector('[style*="--color-llm-model-"]'),
    ).toBeNull();
  });

  it("T-OC17: Share is '—' when the total spend is 0", () => {
    models({ totalSpend: 0 });
    const cells = within(rowOf("model-1"))
      .getAllByRole("cell")
      .map((c) => c.textContent?.trim());
    expect(cells[2]).toBe("—");
  });

  it("T-OC17: an empty name reads '(no model name)'", () => {
    models({
      dailyByModel: [named("", 40), named("model-x", 10)],
      otherModels: undefined,
    });
    expect(screen.getByText("(no model name)")).toBeInTheDocument();
  });

  it("T-OC17: a long name is truncated in the cell with the full name in title", () => {
    const longName = `provider/${"very-long-model-name-".repeat(6)}v1`;
    models({ dailyByModel: [named(longName, 40)], otherModels: undefined });
    const el = screen.getByTitle(longName);
    expect(el).toBeInTheDocument();
    expect(el.className).toMatch(/truncate/);
    expect(el.className).toMatch(/font-mono/);
  });

  // T-OC17 (Design System, Organisation models, ~line 1103): both an empty
  // and an absent breakdown read "Not reported by LiteLLM". The P5S2 EmptyState
  // case for [] is withdrawn: the spec does not amend T-OC17.
  it.each([
    ["empty", []],
    ["absent", undefined],
  ] as const)(
    "T-OC17: with a %s breakdown the panel says 'Not reported by LiteLLM' and draws no table",
    (_name, dailyByModel) => {
      models({ dailyByModel, otherModels: undefined });
      expect(
        screen.getByRole("heading", { name: "Models" }),
      ).toBeInTheDocument();
      expect(screen.getByText("Not reported by LiteLLM")).toBeInTheDocument();
      expect(screen.queryByTestId("empty-state")).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
    },
  );
});

describe("OrgModelsTable -- cards below md (T-OC17)", () => {
  const originalWidth = window.innerWidth;
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 375,
    });
  });
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth,
    });
  });

  it("T-OC17: at 375px the models are a list named 'Models' of cards, not a table, with the same figures and the 'n more models' card", () => {
    models();
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Models" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(11);
    expect(items[0]).toHaveTextContent("model-1");
    expect(items[0]).toHaveTextContent("$130.00");
    expect(items[0]).toHaveTextContent("13.0%");
    expect(items[0]).toHaveTextContent("200");
    expect(items[0]).toHaveTextContent("10,000");
    expect(items[0]?.querySelector('[style*="--color-llm-model-1)"]')).not.toBe(
      null,
    );
    expect(items[8]?.querySelector('[style*="--color-llm-model-"]')).toBeNull();
    expect(items[10]).toHaveTextContent(/5 more models/);
    expect(items[10]).toHaveTextContent("$60.00");
  });
});
