import { describe, expect, it } from "vitest";

import { fakeClient, loadCaptured } from "../../test/support/captured";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
  accountMeta,
} from "../../test/support/in-memory-ports";
import { createCloudWatchSource } from "./cloudwatch";
import { createProfileResolver } from "./profile-resolver";

// T-CL22 (implementation plan 20261201): the CloudWatch adapter reads the
// captured answer into hourly tokens per model and follows pagination.
// System Architecture - Ground-truth G8 (AWS/Bedrock; ModelId is the system
// profile id, or the application-profile id for a call through one), Lambda
// Collector Flow step 4, Three-source merge rules (CloudWatch is the
// authoritative token total), Proposed collector amendments item 1.
const RANGE = { from: "2026-12-11", to: "2026-12-12" };
const METRICS = ["InputTokenCount", "OutputTokenCount", "Invocations"];

type Series = {
  Id: string;
  Label: string;
  Timestamps: string[];
  Values: number[];
  StatusCode: string;
};
type Query = {
  Id: string;
  Label: string;
  MetricStat: {
    Period: number;
    Stat: string;
    Metric: {
      Namespace: string;
      MetricName: string;
      Dimensions: { Name: string; Value: string }[];
    };
  };
};

const seriesByLabel = new Map(
  loadCaptured<{ MetricDataResults: Series[] }>(
    "20261213",
    "cloudwatch-get-metric-data-0.json",
  )
    .flatMap((p) => p.MetricDataResults)
    .map((s) => [s.Label, s] as const),
);
const listMetrics = loadCaptured("20261213", "cloudwatch-list-metrics.json");

type Summary = { inferenceProfileArn: string; inferenceProfileId: string };
const profileFixture = (file: string) =>
  loadCaptured<{ inferenceProfileSummaries: Summary[] }>(
    "20261213",
    file,
  ).flatMap((p) => p.inferenceProfileSummaries);
const system = profileFixture("bedrock-list-inference-profiles.json");
const application = profileFixture(
  "bedrock-list-application-inference-profiles.json",
);

function fakeBedrock() {
  return fakeClient((name, input) => {
    if (name === "ListInferenceProfilesCommand") {
      return {
        inferenceProfileSummaries:
          input.typeEquals === "APPLICATION" ? application : system,
      };
    }
    throw new Error(`unexpected ${name}`);
  });
}

// Answers each query with the captured series carrying the query's own
// Label, 2 queries a page; Timestamps are Dates, as the SDK returns them.
// ListMetrics answers with OwningAccounts parallel to Metrics (monitoring
// account over linked source accounts; B2, System Architecture - Lambda
// Collector Flow step 4). `owner` picks the owning account per metric.
type Listed = { Metrics: { Dimensions: { Name: string; Value: string }[] }[] };
function fakeCloudWatch(
  owner: (modelId: string | undefined) => string = () => ACCOUNT_A,
) {
  return fakeClient((name, input) => {
    if (name === "ListMetricsCommand") {
      if (input.NextToken) return { Metrics: [], OwningAccounts: [] };
      const page = listMetrics[0] as unknown as Listed;
      return {
        ...page,
        OwningAccounts: page.Metrics.map((m) =>
          owner(m.Dimensions.find((d) => d.Name === "ModelId")?.Value),
        ),
      };
    }
    if (name !== "GetMetricDataCommand") throw new Error(`unexpected ${name}`);
    const queries = input.MetricDataQueries as Query[];
    const start = input.NextToken ? Number(input.NextToken) : 0;
    const page = queries.slice(start, start + 2);
    return {
      MetricDataResults: page.map((q) => {
        const s = seriesByLabel.get(q.Label);
        return {
          Id: q.Id,
          Label: q.Label,
          StatusCode: "Complete",
          Timestamps: (s?.Timestamps ?? []).map((t) => new Date(t)),
          Values: s?.Values ?? [],
        };
      }),
      ...(start + 2 < queries.length ? { NextToken: String(start + 2) } : {}),
    };
  });
}

