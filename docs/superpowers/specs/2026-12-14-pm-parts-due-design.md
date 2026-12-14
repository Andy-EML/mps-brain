# PM parts due — design (2026-12-14)

## Intent

KM DRMS sends a `PartsLife(...) 2nd Call` alarm when a wear part (drum/IU, developer, transfer
belt, transfer roller, fuser) reaches end of life. Today those alarms only show on one machine at a
time (device page Parts card, /pm detail popup). Nobody sees them fleet-wide, so a machine with a
dead drum that is not yet due a PM by pages or time never reaches the PM due list or the planner.

The user wants those machines **flagged on the PM due list and the PM planner**, so the end-of-life
part gets done on a visit, with the ability to **dismiss** a machine or a single part.

## Goals

- A machine with an uncleared 2nd Call parts alarm is on the PM **Due** list and in the planner's
  "PMs in area", even when its PM status (pages/time) is OK.
- The row shows a **Parts** reason with the detail, e.g. `Drum M end of life (since 3 Dec)`, next to
  the existing pages/time reason.
- The flag clears when Vantage shows that part fitted on or after the alarm's (London) day — the same
  rule the device Parts card uses (`partStateFor` in `packages/db/src/queries/device-parts.ts`).
- Dismiss per machine: the existing PM Dismiss snooze 30/90/180 and Never also hide the parts reason
  (already true). Serviced outside does not (see Rules 5).
- Dismiss per part on one machine ("ignore Drum M on this machine"), with Undo. It ends by itself when
  that part is fitted; a later 2nd Call after the fit flags it again.

## Non-goals (user decisions)

- **No jams.** Jam/feed-retry alarms are out of scope.
- **2nd Call only.** 1st Call (near end) and PartsLifePrediction do not flag (they still show on the
  Parts card as today).
- **No toner filter warnings** (`Toner filter warning 1st/2nd Call`).
- **No fleet-wide part-type switch** in settings; per-machine/per-part dismiss is enough.
- No Vantage writes. No worker/job changes.

## Anti-goals

- Must not change the PM status (overdue / due soon / ok …), PM clock, or PM interval logic. Parts is
  an extra reason, not a status.
- Must not flag a part the engineer already fitted (fit on/after alarm day per Vantage visits).
- Must not make /pm noticeably slower (one extra query for all machines, not per row).

## Approaches considered

1. **Read-time (PICKED by user).** `buildRows` (pm-queries.ts) loads parts alarms for all linked DRMS
   ids in one query alongside visits, computes uncleared 2nd Call parts per machine using the visits it
   already loaded, subtracts active per-part dismissals, and puts the result on `PmRow`. `inDefaultView`
   treats a non-empty parts list as due. One new small table for per-part dismissals.
2. Nightly worker job materialising part flags into a table — rejected: up to a day stale, worker
   change + restart, second copy of the clearing rule.
3. New PM status "Parts due" — rejected: a machine can be overdue on pages *and* have a dead drum;
   status column, sorting, counts all assume one status.

## Data facts (live DB, 2026-12-14)

- `device_alarms.category = 'parts'`: 413 alarms on 66 machines since 2026-09-17, about half of them
  toner filter warnings. 2nd Call parts alarms are on a handful of machines; KM repeats an alarm until
  the part is done (two machines have 60 `PartsLife(IU_M) 2nd Call` each).
- Parsing exists: `parsePartsAlarm` (packages/core/src/parts.ts) returns `{ part, colour, level }`,
  level `end` = 2nd Call; returns null for toner filter warnings and Parts Missing.
- Fits: `loadVisits` → `groupVisits` → visit units' `parts` (Vantage WorkItems Status Used), classified
  with `classifyPart(description, isColour)`. Same as device-parts.ts.
- Machines with no DRMS link have no alarms → never parts-flagged.

## Rules

Per machine (linked DRMS id) and per part key `part:colour` (colour null for belt/roller/fuser):

1. Take that part's alarms (`parsePartsAlarm` non-null). The **latest** alarm (most severe at equal
   time) is the current state — same `latest()` rule as device-parts.ts. Only if it is `end` does the
   part count. (A 1st Call after a 2nd Call = new cycle after a replacement → not flagged.)
2. Cleared when the newest fit of that part+colour is on or after the alarm's London day.
3. Hidden when an open per-part dismissal exists for that machine+part+colour and no fit of that part
   on or after the dismissal's London day. A fit on/after that day closes the dismissal (cleared
   reason `fitted`), the same lazy-clear pattern `buildRows` uses for `pm_actions`.
4. Machine-level `pm_actions` snooze / Never already set `view = 'dismissed'`, so the whole row,
   parts included, leaves Due. Booked rows stay Booked; the parts chip shows on them too.
5. **"Serviced outside" does NOT hide parts (user, 2026-12-14).** It resets the PM clock only; a live
   2nd Call keeps the row on Due. Code note: `buildRows` decides `state === 'reset'` → dismissed with
   `!inDefaultView(...)`. Keep that line's meaning by using a pages/time-only check there (so a reset
   row with no parts still goes to Dismissed) and letting `partsDue` keep it on Due. `partsDue` must be
   computed before the view logic.
6. **All flagged parts dismissed per-part and not otherwise due** → `view = 'dismissed'` (my call):
   the row shows in the Dismissed tab where the per-part Undo is reachable, and the planner labels it
   dismissed. Otherwise it would vanish from every tab except All.
7. **Planner board cards** (my call): a card on the board because of parts behaves like any other card
   that stops being due (existing `not_due` handling); fitting the part does not auto-move it to Done
   (Done stays tied to a PM-qualifying visit). Priority reset / Done retention use `inPmView(due)`, so
   parts-due counts as due there automatically.

Share the per-part evaluation with device-parts.ts (extract a pure helper) so the two can't drift.

## Changes

- **DB:** new table `pm_part_dismissals` (id, vantage_equipment_id, part, colour text not null default
  '' , created_by → users, created_at, note nullable, cleared_at, cleared_reason `undo` | `fitted`),
  unique open row per (equipment, part, colour). Migration 0032. Worker applies on boot (restart the
  worker before web code queries the table — standing lesson).
- **Query:** `PmRow` gets `partsDue: { part, colour, alarmAt }[]` and
  `partsDismissed: { id, part, colour, createdAt }[]`. `inDefaultView` returns true when
  `partsDue.length > 0` (the planner, tabs and CSV all go through it / `inPmView`). `getEquipmentPm`
  and `listPmForEquipment` return the same fields.
- **Sort:** in the default order, parts-due rows rank with overdue rows (builder: put them just after
  priority, alongside overdue).
- **/pm list:** a `Parts` chip in the reason area, text e.g. `Parts: Drum M, Fuser` with tooltip/
  detail giving alarm dates. Row detail (accordion) lists each flagged part with a **Dismiss** button,
  and dismissed parts muted with **Undo**.
- **Planner:** "PMs in area" cards and map popups show the same Parts chip. Dismiss/Undo of a part
  only from the /pm row detail (builder may add it to the map popup's existing actions if trivial).
- **CSV export:** add a `Parts due` column.
- **Server actions:** `dismissPmPartAction(equipmentId, part, colour)` and `undoPmPartAction(id)`,
  audit-logged like existing PM actions.

## Left to the builder

- Exact chip styling (reuse existing PM reason chip look), wording of tooltip.
- Where the shared pure helper lives (core vs db) and its name.
- Whether the device Parts card shows "ignored on PM list" for a dismissed part (nice-to-have).
