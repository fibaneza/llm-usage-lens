import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  checkOutDir,
  findRepoRoot,
  parseCaptureArgs,
  resolveSafeOutDir,
  runCapture,
} from "./capture";

// System Architecture - Captured data (Round 5, 2026-12-01), T-CL2: only the
// listed read calls, explicit profile and region, writes only under --out;
// T-CL1 / Rule 50.9: the real account id never reaches sanitised/, the
// manifest or the console. Every AWS client is a fake; nothing touches AWS.
const REAL_ID = "7".repeat(12);
const REAL_EMAIL = "jane@acme.example.org";
const OUT = "/cap/out";
const NOW = new Date("2026-12-01T10:30:00Z");

type Sent = { client: string; command: string; input: Record<string, unknown> };

const ALLOWED_BY_CLIENT: Record<string, readonly string[]> = {
  costExplorer: ["GetCostAndUsageCommand", "GetDimensionValuesCommand"],
  cloudWatch: ["ListMetricsCommand", "GetMetricDataCommand"],
  cloudTrail: [
    "LookupEventsCommand",
    "StartQueryCommand",
    "GetQueryResultsCommand",
  ],
  logs: ["FilterLogEventsCommand"],
  bedrock: ["ListInferenceProfilesCommand", "ListTagsForResourceCommand"],
  sts: ["GetCallerIdentityCommand"],
};

// Two pages: the first carries a token, the second none.
function page(
  key: string,
  token: unknown,
  pages: [Record<string, unknown>, Record<string, unknown>],
) {
  return token === undefined ? { ...pages[0], [key]: "next-1" } : pages[1];
}

function respond(
  name: string,
  input: Record<string, unknown>,
  evilName: string,
) {
  switch (name) {
    case "GetCostAndUsageCommand":
      return page("NextPageToken", input["NextPageToken"], [
        {
          ResultsByTime: [
            { Groups: [{ Keys: [REAL_ID, "USE1-InputTokens"] }] },
          ],
        },
        {
          ResultsByTime: [
            { Groups: [{ Keys: [REAL_ID, "USE1-OutputTokens"] }] },
          ],
        },
      ]);
    case "GetDimensionValuesCommand":
      return page("NextPageToken", input["NextPageToken"], [
        { DimensionValues: [{ Value: REAL_ID }] },
        { DimensionValues: [{ Value: "USE1-InputTokens" }] },
      ]);
    case "ListMetricsCommand":
      return page("NextToken", input["NextToken"], [
        {
          Metrics: [
            {
              Namespace: "AWS/Bedrock",
              MetricName: "InputTokenCount",
              Dimensions: [{ Name: "ModelId", Value: "anthropic.claude-x" }],
            },
          ],
        },
        {
          Metrics: [
            {
              Namespace: "AWS/Bedrock",
              MetricName: "OutputTokenCount",
              Dimensions: [{ Name: "ModelId", Value: "anthropic.claude-x" }],
            },
          ],
        },
      ]);
    case "GetMetricDataCommand":
      return page("NextToken", input["NextToken"], [
        { MetricDataResults: [{ Id: "m0", Values: [1] }] },
        { MetricDataResults: [{ Id: "m1", Values: [2] }] },
      ]);
    case "LookupEventsCommand":
      return page("NextToken", input["NextToken"], [
        {
          Events: [
            {
              EventId: "e1",
              Username: REAL_EMAIL,
              CloudTrailEvent: JSON.stringify({ recipientAccountId: REAL_ID }),
            },
          ],
        },
        { Events: [{ EventId: "e2", Username: REAL_EMAIL }] },
      ]);
    case "StartQueryCommand":
      return { QueryId: "q-1" };
    case "GetQueryResultsCommand":
      return page("NextToken", input["NextToken"], [
        {
          QueryStatus: "FINISHED",
          QueryResultRows: [[{ userIdentity: REAL_EMAIL }]],
        },
        { QueryStatus: "FINISHED", QueryResultRows: [] },
      ]);
    case "FilterLogEventsCommand":
      return page("nextToken", input["nextToken"], [
        { events: [{ eventId: "l1", message: "{}" }] },
        { events: [{ eventId: "l2", message: "{}" }] },
      ]);
    case "ListInferenceProfilesCommand":
      // Without typeEquals AWS lists SYSTEM_DEFINED profiles only, and they
      // take no tags (ListTagsForResource answers ValidationException).
      if (input["typeEquals"] !== "APPLICATION") {
        return {
          inferenceProfileSummaries: [
            {
              inferenceProfileName: "system-profile",
              inferenceProfileId: "us.anthropic.claude-haiku",
              inferenceProfileArn: `arn:aws:bedrock:us-east-1:${REAL_ID}:inference-profile/us.anthropic.claude-haiku`,
              type: "SYSTEM_DEFINED",
            },
          ],
        };
      }
      return page("nextToken", input["nextToken"], [
        {
          inferenceProfileSummaries: [
            {
              inferenceProfileName: "profile-a",
              inferenceProfileId: "pa",
              inferenceProfileArn: `arn:aws:bedrock:us-east-1:${REAL_ID}:inference-profile/pa`,
            },
          ],
        },
        {
          inferenceProfileSummaries: [
            {
              inferenceProfileName: evilName,
              inferenceProfileId: evilName,
              inferenceProfileArn: `arn:aws:bedrock:us-east-1:${REAL_ID}:inference-profile/pb`,
            },
          ],
        },
      ]);
    case "ListTagsForResourceCommand":
      if (String(input["resourceARN"]).includes("us.anthropic")) {
        throw Object.assign(new Error("system-defined"), {
          name: "ValidationException",
        });
      }
      return { tags: [{ key: "service", value: "billing" }] };
    case "GetCallerIdentityCommand":
      return {
        Account: REAL_ID,
        Arn: `arn:aws:sts::${REAL_ID}:assumed-role/AWSReservedSSO_Dev_abc/${REAL_EMAIL}`,
        UserId: "uid",
      };
    default:
      throw new Error(`unexpected command ${name}`);
  }
}

