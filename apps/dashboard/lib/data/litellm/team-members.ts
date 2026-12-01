import "server-only";

import { getIdentityLink } from "../access/identity-links";
import {
  getIdentityWithSignIn,
  listAllTeamMemberOids,
} from "../access/team-member-lookup";

// Source: docs/specs/2026-11-10-litellm.md — "Identity mapping and members"
// (members are dashboard members of the team; the user link is
// `IdentityLink.litellmUserId`, falling back to the usage identities) and
// Rule 20.6 (GSI1 queries loop on LastEvaluatedKey).

// `signedIn` (unit AP1, D-AP-7): false while the identity has no last sign-in.
export type DashboardMember = {
  oid: string;
  name?: string;
  signedIn: boolean;
};

// LiteLLM user id or email (lower-cased) -> the dashboard member it belongs to.
export async function mapTeamMembers(
  teamId: string,
): Promise<Map<string, DashboardMember>> {
  return mapOidMembers(await listAllTeamMemberOids(teamId));
}

// Same keys for any set of oids; the route uses it for scope holders without
// a membership record, for their role only (TMV-D1).
export async function mapOidMembers(
  oids: Iterable<string>,
): Promise<Map<string, DashboardMember>> {
  const byKey = new Map<string, DashboardMember>();
  const userIdKeys: Array<[string, DashboardMember]> = [];
  await Promise.all(
    [...new Set(oids)].map(async (oid) => {
      const [link, read] = await Promise.all([
        getIdentityLink(oid),
        getIdentityWithSignIn(oid),
      ]);
      const identity = read?.identity;
      const member: DashboardMember = {
        oid,
        ...(identity?.displayName ? { name: identity.displayName } : {}),
        signedIn: read?.signedIn ?? false,
      };
      const keys = [identity?.email, ...(link?.usageIdentities ?? [])];
      for (const key of keys) {
        if (key) byKey.set(key.toLowerCase(), member);
      }
      if (link?.litellmUserId) {
        userIdKeys.push([link.litellmUserId.toLowerCase(), member]);
      }
    }),
  );
  // A LiteLLM user id is the strongest key: set last so it wins over email and
  // usage-identity keys whatever order the lookups finished in.
  for (const [key, member] of userIdKeys) byKey.set(key, member);
  return byKey;
}
