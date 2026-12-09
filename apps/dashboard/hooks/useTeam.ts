"use client";

import { useQuery } from "@tanstack/react-query";

import { teamQueryOptions } from "@/lib/query/options";

export function useTeam(id: string, params: Record<string, string>) {
  return useQuery(teamQueryOptions(id, params));
}
