import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { auth } from "@/auth";
import { PageHeader } from "@/components/layout/PageHeader";
import { OverviewContent } from "@/components/overview/OverviewContent";
import { Skeleton } from "@/components/ui/skeleton";
import { loadOverview } from "@/lib/api/overview-loader";
import { scopeFor } from "@/lib/api/scoped-rollups";
import { getAppConfig } from "@/lib/config/app-config";
import { resolveDefaultDateRange } from "@/lib/config/resolvers";
import { previousRange, resolveUrlRange } from "@/lib/date-range";
import { landingPathFor } from "@/lib/nav";
import { overviewQueryOptions } from "@/lib/query/options";

// Server Component shell (Rule 60.7); the client boundary sits in
// OverviewContent. It reads the URL date range via nuqs (useSearchParams), so
// it sits under Suspense for static prerender (Rule 60.12).
// /dashboard is the sign-in callback target: a non-global caller is sent to
// their landing page and never sees the Overview (Access Control - Navigation
// and landing by role). The scope is read per request, never cached
// (Rule 60.10).
// PERF-4 (Design System - Caching Strategy, "Server prefetch"): the page fills
// a per-request QueryClient through the shared loader (not over HTTP) for the
// range and its comparison period, the two reads KpiRow makes. A failed read
// is not dehydrated, so the client fetches as before.
export default async function OverviewPage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  if (!session) redirect("/sign-in");
  const scope = await scopeFor(session, []);
  if (!scope.global) redirect(landingPathFor(scope));

  const query = (await props?.searchParams) ?? {};
  const single = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;
  const range = resolveUrlRange(
    single(query.dateFrom),
    single(query.dateTo),
    undefined,
    resolveDefaultDateRange(getAppConfig()).value,
  );
  const queryClient = new QueryClient();
  await Promise.all(
    [range, previousRange(range)].map((r) => {
      const params = { dateFrom: r.dateFrom, dateTo: r.dateTo };
      return queryClient.prefetchQuery({
        queryKey: overviewQueryOptions(params).queryKey,
        queryFn: () => loadOverview({ session, range: params }),
        staleTime: overviewQueryOptions(params).staleTime,
      });
    }),
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader description="Bedrock spend, usage and trends across the organisation for the selected period." />
      <HydrationBoundary state={dehydrate(queryClient)}>
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <OverviewContent />
        </Suspense>
      </HydrationBoundary>
    </div>
  );
}
