import { describe, expect, it } from 'vitest';
import {
  colourLabel,
  compactProposalText,
  decisionBackPath,
  orderContext,
  orderHref,
  orderStatusLabel,
  orderProgress,
  orderStatusTone,
  proposalStatusLink,
  replenishmentErrorMessage,
  settingOrigin,
  sourceLabel,
  supersededText,
  triggerLabel,
} from './replenishment';

describe('colourLabel', () => {
  it('names each consumable', () => {
    expect(colourLabel('black')).toBe('Black');
    expect(colourLabel('cyan')).toBe('Cyan');
    expect(colourLabel('magenta')).toBe('Magenta');
    expect(colourLabel('yellow')).toBe('Yellow');
    expect(colourLabel('waste')).toBe('Waste toner box');
  });
});

describe('triggerLabel', () => {
  it('shows the level against the threshold for a threshold proposal', () => {
    expect(triggerLabel({ trigger: 'threshold', level: 4, threshold: 10 })).toBe('4% · below 10%');
  });

  it('quotes the DRMS alarm for an alarm proposal', () => {
    expect(triggerLabel({ trigger: 'alarm', alarmDescription: 'Toner Near Empty(C)' })).toBe(
      'DRMS alarm: Toner Near Empty(C)',
    );
  });

  it('still reads when a value is missing', () => {
    expect(triggerLabel({ trigger: 'alarm', alarmDescription: null })).toBe('DRMS alarm');
    expect(triggerLabel({ trigger: 'threshold', level: null, threshold: 10 })).toBe('— · below 10%');
    expect(triggerLabel({ trigger: 'threshold', level: 4, threshold: null })).toBe('4%');
  });

  it('says when and where the spare was used for a site stock top-up, on the London date', () => {
    // 23:30 UTC on 19 Oct is 00:30 on 20 Oct in London (BST).
    const createdAt = new Date('2026-10-19T23:30:00Z');
    expect(triggerLabel({ trigger: 'site_stock', colour: 'black', createdAt }, 'Reception C450i')).toBe(
      'Refill shelf: black spare used 20 Oct 2026 (Reception C450i)',
    );
    expect(triggerLabel({ trigger: 'site_stock', colour: 'waste', createdAt }, 'Reception C450i')).toBe(
      'Refill shelf: waste toner box spare used 20 Oct 2026 (Reception C450i)',
    );
  });

  it('replenishment text for spare_used level: when black was changed and the levels either side', () => {
    expect(
      triggerLabel({
        trigger: 'spare_used',
        colour: 'black',
        createdAt: new Date('2026-11-13T02:00:00Z'),
        change: { source: 'level', changedAt: new Date('2026-11-12T09:00:00Z'), lowLevel: 3, highLevel: 92 },
      }),
    ).toBe('Spare used: black changed 12 Nov (3% → 92%)');
  });

  it('spare_used from alarm: quotes the Toner Empty alarm and its date', () => {
    expect(
      triggerLabel({
        trigger: 'spare_used',
        colour: 'black',
        alarmDescription: 'Toner Empty(K)',
        createdAt: new Date('2026-11-13T02:00:00Z'),
        change: { source: 'empty_alarm', changedAt: new Date('2026-11-12T09:00:00Z'), lowLevel: null, highLevel: null },
      }),
    ).toBe('Spare used: Toner Empty(K) 12 Nov');
  });

  it('spare_used still reads with no change row: the proposal date, and the London day', () => {
    // 23:30 UTC on 11 Nov is still 11 Nov in London (GMT in November).
    expect(triggerLabel({ trigger: 'spare_used', colour: 'black', createdAt: new Date('2026-11-11T23:30:00Z') })).toBe(
      'Spare used: black changed 11 Nov',
    );
    expect(
      triggerLabel({ trigger: 'spare_used', alarmDescription: 'Toner Empty(K)', createdAt: new Date('2026-11-12T09:00:00Z') }),
    ).toBe('Spare used: Toner Empty(K) 12 Nov');
  });

  it('drops the device for a top-up when no name is given', () => {
    expect(triggerLabel({ trigger: 'site_stock', colour: 'cyan', createdAt: new Date('2026-10-01T09:00:00Z') })).toBe(
      'Refill shelf: cyan spare used 1 Oct 2026',
    );
  });
});

describe('sourceLabel', () => {
  it('says where the threshold came from', () => {
    expect(sourceLabel('device')).toBe('device setting');
    expect(sourceLabel('customer')).toBe('customer setting');
    expect(sourceLabel('default')).toBe('default setting');
  });
});

describe('orderStatusTone', () => {
  it('shows a queued order as warn and a submitted one as ok', () => {
    expect(orderStatusTone('queued')).toBe('warn');
    expect(orderStatusTone('submitted')).toBe('ok');
  });

  it('mutes a cancelled order: nobody has to act on it', () => {
    expect(orderStatusTone('cancelled')).toBe('muted');
  });
});

