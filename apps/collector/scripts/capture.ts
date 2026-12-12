import { mkdir, realpath, writeFile as writeFileFs } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CostExplorerClient,
  GetCostAndUsageCommand,
  GetDimensionValuesCommand,
} from "@aws-sdk/client-cost-explorer";
import {
  CloudWatchClient,
  GetMetricDataCommand,
  ListMetricsCommand,
} from "@aws-sdk/client-cloudwatch";
import {
  CloudTrailClient,
  GetQueryResultsCommand,
  LookupEventsCommand,
  StartQueryCommand,
} from "@aws-sdk/client-cloudtrail";
import {
  CloudWatchLogsClient,
  FilterLogEventsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import {
  BedrockClient,
  ListInferenceProfilesCommand,
  ListTagsForResourceCommand,
} from "@aws-sdk/client-bedrock";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { z } from "zod";

import { createSanitiser } from "../src/capture/sanitise";

// System Architecture - Captured data (Round 5, 2026-12-01), T-CL2: a
// read-only tool run by a person with their own SSO session. Only the listed
// read calls, an explicit profile and region, writes only under --out. Raw
// answers stay under --out/raw (kept under temp/); only --out/sanitised is
// ever committed (T-CL1, Rules 50.6, 50.9). Never deployed.

export type CaptureOptions = {
  profile: string;
  region: string;
  days: number;
  out: string;
  eventDataStore?: string | undefined;
  logGroup?: string | undefined;
};

export type Sender = { send(command: unknown): Promise<unknown> };

export type CaptureClients = {
  costExplorer: Sender;
  cloudWatch: Sender;
  cloudTrail: Sender;
  logs: Sender;
  bedrock: Sender;
  sts: Sender;
};

export type CaptureDeps = {
  clients: CaptureClients;
  writeFile(path: string, data: string): Promise<void>;
  now(): Date;
  sleep?(ms: number): Promise<void>;
};

const DAY_MS = 86_400_000;
const MAX_PAGES = 1000;
const METRIC_CHUNK = 100;
const QUERY_POLL_LIMIT = 60;
const QUERY_POLL_MS = 2000;
const LAKE_ROW_LIMIT = 1000;

const FLAGS = new Set([
  "--profile",
  "--region",
  "--out",
  "--days",
  "--event-data-store",
  "--log-group",
]);

const OptionsSchema = z.object({
  profile: z.string().min(1),
  region: z.string().min(1),
  out: z
    .string()
    .min(1)
    .refine((p) => !p.split(/[\\/]/).includes(".."), "out must not contain .."),
  days: z.number().int().positive(),
  eventDataStore: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  logGroup: z.string().min(1).optional(),
});

// Carries only option names, never supplied values (Rule 50.6).
export class ArgumentError extends Error {}

export function parseCaptureArgs(argv: string[]): CaptureOptions {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? "";
    const value = argv[i + 1];
    if (!FLAGS.has(flag)) throw new Error(`unknown flag ${flag}`);
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} needs a value`);
    }
    values.set(flag, value);
  }
  const rawDays = values.get("--days");
  if (rawDays !== undefined && !/^\d+$/.test(rawDays)) {
    throw new ArgumentError("--days must be a positive integer");
  }
  const parsed = OptionsSchema.safeParse({
    profile: values.get("--profile"),
    region: values.get("--region"),
    out: values.get("--out"),
    days: rawDays === undefined ? 2 : Number(rawDays),
    eventDataStore: values.get("--event-data-store"),
    logGroup: values.get("--log-group"),
  });
  if (!parsed.success) {
    const names = new Set(
      parsed.error.issues.map((issue) => {
        const path = String(issue.path[0] ?? "");
        return `--${path.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      }),
    );
    throw new ArgumentError(`invalid option: ${[...names].join(", ")}`);
  }
  return parsed.data;
}

// Rule 50.7: the Cost Explorer API is served only from us-east-1.
export function createClients(options: {
  profile: string;
  region: string;
}): CaptureClients {
  const { profile, region } = options;
  return {
    costExplorer: new CostExplorerClient({ region: "us-east-1", profile }),
    cloudWatch: new CloudWatchClient({ region, profile }),
    cloudTrail: new CloudTrailClient({ region, profile }),
    logs: new CloudWatchLogsClient({ region, profile }),
    bedrock: new BedrockClient({ region, profile }),
    sts: new STSClient({ region, profile }),
  };
}

