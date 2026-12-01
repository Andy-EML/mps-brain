# Per-model part lives (short design) — APPROVED 2026-12-01

## Why
KM service manuals give different drum (and fuser) lives for models inside one cartridge family
(e.g. C450i family: Drum K 225k / 225k / 170k by model). Family-level `life_*` columns on
`cartridge_families` (migration 0025) can only hold one figure, so parts status is wrong for some models.

## Goal / non-goals
- Goal: a part life can be set per model; it wins over the family figure, which stays the fallback.
- All seven life fields (drum K/CMY, developer K/CMY, transfer belt, transfer roller, fuser), not just drums
  (user: "ok for the drums/fusers etc").
- Non-goal: changing how parts status is computed beyond picking the life figure. No Vantage/DRMS writes.
- Loading the figures from docs/research/2026-11-27-service-manual-part-lives.md waits until the user
  has sent the last service manual pages.

## Approaches
1. New table `model_part_lives` (model key + the seven nullable life columns). **Picked**: mirrors the
   family columns, simple fallback per field, easy to edit and to seed. (Not columns on
   `cartridge_family_models`: `saveFamily` deletes and re-inserts those rows, which would wipe overrides.)
2. JSON column of overrides on `cartridge_families` — rejected: harder to validate, query and edit per model.
3. Separate family per model — rejected: breaks toner families/shelves, which are shared across models.

## Design
- Table `model_part_lives`: `model` (text PK, same normalised model string the family matcher uses),
  seven nullable integer `life_*` columns, `updated_at`. Migration 0029.
- Lookup: for each life field, model row value ?? family value ?? null. Applied wherever family lives are
  read today (device-parts.ts, pm-queries.ts, site-stock.ts).
- Settings: the family edit screen lists the family's models, each with optional inputs for the seven
  lives (blank = use family). Saved through the existing family settings action pattern.
- Builder's calls: exact model-key normalisation (reuse the family matcher's), UI layout details, tests.
</content>
</invoke>
