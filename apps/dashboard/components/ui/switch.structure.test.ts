import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

// Source: Design System - Route-level states (unit UI1), T-UI1-7: every
// role="switch" control is the Switch of components/ui/; no component builds
// its own.
const DASHBOARD = join(__dirname, "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe('role="switch" lives only in components/ui/switch.tsx (T-UI1-7)', () => {
  it("no other component or app file declares it", () => {
    const offenders = [
      ...walk(join(DASHBOARD, "components")),
      ...walk(join(DASHBOARD, "app")),
    ]
      .filter(
        (f) => /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f),
      )
      .map((f) => relative(DASHBOARD, f).split(sep).join("/"))
      .filter((f) => f !== "components/ui/switch.tsx")
      .filter((f) =>
        /role=(["']|\{["'])switch/.test(
          readFileSync(join(DASHBOARD, f), "utf8"),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
