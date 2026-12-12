# Test identity linking end to end (SSO session name → app user)

How to check, on your own machine, that Bedrock usage made under an AWS IAM
Identity Center session whose name is **not** an email (for example
`me-sso`) is counted as the usage of the app user who signs in to LLM Usage
Lens and LiteLLM with an email (for example `me@example.com`).

Sources: Access Control spec — *Canonical usage identity*, *Identity links*,
*Usage-identity mapping rules (D27)*, *Dev login*; LiteLLM spec — *Combined
usage and My usage (L6)*; [LiteLLM runbook](litellm-admin.md) §5, §8, §9b.

> All values below are placeholders. Never commit a real AWS account id
> (Rule 50.9): use `000000000000` in anything you write to the repository.

## 1. How the pieces fit

```mermaid
flowchart LR
  subgraph AWS
    CT["CloudTrail / invocation log<br/>arn:aws:sts::000000000000:assumed-role/<br/>AWSReservedSSO_AdministratorAccess_x/me-sso"]
  end
  CT -->|collector, canonicalUsageIdentity| R["DailyRollup.models[m].byUser<br/>key = the whole ARN (non-person)"]
  R --> A{"Alias on the identity<br/>me@example.com?"}
  A -- no --> U1["Cost by user: an ARN row<br/>My usage: $0 Bedrock"]
  A -- yes --> U2["My usage and Management → Users:<br/>Bedrock part includes the ARN"]
  L["LiteLLM user me@example.com<br/>(/user/daily/activity)"] -->|LiteLLM user link| C["Your combined usage =<br/>direct Bedrock + via LiteLLM"]
  U2 --> C
```

- `canonicalUsageIdentity()` (`packages/shared/src/usage-identity.ts`) takes
  the text after the last `/` or `:`. An email there is the person; anything
  else (here `me-sso`) keeps the **whole ARN** as a `non-person` key.
- A non-person key counts for a person only when it is in that person's
  `aliases[]` or `usageIdentities[]`, matched exactly (never fuzzy). Links show
  a person their own usage; they **never grant access**.
- The ARN, not the session name, is the key. It contains the account id and
  the permission-set role, so the same SSO user in another account or with
  another permission set is a **different key** and needs its own alias.
- **Cost by user** (`/dashboard/users`) lists Bedrock usage per raw usage key
  and does not merge aliases into a person: the ARN stays its own row. The
  merged view of one person is **My usage** (your own) and **Management →
  Users → the person** (global readers), where the *combined* card adds the
  person's LiteLLM spend.

### Which session name do you have?

Read it from the data, not from memory: the session name is the last segment
of the ARN in the invocation log or CloudTrail record. Your own SSO session's
ARN is the one AWS returns for your profile:

```bash
aws sts get-caller-identity --profile Sandbox-Admin --query Arn --output text
# arn:aws:sts::000000000000:assumed-role/AWSReservedSSO_AdministratorAccess_x/me-sso
```

To confirm it from the invocation log, find where logging goes, then group by
caller with Logs Insights (`filter-log-events` often returns empty pages):

```bash
GROUP=$(aws bedrock get-model-invocation-logging-configuration \
  --profile Sandbox-Admin --region ap-southeast-2 \
  --query 'loggingConfig.cloudWatchConfig.logGroupName' --output text)
QID=$(aws logs start-query --profile Sandbox-Admin --region ap-southeast-2 \
  --log-group-name "$GROUP" \
  --start-time $(( $(date +%s) - 3*86400 )) --end-time $(date +%s) \
  --query-string 'stats count(*) by identity.arn' --query queryId --output text)
sleep 5
aws logs get-query-results --profile Sandbox-Admin --region ap-southeast-2 \
  --query-id "$QID" --query 'results[][?field==`identity.arn`].value' --output text
```

`me-sso` and `me_sso` are different keys. Copy the ARN exactly as it appears.

### Alias or mapping rule?

A D27 mapping rule turns the session name into an email with a template, for
example pattern `{name}-sso` and template `{name}@example.com`, so `jane-sso`
suggests `jane@example.com`. That only works when the session name's stem is
the email's local part. When it is not (session `jdoe-sso`, email
`me@…`), a rule suggests the wrong address, so **add the alias by hand**
(step 5).

## 2. Fixed defect: AK1 (2026-12-12)

Before fix AK1 (commit `dc9a269`, on `main` from `6e20c77`), an alias whose
ARN has capitals counted as `$0` on My usage and in the combined figure:
aliases are stored lower-cased, but the rollup key kept its case. Every IAM
Identity Center ARN has capitals (`AWSReservedSSO_…`). The comparison now
ignores case (Access Control spec — *Canonical usage identity*, fix AK1).
Pull `main` and restart `pnpm dev` before step 6 if you see `$0`.