function source(owner?: (modelId: string | undefined) => string) {
  const client = fakeCloudWatch(owner);
  const resolver = createProfileResolver({ client: fakeBedrock() });
  return { client, cw: createCloudWatchSource({ client, resolver }) };
}
const accounts = [accountMeta(ACCOUNT_A, "a")];

describe("T-CL22 CloudWatch adapter - request (G8)", () => {
  it("G8: lists AWS/Bedrock metrics, then asks hourly Sum of the three token metrics per ModelId", async () => {
    const { client, cw } = source();
    await cw.usage(accounts, RANGE);
    const list = client.calls.find((c) => c.name === "ListMetricsCommand");
    expect(list?.input).toMatchObject({ Namespace: "AWS/Bedrock" });
    const data = client.calls.filter((c) => c.name === "GetMetricDataCommand");
    const first = data[0]?.input;
    expect(first?.StartTime).toEqual(new Date("2026-12-11T00:00:00Z"));
    expect(first?.EndTime).toEqual(new Date("2026-12-13T00:00:00Z"));
    const queries = (first?.MetricDataQueries ?? []) as Query[];
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.MetricStat).toMatchObject({ Period: 3600, Stat: "Sum" });
      expect(q.MetricStat.Metric.Namespace).toBe("AWS/Bedrock");
      expect(METRICS).toContain(q.MetricStat.Metric.MetricName);
      expect(q.MetricStat.Metric.Dimensions.map((d) => d.Name)).toEqual([
        "ModelId",
      ]);
      expect(q.Label).toBe(
        `${q.MetricStat.Metric.Dimensions[0]?.Value} ${q.MetricStat.Metric.MetricName}`,
      );
    }
  });

  it("follows NextToken on GetMetricData until the last page", async () => {
    const { client, cw } = source();
    await cw.usage(accounts, RANGE);
    const data = client.calls.filter((c) => c.name === "GetMetricDataCommand");
    expect(data.length).toBeGreaterThan(1);
    expect(data[1]?.input.NextToken).toBe("2");
  });
});

