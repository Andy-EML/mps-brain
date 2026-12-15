'use client';

import { useRef, useState, type MouseEvent } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { ChevronRight, Ellipsis, Star } from 'lucide-react';
// Types only from @mps/db: its values would pull the database client into the browser bundle.
import type { PmRow as PmRowData } from '@mps/db/queries';
import { cn } from 'cn';
import {
  addToPlanAction,
  dismissPmAction,
  dismissPmPartAction,
  markOursAction,
  markPmBookedAction,
  togglePriorityAction,
  toggleWhenInAreaAction,
  undoPmActionAction,
  undoPmPartAction,
} from '@/app/(app)/pm/actions';
import { PmDetail } from '@/components/pm-detail';
import { PmPartsChip } from '@/components/pm-parts-chip';
import { PmOtherDealerDialog } from '@/components/pm-other-dealer-dialog';
import {
  actionByText,
  actionText,
  dueText,
  lastVisitText,
  pagesText,
  partLabel,
  partSinceText,
  pctText,
  statusLabel,
  statusTone,
} from '@/components/pm-status';
import { CopyText } from '@/components/copy-text';
import { DismissFields } from '@/components/pm-dismiss-fields';
import { LazyCustomerContact } from '@/components/lazy-customer-contact';
import { LazyPartsPanel } from '@/components/lazy-parts-panel';
import { SubmitButton } from '@/components/submit-button';
import { ToneBadge } from '@/components/tone-badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { deviceHref } from '@/lib/device-origin';
import { formatDate, machineActionLabel, shortModel } from '@/lib/format';

/** Tight cells so the whole row, Plan column included, fits beside the filter panel without sideways scroll. */
const CELL = 'px-2 py-2 align-top text-[13px]';
const FIELD_LABEL = 'mb-1 block text-[12px] text-muted-foreground';
/** Anything in the row that does its own thing on click, so the row must not also toggle. */
const OWN_CLICK = 'a, button, input, select, textarea, label';

export interface PmRowProps {
  /** The machine; `result.visits` may be trimmed to the ones the detail shows. */
  row: PmRowData;
  /** The list URL this row is on (tab, filters, page): forms post it back, the device link returns to it. */
  back: string;
  /** Open on first render — the row an action just came back to (`?open=`). */
  initiallyOpen: boolean;
  /** An action on this row was refused: the sentence to show in it. */
  error: string | null;
  /** Today in London as `yyyy-mm-dd`: the serviced date's default and latest allowed value. */
  today: string;
  qualifyingMinutes: number;
  timeCapMonths: number;
  /** Columns in the collapsed row, for the panel's colSpan. */
  columns: number;
  /** Whole months overdue (`overdueMonths`, worked out on the server), or null when not overdue. */
  overdueMonths: number | null;
  /** The Other dealer tab: the Plan cell offers *Mark as ours* instead of the planner controls. */
  otherDealerTab: boolean;
  /** The row is in the Due or When in area tab, so its menu offers *Add to plan* (`canAddToPlan`). */
  canAddToPlan: boolean;
  /** Dealer names suggested by the menu's *Other dealer…* dialog (the planner's region dealers). */
  dealerSuggestions: string[];
}

/**
 * One machine on `/pm` as an accordion row, like the replenishment Review tab: a compact summary
 * (customer, serial, short model, status, pages since / %, last counted visit, est. due) that
 * opens onto the PM detail (with the reason and the full model name), the Mark booked / Dismiss /
 * Undo forms and an "Open device" link.
 * Clicking anywhere on the summary toggles it; the chevron button is the keyboard way in. The
 * panel renders on first open and stays mounted, so collapsing keeps a half-filled form.
 */
