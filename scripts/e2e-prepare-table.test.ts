import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  E2E_TABLE,
  e2eDynamoEndpoint,
} from "../apps/dashboard/e2e/support/constants";
import { e2ePrepareTarget } from "./e2e-prepare-table";

// Testing guide - E2E table: ET-D4 (the CLI prepares exactly E2E_TABLE, local
// endpoints only; `pnpm dev` and `db:*` keep the default table).
describe("e2ePrepareTarget (ET-D4)", () => {
  it("always names E2E_TABLE, whatever DYNAMODB_TABLE_NAME says", () => {
    const target = e2ePrepareTarget({
      DYNAMODB_TABLE_NAME: "bedrock-usage",
      DYNAMODB_ENDPOINT: "http://localhost:8010",
    });
    expect(target.tableName).toBe(E2E_TABLE);
    expect(target.endpoint).toBe("http://localhost:8010");
  });

  it("falls back to DynamoDB Local on :8000 when no endpoint is set", () => {
    expect(e2ePrepareTarget({}).endpoint).toBe("http://localhost:8000");
  });
});

// Testing guide - E2E table: ET-D9 (T-FU1-2). The webServer pin, the prepare
// step and the three e2e-*-seed fixtures all resolve the endpoint through the
// one function, so an empty or unset shell value is :8000 everywhere and a
// non-empty one is followed everywhere.
describe("e2eDynamoEndpoint (ET-D9, T-FU1-2)", () => {
  it.each([
    ["unset", {}, "http://localhost:8000"],
    ["empty", { DYNAMODB_ENDPOINT: "" }, "http://localhost:8000"],
    [
      "a local port",
      { DYNAMODB_ENDPOINT: "http://localhost:8010" },
      "http://localhost:8010",
    ],
    [
      "a loopback address",
      { DYNAMODB_ENDPOINT: "http://127.0.0.1:8010" },
      "http://127.0.0.1:8010",
    ],
  ])("%s", (_name, env, expected) => {
    expect(e2eDynamoEndpoint(env)).toBe(expected);
  });

  // QW2 (FU1 review; Rule 50.1): a direct `playwright test` must never reach
  // a non-local table, so a non-local shell endpoint throws.
  it.each([
    "https://dynamodb.ap-southeast-2.amazonaws.com",
    "http://dynamodb.example.com:8000",
  ])("refuses the non-local endpoint %s", (endpoint) => {
    expect(() => e2eDynamoEndpoint({ DYNAMODB_ENDPOINT: endpoint })).toThrow();
  });

  it("e2ePrepareTarget uses it, and the table is always E2E_TABLE", () => {
    for (const env of [
      {},
      { DYNAMODB_ENDPOINT: "" },
      { DYNAMODB_ENDPOINT: "http://localhost:8010", DYNAMODB_TABLE_NAME: "x" },
    ]) {
      expect(e2ePrepareTarget(env)).toEqual({
        endpoint: e2eDynamoEndpoint(env),
        tableName: E2E_TABLE,
      });
    }
  });
});

// @next/env is a dependency of apps/dashboard only.
const { loadEnvConfig, resetEnv } = createRequire(
  join(__dirname, "..", "apps", "dashboard", "package.json"),
)("@next/env") as typeof import("@next/env");

// ET-D9 guard: the runner relies on Next's env loader leaving a name that is
// already in process.env alone, "" included. If a Next upgrade starts filling
// "" from a .env file, the pins in playwright.config.ts stop holding. Fake
// values only; the real .env files are never read.
describe("Next env loader keeps pinned values (ET-D9, T-FU1-2)", () => {
  const PINNED = [
    "AUTH_MICROSOFT_ENTRA_ID_ID",
    "AWS_PROFILE",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "NEXT_PUBLIC_BASE_PATH",
    "DYNAMODB_ENDPOINT",
    "DYNAMODB_TABLE_NAME",
  ] as const;
  const saved = new Map<string, string | undefined>();
  let dir = "";

  afterEach(() => {
    for (const name of PINNED) {
      const before = saved.get(name);
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
    saved.clear();
    resetEnv();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function load(values: Record<(typeof PINNED)[number], string>) {
    dir = mkdtempSync(join(tmpdir(), "e2e-env-"));
    writeFileSync(
      join(dir, ".env.local"),
      PINNED.map((n) => `${n}=from-file-${n}`).join("\n"),
    );
    for (const name of PINNED) {
      saved.set(name, process.env[name]);
      process.env[name] = values[name];
    }
    loadEnvConfig(dir, true);
  }

  it("a name set to the empty string stays empty", () => {
    load(Object.fromEntries(PINNED.map((n) => [n, ""])) as never);
    for (const name of PINNED) expect(process.env[name], name).toBe("");
  });

  it("a name set to a non-empty value keeps it", () => {
    const values = Object.fromEntries(
      PINNED.map((n) => [n, `pinned-${n}`]),
    ) as Record<(typeof PINNED)[number], string>;
    load(values);
    for (const name of PINNED)
      expect(process.env[name], name).toBe(values[name]);
  });
});

describe("e2e-prepare-table CLI (ET-D4)", () => {
  it("against a non-local DYNAMODB_ENDPOINT exits non-zero, saying non-local, without a call", () => {
    const root = join(__dirname, "..");
    const result = spawnSync(
      join(root, "node_modules", ".bin", "tsx"),
      [join(__dirname, "e2e-prepare-table.ts")],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          DYNAMODB_ENDPOINT: "https://dynamodb.example.invalid",
        },
        timeout: 60_000,
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/non-local/i);
  });
});
