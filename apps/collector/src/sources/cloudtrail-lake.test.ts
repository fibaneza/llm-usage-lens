import { canonicalUsageIdentity } from "@llm-usage-lens/shared";
import { describe, expect, it, vi } from "vitest";

import { fakeClient, loadCaptured } from "../../test/support/captured";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  accountMeta,
} from "../../test/support/in-memory-ports";
import type { Logger } from "../ports";
import { createCloudTrailLakeSource } from "./cloudtrail-lake";
import { createProfileResolver } from "./profile-resolver";

// T-CL23 (implementation plan 20261201): the CloudTrail adapter starts a
// query, polls to the end with an injected wait, fails the run cleanly on a
// timeout, and reads the identity and the event names found by G1 and G3.
// T-CL11 (canonical `byUser` keys, untagged usage is `_untagged`), T-CL25.
// System Architecture - Ground-truth G1 (event names; failed calls carry
// errorCode), G2 (tokens in additionalEventData; missing -> invocation only),
// G3 (userIdentity.arn -> canonicalUsageIdentity), G4 (modelId forms),
// Lambda Collector Flow step 3, CloudTrail Lake sample query (rows are
// `eventJson`; one `{ eventJson }` column per row).
const RANGE = { from: "2026-12-11", to: "2026-12-12" };
const STORE = "eds-0001";
const INVOKE_NAMES = [
  "InvokeModel",
  "InvokeModelWithResponseStream",
  "Converse",
  "ConverseStream",
];

type Event = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const events: Event[] = loadCaptured<{ Events: { CloudTrailEvent: string }[] }>(
  "20261213",
  "cloudtrail-lookup-events.json",
).flatMap((p) => p.Events.map((e) => JSON.parse(e.CloudTrailEvent) as Event));
const asRows = (list: (Event | string)[]) =>
  list.map((e) => [
    { eventJson: typeof e === "string" ? e : JSON.stringify(e) },
  ]);

type Summary = { inferenceProfileArn: string; inferenceProfileId: string };
const profiles = (file: string) =>
  loadCaptured<{ inferenceProfileSummaries: Summary[] }>(
    "20261213",
    file,
  ).flatMap((p) => p.inferenceProfileSummaries);
const system = profiles("bedrock-list-inference-profiles.json");
const application = profiles(
  "bedrock-list-application-inference-profiles.json",
);
const tags = [0, 1, 2]
  .map((i) =>
    loadCaptured<{ resourceARN: string; response: { tags: unknown[] } }>(
      "20261213",
      `bedrock-tags-${i}.json`,
    ),
  )
  .flat();

function resolver() {
  const client = fakeClient((name, input) => {
    if (name === "ListInferenceProfilesCommand") {
      return {
        inferenceProfileSummaries:
          input.typeEquals === "APPLICATION" ? application : system,
      };
    }
    return {
      tags:
        tags.find((t) => t.resourceARN === input.resourceARN)?.response.tags ??
        [],
    };
  });
  return createProfileResolver({ client });
}

type Script = {
  statuses?: string[];
  rows?: (Event | string)[];
  pageSize?: number;
};
function fakeLake({
  statuses = ["FINISHED"],
  rows = events,
  pageSize = 25,
}: Script = {}) {
  let poll = 0;
  const all = asRows(rows);
  return fakeClient((name, input) => {
    if (name === "StartQueryCommand") return { QueryId: "q-1" };
    if (name !== "GetQueryResultsCommand")
      throw new Error(`unexpected ${name}`);
    const status = statuses[Math.min(poll, statuses.length - 1)];
    if (input.NextToken === undefined) poll += 1;
    if (status !== "FINISHED") return { QueryStatus: status };
    const from = input.NextToken ? Number(input.NextToken) : 0;
    return {
      QueryStatus: "FINISHED",
      QueryResultRows: all.slice(from, from + pageSize),
      ...(from + pageSize < all.length
        ? { NextToken: String(from + pageSize) }
        : {}),
    };
  });
}

