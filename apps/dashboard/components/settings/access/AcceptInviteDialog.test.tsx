import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fail, ok, stubAccessApi } from "@/test/fakes/access-ui-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { AcceptInviteDialog } from "./AcceptInviteDialog";

// Sources: Access Control - "Accept a pending invite" (INV1: server-computed
// candidates, never typed; the key shown against UPN and email with the
// mismatch marked; refusals) as amended by unit TM2, 2026-11-27 ("Approve, a
// confirmation": one candidate -> "Approve <name> (<email>)? They join <team>
// now."; none -> "This person has not signed in yet. They join at their first
// SSO sign-in." and no Approve button; several -> a choice among the
// candidates; `reason` optional and not asked; no directory search), the API
// routes row .../candidates (no `q`), "Placing a person by hand" (INV2:
// preselect only when exactly one candidate is exact, T-IV2); tests T-TM2,
// T-TM3, T-R4-1; threats T-INV1, T-INV3, T-INV4, T-INV6; Rule 60.24a.
//
// Module under test: `components/settings/access/AcceptInviteDialog.tsx`
//   <AcceptInviteDialog
//     teamId="team-pay" teamName="Payments" inviteKey="jane@example.com"
//     onClose={() => void}
//     onAccepted={(oid: string) => void} />
// (TM2: the `canSearch` prop is gone.) Opens as role "dialog" and loads GET
// /api/teams/<teamId>/members/pending/<encodeURIComponent(inviteKey)>/candidates
// with no query string; the response is { data: { items: Candidate[] } }.
// The one write is POST .../accept with { oid } (no reason), from the button
// "Approve".
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const KEY = "jane@example.com";
const BASE = `/api/teams/team-pay/members/pending/${KEY}`;
const CANDIDATES = `GET ${BASE}/candidates`;
const ACCEPT = `POST ${BASE}/accept`;
const guest = {
  oid: "oid-jane",
  displayName: "Jane Doe",
  upn: "jane_example.com#EXT#@tenant.onmicrosoft.com",
  email: "jane@example.com",
  exact: false,
  signal: "guest-upn",
};
const exact = {
  oid: "oid-other",
  displayName: "Jane Other",
  upn: "jane@example.com",
  email: "jane@example.com",
  exact: true,
  signal: "upn",
};
const emailOnly = {
  oid: "oid-mail",
  displayName: "Mail Only",
  upn: "mo@corp.example.com",
  email: KEY,
  exact: false,
  signal: "email",
};
const list = (...items: unknown[]) => ({ items });

function setup(routes: Record<string, unknown>) {
  const api = stubAccessApi(routes);
  const onClose = vi.fn();
  const onAccepted = vi.fn();
  renderWithProviders(
    <AcceptInviteDialog
      teamId="team-pay"
      teamName="Payments"
      inviteKey={KEY}
      onClose={onClose}
      onAccepted={onAccepted}
    />,
  );
  return { api, onClose, onAccepted };
}

const approveButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Approve" });

async function approveOne(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/They join Payments now/);
  await user.click(approveButton(dialog));
}

