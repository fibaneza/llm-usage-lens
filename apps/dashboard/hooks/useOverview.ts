"use client";

import { useQuery } from "@tanstack/react-query";

import { overviewQueryOptions } from "@/lib/query/options";

export function useOverview(params: Record<string, string>) {
  return useQuery(overviewQueryOptions(params));
}
