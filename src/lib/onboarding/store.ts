import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSalesManager } from "@/lib/leads/access";
import { EMPTY, type OnboardingData, type OnboardingRecord } from "./model";

// Column map is a fixed constant; names never come from input.
const COLUMNS: [keyof OnboardingData, string, string][] = [
  ["legalName", "legal_name", "text"], ["publicName", "public_name", "text"], ["postalAddress", "postal_address", "text"],
  ["timezone", "timezone", "text"], ["website", "website", "text"], ["ownerName", "owner_name", "text"],
  ["ownerPhone", "owner_phone", "text"], ["ownerEmail", "owner_email", "text"], ["existingPhone", "existing_phone", "text"],
  ["phoneProvider", "phone_provider", "text"], ["phoneType", "phone_type", "text"], ["routePlan", "route_plan", "text"],
  ["responseNumber", "response_number", "text"], ["voicemailSetup", "voicemail_setup", "text"], ["businessHours", "business_hours", "text"],
  ["inboxRecipient", "inbox_recipient", "text"], ["replyCopy", "reply_copy", "text"], ["replyCopyApproved", "reply_copy_approved", "boolean"],
  ["services", "services", "text[]"], ["customService", "custom_service", "text"], ["websitePlatform", "website_platform", "text"],
  ["websiteAccess", "website_access", "text"], ["registrationStatus", "registration_status", "text"],
  ["registrationReference", "registration_reference", "text"], ["setupMeetingAt", "setup_meeting_at", "timestamptz"],
  ["testsPassed", "tests_passed", "text[]"], ["goLiveStatus", "go_live_status", "text"], ["wentLiveOn", "went_live_on", "date"],
  ["trialStart", "trial_start", "date"], ["trialEnd", "trial_end", "date"],
];
const SELECT = Prisma.raw(["lead_id", "version", "updated_at", ...COLUMNS.map(([, c, cast]) => cast === "date" ? `to_char(${c}, 'YYYY-MM-DD') AS ${c}` : c)].join(", "));

type Row = Record<string, unknown> & { lead_id: string; version: number; updated_at: Date };
function toRecord(row: Row): OnboardingRecord {
  const data = { ...EMPTY } as Record<string, unknown>;
  for (const [key, column] of COLUMNS) {
    const value = row[column];
    data[key] = value instanceof Date ? value.toISOString() : value ?? (Array.isArray(EMPTY[key]) ? [] : EMPTY[key]);
  }
  return { ...(data as OnboardingData), leadId: row.lead_id, version: row.version, updatedAt: row.updated_at.toISOString() };
}
export const dataOf = (r: OnboardingRecord): OnboardingData =>
  Object.fromEntries(COLUMNS.map(([key]) => [key, r[key]])) as OnboardingData;
const same = (a: OnboardingData, b: OnboardingData) => COLUMNS.every(([key]) => JSON.stringify(a[key]) === JSON.stringify(b[key]));

// Null = the additive table is not installed or unreadable.
export async function getOnboarding(leadId: string): Promise<OnboardingRecord | null | "unavailable"> {
  try {
    const [row] = await prisma.$queryRaw<Row[]>`SELECT ${SELECT} FROM lead_onboarding WHERE lead_id = ${leadId}`;
    return row ? toRecord(row) : null;
  } catch { return "unavailable"; }
}

export type SaveResult =
  | { kind: "saved"; record: OnboardingRecord; created: boolean; replayed: boolean }
  | { kind: "conflict"; current: OnboardingRecord | null }
  | { kind: "unavailable" };

// One record per lead. expectedVersion null creates; otherwise it must match the stored version.
// A retried save whose data already matches the stored record is a replay, not a conflict.
export async function saveOnboarding(leadId: string, actorId: string, data: OnboardingData, expectedVersion: number | null): Promise<SaveResult> {
  const values = COLUMNS.map(([key, , cast]) => Prisma.sql`${data[key]}::${Prisma.raw(cast)}`);
  const columns = Prisma.raw(COLUMNS.map(([, c]) => c).join(", "));
  const updates = Prisma.raw(COLUMNS.map(([, c]) => `${c} = EXCLUDED.${c}`).join(", "));
  try {
    const rows = expectedVersion === null
      ? await prisma.$queryRaw<Row[]>`
          INSERT INTO lead_onboarding (lead_id, ${columns}, created_by, updated_by)
          VALUES (${leadId}, ${Prisma.join(values)}, ${actorId}::uuid, ${actorId}::uuid)
          ON CONFLICT (lead_id) DO NOTHING RETURNING ${SELECT}`
      : await prisma.$queryRaw<Row[]>`
          INSERT INTO lead_onboarding AS o (lead_id, ${columns}, created_by, updated_by)
          VALUES (${leadId}, ${Prisma.join(values)}, ${actorId}::uuid, ${actorId}::uuid)
          ON CONFLICT (lead_id) DO UPDATE SET ${updates}, version = o.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()
          WHERE o.version = ${expectedVersion}
          RETURNING ${SELECT}`;
    if (rows[0]) {
      const record = toRecord(rows[0]);
      return { kind: "saved", record, created: expectedVersion === null, replayed: false };
    }
    const current = await getOnboarding(leadId);
    if (current === "unavailable") return { kind: "unavailable" };
    if (current && same(dataOf(current), data)) return { kind: "saved", record: current, created: false, replayed: true };
    return { kind: "conflict", current };
  } catch { return { kind: "unavailable" }; }
}

// Records whose lead is in the viewer's current sales scope (reassignment removes access).
export async function listOnboarding(profile: { id: string; role: string }, limit = 200): Promise<(OnboardingRecord & { businessName: string })[] | "unavailable"> {
  const scope = isSalesManager(profile) ? Prisma.sql`TRUE` : Prisma.sql`(l.setter_id = ${profile.id}::uuid OR l.closer_id = ${profile.id}::uuid)`;
  const select = Prisma.raw(["o.lead_id", "o.version", "o.updated_at", ...COLUMNS.map(([, c, cast]) => cast === "date" ? `to_char(o.${c}, 'YYYY-MM-DD') AS ${c}` : `o.${c}`)].join(", "));
  try {
    const rows = await prisma.$queryRaw<(Row & { business_name: string })[]>`
      SELECT ${select}, l.business_name FROM lead_onboarding o JOIN leads l ON l.id = o.lead_id
      WHERE ${scope} ORDER BY o.updated_at DESC LIMIT ${limit}`;
    return rows.map(r => ({ ...toRecord(r), businessName: r.business_name }));
  } catch { return "unavailable"; }
}
