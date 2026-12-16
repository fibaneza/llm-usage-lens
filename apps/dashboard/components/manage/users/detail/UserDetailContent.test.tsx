import type { IdentityDetail } from "@llm-usage-lens/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse } from "@/test/fakes/api-stubs";
import {
  emptyStateTitles,
  expectEmptyState,
} from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";

import { UserDetailContent } from "./UserDetailContent";

// Sources: Design System - "The user page (unit US2)": D-US6 (what it shows),
// D-US7 (every edit uses an existing route; a caller sees only the actions
// they may use), D-US8 (name and email), D-US9 (no LiteLLM user or member is
// created or removed), D-US10 (sign-in modes), D-US11 and D-US12 (blocks by
// role), and its 2026-11-24 rulings (version on the name edit, "unknown" /
// "Never signed in" (now "Not signed in yet", AP1), Make team lead by exact identity); Access Control -
// T-US1 and the API row /api/identities/[oid]. The role rules
// that decide the `allowed` flags and the per-role blocks are proved once, in
// app/api/identities/[oid]/route.integration.test.ts; here the flags and
// blocks are inputs (Rule 60.24a). Each panel is rendered through the content
// component; the panels are UserProfilePanel, UserSignInPanel, UserLinksPanel
// (LiteLLM link, Unlink, Reset spend), UserTeamPanel (membership and lead),
// UserRolesPanel (global roles) and UserIdentitiesPanel (usage identities and
// aliases), one per file (Rule 60.26).
//
// Contract (components/manage/users/detail/UserDetailContent.tsx, "use client"):
//   props { detail: IdentityDetail; canOpenPasswordUsers: boolean;
//           authMethod: AccessViewer["authMethod"]; stepUp: StepUpActions }.
//   Regions (Panel titles): "Profile", "Sign-in", "LiteLLM", "Team",
//   "Global roles" (only when detail.roleGrants is present), "Usage identities"
//   (only when detail.usageIdentities is present).
//   Versions the existing write routes need ride on the detail (gap, see the
//   run report): `linkVersion` (identity link, 0 = none), `memberVersion`
//   (affiliation), `leadScopes[].version`, `roleGrants[].version`.
//   After a successful write the panel calls router.refresh().
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

const OID = "oid-alice";
const stepUp = {
  entra: vi.fn(),
  credentials: vi.fn(),
  devLogin: vi.fn(),
};

const ORG_UNITS = {
  teams: [
    { id: "team-a", name: "Payments", departmentId: "dept-eng" },
    { id: "team-b", name: "Ledger", departmentId: "dept-fin" },
  ],
  departments: [{ id: "dept-eng", name: "Engineering" }],
};

type Allowed = IdentityDetail["allowed"];
const NONE_ALLOWED: Allowed = {
  editDisplayName: false,
  linkLiteLLM: false,
  unlinkLiteLLM: false,
  resetSpend: false,
  changeMembership: false,
  changeLead: false,
  editRoles: false,
  editUsageIdentities: false,
};
const ALL_ALLOWED: Allowed = Object.fromEntries(
  Object.keys(NONE_ALLOWED).map((k) => [k, true]),
) as Allowed;

function detailOf(over: Record<string, unknown> = {}): IdentityDetail {
  return {
    oid: OID,
    displayName: "Alice Anderson",
    email: "alice@company.com",
    upn: "alice@corp.example.com",
    authMethod: "entra",
    // Instants whose Sydney day is the next UTC day (Rule 20.15, T-P5T4).
    createdAt: "2025-05-31T15:00:00.000Z",
    lastSignInAt: "2025-12-31T15:00:00.000Z",
    memberTeamId: "team-a",
    memberVersion: 2,
    leadScopes: [{ scopeType: "team", scopeId: "team-b", version: 5 }],
    litellm: { state: "linked", litellmUserId: "lu-alice" },
    linkVersion: 4,
    usageIdentities: ["alice@company.com"],
    aliases: ["alice-sandbox-key"],
    roleGrants: [
      {
        oid: OID,
        role: "internal-org-admin",
        reason: "quarterly review",
        grantedBy: "oid-admin",
        grantedAt: "2026-02-01T15:00:00.000Z",
        version: 3,
      },
    ],
    allowed: ALL_ALLOWED,
    ...over,
  } as unknown as IdentityDetail;
}

const PAM_SSO = {
  expectedUpn: "pam@corp.example.com",
  expectedOid: "00000000-0000-4000-8000-00000000ee01",
};
function pamOf(over: Record<string, unknown> = {}): IdentityDetail {
  return detailOf({
    oid: "oid-pam",
    displayName: "Pam",
    email: "pam@company.com",
    upn: null,
    authMethod: "password",
    memberTeamId: null,
    leadScopes: [],
    litellm: { state: "none" },
    linkVersion: 0,
    usageIdentities: [],
    aliases: [],
    roleGrants: [],
    sso: PAM_SSO,
    allowed: NONE_ALLOWED,
    ...over,
  });
}

// GET /api/litellm/users/[litellmUserId] (LiteLLMUserDetailResponseSchema).
const USAGE = {
  userId: "lu-alice",
  email: "alice@company.com",
  spend: 12.5,
  maxBudget: 100,
  enabledOperations: [],
};

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
// The query string of each request, by index of `calls`.
let searches: string[] = [];
let overrides: Record<string, () => Response> = {};

