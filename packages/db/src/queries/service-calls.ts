import { asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../client';
import { vantageEngineers, vantageWorkVisits } from '../schema';
import { callReference, usedWorkItems } from './service-call-toner';

/** Calls the device page's *Service calls* card shows. */
export const SERVICE_CALL_LIMIT = 6;

/** Bookings (firmware updates, booked callouts) are not engineer call-outs, so a call made only of them is left out. */
const BOOKING = 'booking';

/** One part fitted on a call (`WorkItems` with status Used), summed over the call's visits. */
export interface ServiceCallPart {
  partNumber: string | null;
  description: string;
  /** Null when Vantage sent no quantity on any of the lines. */
  quantity: number | null;
}

/**
 * One Vantage call (a `Work`, i.e. all its work units / visits together) for a machine. Read-only,
 * from the nightly `vantage_work_visits` copy.
 */
export interface ServiceCall {
  workId: number;
  /** `Work.Reference`, e.g. 2611-0046; null when Vantage sent none. */
  workReference: string | null;
  /** "Call 2611-0046" (or "Call #9454"). */
  reference: string;
  /** The latest visit's work start, else the latest logged date. */
  date: Date | null;
  /** The category of the call's first non-Booking visit, e.g. "Callout". */
  categoryName: string | null;
  /** Field, Helpdesk, Planned maintenance or Workshop. */
  categoryType: string | null;
  /** Distinct engineer names in visit order; an engineer we have no name for shows as "Engineer #7". */
  engineers: string[];
  /** Sum of the visits' work hours; null when no visit has any. */
  hours: number | null;
  /** The distinct `SymptomDetails` texts, joined with a blank line; null when none. */
  fault: string | null;
  /** The distinct `ActionDetails` texts, joined with a blank line; null when none. */
  action: string | null;
  parts: ServiceCallPart[];
  /** True while Vantage has no completed date for the call. */
  open: boolean;
  /** Work units (visits) on the call. */
  visits: number;
}

/** One `vantage_work_visits` row, as {@link groupServiceCalls} reads it. */
export interface ServiceCallUnit {
  workUnitId: number;
  workId: number;
  workReference: string | null;
  categoryName: string | null;
  categoryType: string | null;
  workStart: Date | null;
  loggedAt: Date | null;
  completedAt: Date | null;
  workHours: number | null;
  actionDetails: string | null;
  raw: unknown;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const time = (d: Date | null): number => (d === null ? Number.NEGATIVE_INFINITY : d.getTime());

function engineerId(raw: unknown): number | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const id = typeof r.EngineerId === 'number' ? r.EngineerId : Number(r.EngineerId);
  return r.EngineerId != null && Number.isInteger(id) ? id : null;
}

function joinDistinct(values: (string | null)[]): string | null {
  const distinct = [...new Set(values.filter((v): v is string => v !== null))];
  return distinct.length > 0 ? distinct.join('\n\n') : null;
}

/**
 * Groups work units into calls, newest first (by {@link ServiceCall.date}, then work id), at most
 * `limit`. A call counts when at least one of its visits is not a Booking; its Booking visits (a
 * "Return to Fit" after a callout) still add their engineer, hours, notes and parts, since they are
 * part of the same call.
 */
export function groupServiceCalls(
  units: ServiceCallUnit[],
  engineerNames: Map<number, string>,
  limit: number = SERVICE_CALL_LIMIT,
): ServiceCall[] {
  const byWork = new Map<number, ServiceCallUnit[]>();
  for (const u of units) {
    const list = byWork.get(u.workId) ?? [];
    list.push(u);
    byWork.set(u.workId, list);
  }

  const calls: ServiceCall[] = [];
  for (const [workId, list] of byWork) {
    // Visit order: work start, then logged, then id.
    list.sort(
      (a, b) =>
        time(a.workStart ?? a.loggedAt) - time(b.workStart ?? b.loggedAt) || a.workUnitId - b.workUnitId,
    );
    const primary = list.find((u) => (u.categoryType ?? '').trim().toLowerCase() !== BOOKING);
    if (!primary) continue;

    const starts = list.map((u) => u.workStart).filter((d): d is Date => d !== null);
    const logged = list.map((u) => u.loggedAt).filter((d): d is Date => d !== null);
    const latest = (ds: Date[]) => ds.reduce<Date | null>((m, d) => (m === null || d > m ? d : m), null);

    const engineers: string[] = [];
    for (const u of list) {
      const id = engineerId(u.raw);
      if (id === null) continue;
      const name = engineerNames.get(id) ?? `Engineer #${id}`;
      if (!engineers.includes(name)) engineers.push(name);
    }

    const hourValues = list.map((u) => u.workHours).filter((h): h is number => h !== null && Number.isFinite(h));

    const parts = new Map<string, ServiceCallPart>();
    for (const u of list) {
      const raw = (u.raw ?? {}) as Record<string, unknown>;
      for (const it of usedWorkItems(raw.WorkItems)) {
        const key = `${it.partNumber ?? ''}|${it.description}`;
        const seen = parts.get(key);
        if (!seen) parts.set(key, { partNumber: it.partNumber, description: it.description, quantity: it.quantity });
        else if (it.quantity !== null) seen.quantity = (seen.quantity ?? 0) + it.quantity;
      }
    }

    const workReference = list.map((u) => text(u.workReference)).find((r) => r !== null) ?? null;
    calls.push({
      workId,
      workReference,
      reference: callReference(workReference, workId),
      date: latest(starts) ?? latest(logged),
      categoryName: primary.categoryName,
      categoryType: primary.categoryType,
      engineers,
      hours: hourValues.length > 0 ? hourValues.reduce((s, h) => s + h, 0) : null,
      fault: joinDistinct(list.map((u) => text(((u.raw ?? {}) as Record<string, unknown>).SymptomDetails))),
      action: joinDistinct(list.map((u) => text(u.actionDetails))),
      parts: [...parts.values()],
      // Every unit carries the call's `Work.CompletedDate`.
      open: list.some((u) => u.completedAt === null),
      visits: list.length,
    });
  }

  return calls
    .sort((a, b) => time(b.date) - time(a.date) || b.workId - a.workId)
    .slice(0, limit);
}

/**
 * The machine's latest Vantage service calls (Field, Helpdesk, Planned maintenance, Workshop; not
 * Bookings), newest first, for the device page's *Service calls* card. Read only. The nightly sync
 * holds 36 months of visits.
 */
export async function listServiceCalls(
  db: Db,
  vantageEquipmentId: number,
  opts: { limit?: number } = {},
): Promise<ServiceCall[]> {
  const v = vantageWorkVisits;
  const units = await db
    .select({
      workUnitId: v.workUnitId,
      workId: v.workId,
      workReference: v.workReference,
      categoryName: v.categoryName,
      categoryType: v.categoryType,
      workStart: v.workStart,
      loggedAt: v.loggedAt,
      completedAt: v.completedAt,
      workHours: v.workHours,
      actionDetails: v.actionDetails,
      raw: v.raw,
    })
    .from(v)
    .where(eq(v.vantageEquipmentId, vantageEquipmentId))
    .orderBy(asc(v.workUnitId));
  if (units.length === 0) return [];

  const ids = [...new Set(units.map((u) => engineerId(u.raw)).filter((id): id is number => id !== null))];
  const names = new Map<number, string>();
  if (ids.length > 0) {
    const rows = await db
      .select({ id: vantageEngineers.vantageId, name: vantageEngineers.name })
      .from(vantageEngineers)
      .where(inArray(vantageEngineers.vantageId, ids));
    for (const r of rows) {
      const name = text(r.name);
      if (name !== null) names.set(r.id, name);
    }
  }
  return groupServiceCalls(units, names, opts.limit ?? SERVICE_CALL_LIMIT);
}
