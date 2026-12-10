# Normal Protocol — code map for Claude

Single-page app (Cloudflare Pages + Turso). **The front end is `index.html` (markup shell, ~250 lines) + `css/*.css` + `js/*.js`** (it used to be one 15.9k-line file: archived, see below).
Don't read the big files whole (`js/board.js` ~8.3k lines, `js/inventory-ui.js` ~2.9k) — jump with the anchors below (`grep -n "<anchor>" js/board.js`, then `Read` a ~60-line window).
Line numbers are approximate (they drift); the **anchors (function / `@@tag` names) are the stable thing**.

## Rules that always apply
- `archive/index.single-file.html` is the last single-file app (known-good reference; also git tag `single-file-index`): **never edit it**. `APP_FILE=archive/index.single-file.html npm run verify:all` runs the suites against it.
- Product changes go in `index.html`, `css/`, `js/` (+ `functions/api/*.js`, tests). `design_handoff_supplement_board/` and the prototype files are a static reference — never edit.
- After each completed change: run the tests, then `git add` + commit + `git push origin main` (pages.dev auto-deploys from main). Commit messages end with the `Co-Authored-By:` line from the session.
- **Never write to the live Turso DB** (`dev:local` hits the real one). Tests use `scripts/fake-turso.mjs` (in-memory SQLite) or mock routes.
- Shell: prefix `export PATH="/c/Program Files/nodejs:$PATH"`. Files use CRLF — the Edit tool is fine; for multi-edit patches write a small `.cjs` that normalises `\r\n` → `\n`, edits with exact-once string replaces, then restores CRLF.
- UI preferences (see memory): avoid horizontal scrollbars (size to content up to the viewport, % column widths, inner box scrolls with `scrollbar-gutter`); right-click pins any open dropdown/popover (`el._pinned`).
- **Browser cache = content-hash stamps.** `index.html` names every local script/stylesheet with `?v=<hash>` and the middleware (`functions/_middleware.js`, `cacheControlFor`) lets a versioned file live a year, so a changed `js/` `css/` `vendor/` file MUST be re-stamped or a deploy never reaches the browser: `node scripts/stamp-assets.mjs` (the `.githooks/pre-commit` hook does it on commit -- `git config core.hooksPath .githooks`, once per clone -- and `npm run verify:assets`, part of `verify:all`, fails on a stale stamp). `index.html` itself is `no-cache`. Fonts (`fonts/`, `css/fonts.css`, IBM Plex, self-hosted, OFL) are immutable by FILE NAME: a changed font file gets a new name. Never add a bare `<script src>` / stylesheet link without `npm run stamp`.
- **`npm run verify:all`** runs every suite at once, ~80 s (it was ~8.5 min): the board suite runs as 3 shards (`--shards N`), the other suites as they are; a failed piece is re-run once and reported FLAKY if it then passes; `--serial`, `--jobs N`, `--no-retry`, or suite names to narrow. A suite on its own: `node scripts/verify-warnings.mjs` (everything) or `--shard 2/3`. **Adding a test block to `verify-warnings.mjs`**: after the "main" chain (one shared board page, shard 1) every block is `if (mine('some-id')) { ... }` with its own page + mock data -- give a new block an id, wrap it, add the id to `SEG_SECONDS` at the top (`SEG_TIMES=1 node scripts/verify-warnings.mjs` prints real figures to keep it balanced). In the browser suites `page.waitForTimeout(ms)` means "up to ms" (`scripts/test-idle.mjs`: returns when no timer / request / animation / scroll is going on) -- if a check depends on real elapsed time, wait for the actual condition (or `SLOW_WAITS=1` to get fixed pauses back). Wait for the DB / DOM state you assert on rather than sleeping.
- Tests: `npm run verify:amazon` (Amazon sync manifest + not-on-the-board list, 14), `node scripts/verify-warnings.mjs` (board + most UI, ~600 checks), `npm run verify:prices` (Inventory pricing, ~175), `verify:recurrence`, `verify:sync`, `verify:access`. Run them all before pushing (`npm run verify:all`; it includes `verify:assets`, the cache-stamp check).

