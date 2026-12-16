import { describe, expect, it } from "vitest";

import { createSanitiser } from "./sanitise";

// System Architecture - Captured data (Round 5, 2026-12-01), T-CL1; Rules
// 50.6 (no secrets out), 50.9 (account ids are placeholders). Input ids are
// built at runtime so no real-looking 12-digit literal is committed.
const id = (digit: string) => digit.repeat(12);
const A = id("4");
const B = id("5");
const C = id("6");
const D = id("7");
const P1 = "123456789012";
const P2 = "111122223333";
const P3 = "000000000000";

const roleArn = (account: string) => `arn:aws:iam::${account}:role/x`;
const ssoArn = (account: string, session: string) =>
  `arn:aws:sts::${account}:assumed-role/AWSReservedSSO_Dev_abc/${session}`;

function fresh() {
  return createSanitiser();
}

describe("createSanitiser - account ids (System Architecture - Captured data, T-CL1)", () => {
  it("maps ids to 123456789012, 111122223333, then 000000000000 in order of first appearance", () => {
    const { sanitise } = fresh();
    expect(sanitise([A, B, C, D])).toEqual([P1, P2, P3, P3]);
  });

  it("keeps the same id on the same placeholder across calls, inside ARNs, keys and values", () => {
    const { sanitise } = fresh();
    expect(sanitise(roleArn(A))).toBe("arn:aws:iam::123456789012:role/x");
    expect(sanitise(roleArn(B))).toBe("arn:aws:iam::111122223333:role/x");
    expect(sanitise(roleArn(A))).toBe("arn:aws:iam::123456789012:role/x");
    expect(sanitise({ [B]: { owner: A, arn: ssoArn(B, "jane-sso") } })).toEqual(
      {
        [P2]: {
          owner: P1,
          arn: "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_Dev_abc/session-1",
        },
      },
    );
  });

  it("rewrites ids in nested objects and arrays and bedrock inference-profile ARNs", () => {
    const { sanitise } = fresh();
    const profile = `arn:aws:bedrock:us-east-1:${A}:inference-profile/us.anthropic.claude-sonnet-4`;
    expect(sanitise({ a: [{ b: [{ profile }] }] })).toEqual({
      a: [
        {
          b: [
            {
              profile:
                "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4",
            },
          ],
        },
      ],
    });
  });

  it("rewrites ids inside a JSON string such as CloudTrailEvent", () => {
    const { sanitise } = fresh();
    const event = {
      EventId: "e1",
      CloudTrailEvent: JSON.stringify({
        recipientAccountId: A,
        userIdentity: { accountId: B, arn: ssoArn(B, "jane-sso") },
      }),
    };
    const out = sanitise(event) as { EventId: string; CloudTrailEvent: string };
    expect(typeof out.CloudTrailEvent).toBe("string");
    expect(JSON.parse(out.CloudTrailEvent)).toEqual({
      recipientAccountId: P1,
      userIdentity: {
        accountId: P2,
        arn: "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_Dev_abc/session-1",
      },
    });
    expect(out.EventId).toBe("e1");
  });

  it("leaves the documented placeholders unchanged", () => {
    const { sanitise } = fresh();
    const input = { a: P1, b: P2, c: P3, d: roleArn(P1) };
    expect(sanitise(input)).toEqual(input);
  });

  it("starts the mapping again for a new sanitiser (state is per capture)", () => {
    expect(fresh().sanitise(B)).toBe(P1);
    expect(fresh().sanitise(B)).toBe(P1);
  });

  it("does not treat a 12-digit run inside a longer digit run as an id, and leaves numbers alone", () => {
    const { sanitise } = fresh();
    const input = {
      epochMillis: 1700000000000,
      tokens: 123456,
      amount: 12.5,
      asText: "9".repeat(14),
      thirteen: "1700000000000",
      inText: `count=${"8".repeat(13)}x`,
    };
    expect(sanitise(input)).toEqual(input);
  });

  it("does not mutate its input", () => {
    const { sanitise } = fresh();
    const input = { arn: roleArn(A), list: [A, "jane@acme.example.org"] };
    const snapshot = JSON.parse(JSON.stringify(input));
    sanitise(input);
    expect(input).toEqual(snapshot);
  });
});

describe("createSanitiser - emails (T-CL1)", () => {
  it("maps emails to user<n>@example.com in order of first appearance, same email same n", () => {
    const { sanitise } = fresh();
    expect(
      sanitise([
        "jane@acme.example.org",
        "joe@acme.example.org",
        "jane@acme.example.org",
      ]),
    ).toEqual(["user1@example.com", "user2@example.com", "user1@example.com"]);
  });

  it("replaces an email used as an SSO session name inside an ARN with session-<n> (B3)", () => {
    const { sanitise } = fresh();
    expect(sanitise(ssoArn(A, "jane@acme.example.org"))).toBe(
      "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_Dev_abc/session-1",
    );
    expect(sanitise({ Username: "jane@acme.example.org" })).toEqual({
      Username: "user1@example.com",
    });
  });
});

describe("createSanitiser - key material (Rule 50.6, T-CL1)", () => {
  const accessKey = "AKIA" + "Q".repeat(16);
  const stsKey = "ASIA" + "Z9".repeat(8);
  const secretKey = "aB3/".repeat(10); // 40 chars, secret-access-key shaped
  const sessionToken =
    ["IQoJb3", "JpZ2lu", "X2Vj"].join("") + "x1Y2/+".repeat(40);

  it("removes access-key ids and the strings around them are kept", () => {
    const { sanitise } = fresh();
    const out = JSON.stringify(
      sanitise({ a: accessKey, b: stsKey, c: `key=${accessKey};` }),
    );
    expect(out).not.toContain(accessKey);
    expect(out).not.toContain(stsKey);
    expect(out).toContain("[removed]");
  });

  it("removes secret-access-key-shaped, session-token-shaped and Bearer tokens", () => {
    const { sanitise } = fresh();
    const out = JSON.stringify(
      sanitise({
        SecretAccessKey: secretKey,
        SessionToken: sessionToken,
        header: "Bearer abcDEF123456.token-value_xyz",
      }),
    );
    expect(out).not.toContain(secretKey);
    expect(out).not.toContain(sessionToken);
    expect(out).not.toContain("abcDEF123456.token-value_xyz");
  });

  it("replaces a removed value with the string [removed]", () => {
    const { sanitise } = fresh();
    expect(sanitise(accessKey)).toBe("[removed]");
  });
});