function stubFetch() {
  calls = [];
  searches = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const call: Call = {
        method: init?.method ?? "GET",
        path: decodeURIComponent(url.pathname),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      searches.push(url.search);
      const hit = overrides[`${call.method} ${call.path}`];
      if (hit) return Promise.resolve(hit());
      if (call.path === "/api/access/org-units") {
        return Promise.resolve(apiResponse({ data: ORG_UNITS }));
      }
      if (/^\/api\/litellm\/users\/[^/]+$/.test(call.path)) {
        return Promise.resolve(
          apiResponse({ data: { ...USAGE, userId: call.path.split("/")[4] } }),
        );
      }
      if (call.path.endsWith("/memberships")) {
        return Promise.resolve(
          apiResponse({ data: { items: [], configured: true } }),
        );
      }
      return Promise.resolve(apiResponse({ data: {} }));
    }),
  );
}

function show(
  detail: IdentityDetail,
  over: Partial<{
    canOpenPasswordUsers: boolean;
    canOpenLiteLLM: boolean;
    searchParams: Record<string, string>;
  }> = {},
) {
  return renderWithProviders(
    <UserDetailContent
      detail={detail}
      canOpenPasswordUsers={over.canOpenPasswordUsers ?? true}
      {...(over.canOpenLiteLLM === undefined
        ? {}
        : { canOpenLiteLLM: over.canOpenLiteLLM })}
      authMethod="entra"
      stepUp={stepUp}
    />,
    over.searchParams ? { searchParams: over.searchParams } : {},
  );
}
const region = (name: string) => screen.getByRole("region", { name });
const writes = () => calls.filter((c) => c.method !== "GET");

// D-US9: no action here creates or removes a LiteLLM user or a team
// member. Reset spend (POST .../members/<oid>/reset-spend) and the link routes
// are the only LiteLLM-facing writes allowed.
function expectNoLiteLLMUserOrMemberWrite() {
  const bad = writes().filter(
    (c) =>
      (c.path === "/api/litellm/users" && c.method === "POST") ||
      /^\/api\/litellm\/users\/[^/]+$/.test(c.path) ||
      (/^\/api\/litellm\/teams\/[^/]+\/members(\/[^/]+)?$/.test(c.path) &&
        ["POST", "DELETE", "PUT", "PATCH"].includes(c.method)),
  );
  expect(bad).toEqual([]);
}

beforeEach(() => {
  overrides = {};
  stubFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
  refresh.mockReset();
  for (const fn of Object.values(stepUp)) fn.mockReset();
});

describe("what the page shows (D-US6)", () => {
  it("an Entra person: profile, sign-in, LiteLLM link, team and lead, roles, usage identities and aliases", async () => {
    show(detailOf());
    const profile = region("Profile");
    expect(within(profile).getByText("Alice Anderson")).toBeInTheDocument();
    expect(within(profile).getByText("alice@company.com")).toBeInTheDocument();
    expect(
      within(profile).getByText("alice@corp.example.com"),
    ).toBeInTheDocument();
    // Created and Last sign-in: Sydney dates with the zone label (Rule 20.15, T-P5T4).
    expect(within(profile).getByText("1 Jun 2025 AEST")).toBeVisible();
    expect(within(profile).getByText("1 Jan 2026 AEDT")).toBeVisible();
    expect(within(region("Sign-in")).getByText(/entra/i)).toBeInTheDocument();
    expect(within(region("LiteLLM")).getByText("lu-alice")).toBeVisible();
    const team = region("Team");
    expect(await within(team).findByText(/Payments/)).toBeVisible();
    expect(within(team).getByText(/member/i)).toBeVisible();
    expect(await within(team).findByText(/Ledger/)).toBeVisible();
    expect(within(team).getByText(/lead/i)).toBeVisible();
    expect(within(region("Global roles")).getByText("Org admin")).toBeVisible();
    expect(
      within(region("Global roles")).getByText(/since 2 Feb 2026 AEDT/),
    ).toBeVisible();
    const ids = region("Usage identities");
    expect(within(ids).getByText("alice@company.com")).toBeVisible();
    expect(within(ids).getByText("alice-sandbox-key")).toBeVisible();
  });

  it("a person with no team, no roles and no identities shows the empty states, not an error", () => {
    show(
      detailOf({
        memberTeamId: null,
        leadScopes: [],
        litellm: { state: "none" },
        usageIdentities: [],
        aliases: [],
        roleGrants: [],
        allowed: NONE_ALLOWED,
      }),
    );
    expect(within(region("Team")).getByText(/no team/i)).toBeVisible();
    expect(region("Global roles")).toBeInTheDocument();
    expect(region("Usage identities")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a block the response leaves out is absent from the page, not empty (D-US11)", () => {
    show(
      detailOf({
        usageIdentities: undefined,
        aliases: undefined,
        roleGrants: undefined,
        allowed: NONE_ALLOWED,
      }),
    );
    expect(screen.queryByRole("region", { name: "Global roles" })).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Usage identities" }),
    ).toBeNull();
    expect(screen.getByRole("region", { name: "Profile" })).toBeVisible();
  });
});

