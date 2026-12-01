'use server';

import { getCustomerProfit, type CustomerProfit } from '@mps/db/queries';
import { requireUser } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { parseMapIds } from '@/lib/planner-map';

export type CustomerProfitResult = { ok: true; data: CustomerProfit } | { ok: false; error: string };

/**
 * One customer's profitability for the customer page's Profitability section, by Vantage customer id
 * and period (12 or 24 months; Contract to date is per machine, so not offered here). A head office
 * covers its sites. Read only. `requireUser()` first (a server action is a public POST).
 */
export async function loadCustomerProfitAction(vantageCustomerId: number, period: '12m' | '24m'): Promise<CustomerProfitResult> {
  await requireUser();
  let id: number;
  try {
    [id] = parseMapIds([vantageCustomerId]) as [number];
  } catch {
    return { ok: false, error: 'Unknown customer' };
  }
  if (period !== '12m' && period !== '24m') return { ok: false, error: 'Unknown period' };
  try {
    return { ok: true, data: await getCustomerProfit(getDb(), id, period, new Date()) };
  } catch (err) {
    console.error('[profit] customer load failed', err);
    return { ok: false, error: "Couldn't load profitability — try again" };
  }
}