describe("T-CL22 CloudWatch adapter - linked accounts (B2; Lambda Collector Flow step 4)", () => {
  const both = [accountMeta(ACCOUNT_A, "a"), accountMeta(ACCOUNT_B, "b")];
  const NOVA = "amazon.nova-micro-v1:0";
  const split = (id: string | undefined) =>
    id === NOVA ? ACCOUNT_B : ACCOUNT_A;

  it("B2: ListMetrics asks for linked accounts' metrics (IncludeLinkedAccounts: true)", async () => {
    const { client, cw } = source();
    await cw.usage(accounts, RANGE);
    const lists = client.calls.filter((c) => c.name === "ListMetricsCommand");
    expect(lists.length).toBeGreaterThan(0);
    for (const call of lists)
      expect(call.input).toMatchObject({ IncludeLinkedAccounts: true });
  });

  it("B2: each GetMetricData query carries the AccountId that owns the metric, once per (account, model, metric)", async () => {
    const { client, cw } = source(split);
    await cw.usage(both, RANGE);
    const queries = client.calls
      .filter((c) => c.name === "GetMetricDataCommand")
      .flatMap(
        (c) => c.input.MetricDataQueries as (Query & { AccountId?: string })[],
      );
    const keys = queries.map(
      (q) =>
        `${q.AccountId}|${q.MetricStat.Metric.Dimensions[0]?.Value}|${q.MetricStat.Metric.MetricName}`,
    );
    expect(new Set(keys).size).toBe(new Set(queries.map((q) => q.Id)).size);
    for (const q of queries) {
      const model = q.MetricStat.Metric.Dimensions[0]?.Value;
      expect(q.AccountId).toBe(model === NOVA ? ACCOUNT_B : ACCOUNT_A);
    }
    expect(queries.some((q) => q.AccountId === ACCOUNT_B)).toBe(true);
  });

  it("B2: points are attributed to the owning account (usage and hourly)", async () => {
    const { cw } = source(split);
    const days = await cw.usage(both, RANGE);
    const modelsOf = (id: string) =>
      new Set(
        days
          .filter((d) => d.accountId === id)
          .flatMap((d) => Object.keys(d.models)),
      );
    expect(modelsOf(ACCOUNT_B)).toEqual(new Set(["other"]));
    expect(modelsOf(ACCOUNT_A).has("other")).toBe(true); // application profile over Nova is still owned by A
    expect(modelsOf(ACCOUNT_A).has("claude-sonnet")).toBe(true);
    const rows = await cw.hourly(both, RANGE);
    expect(
      rows
        .filter((r) => r.accountId === ACCOUNT_B)
        .every((r) => r.modelKey === "other"),
    ).toBe(true);
  });

  it("B2: a metric owned by an account that is not registered is not queried (step 1)", async () => {
    const { client, cw } = source(split);
    await cw.usage(accounts, RANGE);
    const queries = client.calls
      .filter((c) => c.name === "GetMetricDataCommand")
      .flatMap(
        (c) => c.input.MetricDataQueries as (Query & { AccountId?: string })[],
      );
    expect(queries.every((q) => q.AccountId === ACCOUNT_A)).toBe(true);
  });

  // W1 (2026-12-13, CL4)
  it("W1: usage() and hourly() share one ListMetrics and one GetMetricData pass per adapter instance", async () => {
    const baseline = source();
    await baseline.cw.usage(accounts, RANGE);
    const count = (c: typeof baseline.client, n: string) =>
      c.calls.filter((x) => x.name === n).length;
    const { client, cw } = source();
    await Promise.all([cw.usage(accounts, RANGE), cw.hourly(accounts, RANGE)]);
    await cw.hourly(accounts, RANGE);
    expect(count(client, "ListMetricsCommand")).toBe(
      count(baseline.client, "ListMetricsCommand"),
    );
    expect(count(client, "GetMetricDataCommand")).toBe(
      count(baseline.client, "GetMetricDataCommand"),
    );
  });
});

describe("T-CL22 CloudWatch adapter - usage by UTC day and canonical model (G8; Rule 20.1)", () => {
  it("sums tokens and invocations per canonical model per day, resolving application-profile ids", async () => {
    const days = await source().cw.usage(accounts, RANGE);
    const day = (date: string) => days.find((d) => d.date === date);
    expect(day("2026-12-11")).toMatchObject({
      accountId: ACCOUNT_A,
      models: {
        // au.anthropic.claude-sonnet-4-6 + sonnet-4-5 + application profile p43h8egegcot
        "claude-sonnet": {
          inputTokens: 240,
          outputTokens: 5212,
          invocations: 21,
        },
        "claude-opus": { inputTokens: 30, outputTokens: 175, invocations: 7 },
        // haiku system profile + application profile 3no6h1libami
        "claude-haiku": {
          inputTokens: 317,
          outputTokens: 1025,
          invocations: 13,
        },
        // Nova direct + application profile 0jwaz92sqrek
        other: { inputTokens: 212, outputTokens: 2825, invocations: 10 },
      },
    });
    expect(day("2026-12-12")).toMatchObject({
      models: {
        "claude-sonnet": {
          inputTokens: 217,
          outputTokens: 1167,
          invocations: 6,
        },
        "claude-haiku": { inputTokens: 28, outputTokens: 84, invocations: 1 },
        other: { inputTokens: 73, outputTokens: 345, invocations: 3 },
      },
    });
    expect(day("2026-12-12")?.models["claude-opus"]).toBeUndefined();
  });

  it("returns no day outside the range and leaves attribution to CloudTrail (byUser, byService empty)", async () => {
    const days = await source().cw.usage(accounts, RANGE);
    expect(days.map((d) => d.date).sort()).toEqual([
      "2026-12-11",
      "2026-12-12",
    ]);
    for (const model of days.flatMap((d) => Object.values(d.models))) {
      expect(model.byUser).toEqual({});
      expect(model.byService).toEqual({});
    }
  });

  it("a day with no datapoints for a model leaves that model out", async () => {
    const days = await source().cw.usage(accounts, {
      from: "2026-12-12",
      to: "2026-12-12",
    });
    expect(days).toHaveLength(1);
    expect(days[0]?.models["claude-opus"]).toBeUndefined();
  });
});

