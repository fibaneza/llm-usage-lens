"use client";

import { useInvalidateOnNewSync } from "@/hooks/useInvalidateOnNewSync";

// Mounted in the header only for callers who see the sync status, so no
// sync-status request is added for anyone else (Design System — Caching
// Strategy, PERF-2).
export function SyncInvalidator() {
  useInvalidateOnNewSync();
  return null;
}
