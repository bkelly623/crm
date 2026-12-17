import { notFound, redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { Keypad } from "@/components/dialer/keypad";

export default async function KeypadPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!salesLeadScope(profile)) notFound();
  return <div className="min-w-0 p-4 pb-8 sm:p-6 lg:p-8">
    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Manual dial</p>
    <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">Keypad</h1>
    <Keypad />
  </div>;
}
