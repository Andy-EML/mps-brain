# PM Parts Due Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Machines with an uncleared DRMS `PartsLife(...) 2nd Call` alarm appear on the PM Due list and planner with a Parts reason, with per-part Dismiss/Undo.

**Architecture:** Read-time. `buildRows` (packages/db/src/queries/pm-queries.ts) loads parts alarms for all linked DRMS ids in one query, evaluates them per machine with a pure helper shared with device-parts.ts, subtracts open per-part dismissals (new table `pm_part_dismissals`), and puts `partsDue` / `partsDismissed` on `PmRow`. `inDefaultView` treats parts as due, so tabs, planner and CSV follow.

**Tech Stack:** TypeScript, drizzle-orm + Postgres 17, vitest, Next.js (app router, server actions).

**Spec:** `docs/superpowers/specs/2026-12-14-pm-parts-due-design.md`

## Global Constraints

- Only level `end` (`2nd Call`, per `parsePartsAlarm`) flags. `near_end`, `predicted`, toner filter warnings, jams: never.
- PM status / clock / interval logic unchanged. Parts is a reason, not a `PmStatus`.
- Cleared when the newest fit of that part+colour has London day >= alarm's London day (`londonDay` from `@mps/core`).
- Snooze/Never machine dismiss hides parts. **Serviced outside does NOT hide parts.**
- No Vantage writes, no worker job changes. Migration 0032 applied by worker restart; restart worker BEFORE web code that queries the table is loaded.
- Repo files are not prettier-formatted: never run `prettier --write`.
- Tests: run one file / one package at a time with `--maxWorkers=2` (full suite maxes the CPU).
- No commits of unrelated paths; commit per task on `feat/site-stock` (user approved build; pushes need a fresh OK).

## Review Focus

1. Machine with a 2nd Call alarm then a later 1st Call for the same part (new cycle) → not flagged.
2. Part fitted the same London day as the alarm (alarm 23:30 UTC in BST) → cleared.
3. Dismissed part, then part fitted, then a new 2nd Call → flagged again; dismissal closed `fitted`.
4. Serviced-outside reset machine with no parts alarm → still goes to Dismissed (unchanged behaviour); with a live 2nd Call → stays on Due.
5. Machine with no DRMS link, or a colour drum alarm on a machine whose model is unknown → no crash, no flag for unlinked; alarm colour used as-is.

Each has a test in the owning task (T1: 1, 2; T3: 3, 4, 5).

---

### Task 1: Pure parts-due evaluation (shared with Parts card)

**Files:**
- Create: `packages/db/src/queries/pm-parts.ts`, `packages/db/src/queries/pm-parts.test.ts`
- Modify: `packages/db/src/queries/device-parts.ts` (use the extracted helpers; behaviour unchanged), `packages/db/src/queries/index.ts` (export `./pm-parts`)

**Interfaces:**
- Produces (pm-parts.ts):
  - `export type PartKey = string` — `` `${part}:${colour ?? ''}` ``
  - `export function partKey(part: PartKind, colour: PartColour | null): PartKey`
  - `export function latestPartAlarm(alarms: { level: PartAlarmLevel; at: Date }[]): { level: PartAlarmLevel; at: Date } | null` — moved from device-parts.ts `latest()` (same tie rule: most severe at equal instant).
  - `export function newestFits(visits: Visit[], isColour: boolean): Map<PartKey, Visit>` — moved from device-parts.ts "Newest fit per part + colour" loop (visits newest first; `classifyPart`).
  - `export interface PartFlag { part: PartKind; colour: PartColour | null; alarmAt: Date }`
  - `export interface OpenPartDismissal { id: number; part: PartKind; colour: PartColour | null; createdAt: Date }`
  - `export function evaluatePartsDue(input: { alarms: { description: string | null; at: Date }[]; fits: Map<PartKey, Visit>; dismissals: OpenPartDismissal[] }): { due: PartFlag[]; dismissed: (OpenPartDismissal & { alarmAt: Date })[]; fittedDismissalIds: number[] }`
    - Group alarms via `parsePartsAlarm` (null → skip). Per key, `latestPartAlarm`; keep only `level === 'end'` and not cleared (fit day >= `londonDay(alarm.at)`).
    - A dismissal whose key has a fit with day >= `londonDay(createdAt)` → `fittedDismissalIds` (and it no longer hides anything).
    - Remaining open dismissal on a still-due key → moves that key from `due` to `dismissed`.
    - `due` sorted by `PART_KINDS` order then `PART_COLOURS` order.

