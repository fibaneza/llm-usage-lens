"use client";

import { useQuery } from "@tanstack/react-query";

import { teamsQueryOptions } from "@/lib/query/options";

export function useTeams(params: Record<string, string>) {
  return useQuery(teamsQueryOptions(params));
}
