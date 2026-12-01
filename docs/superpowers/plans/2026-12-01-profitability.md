# Machine Profitability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-machine income/cost/profit (12 months, 24 months, contract to date) on the device page and a total on the customer page, built from Vantage invoice lines pulled into our DB in monthly batches.

**Architecture:** A new worker job `vantage-invoices` pulls `InvoiceLine` one invoice-date month at a time (backfill newest→oldest under a time budget, plus a daily refresh of the last 3 months) into `vantage_invoice_lines`. A pure core module turns lines + visits + a window into the AC-equivalent figures. DB queries feed a lazy device-page card and a customer-page section.

**Tech Stack:** TypeScript, drizzle/Postgres 17, pg-boss worker, Next.js 16 server components + server actions, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-profitability-design.md`

## Global Constraints
- Read-only against Vantage: GET only. No Vantage or DRMS writes.
- Never read `API Keys.txt` or `.env`; never run scripts against the live DB/API (the user runs those).
- Repo files are NOT prettier-formatted: never run `prettier --write`.
- Tests: run targeted files only, `npx vitest run <files> --maxWorkers=2`.
- Money rules (AC, proven on STCA01): date = `Invoice.InvoiceDate`; income = `BaseNetValue` excluding drafts (`Invoice.Reference` starts with `_`); cost = `BaseNetCost` on all documents including drafts; credit invoices (`Invoice.IsCredit`) negate value and cost.
- Income buckets: `meters` (Type starts `Meter`), `contract` (starts `Periodic`), `sales` (`SalesOrder`, `Delivery`), `tickets` (`WorkUnit`, `WorkItem`), else `other`.
- Cost buckets: `WorkUnit` → `mileage` if Details contains "mileage", `labour` if "labour" or "travel", else `other`; `Delivery` → `other`; else by item type name: Toner → `toner`, Consumable → `consumables`, Spare Part → `parts`, anything else → `other`.
- Consolidated charges: `MeterConsolidatedCharge` value split over its `MeterConsolidatedEntry` children by `CurrentReading - PreviousReading`, rounded to pence, remainder on the last child; zero total clicks → unallocated.
- Clicks: `MeterSingleCharge` Quantity, `MeterConsolidatedEntry` reading delta; mono = meter types Black + Scan, colour = Colour. Drafts excluded.
- Periods: `12m` (default), `24m`, `ctd` = start of the earliest *active* contract on the machine; no active contract → no `ctd` option. Window ends today.
- New install = `vantage_equipment` install date inside the window; label "New install · N months".
- Backfill floor = earliest start date of an active contract on current equipment, not earlier than 6 years before today.
- Job: one queue `vantage-invoices`, cron `INVOICES_CRON` default `10 * * * *` but skipped 02:00–03:59 local; per run: refresh last 3 months once per day, then backfill months (newest first) until a 10-minute budget is spent.

## Review Focus
1. Credit invoices: a credit line must reduce income and cost, never add — Task 3 test `negates credit lines`.
2. Draft cost-only document (`_` reference) with a toner part: cost counts, income ignored — Task 3 test `counts draft cost but not draft income`.
3. Consolidated charge whose children belong to two machines, one of them another customer's: each machine gets its share; the charge itself never double counts — Task 3 test `splits consolidated charge by clicks` + Task 5 customer test.
4. Job interrupted by 429 mid-month: that month is not marked done and is re-pulled next run, earlier months stay done — Task 4 test `stops on rate limit without advancing cursor`.
5. Machine with no lines in the window: card shows "No invoices in this period", not £0 margins / NaN% — Task 3 test `margin is null with no income` + Task 6.

---

### Task 1: Schema — invoice lines table and contract start dates

**Files:**
- Modify: `packages/db/src/schema.ts` (add table after `vantageWorkVisits`; add `startDate` to `vantageEquipmentContracts`)
- Create: migration via `cd packages/db && npx drizzle-kit generate` (expected `0030_*.sql`)
- Modify: `packages/vantage/src/client.ts` (`CONTRACT_SELECT` add `StartDate`; new `listInvoiceLines`, `listItems`)
- Modify: `apps/worker/src/jobs/vantage-contracts.ts` (map `startDate: parseApiDate(getField(c,'StartDate'))`)
- Test: `apps/worker/src/jobs/vantage-contracts.test.ts`, `packages/vantage/src/client.test.ts`

**Interfaces:**
- Produces table `vantageInvoiceLines` (`vantage_invoice_lines`): `lineId integer PK`, `invoiceId integer not null`, `invoiceReference text not null`, `invoiceDate date-as-text 'YYYY-MM-DD' not null` (use drizzle `date('invoice_date', { mode: 'string' })`), `isDraft boolean not null`, `isCredit boolean not null`, `lineType text not null`, `parentId integer`, `vantageEquipmentId integer`, `billToCustomerId integer`, `itemPartNumber text`, `itemTypeName text`, `meterTypeName text`, `quantity double`, `netValue double not null default 0`, `netCost double not null default 0`, `previousReading double`, `currentReading double`, `details text`, `workId integer`, `salesOrderId integer`, `syncedAt ts not null default now`. Indexes: `(vantage_equipment_id, invoice_date)`, `(bill_to_customer_id, invoice_date)`, `(parent_id)`. No raw JSON (spec: trimmed).
- Produces column `vantage_equipment_contracts.start_date` (`ts`, nullable).
- Produces `VantageClient.listInvoiceLines(o: { from: string; to: string }): Promise<VantageRecord[]>` — `odataList('InvoiceLine', { includeDeleted: true, filter: [\`Invoice/InvoiceDate ge ${from} and Invoice/InvoiceDate le ${to}\`], expand: 'Invoice($select=Id,Reference,InvoiceDate,CustomerBillToId,IsCredit),OwnerEquipment($select=Id)' })`, dates `YYYY-MM-DD`. (InvoiceLine has no DeletedDate filter in the proven pull — keep includeDeleted.)
- Produces `VantageClient.listItems(): Promise<VantageRecord[]>` — `odataList('Item', { select: 'Id,PartNumber,TypeId', includeDeleted: true })`, and `listItemTypes()` — `odataList('ItemType', { includeDeleted: true })`.

- [ ] **Step 1: Write failing tests** — in `client.test.ts`: `listInvoiceLines requests InvoiceLine with the invoice-date window and expands` asserts the request URL contains `InvoiceLine`, `Invoice/InvoiceDate ge 2026-10-01`, `Invoice/InvoiceDate le 2026-10-31` and `OwnerEquipment`; in `vantage-contracts.test.ts`: `stores the contract start date` asserts a row from a contract with `StartDate: '2024-03-01T00:00:00Z'` has `startDate` equal to `new Date('2024-03-01T00:00:00Z')`, and null when absent.
- [ ] **Step 2: Run** `npx vitest run packages/vantage/src/client.test.ts apps/worker/src/jobs/vantage-contracts.test.ts --maxWorkers=2` — expect FAIL.
- [ ] **Step 3: Implement** schema, client methods, contracts mapping; run `npx drizzle-kit generate` in `packages/db`, check the SQL only creates the table/indexes and adds the column.
- [ ] **Step 4: Run** the same tests + `npm run typecheck` — expect PASS / 0 errors.
- [ ] **Step 5: Commit** `feat(db): invoice lines table, contract start dates, invoice line client`.

### Task 2: Line mapping (worker, pure)

**Files:**
- Create: `apps/worker/src/jobs/vantage-invoices-map.ts`
- Test: `apps/worker/src/jobs/vantage-invoices-map.test.ts`

**Interfaces:**
- Consumes: `vantageInvoiceLines` insert type (Task 1).
- Produces: `buildItemTypeMap(items: VantageRecord[], types: VantageRecord[]): Map<string, string>` (PartNumber → type name; part numbers compared trimmed + upper-cased); `mapInvoiceLine(raw: VantageRecord, itemTypes: Map<string,string>, syncedAt: Date): typeof vantageInvoiceLines.$inferInsert | null` (null when no Id or no Invoice).

- [ ] **Step 1: Write failing tests** using the STCA01 sample shape (`Type: 'MeterSingleCharge'`, `Invoice: { Id, Reference: '115684', InvoiceDate: '2025-01-31', CustomerBillToId: 452, IsCredit: false }`, `OwnerEquipment: { Id: 757 }`, `MeterTypeName: 'Black'`, `Quantity`, `BaseNetValue`, `BaseNetCost`, `PreviousReading`, `CurrentReading`, `ParentId`, `ItemPartNumber`, `Details`, `WorkId`, `SalesOrderId`): `maps a meter line`, `flags drafts by underscore reference` (`'_100047278'` → `isDraft: true`), `takes item type from part number` (`'tn-328k'` vs map key `TN-328K` → `'Toner'`), `keeps a line without equipment` (`vantageEquipmentId: null`), `returns null without Invoice`.
- [ ] **Step 2: Run** `npx vitest run apps/worker/src/jobs/vantage-invoices-map.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement** with `getField/getNumber/getString/getBool` from `@mps/core`; `invoiceDate` = first 10 chars of `Invoice.InvoiceDate`; numbers default `netValue`/`netCost` to 0.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(worker): map Vantage invoice lines`.

### Task 3: Profit rules (core, pure)

**Files:**
- Create: `packages/core/src/profitability.ts` (export from `packages/core/src/index.ts`)
- Test: `packages/core/src/profitability.test.ts`

**Interfaces:**
- Produces:
```ts
export type ProfitPeriod = '12m' | '24m' | 'ctd';
export interface ProfitLine { lineId: number; invoiceReference: string; invoiceDate: string; isDraft: boolean; isCredit: boolean;
  lineType: string; parentId: number | null; vantageEquipmentId: number | null; itemTypeName: string | null;
  meterTypeName: string | null; quantity: number | null; netValue: number; netCost: number;
  previousReading: number | null; currentReading: number | null; details: string | null; }
export type IncomeBucket = 'meters' | 'contract' | 'sales' | 'tickets' | 'other';
export type CostBucket = 'toner' | 'consumables' | 'parts' | 'labour' | 'mileage' | 'other';
export interface AttributedLine { line: ProfitLine; equipmentId: number | null; income: number; cost: number;
  incomeBucket: IncomeBucket | null; costBucket: CostBucket | null; note: string | null; }
export interface ProfitTotals { income: Record<IncomeBucket, number>; cost: Record<CostBucket, number>;
  incomeTotal: number; costTotal: number; profit: number; marginPct: number | null;
  monoClicks: number; colourClicks: number; incomePerClick: number | null; costPerClick: number | null;
  visits: number; fieldVisits: number; callsPer10k: number | null; }
export function windowStart(period: ProfitPeriod, today: Date, contractStart: Date | null): Date | null; // null = period unavailable
export function attributeLines(lines: ProfitLine[]): AttributedLine[]; // splits consolidated charges onto children's equipment, applies draft/credit rules
export function totalsFor(lines: AttributedLine[], visits: { categoryType: string | null }[]): ProfitTotals;
export function monthlySeries(lines: AttributedLine[], from: Date, to: Date): { month: string; income: number; cost: number }[]; // 'YYYY-MM', every month present, zeros filled
export function newInstallMonths(installDate: Date | null, from: Date, today: Date): number | null; // null when installed before window
```
- `attributeLines` drops `MeterConsolidatedEntry` lines' own value (it is on the parent) but keeps them for clicks; a consolidated charge is turned into one `AttributedLine` per child with the child's `equipmentId` and the pence-rounded share (`note: 'share of consolidated charge'`); no-click charges stay with `equipmentId: null` (`note: 'unallocated'`). `12m` = today minus 12 calendar months; `24m` = minus 24; `ctd` = `contractStart` or null.

- [ ] **Step 1: Write failing tests:**
  - `buckets income and cost by line type` — MeterSingleCharge 10 → meters 10; PeriodicCharge 5 → contract; SalesOrder & Delivery → sales; WorkUnit income → tickets; WorkItem with item type Toner cost 30 → toner 30; Spare Part → parts; WorkUnit cost with Details "Labour 1.5h" → labour, "Mileage" → mileage, "Callout" → other.
  - `counts draft cost but not draft income` — `_123` reference, value 3.24 cost 20 toner → income 0, toner 20.
  - `negates credit lines` — credit line value 50 cost 10 parts → income −50, parts −10.
  - `splits consolidated charge by clicks` — charge 100.00 with children equipment 1 (delta 1) and 2 (delta 2) → 33.33 and 66.67, sum exactly 100.
  - `leaves a no-click consolidated charge unallocated` — equipmentId null, note 'unallocated'.
  - `counts mono as black plus scan` — Black qty 1000, Scan 200, Colour 300 → mono 1200, colour 300; draft meter lines excluded.
  - `margin is null with no income` — empty lines → incomeTotal 0, marginPct null, perClick null, callsPer10k null.
  - `computes margin and per-click` — income 4362.04, cost 2120.77 → profit 2241.27, marginPct 51.38 (2 dp).
  - `window starts` — `windowStart('12m', new Date('2026-12-01'), null)` = 2025-12-01; `'ctd'` with null → null.
  - `fills empty months` — monthlySeries over 3 months with lines in one → 3 entries.
  - `new install months` — install 2026-04-13, window from 2025-12-01, today 2026-12-01 → 7; install 2024 → null.
- [ ] **Step 2: Run** `npx vitest run packages/core/src/profitability.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.** Round money to 2 dp only at output (totals), shares to pence.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(core): machine profitability rules`.

### Task 4: Job `vantage-invoices` (batched pull)

**Files:**
- Create: `apps/worker/src/jobs/vantage-invoices.ts`, `apps/worker/src/jobs/vantage-invoices.test.ts`
- Modify: `packages/queue/src/index.ts` (`vantageInvoices: 'vantage-invoices'` with doc comment), `apps/worker/src/queue-options.ts` (+ test: `stately`, 1800s), `apps/worker/src/env.ts` (+ test: `INVOICES_CRON` default `'10 * * * *'`), `apps/worker/src/handlers.ts` (+ test, wrapped in `withSyncRun`), `apps/worker/src/main.ts` (schedule), `apps/web/src/components/admin-jobs.ts` (+ test: job listed with a label like the other Vantage jobs)
- Add query helpers in `packages/db/src/queries/invoice-lines.ts` (+ export): `replaceInvoiceMonth(db, month: string, rows: InsertRow[]): Promise<void>` (one transaction: delete where `invoice_date` in that month, insert rows in chunks of 500); `backfillFloor(db, today: Date): Promise<string>` (`YYYY-MM` of min active contract start, clamped to today − 6 years).

**Interfaces:**
- Consumes: Task 1 client methods + table, Task 2 mapper.
- Produces: `runVantageInvoices(deps: { db: Db; vantage: Pick<VantageClient,'listInvoiceLines'|'listItems'|'listItemTypes'>; now?: () => Date; budgetMs?: number /* default 600_000 */ }): Promise<JobResult>`; app_state key `'vantage-invoices'` value `{ refreshedOn: 'YYYY-MM-DD' | null; nextBackfillMonth: 'YYYY-MM' | null; floorMonth: 'YYYY-MM'; doneMonths: number }`. Stats: `{ monthsPulled, lines, backfillRemaining }`.
- Run order: skip with `{ status: 'success', stats: { skipped: 'nightly window' } }` when local hour (Europe/London, use `apps/worker/src/time.ts` helpers) is 2 or 3; load items + types once; if `refreshedOn` ≠ today → pull current month and the 2 before (each via `replaceInvoiceMonth`), set `refreshedOn`; then while budget left and `nextBackfillMonth` ≥ `floorMonth`: pull that month, save, step one month back (first run starts at the month before the refresh window). `RateLimitError`/`AuthError` → return `partial`, cursor unchanged for the failing month (state is saved after each completed month).

- [ ] **Step 1: Write failing tests** with a fake vantage returning lines per month and a fake clock: `refreshes the last 3 months once per day`, `backfills newest to oldest until the floor`, `stops at the time budget and resumes next run`, `stops on rate limit without advancing cursor`, `skips during the nightly window`, `replaces a month's lines (deleted lines disappear)` (uses the db test helper `packages/db/src/testing.ts` like other job tests).
- [ ] **Step 2: Run** `npx vitest run apps/worker/src/jobs/vantage-invoices.test.ts apps/worker/src/queue-options.test.ts apps/worker/src/env.test.ts apps/worker/src/handlers.test.ts apps/web/src/components/admin-jobs.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(worker): vantage-invoices job pulls invoice lines in monthly batches`.

### Task 5: Profit queries

**Files:**
- Create: `packages/db/src/queries/profitability.ts` (+ export in `queries/index.ts`), `packages/db/src/queries/profitability.test.ts`

**Interfaces:**
- Consumes: Task 3 core functions; tables `vantageInvoiceLines`, `vantageEquipmentContracts.startDate`, `vantageEquipment` (install date, customer id), `vantageWorkVisits`, `appState` key `'vantage-invoices'`.
- Produces:
```ts
export interface MachineProfit { period: ProfitPeriod; from: Date; to: Date; available: ProfitPeriod[];
  totals: ProfitTotals; lines: AttributedLine[]; monthly: { month: string; income: number; cost: number }[];
  newInstallMonths: number | null; coverage: { floorMonth: string | null; backfillDone: boolean; fromLimited: boolean } }
export function getMachineProfit(db: Db, vantageEquipmentId: number, period: ProfitPeriod, today: Date): Promise<MachineProfit>;
export interface CustomerProfitRow { vantageEquipmentId: number; serial: string | null; model: string | null; siteName: string | null; totals: ProfitTotals; newInstallMonths: number | null }
export interface CustomerProfit { period: ProfitPeriod; from: Date; to: Date; totals: ProfitTotals; machines: CustomerProfitRow[]; unallocated: { income: number; cost: number } }
export function getCustomerProfit(db: Db, vantageCustomerId: number, period: '12m' | '24m', today: Date): Promise<CustomerProfit>;
```
- Machine: lines where `vantage_equipment_id = id` OR the line is a consolidated charge with a child on this machine (load charge + all its children, then `attributeLines` and keep this machine's shares). `ctd` uses earliest `startDate` among active contracts. `fromLimited` true when window start is before the backfill floor. Customer: machines whose current customer is the site (head office: all sites + itself, reuse the existing head-office/site lookup used by the customer page); unallocated = attributed lines with `equipmentId null` billed to those customers. Machines sorted by profit ascending (losers first). Customer page has no `ctd` (contracts differ per machine).

- [ ] **Step 1: Write failing tests** (db test helper): `machine figures include its share of a consolidated charge`, `ctd unavailable without an active contract`, `ctd starts at the earliest active contract start`, `customer total sums machines and adds unallocated`, `head office includes its sites`, `machine that moved customer keeps its history`.
- [ ] **Step 2: Run** `npx vitest run packages/db/src/queries/profitability.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(db): machine and customer profitability queries`.

### Task 6: Device page Profitability card

**Files:**
- Create: `apps/web/src/components/profitability-card.tsx` (client, lazy like `lazy-parts-panel.tsx`), `apps/web/src/components/profitability.ts` (formatters) + `profitability.test.ts`, `apps/web/src/app/(app)/devices/[id]/profit-actions.ts` (`loadMachineProfitAction(vantageEquipmentId: number, period: ProfitPeriod)`: `requireUser`, validate input, return `{ ok: true, data } | { ok: false, error }`)
- Modify: `apps/web/src/app/(app)/devices/[id]/page.tsx` (render the card after `PmCard` when `vantageEquipmentId` is set)

**Interfaces:**
- Consumes: Task 5 `getMachineProfit`.
- Formatters: `money(n)` → `£4,362` (no pence ≥ £100, pence below), `pence(n)` → `1.6p`, `marginText(null)` → `—`, `bucketList(record)` → `meters £3,710 · contract £0 …` (skip zero buckets), `periodLabel` → `12 months` / `24 months` / `Contract to date`.

Layout (spec):
```
Profitability            [12 months] [24 months] [Contract to date]     New install · 7 months
Income   £4,362   meters 3,710 · sales 652
Cost     £2,121   toner 1,645 · parts 86 · labour 390
Profit   £2,241   margin 51%          (negative profit in the critical tone)
Clicks   230,893 mono · 51,138 colour    1.6p income / 0.8p cost per click
Visits   13 (12 field) · 0.5 calls per 10k clicks
[monthly bars: income vs cost, CSS only, one pair per month]
▸ Show lines (42)   → table: date, document (draft tag), type, bucket, amount (+ income / − cost), note
```
- Empty: "No invoices in this period". Backfill not reached window start: muted line "Invoices held from <Mon YYYY>; older months still loading." Contract to date tab hidden when not available.

- [ ] **Step 1: Write failing tests** in `profitability.test.ts` for each formatter (values above, `money(-7077.36)` → `−£7,077`, `money(12.5)` → `£12.50`).
- [ ] **Step 2: Run** `npx vitest run apps/web/src/components/profitability.test.ts --maxWorkers=2` — FAIL.
- [ ] **Step 3: Implement** formatters, action, card, page wiring.
- [ ] **Step 4: Run** tests + `npm run typecheck` + `npx eslint apps/web/src/components/profitability-card.tsx apps/web/src/components/profitability.ts "apps/web/src/app/(app)/devices/[id]"` — PASS.
- [ ] **Step 5: Commit** `feat(web): profitability card on the device page`.

### Task 7: Customer page Profitability section

**Files:**
- Create: `apps/web/src/components/customer-profitability.tsx` (client, lazy, period switch 12/24 months), action `loadCustomerProfitAction(vantageCustomerId: number, period: '12m'|'24m')` in `apps/web/src/app/(app)/customers/[id]/profit-actions.ts`
- Modify: `apps/web/src/app/(app)/customers/[id]/page.tsx` (new card after Machines)

**Interfaces:** Consumes Task 5 `getCustomerProfit`, Task 6 formatters.

Layout: total row (income, cost, profit, margin), then machine table (machine link to device page, site for head office, income, cost, profit in red when negative, margin, New install tag), then "Unallocated (no machine): income £x, cost £y" when non-zero.

- [ ] **Step 1: Write failing test** in `profitability.test.ts`: `sorts losers first and tags new installs` for a small view-model helper `customerRows(data)` exported from `profitability.ts`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests + typecheck + eslint on changed files — PASS.
- [ ] **Step 5: Commit** `feat(web): customer profitability section`.

### Finish
- Build + restart: `scripts/mps.ps1 build -Only web`, `restart -Only web`, and worker (`-Only worker`) so the new job is scheduled. The migration is applied by the user (or on worker start if that is how the repo applies migrations — check `packages/db/src/migrate.ts`).
- Ask the user to trigger `vantage-invoices` from the Sync page and check one machine against the Analysis Centre.
