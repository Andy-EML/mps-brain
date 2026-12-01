export function isSundayIn(timeZone: string, at: Date): boolean {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone }).format(at) === 'Sun';
}

export function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/** Hour of day (0-23) at `at` in the given IANA zone. */
export function hourIn(timeZone: string, at: Date): number {
  const h = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(at);
  return Number(h);
}
