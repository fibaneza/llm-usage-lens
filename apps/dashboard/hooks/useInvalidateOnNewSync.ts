"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useSyncStatus } from "@/hooks/useSyncStatus";
import { queryKeys } from "@/lib/query/keys";

// Design System — Caching Strategy (PERF-2): rollups change only on a sync, so
// a rollup query stays fresh for 10 minutes and is invalidated here when the
// sync-status read reports a new run. The first value seen and a never-synced
// answer invalidate nothing; access and LiteLLM keys are never touched
// (Rule 60.10).
export function useInvalidateOnNewSync(): void {
  const queryClient = useQueryClient();
  const { data } = useSyncStatus();
  const seen = useRef<string | null | undefined>(undefined);

  const lastRunAt = data === undefined ? undefined : syncedRunAt(data);

  useEffect(() => {
    if (lastRunAt === undefined) return;
    const previous = seen.current;
    seen.current = lastRunAt;
    if (previous === undefined || previous === lastRunAt) return;
    if (lastRunAt !== null) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.rollups.all });
    }
  }, [lastRunAt, queryClient]);
}

function syncedRunAt(
  data: NonNullable<ReturnType<typeof useSyncStatus>["data"]>,
): string | null {
  return data.state === "synced" ? data.status.lastRunAt : null;
}
