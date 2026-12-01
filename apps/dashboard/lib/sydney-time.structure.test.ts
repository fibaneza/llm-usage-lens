import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source: docs/specs/2026-05-15-design-system.md "Time display (unit P5T)"
// T-P5T5; Rule 20.15 (instants go through lib/sydney-time.ts) and Rule 20.1
// (UTC days keep their own day-only formatters).
const DASH = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".next", "__tests__"]);
const FORMATTER = "lib/sydney-time.ts";
const UTC_DAY_HELPERS = [
  "components/charts/DailyCostBarChart.tsx",
  "components/charts/SpendTimelineChart.tsx",
  "components/charts/CostTrendChart.tsx",
  "components/litellm/organisation/format.ts",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name))
      out.push(full);
  }
  return out;
}

const files = ["app", "components", "lib"]
  .map((d) => join(DASH, d))
  .filter((d) => existsSync(d))
  .flatMap((d) => walk(d))
  .map((f) => relative(DASH, f).split(sep).join("/"));

const read = (f: string) => readFileSync(join(DASH, f), "utf8");

describe("T-P5T5 time formatting structure", () => {
  it("scans a non-trivial set of source files", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("no file formats a date outside lib/sydney-time.ts and the UTC-day helpers", () => {
    const banned =
      /toLocaleString\(|toLocaleDateString\(|toLocaleTimeString\(|Intl\.DateTimeFormat/;
    const offenders = files.filter(
      (f) =>
        f !== FORMATTER && !UTC_DAY_HELPERS.includes(f) && banned.test(read(f)),
    );
    expect(offenders).toEqual([]);
  });

  it("the UTC-day helpers format days only, in timeZone UTC", () => {
    const offenders = UTC_DAY_HELPERS.filter((f) => {
      const blocks = [
        ...read(f).matchAll(/Intl\.DateTimeFormat\([^{]*\{([^}]*)\}/g),
      ].map((m) => m[1] ?? "");
      return (
        blocks.length === 0 ||
        blocks.some((b) => !/timeZone:\s*"UTC"/.test(b) || /\bhour/.test(b))
      );
    });
    expect(offenders).toEqual([]);
  });

  it("the old components/litellm/sydney-time.ts is gone", () => {
    expect(existsSync(join(DASH, "components/litellm/sydney-time.ts"))).toBe(
      false,
    );
  });
});
