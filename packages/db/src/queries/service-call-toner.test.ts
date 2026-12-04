import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cartridgeFamilies,
  cartridgeFamilyModels,
  counterSnapshots,
  counterValues,
  deviceLinks,
  drmsEquipment,
  replenishmentOrders,
  replenishmentProposals,
  siteStockShelves,
  users,
  vantageEquipment,
  vantageSalesOrderLines,
  vantageSalesOrders,
  vantageWorkVisits,
} from '../schema';
import { createTestDb, type TestDb } from '../testing';
import { listCustomerOrders } from './customers';
import { listDeviceOrders } from './device';
import { computeHolds } from './not-fitted';
import { getOrderStates } from './order-state';
import { matchSalesOrders } from './order-watch';
import { getReplenishmentStats, listReplenishmentQueue } from './replenishment';
import { approveProposals } from './replenishment-actions';
import { callReference, loadServiceCallTonerLines } from './service-call-toner';
import { loadYieldInputs } from './toner-yield';

const day = (d: string) => new Date(`${d}T00:00:00Z`);
const at = (iso: string) => new Date(iso);

type Part = [description: string, status?: string, quantity?: number];

describe('service-call toner', () => {
  let t: TestDb;
  let unitSeq = 0;
  let itemSeq = 0;

  beforeEach(async () => {
    t = await createTestDb();
    unitSeq = 10_000;
    itemSeq = 14_000;
    await t.db.insert(drmsEquipment).values([
      { drmsId: 'col', modelName: 'bizhub C3350i', serial: 'A93E321200077', isColour: true, status: 'REGISTERED', raw: {} },
      { drmsId: 'mono', modelName: 'bizhub 4700i', serial: 'M1', isColour: false, status: 'REGISTERED', raw: {} },
    ]);
    await t.db.insert(vantageEquipment).values([
      { vantageId: 100, vantageCustomerId: 1, raw: {} },
      { vantageId: 200, vantageCustomerId: 1, raw: {} },
    ]);
    await t.db.insert(deviceLinks).values([
      { drmsEquipmentId: 'col', vantageEquipmentId: 100, method: 'serial' },
      { drmsEquipmentId: 'mono', vantageEquipmentId: 200, method: 'serial' },
    ]);
  });
  afterEach(() => t.close());

  /** One work unit (visit) with these parts; returns the work item ids in order. */
  async function visit(
    equipmentId: number | null,
    start: string,
    parts: Part[],
    opts: { reference?: string | null; category?: string } = {},
  ): Promise<number[]> {
    const ids = parts.map(() => ++itemSeq);
    const unit = ++unitSeq;
    await t.db.insert(vantageWorkVisits).values({
      workUnitId: unit,
      workId: unit - 1000,
      workReference: opts.reference === undefined ? `2611-${String(unit).slice(-4)}` : opts.reference,
      vantageEquipmentId: equipmentId,
      categoryName: opts.category ?? 'Callout',
      workStart: at(start),
      raw: {
        WorkItems: parts.map(([description, status = 'Used', quantity = 1], i) => ({
          Id: ids[i],
          Item: { PartNumber: `P${ids[i]}`, Description: description },
          ItemId: 1,
          Status: status,
          Quantity: quantity,
        })),
      },
    });
    return ids;
  }

  /** The 10 Nov 2026 call on A93E321200077: magenta, yellow and waste toner plus IU parts. */
  const callout = () =>
    visit(
      100,
      '2026-11-10T11:55:34Z',
      [
        ['IUP35Y - Yellow IU C3350i'],
        ['Olivetti MF3303 / MF4003 Yellow Toner (B1339)'],
        ['IU Chip MF3303 C,M,Y,K'],
        ['Olivetti MF3303/MF4003/MF3302/P3302 Waste Toner'],
        ['Olivetti MF3303 / MF4003 Magenta Toner (B1338)'],
      ],
      { reference: '2611-0046' },
    );

  describe('loadServiceCallTonerLines', () => {
    it('keeps only Used toner and waste parts on linked visits, dated the London visit day', async () => {
      const [, yellow, , waste, magenta] = await callout();
      await visit(100, '2026-11-12T09:00:00Z', [['Konica Minolta C3350i/C4050i Cyan Toner', 'Requested']]);
      await visit(null, '2026-11-12T09:00:00Z', [['Konica Minolta C3350i/C4050i Cyan Toner']]);

      const lines = await loadServiceCallTonerLines(t.db);

      expect(lines.map((l) => [l.workItemId, l.colour])).toEqual([
        [yellow, 'yellow'],
        [waste, 'waste'],
        [magenta, 'magenta'],
      ]);
      expect(lines[2]).toMatchObject({ reference: 'Call 2611-0046', equipmentId: 100, quantity: 1, visitDay: day('2026-11-10'), colourSource: 'item' });
    });

    it('uses the mono-device fallback for a colourless toner part', async () => {
      await visit(200, '2026-11-10T10:00:00Z', [['Konica Minolta 4700i Toner'], ['Toner Joint']]);
      expect((await loadServiceCallTonerLines(t.db)).map((l) => [l.colour, l.colourSource])).toEqual([['black', 'mono-device']]);
    });

    it('filters by equipment and by London day', async () => {
      await callout();
      // 23:30 UTC on 31 Oct in winter is still 31 Oct in London; 23:30 UTC on 30 Jun is 1 Jul in London.
      await visit(100, '2026-06-30T23:30:00Z', [['Konica Minolta C3350i/C4050i Cyan Toner']]);
      expect(await loadServiceCallTonerLines(t.db, { equipmentIds: [] })).toEqual([]);
      expect(await loadServiceCallTonerLines(t.db, { equipmentIds: [200] })).toEqual([]);
      expect((await loadServiceCallTonerLines(t.db, { since: day('2026-07-01') })).map((l) => l.colour)).toEqual(['cyan', 'yellow', 'waste', 'magenta']);
      expect((await loadServiceCallTonerLines(t.db, { since: day('2026-07-02') })).map((l) => l.colour)).toEqual(['yellow', 'waste', 'magenta']);
    });

    it('names a call without a reference by its work id', () => {
      expect(callReference(null, 9454)).toBe('Call #9454');
      expect(callReference(' 2611-0046 ', 9454)).toBe('Call 2611-0046');
    });
  });

  describe('getOrderStates', () => {
    it('makes the call the last order, a completion and the last service call for its colours', async () => {
      await t.db.insert(vantageSalesOrders).values({ vantageId: 7, reference: 'SO2606-0253', orderDate: day('2026-06-22'), completedDate: day('2026-06-30'), vantageEquipmentId: 100, raw: {} });
      await t.db.insert(vantageSalesOrderLines).values({ vantageId: 70, salesOrderId: 7, colour: 'magenta', quantity: '1', raw: {} });
      await callout();

      const s = (await getOrderStates(t.db, [100], day('2026-12-01'))).get(100)!;

      const call = { reference: 'Call 2611-0046', orderDate: day('2026-11-10'), source: 'service_call' };
      expect(s.magenta).toEqual({ open: null, lastCompletedAt: day('2026-11-10'), lastCompletedReference: 'Call 2611-0046', last: { ...call, open: false }, lastServiceCall: call });
      expect(s.waste.lastServiceCall).toEqual(call);
      expect(s.cyan).toEqual({ open: null, lastCompletedAt: null, lastCompletedReference: null, last: null });
    });

    it('keeps a newer sales order as `last`, and a same-day sales order wins the tie', async () => {
      await callout();
      await t.db.insert(vantageSalesOrders).values({ vantageId: 8, reference: 'SO8', orderDate: day('2026-11-10'), vantageEquipmentId: 100, raw: {} });
      await t.db.insert(vantageSalesOrderLines).values({ vantageId: 80, salesOrderId: 8, colour: 'magenta', quantity: '1', raw: {} });
      const s = (await getOrderStates(t.db, [100], day('2026-12-01'))).get(100)!;
      expect(s.magenta.last).toMatchObject({ reference: 'SO8', source: 'vantage', open: true });
      expect(s.magenta.open).toMatchObject({ reference: 'SO8' });
      expect(s.magenta.lastServiceCall).toMatchObject({ reference: 'Call 2611-0046' });
    });
  });

  describe('order watch and site stock', () => {
    let userId: number;
    const NOW = at('2026-11-09T12:00:00Z');
    const LATER = at('2026-11-11T09:00:00Z');
    const proposal = async (id: number) => (await t.db.select().from(replenishmentProposals).where(eq(replenishmentProposals.id, id)))[0]!;

    beforeEach(async () => {
      const [u] = await t.db.insert(users).values({ username: 'op', passwordHash: 'x' }).returning();
      userId = u!.id;
    });

    it('closes an approved order with a matching call part and names the call', async () => {
      const [p] = await t.db
        .insert(replenishmentProposals)
        .values({ drmsEquipmentId: 'col', vantageEquipmentId: 100, colour: 'magenta', trigger: 'threshold', level: 5, threshold: 15, status: 'pending', createdAt: NOW })
        .returning();
      const { orderId } = await approveProposals(t.db, { drmsId: 'col', items: [{ proposalId: p!.id, quantity: 1 }], userId, now: NOW });
      const [, , , , magenta] = await callout();

      const result = await matchSalesOrders(t.db, LATER);

      expect(result).toMatchObject({ matched: 1, completed: 1 });
      expect(await proposal(p!.id)).toMatchObject({ status: 'ordered', vantageWorkItemId: magenta, vantageWorkReference: '2611-0046', vantageSalesOrderLineId: null });
      const [o] = await t.db.select().from(replenishmentOrders).where(eq(replenishmentOrders.id, orderId));
      expect(o).toMatchObject({ status: 'submitted', vantageReference: 'Call 2611-0046', vantageSalesOrderId: null });

      // The queue names the call, the order no longer counts as open, and the call speaks for the colour.
      const ordered = await listReplenishmentQueue(t.db, { tab: 'ordered', now: LATER });
      expect(ordered[0]!.proposals[0]).toMatchObject({ salesOrderReference: 'Call 2611-0046' });
      expect(await getReplenishmentStats(t.db, LATER)).toMatchObject({ openMpsOrders: 0 });
      const s = (await getOrderStates(t.db, [100], LATER)).get(100)!;
      expect(s.magenta.open).toBeNull();
      expect(s.magenta.last).toMatchObject({ source: 'service_call' });

      // A second run changes nothing, and the part cannot close another order.
      expect(await matchSalesOrders(t.db, LATER)).toMatchObject({ matched: 0, completed: 0 });
    });

    it('does not close an order with a call older than the approval less two days, or of another colour', async () => {
      const [p] = await t.db
        .insert(replenishmentProposals)
        .values({ drmsEquipmentId: 'col', vantageEquipmentId: 100, colour: 'cyan', trigger: 'threshold', status: 'pending', createdAt: NOW })
        .returning();
      await approveProposals(t.db, { drmsId: 'col', items: [{ proposalId: p!.id, quantity: 1 }], userId, now: NOW });
      await callout(); // no cyan
      await visit(100, '2026-11-06T10:00:00Z', [['Konica Minolta C3350i/C4050i Cyan Toner']]); // 3 days before approval
      expect(await matchSalesOrders(t.db, LATER)).toMatchObject({ matched: 0 });
      expect((await proposal(p!.id)).status).toBe('approved');
    });

    it('prefers a sales order to a call on the same day, and the oldest wins', async () => {
      const [p] = await t.db
        .insert(replenishmentProposals)
        .values({ drmsEquipmentId: 'col', vantageEquipmentId: 100, colour: 'magenta', trigger: 'threshold', status: 'pending', createdAt: NOW })
        .returning();
      await approveProposals(t.db, { drmsId: 'col', items: [{ proposalId: p!.id, quantity: 1 }], userId, now: NOW });
      await callout();
      await t.db.insert(vantageSalesOrders).values({ vantageId: 9, reference: 'SO9', orderDate: day('2026-11-10'), vantageEquipmentId: 100, raw: {} });
      await t.db.insert(vantageSalesOrderLines).values({ vantageId: 90, salesOrderId: 9, colour: 'magenta', quantity: '1', raw: {} });
      await matchSalesOrders(t.db, LATER);
      expect(await proposal(p!.id)).toMatchObject({ status: 'ordered', vantageSalesOrderLineId: 90, vantageWorkItemId: null });
    });

    it('supersedes a pending shelf top-up with a call on a machine on the shelf and takes it off the used count', async () => {
      const [fam] = await t.db.insert(cartridgeFamilies).values({ name: 'C3350i', isColour: true }).returning();
      await t.db.insert(cartridgeFamilyModels).values({ familyId: fam!.id, model: 'bizhub C3350i' });
      const [shelf] = await t.db
        .insert(siteStockShelves)
        .values({ vantageCustomerId: 1, familyId: fam!.id, holdingMagenta: 2, usedMagenta: 2, countingFrom: day('2026-09-01') })
        .returning();
      const [topUp] = await t.db
        .insert(replenishmentProposals)
        .values({ drmsEquipmentId: 'col', vantageEquipmentId: 100, colour: 'magenta', trigger: 'site_stock', status: 'pending', quantity: 2, shelfId: shelf!.id, createdAt: NOW })
        .returning();
      const [, , , , magenta] = await callout();

      expect(await matchSalesOrders(t.db, LATER)).toMatchObject({ topUpsSuperseded: 1 });

      expect(await proposal(topUp!.id)).toMatchObject({
        status: 'superseded',
        note: 'supplied on service call (Call 2611-0046)',
        vantageWorkItemId: magenta,
        vantageWorkReference: '2611-0046',
        vantageSalesOrderLineId: null,
      });
      expect((await t.db.select().from(siteStockShelves))[0]).toMatchObject({ usedMagenta: 0 });
    });
  });

  describe('last-order anchor', () => {
    async function snap(when: string, values: Record<string, number>) {
      const [s] = await t.db
        .insert(counterSnapshots)
        .values({ drmsEquipmentId: 'col', counterId: `c${when}`, receivedTime: at(when), fetchedAt: at(when), raw: {} })
        .returning();
      await t.db.insert(counterValues).values(Object.entries(values).map(([name, value]) => ({ snapshotId: s!.id, name, value })));
    }

    beforeEach(async () => {
      await t.db.insert(vantageSalesOrders).values({ vantageId: 7, reference: 'SO2606-0253', orderDate: day('2026-06-22'), completedDate: day('2026-06-30'), vantageEquipmentId: 100, raw: {} });
      await t.db.insert(vantageSalesOrderLines).values({ vantageId: 70, salesOrderId: 7, colour: 'magenta', quantity: '1', raw: {} });
    });

    it('holds a magenta proposal as not fitted when the level has not risen since the call', async () => {
      await snap('2026-11-01T02:00:00Z', { MagentaTonerLevel: 12, 'Black:Total': 0, 'Full Color:Total': 50_000 });
      await snap('2026-11-30T02:00:00Z', { MagentaTonerLevel: 6, 'Black:Total': 0, 'Full Color:Total': 52_000 });
      await callout();
      const holds = await computeHolds(t.db, [{ id: 1, drmsEquipmentId: 'col', colour: 'magenta' }], day('2026-12-01'));
      expect(holds.get(1)).toMatchObject({ reason: 'not_fitted' });
      expect(holds.get(1)!.detail).toContain('Magenta sent 10 Nov 2026 (Call 2611-0046)');
    });

    it('does not hold when the level rose after the call', async () => {
      await snap('2026-11-01T02:00:00Z', { MagentaTonerLevel: 12 });
      await snap('2026-11-11T02:00:00Z', { MagentaTonerLevel: 100 });
      await snap('2026-11-30T02:00:00Z', { MagentaTonerLevel: 9 });
      await callout();
      expect((await computeHolds(t.db, [{ id: 1, drmsEquipmentId: 'col', colour: 'magenta' }], day('2026-12-01'))).get(1)).toBeNull();
    });

    it('adds the call to the device yield deliveries after the sales orders', async () => {
      const [, , , , magenta] = await callout();
      const events = (await loadYieldInputs(t.db, ['col'])).get('col')!.events.get('magenta')!;
      expect(events.map((e) => [e.orderDate, e.salesOrderId, e.lineId, e.reference ?? null])).toEqual([
        [day('2026-06-22'), 7, 70, null],
        [day('2026-11-10'), -10_001, -magenta!, 'Call 2611-0046'],
      ]);
    });
  });

  describe('order lists', () => {
    it('lists a call as a "Service call" order with its toner lines, newest first, and in the per-colour summary', async () => {
      await t.db.insert(vantageSalesOrders).values({ vantageId: 7, reference: 'SO2606-0253', orderDate: day('2026-06-22'), completedDate: day('2026-06-30'), vantageEquipmentId: 100, raw: {} });
      await t.db.insert(vantageSalesOrderLines).values({ vantageId: 70, salesOrderId: 7, colour: 'magenta', quantity: '1', raw: {} });
      await callout();

      const { orders, lastByColour } = await listDeviceOrders(t.db, 100);

      expect(orders.map((o) => [o.reference, o.typeName, o.source ?? 'sales_order', o.open])).toEqual([
        ['Call 2611-0046', 'Service call', 'service_call', false],
        ['SO2606-0253', null, 'sales_order', false],
      ]);
      expect(orders[0]!.vantageId).toBe(-10_001);
      expect(orders[0]!.lines.map((l) => l.colour)).toEqual(['yellow', 'waste', 'magenta']);
      expect(lastByColour.magenta).toMatchObject({ reference: 'Call 2611-0046', orderDate: day('2026-11-10'), orderOpen: false });
    });

    it('lists the call on the customer page with its machine', async () => {
      await callout();
      const orders = await listCustomerOrders(t.db, [1], day('2026-01-01'));
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({ reference: 'Call 2611-0046', typeName: 'Service call', drmsId: 'col' });
      expect(await listCustomerOrders(t.db, [1], day('2026-11-11'))).toEqual([]);
    });
  });
});
