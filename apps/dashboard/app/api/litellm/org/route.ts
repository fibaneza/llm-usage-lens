import {
  DateRangeQuerySchema,
  LiteLLMOrgResponseSchema,
  runBounded,
} from "@llm-usage-lens/shared";

import {
  jsonData,
  jsonError,
  parseSearchParams,
  withRoute,
} from "@/lib/api/respond";
import { buildTeamDirectory } from "@/lib/api/team-directory";
import { getAllAccountsCached } from "@/lib/api/cached-reads";
import { listAppTeams } from "@/lib/data/access/app-teams";
import { listAllTeamMemberOids } from "@/lib/data/access/team-member-lookup";
import { listTeamLinks } from "@/lib/data/litellm/team-links";
import {
  MAX_MEMBERS,
  MemberSumOverBudget,
  computeMemberSum,
  worstCaseCalls,
} from "@/lib/litellm/member-sum";
import { isLiteLLMConfigured } from "@/lib/litellm/client";
import {
  getTeam,
  getTeamDailySpend,
  listProxyTeams,
} from "@/lib/litellm/operations";
import {
  enabledOperations,
  liteLLMResponse,
  reduceDaily,
  reduceDailyByModel,
  requireEnabled,
  teamAccess,
} from "@/lib/litellm/read-views";
import { openModeRefusal } from "@/lib/litellm/route-guard";
import { runBoundedSettled } from "@/lib/litellm/run-settled";

// Source: docs/specs/2026-11-17-app-teams.md — "Organisation view" (two
// tables; the total comes from the LiteLLM teams, AT5; 200 member reads per
// request, smallest unlinked team first, AT6; any failed read fails the
// request, AT7), "Allowlist changes" (listProxyTeams for org-admin and
// Auditor); docs/specs/2026-11-10-litellm.md — "API routes"
// (/api/litellm/org GET: org-admin, Admin, Auditor), "Reads" (timezone=0,
// LD20), LD19, Rule 10.3 (403 before input parsing).

export const dynamic = "force-dynamic";

const READ_CONCURRENCY = 5;
const MEMBER_READ_BUDGET = 200;
const MODEL_LIMIT = 30;
const MODEL_NAME_MAX = 200;
const UNATTRIBUTED_EPSILON = 1e-6;

type MetricCell = { spend: number; requests: number; tokens: number };

