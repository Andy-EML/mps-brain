import { describe, expect, it } from 'vitest';
import type { Visit } from './pm-due';
import { evaluatePartsDue, partKey, type OpenPartDismissal } from './pm-parts';

const at = (iso: string) => new Date(iso);
const visit = (day: string): Visit => ({
  day,
  at: at(`${day}T09:00:00Z`),
  minutes: 60,
  displayMinutes: 60,
  isField: true,
  isPm: false,
  matchedParts: [],
  matchedKeywords: [],
  units: [],
});
const none = new Map<string, Visit>();
const alarm = (description: string, iso: string) => ({ description, at: at(iso) });
const run = (alarms: ReturnType<typeof alarm>[], fits = none, dismissals: OpenPartDismissal[] = []) =>
  evaluatePartsDue({ alarms, fits, dismissals });
const MAG = 'PartsLife(IU_M) 2nd Call';

describe('evaluatePartsDue', () => {
  it('flags a 2nd Call with no fit', () => {
    const r = run([alarm(MAG, '2026-07-01T10:00:00Z')]);
    expect(r.due).toEqual([{ part: 'drum', colour: 'M', alarmAt: at('2026-07-01T10:00:00Z') }]);
  });

  it('ignores 1st Call, prediction and toner filter', () => {
    const r = run([
      alarm('PartsLife(IU_K) 1st Call', '2026-07-01T10:00:00Z'),
      alarm('PartsLifePrediction(DC_Y) 1st Call', '2026-07-01T10:00:00Z'),
      alarm('Toner filter warning 2nd Call', '2026-07-01T10:00:00Z'),
    ]);
    expect(r.due).toEqual([]);
  });

  it('new cycle: 1st Call after 2nd Call is not flagged', () => {
    const r = run([alarm(MAG, '2026-07-01T10:00:00Z'), alarm('PartsLife(IU_M) 1st Call', '2026-08-01T10:00:00Z')]);
    expect(r.due).toEqual([]);
  });

  it('fit on the same London day clears', () => {
    const fits = new Map([[partKey('drum', 'M'), visit('2026-07-02')]]);
    expect(run([alarm(MAG, '2026-07-01T23:30:00Z')], fits).due).toEqual([]);
    const before = new Map([[partKey('drum', 'M'), visit('2026-07-01')]]);
    expect(run([alarm(MAG, '2026-07-02T10:00:00Z')], before).due).toHaveLength(1);
  });

  const dismissal: OpenPartDismissal = { id: 7, part: 'drum', colour: 'M', createdAt: at('2026-07-05T10:00:00Z') };

  it('open dismissal hides the part', () => {
    const r = run([alarm(MAG, '2026-07-01T10:00:00Z')], none, [dismissal]);
    expect(r.due).toEqual([]);
    expect(r.dismissed[0]!.id).toBe(7);
  });

  it('fit after dismissal closes it', () => {
    const fits = new Map([[partKey('drum', 'M'), visit('2026-07-10')]]);
    const r = run([alarm(MAG, '2026-07-01T10:00:00Z')], fits, [dismissal]);
    expect(r.fittedDismissalIds).toEqual([7]);
    expect(r.due).toEqual([]);
    const again = run([alarm(MAG, '2026-07-01T10:00:00Z'), alarm(MAG, '2026-08-01T10:00:00Z')], fits, [dismissal]);
    expect(again.fittedDismissalIds).toEqual([7]);
    expect(again.due).toHaveLength(1);
  });

  it('a dismissal ends when the part starts a new cycle, so its next 2nd Call shows', () => {
    // Dismissed after the 1 Jul 2nd Call; the part is then replaced (1st Call), and later reaches end of life again.
    const alarms = [alarm(MAG, '2026-07-01T10:00:00Z'), alarm('PartsLife(IU_M) 1st Call', '2026-09-01T10:00:00Z')];
    const afterNewCycle = run(alarms, none, [dismissal]);
    expect(afterNewCycle.fittedDismissalIds).toEqual([7]);
    const again = run([...alarms, alarm(MAG, '2026-11-01T10:00:00Z')], none, [dismissal]);
    expect(again.fittedDismissalIds).toEqual([7]);
    expect(again.due).toEqual([{ part: 'drum', colour: 'M', alarmAt: at('2026-11-01T10:00:00Z') }]);
    expect(again.dismissed).toEqual([]);
  });

  it('a 1st Call from before the dismissal does not end it', () => {
    const r = run([alarm('PartsLife(IU_M) 1st Call', '2026-06-01T10:00:00Z'), alarm(MAG, '2026-07-01T10:00:00Z')], none, [dismissal]);
    expect(r.fittedDismissalIds).toEqual([]);
    expect(r.dismissed.map((d) => d.id)).toEqual([7]);
  });

  it('one-per-machine parts have colour null', () => {
    const r = run([alarm('PartsLife(Fusing unit) 2nd Call', '2026-07-01T10:00:00Z')]);
    expect(r.due).toEqual([{ part: 'fuser', colour: null, alarmAt: at('2026-07-01T10:00:00Z') }]);
  });

  it('sorts by part then colour', () => {
    const r = run([
      alarm('PartsLife(IU_Y) 2nd Call', '2026-07-01T10:00:00Z'),
      alarm('PartsLife(Fusing unit) 2nd Call', '2026-07-01T10:00:00Z'),
      alarm('PartsLife(IU_K) 2nd Call', '2026-07-01T10:00:00Z'),
    ]);
    expect(r.due.map((f) => partKey(f.part, f.colour))).toEqual(['drum:K', 'drum:Y', 'fuser:']);
  });
});
