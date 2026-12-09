"use client";

import { MeResponseSchema } from "@llm-usage-lens/shared";
import { useQuery } from "@tanstack/react-query";

import { fetchApi } from "@/lib/query/fetch-api";
import { queryKeys } from "@/lib/query/keys";

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => fetchApi("/api/me", MeResponseSchema),
    staleTime: 60_000,
  });
}