function setup(evilName = "profile-b") {
  const sent: Sent[] = [];
  const writes: { path: string; data: string }[] = [];
  const fakeClient = (client: string) => ({
    send: vi.fn(
      async (command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) => {
        sent.push({
          client,
          command: command.constructor.name,
          input: command.input,
        });
        return respond(command.constructor.name, command.input, evilName);
      },
    ),
  });
  const clients = {
    costExplorer: fakeClient("costExplorer"),
    cloudWatch: fakeClient("cloudWatch"),
    cloudTrail: fakeClient("cloudTrail"),
    logs: fakeClient("logs"),
    bedrock: fakeClient("bedrock"),
    sts: fakeClient("sts"),
  };
  const deps = {
    clients,
    writeFile: vi.fn(async (path: string, data: string) => {
      writes.push({ path, data: String(data) });
    }),
    now: () => NOW,
  };
  return { sent, writes, deps };
}

const baseOptions = {
  profile: "sim",
  region: "us-east-1",
  days: 2,
  out: OUT,
  eventDataStore: undefined,
  logGroup: undefined,
};

const of = (sent: Sent[], command: string) =>
  sent.filter((s) => s.command === command);

describe("parseCaptureArgs (System Architecture - Captured data, T-CL2)", () => {
  const ok = ["--profile", "sim", "--region", "us-east-1", "--out", "/cap/out"];

  it("parses profile, region and out, with days defaulting to 2 and the optionals absent", () => {
    const o = parseCaptureArgs(ok);
    expect(o).toMatchObject({
      profile: "sim",
      region: "us-east-1",
      out: "/cap/out",
      days: 2,
    });
    expect(o.eventDataStore).toBeUndefined();
    expect(o.logGroup).toBeUndefined();
  });

  it("parses --days, --event-data-store and --log-group", () => {
    expect(
      parseCaptureArgs([
        ...ok,
        "--days",
        "5",
        "--event-data-store",
        "eds-1",
        "--log-group",
        "/bedrock/inv",
      ]),
    ).toMatchObject({
      days: 5,
      eventDataStore: "eds-1",
      logGroup: "/bedrock/inv",
    });
  });

  it.each([
    ["no profile", ["--region", "us-east-1", "--out", "/cap/out"]],
    ["no region", ["--profile", "sim", "--out", "/cap/out"]],
    ["no out", ["--profile", "sim", "--region", "us-east-1"]],
    [
      "empty profile value",
      ["--profile", "", "--region", "us-east-1", "--out", "/cap/out"],
    ],
    [
      "profile without value",
      ["--region", "us-east-1", "--out", "/cap/out", "--profile"],
    ],
    ["days zero", [...ok, "--days", "0"]],
    ["days negative", [...ok, "--days", "-1"]],
    ["days fractional", [...ok, "--days", "1.5"]],
    ["days not a number", [...ok, "--days", "abc"]],
    ["unknown flag", [...ok, "--delete-everything", "yes"]],
    [
      "out with a .. segment",
      ["--profile", "sim", "--region", "us-east-1", "--out", "/cap/../etc"],
    ],
  ])("refuses %s", (_label, argv) => {
    expect(() => parseCaptureArgs(argv)).toThrow();
  });
});