function lake(
  script?: Script,
  over: {
    wait?: (ms: number) => Promise<void>;
    maxPolls?: number;
    logger?: Logger;
  } = {},
) {
  const client = fakeLake(script);
  const wait = over.wait ?? vi.fn(async () => undefined);
  const source = createCloudTrailLakeSource({
    client,
    eventDataStoreId: STORE,
    resolver: resolver(),
    wait,
    ...(over.maxPolls ? { maxPolls: over.maxPolls } : {}),
    ...(over.logger ? { logger: over.logger } : {}),
  });
  return { client, wait, source };
}
const accounts = [accountMeta(ACCOUNT_A, "a")];

const session = (n: number, role = "SimUserRole-research") =>
  `arn:aws:sts::123456789012:assumed-role/${role}/session-${n}`;

const invoke = (over: Event = {}): Event => ({
  eventSource: "bedrock.amazonaws.com",
  eventName: "InvokeModel",
  eventTime: "2026-12-11T10:00:00Z",
  recipientAccountId: ACCOUNT_A,
  userIdentity: { type: "AssumedRole", arn: session(99) },
  requestParameters: { modelId: "au.anthropic.claude-sonnet-4-6" },
  additionalEventData: { inputTokens: 10, outputTokens: 20 },
  ...over,
});

// CR-D2 (implementation-phases - CR1): one organisation-wide query per range
// per adapter, rows filtered by the accounts asked for; a failed query is not
// memoised.
describe("T-CR1-2 Lake adapter - one query per range (CR-D2)", () => {
  const both = [accountMeta(ACCOUNT_B, "b")];
  const rows = [
    invoke({ recipientAccountId: ACCOUNT_A }),
    invoke({ recipientAccountId: ACCOUNT_B }),
  ];

  it("two calls, same range, different accounts: one StartQuery, each call returns only its account's rows", async () => {
    const { client, source } = lake({ rows });
    const first = await source.usage(accounts, RANGE);
    const second = await source.usage(both, RANGE);
    expect(
      client.calls.filter((c) => c.name === "StartQueryCommand"),
    ).toHaveLength(1);
    expect(first.map((d) => d.accountId)).toEqual([ACCOUNT_A]);
    expect(second.map((d) => d.accountId)).toEqual([ACCOUNT_B]);
  });

  // Lambda Collector Flow step 1 with CR-D2: the query is organisation-wide,
  // so a row of an account that is not asked for is never resolved; a model
  // id the role cannot read in another account must not fail this account.
  it("a row of an account not asked for is never resolved (step 1)", async () => {
    const resolve = vi.fn(async (id: string) => {
      if (id.includes("other-account")) throw new Error("AccessDenied");
      return id;
    });
    const serviceFor = vi.fn(async () => "_untagged");
    const source = createCloudTrailLakeSource({
      client: fakeLake({
        rows: [
          invoke({ recipientAccountId: ACCOUNT_A }),
          invoke({
            recipientAccountId: ACCOUNT_B,
            requestParameters: {
              modelId:
                "arn:aws:bedrock:ap-southeast-2:111122223333:application-inference-profile/other-account",
            },
          }),
        ],
      }),
      eventDataStoreId: STORE,
      resolver: { resolve, serviceFor },
      wait: async () => undefined,
    });
    const days = await source.usage(accounts, RANGE);
    expect(days.map((d) => d.accountId)).toEqual([ACCOUNT_A]);
    expect(resolve.mock.calls.flat().join()).not.toContain("other-account");
  });

  it("a different range starts its own query", async () => {
    const { client, source } = lake({ rows });
    await source.usage(accounts, RANGE);
    await source.usage(accounts, { from: "2026-12-12", to: "2026-12-12" });
    expect(
      client.calls.filter((c) => c.name === "StartQueryCommand"),
    ).toHaveLength(2);
  });

  it("a rejected query is not memoised: the next call sends a new StartQuery", async () => {
    let starts = 0;
    const base = fakeLake({ rows });
    const client = fakeClient((name, input) => {
      if (name === "StartQueryCommand") {
        starts += 1;
        if (starts === 1) throw new Error("ThrottlingException");
      }
      return base.send({
        constructor: { name },
        input,
      } as never);
    });
    const source = createCloudTrailLakeSource({
      client,
      eventDataStoreId: STORE,
      resolver: resolver(),
      wait: async () => undefined,
    });
    await expect(source.usage(accounts, RANGE)).rejects.toThrow();
    const days = await source.usage(accounts, RANGE);
    expect(starts).toBe(2);
    expect(days.map((d) => d.accountId)).toEqual([ACCOUNT_A]);
  });
});