- [ ] **Step 1: Write failing tests** in pm-parts.test.ts (build `Visit` fixtures the way device-parts.test.ts / pm-due tests do):
  - `flags a 2nd Call with no fit` → `due` = `[{ part:'drum', colour:'M', alarmAt }]` for `'PartsLife(IU_M) 2nd Call'`.
  - `ignores 1st Call, prediction and toner filter` → `due` empty for `'PartsLife(IU_K) 1st Call'`, `'PartsLifePrediction(DC_Y) 1st Call'`, `'Toner filter warning 2nd Call'`.
  - `new cycle: 1st Call after 2nd Call is not flagged` (Review Focus 1).
  - `fit on the same London day clears` — alarm `2026-07-01T23:30:00Z`, fit visit day `'2026-07-02'` → cleared (Review Focus 2); fit day `'2026-07-01'` with alarm `2026-07-02T10:00Z` → still due.
  - `open dismissal hides the part` → `due` empty, `dismissed[0].id === 7`.
  - `fit after dismissal closes it` → `fittedDismissalIds` = `[7]`, and with a newer 2nd Call after the fit → `due` has the part again.
  - `one-per-machine parts have colour null` for `'PartsLife(Fusing unit) 2nd Call'`.
- [ ] **Step 2: Run** `cd packages/db && npx vitest run src/queries/pm-parts.test.ts --maxWorkers=2` → FAIL (module missing).
- [ ] **Step 3: Implement** pm-parts.ts; switch device-parts.ts to `latestPartAlarm`, `newestFits`, `partKey` (delete its local copies).
- [ ] **Step 4: Run** pm-parts.test.ts and `src/queries/device-parts.test.ts` → PASS; `npx tsc --noEmit -p packages/db` → 0 errors.
- [ ] **Step 5: Commit** `feat(db): pure parts-due evaluation shared with parts card`.

### Task 2: `pm_part_dismissals` table + dismiss/undo queries

**Files:**
- Modify: `packages/db/src/schema.ts` (after `pmPlan`)
- Create: migration via `cd packages/db && npx drizzle-kit generate --name pm_part_dismissals` → `drizzle/0032_pm_part_dismissals.sql` + snapshot/journal
- Create: `packages/db/src/queries/pm-part-dismissals.ts`, `pm-part-dismissals.test.ts`; export from index.ts

**Interfaces:**
- Schema `pmPartDismissals` = `pm_part_dismissals`: `id serial pk`, `vantage_equipment_id integer not null`, `part text not null` (check in `drum, developer, transfer_belt, transfer_roller, fuser`), `colour text not null default ''` (check in `'', K, C, M, Y`), `note text`, `created_by integer → users.id`, `created_at ts not null default now()`, `cleared_at ts`, `cleared_reason text` (check null or `undo | fitted`). Unique index on (vantage_equipment_id, part, colour) where `cleared_at is null`.
- Produces (pm-part-dismissals.ts):
  - `dismissPmPart(db: Db, a: { vantageEquipmentId: number; part: PartKind; colour: PartColour | null; note?: string | null; userId: number | null }): Promise<number>` — returns the id; an existing open row for the key is returned unchanged (idempotent). Invalid part/colour → `SettingsError(..., 'invalid_pm_action')`. Writes an `auditLog` row like `dismissPm` in pm-actions.ts (same transaction pattern).
  - `undoPmPart(db: Db, id: number, userId: number | null): Promise<boolean>` — sets `cleared_at = now`, `cleared_reason = 'undo'`; false when already cleared/missing; audit row.
  - `loadOpenPartDismissals(db: Db, ids: number[]): Promise<Map<number, OpenPartDismissal[]>>` (`colour ''` → null).
  - `clearPartDismissalsFitted(db: Db, ids: number[], now: Date): Promise<void>` — `cleared_reason = 'fitted'`, only rows still open.

