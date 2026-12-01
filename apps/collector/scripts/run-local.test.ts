import { describe, expect, it, vi } from "vitest";

import { assertLocalEndpoint, runLocal } from "./run-local";

// System Architecture - Collector code layout (scripts/run-local.ts: "a local
// run into DynamoDB Local", never deployed); Rule 50.1 (scripts target
// DynamoDB Local only; twin of scripts/lib/dynamodb-local.ts isLocalEndpoint).
const REMOTE = [
  ["a regional AWS endpoint", "https://dynamodb.ap-southeast-2.amazonaws.com"],
  ["a lookalike host", "http://localhost.evil.example.com:8000"],
  ["not a URL", "not a url"],
  ["an empty string", ""],
];

describe("assertLocalEndpoint (Rule 50.1)", () => {
  it.each([
    ["localhost", "http://localhost:8000"],
    ["127.0.0.1", "http://127.0.0.1:8010"],
    ["[::1]", "http://[::1]:8000"],
    ["dynamodb-local", "http://dynamodb-local:8000"],
  ])("accepts %s", (_label, endpoint) => {
    expect(() => assertLocalEndpoint(endpoint)).not.toThrow();
  });

  it.each(REMOTE)("refuses %s", (_label, endpoint) => {
    expect(() => assertLocalEndpoint(endpoint)).toThrow(/local/i);
  });
});

describe("runLocal - the endpoint guard runs before any client or write", () => {
  it.each(REMOTE)(
    "rejects %s without creating a DynamoDB client",
    async (_label, endpoint) => {
      const createClient = vi.fn();
      await expect(
        runLocal(
          {
            DYNAMODB_ENDPOINT: endpoint,
            DYNAMODB_TABLE_NAME: "bedrock-usage",
          },
          { createClient },
        ),
      ).rejects.toThrow(/local/i);
      expect(createClient).not.toHaveBeenCalled();
    },
  );
});
