import "server-only";

import { OverviewResponseSchema } from "@llm-usage-lens/shared";
import type { OverviewResponse } from "@llm-usage-lens/shared";

import { aggregateOverview } from "@/lib/aggregate/overview";
import { loadRangeRollups } from "./load-range-rollups";
import { scopeFor, teamRollups } from "./scoped-rollups";

type Session = Parameters<typeof scopeFor>[0];

// One read shared by the Overview route and the Overview page (PERF-4,
// T-PF4-1): the page reads through lib/, not over HTTP. The caller passes the
// session; scope is resolved per request here, never cached (Rule 60.10).
export async function loadOverview({
  session,
  range,
  accountId,
}: {
  session: Session;
  range: { dateFrom: string; dateTo: string };
  accountId?: string;
}): Promise<OverviewResponse> {
  const rollups = await loadRangeRollups(
    range.dateFrom,
    range.dateTo,
    accountId,
  );
  const scope = await scopeFor(session, rollups);
  return OverviewResponseSchema.parse(
    aggregateOverview(teamRollups(scope, rollups)),
  );
}