## Repo map
| Path | What |
|---|---|
| `index.html` | the page shell: head, the markup, and `<link>` / `<script src>` tags in load order (two tiny scripts stay inline in the head: the right-click pin handler and the API prefetch, which must start at once) |
| `css/base.css`, `css/board.css` | all styles (base + Inventory + Price Records/Stack; board, scoped `#tab-board`) |
| `css/fonts.css`, `fonts/` | self-hosted IBM Plex (woff2, Latin + Latin-ext; README + OFL in `fonts/`) |
| `scripts/stamp-assets.mjs`, `.githooks/` | asset-version stamping in `index.html` (browser cache safety), pre-commit hook |
| `js/*.js` | the scripts, loaded in the order of the table below |
| `functions/api/orders.js` | board load/save (`PATCH` = delta save of changed rows) |
| `functions/api/inventory-items.js`, `inventory.js` | Inventory items (+ `price_record_id`, `separate_budget`) and the on-hand log |
| `functions/api/price-records.js` | **Price Records** table `price_records` (incl. `type`, `payment_stack_id`) |
| `functions/api/payment-stacks.js`, `stack-layers.js` | **Payment Stacks** `payment_stacks` (+ `month` = comma list) and **Layers** `stack_layers` (+ `excluded_brands` JSON names) |
| `functions/api/merchants.js` | **Merchants** central list `merchants` (name unique/NOCASE, `lead_time` days text "7"/"1-2", `notes`); GET also fills it from the merchants on price records / stacks; POST is idempotent; DELETE refused (409) while used |
| `functions/api/board-settings.js`, `meta.js` | settings/pinned merchants; `sync_meta` "changed elsewhere" timestamp |
| `scripts/verify-*.mjs`, `fake-turso.mjs`, `board-model.mjs` | offline tests (Playwright + fake Turso) |
| `schema.sql` | table docs (tables are also created lazily by the API files) |

## Front-end files, in load order (each JS file starts with a `// MAP:` comment)
| File | Block | Contains |
|---|---|---|
| `css/base.css` | CSS | tokens in `:root`; Inventory CSS ~540–800; Price Records/Stack CSS ~660–770 (`.pr-*`, `.st-*`) |
| `css/board.css` | CSS | the board (scoped `#tab-board`) |
| `js/app-shell.js` | **app shell** | tabs, settings panel, Inventory open/close (`openInventory`, `closeInventory`, `finishCloseInventory`), header buttons, month-strip glue |
| `js/domain.js` | domain logic | `window.SB` (money fmt, dates, `fmtMoney`) |
| `js/calendar.js` | calendar popover | `window.openDatePicker/closeDatePicker` |
| `js/board.js` | **BOARD** (`window.SupplementBoard`) | below |
| `js/ynab.js` | YNAB | token, category sums, order↔transaction matching |
| `js/inventory-data.js` | Inventory **data** (`window.InventoryWriter`) | Turso items+log: `writeShipment`, `confirmReceive`, `openAutoshipModal`, `run`, `buildMapsFromItems`, `fetchLogAndApply` |
| `js/inventory-ui.js` | **Inventory UI** | below |

