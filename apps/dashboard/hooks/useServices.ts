"use client";

import { useQuery } from "@tanstack/react-query";

import { servicesQueryOptions } from "@/lib/query/options";

export function useServices(params: Record<string, string>) {
  return useQuery(servicesQueryOptions(params));
}
