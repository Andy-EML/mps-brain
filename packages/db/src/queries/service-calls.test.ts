import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vantageEngineers, vantageWorkVisits } from '../schema';
import { createTestDb, type TestDb } from '../testing';
import { groupServiceCalls, listServiceCalls, type ServiceCallUnit } from './service-calls';

const at = (iso: string) => new Date(iso);

describe('listServiceCalls', () => {
  let t: TestDb;
  let unitSeq = 0;

  beforeEach(async () => {
    t = await createTestDb();
    unitSeq = 10_000;
    await t.db.insert(vantageEngineers).values([
      { vantageId: 7, name: 'Dave Smith', raw: {} },
      { vantageId: 9, name: 'Sam Jones', raw: {} },
    ]);
  });
  afterEach(() => t.close());

  async function unit(
    workId: number,
    o: {
      equipmentId?: number;
      type?: string | null;
      category?: string;
      start?: string | null;
      logged?: string;
      completed?: string | null;
      hours?: number | null;
      action?: string | null;
      symptom?: string;
      engineer?: number;
      items?: unknown[];
      reference?: string | null;
    } = {},
  ) {
    await t.db.insert(vantageWorkVisits).values({
      workUnitId: ++unitSeq,
      workId,
      workReference: o.reference === undefined ? `2611-${workId}` : o.reference,
      vantageEquipmentId: o.equipmentId ?? 100,
      categoryName: o.category ?? 'Callout',
      categoryType: o.type === undefined ? 'Field' : o.type,
      workStart: o.start === null ? null : at(o.start ?? '2026-11-10T10:00:00Z'),
      loggedAt: at(o.logged ?? '2026-11-09T09:00:00Z'),
      completedAt: o.completed === null ? null : at(o.completed ?? '2026-11-10T12:00:00Z'),
      workHours: o.hours === undefined ? 1 : o.hours,
      actionDetails: o.action === undefined ? 'Fixed it' : o.action,
      raw: { SymptomDetails: o.symptom ?? 'Jamming', EngineerId: o.engineer ?? 7, WorkItems: o.items ?? [] },
    });
  }

  it('returns one row per call, newest first, at most six, and only for this machine', async () => {
    for (let i = 1; i <= 8; i++) await unit(i, { start: `2026-0${i}-15T10:00:00Z` });
    await unit(99, { equipmentId: 200, start: '2026-10-01T10:00:00Z' });

    const calls = await listServiceCalls(t.db, 100);
    expect(calls.map((c) => c.workId)).toEqual([8, 7, 6, 5, 4, 3]);
    expect(calls[0]).toMatchObject({
      reference: 'Call 2611-8',
      categoryName: 'Callout',
      categoryType: 'Field',
      engineers: ['Dave Smith'],
      hours: 1,
      fault: 'Jamming',
      action: 'Fixed it',
      parts: [],
      open: false,
      visits: 1,
    });
    expect(await listServiceCalls(t.db, 100, { limit: 2 })).toHaveLength(2);
    expect(await listServiceCalls(t.db, 300)).toEqual([]);
  });

  it('leaves out Booking-only calls but keeps every other category', async () => {
    await unit(1, { type: 'Booking', category: 'Booked callout', start: '2026-11-20T10:00:00Z' });
    await unit(2, { type: 'Helpdesk', category: 'Remote fix', start: '2026-11-19T10:00:00Z' });
    await unit(3, { type: 'Planned maintenance', category: 'PM', start: '2026-11-18T10:00:00Z' });
    await unit(4, { type: 'Workshop', category: 'Workshop', start: '2026-11-17T10:00:00Z' });

    const calls = await listServiceCalls(t.db, 100);
    expect(calls.map((c) => [c.workId, c.categoryType])).toEqual([
      [2, 'Helpdesk'],
      [3, 'Planned maintenance'],
      [4, 'Workshop'],
    ]);
  });

  it('merges a call’s visits: latest start, summed hours, engineers, distinct notes and parts', async () => {
    await unit(5, {
      start: '2026-10-01T09:00:00Z',
      hours: 1.25,
      engineer: 7,
      symptom: 'Noisy',
      action: 'Ordered fuser',
      items: [
        { Id: 1, Item: { PartNumber: 'IU1', Description: 'Black IU' }, Status: 'Used', Quantity: 1 },
        { Id: 2, Item: { PartNumber: 'X', Description: 'Rejected part' }, Status: 'Rejected', Quantity: 1 },
      ],
    });
    // The follow-up "Return to Fit" is a Booking on the same call: it still belongs to the call.
    await unit(5, {
      type: 'Booking',
      category: 'Return to Fit',
      start: '2026-10-08T09:00:00Z',
      hours: 0.5,
      engineer: 9,
      symptom: 'Noisy',
      action: 'Fitted fuser',
      items: [
        { Id: 3, Item: { PartNumber: 'FU1', Description: 'Fuser unit' }, Status: 'Used', Quantity: 1 },
        { Id: 4, Item: { PartNumber: 'IU1', Description: 'Black IU' }, Status: 'used', Quantity: 2 },
      ],
    });

    const [call] = await listServiceCalls(t.db, 100);
    expect(call).toMatchObject({
      workId: 5,
      date: at('2026-10-08T09:00:00Z'),
      categoryName: 'Callout',
      categoryType: 'Field',
      engineers: ['Dave Smith', 'Sam Jones'],
      hours: 1.75,
      fault: 'Noisy',
      action: 'Ordered fuser\n\nFitted fuser',
      visits: 2,
    });
    expect(call!.parts).toEqual([
      { partNumber: 'IU1', description: 'Black IU', quantity: 3 },
      { partNumber: 'FU1', description: 'Fuser unit', quantity: 1 },
    ]);
  });

  it('marks a call with no completed date open and falls back to the logged date', async () => {
    await unit(6, { start: null, logged: '2026-12-01T08:00:00Z', completed: null, hours: null, action: null, engineer: 42 });

    const [call] = await listServiceCalls(t.db, 100);
    expect(call).toMatchObject({
      open: true,
      date: at('2026-12-01T08:00:00Z'),
      hours: null,
      action: null,
      engineers: ['Engineer #42'],
    });
  });
});

describe('groupServiceCalls', () => {
  const base: ServiceCallUnit = {
    workUnitId: 1,
    workId: 1,
    workReference: null,
    categoryName: 'Callout',
    categoryType: 'Field',
    workStart: null,
    loggedAt: null,
    completedAt: null,
    workHours: null,
    actionDetails: null,
    raw: {},
  };

  it('names a call with no reference by its work id and tolerates an empty raw record', () => {
    const [call] = groupServiceCalls([base], new Map());
    expect(call).toMatchObject({ reference: 'Call #1', date: null, engineers: [], fault: null, parts: [], open: true });
  });

  it('puts undated calls last', () => {
    const calls = groupServiceCalls(
      [base, { ...base, workUnitId: 2, workId: 2, workStart: at('2025-01-01T00:00:00Z') }],
      new Map(),
    );
    expect(calls.map((c) => c.workId)).toEqual([2, 1]);
  });
});
