import { and, asc, desc, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import { PART_LIFE_KEYS, isColourModel, pmDue, postcodeOutward, type PartLives } from '@mps/core';
import type { Db } from '../client';
import { getAppState, setAppState } from '../app-state';
import {
  auditLog,
  cartridgeFamilies,
  cartridgeFamilyModels,
  deviceAlarms,
  deviceLinks,
  drmsEquipment,
  modelPartLives,
  postcodeDistricts,
  vantageCustomers,
  vantageEquipment,
  vantageEquipmentContracts,
  vantageWorkVisits,
} from '../schema';
import { loadCombinedMeters } from './meter-history';
import { loadDealerResolver, type OtherDealerInfo } from './other-dealer';
import { loadPlanRows, type BoardColumnStored } from './pm-plan';
import { clearPmActions, loadManualResets, loadOpenPmActions, resolvePmAction, type PmAction, type PmActionClearedReason } from './pm-actions';
import { computePm, groupVisits, DEFAULT_PM_SETTINGS, type PmResult, type PmSettings, type PmStatus, type VisitUnit } from './pm-due';
import { clearPartDismissalsFitted, loadOpenPartDismissals } from './pm-part-dismissals';
import { evaluatePartsDue, newestFits, type OpenPartDismissal, type PartFlag } from './pm-parts';
import { SettingsError } from './settings';
import { compareBy, customerTownSql, notHiddenDevice, type SortSpec, type SortValue } from './shared';

const PM_SETTINGS_KEY = 'pm_settings';

/** "PM" as a word (not inside "Equipment"), or "service" / "maintenance" anywhere in the name. */
export const PM_CATEGORY_SUGGEST = /\bPM\b|service|maintenance/i;

/** Categories whose name looks like preventive maintenance (shared by the settings page and the unsaved default). */
export function suggestPmCategoryIds(categories: { id: number; name: string }[]): number[] {
  return categories.filter((c) => PM_CATEGORY_SUGGEST.test(c.name)).map((c) => c.id);
}

/**
 * Saved settings, or defaults. While no `pm_settings` row exists, `pmCategoryIds` defaults to the
 * suggested categories so real PM visits count; a saved row (even with `[]`) is used as-is.
 */
export async function getPmSettings(db: Db): Promise<PmSettings> {
  const stored = await getAppState<Partial<PmSettings>>(db, PM_SETTINGS_KEY);
  if (stored == null) {
    return { ...DEFAULT_PM_SETTINGS, pmCategoryIds: suggestPmCategoryIds(await listWorkCategories(db)) };
  }
  return { ...DEFAULT_PM_SETTINGS, ...stored };
}

/** True once the PM settings form has been saved (a saved row with no categories still counts). */
export async function hasSavedPmSettings(db: Db): Promise<boolean> {
  return (await getAppState<Partial<PmSettings>>(db, PM_SETTINGS_KEY)) != null;
}

const INT_KEYS = ['intervalPages', 'timeCapMonths', 'qualifyingMinutes', 'frequentCount', 'frequentWindowDays', 'holdDays', 'dueSoonDays'] as const;

export async function savePmSettings(db: Db, s: PmSettings, userId: number | null): Promise<void> {
  for (const k of INT_KEYS) {
    const v = s[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw new SettingsError(`${k} must be a whole number of at least 1.`, 'invalid_pm_setting');
    }
  }
  if (typeof s.dueSoonPct !== 'number' || !(s.dueSoonPct >= 0.5 && s.dueSoonPct <= 1)) {
    throw new SettingsError('dueSoonPct must be between 0.5 and 1.', 'invalid_pm_setting');
  }
  if (!Array.isArray(s.pmCategoryIds) || s.pmCategoryIds.some((n) => !Number.isInteger(n))) {
    throw new SettingsError('pmCategoryIds must be a list of whole numbers.', 'invalid_pm_setting');
  }
  if (
    !Array.isArray(s.pmPartKeywords) ||
    s.pmPartKeywords.length > 30 ||
    s.pmPartKeywords.some((k) => typeof k !== 'string' || k.trim() === '' || k.length > 50)
  ) {
    throw new SettingsError('Part keywords must be at most 30 entries of 1 to 50 characters.', 'invalid_pm_setting');
  }
  const clean: PmSettings = {
    intervalPages: s.intervalPages,
    timeCapMonths: s.timeCapMonths,
    qualifyingMinutes: s.qualifyingMinutes,
    frequentCount: s.frequentCount,
    frequentWindowDays: s.frequentWindowDays,
    holdDays: s.holdDays,
    dueSoonPct: s.dueSoonPct,
    dueSoonDays: s.dueSoonDays,
    pmCategoryIds: [...new Set(s.pmCategoryIds)],
    pmPartKeywords: [...new Set(s.pmPartKeywords.map((k) => k.trim().toLowerCase()))],
  };
  await setAppState(db, PM_SETTINGS_KEY, clean);
  if (userId !== null) {
    await db.insert(auditLog).values({ userId, action: 'pm_settings.update', entity: 'pm_settings', entityIds: [], details: { settings: clean } });
  }
}

/** Distinct work categories seen in the visits table, with how many visits each has. */
export async function listWorkCategories(db: Db): Promise<{ id: number; name: string; type: string | null; visits: number }[]> {
  const v = vantageWorkVisits;
  const rows = await db
    .select({
      id: v.categoryId,
      name: sql<string | null>`max(${v.categoryName})`,
      type: sql<string | null>`max(${v.categoryType})`,
      visits: sql<number>`count(*)::int`,
    })
    .from(v)
    .where(sql`${v.categoryId} is not null`)
    .groupBy(v.categoryId)
    .orderBy(desc(sql`count(*)`));
  return rows.map((r) => ({ id: r.id as number, name: r.name ?? `Category ${r.id}`, type: r.type, visits: r.visits }));
}

export async function setFamilyPmInterval(db: Db, familyId: number, pages: number | null): Promise<void> {
  if (pages !== null && (!Number.isInteger(pages) || pages < 1)) {
    throw new SettingsError('The PM interval must be a whole number of pages of at least 1.', 'invalid_pm_setting');
  }
  await db.update(cartridgeFamilies).set({ pmIntervalPages: pages, updatedAt: new Date() }).where(eq(cartridgeFamilies.id, familyId));
}

/** Where each part life is stored: the same column names on `cartridge_families` and `model_part_lives`. */
const PART_LIFE_COLUMN = {
  drumK: 'lifeDrumK',
  drumCmy: 'lifeDrumCmy',
  developerK: 'lifeDeveloperK',
  developerCmy: 'lifeDeveloperCmy',
  transferBelt: 'lifeTransferBelt',
  transferRoller: 'lifeTransferRoller',
  fuser: 'lifeFuser',
} as const satisfies Record<(typeof PART_LIFE_KEYS)[number], string>;
type PartLifeColumn = (typeof PART_LIFE_COLUMN)[keyof typeof PART_LIFE_COLUMN];

/** Validates the lives given (a missing key is skipped): `set` is keyed by column, `changed` by part for the audit log. */
function partLifeChanges(lives: Partial<PartLives>): { set: Partial<Record<PartLifeColumn, number | null>>; changed: Partial<PartLives> } {
  const set: Partial<Record<PartLifeColumn, number | null>> = {};
  const changed: Partial<PartLives> = {};
  for (const key of PART_LIFE_KEYS) {
    const v = lives[key];
    if (v === undefined) continue;
    if (v !== null && (!Number.isInteger(v) || v < 1)) {
      throw new SettingsError('A rated part life is a whole number of pages, 1 or more.', 'invalid_part_life');
    }
    set[PART_LIFE_COLUMN[key]] = v;
    changed[key] = v;
  }
  return { set, changed };
}

/**
 * A family's rated part lives (pages); a missing key leaves that life unchanged, null clears it. With a
 * `userId` the change is written to the audit log (`family.part_lives`).
 */
export async function setFamilyPartLives(
  db: Db,
  familyId: number,
  lives: Partial<PartLives>,
  userId: number | null = null,
): Promise<void> {
  const { set, changed } = partLifeChanges(lives);
  if (Object.keys(set).length === 0) return;
  await db.update(cartridgeFamilies).set({ ...set, updatedAt: new Date() }).where(eq(cartridgeFamilies.id, familyId));
  if (userId !== null) {
    await db
      .insert(auditLog)
      .values({ userId, action: 'family.part_lives', entity: 'cartridge_family', entityIds: [familyId], details: { lives: changed } });
  }
}

/**
 * The family dialog's per-model overrides. Only models currently in `familyId` (per
 * `cartridge_family_models`) are written; an override for any other model is ignored. A model whose
 * lives match what is saved (no row counts as all null) is skipped, so it writes no row and no audit;
 * a changed one goes through `setModelPartLives` (validation, delete-when-all-null, audit). One transaction.
 */
export async function saveModelPartLivesForFamily(
  db: Db,
  familyId: number,
  overrides: { model: string; lives: PartLives }[],
  userId: number | null = null,
): Promise<void> {
  if (overrides.length === 0) return;
  await db.transaction(async (tx) => {
    const t: Db = tx;
    const members = await t
      .select({ model: cartridgeFamilyModels.model })
      .from(cartridgeFamilyModels)
      .where(eq(cartridgeFamilyModels.familyId, familyId));
    const inFamily = new Set(members.map((m) => m.model));
    const wanted = overrides.filter((o) => inFamily.has(o.model));
    if (wanted.length === 0) return;
    const saved = await t
      .select()
      .from(modelPartLives)
      .where(inArray(modelPartLives.model, wanted.map((o) => o.model)));
    const savedBy = new Map(saved.map((r) => [r.model, modelRowToLives(r)]));
    for (const { model, lives } of wanted) {
      const before = savedBy.get(model);
      if (PART_LIFE_KEYS.every((k) => (before?.[k] ?? null) === lives[k])) continue;
      await setModelPartLives(t, model, lives, userId);
    }
  });
}

/** A `model_part_lives` row as PartLives. */
export function modelRowToLives(r: typeof modelPartLives.$inferSelect): PartLives {
  return {
    drumK: r.lifeDrumK,
    drumCmy: r.lifeDrumCmy,
    developerK: r.lifeDeveloperK,
    developerCmy: r.lifeDeveloperCmy,
    transferBelt: r.lifeTransferBelt,
    transferRoller: r.lifeTransferRoller,
    fuser: r.lifeFuser,
  };
}

/**
 * A model's own rated part lives (pages), which win over its family's; a missing key leaves that life
 * unchanged, null clears it, and the row is deleted once all seven are null. With a `userId` the change is
 * written to the audit log (`model.part_lives`).
 */
export async function setModelPartLives(
  db: Db,
  model: string,
  lives: Partial<PartLives>,
  userId: number | null = null,
): Promise<void> {
  const { set, changed } = partLifeChanges(lives);
  if (Object.keys(set).length === 0) return;
  await db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .insert(modelPartLives)
      .values({ model, ...set, updatedAt: now })
      .onConflictDoUpdate({ target: modelPartLives.model, set: { ...set, updatedAt: now } });
    const [row] = await tx.select().from(modelPartLives).where(eq(modelPartLives.model, model));
    if (row && PART_LIFE_KEYS.every((k) => modelRowToLives(row)[k] === null)) {
      await tx.delete(modelPartLives).where(eq(modelPartLives.model, model));
    }
    if (userId !== null) {
      await tx
        .insert(auditLog)
        .values({ userId, action: 'model.part_lives', entity: 'model', entityIds: [model], details: { model, lives: changed } });
    }
  });
}

