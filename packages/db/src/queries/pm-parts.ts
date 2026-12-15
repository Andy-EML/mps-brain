import {
  PART_COLOURS,
  PART_KINDS,
  classifyPart,
  isColourPart,
  londonDay,
  parsePartsAlarm,
  type PartAlarmLevel,
  type PartColour,
  type PartKind,
} from '@mps/core';
import type { Visit } from './pm-due';

/** `${part}:${colour ?? ''}`: one wear part (a drum or developer per colour). */
export type PartKey = string;

export const partKey = (part: PartKind, colour: PartColour | null): PartKey => `${part}:${colour ?? ''}`;

const SEVERITY: Record<PartAlarmLevel, number> = { end: 3, near_end: 2, predicted: 1 };

/**
 * The latest alarm: the current life cycle's state (a 1st call or prediction after an end means the
 * part was replaced since), the most severe among alarms at the same instant.
 */
export function latestPartAlarm(alarms: { level: PartAlarmLevel; at: Date }[]): { level: PartAlarmLevel; at: Date } | null {
  let best: { level: PartAlarmLevel; at: Date } | null = null;
  for (const a of alarms) {
    if (!best || a.at > best.at || (a.at.getTime() === best.at.getTime() && SEVERITY[a.level] > SEVERITY[best.level])) best = a;
  }
  return best;
}

/** Newest fit per part + colour (visits newest first). */
export function newestFits(visits: Visit[], isColour: boolean): Map<PartKey, Visit> {
  const fits = new Map<PartKey, Visit>();
  for (const v of visits) {
    for (const u of v.units) {
      for (const p of u.parts) {
        const c = classifyPart(p.description, isColour);
        if (!c) continue;
        const colours: (PartColour | null)[] = isColourPart(c.part) ? c.colours : [null];
        for (const colour of colours) {
          const key = partKey(c.part, colour);
          if (!fits.has(key)) fits.set(key, v);
        }
      }
    }
  }
  return fits;
}

export interface PartFlag {
  part: PartKind;
  colour: PartColour | null;
  alarmAt: Date;
}

export interface OpenPartDismissal {
  id: number;
  part: PartKind;
  colour: PartColour | null;
  createdAt: Date;
}

const rank = (f: PartFlag) => PART_KINDS.indexOf(f.part) * 10 + (f.colour === null ? 0 : PART_COLOURS.indexOf(f.colour));

/**
 * Parts due on one machine: a part whose latest DRMS alarm is an end-of-life (2nd Call) and which
 * has not been fitted on or after the alarm's London day. An open dismissal hides a due part; a fit
 * on or after the dismissal's day, or a later 1st Call / prediction (a new cycle), closes it (`fittedDismissalIds`).
 */
export function evaluatePartsDue(input: {
  alarms: { description: string | null; at: Date }[];
  fits: Map<PartKey, Visit>;
  dismissals: OpenPartDismissal[];
}): { due: PartFlag[]; dismissed: (OpenPartDismissal & { alarmAt: Date })[]; fittedDismissalIds: number[] } {
  const byKey = new Map<PartKey, { part: PartKind; colour: PartColour | null; list: { level: PartAlarmLevel; at: Date }[] }>();
  for (const a of input.alarms) {
    const p = parsePartsAlarm(a.description);
    if (!p) continue;
    const key = partKey(p.part, p.colour);
    const e = byKey.get(key) ?? { part: p.part, colour: p.colour, list: [] };
    e.list.push({ level: p.level, at: a.at });
    byKey.set(key, e);
  }

  const dueByKey = new Map<PartKey, PartFlag>();
  for (const [key, e] of byKey) {
    const latest = latestPartAlarm(e.list);
    if (!latest || latest.level !== 'end') continue;
    const fit = input.fits.get(key);
    if (fit && fit.day >= londonDay(latest.at)) continue;
    dueByKey.set(key, { part: e.part, colour: e.colour, alarmAt: latest.at });
  }

  const fittedDismissalIds: number[] = [];
  const hidden = new Map<PartKey, OpenPartDismissal & { alarmAt: Date }>();
  for (const d of input.dismissals) {
    const key = partKey(d.part, d.colour);
    const fit = input.fits.get(key);
    if (fit && fit.day >= londonDay(d.createdAt)) {
      fittedDismissalIds.push(d.id);
      continue;
    }
    // A 1st Call or prediction after the dismissal means the part was replaced and is in a new cycle, even
    // when no fit shows in Vantage: the dismissal was for the old one and must not hide the next 2nd Call.
    if (byKey.get(key)?.list.some((x) => x.level !== 'end' && x.at > d.createdAt)) {
      fittedDismissalIds.push(d.id);
      continue;
    }
    const flag = dueByKey.get(key);
    if (!flag) continue;
    const prev = hidden.get(key);
    if (!prev || d.createdAt > prev.createdAt) hidden.set(key, { ...d, alarmAt: flag.alarmAt });
  }

  const due = [...dueByKey.entries()].filter(([k]) => !hidden.has(k)).map(([, f]) => f).sort((a, b) => rank(a) - rank(b));
  return { due, dismissed: [...hidden.values()], fittedDismissalIds };
}
