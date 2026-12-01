// Machine profitability rules. Pure: invoice lines + visits in, bucketed totals out.
// Money rules follow Vantage Analysis Centre (proven on STCA01): income = BaseNetValue excluding
// draft invoices (reference starts "_"), cost = BaseNetCost on everything, credits negate.

export type ProfitPeriod = '12m' | '24m' | 'ctd';

export interface ProfitLine {
  lineId: number;
  invoiceReference: string;
  invoiceDate: string;
  isDraft: boolean;
  isCredit: boolean;
  lineType: string;
  parentId: number | null;
  vantageEquipmentId: number | null;
  itemTypeName: string | null;
  meterTypeName: string | null;
  quantity: number | null;
  netValue: number;
  netCost: number;
  previousReading: number | null;
  currentReading: number | null;
  details: string | null;
}

export type IncomeBucket = 'meters' | 'contract' | 'sales' | 'tickets' | 'other';
export type CostBucket = 'toner' | 'consumables' | 'parts' | 'labour' | 'mileage' | 'other';

export interface AttributedLine {
  line: ProfitLine;
  equipmentId: number | null;
  income: number;
  cost: number;
  incomeBucket: IncomeBucket | null;
  costBucket: CostBucket | null;
  note: string | null;
}

export interface ProfitTotals {
  income: Record<IncomeBucket, number>;
  cost: Record<CostBucket, number>;
  incomeTotal: number;
  costTotal: number;
  profit: number;
  marginPct: number | null;
  monoClicks: number;
  colourClicks: number;
  incomePerClick: number | null;
  costPerClick: number | null;
  visits: number;
  fieldVisits: number;
  callsPer10k: number | null;
}

const CONSOLIDATED_CHARGE = 'MeterConsolidatedCharge';
const CONSOLIDATED_ENTRY = 'MeterConsolidatedEntry';
const SINGLE_CHARGE = 'MeterSingleCharge';

const INCOME_BUCKETS: IncomeBucket[] = ['meters', 'contract', 'sales', 'tickets', 'other'];
const COST_BUCKETS: CostBucket[] = ['toner', 'consumables', 'parts', 'labour', 'mileage', 'other'];

const round2 = (n: number): number => Math.round(n * 100) / 100 + 0;
const round4 = (n: number): number => Math.round(n * 10000) / 10000 + 0;

export function incomeBucketFor(lineType: string): IncomeBucket {
  if (lineType.startsWith('Meter')) return 'meters';
  if (lineType.startsWith('Periodic')) return 'contract';
  if (lineType === 'SalesOrder' || lineType === 'Delivery') return 'sales';
  if (lineType === 'WorkUnit' || lineType === 'WorkItem') return 'tickets';
  return 'other';
}

export function costBucketFor(line: ProfitLine): CostBucket {
  if (line.lineType === 'WorkUnit') {
    const d = (line.details ?? '').toLowerCase();
    if (d.includes('mileage')) return 'mileage';
    if (d.includes('labour') || d.includes('travel')) return 'labour';
    return 'other';
  }
  if (line.lineType === 'Delivery') return 'other';
  const t = (line.itemTypeName ?? '').toLowerCase();
  if (t.includes('toner')) return 'toner';
  if (t.includes('consumable')) return 'consumables';
  if (t.includes('spare part')) return 'parts';
  return 'other';
}

const startOfUtcDay = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Start of the window (UTC midnight). null = the period is unavailable (ctd with no contract). */
export function windowStart(period: ProfitPeriod, today: Date, contractStart: Date | null): Date | null {
  if (period === 'ctd') return contractStart ? startOfUtcDay(contractStart) : null;
  const months = period === '12m' ? 12 : 24;
  const total = today.getUTCFullYear() * 12 + today.getUTCMonth() - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(today.getUTCDate(), daysInMonth)));
}

const delta = (l: ProfitLine): number => (l.currentReading ?? 0) - (l.previousReading ?? 0);

function plain(l: ProfitLine, sign: number, equipmentId: number | null, note: string | null): AttributedLine {
  return {
    line: l,
    equipmentId,
    income: l.isDraft ? 0 : sign * l.netValue,
    cost: sign * l.netCost,
    incomeBucket: incomeBucketFor(l.lineType),
    costBucket: costBucketFor(l),
    note,
  };
}

/**
 * Attributes every line to a machine (or none), applying the draft/credit rules.
 * Consolidated charges are split over their entry children by clicks, in whole pence, remainder on
 * the last child. Entries carry no money of their own but stay in the output so their clicks count.
 */
