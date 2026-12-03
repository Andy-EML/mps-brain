import { REPLENISH_COLOURS, deviceDisplayName, type ReplenishColour } from '@mps/core';
import { and, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../client';
import {
  cartridgeChanges,
  drmsEquipment,
  replenishmentOrders,
  replenishmentProposals,
  users,
  vantageEquipment,
  vantageSalesOrders,
  type OrderStatus,
  type ProposalStatus,
  type ProposalTrigger,
} from '../schema';
import { getOrderStates, type OrderRef } from './order-state';
import { effectiveSettingsSubquery, type SettingSource } from './settings';
import { listShelfSummariesByIds } from './site-stock';
import { compareBy, counterPivotSubquery, drmsEquipmentName, effectiveToner, toNumberOrNull, type SortSpec, type SortValue } from './shared';

/**
 * The toner-order review queue (`/orders`), its header stats and the device page's replenishment
 * card. Read-only; the decisions that change these rows live in `./replenishment-actions`.
 */

export type QueueTab = 'review' | 'on-site' | 'in-progress' | 'ordered' | 'rejected';

/** How far back the *Ordered* and *Rejected* tabs look. */
export const ORDERED_TAB_DAYS = 90;
export const REJECTED_TAB_DAYS = 30;
const DEFAULT_QUEUE_LIMIT = 200;
const DEVICE_PAGE_ORDERS = 10;

export interface QueueProposal {
  id: number;
  colour: ReplenishColour;
  trigger: ProposalTrigger;
  /** Toner % when the proposal was raised; null for waste. */
  level: number | null;
  /** The device's **effective** threshold now (not the one stored at proposal time); null for waste. */
  threshold: number | null;
  thresholdSource: SettingSource | null;
  /** Latest reading from the counter pivot; null for waste or when there is none. */
  currentLevel: number | null;
  alarmDescription: string | null;
  quantity: number;
  status: ProposalStatus;
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  note: string | null;
  /** Why a pending proposal is held back from *review* (it shows on *on-site*); null when it is not held. */
  holdReason: 'not_fitted' | 'low_yield' | null;
  holdDetail: string | null;
  /** The site-stock shelf a top-up proposal belongs to; null for ordinary proposals. */
  shelfId: number | null;
  /** The MPS order this proposal went into (approved, ordered, or rejected from one); null before a decision. */
  orderId: number | null;
  /**
   * The reference of the Vantage sales order that closed this proposal (the watcher matched it), or of
   * the service call whose toner closed it ("Call 2611-0046"); null if none did.
   */
  salesOrderReference: string | null;
  /** The newest order of this colour on the device's current Vantage equipment, open or not. */
  lastOrder: (OrderRef & { open: boolean }) | null;
  openOrder: OrderRef | null;
  /**
   * For a `spare_used` proposal: the detected cartridge change (`cartridge_changes`, outcome
   * `proposed`) that raised it — when, and for a level change the readings either side. Null for
   * every other trigger, or when the change row is missing.
   */
  change: CartridgeChangeRef | null;
}

export interface CartridgeChangeRef {
  source: 'empty_alarm' | 'level';
  changedAt: Date;
  lowLevel: number | null;
  highLevel: number | null;
}

export interface QueueOrder {
  id: number;
  status: OrderStatus;
  vantageReference: string | null;
  isOnHold: boolean | null;
  error: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  createdBy: string | null;
}

export interface QueueDevice {
  drmsId: string;
  /** The card heading: see `deviceDisplayName` (@mps/core). */
  displayName: string;
  name: string | null;
  model: string | null;
  serial: string | null;
  customerName: string | null;
  location: string | null;
  /** The current link's Vantage equipment; null when the device is unlinked. */
  vantageEquipmentId: number | null;
  /** `drms_equipment.is_colour`: a mono device has only a black cartridge. */
  isColour: boolean;
  /**
   * Effective toner % for every cartridge from the counter pivot, proposed or not (100 when a newer
   * Toner Delivery alarm says a cartridge was fitted); null when there is no reading (always for
   * cyan/magenta/yellow on a mono device).
   */
  tonerLevels: Record<TonerColour, number | null>;
  /** Colours whose level is 100 because of a Delivery, with the date of the new cartridge. */
  tonerNew?: Partial<Record<TonerColour, Date>>;
  /** Set when any of the device's proposals is a shelf top-up. */
  shelf: { id: number; siteName: string; familyName: string; machines: number } | null;
  proposals: QueueProposal[];
  orders: QueueOrder[];
}

const decider = alias(users, 'decider');
const creator = alias(users, 'creator');

type ProposalRow = Awaited<ReturnType<typeof selectProposals>>[number];
type OrderRow = Awaited<ReturnType<typeof selectOrders>>[number];

function selectProposals(db: Db, where: SQL | undefined) {
  const p = replenishmentProposals;
  return db
    .select({
      id: p.id,
      drmsId: p.drmsEquipmentId,
      colour: p.colour,
      trigger: p.trigger,
      level: p.level,
      alarmDescription: p.alarmDescription,
      quantity: p.quantity,
      status: p.status,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt,
      decidedBy: decider.username,
      note: p.note,
      holdReason: p.holdReason,
      holdDetail: p.holdDetail,
      shelfId: p.shelfId,
      orderId: p.orderId,
      salesOrderReference: sql<string | null>`coalesce(${vantageSalesOrders.reference}, case when ${p.vantageWorkItemId} is not null then 'Call ' || coalesce(${p.vantageWorkReference}, 'without a reference') end)`,
      changeSource: cartridgeChanges.source,
      changedAt: cartridgeChanges.changedAt,
      changeLowLevel: cartridgeChanges.lowLevel,
      changeHighLevel: cartridgeChanges.highLevel,
    })
    .from(p)
    .leftJoin(decider, eq(decider.id, p.decidedBy))
    .leftJoin(vantageSalesOrders, eq(vantageSalesOrders.vantageId, p.vantageSalesOrderId))
    // A change proposes at most once, so this adds at most one row per proposal.
    .leftJoin(cartridgeChanges, and(eq(cartridgeChanges.proposalId, p.id), eq(cartridgeChanges.outcome, 'proposed')))
    .where(where);
}

function selectOrders(db: Db, where: SQL | undefined, limit?: number) {
  const o = replenishmentOrders;
  const q = db
    .select({
      id: o.id,
      drmsId: o.drmsEquipmentId,
      status: o.status,
      vantageReference: o.vantageReference,
      isOnHold: o.isOnHold,
      error: o.error,
      createdAt: o.createdAt,
      submittedAt: o.submittedAt,
      createdBy: creator.username,
    })
    .from(o)
    .leftJoin(creator, eq(creator.id, o.createdBy))
    .where(where)
    .orderBy(desc(o.createdAt), desc(o.id));
  return limit === undefined ? q : q.limit(limit);
}

type TonerColour = Exclude<ReplenishColour, 'waste'>;
interface DeviceContext {
  device: Omit<QueueDevice, 'proposals' | 'orders' | 'shelf'>;
  thresholds: Record<TonerColour, { value: number | null; source: SettingSource }>;
}

/** Display fields, effective thresholds and current levels for a set of devices, in one query. */
async function deviceContexts(db: Db, drmsIds: string[]): Promise<Map<string, DeviceContext>> {
  const out = new Map<string, DeviceContext>();
  if (drmsIds.length === 0) return out;
  const eff = effectiveSettingsSubquery(db);
  const pivot = counterPivotSubquery(db);
  const rows = await db
    .select({
      drmsId: drmsEquipment.drmsId,
      name: drmsEquipment.productName,
      equipmentName: drmsEquipmentName(),
      model: drmsEquipment.modelName,
      serial: drmsEquipment.serial,
      isColour: drmsEquipment.isColour,
      drmsCustomerName: drmsEquipment.customerName,
      vantageCustomerName: vantageEquipment.customerName,
      location: vantageEquipment.location,
      vantageEquipmentId: eff.vantageEquipmentId,
      tBlack: eff.thresholdBlack,
      sBlack: eff.thresholdBlackSource,
      tCyan: eff.thresholdCyan,
      sCyan: eff.thresholdCyanSource,
      tMagenta: eff.thresholdMagenta,
      sMagenta: eff.thresholdMagentaSource,
      tYellow: eff.thresholdYellow,
      sYellow: eff.thresholdYellowSource,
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
    // `eff.vantageEquipmentId` is the current (not unlinked) link, so this is the live customer.
    .leftJoin(vantageEquipment, eq(vantageEquipment.vantageId, eff.vantageEquipmentId))
    .leftJoin(pivot, eq(pivot.drmsId, drmsEquipment.drmsId))
    .where(inArray(drmsEquipment.drmsId, drmsIds));

  for (const r of rows) {
    const customerName = r.vantageCustomerName ?? r.drmsCustomerName;
    out.set(r.drmsId, {
      device: {
        drmsId: r.drmsId,
        displayName: deviceDisplayName({ equipmentName: r.equipmentName, customerName, model: r.model, serial: r.serial, drmsId: r.drmsId }),
        name: r.name,
        model: r.model,
        serial: r.serial,
        customerName,
        location: r.location,
        vantageEquipmentId: r.vantageEquipmentId,
        isColour: r.isColour,
        ...(({ toner, tonerNew }) => ({ tonerLevels: toner, tonerNew }))(effectiveToner(r)),
      },
      thresholds: {
        black: { value: toNumberOrNull(r.tBlack), source: r.sBlack },
        cyan: { value: toNumberOrNull(r.tCyan), source: r.sCyan },
        magenta: { value: toNumberOrNull(r.tMagenta), source: r.sMagenta },
        yellow: { value: toNumberOrNull(r.tYellow), source: r.sYellow },
      },
    });
  }
  return out;
}

const colourRank = (c: ReplenishColour) => REPLENISH_COLOURS.indexOf(c);

/**
 * Groups proposal and order rows by device and decorates each proposal with its context: effective
 * threshold and source, the current level, and the colour's last/open order (`getOrderStates`,
 * keyed by the device's **current** Vantage equipment). Three queries whatever the row count.
 * Devices come back in first-seen order; callers sort.
 */
async function assemble(db: Db, proposals: ProposalRow[], orders: OrderRow[], now: Date): Promise<QueueDevice[]> {
  const ids = [...new Set([...proposals.map((p) => p.drmsId), ...orders.map((o) => o.drmsId)])];
  const contexts = await deviceContexts(db, ids);
  const linked = [...new Set([...contexts.values()].map((c) => c.device.vantageEquipmentId).filter((v): v is number => v !== null))];
  const states = await getOrderStates(db, linked, now);

  const shelfIds = [...new Set(proposals.map((p) => p.shelfId).filter((v): v is number => v !== null))];
  const shelves = new Map((await listShelfSummariesByIds(db, shelfIds)).map((s) => [s.id, s]));

  const devices = new Map<string, QueueDevice>();
  for (const id of ids) {
    const ctx = contexts.get(id);
    if (!ctx) continue;
    devices.set(id, { ...ctx.device, shelf: null, proposals: [], orders: [] });
  }
  for (const p of proposals) {
    const ctx = contexts.get(p.drmsId);
    const device = devices.get(p.drmsId);
    if (!ctx || !device) continue;
    const toner = p.colour === 'waste' ? null : p.colour;
    const state = device.vantageEquipmentId === null ? undefined : states.get(device.vantageEquipmentId)?.[p.colour];
    device.proposals.push({
      id: p.id,
      colour: p.colour,
      trigger: p.trigger,
      level: p.level,
      threshold: toner ? ctx.thresholds[toner].value : null,
      thresholdSource: toner ? ctx.thresholds[toner].source : null,
      currentLevel: toner ? ctx.device.tonerLevels[toner] : null,
      alarmDescription: p.alarmDescription,
      quantity: p.quantity,
      status: p.status,
      createdAt: p.createdAt,
      decidedAt: p.decidedAt,
      decidedBy: p.decidedBy,
      note: p.note,
      holdReason: p.holdReason,
      holdDetail: p.holdDetail,
      shelfId: p.shelfId,
      orderId: p.orderId,
      salesOrderReference: p.salesOrderReference,
      lastOrder: state?.last ?? null,
      openOrder: state?.open ?? null,
      change:
        p.changeSource && p.changedAt
          ? { source: p.changeSource, changedAt: p.changedAt, lowLevel: p.changeLowLevel, highLevel: p.changeHighLevel }
          : null,
    });
    const shelf = p.shelfId === null ? undefined : shelves.get(p.shelfId);
    if (shelf && !device.shelf) device.shelf = { id: shelf.id, siteName: shelf.siteName, familyName: shelf.familyName, machines: shelf.machines };
  }
  for (const o of orders) {
    const { drmsId, ...order } = o;
    devices.get(drmsId)?.orders.push(order);
  }
  for (const d of devices.values()) {
    d.proposals.sort((a, b) => colourRank(a.colour) - colourRank(b.colour) || b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
    d.orders.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  }
  return [...devices.values()];
}

/** Review order: the emptiest cartridge first (no reading last), then name. */
function byUrgency(a: QueueDevice, b: QueueDevice): number {
  const low = (d: QueueDevice) => Math.min(...d.proposals.map((p) => p.currentLevel ?? Infinity));
  return low(a) - low(b) || a.displayName.localeCompare(b.displayName) || a.drmsId.localeCompare(b.drmsId);
}

/** The other tabs: most recent activity (order sent or raised, proposal decided) first. */
function byRecency(a: QueueDevice, b: QueueDevice): number {
  const latest = (d: QueueDevice) =>
    Math.max(
      ...d.orders.map((o) => (o.submittedAt ?? o.createdAt).getTime()),
      ...d.proposals.map((p) => (p.decidedAt ?? p.createdAt).getTime()),
    );
  return latest(b) - latest(a) || a.drmsId.localeCompare(b.drmsId);
}

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);

/**
 * One tab of the toner-order queue, grouped by device.
 *
 * - *review*: devices with a `pending` proposal that is not held (only those shown);
 * - *on-site*: devices with a `pending` proposal carrying a hold (`hold_reason`), probably already on site;
 * - *in-progress*: orders `queued`, and their proposals. A `cancelled` order is on no tab; its proposals went to *review* or *rejected*;
 * - *ordered*: orders `submitted` in the last {@link ORDERED_TAB_DAYS} days;
 * - *rejected*: proposals `rejected|superseded` in the last {@link REJECTED_TAB_DAYS} days.
 *
 * `limit` caps the number of devices.
 */
export async function listReplenishmentQueue(
  db: Db,
  args: { tab: QueueTab; limit?: number; now?: Date },
): Promise<QueueDevice[]> {
  const devices = await loadQueue(db, args.tab, args.now ?? new Date());
  devices.sort(tabOrder(args.tab));
  return devices.slice(0, args.limit ?? DEFAULT_QUEUE_LIMIT);
}

export const QUEUE_SORT_KEYS = ['urgency', 'recent', 'customer', 'device'] as const;
export type QueueSortKey = (typeof QUEUE_SORT_KEYS)[number];

const QUEUE_SORT: Record<'customer' | 'device', (d: QueueDevice) => SortValue> = {
  customer: (d) => d.customerName,
  device: (d) => d.displayName,
};

const tabOrder = (tab: QueueTab) => (tab === 'review' || tab === 'on-site' ? byUrgency : byRecency);

/**
 * The tab devices in the chosen order. urgency and recent are the review and the other tabs own
 * orders (descending reverses them); customer and device sort by name, blanks last, device id as
 * tiebreak. No sort (or an unknown key) is the tab default.
 */
export function sortQueueDevices(devices: QueueDevice[], tab: QueueTab, sort?: SortSpec<QueueSortKey>): QueueDevice[] {
  const rows = [...devices];
  if (!sort || !(QUEUE_SORT_KEYS as readonly string[]).includes(sort.key)) return rows.sort(tabOrder(tab));
  if (sort.key === 'urgency' || sort.key === 'recent') {
    const base = sort.key === 'urgency' ? byUrgency : byRecency;
    return rows.sort(sort.dir === 'desc' ? (a, b) => base(b, a) : base);
  }
  return rows.sort(compareBy(QUEUE_SORT, { key: sort.key, dir: sort.dir }, (d) => d.drmsId));
}

/** One page of a tab, sorted then sliced; total is every device on the tab (the old limit cap does not apply). */
export async function listReplenishmentQueuePage(
  db: Db,
  args: { tab: QueueTab; sort?: SortSpec<QueueSortKey>; limit: number; offset: number; now?: Date },
): Promise<{ rows: QueueDevice[]; total: number }> {
  const sorted = sortQueueDevices(await loadQueue(db, args.tab, args.now ?? new Date()), args.tab, args.sort);
  return { rows: sorted.slice(args.offset, args.offset + args.limit), total: sorted.length };
}

async function loadQueue(db: Db, tab: QueueTab, now: Date): Promise<QueueDevice[]> {
  const p = replenishmentProposals;
  const o = replenishmentOrders;
  let devices: QueueDevice[];

  if (tab === 'review' || tab === 'on-site' || tab === 'rejected') {
    const where =
      tab === 'review'
        ? and(eq(p.status, 'pending'), isNull(p.holdReason))
        : tab === 'on-site'
          ? and(eq(p.status, 'pending'), isNotNull(p.holdReason))
          : and(inArray(p.status, ['rejected', 'superseded']), gte(p.decidedAt, daysBefore(now, REJECTED_TAB_DAYS)));
    devices = await assemble(db, await selectProposals(db, where), [], now);
  } else {
    const where =
      tab === 'in-progress'
        ? eq(o.status, 'queued')
        : and(eq(o.status, 'submitted'), gte(o.submittedAt, daysBefore(now, ORDERED_TAB_DAYS)));
    const orders = await selectOrders(db, where);
    const proposals = orders.length === 0 ? [] : await selectProposals(db, inArray(p.orderId, orders.map((x) => x.id)));
    devices = await assemble(db, proposals, orders, now);
  }

  return devices;
}

export interface ReplenishmentStats {
  awaitingReviewDevices: number;
  awaitingReviewProposals: number;
  /** Distinct devices with a held pending proposal (the *on-site* tab). */
  onSiteDevices: number;
  /** Distinct devices with an MPS order still open (see `openMpsOrders`). */
  onOrderDevices: number;
  /** Our orders in flight: `queued`, or `submitted` and not yet completed in Vantage. Never `cancelled`. */
  openMpsOrders: number;
  /** Cartridges on orders that reached Vantage this calendar quarter (UTC). */
  cartridgesThisQuarter: number;
}

/** The queue's header stats, in four queries. */
export async function getReplenishmentStats(db: Db, now: Date = new Date()): Promise<ReplenishmentStats> {
  const p = replenishmentProposals;
  const o = replenishmentOrders;

  const [pending] = await db
    .select({ devices: countDistinct(p.drmsEquipmentId), proposals: count() })
    .from(p)
    .where(and(eq(p.status, 'pending'), isNull(p.holdReason)));
  const [held] = await db
    .select({ devices: countDistinct(p.drmsEquipmentId) })
    .from(p)
    .where(and(eq(p.status, 'pending'), isNotNull(p.holdReason)));

  // A submitted order is open until the pulled Vantage order says it completed; one not pulled yet
  // (no row) is still open, unless service calls closed every colour on it (the toner is on site).
  const closedByCalls = sql`(${o.vantageSalesOrderId} is null and exists (select 1 from ${p} where ${p.orderId} = ${o.id} and ${p.status} = 'ordered' and ${p.vantageWorkItemId} is not null) and not exists (select 1 from ${p} where ${p.orderId} = ${o.id} and ${p.status} = 'ordered' and ${p.vantageWorkItemId} is null))`;
  const open = sql`(${o.status} = 'queued' or (${o.status} = 'submitted' and ${vantageSalesOrders.completedDate} is null and not ${closedByCalls}))`;
  const [orders] = await db
    .select({
      onOrderDevices: sql<number>`count(distinct ${o.drmsEquipmentId}) filter (where ${open})`,
      openMpsOrders: sql<number>`count(*) filter (where ${open})`,
    })
    .from(o)
    .leftJoin(vantageSalesOrders, eq(vantageSalesOrders.vantageId, o.vantageSalesOrderId));

  const quarterMonth = now.getUTCMonth() - (now.getUTCMonth() % 3);
  const quarterStart = new Date(Date.UTC(now.getUTCFullYear(), quarterMonth, 1));
  const quarterEnd = new Date(Date.UTC(now.getUTCFullYear(), quarterMonth + 3, 1));
  const [cartridges] = await db
    .select({ n: sql<number>`coalesce(sum(${p.quantity}), 0)` })
    .from(p)
    .innerJoin(o, eq(o.id, p.orderId))
    .where(and(eq(p.status, 'ordered'), gte(o.submittedAt, quarterStart), lt(o.submittedAt, quarterEnd)));

  return {
    awaitingReviewDevices: Number(pending?.devices ?? 0),
    awaitingReviewProposals: Number(pending?.proposals ?? 0),
    onSiteDevices: Number(held?.devices ?? 0),
    onOrderDevices: Number(orders?.onOrderDevices ?? 0),
    openMpsOrders: Number(orders?.openMpsOrders ?? 0),
    cartridgesThisQuarter: Number(cartridges?.n ?? 0),
  };
}

/** Devices with a pending proposal that is not held — the sidebar badge (the *review* count). */
export async function countAwaitingReview(db: Db): Promise<number> {
  const [r] = await db
    .select({ n: countDistinct(replenishmentProposals.drmsEquipmentId) })
    .from(replenishmentProposals)
    .where(and(eq(replenishmentProposals.status, 'pending'), isNull(replenishmentProposals.holdReason)));
  return Number(r?.n ?? 0);
}

/** The device page's card: live (`pending|approved`) proposals and the last few MPS orders. */
export async function listDeviceReplenishment(
  db: Db,
  drmsId: string,
  now: Date = new Date(),
): Promise<{ proposals: QueueProposal[]; orders: QueueOrder[] }> {
  const p = replenishmentProposals;
  const [proposals, orders] = await Promise.all([
    selectProposals(db, and(eq(p.drmsEquipmentId, drmsId), inArray(p.status, ['pending', 'approved']))),
    selectOrders(db, eq(replenishmentOrders.drmsEquipmentId, drmsId), DEVICE_PAGE_ORDERS),
  ]);
  const [device] = await assemble(db, proposals, orders, now);
  return { proposals: device?.proposals ?? [], orders: device?.orders ?? [] };
}