describe('orderStatusLabel', () => {
  it('names a cancelled order', () => {
    expect(orderStatusLabel('cancelled')).toBe('Cancelled');
  });
});

describe('orderHref', () => {
  it('sends an order to the tab that lists it', () => {
    expect(orderHref('queued')).toBe('/orders?tab=in-progress');
    expect(orderHref('submitted')).toBe('/orders?tab=ordered');
  });

  it('has nowhere to send a cancelled order: no tab lists one', () => {
    expect(orderHref('cancelled')).toBeNull();
  });
});

describe('settingOrigin', () => {
  // 30 Jun 2026 23:30 UTC is already 1 July in London (BST).
  const at = new Date('2026-06-30T23:30:00Z');
  const rows = { deviceRow: { updatedAt: at, updatedBy: 'admin' }, customerRow: { updatedAt: at, updatedBy: 'jo' } };

  it('says who set a device override and when, in London time', () => {
    expect(settingOrigin('device', rows)).toBe('set on this device by admin, 1 Jul 2026');
  });

  it('names the customer setting and who set it', () => {
    expect(settingOrigin('customer', rows)).toBe('customer setting · by jo, 1 Jul 2026');
  });

  it('says default for the global value', () => {
    expect(settingOrigin('default', rows)).toBe('default');
  });

  it('still reads when the user or the row is gone', () => {
    const orphan = { deviceRow: { updatedAt: at, updatedBy: null }, customerRow: null };
    expect(settingOrigin('device', orphan)).toBe('set on this device, 1 Jul 2026');
    expect(settingOrigin('customer', orphan)).toBe('customer setting');
    expect(settingOrigin('device', { deviceRow: null, customerRow: null })).toBe('set on this device');
  });
});

describe('decisionBackPath', () => {
  it('sends an error back to the page the decision was made on', () => {
    expect(decisionBackPath(null, 'd1')).toBe('/orders');
    expect(decisionBackPath('in-progress', 'd1')).toBe('/orders?tab=in-progress');
    expect(decisionBackPath('on-site', 'd1')).toBe('/orders?tab=on-site');
    expect(decisionBackPath('device', 'abc/1')).toBe('/devices/abc%2F1');
  });

  it('falls back to the queue for a device page without a device', () => {
    expect(decisionBackPath('device', '')).toBe('/orders');
    expect(decisionBackPath('device', null)).toBe('/orders');
  });

  it('keeps the device page’s own from/back, so its Back link still returns to the list', () => {
    expect(decisionBackPath('device', 'd1', { from: 'devices', back: '/devices?page=3&rows=20' })).toBe(
      '/devices/d1?from=devices&back=%2Fdevices%3Fpage%3D3%26rows%3D20',
    );
    // A crafted back is dropped rather than carried.
    expect(decisionBackPath('device', 'd1', { from: 'devices', back: '//evil.com' })).toBe('/devices/d1?from=devices');
    expect(decisionBackPath('device', 'd1', { from: 'nope', back: '/devices?page=3' })).toBe('/devices/d1');
  });
});

describe('replenishmentErrorMessage', () => {
  it('turns a known code into a sentence and anything else into a generic one', () => {
    expect(replenishmentErrorMessage('empty')).toMatch(/Nothing was selected/);
    expect(replenishmentErrorMessage('what')).toBe('That did not work. Refresh the page and try again.');
  });
});

describe('supersededText', () => {
  it('says why the proposal was superseded, including an order raised in Vantage', () => {
    expect(supersededText('ordered in Vantage (SO123)')).toBe('Superseded: ordered in Vantage (SO123)');
    expect(supersededText('level recovered')).toBe('Superseded: level recovered');
    expect(supersededText(null)).toBe('Superseded');
  });
});

describe('proposalStatusLink', () => {
  it("says where a device card's proposal stands and which queue tab holds it", () => {
    expect(proposalStatusLink({ status: 'pending', note: null })).toEqual({ text: 'Awaiting review', href: '/orders' });
    expect(proposalStatusLink({ status: 'approved', note: null })).toEqual({ text: 'Approved', href: '/orders?tab=in-progress' });
    expect(proposalStatusLink({ status: 'rejected', note: 'dup' })).toEqual({ text: 'Rejected', href: '/orders?tab=rejected' });
    expect(proposalStatusLink({ status: 'superseded', note: 'ordered in Vantage (SO9)' })).toEqual({
      text: 'Superseded: ordered in Vantage (SO9)',
      href: '/orders?tab=rejected',
    });
    expect(proposalStatusLink({ status: 'ordered', note: null })).toEqual({ text: 'Ordered', href: '/orders?tab=ordered' });
  });

  it('sends a held pending proposal to the Probably on site tab', () => {
    expect(proposalStatusLink({ status: 'pending', note: null, holdReason: 'not_fitted' })).toEqual({
      text: 'Probably on site',
      href: '/orders?tab=on-site',
    });
    expect(proposalStatusLink({ status: 'pending', note: null, holdReason: null })).toEqual({ text: 'Awaiting review', href: '/orders' });
  });
});

