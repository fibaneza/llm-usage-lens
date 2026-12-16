import { describe, expect, it } from "vitest";

import { fakeClient, loadCaptured } from "../../test/support/captured";
import {
  accountMeta,
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_C,
} from "../../test/support/in-memory-ports";
import { createCostExplorerSource } from "./cost-explorer";

// T-CL21 (implementation plan 20261201, table near line 252): the Cost
// Explorer adapter reads the captured answer, follows the page token, asks
// for usage records only (G7), filters to the Bedrock SERVICE list (G5) and
// asks one query per Bedrock service so a Marketplace row can be classified
// (G6; CL4 review B1, amended 2026-12-13). System Architecture -
// Ground-truth checks Answers; Lambda Collector Flow step 2.
const RANGE = { from: "2026-12-11", to: "2026-12-12" };
const SONNET_SERVICE = "Claude Sonnet 4.6 (Amazon Bedrock Edition)";
const HAIKU_SERVICE = "Claude Haiku 4.5 (Amazon Bedrock Edition)";
const MP_INPUT = "APS2-MP:APS2_InputTokenCount-Units";

type Group = {
  Keys: string[];
  Metrics: Record<string, { Amount: string; Unit: string }>;
};
type Bucket = { TimePeriod: { Start: string; End: string }; Groups: Group[] };
type Page = { ResultsByTime: Bucket[] };

const captured = loadCaptured<Page>(
  "20261213",
  "ce-cost-by-account-usage-type.json",
);
const dimensions = loadCaptured<{ DimensionValues: { Value: string }[] }>(
  "20261213",
  "ce-dimension-service.json",
);

// The capture grouped by account and usage type only; the fake adds the
// SERVICE key the adapter asks for, by the usage type's family (G6).
const serviceOf = (usageType: string) =>
  usageType.startsWith("APS2-MP:")
    ? SONNET_SERVICE
    : /NovaMicro|Guardrail/.test(usageType)
      ? "Amazon Bedrock"
      : "AWS Lambda";

type Filter = {
  And?: { Dimensions?: { Key: string; Values: string[] } }[];
};
const filterValues = (filter: Filter | undefined, key: string) =>
  filter?.And?.find((f) => f.Dimensions?.Key === key)?.Dimensions?.Values;

function fakeCostExplorer() {
  const buckets = captured.flatMap((p) => p.ResultsByTime);
  const client = fakeClient((name, input) => {
    if (name === "GetDimensionValuesCommand") {
      const values = dimensions[0]?.DimensionValues ?? [];
      const half = Math.ceil(values.length / 2);
      return input.NextPageToken
        ? { DimensionValues: values.slice(half) }
        : { DimensionValues: values.slice(0, half), NextPageToken: "dim-2" };
    }
    if (name !== "GetCostAndUsageCommand")
      throw new Error(`unexpected ${name}`);
    const groupBy = (input.GroupBy as { Key: string }[]).map((g) => g.Key);
    const services = filterValues(input.Filter as Filter, "SERVICE") ?? [];
    const index = input.NextPageToken ? 1 : 0;
    const bucket = buckets[index];
    if (!bucket) return { ResultsByTime: [] };
    const groups = bucket.Groups.flatMap((g) => {
      const [account = "", usageType = ""] = g.Keys;
      const service = serviceOf(usageType);
      if (!services.includes(service)) return [];
      const byKey: Record<string, string> = {
        LINKED_ACCOUNT: account,
        USAGE_TYPE: usageType,
        SERVICE: service,
      };
      return [{ ...g, Keys: groupBy.map((k) => byKey[k] ?? "") }];
    });
    return {
      ResultsByTime: [{ ...bucket, Groups: groups }],
      ...(index === 0 && buckets.length > 1 ? { NextPageToken: "ce-2" } : {}),
    };
  });
  return client;
}

