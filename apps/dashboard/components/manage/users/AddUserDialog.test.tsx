import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { AddUserDialog } from "./AddUserDialog";

// The real StepUpDialog has its own tests; here only the props the dialog
// passes it and the two ways it ends (Access Control - Recent authentication,
// The step-up returns to where it started).
vi.mock("@/components/settings/access/StepUpDialog", () => ({
  StepUpDialog: ({
    section,
    onDone,
  }: {
    section: string;
    onDone: () => void;
  }) => (
    <div role="dialog" aria-label="Confirm it's you" data-section={section}>
      <button type="button" onClick={onDone}>
        Step-up done
      </button>
    </div>
  ),
}));

// Source: Design System - Management improvements, Users (D15; agent decision
// 2026-11-18): Add user runs step 1 (a password user, pre-SSO, internal-admin)
// then step 2 (a pending member by email) in one submit; a step is present
// only when the caller's flags allow it, so an org-admin sees the team step
// only and under Entra there is no password step; the setup link is shown once;
// step 3 is the row's LiteLLM link action. The routes decide each permission
// again (their own tests, Rule 60.24a).
const stepUp = { entra: vi.fn(), credentials: vi.fn(), devLogin: vi.fn() };

type Call = { url: string; method: string; body: unknown };
function stub(failMembers = false) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({
        url: url.pathname,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.pathname === "/api/access/org-units") {
        return Promise.resolve(
          apiResponse({
            data: {
              departments: [],
              teams: [{ id: "team-a", name: "Team A", departmentId: "d" }],
            },
          }),
        );
      }
      if (url.pathname === "/api/password-users") {
        return Promise.resolve(
          apiResponse({
            data: {
              setupLink: "https://app.example/setup/abc",
              user: { email: "new@example.com", oid: "local:u1" },
            },
          }),
        );
      }
      if (failMembers) {
        return Promise.resolve(
          apiResponse(
            { error: { code: "NOT_FOUND", message: "no team" } },
            404,
          ),
        );
      }
      return Promise.resolve(apiResponse({ data: {} }));
    }),
  );
  return calls;
}

function open(steps: { password: boolean; team: boolean; link: boolean }) {
  const onWritten = vi.fn();
  renderWithProviders(
    <AddUserDialog
      steps={steps}
      authMethod="entra"
      stepUp={stepUp}
      onClose={vi.fn()}
      onWritten={onWritten}
    />,
  );
  return onWritten;
}

const submit = () =>
  userEvent.setup().click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Add user",
    }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AddUserDialog steps (D15)", () => {
  it("admin before SSO: password step (on) and a team step", async () => {
    stub();
    open({ password: true, team: true, link: true });
    expect(screen.getByLabelText("Create a password sign-in")).toBeChecked();
    expect(screen.getByLabelText("Display name")).toBeInTheDocument();
    expect(await screen.findByLabelText("Team (optional)")).toBeInTheDocument();
  });

  it("org-admin or Entra: no password step, and the team is required", async () => {
    stub();
    open({ password: false, team: true, link: true });
    expect(screen.queryByLabelText("Create a password sign-in")).toBeNull();
    expect(screen.queryByLabelText("Display name")).toBeNull();
    expect(screen.getByLabelText("Team")).toBeInTheDocument();
  });

  it("an invalid email writes nothing", async () => {
    const calls = stub();
    open({ password: false, team: true, link: true });
    await userEvent
      .setup()
      .type(screen.getByLabelText("Work email"), "not-an-email");
    await submit();
    expect(
      await screen.findByText("Enter a valid email address"),
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("the team step alone needs a team before it writes", async () => {
    const calls = stub();
    open({ password: false, team: true, link: true });
    await userEvent
      .setup()
      .type(screen.getByLabelText("Work email"), "dee@example.com");
    await submit();
    expect(await screen.findByText("Choose a team")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });
});

describe("AddUserDialog writes (D15)", () => {
  it("org-admin: adds a pending member by email, and never calls the password route", async () => {
    const calls = stub();
    const onWritten = open({ password: false, team: true, link: true });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Work email"), "dee@example.com");
    await user.selectOptions(await screen.findByLabelText("Team"), "team-a");
    await submit();
    await waitFor(() => expect(onWritten).toHaveBeenCalled());
    expect(calls.filter((c) => c.method === "POST")).toEqual([
      {
        url: "/api/teams/team-a/members",
        method: "POST",
        body: { emailOrUpn: "dee@example.com" },
      },
    ]);
    // Unit UP2 (Design System - Users, round 4): the invite result view.
    expect(screen.getByRole("dialog").textContent).toContain(
      "Invited to Team A; they join at their first SSO sign-in",
    );
  });

  it("admin: creates the password user first, shows the setup link once, then adds the member", async () => {
    const calls = stub();
    open({ password: true, team: true, link: true });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Work email"), "dee@example.com");
    await user.type(screen.getByLabelText("Display name"), "Dee Dee");
    await user.selectOptions(
      await screen.findByLabelText("Team (optional)"),
      "team-a",
    );
    await submit();
    expect(
      await screen.findByDisplayValue("https://app.example/setup/abc"),
    ).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      "/api/password-users",
      "/api/teams/team-a/members",
    ]);
    expect(calls.find((c) => c.url === "/api/password-users")?.body).toEqual({
      email: "dee@example.com",
      displayName: "Dee Dee",
    });
    expect(screen.getByText(/will not be shown again/i)).toBeInTheDocument();
  });

  it("a team-step failure after the password user keeps the setup link and reports the failure", async () => {
    stub(true);
    open({ password: true, team: true, link: true });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Work email"), "dee@example.com");
    await user.type(screen.getByLabelText("Display name"), "Dee Dee");
    await user.selectOptions(
      await screen.findByLabelText("Team (optional)"),
      "team-a",
    );
    await submit();
    expect(
      await screen.findByText(/the team step failed/i),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("https://app.example/setup/abc"),
    ).toBeInTheDocument();
  });
});

