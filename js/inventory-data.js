// MAP (see CLAUDE.md): INVENTORY DATA (window.InventoryWriter) -- Turso items + on-hand log: writeShipment, confirmReceive, openAutoshipModal, run, buildMapsFromItems.
(function () {

  async function postToTurso(row) {
    const r = await fetch('/api/inventory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(row),
    });
    if (!r.ok) throw new Error('POST /api/inventory ' + r.status);
    return r.json();
  }

  // A shipment's cards can mix real orders (a normal dose-tracked item --
  // any Price, including blank/not-yet-entered, always means a new bottle
  // being bought) with quantity-mode usage/decrement entries (an item
  // matched to Inventory with NO Dose/Day set -- see the board's own
  // calcQtyCard/isQtyMode, e.g. a "Nutrition Visits" card logging 1 visit
  // consumed, not 1 bottle bought; there, and ONLY there, a blank Price
  // means withdraw). Locking/receiving a shipment used to always log
  // bottleSize*qty as a straight increase for every eligible card, so a
  // decrement card showed its correct "2 -> 1" on the board itself but
  // silently logged a "2 -> 5"-style INCREASE to Turso once Received. That
  // got fixed by checking for a blank Price -- but blank Price only means
  // "withdraw" inside quantity mode; treating it as a universal rule
  // instead broke ordinary dose-tracked items priced at $0 or not yet
  // priced, which used to receive normally and started reading as
  // decrements instead. isQtyMode here is the exact same condition
  // updateCard/calcQtyCard already gate on, so this only ever applies
  // where the board itself would.
  function receiveDelta(c) {
    const qty = Number(c.qty) || 0;
    const bottle = Number(c.bottleSize) || 0;
    const isQtyMode = !c.untracked && !c.dose && !!c.loggedOn;
    if (!isQtyMode) return qty * bottle;
    const isBlank = c.price === '' || c.price == null;
    if (isBlank) return -qty;
    if (Number(c.price) >= 0) return qty * bottle;
    return 0; // negative Price (credit/discount) -- no on-hand change
  }

  async function writeShipment({ orderId, cards, newStage, oldStage }) {
    if (!newStage) return;
    // LOCAL date -- toISOString() alone is UTC, which from ~8pm Eastern is already tomorrow
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    try {
      if (oldStage == null) {
        // Freshly locking (Ordered/Entered, or straight to Received) -- any
        // inventory_log rows still tied to this order_id are leftovers from
        // a PREVIOUS lock cycle. Unlocking a shipment (see reconcileOnUnlock)
        // never cleans those up, so lock -> unlock -> edit -> relock left the
        // old "Ordered" row sitting right next to the new one this lock is
        // about to post. The 'received' branch below finds ALL Ordered rows
        // for this order_id and flips every one of them, so both get counted
        // -- On Hand ends up double what the Confirm Receive preview showed
        // (which only ever reads the live card list, not what's already in
        // Turso). Purging first guarantees a clean slate for this order on
        // every lock cycle, no matter how many times it's been unlocked and
        // relocked before.
        await fetch('/api/inventory?order_id=' + encodeURIComponent(orderId), { method: 'DELETE' }).catch(() => {});
      }
      if (newStage === 'received') {
        const r = await fetch('/api/inventory?order_id=' + encodeURIComponent(orderId));
        const existing = r.ok ? await r.json() : [];
        const hasOrdered = existing.some((row) => (row.type || '').toLowerCase() === 'ordered');
        const alreadyReceived = existing.some((row) => (row.type || '').toLowerCase() === 'received');
        if (alreadyReceived && !hasOrdered) {
          // Nothing left to flip and this order already has a Received row: the
          // shipment was marked Received before. Posting again here is exactly
          // the bug the Confirm Receive gate exists to catch — it used to fall
          // through to the branch below and post a second bump every time.
          // Marking Received again is now a no-op for On Hand (the board still
          // records the stage change; only the duplicate log write is skipped).
          console.log('[Inventory] orderId=' + orderId + ' already has a Received row — skipping duplicate write.');
        } else {
          // Used to PATCH any existing "Ordered" placeholder row(s) in
          // place (type -> Received) instead of writing fresh ones. That
          // kept the row's ORIGINAL id -- assigned whenever the shipment
          // was first locked, which can be long before "now" -- and
          // computeOnHand uses id purely as insertion-order to know what
          // happened after the most recent Reset (logged_on is only a
          // date, no time of day, so id is the sole tiebreaker). A row
          // whose id predates a LATER Reset is silently excluded from On
          // Hand no matter what its type/amount say once flipped: the
          // receive looks like it did nothing, exactly matching a report
          // where the Confirm Receive preview promised "+120" and On Hand
          // never moved. Deleting whatever's logged for this order and
          // writing fresh Received rows dated today instead guarantees a
          // receive that happens now always sorts as after anything
          // that happened before now, Reset included.
          await fetch('/api/inventory?order_id=' + encodeURIComponent(orderId), { method: 'DELETE' }).catch(() => {});
          const eligible = cards.filter((c) => c.name && c.qty > 0);
          await Promise.all(eligible.map((c) => postToTurso({
            item: c.name, amount: receiveDelta(c),
            type: 'Received', logged_on: today, order_id: orderId,
          })));
        }
      } else if (oldStage == null) {
        const eligible = cards.filter((c) => c.name && c.qty > 0);
        await Promise.all(eligible.map((c) => postToTurso({
          item: c.name, amount: receiveDelta(c),
          type: 'Ordered', logged_on: today, order_id: orderId,
        })));
      }
      console.log('[Inventory] Turso write done orderId=' + orderId + ' newStage=' + newStage);
      // Those rows are what buildPreOrderMapFromLog keys this shipment's pre-order
      // baseline off. Without re-reading the log, preOrderMap has no entry for the
      // order we just wrote, so _preOrderAmount stays undefined and the board
      // projects the following month as if the order had never been placed —
      // correcting itself only on the next page load.
      await fetchLogAndApply();
    } catch (e) {
      console.error('[Inventory] Turso write failed:', e.message);
    }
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
    const amountsMap = {};
    for (const [key, { recs }] of Object.entries(groups)) {
      const reconciles = recs.filter((r) => r.loggedDate && !isAdditive(r.type))
                             .sort((a, b) => b.loggedDate - a.loggedDate || b.id - a.id);
      if (!reconciles.length) {
        // No Reset baseline — treat all Received records as the running total
        const received = recs.filter((r) => (r.type || '').toLowerCase() === 'received' && r.loggedDate)
                             .sort((a, b) => b.loggedDate - a.loggedDate || b.id - a.id);
        if (!received.length) continue;
        const total = received.reduce((s, r) => s + r.amount, 0);
        const d = received[0].loggedDate;
        amountsMap[key] = {
          amount: total,
          loggedOn: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),
        };
        continue;
      }
      const rec = reconciles[0];
      const adjSum = recs.filter((r) => (r.type || '').toLowerCase() === 'received' && r.id > rec.id)
                         .reduce((s, r) => s + r.amount, 0);
      const d = rec.loggedDate;
      amountsMap[key] = {
        amount: rec.amount + adjSum,
        loggedOn: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),
      };
    }
    return amountsMap;
  }

  function mergeItemAndAmounts(itemMap, amountsMap) {
    const merged = {};
    for (const [key, item] of Object.entries(itemMap)) {
      const amt = amountsMap[key] || {};
      merged[key] = {
        name: item.name, bottleSize: item.bottleSize, dose: item.dose,
        amount: amt.amount || 0, loggedOn: amt.loggedOn || null,
        froms: [item.annualSale, item.offCycleSale, item.anyday].filter(Boolean),
        annualSale: item.annualSale, offCycleSale: item.offCycleSale, anyday: item.anyday,
        separateBudget: !!item.separateBudget,
      };
    }
    return merged;
  }

  function parseSheetDate(s) {
    s = String(s == null ? '' : s).trim();
    const p = s.split('/');
    if (p.length < 2) return null;
    const mo = parseInt(p[0], 10), d = parseInt(p[1], 10);
    if (isNaN(mo) || isNaN(d)) return null;
    let y = p[2] != null ? parseInt(p[2], 10) : NaN;
    if (isNaN(y)) y = new Date().getFullYear();
    else if (y < 100) y += 2000;
    return new Date(y, mo - 1, d);
  }

  function toISO(s) {
    const d = parseSheetDate(s);
    if (!d) return null;
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // Builds { orderId: { itemKey: amountBeforeThisOrder } } from Turso inventory_log rows.
  // Passed to applyInventory so locked shipment cards can show their pre-order run-out.
  function buildPreOrderMapFromLog(invLogRows) {
    const isAdditive = (t) => { const l = (t || '').toLowerCase(); return l === 'ordered' || l === 'received'; };
    const recs = invLogRows
      .map((r) => ({
        id: Number(r.id) || 0,
        itemKey: (r.item || '').trim().toLowerCase(),
        type: r.type || 'Reset',
        loggedDate: r.logged_on ? new Date(r.logged_on + 'T00:00:00') : null,
        amount: Number(r.amount) || 0,
        orderId: r.order_id || null,
      }))
      .filter((r) => r.itemKey);
    const orderIds = [...new Set(recs.filter((r) => r.orderId && isAdditive(r.type)).map((r) => r.orderId))];
    const preOrderMap = {};
    orderIds.forEach((orderId) => {
      const orderRecs = recs.filter((r) => r.orderId === orderId && isAdditive(r.type));
      if (!orderRecs.length) return;
      const orderDate = orderRecs[0].loggedDate;
      if (!orderDate) return;
      preOrderMap[orderId] = {};
      [...new Set(orderRecs.map((r) => r.itemKey))].forEach((itemKey) => {
        const itemRecs = recs.filter((r) => r.itemKey === itemKey);
        const resets = itemRecs
          .filter((r) => !isAdditive(r.type) && r.loggedDate && r.loggedDate <= orderDate)
          .sort((a, b) => b.loggedDate - a.loggedDate || b.id - a.id);
        if (!resets.length) return;
        const base = resets[0];
        const adj = itemRecs
          .filter((r) => (r.type || '').toLowerCase() === 'received' && r.id > base.id
                      && r.loggedDate && r.loggedDate < orderDate)
          .reduce((s, r) => s + r.amount, 0);
        preOrderMap[orderId][itemKey] = base.amount + adj;
      });
    });
    return preOrderMap;
  }

  // ── Turso inventory item helpers ──────────────────────────────────

  function buildMapsFromItems(items) {
    const itemMap = {};
    const barcodeMap = {};
    for (const item of items) {
      const key = item.name.trim().toLowerCase();
      itemMap[key] = {
        name:         item.name,
        bottleSize:   item.bottle_size   || 0,
        dose:         item.daily_dose    || 0,
        annualSale:   item.annual_sale   || '',
        offCycleSale: item.off_cycle_sale || '',
        anyday:       item.anyday        || '',
        // what was keyed in by hand (the three above show a price record's merchant instead while one is of that type)
        ownAnnualSale: item.annual_sale || '', ownOffCycle: item.off_cycle_sale || '', ownAnyday: item.anyday || '',
        barcode:      item.barcode       || '',
        separateBudget: !!Number(item.separate_budget),
        priceRecordId: item.price_record_id != null ? Number(item.price_record_id) : null,
        _id:          item.id,
      };
      if (item.barcode) barcodeMap[item.barcode.trim()] = key;
    }
    window._INV_ITEM_MAP    = itemMap;
    window._INV_BARCODE_MAP = barcodeMap;
    try { window._INV_APPLY_RECORD_BS?.(); } catch {}
    return itemMap;
  }

  // GET -> parsed JSON, or null on any failure (network error, non-2xx)
  const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  // Reads the on-hand log (from `logP` -- the page-load prefetch, when given
  // -- else fresh), applies it to the board, and leaves it in
  // window._INV_LOG_ROWS: the session cache the Inventory popover paints
  // from. _INV_CACHE_OK says that cache holds a real read; a failed read
  // leaves it false so opening Inventory knows to try again.
  // Reads the log into the session cache and works out what applyInventory takes: { invMap, preOrderMap }.
  async function loadLog(logP) {
    window._INV_LOADING = true;
    let invLogRows = await (logP || getJson('/api/inventory'));
    if (!Array.isArray(invLogRows) && logP) invLogRows = await getJson('/api/inventory'); // the prefetch failed -- one retry
    const ok = Array.isArray(invLogRows);
    if (!ok) invLogRows = [];
    window._INV_LOG_ROWS = invLogRows;
    window._INV_CACHE_OK = ok;
    window._INV_LOADING = false;
    const amountsMap  = computeOnHand(invLogRows);
    const preOrderMap = buildPreOrderMapFromLog(invLogRows);
    return { invMap: mergeItemAndAmounts(window._INV_ITEM_MAP || {}, amountsMap), preOrderMap };
  }
  function applyLoaded(m, skipRecalc) {
    if (window.SupplementBoard?.applyInventory) window.SupplementBoard.applyInventory(m.invMap, m.preOrderMap, skipRecalc);
    document.dispatchEvent(new CustomEvent('inventoryDataReady'));
  }
  async function fetchLogAndApply(logP) { applyLoaded(await loadLog(logP), false); }

  async function writeBarcodeToTurso(key, barcode) {
    const item = (window._INV_ITEM_MAP || {})[key];
    if (!item || !item._id) throw new Error('Item not in Turso yet — refresh first');
    const r = await fetch('/api/inventory-items?id=' + item._id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ barcode }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    item.barcode = barcode;
    window._INV_BARCODE_MAP = window._INV_BARCODE_MAP || {};
    window._INV_BARCODE_MAP[barcode.trim()] = key;
  }

  async function addItemToTurso(fields, barcode) {
    const name = (fields.name || '').trim();
    if (!name) throw new Error('Name is required');
    const r = await fetch('/api/inventory-items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        bottle_size:   Number(fields.bottleSize)   || 0,
        daily_dose:    Number(fields.dose)         || 0,
        annual_sale:   fields.annualSale           || '',
        off_cycle_sale: fields.offCycleSale        || '',
        anyday:        fields.anyday               || '',
        barcode:       barcode                     || '',
        separate_budget: fields.separateBudget ? 1 : 0,
      }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    // Reload from Turso to get the new id
    const fresh = await fetch('/api/inventory-items').then(x => x.json());
    buildMapsFromItems(fresh);
    // Without this, board cards already named after this item (incl.
    // recurring ghosts) kept showing no On Hand/run-out until *something
    // else* happened to call fetchLogAndApply (e.g. reloading the page) --
    // buildMapsFromItems alone only refreshes window._INV_ITEM_MAP, not the
    // board's own INV_MAP (see SupplementBoard.applyInventory). Same full
    // refresh startNameEdit's rename path already gets via InventoryWriter.run().
    await fetchLogAndApply();
    return name.toLowerCase();
  }

  // Full (re)load of the catalog + log. The two reads go out together, not
  // one after the other. `usePrefetch` (the first call, on board ready) takes
  // the requests the page already started in <head> instead of making new
  // ones; every later call is a genuine refresh.
  async function loadAll(usePrefetch) {
    window._INV_LOADING = true;
    window._INV_DIRTY = false;
    const pre = usePrefetch ? window.__invPrefetch : null;
    const itemsP = (pre && pre.items) || getJson('/api/inventory-items');
    const logP   = (pre && pre.log)   || getJson('/api/inventory');
    let items = await itemsP;
    if (!Array.isArray(items) && pre) items = await getJson('/api/inventory-items'); // the prefetch failed -- one retry
    try { if (Array.isArray(items) && items.length > 0) buildMapsFromItems(items); } catch {}
    // the price records (a failed read leaves whatever was loaded before; Inventory works without them)
    try { const prices = await ((pre && pre.prices) || getJson('/api/price-records')); if (Array.isArray(prices)) { window._INV_PRICE_RECORDS = prices; window._INV_PRICES_LOADED = true; } } catch {}
    try { const stacks = await ((pre && pre.stacks) || getJson('/api/payment-stacks')); if (Array.isArray(stacks)) window._INV_STACKS = stacks; } catch {}
    try { const merchants = await ((pre && pre.merchants) || getJson('/api/merchants')); if (Array.isArray(merchants)) window._INV_MERCHANTS = merchants; } catch {}
    try { window._INV_APPLY_RECORD_BS?.(); } catch {} // (an item with a price record in use takes its Bottle Size from it)
    return loadLog(logP);
  }
  async function run(usePrefetch) { applyLoaded(await loadAll(usePrefetch), false); }

  // The board's own init asks for the first load itself (SupplementBoard.init), so the figures go in together with the first
  // recalculation instead of arriving after the board is shown. null when it failed (the board then just goes without, as before).
  let bootLoad = null;
  function loadForBoard() { if (!bootLoad) bootLoad = loadAll(true).catch(() => null); return bootLoad; }
  function applyBoot(m, skipRecalc) { applyLoaded(m, skipRecalc); }

  // auto-load Items + log on board load (already in flight since page start) -- unless the board's init already took it over
  document.addEventListener('boardReady', () => { if (!bootLoad) run(true).catch(() => {}); });

  // Push already-fetched log rows to the board without a second network call
  function syncBoard(invLogRows) {
    const amountsMap  = computeOnHand(invLogRows);
    const preOrderMap = buildPreOrderMapFromLog(invLogRows);
    if (window.SupplementBoard?.applyInventory) {
      window.SupplementBoard.applyInventory(mergeItemAndAmounts(window._INV_ITEM_MAP || {}, amountsMap), preOrderMap);
    }
  }

  // ── "Confirm Receive" gate ──────────────────────────────────────────────
  // Marking a shipment Received is the one board action that bumps On Hand in
  // bulk (writeShipment's 'received' branch, above), and it's the prime suspect
  // for on-hand drifting a bottle high: if this order's log rows are already
  // type 'received' (already confirmed once) rather than 'ordered', there's no
  // row left to flip, so writeShipment POSTs a brand-new 'received' row and the
  // bump happens a second time. Surface the before/after numbers — and flag
  // that specific case — before any write happens, so it's caught, not
  // discovered later as an unexplained +1.
  const recvOv = document.createElement('div');
  recvOv.id = 'recv-confirm-overlay'; recvOv.className = 'scan-overlay'; recvOv.style.display = 'none';
  recvOv.innerHTML = `
    <div class="scan-modal recv-confirm-modal">
      <div class="scan-modal-head">
        <span>Confirm Receive — <span id="recv-confirm-merchant"></span></span>
        <button class="scan-close-btn" id="recv-confirm-close-btn">×</button>
      </div>
      <div class="recv-confirm-warn" id="recv-confirm-warn" style="display:none"></div>
      <table class="recv-confirm-table">
        <thead><tr><th>Item</th><th colspan="3">Bottles</th></tr></thead>
        <tbody id="recv-confirm-body"></tbody>
      </table>
      <div class="recv-confirm-footer">
        <button class="recv-confirm-cancel" id="recv-confirm-cancel-btn">Cancel</button>
        <button class="snm-confirm" id="recv-confirm-approve-btn">Approve</button>
      </div>
    </div>`;
  document.body.appendChild(recvOv);

  function rcRow(name, beforeTxt, afterTxt, deltaTxt) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td'); tdName.className = 'rc-name'; tdName.textContent = name;
    const tdBefore = document.createElement('td'); tdBefore.className = 'rc-before'; tdBefore.textContent = beforeTxt;
    const tdArrow = document.createElement('td'); tdArrow.className = 'rc-arrow'; tdArrow.textContent = '→';
    const tdAfter = document.createElement('td'); tdAfter.className = 'rc-after'; tdAfter.textContent = afterTxt;
    if (deltaTxt) {
      const delta = document.createElement('span'); delta.className = 'rc-delta'; delta.textContent = deltaTxt;
      tdAfter.appendChild(delta);
    }
    tr.append(tdName, tdBefore, tdArrow, tdAfter);
    return tr;
  }

  // Resolves true (Approve) or false (Cancel / backdrop / Escape / ×).
  function confirmReceive({ orderId, merchantName, cards }) {
    return new Promise((resolve) => {
      const eligible = (cards || []).filter((c) => c.name && c.qty > 0);
      const merchantEl = document.getElementById('recv-confirm-merchant');
      const body = document.getElementById('recv-confirm-body');
      const warn = document.getElementById('recv-confirm-warn');
      const approveBtn = document.getElementById('recv-confirm-approve-btn');
      const cancelBtn  = document.getElementById('recv-confirm-cancel-btn');
      const closeBtn   = document.getElementById('recv-confirm-close-btn');

      merchantEl.textContent = merchantName || 'Shipment';
      warn.style.display = 'none';
      warn.classList.remove('recv-confirm-info');
      body.innerHTML = '';
      if (!eligible.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4; td.className = 'recv-confirm-loading';
        td.textContent = 'No items with a quantity greater than 0 in this shipment — nothing will be added to On Hand.';
        tr.appendChild(td); body.appendChild(tr);
      } else {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4; td.className = 'recv-confirm-loading';
        td.textContent = 'Loading current on-hand…';
        tr.appendChild(td); body.appendChild(tr);
      }
      recvOv.style.display = 'flex';

      function cleanup(result) {
        recvOv.style.display = 'none';
        approveBtn.removeEventListener('click', onApprove);
        cancelBtn.removeEventListener('click', onCancel);
        closeBtn.removeEventListener('click', onCancel);
        recvOv.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKeydown);
        resolve(result);
      }
      const onApprove = () => cleanup(true);
      const onCancel  = () => cleanup(false);
      const onBackdrop = (e) => { if (e.target === recvOv) cleanup(false); };
      const onKeydown = (e) => { if (e.key === 'Escape') cleanup(false); };
      approveBtn.addEventListener('click', onApprove);
      cancelBtn.addEventListener('click', onCancel);
      closeBtn.addEventListener('click', onCancel);
      recvOv.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onKeydown);

      if (!eligible.length) return;

      (async () => {
        let logRows = [];
        let orderedRows = [];
        let alreadyReceived = false;
        try {
          const [allRows, orderRows] = await Promise.all([
            fetch('/api/inventory').then((r) => (r.ok ? r.json() : [])),
            orderId
              ? fetch('/api/inventory?order_id=' + encodeURIComponent(orderId)).then((r) => (r.ok ? r.json() : []))
              : Promise.resolve([]),
          ]);
          logRows = allRows;
          orderedRows = orderRows.filter((row) => (row.type || '').toLowerCase() === 'ordered');
          alreadyReceived = orderRows.some((row) => (row.type || '').toLowerCase() === 'received');
        } catch (e) {
          body.innerHTML = '';
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 4; td.className = 'recv-confirm-loading';
          td.textContent = 'Could not load current inventory — ' + e.message;
          tr.appendChild(td); body.appendChild(tr);
          return;
        }

        // Mirrors writeShipment's own branching exactly, so the preview never
        // promises a number the real write wouldn't produce: with no Ordered
        // rows left to flip and a Received row already on this order, the write
        // is now a deliberate no-op (see writeShipment) rather than a duplicate
        // post, so On Hand doesn't move a second time.
        const willWrite = orderedRows.length > 0 || !alreadyReceived;

        const onHandMap = computeOnHand(logRows);
        const itemMap = window._INV_ITEM_MAP || {};
        const todayStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); // local date, not UTC
        const today = new Date(todayStr + 'T00:00:00');

        body.innerHTML = '';
        eligible.forEach((c) => {
          const key = c.name.trim().toLowerCase();
          const amt = onHandMap[key] || {};
          const dose = (itemMap[key] || {}).dose || 0;
          const raw = amt.amount || 0;
          const elapsed = (amt.loggedOn && dose > 0)
            ? Math.max(0, Math.floor((today - new Date(amt.loggedOn + 'T00:00:00')) / 86400000))
            : 0;
          const before = dose > 0 ? Math.max(0, raw - dose * elapsed) : raw;
          // Mirrors writeShipment's own receiveDelta -- a quantity-mode
          // decrement card (blank Price) shows its real "2 -> 1" here
          // instead of assuming every card is a new bottle being received.
          const add = willWrite ? receiveDelta(c) : 0;
          const after = before + add;
          // In BOTTLES (4.8 -> 5.8 (+1)), not capsules (853 -> 1030 (+177)): On Hand is kept in capsules, so divide by the bottle size.
          // An item counted in plain units (quantity mode: no Dose/Day) has no capsules to convert and keeps its own numbers.
          const bs = Number(c.bottleSize) || Number((itemMap[key] || {}).bottleSize) || 0;
          const perBottle = dose > 0 && bs > 0 ? bs : 1;
          const fmtB = (n) => String(Math.round((n / perBottle) * 10) / 10);
          const deltaTxt = willWrite ? '(' + (add >= 0 ? '+' : '') + fmtB(add) + ')' : null;
          body.appendChild(rcRow(c.name, fmtB(before), fmtB(after), deltaTxt));
        });

        if (alreadyReceived) {
          warn.style.display = 'block';
          warn.classList.toggle('recv-confirm-info', !willWrite);
          warn.textContent = willWrite
            ? '⚠ This shipment already has a Received entry logged, and there are still Ordered rows to flip — approving will add these quantities on top of what was already received.'
            : 'ℹ This shipment already has a Received entry logged and nothing is left to flip. Approving will mark the stage as Received but On Hand will not change again.';
        }
      })();
    });
  }

  // ── Autoship Link modal — reached from the card's context menu ──
  const autoshipOv = document.createElement('div');
  autoshipOv.id = 'autoship-overlay'; autoshipOv.className = 'scan-overlay'; autoshipOv.style.display = 'none';
  autoshipOv.innerHTML = `
    <div class="scan-modal">
      <div class="scan-modal-head">
        <span>Autoship Link — <span id="autoship-item-name"></span></span>
        <button class="scan-close-btn" id="autoship-close-btn">×</button>
      </div>
      <div class="snm-fields">
        <div class="snm-field full"><label>Link</label><input id="autoship-link" type="text" placeholder="https://..."></div>
        <div class="snm-field full">
          <label>Next Autoship Date</label>
          <button type="button" class="autoship-date-input" id="autoship-date-trigger">
            <span class="autoship-date-text" id="autoship-date-display">No date set</span>
            <svg class="autoship-date-cal-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5 1.5v2.5M11 1.5v2.5"/></svg>
          </button>
          <div class="autoship-date-note" id="autoship-date-note" style="display:none">Taken from the order's Autoship date</div>
        </div>
        <div class="snm-field full">
          <label for="autoship-every">Repeats Every (months) — leave blank for every month</label>
          <input id="autoship-every" type="number" min="1" max="60" step="1" inputmode="numeric" placeholder="1">
          <div class="autoship-date-note" id="autoship-every-note" style="display:none">Amazon offers 6 months at most</div>
        </div>
        <label class="autoship-approve-row" id="autoship-approve-row">
          <input type="checkbox" id="autoship-approved">
          <span>Approved for this ship date</span>
        </label>
      </div>
      <div class="scan-status-msg" id="autoship-status-msg"></div>
      <div class="snm-footer">
        <button class="autoship-clear-btn" id="autoship-clear-btn" style="display:none">Clear Autoship</button>
        <button class="snm-cancel" id="autoship-cancel-btn">Cancel</button>
        <button class="snm-confirm" id="autoship-save-btn">Save</button>
      </div>
    </div>`;
  document.body.appendChild(autoshipOv);

  // This card's (or shipment's) own data (STATE.cardData/shipmentData live
  // in the board module, not here), passed in directly by the caller rather
  // than looked up from _INV_ITEM_MAP -- the link/date belong to this
  // specific board item/shipment, not to whatever Inventory item it happens
  // to be named after, so there's no shared record to read from. Saving
  // calls back into the board module (saveCardAutoship or saveShipAutoship,
  // picked by _autoshipKind), which is the one with access to STATE/persist
  // -- this modal is otherwise just a dumb UI over whatever
  // { id, name, link, nextDate, kind } it was opened with.
  let _autoshipCardId = null;
  let _autoshipKind = 'card';
  const approvedEl = document.getElementById('autoship-approved');
  const approveRowEl = document.getElementById('autoship-approve-row');
  // An approval belongs to one specific date, so it only makes sense with a
  // date set, and picking a different one un-ticks it (re-tick to approve the
  // new date) rather than silently carrying the sign-off over.
  function syncApproveRow() {
    const hasDate = !!dateTriggerEl.dataset.value;
    approvedEl.disabled = !hasDate;
    approveRowEl.classList.toggle('is-disabled', !hasDate);
    if (!hasDate) approvedEl.checked = false;
  }
  const dateTriggerEl = document.getElementById('autoship-date-trigger');
  const dateDisplayEl = document.getElementById('autoship-date-display');
  function setDateTrigger(iso) {
    dateTriggerEl.dataset.value = iso || '';
    if (iso) {
      dateDisplayEl.textContent = window.SB.fmtDateSlashYear(window.SB.parseDate(iso));
      dateDisplayEl.classList.remove('is-placeholder');
    } else {
      dateDisplayEl.textContent = 'No date set';
      dateDisplayEl.classList.add('is-placeholder');
    }
  }
  dateTriggerEl.addEventListener('click', () => {
    if (dateTriggerEl.disabled) return;
    window.openDatePicker({
      anchorEl: dateTriggerEl,
      value: dateTriggerEl.dataset.value || null,
      onPick: (iso) => {
        if (iso !== dateTriggerEl.dataset.value) approvedEl.checked = false;
        setDateTrigger(iso);
        syncApproveRow();
      },
    });
  });
  let _dateLocked = '', _autoshipMerchant = '';
  // Amazon's Subscribe & Save goes no higher than 6 months: for an item of an order named Amazon (or with an amazon.com link) the
  // box refuses more, whatever it was given
  const everyEl = () => document.getElementById('autoship-every');
  const everyCap = () => (/^\s*amazon\s*$/i.test(_autoshipMerchant) || /amazon\./i.test(document.getElementById('autoship-link').value) ? 6 : 60);
  function applyEveryCap() {
    const inp = everyEl(), cap = everyCap();
    inp.max = String(cap);
    if (Number(inp.value) > cap) inp.value = String(cap);
    document.getElementById('autoship-every-note').style.display = cap === 6 ? '' : 'none';
  }
  function openAutoshipModal({ id, name, link, nextDate, kind, approved, every, dateLocked, merchant } = {}) {
    if (!id) return;
    _autoshipCardId = id;
    _autoshipKind = kind === 'ship' ? 'ship' : 'card';
    document.getElementById('autoship-item-name').textContent = name || '';
    document.getElementById('autoship-link').value = link || '';
    _dateLocked = kind === 'ship' ? '' : (dateLocked || '');
    setDateTrigger(_dateLocked || nextDate || '');
    dateTriggerEl.disabled = !!_dateLocked;
    document.getElementById('autoship-date-note').style.display = _dateLocked ? '' : 'none';
    _autoshipMerchant = merchant || '';
    document.getElementById('autoship-every').value = every >= 1 ? String(every) : '';
    applyEveryCap();
    approvedEl.checked = !!approved && !!nextDate;
    syncApproveRow();
    document.getElementById('autoship-clear-btn').style.display = link ? '' : 'none';
    document.getElementById('autoship-status-msg').textContent = '';
    autoshipOv.style.display = 'flex';
    setTimeout(() => {
      const inp = document.getElementById('autoship-link');
      inp?.focus(); inp?.select();
    }, 50);
  }
  function closeAutoshipModal() {
    autoshipOv.style.display = 'none';
    _autoshipCardId = null;
    window.closeDatePicker?.();
  }

  document.getElementById('autoship-close-btn').addEventListener('click', closeAutoshipModal);
  document.getElementById('autoship-cancel-btn').addEventListener('click', closeAutoshipModal);
  autoshipOv.addEventListener('click', (e) => { if (e.target === autoshipOv) closeAutoshipModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && autoshipOv.style.display !== 'none') closeAutoshipModal();
  });
  autoshipOv.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName === 'BUTTON') return;
    e.preventDefault();
    document.getElementById('autoship-save-btn').click();
  });
  function saveAutoship(id, link, nextDate, approved, every) {
    return _autoshipKind === 'ship'
      ? window.SupplementBoard?.saveShipAutoship(id, link, nextDate, approved, every)
      : window.SupplementBoard?.saveCardAutoship(id, link, nextDate, approved, every);
  }
  document.getElementById('autoship-every').addEventListener('input', applyEveryCap);
  document.getElementById('autoship-link').addEventListener('input', applyEveryCap);
  document.getElementById('autoship-save-btn').addEventListener('click', () => {
    if (!_autoshipCardId) return;
    const statusEl = document.getElementById('autoship-status-msg');
    const link = document.getElementById('autoship-link').value.trim();
    const nextDate = dateTriggerEl.dataset.value || '';
    const everyText = document.getElementById('autoship-every').value.trim();
    const everyRaw = Math.round(Number(everyText));
    const every = everyText !== '' && everyRaw >= 1 ? Math.min(everyRaw, everyCap()) : null; // (blank = not set)
    const ok = saveAutoship(_autoshipCardId, link, nextDate, approvedEl.checked, every);
    if (ok === false) { statusEl.textContent = `Save failed — ${_autoshipKind === 'ship' ? 'shipment' : 'card'} not found, try refreshing.`; return; }
    closeAutoshipModal();
  });
  document.getElementById('autoship-clear-btn').addEventListener('click', async () => {
    if (!_autoshipCardId) return;
    const statusEl = document.getElementById('autoship-status-msg');
    // asked first: a stray tap on this button must not wipe the Autoship
    if (!(await window.npConfirm({ title: 'Clear Autoship?', message: 'This removes the Autoship link and date.', confirmLabel: 'Clear Autoship' }))) return;
    if (!_autoshipCardId) return; // (the window was closed while the question was open)
    const ok = saveAutoship(_autoshipCardId, '', '');
    if (ok === false) { statusEl.textContent = `Clear failed — ${_autoshipKind === 'ship' ? 'shipment' : 'card'} not found, try refreshing.`; return; }
    closeAutoshipModal();
  });

  // Exposed so the board's set-stage handler and Inventory tab can use these
  window.InventoryWriter = { writeShipment, run, loadForBoard, applyBoot, writeBarcodeToTurso, addItemToTurso, syncBoard, confirmReceive, openAutoshipModal };
})();