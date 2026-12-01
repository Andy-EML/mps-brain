import type { AttributedLine, ProfitPeriod } from '@mps/core';
import type { CustomerProfit, CustomerProfitRow } from '@mps/db/queries';
import { pluralise } from '../lib/format';

/**
 * Formatters and pure view helpers for the device page's Profitability card and the customer page's
 * Profitability section. Money is pounds
 * (as `@mps/core` totals it); a per-click rate is pounds per click, shown in pence.
 */

const MINUS = '−';
const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const twoDp = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const oneDp = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const PROFIT_PERIODS: readonly ProfitPeriod[] = ['12m', '24m', 'ctd'];

export function isProfitPeriod(value: unknown): value is ProfitPeriod {
  return typeof value === 'string' && (PROFIT_PERIODS as readonly string[]).includes(value);
}

/** `£4,362` from £100 up, `£12.50` below, `−£7,077` for a loss, `£0` for nothing. */
export function money(n: number): string {
  const abs = Math.round(Math.abs(n) * 100) / 100;
  if (abs === 0) return '£0';
  const body = abs >= 100 ? whole.format(abs) : twoDp.format(abs);
  return `${n < 0 ? MINUS : ''}£${body}`;
}

/** `money` with a `+` on a positive amount: a line's effect on profit. */
export function signedMoney(n: number): string {
  const text = money(n);
  return n > 0 && text !== '£0' ? `+${text}` : text;
}

/** Pounds per click as pence, `1.6p`. `—` for no figure. */
export function pence(n: number | null): string {
  return n === null ? '—' : `${oneDp.format(n * 100)}p`;
}

/** `51%`, `−13%`. `—` when there was no income to take a margin of. */
export function marginText(pct: number | null): string {
  if (pct === null) return '—';
  const r = Math.round(pct) + 0;
  return `${r < 0 ? MINUS : ''}${Math.abs(r)}%`;
}

/** `meters £3,710 · sales £652`: the non-zero buckets, in the record's order. */
export function bucketList(buckets: Record<string, number>): string {
  return Object.entries(buckets)
    .filter(([, v]) => money(v) !== '£0')
    .map(([k, v]) => `${k} ${money(v)}`)
    .join(' · ');
}

const PERIOD_LABEL: Record<ProfitPeriod, string> = {
  '12m': '12 months',
  '24m': '24 months',
  ctd: 'Contract to date',
};

export function periodLabel(period: ProfitPeriod): string {
  return PERIOD_LABEL[period];
}

/** `1.6p income / 0.8p cost per click`; null with no clicks to divide by. */
export function perClickText(incomePerClick: number | null, costPerClick: number | null): string | null {
  if (incomePerClick === null && costPerClick === null) return null;
  return `${pence(incomePerClick)} income / ${pence(costPerClick)} cost per click`;
}

/** `13 (12 field) · 0.5 calls per 10k clicks`; the rate left off with no clicks. */
export function callsText(visits: number, fieldVisits: number, callsPer10k: number | null): string {
  const head = `${whole.format(visits)} (${whole.format(fieldVisits)} field)`;
  return callsPer10k === null ? head : `${head} · ${oneDp.format(callsPer10k)} calls per 10k clicks`;
}

