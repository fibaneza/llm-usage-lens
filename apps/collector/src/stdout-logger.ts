import type { Logger } from "./ports";

// One JSON line per event on stdout: Lambda forwards stdout to the
// function's log group, and the local run prints the same shape. Fields are
// limited by LogFields (Rule 50.6, T-CL18).
export const stdoutLogger: Logger = {
  info: (event, fields) =>
    process.stdout.write(
      `${JSON.stringify({ level: "info", event, ...fields })}\n`,
    ),
  warn: (event, fields) =>
    process.stdout.write(
      `${JSON.stringify({ level: "warn", event, ...fields })}\n`,
    ),
};