const PackageSchema = z.object({ version: z.string().min(1) });

function toolVersion(): string {
  const text = readFileSync(
    new URL("../package.json", import.meta.url),
    "utf8",
  );
  return PackageSchema.parse(JSON.parse(text)).version;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const MetricSchema = z.object({
  Namespace: z.string(),
  MetricName: z.string(),
  Dimensions: z.array(z.object({ Name: z.string(), Value: z.string() })),
});
const ProfileSummarySchema = z.object({ inferenceProfileArn: z.string() });
const LakeStatusSchema = z.object({ QueryStatus: z.string().optional() });

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const lakeTime = (ms: number) =>
  new Date(ms).toISOString().slice(0, 19).replace("T", " ");

export async function runCapture(
  options: CaptureOptions,
  deps: CaptureDeps,
): Promise<{ files: number }> {
  const { clients } = deps;
  const root = resolve(options.out);
  const sanitiser = createSanitiser();
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const today = new Date(deps.now());
  const endMs = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  const startMs = endMs - options.days * DAY_MS;
  const timePeriod = { Start: utcDay(startMs), End: utcDay(endMs) };
  const startTime = new Date(startMs);
  const endTime = new Date(endMs);

  const sendCounts = new Map<string, number>();
  let files = 0;

  const send = async (
    client: Sender,
    command: { constructor: { name: string } },
  ): Promise<Record<string, unknown>> => {
    const name = command.constructor.name;
    sendCounts.set(name, (sendCounts.get(name) ?? 0) + 1);
    return asRecord(await client.send(command));
  };

  const pages = async (
    tokenKey: string,
    call: (token: string | undefined) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>[]> => {
    const all: Record<string, unknown>[] = [];
    let token: string | undefined;
    do {
      if (all.length >= MAX_PAGES) throw new Error("too many pages");
      const page = await call(token);
      all.push(page);
      const next = page[tokenKey];
      token = typeof next === "string" && next !== "" ? next : undefined;
    } while (token !== undefined);
    return all;
  };

  const write = async (dir: string, name: string, data: unknown) => {
    const target = resolve(root, dir, `${name}.json`);
    if (!target.startsWith(root + sep)) {
      throw new Error("refusing to write outside --out");
    }
    await deps.writeFile(target, JSON.stringify(data, null, 2));
    files += 1;
  };

  // One raw and one sanitised file per answer, the same name in both folders.
  const emit = async (name: string, data: unknown) => {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error("bad capture name");
    const plain: unknown = JSON.parse(JSON.stringify(data));
    await write("raw", name, plain);
    await write("sanitised", name, sanitiser.sanitise(plain));
  };

  await emit(
    "sts-get-caller-identity",
    await send(clients.sts, new GetCallerIdentityCommand({})),
  );

  const cost = (groupBy: string[]) =>
    pages("NextPageToken", (token) =>
      send(
        clients.costExplorer,
        new GetCostAndUsageCommand({
          TimePeriod: timePeriod,
          Granularity: "DAILY",
          Metrics: ["UnblendedCost", "UsageQuantity"],
          GroupBy: groupBy.map((Key) => ({ Type: "DIMENSION" as const, Key })),
          NextPageToken: token,
        }),
      ),
    );
  await emit("ce-cost-by-service", await cost(["SERVICE"]));
  await emit(
    "ce-cost-by-account-usage-type",
    await cost(["LINKED_ACCOUNT", "USAGE_TYPE"]),
  );
  await emit("ce-cost-by-record-type", await cost(["RECORD_TYPE"]));

  for (const [name, dimension] of [
    ["ce-dimension-service", "SERVICE"],
    ["ce-dimension-usage-type", "USAGE_TYPE"],
  ] as const) {
    await emit(
      name,
      await pages("NextPageToken", (token) =>
        send(
          clients.costExplorer,
          new GetDimensionValuesCommand({
            TimePeriod: timePeriod,
            Dimension: dimension,
            NextPageToken: token,
          }),
        ),
      ),
    );
  }

  const metricPages = await pages("NextToken", (token) =>
    send(
      clients.cloudWatch,
      new ListMetricsCommand({ Namespace: "AWS/Bedrock", NextToken: token }),
    ),
  );
  await emit("cloudwatch-list-metrics", metricPages);
  const metrics = metricPages.flatMap((page) =>
    z.array(MetricSchema).parse(page["Metrics"] ?? []),
  );
  for (let at = 0; at < metrics.length; at += METRIC_CHUNK) {
    const queries = metrics.slice(at, at + METRIC_CHUNK).map((metric, i) => ({
      Id: `m${i}`,
      MetricStat: { Metric: metric, Period: 3600, Stat: "Sum" },
      ReturnData: true,
    }));
    await emit(
      `cloudwatch-get-metric-data-${at / METRIC_CHUNK}`,
      await pages("NextToken", (token) =>
        send(
          clients.cloudWatch,
          new GetMetricDataCommand({
            MetricDataQueries: queries,
            StartTime: startTime,
            EndTime: endTime,
            NextToken: token,
          }),
        ),
      ),
    );
  }

  await emit(
    "cloudtrail-lookup-events",
    await pages("NextToken", (token) =>
      send(
        clients.cloudTrail,
        new LookupEventsCommand({
          LookupAttributes: [
            {
              AttributeKey: "EventSource",
              AttributeValue: "bedrock.amazonaws.com",
            },
          ],
          StartTime: startTime,
          EndTime: endTime,
          NextToken: token,
        }),
      ),
    ),
  );

  if (options.eventDataStore !== undefined) {
    const started = await send(
      clients.cloudTrail,
      new StartQueryCommand({
        QueryStatement:
          "SELECT eventID, eventTime, eventName, eventSource, eventCategory, " +
          "userIdentity, requestParameters, responseElements, additionalEventData " +
          `FROM ${options.eventDataStore} ` +
          `WHERE eventTime >= '${lakeTime(startMs)}' AND eventTime < '${lakeTime(endMs)}' ` +
          `AND eventSource = 'bedrock.amazonaws.com' LIMIT ${LAKE_ROW_LIMIT}`,
      }),
    );
    const queryId = z.string().parse(started["QueryId"]);
    // Poll until the query finishes; the first page doubles as the status check.
    let finished = false;
    for (let attempt = 0; !finished; attempt += 1) {
      if (attempt >= QUERY_POLL_LIMIT) throw new Error("query did not finish");
      const probe = await send(
        clients.cloudTrail,
        new GetQueryResultsCommand({ QueryId: queryId, MaxQueryResults: 1 }),
      );
      const status = LakeStatusSchema.parse(probe).QueryStatus;
      if (status === "FINISHED") finished = true;
      else if (status === "QUEUED" || status === "RUNNING") {
        await sleep(QUERY_POLL_MS);
      } else throw new Error(`query ended as ${String(status)}`);
    }
    await emit(
      "cloudtrail-lake-query",
      await pages("NextToken", (token) =>
        send(
          clients.cloudTrail,
          new GetQueryResultsCommand({ QueryId: queryId, NextToken: token }),
        ),
      ),
    );
  }

  if (options.logGroup !== undefined) {
    const logGroupName = options.logGroup;
    await emit(
      "logs-invocation-events",
      await pages("nextToken", (token) =>
        send(
          clients.logs,
          new FilterLogEventsCommand({
            logGroupName,
            startTime: startMs,
            endTime: endMs,
            nextToken: token,
          }),
        ),
      ),
    );
  }

  // Without typeEquals AWS lists only SYSTEM_DEFINED profiles, which take no
  // tags (ListTagsForResource answers ValidationException). The simulator's
  // service tags live on its APPLICATION profiles, listed and tagged on their
  // own (System Architecture — Captured data, amended 2026-12-12).
  const listProfiles = (typeEquals?: "APPLICATION") =>
    pages("nextToken", (token) =>
      send(
        clients.bedrock,
        new ListInferenceProfilesCommand({
          nextToken: token,
          ...(typeEquals !== undefined ? { typeEquals } : {}),
        }),
      ),
    );
  await emit("bedrock-list-inference-profiles", await listProfiles());
  const applicationPages = await listProfiles("APPLICATION");
  await emit("bedrock-list-application-inference-profiles", applicationPages);
  const arns = applicationPages.flatMap((page) =>
    z
      .array(ProfileSummarySchema)
      .parse(page["inferenceProfileSummaries"] ?? [])
      .map((summary) => summary.inferenceProfileArn),
  );
  for (const [i, resourceARN] of arns.entries()) {
    const response = await send(
      clients.bedrock,
      new ListTagsForResourceCommand({ resourceARN }),
    );
    await emit(`bedrock-tags-${i}`, { resourceARN, response });
  }

  const operations = [...sendCounts.keys()];
  await write("", "manifest", {
    tool: "@llm-usage-lens/collector capture",
    toolVersion: toolVersion(),
    region: options.region,
    days: options.days,
    calls: operations,
    pages: Object.fromEntries(sendCounts),
    capturedAt: deps.now().toISOString(),
  });
  return { files };
}

const INSIDE_REPO_MESSAGE =
  "--out inside the repository must be under the repository's temp/ folder";
const OUTSIDE_REPO_MESSAGE =
  "--out outside the repository must be an absolute path";
const REFUSALS = new Set([INSIDE_REPO_MESSAGE, OUTSIDE_REPO_MESSAGE]);

const isUnder = (path: string, base: string): boolean =>
  path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);

// System Architecture - Captured data, Capture tool details: --out is under
// the root temp/ or outside the repository by an absolute path.
export function checkOutDir(out: string, repoRoot: string | null): string {
  const resolved = resolve(process.cwd(), out);
  if (repoRoot !== null) {
    const root = resolve(repoRoot);
    if (isUnder(resolved, resolve(root, "temp"))) return resolved;
    if (isUnder(resolved, root)) throw new Error(INSIDE_REPO_MESSAGE);
  }
  if (isAbsolute(out)) return resolved;
  throw new Error(OUTSIDE_REPO_MESSAGE);
}

async function realpathNearest(path: string): Promise<string> {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...tail.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      tail.push(relative(parent, current));
      current = parent;
    }
  }
}

