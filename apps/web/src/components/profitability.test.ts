import { describe, expect, it } from 'vitest';
import { totalsFor, type AttributedLine, type ProfitLine, type ProfitTotals } from '@mps/core';
import type { CustomerProfit, CustomerProfitRow } from '@mps/db/queries';
import {
  bucketList,
  callsText,
  coverageNote,
  customerRows,
  isProfitPeriod,
  lineRows,
  marginText,
  money,
  monthBars,
  monthLabel,
  newInstallText,
  pence,
  periodLabel,
  perClickText,
  signedMoney,
  spansSites,
} from './profitability';

const line = (over: Partial<ProfitLine> = {}): ProfitLine => ({
  lineId: 1,
  invoiceReference: 'INV100',
  invoiceDate: '2026-10-15',
  isDraft: false,
  isCredit: false,
  lineType: 'SalesOrder',
  parentId: null,
  vantageEquipmentId: 7,
  itemTypeName: 'Toner',
  meterTypeName: null,
  quantity: 1,
  netValue: 0,
  netCost: 0,
  previousReading: null,
  currentReading: null,
  details: null,
  ...over,
});

const attributed = (over: Partial<AttributedLine> = {}, l: Partial<ProfitLine> = {}): AttributedLine => ({
  line: line(l),
  equipmentId: 7,
  income: 0,
  cost: 0,
  incomeBucket: 'sales',
  costBucket: 'toner',
  note: null,
  ...over,
});

describe('money', () => {
  it('drops pence from £100 up, with thousands separators', () => {
    expect(money(4362)).toBe('£4,362');
    expect(money(4362.4)).toBe('£4,362');
    expect(money(100)).toBe('£100');
  });
  it('keeps pence below £100', () => {
    expect(money(12.5)).toBe('£12.50');
    expect(money(0.8)).toBe('£0.80');
  });
  it('uses a true minus sign for negatives', () => {
    expect(money(-7077.36)).toBe('−£7,077');
    expect(money(-12.5)).toBe('−£12.50');
  });
  it('shows zero as £0', () => {
    expect(money(0)).toBe('£0');
    expect(money(-0)).toBe('£0');
  });
});

describe('signedMoney', () => {
  it('prefixes + on positive amounts and − on negative ones', () => {
    expect(signedMoney(652)).toBe('+£652');
    expect(signedMoney(-86)).toBe('−£86.00');
    expect(signedMoney(0)).toBe('£0');
  });
});

describe('pence', () => {
  it('shows pounds per click as pence to one decimal place', () => {
    expect(pence(0.0158)).toBe('1.6p');
    expect(pence(0.0075)).toBe('0.8p');
    expect(pence(0.25)).toBe('25.0p');
  });
  it('shows — for no figure', () => {
    expect(pence(null)).toBe('—');
  });
});

describe('marginText', () => {
  it('rounds to a whole percent', () => {
    expect(marginText(51.32)).toBe('51%');
    expect(marginText(-12.6)).toBe('−13%');
  });
  it('shows — when there is no income', () => {
    expect(marginText(null)).toBe('—');
  });
});

describe('bucketList', () => {
  it('lists the non-zero buckets in order with money amounts', () => {
    expect(bucketList({ meters: 3710, contract: 0, sales: 652, tickets: 0, other: 0 })).toBe('meters £3,710 · sales £652');
    expect(bucketList({ toner: 1645, consumables: 0, parts: 86, labour: 390, mileage: 0, other: -4.5 })).toBe(
      'toner £1,645 · parts £86.00 · labour £390 · other −£4.50',
    );
  });
  it('is empty when every bucket is zero', () => {
    expect(bucketList({ meters: 0, contract: 0 })).toBe('');
  });
});

describe('periodLabel', () => {
  it('names each period', () => {
    expect(periodLabel('12m')).toBe('12 months');
    expect(periodLabel('24m')).toBe('24 months');
    expect(periodLabel('ctd')).toBe('Contract to date');
  });
});

describe('isProfitPeriod', () => {
  it('accepts only the three periods', () => {
    expect(isProfitPeriod('12m')).toBe(true);
    expect(isProfitPeriod('ctd')).toBe(true);
    expect(isProfitPeriod('6m')).toBe(false);
    expect(isProfitPeriod(12)).toBe(false);
  });
});