// Unit UP2, T-UP13 (Access Control - Password users, Identity at creation, and
// Recent authentication, The step-up returns to where it started; Design System
// - Users, round 4).
//
// Contract: AddUserDialog takes `recentAuth?: boolean` (default true: the page
// passes false when the session's authTime is not recent). The creation answer
// is { setupLink, user: { oid, ... } } (user.oid is the `local:` id). The team step posts { oid } after a
// password user was created and { emailOrUpn } otherwise. The result view says
// "Added to <team>" or "Invited to <team>; they join at their first SSO
// sign-in", with a link to /dashboard/manage/team/<id>.
type Reply = { status?: number; body: unknown };

function stubRound4(opts: { create?: Reply; members?: Reply } = {}) {
  const calls: Call[] = [];
  const created = (): Reply => ({
    body: {
      data: {
        setupLink: "https://app.example/setup/abc",
        user: { email: "new@example.com", oid: "local:u1" },
      },
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({
        url: url.pathname,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.pathname === "/api/access/org-units") {
        return Promise.resolve(
          apiResponse({
            data: {
              departments: [],
              teams: [{ id: "team-a", name: "Team A", departmentId: "d" }],
            },
          }),
        );
      }
      const reply =
        url.pathname === "/api/password-users"
          ? (opts.create ?? created())
          : (opts.members ?? { body: { data: {} } });
      return Promise.resolve(apiResponse(reply.body, reply.status ?? 200));
    }),
  );
  return calls;
}
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");
const reauth: Reply = {
  status: 401,
  body: { error: { code: "REAUTH_REQUIRED", message: "recent sign-in" } },
};

function openRound4(props: {
  steps: { password: boolean; team: boolean; link: boolean };
  recentAuth?: boolean;
  initialEmail?: string;
}) {
  const onClose = vi.fn();
  renderWithProviders(
    <AddUserDialog
      steps={props.steps}
      authMethod="entra"
      stepUp={stepUp}
      {...(props.recentAuth === undefined
        ? {}
        : { recentAuth: props.recentAuth })}
      {...(props.initialEmail === undefined
        ? {}
        : { initialEmail: props.initialEmail })}
      onClose={onClose}
      onWritten={vi.fn()}
    />,
  );
  return onClose;
}
const ADMIN_STEPS = { password: true, team: true, link: true };

async function fillAndSubmit(withTeam: boolean) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Work email"), "dee@example.com");
  await user.type(screen.getByLabelText("Display name"), "Dee Dee");
  if (withTeam) {
    await user.selectOptions(
      await screen.findByLabelText("Team (optional)"),
      "team-a",
    );
  }
  await submit();
}

