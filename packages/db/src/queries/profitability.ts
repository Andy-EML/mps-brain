import {
  attributeLines,
  chunk,
  monthlySeries,
  newInstallMonths,
  totalsFor,
  windowStart,
  type AttributedLine,
  type ProfitLine,
  type ProfitPeriod,
  type ProfitTotals,
} from '@mps/core';
import { and, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { getAppState } from '../app-state';
import type { Db } from '../client';
import { vantageEquipment, vantageEquipmentContracts, vantageInvoiceLines, vantageWorkVisits } from '../schema';
import { customerScopeIds } from './customer-flags';
import { addMonths, monthOf } from './invoice-lines';

const CHUNK = 2000;
const STATE_KEY = 'vantage-invoices';

export interface MachineProfit {
  period: ProfitPeriod;
  from: Date;
  to: Date;
  available: ProfitPeriod[];
  totals: ProfitTotals;
  lines: AttributedLine[];
  monthly: { month: string; income: number; cost: number }[];
  newInstallMonths: number | null;
  coverage: { floorMonth: string | null; backfillDone: boolean; fromLimited: boolean };
}

export interface CustomerProfitRow {
  vantageEquipmentId: number;
  serial: string | null;
  model: string | null;
  siteName: string | null;
  totals: ProfitTotals;
  newInstallMonths: number | null;
}

export interface CustomerProfit {
  period: ProfitPeriod;
  from: Date;
  to: Date;
  totals: ProfitTotals;
  machines: CustomerProfitRow[];
  unallocated: { income: number; cost: number };
  /** Billed to this customer but on machines no longer in its scope (moved, swapped, deleted). */
  formerMachines: { income: number; cost: number; machines: number };
  coverage: MachineProfit['coverage'];
}

type LineRow = typeof vantageInvoiceLines.$inferSelect;

interface InvoicesState {
  nextBackfillMonth: string | null;
  floorMonth: string;
}

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

function toProfitLine(r: LineRow): ProfitLine {
  return {
    lineId: r.lineId,
    invoiceReference: r.invoiceReference,
    invoiceDate: r.invoiceDate,
    isDraft: r.isDraft,
    isCredit: r.isCredit,
    lineType: r.lineType,
    parentId: r.parentId,
    vantageEquipmentId: r.vantageEquipmentId,
    itemTypeName: r.itemTypeName,
    meterTypeName: r.meterTypeName,
    quantity: r.quantity,
    netValue: r.netValue,
    netCost: r.netCost,
    previousReading: r.previousReading,
    currentReading: r.currentReading,
    details: r.details,
  };
}

/**
 * Lines on the machines in the window, plus (for any consolidated entry among them) the parent charge
 * and every sibling entry, so `attributeLines` can split the charge correctly.
 */
async function loadLines(db: Db, equipmentIds: number[], from: string, to: string): Promise<Map<number, LineRow>> {
  const rows = new Map<number, LineRow>();
  for (const ids of chunk(equipmentIds, CHUNK)) {
    const found = await db
      .select()
      .from(vantageInvoiceLines)
      .where(and(inArray(vantageInvoiceLines.vantageEquipmentId, ids), gte(vantageInvoiceLines.invoiceDate, from), lte(vantageInvoiceLines.invoiceDate, to)));
    for (const r of found) rows.set(r.lineId, r);
  }
  const parents = [...new Set([...rows.values()].filter((r) => r.lineType === 'MeterConsolidatedEntry' && r.parentId !== null).map((r) => r.parentId as number))];
  for (const ids of chunk(parents, CHUNK)) {
    const found = await db
      .select()
      .from(vantageInvoiceLines)
      .where(or(inArray(vantageInvoiceLines.lineId, ids), inArray(vantageInvoiceLines.parentId, ids)));
    for (const r of found) rows.set(r.lineId, r);
  }
  return rows;
}

async function loadVisits(db: Db, equipmentIds: number[], from: Date, to: Date) {
  const out: { vantageEquipmentId: number | null; categoryType: string | null }[] = [];
  for (const ids of chunk(equipmentIds, CHUNK)) {
    out.push(
      ...(await db
        .select({ vantageEquipmentId: vantageWorkVisits.vantageEquipmentId, categoryType: vantageWorkVisits.categoryType })
        .from(vantageWorkVisits)
        .where(and(inArray(vantageWorkVisits.vantageEquipmentId, ids), gte(vantageWorkVisits.loggedAt, from), lte(vantageWorkVisits.loggedAt, to)))),
    );
  }
  return out;
}

async function loadCoverage(db: Db, from: Date): Promise<MachineProfit['coverage']> {
  const state = await getAppState<InvoicesState>(db, STATE_KEY);
  if (!state) return { floorMonth: null, backfillDone: false, fromLimited: true };
  const backfillDone = state.nextBackfillMonth === null || state.nextBackfillMonth < state.floorMonth;
  const oldestPulled = backfillDone ? state.floorMonth : addMonths(state.nextBackfillMonth as string, 1);
  const fromMonth = monthOf(from);
  return { floorMonth: state.floorMonth, backfillDone, fromLimited: fromMonth < state.floorMonth || fromMonth < oldestPulled };
}

/** Attributed lines worth keeping for these machines (entries/shares of other machines dropped). */
function keepFor(rows: Map<number, LineRow>, machineIds: Set<number>): AttributedLine[] {
  return attributeLines([...rows.values()].map(toProfitLine)).filter((a) => a.equipmentId !== null && machineIds.has(a.equipmentId));
}

export async function getMachineProfit(db: Db, vantageEquipmentId: number, period: ProfitPeriod, today: Date): Promise<MachineProfit> {
  const [contract] = await db
    .select({ earliest: sql<Date | string | null>`min(${vantageEquipmentContracts.startDate})` })
    .from(vantageEquipmentContracts)
    .where(
      and(
        eq(vantageEquipmentContracts.vantageEquipmentId, vantageEquipmentId),
        eq(vantageEquipmentContracts.isActive, true),
        sql`${vantageEquipmentContracts.startDate} is not null`,
      ),
    );
  const contractStart = contract?.earliest ? new Date(contract.earliest) : null;
  const available: ProfitPeriod[] = contractStart ? ['12m', '24m', 'ctd'] : ['12m', '24m'];
  const chosen: ProfitPeriod = available.includes(period) ? period : '12m';
  const from = windowStart(chosen, today, contractStart) as Date;

  const rows = await loadLines(db, [vantageEquipmentId], isoDay(from), isoDay(today));
  const lines = keepFor(rows, new Set([vantageEquipmentId]));
  const visits = await loadVisits(db, [vantageEquipmentId], from, today);
  const [eq1] = await db.select({ installDate: vantageEquipment.installDate }).from(vantageEquipment).where(eq(vantageEquipment.vantageId, vantageEquipmentId));

  return {
    period: chosen,
    from,
    to: today,
    available,
    totals: totalsFor(lines, visits),
    lines,
    monthly: monthlySeries(lines, from, today),
    newInstallMonths: newInstallMonths(eq1?.installDate ?? null, from, today),
    coverage: await loadCoverage(db, from),
  };
}

export async function getCustomerProfit(db: Db, vantageCustomerId: number, period: '12m' | '24m', today: Date): Promise<CustomerProfit> {
  const from = windowStart(period, today, null) as Date;
  const fromDay = isoDay(from);
  const toDay = isoDay(today);
  const scope = await customerScopeIds(db, vantageCustomerId);

  const machines = await db
    .select({
      vantageId: vantageEquipment.vantageId,
      serial: vantageEquipment.serial,
      model: vantageEquipment.description,
      siteName: vantageEquipment.customerName,
      installDate: vantageEquipment.installDate,
    })
    .from(vantageEquipment)
    .where(and(inArray(vantageEquipment.vantageCustomerId, scope), isNull(vantageEquipment.deletedDate)));
  const ids = machines.map((m) => m.vantageId);
  const idSet = new Set(ids);

  const rows = await loadLines(db, ids, fromDay, toDay);
  const machineLines = keepFor(rows, idSet);

  // Charges nobody could be named on (no entries at all) never reach the machine query: pull the
  // customer's own machine-less lines separately.
  const orphanRows = await db
    .select()
    .from(vantageInvoiceLines)
    .where(
      and(
        isNull(vantageInvoiceLines.vantageEquipmentId),
        inArray(vantageInvoiceLines.billToCustomerId, scope),
        gte(vantageInvoiceLines.invoiceDate, fromDay),
        lte(vantageInvoiceLines.invoiceDate, toDay),
      ),
    );
  for (const r of orphanRows) rows.set(r.lineId, r);
  // An orphan consolidated charge may have entries on machines outside this scope (e.g. one that moved
  // customer): load its children so it splits instead of looking zero-click.
  const orphanCharges = orphanRows.filter((r) => r.lineType === 'MeterConsolidatedCharge').map((r) => r.lineId);
  for (const ids of chunk(orphanCharges, CHUNK)) {
    for (const r of await db.select().from(vantageInvoiceLines).where(inArray(vantageInvoiceLines.parentId, ids))) rows.set(r.lineId, r);
  }
  // Lines billed to this customer on machines that are no longer theirs (moved, swapped, deleted).
  const billedRows = await db
    .select()
    .from(vantageInvoiceLines)
    .where(
      and(
        inArray(vantageInvoiceLines.billToCustomerId, scope),
        sql`${vantageInvoiceLines.vantageEquipmentId} is not null`,
        gte(vantageInvoiceLines.invoiceDate, fromDay),
        lte(vantageInvoiceLines.invoiceDate, toDay),
      ),
    );
  for (const r of billedRows) if (r.vantageEquipmentId !== null && !idSet.has(r.vantageEquipmentId)) rows.set(r.lineId, r);
  const scopeSet = new Set(scope);
  const billedToScope = (lineId: number): boolean => {
    const billTo = rows.get(lineId)?.billToCustomerId ?? null;
    return billTo !== null && scopeSet.has(billTo);
  };
  const attributedAll = attributeLines([...rows.values()].map(toProfitLine));
  const unallocatedLines = attributedAll.filter((a) => a.equipmentId === null && billedToScope(a.line.lineId));
  // Shares and plain lines on machines outside the current set, billed to the scope. Entries carry no money.
  const formerLines = attributedAll.filter(
    (a) => a.equipmentId !== null && !idSet.has(a.equipmentId) && a.incomeBucket !== null && billedToScope(a.line.lineId),
  );

  const visits = await loadVisits(db, ids, from, today);
  const byMachine = new Map<number, AttributedLine[]>();
  for (const a of machineLines) {
    const arr = byMachine.get(a.equipmentId as number);
    if (arr) arr.push(a);
    else byMachine.set(a.equipmentId as number, [a]);
  }

  const rowsOut: CustomerProfitRow[] = machines.map((m) => ({
    vantageEquipmentId: m.vantageId,
    serial: m.serial,
    model: m.model,
    siteName: m.siteName,
    totals: totalsFor(byMachine.get(m.vantageId) ?? [], visits.filter((v) => v.vantageEquipmentId === m.vantageId)),
    newInstallMonths: newInstallMonths(m.installDate, from, today),
  }));
  rowsOut.sort((a, b) => a.totals.profit - b.totals.profit || a.vantageEquipmentId - b.vantageEquipmentId);

  const round2 = (n: number): number => Math.round(n * 100) / 100 + 0;
  return {
    period,
    from,
    to: today,
    totals: totalsFor([...machineLines, ...unallocatedLines, ...formerLines], visits),
    machines: rowsOut,
    unallocated: {
      income: round2(unallocatedLines.reduce((s, a) => s + a.income, 0)),
      cost: round2(unallocatedLines.reduce((s, a) => s + a.cost, 0)),
    },
    formerMachines: {
      income: round2(formerLines.reduce((s, a) => s + a.income, 0)),
      cost: round2(formerLines.reduce((s, a) => s + a.cost, 0)),
      machines: new Set(formerLines.map((a) => a.equipmentId)).size,
    },
    coverage: await loadCoverage(db, from),
  };
}
