import { normalizeModelId } from "@llm-usage-lens/shared";
import { describe, expect, it } from "vitest";

import { fakeClient, loadCaptured } from "../../test/support/captured";
import { createProfileResolver } from "./profile-resolver";

// T-CL24 (a profile ARN resolves to its model once per run; an unresolvable
// ARN is `other` with the ARN kept) and T-CL25 (the service name comes from
// the application profile's `service` tag, else `_untagged`). System
// Architecture - Ground-truth G4; Proposed collector amendments item 1 (cached
// per run, unresolvable stays `other` with the ARN kept); Inference profile tag
// resolution.
type Summary = { inferenceProfileArn: string; inferenceProfileId: string };
type Profiles = { inferenceProfileSummaries: Summary[] };
type Tags = { resourceARN: string; response: { tags: unknown[] } };

const system = loadCaptured<Profiles>(
  "20261213",
  "bedrock-list-inference-profiles.json",
);
const application = loadCaptured<Profiles>(
  "20261213",
  "bedrock-list-application-inference-profiles.json",
);
const tagFiles = [0, 1, 2].map(
  (i) =>
    loadCaptured<unknown>(
      "20261213",
      `bedrock-tags-${i}.json`,
    ) as unknown as Tags,
);

const ACCT = "arn:aws:bedrock:ap-southeast-2:123456789012";
const CHAT = `${ACCT}:application-inference-profile/p43h8egegcot`;
const SUMMARIZER = `${ACCT}:application-inference-profile/3no6h1libami`;
const TRANSLATOR = `${ACCT}:application-inference-profile/0jwaz92sqrek`;
const SONNET = "anthropic.claude-sonnet-4-6";
const HAIKU = "anthropic.claude-haiku-4-5-20251001-v1:0";
const NOVA = "amazon.nova-micro-v1:0";

function fakeBedrock(
  tagsFor: (arn: string) => unknown[] | undefined = (arn) =>
    tagFiles.find((t) => t.resourceARN === arn)?.response.tags,
) {
  return fakeClient((name, input) => {
    if (name === "ListInferenceProfilesCommand") {
      const type = input.typeEquals;
      if (type !== "SYSTEM_DEFINED" && type !== "APPLICATION") {
        throw new Error("typeEquals must be explicit");
      }
      const all = (type === "APPLICATION" ? application : system).flatMap(
        (p) => p.inferenceProfileSummaries,
      );
      const half = Math.ceil(all.length / 2);
      return input.nextToken
        ? { inferenceProfileSummaries: all.slice(half) }
        : {
            inferenceProfileSummaries: all.slice(0, half),
            nextToken: "page-2",
          };
    }
    if (name === "ListTagsForResourceCommand") {
      return { tags: tagsFor(String(input.resourceARN)) ?? [] };
    }
    throw new Error(`unexpected ${name}`);
  });
}

