'use server';

import type { ProfitPeriod } from '@mps/core';
import { getMachineProfit, type MachineProfit } from '@mps/db/queries';
import { isProfitPeriod } from '@/components/profitability';
import { requireUser } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { parseMapIds } from '@/lib/planner-map';

export type MachineProfitResult = { ok: true; data: MachineProfit } | { ok: false; error: string };

/**
 * One machine's profitability for the device page's Profitability card, by Vantage equipment id and
 * period. Read only. `requireUser()` first (a server action is a public POST). Contract to date on a
 * machine with no active contract comes back as 12 months (`data.period` says which).
 */
export async function loadMachineProfitAction(vantageEquipmentId: number, period: ProfitPeriod): Promise<MachineProfitResult> {
  await requireUser();
  let id: number;
  try {
    [id] = parseMapIds([vantageEquipmentId]) as [number];
  } catch {
    return { ok: false, error: 'Unknown machine' };
  }
  if (!isProfitPeriod(period)) return { ok: false, error: 'Unknown period' };
  try {
    return { ok: true, data: await getMachineProfit(getDb(), id, period, new Date()) };
  } catch (err) {
    console.error('[profit] load failed', err);
    return { ok: false, error: "Couldn't load profitability — try again" };
  }
}
