// Source: docs/specs/2026-11-10-litellm.md — "Data model additions".
export const LITELLM_CONFIG_PK = "LITELLM#CONFIG";
export const LITELLM_CONNECTION_SK = "CONNECTION";
export const LITELLM_TOGGLES_SK = "TOGGLES";
export const LITELLM_TEAMLINK_META_SK = "META";
export const LITELLM_CLAIM_OWNER_SK = "OWNER";
export const LITELLM_TEAMLINKS_GSI1PK = "LITELLM#TEAMLINKS";
export const teamLinkPk = (teamId: string): string =>
  `LITELLM#TEAMLINK#${teamId}`;
export const teamLinkGsi1sk = (teamId: string): string => `TEAM#${teamId}`;
export const teamLinkClaimPk = (litellmTeamId: string): string =>
  `LITELLM#LTEAM#${litellmTeamId}`;
export const LITELLM_GATEWAY_SK = "GATEWAY";
export const LITELLM_USERSYNC_PK = "LITELLM#USERSYNC";
export const LITELLM_USERSYNC_LOCK_SK = "LOCK";
// Key requests (L7; spec - Data model additions): LITELLM#KEYREQ#{requestId}
// / META, GSI1 LITELLM#KEYREQS#TEAM#{teamId} / {status}#{createdAt}.
export const LITELLM_KEYREQ_META_SK = "META";
export const keyReqPk = (requestId: string): string =>
  `LITELLM#KEYREQ#${requestId}`;
export const keyReqsGsi1pk = (teamId: string): string =>
  `LITELLM#KEYREQS#TEAM#${teamId}`;
export const keyReqGsi1sk = (status: string, createdAt: string): string =>
  `${status}#${createdAt}`;
// The per-person open-request counter (at most 3 open across teams), written
// in the request's transaction.
export const LITELLM_KEYREQ_OPEN_SK = "OPEN";
export const keyReqOpenPk = (oid: string): string =>
  `LITELLM#KEYREQOPEN#${oid}`;