export interface PmRow {
  vantageEquipmentId: number;
  drmsEquipmentId: string | null;
  customerName: string | null;
  /** The customer's town (Vantage customer `Town`), or null. */
  town: string | null;
  /** The Vantage customer (site) id, or null when the machine has none. */
  customerId: number | null;
  /** The postcode district (outward code, e.g. GU14) of the customer's postcode, or null. */
  district: string | null;
  /** The customer's Vantage `County` (free text, often blank), or null. */
  county: string | null;
  /** The planner's county for the district (postcode_districts cache, already mapped by the worker), or null when no district or not cached. */
  areaCounty: string | null;
  /** Who services this site for PM (the region rule or a manual flag). Other-dealer machines leave the default lists. */
  otherDealer: OtherDealerInfo;
  /** Per-machine planner state from `pm_plan`: the flags and the stored board column (null = not on the board). */
  plan: { whenInArea: boolean; priority: boolean; boardColumn: BoardColumnStored | null };
  serial: string | null;
  model: string | null;
  family: string | null;
  /** The cartridge family id behind `family`, or null. */
  familyId: number | null;
  intervalPages: number;
  intervalSource: 'family' | 'global';
  result: PmResult;
  /** The open app-side action (booked or dismissed), or null. */
  action: PmAction | null;
  /** A booked action whose date (plus grace) has passed with no visit. */
  bookedOverdue: boolean;
  /** Parts at end of life (a DRMS 2nd Call) not fitted since: a reason to be due, whatever `result.status` says. */
  partsDue: PartFlag[];
  /** Parts at end of life that a person chose to ignore on this machine, until the part is fitted or Undo. */
  partsDismissed: (OpenPartDismissal & { alarmAt: Date })[];
  view: PmView;
}

