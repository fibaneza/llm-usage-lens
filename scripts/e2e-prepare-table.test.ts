import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { E2E_TABLE } from "../apps/dashboard/e2e/support/constants";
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
