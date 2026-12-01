import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// System Architecture - Captured data (Round 5, 2026-12-01), T-CL2: the
// capture tool issues only the listed read calls; Rule 10.5 (SDK imports).
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const captureDir = join(scriptsDir, "..", "src", "capture");

const ALLOWED: Record<string, readonly string[]> = {
  "@aws-sdk/client-cost-explorer": [
    "CostExplorerClient",
    "GetCostAndUsageCommand",
    "GetDimensionValuesCommand",
  ],
  "@aws-sdk/client-cloudwatch": [
    "CloudWatchClient",
    "ListMetricsCommand",
    "GetMetricDataCommand",
  ],
  "@aws-sdk/client-cloudtrail": [
    "CloudTrailClient",
    "LookupEventsCommand",
    "StartQueryCommand",
    "GetQueryResultsCommand",
  ],
  "@aws-sdk/client-cloudwatch-logs": [
    "CloudWatchLogsClient",
    "FilterLogEventsCommand",
  ],
  "@aws-sdk/client-bedrock": [
    "BedrockClient",
    "ListInferenceProfilesCommand",
    "ListTagsForResourceCommand",
  ],
  "@aws-sdk/client-sts": ["STSClient", "GetCallerIdentityCommand"],
};
const ALLOWED_COMMANDS = new Set(
  Object.values(ALLOWED)
    .flat()
    .filter((n) => n.endsWith("Command")),
);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

const files = [join(scriptsDir, "capture.ts"), ...sources(captureDir)];

type SdkImport = { pkg: string; names: string[]; typeOnly: boolean };

function sdkImports(text: string): SdkImport[] {
  const found: SdkImport[] = [];
  const re = /import\s+(type\s+)?([^;]*?)\s+from\s+["'](@aws-sdk\/[^"']+)["']/g;
  for (const m of text.matchAll(re)) {
    const braces = /\{([^}]*)\}/.exec(m[2] ?? "");
    const names = (braces?.[1] ?? m[2] ?? "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean)
      .map((n) => ({ raw: n, type: /^type\s/.test(n) }))
      .filter((n) => !n.type)
      .map((n) => n.raw.split(/\s+as\s+/)[0] ?? "");
    found.push({ pkg: m[3] ?? "", names, typeOnly: Boolean(m[1]) });
  }
  return found;
}

describe("capture tool imports (System Architecture - Captured data, T-CL2)", () => {
  it("scripts/capture.ts exists and imports the SDK", () => {
    const text = readFileSync(join(scriptsDir, "capture.ts"), "utf8");
    expect(sdkImports(text).length).toBeGreaterThan(0);
  });

  it("imports only the allowed client packages and the allowed names", () => {
    for (const file of files) {
      for (const imp of sdkImports(readFileSync(file, "utf8"))) {
        expect(Object.keys(ALLOWED), `${file}: ${imp.pkg}`).toContain(imp.pkg);
        if (imp.typeOnly) continue;
        for (const name of imp.names) {
          expect(ALLOWED[imp.pkg], `${file}: ${imp.pkg} -> ${name}`).toContain(
            name,
          );
        }
      }
    }
  });

  it("uses no dynamic import or require of the SDK", () => {
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /(?:import\s*\(|require\s*\()\s*["']@aws-sdk/,
      );
    }
  });

  it("names no *Command outside the allowlist, and no write verb except StartQueryCommand", () => {
    for (const file of files) {
      const commands = new Set(
        readFileSync(file, "utf8").match(/\b[A-Z][A-Za-z]+Command\b/g) ?? [],
      );
      for (const command of commands) {
        expect(ALLOWED_COMMANDS.has(command), `${file}: ${command}`).toBe(true);
        if (command !== "StartQueryCommand") {
          expect(command, file).not.toMatch(
            /^(Put|Create|Delete|Update|Tag|Untag|Start)/,
          );
        }
      }
    }
  });
});