export type PmView = 'due' | 'booked' | 'dismissed';

/** `ours` (default) drops other-dealer sites, `other` keeps only them, `all` keeps both. */
export type PmDealerScope = 'ours' | 'other' | 'all';

export interface PmFilter {
  status?: PmStatus[] | 'default';
  /** Defaults to `due` when `status` is `'default'`, otherwise no view filtering. `due` is the default view plus overdue bookings. */
  view?: PmView | 'all';
  customer?: string;
  family?: number;
  q?: string;
  /** Whose machines: ours (default), other-dealer sites, or both. */
  dealer?: PmDealerScope;
  /** Overrides the default order (priority first, then overdue or parts due, then percent used). */
  sort?: SortSpec<PmSortKey>;
}

interface MachineRow {
  vantageEquipmentId: number;
  drmsEquipmentId: string | null;
  customerName: string | null;
  town: string | null;
  customerId: number | null;
  postCode: string | null;
  county: string | null;
  serial: string | null;
  model: string | null;
  familyId: number | null;
  family: string | null;
  familyInterval: number | null;
  installDate: Date | null;
}

/**
 * Vantage item nominal code for software/licence/support items (e.g. "PaperCut MF Premium Support").
 * Live check 2026-11-20 of vantage_equipment.raw Item: nominal 4000 metered 956 (machines), 4000 unmetered 6,
 * 4007 unmetered 1, 4013 unmetered 5, 4013 metered 7 (PaperCut MF Premium Support). A real machine has
 * Item.IsMetered = true and a NominalCode other than this, which drops 19 non-machines.
 */
