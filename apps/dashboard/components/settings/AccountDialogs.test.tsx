import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AccountMeta } from "@llm-usage-lens/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiResponse } from "@/test/fakes/api-stubs";
import { renderWithProviders } from "@/test/support/render-providers";

import { AddAccountDialog, EditAccountSheet } from "./AccountDialogs";

// Source: D-ST5; Design System - "Settings small UX" > "Add account" (unit
// AF1: AF-D1..AF-D7, T-AF4, T-AF6, T-AF7); Data Model - "API Routes"
// /api/accounts POST (the server generates departmentId and teamId; the body
// is strict, so the form must never send them) and PATCH. Modules under test:
// `components/settings/AccountDialogs.tsx` <AddAccountDialog onClose /> and
// <EditAccountSheet account onClose />.
// Contract: AddAccountDialog stays open after a successful add and shows the
// status line (AF-D4); the registry row is refreshed through the accounts query.
const EXISTING: AccountMeta = {
  accountId: "123456789012",
  accountName: "Payments Prod",
  departmentId: "engineering",
  departmentName: "Engineering",
  teamId: "payments",
  teamName: "Payments",
  region: "ap-southeast-2",
  active: true,
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-01T00:00:00.000Z",
};
const PLATFORM: AccountMeta = {
  ...EXISTING,
  accountId: "111122223333",
  accountName: "Platform Prod",
  teamId: "platform",
  teamName: "Platform",
};
const BILLING: AccountMeta = {
  ...EXISTING,
  accountId: "000000000000",
  accountName: "Billing Prod",
  departmentId: "finance",
  departmentName: "Finance",
  teamId: "billing",
  teamName: "Billing",
};
const LIST = [EXISTING, PLATFORM, BILLING];

type Call = { method: string; path: string; body: unknown };

function stubApi() {
  const writes: Call[] = [];
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = init?.method ?? "GET";
      if (method === "GET") {
        reads.push(path);
        return apiResponse({ data: LIST });
      }
      writes.push({
        method,
        path,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return apiResponse({ data: EXISTING });
    }),
  );
  return { writes, reads };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;

async function openAdd() {
  const api = stubApi();
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderWithProviders(<AddAccountDialog onClose={() => {}} />);
  const dialog = screen.getByRole("dialog");
  // Departments arrive from /api/accounts: wait for the Department select.
  await within(dialog).findByRole("combobox", { name: "Department" });
  return { api, user, dialog };
}

async function typeBasics(
  user: User,
  dialog: HTMLElement,
  name = "New Account",
) {
  await user.type(
    within(dialog).getByRole("textbox", { name: "AWS account ID" }),
    "000000000000",
  );
  await user.type(
    within(dialog).getByRole("textbox", { name: "Account name" }),
    name,
  );
}

const pickDepartment = (user: User, dialog: HTMLElement, option: string) =>
  user.selectOptions(
    within(dialog).getByRole("combobox", { name: "Department" }),
    option,
  );
const pickTeam = (user: User, dialog: HTMLElement, option: string) =>
  user.selectOptions(
    within(dialog).getByRole("combobox", { name: "Team" }),
    option,
  );
const submit = (user: User, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "Add account" }));

async function addWithNewDepartment(user: User, dialog: HTMLElement) {
  await typeBasics(user, dialog);
  await pickDepartment(user, dialog, "New department…");
  await user.type(
    within(dialog).getByRole("textbox", { name: "Department name" }),
    "Data Science",
  );
  await user.type(
    within(dialog).getByRole("textbox", { name: "Team name" }),
    "ML",
  );
}