### `js/board.js` — key anchors
- State/structure: `STATE.cardData / shipmentData`, `structure`; `render`, `load`/`fromApi`, **`toApi`, `diffBoard`, `persist`** (delta PATCH), `persistSoon`.
- Calc: **`recalcAllImpl`** (totals, run-outs; calls `applyEffectiveMap`, `autoSortShipItems`, `renderWarnings`), `updateCard`, `updateMonthStrip`.
- **Yr Avg** = the FIRST cell of the top month strip (`.month-strip-yavg`, drawn by `updateMonthStrip`, not a month cell: not picked/summed/clicked). `updateYearAvg` / `yearAvgStart`: average Planned per column over the year that starts at the MOST RECENT pseudo-month whose `timing` month has arrived (Black Friday = Dec, Prime Day = Jun), up to (not incl.) the next one of the same name -- 14 columns with both pseudo-months; averaged over the columns that exist on the board; the tooltip names the window.
- Needs Attention: `warnMonthWindows`, `computeWarnings`, `renderWarnings`, `updateMonthVisibility`.
- Recurrence: `syncGhosts`, `promoteFirstGhost`, `openSeriesEndDialog`, `puntCard`; pseudo-months (Black Friday/Prime Day) `PSEUDO_MONTHS`.
- Markup: `cardHTML`, `shipmentHTML`, `monthHTML`; stages `applyShipmentStage`.
- Drag/drop: `COMMON` Sortable options, `makeMonthSortable`, `makeShipSortable`; **order merge**: `mergeShipInto`, `confirmMerge`, `dropShipOnOrder`.
- "Move/Copy to Next/Previous Month" = the CALENDAR neighbour (`stepMonthEl`; Black Friday → Nov / Dec, Prime Day → Jun / Jul); a column that does not exist yet is made when the item moves (`realizeMonth` → `ensureMonthEl`), never skipped over.
- Order title (`.ship-name`): plain text; click while NOT filtered = filter to every order with that name (types it into Search, like an item name); click while filtered = clear filters + go to that order (shares the month-title handler); **right-click (or "Rename" in the order menu) renames** (`startShipRename`: contenteditable only while editing). The count pill (`toggle-ship-collapse`) folds/unfolds ANY order (completed ones start folded). Inventory item names: click = close Inventory + filter the board to the item, right-click = rename (`startNameEdit`).
- Item auto-sort (`autoSortShipItems`) never runs while a pointer button is held or an input in an order is focused (`pointerHeld` / `sortPending`): what you press is acted on first, the re-sort follows the click. A new order made by Move/Copy to > New Order opens with its name in edit mode (`finishNewOrder` -> `startShipRename`).
- Menus: `buildCtxMenu`, `openCardCtxMenu`, `openShipCtxMenu`, `openStageMenu`, `closeCtxMenu` (global right-click pin handler lives next to `closeCtxMenu`).
- Adding items: `newCard`, `showItemPicker`, `showMerchantPicker`, `finishNewOrder`; the "+ Item" default price calls `InventoryWriter.defaultItemPrice`.
- Filters/search: `refreshBoardFilters`, `applyMonthSearch`, `holdMonthRendered`, `scrollElementIntoBoardView`.

