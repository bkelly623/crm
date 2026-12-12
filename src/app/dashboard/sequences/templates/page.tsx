import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { currentVersion } from "@/lib/sequences/store";
import { senderProfile, type SenderProfile } from "@/lib/sequences/delivery";
import { FOLDER_SCOPE, zohoBase } from "@/lib/zoho/config";
import { zohoStatus } from "@/lib/zoho/oauth";
import { TemplateAdmin } from "@/components/sequences/template-admin";

export const dynamic = "force-dynamic";

export default async function SequenceTemplatesPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "admin") notFound();
  let version: Awaited<ReturnType<typeof currentVersion>> | null = null;
  let sender: SenderProfile | null = null;
  let review: { providerMessageId: string; fromAddress: string; receivedAt: string }[] = [];
  try {
    version = await currentVersion();
    sender = await senderProfile();
    review = (await prisma.$queryRaw<{ provider_message_id: string; from_address: string; received_at: Date }[]>`
      SELECT provider_message_id, from_address, received_at FROM email_mailbox_events
      WHERE kind = 'needs_review' AND reviewed_at IS NULL ORDER BY received_at DESC LIMIT 50`)
      .map(r => ({ providerMessageId: r.provider_message_id, fromAddress: r.from_address, receivedAt: r.received_at.toISOString() }));
  } catch { /* storage not installed */ }
  const status = await zohoStatus();
  const connected = status.connection?.state === "connected" && status.connection.clientCurrent;
  const folderAccess = !!status.connection?.scopes.includes(FOLDER_SCOPE);
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <h1 className="text-2xl font-bold">Sequence templates and delivery</h1>
    {!version || !sender
      ? <p className="mt-4 text-sm">Email sequence storage is not installed yet.</p>
      : <TemplateAdmin version={version} profile={sender} senderEmail={zohoBase().base?.sender ?? null} connected={connected} folderAccess={folderAccess} review={review} />}
  </div>;
}