const rawAmount = (usageType: string, start: string) => {
  const group = captured
    .flatMap((p) => p.ResultsByTime)
    .find((b) => b.TimePeriod.Start === start)
    ?.Groups.find((g) => g.Keys[1] === usageType);
  if (!group) throw new Error(`fixture lacks ${usageType} on ${start}`);
  return {
    amount: Number(group.Metrics["UnblendedCost"]?.Amount),
    quantity: Number(group.Metrics["UsageQuantity"]?.Amount),
    unit: group.Metrics["UsageQuantity"]?.Unit,
  };
};

describe("T-CL21 Cost Explorer adapter - request (G5, G6, G7)", () => {
  it("G7: asks for usage records only (RECORD_TYPE = Usage), daily, unblended cost and quantity", async () => {
    const client = fakeCostExplorer();
    await createCostExplorerSource({ client }).costs(
      [accountMeta(ACCOUNT_A, "a")],
      RANGE,
    );
    const call = client.calls.find((c) => c.name === "GetCostAndUsageCommand");
    expect(call?.input).toMatchObject({
      Granularity: "DAILY",
      TimePeriod: { Start: "2026-12-11", End: "2026-12-13" },
    });
    expect(call?.input["Metrics"]).toEqual(
      expect.arrayContaining(["UnblendedCost", "UsageQuantity"]),
    );
    expect(
      filterValues(call?.input["Filter"] as Filter, "RECORD_TYPE"),
    ).toEqual(["Usage"]);
  });

  // B1 (amended 2026-12-13, CL4): GetCostAndUsage allows at most two GroupBy
  // definitions, so SERVICE moves from the grouping into one query per service.
  it("G5/B1: one request series per Bedrock service read by GetDimensionValues (all pages), each filtered to that single service", async () => {
    const client = fakeCostExplorer();
    await createCostExplorerSource({ client }).costs(
      [accountMeta(ACCOUNT_A, "a")],
      RANGE,
    );
    const dim = client.calls.filter(
      (c) => c.name === "GetDimensionValuesCommand",
    );
    expect(dim).toHaveLength(2);
    expect(dim[0]?.input).toMatchObject({ Dimension: "SERVICE" });
    expect(dim[1]?.input).toMatchObject({ NextPageToken: "dim-2" });
    const firstPages = client.calls.filter(
      (c) => c.name === "GetCostAndUsageCommand" && !c.input["NextPageToken"],
    );
    const perRequest = firstPages.map((c) =>
      filterValues(c.input["Filter"] as Filter, "SERVICE"),
    );
    for (const values of perRequest) expect(values).toHaveLength(1);
    expect(perRequest.flat().sort()).toEqual(
      ["Amazon Bedrock", HAIKU_SERVICE, SONNET_SERVICE].sort(),
    );
  });

  it("B1: every GetCostAndUsage request has at most 2 GroupBy entries (AWS limit), LINKED_ACCOUNT and USAGE_TYPE, and RECORD_TYPE = Usage (G7)", async () => {
    const client = fakeCostExplorer();
    await createCostExplorerSource({ client }).costs(
      [accountMeta(ACCOUNT_A, "a")],
      RANGE,
    );
    const requests = client.calls.filter(
      (c) => c.name === "GetCostAndUsageCommand",
    );
    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const call of requests) {
      const keys = (call.input["GroupBy"] as { Key: string }[]).map(
        (g) => g.Key,
      );
      expect(keys.length).toBeLessThanOrEqual(2);
      expect([...keys].sort()).toEqual(["LINKED_ACCOUNT", "USAGE_TYPE"]);
      expect(
        filterValues(call.input["Filter"] as Filter, "RECORD_TYPE"),
      ).toEqual(["Usage"]);
      expect(
        filterValues(call.input["Filter"] as Filter, "SERVICE"),
      ).toHaveLength(1);
    }
  });

  it("B1/G6: CostLine.service is the service the request was filtered to, not read from the group keys", async () => {
    const client = fakeClient((name, input) => {
      if (name === "GetDimensionValuesCommand") {
        return {
          DimensionValues: [
            { Value: "Amazon Bedrock" },
            { Value: SONNET_SERVICE },
            { Value: "AWS Lambda" },
          ],
        };
      }
      const service = filterValues(input["Filter"] as Filter, "SERVICE")?.[0];
      return {
        ResultsByTime: [
          {
            TimePeriod: { Start: "2026-12-11", End: "2026-12-12" },
            Groups: [
              {
                Keys: [ACCOUNT_A, `APS2-for-${service}`],
                Metrics: {
                  UnblendedCost: { Amount: "1.5", Unit: "USD" },
                  UsageQuantity: { Amount: "10", Unit: "N/A" },
                },
              },
            ],
          },
        ],
      };
    });
    const lines = await createCostExplorerSource({ client }).costs(
      [accountMeta(ACCOUNT_A, "a")],
      RANGE,
    );
    expect(lines.map((l) => [l.service, l.usageType]).sort()).toEqual(
      [
        ["Amazon Bedrock", "APS2-for-Amazon Bedrock"],
        [SONNET_SERVICE, `APS2-for-${SONNET_SERVICE}`],
      ].sort(),
    );
  });

  // N1 (2026-12-13, CL4): the Keys tuple is [account, usage type] exactly.
  it.each([
    ["one key", [ACCOUNT_A]],
    ["three keys", [ACCOUNT_A, "APS2-NovaMicro-input-tokens", "extra"]],
  ])("N1: a group with %s fails parsing", async (_class, keys) => {
    const client = fakeClient((name) =>
      name === "GetDimensionValuesCommand"
        ? { DimensionValues: [{ Value: "Amazon Bedrock" }] }
        : {
            ResultsByTime: [
              {
                TimePeriod: { Start: "2026-12-11", End: "2026-12-12" },
                Groups: [
                  {
                    Keys: keys,
                    Metrics: {
                      UnblendedCost: { Amount: "1", Unit: "USD" },
                      UsageQuantity: { Amount: "1", Unit: "N/A" },
                    },
                  },
                ],
              },
            ],
          },
    );
    await expect(
      createCostExplorerSource({ client }).costs(
        [accountMeta(ACCOUNT_A, "a")],
        RANGE,
      ),
    ).rejects.toThrow();
  });
});

