import { prisma } from "@/lib/prisma";
import type { Ledger, Reservation } from "./core";
export const ledger: Ledger = {
  async reserve(id, hash, recipientHash): Promise<Reservation> {
    // Function-level transaction lock and insert commit before any provider write.
    const rows = await prisma.$queryRaw<{ status: string; provider_id: string | null }[]>`
      SELECT * FROM public.discovery_report_reserve(${id}::uuid, ${hash}, ${recipientHash})`;
    const row = rows[0];
    if (row?.status === "accepted" && row.provider_id && /^[0-9]{1,30}$/.test(row.provider_id)) return { status: "accepted", providerId: row.provider_id };
    if (row && ["reserved", "collision", "quota", "unknown", "failed"].includes(row.status)) return { status: row.status } as Reservation;
    throw new Error("Reservation unavailable");
  },
  async finish(id, hash, receipt) {
    const updated = await prisma.$executeRaw`
      UPDATE public.discovery_report_delivery SET state=${receipt.status},
        provider_id=${receipt.status === "accepted" ? receipt.providerId : null}, finished_at=now()
      WHERE delivery_id=${id}::uuid AND body_hash=${hash} AND state='reserved'`;
    if (updated !== 1) throw new Error("Receipt persistence unavailable");
  },
};
