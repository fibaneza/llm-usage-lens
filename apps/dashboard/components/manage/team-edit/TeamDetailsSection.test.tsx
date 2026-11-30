import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TeamDetailsSection } from "./TeamDetailsSection";

// Sources: Design System - Team page, round 4 (unit TM2): the Details panel
// holds the form of the retired Edit team dialog for a created team (T-TM5);
// Rule 40.4 / 60.12 (the read happens inside the section's own Suspense and
// boundary, so the page never waits for it). Rule 60.24a: one case per class.
//
// Contract for the developer (components/manage/team-edit/TeamDetailsSection.tsx,
// async Server Component, named export): props { entry: TeamDirectoryEntry;
// global: boolean; readOnly?: boolean (the auditor, T-TM5) }. It reads loadTeamSummary(entry, { global }) (server-only,
// lib/manage/team-summary.ts), which returns the editTarget { teamId, name,
// departmentId, version } for a created team, and renders <TeamDetailsPanel
// team={editTarget} />. A team without an editTarget (a team from an AWS
// account) renders nothing.
vi.mock("server-only", () => ({}));
const loadTeamSummary = vi.fn();
vi.mock("@/lib/manage/team-summary", () => ({
  loadTeamSummary: (entry: unknown, opts: unknown) =>
    loadTeamSummary(entry, opts),
}));
vi.mock("@/components/manage/team-edit/TeamDetailsPanel", () => ({
  TeamDetailsPanel: (props: {
    team: { teamId: string; version: number };
    readOnly?: boolean;
  }) => (
    <div
      data-testid="details-form"
      data-team={props.team.teamId}
      data-version={String(props.team.version)}
      data-readonly={String(props.readOnly === true)}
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

describe("TeamDetailsSection (T-TM5)", () => {
  it("renders the Details form with the summary's edit target", async () => {
    loadTeamSummary.mockResolvedValue({
      editTarget: {
        teamId: "appteam-1",
        name: "Guild",
        departmentId: "dept-eng",
        version: 7,
      },
    });
    render(await TeamDetailsSection({ entry: ENTRY, global: true }));
    const form = screen.getByTestId("details-form");
    expect(form).toHaveAttribute("data-team", "appteam-1");
    expect(form).toHaveAttribute("data-version", "7");
    expect(loadTeamSummary).toHaveBeenCalledWith(
      ENTRY,
      expect.objectContaining({ global: true }),
    );
  });

  it("passes readOnly through (the auditor, T-TM5)", async () => {
    loadTeamSummary.mockResolvedValue({
      editTarget: {
        teamId: "appteam-1",
        name: "Guild",
        departmentId: "dept-eng",
        version: 7,
      },
    });
    render(
      await TeamDetailsSection({ entry: ENTRY, global: true, readOnly: true }),
    );
    expect(screen.getByTestId("details-form")).toHaveAttribute(
      "data-readonly",
      "true",
    );
  });

  it("a team without an edit target (from an AWS account) renders nothing", async () => {
    loadTeamSummary.mockResolvedValue({});
    const { container } = render(
      await TeamDetailsSection({ entry: ENTRY, global: false }),
    );
    expect(container).toBeEmptyDOMElement();
  });
});