## 3. Prerequisites

- The repo installed (`corepack pnpm install`) and Docker running.
- LiteLLM running locally on `http://localhost:4000` (v1.111.1, see the
  [LiteLLM runbook](litellm-admin.md)), with:
  - a LiteLLM user whose `user_email` is your email, with some spend in the
    last 7 days (make a few requests through LiteLLM with a key of that user);
  - the dashboard service key (runbook §2, `allowed_routes` from §3).

## 4. Start the dashboard on DynamoDB Local

```bash
# DynamoDB Local (from the host)
docker compose -f .devcontainer/docker-compose.yml up -d dynamodb-local
pnpm db:create-table
pnpm db:seed            # 5 accounts, 30 days of rollups ending today (UTC)

# Dashboard environment
cp apps/dashboard/.env.example apps/dashboard/.env   # if you have none yet
```

In `apps/dashboard/.env.local` (gitignored; never commit it):

```dotenv
APP_ENV=dev
AUTH_DEV_LOGIN=true                     # no Entra variables set
LITELLM_ALLOWED_HOSTS=localhost:4000
LITELLM_SERVICE_KEY=<the dashboard service key from LiteLLM>
```

### Demo data: your identity and an SSO ARN in the rollups

The collector does not write real data locally yet (CL4), so put your ARN
into the seeded rollups by hand. Save this as `temp/sso-link-demo.ts`
(`temp/` is gitignored). It uses `scripts/lib/dynamodb-local.ts`, which
refuses any endpoint that is not DynamoDB Local.

<details>
<summary><code>temp/sso-link-demo.ts</code></summary>

```ts
import { PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

import {
  createScriptClient,
  createScriptDocClient,
  log,
  resolveTarget,
} from "../scripts/lib/dynamodb-local";

const EMAIL = process.env.DEMO_EMAIL ?? "me@example.com";
const ARN =
  process.env.DEMO_ARN ??
  "arn:aws:sts::000000000000:assumed-role/AWSReservedSSO_AdministratorAccess_0000000000000000/me-sso";
const OID = "local-demo-me";
const DAYS = 7;

async function main(): Promise<void> {
  const target = resolveTarget();
  const client = createScriptClient(target);
  const doc = createScriptDocClient(client);
  try {
    // 1. A stored identity, so the dev login can sign in as EMAIL.
    await doc.send(
      new PutCommand({
        TableName: target.tableName,
        Item: {
          PK: `IDENT#${OID}`,
          SK: "META",
          gsi1pk: "IDENTS",
          gsi1sk: `IDENT#${OID}`,
          oid: OID,
          tid: "local",
          email: EMAIL.toLowerCase(),
          displayName: EMAIL,
          lastSignInAt: new Date().toISOString(),
          lastSeenRoles: ["internal-admin"],
          authMethod: "entra",
          version: 1,
        },
      }),
    );
    log(`Identity ${OID} <${EMAIL}> written`);

    // 2. Move one seeded user's byUser entry to the SSO ARN on the last DAYS
    //    days of one account. A move keeps every rollup's sums unchanged.
    const scan = await doc.send(
      new ScanCommand({
        TableName: target.tableName,
        FilterExpression: "begins_with(SK, :d)",
        ExpressionAttributeValues: { ":d": "DAILY#" },
      }),
    );
    const rollups = (scan.Items ?? []).sort((a, b) =>
      `${a.PK}${a.SK}`.localeCompare(`${b.PK}${b.SK}`),
    );
    const accountPk = rollups[0]?.PK as string | undefined;
    if (!accountPk) throw new Error("No rollups: run pnpm db:seed first");
    const recent = rollups
      .filter((r) => r.PK === accountPk)
      .sort((a, b) => String(b.SK).localeCompare(String(a.SK)))
      .slice(0, DAYS);

    let moved = 0;
    for (const rollup of recent) {
      const models = (rollup.models ?? {}) as Record<
        string,
        { byUser?: Record<string, unknown> }
      >;
      for (const [model, entry] of Object.entries(models)) {
        const byUser = entry.byUser ?? {};
        if (ARN in byUser) continue;
        const from = Object.keys(byUser).sort()[0];
        if (!from) continue;
        await doc.send(
          new UpdateCommand({
            TableName: target.tableName,
            Key: { PK: rollup.PK, SK: rollup.SK },
            UpdateExpression:
              "SET models.#m.byUser.#to = models.#m.byUser.#from REMOVE models.#m.byUser.#from",
            ExpressionAttributeNames: { "#m": model, "#to": ARN, "#from": from },
          }),
        );
        moved += 1;
        log(`${rollup.PK} ${rollup.SK} ${model}: ${from} -> SSO ARN`);
      }
    }
    log(`Moved ${moved} byUser entries to the SSO ARN on ${accountPk}`);
  } finally {
    client.destroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `sso-link-demo failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
```

</details>

Run it with your email and your ARN (the real account id is fine here: it
goes only into DynamoDB Local, never into a file you commit):

```bash
DEMO_EMAIL='me@example.com' \
DEMO_ARN='arn:aws:sts::000000000000:assumed-role/AWSReservedSSO_AdministratorAccess_x/me-sso' \
pnpm exec tsx temp/sso-link-demo.ts
# … ACCT#000000000001 DAILY#2026-12-12 claude-sonnet: payments-user01@company.com -> SSO ARN
# Moved 17 byUser entries to the SSO ARN on ACCT#000000000001
```

It moves the first seeded user's entry (`payments-user01@company.com` in the
default seed) of account `000000000001` to your ARN for the last 7 days, so
the totals do not change; only the attribution does.

