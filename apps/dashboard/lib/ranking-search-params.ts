import { MODEL_KEYS, RANKING_TABS } from "@llm-usage-lens/shared";
import { parseAsStringLiteral } from "nuqs";

// nuqs parsers for the ranking page's URL state (Rule 40.5). The URL is
// untrusted: an unknown `tab` falls back to Departments and an unknown `model`
// to null, which the page treats as "all models" (parameter omitted). The tab
// stays in the URL even when it is the default, so every tab click is visible
// in the shareable link. A tab change pushes a history entry so Back steps
// through the tabs; the model filter keeps the default replace (Design System —
// Ranking Page, RTH1).
export const RANKING_DEFAULT_TAB = "departments";
// The Ranking page and the sidebar prefetch ask for the same limit (T-PF2-5).
export const RANKING_LIMIT = "100";

export const rankingSearchParams = {
  tab: parseAsStringLiteral(RANKING_TABS)
    .withDefault(RANKING_DEFAULT_TAB)
    .withOptions({ clearOnDefault: false, history: "push" }),
  model: parseAsStringLiteral(MODEL_KEYS),
};
