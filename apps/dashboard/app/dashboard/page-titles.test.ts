import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_ITEMS } from "@/lib/nav";

// Source: Design System - Route-level states (unit UI1), T-UI1-4 (WCAG 2.4.2):
// every nav item's page sets its document title from lib/nav.ts. Page modules
// pull in server-only code, so this reads each page.tsx as text and asserts a
// metadata export that calls the shared `pageMetadata` helper (nav.ts).
const APP_DIR = join(__dirname, "..");

describe("every nav page sets its document title from lib/nav.ts (T-UI1-4)", () => {
  it.each(NAV_ITEMS.map((item) => [item.href] as const))(
    "%s exports metadata built by pageMetadata",
    (href) => {
      const file = join(
        APP_DIR,
        ...href.replace(/^\//, "").split("/"),
        "page.tsx",
      );
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(
        /export\s+(const\s+metadata\b|(async\s+)?function\s+generateMetadata\b)/,
      );
      expect(source).toMatch(/\bpageMetadata\(/);
    },
  );
});

// Source: Design System - Route-level states, "Document title" (unit UI1,
// blocker B2): a landed tab or a detail page uses its section's nav title, and
// Account (no rail item) is titled "Account". A layout-level export counts for
// the tabs. Pages are read as text for the reason above.
const METADATA_EXPORT =
  /export\s+(const\s+metadata\b|(async\s+)?function\s+generateMetadata\b)/;

function sources(...files: string[]): string {
  return files.map((f) => readFileSync(join(APP_DIR, f), "utf8")).join("\n");
}

describe("landed tabs and detail pages carry their section title (UI1 B2, Route-level states)", () => {
  it.each([
    [
      "a Settings tab",
      ["dashboard/settings/layout.tsx", "dashboard/settings/accounts/page.tsx"],
    ],
    [
      "a LiteLLM tab",
      [
        "dashboard/manage/litellm/layout.tsx",
        "dashboard/manage/litellm/[tab]/page.tsx",
      ],
    ],
    ["a team detail page", ["dashboard/teams/[id]/page.tsx"]],
    ["a department detail page", ["dashboard/departments/[id]/page.tsx"]],
    ["a manage team detail page", ["dashboard/manage/team/[teamId]/page.tsx"]],
    ["a manage user detail page", ["dashboard/manage/users/[oid]/page.tsx"]],
  ] as const)("%s exports metadata built by pageMetadata", (_name, files) => {
    const source = sources(...files);
    expect(source).toMatch(METADATA_EXPORT);
    expect(source).toMatch(/\bpageMetadata\(/);
  });

  it("Account exports metadata titled Account (Design System - Account Page)", () => {
    const source = sources("dashboard/account/page.tsx");
    expect(source).toMatch(METADATA_EXPORT);
    expect(source).toMatch(/["']Account["']/);
  });
});
