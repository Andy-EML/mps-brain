import { chunk } from '@mps/core';
import { and, eq, getTableColumns, gte, lte, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { vantageEquipmentContracts, vantageInvoiceLines } from '../schema';

const CHUNK = 500;

type InsertRow = typeof vantageInvoiceLines.$inferInsert;

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM` of a UTC date. */
export function monthOf(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** `YYYY-MM` shifted by `delta` months (negative = earlier). */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}`;
}

/** First and last day (`YYYY-MM-DD`) of a `YYYY-MM` month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${pad(last)}` };
}

/**
 * Replaces every invoice line dated in `month` (`YYYY-MM`) with `rows`, in one transaction, so a
 * month is never seen half-pulled and a line deleted in Vantage disappears.
 */
export async function replaceInvoiceMonth(db: Db, month: string, rows: InsertRow[]): Promise<void> {
  const { from, to } = monthRange(month);
  await db.transaction(async (tx) => {
    await tx.delete(vantageInvoiceLines).where(and(gte(vantageInvoiceLines.invoiceDate, from), lte(vantageInvoiceLines.invoiceDate, to)));
    // A line re-dated since the last pull still sits in its old month, and a batch can repeat a line:
    // de-duplicate (last wins) and upsert on the primary key rather than failing the whole month.
    const byId = new Map<number, InsertRow>();
    for (const r of rows) byId.set(r.lineId, r);
    const set = Object.fromEntries(
      Object.entries(getTableColumns(vantageInvoiceLines))
        .filter(([key]) => key !== 'lineId')
        .map(([key, col]) => [key, sql.raw(`excluded."${col.name}"`)]),
    );
    for (const batch of chunk([...byId.values()], CHUNK)) {
      await tx.insert(vantageInvoiceLines).values(batch).onConflictDoUpdate({ target: vantageInvoiceLines.lineId, set });
    }
  });
}

/**
 * How far back to backfill invoice lines, as `YYYY-MM`: the month of the earliest start date of an
 * active contract, never earlier than 6 years before `today`. With no start date known yet (the
 * contracts job has not run since the column was added) it falls back to 24 months back.
 */
export async function backfillFloor(db: Db, today: Date): Promise<string> {
  const [row] = await db
    .select({ earliest: sql<Date | string | null>`min(${vantageEquipmentContracts.startDate})` })
    .from(vantageEquipmentContracts)
    .where(and(eq(vantageEquipmentContracts.isActive, true), sql`${vantageEquipmentContracts.startDate} is not null`));
  const clamp = addMonths(monthOf(today), -72);
  const fallback = addMonths(monthOf(today), -24);
  if (!row?.earliest) return fallback;
  const earliest = monthOf(new Date(row.earliest));
  return earliest < clamp ? clamp : earliest;
}
