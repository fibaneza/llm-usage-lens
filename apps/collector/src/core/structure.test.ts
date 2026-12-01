import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// System Architecture - Collector code layout (Round 5, 2026-12-01), T-CL3:
// src/core/** is pure and imports no @aws-sdk/*; Rule 10.5 keeps the SDK at
// the adapters.
const coreDir = dirname(fileURLToPath(import.meta.url));

const SDK_REFERENCE =
  /(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)["']@aws-sdk\//;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("src/core structure (System Architecture - Collector code layout, T-CL3)", () => {
  it("the core directory exists", () => {
    expect(statSync(coreDir).isDirectory()).toBe(true);
  });

  it("the detector flags static, dynamic, side-effect and require imports of @aws-sdk/*", () => {
    const sdk = "@aws" + "-sdk"; // split so this file does not match itself
    for (const bad of [
      `import { STSClient } from "${sdk}/client-sts";`,
      `import type { X } from '${sdk}/client-bedrock';`,
      `const m = await import("${sdk}/client-cloudwatch");`,
      `import "${sdk}/client-sts";`,
      `const m = require("${sdk}/client-sts");`,
    ]) {
      expect(SDK_REFERENCE.test(bad), bad).toBe(true);
    }
    expect(SDK_REFERENCE.test('import { z } from "zod";')).toBe(false);
    expect(SDK_REFERENCE.test('import { a } from "../ports";')).toBe(false);
  });

  it("no file under src/core imports @aws-sdk/*", () => {
    const offenders = sourceFiles(coreDir).filter((file) =>
      SDK_REFERENCE.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
