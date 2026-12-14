import {
  GetMetricDataCommand,
  ListMetricsCommand,
} from "@aws-sdk/client-cloudwatch";
import type { AccountMeta } from "@llm-usage-lens/shared";
import { describe, expect, it, vi } from "vitest";

import type { AccountRegistry, Logger, RollupSink } from "../src/ports";
import type { SdkClient } from "../src/sources/client";
import {
  parseSandboxOptions,
  runSandbox,
  singleAccountCloudWatch,
} from "./run-sandbox";
import type { RunSandboxDeps, SandboxClients } from "./run-sandbox";

// System Architecture - Collector code layout (scripts/run-sandbox.ts: the
// real source adapters read one AWS account through the caller's SSO profile
// and write to DynamoDB Local only; never deployed). Rule 50.1: no static
// keys, the default credential chain through AWS_PROFILE only; DynamoDB Local
// only (twin of the run-local guard).

const OWN = "111122223333";
const OTHER = "123456789012";
const BASE_ENV = { AWS_PROFILE: "Sandbox-Admin" };

const account = (accountId: string, active = true): AccountMeta => ({
  accountId,
  accountName: `acct ${accountId}`,
  departmentId: "dept",
  departmentName: "Dept",
  teamId: "team",
  teamName: "Team",
  region: "ap-southeast-2",
  active,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
});

describe("parseSandboxOptions - Rule 50.1 credential and endpoint guards", () => {
  it("requires AWS_PROFILE (SSO profile, default chain only)", () => {
    expect(() => parseSandboxOptions({}, [])).toThrow(/AWS_PROFILE/);
  });

  it.each([
    ["AWS_ACCESS_KEY_ID"],
    ["AWS_SECRET_ACCESS_KEY"],
    ["AWS_SESSION_TOKEN"],
  ])("refuses when %s is set (no static keys)", (name) => {
    expect(() => parseSandboxOptions({ ...BASE_ENV, [name]: "x" }, [])).toThrow(
      /static/i,
    );
  });

  it("refuses a non-local DynamoDB endpoint", () => {
    expect(() =>
      parseSandboxOptions(
        {
          ...BASE_ENV,
          DYNAMODB_ENDPOINT: "https://dynamodb.ap-southeast-2.amazonaws.com",
        },
        [],
      ),
    ).toThrow(/local/i);
  });

  it("refuses an AWS_REGION other than the collector region (Rule 50.7)", () => {
    expect(() =>
      parseSandboxOptions({ ...BASE_ENV, AWS_REGION: "us-east-1" }, []),
    ).toThrow(/AWS_REGION/);
  });

  it("refuses an unknown --costs mode", () => {
    expect(() =>
      parseSandboxOptions(BASE_ENV, ["--costs", "everything"]),
    ).toThrow(/--costs/);
  });

  it("refuses an EVENT_DATA_STORE_ID that is not a bare id (it enters SQL)", () => {
    expect(() =>
      parseSandboxOptions(
        { ...BASE_ENV, EVENT_DATA_STORE_ID: "a' OR 1=1" },
        [],
      ),
    ).toThrow(/EVENT_DATA_STORE_ID/);
  });

  it("defaults: localhost:8000, the default table, costs from the profile", () => {
    expect(parseSandboxOptions(BASE_ENV, [])).toMatchObject({
      endpoint: "http://localhost:8000",
      tableName: "bedrock-usage",
      costs: "profile",
    });
  });

  it("defaults to --costs role when COST_EXPLORER_ROLE_ARN is set", () => {
    expect(
      parseSandboxOptions(
        {
          ...BASE_ENV,
          COST_EXPLORER_ROLE_ARN:
            "arn:aws:iam::000000000000:role/CostExplorerReadRole",
        },
        [],
      ).costs,
    ).toBe("role");
  });

  it("refuses --costs role without COST_EXPLORER_ROLE_ARN", () => {
    expect(() => parseSandboxOptions(BASE_ENV, ["--costs", "role"])).toThrow(
      /COST_EXPLORER_ROLE_ARN/,
    );
  });
});

