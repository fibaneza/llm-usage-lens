import { z } from "zod";

// Source: docs/specs/2026-11-10-platform.md — "Inputs". Context is parsed
// fail-closed: any missing or invalid value throws before a stack is built.

export const AppEnvSchema = z.enum(["dev", "prod"]);
export type AppEnv = z.infer<typeof AppEnvSchema>;

export function ssmPrefix(env: AppEnv): string {
  return `/llm-usage-lens/${env}`;
}

const list = (min: number) =>
  z.preprocess(
    (v) =>
      typeof v === "string"
        ? v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : v,
    z.array(z.string().min(1)).min(min),
  );

const CidrSchema = z.string().refine((c) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(c);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  const prefix = m[5] ?? "";
  // Prefix >= 8 keeps any "open to the world" range (including split halves) out.
  return (
    octets.every((o) => o <= 255) &&
    !prefix.startsWith("0") &&
    Number(prefix) >= 8 &&
    Number(prefix) <= 32
  );
}, "company CIDR must be an IPv4 CIDR block with a /8 to /32 prefix");

const PrioritySchema = z.preprocess(
  (v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v),
  z.number().int().min(1).max(50000),
);

const BaseSchema = z
  .object({
    env: AppEnvSchema,
    account: z.string().regex(/^\d{12}$/),
    vpcId: z.string().regex(/^vpc-[0-9a-f]+$/),
    availabilityZones: list(1),
    privateSubnetIds: list(2),
    certificateArn: z.string().startsWith("arn:aws:acm:"),
    dashboardHostname: z.string().min(1),
    alarmTopicArn: z.string().startsWith("arn:aws:sns:"),
    // Entra is an optional pair; both absent is Pre-SSO mode and needs the
    // master user (Access Control spec — "Pre-SSO mode").
    entraClientId: z.string().min(1).optional(),
    entraIssuer: z
      .url()
      .refine((u) => u.startsWith("https://"), "entraIssuer must be https")
      .optional(),
    githubRepository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    imageTag: z.string().min(1).default("latest"),
    // Optional break-glass master user name (Access Control spec — "Sign-in
    // methods"); the hash is a hand-managed SSM SecureString.
    masterUsername: z.string().min(1).max(64).optional(),
    // Platform spec — "Inputs": principals allowed past the table resource
    // policy, and the DynamoDB gateway endpoint the task role is bound to.
    opsRoleArn: z
      .string()
      .regex(/^arn:aws:iam::\d{12}:role\/.+/)
      .optional(),
    dynamodbVpcEndpointId: z
      .string()
      .regex(/^vpce-[0-9a-f]+$/)
      .optional(),
    // Platform spec — "Inputs": non-secret LiteLLM gateway host allowlist
    // (container environment LITELLM_ALLOWED_HOSTS); unset omits it.
    litellmAllowedHosts: z.string().min(1).optional(),
    // Platform spec - Base path (BP-D2, Q2): optional prefix the image was built
    // with. Same format as parseBasePath in apps/dashboard/lib/base-path.ts;
    // infra does not import the app, so the check is repeated here. It only
    // derives the health path and the app URLs; the listener rule stays
    // host-based.
    basePath: z
      .string()
      .regex(/^(\/[a-z0-9-]+)*$/)
      .default(""),
    // Platform spec - Inputs (unit SYNC2): an EventBridge Scheduler expression
    // for the LiteLLM user sync; absent or "off" creates nothing. No default.
    litellmUserSyncSchedule: z
      .union([
        z.literal("off"),
        z.string().regex(/^(cron|rate|at)\(.+\)$/, {
          message:
            "litellmUserSyncSchedule must be off or a cron(...), rate(...) or at(...) expression",
        }),
      ])
      .optional(),
    // Platform spec - Inputs (unit CL5; amended unit SC1, SC-D6 to SC-D8): the
    // collector's Cost Explorer role in the management account and its
    // CloudTrail Lake event data store, each optional on its own; with
    // neither, collectorEnabled=true still builds the CollectorStack. The store id enters
    // the Lake query text, so it is limited to letters, digits, "-" and "_"
    // (the collector's loadConfig applies the same pattern).
    costExplorerRoleArn: z
      .string()
      .regex(/^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/)
      .optional(),
    eventDataStoreId: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    collectorEnabled: z.enum(["true", "false"]).optional(),
    // CR-D7: the collector's DAILY_ROLLUP_RETENTION_DAYS; an integer 30 to
    // 3650 (context values arrive as strings).
    rollupRetentionDays: z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.number().int().min(30).max(3650))
      .optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.entraClientId === undefined) !== (v.entraIssuer === undefined)) {
      ctx.addIssue({
        code: "custom",
        message:
          "entraClientId and entraIssuer must be set together or not at all",
      });
    }
    if (
      v.collectorEnabled === "false" &&
      (v.costExplorerRoleArn !== undefined || v.eventDataStoreId !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "collectorEnabled=false cannot be combined with costExplorerRoleArn or eventDataStoreId",
      });
    }
    if (v.entraClientId === undefined && v.masterUsername === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "masterUsername is required when the Entra inputs are absent",
      });
    }
  });

