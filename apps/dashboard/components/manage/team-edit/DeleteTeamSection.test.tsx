import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeleteTeamSection } from "./DeleteTeamSection";

// Sources: Design System - Team page, round 4, "Delete team" (unit TD1,
// 2026-11-27): the Delete team panel of the Edit page is for a created team;
// Access Control - Delete a created team (the delete carries the version the
// caller was shown, so the section reads it per request, T-TD1, T-TD4); Rule
// 40.4 / 60.12 (the read happens inside the section's own Suspense and
// boundary). Rule 60.24a: one case per class.
//
// Contract for the developer (components/manage/team-edit/DeleteTeamSection.tsx,
// async Server Component, named export, the sibling of TeamDetailsSection):
// props { entry: TeamDirectoryEntry; global: boolean }. It reads
// loadTeamSummary(entry, { global }) (lib/manage/team-summary.ts) and renders
// <DeleteTeamPanel team={{ teamId, name, version }} /> from the editTarget. A
// team without an editTarget (from an AWS account) renders nothing.
vi.mock("server-only", () => ({}));
const loadTeamSummary = vi.fn();
vi.mock("@/lib/manage/team-summary", () => ({
  loadTeamSummary: (entry: unknown, opts: unknown) =>
    loadTeamSummary(entry, opts),
}));
vi.mock("@/components/manage/team-edit/DeleteTeamPanel", () => ({
  DeleteTeamPanel: (props: {
    team: { teamId: string; name: string; version: number };
  }) => (
    <div
      data-testid="delete-panel"
      data-team={props.team.teamId}
      data-name={props.team.name}
      data-version={String(props.team.version)}
    />
  ),
}));

const ENTRY = {
  teamId: "appteam-1",
  teamName: "Guild",
  departmentId: "dept-eng",
  departmentName: "Engineering",
  hasAwsAccount: false,
};

beforeEach(() => {
  loadTeamSummary.mockReset();
});

describe("DeleteTeamSection (T-TD4)", () => {
  it("renders the Delete panel with the team's id, name and current version", async () => {
    loadTeamSummary.mockResolvedValue({
      editTarget: {
        teamId: "appteam-1",
        name: "Guild",
        departmentId: "dept-eng",
        version: 7,
      },
    });
    render(await DeleteTeamSection({ entry: ENTRY, global: true }));
    const panel = screen.getByTestId("delete-panel");
    expect(panel).toHaveAttribute("data-team", "appteam-1");
    expect(panel).toHaveAttribute("data-name", "Guild");
    expect(panel).toHaveAttribute("data-version", "7");
  });

  it("a team without an edit target (from an AWS account) renders nothing", async () => {
    loadTeamSummary.mockResolvedValue({});
    const { container } = render(
      await DeleteTeamSection({ entry: ENTRY, global: false }),
    );
    expect(container).toBeEmptyDOMElement();
  });
});
