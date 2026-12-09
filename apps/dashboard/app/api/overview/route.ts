import { DateRangeQuerySchema } from "@llm-usage-lens/shared";

import { jsonData, parseSearchParams, withRoute } from "@/lib/api/respond";
import { loadOverview } from "@/lib/api/overview-loader";

export const revalidate = 3600;

export const GET = withRoute(async (request, _ctx, session) => {
  const { dateFrom, dateTo, accountId } = parseSearchParams(
    request,
    DateRangeQuerySchema,
  );
  return jsonData(
    await loadOverview({ session, range: { dateFrom, dateTo }, accountId }),
  );
});
