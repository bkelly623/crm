import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { prisma } from "@/lib/prisma";
import { KEYPAD_SOURCE, keypadInput, keypadLeadName } from "@/lib/dialer/keypad";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Recent keypad leads for this user, newest first.
export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  try {
    const leads = await prisma.lead.findMany({
      where: { AND: [scope, { externalSource: KEYPAD_SOURCE, setterId: profile.id }] },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: { id: true, businessName: true, contactName: true, phone: true },
    });
    return json({ leads }, 200);
  } catch { return json({ error: "Could not load recent keypad calls." }, 500); }
}

// Finds a lead in the caller's scope with the same number, or creates one.
// Placing the call stays on the existing single-lead call page and its safeguards.
export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const parsed = keypadInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid number" }, 400);
  const { phone, contactName, businessName } = parsed.data;
  const ten = phone.slice(2);
  try {
    const matches = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM leads
      WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') IN (${ten}, ${"1" + ten})
      ORDER BY updated_at DESC LIMIT 25`;
    if (matches.length) {
      const existing = await prisma.lead.findFirst({
        where: { AND: [scope, { id: { in: matches.map(m => m.id) } }] },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      if (existing) return json({ leadId: existing.id, reused: true }, 200);
    }
    const lead = await prisma.lead.create({
      data: {
        businessName: keypadLeadName({ contactName, businessName }, phone),
        contactName: contactName ?? null,
        phone,
        source: "manual",
        externalSource: KEYPAD_SOURCE,
        setterId: profile.id,
      },
      select: { id: true },
    });
    return json({ leadId: lead.id, reused: false }, 201);
  } catch { return json({ error: "Could not prepare this call. Please retry." }, 500); }
}
