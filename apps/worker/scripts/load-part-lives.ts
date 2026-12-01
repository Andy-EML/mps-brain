/**
 * One-off: loads rated part lives from KM service manuals
 * (docs/research/2026-11-27-service-manual-part-lives.md, figures approved by the user 2026-12-01)
 * into each cartridge family, plus per-model overrides where a model differs from its family.
 *
 * Europe figures. An imaging unit (drum + developer in one) goes in the drum field with the developer
 * left blank. ineo+ models take the figures of the bizhub model with the same number.
 *
 * Dry run by default; `--apply` writes through setFamilyPartLives / setModelPartLives (audit rows,
 * userId null). App database only: nothing is written to Vantage or DRMS.
 *
 * Usage:
 *   cd apps/worker && npx tsx --env-file=../../.env scripts/load-part-lives.ts            # dry run
 *   cd apps/worker && npx tsx --env-file=../../.env scripts/load-part-lives.ts --apply
 */
import { eq } from 'drizzle-orm';
import { createDb, cartridgeFamilies, cartridgeFamilyModels, type Db } from '@mps/db';
import { setFamilyPartLives, setModelPartLives } from '@mps/db/queries';
import type { PartLives } from '@mps/core';

type Lives = Partial<PartLives>;

interface FamilyLives {
  /** Matches the family name (case-insensitive). */
  family: RegExp;
  lives: PartLives;
  overrides: { models: RegExp; lives: Lives }[];
}

const k = (n: number) => n * 1000;
const colour = (drumK: number, drumCmy: number, dev: number | null, belt: number, roller: number, fuser: number): PartLives => ({
  drumK: k(drumK),
  drumCmy: k(drumCmy),
  developerK: dev === null ? null : k(dev),
  developerCmy: dev === null ? null : k(dev),
  transferBelt: k(belt),
  transferRoller: k(roller),
  fuser: k(fuser),
});
const mono = (drumK: number, devK: number | null, belt: number, roller: number, fuser: number): PartLives => ({
  drumK: k(drumK),
  drumCmy: null,
  developerK: devK === null ? null : k(devK),
  developerCmy: null,
  transferBelt: k(belt),
  transferRoller: k(roller),
  fuser: k(fuser),
});

