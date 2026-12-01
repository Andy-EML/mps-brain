import { AuthError, RateLimitError, errorMessage } from '@mps/core';
import { getAppState, setAppState, type Db } from '@mps/db';
import { addMonths, backfillFloor, monthRange, replaceInvoiceMonth } from '@mps/db/queries';
import type { VantageClient } from '@mps/vantage';
import type { JobResult } from '../sync-runs';
import { hourIn } from '../time';
import { buildItemTypeMap, mapInvoiceLine } from './vantage-invoices-map';

const STATE_KEY = 'vantage-invoices';
/** Current month plus this many before it are re-pulled once a day (late and edited invoices). */
const REFRESH_MONTHS_BEFORE = 2;
const DEFAULT_BUDGET_MS = 600_000;

export interface InvoicesState {
  /** Local date (`YYYY-MM-DD`) the refresh window was last pulled. */
  refreshedOn: string | null;
  /** Next month to backfill (`YYYY-MM`), stepping back one a month; null before the first run. */
  nextBackfillMonth: string | null;
  floorMonth: string;
  /** Backfill months completed so far. */
  doneMonths: number;
}

export interface VantageInvoicesDeps {
  db: Db;
  vantage: Pick<VantageClient, 'listInvoiceLines' | 'listItems' | 'listItemTypes'>;
  now?: () => Date;
  /** Time budget for the whole run, refresh plus backfill; default 10 minutes. */
  budgetMs?: number;
  /** Zone for the nightly window and "today"; default Europe/London. */
  timeZone?: string;
}

/** Months from `a` up to `b` inclusive; 0 when `b` is earlier than `a`. */
function monthsInclusive(a: string, b: string): number {
  const idx = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  return Math.max(0, idx(b) - idx(a) + 1);
}

/**
 * Read-only pull of Vantage invoice lines for machine profitability, in monthly batches. Each run
 * re-pulls the current month and the two before it once a day, then backfills older months newest
 * first until the floor (earliest active contract start) or the time budget. A month's lines are
 * replaced in one transaction, so a half-pulled month never shows. Skipped 02:00-03:59 local, when
 * the nightly Vantage jobs run.
 */
export async function runVantageInvoices(deps: VantageInvoicesDeps): Promise<JobResult> {
  const { db, vantage } = deps;
  const now = deps.now ?? (() => new Date());
  const timeZone = deps.timeZone ?? 'Europe/London';
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const startedAt = now();

  const hour = hourIn(timeZone, startedAt);
  if (hour === 2 || hour === 3) return { status: 'success', stats: { skipped: 'nightly window' } };

  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(startedAt);
  const thisMonth = today.slice(0, 7);

  const saved = await getAppState<InvoicesState>(db, STATE_KEY);
  const floorMonth = await backfillFloor(db, startedAt);
  const state: InvoicesState = {
    refreshedOn: saved?.refreshedOn ?? null,
    nextBackfillMonth: saved?.nextBackfillMonth ?? addMonths(thisMonth, -(REFRESH_MONTHS_BEFORE + 1)),
    floorMonth,
    doneMonths: saved?.doneMonths ?? 0,
  };
  const save = () => setAppState(db, STATE_KEY, state);

  const [items, types] = await Promise.all([vantage.listItems(), vantage.listItemTypes()]);
  const itemTypes = buildItemTypeMap(items, types);

  let monthsPulled = 0;
  let lines = 0;
  let skipped = 0;
  const remaining = () => monthsInclusive(state.floorMonth, state.nextBackfillMonth ?? state.floorMonth);
  const stats = () => ({ monthsPulled, lines, skipped, backfillRemaining: remaining() });

  async function pull(month: string): Promise<void> {
    const { from, to } = monthRange(month);
    const raw = await vantage.listInvoiceLines({ from, to });
    const syncedAt = now();
    const rows = [];
    for (const r of raw) {
      const row = mapInvoiceLine(r, itemTypes, syncedAt);
      if (row) rows.push(row);
      else skipped++;
    }
    await replaceInvoiceMonth(db, month, rows);
    monthsPulled++;
    lines += rows.length;
  }

  const stopped = (err: unknown): JobResult | null =>
    err instanceof RateLimitError || err instanceof AuthError
      ? { status: 'partial', stats: stats(), errorSample: `stopped: ${errorMessage(err)}` }
      : null;

  try {
    if (state.refreshedOn !== today) {
      for (let i = 0; i <= REFRESH_MONTHS_BEFORE; i++) await pull(addMonths(thisMonth, -i));
      state.refreshedOn = today;
      await save();
    }

    while (now().getTime() - startedAt.getTime() < budgetMs && state.nextBackfillMonth !== null && state.nextBackfillMonth >= state.floorMonth) {
      await pull(state.nextBackfillMonth);
      state.nextBackfillMonth = addMonths(state.nextBackfillMonth, -1);
      state.doneMonths++;
      await save();
    }
  } catch (err) {
    const result = stopped(err);
    if (!result) throw err;
    // Keep the new floor even when the pull stopped before anything else was saved.
    await save();
    return result;
  }

  return { status: 'success', stats: stats() };
}
