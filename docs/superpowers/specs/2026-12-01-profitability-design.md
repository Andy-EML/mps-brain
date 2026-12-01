# Machine profitability (design) — APPROVED 2026-12-01

## Why
The office wants to judge each contract machine on its own figures: does the contract pay for the
toner, parts and engineer time it costs? Today this needs a one-off script (STCA01 export,
contract_machine_profit). The app should show it on the device page (a contract assessment) and
total it on the customer page, kept up to date every night, using the same rules as Vantage's
Analysis Centre (AC) so the numbers can be trusted against it.

## Goals
- Per machine: income, cost, profit, margin for a chosen period, with the lines behind every figure.
- Periods (user's option C): **12 months** (default), **24 months**, **contract to date**. A machine
  installed inside the window carries a **New install** label (first-year toner stock drops make
  new machines look like losers).
- Customer page: total for the site (head office: all its sites) plus a per-machine table, worst
  first.
- Figures reproduce AC: income and cost by invoice date, same exclusions.

## Non-goals
- No fleet-wide loss report page in this round (the customer table and a later list can reuse the
  same query).
- No forecasting, no pricing advice, no changes to contracts.
- **No Vantage writes.** Read-only GETs, like every other job.

## Anti-goals
- Numbers that disagree with AC without saying why.
- A pull that hammers Vantage or blocks the other nightly jobs.
- A device page that waits on Vantage: everything is read from our own DB.

## Approaches (user picked B, 2026-12-01)
- A. Nightly AC stats per machine (`Equipment/GetStatisticsForFinancial`) per period: least code,
  matches AC, but no drill-down, consolidated click income unallocated, ~1,000 extra calls a night
  for contract-to-date windows.
- **B. Pull invoice lines into our DB and build the figures in the app (picked).** Any period from
  one store, drill-down to lines, customer totals are a sum; more to build and a large first pull.
- C. AC totals nightly + lines fetched live on the device page: slow page, depends on Vantage
  being up, two code paths.

User added: **pull the data in batches** (not one big pull).

## Data source and rules (proven to £0.00 on STCA01, see memory vantage-analysis-centre-api)
All money comes from `InvoiceLine` (with `Invoice`):
- Date = `Invoice.InvoiceDate`.
- **Income** = `BaseNetValue`, excluding draft documents (`Invoice.Reference` starts with `_`).
- **Cost** = `BaseNetCost` on all documents, drafts included (`_` docs are mostly cost-only
  work/sales docs whose cost AC counts).
- Machine = `OwnerEquipment.Id`.
- **Consolidated meter charges** (`MeterConsolidatedCharge`, no serial): split the value across
  their `MeterConsolidatedEntry` children by clicks (`CurrentReading - PreviousReading`); rounding
  remainder on the last child. No clicks → unallocated (customer total only).
- Income buckets: meters (`Meter*`), contract (`Periodic*`), sales (`SalesOrder`, `Delivery`),
  tickets (`WorkUnit`, `WorkItem`).
- Cost buckets: toner / consumables / parts by the line item's type (Item `TypeId` → item type name
  Toner / Consumable / Spare Part); labour and mileage on `WorkUnit` lines by `Details` text;
  delivery and anything else → other.
- Clicks: billed quantity per meter type (`MeterSingleCharge` quantity, consolidated entries by
  readings). AC "mono" = Black + Scan; colour = Colour.
- Visits: from the existing `vantage_work_visits` table (36 months held): total and Field visits,
  calls per 10k clicks.

## Batched pull (job `vantage-invoices`)
- Unit of work = **one calendar month of invoice dates**. Inside a month, keyset paging by `Id`
  (`$top` 500), with `Invoice`, `OwnerEquipment($select=Id)`, `Item($select=TypeId)` and, for
  consolidated charges, `Children` expanded.
- A month is written in one transaction: upsert its lines by line Id and delete that month's lines
  not seen (catches deleted/re-raised lines).