export const PLAN: FamilyLives[] = [
  {
    family: /^C250i \/ C251i \/ C300i/i,
    lives: colour(225, 105, 1000, 330, 330, 800),
    overrides: [
      { models: /(C30[01]i|ineo\+300i)$/i, lives: { drumCmy: k(90) } },
      { models: /(C25[01]i|ineo\+250i)$/i, lives: { drumK: k(170), drumCmy: k(65) } },
    ],
  },
  {
    family: /^C450i \/ C451i/i,
    lives: colour(240, 165, 1000, 330, 1000, 1000),
    overrides: [
      { models: /(C55[01]i|ineo\+55[01]i)$/i, lives: { drumCmy: k(160) } },
      { models: /(C45[01]i|ineo\+45[01]i)$/i, lives: { drumCmy: k(155), fuser: k(800) } },
    ],
  },
  { family: /^C750i \/ C751i$/i, lives: colour(240, 165, 1000, 330, 1000, 800), overrides: [] },
  {
    family: /^C257i$/i,
    lives: { ...colour(102, 87, null, 300, 300, 500), developerK: k(600) },
    overrides: [],
  },
  {
    family: /^C3300i \/ C3301i/i,
    lives: colour(154, 56, null, 154, 154, 400),
    overrides: [
      { models: /(C332[01]i|ineo\+3320i)$/i, lives: { drumK: k(155), transferBelt: k(155), transferRoller: k(155) } },
      { models: /(C335[01]i|ineo\+3350i|ineo\+3351)$/i, lives: { drumK: k(159), transferBelt: k(159), transferRoller: k(159) } },
      { models: /C405[01]i$/i, lives: { drumK: k(168), drumCmy: k(55), transferBelt: k(168), transferRoller: k(168) } },
      { models: /C400[01]i$/i, lives: { drumK: k(161), drumCmy: k(55), transferBelt: k(161), transferRoller: k(161) } },
    ],
  },
  {
    family: /^C458 \/ C558 \/ C658$/i,
    lives: colour(135, 100, 600, 300, 300, 600),
    overrides: [
      { models: /(C558|ineo\+558)$/i, lives: { drumK: k(140), fuser: k(1200) } },
      { models: /(C658|ineo\+658)$/i, lives: { drumK: k(150), drumCmy: k(105), fuser: k(1200) } },
    ],
  },
  {
    family: /^C224e \/ C284e \/ C364e$/i,
    lives: colour(120, 90, 600, 300, 300, 600),
    overrides: [
      { models: /(C284e|ineo\+284e)$/i, lives: { drumCmy: k(75), transferBelt: k(280), transferRoller: k(280) } },
      { models: /(C224e|ineo\+224e)$/i, lives: { drumK: k(70), drumCmy: k(55), transferBelt: k(225), transferRoller: k(225) } },
    ],
  },
  {
    family: /C258.*C308.*C368|C368.*C308.*C258/i,
    lives: colour(120, 90, 600, 300, 300, 600),
    overrides: [
      { models: /308$/i, lives: { drumCmy: k(75) } },
      { models: /258$/i, lives: { drumK: k(90), drumCmy: k(55) } },
    ],
  },
  { family: /^C3351 \/ C3851$/i, lives: colour(50, 30, null, 120, 120, 105), overrides: [] },
  { family: /^4050i \/ 4051i$/i, lives: mono(177, null, 177, 177, 400), overrides: [] },
  { family: /^4700i \/ 4701i$/i, lives: mono(175, null, 175, 175, 400), overrides: [] },
  { family: /^751i$/i, lives: mono(260, 1000, 330, 1000, 520), overrides: [] },
  { family: /^300i \/ 301i$/i, lives: mono(245, 1000, 330, 330, 800), overrides: [] },
];

const fmt = (l: Lives) =>
  Object.entries(l)
    .map(([key, v]) => `${key} ${v === null ? '-' : `${(v as number) / 1000}k`}`)
    .join(', ');

async function run(db: Db, apply: boolean): Promise<void> {
  const fams = await db.select({ id: cartridgeFamilies.id, name: cartridgeFamilies.name }).from(cartridgeFamilies);
  for (const p of PLAN) {
    const matches = fams.filter((f) => p.family.test(f.name));
    if (matches.length !== 1) {
      console.log(`! ${p.family}: ${matches.length === 0 ? 'no family found, skipped' : `matches ${matches.length} families, skipped`}`);
      continue;
    }
    const fam = matches[0]!;
    const models = (
      await db.select({ model: cartridgeFamilyModels.model }).from(cartridgeFamilyModels).where(eq(cartridgeFamilyModels.familyId, fam.id))
    ).map((m) => m.model);
    console.log(`\n${fam.name}: ${fmt(p.lives)}`);
    if (apply) await setFamilyPartLives(db, fam.id, p.lives, null);
    for (const o of p.overrides) {
      const hit = models.filter((m) => o.models.test(m));
      if (hit.length === 0) console.log(`  ! no model matches ${o.models}`);
      for (const m of hit) {
        console.log(`  ${m}: ${fmt(o.lives)}`);
        if (apply) await setModelPartLives(db, m, o.lives, null);
      }
    }
    const plain = models.filter((m) => !p.overrides.some((o) => o.models.test(m)));
    if (plain.length) console.log(`  family figures: ${plain.join(', ')}`);
  }
  console.log(apply ? '\nWritten.' : '\nDry run, nothing written. Pass --apply to write.');
}

if (process.argv[1]?.endsWith('load-part-lives.ts')) {
  const { db, pool } = createDb(process.env.DATABASE_URL!);
  run(db, process.argv.includes('--apply'))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
