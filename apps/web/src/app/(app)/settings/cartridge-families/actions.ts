'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { inArray } from 'drizzle-orm';
import { PART_LIFE_KEYS } from '@mps/core';
import { modelPartLives as modelPartLivesTable } from '@mps/db';
import {
  SettingsError,
  SiteStockError,
  deleteFamily,
  modelRowToLives,
  saveFamily,
  setFamilyPartLives,
  setFamilyPmInterval,
  setModelPartLives,
} from '@mps/db/queries';
import { requireUser } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { parseFamilyForm, parseFamilyId } from '@/lib/family-form';

/**
 * `/settings/cartridge-families`: add, edit and delete a cartridge family. Every action calls
 * `requireUser()` first — an action is a public POST endpoint — and takes the user id from the
 * session, never the form. The query functions validate again and write the audit row.
 *
 * A `SiteStockError` comes back as `?error=<code>&errorFor=<dialog>`: the page turns the code into
 * a sentence and shows it inside the dialog it came from (`add`, `family-<id>` or `delete-<id>`),
 * which stays open, or above the table when that dialog is gone.
 */

const PAGE = '/settings/cartridge-families';

function fail(code: string, dialog: string): never {
  redirect(`${PAGE}?error=${encodeURIComponent(code)}&errorFor=${encodeURIComponent(dialog)}`);
}

/**
 * *Add family* and a row's *Edit*: the same form, with `id` for an edit. The optional PM interval
 * and rated part lives are saved after the family (they need the new family's id); blank clears them.
 * Per-model overrides are then written only for models now in this family, and only when they
 * changed, so an untouched row neither churns nor audits; all blank clears a model's override.
 */
export async function saveFamilyAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  let dialog = 'add';
  try {
    const { pmIntervalPages, partLives, modelPartLives, ...args } = parseFamilyForm(formData);
    if (args.id !== undefined) dialog = `family-${args.id}`;
    const db = getDb();
    const { familyId } = await saveFamily(db, { ...args, userId: user.userId });
    await setFamilyPmInterval(db, familyId, pmIntervalPages);
    await setFamilyPartLives(db, familyId, partLives, user.userId);
    const inFamily = new Set(args.models.map((m) => m.trim()));
    const overrides = modelPartLives.filter((o) => inFamily.has(o.model));
    if (overrides.length > 0) {
      const saved = await db
        .select()
        .from(modelPartLivesTable)
        .where(
          inArray(
            modelPartLivesTable.model,
            overrides.map((o) => o.model),
          ),
        );
      const savedBy = new Map(saved.map((r) => [r.model, modelRowToLives(r)]));
      for (const { model, lives } of overrides) {
        const before = savedBy.get(model);
        const same = before
          ? PART_LIFE_KEYS.every((k) => before[k] === lives[k])
          : PART_LIFE_KEYS.every((k) => lives[k] === null);
        if (!same) await setModelPartLives(db, model, lives, user.userId);
      }
    }
  } catch (err) {
    if (err instanceof SiteStockError) fail(err.code, dialog);
    if (err instanceof SettingsError) fail('bad_value', dialog);
    throw err;
  }
  revalidatePath(PAGE);
  revalidatePath('/pm');
}

/** A row's *Delete*, offered only for a family no shelf uses; `deleteFamily` checks again. */
export async function deleteFamilyAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  let dialog = 'delete';
  try {
    const id = parseFamilyId(formData);
    if (id === undefined) throw new SiteStockError('That family no longer exists.', 'not_found');
    dialog = `delete-${id}`;
    await deleteFamily(getDb(), { id, userId: user.userId });
  } catch (err) {
    if (err instanceof SiteStockError) fail(err.code, dialog);
    throw err;
  }
  revalidatePath(PAGE);
}
