import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiError, apiResponse, NEVER, stubApi } from "@/test/fakes/api-stubs";
import { couldntLoad } from "@/test/support/manage-section-states";
import { renderWithProviders } from "@/test/support/render-providers";

import { NoAwsAccountTeams } from "./NoAwsAccountTeams";

// Source: Design System - "Source panels on Cost by team, Cost by user and
// Cost by service" (a created team appears in the Bedrock panel as a "No AWS
// account" row, never $0; the panel adds the `hasAwsAccount: false` teams of
// GET /api/access/org-units; GET /api/teams is unchanged) and M5-D3 (a second
// table captioned "Teams without an AWS account"; a tolerant read where only
// an explicit false counts, so M5 works before and after M2); Rule 20.3.
// Module under test: `components/teams/NoAwsAccountTeams.tsx`
//   <NoAwsAccountTeams department={departmentId | null} />  (client)
const DEPARTMENTS = [
  { id: "dept-eng", name: "Engineering" },
  { id: "dept-fin", name: "Finance" },
];

function unitsBody(teams: unknown[]) {
  return apiResponse({ data: { teams, departments: DEPARTMENTS } });
}

const CREATED = {
  id: "team-new",
  name: "Fresh Crew",
  departmentId: "dept-eng",
  hasAwsAccount: false,
};
const REGISTRY = {
  id: "team-pay",
  name: "Payments",
  departmentId: "dept-eng",
  hasAwsAccount: true,
};
const LEGACY = { id: "team-old", name: "Legacy", departmentId: "dept-fin" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NoAwsAccountTeams", () => {
  it("lists a created team with 'No AWS account' in its Bedrock cell, never $0", async () => {
    const stub = stubApi({
      orgUnits: () => unitsBody([CREATED, REGISTRY]),
    });
    renderWithProviders(<NoAwsAccountTeams department={null} />);
    const table = await screen.findByRole("table", {
      name: "Teams without an AWS account",
    });
    const row = within(table).getByRole("row", { name: /Fresh Crew/ });
    expect(row).toHaveTextContent("Engineering");
    expect(row).toHaveTextContent("No AWS account");
    expect(table).not.toHaveTextContent("$0");
    expect(within(table).queryByText("Payments")).toBeNull();
    expect(stub.orgUnitsRequests()).toHaveLength(1);
  });

  // M5-D3 and implementation-phases M5 "Built after M2 (2026-11-18)": the
  // tolerant local schema is removed; the read uses the shared
  // OrgUnitsResponseSchema, where hasAwsAccount is a required boolean. A team
  // without the flag is a contract violation, so the read fails (never listed
  // as a created team, never silently dropped).
  it("M5-D3 (after M2): a team without hasAwsAccount fails the strict shared schema and shows the section error", async () => {
    const stub = stubApi({ orgUnits: () => unitsBody([LEGACY, REGISTRY]) });
    renderWithProviders(<NoAwsAccountTeams department={null} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      couldntLoad("teams without an AWS account"),
    );
    expect(stub.orgUnitsRequests().length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Legacy")).toBeNull();
  });

  it("renders nothing when every team has an account", async () => {
    const stub = stubApi({ orgUnits: () => unitsBody([REGISTRY]) });
    const view = renderWithProviders(<NoAwsAccountTeams department={null} />);
    await waitFor(() => expect(stub.orgUnitsRequests()).toHaveLength(1));
    await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  });

  it("follows the department filter of the page", async () => {
    stubApi({
      orgUnits: () =>
        unitsBody([
          CREATED,
          {
            ...CREATED,
            id: "team-fin",
            name: "Fin Crew",
            departmentId: "dept-fin",
          },
        ]),
    });
    renderWithProviders(<NoAwsAccountTeams department="dept-fin" />);
    const table = await screen.findByRole("table", {
      name: "Teams without an AWS account",
    });
    expect(within(table).getByText("Fin Crew")).toBeVisible();
    expect(within(table).queryByText("Fresh Crew")).toBeNull();
  });

  // Design System - Section states: a titled table is a section with its own
  // boundary (T-P5S1) and a skeleton while it loads. Rule 60.17: a failed read
  // is an error with Retry, never a quiet one-liner. Supersedes the
  // role=status "could not be loaded" line.
  it("T-P5S1: a failed read is the section's own \"Couldn't load ...\" error with Retry, and no table", async () => {
    stubApi({ orgUnits: () => apiError(500) });
    renderWithProviders(<NoAwsAccountTeams department={null} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      couldntLoad("teams without an AWS account"),
    );
    expect(within(alert).getByRole("button", { name: /retry/i })).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("T-P5S1: shows a skeleton, not a blank, while the created teams load", () => {
    stubApi({ orgUnits: NEVER });
    const view = renderWithProviders(<NoAwsAccountTeams department={null} />);
    expect(
      view.container.querySelector('[data-slot="skeleton"]'),
    ).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
