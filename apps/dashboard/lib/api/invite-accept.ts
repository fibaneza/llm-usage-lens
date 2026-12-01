import "server-only";

import type { PendingItem } from "@llm-usage-lens/shared";

import type { loadManager } from "@/lib/api/matrix-route";
import { findTeamEntry } from "@/lib/api/team-directory";
import { canManageRead } from "@/lib/auth/write-policy";
import { listPendingFor } from "@/lib/data/access/pending";

// Source: docs/specs/2026-11-10-access-control.md - "Accept a pending invite
// (unit INV1)": only a pending *member* invitation for this team can be
// accepted; an admin-scope item or another team's invite is the missing-key 404.
export type MemberInvite = Extract<PendingItem, { kind: "affiliation" }>;

export async function findMemberInvite(
  teamId: string,
  key: string,
): Promise<MemberInvite | null> {
  const found = (await listPendingFor([key])).find(
    (item): item is MemberInvite =>
      item.kind === "affiliation" && item.teamId === teamId,
  );
  return found ?? null;
}

type Manager = NonNullable<Awaited<ReturnType<typeof loadManager>>>;

// Access Control - "Invites in the member list" (T-TM4): the other team is
// named only when the caller may read it; otherwise "another team".
export async function otherTeamName(
  actor: Manager,
  otherTeamId: string,
): Promise<string> {
  const entry = await findTeamEntry(otherTeamId);
  if (!entry) return "another team";
  const visible = canManageRead(actor, {
    team: { teamId: otherTeamId, departmentId: entry.departmentId },
  });
  return visible ? entry.teamName : "another team";
}

// The add-by-email message of a person who already has a member team (T-TM4;
// "Approve without a sign-in", T-AP3).
export async function alreadyAffiliatedMessage(
  actor: Manager,
  memberTeamId: string,
  teamId: string,
): Promise<string> {
  const name = await otherTeamName(actor, memberTeamId);
  return memberTeamId === teamId
    ? `This person is already a member of ${name}`
    : `This person already belongs to ${name}. Use Move to change their team.`;
}
