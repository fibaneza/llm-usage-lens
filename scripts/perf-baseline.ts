// PERF-0 baseline timer (implementation-phases - Performance and caching,
// T-PF0-3). Times the main read routes of a LOCAL production server
// (`pnpm build && pnpm start`) seeded with `db:seed:large` / `db:seed:ranking`
// and writes a Markdown table to temp/perf/baseline-<UTC date>.md. Timings are
// reported, never asserted (Rule 60.24).
//
// Environment (dev tooling outside Next.js, so process.env is read directly,
// the documented Rule 50.2 exception):
//   PERF_BASE_URL        default http://localhost:3000
//   DYNAMODB_ENDPOINT    default http://localhost:8000
//   PERF_SAMPLES         warm requests per route, default 5
//   PERF_SESSION_COOKIE  optional session cookie as "name=value"; never printed.
//                        When absent, a cookie with internal-admin roles is
//                        forged with AUTH_SECRET (scripts/lib/perf-session.ts),
//                        which must equal the secret the local server runs with.
//   AUTH_SECRET          read from the environment only; never printed.
// The run exits non-zero when any cold or warm response is not 2xx.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { DEFAULT_ENDPOINT, isLocalEndpoint } from "./lib/dynamodb-local";
import { forgeSessionCookie } from "./lib/perf-session";

export type Summary = {
  median: number;
  p95: number;
  min: number;
  max: number;
};

export type BaselineRow = {
  route: string;
  coldMs: number;
  warmMedianMs: number;
  warmP95Ms: number;
  dynamoCalls: number | "n/a";
  litellmCalls: number | "n/a";
  failed?: boolean;
};

export function assertLocalTarget(target: {
  dynamoEndpoint: string;
  baseUrl: string;
}): void {
  if (!isLocalEndpoint(target.dynamoEndpoint)) {
    throw new Error(
      "Refusing to run against a non-local DynamoDB endpoint: the baseline targets DynamoDB Local only.",
    );
  }
  if (!isLocalEndpoint(target.baseUrl)) {
    throw new Error(
      "Refusing to run against a non-local base URL: the baseline targets a local server only.",
    );
  }
}

