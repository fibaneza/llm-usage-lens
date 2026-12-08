import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  type BrowserContext,
  type Page,
  type Route,
  test,
} from "@playwright/test";

import { waitForHydration } from "./support/hydration";
import { signInAsTestUser } from "./support/session";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flows 1, 4, 5
// and 9 (a member of a linked team requests a key on My usage; a lead
// approves it from the Team page -> Keys in an AlertDialog naming the person,
// the models and the limits; the member then uses "Create and reveal once",
// the value is shown once and is gone after Close), "Shown only when usable"
// (hidden, never dead), LT9 and LT39; test T-L7-10: "a member requests, a
// lead approves, the member reveals; axe on the form and the dialogs". Rule
// 70.12: one spec for the journey; the rules (roles, limits, states, the 409s)
// are proved by the route integration tests, so every API response here is a
// fixture held in one shared state (Rule 60.24). A real team Lead cannot be
// forged in the default project (Lead scope lives in DynamoDB), so
// internal-org-admin stands in for the lead, as in manage-team-views.spec.ts.
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const VALUE = "sk-E2E-REVEALED-ONCE-0001";
const TEAM = "team-payments";

type RequestState = {
  status: "pending" | "approved" | "rejected" | "revealed";
};
const state: RequestState & {
  posted: unknown[];
  approvals: string[];
  reveals: string[];
} = {
  status: "pending",
  posted: [],
  approvals: [],
  reveals: [],
};

const view = () => ({
  id: REQUEST_ID,
  teamId: TEAM,
  teamName: "Payments",
  requester: {
    oid: "e2e-member",
    displayName: "Ada Lovelace",
    email: "ada@example.test",
  },
  models: ["claude-sonnet"],
  maxBudget: null,
  budgetDuration: null,
  rpmLimit: 3,
  tpmLimit: null,
  expiryDays: 30,
  alias: "ci-key",
  reason: "For the <b>CI</b> runner",
  status: state.status,
  createdAt: "2026-11-14T09:00:00.000Z",
  requestExpiresAt: "2026-11-21T09:00:00.000Z",
  decidedAt: state.status === "pending" ? null : "2026-11-14T10:00:00.000Z",
  decidedBy: null,
  rejectReason: null,
  revealExpiresAt:
    state.status === "approved" || state.status === "revealed"
      ? "2026-11-21T10:00:00.000Z"
      : null,
  tokenId: state.status === "revealed" ? "tok-e2e" : null,
});

const fulfil = (body: unknown, status = 200) => ({
  status,
  json: { data: body },
});
const notFound = (r: Route) =>
  r.fulfill({
    status: 404,
    json: { error: { code: "NOT_FOUND", message: "not found" } },
  });

const ME_SESSION = {
  oid: "e2e-member",
  email: "ada@example.test",
  roles: ["internal-viewer"],
  usageIdentities: ["ada@example.test"],
  global: false,
  memberTeamId: TEAM,
  memberTeamVisible: true,
  leadEmail: "lead@example.test",
  teamScopes: [],
  departmentScopes: [],
};
const ME_USAGE = {
  totals: { cost: 12.5, inputTokens: 1200, outputTokens: 300, invocations: 42 },
  daily: [],
  byModel: [],
};

