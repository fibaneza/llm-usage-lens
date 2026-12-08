"use client";

import { CircleDollarSign, Wallet } from "lucide-react";

import { formatUsd } from "@/components/charts/chart-data";
import { EmptyState } from "@/components/display/EmptyState";
import { MetricCard } from "@/components/display/MetricCard";
import { Skeleton } from "@/components/ui/skeleton";

import { DailySpend } from "./DailySpend";
import { KeysTable } from "./KeysTable";
import { Unavailable } from "./LiteLLMSection";
import { MyKeyRequests } from "./key-requests/MyKeyRequests";
import { useIsClient } from "./use-is-client";
import { useMeSuspenseQuery } from "./use-me-query";

// Self-gating: no relative /api/ fetch during SSR or hydration (LiteLLM spec,
// "No server-side fetch of /api/*").
export function MyUsageSection() {
  return useIsClient() ? (
    <MyUsageContent />
  ) : (
    <Skeleton className="h-40 w-full" />
  );
}

function MyUsageContent() {
  const result = useMeSuspenseQuery();
  if (result.status === "unavailable") return <Unavailable />;
  const me = result.data;
  if (!me.linked) {
    return (
      <EmptyState
        title="Your account is not linked to LiteLLM"
        description="Ask your administrator to link your LiteLLM user."
      />
    );
  }
  const ops = new Set(me.enabledOperations);
  const linkedTeams = me.teams.filter((t) => t.linked);
  const canGenerate = ops.has("generateMemberKey");
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <MetricCard
          title="Spend"
          value={formatUsd(me.spend)}
          icon={CircleDollarSign}
        />
        <MetricCard
          title="Budget"
          value={me.maxBudget === null ? "No limit" : formatUsd(me.maxBudget)}
          icon={Wallet}
        />
      </div>
      <DailySpend daily={me.daily} />
      {me.keys.length > 0 ? (
        <KeysTable keys={me.keys} caption="Your keys" />
      ) : null}
      <MyKeyRequests
        teams={linkedTeams}
        canRequest={
          ops.has("requestKey") && canGenerate && linkedTeams.length > 0
        }
        canReveal={ops.has("revealKeyRequest") && canGenerate}
      />
    </div>
  );
}
