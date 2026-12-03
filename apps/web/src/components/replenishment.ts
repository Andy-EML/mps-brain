import { REPLENISH_COLOURS, type ReplenishColour } from '@mps/core';
import type { OrderStatus, ProposalStatus, ProposalTrigger } from '@mps/db';
import type { CartridgeChangeRef, EffectiveSettings, QueueProposal, SettingSource } from '@mps/db/queries';
import type { Tone } from '@/components/toner';
// Relative, not `@/lib/format`: Vitest has no `@/` alias and this module is unit-tested.
import { formatDate, formatDayMonth } from '../lib/format';
import { deviceOriginParams, safeBackPath } from '../lib/device-origin';
import { hrefWith } from '../lib/href';

/**
 * Pure display helpers for the toner-order queue (`/orders`). Free of JSX so they can be
 * unit-tested without a DOM.
 */

const COLOUR_LABELS: Record<ReplenishColour, string> = {
  black: 'Black',
  cyan: 'Cyan',
  magenta: 'Magenta',
  yellow: 'Yellow',
  waste: 'Waste toner box',
};

/** `waste` → `Waste toner box`, as the mockup's cartridge list names it. */
export function colourLabel(colour: ReplenishColour): string {
  return COLOUR_LABELS[colour];
}

export interface TriggerFields {
  trigger: ProposalTrigger;
  level?: number | null;
  threshold?: number | null;
  alarmDescription?: string | null;
  /** For a site stock top-up: the consumable whose spare was used, and when (the proposal time). */
  colour?: ReplenishColour;
  createdAt?: Date | string | null;
  /** For a `spare_used` proposal: the detected cartridge change that raised it. */
  change?: CartridgeChangeRef | null;
}

/**
 * A `spare_used` proposal's reason: `Spare used: black changed 12 Nov (3% → 92%)` for a level
 * change, `Spare used: Toner Empty(K) 12 Nov` for one seen as an Empty alarm. Without the change
 * row it falls back on the proposal's own alarm text and date.
 */
function spareUsedLabel(p: TriggerFields): string {
  const change = p.change ?? null;
  const when = formatDayMonth(change?.changedAt ?? p.createdAt);
  const alarm = p.alarmDescription?.trim();
  if (change?.source === 'empty_alarm' || (!change && alarm)) {
    return `Spare used: ${alarm || 'Toner Empty(K)'} ${when}`;
  }
  const levels =
    change?.lowLevel != null && change.highLevel != null
      ? ` (${Math.round(change.lowLevel)}% → ${Math.round(change.highLevel)}%)`
      : '';
  return `Spare used: black changed ${when}${levels}`;
}

/**
 * Why the proposal exists: `4% · below 10%`, `DRMS alarm: Toner Near Empty(C)`, a spare used
 * (`Spare used: black changed 12 Nov (3% → 92%)`), or for a site
 * stock top-up `Refill shelf: black spare used 19 Oct 2026 (Reception C450i)` — `deviceName` is the
 * machine that raised it, left out when not given (the device page is that machine).
 */
export function triggerLabel(p: TriggerFields, deviceName?: string): string {
  if (p.trigger === 'spare_used') return spareUsedLabel(p);
  if (p.trigger === 'site_stock') {
    // A shelf refill, not the machine's own order: the machine took a spare, so the shelf is one short.
    const what = p.colour ? `${colourLabel(p.colour).toLowerCase()} spare` : 'spare';
    const where = deviceName ? ` (${deviceName})` : '';
    return `Refill shelf: ${what} used ${formatDate(p.createdAt)}${where}`;
  }
  if (p.trigger === 'alarm') {
    const description = p.alarmDescription?.trim();
    return description ? `DRMS alarm: ${description}` : 'DRMS alarm';
  }
  const level = p.level == null ? '—' : `${Math.round(p.level)}%`;
  return p.threshold == null ? level : `${level} · below ${p.threshold}%`;
}

/** Where the effective threshold was set: `customer setting`. */
export function sourceLabel(source: SettingSource): string {
  return `${source} setting`;
}

export interface CompactProposalText {
  /** Beside the colour name: the level now (or when proposed), `—` for none; null for a top-up. */
  level: string | null;
  /** A short tag after the level: `below threshold`, `DRMS alarm`; null for a top-up. */
  tag: string | null;
  /** The muted second line: `Threshold 15% · default setting · proposed at 2%`, the alarm text, or the top-up reason. */
  detail: string;
}

/**
 * The narrow (device page) proposal line split into short pieces, so a ~300px card can show the
 * colour and level on one line and the reason on the next instead of wrapping one long sentence a
 * word at a time. The wide `/orders` row keeps `triggerLabel` as one line.
 */
