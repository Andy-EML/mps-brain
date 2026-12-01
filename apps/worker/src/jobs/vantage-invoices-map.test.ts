import { describe, expect, it } from 'vitest';
import { buildItemTypeMap, mapInvoiceLine } from './vantage-invoices-map';

const syncedAt = new Date('2026-12-01T00:00:00Z');

const line = (over: Record<string, unknown> = {}) => ({
  Id: 9001,
  Type: 'MeterSingleCharge',
  ParentId: 55,
  Invoice: { Id: 300, Reference: '115684', InvoiceDate: '2025-01-31T00:00:00', CustomerBillToId: 452, IsCredit: false },
  OwnerEquipment: { Id: 757 },
  MeterTypeName: 'Black',
  Quantity: 1200,
  BaseNetValue: 12.5,
  BaseNetCost: 3.1,
  PreviousReading: 100,
  CurrentReading: 1300,
  ItemPartNumber: 'TN-328K',
  Details: 'Black clicks',
  WorkId: 7,
  SalesOrderId: 8,
  ...over,
});

describe('mapInvoiceLine', () => {
  it('maps a meter line', () => {
    const row = mapInvoiceLine(line(), new Map(), syncedAt)!;
    expect(row).toMatchObject({
      lineId: 9001,
      invoiceId: 300,
      invoiceReference: '115684',
      invoiceDate: '2025-01-31',
      isDraft: false,
      isCredit: false,
      lineType: 'MeterSingleCharge',
      parentId: 55,
      vantageEquipmentId: 757,
      billToCustomerId: 452,
      meterTypeName: 'Black',
      quantity: 1200,
      netValue: 12.5,
      netCost: 3.1,
      previousReading: 100,
      currentReading: 1300,
      workId: 7,
      salesOrderId: 8,
      syncedAt,
    });
  });

  it('flags drafts by underscore reference', () => {
    const row = mapInvoiceLine(line({ Invoice: { Id: 1, Reference: '_100047278', InvoiceDate: '2025-02-01' } }), new Map(), syncedAt)!;
    expect(row.isDraft).toBe(true);
  });

  it('takes item type from part number', () => {
    const row = mapInvoiceLine(line({ ItemPartNumber: 'tn-328k' }), new Map([['TN-328K', 'Toner']]), syncedAt)!;
    expect(row.itemTypeName).toBe('Toner');
  });

  it('keeps a line without equipment', () => {
    const row = mapInvoiceLine(line({ OwnerEquipment: null }), new Map(), syncedAt)!;
    expect(row.vantageEquipmentId).toBeNull();
  });

  it('returns null for a missing or malformed invoice date', () => {
    for (const InvoiceDate of [undefined, '', 'garbage']) {
      expect(mapInvoiceLine(line({ Invoice: { Id: 1, Reference: '1', InvoiceDate } }), new Map(), syncedAt)).toBeNull();
    }
  });

  it('returns null without Invoice', () => {
    expect(mapInvoiceLine(line({ Invoice: null }), new Map(), syncedAt)).toBeNull();
  });
});

describe('buildItemTypeMap', () => {
  it('maps trimmed upper-case part numbers to type names', () => {
    const map = buildItemTypeMap(
      [{ Id: 1, PartNumber: ' tn-328k ', TypeId: 5 }, { Id: 2, PartNumber: 'X', TypeId: 99 }],
      [{ Id: 5, Name: 'Toner' }],
    );
    expect(map.get('TN-328K')).toBe('Toner');
    expect(map.has('X')).toBe(false);
  });
});