### `js/inventory-ui.js` — key anchors, top to bottom
1. Helpers & run-out: `computeOnHand`, `estimateRunOut`, `buildNextOrderMap`, `paintInventory` (builds table rows + mobile cards).
2. **`@@price-records`** (banner `// ── Price Records`): `priceRecords()`, `recordsOf`, `costRecords`/`selectedRecord` (cheapest typed record), `maxMonthly`, `recUnitPrice`, `recMonthlyCost`, `recNetPrice`, `minMax`/`maxCostText`/`savingsText`, bottle-size override (`recordBottleSize`, `syncBottleSize`), merchant overrides by Type (`SUPPLIER_FIELDS`, `recordForSupplier`, `applySupplierOverrides`, `refreshSupplierCells`), **cell index** (`cellIndex`, never use per-item `document.querySelectorAll`), `updateCostMetrics` (header Optimal/Max/Household), `refreshPriceCells`, **`openPriceModal`** (rows, Type menu, duplicate, delete, type-ahead).
3. **`@@payment-stacks`** (banner `// ── Payment Stacks`): `stacksAll`, `stackById`, `stacksFor(Sorted)`, `stackText`, `stackTotalPct`, `stackView(stack,brand)` (drops layers whose Excluded Brands include the record's Brand), `stackSubtotal`, `stackNet`, `defaultItemPrice`, `refreshAllPriceCells`; menus `openChoiceMenu`, `openToggleMenu`, `openStackMenu`; editor **`openStackModal`** (layers, drag order `applyDomOrder`, excluded-brands chips, month toggle, copy `copyStack`); header list `initStacksDropdown`; spinner `setStackBusy`.
3b. **Merchants** (banner `// ── Merchants`): `merchantsAll` (`window._INV_MERCHANTS`), `ensureMerchant` (called when a Merchant is entered on a Price Record), `openMerchantModal` (Lead Time + Notes, autosave), header button `#inv-merchants-btn` (left of Payment Stacks). Both header lists are built by `initHeaderPicker(cfg)`. On phones the header is row 1 title + close, row 2 Scan / Merchants / Payment Stacks (`.inv-head-break--btns`).
4. Table interaction: `attachEditHandlers`, `startEdit/startMetaEdit/startSupplierEdit/startNameEdit`, `refreshRow`, sorting `orderInvRows` (cost desc, then A–Z) + `queueInvSort`, hover overlays `initInvHover`, `applyFilters`, delete flow, `showInventory`, barcode scanner, New Item dialog.

## Data model (pricing)
- Board cards: `order_items.price_record_id` = the Price Record a new item's Price was defaulted from (`defaultItemRecord`: only records usable in the order's month — a stack limited to other months is skipped); the board locks that Price (`.is-linked`, `unlink-price` click lets go).
- `price_records`: item_id, brand, merchant, price, autoship_rate/price (linked %↔$), bottle_size, pack_count, `type` (annual_sale|off_cycle_sale|anyday|''), `payment_stack_id`.
- Cost math: best = min(price, autoship_price); net = best × (1 − Σ ticked layer %) × (1 − Σ unticked layer %) (unticked are parallel on the subtotal); unit = net ÷ (bottle_size × pack); monthly = unit × dose × 30.
  Item **Optimal Cost = cheapest typed record** (all records if none typed); **Off-Cycle Cost = cheapest record of Type Off-Cycle** (blank if none); **Max Cost = dearest typed** (shown only if higher). Savings are shown *inside* the cells (no Sale Savings column): Off-Cycle cell = Off-Cycle − Max; Optimal cell = Optimal − Off-Cycle, else Optimal − Max, else nothing (see optimalSavings / offSavings / costHtml).