async function mockMember(page: Page) {
  await page.route(/\/api\/sync-status(\?|$)/, (r) =>
    r.fulfill(fulfil({ state: "never-synced" })),
  );
  await page.route(/\/api\/me(\?|$)/, (r) => r.fulfill(fulfil(ME_SESSION)));
  await page.route(/\/api\/me\/usage(\?|$)/, (r) =>
    r.fulfill(fulfil(ME_USAGE)),
  );
  await page.route(/\/api\/notifications(\?|$)/, (r) =>
    r.fulfill(fulfil({ items: [], unreadCount: 0 })),
  );
  await page.route(/\/api\/budget-reset-requests\/mine(\?|$)/, (r) =>
    r.fulfill(
      fulfil({
        teamId: TEAM,
        eligibility: { canRequest: false, reason: "disabled" },
        open: null,
        recent: [],
      }),
    ),
  );
  await page.route(/\/api\/budget-resets(\?|$)/, (r) =>
    r.fulfill(fulfil({ teams: [], own: { count: 0, amount: 0 } })),
  );
  await page.route(/\/api\/litellm\/combined\/me(\?|$)/, (r) =>
    r.fulfill(
      fulfil({
        visibility: "hidden",
        configured: true,
        gatewayConfigured: false,
      }),
    ),
  );
  await page.route(/\/api\/litellm\/me(\?|$)/, (r) =>
    r.fulfill(
      fulfil({
        linked: true,
        spend: 5,
        maxBudget: 100,
        daily: [{ date: "2026-01-12", spend: 5 }],
        keys: [],
        teams: [{ teamId: TEAM, teamName: "Payments", linked: true }],
        enabledOperations: [
          "requestKey",
          "revealKeyRequest",
          "generateMemberKey",
        ],
      }),
    ),
  );
  await page.route(/\/api\/litellm\/key-requests(\?|$)/, async (r) => {
    if (r.request().method() === "POST") {
      state.posted.push(r.request().postDataJSON());
      state.status = "pending";
      return r.fulfill(fulfil({ request: view() }, 201));
    }
    return r.fulfill(
      fulfil({
        items:
          state.status === "pending" && state.posted.length === 0
            ? []
            : [view()],
      }),
    );
  });
  await page.route(/\/api\/litellm\/key-requests\/[^/]+\/reveal(\?|$)/, (r) => {
    state.reveals.push(new URL(r.request().url()).pathname);
    state.status = "revealed";
    return r.fulfill(fulfil({ key: VALUE, tokenId: "tok-e2e" }));
  });
}

async function mockLead(page: Page) {
  // Playwright runs matching routes in reverse registration order: register the
  // catch-all first so the specific handlers below win (T-L7-10).
  await page.route(/\/api\/litellm\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    const body: Record<string, unknown> = {
      "/api/litellm/me": {
        linked: false,
        enabledOperations: [
          "approveKeyRequest",
          "rejectKeyRequest",
          "generateMemberKey",
        ],
        teams: [
          {
            teamId: TEAM,
            teamName: "Payments",
            linked: true,
            configurable: true,
          },
        ],
      },
      [`/api/litellm/teams/${TEAM}`]: {
        connected: true,
        spendSource: "litellm-team",
        team: {
          alias: "Payments",
          spend: 321.75,
          maxBudget: 500,
          softBudget: null,
          budgetDuration: "30d",
          models: ["claude-sonnet"],
          rpmLimit: null,
          tpmLimit: null,
        },
        daily: [],
        enabledOperations: [
          "approveKeyRequest",
          "rejectKeyRequest",
          "generateMemberKey",
        ],
      },
      [`/api/litellm/teams/${TEAM}/members`]: { connected: true, items: [] },
      [`/api/litellm/teams/${TEAM}/keys`]: { connected: true, items: [] },
      "/api/litellm/models": { items: ["claude-sonnet"] },
    };
    return path in body ? route.fulfill(fulfil(body[path])) : notFound(route);
  });
  await page.route(/\/api\/sync-status(\?|$)/, (r) =>
    r.fulfill(fulfil({ state: "never-synced" })),
  );
  await page.route(/\/api\/notifications(\?|$)/, (r) =>
    r.fulfill(fulfil({ items: [], unreadCount: 0 })),
  );
  await page.route(/\/api\/budget-resets(\?|$)/, (r) =>
    r.fulfill(fulfil({ teams: [], own: { count: 0, amount: 0 } })),
  );
  await page.route(/\/api\/budget-reset-requests(\?|$)/, (r) =>
    r.fulfill(fulfil({ items: [] })),
  );
  await page.route(/\/api\/access\/org-units(\?|$)/, (r) =>
    r.fulfill(
      fulfil({
        teams: [{ id: TEAM, name: "Payments", departmentId: "d1" }],
        departments: [{ id: "d1", name: "Engineering" }],
      }),
    ),
  );
  await page.route(
    /\/api\/litellm\/key-requests\/[^/]+\/approve(\?|$)/,
    (r) => {
      state.approvals.push(new URL(r.request().url()).pathname);
      state.status = "approved";
      return r.fulfill(fulfil({ request: view() }));
    },
  );
  await page.route(/\/api\/litellm\/key-requests(\?|$)/, (r) =>
    r.fulfill(fulfil({ items: state.status === "pending" ? [view()] : [] })),
  );
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await waitForHydration(page);
}

async function expectNoBlockingViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(
    results.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.target.join(" ")),
      })),
  ).toEqual([]);
}

test.describe.configure({ mode: "serial" });

