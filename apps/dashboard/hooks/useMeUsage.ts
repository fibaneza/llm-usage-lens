"use client";

import { useQuery } from "@tanstack/react-query";

import { meUsageQueryOptions } from "@/lib/query/options";

export function useMeUsage(params: { dateFrom: string; dateTo: string }) {
  return useQuery(meUsageQueryOptions(params));
}
