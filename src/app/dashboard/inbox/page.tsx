import { notFound, redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/auth";
import { conversationScope } from "@/lib/sms/inbox";
import { InboxTabs } from "@/components/inbox/inbox-tabs";

export default async function InboxPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!conversationScope(profile)) notFound();
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <h1 className="text-2xl font-bold">Text inbox</h1>
    <p className="mt-2 text-sm text-muted">{profile.role === "admin" ? "Business · 3001 is read from the provider and sent manually only. Other numbers are receive-only." : "Texts received on the dialer numbers. Receive-only for now."}</p>
    <InboxTabs admin={profile.role === "admin"} />
  </div>;
}
