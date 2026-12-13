// System Architecture - Captured data (Round 5, 2026-12-01), T-CL1, T-CL27;
// Rules 50.6 (no secrets out) and 50.9 (account ids are placeholders).
// Pure: no I/O, no AWS SDK.

const REMOVED = "[removed]";
const PLACEHOLDER_IDS = ["123456789012", "111122223333", "000000000000"];

const ACCESS_KEY = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g;
const LONG_TOKEN = /[A-Za-z0-9/+=]{100,}/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const SECRET_KEY =
  /(?<![A-Za-z0-9/+=_.-])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=_.-])/g;
const ACCOUNT_ID = /(?<!\d)\d{12}(?!\d)/g;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)/g;
const IPV6 = /(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
const DOC_IPV4 = /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
const SESSION_ARN = /(:assumed-role\/[^/\s"]+\/)([^/\s"]+)/g;
const PRINCIPAL_ID = /\b(AROA[A-Z0-9]{17}):([^\s"]+)/g;
// A comma ends a name only before whitespace, `}` or the end (CL2 first step).
const IAM_USER_ARN = /(:user\/(?:[^/\s"]+\/)*)((?:[^/\s",}]|,(?![\s}]|$))+)/g;
// Captured data, amended 2026-12-13 (CL4 hand-over): IAM unique ids and
// IAM Identity Center permission-set role names tie a capture to the real
// organisation, so they become stable placeholders.
const IAM_UNIQUE_ID =
  /(?<![A-Z0-9])(AROA|AIDA|AGPA|AIPA|ANPA|ANVA|ASCA|APKA)([A-Z0-9]{16,17})(?![A-Z0-9])/g;
const PLACEHOLDER_UNIQUE_ID = /^EXAMPLE\d{10}$/;
const SSO_ROLE = /AWSReservedSSO_([\w+=.@-]+)_([0-9a-f]{16})(?![0-9a-f])/g;
const PLACEHOLDER_PERMISSION_SET = /^permission-set-\d+$/;
const PLACEHOLDER_SESSION = /^session-\d+$/;
const PLACEHOLDER_USER = /^user-\d+$/;
const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const WHOLE_EMAIL =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PLACEHOLDER_EMAIL = /^user\d+@example\.com$/;
const MAPPED_IPV6 = /(?<![\w:.])::ffff:(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)/gi;
const INVOCATION_LOG = "ModelInvocationLog";
// Captured data, amended 2026-12-01 (round 3; round 4): user names in
// CloudTrail Lake `{k=v, …}` text, matched case-insensitively.
const KV_USER =
  /(\b(?:username|sourceidentity)=)((?:[^,{}\s]|,(?![\s}]|$))+)/gi;
const KV_ON_BEHALF = /(\bonbehalfof=\{[^}]*?\buserid=)([^,{}\s]+)/gi;
const MODEL_ID_SHAPE = /^[A-Za-z0-9.:_/-]{1,200}$/;
const LAKE_ROWS = "queryresultrows";
const LAKE_EVENT_JSON = "eventjson";

// Captured data, amended again 2026-12-01: bodies are kept by an allowlist.
// Keys are compared lower-cased.
const BODY_PARENTS = new Set([
  "requestparameters",
  "responseelements",
  "additionaleventdata",
]);
const BODY_LEAVES = new Set([
  "modelid",
  "guardrailidentifier",
  "guardrailversion",
  "maxtokens",
  "temperature",
  "topp",
  "inputtokens",
  "outputtokens",
  "totaltokens",
  "inputtokencount",
  "outputtokencount",
  "inputcontenttype",
  "outputcontenttype",
  "stopreason",
  "latency",
]);
const NUMERIC_LEAVES = new Set([
  "maxtokens",
  "temperature",
  "topp",
  "inputtokens",
  "outputtokens",
  "totaltokens",
  "inputtokencount",
  "outputtokencount",
]);
// AWS performanceConfig.latency enum, case-sensitive.
const LATENCY_VALUES = new Set(["standard", "optimized"]);
const BODY_CONTAINERS = new Set([
  "inferenceconfig",
  "usage",
  "performanceconfig",
]);
const DROPPED_BODY_KEYS = new Set(["inputbodys3path", "outputbodys3path"]);
// Top-level invocation-log metadata walked as ordinary data; any other
// top-level field is treated as a body (fail closed; agent decision).
const INVOCATION_METADATA = new Set([
  "schematype",
  "schemaversion",
  "timestamp",
  "accountid",
  "region",
  "requestid",
  "operation",
  "modelid",
  "identity",
  "inferenceregion",
  "errorcode",
]);
const MAX_JSON_UNWRAP = 3;

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function looksLikeSecretKey(candidate: string): boolean {
  return (
    /[a-z]/.test(candidate) && /[A-Z]/.test(candidate) && /\d/.test(candidate)
  );
}

// Parses a JSON object, array or string literal; undefined for anything else.
function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  const wrapped =
    trimmed.length > 1 &&
    ((first === "{" && last === "}") ||
      (first === "[" && last === "]") ||
      (first === '"' && last === '"'));
  if (!wrapped) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Not JSON after all: the caller treats the value as plain text.
    return undefined;
  }
}