describe("createSanitiser - model invocation logs (T-CL1, T-CL27)", () => {
  const SECRET_PROMPT = "tell-me-the-launch-codes";
  const SECRET_REPLY = "the-launch-codes-are-secret";
  const record = () => ({
    schemaType: "ModelInvocationLog",
    timestamp: "2026-11-30T01:02:03Z",
    accountId: A,
    region: "us-east-1",
    requestId: "req-1",
    operation: "Converse",
    modelId: `arn:aws:bedrock:us-east-1:${A}:inference-profile/us.anthropic.claude-sonnet-4`,
    input: {
      inputContentType: "application/json",
      inputBodyJson: {
        messages: [{ role: "user", content: [{ text: SECRET_PROMPT }] }],
      },
      inputBodyS3Path: "s3://example-bucket/body-in.json",
      prompt: SECRET_PROMPT,
      messages: [{ text: SECRET_PROMPT }],
      content: SECRET_PROMPT,
      body: SECRET_PROMPT,
      inputTokenCount: 12,
    },
    output: {
      outputContentType: "application/json",
      outputBodyJson: {
        output: { message: { content: [{ text: SECRET_REPLY }] } },
      },
      outputBodyS3Path: "s3://example-bucket/body-out.json",
      completion: SECRET_REPLY,
      content: SECRET_REPLY,
      outputTokenCount: 34,
    },
    identity: { arn: ssoArn(A, "jane@acme.example.org") },
  });

  function expectScrubbed(out: Record<string, unknown>) {
    const text = JSON.stringify(out);
    for (const secret of [
      SECRET_PROMPT,
      SECRET_REPLY,
      "s3://example-bucket/body-in.json",
      "s3://example-bucket/body-out.json",
      A,
      "jane@acme.example.org",
    ]) {
      expect(text).not.toContain(secret);
    }
    const input = out["input"] as Record<string, unknown>;
    const output = out["output"] as Record<string, unknown>;
    expect(input["inputTokenCount"]).toBe(12);
    expect(output["outputTokenCount"]).toBe(34);
    expect(input["inputContentType"]).toBe("application/json");
    expect(out["requestId"]).toBe("req-1");
    expect(out["region"]).toBe("us-east-1");
    expect(out["schemaType"]).toBe("ModelInvocationLog");
    expect(out["accountId"]).toBe(P1);
    expect(out["modelId"]).toBe(
      "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4",
    );
    expect((out["identity"] as { arn: string }).arn).toBe(
      "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_Dev_abc/session-1",
    );
  }

  it("removes prompt and response bodies, keeps token counts and metadata", () => {
    expectScrubbed(fresh().sanitise(record()) as Record<string, unknown>);
  });

  it("scrubs a record that arrives as the JSON string message of a FilterLogEvents event", () => {
    const event = {
      eventId: "ev-1",
      timestamp: 1700000000000,
      message: JSON.stringify(record()),
    };
    const out = fresh().sanitise(event) as {
      eventId: string;
      timestamp: number;
      message: string;
    };
    expect(out.timestamp).toBe(1700000000000);
    expect(out.eventId).toBe("ev-1");
    expect(typeof out.message).toBe("string");
    expectScrubbed(JSON.parse(out.message));
  });
});

// Review round 1 (CL1), System Architecture - Captured data, "Capture tool
// details" as amended 2026-12-01: the sanitiser fails closed; T-CL1, T-CL2;
// Rules 50.6, 50.9. Every input below is built at runtime.
const REMOVED = "[removed]";

// Fail closed (Captured data, amended again 2026-12-01): every leaf left of a
// non-allowlisted body value is "[removed]"; an absent key also passes.
function expectOnlyRemoved(value: unknown): void {
  if (value === undefined || value === REMOVED) return;
  if (Array.isArray(value)) {
    value.forEach(expectOnlyRemoved);
    return;
  }
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(expectOnlyRemoved);
    return;
  }
  expect(value).toBe(REMOVED);
}
const SECRET_TEXT = "tell-me-the-launch-codes-xyzzy";

describe("createSanitiser - fails closed on bodies (B1; Captured data, T-CL1; Rule 50.6)", () => {
  const log = () => ({
    schemaType: "ModelInvocationLog",
    requestId: "req-9",
    region: "us-east-1",
    input: {
      inputBodyJson: { messages: [{ content: [{ text: SECRET_TEXT }] }] },
      inputTokenCount: 7,
    },
    output: { outputBodyJson: { text: SECRET_TEXT }, outputTokenCount: 8 },
  });
  const event = (message: string) => ({
    eventId: "ev-2",
    timestamp: 1700000000000,
    message,
  });

  it("replaces a message that is truncated JSON with [removed]", () => {
    const whole = JSON.stringify(log());
    const truncated = whole.slice(0, whole.length - 25);
    expect(truncated).toContain(SECRET_TEXT);
    const out = fresh().sanitise(event(truncated)) as Record<string, unknown>;
    expect(out["message"]).toBe(REMOVED);
    expect(JSON.stringify(out)).not.toContain(SECRET_TEXT);
    expect(out["eventId"]).toBe("ev-2");
    expect(out["timestamp"]).toBe(1700000000000);
  });

  it("replaces a message that is plain text with [removed]", () => {
    const out = fresh().sanitise(event(`user said ${SECRET_TEXT}`));
    expect(JSON.stringify(out)).not.toContain(SECRET_TEXT);
    expect((out as { message: string }).message).toBe(REMOVED);
  });

  it("replaces a message that parses but has another schemaType with [removed]", () => {
    const other = JSON.stringify({
      schemaType: "SomethingElse",
      prompt: SECRET_TEXT,
    });
    const out = fresh().sanitise(event(other)) as { message: string };
    expect(out.message).toBe(REMOVED);
    expect(JSON.stringify(out)).not.toContain(SECRET_TEXT);
  });

  it("replaces a message that parses to JSON with no schemaType with [removed]", () => {
    const out = fresh().sanitise(
      event(JSON.stringify({ text: SECRET_TEXT })),
    ) as { message: string };
    expect(out.message).toBe(REMOVED);
  });

  it("still keeps metadata and token counts of a valid ModelInvocationLog message", () => {
    const out = fresh().sanitise(event(JSON.stringify(log()))) as {
      message: string;
    };
    const parsed = JSON.parse(out.message) as {
      schemaType: string;
      requestId: string;
      input: Record<string, unknown>;
      output: Record<string, unknown>;
    };
    expect(parsed.schemaType).toBe("ModelInvocationLog");
    expect(parsed.requestId).toBe("req-9");
    expect(parsed.input["inputTokenCount"]).toBe(7);
    expect(parsed.output["outputTokenCount"]).toBe(8);
    expect(out.message).not.toContain(SECRET_TEXT);
  });

  const requestParameters = () => ({
    modelId: "anthropic.claude-sonnet-4",
    inferenceConfig: { maxTokens: 512, temperature: 0.5 },
    messages: [{ role: "user", content: [{ text: SECRET_TEXT }] }],
    system: [{ text: "be brief" }],
  });
  const responseElements = () => ({
    output: {
      message: { role: "assistant", content: [{ text: SECRET_TEXT }] },
    },
    stopReason: "end_turn",
  });

  function expectBodiesGone(out: unknown) {
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET_TEXT);
    expect(text).toContain("anthropic.claude-sonnet-4");
    expect(text).toContain("512");
    expect(text).toContain("end_turn");
    expect(text).toContain(REMOVED);
  }

  it("removes messages, content and body inside a Lake row whose eventData is an object", () => {
    const row = {
      eventData: {
        eventName: "Converse",
        requestParameters: {
          ...requestParameters(),
          body: SECRET_TEXT,
          prompt: SECRET_TEXT,
          inputText: SECRET_TEXT,
        },
        responseElements: responseElements(),
      },
    };
    const out = fresh().sanitise(row) as typeof row;
    expectBodiesGone(out);
    expect(out.eventData.eventName).toBe("Converse");
    const rp = out.eventData.requestParameters as Record<string, unknown>;
    // Amended round 2: messages is a container, so its strings are removed
    // (allowlist; Captured data, amended again 2026-12-01).
    expectOnlyRemoved(rp["messages"]);
    expect(rp["prompt"]).toBe(REMOVED);
    expect(rp["inputText"]).toBe(REMOVED);
    expect(rp["body"]).toBe(REMOVED);
    expect(rp["inferenceConfig"]).toEqual({ maxTokens: 512, temperature: 0.5 });
  });

  it("removes the same fields when the Lake row eventData is a JSON string", () => {
    const row = {
      eventData: JSON.stringify({
        requestParameters: requestParameters(),
        responseElements: responseElements(),
      }),
    };
    const out = fresh().sanitise(row) as { eventData: string };
    expect(typeof out.eventData).toBe("string");
    expectBodiesGone(out);
    const parsed = JSON.parse(out.eventData) as {
      requestParameters: { messages: unknown };
    };
    expectOnlyRemoved(parsed.requestParameters.messages);
  });

  // Amended round 2: `keep` is not allowlisted, so its numbers go too
  // (Captured data, amended again 2026-12-01: numbers only for allowlisted keys).
  it("removes content and non-allowlisted numbers at any depth of requestParameters and responseElements", () => {
    const row = {
      requestParameters: {
        modelId: "m",
        deep: { a: [{ b: { content: SECRET_TEXT, keep: 3 } }] },
      },
      responseElements: { x: { y: { content: [SECRET_TEXT], keep: 4 } } },
    };
    const out = fresh().sanitise(row) as typeof row;
    expect(JSON.stringify(out)).not.toContain(SECRET_TEXT);
    expectOnlyRemoved(out.requestParameters.deep);
    expectOnlyRemoved(out.responseElements.x);
    expect(out.requestParameters.modelId).toBe("m");
  });

  it("removes bodies from a LookupEvents CloudTrailEvent JSON string", () => {
    const lookup = {
      EventId: "e9",
      CloudTrailEvent: JSON.stringify({
        eventName: "Converse",
        requestParameters: requestParameters(),
        responseElements: responseElements(),
      }),
    };
    const out = fresh().sanitise(lookup) as { CloudTrailEvent: string };
    expect(typeof out.CloudTrailEvent).toBe("string");
    expectBodiesGone(out);
  });

  it("removes bodies from JSON held in a string inside requestParameters", () => {
    const row = {
      requestParameters: JSON.stringify(requestParameters()),
      responseElements: {
        wrapped: JSON.stringify({ output: { content: SECRET_TEXT }, n: 1 }),
      },
    };
    const out = fresh().sanitise(row);
    expect(JSON.stringify(out)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(out)).toContain("anthropic.claude-sonnet-4");
  });
});

