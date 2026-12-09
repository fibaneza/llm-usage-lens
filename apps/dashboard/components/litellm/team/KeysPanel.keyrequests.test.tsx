import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import { queryKeys } from "@/lib/query/keys";
import { renderWithProviders } from "@/test/support/render-providers";

import { LiteLLMSection } from "../LiteLLMSection";
import { KeysPanel } from "./KeysPanel";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 4
// (approve and reject belong to the callers of generateMemberKey on the team;
// reject takes an optional reason), flow 9 (Team page -> Keys: the open
// requests with Approve and Reject, an AlertDialog naming the person, the
// models and the limits), "Shown only when usable" (hidden, never dead: the
// control needs its own toggle and generateMemberKey), flow 8 (reason rendered
// as text only); Design System (a section that lists rows shows the shared
// EmptyState when it has none; dialog state lives outside row and card
// renders); test T-L7-9. Roles, races and the 409s are proved with the routes.
//
// Contract for the developer: KeysPanel renders, above or below the keys, a
// section headed "Key requests" for the pending requests of
// GET /api/litellm/key-requests?teamId=<teamId>. With no request, a failed or a
// refused read (403/404) the section renders NOTHING (no heading, no
// EmptyState: the keys' own empty state stays the only one). Each request is an
// item naming the requester, the models and the limits, with "Approve" and
// "Reject" buttons; Approve is shown when `enabledOperations` of the team
// detail holds approveKeyRequest and generateMemberKey, Reject when it holds
// rejectKeyRequest and generateMemberKey. Each button opens an AlertDialog
// (confirm "Approve request" / "Reject request"); Approve POSTs
// /api/litellm/key-requests/[id]/approve with no required body, Reject POSTs
// .../reject with { reason } only when a reason was typed (label "Reason").
vi.mock(
  "@/components/display/EmptyState",
  () => import("@/test/support/empty-state-probe"),
);

const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const detail = (enabledOperations: string[]) => ({
  connected: true,
  spendSource: "litellm-team",
  team: {
    alias: "Payments",
    spend: 321.75,
    maxBudget: 500,
    softBudget: 400,
    budgetDuration: "30d",
    models: ["claude-sonnet"],
    rpmLimit: null,
    tpmLimit: null,
  },
  daily: [],
  enabledOperations,
});

const request = (over: Record<string, unknown> = {}) => ({
  id: REQUEST_ID,
  teamId: "t1",
  teamName: "Payments",
  requester: {
    oid: "oid-ada",
    displayName: "Ada Lovelace",
    email: "ada@example.test",
  },
  models: ["claude-sonnet", "claude-haiku"],
  maxBudget: 25,
  budgetDuration: "30d",
  rpmLimit: 3,
  tpmLimit: 1000,
  expiryDays: 30,
  alias: "ci-key",
  reason: "<b>Launch</b> week",
  status: "pending",
  createdAt: "2026-11-14T09:00:00.000Z",
  requestExpiresAt: "2026-11-21T09:00:00.000Z",
  decidedAt: null,
  decidedBy: null,
  rejectReason: null,
  revealExpiresAt: null,
  tokenId: null,
  ...over,
});

const BOTH = ["approveKeyRequest", "rejectKeyRequest", "generateMemberKey"];

type Call = { method: string; path: string; body: unknown };
function stub(
  opts: {
    ops?: string[];
    items?: () => unknown[];
    list?: () => Response;
    decide?: () => Response;
  } = {},
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: path + url.search, body });
      if (path === "/api/litellm/teams/t1/keys") {
        return apiResponse({ data: { connected: true, items: [] } });
      }
      if (path === "/api/litellm/teams/t1/members") {
        return apiResponse({ data: { connected: true, items: [] } });
      }
      if (path === "/api/litellm/key-requests" && method === "GET") {
        return (
          opts.list?.() ??
          apiResponse({ data: { items: opts.items?.() ?? [request()] } })
        );
      }
      if (method === "POST" && /\/(approve|reject)$/.test(path)) {
        return (
          opts.decide?.() ??
          apiResponse({ data: { request: request({ status: "approved" }) } })
        );
      }
      return apiResponse({ data: detail(opts.ops ?? BOTH) });
    }),
  );
  return {
    calls,
    listCalls: () =>
      calls.filter(
        (c) =>
          c.method === "GET" && c.path.startsWith("/api/litellm/key-requests"),
      ),
    posts: () => calls.filter((c) => c.method === "POST"),
  };
}

const renderKeys = () =>
  renderWithProviders(
    <LiteLLMSection title="Keys">
      <KeysPanel teamId="t1" capabilities={{ canRaiseLimits: false }} />
    </LiteLLMSection>,
  );
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const HEADING = { name: /key requests/i };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("KeysPanel: the open key requests of the team (flow 9; T-L7-9)", () => {
  it("reads the team's requests with ?teamId= and lists each with the person, the models and the limits as text", async () => {
    const api = stub();
    renderKeys();
    expect(await screen.findByRole("heading", HEADING)).toBeVisible();
    expect(api.listCalls()[0]?.path).toBe(
      "/api/litellm/key-requests?teamId=t1",
    );
    const item = screen.getByText(/Ada Lovelace/).closest("li");
    if (!item) throw new Error("the request is not a list item");
    expect(item).toHaveTextContent("claude-sonnet");
    expect(item).toHaveTextContent("claude-haiku");
    expect(item).toHaveTextContent(/30 days/i);
    expect(within(item).getByText("<b>Launch</b> week")).toBeVisible();
    expect(document.querySelector("b")).toBeNull();
  });

  it("with no open request the section is absent and the keys' own EmptyState stays the only one (T-P5S3)", async () => {
    stub({ items: () => [] });
    renderKeys();
    expect(await screen.findByTestId("empty-state")).toHaveTextContent(
      /no keys/i,
    );
    expect(screen.queryByRole("heading", HEADING)).toBeNull();
    expect(screen.getAllByTestId("empty-state")).toHaveLength(1);
  });

  it.each([
    ["a refused read (403)", () => apiError(403, "FORBIDDEN", "no")],
    ["an out-of-scope read (404)", () => apiError(404, "NOT_FOUND", "no")],
    ["a failed read (500)", () => apiError(500, "INTERNAL_ERROR", "boom")],
  ])("%s renders nothing and never breaks the keys", async (_n, list) => {
    stub({ list });
    renderKeys();
    expect(await screen.findByTestId("empty-state")).toBeVisible();
    expect(screen.queryByRole("heading", HEADING)).toBeNull();
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
  });
});