export function compactProposalText(
  p: TriggerFields & { currentLevel?: number | null; thresholdSource?: SettingSource | null },
  deviceName?: string,
): CompactProposalText {
  if (p.trigger === 'site_stock') {
    // A top-up restocks the shelf: this machine's own level says nothing about it.
    return { level: null, tag: null, detail: triggerLabel(p, deviceName) };
  }
  const now = p.currentLevel ?? p.level ?? null;
  const level = now == null ? '—' : `${Math.round(now)}%`;
  if (p.trigger === 'alarm') {
    const description = p.alarmDescription?.trim();
    return { level, tag: 'DRMS alarm', detail: description || 'Raised by a DRMS consumable alarm' };
  }
  if (p.trigger === 'spare_used') return { level, tag: 'spare used', detail: spareUsedLabel(p) };
  const parts: string[] = [];
  if (p.threshold != null) parts.push(`Threshold ${p.threshold}%`);
  if (p.thresholdSource) parts.push(sourceLabel(p.thresholdSource));
  // The level when proposed only adds something once a newer reading has moved it.
  if (p.level != null && p.currentLevel != null && Math.round(p.level) !== Math.round(p.currentLevel)) {
    parts.push(`proposed at ${Math.round(p.level)}%`);
  }
  return { level, tag: p.threshold == null ? null : 'below threshold', detail: parts.join(' · ') };
}

/**
 * Where an effective setting on the device page came from, with who set it and when: `default`,
 * `customer setting · by jo, 3 Aug 2026`, `set on this device by admin, 21 Aug 2026`. The who/when
 * is the settings row's, so it is when that row last changed, not necessarily this one field.
 */
export function settingOrigin(
  source: SettingSource,
  rows: Pick<EffectiveSettings, 'deviceRow' | 'customerRow'>,
): string {
  if (source === 'default') return 'default';
  const row = source === 'device' ? rows.deviceRow : rows.customerRow;
  if (source === 'device') {
    const who = row?.updatedBy ? ` by ${row.updatedBy}` : '';
    const when = row ? `, ${formatDate(row.updatedAt)}` : '';
    return `set on this device${who}${when}`;
  }
  if (!row) return 'customer setting';
  const by = [row.updatedBy ? `by ${row.updatedBy}` : null, formatDate(row.updatedAt)].filter(Boolean).join(', ');
  return `customer setting · ${by}`;
}

const ORDER_TONES: Record<OrderStatus, Tone> = {
  queued: 'warn',
  submitted: 'ok',
  cancelled: 'muted',
};

/** The badge tone for one of our orders. */
export function orderStatusTone(status: OrderStatus): Tone {
  return ORDER_TONES[status];
}

const ORDER_LABELS: Record<OrderStatus, string> = {
  queued: 'Queued',
  submitted: 'Ordered',
  cancelled: 'Cancelled',
};

/** The badge text for one of our orders. */
export function orderStatusLabel(status: OrderStatus): string {
  return ORDER_LABELS[status];
}

/**
 * A partly matched order, as two short phrases: the colours already in Vantage with their sales
 * order reference ("Black SO2609-07"), and the colours still waiting ("Cyan, Magenta"). Null unless
 * the order has both: the watcher closes colours one at a time and the order stays In progress while
 * any is still `approved`. A colour rejected earlier is neither.
 */
export function orderProgress(
  proposals: { colour: ReplenishColour; status: ProposalStatus; salesOrderReference: string | null }[],
): { inVantage: string; waiting: string } | null {
  const byColour = (a: { colour: ReplenishColour }, b: { colour: ReplenishColour }) => REPLENISH_COLOURS.indexOf(a.colour) - REPLENISH_COLOURS.indexOf(b.colour);
  const done = proposals.filter((p) => p.status === 'ordered').sort(byColour);
  const waiting = proposals.filter((p) => p.status === 'approved').sort(byColour);
  if (done.length === 0 || waiting.length === 0) return null;
  return {
    inVantage: done.map((p) => [colourLabel(p.colour), p.salesOrderReference].filter(Boolean).join(' ')).join(', '),
    waiting: waiting.map((p) => colourLabel(p.colour)).join(', '),
  };
}

/**
 * Where an order sits on `/orders`: the In progress tab until it has reached Vantage. Null for a
 * `cancelled` order, which no tab lists.
 */
export function orderHref(status: OrderStatus): string | null {
  if (status === 'cancelled') return null;
  return status === 'submitted' ? '/orders?tab=ordered' : '/orders?tab=in-progress';
}

