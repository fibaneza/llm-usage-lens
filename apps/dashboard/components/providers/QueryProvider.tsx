"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";

import { ApiRequestError } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";
import {
  LITELLM_STALE_TIME_MS,
  QUERY_GC_TIME_MS,
  ROLLUP_STALE_TIME_MS,
} from "@/lib/query/options";

const STALE_TIME_MS = 5 * 60 * 1000;
const MAX_RETRIES = 3;

// A 4xx is deterministic (auth, bad input, missing) — retrying cannot fix it.
function shouldRetry(failureCount: number, error: Error): boolean {
  if (error instanceof ApiRequestError && error.status < 500) return false;
  return failureCount < MAX_RETRIES;
}

export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => {
    const created = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: STALE_TIME_MS,
          gcTime: QUERY_GC_TIME_MS,
          retry: shouldRetry,
        },
      },
    });
    // Design System — Caching Strategy: the spec staleTimes also apply to
    // reads keyed by prefix that do not use an options factory (PERF-2).
    created.setQueryDefaults(queryKeys.litellm.all, {
      staleTime: LITELLM_STALE_TIME_MS,
    });
    created.setQueryDefaults(queryKeys.rollups.all, {
      staleTime: ROLLUP_STALE_TIME_MS,
    });
    return created;
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
