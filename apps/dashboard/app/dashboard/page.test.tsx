import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { HydrationBoundary } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import { cloneElement, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadOverview } from "@/lib/api/overview-loader";
import { SectionBoundary } from "@/components/display/SectionBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/PageHeader";
import { overviewQueryOptions } from "@/lib/query/options";

import {
  apiResponse,
  NEVER,
  NEVER_SYNCED,
  overviewFixture,
  stubApi,
} from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { OverviewPrefetch } from "./overview-prefetch";
import OverviewPage from "./page";

// Phase 4R.5 (ruling 2026-11-16): the page now resolves the caller's scope
// before rendering. This file tests rendering only, so the caller is a global
// reader; the redirect matrix per role lives in page.integration.test.ts.
vi.mock("@/auth", () => ({
  auth: vi.fn(async () => ({ user: { oid: "u", roles: ["internal-admin"] } })),
}));
vi.mock("@/lib/api/scoped-rollups", () => ({
  scopeFor: vi.fn(async () => ({ global: true })),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
// T-PF4-1: the page reads through the shared loader, never /api/*.
vi.mock("@/lib/api/overview-loader", () => ({ loadOverview: vi.fn() }));

beforeEach(() => {
  vi.mocked(loadOverview).mockReset();
  vi.mocked(loadOverview).mockResolvedValue(overviewFixture());
});

// Source: Rule 60.7 (pages and layouts stay Server Components; the client
// boundary sits as deep as possible); implementation-phases Phase 4.1.
afterEach(() => {
  vi.unstubAllGlobals();
});

const page = OverviewPage as unknown as (props: {
  searchParams: Promise<Record<string, string>>;
}) => Promise<ReactElement>;

// B1 (PERF-4 round 1, Rule 60.12): the awaited prefetch lives in the async
// Server Component OverviewPrefetch, inside the page's Suspense boundary.
// RTL cannot render an async component, so tests resolve it the way React's
// server renderer would: await it, then substitute its output into the tree.
async function resolveTree(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveTree));
  if (!isValidElement(node)) return node;
  if (node.type === OverviewPrefetch) {
    const props = node.props as Parameters<typeof OverviewPrefetch>[0];
    return resolveTree(await OverviewPrefetch(props));
  }
  const children = (node.props as { children?: ReactNode }).children;
  if (children === undefined) return node;
  return cloneElement(node, undefined, await resolveTree(children));
}

async function resolvedPage(search: Record<string, string> = {}) {
  return (await resolveTree(
    await page({ searchParams: Promise.resolve(search) }),
  )) as ReactElement;
}

function findAll(node: unknown, match: (el: ReactElement) => boolean) {
  const out: ReactElement[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    if (match(n)) out.push(n);
    walk((n.props as { children?: unknown }).children);
  };
  walk(node);
  return out;
}

describe("OverviewPage (/dashboard)", () => {
  it("stays a Server Component shell", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "page.tsx"),
      "utf8",
    );

    expect(source).not.toMatch(/^\s*["']use client["']/m);
  });

  it("renders the overview sections instead of the placeholder", async () => {
    stubApi({
      overview: () => apiResponse({ data: overviewFixture() }),
      syncStatus: () => apiResponse({ data: NEVER_SYNCED }),
    });
    renderWithProviders(await resolvedPage(), {
      searchParams: { dateFrom: "2026-01-11", dateTo: "2026-01-20" },
    });

    await waitFor(() =>
      expect(screen.getAllByText(/\$1,234\.56/).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(/placeholder/i)).not.toBeInTheDocument();
  });

  // Slice B1, B1-12 / Design System - Layout, Page frame: the page starts with
  // a PageHeader one-line description in the shell (present before any data
  // resolves); the h1 stays in the top bar, so the page renders none. B1-10:
  // the 4R.5 "Showing your teams only." paragraph is gone.
  it("starts with a PageHeader description and renders no page-level h1 or scope notice", async () => {
    vi.stubGlobal("fetch", vi.fn(NEVER));
    const view = renderWithProviders(await resolvedPage(), {
      searchParams: { dateFrom: "2026-01-11", dateTo: "2026-01-20" },
    });

    const description = view.container.querySelector("p");
    expect(description?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.queryByText(/showing your teams only/i)).toBeNull();
  });

  // T-PF4-1: the page shell returns at once; OverviewPrefetch, inside the
  // section's Suspense boundary, fills a per-request QueryClient through the
  // loader under overviewQueryOptions(range).queryKey and hands it to the
  // client via HydrationBoundary (Rule 60.12; prefetched inside the Suspense
  // boundary, not streamed).
  describe("server prefetch (PERF-4)", () => {
    const SEARCH = { dateFrom: "2026-01-11", dateTo: "2026-01-20" };
    // The KPI row reads the period just before the range for its delta, so the
    // page prefetches both queries (agent decision, spec: PERF-4 task).
    const PREVIOUS = { dateFrom: "2026-01-01", dateTo: "2026-01-10" };

    function hydrationState(element: unknown) {
      const found: Array<{
        queries: Array<{ queryKey: unknown; state: { data?: unknown } }>;
      }> = [];
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (node === null || typeof node !== "object") return;
        const el = node as { type?: unknown; props?: Record<string, unknown> };
        if (el.type === HydrationBoundary) {
          found.push(el.props?.state as (typeof found)[number]);
        }
        if (el.props) walk(el.props.children);
      };
      walk(element);
      return found[0];
    }

    it("T-PF4-1 / Rule 60.12: with the loader never resolving, the page still resolves with PageHeader and one SectionBoundary (Rule 40.4) whose fallback is the Skeleton, titled, around OverviewPrefetch", async () => {
      vi.mocked(loadOverview).mockReturnValue(new Promise(() => {}));

      // The unresolved tree: OverviewPrefetch is never awaited here, so the
      // page itself must return without waiting on the loader.
      const element = await page({ searchParams: Promise.resolve(SEARCH) });

      expect(findAll(element, (e) => e.type === PageHeader)).toHaveLength(1);
      const boundary = findAll(element, (e) => e.type === SectionBoundary);
      expect(boundary).toHaveLength(1);
      const props = boundary[0]?.props as {
        fallback?: ReactElement;
        title?: string;
      };
      expect(props.fallback?.type).toBe(Skeleton);
      expect(props.title?.trim().length ?? 0).toBeGreaterThan(0);
      expect(
        findAll(boundary[0], (e) => e.type === OverviewPrefetch),
      ).toHaveLength(1);
      expect(findAll(element, (e) => e.type === HydrationBoundary)).toEqual([]);
    });

    it("T-PF4-1: loads the URL range and its previous period through the loader", async () => {
      await resolvedPage(SEARCH);

      const ranges = vi.mocked(loadOverview).mock.calls.map((c) => c[0].range);
      expect(ranges).toContainEqual(SEARCH);
      expect(ranges).toContainEqual(PREVIOUS);
    });

    it("T-PF4-1: wraps the client tree in a HydrationBoundary holding the range's query key", async () => {
      const element = await resolvedPage(SEARCH);

      const state = hydrationState(element);
      if (!state) throw new Error("no HydrationBoundary in the page tree");
      const keys = state.queries.map((q) => q.queryKey);
      expect(keys).toContainEqual(overviewQueryOptions(SEARCH).queryKey);
    });

    it("T-PF4-1: the client makes no /api/overview request on first paint and shows the prefetched data", async () => {
      const stub = stubApi({
        overview: () =>
          apiResponse({ data: overviewFixture({ totalCost: 999 }) }),
        syncStatus: () => apiResponse({ data: NEVER_SYNCED }),
      });
      renderWithProviders(await resolvedPage(SEARCH), {
        searchParams: SEARCH,
      });

      await waitFor(() =>
        expect(screen.getAllByText(/\$1,234\.56/).length).toBeGreaterThan(0),
      );
      expect(stub.overviewRanges()).toEqual([]);
    });

    it("T-PF4-2: a failed prefetch is not dehydrated as data and the client fetches as before", async () => {
      vi.mocked(loadOverview).mockRejectedValue(new Error("dynamodb down"));
      const stub = stubApi({
        overview: () => apiResponse({ data: overviewFixture() }),
        syncStatus: () => apiResponse({ data: NEVER_SYNCED }),
      });

      const element = await resolvedPage(SEARCH);

      const state = hydrationState(element);
      const withData = (state?.queries ?? []).filter(
        (q) => q.state.data !== undefined,
      );
      expect(withData).toEqual([]);

      renderWithProviders(element, { searchParams: SEARCH });
      await waitFor(() =>
        expect(screen.getAllByText(/\$1,234\.56/).length).toBeGreaterThan(0),
      );
      expect(stub.overviewRanges()).toContainEqual(SEARCH);
    });
  });
});
