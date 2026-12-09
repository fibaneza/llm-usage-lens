import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import { queryKeys } from "@/lib/query/keys";
import { renderWithProviders } from "@/test/support/render-providers";

import { LiteLLMSection } from "./LiteLLMSection";
import { MyUsageSection } from "./MyUsageSection";

// Sources: docs/specs/2026-11-10-litellm.md - "Key requests (L7)" flow 1 (the
// request form on My usage: team, models, optional limits, expiry, alias,
// reason of at most 280 characters, rendered as text only), flow 5 ("Create and
// reveal once": the value shown once with Copy; closing the dialog discards
// it), flow 9 (UI: the form, the caller's requests with their state), "Shown
// only when usable" (the control is shown only while requestKey and
// generateMemberKey are both enabled: hidden, never dead), LT9 and LT39 (the
// value is in memory only while the dialog is open), Design System rules on
// dialogs (dialog state lives outside row and card renders); test T-L7-9. The
// route rules (limits, states, 409s) are proved with the routes; this layer
// tests what the caller sees and the requests it sends (Rule 60.24a).
//
// Contract for the developer:
//   - MyUsageSection renders, for a linked caller, a "Request a key" button
//     (only when `me.enabledOperations` holds requestKey AND generateMemberKey
//     and `me.teams` holds a linked team), a dialog titled "Request a key" and
//     a section headed "Your key requests" listing GET /api/litellm/key-requests.
//   - Form labels: "Team" (when more than one linked team), "Models" (names
//     separated by commas: a member has no read of the team's model list),
//     "Max budget", "Requests per minute", "Tokens per minute", "Expiry
//     (days)", "Alias", "Reason"; submit "Send request" (disabled until models
//     and expiry are filled). POST body: only the filled fields.
//   - An approved request shows "Create and reveal once" when revealKeyRequest
//     and generateMemberKey are enabled; it POSTs .../[id]/reveal once and opens
//     the shared ShownOnceKeyDialog ("Key generated", "Copy key", "Close").
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";
const VALUE = "sk-SHOWN-ONCE-VALUE-0001";
const ALL_ON = [
  "requestKey",
  "revealKeyRequest",
  "generateMemberKey",
  "listKeys",
];

const view = (over: Record<string, unknown> = {}) => ({
  id: REQUEST_ID,
  teamId: "t1",
  teamName: "Payments",
  requester: { oid: "oid-ada", displayName: "Ada", email: "ada@example.test" },
  models: ["claude-sonnet"],
  maxBudget: null,
  budgetDuration: null,
  rpmLimit: 3,
  tpmLimit: null,
  expiryDays: 30,
  alias: "ci-key",
  reason: null,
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

const me = (over: Record<string, unknown> = {}) => ({
  linked: true,
  spend: 5,
  maxBudget: 100,
  daily: [],
  keys: [],
  teams: [{ teamId: "t1", teamName: "Payments", linked: true }],
  enabledOperations: ALL_ON,
  ...over,
});

type Call = { method: string; path: string; body: unknown };
function stub(
  opts: {
    me?: Record<string, unknown>;
    items?: () => unknown[];
    create?: () => Response;
    reveal?: () => Response;
  } = {},
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      if (method === "GET" && path === "/api/litellm/me") {
        return apiResponse({ data: me(opts.me) });
      }
      if (method === "GET" && path === "/api/litellm/key-requests") {
        return apiResponse({ data: { items: opts.items?.() ?? [] } });
      }
      if (method === "POST" && path === "/api/litellm/key-requests") {
        return (
          opts.create?.() ?? apiResponse({ data: { request: view() } }, 201)
        );
      }
      if (method === "POST" && path.endsWith("/reveal")) {
        return (
          opts.reveal?.() ??
          apiResponse({ data: { key: VALUE, tokenId: "tok-1" } })
        );
      }
      return apiResponse({ data: {} });
    }),
  );
  return {
    calls,
    posts: (suffix = "") =>
      calls.filter(
        (c) => c.method === "POST" && c.path.endsWith(`key-requests${suffix}`),
      ),
    gets: () =>
      calls.filter(
        (c) => c.method === "GET" && c.path === "/api/litellm/key-requests",
      ),
  };
}