export const SOFTWARE_NOMINAL_CODE = '4013';

/** Machines with an active contract that are not hidden, and are real machines (metered, not software); `ids` narrows to specific Vantage equipment. */
async function loadMachines(db: Db, ids: number[] | null): Promise<MachineRow[]> {
  const modelExpr = sql`coalesce(${drmsEquipment.modelName}, ${vantageEquipment.description})`;
  const rows = await db
    .select({
      vantageEquipmentId: vantageEquipment.vantageId,
      drmsEquipmentId: deviceLinks.drmsEquipmentId,
      customerName: vantageEquipment.customerName,
      town: customerTownSql(),
      customerId: vantageEquipment.vantageCustomerId,
      postCode: sql<string | null>`nullif(btrim(${vantageCustomers.raw}->>'PostCode'), '')`,
      county: sql<string | null>`nullif(btrim(${vantageCustomers.raw}->>'County'), '')`,
      serial: sql<string | null>`coalesce(${vantageEquipment.serial}, ${drmsEquipment.serial})`,
      model: sql<string | null>`${modelExpr}`,
      familyId: cartridgeFamilies.id,
      family: cartridgeFamilies.name,
      familyInterval: cartridgeFamilies.pmIntervalPages,
      installDate: vantageEquipment.installDate,
    })
    .from(vantageEquipment)
    .leftJoin(vantageCustomers, eq(vantageCustomers.vantageId, vantageEquipment.vantageCustomerId))
    .leftJoin(deviceLinks, and(eq(deviceLinks.vantageEquipmentId, vantageEquipment.vantageId), isNull(deviceLinks.unlinkedAt)))
    .leftJoin(drmsEquipment, eq(drmsEquipment.drmsId, deviceLinks.drmsEquipmentId))
    .leftJoin(cartridgeFamilyModels, eq(cartridgeFamilyModels.model, modelExpr))
    .leftJoin(cartridgeFamilies, eq(cartridgeFamilies.id, cartridgeFamilyModels.familyId))
    .where(
      and(
        ids === null ? undefined : inArray(vantageEquipment.vantageId, ids),
        isNull(vantageEquipment.deletedDate),
        sql`(${vantageEquipment.raw}->'Item'->>'IsMetered') = 'true' and coalesce(${vantageEquipment.raw}->'Item'->>'NominalCode', '') <> ${SOFTWARE_NOMINAL_CODE}`,
        exists(
          db
            .select({ one: sql`1` })
            .from(vantageEquipmentContracts)
            .where(
              and(
                eq(vantageEquipmentContracts.vantageEquipmentId, vantageEquipment.vantageId),
                eq(vantageEquipmentContracts.isActive, true),
              ),
            ),
        ),
        sql`(${deviceLinks.drmsEquipmentId} is null or ${notHiddenDevice(deviceLinks.drmsEquipmentId)})`,
      ),
    )
    .orderBy(asc(vantageEquipment.vantageId));
  // A machine linked to two devices would repeat; keep the first.
  const seen = new Set<number>();
  return rows.filter((r) => {
    if (seen.has(r.vantageEquipmentId)) return false;
    seen.add(r.vantageEquipmentId);
    return true;
  });
}

