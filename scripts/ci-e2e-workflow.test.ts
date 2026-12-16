import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Source: implementation-phases Phase 5 "Add Playwright to GitHub Actions CI"
// and temp/run-ci-e2e/goal.md. The workflow is parsed by indentation: no YAML
// library is a root dependency. Every assertion is anchored to its block.
const workflow = readFileSync(
  join(__dirname, "..", ".github", "workflows", "llm-usage-lens-build.yml"),
  "utf8",
);

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Lines of `key:` at `indent` plus its children (deeper-indented lines). */
const block = (text: string, key: string, indent: number): string => {
  const lines = text.split("\n");
  const head = `${" ".repeat(indent)}${key}:`;
  const start = lines.findIndex((l) => l.trimEnd() === head);
  if (start === -1) return "";
  const out = [lines[start] ?? ""];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== "" && indentOf(l) <= indent) break;
    out.push(l);
  }
  return out.join("\n");
};

const jobBlock = (name: string) =>
  block(workflow.slice(workflow.indexOf("\njobs:")), name, 2);

/** The job's `steps:` split into items at the 6-space `- ` indentation. */
const stepsOf = (job: string): string[] => {
  const items: string[] = [];
  for (const l of block(job, "steps", 4).split("\n").slice(1)) {
    if (/^ {6}- /.test(l)) items.push(l);
    else if (items.length > 0) items[items.length - 1] += `\n${l}`;
  }
  return items;
};

const serviceImage = (job: string) =>
  /^\s+image:\s*(\S+)/m.exec(
    block(block(job, "services", 4), "dynamodb-local", 6),
  )?.[1];

