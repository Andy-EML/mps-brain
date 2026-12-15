import { describe, expect, it } from 'vitest';
import { addCalendarMonths, londonDay, londonDayAsUtc, startOfUtcDay } from './dates';

const add = (iso: string, n: number) => addCalendarMonths(new Date(iso), n).toISOString();

describe('calendar days', () => {
  it('uses the London day, not the UTC day', () => {
    const at = new Date('2026-07-01T23:30:00Z'); // 00:30 BST, the next London day
    expect(londonDay(at)).toBe('2026-07-02');
    expect(londonDayAsUtc(at).toISOString()).toBe('2026-07-02T00:00:00.000Z');
    expect(londonDay(new Date('2026-12-01T23:30:00Z'))).toBe('2026-12-01');
  });
  it('truncates to UTC midnight', () => {
    expect(startOfUtcDay(new Date('2026-09-17T15:04:05Z')).toISOString()).toBe('2026-09-17T00:00:00.000Z');
  });
});

describe('addCalendarMonths', () => {
  it('keeps the day and time when the month has that day', () => {
    expect(add('2026-01-15T09:30:00Z', 12)).toBe('2027-01-15T09:30:00.000Z');
    expect(add('2026-01-15T09:30:00Z', -2)).toBe('2025-11-15T09:30:00.000Z');
  });
  it('clamps to the last day of a shorter month', () => {
    expect(add('2026-08-31T00:00:00Z', 6)).toBe('2027-02-28T00:00:00.000Z');
    expect(add('2028-02-29T00:00:00Z', 12)).toBe('2029-02-28T00:00:00.000Z');
    expect(add('2026-05-31T00:00:00Z', -1)).toBe('2026-04-30T00:00:00.000Z');
  });
  it('does not change its input', () => {
    const d = new Date('2026-08-31T00:00:00Z');
    addCalendarMonths(d, 6);
    expect(d.toISOString()).toBe('2026-08-31T00:00:00.000Z');
  });
});
