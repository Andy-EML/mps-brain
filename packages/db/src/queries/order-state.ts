import { COMPLETED_SUPPRESS_DAYS, REPLENISH_COLOURS, type ReplenishColour } from '@mps/core';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../client';
import { replenishmentOrders, replenishmentProposals, vantageSalesOrderLines, vantageSalesOrders } from '../schema';
import { loadServiceCallTonerLines } from './service-call-toner';

export interface OrderRef {
  reference: string | null;
  orderDate: Date | null;
  /** `service_call`: toner an engineer booked on a call ("Call 2611-0046"), dated the visit day. */
  source: 'vantage' | 'mps' | 'service_call';
}

export interface ColourOrderState {
  /** The newest open order for this colour, if any. */
  open: OrderRef | null;
  lastCompletedAt: Date | null;
  /** The reference of the order that completed at `lastCompletedAt`. */
  lastCompletedReference: string | null;
  /** The newest order of this colour, open or not. */
  last: (OrderRef & { open: boolean }) | null;
  /**
   * The newest service call that supplied this colour (`loadServiceCallTonerLines`), dated the visit
   * day. Absent when there is none. A call is a completed delivery: it also feeds `lastCompletedAt`.
   */
  lastServiceCall?: OrderRef;
}

const emptyState = (): Record<ReplenishColour, ColourOrderState> =>
  Object.fromEntries(REPLENISH_COLOURS.map((c) => [c, { open: null, lastCompletedAt: null, lastCompletedReference: null, last: null }])) as Record<
    ReplenishColour,
    ColourOrderState
  >;

/** Whether `a` is a newer order date than `b`, treating a null date as the oldest possible. */
function isNewer(a: Date | null, b: Date | null): boolean {
  if (a === null) return false;
  if (b === null) return true;
  return a.getTime() > b.getTime();
}

/**
 * Per Vantage equipment and colour: is an order open, when did one last complete, and what was the
 * last order. Feeds the engine's duplicate suppression and the review queue's context column.
 * Toner booked on a service call counts as a completed order dated the visit day (`lastCompletedAt`,
 * `last`, `lastServiceCall`). A handful of queries in total, whatever the number of ids.
 */
export async function getOrderStates(
  db: Db,
  vantageEquipmentIds: number[],
  now: Date = new Date(),
): Promise<Map<number, Record<ReplenishColour, ColourOrderState>>> {
  const out = new Map<number, Record<ReplenishColour, ColourOrderState>>();
  for (const id of vantageEquipmentIds) out.set(id, emptyState());
  if (vantageEquipmentIds.length === 0) return out;

  const equipment = sql<number>`coalesce(${vantageSalesOrderLines.vantageEquipmentId}, ${vantageSalesOrders.vantageEquipmentId})`;
  const lines = await db
    .select({
      equipmentId: equipment,
      colour: vantageSalesOrderLines.colour,
      reference: vantageSalesOrders.reference,
      orderDate: vantageSalesOrders.orderDate,
      completedDate: vantageSalesOrders.completedDate,
    })
    .from(vantageSalesOrderLines)
    .innerJoin(vantageSalesOrders, eq(vantageSalesOrders.vantageId, vantageSalesOrderLines.salesOrderId))
    .where(
      and(
        isNull(vantageSalesOrders.deletedDate),
        isNull(vantageSalesOrderLines.returnedDate),
        inArray(vantageSalesOrderLines.colour, [...REPLENISH_COLOURS]),
        sql`${equipment} in (${sql.join(vantageEquipmentIds.map((id) => sql`${id}`), sql`, `)})`,
      ),
    )
    .orderBy(desc(vantageSalesOrders.orderDate), desc(vantageSalesOrders.vantageId));

  for (const l of lines) {
    const state = out.get(Number(l.equipmentId))?.[l.colour as ReplenishColour];
    if (!state) continue;
    const open = l.completedDate === null;
    const ref: OrderRef = { reference: l.reference, orderDate: l.orderDate, source: 'vantage' };
    state.last ??= { ...ref, open };
    if (open) state.open ??= ref;
    else if (!state.lastCompletedAt || (l.completedDate && l.completedDate > state.lastCompletedAt)) {
      state.lastCompletedAt = l.completedDate;
      state.lastCompletedReference = l.reference;
    }
  }

  // Service calls: completed the day of the visit. On a tie with a sales order the sales order stays `last`.
  for (const c of await loadServiceCallTonerLines(db, { equipmentIds: vantageEquipmentIds })) {
    const state = out.get(c.equipmentId)?.[c.colour];
    if (!state) continue;
    const ref: OrderRef = { reference: c.reference, orderDate: c.visitDay, source: 'service_call' };
    if (!state.last || isNewer(ref.orderDate, state.last.orderDate)) state.last = { ...ref, open: false };
    if (!state.lastServiceCall || isNewer(ref.orderDate, state.lastServiceCall.orderDate)) state.lastServiceCall = ref;
    if (!state.lastCompletedAt || c.visitDay > state.lastCompletedAt) {
      state.lastCompletedAt = c.visitDay;
      state.lastCompletedReference = c.reference;
    }
  }

  const windowStart = new Date(now.getTime() - COMPLETED_SUPPRESS_DAYS * 86_400_000);
  const ours = await db
    .select({
      equipmentId: replenishmentOrders.vantageEquipmentId,
      status: replenishmentOrders.status,
      reference: replenishmentOrders.vantageReference,
      createdAt: replenishmentOrders.createdAt,
      submittedAt: replenishmentOrders.submittedAt,
      pulled: vantageSalesOrders.vantageId,
      colour: replenishmentProposals.colour,
      closedByCall: replenishmentProposals.vantageWorkItemId,
    })
    .from(replenishmentOrders)
    .innerJoin(replenishmentProposals, eq(replenishmentProposals.orderId, replenishmentOrders.id))
    .leftJoin(vantageSalesOrders, eq(vantageSalesOrders.vantageId, replenishmentOrders.vantageSalesOrderId))
    .where(
      and(
        inArray(replenishmentOrders.vantageEquipmentId, vantageEquipmentIds),
        // Not `cancelled`: that order was taken back, so nothing is on its way.
        inArray(replenishmentOrders.status, ['queued', 'submitted']),
      ),
    )
    // Newest in-flight order first, so ties within this loop resolve deterministically.
    .orderBy(desc(replenishmentOrders.createdAt), desc(replenishmentOrders.id));

  for (const o of ours) {
    if (o.pulled !== null) continue; // the Vantage rows above already speak for it
    if (o.closedByCall !== null) continue; // so does the service call that closed this colour
    if (o.status === 'submitted' && (!o.submittedAt || o.submittedAt < windowStart)) continue;
    const state = out.get(o.equipmentId)?.[o.colour];
    if (!state) continue;
    const ref: OrderRef = { reference: o.reference, orderDate: o.submittedAt ?? o.createdAt, source: 'mps' };
    state.open ??= ref;
    // `last` is the newest order of this colour regardless of source, so a fresh in-flight order
    // must be able to displace an older completed Vantage one (and vice versa were the loops
    // reversed) rather than losing to whichever loop ran first.
    if (!state.last || isNewer(ref.orderDate, state.last.orderDate)) {
      state.last = { ...ref, open: true };
    }
  }
  return out;
}