describe("each action appears only when its allowed flag is true (D-US7)", () => {
  type Row = [
    flag: keyof Allowed,
    person: () => IdentityDetail,
    controls: RegExp[],
  ];
  const ENTRA = () => detailOf();
  const UNLINKED = () => detailOf({ litellm: { state: "none" } });
  const ROWS: Row[] = [
    ["unlinkLiteLLM", ENTRA, [/^unlink$/i]],
    ["resetSpend", ENTRA, [/^reset spend for/i]],
    ["linkLiteLLM", UNLINKED, [/^link to an existing litellm user/i]],
    ["changeMembership", ENTRA, [/^move/i, /^remove from team/i]],
    ["changeLead", ENTRA, [/^make team lead/i, /^revoke lead/i]],
    ["editRoles", ENTRA, [/^grant role/i, /^revoke org admin/i]],
    ["editUsageIdentities", ENTRA, [/^save links/i, /^add usage identity/i]],
    ["editDisplayName", () => pamOf(), [/^edit name/i]],
  ];

  it.each(ROWS)(
    "%s: its controls show with it true and every other flag false, and are absent with all false",
    async (flag, person, controls) => {
      const only = { ...NONE_ALLOWED, [flag]: true };
      const on = show({ ...person(), allowed: only });
      for (const name of controls) {
        expect(await screen.findAllByRole("button", { name })).not.toHaveLength(
          0,
        );
      }
      // none of the other rows' controls is rendered
      for (const [other, , otherControls] of ROWS) {
        if (other === flag) continue;
        for (const name of otherControls) {
          expect(
            screen.queryByRole("button", { name }),
            `${String(other)} control ${name} with only ${flag}`,
          ).toBeNull();
        }
      }
      on.unmount();
      show({ ...person(), allowed: NONE_ALLOWED });
      for (const name of controls) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
    },
  );

  it("an auditor's page (every flag false) shows all the data and no button or field that writes", async () => {
    show(detailOf({ allowed: NONE_ALLOWED }));
    expect(await screen.findByText(/Payments/)).toBeVisible();
    expect(screen.getByText("lu-alice")).toBeVisible();
    expect(screen.getByText("Org admin")).toBeVisible();
    expect(screen.getByText("alice-sandbox-key")).toBeVisible();
    for (const panel of screen.getAllByRole("region")) {
      expect(within(panel).queryByRole("textbox")).toBeNull();
      expect(within(panel).queryByRole("combobox")).toBeNull();
    }
    for (const name of [
      /unlink/i,
      /reset spend/i,
      /link to/i,
      /move/i,
      /remove/i,
      /make team lead/i,
      /revoke/i,
      /grant role/i,
      /save links/i,
      /edit name/i,
    ]) {
      expect(screen.queryByRole("button", { name }), String(name)).toBeNull();
    }
  });

  it("D-US9: no Create and link, and no control that creates a LiteLLM user, even when linking is allowed on an unlinked person", () => {
    show(detailOf({ litellm: { state: "none" }, allowed: ALL_ALLOWED }));
    expect(
      screen.getByRole("button", {
        name: /^link to an existing litellm user$/i,
      }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /create/i })).toBeNull();
  });
});

