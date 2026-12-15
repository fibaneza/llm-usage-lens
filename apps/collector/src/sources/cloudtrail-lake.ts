import {
  GetQueryResultsCommand,
  StartQueryCommand,
} from "@aws-sdk/client-cloudtrail";
import {
  canonicalUsageIdentity,
  normalizeModelId,
} from "@llm-usage-lens/shared";
import { z } from "zod";

import type {
  AccountDayUsage,
  DateRange,
  Logger,
  ModelResolver,
  ModelUsage,
  TokenCounts,
  UsageProvider,
} from "../ports";
import type { SdkClient } from "./client";

// Source: System Architecture - Lambda Collector Flow step 3, Ground-truth
// G1 (event names; a failed call carries errorCode), G2 (tokens in
// additionalEventData), G3 (userIdentity.arn) and the CloudTrail Lake sample
// query (one `eventJson` column per row).
const EVENT_SOURCE = "bedrock.amazonaws.com";
const EVENT_NAMES = [
  "InvokeModel",
  "InvokeModelWithResponseStream",
  "Converse",
  "ConverseStream",
] as const;
const DAY_MS = 86_400_000;
const POLL_MS = 2_000;
// Total wait capped at 120 s so a slow query fails inside the 5-minute Lambda
// timeout (CL4 review W3, amended 2026-12-13).
const DEFAULT_MAX_POLLS = 60;
const UNKNOWN_USER = "_unknown";

const StartResponse = z.object({ QueryId: z.string() });
const ResultsPage = z.object({
  QueryStatus: z.string().optional(),
  QueryResultRows: z
    .array(z.array(z.record(z.string(), z.string())))
    .default([]),
  NextToken: z.string().optional(),
});
const CloudTrailEvent = z.object({
  eventSource: z.string(),
  eventName: z.string(),
  eventTime: z.string(),
  errorCode: z.string().optional(),
  recipientAccountId: z.string().optional(),
  userIdentity: z.object({ arn: z.string().optional() }).optional(),
  requestParameters: z.object({ modelId: z.string().optional() }).nullish(),
  additionalEventData: z
    .object({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
    })
    .nullish(),
});

const dayAfter = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

const add = (
  map: Record<string, TokenCounts>,
  key: string,
  by: TokenCounts,
) => {
  const current = map[key] ?? {
    inputTokens: 0,
    outputTokens: 0,
    invocations: 0,
  };
  current.inputTokens += by.inputTokens;
  current.outputTokens += by.outputTokens;
  current.invocations += by.invocations;
  map[key] = current;
};

