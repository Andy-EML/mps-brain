'use client';

import { useEffect, useState } from 'react';
import type { ProfitPeriod } from '@mps/core';
import type { MachineProfit } from '@mps/db/queries';
import { cn } from 'cn';
import { loadMachineProfitAction } from '@/app/(app)/devices/[id]/profit-actions';
import {
  bucketList,
  callsText,
  coverageNote,
  lineRows,
  marginText,
  money,
  monthBars,
  monthLabel,
  newInstallText,
  perClickText,
  periodLabel,
} from '@/components/profitability';
import { ToneBadge } from '@/components/tone-badge';
import { formatDate, formatNumber } from '@/lib/format';

const LOAD_FAILED = "Couldn't load profitability — try again";
/** Shown until the first load says whether Contract to date applies. */
const DEFAULT_PERIODS: ProfitPeriod[] = ['12m', '24m'];

const HEAD = 'px-5 py-2 text-left text-[11px] font-medium tracking-wider text-muted-foreground uppercase whitespace-nowrap';
const CELL = 'px-5 py-2.5 align-top text-[13px]';

/**
 * The device page's "Profitability" card, loaded through a server action (as `LazyPartsPanel`) so the
 * invoice lines never hold up the page. Reloads when the period changes, keeping the previous figures
 * on screen, dimmed, until the new ones arrive. Read only.
 */
export function ProfitabilityCard({ vantageEquipmentId }: { vantageEquipmentId: number }) {
  const [period, setPeriod] = useState<ProfitPeriod>('12m');
  const [data, setData] = useState<MachineProfit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    loadMachineProfitAction(vantageEquipmentId, period)
      .then((r) => {
        if (!live) return;
        if (r.ok) {
          setData(r.data);
          setError(null);
          // 'ctd' can fall back to 12 months: keep the pill in step with the figures.
          if (r.data.period !== period) setPeriod(r.data.period);
        } else {
          setError(r.error);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!live) return;
        setError(LOAD_FAILED);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [vantageEquipmentId, period, attempt]);

  const reload = (next: ProfitPeriod) => {
    setLoading(true);
    setError(null);
    if (next === period) setAttempt((n) => n + 1);
    else setPeriod(next);
  };

  const periods = data?.available ?? DEFAULT_PERIODS;
  const install = data ? newInstallText(data.newInstallMonths) : null;

  return (
    <section className="rounded-xl border border-line bg-card">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="text-[15px] font-medium">Profitability</h2>
          <div role="group" aria-label="Period" className="flex flex-wrap items-center gap-1">
            {periods.map((p) => {
              const active = p === period;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) reload(p);
                  }}
                  className={cn(
                    'rounded-full px-3 py-1 text-[13px] transition-colors',
                    active
                      ? 'bg-secondary font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {periodLabel(p)}
                </button>
              );
            })}
          </div>
        </div>
        {install ? (
          <ToneBadge tone="muted" dot={false} className="px-2 py-0.5 text-[12px]">
            {install}
          </ToneBadge>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="px-5 pb-3 text-[12px] text-destructive">
          {error}{' '}
          <button type="button" onClick={() => reload(period)} className="font-medium text-brand hover:underline">
            Try again
          </button>
        </p>
      ) : null}

      {data === null ? (
        error ? null : (
          <p aria-live="polite" className="border-t border-line px-5 py-8 text-center text-sm text-muted-foreground">
            Loading profitability…
          </p>
        )
      ) : (
        // Dimmed while loading, and after a failed reload: the figures are then the previous period's.
        <div aria-busy={loading} className={cn('transition-opacity', (loading || error) && 'opacity-50')}>
          <ProfitBody data={data} />
        </div>
      )}
    </section>
  );
}

