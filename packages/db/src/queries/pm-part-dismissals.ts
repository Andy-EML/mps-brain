import { PART_COLOURS, PART_KINDS, isColourPart, type PartColour, type PartKind } from '@mps/core';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { auditLog, pmPartDismissals } from '../schema';
import type { OpenPartDismissal } from './pm-parts';
import { SettingsError } from './settings';

/**
 * Per-part dismissals on the PM list ("ignore Drum M on this machine"), recorded in the app only.
 * One open row per machine, part and colour. Undo ends it, or the part being fitted.
 */

const invalid = (message: string) => new SettingsError(message, 'invalid_pm_action');

/** Dismisses a part and returns the row's id. A part already dismissed keeps its open row unchanged. */
export async function dismissPmPart(
  db: Db,
  a: { vantageEquipmentId: number; part: PartKind; colour: PartColour | null; note?: string | null; userId: number | null },
): Promise<number> {
  if (!PART_KINDS.includes(a.part)) throw invalid('Pick a part to dismiss.');
  if (isColourPart(a.part) ? a.colour === null || !PART_COLOURS.includes(a.colour) : a.colour !== null) {
    throw invalid('That colour does not go with that part.');
  }
  const key = { vantageEquipmentId: a.vantageEquipmentId, part: a.part, colour: a.colour ?? '' };
  const note = a.note?.trim() || null;

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${a.vantageEquipmentId})`);
    const [open] = await tx
      .select({ id: pmPartDismissals.id })
      .from(pmPartDismissals)
      .where(
        and(
          eq(pmPartDismissals.vantageEquipmentId, key.vantageEquipmentId),
          eq(pmPartDismissals.part, key.part),
          eq(pmPartDismissals.colour, key.colour),
          isNull(pmPartDismissals.clearedAt),
        ),
      );
    if (open) return open.id;
    const [row] = await tx
      .insert(pmPartDismissals)
      .values({ ...key, note, createdBy: a.userId })
      .returning({ id: pmPartDismissals.id });
    const id = row!.id;
    if (a.userId !== null) {
      await tx.insert(auditLog).values({
        userId: a.userId,
        action: 'pm_part.dismissed',
        entity: 'pm_part_dismissal',
        entityIds: [a.vantageEquipmentId],
        details: { id, part: a.part, colour: a.colour, note },
      });
    }
    return id;
  });
}

/** Ends an open dismissal with reason `undo`. Returns false when it was not open (already cleared or unknown). */
export async function undoPmPart(db: Db, id: number, userId: number | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(pmPartDismissals)
      .set({ clearedAt: new Date(), clearedReason: 'undo' })
      .where(and(eq(pmPartDismissals.id, id), isNull(pmPartDismissals.clearedAt)))
      .returning();
    if (!row) return false;
    if (userId !== null) {
      await tx.insert(auditLog).values({
        userId,
        action: 'pm_part.undo',
        entity: 'pm_part_dismissal',
        entityIds: [row.vantageEquipmentId],
        details: { id, part: row.part, colour: row.colour || null },
      });
    }
    return true;
  });
}

/** Open dismissals for these machines, oldest first, keyed by Vantage equipment id. */
export async function loadOpenPartDismissals(db: Db, ids: number[]): Promise<Map<number, OpenPartDismissal[]>> {
  const out = new Map<number, OpenPartDismissal[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select()
    .from(pmPartDismissals)
    .where(and(inArray(pmPartDismissals.vantageEquipmentId, ids), isNull(pmPartDismissals.clearedAt)))
    .orderBy(asc(pmPartDismissals.id));
  for (const r of rows) {
    const list = out.get(r.vantageEquipmentId) ?? [];
    list.push({ id: r.id, part: r.part as PartKind, colour: (r.colour || null) as PartColour | null, createdAt: r.createdAt });
    out.set(r.vantageEquipmentId, list);
  }
  return out;
}

/** Ends open dismissals, by dismissal id, whose part has since been fitted. */
export async function clearPartDismissalsFitted(db: Db, ids: number[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(pmPartDismissals)
    .set({ clearedAt: now, clearedReason: 'fitted' })
    .where(and(inArray(pmPartDismissals.id, ids), isNull(pmPartDismissals.clearedAt)));
}