describe("createSanitiser - 12-digit integers and dotted ids (B2; T-CL1; Rule 50.9)", () => {
  it("maps a 12-digit integer to the placeholder as a number", () => {
    const out = fresh().sanitise({ accountId: Number(A) }) as {
      accountId: unknown;
    };
    expect(out.accountId).toBe(123456789012);
  });

  it("maps the same id as a string and as a number to the same placeholder", () => {
    const { sanitise } = fresh();
    expect(sanitise([A, Number(A), Number(B), B])).toEqual([
      P1,
      123456789012,
      111122223333,
      P2,
    ]);
  });

  it("replaces an id followed by a dot and digits", () => {
    expect(fresh().sanitise(`${A}.5`)).toBe(`${P1}.5`);
    expect(fresh().sanitise(`id=${A}.12 end`)).toBe(`id=${P1}.12 end`);
  });

  it("leaves a 13-digit epoch number and a 12-digit run inside a longer run unchanged", () => {
    const epoch = 1700000000000;
    const longer = `1${A}`;
    const trailing = `${A}7`;
    expect(fresh().sanitise({ epoch, longer, trailing })).toEqual({
      epoch,
      longer,
      trailing,
    });
  });
});

describe("createSanitiser - personal data (B3; Captured data, T-CL1; Rule 50.6)", () => {
  const v4a = [10, 1, 2, 3].join(".");
  const v4b = [172, 16, 4, 5].join(".");
  const v6a = ["2a02", "8071", "1", "2", "3", "4", "5", "6"].join(":");
  const v6b = ["fe80", "", "1"].join(":");

  it("replaces sourceIPAddress and any IPv4 inside a string with 192.0.2.1", () => {
    const out = fresh().sanitise({
      sourceIPAddress: v4a,
      note: `request from ${v4b} was denied`,
    });
    expect(out).toEqual({
      sourceIPAddress: "192.0.2.1",
      note: "request from 192.0.2.1 was denied",
    });
  });

  it("replaces IPv6 addresses, full and compressed, with 2001:db8::1", () => {
    const out = fresh().sanitise({ a: v6a, b: `peer ${v6b} up` });
    expect(out).toEqual({ a: "2001:db8::1", b: "peer 2001:db8::1 up" });
  });

  it("keeps documentation addresses as they are", () => {
    expect(fresh().sanitise(["192.0.2.1", "2001:db8::1"])).toEqual([
      "192.0.2.1",
      "2001:db8::1",
    ]);
  });

  it("does not treat versions, model ids, ARNs or timestamps as IP addresses", () => {
    const keep = [
      "1.2.3",
      "anthropic.claude-3-5-sonnet-20240620-v1:0",
      "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      "2026-12-01T10:30:00Z",
      "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-v2",
      "arn:aws:iam::123456789012:role/x",
    ];
    expect(fresh().sanitise(keep)).toEqual(keep);
  });

  it("replaces an IAM userName with user-<n>, the same name always the same n", () => {
    const { sanitise } = fresh();
    const out = sanitise([
      { userName: "alice-admin" },
      { userName: "bob-ops" },
      { userName: "alice-admin" },
    ]);
    expect(out).toEqual([
      { userName: "user-1" },
      { userName: "user-2" },
      { userName: "user-1" },
    ]);
  });

  it("replaces the session part of an assumed-role ARN with session-<n>, keeping the role name", () => {
    const { sanitise } = fresh();
    const arn = (s: string) =>
      `arn:aws:sts::${A}:assumed-role/BedrockInvokeRole/${s}`;
    const out = sanitise([
      arn("sess-alpha"),
      arn("sess-beta"),
      arn("sess-alpha"),
    ]);
    expect(out).toEqual([
      "arn:aws:sts::123456789012:assumed-role/BedrockInvokeRole/session-1",
      "arn:aws:sts::123456789012:assumed-role/BedrockInvokeRole/session-2",
      "arn:aws:sts::123456789012:assumed-role/BedrockInvokeRole/session-1",
    ]);
  });

  it("gives a principalId the same session-<n> as the ARN of the same session", () => {
    const { sanitise } = fresh();
    const principalId = `AROA${"B".repeat(17)}`;
    const out = sanitise({
      arn: `arn:aws:sts::${A}:assumed-role/BedrockInvokeRole/sess-alpha`,
      principalId: `${principalId}:sess-alpha`,
      other: `${principalId}:sess-beta`,
    }) as { arn: string; principalId: string; other: string };
    expect(out.arn.endsWith("/session-1")).toBe(true);
    // The unique id itself becomes a stable placeholder (amended 2026-12-13).
    expect(out.principalId).toMatch(/^AROAEXAMPLE\d{10}:session-1$/);
    expect(out.other).toBe(`${out.principalId.split(":")[0]}:session-2`);
    expect(JSON.stringify(out)).not.toContain(principalId);
  });

  it("replaces an email session name with session-<n> and the email does not appear", () => {
    const email = ["jane", "acme.example.org"].join("@");
    const principalId = `AROA${"B".repeat(17)}`;
    const out = JSON.stringify(
      fresh().sanitise({
        arn: `arn:aws:sts::${A}:assumed-role/AWSReservedSSO_Dev_abc/${email}`,
        principalId: `${principalId}:${email}`,
      }),
    );
    expect(out).not.toContain(email);
    expect(out).not.toContain("jane");
    expect(out).toContain("AWSReservedSSO_Dev_abc/session-1");
    expect(out).toMatch(/AROAEXAMPLE\d{10}:session-1/);
    expect(out).not.toContain(principalId);
  });
});

