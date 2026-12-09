"use client";

import { useQuery } from "@tanstack/react-query";

import { departmentsQueryOptions } from "@/lib/query/options";

export function useDepartments(params: Record<string, string>) {
  return useQuery(departmentsQueryOptions(params));
}