/** Parts fitted on a work unit: its raw `WorkItems` with Status "Used" (case-insensitive). */
function usedParts(raw: unknown): VisitUnit['parts'] {
  const items = (raw as { WorkItems?: unknown } | null)?.WorkItems;
  if (!Array.isArray(items)) return [];
  const out: VisitUnit['parts'] = [];
  for (const it of items as Record<string, unknown>[]) {
    if (typeof it?.Status !== 'string' || it.Status.trim().toLowerCase() !== 'used') continue;
    const item = (it.Item ?? {}) as Record<string, unknown>;
    const description = typeof item.Description === 'string' ? item.Description.trim() : '';
    if (description === '') continue;
    out.push({
      partNumber: typeof item.PartNumber === 'string' ? item.PartNumber.trim() : null,
      description,
      quantity: typeof it.Quantity === 'number' ? it.Quantity : 1,
    });
  }
  return out;
}

export async function loadVisits(db: Db, ids: number[]): Promise<Map<number, VisitUnit[]>> {
  const out = new Map<number, VisitUnit[]>();
  if (ids.length === 0) return out;
  const v = vantageWorkVisits;
  const rows = await db.select().from(v).where(inArray(v.vantageEquipmentId, ids));
  for (const r of rows) {
    if (r.vantageEquipmentId === null) continue;
    const list = out.get(r.vantageEquipmentId) ?? [];
    list.push({
      workUnitId: r.workUnitId,
      workId: r.workId,
      reference: r.workReference,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      categoryType: r.categoryType,
      start: r.workStart,
      end: r.workEnd,
      logged: r.loggedAt,
      hours: r.workHours,
      scheduled: r.scheduledStart,
      completed: r.completedAt,
      actionDetails: r.actionDetails,
      parts: usedParts(r.raw),
    });
    out.set(r.vantageEquipmentId, list);
  }
  return out;
}