describe("name and email (D-US8)", () => {
  it("an SSO person's name and email are read-only, with the note that they come from Entra at every sign-in", () => {
    show(detailOf());
    expect(
      within(region("Profile")).getByText(/comes from Entra at every sign-in/i),
    ).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /name|email/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
  });

  it("a password user's name edit PATCHes /api/password-users/<email> with { displayName, version } (the version the read carried, Q-B1) and shows the result; the email is never editable", async () => {
    overrides["PATCH /api/password-users/pam@company.com"] = () =>
      apiResponse({
        data: {
          email: "pam@company.com",
          displayName: "Pamela",
          status: "enabled",
          totpEnrolled: true,
          createdAt: "2025-07-01T00:00:00.000Z",
          version: 2,
        },
      });
    const user = userEvent.setup();
    show(
      pamOf({
        passwordUserVersion: 4,
        allowed: { ...NONE_ALLOWED, editDisplayName: true },
      }),
    );
    const profile = region("Profile");
    expect(
      within(profile).queryByText(/comes from Entra at every sign-in/i),
    ).toBeNull();

    await user.click(
      within(profile).getByRole("button", { name: /^edit name/i }),
    );
    expect(
      within(profile).queryByRole("textbox", { name: /email/i }),
    ).toBeNull();
    const field = within(profile).getByRole("textbox", {
      name: /display name|name/i,
    });
    expect(field).toHaveValue("Pam");
    await user.clear(field);
    await user.type(field, "Pamela");
    await user.click(within(profile).getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "PATCH",
      path: "/api/password-users/pam@company.com",
      body: { displayName: "Pamela", version: 4 },
    });
    expect(await within(profile).findByText("Pamela")).toBeVisible();
    expect(within(profile).getByText("pam@company.com")).toBeVisible();
    expect(
      within(profile).queryByRole("textbox", { name: /email/i }),
    ).toBeNull();
    expectNoLiteLLMUserOrMemberWrite();
  });

  // R1: the name comes from Entra after binding; no dead control (D-US7).
  it("a password user bound to SSO has no name edit control (editDisplayName false)", () => {
    show(
      pamOf({
        sso: { ...PAM_SSO, boundAt: "2026-10-05T01:02:03.000Z" },
        allowed: { ...NONE_ALLOWED, editDisplayName: false },
      }),
    );
    expect(
      within(region("Profile")).queryByRole("button", { name: /edit name/i }),
    ).toBeNull();
  });

  // U-B4: a missing createdAt is "unknown"; a missing last sign-in is
  // "Never signed in" (Design System - The user page, 2026-11-24 rulings).
  it("a missing createdAt shows 'unknown', not a dash", () => {
    show(detailOf({ createdAt: null }));
    const profile = region("Profile");
    expect(within(profile).getByText("unknown")).toBeVisible();
    expect(within(profile).queryByText("-")).toBeNull();
  });

  // REWRITTEN (unit AP1, 2026-12-01; Access Control - Approve without a
  // sign-in, D-AP-7, T-AP8; Design System - Team page, round 4): the user page
  // of a person with no last sign-in reads "Not signed in yet" (it read "Never
  // signed in", UP2). Text, never a dash and never colour alone.
  it("a missing lastSignInAt shows 'Not signed in yet', not a dash (T-AP8)", () => {
    show(detailOf({ lastSignInAt: null }));
    const profile = region("Profile");
    expect(within(profile).getByText("Not signed in yet")).toBeVisible();
    expect(within(profile).queryByText("Never signed in")).toBeNull();
    expect(within(profile).queryByText("-")).toBeNull();
  });

  it("a person who signed in shows no 'Not signed in yet' (T-AP8)", () => {
    show(detailOf());
    expect(
      within(region("Profile")).queryByText("Not signed in yet"),
    ).toBeNull();
  });

  it("a refused name edit shows the error and keeps the old name", async () => {
    overrides["PATCH /api/password-users/pam@company.com"] = () =>
      apiResponse({ error: { code: "CONFLICT", message: "stale" } }, 409);
    const user = userEvent.setup();
    show(pamOf({ allowed: { ...NONE_ALLOWED, editDisplayName: true } }));
    const profile = region("Profile");
    await user.click(
      within(profile).getByRole("button", { name: /^edit name/i }),
    );
    const field = within(profile).getByRole("textbox", {
      name: /display name|name/i,
    });
    await user.clear(field);
    await user.type(field, "Nope");
    await user.click(within(profile).getByRole("button", { name: /^save$/i }));
    expect(await within(profile).findByRole("alert")).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("sign-in modes (D-US10, D-US12)", () => {
  it("a bound password user shows the expected UPN, the expected Entra id and 'Signs in with SSO since <date>', read-only", () => {
    show(
      pamOf({
        sso: { ...PAM_SSO, boundAt: "2026-10-04T15:02:03.000Z" },
      }),
    );
    const signIn = region("Sign-in");
    expect(within(signIn).getByText("pam@corp.example.com")).toBeVisible();
    expect(within(signIn).getByText(PAM_SSO.expectedOid)).toBeVisible();
    expect(
      within(signIn).getByText(/Signs in with SSO since 5 Oct 2026 AEDT/i),
    ).toBeVisible();
    expect(within(signIn).queryByRole("textbox")).toBeNull();
    expect(within(signIn).queryByRole("button")).toBeNull();
  });

  it("an unbound password user shows the reference and no 'Signs in with SSO since'", () => {
    show(pamOf());
    const signIn = region("Sign-in");
    expect(within(signIn).getByText("pam@corp.example.com")).toBeVisible();
    expect(within(signIn).queryByText(/Signs in with SSO since/i)).toBeNull();
  });

  it("a password user whose response has no sso block (an org-admin's) shows only 'Signs in with a password'", () => {
    show(pamOf({ sso: undefined }));
    const signIn = region("Sign-in");
    expect(within(signIn).getByText(/Signs in with a password/i)).toBeVisible();
    expect(within(signIn).queryByText(/UPN|SSO/i)).toBeNull();
    expect(screen.queryByText(PAM_SSO.expectedOid)).toBeNull();
  });

  it.each([
    [true, 1],
    [false, 0],
  ])(
    "the link to Settings -> Access -> Password users, canOpenPasswordUsers=%s: %s link(s)",
    (canOpen, count) => {
      show(pamOf(), { canOpenPasswordUsers: canOpen });
      const links = screen.queryAllByRole("link", { name: /password users/i });
      expect(links).toHaveLength(count);
      if (count > 0) {
        expect(links[0]).toHaveAttribute(
          "href",
          expect.stringMatching(/\/dashboard\/settings\/access/),
        );
      }
    },
  );

  it("no credential text is rendered for a password user", () => {
    const view = show(
      pamOf({ sso: { ...PAM_SSO, boundAt: "2026-10-05T01:02:03.000Z" } }),
    );
    expect(view.container.textContent ?? "").not.toMatch(
      /argon|hash|totp|secret|setup token|lockout|failed attempts/i,
    );
  });
});

describe("an org-admin reads roles and usage identities and edits neither (D-US11)", () => {
  it("both blocks show, no edit control, no sso", () => {
    show(
      pamOf({
        usageIdentities: ["pam@company.com"],
        aliases: ["pam-key"],
        roleGrants: [
          {
            oid: "oid-pam",
            role: "internal-auditor",
            reason: "r",
            grantedBy: "oid-admin",
            grantedAt: "2026-02-01T00:00:00.000Z",
            version: 1,
          },
        ],
        sso: undefined,
        allowed: {
          ...NONE_ALLOWED,
          linkLiteLLM: true,
          unlinkLiteLLM: true,
          changeMembership: true,
          changeLead: true,
        },
      }),
      { canOpenPasswordUsers: false },
    );
    expect(within(region("Global roles")).getByText("Auditor")).toBeVisible();
    expect(
      within(region("Usage identities")).getByText("pam-key"),
    ).toBeVisible();
    // Only the FieldHelp help buttons ("About ...") may be present (spec FieldHelp table).
    for (const label of ["Global roles", "Usage identities"]) {
      expect(
        within(region(label)).queryAllByRole("button", {
          name: (n) => !n.startsWith("About "),
        }),
        label,
      ).toHaveLength(0);
    }
    expect(
      within(region("Usage identities")).queryByRole("textbox"),
    ).not.toBeInTheDocument();
  });
});

describe("every edit calls the existing route (D-US7, D-US9)", () => {
  it("Unlink: DELETE /api/identities/<oid>/litellm-link with the link version, then the page refreshes", async () => {
    const user = userEvent.setup();
    overrides["DELETE /api/identities/oid-alice/litellm-link"] = () =>
      apiResponse({
        data: { oid: "oid-alice", litellmUserId: null, version: 5 },
      });
    show(detailOf());
    await user.click(screen.getByRole("button", { name: /^unlink$/i }));
    await user.click(
      await screen.findByRole("button", { name: /remove link/i }),
    );
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "DELETE",
      path: "/api/identities/oid-alice/litellm-link",
      body: { version: 4 },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Reset spend opens RS1's dialog for the linked LiteLLM user (memberships read), and writes nothing by itself", async () => {
    const user = userEvent.setup();
    show(detailOf());
    await user.click(
      screen.getByRole("button", { name: "Reset spend for Alice Anderson" }),
    );
    expect(
      await screen.findByText("Reset spend for Alice Anderson?"),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "GET" &&
            c.path === "/api/litellm/users/lu-alice/memberships",
        ),
      ).toBe(true),
    );
    expect(writes()).toEqual([]);
  });

  it("Move: POST /api/affiliations/<oid>/move from the current team to the chosen one with the membership version", async () => {
    const user = userEvent.setup();
    show(detailOf());
    await user.click(await screen.findByRole("button", { name: /^move/i }));
    await user.selectOptions(
      await screen.findByRole("combobox", { name: /destination team/i }),
      "team-b",
    );
    await user.click(screen.getByRole("button", { name: /^move$/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "POST",
      path: "/api/affiliations/oid-alice/move",
      body: { fromTeamId: "team-a", toTeamId: "team-b", version: 2 },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Remove from team: DELETE /api/teams/<team>/members/<oid> with the membership version", async () => {
    const user = userEvent.setup();
    show(detailOf());
    await user.click(
      await screen.findByRole("button", { name: /^remove from team/i }),
    );
    await user.click(await screen.findByRole("button", { name: /^remove$/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "DELETE",
      path: "/api/teams/team-a/members/oid-alice",
      body: { version: 2 },
    });
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Make team lead: POST /api/teams/<member team>/admins with { oid }, never an email or UPN (US2, 2026-11-24)", async () => {
    const user = userEvent.setup();
    show(detailOf({ leadScopes: [] }));
    await user.click(
      await screen.findByRole("button", { name: /^make team lead/i }),
    );
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "POST",
      path: "/api/teams/team-a/admins",
      body: { oid: "oid-alice" },
    });
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Make team lead is present for an Entra person with no UPN and sends the oid (US2, 2026-11-24)", async () => {
    const user = userEvent.setup();
    show(
      detailOf({
        upn: null,
        leadScopes: [],
        allowed: { ...NONE_ALLOWED, changeLead: true },
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: /^make team lead/i }),
    );
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "POST",
      path: "/api/teams/team-a/admins",
      body: { oid: "oid-alice" },
    });
  });

  it("Make team lead for a password user sends the oid too (US2, 2026-11-24)", async () => {
    const user = userEvent.setup();
    const detail = pamOf({
      memberTeamId: "team-a",
      upn: null,
      allowed: { ...NONE_ALLOWED, changeLead: true },
    });
    show(detail);
    await user.click(
      await screen.findByRole("button", { name: /^make team lead/i }),
    );
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "POST",
      path: "/api/teams/team-a/admins",
      body: { oid: detail.oid },
    });
  });

  it("Revoke lead: DELETE /api/teams/<team>/admins/<oid> with the scope version", async () => {
    const user = userEvent.setup();
    show(detailOf());
    await user.click(
      await screen.findByRole("button", { name: /^revoke lead/i }),
    );
    await user.click(await screen.findByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "DELETE",
      path: "/api/teams/team-b/admins/oid-alice",
      body: { version: 5 },
    });
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Grant role: POST /api/role-grants for this person with the chosen role and a required reason, no person picker", async () => {
    const user = userEvent.setup();
    show(detailOf({ roleGrants: [] }));
    await user.click(screen.getByRole("button", { name: /^grant role/i }));
    expect(screen.queryByLabelText("Person")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^grant$/i }));
    expect(writes()).toEqual([]);
    await user.selectOptions(
      screen.getByLabelText("Role"),
      "internal-org-admin",
    );
    await user.type(screen.getByLabelText("Reason"), "audit cover");
    await user.click(screen.getByRole("button", { name: /^grant$/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "POST",
      path: "/api/role-grants",
      body: {
        oid: "oid-alice",
        role: "internal-org-admin",
        reason: "audit cover",
      },
    });
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("Revoke role: DELETE /api/role-grants/<oid>/<role> with the grant version", async () => {
    const user = userEvent.setup();
    show(detailOf());
    await user.click(
      screen.getByRole("button", { name: /^revoke org admin/i }),
    );
    await user.click(await screen.findByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "DELETE",
      path: "/api/role-grants/oid-alice/internal-org-admin",
      body: { version: 3 },
    });
    expectNoLiteLLMUserOrMemberWrite();
  });

  it("a role write answered REAUTH_REQUIRED opens 'Confirm it's you' and is not replayed (Access Control - Recent authentication)", async () => {
    overrides["POST /api/role-grants"] = () =>
      apiResponse(
        { error: { code: "REAUTH_REQUIRED", message: "sign in again" } },
        403,
      );
    const user = userEvent.setup();
    show(detailOf({ roleGrants: [] }));
    await user.click(screen.getByRole("button", { name: /^grant role/i }));
    await user.type(screen.getByLabelText("Reason"), "needed");
    await user.click(screen.getByRole("button", { name: /^grant$/i }));
    expect(
      await screen.findByRole("heading", { name: /confirm it.s you/i }),
    ).toBeVisible();
    expect(writes()).toHaveLength(1);
  });

  it("Save links: PUT /api/identities/<oid>/links with both lists, the LiteLLM user id and the link version", async () => {
    overrides["PUT /api/identities/oid-alice/links"] = () =>
      apiResponse({
        data: {
          oid: "oid-alice",
          usageIdentities: ["alice@company.com", "alice.a@company.com"],
          aliases: ["alice-sandbox-key"],
          litellmUserId: "lu-alice",
          version: 5,
          updatedAt: "2026-11-23T00:00:00.000Z",
        },
      });
    const user = userEvent.setup();
    show(detailOf());
    const ids = region("Usage identities");
    await user.type(
      within(ids).getByLabelText("New usage identity"),
      "Alice.A@company.com",
    );
    await user.click(
      within(ids).getByRole("button", { name: /^add usage identity/i }),
    );
    await user.click(within(ids).getByRole("button", { name: /^save links/i }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: "PUT",
      path: "/api/identities/oid-alice/links",
      body: {
        usageIdentities: ["alice@company.com", "alice.a@company.com"],
        aliases: ["alice-sandbox-key"],
        litellmUserId: "lu-alice",
        version: 4,
      },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expectNoLiteLLMUserOrMemberWrite();
  });
});