export const GET = withRoute(async (request, _ctx, session) => {
  const refused = openModeRefusal();
  if (refused) return refused;
  const access = await teamAccess(session);
  if (!access.orgWide) {
    return jsonError(403, "FORBIDDEN", "Insufficient permission");
  }
  const { dateFrom, dateTo } = parseSearchParams(request, DateRangeQuerySchema);
  const range = { startDate: dateFrom, endDate: dateTo };
  return liteLLMResponse(async () => {
    const [enabled, accounts, links] = await Promise.all([
      enabledOperations(),
      Promise.all([getAllAccountsCached(), listAppTeams()]).then(([a, t]) =>
        buildTeamDirectory(a, t),
      ),
      listTeamLinks(),
    ]);
    const linkOf = new Map(links.map((l) => [l.teamId, l.litellmTeamId]));
    const appTeams = new Map<string, string>();
    for (const a of accounts) {
      if (!appTeams.has(a.teamId)) appTeams.set(a.teamId, a.teamName);
    }
    const unlinked = [...appTeams.keys()].filter((id) => !linkOf.has(id));
    requireEnabled(enabled, [
      "listProxyTeams",
      "getTeam",
      "getTeamDailySpend",
      ...(unlinked.length > 0 ? (["getUserDailySpend"] as const) : []),
    ]);
    // LD37 (after LD19): not configured is an empty LiteLLM view, not a failure; the app
    // teams stay listed with no spend and LiteLLM is never called.
    if (!(await isLiteLLMConfigured())) {
      return jsonData(
        LiteLLMOrgResponseSchema.parse({
          configured: false,
          totals: {
            spend: 0,
            requests: 0,
            tokens: 0,
            failedRequests: 0,
            successfulRequests: 0,
          },
          daily: [],
          dailyByTeam: [],
          dailyByModel: [],
          dailyUnattributed: [],
          litellmTeams: [],
          appTeams: [...appTeams]
            .sort(([, a], [, b]) => a.localeCompare(b))
            .map(([teamId, teamName]) => ({
              teamId,
              teamName,
              spendSource: linkOf.has(teamId)
                ? ("litellm-team" as const)
                : ("member-sum" as const),
              spend: null,
            })),
          enabledOperations: enabled,
        }),
      );
    }

    // LD34/LD36: the 200-call budget counts every LiteLLM call of the request.
    // The list, a getTeam and a one-team range read per proxy team come first.
    const proxyTeams = await listProxyTeams();
    const proxyIds = proxyTeams.map((t) => t.team_id);
    const infos = new Map<string, Awaited<ReturnType<typeof getTeam>>>();
    const rangeOf = new Map<string, ReturnType<typeof reduceDaily>>();
    const modelsOf = new Map<string, ReturnType<typeof reduceDailyByModel>>();
    const reads: Array<() => Promise<void>> = proxyIds.flatMap(
      (litellmTeamId) => [
        async () => {
          infos.set(litellmTeamId, await getTeam({ litellmTeamId }));
        },
        async () => {
          const daily = await getTeamDailySpend({ litellmTeamId, ...range });
          rangeOf.set(litellmTeamId, reduceDaily(daily.results));
          modelsOf.set(litellmTeamId, reduceDailyByModel(daily.results));
        },
      ],
    );
    await runBoundedSettled(reads, READ_CONCURRENCY, (read) => read());
    const byDate = new Map<
      string,
      { spend: number; requests: number; tokens: number }
    >();
    const rangeSpend = new Map<string, number>();
    let failedRequests = 0;
    let successfulRequests = 0;
    for (const [litellmTeamId, days] of rangeOf) {
      let spend = 0;
      for (const d of days) {
        spend += d.spend;
        failedRequests += d.failedRequests;
        successfulRequests += d.successfulRequests;
        const day = byDate.get(d.date) ?? { spend: 0, requests: 0, tokens: 0 };
        day.spend += d.spend;
        day.requests += d.apiRequests;
        day.tokens += d.totalTokens;
        byDate.set(d.date, day);
      }
      rangeSpend.set(litellmTeamId, spend);
    }
    const rows = [...byDate]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, day]) => ({ date, ...day }));
    // OC3: sum per name and date over all teams; names ordered by range spend.
    const byModel = new Map<
      string,
      Map<string, { spend: number; requests: number; tokens: number }>
    >();
    for (const days of modelsOf.values()) {
      for (const d of days) {
        for (const m of d.models) {
          const perDate = byModel.get(m.name) ?? new Map();
          const cell = perDate.get(d.date) ?? {
            spend: 0,
            requests: 0,
            tokens: 0,
          };
          cell.spend += m.spend;
          cell.requests += m.requests;
          cell.tokens += m.tokens;
          perDate.set(d.date, cell);
          byModel.set(m.name, perDate);
        }
      }
    }
    const rowsOf = (perDate: Map<string, MetricCell>) =>
      [...perDate]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, c]) => ({ date, ...c }));
    const rankedModels = [...byModel]
      .map(([name, perDate]) => ({
        name,
        total: [...perDate.values()].reduce((sum, c) => sum + c.spend, 0),
        perDate,
      }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const dailyByModel = rankedModels.slice(0, MODEL_LIMIT).map((m) => ({
      name: m.name.slice(0, MODEL_NAME_MAX),
      daily: rowsOf(m.perDate),
    }));
    const restModels = rankedModels.slice(MODEL_LIMIT);
    const otherByDate = new Map<string, MetricCell>();
    for (const m of restModels) {
      for (const [date, c] of m.perDate) {
        const cell = otherByDate.get(date) ?? {
          spend: 0,
          requests: 0,
          tokens: 0,
        };
        cell.spend += c.spend;
        cell.requests += c.requests;
        cell.tokens += c.tokens;
        otherByDate.set(date, cell);
      }
    }
    const otherModels =
      restModels.length > 0
        ? { count: restModels.length, daily: rowsOf(otherByDate) }
        : undefined;
    const modelTotalOf = new Map<string, MetricCell>();
    for (const m of rankedModels) {
      for (const [date, c] of m.perDate) {
        const cell = modelTotalOf.get(date) ?? {
          spend: 0,
          requests: 0,
          tokens: 0,
        };
        cell.spend += c.spend;
        cell.requests += c.requests;
        cell.tokens += c.tokens;
        modelTotalOf.set(date, cell);
      }
    }
    const dailyUnattributed = rows
      .map((r) => {
        const m = modelTotalOf.get(r.date);
        return {
          date: r.date,
          spend: Math.max(0, r.spend - (m?.spend ?? 0)),
          requests: Math.max(0, r.requests - (m?.requests ?? 0)),
          tokens: Math.max(0, r.tokens - (m?.tokens ?? 0)),
        };
      })
      .filter(
        (r) =>
          r.spend > UNATTRIBUTED_EPSILON ||
          r.requests > UNATTRIBUTED_EPSILON ||
          r.tokens > UNATTRIBUTED_EPSILON,
      );
    const dailyByTeam = proxyTeams.map((t) => ({
      litellmTeamId: t.team_id,
      alias: t.team_alias ?? null,
      daily: (rangeOf.get(t.team_id) ?? [])
        .map((d) => ({
          date: d.date,
          spend: d.spend,
          requests: d.apiRequests,
          tokens: d.totalTokens,
        }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    }));

    const appOfLiteLLM = new Map(
      links.map((l) => [
        l.litellmTeamId,
        { teamId: l.teamId, teamName: appTeams.get(l.teamId) ?? l.teamId },
      ]),
    );
    const litellmTeams = proxyTeams.map((t) => {
      const info = infos.get(t.team_id);
      const days = rangeOf.get(t.team_id) ?? [];
      return {
        litellmTeamId: t.team_id,
        alias: t.team_alias ?? null,
        spend: rangeSpend.get(t.team_id) ?? 0,
        maxBudget: info?.team_info.max_budget ?? null,
        memberCount: info?.team_memberships.length ?? 0,
        linkedAppTeam: appOfLiteLLM.get(t.team_id) ?? null,
        requests: days.reduce((sum, d) => sum + d.apiRequests, 0),
        tokens: days.reduce((sum, d) => sum + d.totalTokens, 0),
      };
    });
    const spendOfLiteLLM = new Map(
      litellmTeams.map((t) => [t.litellmTeamId, t.spend]),
    );

    // Unlinked teams, smallest first. Membership is read once per team and the
    // same list sizes the team and feeds the sum (LD34). A team's worst case is
    // reserved before it is summed; the fixed reads above are never skipped, so
    // past the budget every unlinked team is an open-team row.
    const budget = {
      remaining: Math.max(0, MEMBER_READ_BUDGET - (1 + reads.length)),
    };
    const sized: { teamId: string; oids: string[] }[] = [];
    await runBounded(unlinked, READ_CONCURRENCY, async (teamId) => {
      sized.push({ teamId, oids: await listAllTeamMemberOids(teamId) });
    });
    sized.sort(
      (a, b) =>
        a.oids.length - b.oids.length ||
        (appTeams.get(a.teamId) ?? "").localeCompare(
          appTeams.get(b.teamId) ?? "",
        ),
    );
    const sums = new Map<
      string,
      Awaited<ReturnType<typeof computeMemberSum>> | null
    >();
    for (const { teamId, oids } of sized) {
      if (oids.length > MAX_MEMBERS) {
        sums.set(teamId, null);
        continue;
      }
      const worstCase = await worstCaseCalls(oids);
      if (worstCase > budget.remaining) {
        sums.set(teamId, null);
        continue;
      }
      try {
        sums.set(
          teamId,
          await computeMemberSum({
            teamId,
            memberOids: oids,
            ...range,
            perUserCostHidden: access.perUserCostHidden,
            budget,
          }),
        );
      } catch (error) {
        // Pages counted in flight; no partial sum (LD34).
        if (!(error instanceof MemberSumOverBudget)) throw error;
        sums.set(teamId, null);
      }
    }

    const appRows = [...appTeams]
      .sort(([, a], [, b]) => a.localeCompare(b))
      .map(([teamId, teamName]) => {
        const litellmTeamId = linkOf.get(teamId);
        if (litellmTeamId !== undefined) {
          return {
            teamId,
            teamName,
            spendSource: "litellm-team" as const,
            spend: spendOfLiteLLM.get(litellmTeamId) ?? null,
          };
        }
        const sum = sums.get(teamId);
        return sum
          ? {
              teamId,
              teamName,
              spendSource: "member-sum" as const,
              spend: sum.total,
              coverage: sum.coverage,
            }
          : {
              teamId,
              teamName,
              spendSource: "member-sum" as const,
              spend: null,
              reason: "open-team" as const,
            };
      });

    return jsonData(
      LiteLLMOrgResponseSchema.parse({
        configured: true,
        totals: {
          spend: rows.reduce((sum, r) => sum + r.spend, 0),
          requests: rows.reduce((sum, r) => sum + r.requests, 0),
          tokens: rows.reduce((sum, r) => sum + r.tokens, 0),
          failedRequests,
          successfulRequests,
        },
        daily: rows,
        dailyByTeam,
        dailyByModel,
        ...(otherModels ? { otherModels } : {}),
        dailyUnattributed,
        litellmTeams,
        appTeams: appRows,
        enabledOperations: enabled,
      }),
    );
  });
});
