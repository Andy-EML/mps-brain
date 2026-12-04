import type { ServiceCall, ServiceCallPart } from '@mps/db/queries';

/**
 * Pure view helpers for the device page's *Service calls* card (`ServiceCallsCard`).
 */

/** The sync window behind the card's empty state. */
export const SERVICE_CALL_MONTHS = 36;

/** Characters on one line of the fault / action column, roughly (13px text in a column about 420px wide). */
const LINE_CHARS = 65;
/** Lines each text shows before *Show more*. */
export const CLAMP_LINES = 2;

/** `58 min`, `1 h 19 min`, `2 h`; an em dash when Vantage booked no time. */
export function callHoursText(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours <= 0) return '—';
  const minutes = Math.max(1, Math.round(hours * 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** `Black IU ×3, Fuser unit ×1` (no `×` when Vantage sent no quantity); null when no parts were fitted. */
export function callPartsText(parts: ServiceCallPart[]): string | null {
  if (parts.length === 0) return null;
  return parts.map((p) => (p.quantity === null ? p.description : `${p.description} ×${p.quantity}`)).join(', ');
}

/** The chip on a call: its category type (Field, Helpdesk, …), else its category name. */
export function callCategoryLabel(call: Pick<ServiceCall, 'categoryType' | 'categoryName'>): string | null {
  return call.categoryType?.trim() || call.categoryName?.trim() || null;
}

/** Roughly how many lines a text wraps to in the fault / action column (each line break starts a new line). */
export function estimatedLines(text: string): number {
  return text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / LINE_CHARS)), 0);
}

/** True when the fault or the action may run past {@link CLAMP_LINES} lines, so the row needs *Show more*. */
export function callNeedsExpand(call: Pick<ServiceCall, 'fault' | 'action'>): boolean {
  return [call.fault, call.action].some((t) => !!t && estimatedLines(t) > CLAMP_LINES);
}