describe("singleAccountCloudWatch - a non-monitoring account (CL4 capture: no OwningAccounts)", () => {
  it("attributes ListMetrics rows to the caller when OwningAccounts is absent", async () => {
    const inner: SdkClient = {
      send: async () => ({
        Metrics: [{ Dimensions: [{ Name: "ModelId", Value: "m" }] }],
      }),
    };
    const wrapped = singleAccountCloudWatch(inner, OWN);
    await expect(
      wrapped.send(new ListMetricsCommand({ Namespace: "AWS/Bedrock" })),
    ).resolves.toMatchObject({ OwningAccounts: [OWN] });
  });

  it("keeps OwningAccounts a monitoring account returned", async () => {
    const inner: SdkClient = {
      send: async () => ({
        Metrics: [{ Dimensions: [] }],
        OwningAccounts: [OTHER],
      }),
    };
    const wrapped = singleAccountCloudWatch(inner, OWN);
    await expect(
      wrapped.send(new ListMetricsCommand({ Namespace: "AWS/Bedrock" })),
    ).resolves.toMatchObject({ OwningAccounts: [OTHER] });
  });

  it("drops the caller's own AccountId from GetMetricData queries only", async () => {
    const send = vi.fn<SdkClient["send"]>(async () => ({
      MetricDataResults: [],
    }));
    const wrapped = singleAccountCloudWatch({ send }, OWN);
    await wrapped.send(
      new GetMetricDataCommand({
        StartTime: new Date(0),
        EndTime: new Date(1),
        MetricDataQueries: [
          { Id: "q0", AccountId: OWN },
          { Id: "q1", AccountId: OTHER },
        ],
      }),
    );
    const sent = send.mock.calls[0]?.[0] as unknown as GetMetricDataCommand;
    expect(sent.input.MetricDataQueries).toEqual([
      { Id: "q0" },
      { Id: "q1", AccountId: OTHER },
    ]);
  });
});

type Fakes = {
  deps: RunSandboxDeps;
  ceSend: ReturnType<typeof vi.fn>;
  createClients: ReturnType<typeof vi.fn>;
  createStore: ReturnType<typeof vi.fn>;
  seen: { accounts: string[][] };
};

function fakes(registered: AccountMeta[]): Fakes {
  const seen = { accounts: [] as string[][] };
  const ceSend = vi.fn(async () => ({ DimensionValues: [] }));
  const empty = vi.fn(async () => ({}));
  const clients: SandboxClients = {
    costExplorer: { send: ceSend },
    cloudWatch: { send: async () => ({ Metrics: [] }) },
    cloudTrail: { send: empty },
    bedrock: { send: async () => ({ inferenceProfileSummaries: [] }) },
  };
  const registry: AccountRegistry = {
    activeAccounts: async () => registered.filter((a) => a.active),
  };
  const sink: RollupSink = {
    writeRollups: async (items) => {
      seen.accounts.push(items.map((i) => i.PK));
    },
    writeSyncStatus: async () => {},
  };
  const createClients = vi.fn(() => clients);
  const createStore = vi.fn(() => ({ registry, sink }));
  const logger: Logger = { info: () => {}, warn: () => {} };
  return {
    deps: {
      createClients,
      createStore,
      callerAccountId: async () => OWN,
      now: () => new Date("2026-12-14T08:30:00Z"),
      logger,
    },
    ceSend,
    createClients,
    createStore,
    seen,
  };
}

describe("runSandbox - one account, DynamoDB Local only (System Architecture - Collector code layout, 2026-12-14 sandbox decisions; Rule 50.1)", () => {
  it("checks the endpoint before creating any client", async () => {
    const f = fakes([account(OWN)]);
    await expect(
      runSandbox(
        { ...BASE_ENV, DYNAMODB_ENDPOINT: "https://example.com" },
        [],
        f.deps,
      ),
    ).rejects.toThrow(/local/i);
    expect(f.createClients).not.toHaveBeenCalled();
    expect(f.createStore).not.toHaveBeenCalled();
  });

  it("refuses when the profile's account is not an active registered account", async () => {
    const f = fakes([account(OTHER), account(OWN, false)]);
    await expect(runSandbox(BASE_ENV, [], f.deps)).rejects.toThrow(
      /not an active account/i,
    );
    expect(f.ceSend).not.toHaveBeenCalled();
  });

  it("collects the caller's account only, never the other registered ones", async () => {
    const f = fakes([account(OTHER), account(OWN)]);
    const result = await runSandbox(BASE_ENV, ["--costs", "skip"], f.deps);
    expect(result.syncStatus.status).not.toBe("error");
    expect(result.syncStatus.accountsTotal).toBe(1);
  });

  it("--costs skip never calls Cost Explorer (an hourly run, CE1)", async () => {
    const f = fakes([account(OWN)]);
    await runSandbox(BASE_ENV, ["--costs", "skip"], f.deps);
    expect(f.ceSend).not.toHaveBeenCalled();
  });

  it("--costs skip at 12:xx UTC still skips Cost Explorer", async () => {
    const f = fakes([account(OWN)]);
    f.deps.now = () => new Date("2026-12-14T12:10:00Z");
    await runSandbox(BASE_ENV, ["--costs", "skip"], f.deps);
    expect(f.ceSend).not.toHaveBeenCalled();
  });

  it("--costs profile runs as the daily cost run (CE1) whatever the hour", async () => {
    const f = fakes([account(OWN)]);
    await runSandbox(BASE_ENV, ["--costs", "profile"], f.deps);
    expect(f.ceSend).toHaveBeenCalled();
    expect(f.createClients).toHaveBeenCalledWith(
      expect.objectContaining({ costs: "profile" }),
    );
  });
});
