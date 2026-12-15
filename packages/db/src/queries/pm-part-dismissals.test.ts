import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, pmPartDismissals, users } from '../schema';
import { createTestDb, type TestDb } from '../testing';
import { clearPartDismissalsFitted, dismissPmPart, loadOpenPartDismissals, undoPmPart } from './pm-part-dismissals';

const NOW = new Date('2026-12-15T09:00:00Z');

describe('pm part dismissals', () => {
  let t: TestDb;
  let userId: number;

  beforeEach(async () => {
    t = await createTestDb();
    const [u] = await t.db.insert(users).values({ username: 'op', passwordHash: 'x' }).returning({ id: users.id });
    userId = u!.id;
  });
  afterEach(() => t.close());

  const drumM = (o: { vantageEquipmentId?: number; note?: string } = {}) =>
    dismissPmPart(t.db, { vantageEquipmentId: 1, part: 'drum', colour: 'M', userId, ...o });
  const row = async (id: number) => (await t.db.select().from(pmPartDismissals).where(eq(pmPartDismissals.id, id)))[0]!;
  const audits = () => t.db.select().from(auditLog).orderBy(asc(auditLog.id));

  it('dismissing a part twice keeps the one open row and its first note', async () => {
    const id = await drumM({ note: '  customer says fine  ' });
    expect(await drumM({ note: 'second' })).toBe(id);
    expect(await t.db.select().from(pmPartDismissals)).toHaveLength(1);
    expect(await row(id)).toMatchObject({ vantageEquipmentId: 1, part: 'drum', colour: 'M', note: 'customer says fine', createdBy: userId, clearedAt: null });
    expect(await audits()).toHaveLength(1);
  });

  it('two dismissals of the same part at once share one open row', async () => {
    const [a, b] = await Promise.all([drumM(), drumM()]);
    expect(a).toBe(b);
    expect(await t.db.select().from(pmPartDismissals)).toHaveLength(1);
  });

  it('the database refuses a second open row for a part', async () => {
    await drumM();
    await expect(t.db.insert(pmPartDismissals).values({ vantageEquipmentId: 1, part: 'drum', colour: 'M' })).rejects.toThrow();
  });

  it('another colour, part or machine is its own dismissal', async () => {
    const ids = [
      await drumM(),
      await dismissPmPart(t.db, { vantageEquipmentId: 1, part: 'drum', colour: 'K', userId }),
      await dismissPmPart(t.db, { vantageEquipmentId: 1, part: 'fuser', colour: null, userId }),
      await drumM({ vantageEquipmentId: 2 }),
    ];
    expect(new Set(ids).size).toBe(4);
  });

  it('undo clears an open dismissal once, and the part can be dismissed again', async () => {
    const id = await drumM();
    expect(await undoPmPart(t.db, id, userId)).toBe(true);
    expect(await row(id)).toMatchObject({ clearedReason: 'undo', clearedAt: expect.any(Date) });
    expect(await undoPmPart(t.db, id, userId)).toBe(false);
    expect(await undoPmPart(t.db, 9999, userId)).toBe(false);
    expect(await drumM()).not.toBe(id);
  });

  it('loads open dismissals by machine, with no colour as null', async () => {
    const belt = await dismissPmPart(t.db, { vantageEquipmentId: 1, part: 'transfer_belt', colour: null, userId });
    const drum = await drumM();
    const undone = await dismissPmPart(t.db, { vantageEquipmentId: 1, part: 'drum', colour: 'Y', userId });
    await undoPmPart(t.db, undone, userId);
    await drumM({ vantageEquipmentId: 2 });

    const open = await loadOpenPartDismissals(t.db, [1, 3]);
    expect([...open.keys()]).toEqual([1]);
    expect(open.get(1)).toEqual([
      { id: belt, part: 'transfer_belt', colour: null, createdAt: expect.any(Date) },
      { id: drum, part: 'drum', colour: 'M', createdAt: expect.any(Date) },
    ]);
    expect((await loadOpenPartDismissals(t.db, [])).size).toBe(0);
  });

  it('clearing fitted parts leaves already cleared and unlisted rows alone', async () => {
    const undone = await drumM();
    await undoPmPart(t.db, undone, userId);
    const fitted = await drumM();
    const other = await drumM({ vantageEquipmentId: 2 });

    await clearPartDismissalsFitted(t.db, [undone, fitted], NOW);
    await clearPartDismissalsFitted(t.db, [], NOW);

    expect((await row(undone)).clearedReason).toBe('undo');
    expect(await row(fitted)).toMatchObject({ clearedReason: 'fitted', clearedAt: NOW });
    expect((await row(other)).clearedAt).toBeNull();
  });

  it.each([
    ['an unknown part', { part: 'toner', colour: 'M' }],
    ['an unknown colour', { part: 'drum', colour: 'X' }],
    ['a colour on a part that has none', { part: 'fuser', colour: 'K' }],
    ['a drum with no colour', { part: 'drum', colour: null }],
  ])('rejects %s', async (_name, bad) => {
    await expect(dismissPmPart(t.db, { vantageEquipmentId: 1, userId, ...bad } as never)).rejects.toMatchObject({ code: 'invalid_pm_action' });
    expect(await t.db.select().from(pmPartDismissals)).toHaveLength(0);
  });

  it('writes one audit row per dismiss and per undo', async () => {
    const id = await drumM({ note: 'ok' });
    await undoPmPart(t.db, id, userId);
    await undoPmPart(t.db, id, userId);
    expect(await audits()).toMatchObject([
      { userId, action: 'pm_part.dismissed', entity: 'pm_part_dismissal', entityIds: [1], details: { id, part: 'drum', colour: 'M', note: 'ok' } },
      { userId, action: 'pm_part.undo', entity: 'pm_part_dismissal', entityIds: [1], details: { id, part: 'drum', colour: 'M' } },
    ]);
  });
});