- **Backfill**: newest month first, a few months per run (start: 3), cursor kept in `app_state`.
  The job runs hourly until it reaches the floor date, then backfill stops. 12 months are usable
  after the first night; older months fill in behind.
- **Nightly refresh**: re-pull the current and previous 2 months (drafts get authorised, credits
  land late).
- Floor date (my call): the earliest start date of an active contract on current equipment, but no
  further back than 6 years. A contract-to-date window that starts before the floor says "from
  <floor date>".
- Pacing: one request at a time, well under Vantage limits; 429 → stop this run, resume next hour
  (same as other jobs).
- Item types: small lookup (`ItemType`) pulled with the job.
- Status on the Sync page like other jobs: months done / months to go.

## Storage
- `vantage_invoice_lines`: line id, invoice id, reference, invoice date, draft flag, credit flag,
  line type, equipment id (null if none), customer bill-to id, item id + item type name, meter type
  name, quantity, base net value, base net cost, details/description, work id, sales order id,
  parent id, current/previous reading, raw JSON, synced at. Indexed by (equipment id, invoice date)
  and (bill-to customer, invoice date).
- Consolidated split is computed on read (or stored as derived rows; builder's choice) so the rule
  stays in one tested pure module.
- Backfill cursor + floor in `app_state`.

## Reading the figures
- Pure module `packages/core/src/profitability.ts`: lines + visits + window → totals by bucket,
  clicks, per-click rates, margin, new-install flag. Tested against the STCA01 numbers in
  `reconciliation.md` as a fixture-derived case.
- Query in `packages/db/src/queries/profitability.ts`: machine (device page) and customer (site or
  head office: every machine plus unallocated income).

## Screens
**Device page — Profitability card**
```
Profitability            [12 months] [24 months] [Contract to date]     New install · 7 months
Income   £4,362   meters 3,710 · contract 0 · sales 652 · tickets 0
Cost     £2,121   toner 1,645 · parts 86 · labour 390 · other 0
Profit   £2,241   margin 51%
Clicks   230,893 mono · 51,138 colour    1.6p income / 0.8p cost per click
Visits   13 (12 field) · 0.5 calls per 10k clicks
▸ Show lines (42)       ← income and cost lines, date, document, type, amount
```
Monthly bars (income vs cost) under the figures for 12/24 months (my call).

**Customer page — Profitability section**: total row (period switch shared), then machines sorted
by profit, losers in red, New install tag, unallocated income line. Head office: sites grouped.

## Contracted volume vs actual
Deferred (user 2026-12-01: later follow-up). This round shows billed clicks only.

## Contract to date (user 2026-12-01)
Window starts at the start date of the contract the machine is on **now** (its active contract;
several active → earliest of those). No active contract → the Contract to date switch is hidden.

## Builder-check calls (mine, user to check)
- **Whose page a line shows on**: lines belong to the machine (`OwnerEquipment`). A machine's
  figures cover its whole history, even if it moved customer. The customer page lists the machines
  at that site now; lines billed to the customer with no machine (or a consolidated charge with no
  clicks) show as "unallocated" on that customer's total (bill-to customer). Head office = its sites
  plus its own bill-to unallocated lines.
- **New install** = `vantage_equipment.install_date` inside the chosen window (as in
  contract_machine_profit); label shows months installed.
- **All machines**: the card shows on any machine with invoice lines in the window, contract or
  not; every line type counts (AC does the same). No lines → card says "No invoices in this period".
- **Credits** net off (negative lines reduce income/cost), as AC does.
- **WorkUnit cost lines** not matching labour/travel/mileage text go to "other", as AC/STCA01.
- **Storage**: raw JSON trimmed to the fields used.
- **Job shape**: one job `vantage-invoices` on an hourly schedule; each run first refreshes the last
  3 months if not yet done today, then spends what is left of a time budget (e.g. 10 min) on
  backfill months. Own sync-run row; runs outside the 02:00-04:00 nightly block.

## Left to the builder
- Exact `$select`/`$expand` and page sizes; table/column names; migration number.
- Whether consolidated splits are stored or computed on read.
- Chart component (reuse what the app has).