describe("T-CL22 CloudWatch adapter - hourly tokens for today's estimate (Today's cost fallback)", () => {
  it("returns one row per account, raw model id and UTC hour, with the application-profile tokens folded into the model", async () => {
    const rows = await source().cw.hourly(accounts, RANGE);
    expect(rows).toContainEqual({
      accountId: ACCOUNT_A,
      modelKey: "claude-sonnet",
      modelId: "anthropic.claude-sonnet-4-6",
      hour: "2026-12-11T05:00:00.000Z",
      inputTokens: 240,
      outputTokens: 5212,
    });
    expect(rows).toContainEqual({
      accountId: ACCOUNT_A,
      modelKey: "claude-sonnet",
      modelId: "anthropic.claude-sonnet-4-6",
      hour: "2026-12-12T21:00:00.000Z",
      inputTokens: 158,
      outputTokens: 1069,
    });
  });

  it("hourly rows add up to the usage totals (one source, two shapes)", async () => {
    const { cw } = source();
    const rows = await cw.hourly(accounts, RANGE);
    const input = rows
      .filter((r) => r.modelKey === "claude-haiku")
      .reduce((n, r) => n + r.inputTokens, 0);
    const days = await cw.usage(accounts, RANGE);
    const usage = days.reduce(
      (n, d) => n + (d.models["claude-haiku"]?.inputTokens ?? 0),
      0,
    );
    expect(input).toBe(usage);
  });

  it("each hour is an ISO UTC instant on the hour (Rule 20.1)", async () => {
    const rows = await source().cw.hourly(accounts, RANGE);
    for (const row of rows)
      expect(row.hour).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/);
  });
});

// R2-B1 (CL4 round 2, amended 2026-12-13): the handler asks each source once
// per account; ListMetrics (ownedModels) is memoised per adapter instance
// whatever the account set. System Architecture - Known Limitations item 6;
// Lambda Collector Flow step 4.
describe("CloudWatch adapter (Known Limitations item 6; Lambda Collector Flow step 4) - three accounts asked one at a time", () => {
  const NOVA = "amazon.nova-micro-v1:0";
  const split = (id: string | undefined) =>
    id === NOVA ? ACCOUNT_B : ACCOUNT_A;
  const ids = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];

  it("issues exactly one ListMetrics in total, for usage() and hourly()", async () => {
    const baseline = source(split);
    await baseline.cw.usage([accountMeta(ACCOUNT_A, "a")], RANGE);
    const perPass = baseline.client.calls.filter(
      (c) => c.name === "ListMetricsCommand",
    ).length;
    const { client, cw } = source(split);
    for (const id of ids) {
      await cw.usage([accountMeta(id, "x")], RANGE);
      await cw.hourly([accountMeta(id, "x")], RANGE);
    }
    expect(
      client.calls.filter((c) => c.name === "ListMetricsCommand"),
    ).toHaveLength(perPass);
  });

  it("attributes points to the right account for each one-at-a-time call", async () => {
    const { cw } = source(split);
    const byId = new Map<string, Set<string>>();
    for (const id of ids) {
      const days = await cw.usage([accountMeta(id, "x")], RANGE);
      expect(days.every((d) => d.accountId === id)).toBe(true);
      byId.set(id, new Set(days.flatMap((d) => Object.keys(d.models))));
    }
    expect(byId.get(ACCOUNT_A)?.has("claude-sonnet")).toBe(true);
    expect(byId.get(ACCOUNT_B)).toEqual(new Set(["other"]));
    expect(byId.get(ACCOUNT_C)?.size).toBe(0);
  });
});