describe("runCapture (System Architecture - Captured data, T-CL2)", () => {
  let printed: string[];

  beforeEach(() => {
    printed = [];
    const record = (...args: unknown[]) => {
      printed.push(
        args
          .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
          .join(" "),
      );
    };
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation(record);
    }
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      record(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends only the listed read commands, each to its own client, and no Lake query or log read by default", async () => {
    const { sent, deps } = setup();
    await runCapture(baseOptions, deps);
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) {
      expect(
        ALLOWED_BY_CLIENT[s.client],
        `${s.client}: ${s.command}`,
      ).toContain(s.command);
    }
    for (const must of [
      "GetCostAndUsageCommand",
      "GetDimensionValuesCommand",
      "ListMetricsCommand",
      "GetMetricDataCommand",
      "LookupEventsCommand",
      "ListInferenceProfilesCommand",
      "ListTagsForResourceCommand",
      "GetCallerIdentityCommand",
    ]) {
      expect(of(sent, must).length, must).toBeGreaterThan(0);
    }
    for (const never of [
      "StartQueryCommand",
      "GetQueryResultsCommand",
      "FilterLogEventsCommand",
    ]) {
      expect(of(sent, never), never).toHaveLength(0);
    }
  });

  it("runs the CloudTrail Lake query only with --event-data-store, and FilterLogEvents only with --log-group", async () => {
    const withStore = setup();
    await runCapture(
      { ...baseOptions, eventDataStore: "eds-1" },
      withStore.deps,
    );
    expect(of(withStore.sent, "StartQueryCommand")).toHaveLength(1);
    expect(
      of(withStore.sent, "GetQueryResultsCommand").length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      of(withStore.sent, "GetQueryResultsCommand")[0]?.input["QueryId"],
    ).toBe("q-1");
    expect(of(withStore.sent, "FilterLogEventsCommand")).toHaveLength(0);

    const withLogs = setup();
    await runCapture(
      { ...baseOptions, logGroup: "/bedrock/inv" },
      withLogs.deps,
    );
    expect(
      of(withLogs.sent, "FilterLogEventsCommand").length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      of(withLogs.sent, "FilterLogEventsCommand")[0]?.input["logGroupName"],
    ).toBe("/bedrock/inv");
    expect(of(withLogs.sent, "StartQueryCommand")).toHaveLength(0);
  });

  // System Architecture — Captured data (amended 2026-12-12, CL4 capture run):
  // system-defined profiles are listed but never tagged; the simulator's
  // application profiles are listed with typeEquals APPLICATION and tagged.
  it("lists application inference profiles separately and tags only those", async () => {
    const { sent, deps, writes } = setup();
    await runCapture(baseOptions, deps);
    const lists = of(sent, "ListInferenceProfilesCommand");
    expect(lists.some((c) => c.input["typeEquals"] === "APPLICATION")).toBe(
      true,
    );
    expect(lists.some((c) => c.input["typeEquals"] === undefined)).toBe(true);
    const tagged = of(sent, "ListTagsForResourceCommand").map((c) =>
      String(c.input["resourceARN"]),
    );
    expect(tagged).toHaveLength(2);
    expect(tagged.every((arn) => !arn.includes("us.anthropic"))).toBe(true);
    const names = writes.map((w) => w.path);
    expect(
      names.some((n) =>
        n.endsWith("bedrock-list-application-inference-profiles.json"),
      ),
    ).toBe(true);
    expect(names.some((n) => n.endsWith("manifest.json"))).toBe(true);
  });

  it("follows pagination tokens until absent", async () => {
    const { sent, deps } = setup();
    await runCapture(
      { ...baseOptions, eventDataStore: "eds-1", logGroup: "/bedrock/inv" },
      deps,
    );
    const tokenKey: Record<string, string> = {
      GetCostAndUsageCommand: "NextPageToken",
      GetDimensionValuesCommand: "NextPageToken",
      ListMetricsCommand: "NextToken",
      LookupEventsCommand: "NextToken",
      GetQueryResultsCommand: "NextToken",
      FilterLogEventsCommand: "nextToken",
      ListInferenceProfilesCommand: "nextToken",
    };
    for (const [command, key] of Object.entries(tokenKey)) {
      const calls = of(sent, command);
      expect(
        calls.some((c) => c.input[key] === "next-1"),
        `${command} second page`,
      ).toBe(true);
      expect(
        calls.every(
          (c) => c.input[key] === undefined || c.input[key] === "next-1",
        ),
        command,
      ).toBe(true);
    }
    expect(of(sent, "ListTagsForResourceCommand")).toHaveLength(2);
    expect(of(sent, "GetMetricDataCommand").length).toBeGreaterThanOrEqual(1);
  });

  it("derives the time window from --days and now in UTC days (end exclusive)", async () => {
    for (const now of [
      "2026-12-01T00:15:00Z",
      "2026-12-01T10:30:00Z",
      "2026-12-01T23:59:59Z",
    ]) {
      const { sent, deps } = setup();
      await runCapture(
        { ...baseOptions, days: 2 },
        { ...deps, now: () => new Date(now) },
      );
      const cost = of(sent, "GetCostAndUsageCommand")[0];
      expect(cost?.input["TimePeriod"], now).toEqual({
        Start: "2026-11-29",
        End: "2026-12-01",
      });
      const lookup = of(sent, "LookupEventsCommand")[0];
      expect(new Date(lookup?.input["StartTime"] as Date).toISOString()).toBe(
        "2026-11-29T00:00:00.000Z",
      );
      expect(new Date(lookup?.input["EndTime"] as Date).toISOString()).toBe(
        "2026-12-01T00:00:00.000Z",
      );
    }
    const { sent, deps } = setup();
    await runCapture({ ...baseOptions, days: 7 }, deps);
    expect(of(sent, "GetCostAndUsageCommand")[0]?.input["TimePeriod"]).toEqual({
      Start: "2026-11-24",
      End: "2026-12-01",
    });
  });

  it("writes only under <out>/raw/, <out>/sanitised/ and <out>/manifest.json", async () => {
    const { writes, deps } = setup();
    await runCapture(baseOptions, deps);
    expect(writes.length).toBeGreaterThan(0);
    for (const { path } of writes) {
      const ok =
        path.startsWith(`${OUT}/raw/`) ||
        path.startsWith(`${OUT}/sanitised/`) ||
        path === `${OUT}/manifest.json`;
      expect(ok, path).toBe(true);
      expect(path).not.toContain("..");
    }
    expect(writes.some((w) => w.path === `${OUT}/manifest.json`)).toBe(true);
  });

  it("never writes outside --out when a name from the data tries to escape", async () => {
    const { writes, deps } = setup("../../evil");
    await runCapture(baseOptions, deps).catch(() => undefined);
    const root = resolve(OUT) + sep;
    for (const { path } of writes) {
      expect(resolve(path).startsWith(root), path).toBe(true);
    }
  });

  it("writes a sanitised copy of every raw answer with the same file name", async () => {
    const { writes, deps } = setup();
    await runCapture(baseOptions, deps);
    const names = (dir: string) =>
      writes
        .filter((w) => w.path.startsWith(dir))
        .map((w) => w.path.slice(dir.length))
        .sort();
    expect(names(`${OUT}/raw/`).length).toBeGreaterThan(0);
    expect(names(`${OUT}/sanitised/`)).toEqual(names(`${OUT}/raw/`));
    const raw = writes
      .filter((w) => w.path.startsWith(`${OUT}/raw/`))
      .map((w) => w.data)
      .join("\n");
    expect(raw).toContain(REAL_ID);
  });

  it("keeps the real account id and email out of sanitised/, the manifest and the console", async () => {
    const { writes, deps } = setup();
    await runCapture(
      { ...baseOptions, eventDataStore: "eds-1", logGroup: "/bedrock/inv" },
      deps,
    );
    const clean = writes.filter((w) => !w.path.startsWith(`${OUT}/raw/`));
    expect(clean.length).toBeGreaterThan(1);
    for (const { path, data } of clean) {
      expect(data, path).not.toContain(REAL_ID);
      expect(data, path).not.toContain(REAL_EMAIL);
    }
    expect(clean.map((w) => w.data).join("\n")).toContain("123456789012");
    for (const line of printed) {
      expect(line).not.toContain(REAL_ID);
      expect(line).not.toContain(REAL_EMAIL);
    }
  });

  it("writes a manifest with the tool version, region, calls made and the injected date", async () => {
    const { sent, writes, deps } = setup();
    await runCapture({ ...baseOptions, eventDataStore: "eds-1" }, deps);
    const manifest = JSON.parse(
      writes.find((w) => w.path === `${OUT}/manifest.json`)?.data ?? "{}",
    );
    expect(typeof manifest.toolVersion).toBe("string");
    expect(manifest.toolVersion.length).toBeGreaterThan(0);
    expect(manifest.region).toBe("us-east-1");
    expect(manifest.capturedAt).toBe(NOW.toISOString());
    expect(new Set(manifest.calls)).toEqual(
      new Set(sent.map((s) => s.command)),
    );
  });
});

