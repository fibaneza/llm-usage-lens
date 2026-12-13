# Collector capture runbook (unblocks CL4)

Unit CL4 writes the collector's source adapters against **real answers**
from the bedrock-simulator sandbox account (System Architecture —
*Captured data*, *Ground-truth checks*). This guide is the user-run part:
generate traffic, wait for Cost Explorer, run the read-only capture tool,
check the sanitised copy, hand it over. Everything here is a **user action**
with the user's own SSO session; no Claude session holds AWS credentials.

## Why a thread cannot do this instead

CL4's Verify checklist (implementation-phases — *Round 5*) needs facts only a
real account can give, and that no documented sample answers:

| Needed for CL4 | Why sample payloads from the AWS docs are not enough |
|---|---|
| G1, G2: are `InvokeModel` / `Converse` in CloudTrail, with token counts? | Depends on the org trail's data-event selectors; docs show shapes, not this account's set-up. If G2 is "no", CL4 stops and the spec changes |
| G4, G8: where the inference-profile ARN sits, what `ModelId` CloudWatch reports for a `us.*` profile call | Not documented to the field level |
| G5, G6: the exact Cost Explorer `SERVICE` and `USAGE_TYPE` strings (Marketplace billing of Claude) | Only a bill shows them; a wrong filter silently drops Claude cost |
| The Cost Explorer lag | Measured, not assumed (*Two-Day Refresh Strategy*) |

Writing adapters against invented fixtures would pass tests and fail on the
first live run, so this stays the user's step.

## The flow

```mermaid
sequenceDiagram
    autonumber
    actor U as You (SSO profile)
    participant GH as GitHub Actions
    participant SB as Sandbox account (ap-southeast-2)
    participant T as temp/capture-YYYYMMDD
    participant C as Claude thread (CL4)

    U->>SB: 0. Pre-flight: data events on, models enabled, log group known
    U->>GH: 1. Day D: bedrock-simulator-run.yml (twice, hours apart)
    GH->>SB: InvokeModel / Converse traffic
    U->>GH: 2. Day D+1: run again (second UTC day)
    Note over SB: Cost Explorer needs ~24 h
    U->>SB: 3. Day D+2: pnpm capture (read-only calls)
    SB-->>T: raw/*.json + sanitised/*.json + manifest.json
    U->>SB: 4. Day D+3: second capture (measures the CE lag)
    U->>T: 5. Review sanitised/ (grep checks below)
    U->>C: 6. Hand over sanitised/ only
    C->>C: CL4 test-first, G1-G9 table filled in
```

## Which profile (`Sandbox-Admin`, not `Management-Admin`)

*(2026-12-11, user: capture with the existing `Sandbox-Admin` profile.)* Use
`Management-Admin` only for the org-trail check in §0. Do not run `pnpm
capture` with `--profile Management-Admin`:

| What the tool reads | As Management-Admin | As Sandbox-Admin |
|---|---|---|
| Cost Explorer (`ce-*`) | The **whole organisation's** bill: every service, every account, unfiltered. Amounts and service names survive sanitising; only ids are replaced, and the third and later accounts all merge into `000000000000`. Not safe to commit, and the per-account rows are wrong | The sandbox account's own cost only, with the same `SERVICE` and `USAGE_TYPE` strings the collector will see |
| CloudWatch, CloudTrail `LookupEvents`, invocation logs, inference profiles | The **management** account's own Bedrock activity, not the simulator's: likely empty, so G1, G2, G4 and G8 would read "absent" for the wrong reason | The simulator's traffic |
| CloudTrail Lake (`--event-data-store`) | An org store spans every account and real users, and bills per GB scanned | Leave it out (Q-56-3: no Lake store) |

The tool makes read calls only, so neither way creates Bedrock charges; Cost
Explorer bills about USD 0.01 per API page.

**Profile:** the existing `Sandbox-Admin` SSO profile signs in to the sandbox
account directly (user, 2026-12-11), so no new profile is needed:

```bash
aws sso login --profile Sandbox-Admin
aws sts get-caller-identity --profile Sandbox-Admin   # Account must be the sandbox id
```

Then use `--profile Sandbox-Admin` in step 3. Keep `Management-Admin` for the
one pre-flight check that lives in the management account (the org trail's
Bedrock data events, §0). If member accounts cannot open Cost Explorer in
your organisation (management account setting), say so in the thread: the
`ce-*` files then come from a management run filtered to the sandbox account,
which needs a small change to the tool first.