describe('perClickText', () => {
  it('shows income and cost per click', () => {
    expect(perClickText(0.0158, 0.0075)).toBe('1.6p income / 0.8p cost per click');
  });
  it('is null with no clicks', () => {
    expect(perClickText(null, null)).toBeNull();
  });
});

describe('callsText', () => {
  it('shows visits, field visits and calls per 10k clicks', () => {
    expect(callsText(13, 12, 0.46)).toBe('13 (12 field) · 0.5 calls per 10k clicks');
  });
  it('leaves the rate off with no clicks', () => {
    expect(callsText(2, 1, null)).toBe('2 (1 field)');
  });
});

describe('newInstallText', () => {
  it('says how many months the machine has been in', () => {
    expect(newInstallText(7)).toBe('New install · 7 months');
    expect(newInstallText(1)).toBe('New install · 1 month');
    expect(newInstallText(0)).toBe('New install · 0 months');
  });
  it('is null for an older machine', () => {
    expect(newInstallText(null)).toBeNull();
  });
});

describe('monthLabel', () => {
  it('turns a yyyy-mm key into Mon YYYY', () => {
    expect(monthLabel('2026-03')).toBe('Mar 2026');
    expect(monthLabel('2024-12')).toBe('Dec 2024');
  });
});

describe('coverageNote', () => {
  it('says nothing when the invoices cover the window', () => {
    expect(coverageNote({ floorMonth: '2024-01', backfillDone: false, fromLimited: false })).toBeNull();
  });
  it('says older months are still loading while the backfill runs', () => {
    expect(coverageNote({ floorMonth: '2024-01', backfillDone: false, fromLimited: true })).toBe(
      'Older invoice months are still loading, so this period may be incomplete.',
    );
    expect(coverageNote({ floorMonth: null, backfillDone: false, fromLimited: true })).toBe(
      'Older invoice months are still loading, so this period may be incomplete.',
    );
  });
  it('names the oldest month held once the backfill is done', () => {
    expect(coverageNote({ floorMonth: '2024-01', backfillDone: true, fromLimited: true })).toBe(
      'Invoices held from Jan 2024; older months are not loaded.',
    );
  });
});

