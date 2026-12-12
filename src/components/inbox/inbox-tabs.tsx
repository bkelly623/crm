"use client";
import { useState } from "react";
import { InboxView } from "@/components/inbox/inbox-view";
import { BusinessInbox } from "@/components/inbox/business-inbox";

// Admins get both inboxes, business first. Other roles never render the business tab.
export function InboxTabs({ admin }: { admin: boolean }) {
  const [tab, setTab] = useState<"business" | "other">(admin ? "business" : "other");
  if (!admin) return <InboxView />;
  const cls = (active: boolean) => `min-h-11 rounded-lg border px-3 py-2 text-sm font-medium ${active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`;
  return <div className="min-w-0">
    <div role="tablist" aria-label="Inbox" className="mt-4 flex gap-2">
      <button type="button" role="tab" aria-selected={tab === "business"} className={cls(tab === "business")} onClick={() => setTab("business")}>Business · 3001</button>
      <button type="button" role="tab" aria-selected={tab === "other"} className={cls(tab === "other")} onClick={() => setTab("other")}>Other numbers</button>
    </div>
    <div role="tabpanel">{tab === "business" ? <BusinessInbox /> : <InboxView />}</div>
  </div>;
}
