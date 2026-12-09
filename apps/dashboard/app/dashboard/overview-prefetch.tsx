import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";
import { trace } from "@opentelemetry/api";

import { OverviewContent } from "@/components/overview/OverviewContent";
import { loadOverview } from "@/lib/api/overview-loader";
import type { scopeFor } from "@/lib/api/scoped-rollups";
import { previousRange } from "@/lib/date-range";
import { overviewQueryOptions } from "@/lib/query/options";

type Session = Parameters<typeof scopeFor>[0];

// PERF-4 (Design System - Caching Strategy, "Server prefetch"): fills a
// per-request QueryClient through the shared loader (not over HTTP) for the
// range and its comparison period, the two reads KpiRow makes. It is awaited
// inside the page's SectionBoundary (ErrorBoundary + Suspense), so the shell never waits (Rule 60.12).
// A failed read is recorded on the span and not dehydrated, so the client
// fetches as before (T-PF4-2).
export async function OverviewPrefetch({
  session,
  range,
}: {
  session: Session;
  range: { dateFrom: string; dateTo: string };
}) {
  const queryClient = new QueryClient();
  await Promise.all(
    [range, previousRange(range)].map((r) => {
      const params = { dateFrom: r.dateFrom, dateTo: r.dateTo };
      const options = overviewQueryOptions(params);
      return queryClient.prefetchQuery({
        queryKey: options.queryKey,
        staleTime: options.staleTime,
        queryFn: async () => {
          try {
            return await loadOverview({ session, range: params });
          } catch (error) {
            trace
              .getActiveSpan()
              ?.recordException(
                error instanceof Error
                  ? error
                  : new Error("overview prefetch failed"),
              );
            throw error;
          }
        },
      });
    }),
  );

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <OverviewContent />
    </HydrationBoundary>
  );
}
