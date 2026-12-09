"use client";

import {
  CombinedOrganisationResponseSchema,
  type CombinedOrganisationResponse,
} from "@llm-usage-lens/shared";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { z } from "zod";

import type { DateRange } from "@/lib/date-range";
import { fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

export type CombinedRange = Pick<DateRange, "dateFrom" | "dateTo">;

export function combinedPath(path: string, range: CombinedRange): string {
  return `/api/litellm/combined/${path}?dateFrom=${range.dateFrom}&dateTo=${range.dateTo}`;
}

// Errors (including 503 LITELLM_UNAVAILABLE) throw into the section's
// boundary: LiteLLM spec -- Combined usage (L6), States.
export function useCombinedQuery<S extends z.ZodType>(
  path: string,
  schema: S,
  { missingIsNull = false }: { missingIsNull?: boolean } = {},
): z.output<S> | null {
  return useSuspenseQuery({
    queryKey: queryKeys.litellm.combined(path),
    queryFn: async (): Promise<z.output<S> | null> => {
      try {
        return await fetchApi(path, schema);
      } catch (error) {
        if (
          missingIsNull &&
          error instanceof Error &&
          "status" in error &&
          error.status === 404
        ) {
          return null;
        }
        throw error;
      }
    },
  }).data;
}

// One request per page for the source figures and the Services panel: the
// same key as CombinedOrganisationSection.
export function useCombinedOrganisation(
  range: CombinedRange,
): CombinedOrganisationResponse | null {
  return useCombinedQuery(
    combinedPath("organisation", range),
    CombinedOrganisationResponseSchema,
  );
}
