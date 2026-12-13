import {
  ListInferenceProfilesCommand,
  ListTagsForResourceCommand,
} from "@aws-sdk/client-bedrock";
import { z } from "zod";

import type { ModelResolver } from "../ports";
import { paged } from "./client";
import type { SdkClient } from "./client";

// Source: System Architecture - Ground-truth G4 (the modelId forms), Proposed
// collector amendments item 1 (resolved once per run; unresolvable stays
// `other` with the ARN kept) and Inference profile tag resolution.
const FOUNDATION_MARKER = "foundation-model/";
const APPLICATION_ARN = /:application-inference-profile\/([^/]+)$/;
const SYSTEM_ARN = /:inference-profile\/([^/]+)$/;
const APPLICATION_ID = /^[a-z0-9]{12}$/;
const REGION_PREFIXED_ID = /^(?:us|eu|apac|au|jp|ca|global|us-gov)\./;
export const UNTAGGED_SERVICE = "_untagged";

const ProfilePage = z.object({
  inferenceProfileSummaries: z
    .array(
      z.object({
        inferenceProfileId: z.string(),
        inferenceProfileArn: z.string(),
        models: z.array(z.object({ modelArn: z.string() })).default([]),
      }),
    )
    .default([]),
  nextToken: z.string().optional(),
});
const TagsResponse = z.object({
  tags: z.array(z.object({ key: z.string(), value: z.string() })).default([]),
});

type Profile = { arn: string; modelId: string | undefined };
type ProfileType = "SYSTEM_DEFINED" | "APPLICATION";

export function createProfileResolver({
  client,
}: {
  client: SdkClient;
}): ModelResolver & { serviceFor(modelIdOrArn: string): Promise<string> } {
  const lists = new Map<ProfileType, Promise<Map<string, Profile>>>();
  const tags = new Map<string, Promise<string>>();

  function profiles(type: ProfileType): Promise<Map<string, Profile>> {
    const known = lists.get(type);
    if (known) return known;
    const loading = (async () => {
      const byId = new Map<string, Profile>();
      for await (const page of paged(async (token) => {
        const parsed = ProfilePage.parse(
          await client.send(
            new ListInferenceProfilesCommand({
              typeEquals: type,
              ...(token ? { nextToken: token } : {}),
            }),
          ),
        );
        return { page: parsed, next: parsed.nextToken };
      })) {
        for (const summary of page.inferenceProfileSummaries) {
          const arn = summary.models[0]?.modelArn ?? "";
          const at = arn.indexOf(FOUNDATION_MARKER);
          byId.set(summary.inferenceProfileId, {
            arn: summary.inferenceProfileArn,
            modelId:
              at < 0 ? undefined : arn.slice(at + FOUNDATION_MARKER.length),
          });
        }
      }
      return byId;
    })();
    lists.set(type, loading);
    return loading;
  }

  type Target = { type: ProfileType; id: string } | undefined;
  function target(input: string): Target {
    const application = APPLICATION_ARN.exec(input)?.[1];
    if (application) return { type: "APPLICATION", id: application };
    const system = SYSTEM_ARN.exec(input)?.[1];
    if (system) return { type: "SYSTEM_DEFINED", id: system };
    if (APPLICATION_ID.test(input)) return { type: "APPLICATION", id: input };
    if (REGION_PREFIXED_ID.test(input)) {
      return { type: "SYSTEM_DEFINED", id: input };
    }
    return undefined;
  }

  async function profileOf(
    input: string,
  ): Promise<{ profile: Profile | undefined; type: ProfileType } | undefined> {
    const found = target(input);
    if (!found) return undefined;
    return {
      profile: (await profiles(found.type)).get(found.id),
      type: found.type,
    };
  }

  function readService(arn: string): Promise<string> {
    const known = tags.get(arn);
    if (known) return known;
    const loading = (async () => {
      const parsed = TagsResponse.parse(
        await client.send(new ListTagsForResourceCommand({ resourceARN: arn })),
      );
      const value = parsed.tags.find((tag) => tag.key === "service")?.value;
      return value ? value : UNTAGGED_SERVICE;
    })();
    tags.set(arn, loading);
    return loading;
  }

  return {
    async resolve(input) {
      const found = input.includes(FOUNDATION_MARKER)
        ? undefined
        : await profileOf(input);
      if (!found) {
        const at = input.indexOf(FOUNDATION_MARKER);
        return at < 0 ? input : input.slice(at + FOUNDATION_MARKER.length);
      }
      return found.profile?.modelId ?? input;
    },
    async serviceFor(input) {
      const found = await profileOf(input);
      if (!found || found.type !== "APPLICATION" || !found.profile) {
        return UNTAGGED_SERVICE;
      }
      return readService(found.profile.arn);
    },
  };
}
