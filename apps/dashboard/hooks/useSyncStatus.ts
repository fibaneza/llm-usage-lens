"use client";

import { useQuery } from "@tanstack/react-query";

import { syncStatusQueryOptions } from "@/lib/query/options";

// Design System — Caching Strategy: SyncStatus is cached for 5 minutes, so the
// shared header/overview query refreshes on that cadence (also when overdue).
export function useSyncStatus() {
  return useQuery(syncStatusQueryOptions());
}
