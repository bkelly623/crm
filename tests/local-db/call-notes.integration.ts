import { expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { assertLocalUrl } from './guard';
import { readFileSync } from 'node:fs';
it('adds isolated call notes without changing legacy notes, with full rollback', async () => {
 const db = new PrismaClient({datasourceUrl:assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? '')});
 const stop = new Error('rollback fixture');
 try {
  await expect(db.$transaction(async tx => {
   await tx.$executeRawUnsafe(readFileSync('docs/schema-drafts/call-notes.sql','utf8'));
   const rows = await tx.$queryRaw<{id:string;notes:string|null}[]>`SELECT id,notes FROM leads LIMIT 1`;
   expect(rows.length).toBe(1);
   await tx.$executeRaw`UPDATE leads SET call_notes='Synthetic user note' WHERE id=${rows[0].id}`;
   const result = await tx.$queryRaw<{notes:string|null;call_notes:string}[]>`SELECT notes,call_notes FROM leads WHERE id=${rows[0].id}`;
   expect(result[0]).toEqual({notes:rows[0].notes,call_notes:'Synthetic user note'});
   throw stop;
  })).rejects.toBe(stop);
 } finally { await db.$disconnect(); }
});
