import type { ServiceCall } from '@mps/db/queries';
import { cn } from 'cn';
import {
  SERVICE_CALL_MONTHS,
  callCategoryLabel,
  callHoursText,
  callNeedsExpand,
  callPartsText,
} from '@/components/service-calls';
import { ToneBadge } from '@/components/tone-badge';
import { formatDate, formatNumber, pluralise } from '@/lib/format';

const HEAD = 'px-5 py-2 text-left text-[11px] font-medium tracking-wider text-muted-foreground uppercase whitespace-nowrap';
const CELL = 'px-5 py-3 align-top text-[13px]';

/**
 * The device page's "Service calls" card: the machine's last Vantage calls (not Bookings), one row
 * per call with its engineers, time, fault and fix, and the parts fitted. Long notes clamp to two
 * lines with a *Show more* toggle (a plain `<details>`, so no client code). Read only; the page leaves
 * the card out for a device with no Vantage equipment link, as it does Profitability.
 */
export function ServiceCallsCard({ calls }: { calls: ServiceCall[] }) {
  return (
    <section className="rounded-xl border border-line bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 py-4">
        <h2 className="text-[15px] font-medium">
          Service calls
          {calls.length > 0 ? (
            <span className="ml-3 text-[13px] font-normal text-muted-foreground">
              Last {formatNumber(calls.length)} {pluralise(calls.length, 'call')}
            </span>
          ) : null}
        </h2>
      </div>

      {calls.length === 0 ? (
        <p className="border-t border-line px-5 py-8 text-center text-sm text-muted-foreground">
          No service calls in the last {SERVICE_CALL_MONTHS} months
        </p>
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full">
            <thead>
              <tr>
                <th className={HEAD}>Date</th>
                <th className={HEAD}>Call</th>
                <th className={HEAD}>Engineer</th>
                <th className={HEAD}>Time</th>
                <th className={HEAD}>Fault and action</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((call) => (
                <CallRow key={call.workId} call={call} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CallRow({ call }: { call: ServiceCall }) {
  const category = callCategoryLabel(call);
  const parts = callPartsText(call.parts);
  const hours = callHoursText(call.hours);
  return (
    <tr className="border-t border-line/70">
      <td className={cn(CELL, 'whitespace-nowrap tabular-nums')}>{formatDate(call.date)}</td>
      <td className={cn(CELL, 'whitespace-nowrap')}>
        <span className="font-mono text-[12px]">{call.workReference ?? call.reference}</span>
        <span className="mt-1 flex flex-wrap items-center gap-1">
          {category ? (
            <span title={call.categoryName ?? undefined}>
              <ToneBadge tone="muted" dot={false} className="px-2 py-0 text-[11px]">
                {category}
              </ToneBadge>
            </span>
          ) : null}
          {call.open ? (
            <ToneBadge tone="warn" dot={false} className="px-2 py-0 text-[11px]">
              Open
            </ToneBadge>
          ) : null}
        </span>
      </td>
      <td className={cn(CELL, call.engineers.length === 0 && 'text-muted-foreground')}>
        {call.engineers.length > 0 ? call.engineers.join(', ') : '—'}
        {call.visits > 1 ? (
          <span className="block text-[12px] text-muted-foreground">
            {formatNumber(call.visits)} {pluralise(call.visits, 'visit')}
          </span>
        ) : null}
      </td>
      <td className={cn(CELL, 'whitespace-nowrap tabular-nums', hours === '—' && 'text-muted-foreground')}>{hours}</td>
      <td className={cn(CELL, 'min-w-[16rem] max-w-[420px]')}>
        <Notes call={call} />
        {parts ? (
          <span className="mt-1 block text-[12px] text-muted-foreground" title={parts}>
            Parts: {parts}
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/** Fault and action, each clamped to two lines; the `<details>` lifts the clamp when opened. */
function Notes({ call }: { call: ServiceCall }) {
  if (!call.fault && !call.action) return <span className="text-muted-foreground">—</span>;
  const body = (
    <>
      {call.fault ? <Note label="Fault" text={call.fault} /> : null}
      {call.action ? <Note label="Action" text={call.action} className={call.fault ? 'mt-1' : undefined} /> : null}
    </>
  );
  if (!callNeedsExpand(call)) return body;
  return (
    <details className="group">
      <summary className="cursor-pointer list-none marker:content-none [&::-webkit-details-marker]:hidden">
        {body}
        <span className="mt-0.5 block text-[12px] font-medium text-brand hover:underline">
          <span className="group-open:hidden">▸ Show more</span>
          <span className="hidden group-open:inline">▾ Show less</span>
        </span>
      </summary>
    </details>
  );
}

function Note({ label, text, className }: { label: string; text: string; className?: string }) {
  return (
    <span className={cn('break-words whitespace-pre-line line-clamp-2 group-open:line-clamp-none', className)}>
      <span className="text-muted-foreground">{label}: </span>
      {text}
    </span>
  );
}