- **Excluded Brands are shared** by every layer with the same Merchant + Name + % (across that merchant's stacks): one list per key in `layer_exclusions`, resolved onto layers by `resolveExclusions` (payment-stacks.js; GET + every POST/PATCH answer carries `layers:[{id,excluded_brands}]`, applied client-side by `applyExcluded`/`syncExcl`). Layers with no row yet merge their own `stack_layers.excluded_brands`.
- `payment_stacks`: merchant (name link), `month` (comma list: Black Friday, Prime Day, month names); layers: name, percent, affects_subtotal, sort_order, excluded_brands (Brand names the layer skips; `price_records.brand` is the match).
- Item fields overridden from records: bottle size (cheapest record), Annual Sale/Off-Cycle/Anyday merchant (by Type; hand-keyed value kept as `own*`).

- Autoship: the Link of an item's Autoship window is the merchant's product URL (Amazon: /dp/ASIN). **Repeats Every** (`autoshipEvery`, months; `orders.autoship_every` / `order_items.autoship_every`, NULL = not set) is the interval the MERCHANT has it on (Amazon max 6 -- the Autoship window refuses more for an order named Amazon or an amazon link), independent of the board's own "ev N mo" recurrence. Later instances/ghosts are dated by `autoshipProject(base, every, offset, recurN)` = base + offset − N + every (blank: follows the month). An item with Autoship details inside an order that has an Autoship date takes that date (`syncItemDatesFromShip`, `shipAutoshipDateOf`; read-only in its window). The Autoship window opens with Repeats Every defaulted to the item's own ev N mo, 6 at most (ev 12 starts at 6). **Amazon sync** (push only, board = source of truth): `scripts/amazon-sync.mjs` (read-only manifest: qty / Repeats Every / month per ASIN; only items with Autoship inside an order named Amazon, found by ASIN; test `npm run verify:amazon`) + **`scripts/amazon-browser.mjs`** (Playwright, its OWN Chrome window with a persistent profile outside the repo; sign in once with `setup`; `sync [--dry]`, `arrive`, `probe`) + the runbook `scripts/amazon-sync.md` (applies directly; every run ends by listing Amazon items missing from the board for the soonest delivery month — `scripts/amazon-extras.js`). **Nightly**: scheduled task `amazon-nightly-sync` (~11 pm US Eastern) runs ONE command, `node scripts/amazon-nightly.mjs` (gate `--due` -> `sync` only when an Amazon order item's Autoship date is tomorrow or today (`syncDue`), else just `arrive`). **Failures are emailed** (`scripts/notify-email.mjs`, a tiny SMTP client; settings `NOTIFY_EMAIL` / `SMTP_USER` / `SMTP_PASSWORD` (a Gmail APP password) in the git-ignored `.dev.vars`): signed out, crash/timeout, arrival day not verified, any SKIPPED product; and a missed day-before/day-of run (the watchdog at the start of each run checks yesterday against the record in `~/.normal-protocol-amazon-state/nightly.json`). `node scripts/amazon-nightly.mjs --test-email` checks the settings. Tested offline: `npm run verify:nightly`.

## Performance notes (don't regress)
- **Board boot = one recalculation** (`SupplementBoard.init`): the page's <head> starts the reads (`__boardPrefetch` = /api/orders + /api/board-settings, `__invPrefetch` = the Inventory ones; `takePrefetch`, `InventoryWriter.loadForBoard`), then `render(true)` (no recalc) -> ghost sync (`syncGhosts(id, true)`) -> Inventory figures (`applyBoot` -> `applyInventory(..., skipRecalc)`; they wait at most 500 ms, then follow) -> `presortShipItems` -> ONE `recalcAll`. Don't add a `recalcAll()` to the boot path; `document.fonts.ready` only `refitAfterFonts`. Card lookups by id: `cardElById` (validated index), never `board.querySelector('.card[data-id=…]')` in a loop. `window.__bootTimes` + one `[board] ready …` console line give the real timings on the live site.
- **GET endpoints read first, repair after**: a cold isolate must not run ALTER/CREATE before the SELECT (each was a round trip; ~20 for /api/orders): try the read, on failure `ensureSchema` and retry (tested in `verify-orders-sync.mjs`, "cold read").
- Measure with `scripts/snapshot-live.mjs` (read-only copy of the live DB, outside the repo) + `scripts/profile-load.mjs` (real page + real handlers on a fake Turso; `--lat`, `--cpu`, `--profile`, `--instr`). Locally a 780-card board: boardReady ~1.5 s -> ~0.85 s.
- Big board + Inventory open: per-frame cost is browser paint/compositing, not JS. Table hover is drawn by moving overlays (`initInvHover`); table cells only clip where text can overflow; columns are `%` shares.
- Never loop `document.querySelectorAll('[data-key=…]')` per item — use `cellIndex()`; batch with `refreshAllPriceCells`.
- Closing Inventory only recalculates the board if something was edited (`finishCloseInventory`).

## Typical edit recipes
- Price Record rows are ordered by `sortedRecs` (Annual Sale, Off-Cycle, Anyday: cheapest Monthly Cost first, the dearer of a Type greyed by `paintDim`; then untyped: dearest first); `resortRows` re-places them after a Type change. Stack/Type/Month dropdowns: Up/Down/Enter in `stMenuOnKey`. A stack may be made before the record has a merchant (blank-merchant stack, adopted when one is entered, dropped on close if unused).
- Change a Price Record column → CSS `.pr-table th:nth-child(n)` widths + `rowHtml` + `paintCalc` inside `openPriceModal`; update `verify-prices.mjs`.
- Change stack maths → `stackNet/stackSubtotal/stackTotalPct` (+ `stackText` for labels); API untouched.
- Add an API field → `functions/api/*.js` (ALTER in the `ensure…` function, SELECT/toRecord/POST/PATCH `COLS`), `schema.sql`, test in the API section at the top of `verify-prices.mjs`.
- New board behaviour → find the function above, patch, add a block to `verify-warnings.mjs`.