describe('compactProposalText', () => {
  it('puts the level now beside the colour and the threshold and its source beneath', () => {
    expect(
      compactProposalText({ trigger: 'threshold', level: 2, threshold: 15, thresholdSource: 'default', currentLevel: 1 }),
    ).toEqual({ level: '1%', tag: 'below threshold', detail: 'Threshold 15% · default setting · proposed at 2%' });
  });

  it('shows the level now for a spare_used proposal, tagged, with the change beneath', () => {
    expect(
      compactProposalText({
        trigger: 'spare_used',
        colour: 'black',
        level: 92,
        currentLevel: 90,
        change: { source: 'level', changedAt: new Date('2026-11-12T09:00:00Z'), lowLevel: 3, highLevel: 92 },
      }),
    ).toEqual({ level: '90%', tag: 'spare used', detail: 'Spare used: black changed 12 Nov (3% → 92%)' });
  });

  it('leaves out the proposal-time level when it has not moved', () => {
    expect(
      compactProposalText({ trigger: 'threshold', level: 4, threshold: 10, thresholdSource: 'customer', currentLevel: 4 }),
    ).toEqual({ level: '4%', tag: 'below threshold', detail: 'Threshold 10% · customer setting' });
  });

  it('falls back to the proposal-time level, then a dash', () => {
    expect(compactProposalText({ trigger: 'threshold', level: 3, threshold: 10, currentLevel: null }).level).toBe('3%');
    expect(compactProposalText({ trigger: 'threshold', level: null, threshold: 10 }).level).toBe('—');
  });

  it('tags an alarm and quotes it on the second line', () => {
    expect(compactProposalText({ trigger: 'alarm', alarmDescription: 'Toner Near Empty(C)', currentLevel: 6 })).toEqual({
      level: '6%',
      tag: 'DRMS alarm',
      detail: 'Toner Near Empty(C)',
    });
  });

  it('gives a top-up no level, only its reason', () => {
    const createdAt = new Date('2026-10-19T09:00:00Z');
    expect(compactProposalText({ trigger: 'site_stock', colour: 'black', createdAt, currentLevel: 50 })).toEqual({
      level: null,
      tag: null,
      detail: 'Refill shelf: black spare used 19 Oct 2026',
    });
  });
});

describe('orderProgress', () => {
  const p = (colour: 'black' | 'cyan' | 'magenta', status: string, salesOrderReference: string | null = null) => ({ colour, status, salesOrderReference }) as never;

  it('says which colours are already in Vantage, under which sales order, and which are waiting', () => {
    expect(orderProgress([p('cyan', 'approved'), p('black', 'ordered', 'SO2609-07'), p('magenta', 'approved')])).toEqual({
      inVantage: 'Black SO2609-07',
      waiting: 'Cyan, Magenta',
    });
  });

  it('is null unless the order is partly matched: nothing matched yet, or nothing left waiting', () => {
    expect(orderProgress([p('black', 'approved'), p('cyan', 'approved')])).toBeNull();
    expect(orderProgress([p('black', 'ordered', 'SO1'), p('cyan', 'ordered', 'SO1')])).toBeNull();
  });

  it('ignores a colour rejected or failed earlier, and copes with a matched colour that has no reference', () => {
    expect(orderProgress([p('black', 'ordered'), p('cyan', 'approved'), p('magenta', 'rejected')])).toEqual({ inVantage: 'Black', waiting: 'Cyan' });
  });
});

describe('orderContext', () => {
  const at = new Date('2026-11-10T00:00:00Z');
  it('labels a service call as the call, dated the visit, by the engineer', () => {
    expect(orderContext({ openOrder: null, lastOrder: { reference: 'Call 2611-0046', orderDate: at, source: 'service_call', open: false } })).toEqual({
      text: 'Last: Call 2611-0046 · 10 Nov 2026 (engineer)',
      open: false,
    });
  });
  it('keeps a sales order as it was, and an open order first', () => {
    expect(orderContext({ openOrder: null, lastOrder: { reference: 'SO2606-0253', orderDate: at, source: 'vantage', open: false } })?.text).toBe('Last: SO2606-0253 · 10 Nov 2026');
    expect(orderContext({ openOrder: { reference: 'SO9', orderDate: at, source: 'vantage' }, lastOrder: null })).toEqual({ text: 'Open order SO9 · 10 Nov 2026', open: true });
    expect(orderContext({ openOrder: null, lastOrder: null })).toBeNull();
  });
});