- [ ] **Step 1: Failing tests** (createTestDb): dismiss returns id and second call returns same id; undo → true then false; loadOpen omits cleared and maps colour '' → null; clearPartDismissalsFitted only touches open rows; invalid part `'toner'` rejects with code `invalid_pm_action`; one audit row per dismiss/undo.
- [ ] **Step 2: Run** `npx vitest run src/queries/pm-part-dismissals.test.ts --maxWorkers=2` → FAIL.
- [ ] **Step 3: Implement** schema + generate migration (check SQL has the partial unique index and checks) + queries.
- [ ] **Step 4: Run** test file → PASS; `npx tsc --noEmit -p packages/db` → 0.
- [ ] **Step 5: Commit** `feat(db): pm_part_dismissals table and dismiss/undo`.

### Task 3: Parts in PM rows, views, sort and planner shapes

**Files:**
- Modify: `packages/db/src/queries/pm-queries.ts` (`PmRow`, `buildRows`, `inDefaultView`, `defaultPmOrder`), `packages/db/src/queries/pm-planner.ts` (`BoardCard`, `MapPin`, `PmSuggestion` + their builders)
- Test: `pm-queries.test.ts`, `pm-planner.test.ts`

**Interfaces:**
- Consumes: T1 `evaluatePartsDue`, `newestFits`, `PartFlag`; T2 `loadOpenPartDismissals`, `clearPartDismissalsFitted`.
- Produces:
  - `PmRow.partsDue: PartFlag[]`, `PmRow.partsDismissed: (OpenPartDismissal & { alarmAt: Date })[]` (both `[]` for unlinked machines).
  - `export function dueByPagesOrTime(r: Pick<PmRow, 'result' | 'intervalPages'>, now: Date): boolean` — the current `inDefaultView` body, renamed.
  - `inDefaultView(r: Pick<PmRow, 'result' | 'intervalPages'> & { partsDue?: PartFlag[] }, now: Date): boolean` = `dueByPagesOrTime(r, now) || (r.partsDue?.length ?? 0) > 0`.
  - `BoardCard.partsDue`, `MapPin.partsDue`, `PmSuggestion.partsDue`: `PartFlag[]`.
- Rules in `buildRows`:
  - Load parts alarms once: `device_alarms` where `category = 'parts'` and `drms_equipment_id` in linked ids → per machine. Fits from `newestFits(groupVisits(units, s, now), isColourModel(m.model))`. Compute `partsDue` before view logic.
  - The `reset` → dismissed line uses `!dueByPagesOrTime(...)` and `partsDue.length === 0` (serviced outside never hides parts).
  - After the existing view logic: if `view === 'due'` and not `bookedOverdue` and `partsDue` empty and `partsDismissed` non-empty and `!dueByPagesOrTime` → `view = 'dismissed'`.
  - Collect all `fittedDismissalIds`; call `clearPartDismissalsFitted` once, try/catch + `console.error('[pm] could not clear fitted part dismissals', e)` like `clearPmActions`.
  - `defaultPmOrder` rank: 0 when `status === 'overdue'` or `partsDue.length > 0`.

- [ ] **Step 1: Failing tests** in pm-queries.test.ts (fixtures: linked DRMS device + `device_alarms` row `category 'parts'`):
  - `ok machine with 2nd Call is on Due with partsDue` (listPmDue `{ view: 'due' }`).
  - `fit visit on/after alarm day clears it` (work visit with WorkItems Used "Drum Unit Magenta").
  - Review Focus 3: dismissPmPart → off Due, in `{ view: 'dismissed' }` with `partsDismissed` length 1; add fit visit → row clears and the dismissal has `cleared_reason 'fitted'`; add later 2nd Call → back on Due.
  - Review Focus 4: dismissPm serviced_outside on ok machine, no alarm → `view 'dismissed'`; same with live 2nd Call → on Due.
  - Review Focus 5: unlinked machine → `partsDue` `[]`.
  - Default order: parts-due ok machine sorts before a due_soon machine with higher pctUsed.
  - pm-planner.test.ts: `loadMapPins` pin for a parts-only machine carries `partsDue`.
