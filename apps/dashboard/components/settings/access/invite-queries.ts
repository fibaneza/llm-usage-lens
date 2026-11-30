import {
  PendingItemSchema,
  StaleAccessRowSchema,
} from "@llm-usage-lens/shared";
import type { PendingItem, StaleAccessRow } from "@llm-usage-lens/shared";
import { useQuery } from "@tanstack/react-query";
import type { z } from "zod";

import { pageOf } from "@/components/settings/access/access-schemas";
import { fetchApi } from "@/lib/query/fetch-api";

// Source: docs/specs/2026-11-10-access-control.md - "Invites in the member list
// (unit TM2)": the member and admin lists also list the pending invites, read
// from GET /api/access/pending and the stale mark from GET /api/access/stale.
// Both reads are an addition to the list: a failure leaves the list without
// them instead of replacing it (the keys sit under ["access"] so every write
// re-reads them, D-R4-5).
const MAX_PAGES = 50;

async function fetchAll<S extends z.ZodType>(
  path: string,
  teamId: string | undefined,
  item: S,
): Promise<z.output<S>[]> {
  const items: z.output<S>[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n += 1) {
    const query = new URLSearchParams();
    if (teamId !== undefined) query.set("teamId", teamId);
    if (cursor) query.set("cursor", cursor);
    const text = query.toString();
    const page = await fetchApi(text ? `${path}?${text}` : path, pageOf(item));
    items.push(...(page.items as z.output<S>[]));
    cursor = page.cursor;
    if (cursor === undefined) return items;
  }
  throw new Error(`Too many pages from ${path}`);
}

// `teamId` keeps the team's member invitations only (the server filters);
// without it the read also carries admin-scope invites.
export function usePendingInvites(teamId?: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["access", "pending", teamId ?? null],
    queryFn: (): Promise<PendingItem[]> =>
      fetchAll("/api/access/pending", teamId, PendingItemSchema),
    retry: false,
  });
}

export function useStaleInvites(teamId?: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["access", "stale", teamId ?? null],
    queryFn: (): Promise<StaleAccessRow[]> =>
      fetchAll("/api/access/stale", teamId, StaleAccessRowSchema),
    retry: false,
  });
}

// An invite is stale when the stale read lists its pending key (Leaver: not
// bound after 30 days).
export function staleKeys(
  rows: readonly StaleAccessRow[] | undefined,
  match: (row: StaleAccessRow) => boolean,
): ReadonlySet<string> {
  return new Set(
    (rows ?? [])
      .filter((r) => r.reason === "pending" && match(r))
      .map((r) => r.subject.toLowerCase()),
  );
}

export const utcDay = (iso: string) => iso.slice(0, 10);
