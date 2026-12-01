import { getBool, getField, getNumber, getString } from '@mps/core';
import type { vantageInvoiceLines } from '@mps/db';
import type { VantageRecord } from '@mps/vantage';

const normPart = (s: string): string => s.trim().toUpperCase();

/** Item PartNumber (trimmed, upper-cased) → ItemType name. Items with an unknown type are left out. */
export function buildItemTypeMap(items: VantageRecord[], types: VantageRecord[]): Map<string, string> {
  const typeNames = new Map<number, string>();
  for (const t of types) {
    const id = getNumber(t, 'Id');
    const name = getString(t, 'Name');
    if (id !== null && name) typeNames.set(id, name);
  }
  const out = new Map<string, string>();
  for (const item of items) {
    const part = getString(item, 'PartNumber');
    const typeId = getNumber(item, 'TypeId');
    if (!part || typeId === null) continue;
    const name = typeNames.get(typeId);
    if (name) out.set(normPart(part), name);
  }
  return out;
}

/** Null when the line has no id or no invoice. Draft invoices carry an underscore-prefixed reference. */
export function mapInvoiceLine(
  raw: VantageRecord,
  itemTypes: Map<string, string>,
  syncedAt: Date,
): typeof vantageInvoiceLines.$inferInsert | null {
  const invoice = getField(raw, 'Invoice');
  const lineId = getNumber(raw, 'Id');
  const invoiceId = getNumber(invoice, 'Id');
  if (lineId === null || invoiceId === null) return null;
  const invoiceDate = (getString(invoice, 'InvoiceDate') ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) return null;
  const reference = getString(invoice, 'Reference') ?? '';
  const part = getString(raw, 'ItemPartNumber');
  return {
    lineId,
    invoiceId,
    invoiceReference: reference,
    invoiceDate,
    isDraft: reference.startsWith('_'),
    isCredit: getBool(invoice, 'IsCredit') ?? false,
    lineType: getString(raw, 'Type') ?? '',
    parentId: getNumber(raw, 'ParentId'),
    vantageEquipmentId: getNumber(getField(raw, 'OwnerEquipment'), 'Id'),
    billToCustomerId: getNumber(invoice, 'CustomerBillToId'),
    itemPartNumber: part,
    itemTypeName: part ? (itemTypes.get(normPart(part)) ?? null) : null,
    meterTypeName: getString(raw, 'MeterTypeName'),
    quantity: getNumber(raw, 'Quantity'),
    netValue: getNumber(raw, 'BaseNetValue') ?? 0,
    netCost: getNumber(raw, 'BaseNetCost') ?? 0,
    previousReading: getNumber(raw, 'PreviousReading'),
    currentReading: getNumber(raw, 'CurrentReading'),
    details: getString(raw, 'Details'),
    workId: getNumber(raw, 'WorkId'),
    salesOrderId: getNumber(raw, 'SalesOrderId'),
    syncedAt,
  };
}