/** `?error=` codes from the queue's actions (`ReplenishmentErrorCode`), as sentences. */
const DECISION_ERRORS: Record<string, string> = {
  not_pending: 'Someone else has already decided one of those proposals — the list has been refreshed.',
  unlinked: 'That device is no longer linked to Vantage equipment, so it cannot be ordered for.',
  bad_quantity: 'Quantities are whole numbers from 1 to 20.',
  mixed_devices: 'Those proposals belong to different devices. Approve one device at a time.',
  empty: 'Nothing was selected. Tick at least one cartridge first.',
  not_found: 'That order or proposal no longer exists — the list has been refreshed.',
  bad_state:
    'That order has moved on since the page loaded, or is missing something it needs (an order that exists in Vantage needs its reference).',
};

/** The sentence for an `?error=` code from the toner-order actions, on `/orders` or a device page. */
export function replenishmentErrorMessage(code: string): string {
  return DECISION_ERRORS[code] ?? 'That did not work. Refresh the page and try again.';
}

/**
 * Where an approve/reject action sends a refused decision (`?error=` is appended): the form's
 * hidden `back` says which page it sat on — the queue's own URL (tab, page, sort, rows; anything
 * that is not a same-site `/orders` URL is ignored, and an old `error` is dropped), its Probably on
 * site or In progress tab, or the device page's Replenishment card.
 */
export function decisionBackPath(back: unknown, drmsId: unknown, origin?: { from?: unknown; back?: unknown }): string {
  if (typeof back === 'string' && back.startsWith('/')) {
    const path = safeBackPath(back, '/orders');
    if (path === null) return '/orders';
    const url = new URL(path, 'http://orders.invalid');
    url.searchParams.delete('error');
    const query = url.searchParams.toString();
    return query ? `/orders?${query}` : '/orders';
  }
  if (back === 'in-progress') return '/orders?tab=in-progress';
  if (back === 'on-site') return '/orders?tab=on-site';
  // The device page keeps its own from/back, so its Back link still returns to the list it came from.
  if (back === 'device' && typeof drmsId === 'string' && drmsId !== '') {
    return hrefWith(`/devices/${encodeURIComponent(drmsId)}`, deviceOriginParams(origin?.from, origin?.back));
  }
  return '/orders';
}

/** The Rejected tab's line for a superseded proposal: the engine's note says why. */
export function supersededText(note: string | null): string {
  return note ? `Superseded: ${note}` : 'Superseded';
}

const PROPOSAL_STATUS: Record<ProposalStatus, { text: string; href: string }> = {
  pending: { text: 'Awaiting review', href: '/orders' },
  approved: { text: 'Approved', href: '/orders?tab=in-progress' },
  ordered: { text: 'Ordered', href: '/orders?tab=ordered' },
  rejected: { text: 'Rejected', href: '/orders?tab=rejected' },
  superseded: { text: 'Superseded', href: '/orders?tab=rejected' },
};

/**
 * A proposal's status on the device page's Replenishment card, and the `/orders` tab that lists
 * it. A superseded one says why, as the Rejected tab does ("Superseded: ordered in Vantage (SO…)").
 * A held pending one (its last cartridge probably never fitted) sits on *Probably on site*.
 */
export function proposalStatusLink(p: {
  status: ProposalStatus;
  note: string | null;
  holdReason?: string | null;
}): { text: string; href: string } {
  if (p.status === 'pending' && p.holdReason) return { text: 'Probably on site', href: '/orders?tab=on-site' };
  const entry = PROPOSAL_STATUS[p.status];
  return p.status === 'superseded' ? { ...entry, text: supersededText(p.note) } : entry;
}

/**
 * What is already known about orders for this colour: an open one outranks the last one. Toner an
 * engineer booked on a service call reads "Last: Call 2611-0046 · 10 Nov 2026 (engineer)".
 */
export function orderContext(p: Pick<QueueProposal, 'openOrder' | 'lastOrder'>): { text: string; open: boolean } | null {
  if (p.openOrder) {
    const ref = p.openOrder.reference ?? 'without a reference';
    return { text: `Open order ${ref}${p.openOrder.orderDate ? ` · ${formatDate(p.openOrder.orderDate)}` : ''}`, open: true };
  }
  if (p.lastOrder) {
    const ref = p.lastOrder.reference ?? '—';
    const by = p.lastOrder.source === 'service_call' ? ' (engineer)' : '';
    return { text: `Last: ${ref}${p.lastOrder.orderDate ? ` · ${formatDate(p.lastOrder.orderDate)}` : ''}${by}`, open: false };
  }
  return null;
}
