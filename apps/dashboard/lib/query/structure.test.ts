import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

// Source: implementation-phases — Performance and caching, T-PF2-1; Design
// System — Caching Strategy ("Query keys come from one factory
// (`lib/query/keys.ts`) with a `queryOptions` object per resource; hooks,
// prefetch and invalidation share it, so an invalidation cannot miss a query
// through a mistyped key"). Reads source files, so `--changed` misses it: run
// it by path.
const ROOT = join(__dirname, "..", "..");
const SCANNED = ["components", "app", "lib", "hooks"];
const FACTORY = join("lib", "query", "keys.ts");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

const files = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir))).filter(
  (path) => relative(ROOT, path) !== FACTORY,
);

function offenders(pattern: RegExp): string[] {
  return files.flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(pattern)].map(
      (m) =>
        `${relative(ROOT, path).split(sep).join("/")}: ${m[0].replace(/\s+/g, " ")}`,
    );
  });
}

describe("query keys come from lib/query/keys.ts (T-PF2-1)", () => {
  it("finds the source files to scan", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("T-PF2-1: no queryKey is an inline array literal", () => {
    expect(offenders(/queryKey\s*:\s*\[/g)).toEqual([]);
  });

  // Reviewer B4: a literal that starts on the next line or sits in a
  // conditional (`queryKey: cond ? ["a"] : ["b"]`) escapes the check above.
  // The scan spans newlines up to the end of the property (a `,` or `}` that
  // is not inside the literal), so any array literal that starts with a string
  // in the value is caught.
  it("T-PF2-1: no queryKey value contains an array literal, across lines or in a conditional", () => {
    expect(offenders(/queryKey\s*:[^,}]*?\[\s*["'`]/g)).toEqual([]);
  });

  it("T-PF2-1: no queryKey is a local variable or module constant (the key is a factory call)", () => {
    // `queryKey: key`, `queryKey: RULES_KEY`; a call or member access such as
    // `queryKey: queryKeys.access.all` has a `.` or `(` after the name.
    expect(offenders(/queryKey\s*:\s*[A-Za-z_$][\w$]*\s*[,}\n]/g)).toEqual([]);
  });

  it("T-PF2-1: no module-level SCREAMING_CASE *_KEY array stands in for the factory", () => {
    expect(offenders(/\bconst\s+[A-Z][A-Z0-9_]*_KEYS?\s*=\s*\[/g)).toEqual([]);
  });
});
