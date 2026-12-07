
// MAP (see CLAUDE.md, "Inventory UI block"): INVENTORY UI -- table (paintInventory, applyFilters, orderInvRows, initInvHover), @@price-records (openPriceModal), @@payment-stacks (openStackModal, initHeaderPicker), merchants (merchantsAll, ensureMerchant, openMerchantModal), barcode scanner.
/* ── Inventory tab ── */
(function () {
  const body  = document.getElementById('inv-body');

  // Item names are user-editable free text (see startNameEdit) that gets
  // concatenated straight into row/card HTML below, so it needs escaping.
  function escHtml(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  // The LOCAL date (what logged_on rows mean everywhere else) -- not toISOString()'s
  // UTC date, which from ~8pm Eastern is already tomorrow and made an On Hand edit
  // in the evening log a Reset dated a day ahead.
  function isoToday() {
    return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function computeOnHand(invLogRows) {
    const isAdditive = (t) => { const l = (t || '').toLowerCase(); return l === 'ordered' || l === 'received'; };
    const groups = {};
    for (const r of invLogRows) {
      const key = (r.item || '').trim().toLowerCase();
      if (!key) continue;
      if (!groups[key]) groups[key] = { name: r.item, recs: [] };
      groups[key].recs.push({
        id: Number(r.id) || 0,
        type: r.type || 'Reset', amount: Number(r.amount) || 0,
        loggedDate: r.logged_on ? new Date(r.logged_on + 'T00:00:00') : null,
      });
    }
    const result = {};
    for (const [key, { name, recs }] of Object.entries(groups)) {
      const reconciles = recs.filter((r) => r.loggedDate && !isAdditive(r.type))
                             .sort((a, b) => b.loggedDate - a.loggedDate || b.id - a.id);
      if (!reconciles.length) {
        // No Reset baseline — treat all Received records as the running total
        const received = recs.filter((r) => (r.type || '').toLowerCase() === 'received' && r.loggedDate)
                             .sort((a, b) => b.loggedDate - a.loggedDate || b.id - a.id);
        if (!received.length) continue;
        const total = received.reduce((s, r) => s + r.amount, 0);
        result[key] = { name, amount: total, loggedOn: received[0].loggedDate.toISOString().slice(0, 10) };
        continue;
      }
      const rec = reconciles[0];
      const adjSum = recs.filter((r) => (r.type || '').toLowerCase() === 'received' && r.id > rec.id)
                         .reduce((s, r) => s + r.amount, 0);
      result[key] = { name, amount: rec.amount + adjSum, loggedOn: rec.loggedDate.toISOString().slice(0, 10) };
    }
    return result;
  }

  function estimateRunOut(amount, dose, loggedOn) {
    if (!amount || !dose || !loggedOn) return null;
    const base    = new Date(loggedOn + 'T00:00:00');
    const today   = new Date(isoToday() + 'T00:00:00');
    const elapsed = Math.floor((today - base) / 86400000);
    const remaining = amount / dose - elapsed;
    if (remaining <= 0) return { text: 'EMPTY', cls: 'inv-empty', date: null };
    const runOut = new Date(today);
    runOut.setDate(runOut.getDate() + Math.floor(remaining));
    const label = SB.fmtDateShort(runOut) + ' (' + Math.floor(remaining) + 'd)';
    return { text: label, cls: remaining < 30 ? 'inv-soon' : '', date: runOut };
  }

  function countCoveredMonths(runOut) {
    if (!runOut) return 0;
    const today = new Date(isoToday() + 'T00:00:00');
    let count = 0;
    let m = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    for (let i = 0; i < 12; i++) {
      const threshold = new Date(m.getFullYear(), m.getMonth(), 8);
      if (runOut >= threshold) { count++; m = new Date(m.getFullYear(), m.getMonth() + 1, 1); }
      else break;
    }
    return count;
  }

  // Soonest month (current or future) that has an actual board card for this
  // item -- a plain DOM scan of the board's already-rendered months rather
  // than anything cross-module, since months render in chronological order
  // already. Ghosts count too (they're planned future occurrences, exactly
  // what "next order" means for a recurring item); dividers never carry a
  // .card-name so they're naturally skipped. Past months (before the
  // current one) are skipped even if still in the DOM -- a non-empty past
  // month stays rendered (see updateMonthVisibility), but an order in it
  // already happened, it isn't "next". Returns the matched card's own id
  // too (not just the month name) so a click can jump straight to it --
  // see wireNextOrderClick.
  const MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  // Where a board column sits on the timeline (year*12 + month), the pseudo-months half a step after
  // the month they follow -- so "Black Friday" and "Prime Day" count as upcoming orders too.
  const PSEUDO_AFTER = { 'Black Friday': 10, 'Prime Day': 5 };
  function boardMonthKey(mname, year) {
    if (!mname || !year) return NaN;
    if (Object.prototype.hasOwnProperty.call(PSEUDO_AFTER, mname)) return year * 12 + PSEUDO_AFTER[mname] + 0.5;
    const i = MONTH_ABBR.indexOf(mname);
    return i < 0 ? NaN : year * 12 + i;
  }
  // nextOrderMonth for every item at once: one walk over the board's cards
  // instead of one per item (70 items x every month x every card name was most
  // of what building the list cost on a big board).
  function buildNextOrderMap() {
    const today = new Date(isoToday() + 'T00:00:00');
    const curKey = today.getFullYear() * 12 + today.getMonth();
    const map = new Map();
    for (const m of document.querySelectorAll('#board .month')) {
      const head = m.querySelector('.month-head');
      const mname = head?.querySelector('.mname')?.textContent.trim();
      const year = parseInt(head?.querySelector('.msub')?.textContent.trim(), 10);
      const key = boardMonthKey(mname, year);
      if (!(key >= 0)) continue;
      if (key < curKey) continue;
      m.querySelectorAll('.card-name').forEach((el) => {
        const k = el.textContent.trim().toLowerCase();
        if (map.has(k)) return;
        const cardEl = el.closest('.card[data-id]');
        if (cardEl) map.set(k, { month: mname, cardId: cardEl.dataset.id });
      });
    }
    return map;
  }
  function nextOrderMonth(key) {
    const today = new Date(isoToday() + 'T00:00:00');
    const curKey = today.getFullYear() * 12 + today.getMonth();
    for (const m of document.querySelectorAll('#board .month')) {
      const head = m.querySelector('.month-head');
      const mname = head?.querySelector('.mname')?.textContent.trim();
      const year = parseInt(head?.querySelector('.msub')?.textContent.trim(), 10);
      const mKey = boardMonthKey(mname, year);
      if (!(mKey >= 0)) continue;
      if (mKey < curKey) continue;
      const cardEl = [...m.querySelectorAll('.card-name')]
        .find((el) => el.textContent.trim().toLowerCase() === key)
        ?.closest('.card[data-id]');
      if (cardEl) return { month: mname, cardId: cardEl.dataset.id };
    }
    return null;
  }
  // Closes the Inventory modal and scrolls the board to the card
  // nextOrderMonth found, with a brief highlight pulse so it's obvious
  // which one just got scrolled to.
  function jumpToNextOrder(cardId) {
    const cardEl = document.querySelector(`#board .card[data-id="${cardId}"]`);
    if (!cardEl) return;
    document.getElementById('inv-modal-close')?.click();
    // a board filter (Attention, Receive, Autoship, a search ...) could be hiding the card: clear it first
    const hadFilter = window.SupplementBoard?.clearFilters?.();
    holdMonthRendered(cardEl.closest('.month'));
    const go = () => {
      cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      cardEl.classList.remove('inv-highlight');
      void cardEl.offsetWidth; // restart the animation if it's already mid-pulse
      cardEl.classList.add('inv-highlight');
      setTimeout(() => cardEl.classList.remove('inv-highlight'), 1600);
    };
    if (hadFilter) requestAnimationFrame(() => requestAnimationFrame(go)); else go(); // (let the un-filtered board lay out first)
  }

  function barsHtml(fullCount, partialFraction) {
    const n = Math.min(Math.floor(fullCount), 6);
    if (n <= 0 && !(partialFraction > 0.05)) return '';
    let h = '<span class="inv-bars">';
    for (let i = 0; i < n; i++) h += '<span class="inv-bar"></span>';
    if (partialFraction > 0.05 && n < 6)
      h += '<span class="inv-bar" style="width:' + Math.max(1, Math.round(partialFraction * 10)) + 'px"></span>';
    return h + '</span>';
  }

  // On Hand allows one decimal place (someone counting out a fraction of a
  // cap/scoop), but a whole number shouldn't grow a pointless ".0" -- round
  // to the nearest tenth first so a value like 8.96 becomes "9", not "9.0",
  // then only append the decimal when what's left after that rounding
  // actually has one.
  // "Lasts For": how long one bottle lasts, in months (#.#m)
  const fmtLastsFor = (bs, dose) => bs > 0 && dose > 0 ? (Math.round(bs / dose / (365 / 12) * 10) / 10).toFixed(1) + 'm' : '—';
  function fmtOnHand(n) {
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  // Keeps the session cache (window._INV_LOG_ROWS) in step with a log row
  // this tab just wrote, so the next open -- painted from that cache, no
  // refetch -- already shows it; the refresh on close then swaps in the
  // server's own copy. The id only has to sort after every existing row.
  function cacheLogRow(row) {
    const rows = window._INV_LOG_ROWS || (window._INV_LOG_ROWS = []);
    const id = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    rows.push({ id: String(id), order_id: null, ...row });
    window._INV_DIRTY = true;
  }

  // The list's loading / error / empty state (see .inv-status). Shown only
  // while there's nothing to list -- once rows exist they stay on screen
  // through any refresh.
  function setInvStatus(state) {
    const el = document.getElementById('inv-status');
    const wrap = el && el.parentElement;
    if (!el) return;
    if (!state) { el.innerHTML = ''; wrap.classList.remove('has-status'); return; }
    el.classList.toggle('is-error', !!state.error);
    el.innerHTML = state.loading
      ? '<span class="inv-spinner" aria-hidden="true"></span><span>Loading inventory…</span>'
      : '<span>' + escHtml(state.error || state.message) + '</span>';
    wrap.classList.add('has-status');
  }
  const hasInvRows = () => !!(body && body.querySelector('tr[data-key]'));

  // Re-reads the log from Turso, then paints. For callers that need the
  // server's own state -- recovering from a failed save, or after a write
  // that returned the new row only to the server. Opening the popover does
  // NOT come through here: it paints from the session cache instead (see
  // showInventory), so no fetch sits between a tap and the list.
  let _rendering = false;
  async function renderInventory() {
    if (!body || _rendering) return;
    _rendering = true;
    // Spinner only when there's nothing to show yet; otherwise keep existing rows visible
    if (!hasInvRows()) setInvStatus({ loading: true });
    let invLogRows = null;
    try {
      const r = await fetch('/api/inventory');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      invLogRows = await r.json();
    } catch (e) {
      body.innerHTML = '';
      document.getElementById('inv-cards')?.replaceChildren();
      setInvStatus({ error: 'Failed to load: ' + e.message });
      _rendering = false;
      return;
    }
    window._INV_CACHE_OK = true;
    _rendering = false;
    paintInventory(invLogRows);
    // Keep the board's run-out display in sync with what was just read
    window.InventoryWriter?.syncBoard(invLogRows);
  }

  // Builds the table + cards from log rows already in hand (no network).
  function paintInventory(invLogRows) {
    if (!body) return;
    invCellIndex = null; // (the cells are about to be rebuilt)
    if (window._invHoverHide) window._invHoverHide();
    window._INV_LOG_ROWS = invLogRows;
    const onHand  = computeOnHand(invLogRows);
    const itemMap = window._INV_ITEM_MAP || {};
    const allKeys = [...new Set([...Object.keys(itemMap), ...Object.keys(onHand)])].sort();

    if (!allKeys.length) {
      body.innerHTML = '';
      document.getElementById('inv-cards')?.replaceChildren();
      setInvStatus({ message: 'No items found — open the board to load.' });
      return;
    }

    setInvStatus(null);
    body.innerHTML = '';
    const cardsEl = document.getElementById('inv-cards');
    if (cardsEl) cardsEl.innerHTML = '';

    const nextOrders = buildNextOrderMap();
    let ordIdx = 0; // the list's own (alphabetical) position, to restore it when "Soon" is switched off
    allKeys.forEach((key) => {
      const meta   = itemMap[key] || {};
      const amt    = onHand[key]  || {};
      const amount = amt.amount   || 0;
      const bs     = meta.bottleSize || 0;
      const dose   = meta.dose    || 0;
      // Project the Reset amount forward to today so On Hand and Est. Run-Out are consistent
      const elapsed = (amt.loggedOn && dose > 0)
        ? Math.max(0, Math.floor((new Date(isoToday() + 'T00:00:00') - new Date(amt.loggedOn + 'T00:00:00')) / 86400000))
        : 0;
      const currentAmount = dose > 0 ? Math.max(0, amount - dose * elapsed) : amount;
      const bottleFloat = bs > 0 ? currentAmount / bs : 0;
      const bottles = bs > 0 ? bottleFloat.toFixed(1) : '—';
      const bottleBars = bs > 0 ? barsHtml(Math.floor(bottleFloat), bottleFloat % 1) : '';
      const ro     = estimateRunOut(amount, dose, amt.loggedOn);
      const roMonths = ro && ro.date ? countCoveredMonths(ro.date) : 0;
      const roBars = ro ? barsHtml(roMonths, 0) : '';
      const name   = meta.name || amt.name || key;
      const nextOrder = nextOrders.get(key) || null;

      // "Track via Separate Budget" checkbox, shown to the right of the item name
      const sbBox = (k, m) => '<label class="inv-sb" title="Track via Separate Budget (orders of this item stay out of Planned / Spent, but count toward Max)"><input type="checkbox" class="inv-sb-chk" data-key="' + k + '"' + (m && m.separateBudget ? ' checked' : '') + ' aria-label="Track via Separate Budget"></label>';
      // Table row (desktop)
      const tr = document.createElement('tr');
      tr.dataset.key = key;
      tr.dataset.ord = String(ordIdx++);
      if (meta._id) tr.dataset.id = meta._id;
      tr.innerHTML =
        '<td class="inv-name" data-key="' + key + '"><span class="inv-name-text inv-name-edit" data-key="' + key + '" title="Click to show this item on the board · right-click to rename">' + escHtml(name) + '</span></td>' +
        '<td class="inv-sb-cell" data-key="' + key + '">' + sbBox(key, meta) + '</td>' +
        '<td class="inv-runout'     + (ro ? (' ' + ro.cls) : ' inv-no-data') + '">' + (ro ? ro.text : '—') + roBars + '</td>' +
        '<td class="inv-next-order' + (nextOrder ? ' inv-clickable' : ' inv-no-data') + '"'
          + (nextOrder ? ' data-card-id="' + nextOrder.cardId + '" title="Jump to this order"' : '') + '>'
          + (nextOrder ? escHtml(nextOrder.month) : '—') + '</td>' +
        '<td class="inv-bottles" data-amount="' + currentAmount + '" data-key="' + key + '" title="Click to edit bottles">' + bottles + bottleBars + '</td>' +
        '<td class="inv-onhand" data-amount="' + currentAmount + '" data-key="' + key + '" title="Click to edit caps">' + fmtOnHand(currentAmount) + '</td>' +
        '<td class="inv-num inv-bs" data-key="' + key + '" title="' + bsTitle(meta) + '">' + (bs || '—') + '</td>' +
        '<td class="inv-num inv-dose" data-key="' + key + '" title="Click to edit daily dose">' + (dose || '—') + '</td>' +
        '<td class="inv-num inv-dpb">' + fmtLastsFor(bs, dose) + '</td>' +
        '<td class="inv-num inv-reset">' + (amt.loggedOn ? ((d => (d.getMonth()+1)+'/'+d.getDate())(new Date(amt.loggedOn+'T00:00:00'))) : '—') + '</td>' +
        '<td class="inv-supplier inv-supplier-edit" data-key="' + key + '" data-field="annual_sale" title="' + supplierTitle(meta, 'annual_sale') + '">' + (meta.annualSale   || '—') + '</td>' +
        '<td class="inv-supplier inv-supplier-edit" data-key="' + key + '" data-field="off_cycle_sale" title="' + supplierTitle(meta, 'off_cycle_sale') + '">' + (meta.offCycleSale || '—') + '</td>' +
        '<td class="inv-supplier inv-supplier-edit" data-key="' + key + '" data-field="anyday" title="' + supplierTitle(meta, 'anyday') + '">' + (meta.anyday       || '—') + '</td>' +
        '<td class="inv-monthly" data-key="' + key + '" title="' + escHtml(priceTitle(meta)).replace(/"/g, '&quot;') + '">' + costHtml(monthlyText(meta), optimalSavings(meta)) + '</td>' +
        '<td class="inv-offcost" data-key="' + key + '" title="' + escHtml(priceTitle(meta)).replace(/"/g, '&quot;') + '">' + costHtml(offCostText(meta), offSavings(meta)) + '</td>' +
        '<td class="inv-maxcost" data-key="' + key + '" title="' + escHtml(priceTitle(meta)).replace(/"/g, '&quot;') + '">' + costHtml(maxCostText(meta), '') + '</td>' +
        '<td><button class="inv-del-btn" data-key="' + key + '" data-id="' + (meta._id || '') + '" data-name="' + name.replace(/"/g, '&quot;') + '" title="Delete item and all inventory rows">✕</button></td>';
      body.appendChild(tr);

      // Mobile card
      if (cardsEl) {
        const suppliers = [meta.annualSale, meta.offCycleSale, meta.anyday].filter(Boolean).join(' · ');
        const card = document.createElement('div');
        card.className = 'inv-card';
        card.dataset.key = key;
        card.dataset.ord = tr.dataset.ord;
        // Mirrors the desktop table's own searchable columns (see
        // SEARCH_COL_IDXS/matchesInvSearch) as individual fields, not just
        // the joined display string below -- keeps card search exactly as
        // precise as the table's per-column checks instead of one merged
        // "name · annual · off-cycle · anyday" string that could bleed
        // across field boundaries on an unlucky query.
        card.dataset.annual = meta.annualSale || '';
        card.dataset.offcycle = meta.offCycleSale || '';
        card.dataset.anyday = meta.anyday || '';
        card.innerHTML =
          '<button class="inv-card-del-btn" data-key="' + key + '" data-id="' + (meta._id || '') + '" data-name="' + name.replace(/"/g, '&quot;') + '" title="Delete item" aria-label="Delete item">✕</button>' +
          '<div class="inv-card-header">' +
            '<div class="inv-card-name-group">' +
              '<span class="inv-card-name inv-name-edit" data-key="' + key + '" title="Tap to show this item on the board · press and hold to rename">' + escHtml(name) + '</span>' + sbBox(key, meta) +
              '<span class="inv-card-runout ' + (ro ? ro.cls : 'inv-no-data') + '">' + (ro ? ro.text + roBars : 'No data') + '</span>' +
            '</div>' +
            (nextOrder ? '<span class="inv-card-nextorder" data-card-id="' + nextOrder.cardId + '" title="Tap to jump to this order">' + escHtml(nextOrder.month) + '</span>' : '') +
            (suppliers ? '<div class="inv-card-suppliers">' + suppliers + '</div>' : '') +
          '</div>' +
          '<div class="inv-card-pair">' +
            '<div class="inv-card-half"><span class="inv-card-label">On Hand</span>' +
              '<span class="inv-card-val inv-onhand" data-amount="' + currentAmount + '" data-key="' + key + '">' + fmtOnHand(currentAmount) + '</span></div>' +
            '<div class="inv-card-half"><span class="inv-card-label">Dose / Day</span>' +
              '<span class="inv-card-val inv-dose" data-key="' + key + '">' + (dose || '—') + '</span></div>' +
          '</div>' +
          '<div class="inv-card-pair">' +
            '<div class="inv-card-half"><span class="inv-card-label">Bottle Size</span>' +
              '<span class="inv-card-val inv-bs" data-key="' + key + '">' + (bs || '—') + '</span></div>' +
            '<div class="inv-card-half"><span class="inv-card-label">Bottles</span>' +
              '<span class="inv-card-val inv-bottles" data-amount="' + currentAmount + '" data-key="' + key + '">' + bottles + '</span></div>' +
          '</div>' +
          '<div class="inv-card-pair">' +
            '<div class="inv-card-half"><span class="inv-card-label">Monthly Cost</span>' +
              '<span class="inv-card-val inv-monthly" data-key="' + key + '" title="' + escHtml(priceTitle(meta)).replace(/"/g, '&quot;') + '">' + monthlyText(meta) + '</span></div>' +
          '</div>' +
          '';
        cardsEl.appendChild(card);
      }
    });

    attachEditHandlers(itemMap);
    applyFilters();
  }

  // The "Track via Separate Budget" checkbox: saved straight away, and the board re-read so its
  // totals follow (orders of this item leave Planned / Spent, but stay in Max).
  async function saveSeparateBudget(cb, itemMap) {
    const meta = itemMap[cb.dataset.key] || {};
    const want = cb.checked;
    if (!meta._id) { cb.checked = !want; return; } // not in the catalog yet (nothing to save it on)
    cb.disabled = true;
    try {
      const r = await fetch('/api/inventory-items?id=' + encodeURIComponent(meta._id), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ separate_budget: want ? 1 : 0 }),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      meta.separateBudget = want;
      window._INV_DIRTY = true; // see closeInventory
      document.querySelectorAll('.inv-sb-chk[data-key="' + cb.dataset.key + '"]').forEach((o) => { o.checked = want; });
      // (the board's data lives in the other script block: re-read items + log and re-apply, which also repaints this list)
      await window.InventoryWriter?.run();
    } catch (e) {
      console.error('Separate budget save failed:', e);
      cb.checked = !want;
    } finally {
      cb.disabled = false;
    }
  }
  // @@price-records -- Price Records: per-item records (merchant / price / autoship / size / pack / Type / stack). See CLAUDE.md "Data model (pricing)".
  // ── Price Records ─────────────────────────────────────────────────────────
  // What an item can be bought for (merchant, price, autoship, bottle size, pack count). The record an item is costed
  // from is picked in the Price Records window (click an item's Monthly Cost); Monthly Cost then follows from it:
  //   Unit Price   = lowest of (Price, Autoship Price) / (Bottle Size x Pack Count)
  //   Monthly Cost = Unit Price x Dose / Day x 30
  // A record with no Bottle Size of its own uses the item's.
  const priceRecords = () => (window._INV_PRICE_RECORDS || (window._INV_PRICE_RECORDS = []));
  const recordsOf = (itemId) => priceRecords().filter((r) => Number(r.item_id) === Number(itemId));
  // The records that set an item's costs: those with a Type (an item with none typed yet falls back to all of its records, so
  // existing data keeps its Monthly Cost). Monthly Cost is the cheapest of them, Max Cost the dearest (shown only when it is more).
  const costRecords = (meta) => { if (!meta || meta._id == null) return []; const all = recordsOf(meta._id); const typed = all.filter((r) => r.type); return typed.length ? typed : all; };
  const selectedRecord = (meta) => { let best = null, bv = Infinity; costRecords(meta).forEach((r) => { const v = recMonthlyCost(r, meta); const c = v == null ? Infinity : v; if (best == null || c < bv) { best = r; bv = c; } }); return best; };
  const maxMonthly = (meta) => { let mx = null; if (meta && meta._id != null) recordsOf(meta._id).filter((r) => r.type).forEach((r) => { const v = recMonthlyCost(r, meta); if (v != null && (mx == null || v > mx)) mx = v; }); return mx; };
  const fmtUsd = (n) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const recBestPrice = (r) => { const c = [r.price, r.autoship_price].map(Number).filter((v) => v > 0); return c.length ? Math.min(...c) : null; };
  function recUnitPrice(r, fallbackBottleSize) {
    const best = recNetPrice(r); // (the lowest price, less its Payment Stack)
    const bs = Number(r.bottle_size) > 0 ? Number(r.bottle_size) : (Number(fallbackBottleSize) > 0 ? Number(fallbackBottleSize) : 0);
    const pack = Number(r.pack_count) > 0 ? Number(r.pack_count) : 1;
    return best != null && bs > 0 ? best / (bs * pack) : null;
  }
  function recMonthlyCost(r, meta) {
    const u = r ? recUnitPrice(r, meta && meta.bottleSize) : null;
    const dose = Number(meta && meta.dose) || 0;
    return u != null && dose > 0 ? u * dose * 30 : null;
  }
  function priceTitle(meta) {
    const rec = selectedRecord(meta);
    if (!rec) return 'Click to manage price records';
    const parts = [rec.merchant || 'Price record'];
    if (rec.price > 0) parts.push('price ' + fmtUsd(rec.price));
    if (rec.autoship_price > 0) parts.push('autoship ' + fmtUsd(rec.autoship_price));
    const st = stackById(rec.payment_stack_id);
    const sv = stackView(st, rec.brand);
    if (sv && stackText(sv)) parts.push('after ' + stackText(sv));
    return parts.join(' · ') + ' — click to manage price records';
  }
  const minMax = (meta) => { const rec = selectedRecord(meta); const mn = rec ? recMonthlyCost(rec, meta) : null; const mx = maxMonthly(meta); return { mn, mx: mx != null && mn != null && mx > mn + 0.004 ? mx : null }; };
  const maxCostText = (meta) => { const { mx } = minMax(meta); return mx == null ? '' : fmtUsd(mx); };
  // Off-Cycle Cost: the cheapest price record of Type Off-Cycle (blank when there is none)
  const offCycleMonthly = (meta) => { let mn = null; if (meta && meta._id != null) recordsOf(meta._id).filter((r) => r.type === 'off_cycle_sale').forEach((r) => { const v = recMonthlyCost(r, meta); if (v != null && (mn == null || v < mn)) mn = v; }); return mn; };
  const offCostText = (meta) => { const v = offCycleMonthly(meta); return v == null ? '' : fmtUsd(v); };
  // The savings shown INSIDE the cost cells (a negative number: the cheaper figure minus the dearer one; nothing when they are equal):
  //   Optimal Cost cell:   Optimal - Off-Cycle (when there is an Off-Cycle); otherwise Optimal - Max; nothing without either
  //   Off-Cycle Cost cell: Off-Cycle - Max (when both are there)
  const saving = (cheap, dear) => (cheap != null && dear != null && dear - cheap > 0.004 ? '-' + fmtUsd(dear - cheap) : '');
  const optimalSavings = (meta) => { const { mn, mx } = minMax(meta), off = offCycleMonthly(meta); return off != null ? saving(mn, off) : saving(mn, mx); };
  const offSavings = (meta) => { const { mx } = minMax(meta), off = offCycleMonthly(meta); return off != null && mx != null ? saving(off, mx) : ''; };
  const costHtml = (main, sv) => (sv ? '<span class="inv-sv">' + escHtml(sv) + '</span>' : '') + '<span class="inv-cv">' + escHtml(main) + '</span>';
  function paintCostCells(ent, meta, text, title) {
    ent.monthly.forEach((e) => { if (e.tagName === 'TD') e.innerHTML = costHtml(text, optimalSavings(meta)); else e.textContent = text; e.title = title; });
    const mx = maxCostText(meta), off = offCostText(meta), osv = offSavings(meta);
    ent.max.forEach((e) => { e.innerHTML = costHtml(mx, ''); e.title = title; });
    ent.off.forEach((e) => { e.innerHTML = costHtml(off, osv); e.title = title; });
  }
  const monthlyText = (meta) => { const m = recMonthlyCost(selectedRecord(meta), meta); return m == null ? '—' : fmtUsd(m); };
  // An item with a price record in use takes its Bottle Size from that record (when the record has one); the item's own value is
  // what shows -- and can be typed in -- only while there is no record. Whenever the record's size changes, the item's follows
  // (in the list, and saved on the item too, so unpicking the record leaves the last size behind).
  const recordBottleSize = (meta) => { const rec = selectedRecord(meta); return rec && Number(rec.bottle_size) > 0 ? Number(rec.bottle_size) : null; };
  const bsTitle = (meta) => (selectedRecord(meta) ? 'From the price record in use \u2014 click to edit it there' : 'Click to edit bottle size');
  // (called after the items and records are loaded -- see run() / buildMapsFromItems)
  // Likewise the Annual Sale / Off-Cycle / Anyday columns: when one of the item's price records is of that Type, the column shows
  // that record's merchant (the selected record if it is of that type, else the first), otherwise what was keyed in by hand.
  const SUPPLIER_FIELDS = [
    { field: 'annual_sale', shown: 'annualSale', own: 'ownAnnualSale', label: 'Annual Sale' },
    { field: 'off_cycle_sale', shown: 'offCycleSale', own: 'ownOffCycle', label: 'Off-Cycle' },
    { field: 'anyday', shown: 'anyday', own: 'ownAnyday', label: 'Anyday' },
  ];
  function recordForSupplier(meta, field) {
    if (!meta || meta._id == null) return null;
    const mine = recordsOf(meta._id).filter((r) => r.type === field && (r.merchant || '').trim());
    return mine[0] || null;
  }
  function applySupplierOverrides(meta) {
    SUPPLIER_FIELDS.forEach((f) => {
      if (meta[f.own] === undefined) meta[f.own] = meta[f.shown] || '';
      const rec = recordForSupplier(meta, f.field);
      meta[f.shown] = rec ? rec.merchant.trim() : meta[f.own];
    });
  }
  window._INV_APPLY_RECORD_BS = function () {
    Object.values(window._INV_ITEM_MAP || {}).forEach((meta) => {
      const v = recordBottleSize(meta); if (v != null) meta.bottleSize = v;
      applySupplierOverrides(meta);
    });
  };
  // item key -> its cells (table row + mobile card), found once per paint. Looking each item's cells up with a document-wide selector
  // (done for every item whenever a stack changed) took seconds with a few hundred items on a big board.
  let invCellIndex = null;
  function cellIndex() {
    if (invCellIndex) return invCellIndex;
    const idx = new Map();
    const get = (k) => { let e = idx.get(k); if (!e) { e = { monthly: [], max: [], off: [], bs: [], sup: [], card: null }; idx.set(k, e); } return e; };
    document.querySelectorAll('#inv-body .inv-monthly, #inv-cards .inv-monthly').forEach((c) => get(c.dataset.key).monthly.push(c));
    document.querySelectorAll('#inv-body .inv-maxcost').forEach((c) => get(c.dataset.key).max.push(c));
    document.querySelectorAll('#inv-body .inv-offcost').forEach((c) => get(c.dataset.key).off.push(c));
    document.querySelectorAll('#inv-body .inv-bs, #inv-cards .inv-bs').forEach((c) => get(c.dataset.key).bs.push(c));
    document.querySelectorAll('#inv-body .inv-supplier-edit').forEach((c) => get(c.dataset.key).sup.push(c));
    document.querySelectorAll('#inv-cards .inv-card').forEach((c) => { get(c.dataset.key).card = c; });
    return (invCellIndex = idx);
  }
  const supplierTitle = (meta, field) => (recordForSupplier(meta, field) ? 'From the price record \u2014 click to edit it there' : 'Click to edit');
  // repaints one item's three merchant cells (table row + mobile card) after a record changed
  function refreshSupplierCells(key) {
    const meta = (window._INV_ITEM_MAP || {})[key]; if (!meta) return;
    applySupplierOverrides(meta); // (not the bottle size: syncBottleSize still has to see that change)
    const ent = cellIndex().get(key); if (!ent) return;
    ent.sup.forEach((cell) => {
      if (cell.querySelector('input')) return; // (being edited by hand)
      const f = SUPPLIER_FIELDS.find((x) => x.field === cell.dataset.field); if (!f) return;
      cell.textContent = meta[f.shown] || '\u2014'; cell.title = supplierTitle(meta, f.field);
    });
    const card = ent.card;
    if (card) {
      card.dataset.annual = meta.annualSale || ''; card.dataset.offcycle = meta.offCycleSale || ''; card.dataset.anyday = meta.anyday || '';
      const text = [meta.annualSale, meta.offCycleSale, meta.anyday].filter(Boolean).join(' \u00b7 ');
      let el = card.querySelector('.inv-card-suppliers');
      if (text) {
        if (!el) { el = document.createElement('div'); el.className = 'inv-card-suppliers'; card.querySelector('.inv-card-header')?.appendChild(el); }
        el.textContent = text;
      } else if (el) el.remove();
    }
  }
  function syncBottleSize(key) {
    const itemMap = window._INV_ITEM_MAP || {};
    const meta = itemMap[key];
    if (!meta || !meta._id) return;
    const v = recordBottleSize(meta);
    if (v == null || Math.abs(v - (Number(meta.bottleSize) || 0)) < 1e-9) return;
    const itemName = meta.name || key;
    const rowEls = () => [...document.querySelectorAll('#inv-body tr[data-key="' + key + '"], #inv-cards .inv-card[data-key="' + key + '"]')];
    // the size moves the run-out, exactly as typing a Bottle Size does (see startMetaEdit): the board's figures for this item wait for it
    (window._INV_STALE_ITEMS = window._INV_STALE_ITEMS || new Set()).add(itemName);
    window.SupplementBoard?.setItemLoading?.(itemName, true);
    rowEls().forEach((e) => e.classList.add('inv-loading'));
    window._INV_DIRTY = true; // see closeInventory
    meta.bottleSize = v;
    document.querySelectorAll('.inv-bs[data-key="' + key + '"]').forEach((el) => { el.textContent = v || '\u2014'; });
    const tr = body.querySelector('tr[data-key="' + key + '"]');
    const onHandCell = tr && tr.querySelector('.inv-onhand');
    const currentCaps = onHandCell ? (Number(onHandCell.dataset.amount) || 0) : 0;
    const dpbCell = tr && tr.querySelector('.inv-dpb');
    if (dpbCell) dpbCell.textContent = fmtLastsFor(meta.bottleSize || 0, meta.dose || 0);
    const base = computeOnHand(window._INV_LOG_ROWS || [])[key] || null;
    refreshRow(key, currentCaps, base ? base.loggedOn : null, itemMap, base);
    rowEls().forEach((e) => e.classList.remove('inv-loading')); // (this list is current; the board's spinner stays until it is)
    fetch('/api/inventory-items?id=' + encodeURIComponent(meta._id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bottle_size: v }),
    }).then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); }).catch((e) => console.error('Bottle size save failed:', e));
  }
  // The header totals: Monthly Cost of the items on screen (so a search / Soon / No Order filter narrows them, like the board's
  // month totals do) -- "Optimal" for items NOT tracked via Separate Budget, "Household" for those that are.
  function updateCostMetrics() {
    const itemMap = window._INV_ITEM_MAP || {};
    let optimal = 0, household = 0, maxSum = 0;
    if (typeof body !== 'undefined' && body) body.querySelectorAll('tr[data-key]').forEach((tr) => {
      if (tr.style.display === 'none') return;
      const meta = itemMap[tr.dataset.key]; if (!meta) return;
      const m = recMonthlyCost(selectedRecord(meta), meta);
      if (m == null) return;
      if (meta.separateBudget) household += m; else { optimal += m; const { mx } = minMax(meta); maxSum += mx != null ? mx : m; }
    });
    [['inv-cost-optimal', optimal], ['inv-cost-max', maxSum], ['inv-cost-household', household]].forEach(([id, v]) => {
      const el = document.getElementById(id); if (!el) return;
      el.textContent = fmtUsd(v);
      el.closest('.inv-metric')?.classList.toggle('is-zero', !(v > 0));
    });
  }
  // Repaints the Price / Monthly Cost cells (table row and mobile card) for one item.
  function refreshPriceCells(key) {
    const meta = (window._INV_ITEM_MAP || {})[key] || {};
    const ent = cellIndex().get(key);
    if (ent) {
      const text = monthlyText(meta), title = priceTitle(meta);
      paintCostCells(ent, meta, text, title);
      ent.bs.forEach((e) => { e.title = bsTitle(meta); });
    }
    refreshSupplierCells(key);
    updateCostMetrics();
    if (typeof queueInvSort === 'function') queueInvSort();
  }

  // The Price Records window for one item.
  let prOv = null;
  const r2 = (x) => Math.round(x * 100) / 100;
  const prParse = (s) => { s = String(s == null ? '' : s).trim().replace(/[$,%\s]/g, ''); if (s === '') return null; const v = evalExpr(s); return Number.isFinite(v) ? v : NaN; };
  const prFmt = { money: (v) => (v == null ? '' : Number(v).toFixed(2)), rate: (v) => (v == null ? '' : String(+Number(v).toFixed(2))), qty: (v) => (v == null ? '' : String(+Number(v).toFixed(3))) };
  function openPriceModal(key, opts) {
    opts = opts || {};
    const itemMap = window._INV_ITEM_MAP || {};
    const meta = itemMap[key];
    if (!meta || !meta._id) return; // not in the catalog yet (nothing to hang records on)
    if (!prOv) {
      prOv = document.createElement('div');
      prOv.id = 'price-overlay'; prOv.className = 'scan-overlay'; prOv.style.display = 'none';
      prOv.innerHTML = `
        <div class="scan-modal pr-modal" role="dialog" aria-modal="true" aria-labelledby="pr-title">
          <div class="scan-modal-head">
            <span id="pr-title">Price Records — <span id="pr-item"></span></span>
            <button class="scan-close-btn" id="pr-close" aria-label="Close">×</button>
          </div>
          <div class="pr-note">Tick the record this item is costed from. Monthly Cost = lowest price ÷ (Bottle Size × Pack Count) × Dose / Day × 30. Autoship % and Autoship $ follow each other.</div>
          <div class="pr-scroll">
            <table class="pr-table">
              <thead><tr>
                <th title="The product's brand: a Payment Stack layer can be set not to apply to some brands">Brand</th><th>Merchant</th><th>Type</th><th>Price</th><th>Autoship %</th><th>Autoship $</th>
                <th>Bottle Size</th><th>Pack Count</th><th>Payment Stack</th><th class="pr-th-r" title="The lowest price less the Payment Stack's subtotal layers (before the layers taken off the subtotal afterwards)">Subtotal</th><th class="pr-th-r" title="Autoship % + the Payment Stack's total % off">% Off</th><th class="pr-th-r">Unit Price</th><th class="pr-th-r">Monthly</th><th></th>
              </tr></thead>
              <tbody id="pr-body"></tbody>
            </table>
            <div class="pr-empty" id="pr-empty">No price records yet.</div>
          </div>
          <datalist id="pr-merchants"></datalist>
          <datalist id="pr-brands"></datalist>
          <div class="snm-footer">
            <button class="snm-cancel" id="pr-add" type="button">+ Add Price Record</button>
            <button class="snm-confirm" id="pr-done" type="button">Done</button>
          </div>
        </div>`;
      document.body.appendChild(prOv);
    }
    const tbody = prOv.querySelector('#pr-body'), emptyEl = prOv.querySelector('#pr-empty');
    prOv.querySelector('#pr-item').textContent = meta.name || key;
    // merchants already known (the Annual Sale / Off-Cycle / Anyday columns and earlier records) as suggestions
    const known = new Set();
    Object.values(itemMap).forEach((m) => [m.annualSale, m.offCycleSale, m.anyday].forEach((v) => { if (v) known.add(v); }));
    priceRecords().forEach((r) => { if (r.merchant) known.add(r.merchant); });
    merchantsAll().forEach((m) => { if (m.name && ![...known].some((k) => merchKey(k) === merchKey(m.name))) known.add(m.name); });
    prOv.querySelector('#pr-merchants').innerHTML = [...known].sort((a, b) => a.localeCompare(b)).map((v) => '<option value="' + escHtml(v).replace(/"/g, '&quot;') + '"></option>').join('');

    // brands entered on any price record (any item) are offered while typing one, so a brand is always spelled the same way
    const fillBrands = () => { prOv.querySelector('#pr-brands').innerHTML = knownBrands().map((v) => '<option value="' + escHtml(v).replace(/"/g, '&quot;') + '"></option>').join(''); };
    fillBrands();

    // With no records yet the window opens on a blank row ready to type into (a "draft"): the record is only created, and
    // saved, once something is entered in it.
    const draftRec = () => ({ id: '', draft: true, brand: '', merchant: '', price: null, autoship_rate: null, autoship_price: null, bottle_size: meta.bottleSize || null, pack_count: null });
    const rowHtml = (r) => '<tr data-id="' + r.id + '"' + (r.draft ? ' data-draft="1"' : '') + '>' +
      '<td><input spellcheck="false" class="pr-in pr-brand" data-f="brand" list="pr-brands" placeholder="Brand" autocomplete="off" value="' + escHtml(r.brand || '').replace(/"/g, '&quot;') + '"></td>' +
      '<td><input spellcheck="false" class="pr-in pr-merchant" data-f="merchant" list="pr-merchants" placeholder="Merchant" autocomplete="off" value="' + escHtml(r.merchant || '').replace(/"/g, '&quot;') + '"></td>' +
      '<td><button type="button" class="pr-type-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="Type"><span class="pr-type-val"></span></button></td>' +
      '<td><input spellcheck="false" class="pr-in pr-num" data-f="price" inputmode="text" placeholder="$" value="' + prFmt.money(r.price) + '"></td>' +
      '<td><input spellcheck="false" class="pr-in pr-num" data-f="autoship_rate" inputmode="text" placeholder="%" value="' + prFmt.rate(r.autoship_rate) + '"></td>' +
      '<td><input spellcheck="false" class="pr-in pr-num" data-f="autoship_price" inputmode="text" placeholder="$" value="' + prFmt.money(r.autoship_price) + '"></td>' +
      '<td><input spellcheck="false" class="pr-in pr-num" data-f="bottle_size" inputmode="text" placeholder="' + (meta.bottleSize || 'caps') + '" value="' + prFmt.qty(r.bottle_size) + '"></td>' +
      '<td><input spellcheck="false" class="pr-in pr-num" data-f="pack_count" inputmode="text" placeholder="1" value="' + prFmt.qty(r.pack_count) + '"></td>' +
      '<td><button type="button" class="pr-stack-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="Payment Stack"><span class="pr-stack-val"></span></button></td>' +
      '<td class="pr-calc pr-sub"></td><td class="pr-calc pr-off"></td><td class="pr-calc pr-unit"></td><td class="pr-calc pr-monthly"></td>' +
      '<td class="pr-acts"><button type="button" class="pr-copy" title="Duplicate this price record" aria-label="Duplicate this price record">' + COPY_SVG + '</button><button type="button" class="pr-del" title="Delete this price record" aria-label="Delete this price record">✕</button></td></tr>';
    // The Payment Stack button: the stack in use; "Select stack" when the merchant has some but none is picked; and "+ New Stack"
    // when it has none (one click then goes straight to making one).
    // Type: which of the item's Annual Sale / Off-Cycle / Anyday columns this record's merchant feeds (blank = none)
    const paintTypeBtn = (tr) => {
      const btn = tr.querySelector('.pr-type-btn'); if (!btn) return;
      const r = tr.dataset.draft ? null : recOfRow(tr);
      const f = r ? SUPPLIER_FIELDS.find((x) => x.field === r.type) : null;
      btn.querySelector('.pr-type-val').textContent = f ? f.label : 'Type';
      btn.classList.toggle('is-empty', !f);
      btn.title = f ? 'This merchant shows in the item\'s ' + f.label + ' column' : 'Pick which column (Annual Sale / Off-Cycle / Anyday) this merchant shows in';
    };
    const paintStackSelect = (tr) => {
      const btn = tr.querySelector('.pr-stack-btn'); if (!btn) return;
      const r = tr.dataset.draft ? null : recOfRow(tr);
      const s = r ? stackById(r.payment_stack_id) : null;
      const has = r ? stacksFor(r.merchant).length : 0;
      let text, empty = false;
      if (s) text = stackText(stackView(s, r.brand)) || '(empty stack)';
      else if (has) { text = 'Select stack'; empty = true; }
      else { text = '+ New Stack'; empty = true; }
      btn.querySelector('.pr-stack-val').textContent = text;
      btn.classList.toggle('is-empty', empty);
      btn.classList.toggle('is-new', empty && !has);
      btn.title = r && !merchKey(r.merchant) && !s ? 'A stack belongs to the merchant: it is kept for this record until a merchant is entered' : text;
    };
    const recOfRow = (tr) => priceRecords().find((x) => Number(x.id) === Number(tr.dataset.id));
    const paintCalc = (tr) => {
      if (tr.dataset.draft) { tr.querySelector('.pr-sub').textContent = '\u2014'; tr.querySelector('.pr-off').textContent = '\u2014'; tr.querySelector('.pr-unit').textContent = '\u2014'; tr.querySelector('.pr-monthly').textContent = '\u2014'; return; }
      const r = recOfRow(tr); if (!r) return;
      // Subtotal: the lowest price after the stack's subtotal layers (but before the layers that come off the subtotal) -- read-only
      const subBase = recBestPrice(r);
      tr.querySelector('.pr-sub').textContent = subBase == null ? '\u2014' : fmtUsd(stackById(r.payment_stack_id) ? stackSubtotal(subBase, stackView(stackById(r.payment_stack_id), r.brand)) : subBase);
      // % Off: the Autoship % plus what the Payment Stack takes off (read-only)
      const off = (Number(r.autoship_rate) > 0 ? Number(r.autoship_rate) : 0) + stackTotalPct(stackView(stackById(r.payment_stack_id), r.brand));
      tr.querySelector('.pr-off').textContent = off > 0 ? fmtPct(off) + '%' : '\u2014';
      const u = recUnitPrice(r, meta.bottleSize), m = recMonthlyCost(r, meta);
      tr.querySelector('.pr-unit').textContent = u == null ? '—' : '$' + (u < 1 ? u.toFixed(4) : u.toFixed(3));
      tr.querySelector('.pr-monthly').textContent = m == null ? '—' : fmtUsd(m);
      paintDim();
    };
    const paintInputs = (tr) => {
      const r = recOfRow(tr); if (!r) return;
      const set = (f, v) => { const i = tr.querySelector('[data-f="' + f + '"]'); if (i && document.activeElement !== i) i.value = v; };
      set('price', prFmt.money(r.price)); set('autoship_rate', prFmt.rate(r.autoship_rate)); set('autoship_price', prFmt.money(r.autoship_price));
      set('bottle_size', prFmt.qty(r.bottle_size)); set('pack_count', prFmt.qty(r.pack_count));
    };
    // Annual Sale first, then Off-Cycle, then Anyday (each cheapest Monthly Cost first), then those with no Type (dearest first); no cost last
    const TYPE_RANK = { annual_sale: 0, off_cycle_sale: 1, anyday: 2 };
    const sortedRecs = () => recordsOf(meta._id).map((r, i) => ({ r, i, k: TYPE_RANK[r.type] ?? 3, m: recMonthlyCost(r, meta) }))
      .sort((a, b) => (a.k - b.k) || (a.m == null) - (b.m == null) || (a.m == null ? 0 : a.k < 3 ? a.m - b.m : b.m - a.m) || (a.i - b.i)).map((x) => x.r);
    // a record that is not the cheapest of its Type is greyed a little (still fully usable)
    const paintDim = () => {
      const low = {};
      priceRecords().filter((x) => Number(x.item_id) === Number(meta._id) && x.type).forEach((x) => { const m = recMonthlyCost(x, meta); if (m != null && (low[x.type] == null || m < low[x.type])) low[x.type] = m; });
      tbody.querySelectorAll('tr[data-id]').forEach((tr) => { const x = recOfRow(tr), m = x && x.type ? recMonthlyCost(x, meta) : null; tr.classList.toggle('pr-dim', m != null && m > low[x.type] + 0.004); });
    };
    // puts the rows in that order again without redrawing them (a Type was just changed); the focused field keeps its focus
    const resortRows = () => {
      const act = document.activeElement, keep = act && tbody.contains(act) ? act : null;
      const byId = new Map([...tbody.querySelectorAll('tr[data-id]')].map((tr) => [String(tr.dataset.id), tr]));
      let moved = false;
      sortedRecs().forEach((r, i) => { const tr = byId.get(String(r.id)); if (tr && tbody.children[i] !== tr) { tbody.insertBefore(tr, tbody.children[i] || null); moved = true; } });
      if (moved && keep && document.activeElement !== keep) keep.focus();
      paintDim();
    };
    const renderRows = () => {
      const recs = sortedRecs();
      tbody.innerHTML = (recs.length ? recs : [draftRec()]).map(rowHtml).join('');
      tbody.querySelectorAll('tr').forEach((tr) => { paintCalc(tr); paintStackSelect(tr); paintTypeBtn(tr); });
      emptyEl.style.display = 'none';
    };
    const savePatch = (id, patch) => fetch('/api/price-records?id=' + encodeURIComponent(id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }).then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); }).catch((e) => { console.error('Price record save failed:', e); });

    // Creates a record for the item (the first one is the one in use until another is picked) and returns it.
    const createRecord = async () => {
      const body = { item_id: meta._id, brand: '', merchant: '', bottle_size: meta.bottleSize || null };
      const res = await fetch('/api/price-records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const rec = { id: j.id, item_id: meta._id, brand: '', merchant: '', price: null, autoship_rate: null, autoship_price: null, bottle_size: meta.bottleSize || null, pack_count: null, sort_order: j.sort_order || 0 };
      priceRecords().push(rec);
      return rec;
    };
    // the draft row becomes a real record on the first thing entered in it (a second field entered while that is still
    // being created waits for it)
    let draftMaking = null;
    const ensureRecord = (tr) => {
      if (!tr.dataset.draft) return Promise.resolve();
      if (!draftMaking) {
        draftMaking = createRecord().then((rec) => {
          tr.dataset.id = rec.id; delete tr.dataset.draft;
        }).finally(() => { draftMaking = null; });
      }
      return draftMaking;
    };
    const stacksChanged = () => { tbody.querySelectorAll('tr').forEach((tr) => { paintCalc(tr); paintStackSelect(tr); }); fillBrands(); refreshAllPriceCells(); };
    // an edit: Autoship % and Autoship $ follow each other (5% off $100 = $95; setting $92.10 makes it 7.9%)
    tbody.onchange = async (e) => {
      const inp = e.target.closest('.pr-in'); if (!inp) return;
      const tr = inp.closest('tr');
      if (tr.dataset.draft) { try { await ensureRecord(tr); } catch (err) { console.error('Add price record failed:', err); return; } }
      const r = recOfRow(tr); if (!r) return;
      const f = inp.dataset.f, patch = {};
      if (f === 'brand') {
        // (which of the stack's layers apply depends on the brand: the stack picker's text and every cost follow)
        r.brand = inp.value.trim(); patch.brand = r.brand;
        paintStackSelect(tr); fillBrands();
      }
      else if (f === 'merchant') {
        r.merchant = inp.value.trim(); patch.merchant = r.merchant;
        ensureMerchant(r.merchant); // (a merchant typed here joins the central Merchants list)
        // a stack belongs to a merchant: moving the record to another one lets go of it
        const st = stackById(r.payment_stack_id);
        if (st && !merchKey(st.merchant) && merchKey(r.merchant)) {
          // (a stack made before the merchant was entered now belongs to it)
          st.merchant = r.merchant; window._INV_DIRTY = true;
          fetch('/api/payment-stacks?id=' + encodeURIComponent(st.id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ merchant: st.merchant }) }).then((res) => res.json()).then((j) => { applyExcluded(j.layers); stacksChanged(); }).catch((err) => console.error('Stack merchant save failed:', err));
        }
        else if (st && merchKey(st.merchant) !== merchKey(r.merchant)) { r.payment_stack_id = null; patch.payment_stack_id = null; }
        paintStackSelect(tr);
      }
      else {
        const v = prParse(inp.value);
        if (Number.isNaN(v) || (v != null && v < 0)) { inp.value = f === 'autoship_rate' ? prFmt.rate(r[f]) : (f === 'price' || f === 'autoship_price') ? prFmt.money(r[f]) : prFmt.qty(r[f]); return; }
        r[f] = v; patch[f] = v;
        if (f === 'price') {
          if (r.autoship_rate != null && v > 0) { r.autoship_price = r2(v * (1 - r.autoship_rate / 100)); patch.autoship_price = r.autoship_price; }
          else if (r.autoship_price != null && v > 0) { r.autoship_rate = r2((1 - r.autoship_price / v) * 100); patch.autoship_rate = r.autoship_rate; }
        } else if (f === 'autoship_rate') {
          if (v != null && r.price > 0) { r.autoship_price = r2(r.price * (1 - v / 100)); patch.autoship_price = r.autoship_price; }
        } else if (f === 'autoship_price') {
          if (v == null) { r.autoship_rate = null; patch.autoship_rate = null; }
          else if (r.price > 0) { r.autoship_rate = r2((1 - v / r.price) * 100); patch.autoship_rate = r.autoship_rate; }
          else { r.autoship_rate = null; patch.autoship_rate = null; }
        }
      }
      paintInputs(tr);
      inp.value = (f === 'merchant' || f === 'brand') ? r[f] : ({ price: prFmt.money, autoship_rate: prFmt.rate, autoship_price: prFmt.money, bottle_size: prFmt.qty, pack_count: prFmt.qty })[f](r[f]);
      paintCalc(tr);
      refreshPriceCells(key);
      if (f === 'merchant' || f === 'brand') window._INV_DIRTY = true;
      savePatch(r.id, patch);
      syncBottleSize(key); // (the item's size follows the record that sets its Monthly Cost)
    };
    // What picking a Type / a Payment Stack does (from the menu, or by typing -- see onkeydown)
    const applyType = (tr, rec, v) => {
      rec.type = v; paintTypeBtn(tr); resortRows();
      syncBottleSize(key);
      refreshPriceCells(key); window._INV_DIRTY = true; // (the Inventory columns follow; the board re-reads on close)
      savePatch(rec.id, { type: v });
    };
    const applyStack = (tr, r, id) => { r.payment_stack_id = id; paintCalc(tr); paintStackSelect(tr); refreshPriceCells(key); savePatch(r.id, { payment_stack_id: id }); };
    // Typing on a focused Type / Payment Stack picker jumps to the best fit, as typing over a native dropdown does ("Ann" -> Annual
    // Sale): the letters add up for a moment, the first option starting with them wins (else one containing them). Up / Down open it.
    let typeBuf = '', typeTimer = null;
    const bestFit = (labels, buf) => { const b = buf.toLowerCase(); const i = labels.findIndex((l) => l.toLowerCase().startsWith(b)); return i >= 0 ? i : labels.findIndex((l) => l.toLowerCase().includes(b)); };
    tbody.onkeydown = async (e) => {
      if (e.key === 'Enter' && e.target.closest('.pr-in')) { e.preventDefault(); e.target.blur(); return; }
      // Up / Down: on to the cell straight above / below (the same column of the next / previous record), as in a spreadsheet --
      // not just to the start / end of the text. (A Type / Stack picker is opened with Enter, Space or a click.)
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !document.querySelector('.pr-stack-menu')) {
        const td = e.target.closest('td'), tr0 = td && td.parentElement;
        if (td && e.target.matches('input, button')) {
          const dir = e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling';
          for (let row = tr0[dir]; row; row = row[dir]) {
            const to = row.cells[td.cellIndex] && row.cells[td.cellIndex].querySelector('input, button:not(:disabled)');
            if (!to) continue;
            e.preventDefault(); to.focus(); if (to.select) to.select();
            return;
          }
        }
        return;
      }
      const btn = e.target.closest('.pr-type-btn, .pr-stack-btn');
      if (!btn || btn.disabled || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1 || e.key === ' ') return;
      e.preventDefault();
      typeBuf += e.key; clearTimeout(typeTimer); typeTimer = setTimeout(() => { typeBuf = ''; }, 900);
      const tr = btn.closest('tr');
      if (btn.classList.contains('pr-type-btn')) {
        if (tr.dataset.draft) { try { await ensureRecord(tr); } catch (err) { return; } }
        const rec = recOfRow(tr); if (!rec) return;
        const opts = [{ v: '', l: 'None' }, ...SUPPLIER_FIELDS.map((f) => ({ v: f.field, l: f.label }))];
        const i = bestFit(opts.map((o) => o.l), typeBuf); if (i < 0) return;
        closeStackMenu(); applyType(tr, rec, opts[i].v);
      } else {
        const r = recOfRow(tr); if (!r) return;
        const list = stacksForSorted(r.merchant, r.brand); if (!list.length) return;
        const i = bestFit(list.map((s) => stackText(stackView(s, r.brand)) || '(empty stack)'), typeBuf); if (i < 0) return;
        closeStackMenu(); applyStack(tr, r, list[i].id);
      }
    };
    tbody.onclick = async (e) => {
      const tr = e.target.closest('tr'); if (!tr) return;
      const typeBtn = e.target.closest('.pr-type-btn');
      if (typeBtn) {
        if (typeBtn.getAttribute('aria-expanded') === 'true') { closeStackMenu(); return; }
        if (tr.dataset.draft) { try { await ensureRecord(tr); } catch (err) { console.error('Add price record failed:', err); return; } }
        const rec = recOfRow(tr); if (!rec) return;
        openChoiceMenu(typeBtn, [{ value: '', label: 'None' }, ...SUPPLIER_FIELDS.map((f) => ({ value: f.field, label: f.label }))], rec.type || '', (v) => applyType(tr, rec, v));
        return;
      }
      const stackBtn = e.target.closest('.pr-stack-btn');
      if (stackBtn && tr.dataset.draft) { try { await ensureRecord(tr); } catch (err) { console.error('Add price record failed:', err); return; } }
      const r = recOfRow(tr); if (!r) return;
      if (stackBtn) {
        if (stackBtn.disabled) return;
        if (stackBtn.getAttribute('aria-expanded') === 'true') { closeStackMenu(); return; }
        // a stack made here is picked for this record straight away
        const launch = (opts) => openStackModal(r.merchant, stacksChanged, (stackId) => { r.payment_stack_id = stackId; savePatch(r.id, { payment_stack_id: stackId }); }, opts);
        // (no merchant yet: its own stack is edited straight away, or a new one started)
        if (!merchKey(r.merchant)) { launch(stackById(r.payment_stack_id) ? { stackId: r.payment_stack_id } : { isNew: true }); return; }
        if (!stacksFor(r.merchant).length) { launch({ isNew: true }); return; }
        openStackMenu(stackBtn, r, {
          // (picking the one already in use lets it go)
          pick: (id) => applyStack(tr, r, id),
          edit: (s) => launch({ stackId: s.id }),
          // a copy is made at once, picked for this record, and opened to edit
          copy: async (s) => {
            try { const c = await copyStack(s); applyStack(tr, r, c.id); stacksChanged(); launch({ stackId: c.id }); }
            catch (err) { console.error('Copy stack failed:', err); }
          },
          create: () => launch({ isNew: true }),
        });
        return;
      }
      if (e.target.closest('.pr-copy')) {
        // a duplicate: every field (merchant, type, prices, sizes, stack) copied, added at the end and opened on its Merchant
        try {
          const body = { item_id: meta._id, brand: r.brand || '', merchant: r.merchant, type: r.type || '', price: r.price, autoship_rate: r.autoship_rate, autoship_price: r.autoship_price, bottle_size: r.bottle_size, pack_count: r.pack_count, payment_stack_id: r.payment_stack_id };
          const res = await fetch('/api/price-records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const j = await res.json();
          priceRecords().push({ ...body, id: j.id, sort_order: j.sort_order || 0 });
          renderRows(); refreshPriceCells(key);
          const mi = tbody.querySelector('tr[data-id="' + j.id + '"] .pr-merchant'); if (mi) { mi.focus(); mi.select(); mi.closest('tr').scrollIntoView({ block: 'nearest' }); }
        } catch (err) { console.error('Duplicate price record failed:', err); }
        return;
      }
      if (e.target.closest('.pr-del')) {
        const all = priceRecords(); all.splice(all.indexOf(r), 1);
        renderRows(); refreshPriceCells(key); syncBottleSize(key);
        fetch('/api/price-records?id=' + encodeURIComponent(r.id), { method: 'DELETE' }).catch((err) => console.error('Price record delete failed:', err));
      }
    };
    prOv.querySelector('#pr-add').onclick = async () => {
      const draft = tbody.querySelector('tr[data-draft]');
      if (draft) { draft.querySelector('.pr-brand').focus(); return; } // (the blank row is already waiting)
      const btn = prOv.querySelector('#pr-add'); btn.disabled = true;
      try {
        const rec = await createRecord();
        renderRows(); refreshPriceCells(key);
        tbody.querySelector('tr[data-id="' + rec.id + '"] .pr-brand')?.focus();
      } catch (err) { console.error('Add price record failed:', err); }
      finally { btn.disabled = false; }
    };
    const close = () => {
      closeStackMenu(); prOv.style.display = 'none'; document.removeEventListener('keydown', onKey, true);
      // a stack started before any merchant was entered, and used by no record, is dropped
      const all = stacksAll(), used = new Set(priceRecords().map((x) => Number(x.payment_stack_id)));
      for (let i = all.length - 1; i >= 0; i--) {
        if (merchKey(all[i].merchant) || used.has(Number(all[i].id))) continue;
        const gone = all.splice(i, 1)[0];
        fetch('/api/payment-stacks?id=' + encodeURIComponent(gone.id), { method: 'DELETE' }).catch((err) => console.error('Stack delete failed:', err));
      }
    };
    const onKey = (e) => {
      if (document.getElementById('stack-overlay')?.style.display === 'flex' || document.querySelector('.pr-stack-menu')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      // Enter with no field focused is the Done button (Enter inside a field only leaves the field: its target is that field)
      if (e.key === 'Enter' && !e.repeat && !e.target.closest('input, button, select, textarea, a, [contenteditable]')) { e.preventDefault(); e.stopPropagation(); close(); }
    };
    prOv.querySelector('#pr-close').onclick = close;
    prOv.querySelector('#pr-done').onclick = close;
    prOv.onclick = (e) => { if (e.target === prOv) close(); };
    document.addEventListener('keydown', onKey, true);
    renderRows();
    prOv.style.display = 'flex';
    setTimeout(() => {
      // (something inside the window already has focus -- a field was clicked in the 40 ms since it opened: leave it there)
      const had = document.activeElement;
      if (had && had !== prOv && prOv.contains(had)) return;
      // opened from the Bottle Size cell: straight into that record's Bottle Size, selected, ready to type over
      const bsInput = opts.focus === 'bottle_size' ? tbody.querySelector('tr[data-id="' + ((selectedRecord(meta) || {}).id) + '"] [data-f="bottle_size"]') : null;
      if (bsInput) { bsInput.focus(); bsInput.select(); return; }
      const mInput = opts.focus === 'merchant' && opts.recId != null ? tbody.querySelector('tr[data-id="' + opts.recId + '"] [data-f="merchant"]') : null;
      if (mInput) { mInput.focus(); mInput.select(); return; }
      (tbody.querySelector('.pr-brand') || prOv.querySelector('#pr-add')).focus();
    }, 40);
  }

  // @@payment-stacks -- Payment Stacks and their Layers (discounts, excluded items, months). See CLAUDE.md "Data model (pricing)".
  // ── Payment Stacks ────────────────────────────────────────────────────────
  // A merchant's stackable discounts ("10% Black Friday sale + 4% loyalty + 3% card"), attached to a Price Record. Each layer
  // is a name, a % off, and "Affects Subtotal":
  //   ticked   -> taken off the record's lowest price (Price or Autoship Price); these add up against that price
  //   unticked -> taken off the SUBTOTAL (the price after the ticked layers); all of these come off that same subtotal in
  //               parallel, not one after another
  // e.g. $1.00, 10% sale (ticked) + 4% loyalty (unticked): subtotal $0.90, loyalty $0.036 -> $0.864.
  const stacksAll = () => (window._INV_STACKS || (window._INV_STACKS = []));
  // A layer's Excluded Brands are shared by every layer of the same merchant, name and % (the server keeps one list and says which
  // layers it now applies to: [{ id, excluded_brands }]) -- put that onto the cached layers; `skipId` = a layer to leave be
  const applyExcluded = (arr, skipId) => {
    if (!Array.isArray(arr)) return;
    const byId = new Map(arr.map((x) => [Number(x.id), x.excluded_brands || []]));
    stacksAll().forEach((s) => (s.layers || []).forEach((l) => { if (byId.has(Number(l.id)) && Number(l.id) !== Number(skipId)) l.excluded_brands = byId.get(Number(l.id)); }));
  };
  const stackById = (id) => (id == null ? null : stacksAll().find((s) => Number(s.id) === Number(id)) || null);
  // Brands entered anywhere -- on a price record's Brand, or in a layer's Excluded Brands (the two feed each other's suggestions) -- each once (case ignored), A-Z; and the key two spellings of one brand share
  const brandKey = (b) => String(b == null ? '' : b).trim().toLowerCase();
  const knownBrands = () => { const seen = new Map(); const add = (v) => { const b = String(v == null ? '' : v).trim(); if (b && !seen.has(b.toLowerCase())) seen.set(b.toLowerCase(), b); }; priceRecords().forEach((r) => add(r.brand)); stacksAll().forEach((s) => (s.layers || []).forEach((l) => (l.excluded_brands || []).forEach(add))); return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })); };
  const merchKey = (m) => String(m == null ? '' : m).trim().toLowerCase();
  const stacksFor = (merchant) => { const k = merchKey(merchant); return k ? stacksAll().filter((s) => merchKey(s.merchant) === k) : []; };
  // ...as the record's picker lists them: the biggest total discount first (then oldest first)
  const stacksForSorted = (merchant, brand) => stacksFor(merchant).sort((a, b) => stackTotalPct(stackView(b, brand)) - stackTotalPct(stackView(a, brand)) || Number(a.id) - Number(b.id));
  const layerPct = (l) => (Number(l.percent) > 0 ? Number(l.percent) : 0);
  const fmtPct = (n) => String(+Number(n).toFixed(2));
  // The total % a stack takes off the base price. The layers that come off the subtotal are worth a little less than their
  // face value, because the ticked layers have already taken a bite out of what they are a % of: 4% off after a 10% sale is
  // 4% of 90% = 3.6% of the base, so 13.6% in all (not 14%).
  function stackTotalPct(s) {
    const layers = (s && s.layers) || [];
    const sub = layers.filter((l) => l.affects_subtotal).reduce((t, l) => t + layerPct(l), 0);
    const post = layers.filter((l) => !l.affects_subtotal).reduce((t, l) => t + layerPct(l), 0);
    const kept = Math.max(0, 1 - sub / 100) * (1 - post / 100);
    return Math.min(100, Math.max(0, (1 - kept) * 100));
  }
  // "13.6%: 10% sale + 4% loyalty" -- the total, then the layers as entered
  function stackText(s) {
    if (!s || !Array.isArray(s.layers)) return '';
    const parts = s.layers.filter((l) => l.percent != null || (l.name || '').trim())
      .map((l) => ((l.percent != null ? fmtPct(l.percent) + '% ' : '') + (l.name || '').trim()).trim());
    if (parts.length === 1) return parts[0]; // (one layer: its total is itself)
    return parts.length ? fmtPct(stackTotalPct(s)) + '%: ' + parts.join(' + ') : '';
  }
  // A layer can exclude Inventory items (coupon codes that do not work on everything): for an item, the stack is just its other layers.
  const stackView = (s, brand) => (!s ? null : { ...s, layers: (s.layers || []).filter((l) => !(brandKey(brand) && Array.isArray(l.excluded_brands) && l.excluded_brands.some((b) => brandKey(b) === brandKey(brand)))) });
  // the price after the ticked (subtotal) layers only
  function stackSubtotal(base, s) {
    const sub = ((s && s.layers) || []).filter((l) => l.affects_subtotal).reduce((t, l) => t + layerPct(l), 0);
    return Math.max(0, base * (1 - sub / 100));
  }
  function stackNet(base, s) {
    const post = ((s && s.layers) || []).filter((l) => !l.affects_subtotal).reduce((t, l) => t + layerPct(l), 0);
    return Math.max(0, stackSubtotal(base, s) * (1 - post / 100));
  }
  // What a NEW item on the board starts with as its Price / bottle: the SUBTOTAL of the price record the item is costed from
  // (its lowest price less the subtotal layers of its Payment Stack, not the post-subtotal ones), per bottle of the pack --
  // but only when that record's merchant is the order the item is being added to. null = no default (leave it blank).
  // A record can be used in a month unless its Payment Stack is limited to certain months (Black Friday, Prime Day, February...) that
  // do not include it. (No month given = no restriction applies.)
  const recAvailableIn = (r, monthName) => {
    if (!monthName) return true;
    const ms = (stackById(r.payment_stack_id) || {}).months || [];
    return !ms.length || ms.some((m) => merchKey(m) === merchKey(monthName));
  };
  // The record a new item starts from (and its price): among the records usable in that month (see recAvailableIn), the typed ones if
  // there are any (else all), those of the order's merchant, the cheapest. null = none (leave the Price blank).
  function defaultItemRecord(itemName, orderName, monthName) {
    const meta = (window._INV_ITEM_MAP || {})[merchKey(itemName)];
    if (!meta || meta._id == null) return null;
    const usable = recordsOf(meta._id).filter((r) => recAvailableIn(r, monthName));
    const typed = usable.filter((r) => r.type);
    const cands = (typed.length ? typed : usable).filter((r) => merchKey(r.merchant) && merchKey(r.merchant) === merchKey(orderName) && recBestPrice(r) != null);
    const rec = cands.sort((a, b) => recBestPrice(a) - recBestPrice(b))[0];
    if (!rec) return null;
    const base = recBestPrice(rec);
    if (base == null) return null;
    const s = stackById(rec.payment_stack_id);
    const sub = s ? stackSubtotal(base, stackView(s, rec.brand)) : base;
    const pack = Number(rec.pack_count) > 0 ? Number(rec.pack_count) : 1;
    return { rec, price: Math.round((sub / pack) * 100) / 100 };
  }
  function defaultItemPrice(itemName, orderName, monthName) { const d = defaultItemRecord(itemName, orderName, monthName); return d ? d.price : null; }
  // What the board shows over a Price it defaulted from a record: its details, ready to print. null = that record no longer exists,
  // undefined = the price records have not been read yet.
  function priceRecordInfo(id) {
    const rec = priceRecords().find((r) => Number(r.id) === Number(id));
    if (!rec) return window._INV_PRICES_LOADED ? null : undefined;
    const st = stackById(rec.payment_stack_id), sv = stackView(st, rec.brand);
    const rows = [];
    if (rec.price > 0) rows.push(['Price', fmtUsd(rec.price)]);
    if (rec.autoship_price > 0) rows.push(['Autoship', fmtUsd(rec.autoship_price) + (Number(rec.autoship_rate) > 0 ? ' (' + fmtPct(rec.autoship_rate) + '% off)' : '')]);
    if (Number(rec.pack_count) > 1) rows.push(['Pack', rec.pack_count + ' bottles']);
    if (sv && stackText(sv)) rows.push(['Payment Stack', stackText(sv)]);
    if (st && (st.months || []).length) rows.push(['Only in', st.months.join(', ')]);
    return { merchant: rec.merchant || 'Price record', brand: rec.brand || '', type: (SUPPLIER_FIELDS.find((f) => f.field === rec.type) || {}).label || '', rows };
  }
  if (window.InventoryWriter) { window.InventoryWriter.defaultItemPrice = defaultItemPrice; window.InventoryWriter.defaultItemRecord = defaultItemRecord; window.InventoryWriter.priceRecordInfo = priceRecordInfo; } // (the board asks for these when an item is added)
  // what the record really costs: its lowest price, less its Payment Stack (if it has one)
  function recNetPrice(r) {
    const b = recBestPrice(r);
    if (b == null) return null;
    const s = stackById(r.payment_stack_id);
    return s ? stackNet(b, stackView(s, r.brand)) : b;
  }
  // every item's Monthly Cost (a stack changed): one pass over the cells, then the totals and the order once
  const refreshAllPriceCells = () => {
    const itemMap = window._INV_ITEM_MAP || {};
    cellIndex().forEach((ent, key) => {
      const meta = itemMap[key]; if (!meta) return;
      const text = monthlyText(meta), title = priceTitle(meta);
      paintCostCells(ent, meta, text, title);
    });
    updateCostMetrics();
    if (typeof queueInvSort === 'function') queueInvSort();
  };

  // The Payment Stack dropdown: one row per stack (click to use it -- or to let it go if it is the one in use) with a pencil to
  // edit that stack, and "+ New Stack" last. Opens under its button like the Order Status menu.
  let stMenu = null;
  const PENCIL_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 2.5 13.5 5 5.5 13H3v-2.5z"/><path d="M9.5 4 12 6.5"/></svg>';
  const stMenuOnDown = (e) => { if (stMenu && !stMenu.contains(e.target) && !e.target.closest('.pr-stack-btn, .pr-type-btn, .st-month-btn')) { if (stMenu._pinned && e.button !== 0) return; closeStackMenu(); } };
  // Escape closes. Up / Down (and Home / End) move a highlight through the rows, Enter picks the highlighted one (with none highlighted
  // Enter / Space fall through to the button, which closes the menu again).
  const stMenuOnKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); closeStackMenu(); return; }
    if (!stMenu || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const rows = () => [...stMenu.querySelectorAll(':scope > .ship-ctx-item')];
    const hiOf = (rs) => rs.findIndex((r) => r.classList.contains('kb-hi'));
    const show = (rs, i) => { rs.forEach((r, k) => r.classList.toggle('kb-hi', k === i)); if (rs[i]) rs[i].scrollIntoView({ block: 'nearest' }); };
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      const rs = rows(); if (!rs.length) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      let i = hiOf(rs);
      if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = rs.length - 1;
      else if (i < 0) { const a = rs.findIndex((r) => r.classList.contains('ctx-active')); i = a >= 0 ? a : (e.key === 'ArrowDown' ? 0 : rs.length - 1); }
      else i = (i + (e.key === 'ArrowDown' ? 1 : -1) + rs.length) % rs.length;
      show(rs, i);
    } else if (e.key === 'Enter') {
      const rs = rows(), i = hiOf(rs); if (i < 0) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const menu = stMenu;
      rs[i].click();
      if (stMenu === menu) { const after = rows(); show(after, Math.min(i, after.length - 1)); } // (a tick menu stays open: keep the highlight)
    }
  };
  function closeStackMenu() {
    if (stMenu) { stMenu.remove(); stMenu = null; }
    document.removeEventListener('mousedown', stMenuOnDown, true);
    document.removeEventListener('keydown', stMenuOnKey, true);
    document.querySelectorAll('.pr-stack-btn[aria-expanded="true"], .pr-type-btn[aria-expanded="true"], .st-month-btn[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }
  function openChoiceMenu(btn, items, current, onPick) {
    closeStackMenu();
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu pr-stack-menu';
    menu.setAttribute('role', 'listbox');
    items.forEach((it) => {
      const on = String(it.value) === String(current);
      const row = document.createElement('div');
      row.className = 'ship-ctx-item' + (on ? ' ctx-active' : '');
      row.dataset.value = it.value; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(on));
      row.textContent = it.label;
      row.addEventListener('click', () => { closeStackMenu(); onPick(it.value); });
      menu.appendChild(row);
    });
    const r = btn.getBoundingClientRect();
    menu.style.left = r.left + 'px'; menu.style.top = (r.bottom + 4) + 'px'; menu.style.minWidth = r.width + 'px';
    document.body.appendChild(menu);
    stMenu = menu;
    btn.setAttribute('aria-expanded', 'true');
    const mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - mr.width - 8) + 'px';
    if (mr.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, r.top - mr.height - 4) + 'px';
    document.addEventListener('mousedown', stMenuOnDown, true);
    document.addEventListener('keydown', stMenuOnKey, true);
  }
  const STACK_MONTHS = ['Black Friday', 'Prime Day', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // A new stack made as a copy of an existing one (same merchant, same layers), saved straight away; returns it.
  async function copyStack(src) {
    const layers = (src.layers || []).map((l) => ({ name: l.name || '', percent: l.percent, affects_subtotal: l.affects_subtotal ? 1 : 0, excluded_brands: l.excluded_brands || [] }));
    const res = await fetch('/api/payment-stacks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ merchant: src.merchant, months: src.months || [], layers }) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    const s = { id: j.id, merchant: src.merchant, months: (src.months || []).slice(), sort_order: j.sort_order || 0, layers: layers.map((l, i) => ({ id: j.layer_ids[i], stack_id: j.id, sort_order: i + 1, ...l })) };
    stacksAll().push(s);
    return s;
  }
  const COPY_SVG = '<svg viewBox="0 0 1200 1200" fill="currentColor" aria-hidden="true"><path d="m1128 24h-768c-26.531 0-48 21.469-48 48v240h-240c-26.531 0-48 21.469-48 48v768c0 26.531 21.469 48 48 48h768c26.531 0 48-21.469 48-48v-240h240c26.531 0 48-21.469 48-48v-768c0-26.531-21.469-48-48-48zm-336 1056h-672v-672h672zm288-288h-192v-432c0-26.531-21.469-48-48-48h-432v-192h672z"/></svg>';
  // A menu of tick-able rows: clicking one toggles it and the menu STAYS open (outside click / Escape closes it); onChange gets the
  // ticked values in the list's order. A "Clear" row appears once something is ticked.
  function openToggleMenu(btn, values, current, onChange) {
    closeStackMenu();
    const sel = new Set(current);
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu pr-stack-menu'; menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-multiselectable', 'true');
    const draw = () => {
      menu.innerHTML = '';
      values.forEach((v) => {
        const on = sel.has(v), row = document.createElement('div');
        row.className = 'ship-ctx-item pr-tog' + (on ? ' ctx-active' : ''); row.dataset.value = v; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(on));
        row.innerHTML = '<span class="pr-tog-box">' + (on ? '\u2713' : '') + '</span><span>' + escHtml(v) + '</span>';
        row.addEventListener('click', () => { if (sel.has(v)) sel.delete(v); else sel.add(v); draw(); onChange(values.filter((x) => sel.has(x))); });
        menu.appendChild(row);
      });
      if (sel.size) {
        const clr = document.createElement('div');
        clr.className = 'ship-ctx-item pr-sm-new'; clr.textContent = 'Clear';
        clr.addEventListener('click', () => { sel.clear(); draw(); onChange([]); });
        menu.appendChild(clr);
      }
    };
    draw();
    const r = btn.getBoundingClientRect();
    menu.style.left = r.left + 'px'; menu.style.top = (r.bottom + 4) + 'px'; menu.style.minWidth = Math.max(r.width, 170) + 'px';
    document.body.appendChild(menu);
    stMenu = menu;
    btn.setAttribute('aria-expanded', 'true');
    const mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - mr.width - 8) + 'px';
    if (mr.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, window.innerHeight - mr.height - 8) + 'px';
    document.addEventListener('mousedown', stMenuOnDown, true);
    document.addEventListener('keydown', stMenuOnKey, true);
  }
  function openStackMenu(btn, rec, cb) {
    closeStackMenu();
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu pr-stack-menu';
    menu.setAttribute('role', 'listbox');
    stacksForSorted(rec.merchant, rec.brand).forEach((s) => {
      const inUse = Number(rec.payment_stack_id) === Number(s.id);
      const row = document.createElement('div');
      row.className = 'ship-ctx-item pr-sm-item' + (inUse ? ' ctx-active' : '');
      row.dataset.id = s.id; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(inUse));
      const text = document.createElement('span'); text.className = 'pr-sm-text'; text.textContent = stackText(stackView(s, rec.brand)) || '(empty stack)'; text.title = text.textContent;
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'pr-sm-edit'; edit.title = 'Edit this stack'; edit.setAttribute('aria-label', 'Edit this stack'); edit.innerHTML = PENCIL_SVG;
      edit.addEventListener('click', (e) => { e.stopPropagation(); closeStackMenu(); cb.edit(s); });
      const copy = document.createElement('button');
      copy.type = 'button'; copy.className = 'pr-sm-copy'; copy.title = 'Copy this stack into a new one'; copy.setAttribute('aria-label', 'Copy this stack into a new one'); copy.innerHTML = COPY_SVG;
      copy.addEventListener('click', (e) => { e.stopPropagation(); closeStackMenu(); cb.copy(s); });
      const mt = (s.months || []).join(', ');
      const tag = mt ? Object.assign(document.createElement('span'), { className: 'pr-sm-tag', textContent: mt, title: 'Associated with ' + mt }) : null;
      row.append(...(tag ? [text, tag] : [text]), edit, copy);
      row.addEventListener('click', () => { closeStackMenu(); cb.pick(inUse ? null : s.id); });
      menu.appendChild(row);
    });
    const nw = document.createElement('div');
    nw.className = 'ship-ctx-item pr-sm-new'; nw.textContent = '+ New Stack';
    nw.addEventListener('click', () => { closeStackMenu(); cb.create(); });
    menu.appendChild(nw);
    const r = btn.getBoundingClientRect();
    // as wide as its longest line needs (every stack on one row), up to the Inventory window's own width
    const invR = (document.getElementById('tab-inventory') || document.body).getBoundingClientRect();
    const lo = Math.max(8, invR.left + 8), hi = Math.min(window.innerWidth - 8, invR.right - 8);
    menu.style.maxWidth = (hi - lo) + 'px';
    menu.style.left = lo + 'px'; menu.style.top = (r.bottom + 4) + 'px'; menu.style.minWidth = Math.min(r.width, hi - lo) + 'px';
    document.body.appendChild(menu);
    stMenu = menu;
    btn.setAttribute('aria-expanded', 'true');
    const mr = menu.getBoundingClientRect();
    menu.style.left = Math.max(lo, Math.min(r.left, hi - mr.width)) + 'px';
    if (mr.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, r.top - mr.height - 4) + 'px';
    document.addEventListener('mousedown', stMenuOnDown, true);
    document.addEventListener('keydown', stMenuOnKey, true);
  }

  // The Payment Stack window for one merchant: opts.stackId edits that stack; opts.isNew starts a new one (created on the first
  // thing entered). onChange runs whenever a stack or layer was changed.
  let stOv = null;
  function openStackModal(merchant, onChange, onCreate, opts) {
    opts = opts || {};
    merchant = String(merchant || '').trim(); // (blank: a stack made before its price record has a merchant)
    if (!stOv) {
      stOv = document.createElement('div');
      stOv.id = 'stack-overlay'; stOv.className = 'scan-overlay'; stOv.style.display = 'none';
      stOv.innerHTML = `
        <div class="scan-modal st-modal" role="dialog" aria-modal="true" aria-labelledby="st-title">
          <div class="scan-modal-head">
            <span id="st-title">Payment Stack — <span id="st-merchant"></span></span>
            <button class="scan-close-btn" id="st-close" aria-label="Close">×</button>
          </div>
          <div class="pr-note">Discounts that stack when paying here. <b>Affects subtotal</b> ticked: taken off the lowest price (a $92 price with a 10% layer is $9.20 off, $82.80). Unticked: taken off that subtotal afterwards, all in parallel (a 4% layer is 4% of $82.80, not of $92).</div>
          <div class="st-list" id="st-list"></div>
          <datalist id="st-layer-names"></datalist>
          <datalist id="st-brand-names"></datalist>
          <div class="snm-footer">
            <button class="snm-confirm" id="st-done" type="button">Done</button>
          </div>
        </div>`;
      document.body.appendChild(stOv);
    }
    stOv.querySelector('#st-merchant').textContent = merchant || '(merchant not entered yet)';
    const list = stOv.querySelector('#st-list');
    const only = { id: opts.stackId || null }; // (the one stack shown; none yet for a new one)
    const mine = () => (only.id ? stacksAll().filter((s) => Number(s.id) === Number(only.id) && (!merchant || merchKey(s.merchant) === merchKey(merchant))) : []);
    // Every layer name used on any stack (any merchant) is offered while typing one, so the same discount is called the same thing
    const fillNames = () => {
      const seen = new Map();
      stacksAll().forEach((s) => (s.layers || []).forEach((l) => { const n = (l.name || '').trim(); if (n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n); }));
      stOv.querySelector('#st-layer-names').innerHTML = [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).map((n) => '<option value="' + escHtml(n).replace(/"/g, '&quot;') + '"></option>').join('');
    };
    fillNames();
    const changed = () => { fillNames(); fillBrandNames(); try { onChange && onChange(); } catch (e) { console.error(e); } };
    const attrEsc = (s) => escHtml(s).replace(/"/g, '&quot;');
    const layerHtml = (l) => '<div class="st-row" data-id="' + (l.id || '') + '"' + (l.draft ? ' data-draft="1"' : '') + ' data-excl="' + attrEsc(JSON.stringify((l.excluded_brands || []).map(String))) + '">' +
      '<span class="st-grip" title="Drag to reorder" aria-label="Drag to reorder">\u22ee\u22ee</span>' +
      '<input spellcheck="false" class="pr-in pr-num st-pct" inputmode="text" placeholder="%" value="' + (l.percent == null ? '' : fmtPct(l.percent)) + '"><span class="st-pctsign" aria-hidden="true">%</span>' +
      '<input spellcheck="false" class="pr-in st-name" list="st-layer-names" placeholder="Name (e.g. loyalty)" autocomplete="off" value="' + attrEsc(l.name || '') + '">' +
      '<label class="st-chk" title="Ticked: taken off the lowest price. Unticked: taken off the subtotal afterwards, in parallel with the other unticked layers."><input type="checkbox" class="st-sub"' + (l.affects_subtotal ? ' checked' : '') + '> Affects subtotal</label>' +
      '<div class="st-excl" title="Brands this layer does NOT apply to (a coupon that is not valid on them): price records with one of these Brands skip the layer"><span class="st-chips"></span><input spellcheck="false" class="st-excl-in" list="st-brand-names" placeholder="Excluded brands\u2026" autocomplete="off"></div>' +
      '<button type="button" class="pr-del st-x" title="Delete this layer" aria-label="Delete this layer">✕</button></div>';
    const blankLayer = () => ({ id: '', draft: true, name: '', percent: null, affects_subtotal: 0, excluded_brands: [] });
    const exclOf = (row) => { try { return JSON.parse(row.dataset.excl || '[]').map(String); } catch { return []; } };
    const paintChips = (row) => {
      row.querySelector('.st-chips').innerHTML = exclOf(row).map((b) => '<span class="st-chip" data-b="' + attrEsc(b) + '">' + escHtml(b) + '<button type="button" class="st-chip-x" title="Apply this layer to this brand again" aria-label="Remove">\u00d7</button></span>').join('');
      row.querySelector('.st-excl-in').placeholder = exclOf(row).length ? '+ add' : 'Excluded brands\u2026';
    };
    // the brands entered on the price records are what a layer can be told not to apply to
    const fillBrandNames = () => { stOv.querySelector('#st-brand-names').innerHTML = knownBrands().map((n) => '<option value="' + attrEsc(n) + '"></option>').join(''); };
    fillBrandNames();
    const monthsOfCard = (card) => { try { return JSON.parse(card.dataset.months || '[]'); } catch { return []; } };
    const monthBtnHtml = (ms) => '<button type="button" class="st-month-btn' + (ms && ms.length ? '' : ' is-empty') + '" title="Associate this stack with one or more months (e.g. Black Friday, Prime Day)" aria-haspopup="listbox" aria-expanded="false">' + (ms && ms.length ? escHtml(ms.join(', ')) : '+ Month') + '</button>';
    const cardHtml = (s) => '<div class="st-card" data-id="' + (s.id || '') + '"' + (s.draft ? ' data-draft="1"' : '') + ' data-months="' + attrEsc(JSON.stringify(s.months || [])) + '">' +
      '<div class="st-head"><span class="st-text">' + escHtml(stackText(s) || 'New stack') + '</span>' + monthBtnHtml(s.months) + '<button type="button" class="st-delstack" title="Delete this stack">Delete stack</button></div>' +
      '<div class="st-layers">' + ((s.layers && s.layers.length) ? s.layers : [blankLayer()]).map(layerHtml).join('') + '</div>' +
      '<button type="button" class="st-addlayer">+ Layer</button></div>';
    const stackOfCard = (card) => stacksAll().find((s) => Number(s.id) === Number(card.dataset.id));
    // The saved order follows the order on screen: used after a drag, and after a blank layer is filled in (several can be added
    // at once and filled in any order, so the order they get saved in need not be the order they sit in)
    const applyDomOrder = (card) => {
      const s = stackOfCard(card); if (!s) return;
      const ids = [...card.querySelectorAll('.st-layers .st-row:not([data-draft])')].map((r) => Number(r.dataset.id));
      const byId = new Map(s.layers.map((l) => [Number(l.id), l]));
      const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
      if (ordered.length !== s.layers.length) return;
      s.layers = ordered;
      ordered.forEach((l, i) => {
        if (Number(l.sort_order) === i + 1) return;
        l.sort_order = i + 1;
        send('/api/stack-layers?id=' + encodeURIComponent(l.id), 'PATCH', { sort_order: i + 1 }).catch((err) => console.error('Layer order save failed:', err));
      });
    };
    // Layers are re-ordered by dragging their grip; the new order is what gets saved (and what the stack's text reads)
    const initSort = (card) => {
      const box = card.querySelector('.st-layers');
      if (!box || box._sortable || typeof Sortable === 'undefined') return;
      box._sortable = new Sortable(box, {
        animation: 150, handle: '.st-grip', draggable: '.st-row:not([data-draft])',
        forceFallback: true, fallbackOnBody: true, ghostClass: 'st-ghost', chosenClass: 'st-chosen', dragClass: 'st-dragging',
        onEnd: () => { applyDomOrder(card); paintText(card); changed(); },
      });
    };
    const render = () => {
      const stacks = mine();
      list.innerHTML = (stacks.length ? stacks : [{ id: '', draft: true, layers: [] }]).map(cardHtml).join('');
      list.querySelectorAll('.st-card').forEach(initSort);
      list.querySelectorAll('.st-row').forEach(paintChips);
    };
    const layerOfRow = (row) => { const s = stackOfCard(row.closest('.st-card')); return s ? s.layers.find((l) => Number(l.id) === Number(row.dataset.id)) : null; };
    const paintText = (card) => { const s = stackOfCard(card); card.querySelector('.st-text').textContent = (s && stackText(s)) || 'New stack'; };
    const readRow = (row) => {
      const pct = prParse(row.querySelector('.st-pct').value);
      return { name: row.querySelector('.st-name').value.trim(), percent: Number.isNaN(pct) || (pct != null && pct < 0) ? null : pct, affects_subtotal: row.querySelector('.st-sub').checked ? 1 : 0, excluded_brands: exclOf(row) };
    };
    // what the server says is now in force for this layer's shared Excluded Brands: onto the cache, and onto the row on screen
    // (unless a newer edit of that row is already under way -- its own answer will follow)
    const syncExcl = (res, row, tok) => {
      const mine = row && Number(row.dataset.id);
      const stale = !!row && row._tok !== tok;
      applyExcluded(res && res.layers, stale ? mine : null);
      if (!row || stale || !res || !Array.isArray(res.layers)) return;
      const me = res.layers.find((x) => Number(x.id) === mine);
      if (!me) return;
      const l = layerOfRow(row); if (l) l.excluded_brands = me.excluded_brands || [];
      if (JSON.stringify(exclusion(me.excluded_brands)) !== JSON.stringify(exclOf(row))) { row.dataset.excl = JSON.stringify(me.excluded_brands || []); paintChips(row); }
    };
    const exclusion = (a) => (Array.isArray(a) ? a : []).map(String);
    const json = (res) => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); };
    const send = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(json);

    // the stack's one-line text (and its total %) at the top of the card follows every keystroke, not just leaving the field
    const paintLive = (card) => {
      const layers = [...card.querySelectorAll('.st-row')].map(readRow);
      card.querySelector('.st-text').textContent = stackText({ layers }) || 'New stack';
    };
    list.oninput = (e) => { const inp = e.target.closest('.st-name, .st-pct, .st-sub'); if (inp) paintLive(inp.closest('.st-card')); };
    const setExcl = (row, brands) => { row.dataset.excl = JSON.stringify(brands); paintChips(row); list.onchange({ target: row.querySelector('.st-excl-in'), _excl: true }); };
    // typed text -> the brand: spelled as the one already known when there is one (any case), otherwise as typed -- a brand can be
    // excluded here before any price record has it (and is then offered in the Brand column)
    const brandFor = (text) => {
      const q = brandKey(text); if (!q) return null;
      return knownBrands().find((b) => brandKey(b) === q) || String(text).trim();
    };
    const addExclFromInput = (inp) => {
      const row = inp.closest('.st-row'), b = brandFor(inp.value);
      if (!b) return;
      inp.value = '';
      const cur = exclOf(row); if (!cur.some((x) => brandKey(x) === brandKey(b))) setExcl(row, [...cur, b]);
    };
    // (the list element outlives each opening of the window: the previous opening's listeners are taken off first, or a click on a
    // chip's x would be handled twice -- the second time on a chip already gone)
    (list._exclListeners || []).forEach(([type, fn]) => list.removeEventListener(type, fn));
    list._exclListeners = [
      ['change', (e) => { const inp = e.target.closest('.st-excl-in'); if (inp && !e._excl) addExclFromInput(inp); }],
      ['keydown', (e) => { if (e.key === 'Enter' && e.target.closest('.st-excl-in')) { e.preventDefault(); addExclFromInput(e.target); } }],
      ['keydown', (e) => {
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || document.querySelector('.pr-stack-menu')) return;
        const col = ['st-pct', 'st-name', 'st-sub', 'st-excl-in'].find((c) => e.target.classList && e.target.classList.contains(c)); if (!col) return;
        const rows = [...list.querySelectorAll('.st-row')], at = rows.indexOf(e.target.closest('.st-row')), to = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
        const el = to && to.querySelector('.' + col); if (!el) return;
        e.preventDefault(); el.focus(); if (el.select && el.type !== 'checkbox') el.select();
      }],
      ['click', (e) => {
        const x = e.target.closest('.st-chip-x'); if (!x) return;
        const row = x.closest('.st-row'), b = x.closest('.st-chip').dataset.b;
        setExcl(row, exclOf(row).filter((n) => n !== b));
      }],
    ];
    list._exclListeners.forEach(([type, fn]) => list.addEventListener(type, fn));
    list.onchange = async (e) => {
      const inp = e.target.closest('.st-name, .st-pct, .st-sub, .st-excl-in'); if (!inp) return;
      const isExcl = inp.classList.contains('st-excl-in');
      if (isExcl && !e._excl) return; // (typing in the lookup is not a change; picking an item is -- see addExclFromInput)
      const row = inp.closest('.st-row'), card = inp.closest('.st-card');
      const vals = readRow(row);
      const tok = row._tok = (row._tok || 0) + 1;
      const busyId = card.dataset.draft ? null : Number(card.dataset.id); // (a saved stack: its items' Monthly Cost shows a spinner meanwhile)
      if (busyId) setStackBusy(busyId, true);
      try {
        if (card.dataset.draft || row.dataset.draft) {
          if (!vals.name && vals.percent == null) return; // (nothing real entered yet: a lone tick creates nothing)
          if (card.dataset.draft) {
            // the first entry creates the stack together with its first layer
            if (!card._making) card._making = send('/api/payment-stacks', 'POST', { merchant, months: monthsOfCard(card), layers: [vals] }).then((j) => {
              const s = { id: j.id, merchant, months: monthsOfCard(card), sort_order: j.sort_order || 0, layers: [{ id: j.layer_ids[0], stack_id: j.id, ...vals }] };
              stacksAll().push(s);
              row.dataset.id = j.layer_ids[0]; syncExcl(j, row, tok);
              only.id = j.id;
              if (onCreate) { try { onCreate(s.id); } catch (e) { console.error(e); } } // (the record this was started from takes it)
              card.dataset.id = j.id; delete card.dataset.draft; row.dataset.id = j.layer_ids[0]; delete row.dataset.draft;
            }).finally(() => { card._making = null; });
            await card._making;
          } else {
            if (!row._making) row._making = send('/api/stack-layers', 'POST', { stack_id: Number(card.dataset.id), ...vals }).then((j) => {
              stackOfCard(card).layers.push({ id: j.id, stack_id: Number(card.dataset.id), sort_order: j.sort_order || 0, ...vals });
              row.dataset.id = j.id; delete row.dataset.draft;
              syncExcl(j, row, tok);
              applyDomOrder(card);
            }).finally(() => { row._making = null; });
            await row._making;
          }
        } else {
          const l = layerOfRow(row); if (!l) return;
          const patch = {};
          if (inp.classList.contains('st-name')) { l.name = vals.name; patch.name = vals.name; }
          else if (inp.classList.contains('st-pct')) { l.percent = vals.percent; patch.percent = vals.percent; inp.value = vals.percent == null ? '' : fmtPct(vals.percent); }
          else if (isExcl) { l.excluded_brands = vals.excluded_brands; patch.excluded_brands = vals.excluded_brands; }
          else { l.affects_subtotal = vals.affects_subtotal; patch.affects_subtotal = vals.affects_subtotal; }
          paintText(card);
          syncExcl(await send('/api/stack-layers?id=' + encodeURIComponent(l.id), 'PATCH', patch), row, tok);
        }
        if (inp.classList.contains('st-pct')) inp.value = vals.percent == null ? '' : fmtPct(vals.percent);
        paintText(card); changed();
      } catch (err) { console.error('Stack save failed:', err); }
      finally { if (busyId) setStackBusy(busyId, false); }
    };
    list.onkeydown = (e) => { if (e.key === 'Enter' && e.target.closest('.st-name, .st-pct')) { e.preventDefault(); e.target.blur(); } };
    list.onclick = async (e) => {
      const card = e.target.closest('.st-card'); if (!card) return;
      if (e.target.closest('.st-addlayer')) {
        // (blank layers are only saved once something is typed in them, so any number can be added up front)
        card.querySelector('.st-layers').insertAdjacentHTML('beforeend', layerHtml(blankLayer()));
        const rows = card.querySelectorAll('.st-row'), nr = rows[rows.length - 1];
        paintChips(nr); nr.querySelector('.st-pct').focus();
        return;
      }
      const monthBtn = e.target.closest('.st-month-btn');
      if (monthBtn) {
        if (monthBtn.getAttribute('aria-expanded') === 'true') { closeStackMenu(); return; }
        // any number of months: each click ticks / unticks one and the menu stays open
        openToggleMenu(monthBtn, STACK_MONTHS, monthsOfCard(card), (ms) => {
          card.dataset.months = JSON.stringify(ms);
          monthBtn.textContent = ms.length ? ms.join(', ') : '+ Month'; monthBtn.classList.toggle('is-empty', !ms.length);
          const s = stackOfCard(card);
          if (s) { s.months = ms; send('/api/payment-stacks?id=' + encodeURIComponent(s.id), 'PATCH', { months: ms }).catch((err) => console.error('Month save failed:', err)); changed(); }
        });
        return;
      }
      if (e.target.closest('.st-x')) {
        const row = e.target.closest('.st-row');
        if (row.dataset.draft) { if (!card.dataset.draft || card.querySelectorAll('.st-row').length > 1) row.remove(); else { row.querySelector('.st-name').value = ''; row.querySelector('.st-pct').value = ''; row.querySelector('.st-sub').checked = false; } return; }
        const l = layerOfRow(row), s = stackOfCard(card); if (!l || !s) return;
        s.layers.splice(s.layers.indexOf(l), 1);
        row.remove();
        if (!card.querySelector('.st-row')) card.querySelector('.st-layers').insertAdjacentHTML('beforeend', layerHtml(blankLayer()));
        paintText(card); changed();
        setStackBusy(s.id, true);
        fetch('/api/stack-layers?id=' + encodeURIComponent(l.id), { method: 'DELETE' }).catch((err) => console.error('Layer delete failed:', err)).finally(() => setStackBusy(s.id, false));
        return;
      }
      if (e.target.closest('.st-delstack')) {
        if (card.dataset.draft) { render(); return; }
        const s = stackOfCard(card); if (!s) return;
        const used = priceRecords().filter((r) => Number(r.payment_stack_id) === Number(s.id)).length;
        if (used && !confirm('Delete this stack? ' + used + (used === 1 ? ' price record uses it' : ' price records use it') + ' and will go back to the plain price.')) return;
        const all = stacksAll(); all.splice(all.indexOf(s), 1);
        priceRecords().forEach((r) => { if (Number(r.payment_stack_id) === Number(s.id)) r.payment_stack_id = null; });
        fetch('/api/payment-stacks?id=' + encodeURIComponent(s.id), { method: 'DELETE' }).catch((err) => console.error('Stack delete failed:', err));
        close(); // (this window was for that one stack)
      }
    };
    const close = () => { stOv.style.display = 'none'; document.removeEventListener('keydown', onKey, true); changed(); };
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.pr-stack-menu')) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); close(); } };
    stOv.querySelector('#st-close').onclick = close;
    stOv.querySelector('#st-done').onclick = close;
    stOv.onclick = (e) => { if (e.target === stOv) close(); };
    document.addEventListener('keydown', onKey, true);
    render();
    stOv.style.display = 'flex';
    setTimeout(() => list.querySelector('.st-pct')?.focus(), 40);
  }

  // ── Payment Stacks dropdown (Inventory header) ───────────────────────────
  // Every stack, whichever merchant, as "Merchant | 48.02%: 10% super sale + ..." -- merchants A-Z, then the biggest total first.
  // Opens on hover (like the Order Status menu) with its search box focused; clicking a stack opens its edit window. Editing a
  // stack there changes it for every price record (and so every item) that uses it, in one go.
  const stackSortKey = (s) => [merchKey(s.merchant), -stackTotalPct(s)];
  const sortedStacks = () => [...stacksAll()].sort((a, b) => {
    const ka = stackSortKey(a), kb = stackSortKey(b);
    return ka[0].localeCompare(kb[0], undefined, { numeric: true }) || ka[1] - kb[1] || Number(a.id) - Number(b.id);
  });
  const stackMonthsPart = (s) => ((s.months || []).length ? s.months.join(', ') + ' | ' : '');
  const stackLine = (s) => (s.merchant || '') + ' | ' + stackMonthsPart(s) + (stackText(s) || '(empty stack)');

  // Monthly Cost cells of the items whose price record in use has this stack show a spinner while a change to it is being saved
  // (the same spinner the board's Run-Out figures get after a Dose / Day edit)
  const stackBusy = new Map(); // stack id -> { n, keys }
  function setStackBusy(stackId, on) {
    if (stackId == null) return;
    let e = stackBusy.get(Number(stackId));
    if (on) {
      if (!e) { e = { n: 0, keys: [] }; stackBusy.set(Number(stackId), e); }
      e.n++;
      const itemMap = window._INV_ITEM_MAP || {};
      e.keys = Object.keys(itemMap).filter((k) => { const r = selectedRecord(itemMap[k]); return r && Number(r.payment_stack_id) === Number(stackId); });
      e.keys.forEach((k) => cellIndex().get(k)?.monthly.forEach((c) => c.classList.add('is-calc')));
    } else if (e) {
      if (--e.n > 0) return;
      stackBusy.delete(Number(stackId));
      const itemMap = window._INV_ITEM_MAP || {};
      e.keys.forEach((k) => {
        const ent = cellIndex().get(k), meta = itemMap[k]; if (!ent || !meta) return;
        const text = monthlyText(meta), title = priceTitle(meta);
        paintCostCells(ent, meta, text, title); ent.monthly.forEach((c) => c.classList.remove('is-calc'));
      });
      updateCostMetrics();
      if (typeof queueInvSort === 'function') queueInvSort();
    }
  }

  // The header's hover-lists (Merchants, Payment Stacks): a button that opens a search box over a list when hovered or tapped.
  // cfg = { btnId, placeholder, fill(list, words, input) puts the matching rows in (each an .inv-picker-opt), emptyText, choose(li, input) }
  function initHeaderPicker(cfg) {
    const btn = document.getElementById(cfg.btnId);
    if (!btn) return;
    let pop = null, closeTimer = null;
    const cancelClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
    const isOpen = () => !!pop;
    function close() {
      cancelClose();
      if (pop) { pop.remove(); pop = null; }
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    }
    const onDown = (e) => { if (pop && !pop.contains(e.target) && !btn.contains(e.target)) { if (pop._pinned && e.button !== 0) return; close(); } };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); close(); } };
    // leaving closes it after a beat -- unless a search is typed in (then it stays until you click away or press Escape)
    const scheduleClose = () => {
      cancelClose();
      closeTimer = setTimeout(() => { closeTimer = null; if (pop && !pop._pinned && !pop.querySelector('.inv-picker-search').value.trim()) close(); }, 250);
    };
    function open() {
      cancelClose();
      if (pop) return;
      pop = document.createElement('div');
      pop.className = 'inv-picker st-picker ' + (cfg.popClass || '');
      pop.innerHTML = '<input class="inv-picker-search" type="text" placeholder="' + cfg.placeholder + '" autocomplete="off" aria-label="' + cfg.placeholder.replace(/…$/, '') + '"><ul class="inv-picker-list" role="listbox"></ul>';
      const input = pop.querySelector('.inv-picker-search'), list = pop.querySelector('.inv-picker-list');
      const render = () => { list.innerHTML = ''; cfg.fill(list, input.value.trim().toLowerCase().split(/\s+/).filter(Boolean), input); };
      const choose = (li) => { if (!li) return; close(); cfg.choose(li, input); };
      input.addEventListener('input', render);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); choose(list.querySelector('.inv-picker-opt')); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.inv-picker-opt')?.focus(); }
      });
      list.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(e.target.closest('.inv-picker-opt')); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); const p = e.target.previousElementSibling; if (p) p.focus(); else input.focus(); }
      });
      list.addEventListener('click', (e) => choose(e.target.closest('.inv-picker-opt')));
      pop.addEventListener('mouseenter', cancelClose);
      pop.addEventListener('mouseleave', scheduleClose);
      render();
      document.body.appendChild(pop);
      const r = btn.getBoundingClientRect();
      pop.style.position = 'fixed';
      pop.style.top = (r.bottom + 4) + 'px';
      pop.style.left = '0px';
      // as wide as its longest line needs (every stack on one row), up to the Inventory window's own width
      pop.style.width = 'max-content';
      const invR = (document.getElementById('tab-inventory') || document.body).getBoundingClientRect();
      const lo = Math.max(8, invR.left + 8), hi = Math.min(window.innerWidth - 8, invR.right - 8);
      pop.style.maxWidth = (hi - lo) + 'px';
      pop.style.minWidth = Math.min(360, hi - lo) + 'px';
      const w = Math.ceil(pop.getBoundingClientRect().width) + 1; // (measured on the whole list, then kept: narrowing the list by typing must not make it jump about)
      pop.style.width = w + 'px';
      pop.style.left = Math.max(lo, Math.min(r.right - w, hi - w)) + 'px';
      btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      input.focus();
    }
    btn.addEventListener('contextmenu', () => { if (pop) { pop._pinned = true; pop.classList.add('is-pinned'); } }); // (right-clicking its button pins it too)
    btn.addEventListener('mouseenter', open);
    btn.addEventListener('mouseleave', scheduleClose);
    btn.addEventListener('click', () => { open(); pop?.querySelector('.inv-picker-search')?.focus(); }); // (touch: a tap opens it; it never toggles shut under a hovering mouse)
  }

  initHeaderPicker({
    btnId: 'inv-stacks-btn', placeholder: 'Search payment stacks…',
    fill(list, words) {
      const all = sortedStacks();
      const shown = all.filter((s) => { const line = stackLine(s).toLowerCase(); return words.every((w) => line.includes(w)); });
      shown.forEach((s) => {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt st-pick-opt'; li.tabIndex = 0; li.dataset.id = s.id; li.setAttribute('role', 'option');
        const m = document.createElement('span'); m.className = 'stp-m'; m.textContent = s.merchant || '';
        const t = document.createElement('span'); t.className = 'stp-t'; t.textContent = ' | ' + stackMonthsPart(s) + (stackText(s) || '(empty stack)');
        li.append(m, t);
        list.appendChild(li);
      });
      if (!shown.length) {
        const li = document.createElement('li');
        li.className = 'inv-picker-empty';
        li.textContent = all.length ? 'No stacks match' : 'No payment stacks yet — make one from an item’s price record';
        list.appendChild(li);
      }
    },
    choose(li) {
      const s = stacksAll().find((x) => Number(x.id) === Number(li.dataset.id)); if (!s) return;
      openStackModal(s.merchant, refreshAllPriceCells, undefined, { stackId: s.id });
    },
  });

  // ── Merchants (central list; header dropdown, left of Payment Stacks) ────────
  // One entry per merchant name (case ignored) with a Lead Time in days ("7", "1-2") and Notes, kept in the `merchants` table
  // (functions/api/merchants.js). A merchant typed on a Price Record joins the list (ensureMerchant); the list also fills itself
  // from the merchants already on records / stacks the first time it is read. Prices and stacks still point at a merchant by name.
  const merchantsAll = () => (window._INV_MERCHANTS || (window._INV_MERCHANTS = []));
  const merchantByName = (n) => { const k = merchKey(n); return k ? merchantsAll().find((m) => merchKey(m.name) === k) || null : null; };
  const byMerchantName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const merchantUse = (m) => { const k = merchKey(m.name); return { records: priceRecords().filter((r) => merchKey(r.merchant) === k).length, stacks: stacksAll().filter((s) => merchKey(s.merchant) === k).length }; };
  // "7", "1-2", "1 – 2" -> "7", "1-2", "1-2"; '' = blank; null = not a number of days (the server applies the same rule)
  const normLead = (v) => {
    const t = String(v == null ? '' : v).trim().replace(/\s*[-–—]\s*/g, '-'); if (!t) return '';
    const m = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?$/.exec(t); if (!m) return null;
    return m[2] != null && Number(m[2]) < Number(m[1]) ? m[2] + '-' + m[1] : t;
  };
  const leadText = (m) => (m.lead_time ? m.lead_time + (m.lead_time === '1' ? ' day' : ' days') : '');
  const mJson = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((res) => res.json().then((j) => { if (!res.ok) throw Object.assign(new Error(j.error || 'HTTP ' + res.status), { status: res.status, body: j }); return j; }));
  // Puts a merchant on the list (no-op when it is there already); the entry shows at once and gets its id when the save returns.
  function ensureMerchant(name) {
    name = String(name || '').trim();
    if (!name || merchantByName(name)) return merchantByName(name);
    const m = { id: null, name, lead_time: '', notes: '' };
    merchantsAll().push(m); merchantsAll().sort(byMerchantName);
    m._saved = mJson('/api/merchants', 'POST', { name }).then((j) => { m.id = j.id; if (j.created === false) { m.lead_time = j.lead_time || ''; m.notes = j.notes || ''; } return m; })
      .catch((err) => { console.error('Merchant save failed:', err); const a = merchantsAll(); const i = a.indexOf(m); if (i >= 0) a.splice(i, 1); });
    return m;
  }
  const saveMerchant = (m, patch) => Promise.resolve(m._saved).then(() => (m.id == null ? null : mJson('/api/merchants?id=' + encodeURIComponent(m.id), 'PATCH', patch))).catch((err) => console.error('Merchant save failed:', err));

  let mrOv = null;
  function openMerchantModal(m) {
    if (!m) return;
    if (!mrOv) {
      mrOv = document.createElement('div');
      mrOv.id = 'merchant-overlay'; mrOv.className = 'scan-overlay'; mrOv.style.display = 'none';
      mrOv.innerHTML = `
        <div class="scan-modal mr-modal" role="dialog" aria-modal="true" aria-labelledby="mr-title">
          <div class="scan-modal-head">
            <span id="mr-title">Merchant — <span id="mr-name"></span></span>
            <button class="scan-close-btn" id="mr-close" aria-label="Close">×</button>
          </div>
          <label class="mr-field"><span class="mr-label">Lead Time (days)</span>
            <input spellcheck="false" class="pr-in mr-lead" id="mr-lead" inputmode="text" autocomplete="off" placeholder="e.g. 7 or 1-2" title="How many days an order from here takes to arrive: a number (7) or a range (1-2)"></label>
          <label class="mr-field"><span class="mr-label">Notes</span>
            <textarea spellcheck="true" class="pr-in mr-notes" id="mr-notes" rows="5" placeholder="Shipping thresholds, return policy, account details…"></textarea></label>
          <div class="pr-note" id="mr-use"></div>
          <div class="snm-footer">
            <button class="snm-cancel" id="mr-del" type="button">Delete merchant</button>
            <button class="snm-confirm" id="mr-done" type="button">Done</button>
          </div>
        </div>`;
      document.body.appendChild(mrOv);
    }
    const lead = mrOv.querySelector('#mr-lead'), notes = mrOv.querySelector('#mr-notes'), del = mrOv.querySelector('#mr-del'), use = mrOv.querySelector('#mr-use');
    mrOv.querySelector('#mr-name').textContent = m.name;
    lead.value = m.lead_time || ''; notes.value = m.notes || ''; lead.classList.remove('is-bad');
    const u = merchantUse(m);
    const bits = [u.records && u.records + (u.records === 1 ? ' price record' : ' price records'), u.stacks && u.stacks + (u.stacks === 1 ? ' payment stack' : ' payment stacks')].filter(Boolean);
    use.textContent = bits.length ? 'Used by ' + bits.join(' and ') + '.' : 'Not used by any price record yet.';
    use.classList.remove('mr-use-warn'); del.disabled = false;
    del.title = u.stacks ? 'Still has payment stacks — those have to go first' : u.records ? 'Remove this merchant and clear it from its price records' : 'Remove this merchant from the list';
    const saveLead = () => {
      const v = normLead(lead.value);
      if (v === null) { lead.classList.add('is-bad'); lead.value = m.lead_time || ''; setTimeout(() => lead.classList.remove('is-bad'), 900); return; }
      lead.value = v;
      if (v === (m.lead_time || '')) return;
      m.lead_time = v; saveMerchant(m, { lead_time: v });
    };
    const saveNotes = () => { if (notes.value === (m.notes || '')) return; m.notes = notes.value; saveMerchant(m, { notes: m.notes }); };
    lead.onchange = saveLead; notes.onchange = saveNotes;
    lead.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); saveLead(); notes.focus(); } };
    const close = () => { saveLead(); saveNotes(); mrOv.style.display = 'none'; document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); close(); } };
    mrOv.querySelector('#mr-close').onclick = close;
    mrOv.querySelector('#mr-done').onclick = close;
    mrOv.onclick = (e) => { if (e.target === mrOv) close(); };
    // Delete: a merchant on Price Records is cleared from them (their prices stay) after a confirmation; one that still has Payment Stacks
    // is refused, in words (the list refills itself from stacks, and a stack's layers are not thrown away by a side effect).
    const warn = (msg) => { use.textContent = msg; use.classList.add('mr-use-warn'); };
    del.onclick = async () => {
      if (del.disabled) return;
      const u2 = merchantUse(m), k = merchKey(m.name);
      if (u2.stacks) { warn('Can’t delete: ' + u2.stacks + (u2.stacks === 1 ? ' payment stack still belongs' : ' payment stacks still belong') + ' to ' + m.name + '. Delete or move ' + (u2.stacks === 1 ? 'it' : 'them') + ' under Payment Stacks first.'); return; }
      if (u2.records && !confirm('Delete merchant “' + m.name + '”?\n\nIt will be cleared from ' + u2.records + (u2.records === 1 ? ' price record' : ' price records') + ' (their prices stay).')) return;
      del.disabled = true;
      try {
        await m._saved;
        if (m.id != null) await mJson('/api/merchants?id=' + encodeURIComponent(m.id) + (u2.records ? '&clear=1' : ''), 'DELETE');
      } catch (err) {
        console.error('Merchant delete failed:', err);
        del.disabled = false;
        warn(err && err.status === 409 ? 'Can’t delete: it is still used by a payment stack or price record.' : 'Could not delete (' + ((err && err.message) || 'network') + '). Nothing was changed.');
        return;
      }
      // the server did it: now the page. The records let go of the name, the Inventory columns that show it follow, the board re-reads on close.
      const itemKeys = new Set();
      priceRecords().forEach((r) => { if (merchKey(r.merchant) !== k) return; r.merchant = ''; const im = window._INV_ITEM_MAP || {}; Object.keys(im).forEach((key) => { if (im[key]._id === r.item_id) itemKeys.add(key); }); });
      const all = merchantsAll(), i = all.indexOf(m); if (i >= 0) all.splice(i, 1);
      itemKeys.forEach((key) => refreshPriceCells(key));
      if (u2.records) window._INV_DIRTY = true;
      mrOv.style.display = 'none'; document.removeEventListener('keydown', onKey, true);
    };
    document.addEventListener('keydown', onKey, true);
    mrOv.style.display = 'flex';
    setTimeout(() => lead.focus(), 40);
  }

  initHeaderPicker({
    btnId: 'inv-merchants-btn', placeholder: 'Search merchants…', popClass: 'mr-picker',
    fill(list, words, input) {
      const all = merchantsAll();
      const shown = all.filter((m) => { const line = (m.name + ' ' + leadText(m) + ' ' + (m.notes || '')).toLowerCase(); return words.every((w) => line.includes(w)); });
      shown.forEach((m) => {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt st-pick-opt mr-pick-opt'; li.tabIndex = 0; li.dataset.name = m.name; li.setAttribute('role', 'option');
        const n = document.createElement('span'); n.className = 'stp-m'; n.textContent = m.name;
        const t = document.createElement('span'); t.className = 'stp-t';
        const note = String(m.notes || '').replace(/\s+/g, ' ').trim();
        t.textContent = [leadText(m) && 'Lead time ' + leadText(m), note].filter(Boolean).map((x) => ' | ' + x).join('');
        li.append(n, t);
        list.appendChild(li);
      });
      const typed = input.value.trim();
      if (typed && !merchantByName(typed)) { // (a name that is not on the list yet can be added from here)
        const li = document.createElement('li');
        li.className = 'inv-picker-opt st-pick-opt mr-pick-new'; li.tabIndex = 0; li.dataset.add = typed; li.setAttribute('role', 'option');
        li.textContent = '+ Add “' + typed + '”';
        list.appendChild(li);
      }
      if (!list.children.length) {
        const li = document.createElement('li');
        li.className = 'inv-picker-empty';
        li.textContent = 'No merchants yet — one joins the list when it is entered on a price record';
        list.appendChild(li);
      }
    },
    choose(li) { openMerchantModal(li.dataset.add ? ensureMerchant(li.dataset.add) : merchantByName(li.dataset.name)); },
  });

  function attachEditHandlers(itemMap) {
    const wireContainer = (el) => {
      if (!el) return;
      el.querySelectorAll('.inv-onhand').forEach((cell) => { cell.onclick = () => startEdit(cell, itemMap, 'caps'); });
      el.querySelectorAll('.inv-bottles').forEach((cell) => { cell.onclick = () => startEdit(cell, itemMap, 'bottles'); });
      // (with a price record in use the size lives there: clicking opens that record on its Bottle Size field)
      el.querySelectorAll('.inv-bs').forEach((cell) => { cell.onclick = () => { const m = itemMap[cell.dataset.key]; if (m && selectedRecord(m)) openPriceModal(cell.dataset.key, { focus: 'bottle_size' }); else startMetaEdit(cell, itemMap, 'bottle_size'); }; });
      el.querySelectorAll('.inv-dose').forEach((cell) => { cell.onclick = () => startMetaEdit(cell, itemMap, 'daily_dose'); });
      // (fed from a price record of that Type: clicking opens that record on its Merchant instead)
      el.querySelectorAll('.inv-supplier-edit').forEach((cell) => { cell.onclick = () => { const m = itemMap[cell.dataset.key]; const rec = m && recordForSupplier(m, cell.dataset.field); if (rec) openPriceModal(cell.dataset.key, { focus: 'merchant', recId: rec.id }); else startSupplierEdit(cell, itemMap); }; });
      // (click: close Inventory and filter the whole board to the item, as clicking its name on the board does; right-click: rename it)
      el.querySelectorAll('.inv-name-edit').forEach((cell) => {
        cell.onclick = () => {
          const input = document.getElementById('global-search-input');
          const m = itemMap[cell.dataset.key], name = String((m && m.name) || cell.dataset.key || '').trim();
          if (!input || !name || cell.querySelector('input')) return;
          document.getElementById('inv-modal-close')?.click();
          input.value = name;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        cell.oncontextmenu = (e) => { e.preventDefault(); startNameEdit(cell, itemMap); };
      });
      el.querySelectorAll('.inv-monthly, .inv-offcost, .inv-maxcost').forEach((cell) => { cell.onclick = () => openPriceModal(cell.dataset.key); });
      el.querySelectorAll('.inv-sb-chk').forEach((cb) => { cb.onchange = () => saveSeparateBudget(cb, itemMap); });
    };
    wireContainer(body);
    wireContainer(document.getElementById('inv-cards'));
  }

  // Updates both the desktop table row AND the mobile card for `key` in place.
  // Editing either one used to only refresh the desktop <tr> — the mobile
  // card's cell was left holding the (now-committed) <input>, which never
  // reverted to display text, making a successful blur-commit look like it
  // hadn't saved on mobile.
  //
  // newCaps is what's on hand RIGHT NOW (it's what the On Hand / Bottles cells
  // show). The run-out, though, counts from the last Reset -- estimateRunOut
  // takes the amount AS OF that date and subtracts the days since itself. For
  // an On Hand edit those are the same thing (it posts a fresh Reset dated
  // today), so the default is fine. A save that ISN'T resetting anything
  // (Bottle Size, say) must pass `runOutBase` -- the log's own { amount,
  // loggedOn } baseline, what renderInventory uses -- because newCaps has
  // already been projected forward from the old Reset, and counting those
  // elapsed days a second time ran an item with weeks left straight to EMPTY.
  function refreshRow(key, newCaps, loggedOn, itemMap, runOutBase) {
    const meta = itemMap[key] || {};
    refreshPriceCells(key); // (Monthly Cost follows Dose / Day and Bottle Size)
    const bs   = meta.bottleSize || 0;
    const dose = meta.dose || 0;
    const bottleFloat = bs > 0 ? newCaps / bs : 0;
    const bottles     = bs > 0 ? bottleFloat.toFixed(1) : '—';
    const bottleBars  = bs > 0 ? barsHtml(Math.floor(bottleFloat), bottleFloat % 1) : '';
    const ro          = runOutBase
      ? estimateRunOut(runOutBase.amount, dose, runOutBase.loggedOn)
      : estimateRunOut(newCaps, dose, loggedOn);
    const roMonths    = ro && ro.date ? countCoveredMonths(ro.date) : 0;
    const roBars      = ro ? barsHtml(roMonths, 0) : '';

    const tr = body.querySelector(`tr[data-key="${key}"]`);
    if (tr) {
      const capsCell     = tr.querySelector('.inv-onhand');
      const bottlesCell  = tr.querySelector('.inv-bottles');
      const runoutCell   = tr.querySelector('td.inv-runout');
      // By class, not column position: this used to be td:nth-child(8), which
      // stopped being "Last Reset" once Next Order / Lasts For were added and
      // quietly overwrote the Lasts For cell with the reset date.
      const resetCell    = tr.querySelector('.inv-reset');

      if (capsCell)    { capsCell.dataset.amount = newCaps;    capsCell.textContent = fmtOnHand(newCaps); }
      if (bottlesCell) { bottlesCell.dataset.amount = newCaps; bottlesCell.innerHTML = bottles + bottleBars; }
      if (runoutCell)  {
        runoutCell.className = 'inv-runout' + (ro ? (' ' + ro.cls) : ' inv-no-data');
        runoutCell.innerHTML = (ro ? ro.text : '—') + roBars;
      }
      if (resetCell && loggedOn) {
        const d = new Date(loggedOn + 'T00:00:00');
        resetCell.textContent = (d.getMonth() + 1) + '/' + d.getDate();
      }
      // Re-wire onclick (innerHTML reset detaches nothing; textContent on capsCell is fine)
      if (bottlesCell) bottlesCell.onclick = () => startEdit(bottlesCell, itemMap, 'bottles');
    }

    const card = [...document.getElementById('inv-cards')?.querySelectorAll('.inv-card') || []]
      .find((c) => c.querySelector(`.inv-onhand[data-key="${key}"]`));
    if (card) {
      const capsCell    = card.querySelector('.inv-onhand');
      const bottlesCell = card.querySelector('.inv-bottles');
      const runoutBadge = card.querySelector('.inv-card-runout');

      if (capsCell)    { capsCell.dataset.amount = newCaps;    capsCell.textContent = fmtOnHand(newCaps); capsCell.onclick = () => startEdit(capsCell, itemMap, 'caps'); }
      if (bottlesCell) { bottlesCell.dataset.amount = newCaps; bottlesCell.textContent = bottles; bottlesCell.onclick = () => startEdit(bottlesCell, itemMap, 'bottles'); }
      if (runoutBadge) {
        runoutBadge.className = 'inv-card-runout ' + (ro ? ro.cls : 'inv-no-data');
        runoutBadge.textContent = ro ? ro.text : 'No data';
      }
    }
  }

  function evalExpr(s) {
    const clean = String(s).replace(/[^0-9+\-*/().\s]/g, '').trim();
    if (!clean) return NaN;
    try { return Number(Function('"use strict"; return (' + clean + ')')()) } catch { return NaN; }
  }

  function startEdit(cell, itemMap, mode) {
    if (cell.querySelector('input')) return;
    const key  = cell.dataset.key;
    const bs   = (itemMap[key] || {}).bottleSize || 0;
    const caps = Number(cell.dataset.amount) || 0;
    const val  = mode === 'bottles' && bs > 0 ? (caps / bs).toFixed(2) : fmtOnHand(caps);
    const unit = mode === 'bottles' ? 'bottles' : 'caps';

    cell.textContent = '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.inputMode = 'text'; // full keyboard, not decimal -- evalExpr accepts math operators too (see cardHTML's own comment on this)
    inp.value = val; inp.className = 'inv-edit-input';
    inp.placeholder = unit;
    cell.appendChild(inp);
    inp.focus(); inp.select();

    const today = isoToday();
    let committed = false;
    const save = async () => {
      if (committed) return; committed = true;
      // An empty field means "clear this" (0), not an invalid expression --
      // evalExpr('') returns NaN same as genuinely bad input like "12*",
      // which used to make clearing the field silently revert instead of
      // actually saving 0.
      let parsed = inp.value.trim() === '' ? 0 : evalExpr(inp.value);
      if (isNaN(parsed) || parsed < 0) { renderInventory(); return; }
      // Caps mode allows one decimal place -- round here so what's actually
      // saved matches what fmtOnHand will ever display back (bottles mode
      // is left alone; its own math already produces a sensible caps value).
      if (mode !== 'bottles') parsed = Math.round(parsed * 10) / 10;
      const newCaps  = mode === 'bottles' && bs > 0 ? parsed * bs : parsed;
      const itemName = (itemMap[key] || {}).name || key;
      // A changed On Hand moves the run-out, same as a dose edit: until the board has re-read it (when Inventory
      // closes), this item's numbers there show a spinner instead of the old figures
      const onHandMoves = Math.abs(newCaps - caps) > 1e-9;
      if (onHandMoves) {
        (window._INV_STALE_ITEMS = window._INV_STALE_ITEMS || new Set()).add(itemName);
        window.SupplementBoard?.setItemLoading?.(itemName, true);
      }
      // Optimistic in-place update — no stutter
      refreshRow(key, newCaps, today, itemMap);
      try {
        const r = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ item: itemName, amount: newCaps, type: 'Reset', logged_on: today }),
        });
        if (r.ok) cacheLogRow({ item: itemName, amount: newCaps, type: 'Reset', logged_on: today });
        else if (onHandMoves) { window._INV_STALE_ITEMS?.delete(itemName); window.SupplementBoard?.setItemLoading?.(itemName, false); } // (nothing was saved: the board's figures stand)
      } catch (e) {
        console.error('Inventory save failed:', e);
        window._INV_STALE_ITEMS?.delete(itemName);
        window.SupplementBoard?.setItemLoading?.(itemName, false);
        renderInventory(); // full reload on error to restore true state
      }
    };

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); save(); }
      // Escape here means "cancel this cell edit" -- without stopping it from
      // bubbling, the Inventory modal's own Escape handler (bound on document)
      // sees the same keypress and closes the whole modal underneath the edit.
      if (e.key === 'Escape') { e.stopPropagation(); committed = true; renderInventory(); }
    });
    inp.addEventListener('blur', () => setTimeout(save, 80));
  }

  // Inline edit for Bottle Size or Daily Dose — PATCHes /api/inventory-items
  function startMetaEdit(cell, itemMap, field) {
    if (cell.querySelector('input')) return;
    const key  = cell.dataset.key;
    const meta = itemMap[key] || {};
    if (!meta._id) return; // item not yet in Turso
    const curVal = field === 'bottle_size' ? (meta.bottleSize || '') : (meta.dose || '');

    cell.textContent = '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.inputMode = 'text'; // full keyboard, not decimal -- evalExpr accepts math operators too (see cardHTML's own comment on this)
    inp.value = curVal; inp.className = 'inv-edit-input';
    inp.placeholder = field === 'bottle_size' ? 'caps/bottle' : 'caps/day';
    cell.appendChild(inp);
    inp.focus(); inp.select();

    let committed = false;
    const save = async () => {
      if (committed) return; committed = true;
      // An empty field means "clear this" (0), not an invalid expression --
      // evalExpr('') returns NaN same as genuinely bad input, which used to
      // make clearing Dose/Day or Bottle Size silently revert to the old
      // value instead of actually saving 0/"—".
      const parsed = inp.value.trim() === '' ? 0 : evalExpr(inp.value);
      if (isNaN(parsed) || parsed < 0) { cell.textContent = curVal || '—'; return; }

      const tr = body.querySelector('tr[data-key="' + key + '"]');
      const onHandCell = tr && tr.querySelector('.inv-onhand');
      const currentCaps = onHandCell ? (Number(onHandCell.dataset.amount) || 0) : 0;
      const doseChanged = field === 'daily_dose' && parsed !== Number(curVal);
      // Dose or bottle size moves the run-out: until the board has re-read it, this item's numbers there (and
      // its run-out cell here) show a spinner instead of the old figures
      const runOutMoves = parsed !== Number(curVal) && (field === 'daily_dose' || field === 'bottle_size');
      const itemName = meta.name || key;
      const rowEls = () => [...document.querySelectorAll('#inv-body tr[data-key="' + key + '"], #inv-cards .inv-card[data-key="' + key + '"]')];
      if (runOutMoves) {
        (window._INV_STALE_ITEMS = window._INV_STALE_ITEMS || new Set()).add(itemName);
        window.SupplementBoard?.setItemLoading?.(itemName, true);
        rowEls().forEach((e) => e.classList.add('inv-loading'));
      }

      // When dose changes, snapshot current on-hand as a new Reset dated today so the
      // new dose only applies going forward — not retroactively from the last Reset date.
      if (doseChanged) {
        const r = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ item: meta.name || key, amount: currentCaps, type: 'Reset', logged_on: isoToday() }),
        }).catch((e) => { console.error('Reset snapshot failed:', e); return null; });
        if (r && r.ok) cacheLogRow({ item: meta.name || key, amount: currentCaps, type: 'Reset', logged_on: isoToday() });
      }

      window._INV_DIRTY = true; // see closeInventory
      // Update local map immediately so refreshRow uses new values
      if (field === 'bottle_size') meta.bottleSize = parsed;
      else                          meta.dose       = parsed;

      // Update every element showing this field -- the desktop <td> and the
      // mobile card's <span> share the same class (see attachEditHandlers),
      // so whichever one wasn't actually clicked needs updating by hand too
      // -- plus the days-per-bottle cell (desktop table only).
      document.querySelectorAll('.' + (field === 'bottle_size' ? 'inv-bs' : 'inv-dose') + '[data-key="' + key + '"]')
        .forEach((el) => { el.textContent = parsed || '—'; });
      if (tr) {
        const dpbCell = tr.querySelector('.inv-dpb');
        const bs = meta.bottleSize || 0, dose = meta.dose || 0;
        if (dpbCell) dpbCell.textContent = fmtLastsFor(bs, dose);
      }

      try {
        await fetch('/api/inventory-items?id=' + meta._id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [field]: parsed }),
        });
        // Run-out depends on dose/bottleSize -- refresh just this row/card
        // in place (same targeted pattern startEdit's own On Hand save
        // already uses, see refreshRow) instead of a full renderInventory(),
        // which tore down and rebuilt the ENTIRE table/card list on every
        // save. If you'd already clicked into a different item's field by
        // the time that finished (a fetch + full rebuild, not instant),
        // its freshly-opened <input> got wiped out from under you mid-edit
        // -- the "stutter"/unfocus this was reported as.
        // The log's own baseline for this item: after a dose change that's the
        // fresh Reset just cached above (today, currentCaps); otherwise the
        // last Reset, whose amount is NOT the same as what's on hand now.
        const base = computeOnHand(window._INV_LOG_ROWS || [])[key] || null;
        refreshRow(key, currentCaps, base ? base.loggedOn : null, itemMap, base);
        rowEls().forEach((e) => e.classList.remove('inv-loading')); // (this list is current; the board's spinner stays until it is)
      } catch (e) {
        console.error('Meta save failed:', e);
        window._INV_STALE_ITEMS?.delete(itemName);
        window.SupplementBoard?.setItemLoading?.(itemName, false);
        renderInventory();
      }
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); save(); }
      // Stop Escape from also reaching the Inventory modal's own Escape
      // handler (bound on document), which would otherwise close the whole
      // modal on top of canceling just this cell's edit.
      if (e.key === 'Escape') { e.stopPropagation(); committed = true; cell.textContent = curVal || '—'; }
    });
    inp.addEventListener('blur', () => setTimeout(save, 80));
  }

  function startSupplierEdit(cell, itemMap) {
    if (cell.querySelector('input')) return;
    const key   = cell.dataset.key;
    const field = cell.dataset.field;
    const meta  = itemMap[key] || {};
    if (!meta._id) return;
    const metaKey = field === 'annual_sale' ? 'annualSale' : field === 'off_cycle_sale' ? 'offCycleSale' : 'anyday';
    const curVal = meta[metaKey] || '';

    cell.textContent = '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = curVal; inp.className = 'inv-edit-input';
    inp.placeholder = field === 'anyday' ? 'e.g. Amazon' : 'e.g. iHerb';
    inp.style.width = '100%';
    cell.appendChild(inp);
    inp.focus(); inp.select();

    let committed = false;
    const save = async () => {
      if (committed) return; committed = true;
      const val = inp.value.trim();
      meta[metaKey] = val;
      meta[field === 'annual_sale' ? 'ownAnnualSale' : field === 'off_cycle_sale' ? 'ownOffCycle' : 'ownAnyday'] = val;
      window._INV_DIRTY = true; // see closeInventory
      cell.textContent = val || '—';
      try {
        await fetch('/api/inventory-items?id=' + meta._id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [field]: val }),
        });
        // In-place update instead of a full renderInventory() -- see
        // startMetaEdit's own comment on why tearing down and rebuilding
        // the ENTIRE table/card list after every single-field save was
        // disruptive (stole focus mid-edit) if you'd already clicked into a
        // different item's field before that fetch+rebuild finished. The
        // desktop cell above is already updated in place; only the mobile
        // card's combined suppliers line (and its search dataset -- see
        // matchesInvSearch) needs syncing here.
        const card = [...document.getElementById('inv-cards')?.querySelectorAll('.inv-card') || []]
          .find((c) => c.dataset.key === key);
        if (card) {
          card.dataset.annual = meta.annualSale || '';
          card.dataset.offcycle = meta.offCycleSale || '';
          card.dataset.anyday = meta.anyday || '';
          const suppliersText = [meta.annualSale, meta.offCycleSale, meta.anyday].filter(Boolean).join(' · ');
          let suppliersEl = card.querySelector('.inv-card-suppliers');
          if (suppliersText) {
            if (!suppliersEl) {
              suppliersEl = document.createElement('div');
              suppliersEl.className = 'inv-card-suppliers';
              card.querySelector('.inv-card-header')?.appendChild(suppliersEl);
            }
            suppliersEl.textContent = suppliersText;
          } else if (suppliersEl) {
            suppliersEl.remove();
          }
        }
      } catch (e) {
        console.error('Supplier save failed:', e);
        renderInventory();
      }
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); save(); }
      // Stop Escape from also reaching the Inventory modal's own Escape
      // handler (bound on document), which would otherwise close the whole
      // modal on top of canceling just this cell's edit.
      if (e.key === 'Escape') { e.stopPropagation(); committed = true; cell.textContent = curVal || '—'; }
    });
    inp.addEventListener('blur', () => setTimeout(save, 80));
  }

  // Rename the catalog item. The server does this atomically (BEGIN/COMMIT
  // across inventory_items.name and every inventory_log row under the old
  // name — see functions/api/inventory-items.js), so on-hand history follows
  // the new name instead of orphaning under the old one. Board cards showing
  // the old name (incl. recurring ghosts) are then swept via
  // SupplementBoard.renameItem, and window._INV_ITEM_MAP is rebuilt from
  // Turso rather than patched in place, since the item's key IS its name.
  function startNameEdit(cell, itemMap) {
    if (cell.querySelector('input')) return;
    const key  = cell.dataset.key;
    const meta = itemMap[key] || {};
    if (!meta._id) return; // item not yet in Turso (log-only orphan) — nothing to rename
    const curVal = meta.name || key;

    cell.textContent = '';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = curVal; inp.className = 'inv-edit-input';
    inp.style.width = '100%';
    cell.appendChild(inp);
    inp.focus(); inp.select();

    let committed = false;
    const save = async () => {
      if (committed) return;
      const newName = inp.value.trim();
      if (!newName || newName === curVal) { committed = true; cell.textContent = curVal; return; }

      // The name is unique per catalog item — check locally first so a typo'd
      // duplicate fails fast with a clear message instead of a raw 409.
      const collision = Object.entries(itemMap).find(([k, m]) =>
        k !== key && (m.name || k).trim().toLowerCase() === newName.toLowerCase());
      if (collision) {
        // Set before alert(): alert() blocks, and the input's pending blur (from
        // Enter submitting) fires save() again the instant it's dismissed —
        // without this the same alert would pop up a second time.
        committed = true;
        alert('An item named "' + (collision[1].name || collision[0]) + '" already exists. Choose a different name, or edit that item instead.');
        cell.textContent = curVal;
        return;
      }
      committed = true;
      cell.textContent = newName;

      try {
        const r = await fetch('/api/inventory-items?id=' + meta._id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: newName }),
        });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || ('HTTP ' + r.status));

        window.SupplementBoard?.renameItem(curVal, newName);
        await window.InventoryWriter?.run(); // rebuilds window._INV_ITEM_MAP under the new key
        renderInventory();
      } catch (e) {
        console.error('Rename failed:', e);
        alert('Renaming "' + curVal + '" to "' + newName + '" failed: ' + e.message);
        renderInventory();
      }
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.stopPropagation(); committed = true; cell.textContent = curVal; }
    });
    inp.addEventListener('blur', () => setTimeout(save, 80));
  }

  // Columns the single shared search box matches against -- a hit on ANY
  // one of these shows the row (was 4 separate boxes, one per column, all
  // required to match at once; now one box, OR'd across all of them).
  // Indices shifted by 1 once "Next Order" was inserted after "Est.
  // Run-Out" -- these were [0,8,9,10] before that column existed.
  const SEARCH_COL_IDXS = [0, 10, 11, 12]; // Item, Annual Sale, Off-Cycle, Anyday (the cells' positions)

  // One shared match rule for both the desktop table and the mobile card
  // list (see applyFilters below) -- desktop used to check these 4 columns
  // while mobile only ever checked the item name, silently dropping Annual
  // Sale/Off-Cycle/Anyday from mobile search. Both views now call this same
  // function so "search" means the same thing everywhere.
  function matchesInvSearch(fields, q) {
    return !q || fields.some((t) => (t || '').toLowerCase().includes(q));
  }

  let soonOnly = false;
  const soonBtn = document.getElementById('inv-soon-btn');
  if (soonBtn) soonBtn.addEventListener('click', () => {
    soonOnly = !soonOnly;
    soonBtn.classList.toggle('active', soonOnly);
    applyFilters();
  });

  // Stacks with Soon (both ANDed in below) rather than replacing it --
  // "items running low AND with nothing already on order" is exactly the
  // combination someone reordering would want to see.
  let noOrderOnly = false;
  const noOrderBtn = document.getElementById('inv-noorder-btn');
  if (noOrderBtn) noOrderBtn.addEventListener('click', () => {
    noOrderOnly = !noOrderOnly;
    noOrderBtn.classList.toggle('active', noOrderOnly);
    applyFilters();
  });

  // Days until an item runs out, read off its run-out cell ("11/29 (37d)"); EMPTY
  // counts as already out, and anything with no data sorts last.
  function runoutDays(text) {
    const m = /\((\d+)d\)/.exec(text || '');
    if (m) return Number(m[1]);
    return /EMPTY/.test(text || '') ? -1 : 1e9;
  }

  // The list's order: biggest Monthly Cost first, then A-Z by item name (an item with no cost yet goes after those that have one);
  // while "Soon" is on, running out soonest leads. Only moves rows when the order actually changed.
  function orderInvRows(container, selector, runoutOf) {
    if (!container) return;
    const itemMap = window._INV_ITEM_MAP || {};
    const costOf = (key) => { const m = itemMap[key]; const v = m ? recMonthlyCost(selectedRecord(m), m) : null; return v == null ? -1 : v; };
    const items = [...container.querySelectorAll(selector)];
    const keyOf = (el) => [soonOnly ? runoutDays(runoutOf(el)) : 0, -costOf(el.dataset.key), Number(el.dataset.ord) || 0]; // (ord = A-Z position)
    const sorted = items.map((el) => ({ el, k: keyOf(el) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]).map((x) => x.el);
    if (!sorted.some((el, i) => el !== items[i])) return;
    sorted.forEach((el) => container.appendChild(el));
    if (window._invHoverHide) window._invHoverHide();
    // (the "+ Add [query]" row / card stays last)
    const addRow = document.getElementById('inv-add-row'), addCard = document.getElementById('inv-add-card');
    if (addRow && container === body) container.appendChild(addRow);
    if (addCard && container.id === 'inv-cards') container.appendChild(addCard);
  }
  // The hover overlays (see the CSS): a row tint, an editable-cell tint, and the row's delete button -- positioned over the hovered
  // row in the scrolling box, so the table itself never changes while the pointer moves over it.
  (function initInvHover() {
    const scroller = document.querySelector('#tab-inventory .inv-modal-body'), tb = document.getElementById('inv-body');
    if (!scroller || !tb || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const mk = (id) => { const d = document.createElement('div'); d.id = id; scroller.appendChild(d); return d; };
    const rowEl = mk('inv-hover-row'), cellEl = mk('inv-hover-cell');
    const delEl = document.createElement('button');
    delEl.type = 'button'; delEl.id = 'inv-hover-del'; delEl.title = 'Delete item and all inventory rows'; delEl.setAttribute('aria-label', 'Delete item'); delEl.textContent = '\u2715';
    scroller.appendChild(delEl);
    const EDIT = 'td.inv-name, td.inv-onhand, td.inv-bottles, td.inv-bs, td.inv-dose, td.inv-supplier-edit, td.inv-monthly, td.inv-offcost, td.inv-maxcost, td.inv-next-order.inv-clickable';
    let tr = null, td = null;
    // Everything that changes while the pointer moves is a transform or an opacity of a box on its own layer: the browser can apply
    // those without re-recording the page's paint (sizes are only touched when they really differ).
    const setSize = (el, w, h) => { if (el._w !== w) { el._w = w; el.style.width = w + 'px'; } if (el._h !== h) { el._h = h; el.style.height = h + 'px'; } };
    const setOp = (el, v) => { if (el._o !== v) { el._o = v; el.style.opacity = v; } };
    const place = (el, target, w, h) => {
      const r = target.getBoundingClientRect(), s = scroller.getBoundingClientRect();
      const x = Math.round(r.left - s.left + scroller.scrollLeft + (w ? (r.width - w) / 2 : 0)), y = Math.round(r.top - s.top + scroller.scrollTop + (h ? (r.height - h) / 2 : 0));
      if (el === cellEl) { el.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + (r.width / 100) + ',' + (r.height / 100) + ')'; return; }
      setSize(el, Math.round(w || r.width), Math.round(h || r.height));
      el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    };
    const hide = () => { tr = td = null; setOp(rowEl, '0'); setOp(cellEl, '0'); setOp(delEl, '0'); delEl.style.pointerEvents = 'none'; };
    window._invHoverHide = hide; // (a repaint or re-sort moves the rows: the overlays must not be left behind)
    tb.addEventListener('mouseover', (e) => {
      const r = e.target.closest('tr[data-key]');
      if (!r || r.style.display === 'none') { hide(); return; }
      const c = e.target.closest(EDIT), cell = c && !c.querySelector('input') ? c : null;
      if (r !== tr) {
        tr = r; place(rowEl, r); setOp(rowEl, '1');
        place(delEl, r.lastElementChild, 24, 24); setOp(delEl, '1'); delEl.style.pointerEvents = 'auto';
      }
      if (cell !== td) { td = cell; if (cell) { place(cellEl, cell); setOp(cellEl, '1'); } else setOp(cellEl, '0'); }
    });
    tb.addEventListener('mouseleave', (e) => { if (e.relatedTarget !== delEl) hide(); });
    delEl.addEventListener('mouseleave', (e) => { if (!tb.contains(e.relatedTarget)) hide(); });
    delEl.addEventListener('click', () => { const b = tr && tr.querySelector('.inv-del-btn'); hide(); if (b) b.click(); });
    tb.addEventListener('click', () => { td = null; setOp(cellEl, '0'); }); // (a click starts an edit in the cell: the tint steps aside)
    scroller.addEventListener('scroll', () => { if (tr && !tr.isConnected) hide(); }, { passive: true });
  })();
  // after a price / dose change: re-sort once, when things settle (the price window can fire a lot of changes)
  let invSortQueued = 0;
  function queueInvSort() {
    if (invSortQueued) return;
    invSortQueued = requestAnimationFrame(() => {
      invSortQueued = 0;
      orderInvRows(body, 'tr[data-key]', (tr) => tr.querySelector('td.inv-runout')?.textContent);
      orderInvRows(document.getElementById('inv-cards'), '.inv-card[data-key]', (card) => card.querySelector('.inv-card-runout')?.textContent);
    });
  }
  function applyFilters() {
    // Drop any previous "+ Add [query]" affordance before filtering, so it isn't
    // caught by the row/card loops below (re-added at the end if still wanted).
    document.getElementById('inv-add-row')?.remove();
    document.getElementById('inv-add-card')?.remove();

    // Desktop table rows
    const q = (document.getElementById('inv-filter-item')?.value || '').trim().toLowerCase();
    let visibleCount = 0;
    body.querySelectorAll('tr').forEach((tr) => {
      const cells = tr.querySelectorAll('td');
      if (!cells.length) return;
      const passesText = matchesInvSearch(SEARCH_COL_IDXS.map((colIdx) => cells[colIdx]?.textContent), q);
      const roCell = tr.querySelector('td.inv-runout'), noCell = tr.querySelector('td.inv-next-order');
      const passesSoon = !soonOnly || (roCell && (roCell.classList.contains('inv-soon') || roCell.classList.contains('inv-empty')));
      const passesNoOrder = !noOrderOnly || (noCell && noCell.classList.contains('inv-no-data'));
      const show = passesText && passesSoon && passesNoOrder;
      tr.style.display = show ? '' : 'none';
      if (show) visibleCount++;
    });

    // Items running out soonest first while "Soon" is on (EMPTY ones lead);
    // otherwise back to the list's normal alphabetical order.
    orderInvRows(body, 'tr[data-key]', (tr) => tr.querySelector('td.inv-runout')?.textContent);

    // "+ Add [query]" when the Item filter doesn't exactly match an existing
    // item — the same affordance as the "+ Item" and scan search pickers, so a
    // supplement that isn't in Inventory yet is one click from the New Item
    // dialog, pre-filled with whatever was typed.
    const existingNames = new Set(Object.keys(window._INV_ITEM_MAP || {}));
    const itemQRaw = document.getElementById('inv-filter-item')?.value.trim() || '';
    if (itemQRaw && !existingNames.has(itemQRaw.toLowerCase())) {
      const tr = document.createElement('tr');
      tr.id = 'inv-add-row'; tr.className = 'inv-add-row';
      const td = document.createElement('td');
      td.colSpan = 16; td.className = 'inv-add-cell';
      td.textContent = `+ Add "${itemQRaw}"`;
      td.addEventListener('click', () => openNewItemDialog?.(itemQRaw));
      tr.appendChild(td);
      body.appendChild(tr);
    }

    // Mobile cards -- same shared #inv-filter-item input as the desktop
    // table's search (see SEARCH_COL_IDXS above); both loops run
    // unconditionally regardless of which view is actually visible, CSS
    // decides that per viewport.
    const cardQ = (document.getElementById('inv-filter-item')?.value || '').trim().toLowerCase();
    orderInvRows(document.getElementById('inv-cards'), '.inv-card[data-key]', (card) => card.querySelector('.inv-card-runout')?.textContent);
    let visibleCardCount = 0;
    document.getElementById('inv-cards')?.querySelectorAll('.inv-card').forEach((card) => {
      const name = card.querySelector('.inv-card-name')?.textContent || '';
      const roEl = card.querySelector('.inv-card-runout');
      const passesSoon = !soonOnly || (roEl && (roEl.classList.contains('inv-soon') || roEl.classList.contains('inv-empty')));
      const passesNoOrder = !noOrderOnly || !card.querySelector('.inv-card-nextorder');
      const passesText = matchesInvSearch([name, card.dataset.annual, card.dataset.offcycle, card.dataset.anyday], cardQ);
      const show = passesText && passesSoon && passesNoOrder;
      card.style.display = show ? '' : 'none';
      if (show) visibleCardCount++;
    });
    if (itemQRaw && !existingNames.has(itemQRaw.toLowerCase())) {
      const card = document.createElement('div');
      card.id = 'inv-add-card'; card.className = 'inv-card inv-add-card';
      card.textContent = `+ Add "${itemQRaw}"`;
      card.addEventListener('click', () => openNewItemDialog?.(itemQRaw));
      document.getElementById('inv-cards')?.appendChild(card);
    }

    // Single count badge in the header -- reads whichever view is actually
    // on screen (table on desktop, cards on mobile) so it always matches
    // what the user is looking at instead of only ever tracking the table.
    const deskCount = document.getElementById('inv-item-count');
    if (deskCount) {
      const isMobile = window.matchMedia('(max-width: 680px)').matches;
      deskCount.textContent = String(isMobile ? visibleCardCount : visibleCount);
    }
    const searchClearBtn = document.getElementById('inv-search-clear');
    if (searchClearBtn) searchClearBtn.disabled = !itemQRaw;
    updateCostMetrics();
  }

  document.getElementById('inv-filter-item')?.addEventListener('input', applyFilters);

  // Enter with nothing matching what was typed is the keyboard route to the
  // "+ Add [query]" link below: it opens the same New Item dialog.
  document.getElementById('inv-filter-item')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const q = e.target.value.trim();
    if (!q || (!document.getElementById('inv-add-row') && !document.getElementById('inv-add-card'))) return;
    const shown = [...document.querySelectorAll('#inv-body tr[data-key], #inv-cards .inv-card[data-key]')].some((el) => el.style.display !== 'none');
    if (shown) return; // something still matches -- Enter just leaves the list as it is
    e.preventDefault();
    openNewItemDialog?.(q);
  });

  // Clearing the search does NOT refocus the input -- on mobile, focusing a
  // text input re-opens the on-screen keyboard and zooms the page right
  // after the user asked to dismiss what they typed, not start typing again.
  document.getElementById('inv-search-clear')?.addEventListener('click', () => {
    const input = document.getElementById('inv-filter-item');
    if (!input) return;
    input.value = '';
    applyFilters();
    // Tapping a <button> doesn't reliably blur a currently-focused text
    // input on its own (iOS Safari in particular never focuses the button
    // itself on tap, so nothing naturally steals focus away) -- explicit
    // blur() is what actually dismisses the keyboard/undoes the zoom.
    input.blur();
  });


  // Shared by both the desktop row's ✕ and the mobile card's ✕ -- deletes
  // the item's history (inventory_log) and its catalog row (inventory_items),
  // then drops it from local state and both rendered views.
  async function deleteInventoryItem(name, itemId, btn) {
    btn.disabled = true;
    try {
      await fetch('/api/inventory?' + new URLSearchParams({ item: name }), { method: 'DELETE' });
      if (itemId) await fetch('/api/inventory-items?id=' + itemId, { method: 'DELETE' });
      const key = name.trim().toLowerCase();
      window._INV_DIRTY = true; // see closeInventory
      if (itemId && window._INV_PRICE_RECORDS) window._INV_PRICE_RECORDS = window._INV_PRICE_RECORDS.filter((r) => String(r.item_id) !== String(itemId)); // (the server drops them with the item)
      if (window._INV_ITEM_MAP) delete window._INV_ITEM_MAP[key];
      // ...and its rows from the session cache, or the next open (painted from
      // it) would bring the item back.
      if (window._INV_LOG_ROWS) window._INV_LOG_ROWS = window._INV_LOG_ROWS.filter((r) => (r.item || '').trim().toLowerCase() !== key);
      document.getElementById('inv-body')?.querySelector('tr[data-key="' + CSS.escape(key) + '"]')?.remove();
      document.getElementById('inv-cards')?.querySelector('[data-key="' + CSS.escape(key) + '"]')?.remove();
    } catch (err) {
      alert('Delete failed: ' + err.message);
      btn.disabled = false;
    }
  }

  // Mobile-only confirmation modal (native confirm() on desktop is fine --
  // this reuses the app's own .scan-overlay/.scan-modal chrome instead of
  // the OS confirm() dialog, which reads inconsistently across mobile
  // browsers). Resolves true (Delete) or false (Cancel / backdrop / ×).
  const invDelOv = document.createElement('div');
  invDelOv.id = 'inv-del-confirm-overlay'; invDelOv.className = 'scan-overlay'; invDelOv.style.display = 'none';
  invDelOv.innerHTML = `
    <div class="scan-modal">
      <div class="scan-modal-head">
        <span>Delete Item?</span>
        <button class="scan-close-btn" id="inv-del-confirm-close-btn">×</button>
      </div>
      <div class="scan-status-msg" id="inv-del-confirm-msg" style="margin-top:0"></div>
      <div class="snm-footer">
        <button class="snm-cancel" id="inv-del-confirm-cancel-btn">Cancel</button>
        <button class="snm-danger" id="inv-del-confirm-delete-btn">Delete</button>
      </div>
    </div>`;
  document.body.appendChild(invDelOv);

  function confirmDeleteInventoryItem(name) {
    return new Promise((resolve) => {
      document.getElementById('inv-del-confirm-msg').textContent =
        'Delete "' + name + '" and all its inventory log rows? This cannot be undone.';
      invDelOv.style.display = 'flex';
      const cleanup = (result) => {
        invDelOv.style.display = 'none';
        closeBtn.removeEventListener('click', onCancel);
        cancelBtn.removeEventListener('click', onCancel);
        deleteBtn.removeEventListener('click', onDelete);
        invDelOv.removeEventListener('click', onBackdrop);
        resolve(result);
      };
      const closeBtn = document.getElementById('inv-del-confirm-close-btn');
      const cancelBtn = document.getElementById('inv-del-confirm-cancel-btn');
      const deleteBtn = document.getElementById('inv-del-confirm-delete-btn');
      const onCancel = () => cleanup(false);
      const onDelete = () => cleanup(true);
      const onBackdrop = (e) => { if (e.target === invDelOv) cleanup(false); };
      closeBtn.addEventListener('click', onCancel);
      cancelBtn.addEventListener('click', onCancel);
      deleteBtn.addEventListener('click', onDelete);
      invDelOv.addEventListener('click', onBackdrop);
    });
  }

  if (body) body.addEventListener('click', async (e) => {
    const nextOrderCell = e.target.closest('.inv-next-order.inv-clickable');
    if (nextOrderCell) { jumpToNextOrder(nextOrderCell.dataset.cardId); return; }
    const btn = e.target.closest('.inv-del-btn');
    if (!btn) return;
    const name = btn.dataset.name;
    const itemId = btn.dataset.id;
    if (!confirm('Delete "' + name + '" and all its inventory log rows?\nThis cannot be undone.')) return;
    await deleteInventoryItem(name, itemId, btn);
  });

  document.getElementById('inv-cards')?.addEventListener('click', async (e) => {
    const nextOrderEl = e.target.closest('.inv-card-nextorder');
    if (nextOrderEl) { jumpToNextOrder(nextOrderEl.dataset.cardId); return; }
    const delBtn = e.target.closest('.inv-card-del-btn');
    if (!delBtn) return;
    const name = delBtn.dataset.name;
    const itemId = delBtn.dataset.id;
    const ok = await confirmDeleteInventoryItem(name);
    if (!ok) return;
    await deleteInventoryItem(name, itemId, delBtn);
  });

  // What opening the popover shows. The overlay is already up by the time
  // this runs (see openInventory), so everything here is about getting the
  // list in without a network wait:
  //  - the data is read once, at page load, and kept in window._INV_LOG_ROWS /
  //    _INV_ITEM_MAP for the session (edits made here keep it current, and
  //    the refresh on close re-syncs it) -- so a normal open just paints from
  //    that cache. No fetch.
  //  - if that first load is still in flight (opened within the first moments
  //    of the page), show the spinner; inventoryDataReady paints it the
  //    moment it lands.
  //  - only if nothing is loaded and nothing is coming (the page-load read
  //    failed) does it fall back to fetching now.
  const invIsOpen = () => !!document.getElementById('inv-modal-ov')?.classList.contains('open');
  function showInventory() {
    if (!window._INV_CACHE_OK && !window._INV_LOADING) { renderInventory(); return; }
    if (!window._INV_CACHE_OK) {
      // Still loading (opened within the first moments of the page): the
      // popover is up, show it's working -- inventoryDataReady paints it the
      // moment it lands. Bounded, in case the board never finishes starting
      // (nothing would ever consume the prefetch).
      if (!hasInvRows()) setInvStatus({ loading: true });
      setTimeout(() => { if (invIsOpen() && !window._INV_CACHE_OK && !_rendering) renderInventory(); }, 6000);
      return;
    }
    // Data is in. The list was built in the background when it landed (see
    // inventoryDataReady), so normally it is simply there; only if that hasn't
    // happened yet is it built now -- never a spinner for data we already have.
    if (!hasInvRows()) { setInvStatus(null); paintInventory(window._INV_LOG_ROWS); return; }
    // Yield first so the popover paints before the (synchronous) row build --
    // a long list on a phone takes a moment, and building it inside the tap
    // would hold the popover back until it finished. Rows from a previous
    // open stay on screen meanwhile; this just refreshes them (Next Order,
    // run-out dates and so on drift as the board changes).
    requestAnimationFrame(() => setTimeout(() => {
      if (invIsOpen() && window._INV_CACHE_OK) paintInventory(window._INV_LOG_ROWS);
    }, 0));
  }
  document.addEventListener('inventoryActivated', showInventory);

  // A (re)load finished -- paint it if the popover is up. From the cache it
  // just filled: no second read. (Inventory is a modal now, not a tab --
  // "active" was the pre-modal check and never matched post-refactor, so
  // check .open.)
  document.addEventListener('inventoryDataReady', () => {
    if (!invIsOpen()) {
      // Not open: build the list now anyway, in an idle moment, so the first
      // open (and every later one) finds it ready instead of building it
      // under a spinner.
      if (!window._INV_CACHE_OK) return;
      const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 50));
      idle(() => { if (!invIsOpen() && window._INV_CACHE_OK) paintInventory(window._INV_LOG_ROWS); }, { timeout: 2000 });
      return;
    }
    if (window._INV_CACHE_OK) paintInventory(window._INV_LOG_ROWS);
    else if (!_rendering) renderInventory(); // the load failed -- try once more, with the error shown if it fails again
  });

  // Filled in by the scanner IIFE below — opens the "Add New Item" dialog with
  // the given name pre-filled. Declared here so applyFilters() (defined above,
  // but only ever called at runtime after the whole script has parsed) can reach it.
  let openNewItemDialog = null;

  // ── Barcode Scanner ──────────────────────────────────────────────────────
  (function () {
    const scanBtn = document.getElementById('inv-scan-btn');
    if (!scanBtn) return;

    // ── build scanner modal ──
    const scanOv = document.createElement('div');
    scanOv.id = 'scan-overlay'; scanOv.className = 'scan-overlay'; scanOv.style.display = 'none';
    scanOv.innerHTML = `
      <div class="scan-modal">
        <div class="scan-modal-head">
          <span>Scan Barcode</span>
          <button class="scan-close-btn" id="scan-close-btn">×</button>
        </div>
        <video id="scan-video" class="scan-video" playsinline autoplay muted style="display:none"></video>
        <div class="inv-picker scan-item-picker" id="scan-picker">
          <input class="inv-picker-search" type="text" id="scan-input" placeholder="Item name…" autocomplete="off" spellcheck="false">
          <ul class="inv-picker-list" id="scan-picker-list"></ul>
        </div>
        <div class="scan-status-msg" id="scan-status-msg"></div>
      </div>`;
    document.body.appendChild(scanOv);

    // ── build no-match modal ──
    const nmOv = document.createElement('div');
    nmOv.id = 'snm-overlay'; nmOv.className = 'scan-overlay'; nmOv.style.display = 'none';
    nmOv.innerHTML = `
      <div class="scan-modal">
        <div class="scan-modal-head">
          <span id="snm-title">Barcode Not Recognized</span>
          <button class="scan-close-btn" id="snm-close-btn">×</button>
        </div>
        <code class="snm-code" id="snm-code"></code>
        <div class="snm-section" id="snm-assign-section">
          <label><input type="radio" name="snm-mode" value="assign" checked> Assign to existing item</label>
          <select class="snm-select" id="snm-select"></select>
        </div>
        <div class="snm-section" id="snm-new-section">
          <label id="snm-new-radio-label"><input type="radio" name="snm-mode" value="new"> Add as new item</label>
          <div id="snm-new-fields" style="display:none">
            <div class="snm-fields snm-fields--3">
              <div class="snm-field full"><label>Item Name *</label><div class="snm-name-row"><input id="snm-name" type="text" placeholder="e.g. KL Support"><label class="snm-sb" title="Track via Separate Budget: orders of this item stay out of Planned / Spent, but count toward Max"><input type="checkbox" id="snm-sb"> Separate Budget</label></div></div>
              <div class="snm-field"><label>Bottle Size</label><input id="snm-bottle" type="text" inputmode="text" autocomplete="off" placeholder="120" title="Math works here, e.g. 30*4"></div>
              <div class="snm-field"><label>Daily Dose</label><input id="snm-dose" type="text" inputmode="text" autocomplete="off" placeholder="2" title="Math works here, e.g. 2*3 or 1.5+1"></div>
              <div class="snm-field"><label>On Hand</label><input id="snm-onhand" type="text" inputmode="text" autocomplete="off" placeholder="450" title="Caps you already have. Leave blank to start with one full bottle. Math works here too."></div>
              <div class="snm-field"><label>Annual Sale</label><input id="snm-annual" type="text"></div>
              <div class="snm-field"><label>Off-Cycle Sale</label><input id="snm-offcycle" type="text"></div>
              <div class="snm-field"><label>Anyday</label><input id="snm-anyday" type="text"></div>
            </div>
          </div>
        </div>
        <div class="snm-footer">
          <button class="snm-cancel" id="snm-cancel-btn">Cancel</button>
          <button class="snm-confirm" id="snm-confirm-btn">Assign</button>
        </div>
      </div>`;
    document.body.appendChild(nmOv);

    // ── toast ──
    function showToast(name, detail, isErr) {
      const existing = document.querySelector('.scan-toast');
      if (existing) existing.remove();
      const t = document.createElement('div');
      t.className = 'scan-toast' + (isErr ? ' scan-toast-err' : '');
      t.innerHTML = '<div class="scan-toast-name">' + (isErr ? '✕ ' : '✓ ') + escHtml(name) + '</div>'
                  + '<div class="scan-toast-detail">' + escHtml(detail) + '</div>';
      document.body.appendChild(t);
      setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 420); }, 3500);
    }
    function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

    // ── camera state ──
    let camStream = null, camDetector = null, camLoop = null, camZXing = null;
    let _camAborted = false;

    function stopCamera() {
      _camAborted = true;
      if (camLoop) { cancelAnimationFrame(camLoop); camLoop = null; }
      // Stop tracks immediately (turns off camera indicator light) before any cleanup
      const v = document.getElementById('scan-video');
      if (v) {
        if (v.srcObject) { try { v.srcObject.getTracks().forEach(t => t.stop()); } catch (_) {} }
        v.srcObject = null; v.style.display = 'none';
      }
      if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
      if (camZXing)  { try { camZXing.reset(); } catch (_) {} camZXing = null; }
      // The ZXing fallback acquires its own stream asynchronously, so a stream
      // that was still being acquired when we tore down here attaches to the
      // video only afterwards and would survive. Sweep again shortly after to
      // catch it. Re-opening the scanner clears _camAborted, which makes any
      // still-pending sweep a no-op.
      [60, 250, 800, 2000].forEach((ms) => setTimeout(() => {
        if (!_camAborted) return;
        const el = document.getElementById('scan-video');
        if (el && el.srcObject) {
          try { el.srcObject.getTracks().forEach(t => t.stop()); } catch (_) {}
          el.srcObject = null;
        }
        if (camStream) {
          try { camStream.getTracks().forEach(t => t.stop()); } catch (_) {}
          camStream = null;
        }
      }, ms));
    }

    function loadZXing() {
      if (window.ZXing) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.20.0/umd/index.min.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Could not load barcode library — check your internet connection'));
        document.head.appendChild(s);
      });
    }

    async function startCamera() {
      _camAborted = false;
      const v  = document.getElementById('scan-video');
      const sm = document.getElementById('scan-status-msg');
      v.style.display = 'block';
      try {
        if ('BarcodeDetector' in window) {
          // Native API (Chrome on Android, some desktop builds)
          camDetector = camDetector || new BarcodeDetector({ formats: ['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code','data_matrix'] });
          camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
          if (_camAborted) { camStream.getTracks().forEach(t => t.stop()); camStream = null; return; }
          v.srcObject = camStream;
          const detect = async () => {
            if (!camStream) return;
            if (v.readyState >= 2) {
              const results = await camDetector.detect(v).catch(() => []);
              if (results.length) {
                const raw = results[0].rawValue;
                stopCamera(); closeScanner(); processBarcode(raw); return;
              }
            }
            camLoop = requestAnimationFrame(detect);
          };
          camLoop = requestAnimationFrame(detect);
        } else {
          // ZXing fallback — works on all desktop browsers
          sm.textContent = 'Loading scanner library…';
          await loadZXing();
          if (_camAborted) return;  // user dismissed while library was loading
          sm.textContent = '';
          camZXing = new window.ZXing.BrowserMultiFormatReader();
          const reader = camZXing;
          // decodeFromVideoDevice(null, videoEl, callback) — null = default camera
          Promise.resolve(
            camZXing.decodeFromVideoDevice(null, v, (result, err) => {
              if (result) {
                const raw = result.getText();
                stopCamera(); closeScanner(); processBarcode(raw);
              }
              // NotFoundException on every empty frame is normal — ZXing keeps looping
            })
          ).catch(() => {}).then(() => {
            // Acquisition is done. A stop that landed while it was still starting
            // had nothing to grab, so tear this stream down now.
            if (_camAborted) { try { reader.reset(); } catch (_) {} stopCamera(); }
          });
        }
      } catch (e) {
        sm.textContent = 'Camera error: ' + e.message;
        stopCamera();
      }
    }

    // ── scanner open/close ──
    function openScanner() {
      scanOv.style.display = 'flex';
      const inp = document.getElementById('scan-input');
      inp.value = '';
      renderScanList('');
      inp.focus();
      startCamera();
    }
    function closeScanner() {
      stopCamera();
      scanOv.style.display = 'none';
    }

    scanBtn.addEventListener('click', openScanner);
    document.getElementById('scan-close-btn').addEventListener('click', closeScanner);
    scanOv.addEventListener('click', (e) => { if (e.target === scanOv) closeScanner(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (nmOv.style.display === 'flex') { closeNoMatch(); return; }
      if (scanOv.style.display === 'flex') closeScanner();
    });

    // ── item-name search — replaces manual barcode entry. Mirrors the board's
    // "+ Item" picker exactly: search-as-you-type, a "+ Add" option first
    // whenever the query doesn't exactly match an existing item, Enter commits
    // the first option in the list. Picking a real item logs a Received of one
    // bottle straight away; picking "+ Add" jumps to the new-item dialog with
    // the typed name pre-filled. Camera-based scanning (below) is unaffected —
    // it still resolves a detected barcode through processBarcode/handleMatch.
    const scanInput = document.getElementById('scan-input');
    const scanList  = document.getElementById('scan-picker-list');

    function scanRows() {
      const itemMap = window._INV_ITEM_MAP || {};
      const onHand  = computeOnHand(window._INV_LOG_ROWS || []);
      return Object.entries(itemMap).map(([key, item]) => {
        const amt = onHand[key] || {};
        const ro  = estimateRunOut(amt.amount, item.dose, amt.loggedOn);
        return { key, name: item.name || key, meta: ro ? ro.text : null, cls: ro ? ro.cls : '' };
      }).sort((a, b) => a.name.localeCompare(b.name));
    }

    function renderScanList(q) {
      const lq = q.trim().toLowerCase();
      const rows = scanRows();
      const names = rows.map((r) => r.name.toLowerCase());
      const matches = lq ? rows.filter((r) => r.name.toLowerCase().includes(lq)) : rows;
      scanList.innerHTML = '';
      if (q.trim() && !names.includes(lq)) {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt inv-picker-free';
        li.tabIndex = 0;
        li.textContent = `+ Add "${q.trim()}"`;
        li.dataset.action = 'new';
        li.dataset.name = q.trim();
        scanList.appendChild(li);
      }
      matches.slice(0, 50).forEach(({ key, name, meta, cls }) => {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt';
        li.tabIndex = 0;
        li.dataset.key = key;
        const left = document.createElement('span');
        left.className = 'ipm-left';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'ipm-name';
        nameSpan.textContent = name;
        left.appendChild(nameSpan);
        li.appendChild(left);
        if (meta) {
          const metaSpan = document.createElement('span');
          metaSpan.className = 'ipm-meta' + (cls ? ' ' + cls : '');
          metaSpan.textContent = meta;
          li.appendChild(metaSpan);
        }
        scanList.appendChild(li);
      });
      if (!rows.length) {
        const li = document.createElement('li');
        li.className = 'inv-picker-empty';
        li.textContent = 'No items yet — type a name to add one';
        scanList.appendChild(li);
      }
    }

    function commitScanOption(li) {
      if (!li) return;
      if (li.dataset.action === 'new') {
        stopCamera();  // stop immediately, before any overlay transition
        scanOv.style.display = 'none';
        openNoMatch('', { startNew: true, prefillName: li.dataset.name });
      } else if (li.dataset.key) {
        closeScanner();
        handleMatch(li.dataset.key);
      }
    }

    scanInput.addEventListener('input', () => renderScanList(scanInput.value));
    scanInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = scanList.querySelector('.inv-picker-opt');
        if (first) commitScanOption(first);
        else if (scanInput.value.trim()) commitScanOption({ dataset: { action: 'new', name: scanInput.value.trim() } });
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); scanList.querySelector('.inv-picker-opt')?.focus(); }
    });
    scanList.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commitScanOption(e.target.closest('.inv-picker-opt')); }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); const p = e.target.previousElementSibling; if (p) p.focus(); else scanInput.focus(); }
    });
    scanList.addEventListener('click', (e) => commitScanOption(e.target.closest('.inv-picker-opt')));

    // ── core barcode processing ──
    function processBarcode(raw) {
      const barcodeMap = window._INV_BARCODE_MAP || {};
      const itemMap    = window._INV_ITEM_MAP    || {};
      const key = barcodeMap[raw.trim()];
      if (key && itemMap[key]) {
        handleMatch(key, raw);
      } else {
        openNoMatch(raw);
      }
    }

    function highlightItem(key) {
      const card = document.getElementById('inv-cards')?.querySelector('[data-key="' + key + '"]');
      const tr   = body?.querySelector('tr[data-key="' + key + '"]');
      const el   = card || tr;
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.remove('inv-highlight');
      void el.offsetWidth; // force reflow so re-adding restarts the animation
      el.classList.add('inv-highlight');
      setTimeout(() => el.classList.remove('inv-highlight'), 1600);
    }

    async function handleMatch(key, raw) {
      const itemMap = window._INV_ITEM_MAP || {};
      const item = itemMap[key];
      if (!item) return;
      const name = item.name || key;
      const bs   = item.bottleSize || 0;
      // Read current on-hand from DOM before re-render
      const existingRow = body && body.querySelector('tr[data-key="' + key + '"]');
      const oldCaps = existingRow ? (Number(existingRow.querySelector('.inv-onhand')?.dataset.amount) || 0) : 0;
      const newCaps = oldCaps + bs;
      const today = isoToday();
      try {
        const r = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ item: name, amount: bs, type: 'Received', logged_on: today }),
        });
        if (r.ok) cacheLogRow({ item: name, amount: bs, type: 'Received', logged_on: today });
        showToast(name, oldCaps + ' → ' + newCaps + ' caps (+' + bs + ')');
        await renderInventory();
        highlightItem(key);
      } catch (e) {
        showToast(name, 'Save failed: ' + e.message, true);
      }
    }

    // ── no-match modal ──
    let _pendingBarcode = '';
    function openNoMatch(raw, { startNew = false, prefillName = null } = {}) {
      _pendingBarcode = raw;
      const codeEl = document.getElementById('snm-code');
      codeEl.textContent = raw;
      codeEl.style.display = raw ? '' : 'none';
      // Populate item select
      const sel = document.getElementById('snm-select');
      sel.innerHTML = '';
      const itemMap = window._INV_ITEM_MAP || {};
      Object.entries(itemMap)
        .filter(([k]) => !k.startsWith('_'))
        .sort((a, b) => (a[1].name || a[0]).localeCompare(b[1].name || b[0]))
        .forEach(([key, item]) => {
          const opt = document.createElement('option');
          opt.value = key; opt.textContent = item.name || key;
          sel.appendChild(opt);
        });
      const assignSection = document.getElementById('snm-assign-section');
      if (startNew) {
        document.getElementById('snm-title').textContent = 'Add New Item';
        assignSection.style.display = 'none';
        // The radio only matters when there's an "assign to existing" choice
        // to pick between (the else branch below) -- with that section
        // hidden, "new" is the only option, so the toggle is dead weight.
        document.getElementById('snm-new-radio-label').style.display = 'none';
        nmOv.querySelectorAll('input[name="snm-mode"]').forEach(r => { r.checked = r.value === 'new'; });
        document.getElementById('snm-new-fields').style.display = 'block';
        document.getElementById('snm-confirm-btn').textContent = 'Add Item';
      } else {
        document.getElementById('snm-title').textContent = 'Barcode Not Recognized';
        assignSection.style.display = '';
        document.getElementById('snm-new-radio-label').style.display = '';
        nmOv.querySelectorAll('input[name="snm-mode"]').forEach(r => { r.checked = r.value === 'assign'; });
        document.getElementById('snm-new-fields').style.display = 'none';
        document.getElementById('snm-confirm-btn').textContent = 'Assign';
      }
      // Clear new-item fields
      ['snm-name','snm-bottle','snm-dose','snm-onhand','snm-annual','snm-offcycle','snm-anyday'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = '';
      });
      { const sb = document.getElementById('snm-sb'); if (sb) sb.checked = false; }
      if (prefillName) document.getElementById('snm-name').value = prefillName;
      nmOv.style.display = 'flex';
      if (startNew) setTimeout(() => {
        const nameInp = document.getElementById('snm-name');
        nameInp?.focus();
        nameInp?.select(); // pre-filled name stays ready to accept or refine
      }, 50);
    }
    function closeNoMatch() {
      nmOv.style.display = 'none';
      document.getElementById('snm-assign-section').style.display = '';
    }

    document.getElementById('snm-close-btn').addEventListener('click', closeNoMatch);
    document.getElementById('snm-cancel-btn').addEventListener('click', closeNoMatch);
    nmOv.addEventListener('click', (e) => { if (e.target === nmOv) closeNoMatch(); });

    // Enter submits from any text/number field (Item Name, Bottle Size, etc.) —
    // skip <select>, where Enter is how the browser confirms picking an option.
    nmOv.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName === 'SELECT') return;
      e.preventDefault();
      const btn = document.getElementById('snm-confirm-btn');
      if (!btn.disabled) btn.click();
    });

    // Bottle Size, Daily Dose and On Hand take typed math ("4/7", "18*5+1"). Leaving
    // the field (or pressing Enter) replaces the expression with its result, rounded
    // the way it is saved, so what's shown is what gets stored. Text that doesn't
    // evaluate is left alone (the Add Item button then refuses it and refocuses).
    const NM_CALC = { 'snm-bottle': 1, 'snm-dose': 2, 'snm-onhand': 1 }; // decimals kept
    function calcField(inp) {
      const raw = inp.value.trim();
      if (!raw) return;
      const v = evalExpr(raw);
      if (isNaN(v) || v < 0) return;
      const f = Math.pow(10, NM_CALC[inp.id]);
      inp.value = String(Math.round(v * f) / f);
    }
    Object.keys(NM_CALC).forEach((id) => {
      const inp = document.getElementById(id);
      inp.addEventListener('blur', () => calcField(inp));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') calcField(inp); });
    });

    nmOv.querySelectorAll('input[name="snm-mode"]').forEach(radio => {
      radio.addEventListener('change', () => {
        const isNew = radio.value === 'new' && radio.checked;
        document.getElementById('snm-new-fields').style.display = isNew ? 'block' : 'none';
        document.getElementById('snm-select').style.display = isNew ? 'none' : 'block';
        document.getElementById('snm-confirm-btn').textContent = isNew ? 'Add Item' : 'Assign';
      });
    });

    document.getElementById('snm-confirm-btn').addEventListener('click', async () => {
      const mode = [...nmOv.querySelectorAll('input[name="snm-mode"]')].find(r => r.checked)?.value;
      const btn = document.getElementById('snm-confirm-btn');
      btn.disabled = true;
      try {
        if (mode === 'assign') {
          const key = document.getElementById('snm-select').value;
          if (!key) { btn.disabled = false; return; }
          await window.InventoryWriter.writeBarcodeToTurso(key, _pendingBarcode);
          closeNoMatch();
          await handleMatch(key, _pendingBarcode);
        } else {
          const name = document.getElementById('snm-name').value.trim();
          if (!name) { document.getElementById('snm-name').focus(); btn.disabled = false; return; }
          // Daily Dose takes typed formulas ("2*3") like the Inventory table's own
          // Dose / Day edit; one that doesn't evaluate keeps the dialog open
          // rather than quietly saving 0.
          const doseRaw = document.getElementById('snm-dose').value.trim();
          const doseNum = doseRaw ? evalExpr(doseRaw) : 0;
          if (isNaN(doseNum) || doseNum < 0) { const di = document.getElementById('snm-dose'); di.focus(); di.select(); btn.disabled = false; return; }
          const doseVal = doseRaw ? Math.round(doseNum * 100) / 100 : '';
          // Bottle Size: same -- formulas work, blank means none yet
          const bottleRaw = document.getElementById('snm-bottle').value.trim();
          const bottleNum = bottleRaw ? evalExpr(bottleRaw) : 0;
          if (isNaN(bottleNum) || bottleNum < 0) { const bi = document.getElementById('snm-bottle'); bi.focus(); bi.select(); btn.disabled = false; return; }
          // On Hand: blank = assume one full bottle (the old behaviour); anything
          // typed is the caps actually in hand (formulas work, one decimal like the
          // Inventory table's own On Hand edit).
          const onHandRaw = document.getElementById('snm-onhand').value.trim();
          let onHandCaps = null;
          if (onHandRaw) {
            const v = evalExpr(onHandRaw);
            if (isNaN(v) || v < 0) { const oi = document.getElementById('snm-onhand'); oi.focus(); oi.select(); btn.disabled = false; return; }
            onHandCaps = Math.round(v * 10) / 10;
          }
          const fields = {
            name,
            bottleSize:   bottleRaw ? Math.round(bottleNum * 10) / 10 : '',
            dose:         doseVal,
            annualSale:   document.getElementById('snm-annual').value.trim(),
            offCycleSale: document.getElementById('snm-offcycle').value.trim(),
            anyday:       document.getElementById('snm-anyday').value.trim(),
            separateBudget: !!document.getElementById('snm-sb')?.checked,
          };
          const key = await window.InventoryWriter.addItemToTurso(fields, _pendingBarcode);
          closeNoMatch();
          if (onHandCaps !== null) {
            // an explicit starting quantity -- logged as a Reset (what editing On Hand does)
            const today = isoToday();
            const rr = await fetch('/api/inventory', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ item: name, amount: onHandCaps, type: 'Reset', logged_on: today }),
            });
            if (rr.ok) cacheLogRow({ item: name, amount: onHandCaps, type: 'Reset', logged_on: today });
            else throw new Error('Could not save On Hand (HTTP ' + rr.status + ')');
            showToast(name, 'Item added — ' + onHandCaps + ' caps on hand');
            await renderInventory();
            highlightItem(key);
          } else if (Number(fields.bottleSize) > 0) {
            await handleMatch(key, _pendingBarcode); // logs Received + shows receipt toast
          } else {
            showToast(name, 'Item added — enter a Bottle Size to log receipts');
            renderInventory();
          }
        }
      } catch (e) {
        showToast('Error', e.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    // Let the Inventory table's "+ Add [query]" affordance (applyFilters, above)
    // reach this modal without needing to know its internals.
    openNewItemDialog = (name) => openNoMatch('', { startNew: true, prefillName: name });
  })();
})();