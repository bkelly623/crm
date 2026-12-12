import { notFound, redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { SequencesList } from "@/components/sequences/sequences-list";
import Link from "next/link";
import { DEFAULT_SEQUENCE } from "@/lib/sequences/templates";

export default async function SequencesPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!salesLeadScope(profile)) notFound();
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <h1 className="text-2xl font-bold">Email sequences</h1>
    <p className="mt-2 text-sm text-muted">{DEFAULT_SEQUENCE.name}: prewritten emails. Each enrollment keeps the template version it started on; admins publish new versions to change the copy. Enrollment does not change a lead&apos;s disposition.</p>
    {profile.role === "admin" && <Link href="/dashboard/sequences/templates" className="mt-3 inline-block text-sm font-medium underline">Preview and edit templates, sender details and delivery</Link>}
    <SequencesList />
  </div>;
}
