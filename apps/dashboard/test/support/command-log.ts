// Test-only recorder of the DynamoDB commands ONE invocation sends, with their
// inputs (call-budget.ts only counts by command name). Not imported by
// production code. Sequential use only: the spy is process-global.
// Source: implementation-phases - Performance and caching, T-PF1-3, T-PF1-4,
// T-PF1-6 (which item a command reads, and in what order).
import { vi } from "vitest";

import { getDocumentClient } from "@/lib/dynamodb";

export type LoggedCommand = {
  name: string;
  input: Record<string, unknown>;
};

export async function recordCommands<T>(
  run: () => Promise<T>,
): Promise<{ result: T; commands: LoggedCommand[] }> {
  const commands: LoggedCommand[] = [];
  const client = getDocumentClient();
  const originalSend = client.send.bind(client) as (c: unknown) => unknown;
  const spy = vi.spyOn(client, "send").mockImplementation(((
    command: object,
  ) => {
    commands.push({
      name: command.constructor.name,
      input: (command as { input: Record<string, unknown> }).input,
    });
    return originalSend(command);
  }) as unknown as typeof client.send);
  try {
    return { result: await run(), commands };
  } finally {
    spy.mockRestore();
  }
}

// The partition key a Get/Query command targets, when it has one.
export function partitionOf(command: LoggedCommand): string | undefined {
  const key = command.input.Key as { PK?: string } | undefined;
  if (key?.PK !== undefined) return key.PK;
  const values = command.input.ExpressionAttributeValues as
    | Record<string, unknown>
    | undefined;
  const pk = values?.[":pk"];
  return typeof pk === "string" ? pk : undefined;
}