describe('monthBars', () => {
  it('scales income and cost against the biggest month, with a text alternative', () => {
    const bars = monthBars([
      { month: '2026-01', income: 400, cost: 100 },
      { month: '2026-02', income: 200, cost: 50.5 },
    ]);
    expect(bars).toEqual([
      { month: '2026-01', incomePct: 100, costPct: 25, label: 'Jan 2026: income £400, cost £100' },
      { month: '2026-02', incomePct: 50, costPct: 12.625, label: 'Feb 2026: income £200, cost £50.50' },
    ]);
  });
  it('draws negative months (credits) as empty and copes with an all-zero series', () => {
    const bars = monthBars([
      { month: '2026-01', income: -20, cost: 0 },
      { month: '2026-02', income: 0, cost: 0 },
    ]);
    expect(bars.map((b) => [b.incomePct, b.costPct])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(bars[0]!.label).toBe('Jan 2026: income −£20.00, cost £0');
  });
});

describe('lineRows', () => {
  it('sorts newest first and shows income positive and cost as a minus', () => {
    const rows = lineRows([
      attributed({ income: 652, cost: 400 }, { lineId: 1, invoiceDate: '2026-09-01', invoiceReference: 'INV1' }),
      attributed(
        { income: 0, cost: 86, incomeBucket: 'tickets', costBucket: 'parts' },
        { lineId: 2, invoiceDate: '2026-10-01', invoiceReference: '_D2', isDraft: true, lineType: 'WorkItem' },
      ),
    ]);
    expect(rows.map((r) => r.document)).toEqual(['_D2', 'INV1']);
    expect(rows[0]).toMatchObject({ date: '2026-10-01', isDraft: true, type: 'WorkItem', bucket: 'parts', amounts: ['−£86.00'] });
    expect(rows[1]).toMatchObject({ bucket: 'sales / toner', amounts: ['+£652', '−£400'], note: null });
  });
  it('turns a cost credit into a plus and keeps the note', () => {
    const [row] = lineRows([attributed({ income: 0, cost: -20, note: 'share of consolidated charge' }, { isCredit: true })]);
    expect(row).toMatchObject({ bucket: 'toner', amounts: ['+£20.00'], note: 'share of consolidated charge' });
  });
  it('shows a clicks-only entry with no amount and no bucket', () => {
    const [row] = lineRows([
      attributed({ incomeBucket: null, costBucket: null, note: 'consolidated entry (clicks only)' }, { lineType: 'MeterConsolidatedEntry' }),
    ]);
    expect(row).toMatchObject({ bucket: null, amounts: [], note: 'consolidated entry (clicks only)' });
  });
  it('gives every row a unique key', () => {
    const rows = lineRows([attributed({}, { lineId: 5 }), attributed({}, { lineId: 5 })]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
  });
});

const totals = (over: Partial<ProfitTotals> = {}): ProfitTotals => ({ ...totalsFor([], []), ...over });

const machine = (over: Partial<CustomerProfitRow> = {}): CustomerProfitRow => ({
  vantageEquipmentId: 1,
  serial: 'A1',
  model: 'bizhub C300i',
  siteName: 'Head Office',
  totals: totals(),
  newInstallMonths: null,
  ...over,
});

const customer = (machines: CustomerProfitRow[]): CustomerProfit => ({
  period: '12m',
  from: new Date('2025-12-01T00:00:00Z'),
  to: new Date('2026-12-01T00:00:00Z'),
  totals: totals(),
  machines,
  unallocated: { income: 0, cost: 0 },
  formerMachines: { income: 0, cost: 0, machines: 0 },
  coverage: { floorMonth: '2024-01', backfillDone: true, fromLimited: false },
});

describe('customerRows', () => {
  it('sorts losers first and tags new installs', () => {
    const rows = customerRows(
      customer([
        machine({ vantageEquipmentId: 1, totals: totals({ incomeTotal: 4362, costTotal: 2121, profit: 2241, marginPct: 51.4 }) }),
        machine({
          vantageEquipmentId: 2,
          serial: 'B2',
          model: null,
          siteName: 'Leeds',
          totals: totals({ incomeTotal: 50, costTotal: 7127, profit: -7077, marginPct: -14154 }),
          newInstallMonths: 7,
        }),
        machine({ vantageEquipmentId: 3, totals: totals({ incomeTotal: 100, costTotal: 100, profit: 0, marginPct: 0 }) }),
      ]),
    );
    expect(rows.map((r) => r.vantageEquipmentId)).toEqual([2, 3, 1]);
    expect(rows[0]).toEqual({
      vantageEquipmentId: 2,
      name: 'B2',
      serial: 'B2',
      site: 'Leeds',
      income: '£50.00',
      cost: '£7,127',
      profit: '−£7,077',
      loss: true,
      margin: '−14154%',
      newInstall: 'New install · 7 months',
    });
    expect(rows[2]).toMatchObject({ name: 'bizhub C300i', profit: '£2,241', loss: false, margin: '51%', newInstall: null });
  });
  it('leaves out machines with no invoice amounts in the period', () => {
    const rows = customerRows(
      customer([machine({ vantageEquipmentId: 1 }), machine({ vantageEquipmentId: 2, totals: totals({ costTotal: 12, profit: -12 }) })]),
    );
    expect(rows.map((r) => r.vantageEquipmentId)).toEqual([2]);
  });
  it('names a machine with neither model nor serial by its equipment id', () => {
    const [row] = customerRows(customer([machine({ vantageEquipmentId: 9, model: null, serial: null, totals: totals({ incomeTotal: 1, profit: 1 }) })]));
    expect(row!.name).toBe('Equipment 9');
  });
});

describe('spansSites', () => {
  it('is true only when the machines sit at more than one site', () => {
    expect(spansSites([machine(), machine({ vantageEquipmentId: 2 })])).toBe(false);
    expect(spansSites([machine(), machine({ vantageEquipmentId: 2, siteName: 'Leeds' })])).toBe(true);
    expect(spansSites([])).toBe(false);
  });
});