const NO_PLAN: PmRow['plan'] = { whenInArea: false, priority: false, boardColumn: null };

function planOf(p: { whenInArea: boolean; priority: boolean; boardColumn: BoardColumnStored | null } | undefined): PmRow['plan'] {
  return p ? { whenInArea: p.whenInArea, priority: p.priority, boardColumn: p.boardColumn } : NO_PLAN;
}

/** District -> mapped county from the postcodes.io cache (found districts only). One query per call. */
async function loadAreaCounties(db: Db): Promise<Map<string, string | null>> {
  const rows = await db.select({ district: postcodeDistricts.district, county: postcodeDistricts.county, status: postcodeDistricts.status }).from(postcodeDistricts);
  const out = new Map<string, string | null>();
  for (const r of rows) if (r.status === 'ok') out.set(r.district, r.county);
  return out;
}

/** Parts-category alarms per DRMS device, in one query. */
async function loadPartsAlarms(db: Db, drmsIds: string[]): Promise<Map<string, { description: string | null; at: Date }[]>> {
  const out = new Map<string, { description: string | null; at: Date }[]>();
  if (drmsIds.length === 0) return out;
  const rows = await db
    .select({ id: deviceAlarms.drmsEquipmentId, description: deviceAlarms.description, at: deviceAlarms.receivedTime })
    .from(deviceAlarms)
    .where(and(eq(deviceAlarms.category, 'parts'), inArray(deviceAlarms.drmsEquipmentId, drmsIds)));
  for (const r of rows) {
    const list = out.get(r.id) ?? [];
    list.push({ description: r.description, at: r.at });
    out.set(r.id, list);
  }
  return out;
}

async function buildRows(db: Db, machines: MachineRow[], s: PmSettings, now: Date): Promise<PmRow[]> {
  const ids = machines.map((m) => m.vantageEquipmentId);
  const drmsIds = machines.flatMap((m) => (m.drmsEquipmentId === null ? [] : [m.drmsEquipmentId]));
  const [visits, meters, actions, resets, dealerOf, plans, areaCounties, partsAlarms, partDismissals] = await Promise.all([
    loadVisits(db, ids),
    loadCombinedMeters(db, ids, now),
    loadOpenPmActions(db, ids),
    loadManualResets(db, ids),
    loadDealerResolver(db),
    loadPlanRows(db, ids),
    loadAreaCounties(db),
    loadPartsAlarms(db, drmsIds),
    loadOpenPartDismissals(db, ids),
  ]);
  const clears: { id: number; reason: PmActionClearedReason }[] = [];
  const fittedDismissals: number[] = [];
  const rows = machines.map((m) => {
    const intervalPages = m.familyInterval ?? s.intervalPages;
    const units = visits.get(m.vantageEquipmentId) ?? [];
    let action: PmAction | null = actions.get(m.vantageEquipmentId) ?? null;
    let state = action ? resolvePmAction(action, groupVisits(units, s, now), s, now).state : null;
    if (action && (state === 'visit_seen' || state === 'expired')) {
      clears.push({ id: action.id, reason: state });
      action = null;
      state = null;
    }
    const result = computePm({
      units,
      meter: meters.get(m.vantageEquipmentId) ?? [],
      intervalPages,
      s,
      now,
      installedAt: m.installDate,
      manualResetAt: resets.get(m.vantageEquipmentId) ?? null,
    });
    // A visit (or the install date) later than the service date makes the reset moot: close it.
    if (action && state === 'reset' && result.clockSource !== 'manual') {
      clears.push({ id: action.id, reason: 'visit_seen' });
      action = null;
      state = null;
    }
    const alarms = (m.drmsEquipmentId === null ? undefined : partsAlarms.get(m.drmsEquipmentId)) ?? [];
    const dismissals = partDismissals.get(m.vantageEquipmentId) ?? [];
    // Most machines have neither, so skip working out their fits.
    const parts =
      alarms.length === 0 && dismissals.length === 0
        ? { due: [], dismissed: [], fittedDismissalIds: [] }
        : evaluatePartsDue({ alarms, fits: newestFits(groupVisits(units, s, now), isColourModel(m.model)), dismissals });
    fittedDismissals.push(...parts.fittedDismissalIds);
    const bookedOverdue = state === 'booked_overdue';
    let view: PmView = 'due';
    if (result.status === 'booked' || state === 'booked') view = 'booked';
    else if (state === 'snoozed') view = 'dismissed';
    // Serviced outside resets the PM clock but never hides a part at end of life. A row whose only
    // reason is dismissed parts goes to Dismissed, where their Undo is.
    else if (
      (state === 'reset' || (parts.dismissed.length > 0 && !bookedOverdue)) &&
      parts.due.length === 0 &&
      !dueByPagesOrTime({ result, intervalPages }, now)
    ) {
      view = 'dismissed';
    }
    const district = postcodeOutward(m.postCode);
    return {
      vantageEquipmentId: m.vantageEquipmentId,
      drmsEquipmentId: m.drmsEquipmentId,
      customerName: m.customerName,
      town: m.town,
      customerId: m.customerId,
      district,
      county: m.county,
      areaCounty: district ? (areaCounties.get(district) ?? null) : null,
      otherDealer: dealerOf(m.customerId),
      plan: planOf(plans.get(m.vantageEquipmentId)),
      serial: m.serial,
      model: m.model,
      family: m.family,
      familyId: m.familyId,
      intervalPages,
      intervalSource: m.familyInterval !== null ? 'family' : 'global',
      result,
      action,
      bookedOverdue: view === 'due' && bookedOverdue,
      partsDue: parts.due,
      partsDismissed: parts.dismissed,
      view,
    } satisfies PmRow;
  });
  if (clears.length > 0) {
    try {
      await clearPmActions(db, clears, now);
    } catch (e) {
      console.error('[pm] could not clear stale pm actions', e);
    }
  }
  if (fittedDismissals.length > 0) {
    try {
      await clearPartDismissalsFitted(db, fittedDismissals, now);
    } catch (e) {
      console.error('[pm] could not clear fitted part dismissals', e);
    }
  }
  return rows;
}

