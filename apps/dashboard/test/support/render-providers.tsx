import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import {
  withNuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing";
import type { ReactElement, ReactNode } from "react";

// Test-only: the providers every dashboard client component needs (TanStack
// Query as in app/layout.tsx, nuqs for the URL date range). A fresh client per
// render keeps caches from leaking across cases (Rule 60.24); retries are off
// so a failing request surfaces immediately instead of after backoff.
export function renderWithProviders(
  ui: ReactElement,
  {
    searchParams = {},
    onUrlUpdate,
  }: {
    searchParams?: Record<string, string>;
    // Spy on URL writes (nuqs) to assert what a control persisted.
    onUrlUpdate?: OnUrlUpdateFunction;
  } = {},
): ReturnType<typeof render> & { client: QueryClient } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const Nuqs = withNuqsTestingAdapter({
    searchParams,
    hasMemory: true,
    onUrlUpdate,
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <Nuqs>{children}</Nuqs>
      </QueryClientProvider>
    );
  }
  return Object.assign(render(ui, { wrapper: Wrapper }), { client });
}

// Test-only: a bare TanStack Query provider for components that read the client
// (the sidebar's prefetch on intent, PERF-2 / T-PF2-5) but need no nuqs adapter.
// A fresh client per render keeps caches from leaking across cases (Rule 60.24).
export function renderWithQueryClient(
  ui: ReactElement,
  client: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
): RenderResult {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}
