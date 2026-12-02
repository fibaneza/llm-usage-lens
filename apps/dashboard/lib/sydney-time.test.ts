import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatSydneyDate,
  formatSydneyTime,
  formatSydneyTimeSeconds,
  sydneyTitle,
} from "./sydney-time";

// Source: docs/specs/2026-11-10-litellm.md -- LD20: LiteLLM timestamps are
// rendered in Australia/Sydney (AEDT in summer, AEST in winter) with the zone
// label. Fixed ISO inputs, so no clock is involved (Rule 60.24).
describe("formatSydneyTime", () => {
  it("renders a summer instant in AEDT (UTC+11) with the zone label", () => {
    expect(formatSydneyTime("2026-11-15T13:00:00Z")).toMatch(
      /16 Nov 2026,? 00:00 AEDT/,
    );
  });

  it("renders a winter instant in AEST (UTC+10) with the zone label", () => {
    expect(formatSydneyTime("2026-07-01T00:00:00Z")).toMatch(
      /1 Jul 2026,? 10:00 AEST/,
    );
  });

  it("returns a neutral dash for a missing timestamp", () => {
    expect(formatSydneyTime(null)).toBe("-");
  });
});

// Source: docs/specs/2026-05-15-design-system.md "Time display (unit P5T)"
// T-P5T1; Rule 20.15 (an instant is shown in Australia/Sydney with its label).
describe("T-P5T1 zone label across the daylight-saving change-overs", () => {
  it.each([
    ["2026-04-04T15:59:00Z", /5 Apr 2026,? 02:59 AEDT/],
    ["2026-04-04T16:00:00Z", /5 Apr 2026,? 02:00 AEST/],
    ["2026-10-03T15:59:00Z", /4 Oct 2026,? 01:59 AEST/],
    ["2026-10-03T16:00:00Z", /4 Oct 2026,? 03:00 AEDT/],
  ])("formatSydneyTime(%s) matches %s", (iso, pattern) => {
    expect(formatSydneyTime(iso)).toMatch(pattern);
  });

  it("formatSydneyDate carries the zone label (AEDT in summer)", () => {
    expect(formatSydneyDate("2026-12-01T03:00:00Z")).toBe("1 Dec 2026 AEDT");
  });

  it("formatSydneyDate carries the zone label (AEST in winter)", () => {
    expect(formatSydneyDate("2026-07-01T03:00:00Z")).toBe("1 Jul 2026 AEST");
  });

  it("formatSydneyDate: a late UTC instant is the next Sydney day", () => {
    expect(formatSydneyDate("2026-11-30T14:00:00Z")).toBe("1 Dec 2026 AEDT");
  });

  it("formatSydneyDate on both sides of each change-over", () => {
    expect(formatSydneyDate("2026-04-04T15:59:00Z")).toBe("5 Apr 2026 AEDT");
    expect(formatSydneyDate("2026-04-04T16:00:00Z")).toBe("5 Apr 2026 AEST");
    expect(formatSydneyDate("2026-10-03T15:59:00Z")).toBe("4 Oct 2026 AEST");
    expect(formatSydneyDate("2026-10-03T16:00:00Z")).toBe("4 Oct 2026 AEDT");
  });

  it("sydneyTitle equals formatSydneyTime", () => {
    for (const iso of ["2026-12-01T03:05:00Z", "2026-07-01T00:00:00Z"]) {
      expect(sydneyTitle(iso)).toBe(formatSydneyTime(iso));
    }
  });

  it("null and invalid input give the fallback", () => {
    expect(formatSydneyTime("not a date")).toBe("-");
    expect(formatSydneyDate(null)).toBe("-");
    expect(formatSydneyDate("not a date")).toBe("-");
    expect(formatSydneyDate(null, "Never")).toBe("Never");
    expect(formatSydneyDate("not a date", "Never")).toBe("Never");
  });
});

describe("T-P5T2 a bare UTC day is never an instant", () => {
  it("formatSydneyTime returns the fallback, not a shifted day", () => {
    expect(formatSydneyTime("2026-11-03")).toBe("-");
  });

  it("formatSydneyDate returns the fallback, not a shifted day", () => {
    expect(formatSydneyDate("2026-11-03")).toBe("-");
    expect(formatSydneyDate("2026-11-03", "Never")).toBe("Never");
  });
});

describe("T-P5T3 the process time zone is never read", () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("gives the same text under UTC and America/New_York", async () => {
    const iso = "2026-11-30T14:00:00Z";
    const texts: string[] = [];
    for (const tz of ["UTC", "America/New_York"]) {
      process.env.TZ = tz;
      vi.resetModules();
      const mod = await import("./sydney-time");
      texts.push(`${mod.formatSydneyTime(iso)}|${mod.formatSydneyDate(iso)}`);
    }
    expect(texts[0]).toBe(texts[1]);
    expect(texts[0]).toContain("1 Dec 2026 AEDT");
  });

  it("every Intl.DateTimeFormat it builds pins timeZone Australia/Sydney", async () => {
    const real = Intl.DateTimeFormat;
    const seen: (Intl.DateTimeFormatOptions | undefined)[] = [];
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(((
      locale?: string | string[],
      options?: Intl.DateTimeFormatOptions,
    ) => {
      seen.push(options);
      return new real(locale, options);
    }) as unknown as typeof Intl.DateTimeFormat);
    vi.resetModules();
    const mod = await import("./sydney-time");
    mod.formatSydneyTime("2026-12-01T03:05:00Z");
    mod.formatSydneyDate("2026-12-01T03:05:00Z");
    expect(seen.length).toBeGreaterThan(0);
    for (const options of seen) {
      expect(options?.timeZone).toBe("Australia/Sydney");
    }
  });
});

// Source: docs/specs/2026-05-15-design-system.md "Time display" -- AT-D1,
// AT-D3, T-AT1 (one row per class); Rule 20.1, 20.15.
describe("T-AT1 formatSydneyTimeSeconds: an audit record's time with seconds", () => {
  it.each([
    ["an AEDT instant", "2026-12-01T03:05:09Z", "1 Dec 2026, 14:05:09 AEDT"],
    ["an AEST instant", "2026-07-01T00:00:30Z", "1 Jul 2026, 10:00:30 AEST"],
    [
      "an instant that is the next day in Sydney",
      "2026-11-30T23:59:59Z",
      "1 Dec 2026, 10:59:59 AEDT",
    ],
    [
      "single-digit seconds are zero-padded",
      "2026-12-01T03:05:07Z",
      "1 Dec 2026, 14:05:07 AEDT",
    ],
  ])("%s", (_class, iso, expected) => {
    expect(formatSydneyTimeSeconds(iso)).toBe(expected);
  });

  it("a bare YYYY-MM-DD gives the same fallback as formatSydneyTime (AT-D3)", () => {
    expect(formatSydneyTimeSeconds("2026-11-03")).toBe(
      formatSydneyTime("2026-11-03"),
    );
    expect(formatSydneyTimeSeconds("2026-11-03")).toBe("-");
  });

  it("a null gives the same fallback as formatSydneyTime (AT-D3)", () => {
    expect(formatSydneyTimeSeconds(null)).toBe(formatSydneyTime(null));
  });
});
