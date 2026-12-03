import { deviceDisplayName } from '@mps/core';
import { and, asc, count, desc, eq, ilike, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../client';
import { deviceLinks, drmsEquipment, linkIssues, vantageEquipment } from '../schema';
import { drmsEquipmentName, notHiddenDevice, sortOrder, type SortSpec } from './shared';

/**
 * Link issues about a hidden device are nobody's to fix, so every list and count here leaves them
 * out. An issue about Vantage equipment alone (no DRMS id) is never hidden.
 */
function visibleIssue(): SQL {
  return notHiddenDevice(linkIssues.drmsEquipmentId);
}

/** Open issues not about a hidden device: the sidebar badge and the Fleet overview tile. */
export function openIssuesCondition(): SQL {
  return and(eq(linkIssues.status, 'open'), visibleIssue())!;
}

export interface IssueRow {
  id: number;
  type: string;
  status: string;
  drmsId: string | null;
  /**
   * What to call the DRMS device: `deviceDisplayName` (@mps/core), as on the device pages — never
   * the DRMS product name ("ineo+258_Ver42"). Null when there is no DRMS device in our copy.
   */
  drmsName: string | null;
  drmsSerial: string | null;
  vantageId: number | null;
  vantageSerial: string | null;
  vantageCustomerName: string | null;
  /**
   * The Vantage record the DRMS device is linked to *right now*, or null when it has no active
   * link. Not the same as `vantageId`, which is whatever the issue was raised about — the queue's
   * Unlink action needs to know there is something to unlink.
   */
  linkedVantageId: number | null;
  details: unknown;
  firstSeen: Date;
  lastSeen: Date;
}

export const ISSUE_SORT_KEYS = ['issue', 'device', 'vantage', 'seen'] as const;
export type IssueSortKey = (typeof ISSUE_SORT_KEYS)[number];

export interface ListIssuesOptions {
  sort?: SortSpec<IssueSortKey>;
  type?: string;
  /** Types to leave out — the queue's default view hides the ~1,000 expected `no_match_vantage`. */
  excludeTypes?: string[];
  status?: string;
  limit?: number;
  offset?: number;
}

export async function listIssues(
  db: Db,
  o: ListIssuesOptions = {},
): Promise<{ rows: IssueRow[]; total: number; countsByType: Record<string, number> }> {
  const limit = o.limit ?? 50;
  const offset = o.offset ?? 0;

  // Only the status filter applies to countsByType, so switching the type tab doesn't change the
  // counts shown on the other tabs. `status` is `string` in the public signature (per the task
  // brief) rather than the narrower DB enum, so it's cast here; an unrecognised value just matches
  // no rows rather than throwing.
  const statusCond = and(
    o.status ? eq(linkIssues.status, o.status as 'open' | 'resolved' | 'ignored') : undefined,
    visibleIssue(),
  );
  const excluded = o.excludeTypes?.length ? notInArray(linkIssues.type, o.excludeTypes) : undefined;
  const rowsCond = and(statusCond, excluded, o.type ? eq(linkIssues.type, o.type) : undefined);

  // The device's live link, for the Unlink action. Joined on the DRMS id rather than the issue's
  // own vantageId so a `customer_mismatch` row still reports the link even after a relink.
  const activeLink = and(eq(deviceLinks.drmsEquipmentId, linkIssues.drmsEquipmentId), isNull(deviceLinks.unlinkedAt));

  const rowsQuery = db
    .select({
      id: linkIssues.id,
      type: linkIssues.type,
      status: linkIssues.status,
      drmsId: linkIssues.drmsEquipmentId,
      drmsKnown: drmsEquipment.drmsId,
      drmsEquipmentName: drmsEquipmentName(),
      drmsModel: drmsEquipment.modelName,
      drmsCustomerName: drmsEquipment.customerName,
      drmsSerial: drmsEquipment.serial,
      vantageId: linkIssues.vantageEquipmentId,
      vantageSerial: vantageEquipment.serial,
      vantageCustomerName: vantageEquipment.customerName,
      linkedVantageId: deviceLinks.vantageEquipmentId,
      details: linkIssues.details,
      firstSeen: linkIssues.firstSeen,
      lastSeen: linkIssues.lastSeen,
    })
    .from(linkIssues)
    .leftJoin(drmsEquipment, eq(drmsEquipment.drmsId, linkIssues.drmsEquipmentId))
    .leftJoin(vantageEquipment, eq(vantageEquipment.vantageId, linkIssues.vantageEquipmentId))
    .leftJoin(deviceLinks, activeLink)
    .where(rowsCond)
    .orderBy(
      ...sortOrder<IssueSortKey>(
        {
          issue: sql`lower(${linkIssues.type})`,
          // The DRMS device the issue is about; an issue about Vantage equipment alone has none.
          // Close to the name shown (`deviceDisplayName`): its own name, else customer and model.
          device: sql`lower(coalesce(${drmsEquipmentName()}, ${drmsEquipment.customerName} || ' ' || ${drmsEquipment.modelName}, ${drmsEquipment.modelName}, ${drmsEquipment.serial}, ${linkIssues.drmsEquipmentId}))`,
          vantage: sql`lower(coalesce(${vantageEquipment.serial}, ${linkIssues.vantageEquipmentId}::text))`,
          seen: sql`${linkIssues.lastSeen}`,
        },
        o.sort,
        () => [desc(linkIssues.lastSeen)],
        sql`${linkIssues.id} asc`,
      ),
    )
    .limit(limit)
    .offset(offset);

  const countQuery = db.select({ n: count() }).from(linkIssues).where(rowsCond);

  // `excludeTypes` deliberately doesn't apply here: the hidden type still needs a count, or its
  // own tab couldn't say how many rows it holds.
  const typeCountsQuery = db
    .select({ type: linkIssues.type, n: count() })
    .from(linkIssues)
    .where(statusCond)
    .groupBy(linkIssues.type);

  const [rows, [totalRow], typeCounts] = await Promise.all([rowsQuery, countQuery, typeCountsQuery]);

  const countsByType: Record<string, number> = {};
  for (const t of typeCounts) countsByType[t.type] = t.n;

  const shown: IssueRow[] = rows.map(({ drmsKnown, drmsEquipmentName: equipmentName, drmsModel, drmsCustomerName, ...r }) => ({
    ...r,
    drmsName:
      drmsKnown === null || r.drmsId === null
        ? null
        : deviceDisplayName({ equipmentName, customerName: drmsCustomerName, model: drmsModel, serial: r.drmsSerial, drmsId: r.drmsId }),
  }));

  return { rows: shown, total: totalRow?.n ?? 0, countsByType };
}

export interface GetIssueCountsOptions {
  status?: string;
}

/**
 * `listIssues`' `countsByType`, without paging or joining any issue rows — for the overview stat
 * card, which only needs the tally, not the list. Kept in lockstep with the `typeCountsQuery` in
 * `listIssues`: same status handling (a bad `status` string just matches nothing, per that
 * function's note), same "no excludeTypes" behaviour.
 */
export async function getIssueCounts(db: Db, o: GetIssueCountsOptions = {}): Promise<Record<string, number>> {
  const statusCond = and(
    o.status ? eq(linkIssues.status, o.status as 'open' | 'resolved' | 'ignored') : undefined,
    visibleIssue(),
  );

  const typeCounts = await db
    .select({ type: linkIssues.type, n: count() })
    .from(linkIssues)
    .where(statusCond)
    .groupBy(linkIssues.type);

  const countsByType: Record<string, number> = {};
  for (const t of typeCounts) countsByType[t.type] = t.n;
  return countsByType;
}

export interface VantageMatch {
  vantageId: number;
  serial: string | null;
  assetNumber: string | null;
  customerName: string | null;
  /** The DRMS device currently holding this record, so the picker can warn before taking it over. */
  linkedToDrmsId: string | null;
}

export async function searchVantageEquipment(db: Db, q: string, limit = 20): Promise<VantageMatch[]> {
  const pattern = `%${q}%`;
  return db
    .select({
      vantageId: vantageEquipment.vantageId,
      serial: vantageEquipment.serial,
      assetNumber: vantageEquipment.assetNumber,
      customerName: vantageEquipment.customerName,
      linkedToDrmsId: deviceLinks.drmsEquipmentId,
    })
    .from(vantageEquipment)
    .leftJoin(deviceLinks, and(eq(deviceLinks.vantageEquipmentId, vantageEquipment.vantageId), isNull(deviceLinks.unlinkedAt)))
    .where(
      and(
        isNull(vantageEquipment.deletedDate),
        or(
          ilike(vantageEquipment.serial, pattern),
          ilike(vantageEquipment.assetNumber, pattern),
          ilike(vantageEquipment.customerName, pattern),
        ),
      ),
    )
    .orderBy(asc(vantageEquipment.vantageId))
    .limit(limit);
}
