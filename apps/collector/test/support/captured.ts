import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Test-only reader for the sanitised simulator captures (System Architecture -
// Captured data). Each file is an array of SDK response pages. No behaviour of
// the code under test lives here.
export const CAPTURED_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "captured",
);
export const CAPTURE_DIRS = ["20261212b", "20261213"] as const;

export function loadCaptured<T = Record<string, unknown>>(
  dir: (typeof CAPTURE_DIRS)[number],
  file: string,
): T[] {
  return JSON.parse(
    readFileSync(join(CAPTURED_ROOT, dir, file), "utf8"),
  ) as T[];
}

export type RecordedCall = { name: string; input: Record<string, unknown> };

// A fake SDK client: `handle` answers by command class name; every call is
// recorded. No network (Rule 60.24).
export function fakeClient(
  handle: (name: string, input: Record<string, unknown>) => unknown,
) {
  const calls: RecordedCall[] = [];
  return {
    calls,
    send: async (command: {
      constructor: { name: string };
      input: unknown;
    }) => {
      const call = {
        name: command.constructor.name,
        input: (command.input ?? {}) as Record<string, unknown>,
      };
      calls.push(call);
      return handle(call.name, call.input);
    },
  };
}