export function PmRow({
  row: r,
  back,
  initiallyOpen,
  error,
  today,
  qualifyingMinutes,
  timeCapMonths,
  columns,
  overdueMonths,
  otherDealerTab,
  canAddToPlan,
  dealerSuggestions,
}: PmRowProps) {
  const [open, setOpen] = useState(initiallyOpen);
  const [rendered, setRendered] = useState(initiallyOpen);
  const panelId = `pm-panel-${r.vantageEquipmentId}`;
  const res = r.result;
  const visit = lastVisitText(res.lastQualifying);
  const due = dueText(res);
  const customer = r.customerName ?? 'Unknown customer';

  function toggle() {
    setOpen((o) => !o);
    setRendered(true);
  }

  function onRowClick(e: MouseEvent<HTMLTableRowElement>) {
    // React bubbles clicks from portals (the Plan menu) through the row: only clicks inside it count.
    if (!e.currentTarget.contains(e.target as Node)) return;
    if ((e.target as Element).closest(OWN_CLICK)) return;
    if (window.getSelection()?.toString()) return;
    toggle();
  }

  return (
    <>
      <tr
        onClick={onRowClick}
        className={cn('cursor-pointer border-b border-line/70 transition-colors hover:bg-muted/40', open && 'border-b-0 bg-muted/30')}
      >
        {/* No town line: the town group header above says it. */}
        <td className={cn(CELL, 'min-w-[150px] pl-4')}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={toggle}
            className="-mx-1 flex items-start gap-2 rounded-md px-1 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
          >
            <ChevronRight
              aria-hidden
              className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
            />
            <span className="min-w-0 break-words">{customer}</span>
          </button>
        </td>
        <td className={cn(CELL, 'font-mono text-[12px] whitespace-nowrap')}>
          {r.serial ? (
            <span className="inline-flex items-center gap-1">
              {r.serial}
              <CopyText text={r.serial} iconOnly ariaLabel="Copy serial number" />
            </span>
          ) : (
            '—'
          )}
          {r.drmsEquipmentId ? null : <span className="block font-sans text-[11px] text-muted-foreground">Not linked</span>}
        </td>
        {/* May wrap at its space ("bizhub / C3350i"): every column kept on one line hid Est. due behind a sideways scroll at 1440px. */}
        <td className={cn(CELL, 'min-w-[72px]')} title={r.model ?? undefined}>
          {shortModel(r.model)}
        </td>
        <td className={CELL}>
          <span className="flex flex-wrap items-center gap-1.5">
            {r.plan.whenInArea ? <WhenInAreaBadge overdueMonths={overdueMonths} /> : null}
            {r.bookedOverdue ? (
              <ToneBadge tone="critical" className="px-2 py-0.5 text-[12px]">
                Booked — no visit seen
              </ToneBadge>
            ) : null}
            <ToneBadge tone={statusTone(res.status)} className="px-2 py-0.5 text-[12px]">
              {statusLabel(res.status)}
            </ToneBadge>
            <PmPartsChip parts={r.partsDue} />
          </span>
          {res.status === 'booked' && res.bookedFor ? (
            <span className="mt-1 block text-[12px] text-muted-foreground">In Vantage for {formatDate(res.bookedFor)}</span>
          ) : null}
          {r.action ? <span className="mt-1 block text-[12px] text-muted-foreground">{actionText(r.action)}</span> : null}
        </td>
        {/* Only "Not enough meter history" may wrap here: it would otherwise widen the column for every row. */}
        <td className={cn(CELL, 'text-right tabular-nums')}>
          <span className={cn(res.pagesSince === null ? 'text-muted-foreground' : 'whitespace-nowrap')}>
            {pagesText(res.pagesSince, res.pagesSinceIsLowerBound)}
          </span>
          <span className="block text-[12px] text-muted-foreground">{pctText(res.pctUsed)}</span>
        </td>
        <td className={CELL}>
          <span className="whitespace-nowrap">{visit.date}</span>
          {visit.detail ? <span className="block text-[12px] text-muted-foreground">{visit.detail}</span> : null}
        </td>
        <td className={cn(CELL, 'tabular-nums')}>
          <span className="whitespace-nowrap">{due.text}</span>
          {due.note ? <span className="block text-[12px] text-muted-foreground">{due.note}</span> : null}
        </td>
        <td className={cn(CELL, 'w-px pr-2 pl-1 whitespace-nowrap')}>
          {otherDealerTab ? <MarkOurs row={r} back={back} /> : <PlanCell row={r} back={back} canAddToPlan={canAddToPlan} dealerSuggestions={dealerSuggestions} />}
        </td>
      </tr>
      <tr id={panelId} hidden={!open} className="border-b border-line/70 bg-muted/30">
        <td colSpan={columns} className="px-4 pt-1 pb-4">
          {rendered ? (
            <Panel row={r} back={back} error={error} today={today} qualifyingMinutes={qualifyingMinutes} timeCapMonths={timeCapMonths} />
          ) : null}
        </td>
      </tr>
    </>
  );
}