/** `New install · 7 months`; null for a machine installed before the window. */
export function newInstallText(months: number | null): string | null {
  return months === null ? null : `New install · ${months} ${pluralise(months, 'month')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-03` → `Mar 2026`. */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

export interface ProfitCoverage {
  floorMonth: string | null;
  backfillDone: boolean;
  fromLimited: boolean;
}

/**
 * The muted line under the figures when the invoice pull does not reach back to the window start.
 * While the backfill runs, the oldest month held is not known here, so the line just says so.
 */
export function coverageNote(c: ProfitCoverage): string | null {
  if (!c.fromLimited) return null;
  if (c.backfillDone && c.floorMonth) return `Invoices held from ${monthLabel(c.floorMonth)}; older months are not loaded.`;
  return 'Older invoice months are still loading, so this period may be incomplete.';
}

export interface MonthBar {
  month: string;
  /** Bar heights as a percentage of the biggest income or cost month; a negative month draws empty. */
  incomePct: number;
  costPct: number;
  /** The bar pair's text alternative. */
  label: string;
}

export function monthBars(monthly: { month: string; income: number; cost: number }[]): MonthBar[] {
  const max = monthly.reduce((m, r) => Math.max(m, r.income, r.cost), 0);
  const pct = (v: number): number => (max > 0 && v > 0 ? (v / max) * 100 : 0);
  return monthly.map((r) => ({
    month: r.month,
    incomePct: pct(r.income),
    costPct: pct(r.cost),
    label: `${monthLabel(r.month)}: income ${money(r.income)}, cost ${money(r.cost)}`,
  }));
}

export interface LineRow {
  key: string;
  /** The invoice date as stored (`yyyy-mm-dd`), for the date helper. */
  date: string;
  document: string;
  isDraft: boolean;
  type: string;
  /** `sales / toner` when a line carries both; null for a clicks-only entry. */
  bucket: string | null;
  /** Income as `+£x`, cost as `−£x` (a credit flips the sign): each line's effect on profit. */
  amounts: string[];
  note: string | null;
}

/** The lines table, newest first. */
export function lineRows(lines: AttributedLine[]): LineRow[] {
  return lines
    .map((a, i) => ({ a, i }))
    .sort((x, y) => y.a.line.invoiceDate.localeCompare(x.a.line.invoiceDate) || y.a.line.lineId - x.a.line.lineId || x.i - y.i)
    .map(({ a, i }) => {
      const buckets: string[] = [];
      const amounts: string[] = [];
      if (a.income !== 0) {
        if (a.incomeBucket) buckets.push(a.incomeBucket);
        amounts.push(signedMoney(a.income));
      }
      if (a.cost !== 0) {
        if (a.costBucket) buckets.push(a.costBucket);
        amounts.push(signedMoney(-a.cost));
      }
      return {
        key: `${a.line.lineId}:${i}`,
        date: a.line.invoiceDate,
        document: a.line.invoiceReference,
        isDraft: a.line.isDraft,
        type: a.line.lineType,
        bucket: buckets.length > 0 ? buckets.join(' / ') : null,
        amounts,
        note: a.note,
      };
    });
}

export interface CustomerRow {
  vantageEquipmentId: number;
  /** The model, else the serial, else `Equipment <id>`. */
  name: string;
  serial: string | null;
  site: string | null;
  income: string;
  cost: string;
  profit: string;
  /** Profit below zero: shown in red. */
  loss: boolean;
  margin: string;
  newInstall: string | null;
}

/**
 * The customer section's machine table: losers first, then by equipment id. Machines with no invoice
 * amounts in the period are left out (the section counts them instead).
 */
export function customerRows(data: CustomerProfit): CustomerRow[] {
  return data.machines
    .filter((m) => m.totals.incomeTotal !== 0 || m.totals.costTotal !== 0)
    .sort((a, b) => a.totals.profit - b.totals.profit || a.vantageEquipmentId - b.vantageEquipmentId)
    .map((m) => ({
      vantageEquipmentId: m.vantageEquipmentId,
      name: m.model ?? m.serial ?? `Equipment ${m.vantageEquipmentId}`,
      serial: m.serial,
      site: m.siteName,
      income: money(m.totals.incomeTotal),
      cost: money(m.totals.costTotal),
      profit: money(m.totals.profit),
      loss: m.totals.profit < 0,
      margin: marginText(m.totals.marginPct),
      newInstall: newInstallText(m.newInstallMonths),
    }));
}

/** A head office view: the machines sit at more than one site, so the table names each one's site. */
export function spansSites(machines: Pick<CustomerProfitRow, 'siteName'>[]): boolean {
  return new Set(machines.map((m) => m.siteName)).size > 1;
}
