import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// Design System spec - Accessibility audit (unit P5A), T-P5A4: focus rings are
// visible, at least 2px and 3:1 (`--color-focus-ring`, never the translucent
// `--color-ring`), appear on keyboard focus (`focus-visible`), and survive
// forced-colors mode. Reads source files, so `vitest --changed` misses it
// (Rule 70.12 - run it by name).
const ROOT = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return entry === "node_modules" || entry === ".next" || entry === "e2e"
        ? []
        : sourceFiles(path);
    }
    return /\.tsx$/.test(entry) && !/\.test\.tsx$/.test(entry) ? [path] : [];
  });
}

const FILES = [
  ...sourceFiles(join(ROOT, "components")),
  ...sourceFiles(join(ROOT, "app")),
].map((path) => ({
  rel: relative(ROOT, path),
  text: readFileSync(path, "utf8"),
}));

// Every quoted or template string literal, as one class list each.
function literals(text: string): string[] {
  return [...text.matchAll(/"([^"\n]*)"|`([^`]*)`|'([^'\n]*)'/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );
}

const tokens = (literal: string) => literal.split(/\s+/).filter(Boolean);

// A class list that removes the outline (`outline-none`, also under a variant).
// A `cn(...)` call may split one element's classes over adjacent string
// literals, so the list is the literal plus the literals within two lines.
function outlineNone(): { rel: string; classes: string[] }[] {
  return FILES.flatMap(({ rel, text }) => {
    const found = [...text.matchAll(/"([^"\n]*)"|`([^`]*)`|'([^'\n]*)'/g)].map(
      (m) => ({
        value: m[1] ?? m[2] ?? m[3] ?? "",
        line: text.slice(0, m.index).split("\n").length,
      }),
    );
    return found
      .filter(({ value }) =>
        tokens(value).some((c) => /(^|:)outline-none$/.test(c)),
      )
      .map((own) => ({
        rel,
        classes: found
          .filter((other) => Math.abs(other.line - own.line) <= 2)
          .flatMap((other) => tokens(other.value)),
      }));
  });
}

const describeList = (list: { rel: string; classes: string[] }[]) =>
  list.map(({ rel, classes }) => `${rel}: ${classes.join(" ")}`);

describe("focus ring structure (T-P5A4)", () => {
  it("finds the outline-none class lists it checks", () => {
    expect(outlineNone().length).toBeGreaterThan(5);
  });

  it("every outline-none sits on a class list with a focus-visible ring of at least 2px", () => {
    const missing = outlineNone().filter(
      ({ classes }) =>
        !classes.some((c) =>
          /^focus-visible:ring-(2|3|4|\[(2|3|4)px\])$/.test(c),
        ),
    );
    expect(describeList(missing)).toEqual([]);
  });

  it("every outline-none ring is painted with the opaque focus colour, not the translucent --color-ring", () => {
    const weak = outlineNone().filter(
      ({ classes }) =>
        !classes.some((c) =>
          /^(focus-visible:)?ring-(focus-ring|sidebar-ring)$/.test(c),
        ),
    );
    expect(describeList(weak)).toEqual([]);
  });

  it("no component paints a focus ring with --color-ring (ring-ring, ring-ring/NN)", () => {
    const offenders = FILES.filter(({ text }) =>
      literals(text).some((l) =>
        tokens(l).some((c) => /(^|:)ring-ring(\/\d+)?$/.test(c)),
      ),
    ).map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("a ring shows on keyboard focus (focus-visible), not on every focus", () => {
    const offenders = FILES.filter(({ text }) =>
      literals(text).some((l) =>
        tokens(l).some((c) => /^focus:ring(-|$)/.test(c)),
      ),
    ).map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  // WCAG 2.4.7/2.4.11 in Windows High Contrast: box-shadow rings are removed
  // in forced-colors mode, so globals.css keeps a system-colour outline on
  // keyboard focus (inventory finding 3).
  it("globals.css keeps a forced-colors focus outline of at least 2px in a system colour", () => {
    const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");
    const start = css.search(/@media\s*\(forced-colors:\s*active\)/);
    expect(start).toBeGreaterThanOrEqual(0);
    const block = css.slice(start, start + 600);
    expect(block).toMatch(/:focus-visible/);
    expect(block).toMatch(
      /outline:\s*(\d+)px\s+solid\s+(Highlight|CanvasText|LinkText|ButtonText)/i,
    );
    const width = Number(block.match(/outline:\s*(\d+)px/i)?.[1] ?? 0);
    expect(width).toBeGreaterThanOrEqual(2);
  });
});
