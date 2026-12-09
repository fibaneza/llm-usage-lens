import { describe, expect, it } from "vitest";

import {
  assertLocalTarget,
  classifyStatus,
  renderMarkdownTable,
  routes,
  summarise,
} from "./perf-baseline";

// Source: T-PF0-3 (implementation-phases - Performance and caching): the script
// refuses a non-local DynamoDB endpoint and a non-local base URL (Rule 50.1;
// local hostnames as in scripts/lib/dynamodb-local.ts), times each read route
// and writes a Markdown table. Timings are reported, never asserted (Rule 60.24),
// so only the pure helpers are tested, with fixed numbers.

describe("assertLocalTarget (T-PF0-3, Rule 50.1)", () => {
  it("accepts DynamoDB Local and a localhost base URL", () => {
    expect(() =>
      assertLocalTarget({
        dynamoEndpoint: "http://localhost:8000",
        baseUrl: "http://127.0.0.1:3000",
      }),
    ).not.toThrow();
  });

  it("refuses a non-local DynamoDB endpoint", () => {
    expect(() =>
      assertLocalTarget({
        dynamoEndpoint: "https://dynamodb.ap-southeast-2.amazonaws.com",
        baseUrl: "http://localhost:3000",
      }),
    ).toThrow(/non-local/i);
  });

  it("refuses a non-local base URL", () => {
    expect(() =>
      assertLocalTarget({
        dynamoEndpoint: "http://localhost:8000",
        baseUrl: "https://dashboard.example.com",
      }),
    ).toThrow(/non-local/i);
  });

  it("refuses an unparseable URL rather than treating it as local", () => {
    expect(() =>
      assertLocalTarget({
        dynamoEndpoint: "not a url",
        baseUrl: "http://localhost:3000",
      }),
    ).toThrow(/non-local/i);
  });
});

describe("summarise (T-PF0-3)", () => {
  it("returns the median, nearest-rank p95, min and max (even and odd sizes)", () => {
    const samples = Array.from({ length: 20 }, (_, i) => 20 - i); // 20..1
    expect(summarise(samples)).toEqual({
      median: 10.5,
      p95: 19,
      min: 1,
      max: 20,
    });
    expect(summarise([5, 1, 3])).toEqual({ median: 3, p95: 5, min: 1, max: 5 });
  });

  it("returns the one value for a single sample and does not mutate the input", () => {
    expect(summarise([7])).toEqual({ median: 7, p95: 7, min: 7, max: 7 });
    const input = [3, 1, 2];
    summarise(input);
    expect(input).toEqual([3, 1, 2]);
  });

  it("throws on an empty sample rather than reporting NaN", () => {
    expect(() => summarise([])).toThrow();
  });
});

describe("renderMarkdownTable (T-PF0-3)", () => {
  it("renders the header, a separator and one row per route, in order", () => {
    const table = renderMarkdownTable([
      {
        route: "GET /api/overview",
        coldMs: 412.4,
        warmMedianMs: 38.2,
        warmP95Ms: 61,
        dynamoCalls: 6,
        litellmCalls: 0,
      },
      {
        route: "GET /api/litellm/org",
        coldMs: 900,
        warmMedianMs: 120,
        warmP95Ms: 180.5,
        dynamoCalls: 54,
        litellmCalls: 11,
      },
    ]);
    const lines = table.trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      "| Route | Cold ms | Warm median ms | Warm p95 ms | DynamoDB calls | LiteLLM calls |",
    );
    expect(lines[1]).toMatch(/^\|(\s*:?-+:?\s*\|){6}$/);
    expect(lines[2]).toContain("GET /api/overview");
    expect(lines[2]).toMatch(/\|\s*6\s*\|\s*0\s*\|$/);
    expect(lines[3]).toContain("GET /api/litellm/org");
    expect(lines[3]).toMatch(/\|\s*54\s*\|\s*11\s*\|$/);
  });

  it("renders only the header and separator for no rows", () => {
    expect(renderMarkdownTable([]).trim().split("\n")).toHaveLength(2);
  });
});

// B1 (PERF-0 review round 1): the run must not time a route that answers 400.
// Contract: routes(now) lists { label, path, query, measuredKey }; classifyStatus
// returns "ok" for 2xx and "failed" for everything else (1xx, 3xx, 4xx, 5xx,
// non-integers), so a run with any "failed" cold or warm response marks the
// row failed and exits non-zero.
describe("routes (T-PF0-3, B1)", () => {
  const now = new Date("2026-12-09T23:59:59.000Z");
  const list = routes(now);

  it("lists the main read routes, each with a label, path, query and measuredKey", () => {
    expect(list.length).toBeGreaterThanOrEqual(9);
    for (const r of list) {
      expect(r.label).toContain(r.path);
      expect(r.path).toMatch(/^\/api\//);
      expect(typeof r.query).toBe("string");
      expect(r.measuredKey).toMatch(/^GET .+\/route\.ts$/);
    }
  });

  it("gives finance/statement month=<now's UTC YYYY-MM>", () => {
    const r = list.find((x) => x.path === "/api/finance/statement");
    expect(r?.query).toBe("month=2026-12");
    const jan = routes(new Date("2027-01-01T00:00:00.000Z")).find(
      (x) => x.path === "/api/finance/statement",
    );
    expect(jan?.query).toBe("month=2027-01");
  });

  it("gives ranking a valid tab and every dated route a valid UTC range of at most 90 days", () => {
    const rk = list.find((x) => x.path === "/api/ranking");
    expect(new URLSearchParams(rk?.query).get("tab")).toMatch(
      /^(teams|departments|users)$/,
    );
    for (const r of list) {
      const q = new URLSearchParams(r.query);
      const from = q.get("dateFrom");
      const to = q.get("dateTo");
      if (!from && !to) continue;
      if (!from || !to)
        throw new Error(`${r.label}: dateFrom/dateTo not paired`);
      expect(from, r.label).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(to, r.label).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      expect(days, r.label).toBeGreaterThan(0);
      expect(days, r.label).toBeLessThanOrEqual(90);
      expect(Date.parse(to), r.label).toBeLessThanOrEqual(
        Date.parse("2026-12-09"),
      );
    }
  });
});

describe("classifyStatus (T-PF0-3, B1)", () => {
  it("marks 2xx ok", () => {
    for (const s of [200, 204, 299]) expect(classifyStatus(s)).toBe("ok");
  });

  it("marks non-2xx failed", () => {
    for (const s of [0, 101, 302, 400, 401, 403, 404, 500, 503])
      expect(classifyStatus(s)).toBe("failed");
  });
});
