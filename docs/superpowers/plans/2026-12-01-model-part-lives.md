# Per-model Part Lives Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let any of the seven rated part lives be set per model, overriding the cartridge family's figure.

**Architecture:** New table `model_part_lives` keyed by model text (NOT columns on `cartridge_family_models`: `saveFamily` deletes and re-inserts those rows on every family save, which would wipe overrides). A pure core helper merges model ?? family per field; `getDeviceParts` uses it. Family edit dialog gets a per-model override section.

**Tech Stack:** TypeScript, drizzle-orm + drizzle-kit (Postgres 17), Next.js 16 app router, vitest.

**Spec:** docs/superpowers/specs/2026-12-01-model-part-lives-design.md

## Global Constraints
- Migration number 0029 (DB has 0000–0028). Generate with `npm run generate -w @mps/db`; never hand-edit the journal.
- A life is a whole number of pages >= 1, or null (= use family). Same rule and error code as `setFamilyPartLives` (`SettingsError`, `'invalid_part_life'`).
- Model key = the exact string stored in `cartridge_family_models.model` (same string `getDeviceParts` matches with).
- No Vantage or DRMS writes. Commit per task on feat/site-stock (never push).
- Run only the targeted test files, with `--maxWorkers=2` (the full suite maxes the CPU on this PC).
- Worker applies migrations on boot: restart the worker (`scripts/mps.ps1 restart -Only worker`) BEFORE any web code that queries the new table is built/served.

## Review Focus
- Model override set but family figure null → model figure used (test in Task 1).
- Override cleared (all blank) → row removed, family figure used again (Task 1).
- Family saved/edited after overrides exist → overrides survive (Task 1, saveFamily round trip).
- Model removed from a family → its override row stays harmlessly; dialog only shows current models (Task 2).
- Blank / "0" / "12.5" / "abc" inputs in the dialog → blank = null, others rejected with the existing message (Task 2 form-parse test).

---

### Task 1: Table, merge helper, queries, device parts

**Files:**
- Modify: `packages/db/src/schema.ts` (after `cartridgeFamilyModels`, ~line 747)
- Create: `packages/db/drizzle/0029_*.sql` + snapshot (generated)
- Modify: `packages/core/src/parts.ts` (next to `PartLives`, ~line 120)
- Modify: `packages/db/src/queries/pm-queries.ts` (next to `setFamilyPartLives`)
- Modify: `packages/db/src/queries/device-parts.ts:166-186`
- Modify: `packages/db/src/queries/site-stock.ts` (family list, ~line 330-355)
- Tests: `packages/core/src/parts.test.ts`, `packages/db/src/queries/device-parts.test.ts`, the existing pm-queries / site-stock test files

**Interfaces:**
- Produces (core): `mergePartLives(family: PartLives | null, model: Partial<PartLives> | null): PartLives` — per key: model value if non-null, else family value, else null.
- Produces (schema): `modelPartLives = pgTable('model_part_lives', { model: text PK, lifeDrumK … lifeFuser: integer nullable (same 7 names as cartridge_families), updatedAt: timestamptz not null default now })`.
- Produces (db): `setModelPartLives(db, model: string, lives: Partial<PartLives>, userId: number | null = null): Promise<void>` — upsert; missing key = unchanged, null clears; deletes the row when all seven end up null; audit action `'model.part_lives'` when userId given (mirror setFamilyPartLives).
- Produces (db): family list rows (site-stock.ts) gain `modelPartLives: Record<string, PartLives>` — only models in that family that have a row.

- [ ] Step 1: Failing core tests `mergePartLives`: model wins (`{drumK: 170000}` over family 225000 → 170000); model null falls back to family; both null → null; family null + model value → model value.
- [ ] Step 2: Implement `mergePartLives`, export from core index; tests pass.
- [ ] Step 3: Schema + `npm run generate -w @mps/db`; check the SQL creates only `model_part_lives`.
- [ ] Step 4: Failing db tests: `setModelPartLives` rejects 0 and 12.5 (`invalid_part_life`); upsert then partial update keeps other keys; all-null deletes the row; `getDeviceParts` for a device whose model has a `drumK` override returns the override and the family value for the rest; override survives a `saveFamily` re-save of the same family.
- [ ] Step 5: Implement; use `mergePartLives` in device-parts.ts (family lives stay the base; a model override with no family still yields lives). Add `modelPartLives` to the family list query.
- [ ] Step 6: `npx vitest run packages/core/src/parts.test.ts packages/db/src/queries/device-parts.test.ts` + the touched pm-queries/site-stock test files → PASS; `npm run typecheck` → 0.

### Task 2: Family dialog per-model overrides (UI)

**Files:**
- Modify: `apps/web/src/components/family-dialogs.tsx` (part lives section ~line 330-350)
- Modify: `apps/web/src/lib/family-form.ts` (+ its test)
- Modify: `apps/web/src/app/(app)/settings/cartridge-families/actions.ts:30-40`
- Modify: `apps/web/src/app/(app)/settings/cartridge-families/page.tsx:117-120` (summary text)

**Interfaces:**
- Consumes: `setModelPartLives`, family row `modelPartLives` (Task 1).
- Produces: form field names `model-life-<index>-<key>` plus hidden `model-life-<index>-model`; `parseFamilyForm` returns `modelPartLives: { model: string; lives: PartLives }[]` (blank → null).

- [ ] Step 1: Failing family-form tests: blank inputs → all-null lives for that model; "170000" parsed; "0"/"12.5"/"abc" throw the existing part-life error.
- [ ] Step 2: Implement parse; action calls `setModelPartLives` for each listed model (only models currently in the edited family) after `setFamilyPartLives`.
- [ ] Step 3: Dialog: under the family part lives, a collapsed "Different for some models" section; one row per model in the family, seven compact inputs, placeholder = family figure, blank = use family. Existing family only (a new family has no saved models: show nothing).
- [ ] Step 4: Page summary: "Part lives set: n of 7" plus ", m model overrides" when any.
- [ ] Step 5: `npx vitest run apps/web/src/lib/family-form.test.ts` → PASS; `npm run typecheck` → 0; `npm run lint` → only the 3 known .superpowers scratch errors.

### Task 3: Verify live

- [ ] Step 1: `scripts/mps.ps1 restart -Only worker`; worker log shows `[worker] ready`; `\d model_part_lives` exists.
- [ ] Step 2: `scripts/mps.ps1 build` then restart web; /settings/cartridge-families returns 200.
- [ ] Step 3: Hand to user for click-through; then commit (controller) and push on user OK.
