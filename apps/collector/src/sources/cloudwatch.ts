import {
  GetMetricDataCommand,
  ListMetricsCommand,
} from "@aws-sdk/client-cloudwatch";
import { normalizeModelId } from "@llm-usage-lens/shared";
import { z } from "zod";

import type { HourlyTokens } from "../core/fallback";
import type {
  AccountDayUsage,
  DateRange,
  HourlySource,
  ModelResolver,
  ModelUsage,
  UsageProvider,
} from "../ports";
import { paged } from "./client";
import type { SdkClient } from "./client";

// Source: System Architecture - Ground-truth G8 (AWS/Bedrock, dimension
// ModelId), Lambda Collector Flow step 4 and Three-source merge rules
// (CloudWatch is the authoritative token total).
const NAMESPACE = "AWS/Bedrock";
const METRICS = ["InputTokenCount", "OutputTokenCount", "Invocations"] as const;
type MetricName = (typeof METRICS)[number];
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_QUERIES = 500;

const ListPage = z.object({
  Metrics: z
    .array(
      z.object({
        Dimensions: z
          .array(z.object({ Name: z.string(), Value: z.string() }))
          .default([]),
      }),
    )
    .default([]),
  OwningAccounts: z.array(z.string()).default([]),
  NextToken: z.string().optional(),
});
const DataPage = z.object({
  MetricDataResults: z
    .array(
      z.object({
        Id: z.string(),
        Timestamps: z.array(z.date()).default([]),
        Values: z.array(z.number()).default([]),
      }),
    )
    .default([]),
  NextToken: z.string().optional(),
});

type Query = {
  id: string;
  accountId: string;
  modelId: string;
  metric: MetricName;
};
type Point = {
  accountId: string;
  modelId: string;
  metric: MetricName;
  hour: number;
  value: number;
};

const startOf = (day: string) => new Date(`${day}T00:00:00Z`);