function ProfitBody({ data }: { data: MachineProfit }) {
  const note = coverageNote(data.coverage);
  if (data.lines.length === 0) {
    return (
      <div className="border-t border-line px-5 py-8 text-center">
        <p className="text-sm text-muted-foreground">No invoices in this period</p>
        {note ? <p className="mt-1 text-[12px] text-muted-foreground">{note}</p> : null}
      </div>
    );
  }

  const t = data.totals;
  const perClick = perClickText(t.incomePerClick, t.costPerClick);
  return (
    <>
      <div className="border-t border-line px-5 py-4">
        <dl className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-[13px]">
          <Figure label="Income" value={money(t.incomeTotal)} detail={bucketList(t.income)} />
          <Figure label="Cost" value={money(t.costTotal)} detail={bucketList(t.cost)} />
          <Figure
            label="Profit"
            value={money(t.profit)}
            detail={`margin ${marginText(t.marginPct)}`}
            critical={t.profit < 0}
          />
          <Figure
            label="Clicks"
            value={`${formatNumber(t.monoClicks)} mono · ${formatNumber(t.colourClicks)} colour`}
            detail={perClick ?? ''}
          />
          <Figure label="Visits" value={callsText(t.visits, t.fieldVisits, t.callsPer10k)} detail="" />
        </dl>
        {note ? <p className="mt-3 text-[12px] text-muted-foreground">{note}</p> : null}
        <MonthlyBars monthly={data.monthly} />
      </div>
      <LinesTable data={data} />
    </>
  );
}

function Figure({ label, value, detail, critical }: { label: string; value: string; detail: string; critical?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('font-medium tabular-nums whitespace-nowrap', critical && 'text-critical')}>{value}</dd>
      <dd className="min-w-0 text-muted-foreground tabular-nums">{detail}</dd>
    </>
  );
}

function MonthlyBars({ monthly }: { monthly: MachineProfit['monthly'] }) {
  const bars = monthBars(monthly);
  if (bars.length === 0) return null;
  const firstMonth = bars[0]!.month;
  const lastMonth = bars[bars.length - 1]!.month;
  return (
    <figure className="mt-4">
      <div className="flex h-20 items-end gap-1" role="list" aria-label="Income and cost by month">
        {bars.map((b) => (
          <div
            key={b.month}
            role="listitem"
            aria-label={b.label}
            title={b.label}
            className="flex h-full min-w-0 flex-1 items-end justify-center gap-px"
          >
            <span className="w-1/2 max-w-3 rounded-t-sm bg-brand" style={{ height: `${b.incomePct}%` }} />
            <span className="w-1/2 max-w-3 rounded-t-sm bg-muted-foreground/40" style={{ height: `${b.costPct}%` }} />
          </div>
        ))}
      </div>
      <figcaption className="mt-1.5 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
        <span>{monthLabel(firstMonth)}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span aria-hidden className="size-2 rounded-sm bg-brand" />
            Income
          </span>
          <span className="flex items-center gap-1">
            <span aria-hidden className="size-2 rounded-sm bg-muted-foreground/40" />
            Cost
          </span>
        </span>
        <span>{monthLabel(lastMonth)}</span>
      </figcaption>
    </figure>
  );
}

function LinesTable({ data }: { data: MachineProfit }) {
  const rows = lineRows(data.lines);
  return (
    <details className="group border-t border-line">
      <summary className="cursor-pointer px-5 py-3 text-[13px] font-medium text-brand marker:content-none hover:underline">
        <span className="group-open:hidden">▸ Show lines ({formatNumber(rows.length)})</span>
        <span className="hidden group-open:inline">▾ Hide lines ({formatNumber(rows.length)})</span>
      </summary>
      <div className="overflow-x-auto border-t border-line">
        <table className="w-full">
          <thead>
            <tr>
              <th className={HEAD}>Date</th>
              <th className={HEAD}>Document</th>
              <th className={HEAD}>Type</th>
              <th className={HEAD}>Bucket</th>
              <th className={cn(HEAD, 'text-right')}>Amount</th>
              <th className={HEAD}>Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t border-line/70">
                <td className={cn(CELL, 'whitespace-nowrap tabular-nums')}>{formatDate(r.date)}</td>
                <td className={cn(CELL, 'whitespace-nowrap')}>
                  <span className="font-mono text-[12px]">{r.document}</span>
                  {r.isDraft ? (
                    <ToneBadge tone="muted" dot={false} className="ml-2 px-2 py-0 text-[11px]">
                      draft
                    </ToneBadge>
                  ) : null}
                </td>
                <td className={cn(CELL, 'whitespace-nowrap text-muted-foreground')}>{r.type}</td>
                <td className={CELL}>{r.bucket ?? <span className="text-muted-foreground">—</span>}</td>
                <td className={cn(CELL, 'text-right whitespace-nowrap tabular-nums')}>
                  {r.amounts.length > 0 ? (
                    r.amounts.map((a, i) => (
                      <span key={i} className="block">
                        {a}
                      </span>
                    ))
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className={cn(CELL, 'text-muted-foreground')}>{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
