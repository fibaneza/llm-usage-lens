"use client";

import { useQuery } from "@tanstack/react-query";

import { rankingQueryOptions } from "@/lib/query/options";

export function useRanking(params: Record<string, string>) {
  return useQuery(rankingQueryOptions(params));
}
