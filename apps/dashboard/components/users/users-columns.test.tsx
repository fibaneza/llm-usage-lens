import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Design System - RV-D2/RV-D3 (unit RV1 part 2b): an entity name never uses a
// break-anywhere rule (it shrinks the column to one character, D2/D3/D3b);
// whole words, a min width or truncate with a title. Rule 60.30.
const FILES = [
  "components/users/users-columns.tsx",
  "components/teams/teams-columns.tsx",
  "components/teams/TeamSections.tsx",
  "components/manage/users/detail/UserProfilePanel.tsx",
];

describe("entity cells never break mid-word (RV-D3)", () => {
  it.each(FILES)("%s has no overflow-wrap:anywhere or break-all", (file) => {
    const source = readFileSync(join(__dirname, "../..", file), "utf8");
    expect(source).not.toMatch(/overflow-wrap:anywhere/);
    expect(source).not.toMatch(/\bbreak-all\b/);
  });
});
