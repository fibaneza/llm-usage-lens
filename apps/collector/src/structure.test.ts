import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// System Architecture - Collector code layout; Rule 10.5: collector production
// code never imports the dashboard. The `@/` alias to ../dashboard exists only
// so integration tests can reuse the dashboard's rollup read function.
const collectorDir = join(dirname(fileURLToPath(import.meta.url)), "..");

const DASHBOARD_IMPORT =
  /(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)["'](?:@\/|[^"']*apps\/dashboard|[^"']*\.\.\/dashboard)/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") || path.endsWith(".tsx") ? [path] : [];
  });
}

function isTestFile(path: string): boolean {
  const rel = relative(collectorDir, path).split("\\").join("/");
  return /\.test\.tsx?$/.test(rel) || rel.startsWith("test/");
}

describe("collector structure (System Architecture - Collector code layout; Rule 10.5)", () => {
  it("the detector flags alias, path and relative dashboard imports", () => {
    for (const bad of [
      'import { x } from "@/lib/data/rollups";',
      'import "../dashboard/lib/x";',
      'const m = await import("../../apps/dashboard/lib/x");',
      'const m = require("@/lib/x");',
    ]) {
      expect(DASHBOARD_IMPORT.test(bad)).toBe(true);
    }
    expect(DASHBOARD_IMPORT.test('import { z } from "zod";')).toBe(false);
  });

  it("no non-test file under src/ or scripts/ imports the dashboard", () => {
    const files = ["src", "scripts"]
      .flatMap((d) => sourceFiles(join(collectorDir, d)))
      .filter((f) => !isTestFile(f));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) =>
      DASHBOARD_IMPORT.test(readFileSync(f, "utf8")),
    );
    expect(offenders.map((f) => relative(collectorDir, f))).toEqual([]);
  });
});
