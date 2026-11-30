// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { LiteLLMError } from "./client";
import { reduceDailyByModel } from "./read-views";

// read-views loads the route helpers, which import the Auth.js entry; the
// reducer under test needs none of it (the route tests mock it the same way).
vi.mock("@/auth", () => ({ auth: vi.fn() }));

// Source: LiteLLM spec - Reads, "The model breakdown (unit OC3 ...)", T-OC14
// (the name and metrics per day; a row without a breakdown gives none; a wrong
// type is contract drift) and LT38 (no key hash, key alias or entity id from
// the daily breakdown reaches an answer).
const metrics = (spend: number, requests: number, tokens: number) => ({
  spend,
  api_requests: requests,
  total_tokens: tokens,
  prompt_tokens: 1,
  completion_tokens: 2,
  successful_requests: requests,
  failed_requests: 0,
});

describe("reduceDailyByModel (T-OC14)", () => {
  it("gives, per day, each model name with spend, requests (api_requests) and tokens (total_tokens)", () => {
    const out = reduceDailyByModel([
      {
        date: "2026-11-02",
        metrics: metrics(3, 5, 50),
        breakdown: {
          models: {
            "gpt-a": { metrics: metrics(2, 3, 30) },
            "claude-x": { metrics: metrics(1, 2, 20) },
          },
        },
      },
      { date: "2026-11-03", breakdown: { models: {} } },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]?.date).toBe("2026-11-02");
    const byName = Object.fromEntries(
      (out[0]?.models ?? []).map((m) => [m.name, m]),
    );
    expect(byName["gpt-a"]).toEqual({
      name: "gpt-a",
      spend: 2,
      requests: 3,
      tokens: 30,
    });
    expect(byName["claude-x"]).toEqual({
      name: "claude-x",
      spend: 1,
      requests: 2,
      tokens: 20,
    });
    expect(out[1]).toEqual({ date: "2026-11-03", models: [] });
  });

  it("a missing metric defaults to 0, as the other daily reducers do", () => {
    const out = reduceDailyByModel([
      {
        date: "2026-11-02",
        breakdown: { models: { m: { metrics: { spend: 1 } } } },
      },
    ]);
    expect(out[0]?.models).toEqual([
      { name: "m", spend: 1, requests: 0, tokens: 0 },
    ]);
  });

  it("a row without a breakdown (or without metrics) gives an empty models list", () => {
    expect(
      reduceDailyByModel([
        { date: "2026-11-02", metrics: metrics(1, 1, 10) },
        { date: "2026-11-03" },
        { date: "2026-11-04", breakdown: {} },
      ]),
    ).toEqual([
      { date: "2026-11-02", models: [] },
      { date: "2026-11-03", models: [] },
      { date: "2026-11-04", models: [] },
    ]);
  });

  it.each([
    [
      "metrics.spend a string",
      {
        date: "2026-11-02",
        breakdown: { models: { m: { metrics: { spend: "1" } } } },
      },
    ],
    ["a date that is not a string", { date: 20261102, breakdown: {} }],
    [
      "breakdown.models not a record",
      { date: "2026-11-02", breakdown: { models: [1] } },
    ],
  ])("%s is contract drift", (_name, row) => {
    let thrown: unknown;
    try {
      reduceDailyByModel([row]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LiteLLMError);
    expect((thrown as LiteLLMError).detail).toBe("contract_drift");
  });

  it("carries only date and each model's name and three metrics, though the row has api_keys, entities, providers, endpoints, model_groups, api_key_breakdown and metadata (LT38)", () => {
    const out = reduceDailyByModel([
      {
        date: "2026-11-02",
        metrics: metrics(1, 1, 10),
        api_keys: { "sk-KEY-VALUE-SENTINEL": { metrics: metrics(1, 1, 10) } },
        entities: { "DAILY-SENTINEL": { metrics: metrics(1, 1, 10) } },
        providers: { "provider-sentinel": { metrics: metrics(1, 1, 10) } },
        endpoints: { "/endpoint-sentinel": { metrics: metrics(1, 1, 10) } },
        model_groups: { "group-sentinel": { metrics: metrics(1, 1, 10) } },
        breakdown: {
          models: {
            "gpt-a": {
              metrics: metrics(1, 1, 10),
              api_key_breakdown: {
                "SECRET-HASH-SENTINEL": { metrics: metrics(1, 1, 10) },
              },
              metadata: { "MEMBERSHIP-SENTINEL": "x" },
            },
          },
          api_keys: { "sk-KEY-VALUE-SENTINEL": {} },
          entities: { "DAILY-SENTINEL": {} },
          providers: { "provider-sentinel": {} },
        },
      },
    ]);
    expect(Object.keys(out[0] ?? {}).sort()).toEqual(["date", "models"]);
    expect(Object.keys(out[0]?.models[0] ?? {}).sort()).toEqual([
      "name",
      "requests",
      "spend",
      "tokens",
    ]);
    const text = JSON.stringify(out);
    for (const s of [
      "SENTINEL",
      "sentinel",
      "api_key",
      "entities",
      "metadata",
    ]) {
      expect(text, s).not.toContain(s);
    }
  });
});