// System Architecture - Captured data, T-CL2; Rule 50.9: raw captures stay
// under the repository-root temp/ (the only root-level gitignored folder), so
// an --out inside the repo but outside <root>/temp is refused.
describe("checkOutDir", () => {
  const MSG = /under the repository's temp\/ folder/;
  const ROOT = resolve(join(tmpdir(), "cl1-fake-repo"));

  it("accepts a folder under <root>/temp (Captured data, T-CL2)", () => {
    const out = join(ROOT, "temp", "run-1", "cap");
    expect(checkOutDir(out, ROOT)).toBe(out);
  });

  it("accepts <root>/temp itself (Captured data, T-CL2)", () => {
    const out = join(ROOT, "temp");
    expect(checkOutDir(out, ROOT)).toBe(out);
  });

  it("refuses a nested temp such as apps/collector/temp/x, which is not gitignored (T-CL2; Rule 50.9)", () => {
    expect(() =>
      checkOutDir(join(ROOT, "apps", "collector", "temp", "x"), ROOT),
    ).toThrow(MSG);
  });

  it("refuses a folder directly under the repo root (T-CL2; Rule 50.9)", () => {
    expect(() => checkOutDir(join(ROOT, "x"), ROOT)).toThrow(MSG);
  });

  it("refuses the repo root itself (T-CL2; Rule 50.9)", () => {
    expect(() => checkOutDir(ROOT, ROOT)).toThrow(MSG);
  });

  it("refuses the prefix trick <root>/temporary (T-CL2; Rule 50.9)", () => {
    expect(() => checkOutDir(join(ROOT, "temporary"), ROOT)).toThrow(MSG);
  });

  it("refuses a path that escapes temp/ through .. (T-CL2; Rule 50.9)", () => {
    expect(() =>
      checkOutDir(join(ROOT, "temp", "..", "apps", "x"), ROOT),
    ).toThrow(MSG);
  });

  it("allows an --out outside the repository (Captured data)", () => {
    const out = join(tmpdir(), "elsewhere-cl1");
    expect(checkOutDir(out, ROOT)).toBe(resolve(out));
  });

  // Coordinator ruling on Captured data, T-CL2; Rule 50.9: outside the repo
  // only an absolute argument is accepted, so a relative path cannot drift.
  const ABS_MSG = /must be an absolute path/;

  it("refuses a relative --out that resolves outside the repository (T-CL2; Rule 50.9)", () => {
    const rel = relative(
      process.cwd(),
      join(tmpdir(), "elsewhere-cl1-relative"),
    );
    expect(() => checkOutDir(rel, ROOT)).toThrow(ABS_MSG);
  });

  it("refuses a relative --out when not inside a repository (T-CL2; Rule 50.9)", () => {
    const rel = relative(process.cwd(), join(tmpdir(), "no-repo-relative"));
    expect(() => checkOutDir(rel, null)).toThrow(ABS_MSG);
  });

  it("allows any --out when not inside a repository (Captured data)", () => {
    const out = join(tmpdir(), "no-repo", "cap");
    expect(checkOutDir(out, null)).toBe(resolve(out));
  });
});

