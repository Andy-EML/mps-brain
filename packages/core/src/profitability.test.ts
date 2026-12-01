import { describe, expect, it } from 'vitest';
import {
  attributeLines,
  monthlySeries,
  newInstallMonths,
  totalsFor,
  windowStart,
  type ProfitLine,
} from './profitability';

let nextId = 1;
function line(over: Partial<ProfitLine>): ProfitLine {
  return {
    lineId: nextId++,
    invoiceReference: 'INV1',
    invoiceDate: '2026-11-10',
    isDraft: false,
    isCredit: false,
    lineType: 'WorkItem',
    parentId: null,
    vantageEquipmentId: 1,
    itemTypeName: null,
    meterTypeName: null,
    quantity: null,
    netValue: 0,
    netCost: 0,
    previousReading: null,
    currentReading: null,
    details: null,
    ...over,
  };
}

const totals = (lines: ProfitLine[], visits: { categoryType: string | null }[] = []) =>
  totalsFor(attributeLines(lines), visits);

describe('profitability buckets', () => {
  it('buckets income and cost by line type', () => {
    const t = totals([
      line({ lineType: 'MeterSingleCharge', netValue: 10 }),
      line({ lineType: 'PeriodicCharge', netValue: 5 }),
      line({ lineType: 'SalesOrder', netValue: 7 }),
      line({ lineType: 'Delivery', netValue: 3, netCost: 2 }),
      line({ lineType: 'WorkUnit', netValue: 20 }),
      line({ lineType: 'WorkItem', itemTypeName: 'Toner', netCost: 30 }),
      line({ lineType: 'WorkItem', itemTypeName: 'Spare Part', netCost: 11 }),
      line({ lineType: 'WorkItem', itemTypeName: 'Consumable', netCost: 4 }),
      line({ lineType: 'WorkItem', itemTypeName: 'Widget', netCost: 1 }),
      line({ lineType: 'WorkUnit', details: 'Labour 1.5h', netCost: 15 }),
      line({ lineType: 'WorkUnit', details: 'Mileage', netCost: 6 }),
      line({ lineType: 'WorkUnit', details: 'Callout', netCost: 8 }),
    ]);
    expect(t.income.meters).toBe(10);
    expect(t.income.contract).toBe(5);
    expect(t.income.sales).toBe(10);
    expect(t.income.tickets).toBe(20);
    expect(t.cost.toner).toBe(30);
    expect(t.cost.parts).toBe(11);
    expect(t.cost.consumables).toBe(4);
    expect(t.cost.labour).toBe(15);
    expect(t.cost.mileage).toBe(6);
    expect(t.cost.other).toBe(2 + 1 + 8);
  });

  it('counts draft cost but not draft income', () => {
    const t = totals([
      line({ invoiceReference: '_123', isDraft: true, netValue: 3.24, netCost: 20, itemTypeName: 'Toner' }),
    ]);
    expect(t.incomeTotal).toBe(0);
    expect(t.cost.toner).toBe(20);
  });

  it('negates credit lines', () => {
    const t = totals([
      line({ isCredit: true, lineType: 'SalesOrder', netValue: 50, netCost: 10, itemTypeName: 'Spare Part' }),
    ]);
    expect(t.income.sales).toBe(-50);
    expect(t.cost.parts).toBe(-10);
  });
});

describe('consolidated charges', () => {
  const charge = (over: Partial<ProfitLine> = {}) =>
    line({ lineType: 'MeterConsolidatedCharge', vantageEquipmentId: null, netValue: 100, ...over });
  const entry = (parent: ProfitLine, eq: number, prev: number, cur: number, meter = 'Black') =>
    line({
      lineType: 'MeterConsolidatedEntry',
      parentId: parent.lineId,
      isCredit: parent.isCredit,
      isDraft: parent.isDraft,
      invoiceReference: parent.invoiceReference,
      vantageEquipmentId: eq,
      meterTypeName: meter,
      previousReading: prev,
      currentReading: cur,
      netValue: 999,
      netCost: 999,
    });

  it('splits consolidated charge by clicks', () => {
    const c = charge();
    const out = attributeLines([c, entry(c, 1, 0, 1), entry(c, 2, 0, 2)]);
    const shares = out.filter((a) => a.note === 'share of consolidated charge');
    expect(shares.map((a) => [a.equipmentId, a.income])).toEqual([
      [1, 33.33],
      [2, 66.67],
    ]);
    expect(shares[0]!.income + shares[1]!.income).toBeCloseTo(100, 10);
    const t = totalsFor(out, []);
    expect(t.incomeTotal).toBe(100);
    expect(t.monoClicks).toBe(3);
  });

  it('leaves a no-click consolidated charge unallocated', () => {
    const c = charge();
    for (const lines of [[c], [c, entry(c, 1, 5, 5)]]) {
      const out = attributeLines(lines).filter((a) => a.line === c);
      expect(out).toHaveLength(1);
      expect(out[0]!.equipmentId).toBeNull();
      expect(out[0]!.note).toBe('unallocated');
      expect(out[0]!.income).toBe(100);
    }
  });

  it('negates shares on a credit and zeroes income on a draft', () => {
    const cc = charge({ isCredit: true });
    const credit = attributeLines([cc, entry(cc, 1, 0, 1), entry(cc, 2, 0, 1)]);
    const inc = credit.filter((a) => a.note === 'share of consolidated charge').map((a) => a.income);
    expect(inc).toEqual([-50, -50]);
    expect(totalsFor(credit, []).monoClicks).toBe(-2); // credited entries subtract their clicks

    const dc = charge({ isDraft: true, invoiceReference: '_9', netCost: 10 });
    const draft = totalsFor(attributeLines([dc, entry(dc, 1, 0, 1), entry(dc, 2, 0, 1)]), []);
    expect(draft.incomeTotal).toBe(0);
    expect(draft.costTotal).toBe(10);
  });

  it('splits cost as well as income with the pence remainder on the last entry', () => {
    const c = charge({ netValue: 100, netCost: 10.01 });
    const out = attributeLines([c, entry(c, 1, 0, 1), entry(c, 2, 0, 1), entry(c, 3, 0, 1)]);
    const shares = out.filter((a) => a.note === 'share of consolidated charge');
    expect(shares.map((a) => a.income)).toEqual([33.33, 33.33, 33.34]);
    expect(shares.map((a) => a.cost)).toEqual([3.34, 3.34, 3.33]);
    const t = totalsFor(out, []);
    expect(t.incomeTotal).toBe(100);
    expect(t.costTotal).toBe(10.01);
  });

  it('negates the cost and pence remainder of a credited consolidated charge', () => {
    const cc = charge({ isCredit: true, netValue: 100, netCost: 10.01 });
    const out = attributeLines([cc, entry(cc, 1, 0, 1), entry(cc, 2, 0, 1), entry(cc, 3, 0, 1)]);
    const shares = out.filter((a) => a.note === 'share of consolidated charge');
    expect(shares.map((a) => a.income)).toEqual([-33.33, -33.33, -33.34]);
    expect(shares.map((a) => a.cost)).toEqual([-3.34, -3.34, -3.33]);
    const t = totalsFor(out, []);
    expect(t.incomeTotal).toBe(-100);
    expect(t.costTotal).toBe(-10.01);
  });
});