export function attributeLines(lines: ProfitLine[]): AttributedLine[] {
  const children = new Map<number, ProfitLine[]>();
  for (const l of lines) {
    if (l.lineType === CONSOLIDATED_ENTRY && l.parentId !== null) {
      const arr = children.get(l.parentId);
      if (arr) arr.push(l);
      else children.set(l.parentId, [l]);
    }
  }

  const out: AttributedLine[] = [];
  for (const l of lines) {
    const sign = l.isCredit ? -1 : 1;
    if (l.lineType === CONSOLIDATED_ENTRY) {
      out.push({
        line: l,
        equipmentId: l.vantageEquipmentId,
        income: 0,
        cost: 0,
        incomeBucket: null,
        costBucket: null,
        note: 'consolidated entry (clicks only)',
      });
      continue;
    }
    if (l.lineType !== CONSOLIDATED_CHARGE) {
      out.push(plain(l, 1 * sign, l.vantageEquipmentId, null));
      continue;
    }

    const kids = children.get(l.lineId) ?? [];
    const totalClicks = kids.reduce((s, k) => s + delta(k), 0);
    if (kids.length === 0 || totalClicks <= 0) {
      out.push(plain(l, sign, null, 'unallocated'));
      continue;
    }
    const incomePence = l.isDraft ? 0 : Math.round(l.netValue * 100);
    const costPence = Math.round(l.netCost * 100);
    let incomeLeft = incomePence;
    let costLeft = costPence;
    kids.forEach((k, i) => {
      const last = i === kids.length - 1;
      const ratio = delta(k) / totalClicks;
      const inc = last ? incomeLeft : Math.round(incomePence * ratio);
      const cst = last ? costLeft : Math.round(costPence * ratio);
      incomeLeft -= inc;
      costLeft -= cst;
      out.push({
        line: l,
        equipmentId: k.vantageEquipmentId,
        income: (sign * inc) / 100 + 0,
        cost: (sign * cst) / 100 + 0,
        incomeBucket: incomeBucketFor(l.lineType),
        costBucket: costBucketFor(l),
        note: 'share of consolidated charge',
      });
    });
  }
  return out;
}

function clicksOf(a: AttributedLine): { mono: number; colour: number } {
  const l = a.line;
  if (l.isDraft) return { mono: 0, colour: 0 };
  let qty: number;
  if (l.lineType === SINGLE_CHARGE) qty = l.quantity ?? 0;
  else if (l.lineType === CONSOLIDATED_ENTRY) qty = delta(l);
  else return { mono: 0, colour: 0 };
  qty *= l.isCredit ? -1 : 1;
  const t = (l.meterTypeName ?? '').toLowerCase();
  if (t === 'black' || t === 'scan') return { mono: qty, colour: 0 };
  if (t === 'colour') return { mono: 0, colour: qty };
  return { mono: 0, colour: 0 };
}

export function totalsFor(lines: AttributedLine[], visits: { categoryType: string | null }[]): ProfitTotals {
  const income = Object.fromEntries(INCOME_BUCKETS.map((b) => [b, 0])) as Record<IncomeBucket, number>;
  const cost = Object.fromEntries(COST_BUCKETS.map((b) => [b, 0])) as Record<CostBucket, number>;
  let incomeRaw = 0;
  let costRaw = 0;
  let mono = 0;
  let colour = 0;
  // Charge shares repeat the charge line, so never count clicks twice: only entries/single charges carry them,
  // and a charge's own quantity is never read (clicksOf ignores CONSOLIDATED_CHARGE).
  for (const a of lines) {
    if (a.incomeBucket) income[a.incomeBucket] += a.income;
    if (a.costBucket) cost[a.costBucket] += a.cost;
    incomeRaw += a.income;
    costRaw += a.cost;
    const c = clicksOf(a);
    mono += c.mono;
    colour += c.colour;
  }
  for (const b of INCOME_BUCKETS) income[b] = round2(income[b]);
  for (const b of COST_BUCKETS) cost[b] = round2(cost[b]);

  const incomeTotal = round2(incomeRaw);
  const costTotal = round2(costRaw);
  const profit = round2(incomeRaw - costRaw);
  const clicks = mono + colour;
  const fieldVisits = visits.filter((v) => v.categoryType === 'Field').length;
  return {
    income,
    cost,
    incomeTotal,
    costTotal,
    profit,
    marginPct: incomeTotal === 0 ? null : round2((profit / incomeTotal) * 100),
    monoClicks: mono,
    colourClicks: colour,
    incomePerClick: clicks === 0 ? null : round4(incomeTotal / clicks),
    costPerClick: clicks === 0 ? null : round4(costTotal / clicks),
    visits: visits.length,
    fieldVisits,
    callsPer10k: clicks === 0 ? null : round2((visits.length / clicks) * 10000),
  };
}

function monthKey(y: number, m: number): string {
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function monthlySeries(
  lines: AttributedLine[],
  from: Date,
  to: Date,
): { month: string; income: number; cost: number }[] {
  const series = new Map<string, { month: string; income: number; cost: number }>();
  const end = to.getUTCFullYear() * 12 + to.getUTCMonth();
  for (let i = from.getUTCFullYear() * 12 + from.getUTCMonth(); i <= end; i++) {
    const month = monthKey(Math.floor(i / 12), i % 12);
    series.set(month, { month, income: 0, cost: 0 });
  }
  for (const a of lines) {
    const d = new Date(a.line.invoiceDate);
    if (Number.isNaN(d.getTime())) continue;
    const row = series.get(monthKey(d.getUTCFullYear(), d.getUTCMonth()));
    if (!row) continue;
    row.income += a.income;
    row.cost += a.cost;
  }
  return [...series.values()].map((r) => ({ month: r.month, income: round2(r.income), cost: round2(r.cost) }));
}

/** Whole months installed up to today; null when not installed inside the window (or unknown). */
export function newInstallMonths(installDate: Date | null, from: Date, today: Date): number | null {
  if (!installDate || installDate.getTime() < from.getTime()) return null;
  let months =
    (today.getUTCFullYear() - installDate.getUTCFullYear()) * 12 + today.getUTCMonth() - installDate.getUTCMonth();
  if (today.getUTCDate() < installDate.getUTCDate()) months -= 1;
  return Math.max(0, months);
}