// Review round 1 nit, Captured data, T-CL2; Rule 50.6: a bad argument names the
// failing option, never the value (a pasted secret must not reach the console).
describe("parseCaptureArgs - bad argument message (T-CL2; Rule 50.6)", () => {
  const base = [
    "--profile",
    "sim",
    "--region",
    "us-east-1",
    "--out",
    "/cap/out",
  ];
  const secretLike = `AKIA${"Q".repeat(16)}!`;

  it.each([
    ["--days", [...base, "--days", "0"]],
    ["--profile", ["--region", "us-east-1", "--out", "/cap/out"]],
    ["--event-data-store", [...base, "--event-data-store", secretLike]],
    [
      "--out",
      [
        "--profile",
        "sim",
        "--region",
        "us-east-1",
        "--out",
        `/cap/../${secretLike}`,
      ],
    ],
  ])("lists %s in the message and no supplied value", (flag, argv) => {
    let message = "";
    try {
      parseCaptureArgs(argv);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(flag);
    expect(message).not.toContain(secretLike);
    expect(message).not.toContain("Q".repeat(16));
  });
});

// Review round 1 B4, Captured data, T-CL2; Rule 50.9: a symlink under temp/
// must not lead --out into a tracked folder; the nearest existing ancestor is
// resolved with realpath. The fake root is passed unresolved (macOS /var is a
// symlink to /private/var) so both sides must be compared as real paths.
describe("resolveSafeOutDir (B4; T-CL2; Rule 50.9)", () => {
  const MSG = /under the repository's temp\/ folder/;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "cl1-symlink-"));
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "temp", "real"), { recursive: true });
    await mkdir(join(root, "apps"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("refuses an --out below a symlink in temp/ that points at a tracked folder", async () => {
    await symlink(join(root, "apps"), join(root, "temp", "link"));
    await expect(
      resolveSafeOutDir(join(root, "temp", "link", "run"), root),
    ).rejects.toThrow(MSG);
  });

  it("refuses the symlink itself when it points at a tracked folder", async () => {
    await symlink(join(root, "apps"), join(root, "temp", "link"));
    await expect(
      resolveSafeOutDir(join(root, "temp", "link"), root),
    ).rejects.toThrow(MSG);
  });

  it("refuses the same when the repository root is given as its real path", async () => {
    const real = await realpath(root);
    await symlink(join(real, "apps"), join(real, "temp", "link"));
    await expect(
      resolveSafeOutDir(join(real, "temp", "link", "deeper", "run"), real),
    ).rejects.toThrow(MSG);
  });

  it("allows a symlink in temp/ that points to another place under temp/", async () => {
    await symlink(join(root, "temp", "real"), join(root, "temp", "link2"));
    const out = join(root, "temp", "link2", "run");
    const got = await resolveSafeOutDir(out, root);
    expect(typeof got).toBe("string");
    expect(got.endsWith(`${sep}run`)).toBe(true);
  });

  it("allows a plain, not yet existing folder under temp/", async () => {
    const got = await resolveSafeOutDir(join(root, "temp", "a", "b"), root);
    expect(got.endsWith(join("temp", "a", "b"))).toBe(true);
  });

  it("keeps the lexical refusals: a tracked folder and a relative path outside the repository", async () => {
    await expect(
      resolveSafeOutDir(join(root, "apps", "x"), root),
    ).rejects.toThrow(MSG);
    await expect(
      resolveSafeOutDir(
        relative(process.cwd(), join(tmpdir(), "cl1-rel")),
        root,
      ),
    ).rejects.toThrow(/must be an absolute path/);
  });
});

describe("findRepoRoot", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "cl1-root-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  // Worktrees keep .git as a file, so both forms count (Captured data, Rule 50.9).
  it("returns the nearest ancestor holding a .git directory or a .git file", async () => {
    const outer = join(base, "outer");
    const inner = join(outer, "inner");
    const deep = join(inner, "a", "b");
    await mkdir(join(outer, ".git"), { recursive: true });
    await mkdir(deep, { recursive: true });
    expect(findRepoRoot(deep)).toBe(outer);

    await writeFile(join(inner, ".git"), "gitdir: /elsewhere\n");
    expect(findRepoRoot(deep)).toBe(inner);
  });

  it("returns null when no ancestor holds .git (Captured data)", async () => {
    // A real repo may sit above tmpdir only in unusual setups; tmpdir has none.
    const dir = join(base, "plain");
    await mkdir(dir, { recursive: true });
    expect(findRepoRoot(dir)).toBeNull();
  });
});
