import { describe, expect, it } from 'vitest';
import { pmDue } from './pm-due';

const NOW = new Date('2026-12-03T12:00:00Z');
const at = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe('pmDue', () => {
  it('is the earlier of the by-pages estimate and the time cap', () => {
    expect(pmDue({ status: 'ok', estDueDate: at('2027-03-01'), timeCapDate: at('2027-06-01') }, NOW)).toEqual({ date: at('2027-03-01'), basis: 'pages' });
    // A quiet machine: the page rate says 2315, the time cap says next June.
    expect(pmDue({ status: 'ok', estDueDate: at('2315-01-01'), timeCapDate: at('2027-06-01') }, NOW)).toEqual({ date: at('2027-06-01'), basis: 'time_cap' });
  });

  it('uses whichever one is known', () => {
    expect(pmDue({ status: 'unknown', estDueDate: null, timeCapDate: at('2027-06-01') }, NOW)).toEqual({ date: at('2027-06-01'), basis: 'time_cap' });
    expect(pmDue({ status: 'ok', estDueDate: at('2027-02-01'), timeCapDate: null }, NOW)).toEqual({ date: at('2027-02-01'), basis: 'pages' });
    expect(pmDue({ status: 'ok', estDueDate: null, timeCapDate: null }, NOW)).toEqual({ date: null, basis: null });
  });

  it('never puts an overdue machine in the future', () => {
    // Overdue on the time cap, the page estimate far ahead: due since the time cap.
    expect(pmDue({ status: 'overdue', estDueDate: at('2128-05-01'), timeCapDate: at('2025-09-10') }, NOW)).toEqual({ date: at('2025-09-10'), basis: 'time_cap' });
    // Overdue on pages: the estimate has passed.
    expect(pmDue({ status: 'overdue', estDueDate: at('2026-11-20'), timeCapDate: at('2027-04-01') }, NOW)).toEqual({ date: at('2026-11-20'), basis: 'pages' });
    // No visit on record (no time cap), estimate still ahead: due now.
    expect(pmDue({ status: 'overdue', estDueDate: at('2092-01-01'), timeCapDate: null }, NOW)).toEqual({ date: NOW, basis: 'now' });
    expect(pmDue({ status: 'overdue', estDueDate: null, timeCapDate: null }, NOW)).toEqual({ date: NOW, basis: 'now' });
  });
});