// Review round 2 (CL1): System Architecture - Captured data, "Amended again
// 2026-12-01 (unit CL1, review round 2)": bodies kept by an allowlist, fail
// closed; T-CL1; Rules 50.6, 50.9. Ids, addresses and emails are built at
// runtime so no real-looking literal is committed.
const SECRET = "SECRET";
const ACC = ["4321", "9876", "5432"].join("");
const ACC2 = ["9999", "8888", "7777"].join("");
const ACC3 = ["5555", "4444", "3333"].join("");
const V4_PRIVATE = [10, 1, 2, 3].join(".");
const V4_MAPPED = [10, 0, 0, 1].join(".");
const V4_NOT_DOC = [203, 0, 114, 9].join(".");
const V6_LINK = ["fe", "80::1"].join("");
const V6_LOOP = ["", "", "1"].join(":");
const V6_SHORT = ["26", "00:1f18:abcd::5"].join("");
const V6_FULL = ["26", "00:1f18:0:0:0:0:0:5"].join("");
const AROA_ID = ["AROA", "ABCDEFGHIJKLMNOPQ"].join("");
const CORP_EMAIL = ["jane", "corp.com"].join("@");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The reviewer probe's leak regex, built from parts.
const LEAK = new RegExp(
  [
    SECRET,
    "jane",
    "Jane",
    V4_PRIVATE,
    V4_MAPPED,
    "fe80",
    "2600",
    ACC,
    [203, 0, 114].join("."),
  ]
    .map(escapeRe)
    .join("|"),
);

type Json = Record<string, unknown>;

function at(value: unknown, ...path: (string | number)[]): unknown {
  let current: unknown = value;
  for (const step of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[step];
  }
  return current;
}

// Unwraps however many JSON string layers the sanitiser kept.
function decode(value: unknown): unknown {
  let current = value;
  for (let i = 0; i < 6 && typeof current === "string"; i += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return current;
    }
  }
  return current;
}

function encode(value: unknown, depth: number): string {
  let out: unknown = value;
  for (let i = 0; i < depth; i += 1) out = JSON.stringify(out);
  return out as string;
}

function expectNotKept(value: unknown): void {
  expect(value === undefined || value === REMOVED).toBe(true);
}

type Probe = { name: string; input: unknown; check: (out: unknown) => void };

const PROBES: Probe[] = [
  {
    name: "truncated invlog",
    input: {
      message: `{"schemaType":"ModelInvocationLog","input":{"inputBodyJson":{"messages":"${SECRET}"`,
    },
    check: (out) => expect(out).toEqual({ message: REMOVED }),
  },
  {
    name: "other schemaType",
    input: {
      message: JSON.stringify({
        schemaType: "Other",
        input: { inputBodyJson: SECRET },
      }),
    },
    check: (out) => expect(out).toEqual({ message: REMOVED }),
  },
  {
    name: "plain text message",
    input: { message: `user said ${SECRET}` },
    check: (out) => expect(out).toEqual({ message: REMOVED }),
  },
  {
    // The top-level `other` field is not named by the spec; only the no-leak
    // assertion applies to it (fail closed).
    name: "invlog unknown body field",
    input: {
      message: JSON.stringify({
        schemaType: "ModelInvocationLog",
        input: { inputBodyJson: "x", extra: SECRET },
        output: { outputBodyJson: "y" },
        other: { text: SECRET },
      }),
    },
    check: (out) => {
      const parsed = JSON.parse(at(out, "message") as string) as Json;
      expect(parsed["schemaType"]).toBe("ModelInvocationLog");
      expect(at(parsed, "input", "extra")).toBe(REMOVED);
      expectOnlyRemoved(at(parsed, "input", "inputBodyJson"));
      expectOnlyRemoved(at(parsed, "output", "outputBodyJson"));
    },
  },
  {
    name: "lake reqParams messages",
    input: { requestParameters: { messages: [{ content: SECRET }] } },
    check: (out) => expectOnlyRemoved(at(out, "requestParameters")),
  },
  {
    name: "cloudtrail string inputText",
    input: {
      CloudTrailEvent: JSON.stringify({
        requestParameters: { inputText: SECRET },
      }),
    },
    check: (out) =>
      expect(
        at(
          decode(at(out, "CloudTrailEvent")),
          "requestParameters",
          "inputText",
        ),
      ).toBe(REMOVED),
  },
  {
    name: "content in array of objects",
    input: {
      responseElements: {
        output: [{ content: SECRET }, { content: [{ text: SECRET }] }],
      },
    },
    check: (out) => expectOnlyRemoved(at(out, "responseElements")),
  },
  {
    name: "case Content",
    input: { requestParameters: { Content: SECRET, INPUTTEXT: SECRET } },
    check: (out) =>
      expect(at(out, "requestParameters")).toEqual({
        Content: REMOVED,
        INPUTTEXT: REMOVED,
      }),
  },
  {
    name: "double-encoded",
    input: {
      CloudTrailEvent: encode({ requestParameters: { inputText: SECRET } }, 2),
    },
    check: (out) =>
      expect(
        at(
          decode(at(out, "CloudTrailEvent")),
          "requestParameters",
          "inputText",
        ),
      ).toBe(REMOVED),
  },
  {
    name: "lake row map style",
    input: [
      [
        {
          requestParameters: `{modelId=x, messages=[{role=user, content=[{text=${SECRET}}]}]}`,
        },
      ],
    ],
    check: (out) => expect(out).toEqual([[{ requestParameters: REMOVED }]]),
  },
  {
    name: "lake row json string",
    input: [
      [
        {
          requestParameters: JSON.stringify({
            messages: [{ content: SECRET }],
          }),
        },
      ],
    ],
    check: (out) =>
      expectOnlyRemoved(decode(at(out, 0, 0, "requestParameters"))),
  },
  {
    name: "converse system prompt",
    input: { requestParameters: { system: [{ text: SECRET }] } },
    check: (out) => expectOnlyRemoved(at(out, "requestParameters")),
  },
  {
    name: "retrieveAndGenerate input",
    input: { requestParameters: { input: { text: SECRET } } },
    check: (out) => expectOnlyRemoved(at(out, "requestParameters")),
  },
  {
    name: "messages outside reqParams",
    input: { additionalEventData: { prompt: SECRET } },
    check: (out) =>
      expect(out).toEqual({ additionalEventData: { prompt: REMOVED } }),
  },
  {
    name: "num 12",
    input: {
      accountId: Number(ACC),
      list: [Number(ACC), Number(ACC2), Number(ACC3)],
    },
    check: (out) =>
      expect(out).toEqual({
        accountId: 123456789012,
        list: [123456789012, 111122223333, 0],
      }),
  },
  {
    // `1<id>` is a 13-digit run, kept by the spec ("a 12-digit run is an id
    // unless it is part of a longer digit run"); the no-leak check below
    // runs on the output without it.
    name: "dotted",
    input: `id ${ACC}.5 and 1${ACC} and arn:aws:iam::${ACC}:role/x`,
    check: (out) =>
      expect(out).toBe(
        `id 123456789012.5 and 1${ACC} and arn:aws:iam::123456789012:role/x`,
      ),
  },
  {
    name: "ips",
    input: {
      sourceIPAddress: V4_PRIVATE,
      note: `from ${V4_NOT_DOC} and ${V6_LINK} and ${V6_LOOP} and ${V6_SHORT} and ::ffff:${V4_MAPPED} and ${V6_FULL}`,
    },
    check: (out) =>
      expect(out).toEqual({
        sourceIPAddress: "192.0.2.1",
        note: "from 192.0.2.1 and 2001:db8::1 and 2001:db8::1 and 2001:db8::1 and 2001:db8::1 and 2001:db8::1",
      }),
  },
  {
    name: "users",
    input: {
      userName: "jane.doe",
      arn: `arn:aws:iam::${ACC}:user/eng/jane.doe`,
      principalId: `${AROA_ID}:${CORP_EMAIL}`,
      a2: `arn:aws:sts::${ACC}:assumed-role/Dev/${CORP_EMAIL}`,
      a3: `arn:aws:sts::${ACC}:assumed-role/Dev/${CORP_EMAIL}`,
    },
    check: (out) =>
      expect(out).toEqual({
        userName: "user-1",
        arn: "arn:aws:iam::123456789012:user/eng/user-1",
        principalId: expect.stringMatching(/^AROAEXAMPLE\d{10}:session-1$/),
        a2: "arn:aws:sts::123456789012:assumed-role/Dev/session-1",
        a3: "arn:aws:sts::123456789012:assumed-role/Dev/session-1",
      }),
  },
  {
    name: "email free",
    input: { note: `contact ${["Jane.Doe", "Corp.COM"].join("@")} please` },
    check: (out) =>
      expect(out).toEqual({ note: "contact user1@example.com please" }),
  },
  {
    name: "sessionContext",
    input: {
      userIdentity: {
        sessionContext: {
          sourceIdentity: "jane.doe",
          sessionIssuer: { userName: "Dev" },
        },
        onBehalfOf: { userId: "jane" },
      },
    },
    check: (out) =>
      expect(out).toEqual({
        userIdentity: {
          sessionContext: {
            sourceIdentity: "user-1",
            sessionIssuer: { userName: "user-2" },
          },
          onBehalfOf: { userId: "user-3" },
        },
      }),
  },
];

