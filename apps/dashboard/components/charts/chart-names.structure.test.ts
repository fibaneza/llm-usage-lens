import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Design System spec - Accessibility audit (unit P5A), T-P5A3: every chart has
// an accessible name (WCAG 1.1.1). A component-level scan: each chart that
// draws a ResponsiveContainer sits in a role="img" element with an aria-label.
// Reads source files, so run it by name (Rule 70.12).
const dir = __dirname;
const charts = readdirSync(dir).filter(
  (file) => /\.tsx$/.test(file) && !/\.test\.tsx$/.test(file),
);

describe("chart accessible names (T-P5A3)", () => {
  const drawing = charts.filter((file) =>
    readFileSync(join(dir, file), "utf8").includes("ResponsiveContainer"),
  );

  it("finds the six chart components", () => {
    expect(drawing.length).toBeGreaterThanOrEqual(6);
  });

  it.each(drawing)("%s is a role=img with an aria-label", (file) => {
    const source = readFileSync(join(dir, file), "utf8");
    expect(source).toMatch(/role="img"/);
    expect(source).toMatch(/aria-label=/);
  });
});