const renderMyUsage = () =>
  renderWithProviders(
    <LiteLLMSection title="My LiteLLM usage">
      <MyUsageSection />
    </LiteLLMSection>,
  );
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const OPEN = { name: "Request a key" };
const REVEAL = { name: "Create and reveal once" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("My usage: the request control is hidden, never dead (flow 1; T-L7-9)", () => {
  it("a linked caller with requestKey and generateMemberKey on sees 'Request a key'", async () => {
    stub();
    renderMyUsage();
    expect(await screen.findByRole("button", OPEN)).toBeVisible();
  });

  it.each([
    ["requestKey is off", ["generateMemberKey", "revealKeyRequest"]],
    ["generateMemberKey is off", ["requestKey", "revealKeyRequest"]],
    ["both are off", []],
  ])("the control is absent when %s", async (_n, enabledOperations) => {
    stub({ me: { enabledOperations } });
    renderMyUsage();
    expect(await screen.findByText("Spend")).toBeVisible();
    expect(screen.queryByRole("button", OPEN)).toBeNull();
  });

  it("the control is absent when the caller has no linked team", async () => {
    stub({
      me: { teams: [{ teamId: "t9", teamName: "Solo", linked: false }] },
    });
    renderMyUsage();
    expect(await screen.findByText("Spend")).toBeVisible();
    expect(screen.queryByRole("button", OPEN)).toBeNull();
  });

  it("the control is absent when the caller's account is not linked to LiteLLM", async () => {
    stub({ me: { linked: false } });
    renderMyUsage();
    expect(await screen.findByText(/not linked to litellm/i)).toBeVisible();
    expect(screen.queryByRole("button", OPEN)).toBeNull();
  });
});

describe("My usage: the request form (flow 1; T-L7-9)", () => {
  async function openDialog() {
    const u = user();
    await u.click(await screen.findByRole("button", OPEN));
    return { u, dialog: await screen.findByRole("dialog", OPEN) };
  }

  it("sends only the filled fields: the team, the models as a list and the expiry", async () => {
    const api = stub();
    renderMyUsage();
    const { u, dialog } = await openDialog();
    const send = within(dialog).getByRole("button", { name: "Send request" });
    expect(send).toBeDisabled();
    await u.type(
      within(dialog).getByLabelText(/models/i),
      "claude-sonnet, claude-haiku",
    );
    expect(send).toBeDisabled();
    await u.type(within(dialog).getByLabelText(/expiry/i), "30");
    expect(send).toBeEnabled();
    await u.click(send);
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.body).toEqual({
      teamId: "t1",
      models: ["claude-sonnet", "claude-haiku"],
      expiryDays: 30,
    });
  });

  it("sends the optional limits, alias and trimmed reason as numbers and text when filled", async () => {
    const api = stub();
    renderMyUsage();
    const { u, dialog } = await openDialog();
    await u.type(within(dialog).getByLabelText(/models/i), "claude-sonnet");
    await u.type(within(dialog).getByLabelText(/max budget/i), "5");
    await u.type(within(dialog).getByLabelText(/requests per minute/i), "3");
    await u.type(within(dialog).getByLabelText(/tokens per minute/i), "100");
    await u.type(within(dialog).getByLabelText(/expiry/i), "14");
    await u.type(within(dialog).getByLabelText(/alias/i), "ci-key");
    await u.type(within(dialog).getByLabelText(/reason/i), "  Launch week  ");
    await u.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.body).toEqual({
      teamId: "t1",
      models: ["claude-sonnet"],
      maxBudget: 5,
      rpmLimit: 3,
      tpmLimit: 100,
      expiryDays: 14,
      alias: "ci-key",
      reason: "Launch week",
    });
  });

  // LiteLLM spec - Key requests (L7) flow 1: optional budgetDuration in the body.
  it("has a labelled Budget duration field: sent when filled, omitted when empty", async () => {
    const api = stub();
    renderMyUsage();
    const { u, dialog } = await openDialog();
    const duration = within(dialog).getByLabelText(/budget duration/i);
    await u.type(within(dialog).getByLabelText(/models/i), "claude-sonnet");
    await u.type(within(dialog).getByLabelText(/expiry/i), "30");
    await u.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.body).not.toHaveProperty("budgetDuration");

    await u.click(await screen.findByRole("button", OPEN));
    const again = await screen.findByRole("dialog", OPEN);
    await u.type(within(again).getByLabelText(/models/i), "claude-sonnet");
    await u.type(within(again).getByLabelText(/budget duration/i), "30d");
    await u.type(within(again).getByLabelText(/expiry/i), "30");
    await u.click(within(again).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(api.posts()).toHaveLength(2));
    expect(api.posts()[1]?.body).toMatchObject({ budgetDuration: "30d" });
    expect(duration).toBeDefined();
  });

  it("with several linked teams the caller picks the team, and only linked teams are offered", async () => {
    const api = stub({
      me: {
        teams: [
          { teamId: "t1", teamName: "Payments", linked: true },
          { teamId: "t2", teamName: "Search", linked: true },
          { teamId: "t3", teamName: "Unlinked", linked: false },
        ],
      },
    });
    renderMyUsage();
    const { u, dialog } = await openDialog();
    const team = within(dialog).getByLabelText(/team/i);
    expect(within(team).queryByRole("option", { name: "Unlinked" })).toBeNull();
    await u.selectOptions(team, "t2");
    await u.type(within(dialog).getByLabelText(/models/i), "claude-sonnet");
    await u.type(within(dialog).getByLabelText(/expiry/i), "7");
    await u.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(api.posts()).toHaveLength(1));
    expect(api.posts()[0]?.body).toMatchObject({ teamId: "t2" });
  });

  it("the reason field stops at 280 characters and shows the count", async () => {
    stub();
    renderMyUsage();
    const { u, dialog } = await openDialog();
    const field = within(dialog).getByLabelText(/reason/i);
    await u.click(field);
    await u.paste("x".repeat(300));
    expect((field as HTMLTextAreaElement).value).toHaveLength(280);
    expect(within(dialog).getByText("280/280")).toBeVisible();
  });

  it("a refused request shows the server's message in the dialog and keeps it open with what was typed", async () => {
    stub({
      create: () =>
        apiError(400, "BAD_REQUEST", "A model is not available to the team"),
    });
    renderMyUsage();
    const { u, dialog } = await openDialog();
    await u.type(within(dialog).getByLabelText(/models/i), "claude-opus");
    await u.type(within(dialog).getByLabelText(/expiry/i), "30");
    await u.click(within(dialog).getByRole("button", { name: "Send request" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "A model is not available to the team",
    );
    expect(within(dialog).getByLabelText(/models/i)).toHaveValue("claude-opus");
  });

  it("after a successful request the dialog closes and the list is read again", async () => {
    let items: unknown[] = [];
    const api = stub({
      items: () => items,
      create: () => {
        items = [view()];
        return apiResponse({ data: { request: view() } }, 201);
      },
    });
    renderMyUsage();
    const { u, dialog } = await openDialog();
    await u.type(within(dialog).getByLabelText(/models/i), "claude-sonnet");
    await u.type(within(dialog).getByLabelText(/expiry/i), "30");
    await u.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(api.gets().length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText(/pending/i)).toBeVisible();
  });
});