test.describe("Key requests: a member requests, a lead approves, the member reveals (L7 flows 1, 4, 5, 9; T-L7-10)", () => {
  test.beforeAll(() => {
    state.status = "pending";
    state.posted = [];
    state.approvals = [];
    state.reveals = [];
  });

  test("the member asks for a key on My usage: the form is labelled, axe clean, and the request is sent with only the filled fields", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-viewer"],
      oid: "e2e-member",
    });
    await mockMember(page);
    await open(page, "/dashboard/me");
    await page.getByRole("button", { name: "Request a key" }).click();
    const dialog = page.getByRole("dialog", { name: "Request a key" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/models/i).fill("claude-sonnet");
    await dialog.getByLabel(/requests per minute/i).fill("3");
    await dialog.getByLabel(/expiry/i).fill("30");
    await dialog.getByLabel(/alias/i).fill("ci-key");
    await dialog.getByLabel(/reason/i).fill("For the <b>CI</b> runner");
    await expectNoBlockingViolations(page);
    await dialog.getByRole("button", { name: "Send request" }).click();
    await expect(dialog).toBeHidden();
    expect(state.posted).toEqual([
      {
        teamId: TEAM,
        models: ["claude-sonnet"],
        rpmLimit: 3,
        expiryDays: 30,
        alias: "ci-key",
        reason: "For the <b>CI</b> runner",
      },
    ]);
    await expect(
      page.getByRole("heading", { name: /your key requests/i }),
    ).toBeVisible();
    await expect(page.getByText(/pending/i).first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create and reveal once" }),
    ).toHaveCount(0);
  });

  test("the lead sees the open request on the Team page and approves it in an AlertDialog naming the person, the models and the limits, axe clean", async ({
    browser,
  }) => {
    const context: BrowserContext = await browser.newContext();
    try {
      await signInAsTestUser(context, { roles: ["internal-org-admin"] });
      const page = await context.newPage();
      await mockLead(page);
      await open(page, `/dashboard/manage/team/${TEAM}?view=keys`);
      const item = page
        .getByRole("listitem")
        .filter({ hasText: "Ada Lovelace" });
      await expect(item).toBeVisible();
      await expect(item).toContainText("claude-sonnet");
      await expect(item.getByText("For the <b>CI</b> runner")).toBeVisible();

      await item.getByRole("button", { name: /^approve/i }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Ada Lovelace");
      await expect(dialog).toContainText("claude-sonnet");
      expect(state.approvals).toHaveLength(0);
      await expectNoBlockingViolations(page);

      await dialog.getByRole("button", { name: "Approve request" }).click();
      await expect
        .poll(() => state.approvals)
        .toEqual([`/api/litellm/key-requests/${REQUEST_ID}/approve`]);
    } finally {
      await context.close();
    }
  });

  test("the member reveals the key once: the value is in a dialog with Copy, axe clean, and gone after Close", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-viewer"],
      oid: "e2e-member",
    });
    await mockMember(page);
    await open(page, "/dashboard/me");
    await page.getByRole("button", { name: "Create and reveal once" }).click();
    const dialog = page.getByRole("dialog", { name: /key generated/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(VALUE)).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Copy key" }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
    expect(state.reveals).toEqual([
      `/api/litellm/key-requests/${REQUEST_ID}/reveal`,
    ]);

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(VALUE)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Create and reveal once" }),
    ).toHaveCount(0);
    await page.reload();
    await waitForHydration(page);
    await expect(page.getByText(VALUE)).toHaveCount(0);
  });
});

test.describe("Key requests: hidden, never dead (L7 'Shown only when usable'; T-L7-10)", () => {
  test("My usage offers no 'Request a key' while requestKey is off", async ({
    page,
    context,
  }) => {
    await signInAsTestUser(context, {
      roles: ["internal-viewer"],
      oid: "e2e-member",
    });
    await mockMember(page);
    await page.route(/\/api\/litellm\/me(\?|$)/, (r) =>
      r.fulfill(
        fulfil({
          linked: true,
          spend: 5,
          maxBudget: 100,
          daily: [],
          keys: [],
          teams: [{ teamId: TEAM, teamName: "Payments", linked: true }],
          enabledOperations: ["generateMemberKey"],
        }),
      ),
    );
    await open(page, "/dashboard/me");
    await expect(page.getByText("Spend", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Request a key" }),
    ).toHaveCount(0);
  });
});
