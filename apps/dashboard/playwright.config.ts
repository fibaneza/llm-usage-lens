import { defineConfig, devices } from "@playwright/test";

import {
  E2E_AUTH_SECRET,
  E2E_BASE_PATH,
  E2E_BASE_URL,
  E2E_LITELLM_HOST,
  E2E_LITELLM_PORT,
  E2E_LITELLM_SERVICE_KEY,
  E2E_PORT,
  E2E_PREFIX_DIST_DIR,
  E2E_PREFIX_ORIGIN,
  E2E_PREFIX_PORT,
  E2E_PROBE_BASE_URL,
  E2E_PROBE_DIST_DIR,
  E2E_PROBE_PORT,
  E2E_PROBE_TABLE,
  E2E_PRODUCTION_SERVERS,
  E2E_TABLE,
  basePathProjectRequested,
  devServerWarmUp,
  e2eDynamoEndpoint,
} from "./e2e/support/constants";

// Unit BP (Platform spec - Base path; docs/guides/testing.md - Prefixed e2e
// project): one small project runs e2e/base-path*.spec.ts against the app
// built with NEXT_PUBLIC_BASE_PATH=/llm-lens on its own production server
// (port 3214, own distDir). The other projects ignore these specs. The project
// and its production build exist only when asked for (--project=base-path, a
// spec path naming base-path, or E2E_BASE_PATH_PROJECT=1): Playwright starts
// every webServer, and the build is costly (Rule 70.12 - E2E budget). Workers
// do not see the CLI arguments, so the decision is passed on through the env.
const BASE_PATH_SPEC = /base-path[^/]*\.spec\.ts$/;
const BASE_PATH_PROJECT = basePathProjectRequested(process.argv, process.env);
if (BASE_PATH_PROJECT) process.env.E2E_BASE_PATH_PROJECT = "1";

// The 4R.5 role probe (e2e/role-landing.spec.ts; Phase 4R.5 Verify: "e2e per
// role; seeded probe per role") is its own Playwright project in the normal
// run. It needs its own DynamoDB Local table (bedrock-usage-probe-r5, seeded
// idempotently by test/fixtures/role-probe-seed.ts), and one dev server has one table,
// so it gets a second dev server on its own port with a distinct distDir
// (two `next dev` in one directory otherwise collide on .next). Select it with
// `--project=role-probe`; the default chromium project ignores the spec.
// Unit D (settings-tabs.spec.ts) also runs here: its team-admin case needs the
// probe's stored admin scope.
const PROBE_SPEC = /(role-landing|settings-tabs)\.spec\.ts$/;

// `next dev` compiles every route cold, which overloads the 2-vCPU CI runner,
// so CI serves production builds (E2E_PRODUCTION_SERVERS). Production refuses
// the dev-only login, so those servers configure the master user instead, with
// a dummy Argon2id hash no password matches; forged sessions verify the same.
// The hash's salt ("salt") is 4 bytes, under Argon2's 8-byte minimum, so
// verification throws for every password: the master user can never sign in.
const UNUSABLE_ARGON2ID_HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA";

// Headless Playwright E2E for the dashboard. The devcontainer has no display
// server, so headless is forced — never pass --headed or --ui here. Smoke
// specs accrue with UI work through the agent loop (Rule 70); the full Phase 5
// journeys build on the same harness (implementation-phases spec — Phase 5).
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  // No auto-opened HTML report — there is no browser to open it in.
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
    ...(process.env.CI ? ([["github"]] as const) : []),
    // The CI e2e-dev guard reads this JSON report (.github/ACTIONS.md); set
    // here so the list, html and github reporters stay on.
    ...(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE ? ([["json"]] as const) : []),
  ],
  // First dev-server compile of a route can be slow; keep generous timeouts
  // rather than flaky wall-clock sleeps (Rule 60.24). Production servers do
  // not compile on request, so CI fails a stuck test sooner.
  timeout: E2E_PRODUCTION_SERVERS ? 30_000 : 60_000,
  // The CI e2e-dev job starts `next dev` cold on 2 vCPUs: a dev-login
  // redirect compiles the server action and /dashboard first, which took
  // over 5 s (run 43942889368; 2.1-2.6 s once warm). Local and production
  // servers keep Playwright's 5 s default.
  expect: {
    timeout: process.env.CI && !E2E_PRODUCTION_SERVERS ? 15_000 : 5_000,
  },
  // CI e2e-dev only: compile the cold dev routes before the first test.
  globalSetup: devServerWarmUp(process.env)
    ? "./e2e/support/warm-up.ts"
    : undefined,
  outputDir: "test-results",
  use: {
    baseURL: E2E_BASE_URL,
    headless: true,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [PROBE_SPEC, BASE_PATH_SPEC],
    },
    {
      name: "role-probe",
      use: { ...devices["Desktop Chrome"], baseURL: E2E_PROBE_BASE_URL },
      testMatch: PROBE_SPEC,
    },
    ...(BASE_PATH_PROJECT
      ? [
          {
            name: "base-path",
            // baseURL is the origin only: a path in baseURL does not prefix
            // goto("/dashboard"), so specs use explicit /llm-lens URLs.
            use: { ...devices["Desktop Chrome"], baseURL: E2E_PREFIX_ORIGIN },
            testMatch: BASE_PATH_SPEC,
          },
        ]
      : []),
  ],
  webServer: [
    {
      // L3c: the dashboard calls LiteLLM server-side, so the dev-login spec
      // needs a real HTTP fake (page.route cannot see that call).
      command: "node e2e/support/fake-litellm-server.mjs",
      url: `http://${E2E_LITELLM_HOST}/team/list`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        E2E_LITELLM_PORT: String(E2E_LITELLM_PORT),
        E2E_LITELLM_SERVICE_KEY,
      },
    },
    // Unit CFG (A9): the main server reads a fixture config.yaml through
    // APP_CONFIG_FILE (e2e/config-file.spec.ts); the probe server keeps the
    // checked-in file, so the app also starts with it.
    devServer({
      port: E2E_PORT,
      baseUrl: E2E_BASE_URL,
      table: E2E_TABLE,
      configFile: "test/fixtures/config/e2e.yaml",
    }),
    devServer({
      port: E2E_PROBE_PORT,
      baseUrl: E2E_PROBE_BASE_URL,
      table: E2E_PROBE_TABLE,
      distDir: E2E_PROBE_DIST_DIR,
    }),
    ...(BASE_PATH_PROJECT ? [prefixedServer()] : []),
  ],
});

