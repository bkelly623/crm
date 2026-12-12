import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  clientFingerprint, envClient, seal, unseal, validClientId, validClientSecret, zohoBase,
  type ZohoBase, type ZohoClient,
} from "./config";

type Row = { client_id: string | null; client_secret_sealed: string | null; updated_at: Date };
const noStore = { "Cache-Control": "private, no-store" };

async function storedRow(): Promise<Row | null> {
  const [row] = await prisma.$queryRaw<Row[]>`SELECT client_id, client_secret_sealed, updated_at FROM zoho_oauth_client WHERE id = 'primary'`;
  return row ?? null;
}

// The CRM row is authoritative once it exists (even when cleared). Environment
// credentials apply only if the CRM has never stored any.
export async function resolveClient(base: ZohoBase, env: NodeJS.ProcessEnv = process.env): Promise<ZohoClient | null> {
  const row = await storedRow();
  if (!row) {
    const fallback = envClient(env);
    return fallback ? { ...fallback, source: "env", fingerprint: clientFingerprint(base.key, fallback.clientId, fallback.clientSecret) } : null;
  }
  if (!row.client_id || !row.client_secret_sealed) return null;
  let clientSecret: string;
  try { clientSecret = unseal(base.key, row.client_secret_sealed, "client_secret"); } catch { return null; }
  return { clientId: row.client_id, clientSecret, source: "crm", fingerprint: clientFingerprint(base.key, row.client_id, clientSecret) };
}

export type ClientSummary = {
  installed: boolean;
  source: "crm" | "env" | "cleared" | "none";
  clientId: string | null;
  secretSaved: boolean;
  secretReadable: boolean;
  updatedAt: string | null;
};

// Never includes the secret or anything derived from it.
export async function clientSummary(base: ZohoBase | null, env: NodeJS.ProcessEnv = process.env): Promise<ClientSummary> {
  let row: Row | null;
  try { row = await storedRow(); } catch { return { installed: false, source: "none", clientId: null, secretSaved: false, secretReadable: false, updatedAt: null }; }
  if (!row) {
    const fallback = envClient(env);
    return { installed: true, source: fallback ? "env" : "none", clientId: fallback?.clientId ?? null, secretSaved: !!fallback, secretReadable: !!fallback, updatedAt: null };
  }
  if (!row.client_id || !row.client_secret_sealed) return { installed: true, source: "cleared", clientId: null, secretSaved: false, secretReadable: false, updatedAt: row.updated_at.toISOString() };
  let readable = false;
  if (base) { try { unseal(base.key, row.client_secret_sealed, "client_secret"); readable = true; } catch { readable = false; } }
  return { installed: true, source: "crm", clientId: row.client_id, secretSaved: true, secretReadable: readable, updatedAt: row.updated_at.toISOString() };
}

export type ClientResult = "saved" | "unchanged" | "cleared" | "invalid" | "secret_required" | "unavailable";

function back(origin: string, result: ClientResult) {
  return NextResponse.redirect(`${origin}/dashboard/settings/email?client=${result}`, { status: 303, headers: noStore });
}

// Native form POST (no client script): the secret never touches browser storage and is never echoed.
// Blank secret keeps the saved one only when the client ID is unchanged.
export async function saveClientForm(request: Request) {
  const { base } = zohoBase();
  if (!base) return NextResponse.json({ error: "Email connection is not set up on the server." }, { status: 503, headers: noStore });
  if (request.headers.get("origin") !== base.origin) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore });
  if (profile.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/x-www-form-urlencoded") return back(base.origin, "invalid");
  const fields: Record<string, string> = Object.create(null);
  try {
    for (const [k, v] of new URLSearchParams(await request.text())) {
      if (Object.hasOwn(fields, k) || !["action", "client_id", "client_secret"].includes(k)) return back(base.origin, "invalid");
      fields[k] = v;
    }
  } catch { return back(base.origin, "invalid"); }

  try {
    if (fields.action === "clear") {
      await prisma.$transaction([
        prisma.$executeRaw`INSERT INTO zoho_oauth_client (id, client_id, client_secret_sealed, updated_by, updated_at)
          VALUES ('primary', NULL, NULL, ${profile.id}, now())
          ON CONFLICT (id) DO UPDATE SET client_id = NULL, client_secret_sealed = NULL, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        prisma.$executeRaw`DELETE FROM zoho_oauth_states WHERE consumed_at IS NULL`,
      ]);
      return back(base.origin, "cleared");
    }
    if (fields.action !== "save") return back(base.origin, "invalid");
    const clientId = (fields.client_id ?? "").trim();
    const secret = fields.client_secret ?? "";
    if (!validClientId(clientId)) return back(base.origin, "invalid");
    if (secret === "") {
      const row = await storedRow();
      return back(base.origin, row?.client_id === clientId && row.client_secret_sealed ? "unchanged" : "secret_required");
    }
    if (!validClientSecret(secret)) return back(base.origin, "invalid");
    await prisma.$transaction([
      prisma.$executeRaw`INSERT INTO zoho_oauth_client (id, client_id, client_secret_sealed, updated_by, updated_at)
        VALUES ('primary', ${clientId}, ${seal(base.key, secret, "client_secret")}, ${profile.id}, now())
        ON CONFLICT (id) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret_sealed = EXCLUDED.client_secret_sealed,
          updated_by = EXCLUDED.updated_by, updated_at = now()`,
      prisma.$executeRaw`DELETE FROM zoho_oauth_states WHERE consumed_at IS NULL`,
    ]);
    return back(base.origin, "saved");
  } catch {
    console.error("Zoho client settings save failed");
    return back(base.origin, "unavailable");
  }
}
