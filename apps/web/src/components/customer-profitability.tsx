'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { CustomerProfit } from '@mps/db/queries';
import { cn } from 'cn';
import { loadCustomerProfitAction } from '@/app/(app)/customers/[id]/profit-actions';
import { coverageNote, customerRows, marginText, money, periodLabel, spansSites } from '@/components/profitability';
import { ToneBadge } from '@/components/tone-badge';
import { formatNumber, pluralise } from '@/lib/format';

type CustomerPeriod = '12m' | '24m';

const LOAD_FAILED = "Couldn't load profitability — try again";
const PERIODS: CustomerPeriod[] = ['12m', '24m'];

const HEAD = 'px-5 py-2 text-left text-[11px] font-medium tracking-wider text-muted-foreground uppercase whitespace-nowrap';
const CELL = 'px-5 py-2.5 align-top text-[13px]';

/**
 * The body of the customer page's "Profitability" card (the page supplies the card shell): a 12/24
 * month switch, the customer's totals, then its machines losers first, and any income billed to the
 * customer with no machine. A head office covers its sites. Loaded through a server action, as the
 * device page's `ProfitabilityCard`, keeping the previous figures on screen, dimmed, while a new
 * period loads. `deviceLinks` maps a Vantage equipment id to its DRMS device page; a machine without
 * one is shown unlinked. Read only.
 */
export function CustomerProfitability({
  vantageCustomerId,
  deviceLinks,
}: {
  vantageCustomerId: number;
  deviceLinks: Record<number, string>;
}) {
  const [period, setPeriod] = useState<CustomerPeriod>('12m');
  const [data, setData] = useState<CustomerProfit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    loadCustomerProfitAction(vantageCustomerId, period)
      .then((r) => {
        if (!live) return;
        if (r.ok) {
          setData(r.data);
          setError(null);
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
  }, [vantageCustomerId, period, attempt]);

  const reload = (next: CustomerPeriod) => {
    setLoading(true);
    setError(null);
    if (next === period) setAttempt((n) => n + 1);
    else setPeriod(next);
  };

  return (
    <>
      <div role="group" aria-label="Period" className="flex flex-wrap items-center gap-1 px-5 pb-3">
        {PERIODS.map((p) => {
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
                active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {periodLabel(p)}
            </button>
          );
        })}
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
          <ProfitBody data={data} deviceLinks={deviceLinks} />
        </div>
      )}
    </>
  );
}

function ProfitBody({ data, deviceLinks }: { data: CustomerProfit; deviceLinks: Record<number, string> }) {
  const note = coverageNote(data.coverage);
  const rows = customerRows(data);
  const hasUnallocated = data.unallocated.income !== 0 || data.unallocated.cost !== 0;
  const hasFormer = data.formerMachines.income !== 0 || data.formerMachines.cost !== 0;
  if (rows.length === 0 && !hasUnallocated && !hasFormer) {
    return (
      <div className="border-t border-line px-5 py-8 text-center">
        <p className="text-sm text-muted-foreground">No invoices in this period</p>
        {note ? <p className="mt-1 text-[12px] text-muted-foreground">{note}</p> : null}
      </div>
    );
  }

  const t = data.totals;
  const showSite = spansSites(data.machines);
  const idle = data.machines.length - rows.length;
  return (
    <>
      <div className="border-t border-line px-5 py-4">
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5 text-[13px]">
          <Figure label="Income" value={money(t.incomeTotal)} />
          <Figure label="Cost" value={money(t.costTotal)} />
          <Figure label="Profit" value={money(t.profit)} critical={t.profit < 0} />
          <Figure label="Margin" value={marginText(t.marginPct)} critical={t.profit < 0} />
        </dl>
        {note ? <p className="mt-3 text-[12px] text-muted-foreground">{note}</p> : null}
      </div>

      {rows.length > 0 ? (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full">
            <thead>
              <tr>
                <th scope="col" className={HEAD}>Machine</th>
                {showSite ? <th scope="col" className={HEAD}>Site</th> : null}
                <th scope="col" className={cn(HEAD, 'text-right')}>Income</th>
                <th scope="col" className={cn(HEAD, 'text-right')}>Cost</th>
                <th scope="col" className={cn(HEAD, 'text-right')}>Profit</th>
                <th scope="col" className={cn(HEAD, 'text-right')}>Margin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const href = deviceLinks[r.vantageEquipmentId];
                return (
                  <tr key={r.vantageEquipmentId} className="border-t border-line/70">
                    <td className={CELL}>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {href ? (
                          <Link href={href} className="font-medium hover:text-brand hover:underline">
                            {r.name}
                          </Link>
                        ) : (
                          <span className="font-medium">{r.name}</span>
                        )}
                        {r.newInstall ? (
                          <ToneBadge tone="muted" dot={false} className="px-2 py-0 text-[11px]">
                            {r.newInstall}
                          </ToneBadge>
                        ) : null}
                      </span>
                      {r.serial && r.serial !== r.name ? (
                        <span className="mt-0.5 block font-mono text-[12px] text-muted-foreground">{r.serial}</span>
                      ) : null}
                    </td>
                    {showSite ? <td className={cn(CELL, 'text-muted-foreground')}>{r.site ?? '—'}</td> : null}
                    <td className={cn(CELL, 'text-right whitespace-nowrap tabular-nums')}>{r.income}</td>
                    <td className={cn(CELL, 'text-right whitespace-nowrap tabular-nums')}>{r.cost}</td>
                    <td className={cn(CELL, 'text-right font-medium whitespace-nowrap tabular-nums', r.loss && 'text-critical')}>
                      {r.profit}
                    </td>
                    <td className={cn(CELL, 'text-right whitespace-nowrap tabular-nums', r.loss && 'text-critical')}>{r.margin}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {hasUnallocated || hasFormer || idle > 0 ? (
        <div className="space-y-1 border-t border-line px-5 py-3 text-[13px] text-muted-foreground">
          {hasUnallocated ? (
            <p className="tabular-nums">
              Unallocated (no machine): income {money(data.unallocated.income)}, cost {money(data.unallocated.cost)}
            </p>
          ) : null}
          {hasFormer ? (
            <p className="tabular-nums">
              Former machines (moved or removed): income {money(data.formerMachines.income)}, cost {money(data.formerMachines.cost)}
            </p>
          ) : null}
          {idle > 0 ? (
            <p className="text-[12px]">
              {formatNumber(idle)} {pluralise(idle, 'machine')} with no invoices in this period
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Figure({ label, value, critical }: { label: string; value: string; critical?: boolean }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('font-medium tabular-nums whitespace-nowrap', critical && 'text-critical')}>{value}</dd>
    </div>
  );
}
