import { screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  renderChart,
  seriesFills,
  srOnlyMatches,
  stubSizedResizeObserver,
  teardownChartTest,
} from "@/test/support/chart-test-utils";

import { ModelBreakdownChart } from "./ModelBreakdownChart";

// Phase 4.1: donut of the model distribution; non-model cost is its own
// segment using `--color-cost-non-model`, never merged into `other`
// (Data Model spec -- Dashboard impact (v1); Rule 40.2, 40.3, 60.11).

type Slices = ComponentProps<typeof ModelBreakdownChart>["slices"];

const slices: Slices = [
  {
    key: "claude-opus",
    label: "Claude Opus",
    cost: 12.34,
    colorVar: "--color-model-opus",
  },
  {
    key: "other",
    label: "Other models",
    cost: 3.01,
    colorVar: "--color-model-other",
  },
  {
    key: "nonModel",
    label: "Non-model charges",
    cost: 7.89,
    colorVar: "--color-cost-non-model",
  },
];

beforeEach(() => {
  vi.useFakeTimers();
  stubSizedResizeObserver();
});

afterEach(() => {
  teardownChartTest();
});

describe("ModelBreakdownChart", () => {
  it("renders inside a Recharts ResponsiveContainer", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} />,
    );

    expect(
      container.querySelector(".recharts-responsive-container"),
    ).not.toBeNull();
  });

  it("is a named image", async () => {
    await renderChart(<ModelBreakdownChart slices={slices} />);

    expect(
      screen.getByRole("img", { name: /model (distribution|breakdown)/i }),
    ).toBeInTheDocument();
  });

  it("draws one segment per slice, coloured by that slice's CSS variable token", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} />,
    );

    const fills = seriesFills(container, ".recharts-sector");
    expect(fills).toHaveLength(3);
    expect(new Set(fills)).toEqual(
      new Set([
        "var(--color-model-opus)",
        "var(--color-model-other)",
        "var(--color-cost-non-model)",
      ]),
    );
  });

  it("keeps non-model cost as its own segment, separate from other", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} />,
    );

    const fills = seriesFills(container, ".recharts-sector");
    expect(
      fills.filter((f) => f === "var(--color-cost-non-model)"),
    ).toHaveLength(1);
    expect(fills.filter((f) => f === "var(--color-model-other)")).toHaveLength(
      1,
    );
  });

  it("uses no raw hex colour on any segment", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} />,
    );

    for (const fill of seriesFills(container, ".recharts-sector")) {
      expect(fill).toMatch(/^var\(--color-[a-z-]+\)$/);
    }
  });

  it("exposes labels and values in a visually hidden copy for screen readers", async () => {
    await renderChart(<ModelBreakdownChart slices={slices} />);

    expect(srOnlyMatches("Claude Opus").length).toBeGreaterThan(0);
    expect(srOnlyMatches("Other models").length).toBeGreaterThan(0);
    expect(srOnlyMatches("Non-model charges").length).toBeGreaterThan(0);
    expect(srOnlyMatches(/12\.34/).length).toBeGreaterThan(0);
    expect(srOnlyMatches(/3\.01/).length).toBeGreaterThan(0);
    expect(srOnlyMatches(/7\.89/).length).toBeGreaterThan(0);
  });

  it("keeps the screen-reader data outside the image role so it stays reachable", async () => {
    await renderChart(<ModelBreakdownChart slices={slices} />);

    const image = screen.getByRole("img", {
      name: /model (distribution|breakdown)/i,
    });
    for (const el of srOnlyMatches(/12\.34/)) {
      expect(image.contains(el)).toBe(false);
    }
  });

  it("shows an empty state instead of a blank chart when there are no slices", async () => {
    await renderChart(<ModelBreakdownChart slices={[]} />);

    expect(screen.getByText(/no data yet/i)).toBeInTheDocument();
  });

  // Design System -- Chart Colors (2026-11-16): custom swatch + foreground-text
  // legend replaces the Recharts legend (series-coloured text failed 4.5:1).
  it("shows the custom ChartLegend, not the Recharts legend", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} />,
    );

    const legend = screen.getByRole("list", { name: "Chart legend" });
    expect(legend).toHaveTextContent("Claude Opus");
    expect(container.querySelector(".recharts-legend-wrapper")).toBeNull();
  });
});

// Design System -- Price missing (unit PM1), PM-D1 and PM-D3 / T-PM5: a model
// without a price is no longer dropped silently -- it is listed as "Price
// missing" with no segment, and the chart's note appears.
describe("ModelBreakdownChart -- price missing (PM-D1, PM-D3, T-PM5)", () => {
  const haiku = {
    key: "claude-haiku",
    label: "Claude Haiku",
    colorVar: "--color-model-haiku",
  };

  it("lists the flagged model as 'Price missing' in the data table, draws no segment for it and shows the note", async () => {
    const { container } = await renderChart(
      <ModelBreakdownChart slices={slices} priceMissingModels={[haiku]} />,
    );

    const row = screen.getByRole("row", { name: /Claude Haiku/ });
    expect(row).toHaveTextContent("Price missing");
    expect(row).not.toHaveTextContent("$0.00");
    expect(seriesFills(container, ".recharts-sector")).toHaveLength(3);
    expect(
      screen.getByText(
        "A model with no price today has no point in this chart.",
      ),
    ).toBeVisible();
  });

  it("shows no note when no model is flagged", async () => {
    await renderChart(<ModelBreakdownChart slices={slices} />);

    expect(screen.queryByText(/has no point in this chart/)).toBeNull();
  });
});

// Coordinator ruling 2026-12-02 (PM1 review, B2): a partly priced model row in
// the data table shows its amount and the incomplete note with the count.
describe("ModelBreakdownChart -- partly priced row (B2, PM-D1, PM-D6)", () => {
  it("shows the amount and 'incomplete' with the count, not 'Price missing'", async () => {
    await renderChart(
      <ModelBreakdownChart
        slices={[
          { ...slices[0], priceMissingCount: 1 } as Slices[number],
          ...slices.slice(1),
        ]}
      />,
    );
    const row = screen.getByRole("row", { name: /Claude Opus/ });
    expect(row).toHaveTextContent("$12.34");
    expect(row).toHaveTextContent("incomplete");
    expect(row).toHaveTextContent("1 model has no price today");
    expect(row).not.toHaveTextContent("Price missing");
    expect(
      screen.getByRole("row", { name: /Other models/ }),
    ).not.toHaveTextContent("incomplete");
  });
});
