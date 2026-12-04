import { describe, expect, it } from 'vitest';
import { callCategoryLabel, callHoursText, callNeedsExpand, callPartsText, estimatedLines } from './service-calls';

describe('callHoursText', () => {
  it('reads minutes under an hour and hours with minutes above', () => {
    expect(callHoursText(0.98)).toBe('59 min');
    expect(callHoursText(0.001)).toBe('1 min');
    expect(callHoursText(1.3166)).toBe('1 h 19 min');
    expect(callHoursText(2)).toBe('2 h');
  });

  it('shows an em dash for no time', () => {
    expect(callHoursText(null)).toBe('—');
    expect(callHoursText(0)).toBe('—');
    expect(callHoursText(Number.NaN)).toBe('—');
  });
});

describe('callPartsText', () => {
  it('lists parts with their quantities, leaving out an unknown one', () => {
    expect(
      callPartsText([
        { partNumber: 'IU1', description: 'Black IU', quantity: 3 },
        { partNumber: null, description: 'Fuser unit', quantity: null },
      ]),
    ).toBe('Black IU ×3, Fuser unit');
    expect(callPartsText([])).toBeNull();
  });
});

describe('callCategoryLabel', () => {
  it('prefers the category type, falling back to the name', () => {
    expect(callCategoryLabel({ categoryType: 'Field', categoryName: 'Callout' })).toBe('Field');
    expect(callCategoryLabel({ categoryType: ' ', categoryName: 'Callout' })).toBe('Callout');
    expect(callCategoryLabel({ categoryType: null, categoryName: null })).toBeNull();
  });
});

describe('callNeedsExpand', () => {
  it('is false for short notes and true once either may pass two lines', () => {
    expect(callNeedsExpand({ fault: 'Jamming', action: 'Cleared jam' })).toBe(false);
    expect(callNeedsExpand({ fault: null, action: null })).toBe(false);
    expect(callNeedsExpand({ fault: 'x'.repeat(131), action: null })).toBe(true);
    expect(callNeedsExpand({ fault: 'Noisy', action: 'Ordered fuser\n\nFitted fuser' })).toBe(true);
  });

  it('counts each line break as a new line', () => {
    expect(estimatedLines('a\nb')).toBe(2);
    expect(estimatedLines('x'.repeat(70))).toBe(2);
  });
});
