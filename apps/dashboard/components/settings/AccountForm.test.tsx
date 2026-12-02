import { CreateAccountRequestSchema } from "@llm-usage-lens/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/support/render-providers";

import {
  AccountForm,
  EMPTY_ACCOUNT_VALUES,
  type RegistryPick,
} from "./AccountForm";

// Source: Design System - Settings small UX > "Add account" (D-ST5 and unit
// AF1: AF-D1..AF-D7, tests T-AF1..T-AF5). One select per question, its last
// choice "New department..." / "New team..."; the team follows the department;
// no department yet -> two name fields. Module under test:
// `components/settings/AccountForm.tsx`.
// Contract the tests rely on: `registryDepartments` / `registryTeams`
// (RegistryPick, teams carry departmentId) feed both selects on Add and Edit;
// `allowNew` adds the "New ..." choice (Add only, AF-D6).
const DEPARTMENTS: RegistryPick[] = [
  { id: "engineering", name: "Engineering" },
  { id: "finance", name: "Finance" },
];
const TEAMS: RegistryPick[] = [
  { id: "payments", name: "Payments", departmentId: "engineering" },
  { id: "platform", name: "Platform", departmentId: "engineering" },
  { id: "billing", name: "Billing", departmentId: "finance" },
];
const SCHEMA = CreateAccountRequestSchema.omit({ region: true });

function renderForm(
  over: {
    departments?: RegistryPick[];
    teams?: RegistryPick[];
    onSubmit?: (values: unknown, ids?: unknown) => void;
  } = {},
) {
  const onSubmit = over.onSubmit ?? vi.fn();
  renderWithProviders(
    <AccountForm
      initial={EMPTY_ACCOUNT_VALUES}
      schema={SCHEMA}
      submitLabel="Add account"
      pending={false}
      serverError={null}
      allowNew
      registryDepartments={over.departments ?? DEPARTMENTS}
      registryTeams={over.teams ?? TEAMS}
      onSubmit={onSubmit}
    />,
  );
  return { user: userEvent.setup({ pointerEventsCheck: 0 }), onSubmit };
}

const dept = () => screen.getByRole("combobox", { name: "Department" });
const team = () => screen.getByRole("combobox", { name: "Team" });
const optionTexts = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((o) => o.textContent ?? "");

describe("AccountForm, Add (AF-D2, T-AF1)", () => {
  it("T-AF1: with departments it shows four labelled controls and no Existing department / Existing team label", () => {
    renderForm();
    expect(
      screen.getByRole("textbox", { name: "AWS account ID" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Account name" }),
    ).toBeInTheDocument();
    expect(dept()).toBeInTheDocument();
    expect(team()).toBeInTheDocument();
    expect(screen.queryByLabelText(/existing department/i)).toBeNull();
    expect(screen.queryByLabelText(/existing team/i)).toBeNull();
    expect(screen.queryByLabelText(/^department name/i)).toBeNull();
    expect(screen.queryByLabelText(/^team name/i)).toBeNull();
    expect(screen.queryByLabelText(/department id|team id/i)).toBeNull();
  });

  it("AF-D2: the department's last choice is 'New department…', the team's is 'New team…'", async () => {
    const { user } = renderForm();
    expect(optionTexts(dept()).at(-1)).toBe("New department…");
    expect(optionTexts(dept())).toEqual(
      expect.arrayContaining(["Engineering", "Finance"]),
    );
    await user.selectOptions(dept(), "Engineering");
    expect(optionTexts(team()).at(-1)).toBe("New team…");
  });

  it("AF-D5: Account name and Team carry their FieldHelp with the spec text", async () => {
    const { user } = renderForm();
    await user.click(
      screen.getByRole("button", { name: "About Account name" }),
    );
    expect(
      await screen.findByText(
        "A label for this AWS account, for example its alias. It is not the team's name.",
      ),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "About Team" }));
    expect(
      await screen.findByText(
        "The team whose cost this account counts towards. A team made under Management → Team cannot hold an AWS account.",
      ),
    ).toBeVisible();
  });
});