// T-TM3: one candidate confirms, none explains, several offers the choice.
describe("AcceptInviteDialog states (T-TM3)", () => {
  it("one candidate: 'Approve <name> (<email>)? They join <team> now.' and the button Approve, no radio", async () => {
    setup({ [CANDIDATES]: list(guest) });
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/They join Payments now/);
    expect(dialog).toHaveTextContent(
      "Approve Jane Doe (jane@example.com)? They join Payments now.",
    );
    expect(approveButton(dialog)).toBeEnabled();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("no candidate: says the person has not signed in yet, offers Close only and no Approve", async () => {
    setup({ [CANDIDATES]: list() });
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "This person has not signed in yet. They join at their first SSO sign-in.",
      ),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: /approve/i }),
    ).not.toBeInTheDocument();
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b).toHaveAccessibleName(/^close$/i);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("several candidates: a radio choice listing name, UPN and email; Approve is off until one is chosen", async () => {
    const user = userEvent.setup();
    setup({ [CANDIDATES]: list(guest, emailOnly) });
    const dialog = await screen.findByRole("dialog");
    const jane = await within(dialog).findByRole("radio", { name: /Jane Doe/ });
    expect(jane.closest("label, li, div")).toHaveTextContent(guest.upn);
    expect(jane.closest("label, li, div")).toHaveTextContent(guest.email);
    expect(
      within(dialog).getByRole("radio", { name: /Mail Only/ }),
    ).toBeVisible();
    expect(approveButton(dialog)).toBeDisabled();
    await user.click(jane);
    expect(approveButton(dialog)).toBeEnabled();
  });

  it("marks where the UPN or email differs from the invite key, and only there", async () => {
    setup({
      [CANDIDATES]: list(guest, exact, {
        oid: "oid-x",
        displayName: "Xavier",
        upn: "x@corp.example.com",
        email: "jane.d@example.com",
        exact: false,
        signal: "email",
      }),
    });
    await screen.findByRole("radio", { name: /Jane Doe/ });
    const rowOf = (n: RegExp) =>
      screen.getByRole("radio", { name: n }).closest("label, li, div")!;
    expect(rowOf(/Jane Doe/)).toHaveTextContent(/UPN differs/i);
    expect(rowOf(/Jane Doe/)).not.toHaveTextContent(/email differs/i);
    expect(rowOf(/Jane Other/)).not.toHaveTextContent(/differs/i);
    expect(rowOf(/Xavier/)).toHaveTextContent(/UPN differs/i);
    expect(rowOf(/Xavier/)).toHaveTextContent(/email differs/i);
  });

  // T-TM3, spec "Accept a pending invite": no directory search, no reason.
  it.each([
    ["one candidate", [guest], /They join Payments now/],
    ["several candidates", [guest, exact], /Jane Other/],
    ["no candidate", [], /has not signed in yet/],
  ])(
    "%s: no search box, no reason field, and the candidates read carries no query",
    async (_name, candidates, settled) => {
      const { api } = setup({ [CANDIDATES]: list(...candidates) });
      await screen.findByText(settled);
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/reason/i)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /search/i }),
      ).not.toBeInTheDocument();
      expect(api.to(CANDIDATES).length).toBeGreaterThan(0);
      for (const call of api.to(CANDIDATES)) expect(call.search).toBe("");
    },
  );

  it("is titled with the invite key and the word Approve, never 'Approve and add' or 'Accept invite' (T-TM3 label)", async () => {
    setup({ [CANDIDATES]: list(guest) });
    const dialog = await screen.findByRole("dialog", { name: /approve/i });
    expect(dialog).toHaveTextContent(KEY);
    expect(screen.queryByText(/approve and add/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/accept invite/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /approve and add|add to team/i }),
    ).not.toBeInTheDocument();
  });

  it("a candidates read that fails shows an inline alert and no Approve button", async () => {
    setup({ [CANDIDATES]: () => fail(404, "NOT_FOUND") });
    const message = await screen.findByRole("alert");
    expect(message).toHaveTextContent(/no longer exists/i);
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
  });
});

