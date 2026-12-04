import { REPLENISH_COLOURS, classifyWorkItem, type OrderLineColourSource, type ReplenishColour } from '@mps/core';
import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { vantageWorkVisits } from '../schema';
import type { DeviceOrderRow } from './device';
import { getDeviceIsColourByVantageEquipmentIds } from './device-colour';
import { londonDayAsUtc } from './order-watch';

/**
 * Toner an engineer dropped off or fitted on a service call, read from the parts booked on each
 * Vantage work unit (`vantage_work_visits.raw->'WorkItems'`, status Used). Such a part counts exactly
 * like a toner sales-order line for that machine and colour, dated the visit day: duplicate
 * suppression and supersede, the "last order" anchor (not-fitted hold, pages since, toner yield,
 * spare black), the order watcher and shelf top-ups all merge these lines with the sales-order ones.
 *
 * Read-only and computed at read time (no table): the colour comes from `classifyWorkItem`
 * (@mps/core), which needs the device's colour for its mono-device fallback.
 *
 * Wherever a call has to sit in a list keyed by sales-order ids it uses the **negated** work unit id
 * (and the negated work item id for a line), so it can never collide with a Vantage sales order.
 */
export interface ServiceCallTonerLine {
  /** Vantage `WorkItem.Id`: unique across all calls. */
  workItemId: number;
  workUnitId: number;
  workId: number;
  /** `Work.Reference`, e.g. 2611-0046; null when Vantage sent none. */
  workReference: string | null;
  /** The call as people see it: "Call 2611-0046". */
  reference: string;
  equipmentId: number;
  colour: ReplenishColour;
  colourSource: OrderLineColourSource;
  partNumber: string | null;
  description: string;
  quantity: number | null;
  /** When the visit happened: work start, else completed, else logged. */
  visitAt: Date;
  /** The London calendar day of `visitAt` as midnight UTC, the same shape as a Vantage order date. */
  visitDay: Date;
  categoryName: string | null;
}

/** "Call 2611-0046" (or "Call #9454" when the work has no reference). */
export function callReference(workReference: string | null, workId: number): string {
  const ref = workReference?.trim();
  return `Call ${ref ? ref : `#${workId}`}`;
}

/** Ids for a call in a list keyed by sales-order (and line) ids; see the note on {@link ServiceCallTonerLine}. */
export const callOrderId = (line: Pick<ServiceCallTonerLine, 'workUnitId'>): number => -line.workUnitId;
export const callLineId = (line: Pick<ServiceCallTonerLine, 'workItemId'>): number => -line.workItemId;

/**
 * Service-call toner lines, oldest visit first (ties by work item id). Only visits linked to Vantage
 * equipment, only parts with status Used that classify as toner or waste toner.
 *
 * - `equipmentIds`: only these machines (an empty array returns nothing);
 * - `since`: only visits whose London day is on or after this London day.
 */
export async function loadServiceCallTonerLines(
  db: Db,
  opts: { equipmentIds?: number[]; since?: Date } = {},
): Promise<ServiceCallTonerLine[]> {
  if (opts.equipmentIds !== undefined && opts.equipmentIds.length === 0) return [];
  const v = vantageWorkVisits;
  const visitAt = sql<Date>`coalesce(${v.workStart}, ${v.completedAt}, ${v.loggedAt})`;
  const items = sql`case when jsonb_typeof(${v.raw}->'WorkItems') = 'array' then ${v.raw}->'WorkItems' else '[]'::jsonb end`;
  const rows = await db
    .select({
      workUnitId: v.workUnitId,
      workId: v.workId,
      workReference: v.workReference,
      equipmentId: v.vantageEquipmentId,
      categoryName: v.categoryName,
      visitAt,
      items: sql<unknown>`${items}`,
    })
    .from(v)
    .where(
      and(
        isNotNull(v.vantageEquipmentId),
        sql`${visitAt} is not null`,
        opts.equipmentIds === undefined ? undefined : inArray(v.vantageEquipmentId, opts.equipmentIds),
        // A day early, so a visit late on the previous UTC day that is already that day in London is kept;
        // the exact London-day comparison is made below.
        opts.since === undefined ? undefined : sql`${visitAt} >= ${new Date(opts.since.getTime() - 86_400_000)}`,
        // A cheap prefilter on the parts; classifyWorkItem decides.
        sql`exists (select 1 from jsonb_array_elements(${items}) it where lower(btrim(it->>'Status')) = 'used' and (it->'Item'->>'Description') ~* '(toner|waste|tnp?[0-9])')`,
      ),
    );
  if (rows.length === 0) return [];

  const isColour = await getDeviceIsColourByVantageEquipmentIds(db, [...new Set(rows.map((r) => r.equipmentId!))]);
  const sinceDay = opts.since === undefined ? null : londonDayAsUtc(opts.since).getTime();
  const out: ServiceCallTonerLine[] = [];
  for (const r of rows) {
    const equipmentId = r.equipmentId!;
    const at = r.visitAt instanceof Date ? r.visitAt : new Date(r.visitAt as unknown as string);
    if (Number.isNaN(at.getTime())) continue;
    const visitDay = londonDayAsUtc(at);
    if (sinceDay !== null && visitDay.getTime() < sinceDay) continue;
    for (const it of usedWorkItems(r.items)) {
      const { colour, source } = classifyWorkItem(
        { description: it.description, partNumber: it.partNumber },
        { deviceIsColour: isColour.get(equipmentId) ?? null },
      );
      if (!isReplenishColour(colour)) continue;
      out.push({
        workItemId: it.id,
        workUnitId: r.workUnitId,
        workId: r.workId,
        workReference: r.workReference,
        reference: callReference(r.workReference, r.workId),
        equipmentId,
        colour,
        colourSource: source,
        partNumber: it.partNumber,
        description: it.description,
        quantity: it.quantity,
        visitAt: at,
        visitDay,
        categoryName: r.categoryName,
      });
    }
  }
  return out.sort((a, b) => a.visitAt.getTime() - b.visitAt.getTime() || a.workItemId - b.workItemId);
}

