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
// now."; none -> a Close-only text with no Approve button (superseded
// 2026-12-01 by unit AP1, T-AP10, see the last describe); several -> a choice among the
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

  // REWRITTEN (unit AP1, 2026-12-01; Design System - Team page, round 4,
  // "Approve without a sign-in", T-AP10; Access Control - Approve without a
  // sign-in, D-AP-4). It asserted the TM2 text "This person has not signed in
  // yet. They join at their first SSO sign-in." with Close only and no Approve
  // (T-TM3, superseded by T-AP10).
  it("no candidate: explains, offers an optional Name and Approve, no radio (T-TM3 rewritten, T-AP10)", async () => {
    setup({ [CANDIDATES]: list() });
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        `${KEY} has not signed in yet. Approve to add them to Payments now. Nothing more is needed from them; they can sign in later.`,
      ),
    ).toBeVisible();
    expect(dialog).not.toHaveTextContent("They join at their first SSO");
    expect(
      within(dialog).getByRole("textbox", { name: /^name/i }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("textbox", { name: /^name/i }),
    ).not.toBeRequired();
    expect(approveButton(dialog)).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: /^close$/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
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
  // Rewritten for AP1 (T-AP10): the none case now has exactly one textbox, the
  // optional Name; the other two states have none.
  it.each([
    ["one candidate", [guest], /They join Payments now/, 0],
    ["several candidates", [guest, exact], /Jane Other/, 0],
    ["no candidate", [], /has not signed in yet/, 1],
  ])(
    "%s: no search box, no reason field, and the candidates read carries no query",
    async (_name, candidates, settled, textboxes) => {
      const { api } = setup({ [CANDIDATES]: list(...candidates) });
      await screen.findByText(settled);
      expect(screen.queryAllByRole("textbox")).toHaveLength(textboxes);
      if (textboxes === 1) {
        expect(screen.getByRole("textbox")).toHaveAccessibleName(/^name/i);
      }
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

// Unit AP1 (Design System - Team page, round 4, "Approve without a sign-in",
// T-AP10; Access Control - Approve without a sign-in, D-AP-4, threat T-AP-T1):
// with no candidate the dialog still ends in a decision. The body is
// { withoutSignIn: true, displayName? } and never an oid; the server decides
// (a 409 CONFLICT sends the dialog back to the candidates it now finds).
describe("AcceptInviteDialog approve without a sign-in (T-AP10)", () => {
  const nameField = (dialog: HTMLElement) =>
    within(dialog).getByRole("textbox", { name: /^name/i });
  const settled = async () => {
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/has not signed in yet/);
    return dialog;
  };

  it("Approve with the Name left empty posts { withoutSignIn: true } only: no oid, no displayName, no reason (D-AP-4)", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(),
      [ACCEPT]: () => ok({ oid: "local:jane", teamId: "team-pay" }),
    });
    const dialog = await settled();
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(api.writes()).toHaveLength(1);
    const body = api.writes()[0]?.body as Record<string, unknown>;
    expect(body).toEqual({ withoutSignIn: true });
    expect(body).not.toHaveProperty("oid");
    expect(body).not.toHaveProperty("displayName");
    expect(body).not.toHaveProperty("reason");
  });

  it("a typed Name is sent trimmed as displayName, still with no oid", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(),
      [ACCEPT]: () => ok({ oid: "local:jane", teamId: "team-pay" }),
    });
    const dialog = await settled();
    await user.type(nameField(dialog), "  Jane Doe  ");
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(api.writes()[0]?.body).toEqual({
      withoutSignIn: true,
      displayName: "Jane Doe",
    });
  });

  it("a Name of only spaces counts as empty: displayName is not sent (empty means the email)", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(),
      [ACCEPT]: () => ok({ oid: "local:jane", teamId: "team-pay" }),
    });
    const dialog = await settled();
    await user.type(nameField(dialog), "   ");
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(api.writes()[0]?.body).toEqual({ withoutSignIn: true });
  });

  it("nothing is sent before Approve is clicked", async () => {
    const { api } = setup({ [CANDIDATES]: list() });
    await settled();
    expect(api.writes()).toEqual([]);
  });

  // D-AP-4, T-AP3: the server decides. A 409 CONFLICT reads the candidates
  // again and the dialog shows the person it now finds, with the existing
  // confirmation; Approve then sends { oid }, never withoutSignIn.
  it("a 409 CONFLICT reads the candidates again and shows the candidates state, then Approve sends { oid }", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const { api, onAccepted } = setup({
      [CANDIDATES]: () => ok(list(...(reads++ === 0 ? [] : [guest]))),
      [ACCEPT]: (call: { body: unknown }) =>
        (call.body as { withoutSignIn?: boolean }).withoutSignIn
          ? fail(
              409,
              "CONFLICT",
              "This person now has a record. Open Approve again.",
            )
          : ok({ oid: "oid-jane", teamId: "team-pay" }),
    });
    const dialog = await settled();
    await user.click(approveButton(dialog));
    await within(dialog).findByText(
      "Approve Jane Doe (jane@example.com)? They join Payments now.",
    );
    expect(api.to(CANDIDATES).length).toBeGreaterThanOrEqual(2);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(
      within(dialog).queryByRole("textbox", { name: /^name/i }),
    ).not.toBeInTheDocument();
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith("oid-jane"));
    expect(api.writes()).toHaveLength(2);
    expect(api.writes()[1]?.body).toEqual({ oid: "oid-jane" });
  });

  it("a 409 CONFLICT with several candidates found now shows the choice, Approve off until one is chosen", async () => {
    const user = userEvent.setup();
    let reads = 0;
    setup({
      [CANDIDATES]: () =>
        ok(list(...(reads++ === 0 ? [] : [guest, emailOnly]))),
      [ACCEPT]: () => fail(409, "CONFLICT", "server text"),
    });
    const dialog = await settled();
    await user.click(approveButton(dialog));
    expect(
      await within(dialog).findByRole("radio", { name: /Jane Doe/ }),
    ).toBeVisible();
    expect(approveButton(dialog)).toBeDisabled();
  });

  // T-AP3: a matching affiliated identity -> ALREADY_AFFILIATED, the server's
  // sentence shown as is; nothing changes.
  it("a 409 ALREADY_AFFILIATED shows the server's sentence inline and keeps the dialog", async () => {
    const user = userEvent.setup();
    const { onAccepted } = setup({
      [CANDIDATES]: list(),
      [ACCEPT]: () =>
        fail(
          409,
          "ALREADY_AFFILIATED",
          "jane@example.com is already a member of Platform. Move them instead.",
        ),
    });
    const dialog = await settled();
    await user.click(approveButton(dialog));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "jane@example.com is already a member of Platform. Move them instead.",
    );
    expect(onAccepted).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("a 404 NOT_FOUND shows the no-longer-exists message inline and reports nothing", async () => {
    const user = userEvent.setup();
    const { onAccepted } = setup({
      [CANDIDATES]: list(),
      [ACCEPT]: () => fail(404, "NOT_FOUND"),
    });
    const dialog = await settled();
    await user.click(approveButton(dialog));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no longer exists/i,
    );
    expect(onAccepted).not.toHaveBeenCalled();
  });

  // Access Control - Approve a person the app already holds (unit AP2),
  // D-AP2-3, T-APH-7: each refusal sentence of the table is shown as the
  // server sent it, inline, with the dialog kept; never the catch-all.
  it.each([
    "This invite changed. Close and open Approve again.",
    "This person now has a record. Open Approve again.",
    "This address is reserved as another user's single sign-on name. Ask an administrator.",
    "This address is already linked to another person's usage. Ask an administrator.",
    "This person signs in with single sign-on under another address. Add them with that address.",
    "This person is already a member of this team.",
  ])(
    "a 409 CONFLICT with %j shows that sentence, not the catch-all (T-APH-7)",
    async (sentence) => {
      const user = userEvent.setup();
      const { onAccepted } = setup({
        [CANDIDATES]: list(),
        [ACCEPT]: () => fail(409, "CONFLICT", sentence),
      });
      const dialog = await settled();
      await user.click(approveButton(dialog));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(sentence);
      expect(alert).not.toHaveTextContent(/clashes with an existing entry/i);
      expect(onAccepted).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeVisible();
    },
  );

  // D-AP2-1, T-APH-7: a person the app holds with no sign-in yet is a
  // candidate; the server marks it `signedIn: false` and the dialog says
  // "Never signed in" (agent decision of the test engineer: the wire field is
  // `signedIn`, as on the member row), and Approve sends { oid }.
  it("a restored candidate (no sign-in yet) shows 'Never signed in' and Approve sends { oid } (T-APH-7)", async () => {
    const user = userEvent.setup();
    const restored = {
      oid: "local:11111111-1111-4111-8111-111111111111",
      displayName: "Jane Doe",
      upn: null,
      email: KEY,
      exact: false,
      signal: "email",
      signedIn: false,
    };
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(restored),
      [ACCEPT]: () => ok({ oid: restored.oid, teamId: "team-pay" }),
    });
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/They join Payments now/);
    expect(dialog).toHaveTextContent("Jane Doe");
    expect(dialog).toHaveTextContent("Never signed in");
    await user.click(approveButton(dialog));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(restored.oid));
    expect(api.writes()[0]?.body).toEqual({ oid: restored.oid });
  });

  it("a candidate that has signed in does not say 'Never signed in' (T-APH-7)", async () => {
    setup({ [CANDIDATES]: list(guest) });
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/They join Payments now/);
    expect(dialog).not.toHaveTextContent("Never signed in");
  });

  // T-AP-T1: the client never decides that nobody matches.
  it("while the candidates are loading there is no Approve and no Name field", async () => {
    setup({ [CANDIDATES]: () => new Promise<Response>(() => undefined) });
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("a failed candidates read offers no Approve and no Name field, so a failure is never read as nobody (T-AP-T1)", async () => {
    const { api } = setup({ [CANDIDATES]: () => fail(500, "INTERNAL_ERROR") });
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it("with candidates the Name field is absent and the body stays { oid } (existing flow unchanged)", async () => {
    const user = userEvent.setup();
    const { api, onAccepted } = setup({
      [CANDIDATES]: list(guest),
      [ACCEPT]: () => ok({ oid: "oid-jane", teamId: "team-pay" }),
    });
    await approveOne(user);
    await waitFor(() => expect(onAccepted).toHaveBeenCalled());
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(api.writes()[0]?.body).toEqual({ oid: "oid-jane" });
  });
});
