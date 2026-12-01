import { AuthError, RateLimitError } from '@mps/core';
import { getAppState, setAppState, vantageEquipmentContracts, vantageInvoiceLines } from '@mps/db';
import { createTestDb, type TestDb } from '@mps/db/testing';
import type { VantageRecord } from '@mps/vantage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runVantageInvoices } from './vantage-invoices';

// 10:00 London in winter: outside the 02:00-03:59 window. Refresh = 2026-12, 2026-11, 2026-10; backfill starts 2026-09.
const NOW = new Date('2026-12-01T10:00:00Z');
const MIN = 60_000;

const line = (Id: number, date: string, extra: object = {}): VantageRecord => ({
  Id,
  Type: 'MeterSingleCharge',
  BaseNetValue: 10,
  BaseNetCost: 2,
  ItemPartNumber: null,
  Invoice: { Id: 1000 + Id, Reference: `INV${Id}`, InvoiceDate: `${date}T00:00:00Z`, CustomerBillToId: 5, IsCredit: false },
  OwnerEquipment: { Id: 184 },
  ...extra,
});

/** A fake client: lines keyed by `YYYY-MM`, every call recorded, each call can advance a fake clock. */
function fake(byMonth: Record<string, VantageRecord[]> = {}, opts: { failOn?: Record<string, Error>; clock?: { t: number }; tickMs?: number } = {}) {
  const calls: { from: string; to: string }[] = [];
  let itemCalls = 0;
  let typeCalls = 0;
  return {
    calls,
    get itemCalls() {
      return itemCalls;
    },
    get typeCalls() {
      return typeCalls;
    },
    client: {
      async listInvoiceLines(o: { from: string; to: string }) {
        calls.push(o);
        if (opts.clock) opts.clock.t += opts.tickMs ?? 0;
        const month = o.from.slice(0, 7);
        const err = opts.failOn?.[month];
        if (err) throw err;
        return byMonth[month] ?? [];
      },
      async listItems() {
        itemCalls++;
        return [{ Id: 1, PartNumber: 'TN-1', TypeId: 9 }];
      },
      async listItemTypes() {
        typeCalls++;
        return [{ Id: 9, Name: 'Toner' }];
      },
    },
  };
}

const activeContract = (startDate: Date | null) => ({ vantageEquipmentId: 184, contractId: 1, isActive: true, startDate });