## Region: `ap-southeast-2` (2026-12-11)

The simulator now runs in **`ap-southeast-2`** (Sydney): Bedrock is blocked
at account level in `us-east-1` for the sandbox (deploy thread, 2026-12-11).
This is the move Q-56-4 expected before the first live check, and it matches
`COLLECTOR_REGION`, so the fixtures become Sydney answers. Cost Explorer is
still called in `us-east-1` by the tool itself (Rule 50.7). The GitHub
`bedrock-simulator-run/deploy/destroy` workflows still target `us-east-1`:
use the local deploy and the direct Lambda invoke below until they move.

Deploy notes learned on the way:

- New Claude models need an AWS Marketplace agreement before the first call:
  `aws bedrock list-foundation-model-agreement-offers --model-id <id>` gives
  the offer token, then `aws bedrock create-foundation-model-agreement
  --model-id <id> --offer-token <token>` (per account and region).
- A deleted S3 bucket's name stays reserved for a while, so a redeploy into
  another region can fail on the invocation-log bucket name until it frees.

Run timeline for this capture: first 10-call run 2026-12-11 05:29 UTC; the
second after 00:00 UTC on 2026-12-12; capture on 2026-12-13 (UTC) with
`--days 2`, so the window is 11 and 12 December.

## 0. Pre-flight (once)

Run each in the **sandbox** account unless the line says otherwise.

- [ ] SSO session: `aws sso login --profile Sandbox-Admin`; check with
      `aws sts get-caller-identity --profile Sandbox-Admin`.
- [ ] The simulator is deployed and its smoke test passes
      ([bedrock-simulator.md](bedrock-simulator.md) — *Post-deploy verification*).
- [ ] **Bedrock data events in the org trail** (management account) —
      [bedrock-simulator.md](bedrock-simulator.md) §6. Without them G1 reads
      "absent" for the wrong reason. Note the trail's **event data store id**
      if CloudTrail Lake is set up (the id only, not the ARN).
- [ ] **Model invocation logging** to CloudWatch Logs. The simulator stack
      creates the group `/aws/bedrock/invocation-logs/bedrock-simulator`
      (`tools/bedrock-simulator/template.yaml`, 7-day retention: capture within
      7 days of the runs). Confirm logging is on and points there:

      ```bash
      aws bedrock get-model-invocation-logging-configuration \
        --region ap-southeast-2 --profile Sandbox-Admin \
        --query 'loggingConfig.cloudWatchConfig.logGroupName' --output text
      ```

      A name prints: use it for `--log-group`. `None` or an empty answer:
      logging is off or goes to S3 only. Then **leave `--log-group` out**; the
      tool accepts that and skips the log file. Only G9 (the invocation-log
      record shape, kept for a later evaluation) stays open; G1 to G8 come from
      Cost Explorer, CloudWatch and CloudTrail and are unaffected.
- [ ] Repo up to date and installed: `git pull && pnpm install`.

## 0a. Deploy the simulator (if `list-stacks` shows none)

*(2026-12-11: no simulator stack exists. The June deploys through GitHub
Actions created the stack but failed post-deploy verification, and the
destroy workflow then removed it; the job logs have expired (HTTP 410), so
which check failed is unknown. Nothing in the repo is known to be broken.)*

Local deploy with `bootstrap.sh`, as `Sandbox-Admin` (needs `aws`, `sam`,
`pnpm`):

```bash
cd tools/bedrock-simulator
cp .bootstrap.env.example .bootstrap.env     # gitignored; never commit
# edit: PROFILE="Sandbox-Admin", ACCOUNT_ID=<sandbox id>, GITHUB_OWNER=fibaneza,
#       BUDGET_EMAIL=<your email>
./bootstrap.sh
```