describe("T-CL23 Lake adapter - the query (Lambda Collector Flow step 3)", () => {
  it("starts one query on the event data store for the whole range, asking for Bedrock invocation events and their JSON", async () => {
    const { client, source } = lake();
    await source.usage(accounts, RANGE);
    const starts = client.calls.filter((c) => c.name === "StartQueryCommand");
    expect(starts).toHaveLength(1);
    const sql = String(starts[0]?.input.QueryStatement);
    expect(sql).toContain(STORE);
    expect(sql).toContain("bedrock.amazonaws.com");
    for (const name of INVOKE_NAMES) expect(sql).toContain(name);
    expect(sql).toContain("eventJson");
    expect(sql).toContain("2026-12-11");
    expect(sql).toContain("2026-12-13");
  });

  it("polls GetQueryResults on the query id with the injected wait between polls, then reads the finished rows", async () => {
    const wait = vi.fn<(ms: number) => Promise<undefined>>(
      async () => undefined,
    );
    const { client, source } = lake(
      { statuses: ["QUEUED", "RUNNING", "FINISHED"] },
      { wait },
    );
    const days = await source.usage(accounts, RANGE);
    const polls = client.calls.filter(
      (c) => c.name === "GetQueryResultsCommand",
    );
    expect(polls[0]?.input).toMatchObject({ QueryId: "q-1" });
    expect(wait).toHaveBeenCalledTimes(2);
    expect(
      wait.mock.calls.every(([ms]) => typeof ms === "number" && ms > 0),
    ).toBe(true);
    expect(days.length).toBeGreaterThan(0);
  });

  it("follows NextToken on the result pages without waiting between them", async () => {
    const wait = vi.fn<(ms: number) => Promise<undefined>>(
      async () => undefined,
    );
    const { client, source } = lake({ pageSize: 10 }, { wait });
    const days = await source.usage(accounts, RANGE);
    const polls = client.calls.filter(
      (c) => c.name === "GetQueryResultsCommand",
    );
    expect(polls.length).toBeGreaterThan(2);
    expect(wait).not.toHaveBeenCalled();
    const total = days
      .flatMap((d) => Object.values(d.models))
      .reduce((n, m) => n + m.invocations, 0);
    expect(total).toBe(46);
  });

  it("fails the run cleanly when the query does not finish within the poll budget", async () => {
    const { source } = lake({ statuses: ["RUNNING"] }, { maxPolls: 3 });
    await expect(source.usage(accounts, RANGE)).rejects.toThrow(/timed out/i);
  });

  // W3 (2026-12-13, CL4): 150 polls x 2 s would eat the 5-minute Lambda
  // timeout (System Architecture - Lambda Collector Flow); total wait <= 120 s.
  it("W3: with the default budget, total injected wait never exceeds 120 s, then the run fails cleanly", async () => {
    const waits: number[] = [];
    const { source } = lake(
      { statuses: ["RUNNING"] },
      {
        wait: async (ms) => {
          waits.push(ms);
          if (waits.length > 1000) throw new Error("runaway polling");
        },
      },
    );
    await expect(source.usage(accounts, RANGE)).rejects.toThrow(/timed out/i);
    const total = waits.reduce((n, ms) => n + ms, 0);
    expect(total).toBeLessThanOrEqual(120_000);
    expect(total).toBeGreaterThan(0);
  });

  it.each(["FAILED", "CANCELLED", "TIMED_OUT"])(
    "fails cleanly when Lake reports %s",
    async (status) => {
      const { source } = lake({ statuses: ["RUNNING", status] });
      await expect(source.usage(accounts, RANGE)).rejects.toThrow(/query/i);
    },
  );

  it("a failure message names no event data store id and no query text (Rule 50.6)", async () => {
    const { source } = lake({ statuses: ["FAILED"] });
    const error = await source.usage(accounts, RANGE).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain(STORE);
    expect(String((error as Error).message)).not.toContain("SELECT");
  });
});