// The lexical check plus symlinks: the real location of the nearest existing
// ancestor must not fall inside the repository outside its temp/ folder
// (Captured data, B4; Rule 50.9). Returns the real path to write to.
export async function resolveSafeOutDir(
  out: string,
  repoRoot: string | null,
): Promise<string> {
  const resolved = checkOutDir(out, repoRoot);
  if (repoRoot === null) return resolved;
  const realRoot = await realpath(resolve(repoRoot));
  const realTarget = await realpathNearest(resolved);
  if (
    isUnder(realTarget, realRoot) &&
    !isUnder(realTarget, join(realRoot, "temp"))
  ) {
    throw new Error(INSIDE_REPO_MESSAGE);
  }
  return realTarget;
}

export function findRepoRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function main(): Promise<void> {
  const options = parseCaptureArgs(process.argv.slice(2));
  const repoRoot = findRepoRoot(process.cwd());
  const outDir = await resolveSafeOutDir(options.out, repoRoot);
  await mkdir(outDir, { recursive: true });
  // Re-check once the folder exists: a link made in between must not win.
  await resolveSafeOutDir(outDir, repoRoot);
  const result = await runCapture(
    { ...options, out: outDir },
    {
      clients: createClients(options),
      now: () => new Date(),
      writeFile: async (path, data) => {
        await mkdir(dirname(path), { recursive: true });
        await writeFileFs(path, data, "utf8");
      },
    },
  );
  process.stdout.write(`captured ${result.files} files under ${outDir}\n`);
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  // Error text can carry an ARN with the account id: print the name only (Rule 50.6).
  main().catch((error: unknown) => {
    if (error instanceof Error && REFUSALS.has(error.message)) {
      process.stderr.write(`capture refused: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    if (error instanceof ArgumentError) {
      process.stderr.write(`capture refused: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    const name = error instanceof Error ? error.name : "Error";
    process.stderr.write(`capture failed: ${name}\n`);
    process.exitCode = 1;
  });
}