- [ ] **Step 2: Run** `npx vitest run src/queries/pm-queries.test.ts src/queries/pm-planner.test.ts --maxWorkers=2` → new tests FAIL.
- [ ] **Step 3: Implement.** Update the `row()` fixtures in existing tests (pm-queries.test.ts, apps/web filters.test.ts) with `partsDue: [], partsDismissed: []`.
- [ ] **Step 4: Run** those files plus `pm-actions.test.ts` → PASS; `npx tsc --noEmit` for packages/db → 0.
- [ ] **Step 5: Commit** `feat(db): parts-due reason on PM rows and planner`.

### Task 4: Web — chips, dismiss/undo, CSV (Opus)

**Files:**
- Modify: `apps/web/src/components/pm-status.ts` (+test), `pm-row.tsx`, `pm-detail.tsx`, `pm-card.tsx`, `planner-pms-in-area.tsx`, `planner-board.tsx`, `planner-map.tsx` (popup), `apps/web/src/app/(app)/pm/actions.ts`, `apps/web/src/lib/pm-action-form.ts` (+test), `apps/web/src/app/(app)/pm/export/route.ts`

**Interfaces:**
- Consumes: T2 `dismissPmPart`, `undoPmPart`; T3 `PmRow.partsDue/partsDismissed`, card/pin/suggestion `partsDue`; core `PART_LABELS`.
- Produces:
  - `partLabel(f: { part: PartKind; colour: PartColour | null }): string` → `'Drum M'`, `'Developer K'`, `'Transfer belt'`, `'Fuser'` (short labels: Drum, Developer, Transfer belt, Transfer roller, Fuser + colour letter).
  - `partsText(flags: PartFlag[]): string | null` → `'Parts: Drum M, Fuser'`; null when empty.
  - `parsePartDismissForm(fd: FormData): { vantageEquipmentId: number; part: PartKind; colour: PartColour | null }`, `parsePartUndoForm(fd): { id: number }` — invalid → `SettingsError` `invalid_pm_action`.
  - Server actions `dismissPmPartAction(formData)`, `undoPmPartAction(formData)` using the existing `run()` helper (row reopens via `?open=`).
- UI:
  - /pm row: a Parts chip (amber, same look as existing reason chip) with `partsText`; tooltip lists each part with `end of life since <d Mon>`.
  - Row detail (`PmDetail` area): "Parts at end of life" list, each with **Dismiss**; "Ignored parts" muted list each with **Undo**.
  - Device PM card (`pm-card.tsx`) shows the same chip.
  - Planner: PMs-in-area cards, board cards and map popup show the chip (no dismiss there).
  - CSV: new column `Parts due` after `Reason`, value `partsText(...)` without the `Parts: ` prefix, `''` when none.

- [ ] **Step 1: Failing tests**: pm-status.test.ts `partsText` (`[]` → null; drum M + fuser → `'Parts: Drum M, Fuser'`); pm-action-form.test.ts parse happy path and rejects `part=toner`, `colour=X`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/components/pm-status.test.ts src/lib/pm-action-form.test.ts --maxWorkers=2` → FAIL.
- [ ] **Step 3: Implement** helpers, actions, components, CSV.
- [ ] **Step 4: Run** those tests + `src/app/(app)/pm/filters.test.ts` → PASS; `npx tsc --noEmit -p apps/web` → 0; `npm run lint -w @mps/web` → 0 new errors.
- [ ] **Step 5: Commit** `feat(web): parts due chip and per-part dismiss on PM list and planner`.

### Task 5: Live verify

- [ ] **Step 1:** Stop the dev worker (session bg task + its tsx child node.exe, match `apps/worker` + `tsx` only), restart `cd apps/worker && npx tsx --env-file=../../.env src/main.ts`; log shows migrations applied incl. 0032 and `[worker] ready`.
- [ ] **Step 2:** Read-only SQL: count machines with uncleared 2nd Call per `evaluatePartsDue` vs `/pm?view=due` rows with a Parts chip (load http://localhost:3000/pm in Playwright after the user signs in). Expected: same machines; toner filter only machines absent.
- [ ] **Step 3:** On one parts machine: Dismiss part → row leaves Due (or stays if pages/time due); Dismissed tab shows it with Undo; Undo restores.
- [ ] **Step 4:** Final Opus review of the branch diff vs spec; fix wave; user click-through; user OK → push.