describe("T-CL23 Lake adapter - captured events (G1-G4, T-CL25)", () => {
  it("counts the successful runtime calls per canonical model: 46 in all, none from a failed call or another API", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    const total = days
      .flatMap((d) => Object.values(d.models))
      .reduce((n, m) => n + m.invocations, 0);
    expect(total).toBe(46);
  });

  it("G1/G2: Converse, ConverseStream and InvokeModel count; tokens come from additionalEventData (day 12-12 sonnet: ConverseStream without tokens adds an invocation only)", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    const sonnet = days.find((d) => d.date === "2026-12-12")?.models[
      "claude-sonnet"
    ];
    expect(sonnet).toMatchObject({
      invocations: 6,
      inputTokens: 158,
      outputTokens: 1069,
    });
  });

  it("G4/T-CL25: a call through an application profile is attributed to the profile's service tag, a system profile or bare id to `_untagged`", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    const day11 = days.find((d) => d.date === "2026-12-11")?.models;
    expect(day11?.["claude-sonnet"]?.byService).toMatchObject({
      chat: { invocations: 1, inputTokens: 30, outputTokens: 252 },
      _untagged: { invocations: 8, inputTokens: 151, outputTokens: 851 },
    });
    expect(day11?.["claude-haiku"]?.byService).toMatchObject({
      summarizer: { invocations: 5, inputTokens: 180, outputTokens: 473 },
    });
    expect(day11?.other?.byService).toMatchObject({
      translator: { invocations: 5, inputTokens: 105, outputTokens: 1343 },
    });
  });

  it("G4: an application profile over an Amazon model is model `other`; a system profile ARN resolves to its model", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    const day12 = days.find((d) => d.date === "2026-12-12")?.models;
    expect(day12?.other).toMatchObject({
      invocations: 4,
      inputTokens: 73,
      outputTokens: 345,
    });
    expect(day12?.["claude-haiku"]).toMatchObject({ invocations: 1 });
  });

  it("G3/T-CL11: byUser keys are canonicalUsageIdentity of userIdentity.arn; a non-person session stays raw", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    const day11 = days.find((d) => d.date === "2026-12-11")?.models;
    const key = canonicalUsageIdentity(session(14)).key;
    expect(day11?.["claude-sonnet"]?.byUser[key]).toEqual({
      invocations: 1,
      inputTokens: 30,
      outputTokens: 252,
    });
    expect(key).toBe(session(14));
  });

  it("byUser and byService each sum to the model's totals (every call has one user and one service)", async () => {
    const days = await lake().source.usage(accounts, RANGE);
    for (const model of days.flatMap((d) => Object.values(d.models))) {
      for (const map of [model.byUser, model.byService]) {
        const sum = Object.values(map).reduce(
          (a, c) => ({
            i: a.i + c.invocations,
            in: a.in + c.inputTokens,
            out: a.out + c.outputTokens,
          }),
          { i: 0, in: 0, out: 0 },
        );
        expect(sum).toEqual({
          i: model.invocations,
          in: model.inputTokens,
          out: model.outputTokens,
        });
      }
    }
  });
});

