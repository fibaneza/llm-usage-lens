"use client";

import { MODEL_META } from "@llm-usage-lens/shared";
import { Activity, Building2, Coins, DollarSign, Sparkles } from "lucide-react";

import { formatUsd } from "@/components/charts/chart-data";
import { DeltaBadge } from "@/components/display/DeltaBadge";
import { IncompleteNote } from "@/components/display/IncompleteNote";
import { MetricCard } from "@/components/display/MetricCard";
import { UpdatingRegion } from "@/components/display/UpdatingRegion";
import { KpiSkeleton } from "@/components/display/KpiSkeleton";
import { useOverview } from "@/hooks/useOverview";
import { type DateRange, previousRange } from "@/lib/date-range";
import { sectionData } from "@/lib/query/section-data";

import { RecurringIndicator } from "./RecurringIndicator";

const KPI_GRID =
  "grid gap-4 md:grid-cols-2 lg:grid-cols-3 min-[90rem]:grid-cols-5";
const KPI_COUNT = 5;

const countFormatter = new Intl.NumberFormat("en-US");

type KpiRowProps = {
  range: DateRange;
};

// Overview section 1 (Design System — Overview Page): five KPI cards. The
// Total Cost delta compares against the period immediately before the range via
// a second, non-blocking request — if it fails the KPIs still render, just
// without a delta. The cost split and scope note follow the Data Model spec —
// Dashboard impact (v1).
export function KpiRow({ range }: KpiRowProps) {
  const params = { dateFrom: range.dateFrom, dateTo: range.dateTo };
  const previous = previousRange(range);
  const overviewQuery = useOverview(params);
  const overview = sectionData(overviewQuery);
  const previousOverview = useOverview({
    dateFrom: previous.dateFrom,
    dateTo: previous.dateTo,
  });

  if (overview === undefined) {
    return (
      <div className={KPI_GRID}>
        <KpiSkeleton count={KPI_COUNT} />
      </div>
    );
  }

  const recurring = overview.nonModelByCategory
    .filter((entry) => entry.recurring)
    .map((entry) => entry.category);
  // PM-D2: a sum with an unpriced model is incomplete, so no change vs the
  // previous period is shown (Design System -- Price missing).
  const priceMissingCount = overview.priceMissingCount ?? 0;
  const mostUsed =
    overview.mostUsedModel === null
      ? "—"
      : MODEL_META[overview.mostUsedModel].displayName;

  return (
    <UpdatingRegion
      updating={overviewQuery.isPlaceholderData}
      className={KPI_GRID}
    >
      <MetricCard
        title="Total Cost"
        value={formatUsd(overview.totalCost)}
        icon={DollarSign}
        trend={
          priceMissingCount > 0 ? undefined : (
            <DeltaBadge
              current={overview.totalCost}
              previous={
                previousOverview.isPlaceholderData ||
                overviewQuery.isPlaceholderData
                  ? null
                  : (previousOverview.data?.totalCost ?? null)
              }
            />
          )
        }
        description={
          <>
            <IncompleteNote count={priceMissingCount} />
            <p>{`Model ${formatUsd(overview.modelCost)} · Non-model ${formatUsd(overview.nonModelCost)}`}</p>
            <p>
              <span>Bedrock service charges only</span>
              {recurring.length > 0 ? " · " : null}
              <RecurringIndicator categories={recurring} />
            </p>
          </>
        }
      />
      <MetricCard
        title="Total Tokens"
        value={countFormatter.format(
          overview.inputTokens + overview.outputTokens,
        )}
        icon={Coins}
      />
      <MetricCard
        title="Total Invocations"
        value={countFormatter.format(overview.invocations)}
        icon={Activity}
      />
      <MetricCard title="Most Used Model" value={mostUsed} icon={Sparkles} />
      <MetricCard
        title="Active Accounts"
        value={countFormatter.format(overview.activeAccounts)}
        icon={Building2}
      />
    </UpdatingRegion>
  );
}
