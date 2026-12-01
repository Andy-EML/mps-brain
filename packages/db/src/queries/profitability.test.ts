import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appState, vantageCustomers, vantageEquipment, vantageEquipmentContracts, vantageInvoiceLines, vantageWorkVisits } from '../schema';
import { createTestDb, type TestDb } from '../testing';
import { getCustomerProfit, getMachineProfit } from './profitability';

const TODAY = new Date('2026-12-01T10:00:00Z');

type LineRow = typeof vantageInvoiceLines.$inferInsert;
let nextLine = 1;
const line = (o: Partial<LineRow>): LineRow => ({
  lineId: nextLine++,
  invoiceId: 1,
  invoiceReference: 'INV1',
  invoiceDate: '2026-06-15',
  isDraft: false,
  isCredit: false,
  lineType: 'PeriodicCharge',
  netValue: 0,
  netCost: 0,
  ...o,
});

describe('profitability queries', () => {
  let t: TestDb;
  beforeEach(async () => {
    nextLine = 1;
    t = await createTestDb();
  });
  afterEach(() => t.close());

  const equipment = (vantageId: number, vantageCustomerId: number | null, extra: Partial<typeof vantageEquipment.$inferInsert> = {}) =>
    t.db.insert(vantageEquipment).values({ vantageId, serial: `S${vantageId}`, vantageCustomerId, raw: {}, ...extra });
  const lines = (rows: LineRow[]) => t.db.insert(vantageInvoiceLines).values(rows);

  it('machine figures include its share of a consolidated charge', async () => {
    await equipment(1, 10);
    await equipment(2, 10);
    await lines([
      line({ lineId: 100, lineType: 'MeterConsolidatedCharge', netValue: 100 }),
      line({ lineId: 101, lineType: 'MeterConsolidatedEntry', parentId: 100, vantageEquipmentId: 1, meterTypeName: 'Black', previousReading: 0, currentReading: 300 }),
      line({ lineId: 102, lineType: 'MeterConsolidatedEntry', parentId: 100, vantageEquipmentId: 2, meterTypeName: 'Black', previousReading: 0, currentReading: 100 }),
      line({ lineId: 103, lineType: 'PeriodicCharge', vantageEquipmentId: 1, netValue: 10 }),
    ]);
    const p = await getMachineProfit(t.db, 1, '12m', TODAY);
    expect(p.totals.income.meters).toBe(75);
    expect(p.totals.income.contract).toBe(10);
    expect(p.totals.monoClicks).toBe(300);
    expect(p.lines.every((a) => a.equipmentId === 1)).toBe(true);
    const other = await getMachineProfit(t.db, 2, '12m', TODAY);
    expect(other.totals.income.meters).toBe(25);
  });

  it('ctd unavailable without an active contract', async () => {
    await equipment(1, 10);
    await t.db.insert(vantageEquipmentContracts).values({ vantageEquipmentId: 1, contractId: 5, isActive: false, startDate: new Date('2024-01-01T00:00:00Z') });
    const p = await getMachineProfit(t.db, 1, 'ctd', TODAY);
    expect(p.available).toEqual(['12m', '24m']);
    expect(p.period).toBe('12m');
  });

  it('ctd starts at the earliest active contract start', async () => {
    await equipment(1, 10);
    await t.db.insert(vantageEquipmentContracts).values([
      { vantageEquipmentId: 1, contractId: 5, isActive: true, startDate: new Date('2025-03-10T00:00:00Z') },
      { vantageEquipmentId: 1, contractId: 6, isActive: true, startDate: new Date('2025-09-01T00:00:00Z') },
      { vantageEquipmentId: 1, contractId: 7, isActive: false, startDate: new Date('2020-01-01T00:00:00Z') },
    ]);
    await lines([
      line({ vantageEquipmentId: 1, invoiceDate: '2025-03-09', netValue: 999 }),
      line({ vantageEquipmentId: 1, invoiceDate: '2025-03-10', netValue: 20 }),
    ]);
    const p = await getMachineProfit(t.db, 1, 'ctd', TODAY);
    expect(p.available).toEqual(['12m', '24m', 'ctd']);
    expect(p.period).toBe('ctd');
    expect(p.from.toISOString().slice(0, 10)).toBe('2025-03-10');
    expect(p.totals.income.contract).toBe(20);
  });

  it('counts visits by logged date inside the window and reports coverage', async () => {
    await equipment(1, 10);
    await t.db.insert(appState).values({ key: 'vantage-invoices', value: { refreshedOn: '2026-12-01', nextBackfillMonth: '2025-01', floorMonth: '2024-01', doneMonths: 5 } });
    await t.db.insert(vantageWorkVisits).values([
      { workUnitId: 1, workId: 1, vantageEquipmentId: 1, categoryType: 'Field', loggedAt: new Date('2026-05-01T00:00:00Z'), raw: {} },
      { workUnitId: 2, workId: 1, vantageEquipmentId: 1, categoryType: 'Field', loggedAt: new Date('2020-05-01T00:00:00Z'), raw: {} },
    ]);
    const p = await getMachineProfit(t.db, 1, '24m', TODAY);
    expect(p.totals.visits).toBe(1);
    expect(p.coverage).toEqual({ floorMonth: '2024-01', backfillDone: false, fromLimited: true });
    const q = await getMachineProfit(t.db, 1, '12m', TODAY);
    expect(q.coverage.fromLimited).toBe(false);
  });

  it('customer total sums machines and adds unallocated', async () => {
    await equipment(1, 10);
    await equipment(2, 10);
    await lines([
      line({ vantageEquipmentId: 1, netValue: 100, netCost: 30, billToCustomerId: 10 }),
      line({ vantageEquipmentId: 2, netValue: 50, netCost: 80, billToCustomerId: 10 }),
      line({ lineId: 200, lineType: 'MeterConsolidatedCharge', netValue: 40, billToCustomerId: 10 }),
      line({ lineId: 300, lineType: 'MeterConsolidatedCharge', netValue: 999, billToCustomerId: 77 }),
    ]);
    const c = await getCustomerProfit(t.db, 10, '12m', TODAY);
    expect(c.machines.map((m) => m.vantageEquipmentId)).toEqual([2, 1]); // losers first
    expect(c.unallocated).toEqual({ income: 40, cost: 0 });
    expect(c.totals.incomeTotal).toBe(190);
    expect(c.totals.costTotal).toBe(110);
    expect(c.machines[0]!.serial).toBe('S2');
    expect(c.coverage).toEqual({ floorMonth: null, backfillDone: false, fromLimited: true });
  });

  it('head office includes its sites', async () => {
    await t.db.insert(vantageCustomers).values([
      { vantageId: 20, name: 'HO', raw: {} },
      { vantageId: 21, name: 'Site', raw: { HeadOfficeId: 20 } },
      { vantageId: 22, name: 'Elsewhere', raw: {} },
    ]);
    await equipment(1, 20);
    await equipment(2, 21, { customerName: 'Site' });
    await equipment(3, 22);
    await lines([
      line({ vantageEquipmentId: 1, netValue: 10 }),
      line({ vantageEquipmentId: 2, netValue: 20 }),
      line({ vantageEquipmentId: 3, netValue: 40 }),
    ]);
    const ho = await getCustomerProfit(t.db, 20, '12m', TODAY);
    expect(ho.machines.map((m) => m.vantageEquipmentId).sort()).toEqual([1, 2]);
    expect(ho.totals.incomeTotal).toBe(30);
    expect(ho.machines.find((m) => m.vantageEquipmentId === 2)!.siteName).toBe('Site');
    const site = await getCustomerProfit(t.db, 21, '12m', TODAY);
    expect(site.machines.map((m) => m.vantageEquipmentId)).toEqual([2]);
  });

  it('orphan charge split over machines outside the customer is not unallocated', async () => {
    await equipment(1, 10);
    await equipment(2, 99); // moved away, not in customer 10
    await lines([
      line({ lineId: 400, lineType: 'MeterConsolidatedCharge', netValue: 100, billToCustomerId: 10 }),
      line({ lineId: 401, lineType: 'MeterConsolidatedEntry', parentId: 400, vantageEquipmentId: 2, meterTypeName: 'Black', previousReading: 0, currentReading: 100 }),
    ]);
    const c = await getCustomerProfit(t.db, 10, '12m', TODAY);
    expect(c.unallocated).toEqual({ income: 0, cost: 0 });
    expect(c.formerMachines).toEqual({ income: 100, cost: 0, machines: 1 });
    expect(c.totals.incomeTotal).toBe(100);
  });

  it('machine billed to the customer that moved away counts once as a former machine', async () => {
    await equipment(1, 10);
    await equipment(2, 11); // moved to customer 11
    await lines([
      line({ vantageEquipmentId: 1, netValue: 100, netCost: 30, billToCustomerId: 10 }),
      line({ vantageEquipmentId: 2, netValue: 60, netCost: 20, billToCustomerId: 10 }),
      // consolidated charge billed to 10 split over a current and a former machine
      line({ lineId: 500, lineType: 'MeterConsolidatedCharge', netValue: 100, netCost: 10, billToCustomerId: 10 }),
      line({ lineId: 501, lineType: 'MeterConsolidatedEntry', parentId: 500, vantageEquipmentId: 1, meterTypeName: 'Black', previousReading: 0, currentReading: 100 }),
      line({ lineId: 502, lineType: 'MeterConsolidatedEntry', parentId: 500, vantageEquipmentId: 2, meterTypeName: 'Black', previousReading: 0, currentReading: 100 }),
    ]);
    const c = await getCustomerProfit(t.db, 10, '12m', TODAY);
    expect(c.machines.map((m) => m.vantageEquipmentId)).toEqual([1]);
    expect(c.machines[0]!.totals.incomeTotal).toBe(150); // 100 + half of the charge
    expect(c.formerMachines).toEqual({ income: 110, cost: 25, machines: 1 }); // 60 + 50, 20 + 5
    expect(c.totals.incomeTotal).toBe(260);
    expect(c.totals.costTotal).toBe(60);
    const other = await getCustomerProfit(t.db, 11, '12m', TODAY);
    expect(other.formerMachines).toEqual({ income: 0, cost: 0, machines: 0 });
    expect(other.machines[0]!.totals.incomeTotal).toBe(110); // current owner sees the machine's whole history
  });

  it('machine that moved customer keeps its history', async () => {
    await equipment(1, 11); // now at customer 11, billed earlier to 10
    await lines([line({ vantageEquipmentId: 1, netValue: 60, billToCustomerId: 10 })]);
    const c = await getCustomerProfit(t.db, 11, '12m', TODAY);
    expect(c.machines[0]!.totals.incomeTotal).toBe(60);
    expect(c.totals.incomeTotal).toBe(60);
  });
});
