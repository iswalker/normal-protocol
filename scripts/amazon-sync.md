# Amazon Subscribe & Save sync — runbook

Push only: the board is the source of truth. Nothing on Amazon is touched unless (1) the item has Autoship added inside an order named
"Amazon" (still Staged, a real card with a quantity), and (2) the product is found on Amazon's page by the ASIN in its Autoship Link
(`amazon.com/dp/<ASIN>/`). Anything else on the Amazon side is left alone, however it differs.

Done in the user's own logged-in Chrome (Claude in Chrome tools) — no passwords, 2FA or captchas ever pass through. Run it when asked
("sync Amazon"); every run is a PREVIEW first, and nothing is applied until the user says yes.

## 1. What Amazon should look like (board half, read-only)
`node scripts/amazon-sync.mjs` → `{ items: [{ asin, name, qty, everyMonths, nextDelivery: {year, month}, boardDate, problems, later }] }`.
Items with `problems` (no Repeats Every, no date, or more than 6 months — Amazon's maximum) are reported and skipped.

| Board | Amazon field ("Change your delivery schedule") |
|---|---|
| card quantity | Quantity |
| Repeats Every (the interval stored at the merchant; falls back to the item's ev N mo) | Delivered every (N months; Amazon also has 2/3/5/6/7 weeks) |
| Autoship date (inherited from its order) → month + year | Next delivery by ("<Month> 11" this year, "<Month> 11, <year>" after; Amazon delivers on a fixed day, the board date is the last day to edit, so only the month matters) |

## 2. Read Amazon
1. Open `https://www.amazon.com/gp/subscribe-and-save/manager/viewsubscriptions` (new tab; close it after). Logged out → stop and tell the user.
2. Each subscription is a `div[data-edit-url]` whose attribute contains the ASIN; its text ends `Next delivery: Dec 11` / `1 unit every 6 months` / `Edit`. Locate by ASIN, e.g.
   `[...document.querySelectorAll('div[data-edit-url]')].find(d => d.getAttribute('data-edit-url').includes(ASIN))` (return text only — the page's URLs carry query strings and the tool blocks them), `scrollIntoView`, click its `Edit` span.
3. A "Subscription details" dialog opens → click **Change your delivery schedule** → Quantity / Delivered every / Next delivery by selects and an **Apply** button. Read the three current values.

## 3. Preview
List per item: board vs Amazon for the three fields, "no change" where equal. Product not found on the page → report, do nothing. Ask for the go-ahead.

## 4. Apply (only after a yes)
Set only the fields that differ (the selects are Amazon's own dropdowns: click one, then click the wanted option), press **Apply** — the dialog then says "You have changed the delivery schedule…" and "Order is being updated". Close it with ×, then **reload the page and wait ~3 s** (the tiles load lazily and the tile text is stale until then) and re-read the tile (`Next delivery:` / `N unit(s) every M months`) to confirm it matches. Never press anything else in the dialog (Skip, Cancel subscription, Switch product, address/payment Change).
Close the dialog with × without Apply when only reading.

## First live run
2026-12-03: D-Ribose (B00GK618MM) quantity 1 → 2 pushed and verified (2 units every 6 months, next delivery Dec 11).

## Later (agreed, not built)
Once an order has been Received, move Amazon's next delivery on to the board's real next date (e.g. board ev 12 months, Amazon every 6: after the December 2026 order is Received, set Amazon's next delivery to December 2027). If Amazon still shows it "processing", retry on the 1st of the following month.
