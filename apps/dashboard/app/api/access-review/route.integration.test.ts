import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { putIdentityLink } from "@/lib/data/access/identity-links";
import { signInAs } from "@/test/fixtures/scope-fixtures";
import { ctxAt, ok } from "@/test/support/access-test-support";
import {
  clearTable,
  ensureTestTable,
  putRaw,
} from "@/test/support/test-support";

import { GET } from "./route";

// Sources: implementation-phases - SV1, SV-D1 / T-SV1-1 (the `litellmLink`
// column carries the identity's LiteLLM user id; pending LiteLLM links are
// appended as rows of their own with their stale flag; the CSV goes through
// lib/csv.ts toCsv); Access Control - "Access review" (CSV columns, pending
// links stale after 30 days, T-SY6); LiteLLM spec LT46 (formula-like cells are
// neutralised). The 401, 403, no-store and audit cases are the shared
// route-contract suite's (Rule 60.23). The layout of a pending row beyond
// "own record, link id in litellmLink, flags carry stale" is not pinned.
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", async () => {
  const mod = await import("@/test/fakes/next-cache-fake");
  return mod.passThroughNextCache;
});

const OID_LINKED = "00000000-0000-4000-8000-0000000000a1";
const OID_PLAIN = "00000000-0000-4000-8000-0000000000a2";

// RFC 4180 reader: quoted fields, doubled quotes, CRLF records.
function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"' && text.charAt(i + 1) === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text.charAt(i + 1) === "\n") i += 1;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  return records;
}

const NOW = new Date();
const daysAgo = (d: number) =>
  new Date(NOW.getTime() - d * 86_400_000).toISOString();

const seedIdentity = (oid: string, displayName: string, email: string) =>
  putRaw({
    PK: `IDENT#${oid}`,
    SK: "META",
    gsi1pk: "IDENTS",
    gsi1sk: `IDENT#${oid}`,
    oid,
    tid: "00000000-0000-4000-8000-0000000000ff",
    lastSignInAt: daysAgo(1),
    lastSeenRoles: ["internal-viewer"],
    authMethod: "entra",
    version: 1,
    email,
    displayName,
  });

const seedPending = (key: string, litellmUserId: string, createdAt: string) =>
  putRaw({
    PK: `PENDING#${key}`,
    SK: "LITELLMLINK",
    gsi1pk: "PENDINGLITELLMLINKS",
    gsi1sk: `PENDING#${key}`,
    emailOrOid: key,
    litellmUserId,
    source: "sync",
    version: 1,
    createdAt,
    createdBy: "system",
    lastValidatedAt: createdAt,
  });

async function exportCsv() {
  signInAs("admin");
  const res = await GET(new Request("http://localhost/api/access-review"), {
    params: Promise.resolve({}),
  });
  expect(res.status).toBe(200);
  const [header = [], ...records] = parseCsv(await res.text());
  const col = (name: string) => header.indexOf(name);
  return { header, records, col };
}

beforeAll(ensureTestTable);
beforeEach(async () => {
  await clearTable();
  await seedIdentity(OID_LINKED, "Linked Person", "linked@example.com");
  await seedIdentity(OID_PLAIN, "Plain Person", "plain@example.com");
  ok(
    await putIdentityLink(
      {
        oid: OID_LINKED,
        usageIdentities: ["linked@example.com"],
        aliases: [],
        litellmUserId: "lu-linked",
        version: null,
      },
      ctxAt(undefined, "req-sv1-link"),
    ),
  );
});

describe("GET /api/access-review CSV (SV-D1, T-SV1-1)", () => {
  it("litellmLink carries the identity's LiteLLM user id and is empty when unlinked (Access review columns)", async () => {
    const { records, col } = await exportCsv();
    const byOid = (oid: string) => records.find((r) => r[col("oid")] === oid);
    expect(byOid(OID_LINKED)?.[col("litellmLink")]).toBe("lu-linked");
    expect(byOid(OID_PLAIN)?.[col("litellmLink")]).toBe("");
  });

  it("a pending LiteLLM link is its own row with its link id, and only the old one carries stale (T-SY6)", async () => {
    await seedPending("old@corp.example", "lu-old", daysAgo(31));
    await seedPending("new@corp.example", "lu-new", daysAgo(2));
    const { records, col } = await exportCsv();
    expect(records).toHaveLength(2 + 2);
    const old = records.find((r) => r[col("litellmLink")] === "lu-old");
    const fresh = records.find((r) => r[col("litellmLink")] === "lu-new");
    expect(old?.join("|")).toContain("old@corp.example");
    expect(old?.[col("flags")]).toContain("stale");
    expect(fresh?.join("|")).toContain("new@corp.example");
    expect(fresh?.[col("flags")]).not.toContain("stale");
  });

  it("a cell starting with = is neutralised and an embedded ;= is too, as lib/csv.ts toCsv does (LT46)", async () => {
    await seedIdentity(OID_PLAIN, "=HYPERLINK(1)", "plain@example.com");
    await seedIdentity(
      "00000000-0000-4000-8000-0000000000a3",
      "a;=cmd",
      "third@example.com",
    );
    const { records, col } = await exportCsv();
    const names = records.map((r) => r[col("displayName")]);
    expect(names).toContain("'=HYPERLINK(1)");
    expect(names).toContain("'a;=cmd");
    expect(names).not.toContain("=HYPERLINK(1)");
  });
});
