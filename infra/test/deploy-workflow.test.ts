// Source: docs/specs/2026-11-10-access-control.md - "Pre-SSO mode" (D19);
// docs/specs/2026-11-10-platform.md - "Inputs". Text-based structural check;
// the workflow is never executed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { parseAppInputs } from "../lib/inputs";

import { importContext } from "./support";

const text = readFileSync(
  resolve(__dirname, "../../.github/workflows/llm-usage-lens-deploy.yml"),
  "utf8",
);

describe("deploy workflow pre-SSO inputs", () => {
  it("passes masterUsername from a repository variable", () => {
    expect(text).toMatch(/\$\{\{\s*vars\.MASTER_USERNAME\s*\}\}/);
    expect(text).toMatch(/-c\s+"masterUsername=/);
  });

  it("does not pass the Entra pair unconditionally", () => {
    const unconditional = text
      .split("\n")
      .filter((l) => /^\s*-c\s+"entra(ClientId|Issuer)=/.test(l));
    expect(unconditional).toEqual([]);
    expect(text).toMatch(/entraClientId=/);
    expect(text).toMatch(/entraIssuer=/);
    expect(text).toMatch(/if \[ -n "\$\{ENTRA_CLIENT_ID\}" \]/);
  });
});

// Source: implementation-phases SC2-D3, SC2-D4. T-SC2-3, T-SC2-4.
const passedKeys = new Set(
  [...text.matchAll(/-c\s+"([A-Za-z]+)=/g)].map((m) => m[1] ?? ""),
);

// Every AppInputs key derives from a fully populated parse, never a hand copy.
const full = parseAppInputs({
  ...importContext,
  opsRoleArn: "arn:aws:iam::123456789012:role/ops",
  dynamodbVpcEndpointId: "vpce-0123456789abcdef0",
  litellmAllowedHosts: "litellm.example.internal",
  basePath: "/usage",
  litellmUserSyncSchedule: "rate(1 hour)",
  costExplorerRoleArn: "arn:aws:iam::123456789012:role/ce",
  eventDataStoreId: "eds-1",
  collectorEnabled: "true",
});
const APP_INPUT_KEYS = [
  ...Object.keys(full).filter((k) => k !== "collector" && k !== "loadBalancer"),
  "listenerArn",
  "listenerRulePriority",
  "albSecurityGroupId",
  "companyCidrs",
];

// A key that a CI redeploy does not pass, with the reason it may be omitted.
const NOT_SET_BY_CI: Record<string, string> = {
  opsRoleArn:
    "ops principal is set by the user's manual deploy, not a CI input",
  dynamodbVpcEndpointId: "endpoint binding is a user-run FoundationStack input",
  collectorEnabled: "the dashboard deploy does not deploy the collector",
  costExplorerRoleArn:
    "collector input; the dashboard deploy does not deploy it",
  eventDataStoreId: "collector input; the dashboard deploy does not deploy it",
};

describe("deploy workflow covers AppInputs (SC2-D3, T-SC2-3)", () => {
  it("T-SC2-3 passes every AppInputs key or names it in NOT_SET_BY_CI", () => {
    const missing = APP_INPUT_KEYS.filter(
      (k) => !passedKeys.has(k) && !(k in NOT_SET_BY_CI),
    );
    expect(missing).toEqual([]);
  });

  it("T-SC2-3 NOT_SET_BY_CI has no stale entry (a passed key is not listed)", () => {
    for (const k of Object.keys(NOT_SET_BY_CI)) {
      expect(APP_INPUT_KEYS).toContain(k);
      expect(passedKeys.has(k)).toBe(false);
    }
  });

  it.each([
    ["litellmAllowedHosts", "LITELLM_ALLOWED_HOSTS"],
    ["litellmUserSyncSchedule", "LITELLM_USER_SYNC_SCHEDULE"],
    ["basePath", "BASE_PATH"],
  ])("T-SC2-3 passes %s from vars.%s when set", (key, variable) => {
    expect(text).toMatch(
      new RegExp(`\\$\\{\\{\\s*vars\\.${variable}\\s*\\}\\}`),
    );
    expect(text).toMatch(new RegExp(`-c\\s+"${key}=`));
    // Conditional: an unset variable must not pass an empty value.
    expect(text).toMatch(new RegExp(`if \\[ -n "\\$\\{${variable}\\}" \\]`));
  });

  // Developer: a job-level `if:` on the deploy job.
  it("T-SC2-4 the deploy job runs only for github.ref == refs/heads/main (SC2-D4)", () => {
    const job =
      /^ {2}deploy:\n([\s\S]*?)(?=^ {4}steps:)/m.exec(text)?.[1] ?? "";
    expect(job).toMatch(
      /^ {4}if:\s*github\.ref\s*==\s*'refs\/heads\/main'\s*$/m,
    );
  });
});