export function summarise(samples: readonly number[]): Summary {
  if (samples.length === 0) throw new Error("summarise: no samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median =
    n % 2 === 1
      ? (sorted[mid] as number)
      : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return {
    median,
    p95: sorted[Math.ceil(0.95 * n) - 1] as number,
    min: sorted[0] as number,
    max: sorted[n - 1] as number,
  };
}

const fmt = (ms: number): string => (Math.round(ms * 10) / 10).toString();

export function classifyStatus(status: number): "ok" | "failed" {
  return Number.isInteger(status) && status >= 200 && status < 300
    ? "ok"
    : "failed";
}

export function renderMarkdownTable(rows: readonly BaselineRow[]): string {
  const lines = [
    "| Route | Cold ms | Warm median ms | Warm p95 ms | DynamoDB calls | LiteLLM calls |",
    "|---|---:|---:|---:|---:|---:|",
    ...rows.map(
      (r) =>
        `| ${r.failed ? "FAILED " : ""}${r.route} | ${fmt(r.coldMs)} | ${fmt(r.warmMedianMs)} | ${fmt(r.warmP95Ms)} | ${r.dynamoCalls} | ${r.litellmCalls} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

export type RouteSpec = {
  label: string;
  path: string;
  query: string;
  // Key in temp/perf/measured.json (written by the call-budget suite).
  measuredKey: string;
};

function utcDay(now: Date, offsetDays: number): string {
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// Every date derives from `now` (UTC); ranges end yesterday and span at most
// 90 days (DateRangeQuerySchema, Rule 20.8); finance/statement requires `month`.
export function routes(now: Date): RouteSpec[] {
  const range30 = `dateFrom=${utcDay(now, -30)}&dateTo=${utcDay(now, -1)}`;
  const range90 = `dateFrom=${utcDay(now, -89)}&dateTo=${utcDay(now, -1)}`;
  const month = now.toISOString().slice(0, 7);
  const spec = (
    path: string,
    query: string,
    measuredKey: string,
  ): RouteSpec => ({
    label: `GET ${path}${query ? `?${query}` : ""}`,
    path,
    query,
    measuredKey,
  });
  return [
    spec("/api/overview", range30, "GET overview/route.ts"),
    spec("/api/overview", range90, "GET overview/route.ts"),
    spec("/api/ranking", `${range30}&tab=teams`, "GET ranking/route.ts"),
    spec("/api/teams", range30, "GET teams/route.ts"),
    spec("/api/users", range30, "GET users/route.ts"),
    spec("/api/services", range30, "GET services/route.ts"),
    spec("/api/me/usage", range30, "GET me/usage/route.ts"),
    spec("/api/sync-status", "", "GET sync-status/route.ts"),
    spec(
      "/api/finance/statement",
      `month=${month}`,
      "GET finance/statement/route.ts",
    ),
  ];
}

const MeasuredSchema = z.record(
  z.string(),
  z.object({ dynamo: z.number(), litellm: z.number() }),
);
type Measured = z.infer<typeof MeasuredSchema>;

function readMeasured(file: string): Measured {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  return MeasuredSchema.parse(JSON.parse(raw));
}

type Timed = { ms: number; bytes: number; status: number };

async function timeGet(url: string, cookie: string): Promise<Timed> {
  const start = performance.now();
  const res = await fetch(url, { headers: { cookie } });
  const body = await res.arrayBuffer();
  return {
    ms: performance.now() - start,
    bytes: body.byteLength,
    status: res.status,
  };
}

async function main(): Promise<void> {
  const baseUrl = process.env.PERF_BASE_URL ?? "http://localhost:3000";
  const dynamoEndpoint = process.env.DYNAMODB_ENDPOINT ?? DEFAULT_ENDPOINT;
  const samples = Number(process.env.PERF_SAMPLES ?? "5");
  const envCookie = process.env.PERF_SESSION_COOKIE ?? "";

  assertLocalTarget({ dynamoEndpoint, baseUrl });
  if (!Number.isInteger(samples) || samples < 1) {
    throw new Error("PERF_SAMPLES must be a positive integer");
  }
  const cookie =
    envCookie !== ""
      ? envCookie
      : await forgeSessionCookie(process.env.AUTH_SECRET, baseUrl);

  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const outDir = resolve(root, "temp/perf");
  const measured = readMeasured(resolve(outDir, "measured.json"));

  const rows: BaselineRow[] = [];
  const sizes: string[] = [];
  let anyFailed = false;
  for (const spec of routes(new Date())) {
    const url = `${baseUrl}${spec.path}${spec.query ? `?${spec.query}` : ""}`;
    const cold = await timeGet(url, cookie);
    const warm: Timed[] = [];
    for (let i = 0; i < samples; i += 1) warm.push(await timeGet(url, cookie));
    const s = summarise(warm.map((w) => w.ms));
    const m = measured[spec.measuredKey];
    const failed = [cold, ...warm].some(
      (t) => classifyStatus(t.status) === "failed",
    );
    anyFailed ||= failed;
    rows.push({
      route: spec.label,
      coldMs: cold.ms,
      warmMedianMs: s.median,
      warmP95Ms: s.p95,
      dynamoCalls: m ? m.dynamo : "n/a",
      litellmCalls: m ? m.litellm : "n/a",
      failed,
    });
    sizes.push(
      `| ${spec.label} | ${cold.status}${failed ? " FAILED" : ""} | ${cold.bytes} |`,
    );
  }

  const date = new Date().toISOString().slice(0, 10);
  const report = [
    `# Performance baseline ${date}`,
    "",
    `Target ${baseUrl}, ${samples} warm samples per route. Timings are reported, not asserted (Rule 60.24). "Cold" is the first request of this run; clear apps/dashboard/.next/cache before starting the server for a true cold read.`,
    ...(anyFailed
      ? [
          "",
          "**Some routes answered non-2xx (rows marked FAILED); their timings are not valid.**",
        ]
      : []),
    "DynamoDB and LiteLLM call columns come from temp/perf/measured.json (the call-budget suite, `CALL_BUDGET_REPORT`); `n/a` when absent.",
    "",
    renderMarkdownTable(rows),
    "## Large-dataset checks",
    "",
    "Reported, not asserted. The server's process memory is not visible from this script, so it reports response sizes (a proxy for the rows each route returns) and lists the checks that need a browser or the server process.",
    "",
    "| Route | Status | Response bytes |",
    "|---|---:|---:|",
    ...sizes,
    "",
    "Checks not measured here:",
    "- Paginated tables at 50 accounts x 90 days: open Users, Teams and Ranking in a browser on the large seed.",
    "- Chart render without lag: open Overview with a 90-day range and watch the performance panel.",
    "- Server memory: read the resident set of the `next start` process (for example `ps -o rss= -p <pid>`) before and after this run.",
    "- Per-day rollup entries in Next's data cache: see Design System - Caching Strategy (agent decision 2026-12-09).",
    "",
  ].join("\n");

  mkdirSync(outDir, { recursive: true });
  const file = resolve(outDir, `baseline-${date}.md`);
  writeFileSync(file, report);
  process.stdout.write(`Wrote ${file}\n`);
  if (anyFailed) {
    throw new Error("One or more routes answered non-2xx; see FAILED rows.");
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err: unknown) => {
    process.stderr.write(
      `${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
