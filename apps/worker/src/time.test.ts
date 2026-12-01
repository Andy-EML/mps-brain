import { describe, expect, it } from 'vitest';
import { hourIn, isSundayIn, startOfUtcDay } from './time';

describe('time helpers', () => {
  it('detects Sunday in the given zone', () => {
    // 23:30 UTC Saturday = 00:30 BST Sunday
    expect(isSundayIn('Europe/London', new Date('2026-09-19T23:30:00Z'))).toBe(true);
    expect(isSundayIn('UTC', new Date('2026-09-19T23:30:00Z'))).toBe(false);
  });
  it('truncates to UTC midnight', () => {
    expect(startOfUtcDay(new Date('2026-09-17T15:04:05Z')).toISOString()).toBe('2026-09-17T00:00:00.000Z');
  });
  it('gives the local hour of day in the zone', () => {
    // 01:30 UTC in summer = 02:30 BST; in winter London equals UTC; midnight is 0, not 24
    expect(hourIn('Europe/London', new Date('2026-07-01T01:30:00Z'))).toBe(2);
    expect(hourIn('Europe/London', new Date('2026-12-01T03:59:00Z'))).toBe(3);
    expect(hourIn('Europe/London', new Date('2026-12-01T00:05:00Z'))).toBe(0);
  });
});