describe("KeysPanel: Approve and Reject are hidden, never dead (flow 4; T-L7-9)", () => {
  it("with every toggle on both buttons are offered", async () => {
    stub();
    renderKeys();
    await screen.findByRole("heading", HEADING);
    expect(screen.getByRole("button", { name: /^approve/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /^reject/i })).toBeVisible();
  });

  it.each([
    [
      "approveKeyRequest is off",
      ["rejectKeyRequest", "generateMemberKey"],
      false,
      true,
    ],
    [
      "rejectKeyRequest is off",
      ["approveKeyRequest", "generateMemberKey"],
      true,
      false,
    ],
    [
      "generateMemberKey is off",
      ["approveKeyRequest", "rejectKeyRequest"],
      false,
      false,
    ],
  ])("%s", async (_n, ops, approve, reject) => {
    stub({ ops });
    renderKeys();
    await screen.findByText(/Ada Lovelace/);
    expect(!!screen.queryByRole("button", { name: /^approve/i })).toBe(approve);
    expect(!!screen.queryByRole("button", { name: /^reject/i })).toBe(reject);
  });
});

describe("KeysPanel: the Approve and Reject dialogs (flow 9; T-L7-9)", () => {
  it("Approve asks in an AlertDialog naming the person, the models and the limits before anything is sent, then POSTs once", async () => {
    const api = stub();
    renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Ada Lovelace");
    expect(dialog).toHaveTextContent("claude-sonnet");
    expect(dialog).toHaveTextContent("claude-haiku");
    expect(dialog).toHaveTextContent(/25/);
    expect(dialog).toHaveTextContent(/1000|1,000/);
    expect(api.posts()).toHaveLength(0);
    await u.click(
      within(dialog).getByRole("button", { name: "Approve request" }),
    );
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.path).toBe(
      `/api/litellm/key-requests/${REQUEST_ID}/approve`,
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("Cancel sends nothing", async () => {
    const api = stub();
    renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("alertdialog");
    await u.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.posts()).toHaveLength(0);
  });

  it("Reject names the person, takes an optional reason (280 characters) and POSTs it only when typed", async () => {
    const api = stub({
      decide: () =>
        apiResponse({ data: { request: request({ status: "rejected" }) } }),
    });
    renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^reject/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Ada Lovelace");
    const field = within(dialog).getByLabelText(/reason/i);
    await u.click(field);
    await u.paste("x".repeat(300));
    expect((field as HTMLTextAreaElement).value).toHaveLength(280);
    await u.clear(field);
    await u.type(field, "Use the shared key");
    await u.click(
      within(dialog).getByRole("button", { name: "Reject request" }),
    );
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]).toMatchObject({
      path: `/api/litellm/key-requests/${REQUEST_ID}/reject`,
      body: { reason: "Use the shared key" },
    });
  });

  it("Reject with no reason sends no reason", async () => {
    const api = stub({
      decide: () =>
        apiResponse({ data: { request: request({ status: "rejected" }) } }),
    });
    renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^reject/i }));
    const dialog = await screen.findByRole("alertdialog");
    await u.click(
      within(dialog).getByRole("button", { name: "Reject request" }),
    );
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.body ?? {}).toEqual({});
  });

  it("a refused decision (409) shows the server's message and keeps the request listed", async () => {
    stub({
      decide: () =>
        apiError(409, "CONFLICT", "The request has already been decided"),
    });
    renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("alertdialog");
    await u.click(
      within(dialog).getByRole("button", { name: "Approve request" }),
    );
    expect(await screen.findByText(/already been decided/i)).toBeVisible();
    expect(screen.getByText(/Ada Lovelace/)).toBeVisible();
  });

  it("the open dialog survives a refetch that adds another request above it (dialog state lives outside the row)", async () => {
    let items = [request()];
    const api = stub({ items: () => items });
    const { client } = renderKeys();
    const u = user();
    await u.click(await screen.findByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Ada Lovelace");
    items = [
      request({
        id: OTHER_ID,
        requester: {
          oid: "oid-bob",
          displayName: "Bob Newcomer",
          email: "bob@example.test",
        },
        createdAt: "2026-11-14T08:00:00.000Z",
      }),
      request(),
    ];
    const before = api.listCalls().length;
    // PERF-2: 60 s staleTime means focus no longer refetches; invalidate.
    await client.invalidateQueries({ queryKey: queryKeys.litellm.all });
    await waitFor(() => expect(api.listCalls().length).toBeGreaterThan(before));
    await screen.findByText(/Bob Newcomer/);
    const still = screen.getByRole("alertdialog");
    expect(still).toHaveTextContent("Ada Lovelace");
    await u.click(
      within(still).getByRole("button", { name: "Approve request" }),
    );
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.path).toBe(
      `/api/litellm/key-requests/${REQUEST_ID}/approve`,
    );
  });
});