describe("AddUserDialog team step and result view (T-UP11, T-UP13)", () => {
  it("a created password user is added to the team by id and the result links to the team", async () => {
    const calls = stubRound4();
    openRound4({ steps: ADMIN_STEPS });
    await fillAndSubmit(true);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain("Added to Team A"),
    );
    expect(posts(calls).map((c) => [c.url, c.body])).toEqual([
      [
        "/api/password-users",
        { email: "dee@example.com", displayName: "Dee Dee" },
      ],
      ["/api/teams/team-a/members", { oid: "local:u1" }],
    ]);
    expect(
      within(dialog).getByRole("link", { name: /team a/i }),
    ).toHaveAttribute("href", "/dashboard/manage/team/team-a");
    expect(
      within(dialog).getByDisplayValue("https://app.example/setup/abc"),
    ).toBeInTheDocument();
  });

  it("an admin who turns the password sign-in off invites by email: 'Invited to', with the team link", async () => {
    const calls = stubRound4();
    openRound4({ steps: ADMIN_STEPS });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Work email"), "dee@example.com");
    await user.click(screen.getByLabelText("Create a password sign-in"));
    await user.selectOptions(await screen.findByLabelText("Team"), "team-a");
    await submit();
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Invited to Team A; they join at their first SSO sign-in",
      ),
    );
    expect(posts(calls).map((c) => [c.url, c.body])).toEqual([
      ["/api/teams/team-a/members", { emailOrUpn: "dee@example.com" }],
    ]);
    expect(
      within(dialog).getByRole("link", { name: /team a/i }),
    ).toHaveAttribute("href", "/dashboard/manage/team/team-a");
  });

  it("a password user with no team ends in the result view with the setup link and no team text", async () => {
    const calls = stubRound4();
    openRound4({ steps: ADMIN_STEPS });
    await fillAndSubmit(false);
    expect(
      await screen.findByDisplayValue("https://app.example/setup/abc"),
    ).toBeInTheDocument();
    expect(posts(calls).map((c) => c.url)).toEqual(["/api/password-users"]);
    expect(screen.getByRole("dialog").textContent).not.toMatch(
      /added to|invited to/i,
    );
  });

  it("a refused creation ends in a visible error, never silently (T-UP13)", async () => {
    stubRound4({
      create: {
        status: 409,
        body: { error: { code: "CONFLICT", message: "Email already in use" } },
      },
    });
    openRound4({ steps: ADMIN_STEPS });
    await fillAndSubmit(true);
    expect(
      await screen.findByText(/clashes with an existing entry/i),
    ).toBeVisible();
  });
});

describe("AddUserDialog step-up (T-UP13; Access Control - The step-up returns to where it started)", () => {
  it("password step offered and the session not recent: the step-up for section 'users' comes before the form, and nothing is written", async () => {
    const calls = stubRound4();
    openRound4({ steps: ADMIN_STEPS, recentAuth: false });
    const stepUpDialog = await screen.findByRole("dialog", {
      name: "Confirm it's you",
    });
    expect(stepUpDialog).toHaveAttribute("data-section", "users");
    expect(screen.queryByLabelText("Work email")).toBeNull();
    await userEvent
      .setup()
      .click(
        within(stepUpDialog).getByRole("button", { name: "Step-up done" }),
      );
    expect(await screen.findByLabelText("Work email")).toBeInTheDocument();
    expect(posts(calls)).toEqual([]);
  });

  it.each([
    ["the session is recent", { steps: ADMIN_STEPS, recentAuth: true }],
    [
      "no password step is offered (org-admin or SSO)",
      { steps: { password: false, team: true, link: true }, recentAuth: false },
    ],
  ])("the form opens first when %s", async (_name, props) => {
    stubRound4();
    openRound4(props);
    expect(await screen.findByLabelText("Work email")).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Confirm it's you" }),
    ).toBeNull();
  });

  it("a REAUTH_REQUIRED at submit opens the step-up for section 'users'; after it the dialog is empty with the notice, and the write is not replayed (T32)", async () => {
    const calls = stubRound4({ create: reauth });
    openRound4({ steps: ADMIN_STEPS, recentAuth: true });
    await fillAndSubmit(false);
    const stepUpDialog = await screen.findByRole("dialog", {
      name: "Confirm it's you",
    });
    expect(stepUpDialog).toHaveAttribute("data-section", "users");
    await userEvent
      .setup()
      .click(
        within(stepUpDialog).getByRole("button", { name: "Step-up done" }),
      );
    expect(
      await screen.findByText("Confirmed. Enter the details again."),
    ).toBeVisible();
    expect(screen.getByLabelText("Work email")).toHaveValue("");
    expect(screen.getByLabelText("Display name")).toHaveValue("");
    expect(posts(calls)).toHaveLength(1);
  });

  it("a second REAUTH_REQUIRED after the step-up is a visible error, not another step-up", async () => {
    stubRound4({ create: reauth });
    openRound4({ steps: ADMIN_STEPS, recentAuth: true });
    await fillAndSubmit(false);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Step-up done" }));
    await screen.findByText("Confirmed. Enter the details again.");
    await fillAndSubmit(false);
    expect(
      await screen.findByText(/could not be confirmed as recent/i),
    ).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "Confirm it's you" }),
    ).toBeNull();
  });
});
