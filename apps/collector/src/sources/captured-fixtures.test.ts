import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CAPTURE_DIRS, CAPTURED_ROOT } from "../../test/support/captured";

// T-CL27 **S** (implementation plan 20261201): no fixture holds a real account
// id, an email outside example.com, a key, an IAM unique id, the permission-set
// name, or a prompt or response body. System Architecture - Captured data
// (sanitising; amended 2026-12-13), Rules 50.6 and 50.9. A security test: the
// whole matrix stays (Rule 60.24a).
const ALLOWED_ACCOUNTS = new Set([
  "000000000000",
  "123456789012",
  "111122223333",
]);
const files = CAPTURE_DIRS.flatMap((dir) =>
  readdirSync(join(CAPTURED_ROOT, dir))
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({
      id: `${dir}/${f}`,
      text: readFileSync(join(CAPTURED_ROOT, dir, f), "utf8"),
    })),
);

describe("T-CL27 captured fixtures hold nothing that identifies an account, person or prompt", () => {
  it("finds both captures and their files", () => {
    expect(files.length).toBeGreaterThanOrEqual(30);
  });

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: no real 12-digit account id",
    (_id, text) => {
      const ids = text.match(/(?<![0-9A-Za-z-])\d{12}(?![0-9A-Za-z-])/g) ?? [];
      expect(ids.filter((id) => !ALLOWED_ACCOUNTS.has(id))).toEqual([]);
    },
  );

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: no email outside example.com",
    (_id, text) => {
      const emails =
        text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
      expect(emails.filter((e) => !/@example\.com$/i.test(e))).toEqual([]);
    },
  );

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: no AWS access key id",
    (_id, text) => {
      expect(text.match(/\b(?:AKIA|ASIA)[A-Z0-9]{12,}\b/g) ?? []).toEqual([]);
    },
  );

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: every IAM unique id is a masked EXAMPLE placeholder",
    (_id, text) => {
      const ids =
        text.match(
          /\b(?:AROA|AIDA|AGPA|AIPA|ANPA|ANVA|ASCA|APKA)[A-Z0-9]{8,}\b/g,
        ) ?? [];
      expect(ids.filter((id) => !/^[A-Z]{4}EXAMPLE\d+$/.test(id))).toEqual([]);
    },
  );

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: every SSO role name is the placeholder",
    (_id, text) => {
      const roles = [
        ...text.matchAll(/AWSReservedSSO_([^"\\/\s]+?)_([0-9a-f]{16})/g),
      ];
      for (const [, name, hex] of roles) {
        expect(name).toMatch(/^permission-set-\d+$/);
        expect(hex).toBe("0000000000000000");
      }
    },
  );

  it.each(files.map((f) => [f.id, f.text] as const))(
    "%s: no prompt or response body key",
    (_id, text) => {
      const keys =
        text.match(
          /"(?:body|messages|prompt|completion|inputText|outputText|inputBody|outputBody)"\s*:/g,
        ) ?? [];
      expect(keys).toEqual([]);
    },
  );

  it("every invocation-log message is `[removed]` or a metadata record whose input and output bodies are `[removed]` (G9; Captured data body rule)", () => {
    for (const dir of CAPTURE_DIRS) {
      const pages = JSON.parse(
        readFileSync(
          join(CAPTURED_ROOT, dir, "logs-invocation-events.json"),
          "utf8",
        ),
      ) as { events: { message: string }[] }[];
      for (const event of pages.flatMap((p) => p.events)) {
        if (event.message === "[removed]") continue;
        const record = JSON.parse(event.message) as {
          input?: { inputBodyJson?: unknown };
          output?: { outputBodyJson?: unknown };
        };
        expect(record.input?.inputBodyJson ?? "[removed]").toBe("[removed]");
        expect(record.output?.outputBodyJson ?? "[removed]").toBe("[removed]");
      }
    }
  });
});