/** When in area flag on a row: red with the months overdue, muted while the machine is not yet overdue. */
function WhenInAreaBadge({ overdueMonths }: { overdueMonths: number | null }) {
  if (overdueMonths === null) {
    return (
      <ToneBadge tone="muted" className="px-2 py-0.5 text-[12px]">
        When in area
      </ToneBadge>
    );
  }
  return (
    <ToneBadge tone="critical" className="px-2 py-0.5 text-[12px]">
      When in area · overdue {overdueMonths < 1 ? '<1m' : `${overdueMonths}m`}
    </ToneBadge>
  );
}

/** Hidden fields every planner form posts: the machine and the list URL to come back to. */
function PlanFields({ id, back }: { id: number; back: string }) {
  return (
    <>
      <input type="hidden" name="vantageEquipmentId" value={id} />
      <input type="hidden" name="return" value={back} />
    </>
  );
}

/**
 * The narrow Plan cell: a Priority star (a toggle, `aria-pressed`) and a small menu with *Add to plan*
 * (Due and When-in-area rows only; a disabled "On plan" once the machine is on the board) and *When in
 * area* / *Back to Due*. The menu is the shared dropdown (portalled and positioned, so the table's
 * scroll box never clips it; closes on outside click, Escape and on choosing an item). Each item
 * submits a hidden form that stays in the row, so closing the menu never unmounts a pending action.
 */