describe("T-CL21 Cost Explorer adapter - result (G6, Lambda Collector Flow step 2)", () => {
  it("follows NextPageToken and returns one CostLine per account, day and usage type, with the service", async () => {
    const client = fakeCostExplorer();
    const lines = await createCostExplorerSource({ client }).costs(
      [accountMeta(ACCOUNT_A, "a")],
      RANGE,
    );
    const pages = client.calls.filter(
      (c) => c.name === "GetCostAndUsageCommand",
    );
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages[1]?.input).toMatchObject({ NextPageToken: "ce-2" });
    // The 20261213 capture holds no Bedrock rows for 2026-12-12 (Cost Explorer
    // lag, System Architecture - Two-Day Refresh Strategy, "Measured"): page 2
    // is read, and contributes no Bedrock line.
    expect(new Set(lines.map((l) => l.date))).toEqual(new Set(["2026-12-11"]));
    expect(lines).toContainEqual({
      accountId: ACCOUNT_A,
      date: "2026-12-11",
      usageType: MP_INPUT,
      service: SONNET_SERVICE,
      ...rawAmount(MP_INPUT, "2026-12-11"),
    });
  });

  it("carries a Bedrock-service row and keeps only Bedrock services (a Lambda row is dropped)", async () => {
    const lines = await createCostExplorerSource({
      client: fakeCostExplorer(),
    }).costs([accountMeta(ACCOUNT_A, "a")], RANGE);
    expect(
      lines.some(
        (l) =>
          l.usageType === "APS2-NovaMicro-input-tokens" &&
          l.service === "Amazon Bedrock",
      ),
    ).toBe(true);
    expect(
      lines.every(
        (l) =>
          l.service === "Amazon Bedrock" ||
          l.service.endsWith(" (Amazon Bedrock Edition)"),
      ),
    ).toBe(true);
  });

  it("amounts and quantities are numbers parsed from the answer's strings (Rule 20.2)", async () => {
    const lines = await createCostExplorerSource({
      client: fakeCostExplorer(),
    }).costs([accountMeta(ACCOUNT_A, "a")], RANGE);
    for (const line of lines) {
      expect(typeof line.amount).toBe("number");
      expect(typeof line.quantity).toBe("number");
      expect(Number.isFinite(line.amount)).toBe(true);
    }
  });

  it("returns only the accounts asked for (Lambda Collector Flow step 1: unregistered accounts are ignored)", async () => {
    const lines = await createCostExplorerSource({
      client: fakeCostExplorer(),
    }).costs([accountMeta(ACCOUNT_B, "b")], RANGE);
    expect(lines).toEqual([]);
  });

  it("an answer with no rows is an empty list, not an error (Lambda Collector Flow step 1)", async () => {
    const client = fakeClient((name) =>
      name === "GetDimensionValuesCommand"
        ? { DimensionValues: [{ Value: "Amazon Bedrock" }] }
        : { ResultsByTime: [] },
    );
    await expect(
      createCostExplorerSource({ client }).costs(
        [accountMeta(ACCOUNT_A, "a")],
        RANGE,
      ),
    ).resolves.toEqual([]);
  });
});

