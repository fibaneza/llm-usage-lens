// Source: docs/specs/2026-05-15-system-architecture.md - "Collector code
// layout" (Partial failure): nextScheduledAt is the next UTC hour, and an
// instant exactly on the hour gives the following hour (T-CL16).
const HOUR_MS = 3_600_000;

export function nextScheduledAt(now: Date): string {
  return new Date(
    (Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS,
  ).toISOString();
}
