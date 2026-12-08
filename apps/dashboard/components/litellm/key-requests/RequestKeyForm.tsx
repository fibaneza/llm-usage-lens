"use client";

import { CreateKeyRequestResponseSchema } from "@llm-usage-lens/shared";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiRequestError, mutateApi } from "@/lib/query/fetch-api";

import { FormDialog } from "../team/write-parts";
import { ReasonField } from "./ReasonField";
import { KEY_REQUESTS_PATH } from "./use-key-requests";

const optionalNumber = (text: string) =>
  text.trim() === "" ? undefined : Number(text);

// Source: LiteLLM spec -- "Key requests (L7)" flow 1. Only the filled fields
// are sent; the server checks them against the team and the ceiling.
export function RequestKeyForm({
  teams,
  onCreated,
}: {
  teams: ReadonlyArray<{ teamId: string; teamName: string }>;
  onCreated: () => void;
}) {
  const [teamId, setTeamId] = useState("");
  const [models, setModels] = useState("");
  const [maxBudget, setMaxBudget] = useState("");
  const [duration, setDuration] = useState("");
  const [rpm, setRpm] = useState("");
  const [tpm, setTpm] = useState("");
  const [expiry, setExpiry] = useState("");
  const [alias, setAlias] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const modelList = models
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m !== "");
  const chosenTeam = teamId || teams[0]?.teamId || "";

  async function submit(): Promise<boolean> {
    const body = {
      teamId: chosenTeam,
      models: modelList,
      ...(maxBudget.trim() === "" ? {} : { maxBudget: Number(maxBudget) }),
      ...(duration.trim() === "" ? {} : { budgetDuration: duration.trim() }),
      ...(optionalNumber(rpm) === undefined
        ? {}
        : { rpmLimit: optionalNumber(rpm) }),
      ...(optionalNumber(tpm) === undefined
        ? {}
        : { tpmLimit: optionalNumber(tpm) }),
      expiryDays: Number(expiry),
      ...(alias.trim() === "" ? {} : { alias: alias.trim() }),
      ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
    };
    setError(null);
    setPending(true);
    try {
      await mutateApi(
        KEY_REQUESTS_PATH,
        "POST",
        body,
        CreateKeyRequestResponseSchema,
      );
      setModels("");
      setMaxBudget("");
      setDuration("");
      setRpm("");
      setTpm("");
      setExpiry("");
      setAlias("");
      setReason("");
      onCreated();
      return true;
    } catch (caught) {
      setError(
        caught instanceof ApiRequestError
          ? caught.message
          : "The request could not be sent. Try again.",
      );
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      label="Request a key"
      text="Request a key"
      title="Request a key"
      description="Ask your team lead for a key with these settings."
      submitLabel="Send request"
      canSubmit={modelList.length > 0 && expiry.trim() !== ""}
      pending={pending}
      error={error}
      onOpen={() => setError(null)}
      onSubmit={submit}
    >
      {teams.length > 1 ? (
        <label className="grid gap-1 text-sm font-medium">
          Team
          <NativeSelect
            aria-label="Team"
            value={chosenTeam}
            onChange={(e) => setTeamId(e.target.value)}
          >
            {teams.map((t) => (
              <option key={t.teamId} value={t.teamId}>
                {t.teamName}
              </option>
            ))}
          </NativeSelect>
        </label>
      ) : null}
      <label className="grid gap-1 text-sm font-medium">
        Models (comma-separated)
        <Input value={models} onChange={(e) => setModels(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Max budget (USD, optional)
        <Input
          type="number"
          min={0}
          step="any"
          value={maxBudget}
          onChange={(e) => setMaxBudget(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Budget duration (optional, for example 30d)
        <Input value={duration} onChange={(e) => setDuration(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Requests per minute (optional)
        <Input
          type="number"
          min={0}
          step={1}
          value={rpm}
          onChange={(e) => setRpm(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Tokens per minute (optional)
        <Input
          type="number"
          min={0}
          step={1}
          value={tpm}
          onChange={(e) => setTpm(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Expiry (days)
        <Input
          type="number"
          min={1}
          max={365}
          step={1}
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Alias (optional)
        <Input value={alias} onChange={(e) => setAlias(e.target.value)} />
      </label>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