// INV2: Design System - Management -> Users ("Placing a person by hand": "On
// the People table and the user page, the same row actions as the Team page
// (Invite, Add to team, Approve; label superseded 2026-11-27 by Team page, round 4, unit TM2), from one set of components") and
// Access Control - "Placing a person by hand" (a caller who may write members
// gets the person's state; readers get none, T-IV5). Contract addition to
// IdentityDetail: `state?: "signed-in" | "invited"` and, when invited,
// `invites: [{ teamId, key }, ...]` (one per pending invite, an action per team
// named "Approve and add <name> (<team>)"; review W4 of unit INV2); the actions show in the Team panel of a person
// with no member team.
describe("UserDetailContent placing a person by hand (INV2)", () => {
  const noTeam = (over: Record<string, unknown>) =>
    detailOf({ memberTeamId: null, leadScopes: [], ...over });
  const teamRegion = () => region("Team");

  it("a signed-in person with no team offers Add to team, which opens the team picker with the server's teams", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    show(noTeam({ state: "signed-in" }));
    await user.click(
      await within(teamRegion()).findByRole("button", {
        name: "Add to team — Alice Anderson",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Alice Anderson");
    expect(
      await within(dialog).findByRole("option", { name: "Ledger" }),
    ).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("an invited person with no team offers Approve, which opens the confirmation for the invite's team and key (T-TM3)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    overrides = {
      "GET /api/teams/team-a/members/pending/alice@company.com/candidates":
        () =>
          apiResponse({
            data: {
              items: [
                {
                  oid: OID,
                  displayName: "Alice Anderson",
                  upn: "alice@company.com",
                  email: "alice@company.com",
                  exact: true,
                  signal: "upn",
                },
              ],
            },
          }),
    };
    show(
      noTeam({
        state: "invited",
        invites: [{ teamId: "team-a", key: "alice@company.com" }],
      }),
    );
    await user.click(
      await within(teamRegion()).findByRole("button", {
        name: "Approve Alice Anderson (Payments)",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: /approve/i });
    expect(dialog).toHaveTextContent("alice@company.com");
    expect(
      await within(dialog).findByText(
        /Approve Alice Anderson \(alice@company\.com\)\? They join Payments now/,
      ),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it("two invites give two actions, one per team named (Access Control - Accept a pending invite)", async () => {
    show(
      noTeam({
        state: "invited",
        invites: [
          { teamId: "team-a", key: "alice@company.com" },
          { teamId: "team-b", key: "alice@corp.example.com" },
        ],
      }),
    );
    expect(
      await within(teamRegion()).findByRole("button", {
        name: "Approve Alice Anderson (Payments)",
      }),
    ).toBeVisible();
    expect(
      within(teamRegion()).getByRole("button", {
        name: "Approve Alice Anderson (Ledger)",
      }),
    ).toBeVisible();
  });

  it("no state (a reader) and a person who already has a team offer neither action (T-IV5)", async () => {
    const { unmount } = show(noTeam({ allowed: NONE_ALLOWED }));
    await within(teamRegion()).findByText("No team.");
    expect(
      within(teamRegion()).queryByRole("button", {
        name: /add to team|approve|invite/i,
      }),
    ).toBeNull();
    unmount();
    show(detailOf({ state: "signed-in" }));
    await within(teamRegion()).findByText("Payments");
    expect(
      within(teamRegion()).queryByRole("button", {
        name: /add to team|approve|invite/i,
      }),
    ).toBeNull();
  });
});

// Design System - Users, round 3 (unit UP1; D-R3-10 to D-R3-13) and Access
// Control - API routes, `/api/identities/[oid]` (the 2026-11-25 UP1 sentence:
// `litellm.state` "match" only to a caller who may link). The route's role
// rule is proved in the route's file; here the flags and states are inputs.
describe("the LiteLLM block equals the list (T-UP5)", () => {
  const MATCH = {
    state: "match",
    litellmUserId: "ll-bob",
    email: "bob@lite.example.com",
  };

  it("a match shows the LiteLLM email, Link and 'Link (a match)' help, no badge, and Link confirms with mode match", async () => {
    overrides["PUT /api/identities/oid-alice/litellm-link"] = () =>
      apiResponse({
        data: { oid: OID, litellmUserId: "ll-bob", version: 5 },
      });
    show(detailOf({ litellm: MATCH, linkVersion: 4 }));
    const block = region("LiteLLM");
    expect(within(block).queryByText(/match found/i)).toBeNull();
    expect(within(block).getByText("bob@lite.example.com")).toBeVisible();
    expect(
      within(block).getByRole("button", { name: "About Link (a match)" }),
    ).toBeVisible();
    const user = userEvent.setup();
    await user.click(within(block).getByRole("button", { name: /^link /i }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Link",
      }),
    );
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: "PUT",
          path: "/api/identities/oid-alice/litellm-link",
          body: { litellmUserId: "ll-bob", mode: "match", version: 4 },
        },
      ]),
    );
  });

  it("no LiteLLM user with that email: the list's text and the manual link action, as on the list", () => {
    show(detailOf({ litellm: { state: "none" } }));
    const block = region("LiteLLM");
    expect(
      within(block).getByText("No LiteLLM user with that email"),
    ).toBeVisible();
    expect(
      within(block).getByRole("button", {
        name: "Link to an existing LiteLLM user",
      }),
    ).toBeVisible();
  });

  it("an auditor-shaped read (state none, linkLiteLLM false) shows 'Not linked' and no action", () => {
    show(detailOf({ litellm: { state: "none" }, allowed: NONE_ALLOWED }));
    const block = region("LiteLLM");
    expect(within(block).getByText("Not linked")).toBeVisible();
    expect(within(block).queryAllByRole("button")).toHaveLength(0);
  });

  it("a match without linkLiteLLM fails closed: no Link, no help (the read never sends it to such a caller)", () => {
    show(detailOf({ litellm: MATCH, allowed: NONE_ALLOWED }));
    const block = region("LiteLLM");
    expect(within(block).queryAllByRole("button")).toHaveLength(0);
  });

  it("D-US9: no create action on the page, in any LiteLLM state, even with every flag on", () => {
    for (const litellm of [{ state: "none" }, MATCH]) {
      const view = show(detailOf({ litellm, allowed: ALL_ALLOWED }));
      expect(
        screen.queryByRole("button", { name: /create litellm user/i }),
      ).toBeNull();
      expect(screen.queryByText(/create and link/i)).toBeNull();
      view.unmount();
    }
  });
});

describe("the LiteLLM usage block (T-UP6)", () => {
  const RANGE = { dateFrom: "2026-11-01", dateTo: "2026-11-20" };
  const usageCalls = () =>
    calls
      .map((call, i) => ({ ...call, search: searches[i] ?? "" }))
      .filter((c) => c.path === "/api/litellm/users/lu-alice");
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it("a linked person shows spend and budget read for the URL date range", async () => {
    show(detailOf(), { searchParams: RANGE });
    const block = await screen.findByRole("region", { name: "LiteLLM usage" });
    expect(await within(block).findByText(/\$12\.5/)).toBeVisible();
    expect(within(block).getByText(/\$100/)).toBeVisible();
    expect(usageCalls().length).toBeGreaterThan(0);
    for (const call of usageCalls()) {
      const query = new URLSearchParams(call.search);
      expect(call.method).toBe("GET");
      expect(query.get("dateFrom")).toBe(RANGE.dateFrom);
      expect(query.get("dateTo")).toBe(RANGE.dateTo);
    }
  });

  it("a person who is not linked has no usage block and no request for one", async () => {
    show(detailOf({ litellm: { state: "none" } }), { searchParams: RANGE });
    await screen.findByText(/Payments/);
    expect(screen.queryByRole("region", { name: "LiteLLM usage" })).toBeNull();
    expect(
      calls.filter((c) => c.path.startsWith("/api/litellm/users/")),
    ).toEqual([]);
  });

  it("the block is omitted when the response hides spend (LD23: no spend key)", async () => {
    overrides["GET /api/litellm/users/lu-alice"] = () =>
      apiResponse({
        data: {
          userId: "lu-alice",
          email: "alice@company.com",
          enabledOperations: [],
        },
      });
    show(detailOf(), { searchParams: RANGE });
    await waitFor(() => expect(usageCalls().length).toBeGreaterThan(0));
    await screen.findByText(/Payments/);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "LiteLLM usage" }),
      ).toBeNull(),
    );
  });

  it("an outage shows 'LiteLLM unavailable' in the block, and the rest of the page stays", async () => {
    overrides["GET /api/litellm/users/lu-alice"] = () =>
      apiError(503, "LITELLM_UNAVAILABLE", "LiteLLM is unavailable");
    show(detailOf(), { searchParams: RANGE });
    const block = await screen.findByRole("region", { name: "LiteLLM usage" });
    expect(await within(block).findByText(/LiteLLM unavailable/)).toBeVisible();
    expect(within(region("Profile")).getByText("Alice Anderson")).toBeVisible();
  });

  it("any other failure is held by the block's own boundary: the page's other panels stay (Rule 60.12)", async () => {
    overrides["GET /api/litellm/users/lu-alice"] = () =>
      apiError(500, "INTERNAL_ERROR", "boom");
    show(detailOf(), { searchParams: RANGE });
    expect(await screen.findByText(/Couldn't load/)).toBeVisible();
    expect(within(region("Profile")).getByText("Alice Anderson")).toBeVisible();
    expect(region("LiteLLM")).toBeVisible();
    expect(region("Team")).toBeVisible();
  });
});