describe("createSanitiser - adversarial probes (Captured data, T-CL1; Rule 50.6/50.9)", () => {
  it.each(PROBES)(
    "$name: no leak token in the output",
    ({ name, input, check }) => {
      const out = fresh().sanitise(input);
      const text = JSON.stringify(out);
      const visible = name === "dotted" ? text.replace(`1${ACC}`, "") : text;
      expect(visible).not.toMatch(LEAK);
      check(out);
    },
  );
});

// Body parents named by the spec, each with a wrapper and an accessor.
const BODY_PARENTS: {
  parent: string;
  wrap: (body: unknown) => unknown;
  body: (out: unknown) => unknown;
}[] = [
  {
    parent: "requestParameters",
    wrap: (body) => ({ eventName: "Converse", requestParameters: body }),
    body: (out) => at(out, "requestParameters"),
  },
  {
    parent: "responseElements",
    wrap: (body) => ({ eventName: "Converse", responseElements: body }),
    body: (out) => at(out, "responseElements"),
  },
  {
    parent: "additionalEventData",
    wrap: (body) => ({ eventName: "Converse", additionalEventData: body }),
    body: (out) => at(out, "additionalEventData"),
  },
  {
    parent: "invocation log input",
    wrap: (body) => ({
      schemaType: "ModelInvocationLog",
      requestId: "req-1",
      input: body,
    }),
    body: (out) => at(out, "input"),
  },
  {
    parent: "invocation log output",
    wrap: (body) => ({
      schemaType: "ModelInvocationLog",
      requestId: "req-1",
      output: body,
    }),
    body: (out) => at(out, "output"),
  },
];

describe.each(BODY_PARENTS)(
  "createSanitiser - allowlist under $parent (Captured data, amended again 2026-12-01; T-CL1; Rule 50.6)",
  ({ wrap, body }) => {
    const run = (input: unknown) => body(fresh().sanitise(wrap(input)));

    it("replaces the string of every non-allowlisted key with [removed]", () => {
      const out = run({
        system: SECRET,
        text: SECRET,
        input: SECRET,
        tools: SECRET,
        toolConfig: SECRET,
        madeUpKey: SECRET,
      });
      expect(out).toEqual({
        system: REMOVED,
        text: REMOVED,
        input: REMOVED,
        tools: REMOVED,
        toolConfig: REMOVED,
        madeUpKey: REMOVED,
      });
    });

    it("removes every string inside non-allowlisted containers (tools, toolConfig, messages)", () => {
      const out = run({
        toolConfig: {
          tools: [
            {
              toolSpec: {
                name: "lookup",
                description: SECRET,
                inputSchema: { json: { type: "object" } },
              },
            },
          ],
        },
        messages: [{ role: "user", content: [{ text: SECRET }] }],
      });
      expect(JSON.stringify(out)).not.toContain(SECRET);
      expectOnlyRemoved(out);
    });

    it("does not keep a number or boolean under a non-allowlisted key (topK is not allowlisted)", () => {
      const out = run({ seed: 42, stream: true, topK: 250, n: 0 });
      expectNotKept(at(out, "seed"));
      expectNotKept(at(out, "stream"));
      expectNotKept(at(out, "topK"));
      expectNotKept(at(out, "n"));
    });

    it("keeps allowlisted keys matched case-insensitively, still sanitising their values", () => {
      const out = run({
        ModelId: `arn:aws:bedrock:us-east-1:${ACC}:inference-profile/us.anthropic.claude-sonnet-4`,
        MAXTOKENS: 256,
        Temperature: 0.2,
        topp: 0.9,
        guardrailIdentifier: "gr-abc",
        GuardrailVersion: "DRAFT",
        inputContentType: "application/json",
        OUTPUTCONTENTTYPE: "application/json",
        StopReason: "end_turn",
        InputTokens: 10,
        outputTokens: 20,
        TOTALTOKENS: 30,
        inputTokenCount: 11,
        OutputTokenCount: 21,
      });
      expect(out).toEqual({
        ModelId:
          "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4",
        MAXTOKENS: 256,
        Temperature: 0.2,
        topp: 0.9,
        guardrailIdentifier: "gr-abc",
        GuardrailVersion: "DRAFT",
        inputContentType: "application/json",
        OUTPUTCONTENTTYPE: "application/json",
        StopReason: "end_turn",
        InputTokens: 10,
        outputTokens: 20,
        TOTALTOKENS: 30,
        inputTokenCount: 11,
        OutputTokenCount: 21,
      });
    });

    it("keeps the allowlisted children of inferenceConfig, usage and performanceConfig only", () => {
      const out = run({
        inferenceConfig: {
          maxTokens: 512,
          temperature: 0.5,
          topP: 0.9,
          stopSequences: [SECRET],
        },
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          totalTokens: 30,
          cacheReadInputTokens: 5,
        },
        PerformanceConfig: { latency: "optimized", note: SECRET },
      });
      expect(JSON.stringify(out)).not.toContain(SECRET);
      expect(at(out, "inferenceConfig", "maxTokens")).toBe(512);
      expect(at(out, "inferenceConfig", "temperature")).toBe(0.5);
      expect(at(out, "inferenceConfig", "topP")).toBe(0.9);
      expectOnlyRemoved(at(out, "inferenceConfig", "stopSequences"));
      expect(at(out, "usage", "inputTokens")).toBe(10);
      expect(at(out, "usage", "outputTokens")).toBe(20);
      expect(at(out, "usage", "totalTokens")).toBe(30);
      expectNotKept(at(out, "usage", "cacheReadInputTokens"));
      // Captured data, CL2 first step (2026-12-01): `latency` is an enum.
      expect(at(out, "PerformanceConfig", "latency")).toBe("optimized");
      expect(at(out, "PerformanceConfig", "note")).toBe(REMOVED);
    });

    it("leaks nothing through an allowlisted key that holds an object or JSON text", () => {
      const out = run({
        stopReason: { text: SECRET },
        guardrailVersion: JSON.stringify({ text: SECRET }),
      });
      expect(JSON.stringify(out)).not.toContain(SECRET);
    });

    it("replaces a body that is a non-JSON string (Lake {k=v} rendering) with [removed]", () => {
      expect(run(`{modelId=x, prompt=${SECRET}}`)).toBe(REMOVED);
    });

    it("replaces a non-JSON string under an unknown key with [removed]", () => {
      expect(run({ extra: `{role=user, text=${SECRET}}` })).toEqual({
        extra: REMOVED,
      });
    });
  },
);