describe('runVantageInvoices', () => {
  let t: TestDb;
  beforeEach(async () => {
    t = await createTestDb();
    await t.db.insert(vantageEquipmentContracts).values(activeContract(new Date('2026-06-15T00:00:00Z')));
  });
  afterEach(() => t.close());

  const state = () => getAppState<{ refreshedOn: string | null; nextBackfillMonth: string | null; floorMonth: string; doneMonths: number }>(t.db, 'vantage-invoices');

  it('refreshes the last 3 months once per day', async () => {
    const v = fake({ '2026-12': [line(1, '2026-12-01')], '2026-11': [line(2, '2026-11-10')], '2026-10': [line(3, '2026-10-05')] });
    // Tiny budget: only the refresh runs.
    const r1 = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW, budgetMs: 0 });
    expect(v.calls.map((c) => c.from)).toEqual(['2026-12-01', '2026-11-01', '2026-10-01']);
    expect(v.calls[0]).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(v.calls[1]).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(r1).toMatchObject({ status: 'success', stats: { monthsPulled: 3, lines: 3 } });
    expect((await state())!.refreshedOn).toBe('2026-12-01');
    expect(v.itemCalls).toBe(1);
    expect(v.typeCalls).toBe(1);

    // Same day again: the refresh is not repeated.
    v.calls.length = 0;
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date('2026-12-01T15:00:00Z'), budgetMs: 0 });
    expect(v.calls).toEqual([]);

    // Next day: refreshed again.
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date('2026-12-02T10:00:00Z'), budgetMs: 0 });
    expect(v.calls).toHaveLength(3);
  });

  it('backfills newest to oldest until the floor', async () => {
    const v = fake({ '2026-08': [line(8, '2026-08-20')], '2026-06': [line(6, '2026-06-20')] });
    const r = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW });
    // refresh (12, 11, 10), then 09, 08, 07, 06; the floor is the active contract's start month
    expect(v.calls.map((c) => c.from.slice(0, 7))).toEqual(['2026-12', '2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06']);
    expect(r).toMatchObject({ status: 'success', stats: { monthsPulled: 7, lines: 2, backfillRemaining: 0, skipped: 0 } });
    expect(await state()).toMatchObject({ floorMonth: '2026-06', nextBackfillMonth: '2026-05', doneMonths: 4 });
    const rows = await t.db.select().from(vantageInvoiceLines);
    expect(rows.map((x) => x.lineId).sort()).toEqual([6, 8]);

    // Done: a later run the same day pulls nothing.
    v.calls.length = 0;
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW });
    expect(v.calls).toEqual([]);
  });

  it('falls back to 24 months when no active contract has a start date', async () => {
    await t.db.delete(vantageEquipmentContracts);
    await t.db.insert(vantageEquipmentContracts).values(activeContract(null));
    const v = fake();
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW, budgetMs: 0 });
    expect((await state())!.floorMonth).toBe('2024-12');
  });

  it('stops at the time budget and resumes next run', async () => {
    const clock = { t: NOW.getTime() };
    const v = fake({}, { clock, tickMs: MIN });
    const r1 = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date(clock.t), budgetMs: 5 * MIN });
    // 3 refresh months take 3 minutes, then 09 and 08 reach the 5 minute budget
    expect(v.calls.map((c) => c.from.slice(0, 7))).toEqual(['2026-12', '2026-11', '2026-10', '2026-09', '2026-08']);
    expect(r1.stats).toMatchObject({ monthsPulled: 5, backfillRemaining: 2 });
    expect((await state())!.nextBackfillMonth).toBe('2026-07');

    v.calls.length = 0;
    const r2 = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date(clock.t), budgetMs: 60 * MIN });
    expect(v.calls.map((c) => c.from.slice(0, 7))).toEqual(['2026-07', '2026-06']);
    expect(r2.stats).toMatchObject({ backfillRemaining: 0 });
    expect((await state())!.doneMonths).toBe(4);
  });

  it('stops on rate limit without advancing the cursor', async () => {
    const v = fake({ '2026-09': [line(9, '2026-09-02')] }, { failOn: { '2026-08': new RateLimitError('slow down', new Date('2026-12-01T11:00:00Z')) } });
    const r = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW });
    expect(r.status).toBe('partial');
    expect(r.errorSample).toMatch(/slow down/);
    expect(await state()).toMatchObject({ nextBackfillMonth: '2026-08', doneMonths: 1 });
    expect((await t.db.select().from(vantageInvoiceLines)).map((x) => x.lineId)).toEqual([9]);
  });

  it('stops on an auth error during the refresh without marking the day refreshed', async () => {
    const v = fake({}, { failOn: { '2026-11': new AuthError('nope', 401) } });
    const r = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW });
    expect(r.status).toBe('partial');
    expect((await state())?.refreshedOn ?? null).toBeNull();
    expect(v.calls.map((c) => c.from.slice(0, 7))).toEqual(['2026-12', '2026-11']);
  });

  it('skips during the nightly window', async () => {
    const v = fake();
    for (const iso of ['2026-12-01T02:00:00Z', '2026-12-01T03:59:00Z']) {
      const r = await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date(iso) });
      expect(r).toEqual({ status: 'success', stats: { skipped: 'nightly window' } });
    }
    expect(v.calls).toEqual([]);
    // 04:00 runs
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => new Date('2026-12-01T04:00:00Z'), budgetMs: 0 });
    expect(v.calls).toHaveLength(3);
  });

  it("replaces a month's lines (deleted lines disappear) and counts skipped lines", async () => {
    const dayOne = fake({ '2026-12': [line(1, '2026-12-01'), line(2, '2026-12-02'), { Id: 99 }] });
    const r = await runVantageInvoices({ db: t.db, vantage: dayOne.client, now: () => NOW, budgetMs: 0 });
    expect(r.stats).toMatchObject({ lines: 2, skipped: 1 });
    expect((await t.db.select().from(vantageInvoiceLines)).map((x) => x.lineId).sort()).toEqual([1, 2]);

    // Line 2 was deleted in Vantage; line 3 is new. Another month's lines are untouched.
    await t.db.insert(vantageInvoiceLines).values({ lineId: 50, invoiceId: 1, invoiceReference: 'X', invoiceDate: '2026-02-01', isDraft: false, isCredit: false, lineType: 'Delivery' });
    const dayTwo = fake({ '2026-12': [line(1, '2026-12-01'), line(3, '2026-12-03')] });
    await runVantageInvoices({ db: t.db, vantage: dayTwo.client, now: () => new Date('2026-12-02T10:00:00Z'), budgetMs: 0 });
    expect((await t.db.select().from(vantageInvoiceLines)).map((x) => x.lineId).sort((a, b) => a - b)).toEqual([1, 3, 50]);
  });

  it('moves a line that was re-dated into another month, and tolerates a duplicate in one batch', async () => {
    // Line 7 sits in November; it is later posted with a December date.
    const first = fake({ '2026-11': [line(7, '2026-11-20', { BaseNetValue: 5 })] });
    await runVantageInvoices({ db: t.db, vantage: first.client, now: () => NOW, budgetMs: 0 });
    const second = fake({ '2026-12': [line(7, '2026-12-02', { BaseNetValue: 8 }), line(7, '2026-12-02', { BaseNetValue: 9 }), line(8, '2026-12-03')] });
    const r = await runVantageInvoices({ db: t.db, vantage: second.client, now: () => new Date('2026-12-02T10:00:00Z'), budgetMs: 0 });
    expect(r.status).toBe('success');
    const rows = await t.db.select().from(vantageInvoiceLines);
    const seven = rows.filter((x) => x.lineId === 7);
    expect(seven).toHaveLength(1);
    expect(seven[0]).toMatchObject({ invoiceDate: '2026-12-02', netValue: 9 });
    expect(rows.map((x) => x.lineId).sort((a, b) => a - b)).toEqual([7, 8]);
  });

  it('keeps a pre-existing state key shape readable', async () => {
    await setAppState(t.db, 'vantage-invoices', { refreshedOn: '2026-12-01', nextBackfillMonth: '2026-07', floorMonth: '2026-06', doneMonths: 2 });
    const v = fake();
    await runVantageInvoices({ db: t.db, vantage: v.client, now: () => NOW });
    expect(v.calls.map((c) => c.from.slice(0, 7))).toEqual(['2026-07', '2026-06']);
  });
});
