"use client";

import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useQueryStates } from "nuqs";
import { useMemo } from "react";
import type { z } from "zod";

import { resolveUrlRange } from "@/lib/date-range";
import { dateRangeSearchParams } from "@/lib/date-range-search-params";
import {
  type LiteLLMEditionResult,
  type LiteLLMResult,
  litellmQueryOptions,
} from "@/lib/query/options";

// The global date range from the URL (Design System -- Management pages,
// Date Filtering; Rules 20.1, 20.8), as the key suffix and the query string.
export function useUrlRange() {
  const [{ dateFrom, dateTo }] = useQueryStates(dateRangeSearchParams);
  const range = useMemo(
    () => resolveUrlRange(dateFrom, dateTo),
    [dateFrom, dateTo],
  );
  return {
    keyParts: [range.dateFrom, range.dateTo] as const,
    query: `dateFrom=${range.dateFrom}&dateTo=${range.dateTo}`,
  };
}

export type { LiteLLMEditionResult, LiteLLMResult } from "@/lib/query/options";

export function useLiteLLMQuery<S extends z.ZodType>(
  key: readonly string[],
  path: string,
  schema: S,
): LiteLLMResult<z.output<S>> {
  return useSuspenseQuery(litellmQueryOptions(key, path, schema))
    .data as LiteLLMResult<z.output<S>>;
}

// Opt-in: only the audit section maps OPERATION_UNAVAILABLE to a state.
export function useLiteLLMEditionQuery<S extends z.ZodType>(
  key: readonly string[],
  path: string,
  schema: S,
): LiteLLMEditionResult<z.output<S>> {
  return useSuspenseQuery(litellmQueryOptions(key, path, schema, true)).data;
}

// Same cache entry, without suspending: for callers that must render around a
// pending or failed request instead of throwing into a boundary.
export function useLiteLLMQueryState<S extends z.ZodType>(
  key: readonly string[],
  path: string,
  schema: S,
) {
  return useQuery({
    ...litellmQueryOptions(key, path, schema),
    select: (result) => result as LiteLLMResult<z.output<S>>,
  });
}