describe("AddAccountDialog (D-ST5, AF-D1)", () => {
  it("AF-D1: says what the form does: title, description, note and button", async () => {
    const { dialog } = await openAdd();
    expect(
      within(dialog).getByRole("heading", { name: "Add AWS account" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Registers an AWS account so that its Bedrock cost is collected, and puts it in a department and a team.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "To make a team that has no AWS account, use Management → Team → New team.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Add account" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Create account" }),
    ).toBeNull();
  });

  it("AF-D2: shows 'AWS account ID' and no Department ID / Team ID input", async () => {
    const { dialog } = await openAdd();
    expect(
      within(dialog).getByRole("textbox", { name: "AWS account ID" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/department id/i)).toBeNull();
    expect(within(dialog).queryByLabelText(/team id/i)).toBeNull();
  });

  it("AF-D3 (T-AF3): one source for both selects, GET /api/accounts; the departments and the picked department's teams are the registry's, so a created team is never listed", async () => {
    const { api, user, dialog } = await openAdd();
    const departments = within(
      within(dialog).getByRole("combobox", { name: "Department" }),
    )
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(departments).toEqual(
      expect.arrayContaining(["Engineering", "Finance", "New department…"]),
    );
    expect(departments.filter((n) => n === "Engineering")).toHaveLength(1);
    await pickDepartment(user, dialog, "Engineering");
    const teams = within(within(dialog).getByRole("combobox", { name: "Team" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(teams).toEqual(
      expect.arrayContaining(["Payments", "Platform", "New team…"]),
    );
    expect(teams).not.toContain("Billing");
    expect(new Set(api.reads)).toEqual(new Set(["/api/accounts"]));
  });

  it("T-AF4: a new department and a new team POST the names and no departmentId or teamId", async () => {
    const { api, user, dialog } = await openAdd();
    await addWithNewDepartment(user, dialog);
    await submit(user, dialog);

    await waitFor(() => expect(api.writes).toHaveLength(1));
    const body = api.writes[0]?.body as Record<string, unknown>;
    expect(api.writes[0]?.path).toBe("/api/accounts");
    expect(body).toEqual({
      accountId: "000000000000",
      accountName: "New Account",
      departmentName: "Data Science",
      teamName: "ML",
      region: "ap-southeast-2",
    });
  });

  it("T-AF4: a picked department and a picked team POST their names, never their ids", async () => {
    const { api, user, dialog } = await openAdd();
    await typeBasics(user, dialog, "Second");
    await pickDepartment(user, dialog, "Engineering");
    await pickTeam(user, dialog, "Platform");
    await submit(user, dialog);

    await waitFor(() => expect(api.writes).toHaveLength(1));
    const body = api.writes[0]?.body as Record<string, unknown>;
    expect(body).toEqual({
      accountId: "000000000000",
      accountName: "Second",
      departmentName: "Engineering",
      teamName: "Platform",
      region: "ap-southeast-2",
    });
  });

  it("T-AF4: a picked department with a new team POSTs both names and no id", async () => {
    const { api, user, dialog } = await openAdd();
    await typeBasics(user, dialog);
    await pickDepartment(user, dialog, "Finance");
    await pickTeam(user, dialog, "New team…");
    await user.type(
      within(dialog).getByRole("textbox", { name: "Team name" }),
      "Treasury",
    );
    await submit(user, dialog);

    await waitFor(() => expect(api.writes).toHaveLength(1));
    const body = api.writes[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      departmentName: "Finance",
      teamName: "Treasury",
    });
    expect(body).not.toHaveProperty("departmentId");
    expect(body).not.toHaveProperty("teamId");
  });

  it("rejects an account ID that is not 12 digits and sends nothing", async () => {
    const { api, user, dialog } = await openAdd();
    await user.type(
      within(dialog).getByRole("textbox", { name: "AWS account ID" }),
      "12345",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Account name" }),
      "X",
    );
    await pickDepartment(user, dialog, "Engineering");
    await pickTeam(user, dialog, "Payments");
    await submit(user, dialog);
    expect(await within(dialog).findAllByRole("alert")).not.toHaveLength(0);
    expect(api.writes).toHaveLength(0);
  });

  // AF-D4 (T-AF6): the status line names only what was new.
  it.each([
    {
      name: "nothing new: only the account",
      act: async (user: User, dialog: HTMLElement) => {
        await typeBasics(user, dialog);
        await pickDepartment(user, dialog, "Engineering");
        await pickTeam(user, dialog, "Payments");
      },
      has: ["Added account New Account."],
      lacks: ["New department", "New team"],
    },
    {
      name: "a new team in a picked department",
      act: async (user: User, dialog: HTMLElement) => {
        await typeBasics(user, dialog);
        await pickDepartment(user, dialog, "Engineering");
        await pickTeam(user, dialog, "New team…");
        await user.type(
          within(dialog).getByRole("textbox", { name: "Team name" }),
          "ML",
        );
      },
      has: ["Added account New Account.", "New team ML."],
      lacks: ["New department"],
    },
    {
      name: "a new department and a new team",
      act: addWithNewDepartment,
      has: [
        "Added account New Account.",
        "New department Data Science.",
        "New team ML.",
      ],
      lacks: [],
    },
  ])("T-AF6: $name", async ({ act, has, lacks }) => {
    const { api, user, dialog } = await openAdd();
    await act(user, dialog);
    await submit(user, dialog);
    await waitFor(() => expect(api.writes).toHaveLength(1));

    const status = await screen.findByRole("status");
    for (const text of has) expect(status).toHaveTextContent(text);
    for (const text of lacks) expect(status).not.toHaveTextContent(text);
  });

  // AF-D4, Rule 60.30: a live region must exist before its text changes, so
  // the same element is announced; focus returns to the first field.
  it("AF-D4: the status region is in the DOM (empty) before any add and the same element carries the text after", async () => {
    const { api, user, dialog } = await openAdd();
    const before = screen.getByRole("status");
    expect(before).toBeEmptyDOMElement();
    await typeBasics(user, dialog);
    await pickDepartment(user, dialog, "Engineering");
    await pickTeam(user, dialog, "Payments");
    await submit(user, dialog);
    await waitFor(() => expect(api.writes).toHaveLength(1));
    await waitFor(() =>
      expect(before).toHaveTextContent("Added account New Account."),
    );
    expect(screen.getByRole("status")).toBe(before);
  });

  it("Rule 60.30, AF-D4: after a successful add focus moves to the AWS account ID field", async () => {
    const { api, user, dialog } = await openAdd();
    await typeBasics(user, dialog);
    await pickDepartment(user, dialog, "Engineering");
    await pickTeam(user, dialog, "Payments");
    await submit(user, dialog);
    await waitFor(() => expect(api.writes).toHaveLength(1));
    await waitFor(() =>
      expect(
        within(dialog).getByRole("textbox", { name: "AWS account ID" }),
      ).toHaveFocus(),
    );
  });

  it("Rule 40.9: an error on Department name and Team name is linked to its input", async () => {
    const { user, dialog } = await openAdd();
    await typeBasics(user, dialog);
    await pickDepartment(user, dialog, "New department…");
    await submit(user, dialog);
    const dept = within(dialog).getByRole("textbox", {
      name: "Department name",
    });
    await waitFor(() => expect(dept).toHaveAccessibleDescription(/\S/));
    const team = within(dialog).getByRole("textbox", { name: "Team name" });
    await waitFor(() => expect(team).toHaveAccessibleDescription(/\S/));
  });
});

describe("EditAccountSheet (AF-D6, T-AF7)", () => {
  async function openEdit() {
    const api = stubApi();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithProviders(
      <EditAccountSheet account={EXISTING} onClose={() => {}} />,
    );
    const sheet = screen.getByRole("dialog");
    await waitFor(() =>
      expect(
        within(within(sheet).getByRole("combobox", { name: "Department" }))
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toContain("Finance"),
    );
    return { api, user, sheet };
  }

  it("T-AF7: one select each for Department and Team, no read-only name field, no New… choice, no Existing label", async () => {
    const { sheet } = await openEdit();
    const dept = within(sheet).getByRole("combobox", { name: "Department" });
    const team = within(sheet).getByRole("combobox", { name: "Team" });
    expect((dept as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "Engineering",
    );
    expect((team as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "Payments",
    );
    expect(
      within(sheet).queryByRole("textbox", { name: /^department name/i }),
    ).toBeNull();
    expect(
      within(sheet).queryByRole("textbox", { name: /^team name/i }),
    ).toBeNull();
    expect(
      within(sheet).queryByLabelText(/existing (department|team)/i),
    ).toBeNull();
    for (const select of [dept, team]) {
      for (const option of within(select).getAllByRole("option")) {
        expect(option.textContent).not.toMatch(/^New /);
      }
    }
  });

  it("T-AF7: the PATCH body is unchanged: the picked ids and names", async () => {
    const { api, user, sheet } = await openEdit();
    await user.selectOptions(
      within(sheet).getByRole("combobox", { name: "Department" }),
      "Finance",
    );
    await user.selectOptions(
      within(sheet).getByRole("combobox", { name: "Team" }),
      "Billing",
    );
    await user.click(
      within(sheet).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(api.writes).toHaveLength(1));
    expect(api.writes[0]?.method).toBe("PATCH");
    expect(api.writes[0]?.path).toBe("/api/accounts/123456789012");
    expect(api.writes[0]?.body).toEqual({
      departmentId: "finance",
      departmentName: "Finance",
      teamId: "billing",
      teamName: "Billing",
    });
  });

  it("AF-D3, D-ST5 (2026-11-24): a department change lists only its teams and keeps Save disabled until a team is picked", async () => {
    const { api, user, sheet } = await openEdit();
    await user.selectOptions(
      within(sheet).getByRole("combobox", { name: "Department" }),
      "Finance",
    );
    const teams = within(within(sheet).getByRole("combobox", { name: "Team" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(teams).toContain("Billing");
    expect(teams).not.toContain("Payments");
    const save = within(sheet).getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(api.writes).toHaveLength(0);
  });
});