export function createCloudTrailLakeSource({
  client,
  eventDataStoreId,
  resolver,
  wait,
  maxPolls = DEFAULT_MAX_POLLS,
  logger,
}: {
  client: SdkClient;
  eventDataStoreId: string;
  resolver: ModelResolver & {
    serviceFor(modelIdOrArn: string): Promise<string>;
  };
  wait: (ms: number) => Promise<void>;
  maxPolls?: number;
  logger?: Logger;
}): UsageProvider {
  async function finishedQuery(queryId: string): Promise<string[]> {
    const events: string[] = [];
    let polls = 0;
    let finished = false;
    while (!finished) {
      const first = ResultsPage.parse(
        await client.send(new GetQueryResultsCommand({ QueryId: queryId })),
      );
      const status = first.QueryStatus ?? "";
      if (["FAILED", "CANCELLED", "TIMED_OUT"].includes(status)) {
        throw new Error(`CloudTrail Lake query ${status.toLowerCase()}`);
      }
      if (status === "FINISHED") {
        finished = true;
        let page = first;
        for (;;) {
          for (const row of page.QueryResultRows) {
            const json = row.find((cell) => cell["eventJson"] !== undefined);
            if (json?.["eventJson"] !== undefined)
              events.push(json["eventJson"]);
          }
          if (page.NextToken === undefined) break;
          page = ResultsPage.parse(
            await client.send(
              new GetQueryResultsCommand({
                QueryId: queryId,
                NextToken: page.NextToken,
              }),
            ),
          );
        }
        break;
      }
      polls += 1;
      if (polls >= maxPolls) {
        throw new Error("CloudTrail Lake query timed out");
      }
      await wait(POLL_MS);
    }
    return events;
  }

  type Row = {
    accountId: string;
    date: string;
    rawModel: string;
    user: string;
    counts: TokenCounts;
  };

  // One organisation-wide query per range per adapter instance (createSources
  // runs per invocation); each call filters by the accounts it asks for, as
  // sources/cost-explorer.ts does (CR-D2, T-CR1-2).
  const memo = new Map<string, Promise<Row[]>>();

  async function fetchRows(range: DateRange): Promise<Row[]> {
    const statement =
      `SELECT eventJson FROM ${eventDataStoreId} ` +
      `WHERE eventSource = '${EVENT_SOURCE}' ` +
      `AND eventName IN (${EVENT_NAMES.map((n) => `'${n}'`).join(", ")}) ` +
      `AND errorCode IS NULL ` +
      `AND eventTime >= '${range.from} 00:00:00' ` +
      `AND eventTime < '${dayAfter(range.to)} 00:00:00'`;
    const { QueryId } = StartResponse.parse(
      await client.send(new StartQueryCommand({ QueryStatement: statement })),
    );
    const rows: Row[] = [];
    let malformed = 0;
    for (const json of await finishedQuery(QueryId)) {
      let raw: unknown;
      try {
        raw = JSON.parse(json);
      } catch {
        malformed += 1;
        continue;
      }
      const parsed = CloudTrailEvent.safeParse(raw);
      if (!parsed.success) {
        malformed += 1;
        continue;
      }
      const event = parsed.data;
      const date = new Date(event.eventTime).toISOString().slice(0, 10);
      if (
        event.eventSource !== EVENT_SOURCE ||
        !(EVENT_NAMES as readonly string[]).includes(event.eventName) ||
        event.errorCode !== undefined ||
        event.recipientAccountId === undefined ||
        date < range.from ||
        date > range.to
      ) {
        continue;
      }
      rows.push({
        accountId: event.recipientAccountId,
        date,
        rawModel: event.requestParameters?.modelId ?? "",
        user: event.userIdentity?.arn
          ? canonicalUsageIdentity(event.userIdentity.arn).key
          : UNKNOWN_USER,
        counts: {
          inputTokens: event.additionalEventData?.inputTokens ?? 0,
          outputTokens: event.additionalEventData?.outputTokens ?? 0,
          invocations: 1,
        },
      });
    }
    if (malformed > 0) {
      logger?.warn("cloudTrailMalformedEvents", { malformed });
    }
    return rows;
  }

  return {
    async usage(accounts, range) {
      const key = `${range.from}\u0000${range.to}`;
      let hit = memo.get(key);
      if (!hit) {
        hit = fetchRows(range);
        memo.set(key, hit);
        hit.catch(() => memo.delete(key));
      }
      const registered = new Set(accounts.map((a) => a.accountId));
      const days = new Map<string, AccountDayUsage>();
      for (const row of await hit) {
        // Resolved here, never in fetchRows: the query is organisation-wide
        // and a row of an account not asked for is never resolved (step 1).
        if (!registered.has(row.accountId)) continue;
        const modelKey = normalizeModelId(await resolver.resolve(row.rawModel));
        const service = await resolver.serviceFor(row.rawModel);
        const dayKey = `${row.accountId}\u0000${row.date}`;
        const day = days.get(dayKey) ?? {
          accountId: row.accountId,
          date: row.date,
          models: {},
        };
        days.set(dayKey, day);
        const model: ModelUsage = day.models[modelKey] ?? {
          inputTokens: 0,
          outputTokens: 0,
          invocations: 0,
          byUser: {},
          byService: {},
        };
        model.inputTokens += row.counts.inputTokens;
        model.outputTokens += row.counts.outputTokens;
        model.invocations += 1;
        add(model.byUser, row.user, row.counts);
        add(model.byService, service, row.counts);
        day.models[modelKey] = model;
      }
      return [...days.values()];
    },
  };
}