Then start the app:

```bash
pnpm dev      # http://localhost:3000
```

## 5. Link, as an admin (Local Developer)

Sign in with **Local developer**, the identity field **empty** and role
`internal-admin`. Use this admin session for the links: the LiteLLM user link
is never allowed on your own identity (`403`), so you cannot link yourself
while signed in as yourself.

1. **Before (baseline).** *Usage → Cost by user*, last 7 days: a row whose
   user is your full ARN. Note its cost.
2. **Alias.** *Settings → Access → Identities → Identity links*: choose your
   person (`me@example.com`), add the ARN under **Aliases** exactly as in the
   log, save. A second save of the same key elsewhere returns `409` (one owner
   per key).
3. **LiteLLM connection.** *Settings → LiteLLM*: base URL
   `http://localhost:4000`, click **Save** (it tests and stores the URL; the
   note "Not saved yet" disappears). *Test connection* alone stores nothing,
   and the LiteLLM pages then say "LiteLLM not configured": configured means
   `LITELLM_SERVICE_KEY` is set **and** a connection is saved (LiteLLM spec
   LD37, `isLiteLLMConfigured`).
4. **LiteLLM user link.** Either *Management → Users → Sync from LiteLLM*
   (an exact email match links without a click per person), or *Management →
   LiteLLM → LiteLLM users*: the row with your email shows the match; click
   **Link** and confirm the dialog.
5. **Gateway (optional locally).** *Settings → LiteLLM → Gateway*. With
   nothing configured, admins see "gateway not configured — totals may double
   count" and the combined figure is still shown to them; a viewer or lead
   would not see it. See section 7 before you set it with real data.

## 6. Check, as yourself

Sign out, then sign in with **Local developer** and type your email in the
identity field (the stored identity from the demo script, role
`internal-admin`).

| Check | Where | Expected |
|---|---|---|
| Your keys | open `/api/me` | `usageIdentities` lists your email and the ARN (lower-cased) |
| Bedrock part | *My usage*, last 7 days | the cost noted in step 5.1 (`$0` means a build without fix AK1, §2) |
| Combined | *My usage → Your combined usage* | Direct Bedrock (as above) · Via LiteLLM (your LiteLLM spend for the same UTC days); total = the sum |
| Person view | as the admin: *Management → Users → you* | the same combined figure |
| Cost by user | *Usage → Cost by user* | unchanged: the ARN is still its own row (per raw key, Bedrock only) |

Dates are UTC days on both sides (Rule 20.1), so LiteLLM spend made after
00:00 UTC appears on the next day.

## 7. With real data (after CL4 and the collector)

The linking steps are the same; only the data source changes: the collector
writes the ARN into `byUser` from CloudTrail. Two things to settle first:

- **LiteLLM's own Bedrock calls.** If your local LiteLLM calls Bedrock with
  your SSO profile, those calls carry **your** ARN too, so your direct Bedrock
  figure and your LiteLLM spend count them twice. Give LiteLLM its own IAM
  role (or profile) so its calls have a different ARN, then add that role name
  as an **IAM role** principal in *Settings → LiteLLM → Gateway* (runbook §8).
  Do not add your own ARN as a gateway principal: it would also remove your
  direct usage.
- **More than one ARN.** Each account and permission set you use gives a new
  ARN; add each as an alias.

## 8. Clean up

```bash
pnpm db:seed:empty && pnpm db:seed   # resets the local table to the default seed
rm temp/sso-link-demo.ts
```
