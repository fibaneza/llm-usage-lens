import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fail, ok, stubAccessApi } from "@/test/fakes/access-ui-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { ChangePasswordForm } from "./ChangePasswordForm";

// Source: Access Control D30 (an Account page where a password user
// changes their own password: current password, new password, confirm, via
// POST /api/account/password); Access Control D38 / T-AU5 (authenticator codes
// removed: no code field, no totpEnrolled prop); "Password users" (Passwords:
// 12-128 characters, no composition rules, common list). Client
// validation messages match components/auth/PasswordSetupForm.tsx. Rule 60.24:
// fetch stubbed.
//
// Module under test: `components/account/ChangePasswordForm.tsx`
//   <ChangePasswordForm />   (client component, no props)
// - Fields: "Current password", "New password", "Confirm new password";
//   submit button "Change password".
// - Body: { currentPassword, newPassword } only.
// - Success: a status message "Password changed" and the fields cleared.
// - Any refusal: one generic alert that never echoes the server text.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PATH = "POST /api/account/password";
const CURRENT = "old correct horse battery";
const GOOD = "correct horse battery staple";

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  over: { next?: string; confirm?: string } = {},
) {
  await user.type(screen.getByLabelText(/^current password/i), CURRENT);
  await user.type(screen.getByLabelText(/^new password/i), over.next ?? GOOD);
  await user.type(
    screen.getByLabelText(/^confirm new password/i),
    over.confirm ?? over.next ?? GOOD,
  );
}
const submit = () => screen.getByRole("button", { name: /^change password/i });

describe("ChangePasswordForm", () => {
  it("T-AU5 / D38: shows the three password fields and no authenticator code field", () => {
    stubAccessApi({});
    renderWithProviders(<ChangePasswordForm />);
    expect(screen.getByLabelText(/^current password/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^new password/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm new password/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/authenticator|one-time|totp/i)).toBeNull();
  });

  it("posts the current and new password, with no totp field, and reports success", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi({ [PATH]: () => ok({}) });
    renderWithProviders(<ChangePasswordForm />);
    await fill(user);
    await user.click(submit());
    expect(await screen.findByRole("status")).toHaveTextContent(
      /password (has been )?changed/i,
    );
    expect(api.writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/account/password",
        body: { currentPassword: CURRENT, newPassword: GOOD },
      }),
    ]);
    expect(screen.getByLabelText(/^new password/i)).toHaveValue("");
    expect(screen.getByLabelText(/^current password/i)).toHaveValue("");
  });

  // Same messages as PasswordSetupForm; nothing is sent.
  it.each([
    ["too short", { next: "short" }, /at least 12 characters/i],
    ["too long", { next: "a".repeat(129) }, /at most 128 characters/i],
    ["too common", { next: "password1234" }, /too common/i],
    [
      "not confirmed",
      { next: GOOD, confirm: `${GOOD}x` },
      /passwords do not match/i,
    ],
  ])(
    "rejects a new password that is %s inline without sending a request",
    async (_name, over, message) => {
      const user = userEvent.setup();
      const api = stubAccessApi({});
      renderWithProviders(<ChangePasswordForm />);
      await fill(user, over);
      await user.click(submit());
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(api.writes()).toEqual([]);
    },
  );

  it("asks for the current password before sending anything", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi({});
    renderWithProviders(<ChangePasswordForm />);
    await user.type(screen.getByLabelText(/^new password/i), GOOD);
    await user.type(screen.getByLabelText(/^confirm new password/i), GOOD);
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /current password/i,
    );
    expect(api.writes()).toEqual([]);
  });

  it.each([
    ["a refused credential", () => fail(403, "FORBIDDEN", "server text")],
    ["a server error", () => fail(500, "INTERNAL_ERROR", "server text")],
  ])(
    "%s shows one generic error that does not echo the server and keeps the form",
    async (_name, respond) => {
      const user = userEvent.setup();
      stubAccessApi({ [PATH]: respond });
      renderWithProviders(<ChangePasswordForm />);
      await fill(user);
      await user.click(submit());
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/could not change .*password/i);
      expect(alert).not.toHaveTextContent("server text");
      expect(screen.queryByRole("status")).toBeNull();
      expect(submit()).toBeEnabled();
    },
  );

  it("sends one request when the form is submitted twice quickly", async () => {
    const user = userEvent.setup();
    const api = stubAccessApi({ [PATH]: () => ok({}) });
    renderWithProviders(<ChangePasswordForm />);
    await fill(user);
    await user.dblClick(submit());
    await screen.findByRole("status");
    expect(api.writes()).toHaveLength(1);
  });
});