// Unit BP: always a production build, because the base path is compiled into
// the bundle (Platform spec - BP-D1, BP-D6). Production refuses the dev-only
// login, so it configures the unusable master user like CI does. Readiness is
// the prefixed health endpoint (BP-D5); AUTH_URL stays origin-only (BP-D9).
function prefixedServer() {
  const base = devServer({
    port: E2E_PREFIX_PORT,
    baseUrl: E2E_PREFIX_ORIGIN,
    table: E2E_TABLE,
    distDir: E2E_PREFIX_DIST_DIR,
  });
  return {
    ...base,
    command: `pnpm exec next build && pnpm exec next start --port ${E2E_PREFIX_PORT}`,
    url: `${E2E_PREFIX_ORIGIN}${E2E_BASE_PATH}/api/health`,
    timeout: 600_000,
    env: {
      ...base.env,
      NEXT_PUBLIC_BASE_PATH: E2E_BASE_PATH,
      NEXT_PUBLIC_APP_URL: `${E2E_PREFIX_ORIGIN}${E2E_BASE_PATH}`,
      AUTH_DEV_LOGIN: "",
      AUTH_MASTER_USERNAME: "e2e-master",
      AUTH_MASTER_PASSWORD_HASH: UNUSABLE_ARGON2ID_HASH,
    },
  };
}

function devServer({
  port,
  baseUrl,
  table,
  distDir,
  configFile,
}: {
  port: number;
  baseUrl: string;
  table: string;
  distDir?: string;
  configFile?: string;
}) {
  return {
    command: E2E_PRODUCTION_SERVERS
      ? `pnpm exec next build && pnpm exec next start --port ${port}`
      : `pnpm exec next dev --port ${port}`,
    url: baseUrl,
    // Dedicated ports so a developer's `pnpm dev` on 3000 (and the observability
    // stack on 3001/3100/9090) is never reused with the wrong env.
    reuseExistingServer: false,
    // Both production builds run at once before any test starts.
    timeout: E2E_PRODUCTION_SERVERS ? 600_000 : 180_000,
    env: {
      // Process env beats Next's .env loading, so pin every var the suite
      // depends on: a developer's gitignored .env/.env.local must not leak in.
      AUTH_URL: baseUrl,
      AUTH_MICROSOFT_ENTRA_ID_ID: "",
      AUTH_MICROSOFT_ENTRA_ID_SECRET: "",
      AUTH_MICROSOFT_ENTRA_ID_ISSUER: "",
      AWS_REGION: "us-east-1",
      AWS_PROFILE: "",
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
      // Real Entra ID secrets are absent in E2E; skip t3-env validation the
      // same way the vitest suite does (see vitest.config.ts).
      SKIP_ENV_VALIDATION: "1",
      // Dev-only local login (auth guide); no Entra vars are set in E2E.
      ...(E2E_PRODUCTION_SERVERS
        ? {
            AUTH_MASTER_USERNAME: "e2e-master",
            AUTH_MASTER_PASSWORD_HASH: UNUSABLE_ARGON2ID_HASH,
          }
        : { AUTH_DEV_LOGIN: "true" }),
      APP_ENV: "dev",
      // The session-forging helper signs JWTs with this same value — the
      // Auth.js proxy and authorized() callback run unchanged (no bypass).
      AUTH_SECRET: E2E_AUTH_SECRET,
      NEXT_PUBLIC_APP_URL: baseUrl,
      // Platform BP-D15: pin "no prefix" (parseBasePath treats "" as none) so a
      // copied .env.local cannot 404 "/"; prefixedServer() overrides it below.
      NEXT_PUBLIC_BASE_PATH: "",
      // SKIP_ENV_VALIDATION bypasses the schema default, so server and client
      // would render different sidebar text and fail hydration.
      NEXT_PUBLIC_ORG_NAME: "Organization",
      DYNAMODB_TABLE_NAME: table,
      DYNAMODB_ENDPOINT: e2eDynamoEndpoint(process.env),
      // L3c: the server-side LiteLLM calls reach the fake above.
      LITELLM_SERVICE_KEY: E2E_LITELLM_SERVICE_KEY,
      LITELLM_ALLOWED_HOSTS: E2E_LITELLM_HOST,
      ...(distDir === undefined ? {} : { NEXT_DIST_DIR: distDir }),
      // next.config.ts: no persistent Turbopack dev cache under e2e (docs/guides/testing.md).
      ...(E2E_PRODUCTION_SERVERS ? {} : { E2E_DEV_NO_FS_CACHE: "1" }),
      // Named only for the server that needs a fixture; otherwise the loader
      // uses the checked-in config/config.yaml.
      ...(configFile === undefined ? {} : { APP_CONFIG_FILE: configFile }),
    },
  };
}
