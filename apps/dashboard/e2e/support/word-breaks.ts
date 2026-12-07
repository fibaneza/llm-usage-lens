import { expect, type Locator } from "@playwright/test";

// Settled measurement of whole-word wrapping (RV-D2 class 7, RV-D3; design
// system - "Layout defects on small and medium screens (unit RV1)"). A token
// (a run of non-space characters) is broken when its rendered text spans more
// than one line box; a cell's lines are the distinct line tops of its tokens.
export type CellWords = {
  text: string;
  lines: number;
  brokenTokens: string[];
};

export type WordReport = {
  row: string;
  height: number;
  cells: CellWords[];
};

async function readOnce(
  root: Locator,
  scope: "table" | "element",
): Promise<WordReport[]> {
  return root.evaluate((el, mode) => {
    // Visually hidden text (sr-only, aria-hidden decoration, display/visibility
    // none) takes no line a reader sees, so it is never measured.
    const isHidden = (node: Node): boolean => {
      for (
        let e: Element | null =
          node instanceof Element ? node : node.parentElement;
        e;
        e = e.parentElement
      ) {
        if (e.getAttribute("aria-hidden") === "true") return true;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return true;
        const r = e.getBoundingClientRect();
        if (
          cs.position === "absolute" &&
          r.width <= 1 &&
          r.height <= 1 &&
          (cs.overflow === "hidden" || cs.clip !== "auto")
        ) {
          return true;
        }
      }
      return false;
    };
    const measureCell = (cell: Element): CellWords => {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) =>
          isHidden(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      const tops: number[] = [];
      const broken: string[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? "";
        for (const match of text.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(n, match.index ?? 0);
          range.setEnd(n, (match.index ?? 0) + match[0].length);
          const rects = Array.from(range.getClientRects()).filter(
            (r) => r.width > 0,
          );
          if (rects.length === 0) continue;
          const lineTops = new Set(rects.map((r) => Math.round(r.top / 4)));
          if (lineTops.size > 1) broken.push(match[0]);
          for (const t of lineTops) {
            if (!tops.includes(t)) tops.push(t);
          }
        }
      }
      return {
        text: (cell.textContent ?? "").trim(),
        lines: tops.length,
        brokenTokens: broken,
      };
    };
    if (mode === "element") {
      const c = measureCell(el);
      return [
        { row: c.text, height: el.getBoundingClientRect().height, cells: [c] },
      ];
    }
    return Array.from(el.querySelectorAll("tbody tr")).map((tr) => ({
      row: (tr.textContent ?? "").trim().slice(0, 60),
      height: Math.round(tr.getBoundingClientRect().height * 10) / 10,
      cells: Array.from(tr.querySelectorAll("td")).map(measureCell),
    }));
  }, scope);
}

export async function measureWords(
  root: Locator,
  scope: "table" | "element" = "table",
): Promise<WordReport[]> {
  await expect(
    scope === "table" ? root.locator("tbody tr").first() : root,
  ).toBeVisible();
  await root.evaluate(() => document.fonts.ready.then(() => undefined));
  let previous = "";
  let settled: WordReport[] = [];
  await expect
    .poll(
      async () => {
        const rows = await readOnce(root, scope);
        const key = JSON.stringify(rows);
        const same = key === previous && rows.length > 0;
        previous = key;
        settled = rows;
        return same;
      },
      { message: "word layout did not settle", intervals: [100, 150, 250] },
    )
    .toBe(true);
  return settled;
}

// The nearest ancestor that scrolls sideways (the table wrapper) must hold the
// table, and the document must not scroll sideways (RV-D2 class 1, RV-D3).
export async function expectScrollsInOwnWrapper(table: Locator): Promise<void> {
  const r = await table.evaluate((el) => {
    let wrapper: Element | null = el.parentElement;
    while (
      wrapper &&
      !/(auto|scroll)/.test(getComputedStyle(wrapper).overflowX)
    ) {
      wrapper = wrapper.parentElement;
    }
    const doc = document.documentElement;
    return {
      hasWrapper: wrapper !== null,
      docOverflow: doc.scrollWidth > doc.clientWidth,
    };
  });
  expect(r.hasWrapper, "table sits in a horizontal scroller").toBe(true);
  expect(r.docOverflow, "document scrolls sideways").toBe(false);
}

export function expectWholeWords(rows: WordReport[], maxCellLines = 2): void {
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    for (const cell of row.cells) {
      expect
        .soft(cell.brokenTokens, `"${cell.text}" has words broken mid-word`)
        .toEqual([]);
      expect
        .soft(cell.lines, `"${cell.text}" lines`)
        .toBeLessThanOrEqual(maxCellLines);
    }
  }
}
