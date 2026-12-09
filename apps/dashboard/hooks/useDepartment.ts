"use client";

import { useQuery } from "@tanstack/react-query";

import { departmentQueryOptions } from "@/lib/query/options";

export function useDepartment(id: string, params: Record<string, string>) {
  return useQuery(departmentQueryOptions(id, params));
}
