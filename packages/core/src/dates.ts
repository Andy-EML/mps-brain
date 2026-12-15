/** Calendar-day helpers shared by every package. Pure, no Node dependency: the web client can use them. */

// en-CA formats as YYYY-MM-DD. Built once: constructing a formatter is slow.
const londonDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Europe/London calendar day `at` falls on, as YYYY-MM-DD. */
export const londonDay = (at: Date): string => londonDayFmt.format(at);

/**
 * Midnight UTC of the London calendar day `at` falls on. Vantage order dates are date-only and arrive
 * as midnight UTC of the London date, so a timestamp is compared as its London day, not as an instant:
 * a sales order dated today must not look older than an approval made this afternoon.
 */
export const londonDayAsUtc = (at: Date): Date => new Date(`${londonDay(at)}T00:00:00Z`);

/** Midnight UTC of the date's UTC calendar day: the shape a `date` column reads back as. */
export const startOfUtcDay = (at: Date): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

/**
 * `at` moved by `n` calendar months (UTC), keeping the time of day. A day the target month does not
 * have becomes that month's last day: 31 August plus six months is 28 February, not 3 March.
 */
export function addCalendarMonths(at: Date, n: number): Date {
  const r = new Date(at.getTime());
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  const daysInMonth = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(at.getUTCDate(), daysInMonth));
  return r;
}