describe("the profile's edit control (T-UP7)", () => {
  it("is a button named exactly 'Edit name' where allowed.editDisplayName is true", () => {
    show(pamOf({ allowed: { ...NONE_ALLOWED, editDisplayName: true } }));
    expect(
      within(region("Profile")).getByRole("button", { name: "Edit name" }),
    ).toBeVisible();
  });

  it("is absent where the caller may not edit the name", () => {
    show(pamOf({ allowed: NONE_ALLOWED }));
    expect(screen.queryByRole("button", { name: /edit name/i })).toBeNull();
  });
});

describe("FieldHelp on the user page (T-UP5, the FieldHelp text table)", () => {
  it.each([
    [
      "Usage identities",
      "The names this person's Bedrock usage appears under in AWS. Their cost is counted for them.",
    ],
    ["Aliases", "Other email addresses that belong to this person."],
    [
      "Global roles",
      "Roles that apply to the whole organisation, granted here by an admin.",
    ],
  ])("%s carries its help text", async (field, text) => {
    show(detailOf());
    const user = userEvent.setup();
    const buttons = await screen.findAllByRole("button", {
      name: `About ${field}`,
    });
    await user.click(buttons[0] as HTMLElement);
    expect(await screen.findByText(text)).toBeVisible();
  });

  it("an org-admin read (no role grants block) shows no help for a block that is absent", () => {
    show(detailOf({ roleGrants: undefined }));
    expect(
      screen.queryByRole("button", { name: "About Global roles" }),
    ).toBeNull();
  });
});