const isReplenishColour = (c: string): c is ReplenishColour => (REPLENISH_COLOURS as readonly string[]).includes(c);

/**
 * The parts on one unit with status Used and a numeric id (the raw `WorkItems` array). Also read by
 * the device page's *Service calls* card (`listServiceCalls`).
 */
export function usedWorkItems(raw: unknown): { id: number; partNumber: string | null; description: string; quantity: number | null }[] {
  const list = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  if (!Array.isArray(list)) return [];
  const out: { id: number; partNumber: string | null; description: string; quantity: number | null }[] = [];
  for (const it of list as Record<string, unknown>[]) {
    if (typeof it?.Status !== 'string' || it.Status.trim().toLowerCase() !== 'used') continue;
    const id = typeof it.Id === 'number' ? it.Id : Number(it.Id);
    if (!Number.isInteger(id)) continue;
    const item = (it.Item ?? {}) as Record<string, unknown>;
    const description = typeof item.Description === 'string' ? item.Description.trim() : '';
    if (description === '') continue;
    const q = typeof it.Quantity === 'number' ? it.Quantity : Number(it.Quantity);
    out.push({
      id,
      partNumber: typeof item.PartNumber === 'string' && item.PartNumber.trim() !== '' ? item.PartNumber.trim() : null,
      description,
      quantity: Number.isFinite(q) && it.Quantity !== null && it.Quantity !== undefined ? q : null,
    });
  }
  return out;
}

/**
 * Service calls as rows of a sales-order list (device page *Consumable orders*, customer page *Toner
 * orders*, the review panel): one row per visit with its toner lines, typed "Service call", completed
 * on the visit day. Ids are negated (`callOrderId`, `callLineId`) so they never collide with a sales
 * order's. Newest first.
 */
export function callOrderRows(lines: ServiceCallTonerLine[]): (DeviceOrderRow & { vantageEquipmentId: number })[] {
  const byUnit = new Map<number, DeviceOrderRow & { vantageEquipmentId: number }>();
  for (const l of lines) {
    let row = byUnit.get(l.workUnitId);
    if (!row) {
      row = {
        vantageId: callOrderId(l),
        reference: l.reference,
        orderDate: l.visitDay,
        completedDate: l.visitDay,
        isOnHold: false,
        typeName: 'Service call',
        createdByMps: false,
        open: false,
        source: 'service_call',
        lines: [],
        vantageEquipmentId: l.equipmentId,
      };
      byUnit.set(l.workUnitId, row);
    }
    row.lines.push({
      vantageId: callLineId(l),
      vantageEquipmentId: l.equipmentId,
      itemPartNumber: l.partNumber,
      itemDescription: l.description,
      details: null,
      quantity: l.quantity,
      returnedDate: null,
      colour: l.colour,
      colourSource: l.colourSource,
    });
  }
  return [...byUnit.values()].sort((a, b) => b.orderDate!.getTime() - a.orderDate!.getTime() || a.vantageId - b.vantageId);
}