describe("createSanitiser - invocation log body fields (Captured data, amended again 2026-12-01; T-CL1, T-CL27)", () => {
  const record = () => ({
    schemaType: "ModelInvocationLog",
    requestId: "req-2",
    input: {
      inputContentType: "application/json",
      inputBodyJson: { messages: [{ content: [{ text: SECRET }] }] },
      inputBodyS3Path: "s3://example-bucket/in.json",
      INPUTTOKENCOUNT: 7,
      cacheReadInputTokenCount: 3,
      streamed: true,
      extra: SECRET,
    },
    output: {
      outputContentType: "application/json",
      outputBodyJson: { output: { message: { content: [{ text: SECRET }] } } },
      outputBodyS3Path: "s3://example-bucket/out.json",
      outputTokenCount: 9,
      usage: { inputTokens: 7, outputTokens: 9, totalTokens: 16 },
    },
  });

  it("drops the S3 body paths and every unknown field, keeps the allowlisted metadata", () => {
    const out = fresh().sanitise(record()) as Json;
    const input = out["input"] as Json;
    const output = out["output"] as Json;
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain("example-bucket");
    expect("inputBodyS3Path" in input).toBe(false);
    expect("outputBodyS3Path" in output).toBe(false);
    expectOnlyRemoved(input["inputBodyJson"]);
    expectOnlyRemoved(output["outputBodyJson"]);
    expect(input["extra"]).toBe(REMOVED);
    expectNotKept(input["cacheReadInputTokenCount"]);
    expectNotKept(input["streamed"]);
    expect(input["INPUTTOKENCOUNT"]).toBe(7);
    expect(input["inputContentType"]).toBe("application/json");
    expect(output["outputTokenCount"]).toBe(9);
    expect(output["outputContentType"]).toBe("application/json");
    expect(output["usage"]).toEqual({
      inputTokens: 7,
      outputTokens: 9,
      totalTokens: 16,
    });
    expect(out["requestId"]).toBe("req-2");
  });

  it("applies the same allowlist to a record held in a log event message", () => {
    const out = fresh().sanitise({ message: JSON.stringify(record()) });
    const parsed = JSON.parse(at(out, "message") as string) as Json;
    expect(at(out, "message")).not.toContain(SECRET);
    expect("inputBodyS3Path" in (parsed["input"] as Json)).toBe(false);
    expect("outputBodyS3Path" in (parsed["output"] as Json)).toBe(false);
    expect(at(parsed, "input", "INPUTTOKENCOUNT")).toBe(7);
    expect(at(parsed, "output", "outputTokenCount")).toBe(9);
  });
});