export function createSanitiser(): { sanitise(value: unknown): unknown } {
  const accounts = new Map<string, string>();
  const emails = new Map<string, string>();

  const placeholderFor = (id: string): string => {
    if (PLACEHOLDER_IDS.includes(id)) return id;
    const known = accounts.get(id);
    if (known) return known;
    const placeholder =
      PLACEHOLDER_IDS[Math.min(accounts.size, 2)] ?? "000000000000";
    accounts.set(id, placeholder);
    return placeholder;
  };

  const emailFor = (email: string): string => {
    if (PLACEHOLDER_EMAIL.test(email)) return email;
    const key = email.toLowerCase();
    const known = emails.get(key);
    if (known) return known;
    const placeholder = `user${emails.size + 1}@example.com`;
    emails.set(key, placeholder);
    return placeholder;
  };

  const uniqueIds = new Map<string, string>();
  const permissionSets = new Map<string, string>();

  const uniqueIdFor = (prefix: string, rest: string): string => {
    if (PLACEHOLDER_UNIQUE_ID.test(rest)) return prefix + rest;
    const key = prefix + rest;
    const known = uniqueIds.get(key);
    if (known) return known;
    const placeholder = `${prefix}EXAMPLE${String(uniqueIds.size + 1).padStart(10, "0")}`;
    uniqueIds.set(key, placeholder);
    return placeholder;
  };

  const ssoRoleFor = (set: string, suffix: string): string => {
    if (PLACEHOLDER_PERMISSION_SET.test(set) && /^0{16}$/.test(suffix)) {
      return `AWSReservedSSO_${set}_${suffix}`;
    }
    const key = `${set}_${suffix}`;
    let name = permissionSets.get(key);
    if (!name) {
      name = `permission-set-${permissionSets.size + 1}`;
      permissionSets.set(key, name);
    }
    return `AWSReservedSSO_${name}_0000000000000000`;
  };

  const sessions = new Map<string, string>();
  const users = new Map<string, string>();

  const sessionFor = (name: string): string => {
    if (PLACEHOLDER_SESSION.test(name)) return name;
    const known = sessions.get(name);
    if (known) return known;
    const placeholder = `session-${sessions.size + 1}`;
    sessions.set(name, placeholder);
    return placeholder;
  };

  const userFor = (name: string): string => {
    if (PLACEHOLDER_USER.test(name)) return name;
    const known = users.get(name);
    if (known) return known;
    const placeholder = `user-${users.size + 1}`;
    users.set(name, placeholder);
    return placeholder;
  };

  // A `username` value that is an email keeps the email placeholder (T-CL1).
  const userNameFor = (name: string): string =>
    WHOLE_EMAIL.test(name) ? emailFor(name) : userFor(name);

  const ipv6For = (candidate: string): string => {
    const groups = candidate.split(":");
    const compressed = candidate.includes("::");
    const valid =
      /[0-9A-Fa-f]/.test(candidate) && (compressed || groups.length === 8);
    if (!valid || candidate.toLowerCase().startsWith("2001:db8:")) {
      return candidate;
    }
    return "2001:db8::1";
  };

  const text = (input: string): string =>
    input
      .replace(
        KV_USER,
        (_m, head: string, name: string) =>
          head +
          (head.toLowerCase().startsWith("username")
            ? userNameFor(name)
            : userFor(name)),
      )
      .replace(
        KV_ON_BEHALF,
        (_m, head: string, name: string) => head + userFor(name),
      )
      .replace(ACCESS_KEY, REMOVED)
      .replace(LONG_TOKEN, REMOVED)
      .replace(BEARER, REMOVED)
      .replace(SECRET_KEY, (m) => (looksLikeSecretKey(m) ? REMOVED : m))
      .replace(SSO_ROLE, (_m, set: string, suffix: string) =>
        ssoRoleFor(set, suffix),
      )
      .replace(IAM_UNIQUE_ID, (_m, prefix: string, rest: string) =>
        uniqueIdFor(prefix, rest),
      )
      .replace(
        SESSION_ARN,
        (_m, head: string, name: string) => head + sessionFor(name),
      )
      .replace(
        PRINCIPAL_ID,
        (_m, head: string, name: string) => `${head}:${sessionFor(name)}`,
      )
      .replace(
        IAM_USER_ARN,
        (_m, head: string, name: string) => head + userFor(name),
      )
      .replace(MAPPED_IPV6, "2001:db8::1")
      .replace(IPV4, (m) => (DOC_IPV4.test(m) ? m : "192.0.2.1"))
      .replace(IPV6, ipv6For)
      .replace(ACCOUNT_ID, placeholderFor)
      .replace(EMAIL, emailFor);

  const numberValue = (value: number): number =>
    Number.isSafeInteger(value) && /^\d{12}$/.test(String(value))
      ? Number(placeholderFor(String(value)))
      : value;

  // Unwraps JSON held in strings, at most MAX_JSON_UNWRAP parses; `onValue`
  // handles the decoded object or array, `onText` a string that is not JSON.
  const unwrap = (
    raw: string,
    parses: number,
    onValue: (parsed: unknown) => unknown,
    onText: (plain: string) => string,
  ): string => {
    const parsed = tryParseJson(raw);
    if (parsed === undefined) return onText(raw);
    if (parses + 1 > MAX_JSON_UNWRAP) return REMOVED;
    if (typeof parsed === "string") {
      const inner = unwrap(parsed, parses + 1, onValue, onText);
      return inner === REMOVED ? REMOVED : JSON.stringify(inner);
    }
    return JSON.stringify(onValue(parsed));
  };

  // Body mode (Captured data, amended again 2026-12-01): fail closed, only
  // the allowlisted metadata keys survive.
  const bodyLeaf = (lower: string, value: unknown): unknown => {
    if (NUMERIC_LEAVES.has(lower)) {
      return typeof value === "number" ? numberValue(value) : REMOVED;
    }
    if (lower === "latency") {
      return typeof value === "string" && LATENCY_VALUES.has(value)
        ? value
        : REMOVED;
    }
    if (lower === "modelid" && typeof value === "string") {
      return MODEL_ID_SHAPE.test(value) ? text(value) : REMOVED;
    }
    if (typeof value === "string") {
      return tryParseJson(value) === undefined ? text(value) : REMOVED;
    }
    if (typeof value === "number") return numberValue(value);
    if (typeof value === "boolean" || value === null) return value;
    return REMOVED;
  };

  const bodyValue = (value: unknown): unknown => {
    if (typeof value === "string") {
      return unwrap(value, 0, bodyValue, () => REMOVED);
    }
    if (Array.isArray(value)) return value.map(bodyValue);
    if (isPlain(value)) {
      const out: Plain = {};
      for (const [key, inner] of Object.entries(value)) {
        const lower = key.toLowerCase();
        if (DROPPED_BODY_KEYS.has(lower)) continue;
        const outKey = text(key);
        if (BODY_CONTAINERS.has(lower)) out[outKey] = bodyValue(inner);
        else if (BODY_LEAVES.has(lower)) out[outKey] = bodyLeaf(lower, inner);
        else out[outKey] = REMOVED;
      }
      return out;
    }
    return value === null ? null : REMOVED;
  };

  const invocationLog = (record: Plain): Plain => {
    const out: Plain = {};
    for (const [key, inner] of Object.entries(record)) {
      const lower = key.toLowerCase();
      out[text(key)] = INVOCATION_METADATA.has(lower)
        ? walk(inner, key)
        : bodyValue(inner);
    }
    return out;
  };

  // Fail closed: only a parseable ModelInvocationLog keeps its metadata.
  const messageFor = (raw: string): string => {
    const parsed = tryParseJson(raw);
    if (isPlain(parsed) && parsed["schemaType"] === INVOCATION_LOG) {
      return JSON.stringify(invocationLog(parsed));
    }
    return REMOVED;
  };

  // A Lake row that is a string, or an `eventJson` column, is a body:
  // `[removed]` unless it parses as JSON, which is then walked as an event.
  const lakeBody = (raw: string): string =>
    tryParseJson(raw) === undefined
      ? REMOVED
      : unwrap(
          raw,
          0,
          (parsed) => walk(parsed, ""),
          () => REMOVED,
        );

  const walk = (value: unknown, parentKey: string): unknown => {
    const inLakeRows = parentKey.toLowerCase() === LAKE_ROWS;
    if (typeof value === "string") {
      return unwrap(value, 0, (parsed) => walk(parsed, parentKey), text);
    }
    if (typeof value === "number") return numberValue(value);
    if (Array.isArray(value)) {
      return value.map((item) =>
        inLakeRows && typeof item === "string"
          ? lakeBody(item)
          : walk(item, parentKey),
      );
    }
    if (isPlain(value)) {
      if (value["schemaType"] === INVOCATION_LOG) return invocationLog(value);
      const out: Plain = {};
      for (const [key, inner] of Object.entries(value)) {
        const lower = key.toLowerCase();
        const outKey = text(key);
        const sessionUser =
          lower === "sourceidentity" ||
          (lower === "userid" && parentKey.toLowerCase() === "onbehalfof");
        if (lower === "message" && typeof inner === "string") {
          out[outKey] = messageFor(inner);
        } else if (BODY_PARENTS.has(lower)) {
          out[outKey] = bodyValue(inner);
        } else if (
          inLakeRows &&
          lower === LAKE_EVENT_JSON &&
          typeof inner === "string"
        ) {
          out[outKey] = lakeBody(inner);
        } else if (
          (lower === "username" || sessionUser) &&
          typeof inner === "string"
        ) {
          out[outKey] =
            lower === "username" ? userNameFor(inner) : userFor(inner);
        } else {
          out[outKey] = walk(inner, key);
        }
      }
      return out;
    }
    return value;
  };

  return { sanitise: (value) => walk(value, "") };
}
