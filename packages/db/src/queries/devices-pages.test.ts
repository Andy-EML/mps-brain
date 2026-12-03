import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vantageEquipment, vantageMeterReadings } from '../schema';
import { createTestDb, type TestDb } from '../testing';
import { withPagesPerMonth, type DeviceRow } from './devices';
import { meterRatePerDay } from './pm-due';

const d = (iso: string) => new Date(`${iso}T09:00:00Z`);
const NOW = d('2026-12-01');

describe('meterRatePerDay', () => {
  it('measures back about 90 days from the latest reading', () => {
    const meter = [
      { at: d('2026-08-01'), value: 1000 },
      { at: d('2026-09-01'), value: 4000 },
      { at: d('2026-11-30'), value: 13_000 },
    ];
    // From 2026-09-01 (90 days back): 9,000 pages in 90 days.
    expect(meterRatePerDay(meter)).toBeCloseTo(100, 5);
  });
  it('is null with one reading, a span under 14 days, or a meter that went backwards', () => {
    expect(meterRatePerDay([])).toBeNull();
    expect(meterRatePerDay([{ at: d('2026-11-30'), value: 10 }])).toBeNull();
    expect(meterRatePerDay([{ at: d('2026-11-25'), value: 10 }, { at: d('2026-11-30'), value: 20 }])).toBeNull();
    expect(meterRatePerDay([{ at: d('2026-09-01'), value: 500 }, { at: d('2026-11-30'), value: 100 }])).toBeNull();
  });
});

describe('withPagesPerMonth', () => {
  let t: TestDb;
  let rid = 0;
  const reading = (equipmentId: number, iso: string, black: number) =>
    t.db.insert(vantageMeterReadings).values({ vantageId: ++rid, vantageEquipmentId: equipmentId, meterTypeId: 1, readingAt: d(iso), reading: black, raw: {} });
  const row = (drmsId: string, vantageEquipmentId: number | null) => ({ drmsId, vantageEquipmentId }) as DeviceRow;

  beforeEach(async () => {
    t = await createTestDb();
    rid = 0;
    await t.db.insert(vantageEquipment).values([
      { vantageId: 1, customerName: 'Acme', serial: 'S1', raw: {} },
      { vantageId: 2, customerName: 'Acme', serial: 'S2', raw: {} },
    ]);
  });
  afterEach(() => t.close());

  it('fills pages a month from the linked equipment’s meter history', async () => {
    await reading(1, '2026-09-01', 10_000);
    await reading(1, '2026-11-30', 19_000);
    // Machine 2's latest reading is far too old to say anything about now.
    await reading(2, '2025-01-01', 1000);
    await reading(2, '2025-04-01', 9000);
    const rows = await withPagesPerMonth(t.db, [row('A', 1), row('B', 2), row('C', null), row('D', 99)], NOW);
    // 9,000 pages over 90 days = 100 a day ≈ 3,044 a month.
    expect(rows.map((r) => r.pagesPerMonth)).toEqual([3044, null, null, null]);
    expect(rows.map((r) => r.drmsId)).toEqual(['A', 'B', 'C', 'D']);
  });
});