// Sources: Design System - LiteLLM user page (unit LP2, user, 2026-11-25;
// D-R3-8), T-LP10: "The user page's LiteLLM block ... link[s] to these pages
// for the three roles only"; Access Control MI-D2 (hidden means absent: no
// link to a page the caller gets as the missing page). Rule 60.24a.
//
// Contract: UserDetailContent takes an optional `canOpenLiteLLM: boolean`
// (default false), true when managementAccessFor(session).litellm is true (the
// three global LiteLLM-reading roles). It passes it to UserLinksPanel: with it,
// a linked person's LiteLLM user id in the "LiteLLM" region is a link to
// /dashboard/manage/litellm/users/<encoded litellmUserId>; without it the id
// stays text.
describe("the LiteLLM block links to the LiteLLM user page (T-LP10)", () => {
  it("T-LP10: with canOpenLiteLLM the linked user's id is a link to the LiteLLM user page", () => {
    show(detailOf(), { canOpenLiteLLM: true });
    expect(
      within(region("LiteLLM")).getByRole("link", { name: "lu-alice" }),
    ).toHaveAttribute("href", "/dashboard/manage/litellm/users/lu-alice");
  });

  it("T-LP10 / LT3: the id is percent-encoded in the href", () => {
    show(
      detailOf({ litellm: { state: "linked", litellmUserId: "lu/odd id" } }),
      { canOpenLiteLLM: true },
    );
    expect(
      within(region("LiteLLM")).getByRole("link", { name: "lu/odd id" }),
    ).toHaveAttribute("href", "/dashboard/manage/litellm/users/lu%2Fodd%20id");
  });

  it.each([
    ["false", { canOpenLiteLLM: false }],
    ["not given (fail closed)", {}],
  ])(
    "T-LP10: canOpenLiteLLM %s: the id is text and the block has no link",
    (_name, over) => {
      show(detailOf(), over);
      const block = region("LiteLLM");
      expect(within(block).getByText("lu-alice")).toBeVisible();
      expect(within(block).queryAllByRole("link")).toHaveLength(0);
    },
  );

  it("T-LP10: a person with no LiteLLM user has no link, even with canOpenLiteLLM", () => {
    show(detailOf({ litellm: { state: "none" } }), { canOpenLiteLLM: true });
    expect(within(region("LiteLLM")).queryAllByRole("link")).toHaveLength(0);
  });
});