Then confirm the stack is healthy, read-only (the same checks the deploy
workflow's verification runs; paste any failure into the thread):

```bash
S="--profile Sandbox-Admin --region ap-southeast-2"
aws cloudformation describe-stacks --stack-name bedrock-simulator $S \
  --query 'Stacks[0].[StackStatus, Outputs[?OutputKey==`SimulatorLambdaName`].OutputValue|[0]]' --output text
aws bedrock get-model-invocation-logging-configuration $S \
  --query 'loggingConfig.[s3Config.bucketName, cloudWatchConfig.logGroupName]' --output text
```

Confirm the SNS budget subscription email. Generate traffic by invoking the
Lambda directly (the run workflow needs the CI deployer role):

```bash
FN=$(aws cloudformation describe-stacks --stack-name bedrock-simulator $S \
  --query 'Stacks[0].Outputs[?OutputKey==`SimulatorLambdaName`].OutputValue' --output text)
aws lambda invoke --function-name "$FN" $S --cli-binary-format raw-in-base64-out \
  --payload '{"totalCalls":10,"guardrailRatio":0.2,"models":["claude-opus","claude-sonnet","claude-haiku","other"],"services":["chat","summarizer","translator"],"users":["engineering","research","marketing"]}' \
  /tmp/sim-response.json && jq .summary /tmp/sim-response.json
```

## 1-2. Generate traffic on two UTC days

*While the workflows target `us-east-1`, generate the traffic with the direct
Lambda invoke in §0a instead of the `gh workflow run` lines below.*

The capture window is the last `--days` **full UTC days**, ending at the start
of today. Run on two UTC days so the `costFinalized` and two-day refresh paths
both have data (amended 2026-12-13, CL4: the collector now refreshes three UTC days, and yesterday is finalised only once Cost Explorer has caught up). Sydney is UTC+11 in December, so "UTC day D" starts at 11:00
AEDT.

```bash
# Day D (UTC), twice, a few hours apart
gh workflow run bedrock-simulator-run.yml -f totalCalls=10 -f guardrailRatio=0.2
# Day D+1 (UTC), once more
gh workflow run bedrock-simulator-run.yml -f totalCalls=10 -f guardrailRatio=0.2
```

Keep each run's artifact (`summary`, per-call tokens): it is the ground truth
the adapters are checked against. Cost: a few cents per run at the defaults
([bedrock-simulator spec](../specs/2026-05-24-bedrock-simulator.md) —
*Cost expectations*).

## 3. Capture (Day D+2 or later, UTC)

```bash
pnpm --filter @llm-usage-lens/collector capture \
  --profile Sandbox-Admin \
  --region ap-southeast-2 \
  --days 2 \
  --out "$PWD/temp/capture-$(date -u +%Y%m%d)" \
  --log-group /aws/bedrock/invocation-logs/bedrock-simulator \
  --event-data-store <eds-id>          # omit if there is no Lake store (Q-56-3)
```

- `--out` must be under the repo's `temp/` (gitignored) or an absolute path
  outside the repo; the tool refuses anything else.
- The terminal prints only the file count; on a failure only the error name
  (an AWS message can carry an ARN). An `AccessDenied` names the call: give
  your permission set the read action listed in System Architecture —
  *Captured data* and re-run.
- Output: `raw/` (**never** leaves `temp/`), `sanitised/`, `manifest.json`.

## 4. Second capture one day later (Cost Explorer lag)

Repeat step 3 on Day D+3 into a new folder (`--days 3`). Comparing the two
`ce-*` files shows when Day D+1's cost appeared and when it stopped changing,
which is the lag CL4 must record.

## 5. Check the sanitised copy before it leaves your machine

The sanitiser fails closed, but you are capturing a real account, so check:

```bash
cd temp/capture-<date>/sanitised
# 12-digit ids other than the documentation placeholders: expect no output
grep -rEo '(^|[^0-9])[0-9]{12}([^0-9]|$)' . | grep -vE '123456789012|111122223333|000000000000'
# real emails: expect only userN@example.com
grep -rEo '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' . | grep -v '@example.com'
# key material: expect no output
grep -rE 'AKIA|ASIA|Bearer ' .
# prompt text: spot-check that bodies read [removed]
grep -rc '\[removed\]' . | head
```

Any hit: do **not** hand it over; tell the thread which file and pattern (not
the value) so the sanitiser gets a test and a fix first.

## 6. Hand over

Either works; only `sanitised/` and `manifest.json` move:

- **Preferred:** tell the CL4 thread the folder path on your computer; it
  copies `sanitised/` and `manifest.json` into
  `apps/collector/test/fixtures/captured/` and nothing else.
- **Or:** copy them there yourself and commit
  (`test(collector): cl4 - sanitised simulator capture`).

Also paste the simulator run summaries (step 1-2) into the thread.

## What CL4 then does

Test-first against the fixtures: T-CL21–T-CL27, the G1–G9 answers written
into System Architecture — *Ground-truth checks* (each replaces an
"unverified" line), the measured Cost Explorer lag, and the *finalised day
with no Cost Explorer row* proposal built or amended. If **G2 is "no"**
(CloudTrail has no token counts), CL4 stops after the report: the attribution
source becomes a spec change and a user decision.