function PlanCell({
  row: r,
  back,
  canAddToPlan,
  dealerSuggestions,
}: {
  row: PmRowData;
  back: string;
  canAddToPlan: boolean;
  dealerSuggestions: string[];
}) {
  const [dealerOpen, setDealerOpen] = useState(false);
  const priority = r.plan.priority;
  const onBoard = r.plan.boardColumn !== null;
  const addForm = useRef<HTMLFormElement>(null);
  const areaForm = useRef<HTMLFormElement>(null);
  return (
    <div className="flex items-center gap-0.5">
      <form action={togglePriorityAction}>
        <PlanFields id={r.vantageEquipmentId} back={back} />
        <input type="hidden" name="on" value={priority ? 'false' : 'true'} />
        <StarButton pressed={priority} label={machineActionLabel('Priority', r.customerName, r.serial)} />
      </form>
      {canAddToPlan ? (
        <form ref={addForm} action={addToPlanAction} hidden>
          <PlanFields id={r.vantageEquipmentId} back={back} />
        </form>
      ) : null}
      <form ref={areaForm} action={toggleWhenInAreaAction} hidden>
        <PlanFields id={r.vantageEquipmentId} back={back} />
        <input type="hidden" name="on" value={r.plan.whenInArea ? 'false' : 'true'} />
      </form>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={machineActionLabel('Plan actions', r.customerName, r.serial)}
          title="Plan actions"
          className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:outline-none"
        >
          <Ellipsis aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {canAddToPlan ? (
            <DropdownMenuItem disabled={onBoard} onClick={() => addForm.current?.requestSubmit()} className="text-[13px]">
              {onBoard ? 'On plan' : 'Add to plan'}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => areaForm.current?.requestSubmit()} className="text-[13px]">
            {r.plan.whenInArea ? 'Back to Due' : 'When in area'}
          </DropdownMenuItem>
          {r.customerId !== null ? (
            <DropdownMenuItem onClick={() => setDealerOpen(true)} className="text-[13px]">
              Other dealer…
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {r.customerId !== null ? (
        <PmOtherDealerDialog
          open={dealerOpen}
          onOpenChange={setDealerOpen}
          vantageCustomerId={r.customerId}
          siteLabel={[r.customerName?.trim() || 'this site', r.town?.trim()].filter(Boolean).join(', ')}
          suggestions={dealerSuggestions}
        />
      ) : null}
    </div>
  );
}

function StarButton({ pressed, label }: { pressed: boolean; label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      aria-pressed={pressed}
      aria-label={label}
      title={pressed ? 'Priority — click to clear' : 'Mark as priority'}
      disabled={pending}
      className={cn(
        'flex size-8 items-center justify-center rounded-md hover:bg-muted focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:outline-none',
        pressed ? 'text-warn' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Star aria-hidden className={cn('size-4', pressed && 'fill-current')} />
    </button>
  );
}

/** Other dealer tab: who services the site, and *Mark as ours* (the whole site comes back to our lists). */
function MarkOurs({ row: r, back }: { row: PmRowData; back: string }) {
  return (
    <form action={markOursAction} className="flex flex-col items-end gap-1">
      <PlanFields id={r.vantageEquipmentId} back={back} />
      {r.customerId !== null ? <input type="hidden" name="vantageCustomerId" value={r.customerId} /> : null}
      <span className="text-[12px] text-muted-foreground">{r.otherDealer.dealer ?? 'Other dealer'}</span>
      <SubmitButton label="Mark as ours" variant="outline" pendingLabel="Saving…" size="sm" className="h-9 px-3" />
    </form>
  );
}

function Panel({
  row: r,
  back,
  error,
  today,
  qualifyingMinutes,
  timeCapMonths,
}: Pick<PmRowProps, 'row' | 'back' | 'error' | 'today' | 'qualifyingMinutes' | 'timeCapMonths'>) {
  return (
    <div className="ml-6 overflow-hidden rounded-lg border border-line bg-card">
      {error ? (
        <p role="alert" className="border-b border-line bg-destructive/10 px-5 py-2.5 text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      {r.action ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-[13px]">
          <p>
            {actionText(r.action)}
            <span className="ml-2 text-muted-foreground">{actionByText(r.action)}</span>
          </p>
          <form action={undoPmActionAction}>
            <input type="hidden" name="actionId" value={r.action.id} />
            <input type="hidden" name="vantageEquipmentId" value={r.vantageEquipmentId} />
            <input type="hidden" name="return" value={back} />
            <SubmitButton label="Undo" variant="outline" pendingLabel="Undoing…" size="sm" className="h-9 px-3" />
          </form>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2.5 text-[13px]">
        <p>
          {r.model ? (
            <>
              <span className="text-muted-foreground">Model</span> {r.model}
            </>
          ) : null}
        </p>
        {r.drmsEquipmentId ? (
          <Link href={deviceHref(r.drmsEquipmentId, 'pm', back)} className="font-medium text-brand hover:underline">
            Open device page
          </Link>
        ) : (
          <span className="text-muted-foreground">Not linked to a DRMS device, so there is no device page.</span>
        )}
      </div>
      <PmDetail
        row={r}
        qualifyingMinutes={qualifyingMinutes}
        timeCapMonths={timeCapMonths}
        afterSummary={
          // The panel renders on the row's first open, so parts load then, one machine at a time.
          <>
            <PartsAtEndOfLife row={r} back={back} />
            {/* Phone and Vantage alert notes, loaded with the parts on the row's first open. */}
            <LazyCustomerContact vantageEquipmentId={r.vantageEquipmentId} className="border-t border-line px-5 py-4" />
            <section aria-label="Parts" className="border-t border-line px-5 py-4">
              <h3 className="mb-2 text-[13px] font-medium">Parts</h3>
              <LazyPartsPanel vantageEquipmentId={r.vantageEquipmentId} className="max-w-3xl" />
            </section>
          </>
        }
      />
      <div className="grid gap-4 border-t border-line px-5 py-4 lg:grid-cols-2">
        <BookedForm vantageEquipmentId={r.vantageEquipmentId} back={back} />
        <DismissForm vantageEquipmentId={r.vantageEquipmentId} back={back} today={today} />
      </div>
    </div>
  );
}

/** Each part at end of life with its own *Dismiss*, and the parts already ignored, muted, with *Undo*. */
function PartsAtEndOfLife({ row: r, back }: { row: PmRowData; back: string }) {
  if (r.partsDue.length === 0 && r.partsDismissed.length === 0) return null;
  const item = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-1';
  return (
    <section aria-label="Parts at end of life" className="border-t border-line px-5 py-4 text-[13px]">
      {r.partsDue.length > 0 ? (
        <>
          <h3 className="mb-2 font-medium">Parts at end of life</h3>
          <ul className="max-w-xl space-y-1.5">
            {r.partsDue.map((p) => (
              <li key={`${p.part}:${p.colour ?? ''}`} className={item}>
                <span>
                  {partLabel(p)} <span className="text-muted-foreground">{partSinceText(p.alarmAt)}</span>
                </span>
                <form action={dismissPmPartAction}>
                  <PlanFields id={r.vantageEquipmentId} back={back} />
                  <input type="hidden" name="part" value={p.part} />
                  <input type="hidden" name="colour" value={p.colour ?? ''} />
                  <SubmitButton
                    label="Dismiss"
                    ariaLabel={machineActionLabel(`Dismiss ${partLabel(p)}`, r.customerName, r.serial)}
                    variant="outline"
                    pendingLabel="Saving…"
                    size="sm"
                    className="h-9 px-3"
                  />
                </form>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {r.partsDismissed.length > 0 ? (
        <div className={cn('text-muted-foreground', r.partsDue.length > 0 && 'mt-4')}>
          <h3 className="mb-2 font-medium">Ignored parts</h3>
          <ul className="max-w-xl space-y-1.5">
            {r.partsDismissed.map((p) => (
              <li key={p.id} className={item}>
                <span>
                  {partLabel(p)} {partSinceText(p.alarmAt)}
                </span>
                <form action={undoPmPartAction}>
                  <PlanFields id={r.vantageEquipmentId} back={back} />
                  <input type="hidden" name="id" value={p.id} />
                  <SubmitButton
                    label="Undo"
                    ariaLabel={machineActionLabel(`Undo ignoring ${partLabel(p)}`, r.customerName, r.serial)}
                    variant="outline"
                    pendingLabel="Undoing…"
                    size="sm"
                    className="h-9 px-3"
                  />
                </form>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function BookedForm({ vantageEquipmentId, back }: { vantageEquipmentId: number; back: string }) {
  const dateId = `pm-booked-for-${vantageEquipmentId}`;
  const refId = `pm-booked-ref-${vantageEquipmentId}`;
  return (
    <form action={markPmBookedAction} className="rounded-lg border border-line p-4">
      <h3 className="mb-1 text-[13px] font-medium">Mark booked</h3>
      <p className="mb-3 text-[12px] text-muted-foreground">
        Recorded here only. Moves to Booked until a PM or a long enough field visit shows up in Vantage.
      </p>
      <input type="hidden" name="vantageEquipmentId" value={vantageEquipmentId} />
      <input type="hidden" name="return" value={back} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={dateId} className={FIELD_LABEL}>
            Booked for (optional)
          </label>
          <Input id={dateId} type="date" name="bookedFor" className="h-9 w-40" />
        </div>
        <div>
          <label htmlFor={refId} className={FIELD_LABEL}>
            Vantage job reference (optional)
          </label>
          <Input id={refId} name="reference" maxLength={100} placeholder="W123456" className="h-9 w-44" />
        </div>
        <SubmitButton label="Mark booked" pendingLabel="Saving…" size="sm" className="h-9 px-3" />
      </div>
    </form>
  );
}

function DismissForm({ vantageEquipmentId, back, today }: { vantageEquipmentId: number; back: string; today: string }) {
  return (
    <form action={dismissPmAction} className="rounded-lg border border-line p-4">
      <h3 className="mb-1 text-[13px] font-medium">Dismiss</h3>
      <input type="hidden" name="vantageEquipmentId" value={vantageEquipmentId} />
      <input type="hidden" name="return" value={back} />
      <DismissFields
        idPrefix={`pm-dismiss-${vantageEquipmentId}`}
        today={today}
        footer={
          <SubmitButton label="Dismiss" variant="outline" pendingLabel="Saving…" size="sm" className="h-9 px-3" />
        }
      />
    </form>
  );
}