// R2-B1 (CL4 round 2, amended 2026-12-13): the handler asks each source once
// per account, so the adapter fetches once per range and filters to the asked
// accounts. System Architecture - Known Limitations item 6 (Cost Explorer API
// cost: (1 + S) calls per run, independent of the account count); Lambda
// Collector Flow step 2.
describe("Cost Explorer adapter (Known Limitations item 6; Lambda Collector Flow step 2) - one fetch per run for three accounts asked one at a time", () => {
  const SERVICES = ["Amazon Bedrock", SONNET_SERVICE, HAIKU_SERVICE];
  const ids = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
  const line = (account: string, usageType: string) => ({
    Keys: [account, usageType],
    Metrics: {
      UnblendedCost: { Amount: "1", Unit: "USD" },
      UsageQuantity: { Amount: "2", Unit: "N/A" },
    },
  });
  function threeAccountClient() {
    return fakeClient((name, input) => {
      if (name === "GetDimensionValuesCommand")
        return { DimensionValues: SERVICES.map((Value) => ({ Value })) };
      const service = filterValues(input["Filter"] as Filter, "SERVICE")?.[0];
      return {
        ResultsByTime: [
          {
            TimePeriod: { Start: "2026-12-11", End: "2026-12-12" },
            Groups: ids.map((id) => line(id, `type-${service}`)),
          },
        ],
      };
    });
  }

  it("issues exactly one GetDimensionValues and one GetCostAndUsage series per Bedrock service in total, not per account", async () => {
    const client = threeAccountClient();
    const source = createCostExplorerSource({ client });
    for (const id of ids)
      await source.costs([accountMeta(id, id.slice(0, 1))], RANGE);
    const count = (n: string) =>
      client.calls.filter((c) => c.name === n).length;
    expect(count("GetDimensionValuesCommand")).toBe(1);
    expect(count("GetCostAndUsageCommand")).toBe(SERVICES.length);
  });

  it("each call returns only the asked account's lines", async () => {
    const client = threeAccountClient();
    const source = createCostExplorerSource({ client });
    for (const id of ids) {
      const lines = await source.costs([accountMeta(id, "x")], RANGE);
      expect(lines).toHaveLength(SERVICES.length);
      expect(lines.every((l) => l.accountId === id)).toBe(true);
      expect(lines.map((l) => l.service).sort()).toEqual([...SERVICES].sort());
    }
  });
});
