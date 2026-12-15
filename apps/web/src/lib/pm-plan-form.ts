import { SettingsError } from '@mps/db/queries';
import { formTextOrNull } from './form-data';

/**
 * The `/pm` row's planner forms (Priority star, When in area / Back to Due, Add to plan, Mark as
 * ours) as one shape. Pure. Fields: `vantageEquipmentId` (required, `^\d{1,10}$`, at least 1), `on`
 * (`'true'` / `'false'`, for the toggles) and `vantageCustomerId` (for Mark as ours). A refusal
 * throws `SettingsError('invalid_pm_action')`, the code the other `/pm` forms use.
 */

export interface PlanForm {
  vantageEquipmentId: number;
  /** The toggle's new state; null when the form has no `on` field. */
  on: boolean | null;
  /** The site, for Mark as ours; null when the form has none. */
  vantageCustomerId: number | null;
}

/** Refuses a PM row or planner form. */
export function badPmForm(): never {
  throw new SettingsError('That PM action is not valid — check the form and try again.', 'invalid_pm_action');
}

/** A posted row id: digits only, at least 1. */
export function pmFormId(raw: string | null): number {
  if (raw === null || !/^\d{1,10}$/.test(raw) || Number(raw) < 1) badPmForm();
  return Number(raw);
}

export function parsePlanForm(formData: FormData): PlanForm {
  const vantageEquipmentId = pmFormId(formTextOrNull(formData, 'vantageEquipmentId'));
  const onRaw = formTextOrNull(formData, 'on');
  if (onRaw !== null && onRaw !== 'true' && onRaw !== 'false') badPmForm();
  const customerRaw = formTextOrNull(formData, 'vantageCustomerId');
  return {
    vantageEquipmentId,
    on: onRaw === null ? null : onRaw === 'true',
    vantageCustomerId: customerRaw === null ? null : pmFormId(customerRaw),
  };
}
