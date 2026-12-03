import {
  ALARM_WINDOW_DAYS,
  READY_FOR_ERP,
  REJECTED_SUPPRESS_DAYS,
  TONER_COLOURS,
  deliveryAtOrAfter,
  deliveryColour,
  errorMessage,
  evaluateDevice,
  isRecovered,
  type ColourHistory,
  type ConsumableAlarm,
  type ReplenishColour,
  type TonerColour,
} from '@mps/core';
import { cartridgeChanges, deviceAlarms, drmsEquipment, replenishmentProposals, type Db } from '@mps/db';
import {
  closeOrdersByDelivery,
  computeHolds,
  counterPivotSubquery,
  deliveryAlarmSql,
  effectiveToner,
  effectiveSettingsSubquery,
  getOrderStates,
  londonDay,
  londonDayAsUtc,
  notHiddenDevice,
  supersedeHiddenProposals,
  supersedeSelfManagedProposals,
  type ColourOrderState,
  type HoldCandidate,
} from '@mps/db/queries';
import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { JobResult } from '../sync-runs';
import { evaluateSiteStock } from './site-stock-evaluate';
import { evaluateSpareBlack } from './spare-black';

/**
 * The Vantage order that makes a pending proposal redundant, as its reference (`'SO…'`), or null.
 * Someone raised it by hand in Vantage: an open order dated on or after the day the proposal was
 * made, or any order completed after it was made. Vantage order dates are date-only and arrive as
 * midnight UTC of the London calendar date, so the proposal's London day is compared the same way.
 * Our own in-flight orders (`source: 'mps'`) never count — they come from an approved proposal.
 */
export function orderedInVantage(state: ColourOrderState, proposalCreatedAt: Date): string | null {
  const open = state.open;
  if (open?.source === 'vantage' && open.orderDate && open.orderDate >= londonDayAsUtc(proposalCreatedAt)) {
    return open.reference ?? 'no reference';
  }
  if (state.lastCompletedAt && state.lastCompletedAt > proposalCreatedAt) return state.lastCompletedReference ?? 'no reference';
  return null;
}

/**
 * The service call that makes a pending proposal redundant, as its reference (`'Call 2611-0046'`), or
 * null: an engineer booked toner of this colour on a call whose visit day is on or after the London
 * day the proposal was made (the same day-level rule as an open Vantage order). Checked before
 * {@link orderedInVantage} so the note says where the toner came from.
 */
export function suppliedOnCall(state: ColourOrderState, proposalCreatedAt: Date): string | null {
  const call = state.lastServiceCall;
  if (call?.orderDate && call.orderDate >= londonDayAsUtc(proposalCreatedAt)) return call.reference ?? 'a service call';
  return null;
}

export interface ReplenishEvaluateDeps {
  db: Db;
  now?: () => Date;
  /** Test seam: the earliest Toner Delivery that counts as a shelf use (default: DELIVERY_COUNT_FROM). */
  deliveryFrom?: Date;
}

/**
 * Runs the engine over every monitored device and persists the result. Proposes only — nothing
 * here talks to Vantage. Safe to run any number of times: the live-proposal unique index and the
 * engine's `live_proposal` suppression both stop duplicates.
 *
 * Hidden devices (`hidden_devices`) are not evaluated at all, so they get no proposals; any pending
 * one still on them (raised by a run that overlapped the hide) is superseded first. Site stock is
 * left as it is: a hidden device's Empty alarms still count against its shelf, and a top-up it
 * raised is the shelf's, not the device's.
 */
