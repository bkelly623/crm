"use client";
import { useRouter } from "next/navigation";

export function CallLeadLink({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  return <button type="button" aria-label={`Call ${name}`} className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 py-2 text-white" onClick={() => {
    router.push(`/dashboard/call/${encodeURIComponent(id)}`);
  }}>Call</button>;
}
