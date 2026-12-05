# Amazon Subscribe & Save sync — runbook

Push only: the board is the source of truth. Nothing on Amazon is touched unless (1) the item has Autoship added inside an order named
"Amazon" (still Staged, a real card with a quantity), and (2) the product is found on Amazon's page by the ASIN in its Autoship Link
(`amazon.com/dp/<ASIN>/`). Anything else on the Amazon side is left alone, however it differs.

Done in the user's own logged-in Chrome (Claude in Chrome tools) — no passwords, 2FA or captchas ever pass through. Run it when asked
("sync Amazon"): manual only. Changes are applied directly (no preview step; the user handles cancellations / deletions on Amazon by hand),
and every run ends with the "on Amazon but not on the board" list (step 5).

## Nightly schedule (scheduled task `amazon-nightly-sync`, every day ~11 pm US Eastern)
Step 1 is the gate: `node scripts/amazon-sync.mjs --due`. It looks at the Autoship date of every linked item in a Staged Amazon order and says a full sync is due when
any of them is **tomorrow** (the eve) or **today** (the day itself) -- so a date of 12/5 is synced on the nights of 12/4 and 12/5. Any other night: nothing is opened or
changed. The check runs every night, so a date that is moved is always caught; two syncs on two nights leave the latest state on Amazon whether the order is locked there
the night before or on the day. When it is due, the run is the full sync below, applied directly, ending with the "not on the board" list. It needs this computer awake
with the Claude desktop app and Chrome (signed in to Amazon, with the Claude in Chrome extension) open; if the app was closed at 11 pm the run happens when it next opens.

## Amazon's arrival day (checked EVERY night, even when no sync is due)
Amazon's target arrival date is **6 days after the board's Autoship date** (the board's is the day the order is locked: 12/5 -> arrives 12/11; moved to 12/6 -> 12/12).
Amazon keeps one "arrive by the Nth of the month" setting for monthly subscriptions, so the soonest upcoming board date decides it: `--due` prints
`arriveBy: { basis, arriveOn, day }`. Every night, from the Subscribe & Save page's tiles ("Next delivery: Dec 11") read the day Amazon is delivering on and compare it
with `arriveBy.day`; a difference is reported. The setting itself lives at https://www.amazon.com/auto-deliveries/preferences > Monthly subscriptions > "Arrive by"
(the one with the date, e.g. "11th", not the weekday one) -- but the browser tool is NOT allowed on that page ("not allowed due to safety restrictions"), so the update
is made by hand there until that changes. Do not try to get round the restriction.

## 1. What Amazon should look like (board half, read-only)
`node scripts/amazon-sync.mjs` → `{ items: [{ asin, name, qty, everyMonths, nextDelivery: {year, month}, boardDate, problems, later }] }`.
Items with `problems` (no Repeats Every, no date, or more than 12 months — Amazon's maximum (a subscription's own panel offers 2–8 weeks, 1–6 and 12 months; if the wanted value isn't in the dropdown, report it and skip)) are reported and skipped.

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

## Dates Amazon will not offer
The "Next delivery by" list only reaches about 8 months ahead (e.g. Dec 2026 – Jul 2027). When the board's month is not in it, pick the FURTHEST date offered (it takes the item out of the nearer deliveries), and move on. Every later sync compares again: an item sitting at the furthest date it was given is pushed out further when the list has grown, until it reaches the board's month. (If Amazon already shows the furthest offered date, there is nothing to press.) Tell the user which items are parked this way.

## 3. Compare
Per item: board vs Amazon for the three fields. Product not found on the page → report it, do nothing. Nothing differs → nothing to press.

## 4. Apply (directly)
Set only the fields that differ (the selects are Amazon's own dropdowns: click one, then click the wanted option), press **Apply** — the dialog then says "You have changed the delivery schedule…" and "Order is being updated". Close it with ×, then **reload the page and wait ~3 s** (the tiles load lazily and the tile text is stale until then) and re-read the tile (`Next delivery:` / `N unit(s) every M months`) to confirm it matches. Never press anything else in the dialog (Skip, Cancel subscription, Switch product, address/payment Change).
Close the dialog with × without Apply when only reading.

## 5. Print what is on Amazon but not on the board (every run)
For the SOONEST delivery month on Amazon only (the one about to go out; not later months), list the Amazon subscriptions whose ASIN is not on the board for that month, so the user can add them to the board (and link them).
1. `node scripts/amazon-sync.mjs --board` → the board's Amazon items by month (`[{y, m, a: [ASINs], n: [names without a link]}]`).
2. On the Amazon page (after scrolling down so all 47-odd tiles are rendered — the grid fills lazily, check `document.querySelectorAll('div[data-edit-url]').length`), run one JS call that pastes the function from `scripts/amazon-extras.js`, builds `tiles` (`asin` from the tile's `data-edit-url`, `title` = first text line, `next` = "Next delivery: …" text, `qty`/`every`/`unit` from "N units every M months|weeks"), calls `amazonExtras(tiles, BOARD, 'YYYY-MM-DD today')` and stores the lines on `window.__report`; read it back in slices (the tool cuts a result at ~800 characters).
3. Show the user the list (grouped by delivery month; "~" hints name the board's unlinked item that looks like the product).
Tested offline: `npm run verify:amazon`.

## First live run
2026-12-03: D-Ribose (B00GK618MM) quantity 1 → 2 pushed and verified (2 units every 6 months, next delivery Dec 11).

## Later (agreed, not built)
Once an order has been Received, move Amazon's next delivery on to the board's real next date (e.g. board ev 12 months, Amazon every 6: after the December 2026 order is Received, set Amazon's next delivery to December 2027). If Amazon still shows it "processing", retry on the 1st of the following month.
