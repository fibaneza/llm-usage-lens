"use client";

import { useQuery } from "@tanstack/react-query";

import { usersQueryOptions } from "@/lib/query/options";

export function useUsers(params: Record<string, string>) {
  return useQuery(usersQueryOptions(params));
}