describe('clicks', () => {
  it('counts mono as black plus scan', () => {
    const t = totals([
      line({ lineType: 'MeterSingleCharge', meterTypeName: 'Black', quantity: 1000 }),
      line({ lineType: 'MeterSingleCharge', meterTypeName: 'Scan', quantity: 200 }),
      line({ lineType: 'MeterSingleCharge', meterTypeName: 'Colour', quantity: 300 }),
      line({ lineType: 'MeterSingleCharge', meterTypeName: 'Black', quantity: 5000, isDraft: true, invoiceReference: '_1' }),
    ]);
    expect(t.monoClicks).toBe(1200);
    expect(t.colourClicks).toBe(300);
  });

  it('counts field visits and calls per 10k clicks', () => {
    const t = totals(
      [line({ lineType: 'MeterSingleCharge', meterTypeName: 'Black', quantity: 5000 })],
      [{ categoryType: 'Field' }, { categoryType: 'Phone' }, { categoryType: null }],
    );
    expect(t.visits).toBe(3);
    expect(t.fieldVisits).toBe(1);
    expect(t.callsPer10k).toBe(6);
  });
});

describe('totals', () => {
  it('margin is null with no income', () => {
    const t = totals([]);
    expect(t.incomeTotal).toBe(0);
    expect(t.marginPct).toBeNull();
    expect(t.incomePerClick).toBeNull();
    expect(t.costPerClick).toBeNull();
    expect(t.callsPer10k).toBeNull();
  });

  it('computes margin and per-click', () => {
    const t = totals([
      line({ lineType: 'PeriodicCharge', netValue: 4362.04, netCost: 2120.77 }),
      line({ lineType: 'MeterSingleCharge', meterTypeName: 'Black', quantity: 1000 }),
    ]);
    expect(t.profit).toBe(2241.27);
    expect(t.marginPct).toBe(51.38);
    expect(t.incomePerClick).toBe(4.362);
  });
});

describe('windows and series', () => {
  it('window starts', () => {
    const today = new Date('2026-12-01');
    expect(windowStart('12m', today, null)?.toISOString().slice(0, 10)).toBe('2025-12-01');
    expect(windowStart('24m', today, null)?.toISOString().slice(0, 10)).toBe('2024-12-01');
    expect(windowStart('ctd', today, null)).toBeNull();
    expect(windowStart('ctd', today, new Date('2023-05-04'))?.toISOString().slice(0, 10)).toBe('2023-05-04');
    expect(windowStart('12m', new Date('2028-02-29'), null)?.toISOString().slice(0, 10)).toBe('2027-02-28');
  });

  it('fills empty months', () => {
    const lines = attributeLines([line({ lineType: 'PeriodicCharge', invoiceDate: '2026-10-15', netValue: 10, netCost: 4 })]);
    const s = monthlySeries(lines, new Date('2026-09-01'), new Date('2026-11-20'));
    expect(s).toEqual([
      { month: '2026-09', income: 0, cost: 0 },
      { month: '2026-10', income: 10, cost: 4 },
      { month: '2026-11', income: 0, cost: 0 },
    ]);
  });

  it('new install months', () => {
    const from = new Date('2025-12-01');
    const today = new Date('2026-12-01');
    expect(newInstallMonths(new Date('2026-04-13'), from, today)).toBe(7);
    expect(newInstallMonths(new Date('2024-04-13'), from, today)).toBeNull();
    expect(newInstallMonths(null, from, today)).toBeNull();
  });
});
