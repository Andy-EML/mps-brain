/** What `pmDue` dated the PM from: the by-pages estimate, the time cap, or "now" (overdue, no date). */
export type PmDueBasis = 'pages' | 'time_cap' | 'now';

export interface PmDue {
  date: Date | null;
  basis: PmDueBasis | null;
}

/**
 * When PM falls due under the rule "the page interval or the time cap, whichever comes first": the
 * earlier of the by-pages estimate (`estDueDate`, from `@mps/db` `computePm`) and the time cap.
 * `estDueDate` on its own runs the page rate out with no ceiling, so a quiet machine "falls due" in
 * 2300 even though its time cap is next month or already passed. An overdue machine shows when it
 * fell due (the earlier of the two, once passed), or `now` when neither has passed (no visit on
 * record and the estimate still ahead). `date` is null only with neither an estimate nor a time cap.
 * Pure (no I/O), so client components can use it.
 */
export function pmDue(
  r: { status: string; estDueDate: Date | null; timeCapDate: Date | null },
  now: Date = new Date(),
): PmDue {
  let date: Date | null = null;
  let basis: PmDueBasis | null = null;
  if (r.estDueDate) {
    date = r.estDueDate;
    basis = 'pages';
  }
  if (r.timeCapDate && (!date || r.timeCapDate.getTime() < date.getTime())) {
    date = r.timeCapDate;
    basis = 'time_cap';
  }
  if (r.status === 'overdue' && (!date || date.getTime() > now.getTime())) return { date: now, basis: 'now' };
  return { date, basis };
}