// T-TM2 (client side): the body is { oid } only; the one write is the
// button Approve; refusals stay inline and change nothing.
describe("AcceptInviteDialog approve (T-TM2, T-R4-1)", () => {
  it("Approve with one candidate posts exactly { oid } (no reason), once, and reports the oid", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(guest),
      [ACCEPT]: () => ok({ oid: "oid-jane", teamId: "team-pay" }),
    });
    await approveOne(user);
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith("oid-jane"));
    expect(api.writes()).toHaveLength(1);
    expect(api.writes()[0]?.body).toEqual({ oid: "oid-jane" });
  });

  it("nothing is sent before Approve is clicked", async () => {
    const { api } = setup({ [CANDIDATES]: list(guest) });
    await screen.findByText(/They join Payments now/);
    expect(api.writes()).toEqual([]);
  });

  it("Approve with several candidates posts the chosen oid only", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(guest, emailOnly),
      [ACCEPT]: () => ok({ oid: "oid-mail", teamId: "team-pay" }),
    });
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("radio", { name: /Mail Only/ }),
    );
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith("oid-mail"));
    expect(api.writes()[0]?.body).toEqual({ oid: "oid-mail" });
  });

  // T-INV3, T-INV4, T-INV6 and the matrix: 409 refusals stay inline, no change.
  it.each([
    ["CONFLICT", /reload/i],
    ["MANAGED_BY_SSO", /entra/i],
    ["PRIVILEGED_TARGET", /administrator|global role|privileged|cannot be/i],
  ])(
    "a 409 %s shows an inline error, keeps the dialog and changes nothing",
    async (code, pattern) => {
      const user = userEvent.setup();
      const { onAccepted } = setup({
        [CANDIDATES]: list(guest),
        [ACCEPT]: () => fail(409, code),
      });
      await approveOne(user);
      const message = await screen.findByRole("alert");
      expect(message).toHaveTextContent(pattern);
      expect(message).not.toHaveTextContent(code);
      expect(message).not.toHaveTextContent("server text");
      expect(onAccepted).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeVisible();
    },
  );

  // Access Control - API routes (additions) error registry (TD1): the server's
  // own sentence for ALREADY_AFFILIATED names the person and the team; it is shown as is.
  it("a 409 ALREADY_AFFILIATED shows the server's sentence inline, keeps the dialog and changes nothing", async () => {
    const user = userEvent.setup();
    const { onAccepted } = setup({
      [CANDIDATES]: list(guest),
      [ACCEPT]: () =>
        fail(
          409,
          "ALREADY_AFFILIATED",
          "Guest User is already a member of Platform. Move them instead.",
        ),
    });
    await approveOne(user);
    const message = await screen.findByRole("alert");
    expect(message).toHaveTextContent(
      "Guest User is already a member of Platform. Move them instead.",
    );
    expect(message).not.toHaveTextContent("ALREADY_AFFILIATED");
    expect(onAccepted).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  // Q-W1 / T-INV5 / T-TM2: a 404 (key gone, out of scope, or a target that is
  // not a candidate) reads as "no longer exists", never the server text.
  it("a 404 NOT_FOUND shows the no-longer-exists message inline and changes nothing", async () => {
    const user = userEvent.setup();
    const { onAccepted } = setup({
      [CANDIDATES]: list(guest),
      [ACCEPT]: () => fail(404, "NOT_FOUND"),
    });
    await approveOne(user);
    const message = await screen.findByRole("alert");
    expect(message).toHaveTextContent(/no longer exists/i);
    expect(message).not.toHaveTextContent("NOT_FOUND");
    expect(onAccepted).not.toHaveBeenCalled();
  });
});

// INV2: Access Control - "Placing a person by hand" (preselect only when
// exactly one candidate is exact: a UPN match or the LiteLLM link) and T-IV2
// (an email-only candidate is shown, never selected). With one candidate the
// dialog confirms that person (T-TM3), so preselection concerns several.
describe("AcceptInviteDialog preselection among several (INV2, T-IV2)", () => {
  const linked = {
    oid: "oid-linked",
    displayName: "Linked Person",
    upn: "lp@corp.example.com",
    email: "other@example.com",
    exact: true,
    signal: "litellm-link",
  };

  it("preselects the one exact candidate, so Approve is enabled at once", async () => {
    setup({ [CANDIDATES]: list(guest, exact) });
    const radio = await screen.findByRole("radio", { name: /Jane Other/ });
    expect(radio).toBeChecked();
    expect(screen.getByRole("radio", { name: /Jane Doe/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("preselects the identity linked to the LiteLLM user (signal litellm-link)", async () => {
    setup({ [CANDIDATES]: list(emailOnly, linked) });
    expect(
      await screen.findByRole("radio", { name: /Linked Person/ }),
    ).toBeChecked();
    expect(screen.getByRole("radio", { name: /Mail Only/ })).not.toBeChecked();
  });

  it("never preselects an email-only candidate among several (T-IV2); Approve stays off", async () => {
    setup({ [CANDIDATES]: list(emailOnly, guest) });
    await screen.findByRole("radio", { name: /Mail Only/ });
    expect(
      screen.getAllByRole("radio").some((r) => r.matches(":checked")),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("preselects no one when two candidates are exact", async () => {
    setup({ [CANDIDATES]: list(exact, linked) });
    await screen.findByRole("radio", { name: /Jane Other/ });
    expect(
      screen.getAllByRole("radio").some((r) => r.matches(":checked")),
    ).toBe(false);
  });

  it("the preselected person is the one sent: the accept posts that oid (T-IV1 stays server-checked)", async () => {
    const user = userEvent.setup();
    const { api } = setup({
      [CANDIDATES]: list(guest, exact),
      [ACCEPT]: () => ok({ oid: "oid-other", teamId: "team-pay" }),
    });
    await screen.findByRole("radio", { name: /Jane Other/ });
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]?.body).toEqual({ oid: "oid-other" });
  });
});
