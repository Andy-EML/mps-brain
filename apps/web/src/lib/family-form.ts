import { PART_LIFE_KEYS, REPLENISH_COLOURS, type PartLives, type ReplenishColour } from '@mps/core';
import { SiteStockError, type SaveFamilyArgs, type SiteStockErrorCode } from '@mps/db/queries';
import { familyCarries, parseModels } from './family-fields';

/**
 * Turns the cartridge-family dialog's form into `saveFamily` arguments (all but `userId`, which
 * the action takes from the session). The dialog posts:
 *
 * - `id` (absent for a new family), `name`, `kind` = `colour` | `mono`, `notes`;
 * - one `model` per chip, plus `modelsText` — whatever is still typed in the box, which may be a
 *   pasted list (comma, semicolon or newline separated);
 * - `yield-<consumable>` for each consumable: blank for "not known", otherwise whole pages;
 * - `pmInterval`: pages between preventive-maintenance visits for this family; blank uses the
 *   global interval from `/settings/pm`. Saved separately (`setFamilyPmInterval`), so it rides
 *   alongside the `saveFamily` arguments as `pmIntervalPages`;
 * - `life-<key>` for each rated part life (drumK, drumCmy, developerK, developerCmy, transferBelt,
 *   transferRoller, fuser): blank for "not known", otherwise whole pages. Saved separately
 *   (`setFamilyPartLives`), so they ride alongside as `partLives`;
 * - per-model overrides of those lives: for row `<i>`, a hidden `model-life-<i>-model` and
 *   `model-life-<i>-<key>` for each key, blank for "use the family figure". Saved separately
 *   (`setModelPartLives`), so they ride alongside as `modelPartLives`.
 *
 * Pure. Throws `SiteStockError` with the queries' own codes, so the action handles both alike;
 * `saveFamily` validates again.
 */

/** Blank is "not known"; otherwise a whole number of pages, 1 or more, written as plain digits. */
export function parseYield(raw: string): number | null {
  const text = raw.trim().replace(/[,\s]/g, '');
  if (text === '') return null;
  if (!/^\d{1,9}$/.test(text) || Number(text) < 1) {
    throw new SiteStockError('A rated yield is a whole number of pages, 1 or more.', 'bad_value');
  }
  return Number(text);
}

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The posted `id`: undefined for a new family; a stale or crafted one is `not_found`. */
export function parseFamilyId(formData: FormData): number | undefined {
  const raw = text(formData, 'id');
  if (raw === '') return undefined;
  if (!/^\d{1,9}$/.test(raw)) throw new SiteStockError('That family no longer exists.', 'not_found');
  return Number(raw);
}

/** Blank is "use the global interval"; otherwise whole pages, 1 or more (`120,000` is fine). */
export function parsePmInterval(raw: string): number | null {
  const text = raw.trim().replace(/[,\s]/g, '');
  if (text === '') return null;
  if (!/^\d{1,9}$/.test(text) || Number(text) < 1) {
    throw new SiteStockError('A PM interval is a whole number of pages, 1 or more.', 'bad_value');
  }
  return Number(text);
}

/** Blank is "not known"; otherwise whole pages, 1 or more (`120,000` is fine). */
export function parsePartLife(raw: string): number | null {
  const text = raw.trim().replace(/[,\s]/g, '');
  if (text === '') return null;
  if (!/^\d{1,9}$/.test(text) || Number(text) < 1) {
    throw new SiteStockError('A rated part life is a whole number of pages, 1 or more.', 'bad_value');
  }
  return Number(text);
}

export type ParsedFamilyForm = Omit<SaveFamilyArgs, 'userId' | 'now'> & {
  pmIntervalPages: number | null;
  partLives: PartLives;
  modelPartLives: { model: string; lives: PartLives }[];
};

/** Part lives from `<prefix><key>` fields; a mono family's colour drum and developer are cleared whatever was posted. */
function parseLives(formData: FormData, prefix: string, isColour: boolean): PartLives {
  const lives = {} as PartLives;
  for (const k of PART_LIFE_KEYS) {
    lives[k] = !isColour && (k === 'drumCmy' || k === 'developerCmy') ? null : parsePartLife(text(formData, `${prefix}${k}`));
  }
  return lives;
}

/** The per-model override rows, in posted order; a blank or repeated model name is skipped. */
function parseModelPartLives(formData: FormData, isColour: boolean): { model: string; lives: PartLives }[] {
  const rows: { index: number; model: string }[] = [];
  for (const key of new Set(formData.keys())) {
    const match = /^model-life-(\d{1,4})-model$/.exec(key);
    if (match) rows.push({ index: Number(match[1]), model: text(formData, key) });
  }
  rows.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const out: { model: string; lives: PartLives }[] = [];
  for (const { index, model } of rows) {
    if (model === '' || seen.has(model)) continue;
    seen.add(model);
    out.push({ model, lives: parseLives(formData, `model-life-${index}-`, isColour) });
  }
  return out;
}

export function parseFamilyForm(formData: FormData): ParsedFamilyForm {
  const isColour = text(formData, 'kind') !== 'mono';
  const chips = formData.getAll('model').filter((v): v is string => typeof v === 'string');
  const models = parseModels([...chips, text(formData, 'modelsText')].join('\n'));

  const ratedYield: Partial<Record<ReplenishColour, number | null>> = {};
  for (const c of REPLENISH_COLOURS) {
    // A mono family's cyan/magenta/yellow are cleared whatever the form says.
    ratedYield[c] = familyCarries(isColour, c) ? parseYield(text(formData, `yield-${c}`)) : null;
  }

  // A mono family has no colour drums or developers, so those lives are cleared whatever the form says.
  const partLives = parseLives(formData, 'life-', isColour);
  const modelPartLives = parseModelPartLives(formData, isColour);

  const id = parseFamilyId(formData);
  return {
    ...(id === undefined ? {} : { id }),
    name: text(formData, 'name'),
    isColour,
    models,
    ratedYield,
    notes: text(formData, 'notes'),
    pmIntervalPages: parsePmInterval(text(formData, 'pmInterval')),
    partLives,
    modelPartLives,
  };
}

const FAMILY_ERRORS: Record<SiteStockErrorCode, string> = {
  not_found: 'That family no longer exists. Refresh the page and try again.',
  bad_value: 'Check the form: a family needs a name, and a rated yield, part life or PM interval is a whole number of pages, 1 or more.',
  duplicate: 'Another family already has that name, or one of those models already belongs to another family.',
  in_use: 'Shelves still use this family. Delete them first; to make it mono, set their cyan, magenta and yellow to 0 first.',
  empty: 'Nothing was changed.',
};

/** `?error=<code>` as a sentence; looked up, so a crafted link cannot put text on the page. */
export function familyErrorMessage(code: string): string {
  return (FAMILY_ERRORS as Record<string, string>)[code] ?? 'The family was not saved. Refresh the page and try again.';
}
