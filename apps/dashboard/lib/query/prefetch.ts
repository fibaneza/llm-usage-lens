import { resolveUrlRange } from "@/lib/date-range";
import type { DateRangePreset } from "@/lib/date-range";
import {
  departmentsQueryOptions,
  overviewQueryOptions,
  rankingQueryOptions,
  servicesQueryOptions,
  teamsQueryOptions,
  usersQueryOptions,
} from "@/lib/query/options";

// Source: Design System — Caching Strategy, "Prefetch on intent" (PERF-2): a
// sidebar link prefetches the one query its page needs first, with the same
// options object the page's hook uses, so the prefetch fills the entry the page
// reads. Pages with no rollup read (Settings, Audit, the management pages, My
// usage) have none: returns null.
export type PrimaryQuery = {
  queryKey: readonly unknown[];
  queryFn: () => Promise<unknown>;
  staleTime: number;
};

const RANKING_LIMIT = "100";
const RANKING_DEFAULT_TAB = "departments";

export function primaryQueryFor(
  href: string,
  searchParams?: { get(name: string): string | null },
  defaultPreset?: Exclude<DateRangePreset, "custom">,
): PrimaryQuery | null {
  const { dateFrom, dateTo } = resolveUrlRange(
    searchParams?.get("dateFrom"),
    searchParams?.get("dateTo"),
    undefined,
    defaultPreset,
  );
  const params = { dateFrom, dateTo };
  switch (href) {
    case "/dashboard":
      return overviewQueryOptions(params);
    case "/dashboard/ranking":
      return rankingQueryOptions({
        ...params,
        tab: RANKING_DEFAULT_TAB,
        limit: RANKING_LIMIT,
      });
    case "/dashboard/departments":
      return departmentsQueryOptions(params);
    case "/dashboard/teams":
      return teamsQueryOptions(params);
    case "/dashboard/services":
      return servicesQueryOptions(params);
    case "/dashboard/users":
      return usersQueryOptions(params);
    default:
      return null;
  }
}