describe("My usage: the caller's requests with their state (flow 9; T-L7-9)", () => {
  const ITEMS = [
    view({ id: REQUEST_ID, status: "approved", alias: "approved-key" }),
    view({ id: SECOND_ID, status: "pending", alias: "pending-key" }),
    view({
      id: "33333333-3333-4333-8333-333333333333",
      status: "rejected",
      alias: "rejected-key",
      rejectReason: "Use the shared key",
    }),
    view({
      id: "44444444-4444-4444-8444-444444444444",
      status: "expired",
      alias: "expired-key",
    }),
    view({
      id: "55555555-5555-4555-8555-555555555555",
      status: "revealed",
      alias: "revealed-key",
      tokenId: "tok-abcdef",
    }),
  ];

  it("lists each request under 'Your key requests' with its state as text and what was asked", async () => {
    stub({ items: () => ITEMS });
    renderMyUsage();
    const heading = await screen.findByRole("heading", {
      name: /your key requests/i,
    });
    expect(heading).toBeVisible();
    for (const alias of [
      "approved-key",
      "pending-key",
      "rejected-key",
      "expired-key",
      "revealed-key",
    ]) {
      expect(screen.getAllByText(alias).length).toBeGreaterThan(0);
    }
    for (const state of [
      /approved/i,
      /pending/i,
      /rejected/i,
      /expired/i,
      /revealed/i,
    ]) {
      expect(screen.getAllByText(state).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText(/claude-sonnet/).length).toBeGreaterThan(0);
  });

  it("a rejected request shows its reason as text", async () => {
    stub({ items: () => ITEMS });
    renderMyUsage();
    expect(await screen.findByText(/use the shared key/i)).toBeVisible();
  });

  it("the reason of a request is text, never HTML", async () => {
    stub({
      items: () => [view({ reason: "<script>alert(1)</script> need a key" })],
    });
    renderMyUsage();
    const reason = await screen.findByText(/need a key/);
    expect(reason).toHaveTextContent("<script>alert(1)</script> need a key");
    expect(document.querySelector("script")).toBeNull();
  });

  it("only the approved request offers 'Create and reveal once'", async () => {
    stub({ items: () => ITEMS });
    renderMyUsage();
    await screen.findByRole("heading", { name: /your key requests/i });
    expect(screen.getAllByRole("button", REVEAL)).toHaveLength(1);
  });

  it.each([
    ["revealKeyRequest is off", ["requestKey", "generateMemberKey"]],
    ["generateMemberKey is off", ["requestKey", "revealKeyRequest"]],
  ])(
    "with %s the reveal control is absent but the states stay",
    async (_n, enabledOperations) => {
      stub({ items: () => ITEMS, me: { enabledOperations } });
      renderMyUsage();
      await screen.findByRole("heading", { name: /your key requests/i });
      expect(screen.queryByRole("button", REVEAL)).toBeNull();
    },
  );

  it("with no requests there is no 'Your key requests' list", async () => {
    stub({ items: () => [] });
    renderMyUsage();
    expect(await screen.findByText("Spend")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: /your key requests/i }),
    ).toBeNull();
  });
});

