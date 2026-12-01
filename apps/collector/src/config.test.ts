import { COLLECTOR_REGION } from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

// System Architecture - Collector code layout (src/config.ts: "Zod-validated
// configuration; a region other than COLLECTOR_REGION is refused", T-CL19);
// Configuration file (data.retention.dailyRollupDays, default 365, 30-3650);
// Rules 50.2, 50.6, 50.7, 60.19 (fail fast, never echo a value).
const VALID: Record<string, string> = {
  DYNAMODB_TABLE_NAME: "bedrock-usage",
  AWS_REGION: COLLECTOR_REGION,
  COST_EXPLORER_ROLE_ARN: "arn:aws:iam::123456789012:role/CostExplorerReadRole",
  EVENT_DATA_STORE_ID: "eds-1234_abcd",
  USAGE_SOURCE: "cloudwatch",
};

const withEnv = (
  changes: Record<string, string | undefined>,
): Record<string, string | undefined> => ({ ...VALID, ...changes });

describe("loadConfig - a valid environment (T-CL19)", () => {
  it("returns the typed configuration with the retention default of 365 days and no endpoint", () => {
    expect(loadConfig(VALID)).toEqual({
      tableName: "bedrock-usage",
      region: COLLECTOR_REGION,
      costExplorerRoleArn:
        "arn:aws:iam::123456789012:role/CostExplorerReadRole",
      eventDataStoreId: "eds-1234_abcd",
      usageSource: "cloudwatch",
      retentionDays: 365,
    });
  });

  it("takes the optional endpoint, the otel usage source and a retention value", () => {
    expect(
      loadConfig(
        withEnv({
          DYNAMODB_ENDPOINT: "http://localhost:8000",
          USAGE_SOURCE: "otel",
          DAILY_ROLLUP_RETENTION_DAYS: "90",
        }),
      ),
    ).toMatchObject({
      endpoint: "http://localhost:8000",
      usageSource: "otel",
      retentionDays: 90,
    });
  });

  it("defaults USAGE_SOURCE to cloudwatch, the v1 default, when unset", () => {
    expect(loadConfig(withEnv({ USAGE_SOURCE: undefined })).usageSource).toBe(
      "cloudwatch",
    );
  });

  it.each([["30"], ["3650"]])(
    "accepts the retention bound %s days (Configuration file: 30-3650)",
    (days) => {
      expect(
        loadConfig(withEnv({ DAILY_ROLLUP_RETENTION_DAYS: days }))
          .retentionDays,
      ).toBe(Number(days));
    },
  );
});

describe("loadConfig - fail fast on a bad environment (T-CL19, Rules 50.7, 60.19)", () => {
  it.each([
    ["DYNAMODB_TABLE_NAME", undefined],
    ["DYNAMODB_TABLE_NAME", ""],
    ["AWS_REGION", undefined],
    ["COST_EXPLORER_ROLE_ARN", undefined],
    ["EVENT_DATA_STORE_ID", undefined],
  ])(
    "refuses a missing or empty %s (%j), naming the variable",
    (name, value) => {
      expect(() => loadConfig(withEnv({ [name]: value }))).toThrow(name);
    },
  );

  it("refuses a region other than COLLECTOR_REGION, naming the variable and not the value (Rule 50.7)", () => {
    const bad = "us-east-1";
    expect(() => loadConfig(withEnv({ AWS_REGION: bad }))).toThrow(
      /AWS_REGION/,
    );
    try {
      loadConfig(withEnv({ AWS_REGION: bad }));
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(bad);
    }
  });

  it.each([
    ["COST_EXPLORER_ROLE_ARN", "not-an-arn-distinct-91c"],
    ["COST_EXPLORER_ROLE_ARN", "arn:aws:s3:::distinct-bucket-91c"],
    ["USAGE_SOURCE", "prometheus-distinct-91c"],
    ["DAILY_ROLLUP_RETENTION_DAYS", "29"],
    ["DAILY_ROLLUP_RETENTION_DAYS", "3651"],
    ["DAILY_ROLLUP_RETENTION_DAYS", "9.5"],
    ["DAILY_ROLLUP_RETENTION_DAYS", "distinct-91c"],
    ["DYNAMODB_ENDPOINT", "not a url distinct-91c"],
    // The id enters the CloudTrail Lake query text (capture tool: letters,
    // digits, "-" and "_" only), so a quote or a space is refused.
    ["EVENT_DATA_STORE_ID", "eds' OR '1'='1 distinct-91c"],
  ])("refuses %s = %j without echoing the value", (name, value) => {
    let message = "";
    expect(() => {
      try {
        loadConfig(withEnv({ [name]: value }));
      } catch (error) {
        message = (error as Error).message;
        throw error;
      }
    }).toThrow(name);
    expect(message).not.toContain(value);
    expect(message).not.toContain("distinct-91c");
  });
});