/** Overdue, due soon, and held machines that have in fact passed the page interval or the time cap. */
export function dueByPagesOrTime(r: Pick<PmRow, 'result' | 'intervalPages'>, now: Date): boolean {
  const { status, pagesSince, timeCapDate } = r.result;
  if (status === 'overdue' || status === 'due_soon') return true;
  if (status !== 'held') return false;
  return (pagesSince !== null && pagesSince >= r.intervalPages) || (timeCapDate !== null && now.getTime() >= timeCapDate.getTime());
}

/** Needs a visit: due by pages or time (`dueByPagesOrTime`), or a part is at end of life. */
export function inDefaultView(r: Pick<PmRow, 'result' | 'intervalPages'> & { partsDue?: PartFlag[] }, now: Date): boolean {
  return dueByPagesOrTime(r, now) || (r.partsDue?.length ?? 0) > 0;
}

/**
 * Whether a row belongs to a `/pm` tab: Due is a `due` row that needs PM (`inDefaultView`) or whose
 * booking passed with no visit; Booked and Dismissed follow the row's `view`; All takes everything.
 */
export function inPmView(r: PmRow, view: PmView | 'all', now: Date): boolean {
  if (view === 'all') return true;
  if (view === 'due') return r.view === 'due' && (r.bookedOverdue || inDefaultView(r, now));
  return r.view === view;
}