describe("AccountForm, New department (AF-D2, AF-D3, T-AF2)", () => {
  it("T-AF2: 'New department…' shows the name field and hides the Team select; picking a department again hides the name field and clears it", async () => {
    const { user } = renderForm();
    await user.selectOptions(dept(), "New department…");
    const name = screen.getByRole("textbox", { name: "Department name" });
    expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Team name" }),
    ).toBeInTheDocument();

    await user.type(name, "Data Science");
    await user.selectOptions(dept(), "Engineering");
    expect(
      screen.queryByRole("textbox", { name: "Department name" }),
    ).toBeNull();
    expect(team()).toBeInTheDocument();

    await user.selectOptions(dept(), "New department…");
    expect(
      screen.getByRole("textbox", { name: "Department name" }),
    ).toHaveValue("");
  });

  it("AF-D2 + as built: 'New team…' keeps the Team select and shows one Team name field under it; picking an existing team hides and clears the name", async () => {
    const { user } = renderForm();
    await user.selectOptions(dept(), "Engineering");
    await user.selectOptions(team(), "New team…");
    expect(team()).toBeInTheDocument();
    expect((team() as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "New team…",
    );
    const name = screen.getByRole("textbox", { name: "Team name" });
    expect(screen.getAllByRole("textbox", { name: "Team name" })).toHaveLength(
      1,
    );
    expect(
      screen.queryByRole("textbox", { name: "Department name" }),
    ).toBeNull();

    await user.type(name, "Growth");
    await user.selectOptions(team(), "Payments");
    expect(screen.queryByRole("textbox", { name: "Team name" })).toBeNull();
    await user.selectOptions(team(), "New team…");
    expect(screen.getByRole("textbox", { name: "Team name" })).toHaveValue("");
  });

  it("AF-D2 + AF-D3: 'New department…' keeps the Department select with a Department name field under it and hides the Team select", async () => {
    const { user } = renderForm();
    await user.selectOptions(dept(), "New department…");
    expect(dept()).toBeInTheDocument();
    expect((dept() as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "New department…",
    );
    expect(
      screen.getByRole("textbox", { name: "Department name" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
  });
});

describe("AccountForm, the team follows the department (AF-D3, T-AF3)", () => {
  it("T-AF3: the Team select lists only the picked department's teams", async () => {
    const { user } = renderForm();
    await user.selectOptions(dept(), "Engineering");
    const names = optionTexts(team());
    expect(names).toEqual(expect.arrayContaining(["Payments", "Platform"]));
    expect(names).not.toContain("Billing");
    await user.selectOptions(dept(), "Finance");
    const finance = optionTexts(team());
    expect(finance).toContain("Billing");
    expect(finance).not.toContain("Payments");
  });

  it("T-AF3: changing the department clears the team", async () => {
    const { user } = renderForm();
    await user.selectOptions(dept(), "Engineering");
    await user.selectOptions(team(), "Payments");
    expect((team() as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      "Payments",
    );
    await user.selectOptions(dept(), "Finance");
    await user.selectOptions(dept(), "Engineering");
    expect(
      (team() as HTMLSelectElement).selectedOptions[0]?.textContent,
    ).not.toBe("Payments");
  });
});

describe("AccountForm, values handed to the caller (AF-D7, T-AF4)", () => {
  async function fillBasics(user: ReturnType<typeof userEvent.setup>) {
    await user.type(
      screen.getByRole("textbox", { name: "AWS account ID" }),
      "000000000000",
    );
    await user.type(
      screen.getByRole("textbox", { name: "Account name" }),
      "New Account",
    );
  }

  it.each([
    {
      name: "picked department and picked team",
      act: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.selectOptions(dept(), "Engineering");
        await user.selectOptions(team(), "Payments");
      },
      expected: { departmentName: "Engineering", teamName: "Payments" },
    },
    {
      name: "picked department and new team",
      act: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.selectOptions(dept(), "Engineering");
        await user.selectOptions(team(), "New team…");
        await user.type(
          screen.getByRole("textbox", { name: "Team name" }),
          "ML",
        );
      },
      expected: { departmentName: "Engineering", teamName: "ML" },
    },
    {
      name: "new department and new team",
      act: async (user: ReturnType<typeof userEvent.setup>) => {
        await user.selectOptions(dept(), "New department…");
        await user.type(
          screen.getByRole("textbox", { name: "Department name" }),
          "Data Science",
        );
        await user.type(
          screen.getByRole("textbox", { name: "Team name" }),
          "ML",
        );
      },
      expected: { departmentName: "Data Science", teamName: "ML" },
    },
  ])("T-AF4: $name submits names", async ({ act, expected }) => {
    const { user, onSubmit } = renderForm();
    await fillBasics(user);
    await act(user);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(onSubmit).mock.calls[0]?.[0]).toMatchObject({
      accountId: "000000000000",
      accountName: "New Account",
      ...expected,
    });
  });

  it("T-AF4: a pick left empty is refused by the schema and sends nothing", async () => {
    const { user, onSubmit } = renderForm();
    await fillBasics(user);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findAllByRole("alert")).not.toHaveLength(0);
  });
});

describe("AccountForm, no department yet (AF-D2, T-AF5)", () => {
  it("T-AF5: with no department it shows two name fields at once and no select", () => {
    renderForm({ departments: [], teams: [] });
    expect(
      screen.getByRole("textbox", { name: "Department name" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Team name" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
