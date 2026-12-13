import {
  GetCostAndUsageCommand,
  GetDimensionValuesCommand,
} from "@aws-sdk/client-cost-explorer";
import { isBedrockCostService } from "@llm-usage-lens/shared";
import { z } from "zod";

import type { CostLine, CostSource, DateRange } from "../ports";
import { paged } from "./client";
import type { SdkClient } from "./client";

// Source: System Architecture - Lambda Collector Flow step 2 and Ground-truth
// checks, Answers G5 (SERVICE filter), G6 (group by SERVICE too) and G7
// (RECORD_TYPE = Usage).
const DAY_MS = 86_400_000;
// GetCostAndUsage allows at most two GroupBy definitions (CL4 review B1,
// amended 2026-12-13): SERVICE is a filter, one query per service.
const GROUP_KEYS = ["LINKED_ACCOUNT", "USAGE_TYPE"] as const;

const DimensionPage = z.object({
  DimensionValues: z.array(z.object({ Value: z.string() })).default([]),
  NextPageToken: z.string().optional(),
});

const Metric = z.object({ Amount: z.string(), Unit: z.string().default("") });
const CostPage = z.object({
  ResultsByTime: z
    .array(
      z.object({
        TimePeriod: z.object({ Start: z.string() }),
        Groups: z
          .array(
            z.object({
              Keys: z.tuple([z.string(), z.string()]),
              Metrics: z.object({
                UnblendedCost: Metric,
                UsageQuantity: Metric,
              }),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  NextPageToken: z.string().optional(),
});

const dayAfter = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

export function createCostExplorerSource({
  client,
}: {
  client: SdkClient;
}): CostSource {
  async function bedrockServices(period: {
    Start: string;
    End: string;
  }): Promise<string[]> {
    const services: string[] = [];
    for await (const page of paged(async (token) => {
      const parsed = DimensionPage.parse(
        await client.send(
          new GetDimensionValuesCommand({
            Dimension: "SERVICE",
            TimePeriod: period,
            ...(token ? { NextPageToken: token } : {}),
          }),
        ),
      );
      return { page: parsed, next: parsed.NextPageToken };
    })) {
      for (const { Value } of page.DimensionValues) {
        if (isBedrockCostService(Value)) services.push(Value);
      }
    }
    return services;
  }

  // One fetch per range per adapter instance (createSources runs per
  // invocation); the handler asks once per account (CL4 R2-B1, amended
  // 2026-12-13; Known Limitations item 6).
  const memo = new Map<string, Promise<CostLine[]>>();

  async function fetchLines(range: DateRange): Promise<CostLine[]> {
    {
      const period = { Start: range.from, End: dayAfter(range.to) };
      const services = await bedrockServices(period);
      if (services.length === 0) return [];
      const lines: CostLine[] = [];
      for (const service of services) {
        for await (const page of paged(async (token) => {
          const parsed = CostPage.parse(
            await client.send(
              new GetCostAndUsageCommand({
                TimePeriod: period,
                Granularity: "DAILY",
                Metrics: ["UnblendedCost", "UsageQuantity"],
                GroupBy: GROUP_KEYS.map((Key) => ({ Type: "DIMENSION", Key })),
                Filter: {
                  And: [
                    {
                      Dimensions: { Key: "RECORD_TYPE", Values: ["Usage"] },
                    },
                    { Dimensions: { Key: "SERVICE", Values: [service] } },
                  ],
                },
                ...(token ? { NextPageToken: token } : {}),
              }),
            ),
          );
          return { page: parsed, next: parsed.NextPageToken };
        })) {
          for (const bucket of page.ResultsByTime) {
            for (const group of bucket.Groups) {
              const [accountId, usageType] = group.Keys;
              lines.push({
                accountId,
                date: bucket.TimePeriod.Start,
                usageType,
                service,
                unit: group.Metrics.UsageQuantity.Unit,
                amount: Number(group.Metrics.UnblendedCost.Amount),
                quantity: Number(group.Metrics.UsageQuantity.Amount),
              });
            }
          }
        }
      }
      return lines;
    }
  }

  return {
    async costs(accounts, range: DateRange): Promise<CostLine[]> {
      const key = `${range.from}\u0000${range.to}`;
      let hit = memo.get(key);
      if (!hit) {
        hit = fetchLines(range);
        memo.set(key, hit);
        hit.catch(() => memo.delete(key));
      }
      const registered = new Set(accounts.map((a) => a.accountId));
      return (await hit).filter((line) => registered.has(line.accountId));
    },
  };
}
