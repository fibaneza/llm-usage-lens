import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { SectionBoundary } from "@/components/display/SectionBoundary";
import { PageHeader } from "@/components/layout/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { scopeFor } from "@/lib/api/scoped-rollups";
import { getAppConfig } from "@/lib/config/app-config";
import { resolveDefaultDateRange } from "@/lib/config/resolvers";
import { resolveUrlRange } from "@/lib/date-range";
import { landingPathFor, pageMetadata } from "@/lib/nav";

import { OverviewPrefetch } from "./overview-prefetch";

// Server Component shell (Rule 60.7); the client boundary sits in
// OverviewContent. It reads the URL date range via nuqs (useSearchParams), so
// it sits under Suspense for static prerender (Rule 60.12).
// /dashboard is the sign-in callback target: a non-global caller is sent to
// their landing page and never sees the Overview (Access Control - Navigation
// and landing by role). The scope is read per request, never cached
// (Rule 60.10).
// PERF-4 (Design System - Caching Strategy, "Server prefetch"): the shell
// returns at once; the awaited prefetch lives in OverviewPrefetch inside the
// section's SectionBoundary (ErrorBoundary + Suspense; Rule 40.4, 60.12).
export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  if (!session) redirect("/sign-in");
  const scope = await scopeFor(session, []);
  if (!scope.global) redirect(landingPathFor(scope));

  const query = await searchParams;
  const single = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;
  const range = resolveUrlRange(
    single(query.dateFrom),
    single(query.dateTo),
    undefined,
    resolveDefaultDateRange(getAppConfig()).value,
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader description="Bedrock spend, usage and trends across the organisation for the selected period." />
      <SectionBoundary
        title="Overview"
        refreshOnRetry
        fallback={<Skeleton className="h-96 w-full" />}
      >
        <OverviewPrefetch session={session} range={range} />
      </SectionBoundary>
    </div>
  );
}

export const metadata = pageMetadata("/dashboard");