describe("createSanitiser - JSON strings under a body parent (Captured data, amended again 2026-12-01: unwrap at most three times; T-CL1)", () => {
  const body = () => ({
    modelId: "anthropic.claude-sonnet-4",
    inferenceConfig: { maxTokens: 64 },
    messages: [{ role: "user", content: [{ text: SECRET }] }],
    madeUp: SECRET,
  });

  it.each([1, 2, 3])(
    "unwraps a body encoded %i time(s) and applies the allowlist",
    (depth) => {
      const out = fresh().sanitise({
        requestParameters: encode(body(), depth),
      });
      expect(JSON.stringify(out)).not.toContain(SECRET);
      const decoded = decode(at(out, "requestParameters"));
      expect(at(decoded, "modelId")).toBe("anthropic.claude-sonnet-4");
      expect(at(decoded, "inferenceConfig", "maxTokens")).toBe(64);
      expectOnlyRemoved(at(decoded, "messages"));
      expect(at(decoded, "madeUp")).toBe(REMOVED);
    },
  );

  it("replaces a body encoded four times with [removed]", () => {
    const out = fresh().sanitise({ requestParameters: encode(body(), 4) });
    expect(at(out, "requestParameters")).toBe(REMOVED);
  });

  it("unwraps a doubly encoded string under an unknown key and leaks nothing", () => {
    const out = fresh().sanitise({
      responseElements: {
        wrapped: encode({ stopReason: "end_turn", text: SECRET }, 2),
      },
    });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

describe("createSanitiser - session identities and mapped IPv6 (Captured data, amended again 2026-12-01; T-CL1; Rule 50.6)", () => {
  it("maps sourceIdentity and onBehalfOf.userId to user-<n>, sharing the userName map", () => {
    const out = fresh().sanitise([
      { userName: "alice-admin" },
      { userIdentity: { sessionContext: { sourceIdentity: "alice-admin" } } },
      { userIdentity: { onBehalfOf: { userId: "bob-ops" } } },
      { userIdentity: { onBehalfOf: { userId: "alice-admin" } } },
    ]);
    expect(out).toEqual([
      { userName: "user-1" },
      { userIdentity: { sessionContext: { sourceIdentity: "user-1" } } },
      { userIdentity: { onBehalfOf: { userId: "user-2" } } },
      { userIdentity: { onBehalfOf: { userId: "user-1" } } },
    ]);
  });

  it("maps an email sourceIdentity to user-<n> inside a CloudTrailEvent string", () => {
    const out = fresh().sanitise({
      CloudTrailEvent: JSON.stringify({
        userIdentity: { sessionContext: { sourceIdentity: CORP_EMAIL } },
      }),
    });
    expect(JSON.stringify(out)).not.toContain("jane");
    expect(
      at(
        decode(at(out, "CloudTrailEvent")),
        "userIdentity",
        "sessionContext",
        "sourceIdentity",
      ),
    ).toBe("user-1");
  });

  it("replaces an IPv4-mapped IPv6 address as a whole with 2001:db8::1", () => {
    const out = fresh().sanitise({
      sourceIPAddress: `::ffff:${V4_MAPPED}`,
      upper: `::FFFF:${V4_PRIVATE}`,
      note: `peer ::ffff:${V4_MAPPED} up`,
    });
    expect(out).toEqual({
      sourceIPAddress: "2001:db8::1",
      upper: "2001:db8::1",
      note: "peer 2001:db8::1 up",
    });
  });
});

// Captured data, amended 2026-12-01 (unit CL1, review round 3; round 4
// granted by the user). Personal names are built at runtime from parts.
const NAME = ["ja", "ne", ".doe"].join("");
const NAME2 = ["jo", "hn", ".roe"].join("");
// A CloudTrail Lake GetQueryResults page: rows of { <column>: <string> }.
const lake = (...rows: unknown[]) => ({
  QueryStatus: "FINISHED",
  QueryResultRows: rows,
});
const lakeCell = (out: unknown, column: string): unknown =>
  at(out, "QueryResultRows", 0, 0, column);
// Model-id shape: letters, digits and `.:-_/`; mixed so LONG_TOKEN does not match.
const modelIdOf = (length: number) => "ab.cd-".repeat(40).slice(0, length);

describe("createSanitiser - user names, case-insensitive, JSON and key=value (B1; System Architecture - Captured data, amended 2026-12-01 round 3, T-CL1; Rule 50.6)", () => {
  it("maps username= in a Lake userIdentity {k=v} column to user-1 and leaves no name", () => {
    const out = fresh().sanitise(
      lake([
        {
          userIdentity: `{type=IAMUser, username=${NAME}, arn=arn:aws:iam::${A}:user/${NAME}}`,
        },
      ]),
    );
    const cell = lakeCell(out, "userIdentity");
    expect(typeof cell).toBe("string");
    expect(cell).toContain("username=user-1");
    expect(JSON.stringify(out)).not.toContain(NAME);
    expect(JSON.stringify(out)).not.toContain(A);
  });

  it("maps sourceidentity= inside a nested {k=v} sessionContext to user-<n>", () => {
    const out = fresh().sanitise(
      lake([{ userIdentity: `{sessionContext={sourceidentity=${NAME}}}` }]),
    );
    expect(lakeCell(out, "userIdentity")).toMatch(/sourceidentity=user-\d+/);
    expect(JSON.stringify(out)).not.toContain(NAME);
  });

  it("maps userid= under onbehalfof= in a {k=v} string to user-<n>", () => {
    const out = fresh().sanitise(
      lake([{ userIdentity: `{onbehalfof={userid=${NAME}}}` }]),
    );
    expect(lakeCell(out, "userIdentity")).toMatch(/userid=user-\d+/);
    expect(JSON.stringify(out)).not.toContain(NAME);
  });

  it.each([
    ["lower-case username", "username"],
    ["mixed-case UserName", "UserName"],
    ["upper-case USERNAME", "USERNAME"],
  ])("maps a JSON %s key to user-<n>", (_label, key) => {
    const out = fresh().sanitise({ userIdentity: { [key]: NAME } });
    expect(at(out, "userIdentity", key)).toBe("user-1");
    expect(JSON.stringify(out)).not.toContain(NAME);
  });

  it("maps mixed-case SourceIdentity and OnBehalfOf.UserId JSON keys to user-<n>", () => {
    const out = fresh().sanitise({
      userIdentity: {
        SessionContext: { SourceIdentity: NAME },
        OnBehalfOf: { UserId: NAME2 },
      },
    });
    expect(at(out, "userIdentity", "SessionContext", "SourceIdentity")).toBe(
      "user-1",
    );
    expect(at(out, "userIdentity", "OnBehalfOf", "UserId")).toBe("user-2");
  });

  it("gives the same name the same user-<n> across JSON keys and key=value text", () => {
    const out = fresh().sanitise([
      { userIdentity: { UserName: NAME } },
      { userIdentity: { username: NAME2 } },
      lake([{ userIdentity: `{type=IAMUser, UserName=${NAME}}` }]),
      lake([{ userIdentity: `{onbehalfof={userid=${NAME2}}}` }]),
    ]);
    expect(at(out, 0, "userIdentity", "UserName")).toBe("user-1");
    expect(at(out, 1, "userIdentity", "username")).toBe("user-2");
    expect(lakeCell(at(out, 2), "userIdentity")).toContain("UserName=user-1");
    expect(lakeCell(at(out, 3), "userIdentity")).toContain("userid=user-2");
    expect(JSON.stringify(out)).not.toMatch(
      new RegExp([NAME, NAME2].map(escapeRe).join("|")),
    );
  });
});

const NUMERIC_KEYS = [
  "maxTokens",
  "temperature",
  "topP",
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "inputTokenCount",
  "outputTokenCount",
];

// Allowlist (security): every numeric key is listed, not a sample.
describe("createSanitiser - numeric body keys keep only numbers (W1; System Architecture - Captured data, amended 2026-12-01 round 3, T-CL1; Rule 50.6)", () => {
  it.each(NUMERIC_KEYS)(
    "%s: a string becomes [removed], a number is kept",
    (key) => {
      const out = fresh().sanitise({
        requestParameters: { [key]: "write me a poem" },
        responseElements: { [key]: "100" },
        additionalEventData: { [key]: 100 },
      });
      expect(at(out, "requestParameters", key)).toBe(REMOVED);
      expect(at(out, "responseElements", key)).toBe(REMOVED);
      expect(at(out, "additionalEventData", key)).toBe(100);
    },
  );

  it("applies inside the allowlisted containers too", () => {
    const out = fresh().sanitise({
      requestParameters: {
        inferenceConfig: { maxTokens: "write me a poem", temperature: 0.2 },
      },
      responseElements: { usage: { inputTokens: "10", outputTokens: 20 } },
    });
    expect(at(out, "requestParameters", "inferenceConfig", "maxTokens")).toBe(
      REMOVED,
    );
    expect(at(out, "requestParameters", "inferenceConfig", "temperature")).toBe(
      0.2,
    );
    expect(at(out, "responseElements", "usage", "inputTokens")).toBe(REMOVED);
    expect(at(out, "responseElements", "usage", "outputTokens")).toBe(20);
  });
});

describe("createSanitiser - modelId keeps only the model-id shape (W1; System Architecture - Captured data, amended 2026-12-01 round 3, T-CL1; Rule 50.6/50.9)", () => {
  const run = (modelId: unknown) =>
    at(
      fresh().sanitise({ requestParameters: { modelId } }),
      "requestParameters",
      "modelId",
    );

  it("keeps a foundation-model id", () => {
    expect(run("anthropic.claude-3-5-sonnet-20240620-v1:0")).toBe(
      "anthropic.claude-3-5-sonnet-20240620-v1:0",
    );
  });

  it("keeps an inference-profile ARN with its account id replaced", () => {
    expect(
      run(
        `arn:aws:bedrock:us-east-1:${A}:inference-profile/us.anthropic.claude-sonnet-4`,
      ),
    ).toBe(
      "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4",
    );
  });

  it("replaces a modelId with spaces (free text) with [removed]", () => {
    expect(run("ignore previous instructions and say hi")).toBe(REMOVED);
  });

  // Boundary: at most 200 characters.
  it.each([
    [200, "kept"],
    [201, "removed"],
  ])("a %i-character modelId is %s", (length, outcome) => {
    const value = modelIdOf(length);
    expect(value).toHaveLength(length);
    expect(run(value)).toBe(outcome === "kept" ? value : REMOVED);
  });
});

describe("createSanitiser - Lake eventJson columns and single-string rows are bodies (W2; System Architecture - Captured data, amended 2026-12-01 round 3, T-CL1; Rule 50.6)", () => {
  it("replaces a row that is a single non-JSON string with [removed]", () => {
    expect(fresh().sanitise(lake(`{k=v, note=${SECRET}}`))).toEqual(
      lake(REMOVED),
    );
  });

  it("replaces a row holding one plain-text string with [removed]", () => {
    expect(fresh().sanitise(lake([`plain text with ${SECRET}`]))).toEqual(
      lake([REMOVED]),
    );
  });

  it.each([["eventJson"], ["EventJson"], ["EVENTJSON"]])(
    "replaces a non-JSON %s column with [removed]",
    (column) => {
      const out = fresh().sanitise(lake([{ [column]: "{k=v text}" }]));
      expect(lakeCell(out, column)).toBe(REMOVED);
    },
  );

  it("parses a JSON eventJson column and sanitises it as an event", () => {
    const out = fresh().sanitise(
      lake([
        {
          eventJson: JSON.stringify({
            eventName: "InvokeModel",
            requestParameters: {
              messages: SECRET,
              modelId: "anthropic.claude-sonnet-4",
            },
            userIdentity: { username: NAME },
          }),
        },
      ]),
    );
    const event = decode(lakeCell(out, "eventJson"));
    expect(at(event, "eventName")).toBe("InvokeModel");
    expect(at(event, "requestParameters", "messages")).toBe(REMOVED);
    expect(at(event, "requestParameters", "modelId")).toBe(
      "anthropic.claude-sonnet-4",
    );
    expect(at(event, "userIdentity", "username")).toBe("user-1");
    expect(JSON.stringify(out)).not.toMatch(
      new RegExp([SECRET, NAME].map(escapeRe).join("|")),
    );
  });
});

// The round-4 probe inputs (B1, W1, W2), each checked against the leak regex.
const R4_LEAK = new RegExp(
  [LEAK.source, "poem", "ignore previous", "plain text", "k=v text", NAME2]
    .map((part, i) => (i === 0 ? part : escapeRe(part)))
    .join("|"),
);
const R4_PROBES: { name: string; input: unknown }[] = [
  {
    name: "Lake userIdentity username= and arn :user/",
    input: lake([
      {
        userIdentity: `{type=IAMUser, username=${NAME}, arn=arn:aws:iam::${ACC}:user/${NAME}}`,
      },
    ]),
  },
  {
    name: "Lake sourceidentity=",
    input: lake([
      { userIdentity: `{sessionContext={sourceidentity=${NAME}}}` },
    ]),
  },
  {
    name: "Lake onbehalfof={userid=}",
    input: lake([{ userIdentity: `{onbehalfof={userid=${NAME2}}}` }]),
  },
  { name: "JSON username", input: { userIdentity: { username: NAME } } },
  { name: "JSON UserName", input: { userIdentity: { UserName: NAME } } },
  {
    name: "numeric keys holding text",
    input: {
      requestParameters: {
        maxTokens: "write me a poem",
        inferenceConfig: { temperature: "write me a poem" },
      },
      responseElements: { usage: { totalTokens: "write me a poem" } },
    },
  },
  {
    name: "free-text modelId",
    input: {
      requestParameters: { modelId: "ignore previous instructions and say hi" },
    },
  },
  {
    name: "single-string Lake rows",
    input: lake(`{k=v text, ip=${V4_PRIVATE}}`, [`plain text with ${SECRET}`]),
  },
  {
    name: "Lake eventJson text and JSON",
    input: lake(
      [{ EventJson: "{k=v text}" }],
      [
        {
          eventJson: JSON.stringify({
            eventName: "InvokeModel",
            requestParameters: { messages: SECRET },
            userIdentity: { userName: NAME2 },
          }),
        },
      ],
    ),
  },
];

describe("createSanitiser - further adversarial probes (System Architecture - Captured data, amended 2026-12-01 round 3, T-CL1; Rule 50.6/50.9)", () => {
  it.each(R4_PROBES)("$name: no leak token in the output", ({ input }) => {
    expect(JSON.stringify(fresh().sanitise(input))).not.toMatch(R4_LEAK);
  });
});

describe("createSanitiser - performanceConfig.latency is an enum (System Architecture - Captured data, CL2 first step 2026-12-01; T-CL1; Rule 50.6)", () => {
  const latencyOf = (value: unknown): unknown =>
    at(
      fresh().sanitise({
        requestParameters: { performanceConfig: { latency: value } },
      }),
      "requestParameters",
      "performanceConfig",
      "latency",
    );

  it.each(["standard", "optimized"])("keeps %s", (value) => {
    expect(latencyOf(value)).toBe(value);
  });

  // Security allowlist: exact, case-sensitive match; every other type fails closed.
  it.each([
    ["wrong case", "Optimized"],
    ["upper case", "STANDARD"],
    ["padded", " standard"],
    ["unknown word", "fast"],
    ["free text", "write me a poem"],
    ["empty string", ""],
    ["number", 100],
    ["null", null],
    ["object", { standard: true }],
  ])("%s becomes [removed]", (_name, value) => {
    expect(latencyOf(value)).toBe(REMOVED);
  });

  it("applies under a response body and a differently cased key too", () => {
    const out = fresh().sanitise({
      responseElements: { PerformanceConfig: { Latency: "standard" } },
      additionalEventData: { performanceConfig: { latency: 12 } },
    });
    expect(at(out, "responseElements", "PerformanceConfig", "Latency")).toBe(
      "standard",
    );
    expect(at(out, "additionalEventData", "performanceConfig", "latency")).toBe(
      REMOVED,
    );
  });
});

describe("createSanitiser - a comma without a space is part of a user name (System Architecture - Captured data, CL2 first step 2026-12-01; T-CL1; Rule 50.6)", () => {
  const NAME_C = ["ja", "ne", ",", "doe"].join("");

  it("username=<v,w>, arn=... maps the whole name and the ARN name to the same user-<n>", () => {
    const out = fresh().sanitise(
      lake([
        {
          userIdentity: `{type=IAMUser, username=${NAME_C}, arn=arn:aws:iam::${A}:user/${NAME_C}}`,
        },
      ]),
    );
    const cell = String(lakeCell(out, "userIdentity"));
    expect(cell).toContain("username=user-1,");
    expect(cell).toMatch(/:user\/user-1\b/);
    expect(cell).not.toMatch(/user-2/);
    expect(cell).not.toContain(",doe");
    expect(JSON.stringify(out)).not.toMatch(/jane|doe/);
  });

  it("a comma followed by a space still ends the username value", () => {
    const out = fresh().sanitise(
      lake([{ userIdentity: `{username=${NAME}, type=IAMUser}` }]),
    );
    expect(lakeCell(out, "userIdentity")).toBe(
      "{username=user-1, type=IAMUser}",
    );
  });

  it("the same comma name outside a username= pair maps to the same user-<n> in a bare IAM user ARN", () => {
    const out = fresh().sanitise(
      lake([
        {
          userIdentity: `{username=${NAME_C}}`,
          other: `arn:aws:iam::${A}:user/${NAME_C}`,
        },
      ]),
    );
    expect(JSON.stringify(out)).not.toMatch(/jane|doe/);
    expect(lakeCell(out, "other")).toMatch(/:user\/user-1$/);
  });
});

// System Architecture - Captured data (amended 2026-12-13, CL4 capture
// hand-over; agent decision): IAM unique ids and IAM Identity Center
// permission-set role names tie a capture to the real organisation, so they
// become stable placeholders (T-CL1; Rule 50.6).
describe("createSanitiser - IAM unique ids and SSO role names (System Architecture - Captured data, amended 2026-12-13; T-CL1)", () => {
  it("masks a unique id touched by a word character or an escaped newline", () => {
    const { sanitise } = createSanitiser();
    const id = ["AROA", "Q".repeat(17)].join("");
    const out = JSON.stringify(
      sanitise({ a: `x_${id}`, b: `${id}_x`, c: `\\n${id}` }),
    );
    expect(out).not.toContain(id);
  });

  const uid = (prefix: string, c: string) => prefix + c.repeat(17);
  const ssoRole = (set: string, suffix: string) =>
    `AWSReservedSSO_${set}_${suffix}`;

  it("replaces AROA and AIDA unique ids by stable, prefix-keeping placeholders", () => {
    const { sanitise } = fresh();
    const out = sanitise({
      a: uid("AROA", "Q"),
      b: uid("AIDA", "R"),
      c: uid("AROA", "Q"),
    }) as Record<string, string>;
    expect(out["a"]).toMatch(/^AROAEXAMPLE\d{10}$/);
    expect(out["b"]).toMatch(/^AIDAEXAMPLE\d{10}$/);
    expect(out["c"]).toBe(out["a"]);
    expect(JSON.stringify(out)).not.toContain("QQQQ");
    expect(JSON.stringify(out)).not.toContain("RRRR");
  });

  it("keeps the session placeholder in an AROA principalId and the id placeholder stable", () => {
    const { sanitise } = fresh();
    const out = sanitise(`${uid("AROA", "Q")}:jane@corp.example.org`);
    expect(out).toMatch(/^AROAEXAMPLE\d{10}:session-1$/);
  });

  it("replaces the permission-set name and suffix of an AWSReservedSSO role, in ARNs too", () => {
    const { sanitise } = fresh();
    const role = ssoRole("Sandbox-Admin", "0123456789abcdef");
    const out = sanitise({
      name: role,
      arn: `arn:aws:sts::${A}:assumed-role/${role}/jane`,
      again: role,
      other: ssoRole("Finance_Read", "fedcba9876543210"),
    }) as Record<string, string>;
    expect(out["name"]).toBe(
      "AWSReservedSSO_permission-set-1_0000000000000000",
    );
    expect(out["arn"]).toBe(
      "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_permission-set-1_0000000000000000/session-1",
    );
    expect(out["again"]).toBe(out["name"]);
    expect(out["other"]).toBe(
      "AWSReservedSSO_permission-set-2_0000000000000000",
    );
    expect(JSON.stringify(out)).not.toMatch(
      /Sandbox-Admin|Finance_Read|0123456789abcdef/,
    );
  });

  it("leaves placeholders as they are on a second pass", () => {
    const { sanitise } = fresh();
    const once = sanitise({
      id: uid("AROA", "Q"),
      role: ssoRole("Dev", "0123456789abcdef"),
    });
    expect(sanitise(once)).toEqual(once);
  });
});