export async function runReplenishEvaluate(deps: ReplenishEvaluateDeps): Promise<JobResult> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  // Self-managed customers: clear their pending proposals (devices and shelves) before site stock decides
  // whether a shelf already has a live top-up, so a stale one never blocks or survives.
  const selfManagedSuperseded = (await supersedeSelfManagedProposals(db, now)).length;
  // A Toner Delivery alarm means the cartridge was fitted: an in-progress order for that device and colour
  // that was approved before it is closed (as a matching Vantage sales order would). Pending proposals are
  // left to the usual rules; a Delivery by itself never creates, cancels or supersedes one.
  const deliveryClosed = await closeOrdersByDelivery(db, now);
  // Site stock first: it raises shelf top-ups and says which colours a shelf now covers.
  const siteStock = await evaluateSiteStock(db, now, { deliveryFrom: deps.deliveryFrom });
  const hiddenSuperseded = await supersedeHiddenProposals(db, now);
  const eff = effectiveSettingsSubquery(db);
  const pivot = counterPivotSubquery(db);

  const devices = await db
    .select({
      drmsId: drmsEquipment.drmsId,
      isColour: drmsEquipment.isColour,
      vantageEquipmentId: eff.vantageEquipmentId,
      autoReplenish: eff.autoReplenish,
      selfManaged: eff.selfManaged,
      tBlack: eff.thresholdBlack,
      tCyan: eff.thresholdCyan,
      tMagenta: eff.thresholdMagenta,
      tYellow: eff.thresholdYellow,
      black: pivot.black,
      cyan: pivot.cyan,
      magenta: pivot.magenta,
      yellow: pivot.yellow,
      readAt: pivot.readAt,
      blackDeliveryAt: pivot.blackDeliveryAt,
      cyanDeliveryAt: pivot.cyanDeliveryAt,
      magentaDeliveryAt: pivot.magentaDeliveryAt,
      yellowDeliveryAt: pivot.yellowDeliveryAt,
    })
    .from(drmsEquipment)
    .innerJoin(eff, eq(eff.drmsId, drmsEquipment.drmsId))
    .leftJoin(pivot, eq(pivot.drmsId, drmsEquipment.drmsId))
    .where(
      and(
        sql`upper(${drmsEquipment.status}) in ('REGISTERED', 'DISCOVERED')`,
        isNull(drmsEquipment.missingSince),
        notHiddenDevice(drmsEquipment.drmsId),
      ),
    );

  const since = new Date(now.getTime() - ALARM_WINDOW_DAYS * 86_400_000);
  const alarmRows = await db
    .select({
      drmsId: deviceAlarms.drmsEquipmentId,
      alarmId: deviceAlarms.alarmId,
      receivedAt: deviceAlarms.receivedTime,
      category: deviceAlarms.category,
      status: deviceAlarms.status,
      description: deviceAlarms.description,
      fcCode: deviceAlarms.fcCode,
    })
    .from(deviceAlarms)
    .where(and(gte(deviceAlarms.receivedTime, since), eq(deviceAlarms.status, READY_FOR_ERP), inArray(deviceAlarms.category, ['toner', 'waste'])));
  const alarmsByDevice = new Map<string, ConsumableAlarm[]>();
  for (const { drmsId, ...a } of alarmRows) alarmsByDevice.set(drmsId, [...(alarmsByDevice.get(drmsId) ?? []), a]);

  // Every Toner / Waste Delivery alarm, any DRMS status (indexed predicate). A Delivery at or after an Empty /
  // Near Empty (waste: Full / Almost Full) means the toner was changed, so that alarm proposes nothing and a
  // pending alarm proposal built on it is superseded below.
  const deliveryRows = await db
    .select({ drmsId: deviceAlarms.drmsEquipmentId, at: deviceAlarms.receivedTime, description: deviceAlarms.description })
    .from(deviceAlarms)
    .where(deliveryAlarmSql());
  const deliveriesByDevice = new Map<string, Partial<Record<ReplenishColour, Date[]>>>();
  for (const r of deliveryRows) {
    const colour = deliveryColour(r.description);
    if (!colour) continue;
    const byColour = deliveriesByDevice.get(r.drmsId) ?? {};
    (byColour[colour] ??= []).push(r.at);
    deliveriesByDevice.set(r.drmsId, byColour);
  }

  const rejectedSince = new Date(now.getTime() - REJECTED_SUPPRESS_DAYS * 86_400_000);
  const proposalRows = await db
    .select({
      id: replenishmentProposals.id,
      drmsId: replenishmentProposals.drmsEquipmentId,
      colour: replenishmentProposals.colour,
      status: replenishmentProposals.status,
      trigger: replenishmentProposals.trigger,
      decidedAt: replenishmentProposals.decidedAt,
      createdAt: replenishmentProposals.createdAt,
      shelfId: replenishmentProposals.shelfId,
      alarmAt: deviceAlarms.receivedTime,
    })
    .from(replenishmentProposals)
    .leftJoin(deviceAlarms, eq(deviceAlarms.alarmId, replenishmentProposals.alarmId))
    .where(
      // Shelf top-ups belong to the site-stock job: the device loop never supersedes them and their
      // rejections are not the device's, but a live one still counts as live for its device + colour.
      sql`${replenishmentProposals.status} in ('pending', 'approved') or (${replenishmentProposals.shelfId} is null and ${replenishmentProposals.status} = 'rejected' and ${replenishmentProposals.decidedAt} >= ${rejectedSince})`,
    );

  // A proposal a recorded cartridge change relies on (as its cover) is never auto-cleared here, or the
  // spare it stands for would never be ordered.
  const coverRows = await db.select({ id: cartridgeChanges.proposalId }).from(cartridgeChanges).where(isNotNull(cartridgeChanges.proposalId));
  const coversChange = new Set(coverRows.map((r) => r.id!));

  const linkedIds = [...new Set(devices.map((d) => d.vantageEquipmentId).filter((id): id is number => id !== null))];
  const orderStates = await getOrderStates(db, linkedIds, now);

  const stats = { devices: devices.length, proposed: 0, superseded: hiddenSuperseded, suppressed: 0, autoOff: 0, unlinked: 0, selfManaged: 0, selfManagedSuperseded, siteStockShelves: siteStock.stats.shelves, siteStockConsidered: siteStock.stats.considered, siteStockCounted: siteStock.stats.counted, siteStockTopUps: siteStock.stats.topUps, deliveryClosed: deliveryClosed.closed, alarmSupersededByDelivery: 0 };

  for (const d of devices) {
    // Self-managed customers get no proposals at all (the flag beats a device-level auto-replenish override).
    if (d.selfManaged) {
      stats.selfManaged++;
      continue;
    }
    const thresholds: Record<TonerColour, number> = { black: Number(d.tBlack), cyan: Number(d.tCyan), magenta: Number(d.tMagenta), yellow: Number(d.tYellow) };
    // The effective level: 100 when a Toner Delivery alarm is newer than the reading (a cartridge was fitted).
    const levels: Record<TonerColour, number | null> = effectiveToner(d).toner;
    const coveredColours = siteStock.covered.get(d.drmsId) ?? new Set<ReplenishColour>();
    const mine = proposalRows.filter((p) => p.drmsId === d.drmsId);
    const states = d.vantageEquipmentId === null ? undefined : orderStates.get(d.vantageEquipmentId);

    // Supersede first, so a recovered channel does not count as "live" below, and so this
    // device's insert (below) never conflicts with a still-pending row it just replaced —
    // otherwise a same-run alarm proposal for the recovered colour would be silently dropped.
    const toSupersede: { id: number; note: string }[] = [];
    const deliveryNoteIds = new Set<number>();
    for (const p of mine) {
      if (p.status !== 'pending' || p.shelfId !== null || coversChange.has(p.id)) continue;
      const onCall = states ? suppliedOnCall(states[p.colour], p.createdAt) : null;
      const ordered = states && onCall === null ? orderedInVantage(states[p.colour], p.createdAt) : null;
      if (onCall !== null) toSupersede.push({ id: p.id, note: `supplied on service call (${onCall})` });
      else if (ordered !== null) toSupersede.push({ id: p.id, note: `ordered in Vantage (${ordered})` });
      else if (coveredColours.has(p.colour)) toSupersede.push({ id: p.id, note: 'covered by site stock' });
      else if (!d.autoReplenish) toSupersede.push({ id: p.id, note: 'auto-replenish switched off' });
      else if (p.trigger === 'alarm' && toBeSupersededByDelivery(p, deliveriesByDevice.get(d.drmsId))) {
        const at = deliveryAtOrAfter(deliveriesByDevice.get(d.drmsId)?.[p.colour as ReplenishColour], p.alarmAt ?? p.createdAt)!;
        toSupersede.push({ id: p.id, note: `toner changed after alarm (Delivery ${londonDay(at)})` });
        deliveryNoteIds.add(p.id);
      } else if (p.trigger === 'threshold' && p.colour !== 'waste' && isRecovered(levels[p.colour], thresholds[p.colour])) {
        toSupersede.push({ id: p.id, note: 'level recovered' });
      }
    }
    const superseded = new Set(toSupersede.map((s) => s.id));
    for (const s of toSupersede) {
      const updated = await db
        .update(replenishmentProposals)
        .set({ status: 'superseded', decidedAt: now, note: s.note })
        .where(and(eq(replenishmentProposals.id, s.id), eq(replenishmentProposals.status, 'pending')))
        .returning({ id: replenishmentProposals.id });
      stats.superseded += updated.length;
      if (deliveryNoteIds.has(s.id)) stats.alarmSupersededByDelivery += updated.length;
    }

    const history: Partial<Record<ReplenishColour, ColourHistory>> = {};
    for (const colour of ['black', 'cyan', 'magenta', 'yellow', 'waste'] as const) {
      const live = mine.some((p) => p.colour === colour && (p.status === 'pending' || p.status === 'approved') && !superseded.has(p.id));
      const rejected = mine
        .filter((p) => p.colour === colour && p.status === 'rejected' && p.decidedAt)
        .map((p) => p.decidedAt!)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      history[colour] = {
        liveProposal: live,
        hasOpenOrder: states?.[colour].open != null,
        lastCompletedAt: states?.[colour].lastCompletedAt ?? null,
        lastRejectedAt: rejected ?? null,
      };
    }

    const result = evaluateDevice({
      vantageEquipmentId: d.vantageEquipmentId,
      isColour: d.isColour,
      autoReplenish: Boolean(d.autoReplenish),
      thresholds,
      levels,
      alarms: alarmsByDevice.get(d.drmsId) ?? [],
      history,
      siteStockCovered: [...coveredColours],
      deliveries: deliveriesByDevice.get(d.drmsId),
      now,
    });
    if (result.skipped === 'auto_off') stats.autoOff++;
    if (result.skipped === 'unlinked' && result.candidates.length === 0) {
      // Only count devices that would otherwise have had something to order.
      if (TONER_COLOURS.some((c) => levels[c] !== null && levels[c]! < thresholds[c]) || alarmsByDevice.has(d.drmsId)) stats.unlinked++;
    }
    stats.suppressed += result.suppressed.length;

    if (result.candidates.length > 0) {
      const inserted = await db
        .insert(replenishmentProposals)
        .values(
          result.candidates.map((c) => ({
            drmsEquipmentId: d.drmsId,
            vantageEquipmentId: d.vantageEquipmentId,
            colour: c.colour,
            trigger: c.trigger,
            level: c.level,
            threshold: c.threshold,
            alarmId: c.alarmId,
            alarmDescription: c.alarmDescription,
            status: 'pending' as const,
            createdAt: now,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: replenishmentProposals.id });
      stats.proposed += inserted.length;
    }
  }

  // After the device loop, so a threshold proposal raised just now already counts as covering the spare.
  const spare = await evaluateSpareBlack(db, now, siteStock.covered);
  Object.assign(stats, { spareChanges: spare.changes, spareProposed: spare.proposed, spareCovered: spare.covered, spareIneligible: spare.ineligible });

  // Holds are advisory: a failure here must not fail the run, or no proposals would be raised at all.
  try {
    Object.assign(stats, await applyHolds(db, now));
  } catch (err) {
    Object.assign(stats, { holdError: errorMessage(err) });
    console.error('[replenish-evaluate] holds failed; clearing holds so pending proposals fall back to Review', err);
    // Stale holds would keep rows hidden from Review indefinitely, so fail open. Its own try/catch: the run still succeeds.
    try {
      await db
        .update(replenishmentProposals)
        .set({ holdReason: null, holdDetail: null })
        .where(and(eq(replenishmentProposals.status, 'pending'), or(isNotNull(replenishmentProposals.holdReason), isNotNull(replenishmentProposals.holdDetail))));
    } catch (clearErr) {
      console.error('[replenish-evaluate] clearing holds failed', clearErr);
    }
  }

  return { status: 'success', stats };
}

/**
 * True when a Delivery for the proposal's colour was received at or after its alarm (falling back to when
 * the proposal was created), so the toner it asks for has already been changed.
 */
function toBeSupersededByDelivery(
  p: { colour: string; alarmAt: Date | null; createdAt: Date },
  deliveries: Partial<Record<ReplenishColour, Date[]>> | undefined,
): boolean {
  return deliveryAtOrAfter(deliveries?.[p.colour as ReplenishColour], p.alarmAt ?? p.createdAt) !== null;
}

/**
 * Writes (or clears) the hold on pending toner proposals whose last cartridge was probably never
 * fitted. Runs last, so a threshold proposal that has just become a spare-black cover counts as a
 * cover. The candidate set is pending, non-shelf, threshold/alarm, non-waste and not a cover; a pending
 * proposal outside it that still carries a hold gets both columns cleared. Only changed rows are written,
 * each guarded by `status = 'pending'` so an approval or supersede racing this run is never overwritten.
 */
async function applyHolds(db: Db, now: Date): Promise<{ held: number; holdSet: number; holdCleared: number }> {
  const rows = await db
    .select({
      id: replenishmentProposals.id,
      drmsId: replenishmentProposals.drmsEquipmentId,
      colour: replenishmentProposals.colour,
      trigger: replenishmentProposals.trigger,
      shelfId: replenishmentProposals.shelfId,
      holdReason: replenishmentProposals.holdReason,
      holdDetail: replenishmentProposals.holdDetail,
    })
    .from(replenishmentProposals)
    .where(eq(replenishmentProposals.status, 'pending'));
  const coverRows = await db.select({ id: cartridgeChanges.proposalId }).from(cartridgeChanges).where(isNotNull(cartridgeChanges.proposalId));
  const covers = new Set(coverRows.map((r) => r.id!));

  const candidates: HoldCandidate[] = [];
  const stale: number[] = [];
  for (const r of rows) {
    const inSet = r.shelfId === null && (r.trigger === 'threshold' || r.trigger === 'alarm') && r.colour !== 'waste' && !covers.has(r.id);
    if (inSet) candidates.push({ id: r.id, drmsEquipmentId: r.drmsId, colour: r.colour as HoldCandidate['colour'] });
    else if (r.holdReason !== null || r.holdDetail !== null) stale.push(r.id);
  }

  let held = 0;
  let holdSet = 0;
  let holdCleared = 0;
  const write = async (id: number, reason: 'not_fitted' | 'low_yield' | null, detail: string | null) => {
    const updated = await db
      .update(replenishmentProposals)
      .set({ holdReason: reason, holdDetail: detail })
      .where(and(eq(replenishmentProposals.id, id), eq(replenishmentProposals.status, 'pending')))
      .returning({ id: replenishmentProposals.id });
    return updated.length > 0;
  };

  for (const id of stale) if (await write(id, null, null)) holdCleared++;

  const decisions = await computeHolds(db, candidates, now);
  const stored = new Map(rows.map((r) => [r.id, r]));
  for (const c of candidates) {
    const d = decisions.get(c.id) ?? null;
    const cur = stored.get(c.id)!;
    if (d) held++;
    const reason = d?.reason ?? null;
    const detail = d?.detail ?? null;
    if (cur.holdReason === reason && cur.holdDetail === detail) continue;
    if (!(await write(c.id, reason, detail))) {
      if (d) held--;
      continue;
    }
    if (d) holdSet++;
    else holdCleared++;
  }
  return { held, holdSet, holdCleared };
}