describe("T-CL23 Lake adapter - event handling on synthetic events (G1, G2, G3)", () => {
  const run = async (list: Event[], accts = accounts) =>
    lake({ rows: list }).source.usage(accts, RANGE);

  it("G3: an email session name becomes the lower-cased email key (T-CL11)", async () => {
    const days = await run([
      invoke({
        userIdentity: {
          type: "AssumedRole",
          arn: "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_permission-set-1_0000000000000000/Alice@Example.com",
        },
      }),
    ]);
    expect(days[0]?.models["claude-sonnet"]?.byUser).toEqual({
      "alice@example.com": {
        invocations: 1,
        inputTokens: 10,
        outputTokens: 20,
      },
    });
  });

  it("G1: InvokeModelWithResponseStream counts like the others", async () => {
    const days = await run([
      invoke({ eventName: "InvokeModelWithResponseStream" }),
    ]);
    expect(days[0]?.models["claude-sonnet"]?.invocations).toBe(1);
  });

  it.each([
    ["a failed call (errorCode)", { errorCode: "AccessDenied" }],
    ["a control-plane event", { eventName: "GetInferenceProfile" }],
    ["another event source", { eventSource: "sts.amazonaws.com" }],
    ["a day after the range", { eventTime: "2026-12-13T00:00:01Z" }],
    ["a day before the range", { eventTime: "2026-12-10T23:59:59Z" }],
  ])("G1: %s is not usage", async (_class, over) => {
    expect(await run([invoke(over)])).toEqual([]);
  });

  it("an account that is not registered is ignored (Lambda Collector Flow step 1)", async () => {
    expect(await run([invoke({ recipientAccountId: ACCOUNT_B })])).toEqual([]);
  });

  it("G2: an event with no token counts adds an invocation and no tokens", async () => {
    const days = await run([
      invoke({ additionalEventData: { inferenceRegion: "[removed]" } }),
    ]);
    expect(days[0]?.models["claude-sonnet"]).toMatchObject({
      invocations: 1,
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("buckets by the event's UTC day (Rule 20.1)", async () => {
    const days = await run([
      invoke({ eventTime: "2026-12-11T23:59:59Z" }),
      invoke({ eventTime: "2026-12-12T00:00:00Z" }),
    ]);
    expect(
      days.map((d) => [d.date, d.models["claude-sonnet"]?.invocations]).sort(),
    ).toEqual([
      ["2026-12-11", 1],
      ["2026-12-12", 1],
    ]);
  });

  // W2 (2026-12-13, CL4; Rule 60.17, Rule 50.6): a row that is not a valid
  // CloudTrail event is counted and reported once, never silently dropped.
  it("W2: malformed eventJson rows are counted and reported once through logger.warn, without identifiers", async () => {
    const warn = vi.fn();
    const logger: Logger = { info: vi.fn(), warn };
    const secretArn = session(777, "SecretRole");
    const days = await lake(
      {
        rows: [
          invoke(),
          { userIdentity: { arn: secretArn }, recipientAccountId: ACCOUNT_A },
          "{ not json " + secretArn,
        ],
      },
      { logger },
    ).source.usage(accounts, RANGE);
    expect(days[0]?.models["claude-sonnet"]?.invocations).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(Object.values(warn.mock.calls[0]?.[1] ?? {})).toContain(2);
    for (const secret of [secretArn, ACCOUNT_A, STORE, "SecretRole"])
      expect(logged).not.toContain(secret);
  });

  it("W2: valid rows only (including filtered-out ones) report nothing", async () => {
    const warn = vi.fn();
    await lake(
      { rows: [invoke(), invoke({ errorCode: "AccessDenied" })] },
      { logger: { info: vi.fn(), warn } },
    ).source.usage(accounts, RANGE);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a query with no rows gives no days", async () => {
    expect(await run([])).toEqual([]);
  });
});