const ImportSchema = z.object({
  listenerArn: z.string().startsWith("arn:aws:elasticloadbalancing:"),
  listenerRulePriority: PrioritySchema,
  albSecurityGroupId: z.string().regex(/^sg-[0-9a-f]+$/),
});

const CreateSchema = z.object({
  companyCidrs: list(1).pipe(z.array(CidrSchema)),
});

export type CollectorInputs = {
  costExplorerRoleArn?: string;
  eventDataStoreId?: string;
  rollupRetentionDays?: number;
};

export type AppInputs = z.infer<typeof BaseSchema> & {
  collector?: CollectorInputs;
  loadBalancer:
    | {
        mode: "import";
        listenerArn: string;
        listenerRulePriority: number;
        albSecurityGroupId: string;
      }
    | { mode: "create"; companyCidrs: string[] };
};

export function parseAppInputs(context: Record<string, unknown>): AppInputs {
  const optionalKeys = [
    "entraClientId",
    "entraIssuer",
    "masterUsername",
    "opsRoleArn",
    "dynamodbVpcEndpointId",
    "litellmAllowedHosts",
    "litellmUserSyncSchedule",
    "costExplorerRoleArn",
    "eventDataStoreId",
    "collectorEnabled",
    "rollupRetentionDays",
  ];
  const cleaned = Object.fromEntries(
    Object.entries(context).filter(
      ([k, v]) => !(optionalKeys.includes(k) && v === ""),
    ),
  );
  const base = BaseSchema.parse(cleaned);
  if (base.availabilityZones.length !== base.privateSubnetIds.length) {
    throw new Error(
      "availabilityZones and privateSubnetIds must have the same length",
    );
  }
  const loadBalancer =
    context.listenerArn !== undefined
      ? ({ mode: "import", ...ImportSchema.parse(cleaned) } as const)
      : ({ mode: "create", ...CreateSchema.parse(cleaned) } as const);
  const collector: CollectorInputs | undefined =
    base.collectorEnabled === "true" ||
    base.costExplorerRoleArn !== undefined ||
    base.eventDataStoreId !== undefined ||
    base.rollupRetentionDays !== undefined
      ? {
          ...(base.costExplorerRoleArn !== undefined
            ? { costExplorerRoleArn: base.costExplorerRoleArn }
            : {}),
          ...(base.eventDataStoreId !== undefined
            ? { eventDataStoreId: base.eventDataStoreId }
            : {}),
          ...(base.rollupRetentionDays !== undefined
            ? { rollupRetentionDays: base.rollupRetentionDays }
            : {}),
        }
      : undefined;
  return { ...base, loadBalancer, ...(collector ? { collector } : {}) };
}