describe("ci e2e job (llm-usage-lens-build.yml)", () => {
  const e2e = jobBlock("e2e");
  const steps = stepsOf(e2e);
  const step = (re: RegExp) => steps.find((s) => re.test(s)) ?? "";

  // Coordinator follow-up: runs at 39fa452 and 5e8a5a5 on main were cancelled
  // by the next push, so no full e2e on main completed. .github/ACTIONS.md
  // (the concurrency note) documents that only PR runs are superseded.
  it("triggers on push to main and pull_request, cancelling superseded pull-request runs only, never runs on main (ACTIONS.md concurrency)", () => {
    expect(block(workflow, "on", 0)).toMatch(
      /^ {2}push:\n {4}branches: \[main\]\n {2}pull_request:/m,
    );
    const concurrency = block(workflow, "concurrency", 0);
    expect(concurrency).not.toBe("");
    expect(concurrency).not.toMatch(/^ {2}cancel-in-progress:\s*true\s*$/m);
    expect(concurrency).toMatch(
      /^ {2}cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*==\s*['"]pull_request['"]\s*\}\}\s*$/m,
    );
    expect(concurrency).toMatch(/^ {2}group:.*github\.ref/m);
  });

  // Run 43878743673: on ubuntu-latest (26.04) Playwright 1.60 cannot install
  // Chromium. .github/ACTIONS.md (e2e job, Runner note) documents the pin.
  it("pins runs-on to a versioned ubuntu image, not ubuntu-latest (run 43878743673; ACTIONS.md Runner)", () => {
    expect(e2e).not.toBe("");
    const runsOn = /^ {4}runs-on:\s*(\S+)\s*$/m.exec(e2e)?.[1];
    expect(runsOn).toMatch(/^ubuntu-\d{2}\.\d{2}$/);
  });

  it("has a dynamodb-local service on the same image as the test job (goal: service)", () => {
    expect(e2e).not.toBe("");
    const testImage = serviceImage(jobBlock("test"));
    expect(testImage).toMatch(/^amazon\/dynamodb-local:/);
    expect(serviceImage(e2e)).toBe(testImage);
  });

  it("installs chromium with deps in its own step (goal: steps)", () => {
    expect(step(/playwright install/)).toMatch(
      /^ {8}run:\s*pnpm (exec )?playwright install --with-deps chromium\s*$/m,
    );
  });

  // ET-D5 (testing guide — E2E table): `pnpm test:e2e` prepares bedrock-usage-e2e.
  it("has no create-table or seed step: pnpm test:e2e prepares its own table (ET-D5)", () => {
    expect(e2e).not.toMatch(/db:create-table/);
    expect(e2e).not.toMatch(/pnpm db:seed/);
  });

  it("runs pnpm test:e2e with E2E_LOCK off in the step or the job env (goal: steps)", () => {
    const run = step(/^ {8}run:\s*pnpm test:e2e\s*$/m);
    expect(run).not.toBe("");
    const lockOff = /^\s+E2E_LOCK:\s*"?off"?\s*$/m;
    const stepEnv = block(run, "env", 8);
    const jobEnv = block(e2e, "env", 4);
    expect(lockOff.test(stepEnv) || lockOff.test(jobEnv)).toBe(true);
  });

  it("caches Playwright browsers keyed on the Playwright version (goal: cache)", () => {
    const cache = step(/uses:\s*actions\/cache@/);
    expect(cache).not.toBe("");
    expect(block(cache, "with", 8)).toMatch(/^\s+path:.*ms-playwright/m);
    expect(block(cache, "with", 8)).toMatch(/^\s+key:.*playwright/im);
    // Coordinator review follow-up: the key must carry the resolved version.
    expect(block(cache, "with", 8)).toMatch(
      /^\s+key:.*steps\.playwright\.outputs\.version/m,
    );
    const idIndex = steps.findIndex((s) => /^\s+id:\s*playwright\s*$/m.test(s));
    expect(idIndex).toBeGreaterThanOrEqual(0);
    expect(idIndex).toBeLessThan(steps.indexOf(cache));
  });

  // Coordinator review follow-up; implementation-phases Phase 5 (CI e2e).
  it("waits for DynamoDB, then runs e2e, which prepares the table (ET-D2, ET-D5)", () => {
    const idx = (re: RegExp) => steps.findIndex((s) => re.test(s));
    const wait = idx(/^ {6}- name:.*Wait for DynamoDB/m);
    const e2eRun = idx(/^ {8}run:\s*pnpm test:e2e\s*$/m);
    expect(wait).toBeGreaterThanOrEqual(0);
    expect(steps[wait]).toMatch(/curl[^\n]*http:\/\/localhost:8000/);
    expect(wait).toBeLessThan(e2eRun);
  });

  it("uploads test-results and playwright-report on failure for 7 days (goal: artifacts)", () => {
    const upload = step(/uses:\s*actions\/upload-artifact@/);
    expect(upload).not.toBe("");
    expect(upload).toMatch(/^ {8}if:\s*(\$\{\{\s*)?failure\(\)/m);
    const withBlock = block(upload, "with", 8);
    expect(withBlock).toMatch(/^\s+retention-days:\s*7\s*$/m);
    expect(withBlock).toContain("apps/dashboard/test-results");
    expect(withBlock).toContain("apps/dashboard/playwright-report");
  });

  it("uses no secrets and pins every remote action to a full SHA (Rule 50; repo pinning convention)", () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(e2e).not.toMatch(/secrets\./);
    const uses = [...e2e.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1] ?? "");
    for (const u of uses.filter((x) => !x.startsWith("./"))) {
      expect(u).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});

// Coordinator follow-up to ci-e2e-speed: the main e2e job serves production
// builds, which refuse the dev-only login, so the dev-login specs run in their
// own job on `next dev` (.github/ACTIONS.md — e2e-dev job).
describe("ci e2e-dev job (llm-usage-lens-build.yml)", () => {
  const job = jobBlock("e2e-dev");
  const steps = stepsOf(job);
  const run = steps.find((s) => /^ {8}run:\s*pnpm test:e2e\b/m.test(s)) ?? "";

  it("needs quality, runs on a pinned ubuntu image with a short timeout (ACTIONS.md e2e-dev)", () => {
    expect(job).not.toBe("");
    expect(job).toMatch(/^ {4}needs:\s*\[quality\]\s*$/m);
    expect(/^ {4}runs-on:\s*(\S+)\s*$/m.exec(job)?.[1]).toMatch(
      /^ubuntu-\d{2}\.\d{2}$/,
    );
    const minutes = Number(/^ {4}timeout-minutes:\s*(\d+)\s*$/m.exec(job)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(20);
  });

  it("forces next dev servers and turns the e2e lock off in the job env (ACTIONS.md e2e-dev)", () => {
    const env = block(job, "env", 4);
    expect(env).toMatch(/^\s+E2E_SERVERS:\s*"?dev"?\s*$/m);
    expect(env).toMatch(/^\s+E2E_LOCK:\s*"?off"?\s*$/m);
  });

  it("runs only the three dev-login specs, with no seed step of its own (ACTIONS.md e2e-dev; ET-D5)", () => {
    expect(run).not.toBe("");
    for (const spec of [
      "e2e/dev-login.spec.ts",
      "e2e/sign-in-role-choice.spec.ts",
      "e2e/settings-tabs.spec.ts",
    ]) {
      expect(run).toContain(spec);
    }
    expect(run).toMatch(/--grep/);
    expect(job).not.toMatch(/db:create-table/);
    expect(job).not.toMatch(/pnpm db:seed/);
  });

  // Coordinator follow-up (ci/e2e-dev-guard): fail unless exactly the 13
  // dev-login cases ran, none skipped (ACTIONS.md e2e-dev job). 12 until
  // T-FU1-1 joined (FU1, 2026-12-14).
  it("writes a JSON report and then asserts exactly 13 cases, none skipped (ACTIONS.md e2e-dev)", () => {
    // Review warning: a CLI --reporter replaces the config reporters (html,
    // github); the config adds json when PLAYWRIGHT_JSON_OUTPUT_FILE is set.
    expect(run).not.toMatch(/--reporter/);
    expect(block(run, "env", 8)).toMatch(
      /^\s+PLAYWRIGHT_JSON_OUTPUT_FILE:\s*.*e2e-dev-report\.json\s*$/m,
    );
    const guard = steps.findIndex((s) =>
      /^ {8}run:\s*pnpm exec tsx scripts\/e2e-assert-count-cli\.ts .*e2e-dev-report\.json 13\s*$/m.test(
        s,
      ),
    );
    expect(guard).toBeGreaterThan(steps.indexOf(run));
  });

  it("is listed in the workflow header comment", () => {
    const header = workflow.slice(0, workflow.indexOf("\non:"));
    expect(header).toMatch(/e2e-dev/);
  });

  it("shares the dynamodb-local image, uses no secrets and SHA-pins remote actions (Rule 50)", () => {
    expect(serviceImage(job)).toBe(serviceImage(jobBlock("test")));
    expect(job).not.toMatch(/secrets\./);
    const uses = [...job.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses.filter((x) => !x.startsWith("./"))) {
      expect(u).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});

// Coordinator decision (ci/e2e-dev-followups): the config loads the warm-up
// globalSetup only through the devServerWarmUp gate (ACTIONS.md e2e-dev job).
describe("playwright.config.ts warm-up wiring", () => {
  const config = readFileSync(
    join(__dirname, "..", "apps", "dashboard", "playwright.config.ts"),
    "utf8",
  );

  it("sets globalSetup to the warm-up only when devServerWarmUp(process.env) holds", () => {
    expect(config).toMatch(
      /globalSetup:\s*devServerWarmUp\(process\.env\)\s*\?\s*"\.\/e2e\/support\/warm-up\.ts"\s*:\s*undefined/,
    );
  });
});

// Source: implementation-phases SC2 (SC2-D1, D2, D5, D7). T-SC2-1, 2, 5, 7.
describe("supply chain workflow guards (SC2)", () => {
  const read = (...p: string[]) =>
    readFileSync(join(__dirname, "..", ...p), "utf8");

  it("T-SC2-1 dependabot has a weekly npm entry for / grouping minor and patch (SC2-D1)", () => {
    const text = read(".github", "dependabot.yml");
    const entries = text.split(/^ {2}- package-ecosystem:/m).slice(1);
    const root = entries.find(
      (e) => /^\s*"npm"/.test(e) && /^\s*directory:\s*"\/"\s*$/m.test(e),
    );
    expect(root).toBeDefined();
    expect(root).toMatch(/interval:\s*"weekly"/);
    expect(root).toMatch(/groups:/);
    expect(root).toMatch(/- "minor"/);
    expect(root).toMatch(/- "patch"/);
    expect(root).not.toMatch(/- "major"/);
  });

  it("T-SC2-2 the quality job audits production dependencies at high (SC2-D2)", () => {
    const steps = stepsOf(jobBlock("quality"));
    const audit = steps.find((s) => /pnpm audit/.test(s)) ?? "";
    expect(audit).toMatch(/run:\s*pnpm audit --prod --audit-level high\s*$/m);
  });

  it("T-SC2-5 the assistant job requires an OWNER, MEMBER or COLLABORATOR author per event (SC2-D5)", () => {
    const text = read(".github", "workflows", "claude-assistant.yml");
    const cond = /^ {4}if: \|\n((?: {6}.*\n)+)/m.exec(text)?.[1] ?? "";
    const lines = cond.split("\n").filter((l) => l.trim() !== "");
    const handled = [
      ["issue_comment", "github.event.comment.author_association"],
      ["issues", "github.event.issue.author_association"],
    ] as const;
    for (const [event, assoc] of handled) {
      const line = lines.find((l) => l.includes(`'${event}'`)) ?? "";
      expect(line, event).not.toBe("");
      expect(line, event).toContain(assoc);
      for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) {
        expect(line, `${event} ${a}`).toContain(a);
      }
    }
  });

  it("T-SC2-7 the concurrency group includes github.sha for refs/heads/main (SC2-D7)", () => {
    const concurrency = block(workflow, "concurrency", 0);
    const group = /^ {2}group:(.*)$/m.exec(concurrency)?.[1] ?? "";
    expect(group).toContain("github.sha");
    expect(group).toContain("refs/heads/main");
    expect(group).toContain("github.ref");
  });
});

// implementation-phases - TH1, TH1-D1 (review T1): the test job measures
// coverage on every run and publishes it; nothing enforces a threshold.
describe("test job coverage (TH1-D1)", () => {
  const steps = stepsOf(jobBlock("test"));

  it("runs the whole suite once, with coverage and an lcov report", () => {
    const runs = steps.filter((s) => /pnpm exec vitest run/.test(s));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatch(/--coverage\b/);
    expect(runs[0]).toMatch(/--coverage\.reporter=lcov/);
    expect(runs[0]).not.toMatch(/--project/);
  });

  it("publishes lcov.info as an artifact even when tests fail, with no threshold", () => {
    const upload = steps.find((s) =>
      /actions\/upload-artifact@[0-9a-f]{40}/.test(s),
    );
    expect(upload).toMatch(/coverage\/lcov\.info/);
    expect(upload).toMatch(/if: always\(\)/);
    expect(steps.join("\n")).not.toMatch(/thresholds?/);
  });
});