describe("My usage: Create and reveal once (flow 5; LT9, LT39; T-L7-9)", () => {
  const APPROVED = [view({ status: "approved", alias: "approved-key" })];

  it("POSTs the reveal once and shows the value in a dialog with Copy; closing discards it from the page", async () => {
    const api = stub({ items: () => APPROVED });
    renderMyUsage();
    const u = user();
    await u.click(await screen.findByRole("button", REVEAL));
    const dialog = await screen.findByRole("dialog", {
      name: /key generated/i,
    });
    expect(within(dialog).getByText(VALUE)).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Copy key" }),
    ).toBeVisible();
    expect(api.posts(`/${REQUEST_ID}/reveal`)).toHaveLength(1);
    expect(api.posts(`/${REQUEST_ID}/reveal`)[0]?.path).toBe(
      `/api/litellm/key-requests/${REQUEST_ID}/reveal`,
    );

    await u.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(VALUE);
  });

  it("a double click makes one reveal request (the second would be a 409 on the server)", async () => {
    const api = stub({ items: () => APPROVED });
    renderMyUsage();
    const u = user();
    const button = await screen.findByRole("button", REVEAL);
    await u.dblClick(button);
    await screen.findByRole("dialog", { name: /key generated/i });
    expect(api.posts(`/${REQUEST_ID}/reveal`)).toHaveLength(1);
  });

  it("the dialog survives the list refresh that turns the request into 'revealed' (dialog state lives outside the row)", async () => {
    let revealed = false;
    const api = stub({
      items: () => [
        view({
          status: revealed ? "revealed" : "approved",
          tokenId: revealed ? "tok-1" : null,
        }),
      ],
      reveal: () => {
        revealed = true;
        return apiResponse({ data: { key: VALUE, tokenId: "tok-1" } });
      },
    });
    renderMyUsage();
    const u = user();
    await u.click(await screen.findByRole("button", REVEAL));
    await screen.findByRole("dialog", { name: /key generated/i });
    await waitFor(() => expect(api.gets().length).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(screen.queryByRole("button", REVEAL)).toBeNull(),
    );
    expect(
      screen.getByRole("dialog", { name: /key generated/i }),
    ).toBeVisible();
    expect(screen.getByText(VALUE)).toBeVisible();
  });

  it("the dialog also survives a refetch triggered while it is open (window focus)", async () => {
    const api = stub({ items: () => APPROVED });
    const { client } = renderMyUsage();
    const u = user();
    await u.click(await screen.findByRole("button", REVEAL));
    await screen.findByRole("dialog", { name: /key generated/i });
    const before = api.gets().length;
    // PERF-2: LiteLLM reads have a 60 s staleTime, so a focus no longer
    // refetches; an invalidation is the refetch that still proves the point.
    await client.invalidateQueries({ queryKey: queryKeys.litellm.all });
    await waitFor(() => expect(api.gets().length).toBeGreaterThan(before));
    expect(screen.getByText(VALUE)).toBeVisible();
  });

  it("a refused reveal (409) shows the server's message, opens no dialog and leaves the control in place", async () => {
    stub({
      items: () => APPROVED,
      reveal: () =>
        apiError(409, "CONFLICT", "The request no longer fits the team"),
    });
    renderMyUsage();
    const u = user();
    await u.click(await screen.findByRole("button", REVEAL));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The request no longer fits the team",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", REVEAL)).toBeEnabled();
    expect(document.body.textContent).not.toContain(VALUE);
  });
});