export function createCloudWatchSource({
  client,
  resolver,
}: {
  client: SdkClient;
  resolver: ModelResolver;
}): UsageProvider & HourlySource {
  // [owning account, ModelId] pairs; the Lambda runs in the monitoring account
  // over linked source accounts (System Architecture - Lambda Collector Flow
  // step 4; CL4 review B2, amended 2026-12-13).
  type Owned = { owner: string; modelId: string };
  let ownedMemo: Promise<Owned[]> | undefined;
  function ownedModels(): Promise<Owned[]> {
    if (!ownedMemo) {
      const fetching = listOwnedModels();
      ownedMemo = fetching;
      fetching.catch(() => {
        ownedMemo = undefined;
      });
    }
    return ownedMemo;
  }

  async function listOwnedModels(): Promise<Owned[]> {
    const seen = new Map<string, { owner: string; modelId: string }>();
    for await (const page of paged(async (token) => {
      const parsed = ListPage.parse(
        await client.send(
          new ListMetricsCommand({
            Namespace: NAMESPACE,
            IncludeLinkedAccounts: true,
            ...(token ? { NextToken: token } : {}),
          }),
        ),
      );
      return { page: parsed, next: parsed.NextToken };
    })) {
      page.Metrics.forEach((metric, index) => {
        const owner = page.OwningAccounts[index];
        const [only] = metric.Dimensions;
        if (
          owner !== undefined &&
          metric.Dimensions.length === 1 &&
          only?.Name === "ModelId"
        ) {
          seen.set(`${owner}\u0000${only.Value}`, {
            owner,
            modelId: only.Value,
          });
        }
      });
    }
    return [...seen.values()];
  }

  async function points(
    accounts: readonly { accountId: string }[],
    range: DateRange,
  ): Promise<Point[]> {
    const registered = new Set(accounts.map((a) => a.accountId));
    const queries: Query[] = [];
    for (const { owner, modelId } of await ownedModels()) {
      if (!registered.has(owner)) continue;
      for (const metric of METRICS) {
        queries.push({
          id: `q${queries.length}`,
          accountId: owner,
          modelId,
          metric,
        });
      }
    }
    const StartTime = startOf(range.from);
    const EndTime = new Date(startOf(range.to).getTime() + DAY_MS);
    const out: Point[] = [];
    for (let at = 0; at < queries.length; at += MAX_QUERIES) {
      const chunk = queries.slice(at, at + MAX_QUERIES);
      const byId = new Map(chunk.map((q) => [q.id, q]));
      for await (const page of paged(async (token) => {
        const parsed = DataPage.parse(
          await client.send(
            new GetMetricDataCommand({
              StartTime,
              EndTime,
              MetricDataQueries: chunk.map((q) => ({
                Id: q.id,
                AccountId: q.accountId,
                Label: `${q.modelId} ${q.metric}`,
                MetricStat: {
                  Period: 3600,
                  Stat: "Sum",
                  Metric: {
                    Namespace: NAMESPACE,
                    MetricName: q.metric,
                    Dimensions: [{ Name: "ModelId", Value: q.modelId }],
                  },
                },
              })),
              ...(token ? { NextToken: token } : {}),
            }),
          ),
        );
        return { page: parsed, next: parsed.NextToken };
      })) {
        for (const result of page.MetricDataResults) {
          const query = byId.get(result.Id);
          if (!query) continue;
          result.Timestamps.forEach((stamp, index) => {
            const value = result.Values[index];
            if (value === undefined) return;
            if (stamp < StartTime || stamp >= EndTime) return;
            out.push({
              accountId: query.accountId,
              modelId: query.modelId,
              metric: query.metric,
              hour: Math.floor(stamp.getTime() / HOUR_MS) * HOUR_MS,
              value,
            });
          });
        }
      }
    }
    return out;
  }

  const memo = new Map<string, ReturnType<typeof resolveOnce>>();

  return {
    async usage(accounts, range) {
      const raw = await resolvedPoints(accounts, range);
      const days = new Map<string, AccountDayUsage>();
      for (const point of raw) {
        const date = new Date(point.hour).toISOString().slice(0, 10);
        const key = `${point.accountId}\u0000${date}`;
        const day = days.get(key) ?? {
          accountId: point.accountId,
          date,
          models: {},
        };
        days.set(key, day);
        const model: ModelUsage = day.models[point.modelKey] ?? {
          inputTokens: 0,
          outputTokens: 0,
          invocations: 0,
          byUser: {},
          byService: {},
        };
        if (point.metric === "InputTokenCount")
          model.inputTokens += point.value;
        else if (point.metric === "OutputTokenCount") {
          model.outputTokens += point.value;
        } else model.invocations += point.value;
        day.models[point.modelKey] = model;
      }
      return [...days.values()];
    },

    async hourly(accounts, range) {
      const rows = new Map<string, HourlyTokens>();
      for (const point of await resolvedPoints(accounts, range)) {
        if (point.metric === "Invocations") continue;
        const hour = new Date(point.hour).toISOString();
        const key = `${point.accountId}\u0000${point.rawModelId}\u0000${hour}`;
        const row = rows.get(key) ?? {
          accountId: point.accountId,
          modelKey: point.modelKey,
          modelId: point.rawModelId,
          hour,
          inputTokens: 0,
          outputTokens: 0,
        };
        rows.set(key, row);
        if (point.metric === "InputTokenCount") row.inputTokens += point.value;
        else row.outputTokens += point.value;
      }
      return [...rows.values()];
    },
  };

  // One ListMetrics + GetMetricData pass per run (CL4 review W1, amended
  // 2026-12-13): usage() and hourly() share it.
  function resolvedPoints(
    accounts: readonly { accountId: string }[],
    range: DateRange,
  ) {
    const key = JSON.stringify([
      accounts.map((a) => a.accountId).sort(),
      range.from,
      range.to,
    ]);
    const hit = memo.get(key) ?? resolveOnce(accounts, range);
    memo.set(key, hit);
    return hit;
  }

  async function resolveOnce(
    accounts: readonly { accountId: string }[],
    range: DateRange,
  ) {
    const raw = await points(accounts, range);
    const resolved = new Map<string, string>();
    for (const modelId of new Set(raw.map((p) => p.modelId))) {
      resolved.set(modelId, await resolver.resolve(modelId));
    }
    return raw.map((point) => {
      const rawModelId = resolved.get(point.modelId) ?? point.modelId;
      return { ...point, rawModelId, modelKey: normalizeModelId(rawModelId) };
    });
  }
}