describe("T-CL24 profile resolver - resolve (G4)", () => {
  it.each([
    ["a bare foundation-model id", NOVA, NOVA],
    ["a system profile id", "au.anthropic.claude-sonnet-4-6", SONNET],
    [
      "a system profile ARN",
      `${ACCT}:inference-profile/au.anthropic.claude-haiku-4-5-20251001-v1:0`,
      HAIKU,
    ],
    ["an application profile ARN", CHAT, SONNET],
    [
      "an application profile id (the ARN's last segment)",
      "3no6h1libami",
      HAIKU,
    ],
    ["an application profile over an Amazon model", TRANSLATOR, NOVA],
  ])("%s resolves to the raw model id", async (_class, input, expected) => {
    const resolver = createProfileResolver({ client: fakeBedrock() });
    expect(await resolver.resolve(input)).toBe(expected);
  });

  it("a bare model id makes no AWS call", async () => {
    const client = fakeBedrock();
    await createProfileResolver({ client }).resolve(NOVA);
    expect(client.calls).toEqual([]);
  });

  it("asks for each profile type explicitly and follows nextToken (G4; Captured data: default list is system profiles only)", async () => {
    const client = fakeBedrock();
    const resolver = createProfileResolver({ client });
    await resolver.resolve("au.anthropic.claude-sonnet-4-6");
    await resolver.resolve(CHAT);
    const lists = client.calls.filter(
      (c) => c.name === "ListInferenceProfilesCommand",
    );
    const types = lists.map((c) => c.input.typeEquals);
    expect(types.filter((t) => t === "SYSTEM_DEFINED")).toHaveLength(2);
    expect(types.filter((t) => t === "APPLICATION")).toHaveLength(2);
  });

  it("resolves once per run: repeated and concurrent calls do not repeat a list or tag call (Proposed collector amendments item 1)", async () => {
    const client = fakeBedrock();
    const resolver = createProfileResolver({ client });
    const inputs = [
      CHAT,
      CHAT,
      SUMMARIZER,
      "au.anthropic.claude-sonnet-4-6",
      CHAT,
    ];
    await Promise.all(inputs.map((i) => resolver.resolve(i)));
    await Promise.all(inputs.map((i) => resolver.serviceFor(i)));
    for (const i of inputs) await resolver.resolve(i);
    const count = (n: string) =>
      client.calls.filter((c) => c.name === n).length;
    expect(count("ListInferenceProfilesCommand")).toBe(4);
    expect(count("ListTagsForResourceCommand")).toBe(2);
  });

  it("an unresolvable ARN comes back unchanged, so it normalises to `other` and the ARN is kept", async () => {
    const unknown = `${ACCT}:application-inference-profile/zzzzzzzzzzzz`;
    const resolver = createProfileResolver({ client: fakeBedrock() });
    const raw = await resolver.resolve(unknown);
    expect(raw).toBe(unknown);
    expect(normalizeModelId(raw)).toBe("other");
  });

  it("a provisioned-model ARN stays `other` with the ARN kept (Proposed collector amendments item 1)", async () => {
    const arn = `${ACCT}:provisioned-model/abcd1234efgh`;
    const raw = await createProfileResolver({ client: fakeBedrock() }).resolve(
      arn,
    );
    expect(raw).toBe(arn);
    expect(normalizeModelId(raw)).toBe("other");
  });
});

describe("T-CL25 profile resolver - serviceFor (Inference profile tag resolution)", () => {
  it.each([
    ["an application profile ARN", CHAT, "chat"],
    ["an application profile id", "3no6h1libami", "summarizer"],
    ["the translator profile", TRANSLATOR, "translator"],
  ])("%s takes the `service` tag", async (_class, input, service) => {
    expect(
      await createProfileResolver({ client: fakeBedrock() }).serviceFor(input),
    ).toBe(service);
  });

  it.each([
    ["a system profile id", "au.anthropic.claude-sonnet-4-6"],
    ["a bare model id", NOVA],
    [
      "an unknown application profile",
      `${ACCT}:application-inference-profile/zzzzzzzzzzzz`,
    ],
  ])("%s is `_untagged`", async (_class, input) => {
    expect(
      await createProfileResolver({ client: fakeBedrock() }).serviceFor(input),
    ).toBe("_untagged");
  });

  it("an application profile with no `service` tag is `_untagged`", async () => {
    const client = fakeBedrock(() => [{ key: "ManagedBy", value: "someone" }]);
    expect(await createProfileResolver({ client }).serviceFor(CHAT)).toBe(
      "_untagged",
    );
  });

  it("an empty `service` tag value is `_untagged`", async () => {
    const client = fakeBedrock(() => [{ key: "service", value: "" }]);
    expect(await createProfileResolver({ client }).serviceFor(CHAT)).toBe(
      "_untagged",
    );
  });

  it("reads the tags of the application profile ARN, not of a bare id", async () => {
    const client = fakeBedrock();
    await createProfileResolver({ client }).serviceFor("p43h8egegcot");
    const tag = client.calls.find(
      (c) => c.name === "ListTagsForResourceCommand",
    );
    expect(tag?.input.resourceARN).toBe(CHAT);
  });
});
