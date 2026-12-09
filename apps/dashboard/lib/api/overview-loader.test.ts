import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

// Source: implementation-phases - Performance and caching, T-PF4-1 (one loader
// under lib/ shared by the route and the page; the page reads through lib/,
// never /api/*); LiteLLM spec - "No server-side fetch of /api/*"; Rule 10.2
// (server-only); Design System - Caching Strategy, "Server prefetch". Reads
// source files, so `--changed` misses it: run it by path.
const ROOT = resolve(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

describe("Overview server prefetch structure (T-PF4-1)", () => {
  it("the loader is server-only and never names /api/", () => {
    const source = read("lib/api/overview-loader.ts");

    expect(source).toMatch(/^import "server-only";/m);
    expect(source).not.toContain("/api/");
    expect(source).not.toMatch(/\bfetch\(/);
  });

  it("the page reads through the loader and never names /api/ or fetches", () => {
    const source = read("app/dashboard/page.tsx");

    expect(source).toContain("@/lib/api/overview-loader");
    // an API route path as a string (quote or backtick), not the import alias
    expect(source).not.toMatch(/["'`]\/api\//);
    expect(source).not.toMatch(/\bfetch\(/);
  });

  it("the page streams the cache through HydrationBoundary with a per-request client", () => {
    const source = read("app/dashboard/page.tsx");

    expect(source).toContain("HydrationBoundary");
    expect(source).toContain("dehydrate");
    expect(source).toMatch(/new QueryClient\(/);
    expect(source).toContain("overviewQueryOptions");
  });

  it("the route is a thin wrapper over the loader", () => {
    const source = read("app/api/overview/route.ts");

    expect(source).toContain("@/lib/api/overview-loader");
    expect(source).not.toContain("aggregateOverview");
    expect(source).not.toContain("loadRangeRollups");
  });
});