// Design System - Section states (units P5S1, P5S2; inventory rows 6-9).
describe("user page section states (T-P5S2, T-P5S3)", () => {
  const RANGE = { dateFrom: "2026-11-01", dateTo: "2026-11-20" };

  // T-P5S2: Retry on the LiteLLM usage block runs the read again.
  it("T-P5S2: Retry on a failed LiteLLM usage block reads again and shows the spend", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let reads = 0;
    overrides["GET /api/litellm/users/lu-alice"] = () => {
      reads += 1;
      return reads === 1
        ? apiError(500, "INTERNAL_ERROR", "boom")
        : apiResponse({ data: USAGE });
    };
    show(detailOf(), { searchParams: RANGE });
    await screen.findByText(/Couldn't load/);
    await userEvent
      .setup()
      .click(
        within(region("LiteLLM usage")).getByRole("button", { name: "Retry" }),
      );
    expect(await screen.findByText(/\$12\.5/)).toBeVisible();
    expect(reads).toBe(2);
    quiet.mockRestore();
  });

  // T-P5S3, inventory rows 7-9: one case per section class; each list with no
  // rows is an EmptyState, not a bare paragraph.
  it("T-P5S3: Team with no team is an EmptyState", async () => {
    show(pamOf());
    await within(region("Team")).findByText("No team.");
    expectEmptyState("No team.", region("Team"));
  });

  it("T-P5S3: Global roles with no grants is an EmptyState", async () => {
    show(pamOf());
    await screen.findByText(/No roles granted/);
    expect(emptyStateTitles(region("Global roles"))).toHaveLength(1);
  });

  it("T-P5S3: Usage identities and aliases with no keys are each an EmptyState", async () => {
    show(pamOf());
    await screen.findByRole("region", { name: "Usage identities" });
    // Design System -- Section states: an empty list says what is empty
    // (not "None yet."), as the other P5S2 empty states do.
    expect(emptyStateTitles(region("Usage identities"))).toEqual([
      "No usage identities yet.",
      "No aliases yet.",
    ]);
  });
});
