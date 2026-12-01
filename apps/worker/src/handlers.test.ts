import { syncRuns } from '@mps/db';
import { createTestDb, type TestDb } from '@mps/db/testing';
import type { DrmsClient } from '@mps/drms';
import type { VantageClient } from '@mps/vantage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildHandlers } from './handlers';
import { drmsDevice, fakeVantage } from './test-helpers';

describe('buildHandlers', () => {
  let t: TestDb;
  beforeEach(async () => {
    t = await createTestDb();
  });
  afterEach(() => t.close());

  function setup(now: Date) {
    const vantage = fakeVantage([], []);
    let linkRunsQueued = 0;
    let replenishQueued = 0;
    const drms = {
      listEquipment: async () => [drmsDevice('g1')],
      listCustomers: async () => [],
      latestCounters: async () => null,
      listAlarms: async () => [],
      testAuth: async () => 'Ok',
      getEquipment: async () => {
        throw new Error('no DRMS call expected');
      },
      registerEquipment: async () => {
        throw new Error('no DRMS call expected');
      },
      getEquipmentRequest: async () => {
        throw new Error('no DRMS call expected');
      },
    } as unknown as DrmsClient;
    const handlers = buildHandlers({
      db: t.db,
      drms,
      vantage: { ...vantage.client, listSalesOrders: async () => [], listEngineers: async () => [{ Id: 1, Name: 'A', IsActive: true }], searchNotes: async () => [], listCustomerPeople: async () => [], listScheduledWorkUnits: async () => [], listInvoiceLines: async () => [], listItems: async () => [], listItemTypes: async () => [], findEquipmentBySerial: async () => [] } as unknown as VantageClient,
      linkConfig: { erpIdField: 'id', customerErpField: 'reference' },
      tz: 'Europe/London',
      queueLinkRun: async () => {
        linkRunsQueued++;
      },
      queueReplenish: async () => {
        replenishQueued++;
      },
      now: () => now,
    });
    return { handlers, vantage, queued: () => linkRunsQueued, replenishQueued: () => replenishQueued };
  }

  it('records runs and queues link-run after pulls', async () => {
    const { handlers, queued, replenishQueued } = setup(new Date('2026-09-17T02:00:00Z'));
    await handlers['drms-pull']({});
    await handlers['vantage-pull']({});
    await handlers['link-run']({});
    await handlers['drms-snapshot']({});
    await handlers['drms-alarms']({});
    await handlers['vantage-orders']({});
    expect(queued()).toBe(2);
    // Once each after drms-snapshot, drms-alarms and vantage-orders — the jobs whose data the
    // evaluation reads.
    expect(replenishQueued()).toBe(3);
    const runs = await t.db.select().from(syncRuns).orderBy(syncRuns.id);
    expect(runs.map((r) => [r.job, r.status])).toEqual([
      ['drms-pull', 'success'],
      ['vantage-pull', 'success'],
      ['link-run', 'success'],
      ['drms-snapshot', 'success'],
      ['drms-alarms', 'success'],
      ['vantage-orders', 'success'],
    ]);
  });

  it('runs the replenish-evaluate job', async () => {
    const { handlers } = setup(new Date('2026-09-17T02:00:00Z'));
    await handlers['replenish-evaluate']({});
    const runs = await t.db.select().from(syncRuns).orderBy(syncRuns.id);
    expect(runs.map((r) => [r.job, r.status])).toEqual([['replenish-evaluate', 'success']]);
  });

  it('runs the registration scan and submit jobs, sending nothing when nothing is approved', async () => {
    const { handlers } = setup(new Date('2026-09-22T02:30:00Z'));
    await handlers['drms-registration-scan']({});
    await handlers['drms-registration-submit']({});
    const runs = await t.db.select().from(syncRuns).orderBy(syncRuns.id);
    expect(runs.map((r) => [r.job, r.status])).toEqual([
      ['drms-registration-scan', 'success'],
      ['drms-registration-submit', 'success'],
    ]);
  });

  it('runs the planner feed jobs (engineers, schedule, postcode lookup) wrapped in sync runs', async () => {
    const { handlers } = setup(new Date('2026-11-23T03:15:00Z'));
    await handlers['vantage-engineers']({});
    await handlers['vantage-alert-notes']({});
    await handlers['vantage-schedule']({});
    // No customers in the test database, so no postcodes.io call is made.
    await handlers['postcode-lookup']({});
    const runs = await t.db.select().from(syncRuns).orderBy(syncRuns.id);
    expect(runs.map((r) => [r.job, r.status])).toEqual([
      ['vantage-engineers', 'success'],
      ['vantage-alert-notes', 'success'],
      ['vantage-schedule', 'success'],
      ['postcode-lookup', 'success'],
    ]);
  });

  it('runs the vantage-invoices job wrapped in a sync run', async () => {
    const { handlers } = setup(new Date('2026-12-01T10:00:00Z'));
    await handlers['vantage-invoices']({});
    const runs = await t.db.select().from(syncRuns).orderBy(syncRuns.id);
    expect(runs.map((r) => [r.job, r.status])).toEqual([['vantage-invoices', 'success']]);
  });

  it('forces a full vantage pull on Sundays (London time)', async () => {
    const { handlers, vantage } = setup(new Date('2026-09-20T01:00:00Z'));
    await t.db.insert(syncRuns).values({ job: 'vantage-pull', status: 'success', startedAt: new Date('2026-09-19T01:00:00Z') });
    await handlers['vantage-pull']({});
    expect(vantage.calls[0]?.opts).toEqual({ includeDeleted: false });
  });
});
