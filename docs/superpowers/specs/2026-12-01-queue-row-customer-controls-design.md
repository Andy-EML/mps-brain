# Review row: Self-managed + Create toner shelf, shelf refill wording (short design) — APPROVED 2026-12-01

## Why
From the Review queue the user wants to act on what a row shows without leaving it: mark the
customer self-managed, or give the machine a toner shelf. A site stock top-up read like a machine
order ("Last black spare went in …" over the machine's 100% levels), so it looked like the
change-detected auto-dismiss had failed. It had not: that rule covers machine proposals only, and a
top-up exists *because* a spare was used.

## Decisions (user approved)
- Shelf top-ups are still not dismissed by a Toner Delivery (unchanged).
- Top-up reason reads `Refill shelf: black spare used 18 Nov 2026 (<machine>)`; the open row adds
  "Machine detail below is for <machine>, where the spare was used." above the machine's levels.
- Open Review row: **Self-managed stock** switch (same component, confirm and preview as the
  customer page; flag is per customer/site) and **Create toner shelf** (same dialog as the device
  page) when the device is on no shelf and its model is in a family.
- Device page header: the same Self-managed switch beside the other-dealer control.

## How
- `loadReviewRowExtras(drmsId)` server action (read-only), loaded with the row detail.
- `getDeviceShelfOffer`'s `no_family` result now carries `vantageCustomerId` and `siteName`, so a
  row whose model has no family still gets the Self-managed switch.
- No Vantage / DRMS writes; no schema change.
