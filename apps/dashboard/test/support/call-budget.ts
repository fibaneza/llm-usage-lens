// Test-only call counter for the PERF units. Not imported by production code.
// Counts what ONE invocation sends: every DynamoDB command through
// `getDocumentClient()` (grouped by command constructor name) and every
// upstream LiteLLM request (grouped by "METHOD /path", the gateway's one
// choke point being `fetch` in lib/litellm/client.ts, retries included).
// Sequential use only: the spies are process-global, so two overlapping
// countCalls() calls would count each other's traffic and the first restore
// would drop the other's spy. Only fetches whose URL host matches the stored
// LiteLLM connection's base URL host (LITELLM#CONFIG / CONNECTION) are counted
// as LiteLLM; any other fetch passes through uncounted.
// Nothing outside the callback is counted: both spies are installed on entry
// and always restored.
//
// Source: implementation-phases - Performance and caching, T-PF0-1; Rule 60.24
// (counts are asserted, timings never).
import { vi } from "vitest";

import { GetCommand } from "@aws-sdk/lib-dynamodb";

import {
  LITELLM_CONFIG_PK,
  LITELLM_CONNECTION_SK,
} from "@/lib/data/litellm/keys";
import { getDocumentClient, getTableName } from "@/lib/dynamodb";

export type CallCounts = {
  dynamo: number;
  litellm: number;
  dynamoByCommand: Record<string, number>;
  litellmByOperation: Record<string, number>;
};

async function storedLiteLLMHost(): Promise<string | undefined> {
  const out = await getDocumentClient().send(
    new GetCommand({
      TableName: getTableName(),
      Key: { PK: LITELLM_CONFIG_PK, SK: LITELLM_CONNECTION_SK },
    }),
  );
  const baseUrl: unknown = out.Item?.baseUrl;
  return typeof baseUrl === "string" ? new URL(baseUrl).host : undefined;
}

function urlOf(input: RequestInfo | URL): URL {
  return new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
}

function operationOf(input: RequestInfo | URL, init?: RequestInit): string {
  return `${(init?.method ?? "GET").toUpperCase()} ${urlOf(input).pathname}`;
}

export async function countCalls<T>(
  run: () => Promise<T>,
): Promise<{ result: T; counts: CallCounts }> {
  const dynamoByCommand: Record<string, number> = {};
  const litellmByOperation: Record<string, number> = {};

  const litellmHost = await storedLiteLLMHost();
  const client = getDocumentClient();
  const originalSend = client.send.bind(client) as (c: unknown) => unknown;
  // vi.spyOn cannot type the SDK's overloaded `send`; the wrapper keeps the
  // original signature through one typed cast of the implementation.
  const countingSend = (command: object) => {
    const name = command.constructor.name;
    dynamoByCommand[name] = (dynamoByCommand[name] ?? 0) + 1;
    return originalSend(command);
  };
  const sendSpy = vi
    .spyOn(client, "send")
    .mockImplementation(countingSend as unknown as typeof client.send);

  const originalFetch = globalThis.fetch;
  const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (litellmHost !== undefined && urlOf(input).host === litellmHost) {
      const op = operationOf(input, init);
      litellmByOperation[op] = (litellmByOperation[op] ?? 0) + 1;
    }
    return originalFetch(input, init);
  });
  vi.stubGlobal("fetch", fetchSpy);

  try {
    const result = await run();
    return {
      result,
      counts: {
        dynamo: sum(dynamoByCommand),
        litellm: sum(litellmByOperation),
        dynamoByCommand,
        litellmByOperation,
      },
    };
  } finally {
    sendSpy.mockRestore();
    vi.stubGlobal("fetch", originalFetch);
  }
}

const sum = (m: Record<string, number>) =>
  Object.values(m).reduce((a, b) => a + b, 0);