export async function listPmDue(db: Db, now: Date = new Date(), f: PmFilter = {}): Promise<PmRow[]> {
  const s = await getPmSettings(db);
  const machines = await loadMachines(db, null);
  let rows = await buildRows(db, machines, s, now);

  const dealer = f.dealer ?? 'ours';
  if (dealer !== 'all') rows = rows.filter((r) => (r.otherDealer.dealer !== null) === (dealer === 'other'));
  const view = f.view ?? (f.status === 'default' ? 'due' : 'all');
  rows = rows.filter((r) => inPmView(r, view, now));
  if (f.status === 'default') {
    if (view !== 'due') rows = rows.filter((r) => inDefaultView(r, now) || r.bookedOverdue);
  } else if (Array.isArray(f.status)) {
    const wanted = f.status;
    rows = rows.filter((r) => wanted.includes(r.result.status));
  }
  if (f.customer) {
    const c = f.customer.toLowerCase();
    rows = rows.filter((r) => (r.customerName ?? '').toLowerCase().includes(c));
  }
  if (f.family !== undefined) {
    const ok = new Set(machines.filter((m) => m.familyId === f.family).map((m) => m.vantageEquipmentId));
    rows = rows.filter((r) => ok.has(r.vantageEquipmentId));
  }
  if (f.q) {
    const q = f.q.toLowerCase();
    rows = rows.filter((r) => [r.customerName, r.town, r.serial, r.model, r.family].some((x) => (x ?? '').toLowerCase().includes(q)));
  }

  return sortPmRows(rows, f.sort);
}

export const PM_SORT_KEYS = ['customer', 'serial', 'model', 'status', 'pages', 'pct', 'lastVisit', 'due', 'town'] as const;
export type PmSortKey = (typeof PM_SORT_KEYS)[number];

/** Status columns sort by how urgent they are, not alphabetically. */
const PM_STATUS_RANK: Record<PmStatus, number> = { overdue: 0, due_soon: 1, held: 2, booked: 3, unknown: 4, ok: 5 };

const PM_SORT: Record<PmSortKey, (r: PmRow) => SortValue> = {
  customer: (r) => r.customerName,
  serial: (r) => r.serial,
  model: (r) => r.model,
  status: (r) => PM_STATUS_RANK[r.result.status],
  pages: (r) => r.result.pagesSince,
  pct: (r) => r.result.pctUsed,
  lastVisit: (r) => r.result.lastQualifying?.at ?? null,
  // The due date shown (pages or time cap, whichever first), not the raw by-pages estimate.
  due: (r) => pmDue(r.result).date,
  town: (r) => r.town,
};

/** The default order: priority machines first, then overdue or with a part at end of life, then the most used, then the equipment id. */
function defaultPmOrder(a: PmRow, b: PmRow): number {
  const prio = (r: PmRow) => (r.plan.priority ? 0 : 1);
  const rank = (r: PmRow) => (r.result.status === 'overdue' || r.partsDue.length > 0 ? 0 : 1);
  return prio(a) - prio(b) || rank(a) - rank(b) || (b.result.pctUsed ?? -1) - (a.result.pctUsed ?? -1) || a.vantageEquipmentId - b.vantageEquipmentId;
}

/** The rows in the chosen order (equipment id as tiebreak, blanks last); no sort is the default order. */
export function sortPmRows(rows: PmRow[], sort?: SortSpec<PmSortKey>): PmRow[] {
  return [...rows].sort(compareBy(PM_SORT, sort, (r) => r.vantageEquipmentId, defaultPmOrder));
}

/** PM state for one machine (by Vantage equipment id); null when it has no active contract, is hidden, or is unknown. */
export async function getEquipmentPm(db: Db, vantageEquipmentId: number, now: Date = new Date()): Promise<PmRow | null> {
  const machines = await loadMachines(db, [vantageEquipmentId]);
  if (machines.length === 0) return null;
  return (await buildRows(db, machines, await getPmSettings(db), now))[0] ?? null;
}

/**
 * PM rows for these Vantage equipment ids in one pass (the same rows `getEquipmentPm` gives); an id
 * with no active contract, hidden, or not a real machine is absent from the map.
 */
export async function listPmForEquipment(db: Db, vantageEquipmentIds: number[], now: Date = new Date()): Promise<Map<number, PmRow>> {
  if (vantageEquipmentIds.length === 0) return new Map();
  const machines = await loadMachines(db, [...new Set(vantageEquipmentIds)]);
  if (machines.length === 0) return new Map();
  const rows = await buildRows(db, machines, await getPmSettings(db), now);
  return new Map(rows.map((r) => [r.vantageEquipmentId, r]));
}
