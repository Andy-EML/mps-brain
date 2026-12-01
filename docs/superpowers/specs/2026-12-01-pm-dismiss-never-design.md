# PM dismiss "Never" (short design) — APPROVED 2026-12-01

## Why
Some machines should never come back to the PM list (e.g. customer services it themselves). Today
Dismiss only snoozes 30/90/180 days, so they keep returning.

## Goal / non-goals
- Goal: a fourth snooze choice **Never**, with any reason except Serviced outside Vantage (which resets the clock).
- The machine sits in the Dismissed view until someone presses Undo. Nothing revives it automatically
  (no visit, contract or customer change). User confirmed.
- Non-goal: any Vantage / DRMS write; a new reason; a schema change.

## Approaches
1. **`snooze_until` null on a non-serviced dismissal = never.** Picked: no migration; every existing
   snooze row has a date (dismissPm always set one), so null was unused for these rows.
2. Far-future sentinel date (e.g. 9999-12-31): rejected, leaks into the export and labels.
3. New `permanent` boolean column: rejected, a migration for what null already expresses.

## Design
- db `pm-actions.ts`: `snoozeDays` accepts `'never'` (`SNOOZE_NEVER`); stores `snoozeUntil = null`.
  `resolvePmAction`: dismissed, not serviced_outside, `snoozeUntil` null → `snoozed` (never expires).
- web form parse: `snoozeDays=never` → `'never'`.
- Dismiss fields: radio "Never" after 180 days; helper text says Never stays until Undo.
- Labels: `actionText` → `Dismissed for good — <reason>`; map toast `Dismissed for good`.
- Export: snooze-until column stays blank (unchanged behaviour for null).
