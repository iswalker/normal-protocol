// MAP (see CLAUDE.md, "BOARD block"): THE BOARD (window.SupplementBoard) -- render, recalcAllImpl, toApi / diffBoard / persist (delta save), recurrence (syncGhosts), warnings (computeWarnings), drag-drop (makeShipSortable), menus (openCardCtxMenu / openShipCtxMenu), order merge (mergeShipInto).
(function () {
  const SB = window.SB;
  const KEY = 'sb_state_v7';
  const board = document.getElementById('board');
  const tabBoard = board.closest('#tab-board');

  // IntersectionObserver that toggles .is-stuck on .month-head when its sentinel scrolls off the top
  const stickyObs = new IntersectionObserver(
    (entries) => entries.forEach((e) => {
      e.target.nextElementSibling.classList.toggle('is-stuck', !e.isIntersecting);
    }),
    { root: tabBoard, threshold: 0 }
  );
  function observeSentinels() {
    board.querySelectorAll('.month-sentinel').forEach((s) => stickyObs.observe(s));
  }

  window.SBoard = window.SBoard || { threshold: 10 };
  const thr = () => window.SBoard.threshold || 10;

  const ICON = {
    grip: `<svg viewBox="0 0 8 16" width="11" height="16" fill="currentColor"><circle cx="2" cy="3" r="1.3"/><circle cx="6" cy="3" r="1.3"/><circle cx="2" cy="8" r="1.3"/><circle cx="6" cy="8" r="1.3"/><circle cx="2" cy="13" r="1.3"/><circle cx="6" cy="13" r="1.3"/></svg>`,
    plus: `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M7 2v10M2 7h10"/></svg>`,
    minus: `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2 7h10"/></svg>`,
    search: `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="6" cy="6" r="4.4"/><line x1="9.2" y1="9.2" x2="12.5" y2="12.5"/></svg>`,
    notes: `<svg viewBox="0 0 1200 1200" fill="currentColor"><path d="m1087.5 131.25h-975c-10.363 0-18.75-8.3867-18.75-18.75s8.3867-18.75 18.75-18.75h975c10.363 0 18.75 8.3867 18.75 18.75s-8.3867 18.75-18.75 18.75zm18.75 176.26c0-10.363-8.3867-18.75-18.75-18.75h-975c-10.363 0-18.75 8.3867-18.75 18.75 0 10.363 8.3867 18.75 18.75 18.75h975c10.363 0 18.75-8.3867 18.75-18.75zm0 194.99c0-10.363-8.3867-18.75-18.75-18.75h-975c-10.363 0-18.75 8.3867-18.75 18.75 0 10.363 8.3867 18.75 18.75 18.75h975c10.363 0 18.75-8.3867 18.75-18.75zm0 195.01c0-10.363-8.3867-18.75-18.75-18.75h-975c-10.363 0-18.75 8.3867-18.75 18.75 0 10.363 8.3867 18.75 18.75 18.75h975c10.363 0 18.75-8.3867 18.75-18.75zm0 194.99c0-10.363-8.3867-18.75-18.75-18.75h-975c-10.363 0-18.75 8.3867-18.75 18.75 0 10.363 8.3867 18.75 18.75 18.75h975c10.363 0 18.75-8.3867 18.75-18.75zm-466.3 195.01c0-10.363-8.3867-18.75-18.75-18.75h-508.7c-10.363 0-18.75 8.3867-18.75 18.75s8.3867 18.75 18.75 18.75h508.7c10.363 0 18.75-8.3867 18.75-18.75z"/></svg>`,
    // Hamburger/menu glyph -- the card row's combined drag-handle + "open
    // this row's context menu" button (see .card-grip).
    menu: `<svg viewBox="0 0 1200 1200" fill="currentColor"><path d="m240 600c0-13.266 10.734-24 24-24h672c13.266 0 24 10.734 24 24s-10.734 24-24 24h-672c-13.266 0-24-10.734-24-24zm24-216h672c13.266 0 24-10.734 24-24s-10.734-24-24-24h-672c-13.266 0-24 10.734-24 24s10.734 24 24 24zm0 480h672c13.266 0 24-10.734 24-24s-10.734-24-24-24h-672c-13.266 0-24 10.734-24 24s10.734 24 24 24z"/></svg>`,
  };

  let STATE; // { cardData, shipmentData }
  let structure;
  // Current query from the header's global search box (see initGlobalSearch) --
  // there's no more per-month search input to read a live value from, this is
  // the one source of truth for whether a search is active and what it is.
  let globalSearchQuery = '';
  // Set by the header "Autoship" button -- an alternate filter mode along the
  // same path as globalSearchQuery (see applyMonthSearch/initGlobalSearch),
  // matching everything with a saved Autoship link instead of a text query.
  // Mutually exclusive with it: turning one on clears the other.
  // Multi-select: the ids of the selected items (cards; never dividers or projections). See initSelection.
  const selected = new Set();
  let globalAutoshipOnly = false;
  // Header "Attention" button: hide every order and item, leaving just each month's
  // Needs Attention sections (and only the months that have one)
  let globalAttentionOnly = false;
  // Header "Receive" button: only orders that have a Status (Approved / Ordered / Entered / Received)
  let globalReceiveOnly = false;
  // Shipment names pinned via "Pin Merchant" (context menu) -- synced via
  // /api/board-settings (Turso) so a merchant pinned on one device shows up
  // on every other one, not just localStorage on whichever device pinned it.
  // The pinned SET survives reloads; which one (if any) is actively selected
  // as a filter does not, same as globalSearchQuery/globalAutoshipOnly above
  // (that part stays purely client-side -- no reason to sync a live filter
  // selection across devices).
  let pinnedMerchants = [];
  // Merchants Shorthand (Settings): lower-cased full name -> { name, short }. Synced
  // through the same /api/board-settings row. Display-only: below 1250px a shipment
  // name / pin chip with an entry shows the abbreviation, everything else (the
  // stored name, Inventory links, filtering, search) keeps using the full name.
  let merchantShorthand = new Map();
  const shortKey = (n) => String(n || '').trim().toLowerCase();
  function shortOf(name) { const e = merchantShorthand.get(shortKey(name)); return e ? e.short : ''; }
  function setShorthandList(list) {
    merchantShorthand = new Map();
    (Array.isArray(list) ? list : []).forEach((e) => {
      if (e && typeof e.name === 'string' && typeof e.short === 'string' && e.short) merchantShorthand.set(shortKey(e.name), { name: e.name, short: e.short });
    });
  }
  // Stamps data-short on every shipment name (the CSS does the swapping).
  function applyShortNames() {
    board.querySelectorAll('.ship-name').forEach((el) => {
      const sh = shortOf(el.textContent);
      if (sh) { if (el.dataset.short !== sh) el.dataset.short = sh; }
      else if (el.dataset.short !== undefined) delete el.dataset.short;
    });
  }
  // ── Settings > Notes: free text for the whole board, saved to Turso (board_settings.notes) ──
  let boardNotesSaved = '', boardNotesTimer = null;
  function sizeBoardNotes(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, Math.round(window.innerHeight * 0.4)) + 'px'; }
  function showBoardNotes(text) {
    boardNotesSaved = text;
    const ta = document.getElementById('board-notes');
    if (!ta) return;
    if (document.activeElement !== ta) { ta.value = text; sizeBoardNotes(ta); } // (never overwrite what is being typed)
  }
  async function saveBoardNotes() {
    clearTimeout(boardNotesTimer); boardNotesTimer = null;
    const ta = document.getElementById('board-notes');
    if (!ta || ta.value === boardNotesSaved) return;
    const text = ta.value, prev = boardNotesSaved;
    boardNotesSaved = text; // (marked at once, so the blur that follows a Ctrl-Enter does not send the same text again)
    try {
      const r = await fetch('/api/board-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'notes-set', text }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
    } catch (e) { boardNotesSaved = prev; console.error('Board notes save failed:', e.message); }
  }
  (function initBoardNotes() {
    const ta = document.getElementById('board-notes');
    if (!ta) return;
    ta.addEventListener('input', () => { sizeBoardNotes(ta); clearTimeout(boardNotesTimer); boardNotesTimer = setTimeout(saveBoardNotes, 700); });
    ta.addEventListener('blur', saveBoardNotes);
    const closeSettings = () => document.getElementById('settings-panel')?.classList.remove('open');
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { saveBoardNotes(); ta.blur(); closeSettings(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveBoardNotes(); ta.blur(); closeSettings(); } // commit the notes and close, in one go
      e.stopPropagation(); // (keys typed here are text, not board shortcuts)
    });
    document.getElementById('settings-btn')?.addEventListener('click', () => setTimeout(() => sizeBoardNotes(ta), 0)); // (it can only be measured once the panel is showing)
  })();
  // The reads index.html started in <head>: handed over once (a later reload asks the server again)
  function takePrefetch(key) {
    const pf = window.__boardPrefetch; const p = pf && pf[key];
    if (pf) pf[key] = null;
    return p || null;
  }
  async function loadPinnedMerchants() {
    try {
      const res = await (takePrefetch('settings') || fetch('/api/board-settings'));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      pinnedMerchants = Array.isArray(data.pinnedMerchants) ? data.pinnedMerchants.filter((s) => typeof s === 'string') : [];
      // Same endpoint also carries the Needs-attention panel's "ignored this
      // month" keys (see renderWarnings).
      dismissedWarnings = new Set(Array.isArray(data.dismissedWarnings) ? data.dismissedWarnings.filter((s) => typeof s === 'string') : []);
      setShorthandList(data.merchantShorthand);
      showBoardNotes(typeof data.notes === 'string' ? data.notes : '');
      // (read by the YNAB sync in the other script block)
      window.__YNAB_CATS = { bf: String((data.ynabCategories && data.ynabCategories.bf) || ''), pd: String((data.ynabCategories && data.ynabCategories.pd) || '') };
    } catch (e) {
      console.error('Board: /api/board-settings load failed —', e.message);
      pinnedMerchants = [];
    }
    renderPinnedMerchants();
    applyShortNames();
    initPinnedMerchantsSortable();
  }
  // Reorder-only save (see initPinnedMerchantsSortable's onEnd) -- pin/unpin
  // go through onRequestPost's atomic SQL UPDATE instead (see
  // pinMerchant/unpinMerchant below) specifically so two of those landing
  // close together from different devices can never clobber each other.
  // Reordering is inherently a "replace the whole order" operation and
  // can't be expressed that way, so this narrows the race instead of
  // closing it outright: fetch the CURRENT server list right before
  // writing (not whatever this tab loaded at boot, which could be stale by
  // now) and reconcile the drag's new order against it -- known entries
  // keep the order just dragged into them, anything pinned/unpinned
  // elsewhere since this tab last knew is preserved/dropped correctly
  // rather than being silently resurrected or wiped by an overwrite built
  // from a stale copy. A concurrent write landing in the narrow gap between
  // this fetch and this PUT can still lose a race, but that's just a
  // reorder being redone, not a pinned merchant disappearing.
  async function saveReorderedMerchants(draggedOrder) {
    let serverList = draggedOrder;
    try {
      const res = await fetch('/api/board-settings');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.pinnedMerchants)) serverList = data.pinnedMerchants;
      }
    } catch (e) {
      console.error('Board: /api/board-settings re-fetch before reorder failed —', e.message);
    }
    const known = draggedOrder.filter((n) => serverList.some((s) => s.toLowerCase() === n.toLowerCase()));
    const unknown = serverList.filter((s) => !draggedOrder.some((n) => n.toLowerCase() === s.toLowerCase()));
    const merged = [...known, ...unknown];
    pinnedMerchants = merged;
    renderPinnedMerchants();
    try {
      await fetch('/api/board-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinnedMerchants: merged }),
      });
    } catch (e) {
      console.error('Board: /api/board-settings reorder save failed —', e.message);
    }
  }
  // The active pinned-merchant filter, if any -- stacks with globalSearchQuery
  // (shipment name AND text, both must match) but mutually exclusive with
  // globalAutoshipOnly, same as text search is (see initGlobalSearch).
  let globalPinnedMerchant = '';
  let INV_MAP = {};     // lowercased-name -> Inventory row (set by applyInventory)
  let SPENT_BY_MONTH = {}; // month id ("Jun_2027") -> $ amount (set by YNAB sync); a bare month name is also read
  let PROJ_MAP = {};    // lowercased-name -> { daysLeft, runOut } after all board orders

  // ── sign-in (Cloudflare Access) ─────────────────────────────────────────────
  // The site sits behind Cloudflare Access. When the sign-in lapses, a fetch to
  // /api/* is redirected to Access's login page on another origin, which the
  // browser reports as a bare network TypeError -- indistinguishable here from
  // a dead server. Both read paths below treat it as "sign in again": a page
  // load simply reloads (a navigation follows the redirect to the login page),
  // and a failed save shows the banner instead, since a reload would throw
  // away the edits that just failed to save.
  const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  function reloadToSignIn() {
    if (IS_LOCAL) return false; // no Access in front of the dev server
    try {
      const last = Number(sessionStorage.getItem('np_signin_reload') || 0);
      if (Date.now() - last < 60000) return false; // already tried a moment ago -- don't loop
      sessionStorage.setItem('np_signin_reload', String(Date.now()));
    } catch { /* storage blocked: still worth one reload */ }
    location.reload();
    return true;
  }
  function showSaveFailedBanner(text) {
    const banner = document.getElementById('sync-banner');
    if (!banner) return;
    const msg = banner.querySelector('.sync-banner-msg');
    if (msg) msg.textContent = text || 'Couldn\'t save — you may be offline or your sign-in expired. Refresh to sign in again (changes since then weren\'t saved).';
    banner.dataset.kind = 'save-failed';
    banner.style.display = 'flex';
  }
  // the next save that goes through means the earlier failure no longer matters
  function clearSaveFailedBanner() {
    const banner = document.getElementById('sync-banner');
    if (banner && banner.dataset.kind === 'save-failed') { banner.style.display = 'none'; delete banner.dataset.kind; }
  }

  // ── data layer: load the board from /api/orders (Turso) ──
  // Set when the board couldn't be loaded, so init() stops there: rendering an
  // empty board afterwards would wipe the error message load() just put up.
  let loadFailed = false;
  let droppedEmptyOnLoad = false; // see fromApi
  async function load() {
    loadFailed = false;
    try {
      const res = await (takePrefetch('orders') || fetch('/api/orders'));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      fromApi(data);
      serverSnap = indexBoard(data);
    } catch (e) {
      loadFailed = true;
      if (e instanceof TypeError && reloadToSignIn()) return;
      if (e instanceof TypeError) {
        // Network error: server not running. Don't corrupt the visible state
        // with the seed — just show a clear message and leave the board empty.
        STATE = { cardData: {}, shipmentData: {} };
        structure = [];
        const bar = document.getElementById('board');
        if (bar) bar.innerHTML = `<div style="padding:40px 24px;font-family:var(--font-ui);color:var(--ink-3);font-size:13px;">⚠ Could not reach the board API — is the dev server running?<br><code style="font-size:11px;margin-top:8px;display:block;">npm run dev:local</code></div>`;
      } else {
        // HTTP error from the server itself — show what went wrong.
        STATE = { cardData: {}, shipmentData: {} };
        structure = [];
        console.error('Board: /api/orders load failed —', e.message);
        const bar = document.getElementById('board');
        if (bar) bar.innerHTML = `<div style="padding:40px 24px;font-family:var(--font-ui);color:var(--ink-3);font-size:13px;">⚠ Board load error: ${e.message}</div>`;
      }
    }
  }

  // map { months, orders, items } -> board STATE + structure.
  // Inventory-sourced fields (dose/amount/bottleSize/loggedOn) are absent for
  // now; the board renders run-out as "—" until the Inventory sheet is wired.
  function fromApi(data) {
    const months = (data.months || []).slice().sort((a, b) => a.position - b.position);
    let orders = data.orders || [];
    const items = data.items || [];
    const cardData = {}, shipmentData = {};
    // Clear Empty Orders on Reload: an order none of the saved items belong to is not put on the board (and the next
    // save removes it from the database). Not when no items came back at all -- that looks like a failed read, not a
    // board of nothing but empty orders, and must never wipe every order.
    droppedEmptyOnLoad = false;
    if (CLEAR_EMPTY && items.length) {
      const used = new Set(items.map((it) => it.order_id).filter(Boolean));
      const kept = orders.filter((o) => used.has(o.order_id));
      if (kept.length !== orders.length) { droppedEmptyOnLoad = true; orders = kept; }
    }
    items.forEach((it) => {
      cardData[it.order_item_id] = {
        name: it.supplement,
        // A genuinely blank Price (quantity mode's withdraw trigger, see
        // calcQtyCard) must round-trip as '' rather than collapsing to 0 --
        // the server preserves NULL for this reason, so only a real 0 stays 0.
        price: it.price_per_bottle == null ? '' : it.price_per_bottle,
        qty: it.order_qty_bottles || 0,
        includeInMonthTotal: !!it.include_in_total,
        untracked: !!it.untracked,
        notes: it.notes || '',
        recur: it.recur ? Number(it.recur) : null,
        ghostOf: it.recur_source || null,
        autoshipLink: it.autoship_link || '',
        autoshipNextDate: it.autoship_next_date || '',
        autoshipApproved: it.autoship_approved || '',
        autoshipEvery: it.autoship_every ? Number(it.autoship_every) : null,
        priceRecordId: it.price_record_id == null ? null : Number(it.price_record_id),
      };
    });
    orders.forEach((o) => {
      const stage = o.status && o.status !== 'Staged' ? o.status.toLowerCase() : undefined;
      shipmentData[o.order_id] = {
        name: o.merchant || 'Order', notes: o.notes || '',
        autoshipLink: o.autoship_link || '', autoshipNextDate: o.autoship_next_date || '',
        autoshipApproved: o.autoship_approved || '',
        autoshipEvery: o.autoship_every ? Number(o.autoship_every) : null,
        // null = automatic (see isShipPreemptive); true/false = forced by the user
        preemptive: o.preemptive == null ? null : !!Number(o.preemptive),
        // the YNAB transaction that advanced this order to Entered ('n/a' = stepped back by hand, never re-match)
        ynabTxnId: o.ynab_txn_id || '',
        ynabTxn: (() => { try { return o.ynab_txn ? JSON.parse(o.ynab_txn) : null; } catch { return null; } })(),
        ...(stage ? { stage } : {}),
      };
    });

    // Orders/items used to be matched to a month by NAME ALONE ("Jun"), with
    // no year -- harmless while only one calendar year was ever on the board
    // at once, but the board's own forward window (padMonths(10)) and a
    // recurring item's own projection routinely span a year boundary, so two
    // *different* "Jun" months coexist and every order/item literally named
    // "Jun" matched BOTH of them at once (duplicated across both, since this
    // .filter() runs once per month with no memory of what an earlier month
    // already claimed). An item "scheduled for June 2027" was never actually
    // distinguishable in storage from one meant for June 2026 -- moving it
    // between the two on the board didn't help, since toApi() only ever
    // wrote the bare name back out either way.
    //
    // orders.year/order_items.year (added alongside this fix) close that
    // gap going forward -- matched here by the (month, year) pair, same as
    // order_months already was. A row saved before this fix has no year yet
    // (NULL): claimedOrders/claimedItems below give each of those legacy
    // rows to the FIRST same-named month it matches (in position order,
    // i.e. chronologically) rather than duplicating it into every one --
    // the very next save (persist() rewrites the whole board on every
    // change) stamps a real year onto it, so this fallback only ever
    // matters for whatever hasn't been touched since this fix shipped.
    const claimedOrders = new Set();
    const claimedItems = new Set();
    structure = months.map((m) => {
      const blocks = [];
      orders
        .filter((o) => o.month === m.month && (o.year != null
          ? Number(o.year) === Number(m.year)
          : !claimedOrders.has(o.order_id)))
        .forEach((o) => {
          if (o.year == null) claimedOrders.add(o.order_id);
          const cards = items
            .filter((it) => it.order_id === o.order_id)
            .sort((a, b) => a.item_position - b.item_position)
            .map((it) => it.order_item_id);
          blocks.push({ _pos: o.position, type: 'shipment', id: o.order_id, cards });
        });
      items
        .filter((it) => it.month === m.month && (it.order_id == null || it.order_id === '')
          && (it.year != null ? Number(it.year) === Number(m.year) : !claimedItems.has(it.order_item_id)))
        .forEach((it) => {
          if (it.year == null) claimedItems.add(it.order_item_id);
          blocks.push({ _pos: it.block_position, type: 'card', id: it.order_item_id });
        });
      blocks.sort((a, b) => (a._pos || 0) - (b._pos || 0));
      blocks.forEach((b) => delete b._pos);
      // Same composite key padMonths already uses for its own dedup, so a
      // month's identity is consistent everywhere it's referenced by id
      // (month-strip jumps, drag/drop, scroll-anchor restore, etc.).
      return { id: m.month + '_' + (m.year || ''), name: m.month, sub: String(m.year || ''), notes: m.notes || '', blocks };
    });
    STATE = { cardData, shipmentData };
    padMonths(10);
  }

  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // ── pseudo-months ──────────────────────────────────────────────────────────
  // Two extra columns that sit BETWEEN real months: "Black Friday" (after Nov,
  // before Dec) and "Prime Day" (after Jun, before Jul). Each is stored like any
  // month (name + year; the year is its anchor month's -- Black Friday 2026 is
  // Nov 2026's). For recurring timing a pseudo-month counts as a real one --
  // Black Friday as December, Prime Day as June (`timing`) -- see monthOrd and
  // recurTargetIndex. They have no Needs Attention panel and no preemptive
  // previews (they are not months of the calendar), and their Spent comes from
  // YNAB transactions tagged in the memo rather than from a calendar month.
  // `covers`: the real month whose run-outs its orders cover in Needs Attention
  // (Black Friday orders count as December's, Prime Day's as July's).
  const PSEUDO_MONTHS = {
    'Black Friday': { after: 10, timing: 11, covers: 11 },
    'Prime Day':    { after: 5,  timing: 5,  covers: 6 },
  };
  const isPseudoName = (name) => Object.prototype.hasOwnProperty.call(PSEUDO_MONTHS, name);
  // Where a month sits on the board's timeline: year*12+month, a pseudo-month half a step after its anchor.
  function monthSortKey(name, year) {
    const y = parseInt(year, 10) || 0;
    if (isPseudoName(name)) return y * 12 + PSEUDO_MONTHS[name].after + 0.5;
    return y * 12 + MONTH_NAMES.indexOf(name);
  }
  // The real month a (pseudo-)month counts as, year*12+month, or null for an unknown name.
  function monthTimingOrd(name, year) {
    const y = parseInt(year, 10) || 0;
    if (!y) return null;
    if (isPseudoName(name)) return y * 12 + PSEUDO_MONTHS[name].timing;
    const i = MONTH_NAMES.indexOf(name);
    return i >= 0 ? y * 12 + i : null;
  }
  // The pseudo-months that anchor to a real month index (0-11).
  const pseudoNamesAfter = (mIdx) => Object.keys(PSEUDO_MONTHS).filter((n) => PSEUDO_MONTHS[n].after === mIdx);

  function padMonths(count) {
    const now = SB.today();
    // key by "MonthName_Year" so year-boundary months (Jan 2027 ≠ Jan 2026) never collide
    const existing = new Set(structure.map(m => m.name + '_' + (parseInt(m.sub) || 0)));
    const add = (name, year) => {
      const key = name + '_' + year;
      if (existing.has(key)) return;
      structure.push({ id: key, name, sub: String(year), notes: '', blocks: [] });
      existing.add(key);
    };
    for (let i = 0; i < count; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      add(MONTH_NAMES[d.getMonth()], d.getFullYear());
      pseudoNamesAfter(d.getMonth()).forEach((pn) => add(pn, d.getFullYear())); // Black Friday / Prime Day ride along with Nov / Jun
    }
    structure.sort((a, b) => monthSortKey(a.name, a.sub) - monthSortKey(b.name, b.sub));
  }

  // How many months the "Move to" / "Copy to" month pickers offer, from the current month.
  const MONTH_PICK_COUNT = 18;

  // The board's column for a month, created (in calendar order) if it isn't there yet --
  // the board only pads a window of months ahead, the pickers reach further.
  function ensureMonthEl(year, mIdx, pseudoName) {
    const name = pseudoName || MONTH_NAMES[mIdx];
    const id = name + '_' + year;
    const have = board.querySelector('.month[data-id="' + id + '"]');
    if (have) return have;
    const node = el(monthHTML({ id, name, sub: String(year), notes: '', blocks: [] }));
    const key = monthSortKey(name, year);
    const all = [...board.querySelectorAll('.month')];
    const later = all.find((m) => monthSortKey(m.querySelector('.mname')?.textContent.trim(), m.querySelector('.msub')?.textContent.trim()) > key);
    // the structure model stays parallel to the board's columns (recurrence maps one to the other by index)
    structure.splice(later ? all.indexOf(later) : all.length, 0, { id, name, sub: String(year), notes: '', blocks: [] });
    if (later) board.insertBefore(node, later); else board.appendChild(node);
    makeMonthSortable(node.querySelector('.month-list'));
    observeSentinels();
    return node;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // window.open(url, '_blank') opens a genuinely new tab in a normal
  // browser tab, but inside a standalone/installed PWA (no tab strip to put
  // a new tab in) it tends to just navigate the SAME standalone window
  // instead of escaping out to the system browser. A real <a target="_blank"
  // rel="noopener noreferrer"> click, synthesized and fired the same way,
  // is the more broadly-honored way to ask for an actual new-tab/external
  // navigation -- not a hard guarantee (iOS in particular can still choose
  // to keep it inside the standalone shell depending on OS version), but
  // the best available client-side approach without a native wrapper.
  function openInSystemBrowser(url) {
    const linkEl = document.createElement('a');
    linkEl.href = url;
    linkEl.target = '_blank';
    linkEl.rel = 'noopener noreferrer';
    document.body.appendChild(linkEl);
    linkEl.click();
    linkEl.remove();
  }

  // Same math-expression evaluator the Inventory tab's On Hand field uses,
  // so typing "12*3" into Price or Qty works the same way there too.
  function evalExpr(s) {
    const clean = String(s).replace(/[^0-9+\-*/().\s]/g, '').trim();
    if (!clean) return NaN;
    try { return Number(Function('"use strict"; return (' + clean + ')')()); } catch { return NaN; }
  }

  // A Price the app works out for you -- an expression typed into the field ("43*.82"), or the default taken from a price record --
  // is a whole number of dollars while Settings > Show Cents is OFF (43*.82 = 35.26 reads and is kept as 35); with it on it is kept
  // to the cent. A plain number typed by hand ("32.80") is never altered. Quantities keep their decimals.
  function calcPrice(v) {
    const n = Number(v);
    if (!isFinite(n)) return n;
    if (window.SB && window.SB.getShowCents && window.SB.getShowCents()) return Math.round(n * 100) / 100;
    return (n < 0 ? -1 : 1) * Math.round(Math.abs(n));
  }
  const isPlainNumber = (raw) => /^-?\d*\.?\d*$/.test(String(raw).replace(/[$,\s]/g, ''));

  // The Status button's text. An Entered order reads "Receive": one click is the shortcut to Received (see 'open-stage-menu'),
  // and the full Status menu is still there on hover (mouse) / hold (touch).
  function stageButtonLabel(stage) {
    if (stage === 'entered') return 'Receive';
    return stage ? stage[0].toUpperCase() + stage.slice(1) : 'Status';
  }
  function applyShipmentStage(shipEl, stage) {
    const locked = stage != null;
    shipEl.classList.toggle('is-locked', locked);
    shipEl.querySelectorAll('.stage-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.stage === stage);
    });
    const stageMenuBtn = shipEl.querySelector(':scope > .ship-head > .ship-stage-select');
    if (stageMenuBtn) {
      stageMenuBtn.textContent = stageButtonLabel(stage);
      stageMenuBtn.classList.toggle('is-receive', stage === 'entered');
      stageMenuBtn.setAttribute('aria-label', stage === 'entered' ? 'Receive this order' : 'Status');
      if (stage === 'entered') stageMenuBtn.title = 'Click to receive this order (hover, or hold on a phone, for the Status menu)'; else stageMenuBtn.removeAttribute('title');
    }
    // A completed order (Ordered / Entered / Received) keeps its place in its section but
    // stays editable -- Price, Qty, "ev N mo" and the include toggle work exactly as they do
    // on an open order (like an Approved one), so a total can still be corrected afterwards.
    // (A projection's own fields stay off: it is a copy of its root.)
    shipEl.querySelectorAll('.ship-body input[data-field="price"], .ship-body input[data-field="qty"], .ship-body .recur-ctl-n').forEach((inp) => {
      if (!inp.closest('.card--ghost')) inp.disabled = false;
    });
    shipEl.querySelectorAll('.ship-body .incl-toggle').forEach((btn) => {
      btn.disabled = false;
    });
    // A completed order's items drag like any other's (the handles look and act normal);
    // the Sortable on its body is never switched off.
    const shipBody = shipEl.querySelector(':scope > .ship-body');
    const sortableInst = shipBody && window.Sortable?.get(shipBody);
    if (sortableInst) sortableInst.option('disabled', false);
  }

  function isoToday() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  // Price/Qty use inputmode="text" (full keyboard), not "decimal"/"numeric"
  // -- both accept typed expressions like "12*3" or "-15+2" (see evalExpr),
  // and iOS's decimal/numeric keypads have no +, ×, ÷ keys at all (they're
  // built for plain digit entry, closer to a phone-style pad than a
  // calculator). The full keyboard is one tap further from the number row
  // (via its own "123" key) but is the only iOS keyboard that actually
  // exposes the operators these fields need to be usable for what they're
  // for. Same reasoning applies to the Inventory tab's own On Hand/Bottle
  // Size/Dose fields (see startEdit/startMetaEdit) -- all of them run
  // through the same evalExpr.
  // ── builders ──
  function cardHTML(id) {
    const c = STATE.cardData[id];
    if (c.name === '__divider__') {
      return `<div class="card card--divider" data-id="${id}" data-kind="card">
        <div class="div-inner">
          <hr class="div-line">
          <button type="button" class="card-grip block-grip" data-act="open-card-menu" title="Drag to reorder, or open menu" aria-label="Row menu">${ICON.menu}</button>
        </div>
      </div>`;
    }
    const untracked = !!c.untracked;
    // A ghost only reads as a projection while its shipment is unlocked. Once
    // locked it's a real placed order — whether it's always been the active
    // root, or was demoted to hand the role to a later occurrence (see
    // promoteFirstGhost/reconcileOnUnlock) — and renders like any other
    // order, not grey. Without this, a demoted former-root that's already
    // been ordered would still show as a projection forever.
    const isGhost = !!c.ghostOf && !isCardLocked(id);
    const dis = isGhost ? ' disabled' : '';
    return `
    <div class="card${isGhost ? ' card--ghost' : ''}${untracked && !isGhost ? ' card--untracked' : ''}${c.notes && c.notes.trim() ? ' notes-open' : ''}" data-id="${id}" data-kind="card" data-recur="${c.recur || ''}" data-ghost-of="${c.ghostOf || ''}" data-autoship-link="${esc(c.autoshipLink || '').replace(/"/g, '&quot;')}" data-autoship-next="${c.autoshipNextDate || ''}">
      <div class="card-body">
        <div class="card-top">
          <div class="card-name" ${untracked && !isGhost ? 'contenteditable="true" spellcheck="false"' : 'data-act="search-item" title="Search for this item"'} data-field="name">${esc(c.name)}</div>
          <span class="badge loose-tag">Loose</span>
          <span class="badge status">OK</span>
          <span class="autoship-date-badge" data-act="open-autoship-link" style="display:none"></span>
        </div>
        <div class="proj">
          <div class="pk">Supply</div>
          <div class="pv" data-act="open-inv-item" title="Open in Inventory">
            <span class="dose-tag">0x</span>
            <span class="dose-arrow">→</span>
            <span class="cur">
              <span class="dl"><span class="n">0</span><span class="u">d</span></span>
              <span class="sep">,</span>
              <span class="ro">—</span>
            </span>
            <span class="arrow">→</span>
            <span class="autoship-date" data-act="open-autoship-link" style="display:none"></span>
            <span class="arrow autoship-arrow" style="display:none">→</span>
            <span class="nxt">
              <span class="dl"><span class="n">0</span><span class="u">d</span></span>
              <span class="sep">,</span>
              <span class="ro">—</span>
            </span>
          </div>
        </div>
        <span class="card-row-break" aria-hidden="true"></span>
        <div class="order">
          <div class="field">
            <label>Price <span class="lbl-sub">/ bottle</span></label>
            <div class="field-row">
              <button type="button" class="price-sign-toggle${Number(c.price) < 0 ? ' is-active' : ''}" data-act="toggle-price-sign" title="Make this a credit/negative amount" aria-label="Toggle negative amount"${dis}>${ICON.minus}</button>
              <div class="input-wrap${c.priceRecordId != null && !isGhost ? ' is-linked' : ''}"${c.priceRecordId != null && !isGhost ? ' data-act="unlink-price"' : ''}><span class="pfx">$</span><input type="text" inputmode="text" data-field="price" value="${fmtPriceField(c.price)}"${dis}${c.priceRecordId != null && !isGhost ? ' readonly tabindex="-1"' : ''}></div>
            </div>
          </div>
          <div class="field">
            <label>Order <span class="lbl-sub">bottles</span></label>
            <div class="input-wrap"><input type="text" inputmode="text" data-field="qty" value="${c.qty}"${dis}><span class="sfx">btl</span></div>
          </div>
        </div>
        <div class="card-foot">
          <span class="meta">on hand <b class="onhand">0</b> · <b class="dose">0</b>/day · <b class="bsize">0</b>/btl</span>
          <span class="ototal"><small>Order</small><span class="amt">$0.00</span></span>
        </div>
        <div class="card-end">
          <button class="incl-toggle" data-act="toggle-include" title="Count this item in the month's Planned total" aria-label="Count in Planned total"><span class="sw"><i></i></span></button>
          <span class="recur-ctl" title="Repeat every N months">ev<input class="recur-ctl-n" type="number" min="1" max="60" step="1" inputmode="numeric" placeholder="—" value="${c.recur || ''}"${isGhost ? ' disabled' : ''}>mo<button type="button" class="recur-end" data-act="edit-series-end" aria-label="Series end date">*</button></span>
          <button type="button" class="card-grip block-grip" data-act="open-card-menu" title="Drag to reorder, or open menu" aria-label="Card menu">${ICON.menu}</button>
          <button class="notes-toggle" data-act="toggle-notes" title="Notes" aria-label="Toggle notes">${ICON.notes}</button>
          <span class="card-notes" contenteditable="true" spellcheck="false" placeholder="notes...">${esc(c.notes || '')}</span>
        </div>
      </div>
    </div>`;
  }

  function shipmentHTML(block) {
    const s = STATE.shipmentData[block.id] || { name: 'Shipment' };
    const stage = s.stage || null;
    const locked = stage != null;
    const cards = block.cards.map(cardHTML).join('');
    const stageBtns = ['ordered', 'entered', 'received']
      .map((st) => `<button class="stage-btn${stage === st ? ' active' : ''}" data-act="set-stage" data-stage="${st}">${st[0].toUpperCase() + st.slice(1)}</button>`)
      .join('');
    // Mobile-only equivalent of the 3-way toggle above -- a button that
    // opens a small custom dropdown (see openStageMenu) instead of 3
    // buttons side by side. Used to be a native <select>, but that turned
    // out to need two taps on iOS regardless of what was tried to fix it
    // (every iOS browser is WebKit under the hood, and its native picker
    // behavior for an unfocused <select> isn't something JS can reliably
    // override) -- a custom menu sidesteps native picker quirks entirely.
    // Its items still route through the exact same set-stage action as the
    // 3-way toggle buttons (see openStageMenu), not a separate code path,
    // so promote/demote/confirm-receive all still run.
    const stageLabel = stageButtonLabel(stage);
    return `
    <div class="shipment${locked ? ' is-locked is-collapsed' : ''}${s.notes && s.notes.trim() ? ' notes-open' : ''}" data-id="${block.id}" data-kind="shipment" data-autoship-link="${esc(s.autoshipLink || '').replace(/"/g, '&quot;')}" data-autoship-next="${s.autoshipNextDate || ''}">
      <div class="ship-head">
        <div class="ship-id">
          <span class="ship-name" spellcheck="false" data-field="name" title="Right-click to rename">${esc(s.name)}</span>
          <span class="scount" data-act="toggle-ship-collapse" title="Show/hide items">0</span>
        </div>
        <button class="add-btn ship-add" data-act="add-card-ship">${ICON.plus} Item</button>
        <div class="ship-stage">${stageBtns}</div>
        <button class="ship-stage-select${stage === 'entered' ? ' is-receive' : ''}" data-act="open-stage-menu" aria-label="${stage === 'entered' ? 'Receive this order' : 'Status'}" aria-haspopup="true"${stage === 'entered' ? ' title="Click to receive this order (hover, or hold on a phone, for the Status menu)"' : ''}>${stageLabel}</button>
        <span class="ship-ynab" style="display:none" role="img" aria-label="Matched to a YNAB transaction"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.7-1.7"/></svg></span>
        <span class="ship-autoship-date" data-act="open-autoship-link" style="display:none"></span>
        <span class="ship-names" data-act="toggle-ship-collapse" title="Show the items"></span>
        <button class="notes-toggle" data-act="toggle-notes" title="Notes" aria-label="Toggle notes">${ICON.notes}</button>
        <span class="ship-min-date"></span>
        <button type="button" class="ship-preempt" data-act="toggle-preempt" aria-pressed="false"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 3.5 4 8l4.5 4.5M13 3.5 8.5 8l4.5 4.5"/></svg>Preemptive</button>
        <span class="ship-row-break" aria-hidden="true"></span>
        <div class="ship-total"><span class="amt">$0.00</span><span class="ship-max"> / $0.00</span></div>
        <span class="ship-notes" contenteditable="true" spellcheck="false" data-field="notes" placeholder="notes...">${esc(s.notes || '')}</span>
        <button type="button" class="ship-grip block-grip" data-act="open-ship-menu" title="Drag to reorder, or open menu" aria-label="Shipment menu">${ICON.menu}</button>
      </div>
      <div class="ship-body" data-list="shipment">${cards}</div>
    </div>`;
  }

  function blockHTML(block) {
    return block.type === 'shipment' ? shipmentHTML(block) : cardHTML(block.id);
  }

  function monthHTML(m) {
    return `
    <div class="month${isPseudoName(m.name) ? ' month--pseudo' : ''}" data-id="${m.id}">
      <div class="month-sentinel"></div>
      <div class="month-head">
        <div class="month-title">
          <span class="mname">${esc(m.name)}</span>
          <span class="msub">${esc(m.sub || '')}</span>
          <span class="mcount" data-act="open-month-orders" title="Orders this month">0</span>
        </div>
        <button class="add-btn month-add" data-act="add-ship">${ICON.plus} Order</button>
        <span class="month-notes month-notes--desktop" contenteditable="true" spellcheck="false" placeholder="notes...">${esc(m.notes || '')}</span>
        <button class="notes-toggle month-notes-toggle" data-act="toggle-notes" title="Notes" aria-label="Toggle notes">${ICON.notes}</button>
        <div class="month-metrics">
          <div class="metric spent" data-act="jump-spent" title="Jump to completed orders">
            <span class="mk">Spent</span>
            <span class="mv spentv">$0.00</span>
          </div>
          <div class="metric is-total" data-act="jump-planned" title="Jump to top">
            <span class="mk">Planned</span>
            <span class="mv plannedv">$0.00</span>
          </div>
          <div class="metric is-max">
            <span class="mk">Max</span>
            <span class="mv maxv">$0.00</span>
          </div>
        </div>
      </div>
      <div class="month-notes-row${m.notes && m.notes.trim() ? ' notes-open' : ''}">
        <span class="month-notes month-notes--mobile" contenteditable="true" spellcheck="false" placeholder="notes...">${esc(m.notes || '')}</span>
      </div>
      <div class="month-list" data-list="month">${m.blocks.map(blockHTML).join('')}</div>
    </div>`;
  }

  const STAGE_PRI = { ordered: 0, entered: 1, received: 2 };
  let ynabAutoFlip = false; // true only while the YNAB matcher is pressing "Entered" itself

  // Places a shipment into a target month at the position render()'s own
  // layout would give it, instead of always prepending to the very top
  // regardless of lock state. An unlocked (still-staged) shipment goes to
  // the top of the open section as before, but a locked/completed one
  // (Status != null) belongs in the completed section at the bottom,
  // sorted in with any other locked shipments there by stage priority
  // (Ordered -> Entered -> Received) -- same placement rule
  // applyShipmentStage's own locking transition already uses when a
  // shipment locks in place, just applied here for a shipment arriving
  // from a DIFFERENT month via Move to/Copy to (see moveShipToMonth/
  // copyShipToMonth) rather than locking where it already sits.
  function placeShipmentInMonth(shipEl, targetMonthEl) {
    const list = targetMonthEl.querySelector('.month-list');
    if (!shipEl.classList.contains('is-locked')) {
      list.prepend(shipEl);
      return;
    }
    const myPri = STAGE_PRI[(STATE.shipmentData[shipEl.dataset.id] || {}).stage] ?? 0;
    const anchor = [...list.querySelectorAll(':scope > .shipment.is-locked')]
      .filter((el) => el !== shipEl)
      .find((el) => (STAGE_PRI[(STATE.shipmentData[el.dataset.id] || {}).stage] ?? 0) > myPri);
    if (anchor) list.insertBefore(shipEl, anchor);
    else list.appendChild(shipEl);
  }

  function render(skipRecalc) {
    cardElIndex = null; // (every card element is new)
    board.innerHTML = structure.map(monthHTML).join('');
    board.querySelectorAll('.month-list').forEach(makeMonthSortable);
    board.querySelectorAll('.ship-body').forEach(makeShipSortable);
    board.querySelectorAll('.shipment').forEach((shipEl) => {
      const sd = STATE.shipmentData[shipEl.dataset.id];
      if (sd && sd.stage) applyShipmentStage(shipEl, sd.stage);
    });
    // Sort locked shipments into stage order: Ordered → Entered → Received
    board.querySelectorAll('.month-list').forEach((list) => {
      [...list.querySelectorAll(':scope > .shipment.is-locked')]
        .sort((a, b) => {
          const sa = (STATE.shipmentData[a.dataset.id] || {}).stage || '';
          const sb = (STATE.shipmentData[b.dataset.id] || {}).stage || '';
          return (STAGE_PRI[sa] ?? 0) - (STAGE_PRI[sb] ?? 0);
        })
        .forEach((el) => list.appendChild(el));
    });
    if (!skipRecalc) recalcAll(); // (init passes true: it recalculates once, after the recurring copies and the Inventory figures are in)
    observeSentinels();
  }

  // Items are compact enough that a leading "0" before the decimal point is
  // just noise (".5" reads just as clearly as "0.5" at this width) -- unlike
  // Inventory's own fields, which have the room to spare and keep it.
  // Board-tab only, so this never touches Inventory's formatting.
  function fmtCompact(n) { return String(n).replace(/^(-?)0\./, '$1.'); }
  // How a Price reads in its field: dollars and cents when there are cents (32.8 -> 32.80), a whole number when there are none
  // (32.0 -> 32). Blank stays blank (that is a state of its own, see the Price commit).
  function fmtPriceField(v) {
    if (v === '' || v == null) return '';
    const n = Number(v);
    if (!isFinite(n)) return String(v);
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : r.toFixed(2);
  }

  // Calendar-month arithmetic (not +30*n days) -- used to project a ghost's
  // Autoship date forward from its root's, the same N-month cadence "ev N
  // mo" already schedules the ghost itself at (see syncGhosts/updateCard).
  function addMonthsToDate(d, n) {
    const nd = new Date(d.getTime());
    nd.setMonth(nd.getMonth() + n);
    return nd;
  }
  // "Repeats Every" is the interval the MERCHANT has the Autoship on (Amazon: at most 6 months), which can differ from how often
  // the board wants the order (the item's "ev N mo"). The instance `offset` months after the one the date was set on (recurN months
  // apart in the series) is dated for when the merchant's schedule will next ship once the instance before it has been placed:
  // that earlier instance's date + every. Ev 12 mo on the board with 6 months at Amazon: the instance a year on reads 6 months
  // after the date (the date is then moved on to match once the earlier order is in). Blank Repeats Every: the date just follows
  // the instance's month.
  function autoshipProject(base, every, offset, recurN) {
    if (!(offset > 0)) return base;
    const e = Math.round(Number(every)) > 0 ? Math.round(Number(every)) : 0;
    const n = Math.round(Number(recurN)) > 0 ? Math.round(Number(recurN)) : 0;
    return addMonthsToDate(base, e && n ? offset - n + e : offset);
  }
  function toISODate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  // An Autoship date is "approved" only while the approval on record is for
  // THAT exact date: autoshipApproved stores the approved date itself, so
  // when the series advances to its next date (promoteFirstGhost) or the
  // date is edited, the stored value stops matching and it reads as
  // unapproved again -- no separate reset step to remember or get out of sync.
  function isAutoshipApproved(d) {
    return !!d && !!d.autoshipNextDate && d.autoshipApproved === d.autoshipNextDate;
  }

  // ── per-card update ──
  function setDays(span, val) {
    const n = span.querySelector('.n'), u = span.querySelector('.u');
    n.textContent = Math.max(0, Math.round(val));
    if (u) u.textContent = 'd';
  }
  // The "new" side of the Supply projection shows how many days an order
  // ADDS ("+4m, 11/3") rather than the resulting total ("73d, 11/3") --
  // the run-out date already says where that total lands, so the absolute
  // day count next to it was redundant with the current side's own number
  // just a subtraction away; the delta is the part someone actually reads
  // this for (how much did ordering just buy). In months (1 decimal place,
  // trailing ".0" dropped) rather than raw days -- "+120d" reads slower than
  // "+4m" at a glance, and the precision days offered wasn't meaningful at
  // that magnitude anyway.
  //
  // How long a month is: this used to divide by 30, which is how a bottle's
  // size is thought of (120 caps at 1/day = "4 months") but made a year read
  // as 12.2m. A real month averages 365.25 / 12 = 30.44 days. Each is right
  // about something, so a figure reads as a WHOLE number of months when it is
  // a whole number of either one (120d = 4m as ever; 365d = 12m, 730d = 24m);
  // anything in between uses the true average length.
  const AVG_MONTH_DAYS = 365.25 / 12;
  function monthsFromDays(days) {
    const near = (m) => Math.abs(m - Math.round(m)) < 0.05; // what 1-decimal rounding would show as ".0"
    const byThirty = days / 30, byAverage = days / AVG_MONTH_DAYS;
    if (near(byThirty)) return Math.round(byThirty);
    if (near(byAverage)) return Math.round(byAverage);
    return Math.round(byAverage * 10) / 10;
  }
  function setDaysDelta(span, delta) {
    const n = span.querySelector('.n'), u = span.querySelector('.u');
    const months = monthsFromDays(delta);
    const sign = months > 0 ? '+' : '';
    n.textContent = sign + (Number.isInteger(months) ? months : months.toFixed(1));
    if (u) u.textContent = 'm';
  }
  // Quantity-mode's "current"/"new" figures are plain unit counts (e.g. "2"),
  // not a day count, so no "d" suffix and no rounding-up-to-zero clamp --
  // going negative is meaningful here (over-withdrawn) unlike a day count.
  function setUnits(span, val) {
    const n = span.querySelector('.n'), u = span.querySelector('.u');
    n.textContent = SB.fmtUnits(val);
    if (u) u.textContent = '';
  }

  function updateCard(cardEl) {
    const id = cardEl.dataset.id;
    const c = STATE.cardData[id];
    if (!c) return 0;
    if (c.name === '__divider__') return 0;
    const r = calcForCard(c);
    // run-out needs Inventory (dose/amount/loggedOn); absent until the sheet is wired
    const hasInv = !c.untracked && !!c.dose && !!c.loggedOn;
    // Quantity mode: matched to an Inventory item with no Dose/Day set (e.g. an
    // infrequent item like Nutrition Visits, tracked by specific withdraw/deposit
    // entries rather than an assumed daily-use rate) -- see calcQtyCard and the
    // isQtyMode branch of applyEffectiveMap for the parallel current->new chain.
    const isQtyMode = !c.untracked && !c.dose && !!c.loggedOn;
    // Computed up front (not just inside the isQtyMode display branch below)
    // since has-order also needs it: a negative Price is neither a withdraw
    // nor a deposit (see calcQtyCard), so on-hand doesn't actually change --
    // that state should read as "no order" (just the on-hand figure, no
    // arrow/new-total), not a same-to-same "50 -> 50".
    const rq = isQtyMode ? calcQtyCard(c) : null;
    const tier = hasInv ? SB.tier(r.curDaysLeft, thr()) : 'ok';
    const compact = board.classList.contains('layout-compact');
    const df = compact ? SB.fmtDateShort : SB.fmtDate;

    { // the series' end date (the "Ends after ..." note prefix), marked by a * after "ev N mo"
      const endBtn = cardEl.querySelector('.recur-end');
      if (endBtn) {
        const m = c.recur ? SERIES_END_RE.exec(c.notes || '') : null;
        const cnt = m && m[3] ? seriesEndCount(c) : null;
        const label = m && m[1] ? m[1].slice(0, 1).toUpperCase() + m[1].slice(1).toLowerCase() + (m[2] ? ' ' + m[2] : '') : '';
        endBtn.classList.toggle('is-on', !!m);
        const title = m ? (cnt != null ? 'Placed ' + countLabel(cnt) + ' in all' : 'Continues through ' + label) + (c.ghostOf ? '' : ' \u2014 click to change or clear') : '';
        if (endBtn.title !== title) endBtn.title = title;
      }
    }
    cardEl.classList.toggle('tier-reorder', hasInv && tier === 'ok' && r.curDaysLeft > 0 && r.curDaysLeft <= 45);
    cardEl.classList.toggle('tier-soon', tier === 'soon');
    cardEl.classList.toggle('tier-out', tier === 'out');
    cardEl.classList.toggle('has-order', (hasInv && r.hasOrder) || (isQtyMode && rq.delta !== 0));
    cardEl.classList.toggle('counted', !!c.includeInMonthTotal);
    cardEl.classList.toggle('separate-budget', isSepBudget(c));
    // No Inventory match (no projected run-out to show) -- hide the whole
    // Supply/run-out column instead of a "—, —" placeholder, freeing up the
    // space for everything else. Driven off the same live hasInv check that
    // fills the column when there IS data, so it also covers a recurring
    // ghost whose source has no match (ghosts never carry card--untracked).
    // Quantity-mode cards get their own (non-empty) rendering below, so they
    // stay out of this hidden state too.
    cardEl.classList.toggle('no-proj', !hasInv && !isQtyMode);
    // Keeps the price-sign toggle's active/teal state correct regardless of
    // how the price actually changed -- typed "-", clicked the circle, or
    // propagated down from a recurring root -- since all of those end up
    // running through here via recalcAll (or, for ghosts, a full re-render
    // that already computes this same class at creation time).
    cardEl.querySelector('.price-sign-toggle')?.classList.toggle('is-active', Number(c.price) < 0);

    cardEl.querySelector('.status').textContent =
      !hasInv ? '—' : tier === 'out' ? 'OUT' : tier === 'soon' ? 'SOON' : 'OK';

    const proj = cardEl.querySelector('.proj');
    const doseTag = proj.querySelector('.dose-tag');
    const doseArrowEl = proj.querySelector('.dose-arrow');
    const curDl = proj.querySelector('.cur .dl');
    const nxtDl = proj.querySelector('.nxt .dl');
    const curSep = proj.querySelector('.cur .sep');
    const nxtSep = proj.querySelector('.nxt .sep');
    const curRo = proj.querySelector('.cur .ro');
    const nxtRo = proj.querySelector('.nxt .ro');
    const autoshipDateEl = proj.querySelector('.autoship-date');
    const autoshipArrowEl = proj.querySelector('.autoship-arrow');
    const autoshipBadgeEl = cardEl.querySelector('.card-top .autoship-date-badge');
    const dash = (span) => {
      const n = span.querySelector('.n'), u = span.querySelector('.u');
      if (n) { n.textContent = '—'; if (u) u.textContent = ''; } else { span.textContent = '—'; }
    };
    // Autoship next-ship date -- lives on the card itself (STATE.cardData),
    // scoped to this one specific board item and its own recurring ghosts,
    // NOT shared with some other unrelated card that just happens to
    // reference the same Inventory item by name (no actual dependency on
    // Inventory at all -- see saveCardAutoship). Computed the same way
    // whether or not the card has a run-out projection to show, just
    // DISPLAYED differently: slotted between the current/new run-out dates
    // when there's a projection (e.g. "48d, 10/26 → 11/15 → 108d, 12/25"),
    // or as its own small badge next to the name when there isn't (no
    // .proj column to embed it in there -- see .no-proj .proj{display:none}).
    // Either way only meaningful alongside an actual placed order, so gated
    // on r.hasOrder same as .arrow/.nxt (see the has-order CSS).
    // A ghost's own autoshipNextDate is a straight copy of its root's value
    // as of whenever the ghost was created (see syncGhosts) -- displayed
    // instead as that date projected forward by however many "ev N mo"
    // cycles separate it from the root, same cadence the ghost's own month
    // placement already uses. The root's OWN card is the source of truth
    // for a ghost's base date/link, not the ghost's own (possibly stale)
    // copy, so a link/date edited on the root after a ghost's creation is
    // still reflected on that ghost's display.
    // (a completed card shows its own -- see cardOwnsAutoship; the lock is read
    // off the element here, since this runs for every card on every recalc)
    const inShip = cardEl.closest('.shipment');
    const ownsAutoship = !!c.ghostOf && cardOwnsAutoship(cardEl.dataset.id, c, !!(inShip && STATE.shipmentData[inShip.dataset.id]?.stage));
    const rootData = c.ghostOf && !ownsAutoship ? (STATE.cardData[c.ghostOf] || c) : c;
    let autoshipDate = null;
    if (r.hasOrder && rootData.autoshipNextDate) {
      const baseDate = SB.parseDate(rootData.autoshipNextDate);
      if (c.ghostOf && !ownsAutoship) {
        const { monthIdx: ghostMi } = findCardLocation(cardEl.dataset.id);
        const { monthIdx: rootMi } = findCardLocation(c.ghostOf);
        const offset = (ghostMi >= 0 && rootMi >= 0) ? monthShift(rootMi, ghostMi) : 0;
        autoshipDate = autoshipProject(baseDate, rootData.autoshipEvery, offset, rootData.recur || c.recur);
      } else {
        autoshipDate = baseDate;
      }
    }
    if (hasInv) {
      // Dose/day prefixed onto the run-out tag (e.g. "7x → 21d, 2/29") --
      // greyed out the same as the rest of the projection math, mainly so a
      // dose that's obviously wrong (0x, or way off from what's actually
      // being taken) is visible for a sanity check right on the card
      // instead of only in the Inventory table's own Dose/Day column.
      doseTag.style.display = '';
      if (doseArrowEl) doseArrowEl.style.display = '';
      doseTag.textContent = fmtCompact(+r.dose.toFixed(1)) + 'x';
      setDays(curDl, r.curDaysLeft);
      setDaysDelta(nxtDl, r.newDaysLeft - r.curDaysLeft);
      if (curSep) curSep.style.display = '';
      if (nxtSep) nxtSep.style.display = '';
      curRo.style.display = '';
      nxtRo.style.display = '';
      curRo.textContent = df(r.curRunOut);
      nxtRo.textContent = df(r.newRunOut);
      cardEl.querySelector('.onhand').textContent = SB.fmtUnits(r.onHand);
      cardEl.querySelector('.dose').textContent = fmtCompact(+r.dose.toFixed(1));
      cardEl.querySelector('.bsize').textContent = String(r.bottle);
      if (autoshipDateEl) {
        autoshipDateEl.style.display = autoshipDate ? '' : 'none';
        autoshipDateEl.classList.toggle('has-link', !!(autoshipDate && rootData.autoshipLink));
        autoshipDateEl.title = autoshipDate && rootData.autoshipLink ? 'Open Autoship link' : '';
        if (autoshipDate) {
          autoshipDateEl.textContent = df(autoshipDate);
          autoshipDateEl.dataset.link = rootData.autoshipLink || '';
        }
      }
      if (autoshipArrowEl) autoshipArrowEl.style.display = autoshipDate ? '' : 'none';
      if (autoshipBadgeEl) autoshipBadgeEl.style.display = 'none';
    } else if (isQtyMode) {
      // Specifically-annotated usage: no assumed daily rate, so the Supply
      // column shows a plain on-hand count instead of a day-based
      // projection -- "[current] -> [new]" (see calcQtyCard). A blank Price
      // means the entry withdraws (uses up) units; a Price >= 0 means it
      // deposits (restocks) units; a negative Price does neither, so only
      // the on-hand figure shows (no arrow/new-total -- see has-order above).
      doseTag.style.display = 'none';
      if (doseArrowEl) doseArrowEl.style.display = 'none';
      setUnits(curDl, rq.onHand);
      setUnits(nxtDl, rq.newOnHand);
      if (curSep) curSep.style.display = 'none';
      if (nxtSep) nxtSep.style.display = 'none';
      curRo.style.display = 'none';
      nxtRo.style.display = 'none';
      cardEl.querySelector('.onhand').textContent = SB.fmtUnits(rq.onHand);
      cardEl.querySelector('.dose').textContent = '—';
      cardEl.querySelector('.bsize').textContent = String(Number(c.bottleSize) || 0);
      if (autoshipDateEl) {
        autoshipDateEl.style.display = autoshipDate ? '' : 'none';
        autoshipDateEl.classList.toggle('has-link', !!(autoshipDate && rootData.autoshipLink));
        autoshipDateEl.title = autoshipDate && rootData.autoshipLink ? 'Open Autoship link' : '';
        if (autoshipDate) {
          autoshipDateEl.textContent = df(autoshipDate);
          autoshipDateEl.dataset.link = rootData.autoshipLink || '';
        }
      }
      if (autoshipArrowEl) autoshipArrowEl.style.display = autoshipDate ? '' : 'none';
      if (autoshipBadgeEl) autoshipBadgeEl.style.display = 'none';
    } else {
      doseTag.style.display = '';
      if (doseArrowEl) doseArrowEl.style.display = '';
      doseTag.textContent = '—';
      [curDl, nxtDl].forEach(dash);
      if (curSep) curSep.style.display = '';
      if (nxtSep) nxtSep.style.display = '';
      curRo.style.display = '';
      nxtRo.style.display = '';
      curRo.textContent = '—';
      nxtRo.textContent = '—';
      cardEl.querySelector('.onhand').textContent = '—';
      cardEl.querySelector('.dose').textContent = '—';
      cardEl.querySelector('.bsize').textContent = '—';
      if (autoshipDateEl) autoshipDateEl.style.display = 'none';
      if (autoshipArrowEl) autoshipArrowEl.style.display = 'none';
      if (autoshipBadgeEl) {
        autoshipBadgeEl.style.display = autoshipDate ? '' : 'none';
        autoshipBadgeEl.classList.toggle('has-link', !!(autoshipDate && rootData.autoshipLink));
        autoshipBadgeEl.title = autoshipDate && rootData.autoshipLink ? 'Open Autoship link' : '';
        if (autoshipDate) {
          autoshipBadgeEl.textContent = df(autoshipDate);
          autoshipBadgeEl.dataset.link = rootData.autoshipLink || '';
        }
      }
    }
    // Teal once approved. Only a date of the card's own can be approved -- a
    // ghost displays one projected from its root's, which is never approved in
    // advance (a completed card showing its own is different: see
    // cardOwnsAutoship).
    const approved = (!c.ghostOf || ownsAutoship) && isAutoshipApproved(c);
    autoshipDateEl?.classList.toggle('is-approved', approved);
    autoshipBadgeEl?.classList.toggle('is-approved', approved);
    cardEl.querySelector('.ototal .amt').textContent = SB.fmtMoney(r.cost);

    return r.cost;
  }

  // ── totals ──
  // searchAware (used while a month search is active) drops the YNAB base
  // entirely -- that figure has no per-item breakdown to check against a
  // search term -- but keeps the "Ordered" shipment total, only counting
  // cards that actually match (aren't .search-hide), since that portion
  // *is* attributable to specific items and a matching completed order
  // should still show up as Spent instead of always reading zero.
  function monthSpent(monthEl, searchAware) {
    const name = monthEl.querySelector('.mname')?.textContent.trim();
    const sKey = monthEl.dataset.id in SPENT_BY_MONTH ? monthEl.dataset.id : name;
    let base = searchAware ? 0 : (SPENT_BY_MONTH[sKey] || 0);
    // Add ordered shipment totals (Entered/Received are excluded — user has entered in YNAB)
    monthEl.querySelectorAll('.month-list > .shipment').forEach((shipEl) => {
      const sd = STATE.shipmentData[shipEl.dataset.id] || {};
      if (sd.stage === 'ordered') {
        shipEl.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => {
          if (searchAware && cardEl.classList.contains('search-hide')) return;
          const c = STATE.cardData[cardEl.dataset.id];
          // Only items with the Include toggle on actually count toward
          // this order's own total (see recalcAll's identical gate on
          // inc for a locked shipment's own $ badge) -- this was summing
          // every card in the shipment regardless, so an Ordered shipment
          // with some items toggled off still added their full price*qty
          // to Spent, inflating it past what the shipment's own badge
          // (and the Confirm Receive preview) ever showed.
          if (countsTowardPlanned(c)) base += (Number(c.price) || 0) * (Number(c.qty) || 0);
        });
      }
    });
    return base;
  }

  // ── carry-forward: each subsequent listing of the same supplement starts
  //    from the projected on-hand after the previous order, across months. ──
  function calcForCard(c) {
    if (c._effectiveDays !== undefined && !c.untracked && c.dose && c.loggedOn) {
      return SB.calc(Object.assign({}, c, {
        amount: c._effectiveDays * Number(c.dose),
        loggedOn: isoToday(),
      }));
    }
    // Locked shipment cards: show run-out as of before the order was placed
    if (c._preOrderAmount !== undefined && c.dose && c.loggedOn) {
      return SB.calc(Object.assign({}, c, { amount: c._preOrderAmount }));
    }
    return SB.calc(c);
  }

  // Quantity-mode counterpart to calcForCard, for Inventory-matched cards with
  // no Dose/Day set (see updateCard's isQtyMode branch). Tracks a plain
  // on-hand unit count rather than a daily-use projection -- an occurrence
  // either withdraws `qty` units (blank Price) or deposits `qty * bottleSize`
  // units (any populated Price, including "0") -- chained across a recurring
  // series via c._effectiveQty the same way calcForCard chains _effectiveDays.
  function calcQtyCard(c) {
    const onHand = c._effectiveQty !== undefined ? c._effectiveQty : (Number(c.amount) || 0);
    const qty = Number(c.qty) || 0;
    const bottle = Number(c.bottleSize) || 0;
    const isBlank = c.price === '' || c.price === null || c.price === undefined;
    const isDeposit = !isBlank && Number(c.price) >= 0;
    // A negative price is neither trigger (not blank, not >= 0) -- doesn't
    // withdraw or deposit, on-hand carries through unchanged.
    const delta = isBlank ? -qty : (isDeposit ? qty * bottle : 0);
    const newOnHand = onHand + delta;
    return { onHand, newOnHand, isDeposit, delta };
  }

  function applyEffectiveMap() {
    const seen = new Map(); // supplement name (lowercase) → { daysLeft, runOut } after last order
    const seenQty = new Map(); // supplement name (lowercase) → on-hand units after last withdraw/deposit (quantity mode)
    // Walk the cards in the order the orders actually happen, which is not the order
    // they are shown in: render() sinks locked shipments to the bottom of their month,
    // but an order already placed precedes anything still staged in that same month.
    // Following the DOM here let a staged card run before the locked one above it, so
    // it restarted from raw on-hand and then had its own total overwritten.
    const walk = [];
    const monthStarts = []; // monthStarts[mi] = index in `walk` where month mi begins
    board.querySelectorAll('.month').forEach((monthEl) => {
      monthStarts.push(walk.length);
      const inMonth = [...monthEl.querySelectorAll('.card[data-id]')];
      walk.push(
        ...inMonth.filter((el) => el.closest('.shipment.is-locked')),
        ...inMonth.filter((el) => !el.closest('.shipment.is-locked')),
      );
    });
    // seen as it stands right BEFORE each month's first order -- the Needs-
    // attention panel's "runs out this month, nothing ordered for it" check
    // (see computeWarnings) needs each item's run-out as of the start of
    // that month, not the final post-everything one PROJ_MAP keeps.
    const seenBefore = [];
    let snapMi = 0;
    walk.forEach((cardEl, i) => {
      while (snapMi < monthStarts.length && monthStarts[snapMi] <= i) seenBefore[snapMi++] = new Map(seen);
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c) return;
      const hasInv = !c.untracked && !!c.dose && !!c.loggedOn;
      const isQtyMode = !c.untracked && !c.dose && !!c.loggedOn;
      if (!hasInv) delete c._effectiveDays;
      if (!isQtyMode) delete c._effectiveQty;
      if (!hasInv && !isQtyMode) return;
      const key = c.name.trim().toLowerCase();
      const inLocked = !!cardEl.closest('.shipment.is-locked');
      if (isQtyMode) {
        // No lock/pre-order distinction here (unlike the dose-based branch
        // below) -- quantity mode just chains the running on-hand count
        // straight through in calendar order.
        if (seenQty.has(key)) c._effectiveQty = seenQty.get(key);
        else delete c._effectiveQty;
        if (c.includeInMonthTotal || inLocked) { // (an order already placed counts whatever its toggle says)
          const rq = calcQtyCard(c);
          seenQty.set(key, rq.newOnHand);
        }
        return;
      }
      if (inLocked) {
        const shipStage = (STATE.shipmentData[cardEl.closest('.shipment')?.dataset.id] || {}).stage;
        if (shipStage === 'received') {
          // Received: the receipt is already in On Hand (computeOnHand folds 'Received' rows into c.amount),
          // so it shows its pre-order figure and hands on the current one.
          delete c._effectiveDays;
          const r = calcForCard(c);
          seen.set(key, c._preOrderAmount !== undefined
            ? { daysLeft: r.newDaysLeft, runOut: r.newRunOut }
            : { daysLeft: r.curDaysLeft, runOut: r.curRunOut });
        } else {
          // Ordered / Entered: the bottle is on its way -- "yes we are getting this" -- whatever the Include
          // toggle says, and the order stacks on whatever came before it exactly like a staged order does:
          // the first one starts from On Hand as it is now, each later one (another completed order of the item,
          // or an earlier month's) starts where the previous one left off.
          // (On Hand does not include it yet, so there is no "before this order" figure to take from the log.)
          delete c._preOrderAmount;
          if (seen.has(key)) c._effectiveDays = seen.get(key).daysLeft;
          else delete c._effectiveDays;
          const r = calcForCard(c);
          seen.set(key, { daysLeft: r.newDaysLeft, runOut: r.newRunOut });
        }
      } else {
        delete c._preOrderAmount; // clear stale value if shipment was unlocked
        if (seen.has(key)) c._effectiveDays = seen.get(key).daysLeft;
        else delete c._effectiveDays;
        if (c.includeInMonthTotal) {
          const r = calcForCard(c);
          seen.set(key, { daysLeft: r.newDaysLeft, runOut: r.newRunOut });
        }
      }
    });
    while (snapMi < monthStarts.length) seenBefore[snapMi++] = new Map(seen);
    SEEN_BEFORE_MONTH = seenBefore;
    // expose final projected state for the item picker
    PROJ_MAP = {};
    seen.forEach((proj, key) => { PROJ_MAP[key] = proj; });
  }

  // Shipment-level Autoship badge -- sits right of the Status dropdown (see
  // shipmentHTML), same interactivity as a card's own inline date (click
  // follows the link, hover/hold edits it -- see openAutoshipCalFor and its
  // hover/hold wiring, both generalized to accept a .shipment element too).
  // Unlike a card's, there's no hasOrder/has-a-placed-order gating to check
  // here -- a shipment doesn't have its own qty, so the badge just shows
  // whenever a date is actually set.
  function updateShipAutoship(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    const dateEl = shipEl.querySelector(':scope > .ship-head > .ship-autoship-date');
    if (!dateEl) return;
    const compact = board.classList.contains('layout-compact');
    const df = compact ? SB.fmtDateShort : SB.fmtDate;
    if (s.autoshipNextDate) {
      dateEl.style.display = '';
      dateEl.textContent = df(SB.parseDate(s.autoshipNextDate));
      dateEl.classList.toggle('has-link', !!s.autoshipLink);
      dateEl.classList.toggle('is-approved', isAutoshipApproved(s));
      dateEl.title = s.autoshipLink ? 'Open Autoship link' : '';
      dateEl.dataset.link = s.autoshipLink || '';
    } else {
      dateEl.style.display = 'none';
    }
  }

  // ── "Launch Preemptively" ──────────────────────────────────────────────────
  // A shipment tracked in one month that's actually placed in the PREVIOUS one.
  // Automatic when its own autoship date falls before its month (a 10/23
  // autoship in a November order); the user can also force it on or off. Only
  // that override is stored (shipmentData.preemptive: true/false, null =
  // automatic), so the automatic state keeps following the date by itself.
  // Counts the order into the previous month for the Needs-attention panel.
  function monthStartOf(monthEl) {
    const mIdx = MONTH_NAMES.indexOf(monthEl.querySelector('.mname')?.textContent.trim());
    const year = parseInt(monthEl.querySelector('.msub')?.textContent.trim(), 10);
    return mIdx < 0 || !year ? null : new Date(year, mIdx, 1);
  }
  // Automatic when the shipment's own autoship date, OR the date shown on any
  // item inside it (what updateCard displays: a ghost's is its root's projected
  // forward by the months between them), falls before the shipment's month.
  function shipAutoPreemptive(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id];
    if (!s) return false;
    const start = monthStartOf(shipEl.closest('.month'));
    if (!start) return false;
    if (s.autoshipNextDate && SB.parseDate(s.autoshipNextDate) < start) return true;
    return [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')].some((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c || c.name === '__divider__' || !(Number(c.qty) > 0)) return false;
      const root = c.ghostOf ? (STATE.cardData[c.ghostOf] || c) : c;
      if (!root.autoshipNextDate) return false;
      const base = SB.parseDate(root.autoshipNextDate);
      if (base >= start) return false; // projecting forward only moves it later
      if (!c.ghostOf) return true;
      const { monthIdx: gMi } = findCardLocation(cardEl.dataset.id);
      const { monthIdx: rMi } = findCardLocation(c.ghostOf);
      const shown = gMi >= 0 && rMi >= 0 && gMi > rMi ? autoshipProject(base, root.autoshipEvery, monthShift(rMi, gMi), root.recur || c.recur) : base;
      return !!shown && shown < start;
    });
  }
  // The automatic answer is a walk over the order's items, and a refresh asks
  // it for every order several times over -- so within one withPreemptMemo run
  // (a recalc, or a filter change; nothing it depends on changes mid-run) each
  // order is worked out once.
  let preemptMemo = null;
  function withPreemptMemo(fn) {
    if (preemptMemo) return fn();
    preemptMemo = new Map();
    try { return fn(); } finally { preemptMemo = null; }
  }
  function isShipPreemptive(shipEl) {
    if (shipEl.closest('.month--pseudo')) {
      // Black Friday / Prime Day orders are placed in their own column, so there is nothing
      // "automatic" to detect and no previous-month preview: the button is just a manual flag
      // that pins the order to the top of the column, in its own Preemptive Orders section.
      const ps = STATE.shipmentData[shipEl.dataset.id];
      return !!ps && ps.preemptive === true;
    }
    const s = STATE.shipmentData[shipEl.dataset.id];
    if (s && typeof s.preemptive === 'boolean') return s.preemptive;
    if (!preemptMemo) return shipAutoPreemptive(shipEl);
    let v = preemptMemo.get(shipEl);
    if (v === undefined) { v = shipAutoPreemptive(shipEl); preemptMemo.set(shipEl, v); }
    return v;
  }
  // ── "Approved" status ──────────────────────────────────────────────────────
  // Sits before Ordered: an order whose every item (the ones actually being
  // ordered, qty > 0) is an approved autoship -- an item's own, or the order's
  // own autoship date for an item that has none -- reads "Approved" and is
  // tucked away like a completed order. It is DERIVED from the approvals, never
  // stored (the order stays "Staged" in Turso), so revoking any approval puts
  // it straight back to blank. Display only: unlike Ordered it does NOT lock
  // the order, touch Inventory, advance a recurring series, or leave Planned/
  // Max (nothing has been placed yet).
  function shipLiveCards(shipEl) {
    return [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')]
      .map((el) => ({ id: el.dataset.id, c: STATE.cardData[el.dataset.id] }))
      .filter(({ c }) => c && c.name !== '__divider__' && Number(c.qty) > 0);
  }
  function shipAllApproved(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    if (s.stage) return false;
    const live = shipLiveCards(shipEl);
    if (!live.length) return false;
    // An item with its own autoship date needs its own approval; one without
    // is covered by the order's own (shipment-level) autoship date being
    // approved. A still-pending order-level date doesn't hold back an order
    // whose items are all approved -- it keeps its own row in Needs Attention.
    const orderOk = isAutoshipApproved(s);
    return live.every(({ c }) => !c.ghostOf && (c.autoshipNextDate ? isAutoshipApproved(c) : orderOk));
  }
  // Could it be approved wholesale? Each item needs an autoship date -- its own
  // or the order's -- to approve.
  function shipCanApprove(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    const live = shipLiveCards(shipEl);
    return live.length > 0 && live.every(({ c }) => !c.ghostOf && !!(c.autoshipNextDate || s.autoshipNextDate));
  }
  function shipApprovalTargets(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    const targets = shipLiveCards(shipEl).filter(({ c }) => c.autoshipNextDate).map(({ id }) => ({ kind: 'card', id }));
    if (s.autoshipNextDate) targets.push({ kind: 'ship', id: shipEl.dataset.id });
    return targets;
  }
  // Approve every item in the order, or -- if it's already Approved -- revoke them
  function toggleShipApproved(shipEl) {
    if (shipAllApproved(shipEl)) setAutoshipApprovedMany(shipApprovalTargets(shipEl), false);
    else if (shipCanApprove(shipEl)) setAutoshipApprovedMany(shipApprovalTargets(shipEl), true);
  }
  function updateShipApproved(shipEl) {
    const on = shipAllApproved(shipEl);
    const stage = (STATE.shipmentData[shipEl.dataset.id] || {}).stage;
    shipEl.classList.toggle('is-approved', on);
    // Collapse on ENTERING Approved and expand on leaving it, but leave it alone
    // otherwise so an order the user expanded stays expanded.
    if (stage) shipEl._approvedSeen = false;
    else if (on !== !!shipEl._approvedSeen) { shipEl.classList.toggle('is-collapsed', on); shipEl._approvedSeen = on; }
    const btn = shipEl.querySelector(':scope > .ship-head > .ship-stage-select');
    if (btn && !stage) btn.textContent = on ? 'Approved' : 'Status';
  }

  // Does this order contain an Autoship item? Its own autoship date/link counts,
  // and so does any item in it (a recurring copy reads its root's, like the
  // date shown on the card does).
  function shipHasAutoship(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    if (s.autoshipLink || s.autoshipNextDate) return true;
    return [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')].some((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c || c.name === '__divider__') return false;
      const root = c.ghostOf ? (STATE.cardData[c.ghostOf] || c) : c;
      return !!(root.autoshipLink || root.autoshipNextDate);
    });
  }
  // The link icon beside the Status: shown while a YNAB transaction is on record for this order.
  function updateShipYnab(shipEl) {
    const badge = shipEl.querySelector(':scope > .ship-head > .ship-ynab');
    if (!badge) return;
    const s = STATE.shipmentData[shipEl.dataset.id] || {};
    const on = !!s.ynabTxnId && s.ynabTxnId !== 'n/a' && !!s.ynabTxn;
    badge.style.display = on ? '' : 'none';
    if (!on) { badge.removeAttribute('title'); return; }
    const t = s.ynabTxn;
    const amt = Number(t.amount);
    const title = ['Moved to Entered by a matching YNAB transaction',
      [t.date, t.payee].filter(Boolean).join(' · '),
      isFinite(amt) ? SB.fmtMoney(amt) : '',
      t.memo ? 'Memo: ' + t.memo : ''].filter(Boolean).join('\n');
    if (badge.title !== title) badge.title = title;
  }
  // The comma-separated item names a collapsed completed order shows under its header.
  function updateShipNames(shipEl) {
    if (!shipEl.classList.contains('is-collapsed')) return; // only a collapsed order shows the list (and this runs for every order on every recalc)
    const box = shipEl.querySelector(':scope > .ship-head > .ship-names');
    if (!box) return;
    const text = [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')]
      .map((el) => String((STATE.cardData[el.dataset.id] || {}).name || '').trim())
      .filter((n) => n && n !== '__divider__').join(', ');
    if (box.textContent !== text) box.textContent = text;
    // Desktop: cap the list where the $ total starts (it ellipsizes there). Only while it is
    // showing (a hidden box measures as 0), and only when something it depends on changed.
    if (!shipEl.classList.contains('is-collapsed') || window.matchMedia('(max-width: 680px)').matches) return; // (hidden while expanded: nothing to measure)
    if (!box.offsetParent) return;
    const head = shipEl.querySelector(':scope > .ship-head');
    const amt = head && head.querySelector('.ship-total .amt');
    if (!amt) return;
    const sig = [text, amt.textContent, head.querySelector('.ship-total .ship-max')?.textContent, head.querySelector('.ship-stage-select')?.textContent, head.querySelector('.ship-ynab')?.style.display].join('|');
    if (box._fitSig === sig) return;
    box._fitSig = sig;
    box.style.maxWidth = Math.max(0, amt.getBoundingClientRect().left - box.getBoundingClientRect().left - 12) + 'px';
  }
  function updateShipPreempt(shipEl) {
    const btn = shipEl.querySelector(':scope > .ship-head > .ship-preempt');
    if (!btn) return;
    const on = isShipPreemptive(shipEl);
    const forced = typeof (STATE.shipmentData[shipEl.dataset.id] || {}).preemptive === 'boolean';
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = shipEl.closest('.month--pseudo')
      ? (on ? 'Pinned to the top of this month — click to unpin' : 'Pin this order to the top of this month')
      : on
        ? `Placed in the previous month${forced ? '' : ' (automatic: an autoship date in it is before this month)'} — click to turn off`
        : 'Click if this order will actually be placed in the previous month';
  }
  function toggleShipPreempt(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id];
    if (!s) return;
    const next = !isShipPreemptive(shipEl);
    // Back to automatic whenever the choice just matches what the date implies
    s.preemptive = next === shipAutoPreemptive(shipEl) ? null : next;
    // Turning it ON puts the order at the TOP of the Preemptive Orders list (the
    // sections keep each group's own order, so it would otherwise land wherever it
    // sat among the month's orders -- usually the bottom) and takes you to it.
    if (next && isShipPreemptive(shipEl)) {
      const list = shipEl.parentElement;
      if (list && list.classList.contains('month-list') && list.firstElementChild !== shipEl) list.insertBefore(shipEl, list.firstElementChild);
    }
    recalcAll();
    persist();
    if (next && isShipPreemptive(shipEl)) {
      requestAnimationFrame(() => {
        scrollElementIntoBoardView(shipEl);
        shipEl.classList.remove('warn-flash');
        void shipEl.offsetWidth; // restart the animation if it's mid-flight
        shipEl.classList.add('warn-flash');
        setTimeout(() => shipEl.classList.remove('warn-flash'), 1500);
      });
    }
  }

  // A "New Order" made from the item menus (Move to / Copy to > New Order). It starts as a sibling of the order the
  // items came from, so it takes that order's Launch Preemptively setting (on if the source's was, else off -- worked out
  // BEFORE the items leave it, in wantPreempt), and then the board scrolls to it. Called once the items are in.
  // Its name (the source order's, as a default) opens ready to rename: all of it selected, so typing replaces it; Enter or
  // clicking anywhere else keeps whatever is there and saves it as any rename does.
  function finishNewOrder(newEl) {
    const s = STATE.shipmentData[newEl.dataset.id];
    if (s && typeof newEl._wantPreempt === 'boolean') {
      const want = newEl._wantPreempt;
      delete newEl._wantPreempt;
      // stored only when it differs from what the order's own dates imply (see toggleShipPreempt); a pinned column has no automatic state
      s.preemptive = newEl.closest('.month--pseudo') ? (want ? true : null) : (want === shipAutoPreemptive(newEl) ? null : want);
      recalcAll(); persist();
    }
    requestAnimationFrame(() => {
      scrollElementIntoBoardView(newEl);
      newEl.classList.remove('warn-flash');
      void newEl.offsetWidth;
      newEl.classList.add('warn-flash');
      setTimeout(() => newEl.classList.remove('warn-flash'), 1500);
      startShipRename(newEl.querySelector(':scope > .ship-head .ship-name'));
    });
  }

  // Bumped by every recalc: the Needs Attention rows are a pure function of the
  // board's data (the filter only chooses which to show), so renderWarnings can
  // reuse its last computation until this moves (see renderWarnings(reuse)).
  let warnRev = 0, warnCache = null;
  // An item whose Inventory record says "Track via Separate Budget": its orders count toward Max but
  // never toward Planned or Spent (shipment, section and month totals alike).
  const isSepBudget = (c) => !!(c && INV_MAP[String(c.name || '').trim().toLowerCase()]?.separateBudget);
  const countsTowardPlanned = (c) => !!(c && c.includeInMonthTotal && !isSepBudget(c));
  let resortDepth = 0;
  function recalcAll() { warnRev++; return withPreemptMemo(recalcAllImpl); }
  function recalcAllImpl() {
    markOrdersWithItems();
    applyShortNames();
    applyEffectiveMap();
    board.querySelectorAll('.month').forEach((monthEl) => {
      const list = monthEl.querySelector('.month-list');
      // While a search is active, Planned/Max should read as "just what's
      // matching" -- folding in Spent (the month's actual YNAB activity,
      // unrelated to which items happen to match the query) would mix an
      // always-present figure into a number that's supposed to represent
      // only the filtered results.
      const searchActive = !!globalSearchQuery.trim() || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || !!globalPinnedMerchant;
      let plannedItems = 0, maxItems = 0, itemCount = 0;
      let plannedAll = 0; // Planned ignoring any filter (the header's "unfiltered totals" button)

      [...list.children].forEach((node) => {
        if (node.classList.contains('shipment')) {
          const shipLocked = !!(STATE.shipmentData[node.dataset.id] || {}).stage;
          if (!shipLocked) syncItemDatesFromShip(node); // (an item moved into an order that has an Autoship date takes that date)
          let sTot = 0, sMax = 0, sCount = 0, sQty = 0, minRunOut = null;
          node.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => {
            const cost = updateCard(cardEl);
            cardEl._cost = cost; // (what autoSortShipItems orders by)
            const c = STATE.cardData[cardEl.dataset.id];
            const inc = c && c.includeInMonthTotal;
            const plan = countsTowardPlanned(c); // (not for a Separate Budget item -- it still counts in Max)
            if (c && c.name !== '__divider__') sQty += Number(c.qty) || 0; // (the badge's 2nd figure: every item, toggled off or not -- like Max; the 1st counts the ones toggled on)
            const hiddenBySearch = cardEl.classList.contains('search-hide');
            if (!hiddenBySearch) sMax += cost;
            if (!shipLocked) {
              if (plan) plannedAll += cost;
              if (!hiddenBySearch) {
                maxItems += cost;
                if (plan) plannedItems += cost;
              }
              if (inc) sCount++;
              if (plan) sTot += cost;
            } else {
              if (inc) sCount++;
              if (plan) sTot += cost;
            }
            // track min new run-out across all ordered cards (needs Inventory data)
            if (!shipLocked && c && c.dose && c.loggedOn) {
              const r = calcForCard(c);
              if (r.hasOrder && isFinite(r.newRunOut)) {
                if (!minRunOut || r.newRunOut < minRunOut) minRunOut = r.newRunOut;
              }
            }
          });
          node.querySelector('.ship-total .amt').textContent = SB.fmtMoney(sTot);
          node.querySelector('.ship-total .ship-max').textContent = ' / ' + SB.fmtMoney(sMax);
          node._planned = sTot; node._max = sMax; // read by the section headers' totals (renderSectionTotals)
          // "items / total quantity" -- e.g. 3 items of 2 each reads "3 / 6": the items toggled ON, over the quantity of ALL of them (the same split the $ total has: Planned / Max)
          { const sc = node.querySelector('.scount'), q = String(Math.round(sQty * 100) / 100); const html = sCount + '<span class="scount-q"> / ' + q + '</span>'; if (sc.dataset.h !== html) { sc.dataset.h = html; sc.innerHTML = html; } }
          updateShipNames(node);
          updateShipYnab(node);
          const md = node.querySelector('.ship-min-date');
          if (md) md.textContent = minRunOut ? SB.fmtDateShort(minRunOut) : '';
          updateShipAutoship(node);
          updateShipPreempt(node);
          node.classList.toggle('is-autoship', shipHasAutoship(node));
          updateShipApproved(node);
          itemCount += sCount;
        } else if (node.classList.contains('card')) {
          const cost = updateCard(node);
          node._cost = cost; node._max = cost; node._planned = countsTowardPlanned(STATE.cardData[node.dataset.id]) ? cost : 0;
          plannedAll += node._planned;
          if (!node.classList.contains('search-hide')) {
            maxItems += cost;
            if (countsTowardPlanned(STATE.cardData[node.dataset.id])) plannedItems += cost;
          }
          itemCount++;
        }
      });

      // While searching, monthSpent drops the unattributable YNAB base but
      // keeps matching "Ordered" shipment totals -- a completed order that
      // matches the search still counts toward Spent.
      const spent = monthSpent(monthEl, searchActive);
      const spentEl = monthEl.querySelector('.spentv');
      if (spentEl) spentEl.textContent = SB.fmtMoney(spent);
      monthEl.querySelector('.plannedv').textContent = SB.fmtMoney(spent + plannedItems);
      monthEl._planned = spent + plannedItems; // (read by updateYearAvg)
      monthEl.querySelector('.maxv').textContent = SB.fmtMoney(spent + maxItems);
      monthEl.querySelector('.mcount').textContent = `${itemCount}`;
      monthEl._plannedAll = (searchActive ? monthSpent(monthEl, false) : spent) + plannedAll;
    });
    // The run-out chain (applyEffectiveMap) follows the order the cards sit in. A sort that moves items (a toggle
    // turned ON now sorts above the OFF ones) changes who comes first, so the figures are worked out again for the
    // new order -- otherwise the item that now follows another still showed the start it had before the sort.
    if (autoSortShipItems() && !resortDepth) { resortDepth++; try { recalcAllImpl(); } finally { resortDepth--; } return; }
    syncSelectionUI();
    renderWarnings();
    renderMonthSections();
    updateMonthVisibility();
    updateYearAvg();
    updateMonthStrip();
  }

  // ── Items inside an order: sorted automatically unless Settings > "Sort Items Manually" is on ──
  // Order of precedence:
  //   1. Include toggle: ON + Separate Budget, then ON (ordinary), then OFF
  //   2. non-recurring items before recurring ones (a recurring root or its projections)
  //   3. positive amounts, largest first ($500, then $30 ...)
  //   4. negative amounts, largest first (-$200, then -$50 ...)
  //   5. alphabetical by item name
  // Dividers still split an order into stretches, and each stretch is sorted on its own. A drag inside an order only
  // sticks while the setting is on. Never mid-edit (moving a node under a focused box would drop the cursor): a sort
  // waits for the box to lose focus.
  // Settings > "Clear Empty Orders on Reload" (default ON): an order with no items in it is never SAVED (toApi leaves it
  // out, so the save removes it from the database if it was there) and is not loaded again. While it is on the page it
  // behaves as usual -- it only persists once an item is in it. Off keeps the old behaviour: every order is saved.
  const CLEAR_EMPTY_KEY = 'np_clear_empty';
  let CLEAR_EMPTY = (() => { try { return localStorage.getItem(CLEAR_EMPTY_KEY) !== '0'; } catch { return true; } })();
  const isEmptyOrder = (shipEl) => ![...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')].some((c) => (STATE.cardData[c.dataset.id] || {}).name !== '__divider__');
  // ...and with that setting on, an order that is REDUCED to nothing (its last item moved elsewhere or deleted) goes too.
  // A freshly added, still-empty order is left alone: only one that has been seen with an item in it is removed.
  // markOrdersWithItems runs with every recalc; sweepEmptiedOrders runs when a change is saved (never mid-drag).
  function markOrdersWithItems() {
    board.querySelectorAll('.shipment').forEach((s) => { if (!s._hadItems && !isEmptyOrder(s)) s._hadItems = true; });
  }
  function sweepEmptiedOrders() {
    if (!CLEAR_EMPTY || document.body.classList.contains('sb-dragging')) return false;
    let n = 0;
    board.querySelectorAll('.shipment').forEach((s) => { if (s._hadItems && isEmptyOrder(s)) { s.remove(); n++; } });
    return n > 0;
  }
  const SORT_MANUAL_KEY = 'np_sort_manual';
  let SORT_MANUAL = (() => { try { return localStorage.getItem(SORT_MANUAL_KEY) === '1'; } catch { return false; } })();
  let sortPending = false;
  // Nothing is re-sorted while a pointer button is held down. Pressing on something (the Include toggle, say) takes focus out
  // of a price box that was being edited: its change is applied at once, but if that moved the item the thing pressed would slide
  // from under the pointer and the click would never land. The sort waits for the press to end -- and for the click that follows
  // it (and so whatever it does) to be handled first -- then runs.
  let pointerHeld = false;
  const letGoOfPointer = () => { if (!pointerHeld) return; pointerHeld = false; if (sortPending) recalcAll(); };
  const pointerReleased = () => setTimeout(letGoOfPointer, 0); // (after the click event that comes right after pointerup)
  document.addEventListener('pointerdown', (e) => { if (e.isPrimary && (e.pointerType !== 'mouse' || e.button === 0)) pointerHeld = true; }, true);
  document.addEventListener('pointerup', pointerReleased, true);
  document.addEventListener('pointercancel', pointerReleased, true);
  document.addEventListener('pointermove', (e) => { if (pointerHeld && e.pointerType === 'mouse' && e.buttons === 0) letGoOfPointer(); }, true); // (released outside the window)
  window.addEventListener('blur', letGoOfPointer);
  function autoSortShipItems() {
    if (SORT_MANUAL || document.body.classList.contains('sb-dragging')) return;
    const ae = document.activeElement;
    if (pointerHeld || (ae && ae.closest && ae.closest('.ship-body') && ae.matches('input, [contenteditable]'))) { sortPending = true; return; }
    sortPending = false;
    let moved = false;
    const keyOf = (cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id] || {};
      const cost = Number(cardEl._cost) || 0;
      return {
        grp: c.includeInMonthTotal ? (isSepBudget(c) ? 0 : 1) : 2,
        rec: (c.recur || c.ghostOf) ? 1 : 0,
        neg: cost < 0 ? 1 : 0,
        mag: cost < 0 ? cost : -cost, // positives: biggest first; negatives: most negative first
        name: String(c.name || '').trim(),
      };
    };
    const cmp = (a, b) => (a.k.grp - b.k.grp) || (a.k.rec - b.k.rec) || (a.k.neg - b.k.neg) || (a.k.mag - b.k.mag)
      || a.k.name.localeCompare(b.k.name, undefined, { sensitivity: 'base', numeric: true });
    board.querySelectorAll('.ship-body').forEach((body) => {
      const cards = [...body.children].filter((n) => n.classList.contains('card'));
      if (cards.length < 2) return;
      const out = [];
      let run = [];
      const flush = () => { run.sort(cmp).forEach((r) => out.push(r.el)); run = []; };
      cards.forEach((el) => {
        if (el.classList.contains('card--divider')) { flush(); out.push(el); return; }
        run.push({ el, k: keyOf(el) });
      });
      flush();
      if (out.every((el, i) => el === cards[i])) return;
      out.forEach((el) => body.appendChild(el));
      moved = true;
    });
    return moved;
  }
  board.addEventListener('focusout', () => {
    if (!sortPending) return;
    setTimeout(() => { const ae = document.activeElement; if (!(ae && ae.closest && ae.closest('.ship-body') && ae.matches('input, [contenteditable]'))) recalcAll(); }, 0);
  });

  // ── Needs-attention panel ─────────────────────────────────────────────────
  // Rendered at the top of each month (today's month onward), computed fresh
  // on every recalcAll from what's already on the board -- the only stored
  // state is the two "settled" signals:
  //   • Autoship rows: a root card's / shipment's Autoship date inside the
  //     month's window (that month + the first WARN_TAIL_DAYS of the next;
  //     the current month also takes anything overdue) that hasn't been
  //     approved -- listed in the soonest such month only, never twice. Wherever the item itself is placed -- a later month's card
  //     can have an earlier date. Approval = Approve button here, or the
  //     hover/popout Autoship panels; stored per date (see isAutoshipApproved)
  //     so it lapses by itself once the series advances. Projected ghosts, the
  //     shipments that only hold them, and anything already Ordered/Entered/
  //     Received are skipped -- no approving in advance, nothing left to do.
  //     The panel is shown in two parts: "Needs Attention" (run-outs + autoships
  //     up to the end of the month) and, further down just above next month's
  //     Preemptive previews, "Autoships · <next month> 1-7" for the ones dated in
  //     the next month's first week.
  //   • Runs-out rows: an Inventory item whose run-out (as of the start of
  //     that month, i.e. after every earlier month's orders) lands in the same
  //     window while no card with a quantity for it exists in the month. Ignore
  //     stores "runout|<item>|YYYY-MM" in /api/board-settings -- settled for
  //     that one month only, so it reappears on its own in a later one. Placing
  //     an order for it simply makes the row vanish. Like autoships, a run-out
  //     date is listed once, in the soonest month that covers it.
  const WARN_TAIL_DAYS = 7;
  let dismissedWarnings = new Set();
  let SEEN_BEFORE_MONTH = [];

  // The next real month after monthEls[mi] (skipping Black Friday / Prime Day);
  // none for a pseudo-month itself.
  function nextRealMonthEl(monthEls, mi) {
    if (monthEls[mi]?.classList.contains('month--pseudo')) return null;
    for (let j = mi + 1; j < monthEls.length; j++) if (!monthEls[j].classList.contains('month--pseudo')) return monthEls[j];
    return null;
  }

  // The Black Friday / Prime Day columns whose orders count as this real month's
  // for run-out coverage (Black Friday 2026 -> Dec 2026, Prime Day 2027 -> Jul 2027).
  function coveringPseudoEls(monthEls, realEl) {
    if (!realEl || realEl.classList.contains('month--pseudo')) return [];
    const idx = MONTH_NAMES.indexOf(realEl.querySelector('.mname')?.textContent.trim());
    const year = parseInt(realEl.querySelector('.msub')?.textContent.trim(), 10);
    return monthEls.filter((el) => {
      if (!el.classList.contains('month--pseudo')) return false;
      const pn = el.querySelector('.mname')?.textContent.trim();
      return isPseudoName(pn) && PSEUDO_MONTHS[pn].covers === idx && parseInt(el.querySelector('.msub')?.textContent.trim(), 10) === year;
    });
  }

  function warnMonthWindows(monthEls) {
    const today = SB.today();
    const curStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
    return monthEls.map((el) => {
      const mIdx = MONTH_NAMES.indexOf(el.querySelector('.mname')?.textContent.trim());
      const year = parseInt(el.querySelector('.msub')?.textContent.trim(), 10);
      if (mIdx < 0 || !year) return null;
      const start = new Date(year, mIdx, 1);
      if (start.getTime() < curStart) {
        // Past months are history -- except the one that just ended: it keeps its Needs Attention panel (and so stays on
        // the board) until everything in it is closed out. It also takes whatever older is still open, and nothing from
        // the current month on (its window stops where the current month starts).
        if (start.getTime() !== new Date(today.getFullYear(), today.getMonth() - 1, 1).getTime()) return null;
        return {
          start, end: new Date(curStart), tailStart: new Date(curStart), nextName: MONTH_NAMES[(mIdx + 1) % 12],
          isCurrent: false, isPast: true, ym: year + '-' + String(mIdx + 1).padStart(2, '0'), name: MONTH_NAMES[mIdx],
        };
      }
      return {
        start,
        end: new Date(year, mIdx + 1, WARN_TAIL_DAYS + 1), // exclusive: day 8 of next month
        tailStart: new Date(year, mIdx + 1, 1), // autoships from here on are the "first week of next month" ones
        nextName: MONTH_NAMES[(mIdx + 1) % 12],
        isCurrent: start.getTime() === curStart,
        ym: year + '-' + String(mIdx + 1).padStart(2, '0'),
        name: MONTH_NAMES[mIdx],
      };
    });
  }

  // The item's run-out BEFORE this order lands -- the same "current" run-out
  // the card itself shows (carried through any earlier orders), so it can be
  // read against the autoship date. null without Inventory data.
  function cardRunOut(c) {
    if (c.untracked || !c.dose || !c.loggedOn) return null;
    try { const r = calcForCard(c); return r && isFinite(r.curRunOut) ? r.curRunOut : null; } catch { return null; }
  }

  function computeWarnings(monthEls, wins) {
    const per = wins.map((w) => (w ? { autoship: [], runout: [], completed: [] } : null));
    const inWindow = (d, w) => d < w.end && (w.isCurrent || w.isPast || d >= w.start);
    // Only the SOONEST month whose window covers the date lists it: 11/3 shows
    // in October (its window runs into November's first week) and not again in
    // November -- November only picks it up once October is no longer on the
    // board (i.e. we're now in November and it's the first window left).
    const addAutoship = (row) => {
      const mi = wins.findIndex((w) => w && inWindow(row.date, w));
      if (mi >= 0) per[mi].autoship.push({ ...row, targets: [{ kind: row.kind, id: row.id }], homeMis: [row.homeMi] });
    };

    monthEls.forEach((monthEl, homeMi) => {
      monthEl.querySelectorAll('.card[data-id]').forEach((cardEl) => {
        const c = STATE.cardData[cardEl.dataset.id];
        if (!c || c.name === '__divider__' || c.ghostOf || !c.autoshipNextDate) return;
        if (!(Number(c.qty) > 0)) return;
        if (cardEl.closest('.shipment.is-locked')) return;
        const shipEl = cardEl.closest('.shipment');
        addAutoship({
          kind: 'card', id: cardEl.dataset.id, name: c.name, date: SB.parseDate(c.autoshipNextDate),
          where: shipEl ? (STATE.shipmentData[shipEl.dataset.id]?.name || '') : '', homeMi, link: c.autoshipLink || '',
          approved: isAutoshipApproved(c), runOut: cardRunOut(c), preemptive: shipEl ? isShipPreemptive(shipEl) : false,
        });
      });
      monthEl.querySelectorAll(':scope > .month-list > .shipment').forEach((shipEl) => {
        const sd = STATE.shipmentData[shipEl.dataset.id];
        if (!sd || !sd.autoshipNextDate || sd.stage) return;
        const cards = [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')]
          .map((el) => STATE.cardData[el.dataset.id]).filter((c) => c && c.name !== '__divider__');
        if (cards.length && cards.every((c) => c.ghostOf)) return; // only holds projections
        addAutoship({ kind: 'ship', id: shipEl.dataset.id, name: sd.name || 'Order', date: SB.parseDate(sd.autoshipNextDate), where: '', homeMi, link: sd.autoshipLink || '', approved: isAutoshipApproved(sd), preemptive: isShipPreemptive(shipEl) });
      });
    });

    // One row per item + date in a month, however many places it's stored:
    // a shipment's autoship is pushed onto every later month's instance of
    // it (see propagateShipmentAutoship), and a recurring series can leave
    // several records on the same date. Approving the row approves them all
    // (targets), so no twin is left behind to pop back up.
    per.forEach((p) => {
      if (!p) return;
      const byKey = new Map();
      p.autoship.forEach((r) => {
        const key = r.name.trim().toLowerCase() + '|' + toISODate(r.date);
        const first = byKey.get(key);
        if (!first) { byKey.set(key, r); return; }
        first.targets.push(...r.targets);
        first.homeMis.push(...r.homeMis);
        if (!first.link) first.link = r.link;
        if (!first.runOut) first.runOut = r.runOut;
        first.preemptive = first.preemptive || r.preemptive;
        first.approved = first.approved && r.approved; // done only once every copy is
      });
      // Approved ones aren't to-do any more -- they're "completed" (still the
      // soonest-month owner of their date, so they don't resurface elsewhere)
      const rows = [...byKey.values()];
      p.autoship = rows.filter((r) => !r.approved);
      p.completed = rows.filter((r) => r.approved).map((r) => ({ kind: 'approved', name: r.name, date: r.date, row: r }));
    });

    // First current-or-later month holding a card for each item -- the "next
    // order" a run-out row can jump to (same idea as the Inventory tab's Next
    // Order column).
    const firstCardByKey = new Map();
    monthEls.forEach((monthEl, mi) => {
      if (!wins[mi] || wins[mi].isPast) return; // (a "next order" is never in a month that has ended)
      monthEl.querySelectorAll('.card[data-id]').forEach((cardEl) => {
        const c = STATE.cardData[cardEl.dataset.id];
        if (!c || c.name === '__divider__') return;
        const k = String(c.name).trim().toLowerCase();
        if (!firstCardByKey.has(k)) firstCardByKey.set(k, { mi, id: cardEl.dataset.id });
      });
    });

    const invs = Object.values(INV_MAP).filter((inv) => inv && inv.name && Number(inv.dose) > 0 && inv.loggedOn);
    // Same one-month rule as the autoship rows: an item running out on a given
    // date is raised in the SOONEST month whose window covers it (a 11/3
    // run-out is October's, not November's too). Months are walked soonest
    // first and the first to qualify owns that item + date -- even if it was
    // ignored there, since that's still "settled" for this run-out.
    const claimedRunOuts = new Set();
    if (invs.length) {
      wins.forEach((w, mi) => {
        if (!w) return;
        const ordered = new Set();
        // an order in this month, or in the Black Friday / Prime Day column that counts as it (for the month that has just
        // ended, an order in the month now running restocks it too, so that run-out is not left open)
        const orderMonths = [monthEls[mi], ...coveringPseudoEls(monthEls, monthEls[mi])];
        if (w.isPast) { const ci = wins.findIndex((x) => x && x.isCurrent); const cur = ci >= 0 ? monthEls[ci] : null; if (cur) orderMonths.push(cur, ...coveringPseudoEls(monthEls, cur)); }
        orderMonths.forEach((mEl) => mEl.querySelectorAll('.card[data-id]').forEach((cardEl) => {
          const c = STATE.cardData[cardEl.dataset.id];
          if (c && c.name !== '__divider__' && Number(c.qty) > 0) ordered.add(String(c.name).trim().toLowerCase());
        }));
        // A next-month order flagged Launch Preemptively is still next month's
        // order: it covers a run-out that lands in ITS month (12/3 -- the first
        // week of next month still sits in this window), but nothing earlier
        // (11/22): an item running out before the preemptive order's month still
        // shows up until it's really ordered.
        const preOrdered = new Set();
        // (next month's Black Friday / Prime Day orders are placed ahead of it the same way)
        coveringPseudoEls(monthEls, nextRealMonthEl(monthEls, mi)).forEach((pEl) => pEl.querySelectorAll('.card[data-id]').forEach((cardEl) => {
          const c = STATE.cardData[cardEl.dataset.id];
          if (c && c.name !== '__divider__' && Number(c.qty) > 0) preOrdered.add(String(c.name).trim().toLowerCase());
        }));
        nextRealMonthEl(monthEls, mi)?.querySelectorAll(':scope > .month-list > .shipment').forEach((shipEl) => {
          if (!isShipPreemptive(shipEl)) return;
          shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]').forEach((cardEl) => {
            const c = STATE.cardData[cardEl.dataset.id];
            if (c && c.name !== '__divider__' && Number(c.qty) > 0) preOrdered.add(String(c.name).trim().toLowerCase());
          });
        });
        const before = SEEN_BEFORE_MONTH[mi];
        invs.forEach((inv) => {
          const key = inv.name.trim().toLowerCase();
          if (ordered.has(key)) return;
          const prior = before && before.get(key);
          const runOut = prior ? prior.runOut : SB.calc(inv).curRunOut;
          if (!(runOut instanceof Date) || isNaN(runOut) || !inWindow(runOut, w)) return;
          if (preOrdered.has(key) && runOut >= w.tailStart) return; // runs out in the preemptive order's own month
          const claim = key + '|' + toISODate(runOut);
          if (claimedRunOuts.has(claim)) return;
          claimedRunOuts.add(claim);
          const wkey = 'runout|' + key + '|' + w.ym;
          if (dismissedWarnings.has(wkey)) { per[mi].completed.push({ kind: 'ignored', key: wkey, name: inv.name, date: runOut }); return; }
          per[mi].runout.push({ key: wkey, name: inv.name, date: runOut, next: firstCardByKey.get(key) || null });
        });
      });
    }
    return per;
  }

  const escAttr = (v) => esc(v).replace(/"/g, '&quot;');

  // "kind:id,kind:id" -- a row can stand for several stored records
  const targetsAttr = (ts) => ts.map((t) => t.kind + ':' + t.id).join(',');
  const parseTargets = (str) => String(str || '').split(',').filter(Boolean).map((p) => ({ kind: p.slice(0, p.indexOf(':')), id: p.slice(p.indexOf(':') + 1) }));

  function warnPanelHTML(w, p, mi, monthNames) {
    const today = SB.today();
    // Same m/d vs "Mmm d" choice the board's own dates make (see updateCard)
    const df = board.classList.contains('layout-compact') ? SB.fmtDateShort : SB.fmtDate;
    const pending = p.autoship.length + p.runout.length;
    const rows = [], tailRows = [];
    const monthLink = (label, target) => `<span class="warn-month" data-act="warn-goto" data-wtargets="${escAttr(targetsAttr([target]))}" title="Jump to the order">${esc(label)}</span>`;
    // An item's NAME filters the board to it (like clicking the name on a card); the run-out
    // text opens it in Inventory; anything else is plain text
    const nameHTML = (name, isItem) => (isItem && INV_MAP[name.trim().toLowerCase()]
      ? `<span class="warn-name" data-act="warn-search" data-wname="${escAttr(name)}" title="Search the board for this item">${esc(name)}</span>`
      : `<span class="warn-name">${esc(name)}</span>`);
    p.autoship.forEach((r) => {
      const overdue = r.date < today;
      const seen = new Set();
      const links = [];
      r.homeMis.forEach((hm, i) => { if (seen.has(hm)) return; seen.add(hm); links.push(monthLink(monthNames[hm], r.targets[i])); });
      const dateHTML = `<span class="warn-date${r.link ? ' has-link' : ''}" data-act="open-autoship-link" data-link="${escAttr(r.link)}" data-wtargets="${escAttr(targetsAttr(r.targets))}"${r.link ? ' title="Open Autoship link"' : ''}>${df(r.date)}</span>`;
      const extra = [overdue ? '<span class="warn-overdue">overdue</span>' : '', r.where ? esc(r.where) : '', links.join(', ')].filter(Boolean).join(' · ');
      // The item's run-out beside the autoship date, to compare the two -- red when
      // it runs out BEFORE the autoship would arrive
      const gap = !!r.runOut && r.runOut < r.date;
      const roHTML = r.runOut
        ? ` · <span class="warn-ro${gap ? ' is-gap' : ''}" title="${gap ? 'Runs out before this autoship ships' : 'Current run-out, before this order'}">${r.runOut < today ? 'ran out' : 'runs out'} ${df(r.runOut)}</span>`
        : '';
      (r.date >= w.tailStart ? tailRows : rows).push({ date: r.date, html: `<div class="warn-row" data-wdate="${toISODate(r.date)}">
        <span class="warn-main">
          ${nameHTML(r.name, r.kind === 'card')}
          <span class="warn-detail">autoships ${dateHTML}${roHTML}${extra ? ' · ' + extra : ''}</span>
        </span>
        <button type="button" class="warn-btn is-approve" data-act="warn-approve" data-wtargets="${escAttr(targetsAttr(r.targets))}" title="Mark this ship date as approved">Approve</button>
      </div>` });
    });
    p.runout.forEach((r) => {
      const days = Math.ceil((r.date - today) / SB.DAY);
      const past = r.date < today;
      // "runs out 12/3 · 23d" opens the item in Inventory, like its name above
      const roText = (past ? 'ran out ' : 'runs out ') + df(r.date) + (past ? '' : ' · ' + days + 'd');
      const roLink = INV_MAP[r.name.trim().toLowerCase()]
        ? `<span class="warn-ro-link" data-act="warn-inv" data-wname="${escAttr(r.name)}" title="Open in Inventory">${esc(roText)}</span>`
        : esc(roText);
      const extra = [
        'no ' + w.name + ' order',
        r.next ? 'next order ' + monthLink(monthNames[r.next.mi], { kind: 'card', id: r.next.id }) : '',
      ].filter(Boolean).join(' · ');
      rows.push({ date: r.date, html: `<div class="warn-row" data-wdate="${toISODate(r.date)}">
        <span class="warn-main">
          ${nameHTML(r.name, true)}
          <span class="warn-detail">${roLink} · ${extra}</span>
        </span>
        <button type="button" class="warn-btn" data-act="warn-ignore" data-wkey="${escAttr(r.key)}" title="Ignore for ${w.name} (comes back in a later month)">Ignore</button>
      </div>` });
    });
    const chip = p.completed.length
      ? `<button type="button" class="warn-ign" data-act="warn-ign" data-ym="${w.ym}" aria-haspopup="true" title="Approved autoships and ignored run-outs -- hover to review or restore">${p.completed.length} completed</button>`
      : '';
    const html = (list) => list.sort((a, b) => a.date - b.date).map((r) => r.html).join('');
    // the "n completed" chip covers the whole month; it rides on the first part that is showing
    return {
      head: rows.length ? 'Needs Attention' + chip : '', box: html(rows),
      tailHead: tailRows.length ? `Autoships · ${esc(w.nextName)} 1–${WARN_TAIL_DAYS}` + (rows.length ? '' : chip) : '', tailBox: html(tailRows),
    };
  }

  // Does a Needs Attention row survive the board's active search/filter? Same
  // rules the orders follow: a text search needs a PARTIAL match on the item or
  // order name (an item inside a matching merchant's order counts too); the
  // Autoship filter keeps rows with a saved autoship link; Preemptive keeps rows
  // of preemptive orders; a pinned merchant keeps only that merchant's rows.
  // Run-out rows aren't autoship/merchant things, so those modes hide them.
  function warnRowVisible(kind, name, where, link, preemptive) {
    const isRunout = kind === 'runout';
    const merchant = (kind === 'ship' ? name : where) || '';
    if (globalReceiveOnly) return false;
    if (globalAutoshipOnly) return !isRunout && !!link;
    const pm = globalPinnedMerchant.trim().toLowerCase();
    if (pm && (isRunout || !merchant.toLowerCase().includes(pm))) return false; // (a pinned merchant is a search term: any order CONTAINING it)
    const lq = globalSearchQuery.trim().toLowerCase();
    if (lq && !(String(name || '').toLowerCase().includes(lq) || (where || '').toLowerCase().includes(lq))) return false;
    return true;
  }

  function renderWarnings(reuse) {
    const monthEls = [...board.querySelectorAll('.month')];
    let wins, per;
    if (reuse === true && warnCache && warnCache.rev === warnRev && warnCache.n === monthEls.length) {
      wins = warnCache.wins;
      per = warnCache.per.map((p) => p && { ...p }); // the filtering below replaces these arrays, so copy the shells
    } else {
      wins = warnMonthWindows(monthEls);
      per = computeWarnings(monthEls, wins);
      warnCache = { rev: warnRev, n: monthEls.length, wins, per: per.map((p) => p && { ...p }) };
    }
    per.forEach((p) => {
      if (!p) return;
      p.autoship = p.autoship.filter((r) => warnRowVisible(r.kind, r.name, r.where, r.link, r.preemptive));
      p.runout = p.runout.filter((r) => warnRowVisible('runout', r.name));
      p.completed = p.completed.filter((i) => (i.kind === 'approved'
        ? warnRowVisible(i.row.kind, i.row.name, i.row.where, i.row.link, i.row.preemptive)
        : warnRowVisible('runout', i.name)));
    });
    const monthNames = monthEls.map((el) => el.querySelector('.mname')?.textContent.trim() || '');
    warnCompletedByYm = {};
    warnMonthNames = monthNames;
    wins.forEach((w, mi) => { if (w && per[mi]) warnCompletedByYm[w.ym] = { month: w.name, items: per[mi].completed }; });
    monthEls.forEach((monthEl, mi) => {
      const list = monthEl.querySelector(':scope > .month-list');
      if (!list) return;
      // The title and the box are two non-order .month-aux children of the list
      // (placed by layoutMonthLists, so Preemptive orders can sit ABOVE them) --
      // siblings rather than nested, and removed outright when there's nothing
      // left to act on (completed items live in the title's chip), so that
      // :first-child means the first thing actually in the list.
      const p = per[mi];
      const parts = p && (p.autoship.length || p.runout.length) ? warnPanelHTML(wins[mi], p, mi, monthNames) : null;
      const place = (headCls, boxCls, headHTML, boxHTML) => {
        let head = list.querySelector(':scope > .' + headCls);
        let box = list.querySelector(':scope > .' + boxCls);
        if (!boxHTML) { head?.remove(); box?.remove(); return; }
        if (!head) { head = document.createElement('div'); head.className = 'month-sec-head warn-head ' + headCls + ' month-aux'; list.prepend(head); }
        if (!box) { box = document.createElement('div'); box.className = boxCls + ' warn-box month-aux'; list.prepend(box); }
        // recalcAll runs on every keystroke -- only touch the DOM when the
        // content actually changed, so a button isn't replaced out from under a
        // click that's mid-flight.
        if (head._html !== headHTML) { head._html = headHTML; head.innerHTML = headHTML; }
        if (box._html !== boxHTML) { box._html = boxHTML; box.innerHTML = boxHTML; }
      };
      place('month-warn-head', 'month-warn', parts ? parts.head : '', parts ? parts.box : '');
      place('month-warn-tail-head', 'month-warn-tail', parts ? parts.tailHead : '', parts ? parts.tailBox : '');
    });
    layoutMonthLists(); // (a no-op unless something just appeared or vanished)
    refreshIgnPop();
  }

  // ── Ignored run-outs popover ──────────────────────────────────────────────
  // Hover (mouse) or tap the panel's "n completed" chip to see WHICH items are
  // done for that month -- approved autoships and ignored run-outs -- each with
  // a Restore button, plus Restore all in the header.
  let warnCompletedByYm = {};
  let warnMonthNames = [];
  let ignPop = null, ignPopYm = '', ignCloseTimer = null;
  const WIP_HOVER = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  function cancelIgnClose() { if (ignCloseTimer) { clearTimeout(ignCloseTimer); ignCloseTimer = null; } }
  function scheduleIgnClose() { cancelIgnClose(); ignCloseTimer = setTimeout(() => { if (ignPop && ignPop._pinned && ignPop.style.display !== 'none') return; closeIgnPop(); }, 250); }
  function closeIgnPop() {
    cancelIgnClose();
    if (ignPop) { ignPop._pinned = false; ignPop.classList.remove('is-pinned'); }
    if (ignPop) ignPop.style.display = 'none';
    ignPopYm = '';
    board.querySelectorAll('.warn-ign.is-open').forEach((b) => b.classList.remove('is-open'));
  }
  function ensureIgnPop() {
    if (ignPop) return ignPop;
    ignPop = document.createElement('div');
    ignPop.className = 'warn-ign-pop';
    ignPop.addEventListener('click', (e) => {
      const t = e.target.closest('[data-wip]');
      if (!t) return;
      if (t.dataset.wip === 'one') {
        if (t.dataset.kind === 'approved') setAutoshipApprovedMany(parseTargets(t.dataset.targets), false);
        else postWarningAction('undismiss', t.dataset.key);
      } else if (t.dataset.wip === 'all') {
        const items = warnCompletedByYm[ignPopYm]?.items || [];
        items.filter((i) => i.kind === 'ignored').forEach((i) => postWarningAction('undismiss', i.key));
        const targets = items.filter((i) => i.kind === 'approved').flatMap((i) => i.row.targets);
        if (targets.length) setAutoshipApprovedMany(targets, false); // one recalc + save for the lot
      }
    });
    if (WIP_HOVER) {
      ignPop.addEventListener('mouseenter', cancelIgnClose);
      ignPop.addEventListener('mouseleave', scheduleIgnClose);
    }
    document.body.appendChild(ignPop);
    // outside click / Escape closes it (a click on the chip itself toggles, see 'warn-ign')
    // composedPath, not e.target.closest: a Restore click re-renders the popover
    // synchronously, so by the time this runs the clicked button is detached
    document.addEventListener('click', (e) => {
      if (!ignPopYm) return;
      if (e.composedPath().some((n) => n === ignPop || (n.classList && n.classList.contains('warn-ign')))) return;
      closeIgnPop();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeIgnPop(); });
    return ignPop;
  }
  function fillIgnPop() {
    const data = warnCompletedByYm[ignPopYm];
    const df = board.classList.contains('layout-compact') ? SB.fmtDateShort : SB.fmtDate;
    const today = SB.today();
    const items = (data?.items || []).slice().sort((a, b) => a.date - b.date);
    // One line each, worded like the Needs Attention rows: "<item> autoships 10/20 · merchant · month"
    const detail = (i) => {
      if (i.kind === 'ignored') return `${i.date < today ? 'ran out' : 'runs out'} ${df(i.date)}`;
      const r = i.row;
      const months = [...new Set(r.homeMis)].map((m) => warnMonthNames[m]).filter(Boolean).join(', ');
      return ['autoships ' + df(i.date), r.where, months].filter(Boolean).map((p, n) => (n === 0 ? p : esc(p))).join(' · ');
    };
    ignPop.innerHTML = `<div class="wip-head"><span class="wip-title">Completed for ${esc(data?.month || '')}</span>${items.length > 1 ? '<button type="button" class="wip-btn wip-all" data-wip="all">Restore all</button>' : ''}</div>`
      + items.map((i) => `<div class="wip-row"><div class="wip-main"><span class="wip-name" title="${escAttr(i.name)}">${esc(i.name)}</span><span class="wip-detail">${detail(i)}</span></div><button type="button" class="wip-btn" data-wip="one" data-kind="${i.kind}" title="${i.kind === 'approved' ? 'Un-approve (back on the list)' : 'Stop ignoring (back on the list)'}" ${i.kind === 'approved' ? `data-targets="${escAttr(targetsAttr(i.row.targets))}"` : `data-key="${escAttr(i.key)}"`}>Restore</button></div>`).join('');
  }
  function placeIgnPop(anchor) {
    const r = anchor.getBoundingClientRect();
    ignPop.style.visibility = 'hidden';
    ignPop.style.display = 'block';
    const pr = ignPop.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - pr.width), window.innerWidth - pr.width - 8);
    let top = r.bottom + 4;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - 4 - pr.height);
    ignPop.style.left = left + 'px';
    ignPop.style.top = top + 'px';
    ignPop.style.visibility = '';
  }
  function openIgnPop(chip) {
    ensureIgnPop();
    cancelIgnClose();
    board.querySelectorAll('.warn-ign.is-open').forEach((b) => b.classList.remove('is-open'));
    ignPopYm = chip.dataset.ym;
    chip.classList.add('is-open');
    fillIgnPop();
    placeIgnPop(chip);
  }
  // after any re-render: refresh the open popover in place, or close it if its chip/items are gone
  function refreshIgnPop() {
    if (!ignPop || !ignPopYm) return;
    const chip = board.querySelector(`.warn-ign[data-ym="${ignPopYm}"]`);
    if (!chip || !(warnCompletedByYm[ignPopYm]?.items.length)) { closeIgnPop(); return; }
    chip.classList.add('is-open');
    fillIgnPop();
    placeIgnPop(chip);
  }
  if (WIP_HOVER) {
    board.addEventListener('mouseover', (e) => { const chip = e.target.closest('.warn-ign'); if (chip && !(ignPop && ignPop._pinned && ignPop.style.display !== 'none')) openIgnPop(chip); });
    board.addEventListener('mouseout', (e) => {
      const chip = e.target.closest('.warn-ign');
      if (!chip || (e.relatedTarget && e.relatedTarget.closest('.warn-ign-pop'))) return;
      scheduleIgnClose();
    });
  }

  // ── How a month's list is laid out ────────────────────────────────────────
  //   a) Preemptive Orders   -- orders tracked in THIS month but placed early
  //                             (flagged Launch Preemptively); draggable among themselves
  //   b) Needs Attention     -- the warnings panel (a label + a box)
  //   c) In-Month Orders     -- everything else still open (orders + loose cards)
  //   c2) Autoships · <next month> 1-7 -- the part of the panel for next month's first week
  //   d) Preemptive Orders · <next month> -- read-only previews of NEXT month's
  //                             preemptive orders, which get placed during this one
  //                             (not Approved ones -- those only show in their own month)
  //   e) Approved Orders     -- every item an approved autoship (display-only status)
  //   f) Completed Orders    -- Ordered / Entered / Received
  // Everything but the real orders is a .month-aux child (neither .shipment nor
  // .card), so nothing that walks a list's orders ever sees it.
  // renderSectionHeaders adds/removes the labels; layoutMonthLists puts every
  // child in order, keeping each group's own relative order -- so a drag within
  // a group sticks, while an order dropped into the wrong group snaps back.
  function renderSectionHeaders() {
    const vis = (n) => !n.classList.contains('search-hide');
    board.querySelectorAll('.month').forEach((monthEl) => {
      const list = monthEl.querySelector(':scope > .month-list');
      if (!list) return;
      const kids = [...list.children].filter(vis);
      const ships = kids.filter((n) => n.classList.contains('shipment'));
      const done = ships.filter((n) => n.classList.contains('is-locked'));
      const appr = ships.filter((n) => !n.classList.contains('is-locked') && n.classList.contains('is-approved'));
      const pre = ships.filter((n) => !n.classList.contains('is-locked') && !appr.includes(n) && isShipPreemptive(n));
      const std = kids.filter((n) => !done.includes(n) && !pre.includes(n) && !appr.includes(n)
        && (n.classList.contains('shipment') || (n.classList.contains('card') && !n.classList.contains('card--divider'))));
      const ensure = (cls, text, title, show) => {
        let h = list.querySelector(':scope > .' + cls);
        if (!show) { h?.remove(); return; }
        if (!h) {
          h = document.createElement('div');
          h.className = 'month-sec-head ' + cls + ' month-aux';
          h.textContent = text;
          h.title = title;
          list.appendChild(h);
        }
      };
      ensure('month-pre-head', 'Preemptive Orders', monthEl.classList.contains('month--pseudo') ? 'Orders pinned to the top of this month' : 'Tracked in this month, but placed in the previous one', pre.length > 0);
      ensure('month-in-head', 'In-Month Orders', 'Orders placed during this month', std.length > 0);
      ensure('month-appr-head', 'Approved Orders', 'Every item is an approved autoship -- tucked away until it is placed', appr.length > 0);
      ensure('month-done-head', 'Completed Orders', 'Orders marked Ordered / Entered / Received collect here', done.length > 0);
    });
  }
  function layoutMonthLists() {
    if (document.body.classList.contains('sb-dragging')) return; // never reshuffle under a drag
    board.querySelectorAll('.month').forEach((monthEl) => {
      const list = monthEl.querySelector(':scope > .month-list');
      if (!list) return;
      const kids = [...list.children];
      const aux = (cls) => kids.find((n) => n.classList.contains(cls)) || null;
      const isShip = (n) => n.classList.contains('shipment');
      const locked = kids.filter((n) => isShip(n) && n.classList.contains('is-locked'));
      const appr = kids.filter((n) => isShip(n) && !n.classList.contains('is-locked') && n.classList.contains('is-approved'));
      const pre = kids.filter((n) => isShip(n) && !n.classList.contains('is-locked') && !appr.includes(n) && isShipPreemptive(n));
      const std = kids.filter((n) => (isShip(n) || n.classList.contains('card')) && !locked.includes(n) && !pre.includes(n) && !appr.includes(n));
      const want = [aux('month-pre-head'), ...pre, aux('month-warn-head'), aux('month-warn'), aux('month-in-head'), ...std,
        aux('month-warn-tail-head'), aux('month-warn-tail'), aux('month-mirror-head'), aux('month-preempt'), aux('month-appr-head'), ...appr, aux('month-done-head'), ...locked].filter(Boolean);
      kids.forEach((n) => { if (!want.includes(n)) want.push(n); }); // anything unexpected keeps its place at the end
      if (want.every((n, i) => kids[i] === n)) return;
      want.forEach((n) => list.appendChild(n)); // re-appending in order leaves exactly this sequence
    });
  }
  // Planned / Max across just the orders of one section (not the whole month):
  // the same two figures each order's own badge shows, added up. Shown at the right
  // end of the section's label (a .sec-total span). Search-hidden orders are left
  // out, like they are everywhere else the board adds things up.
  function renderSectionTotals() {
    const monthEls = [...board.querySelectorAll('.month')];
    const live = (n) => !n.classList.contains('search-hide');
    const sum = (nodes) => nodes.reduce((a, n) => { a.p += n._planned || 0; a.m += n._max || 0; return a; }, { p: 0, m: 0 });
    const put = (list, cls, nodes) => {
      const h = list.querySelector(':scope > .' + cls);
      if (!h) return;
      const s = sum(nodes.filter(live));
      const text = 'Planned ' + SB.fmtMoney(s.p) + ' / Max ' + SB.fmtMoney(s.m);
      let span = h.querySelector(':scope > .sec-total');
      if (!span) { span = document.createElement('span'); span.className = 'sec-total'; h.appendChild(span); }
      if (span.textContent !== text) span.textContent = text;
    };
    monthEls.forEach((monthEl, mi) => {
      const list = monthEl.querySelector(':scope > .month-list');
      if (!list) return;
      const kids = [...list.children];
      const ships = kids.filter((n) => n.classList.contains('shipment'));
      const done = ships.filter((n) => n.classList.contains('is-locked'));
      const appr = ships.filter((n) => !n.classList.contains('is-locked') && n.classList.contains('is-approved'));
      const pre = ships.filter((n) => !n.classList.contains('is-locked') && !appr.includes(n) && isShipPreemptive(n));
      const std = kids.filter((n) => !done.includes(n) && !pre.includes(n) && !appr.includes(n)
        && (n.classList.contains('shipment') || (n.classList.contains('card') && !n.classList.contains('card--divider'))));
      put(list, 'month-pre-head', pre);
      put(list, 'month-in-head', std);
      put(list, 'month-appr-head', appr);
      put(list, 'month-done-head', done);
      // next month's preemptive orders, previewed here: those same orders' own figures
      const nextShips = [...(nextRealMonthEl(monthEls, mi)?.querySelectorAll(':scope > .month-list > .shipment') || [])]
        .filter((s) => !(STATE.shipmentData[s.dataset.id] || {}).stage && isShipPreemptive(s) && !s.classList.contains('is-approved'));
      put(list, 'month-mirror-head', nextShips);
    });
  }
  // The one call that (re)builds every non-order block in the lists
  function renderMonthSections() {
    renderSectionHeaders();
    renderPreemptMirrors();
    layoutMonthLists();
    renderSectionTotals();
  }

  // A shipment flagged Launch Preemptively is tracked in month N but placed in
  // N-1, so N-1 shows that order at the bottom of its open orders (just above
  // the completed ones) -- the REAL order's structure, not a summary: a
  // copy of the shipment with every item and field, in the same colours as
  // the original (grey if it has Autoship, else teal). It's a fully editable
  // mirror image, but UI-only: nothing is ever stored on it. Every edit made
  // on the copy is replayed onto the matching element of the real order, so
  // the board's own handlers do the actual work (data, totals, saving)
  // exactly as if the real order had been edited, and the copy then re-syncs
  // from the real order -- see wireMirror / syncMirror below.
  //
  // The copy lives in a shadow root (one host per order, inside a
  // .month-preempt block that is neither .shipment nor .card), which keeps it
  // out of the board's own bookkeeping: the board finds orders/items with
  // document-wide querySelectorAll('.shipment' / '.card' / '.card-name' ...),
  // and none of that pierces a shadow root, so totals, saves, drag-and-drop,
  // "Move to Order" matching, next-order lookups etc. only ever see the real
  // order. The board's own stylesheet is copied into the root, wrapped in the
  // same #tab-board > .board > .month > .month-list ancestry its selectors
  // expect, so it renders exactly like the original. Hidden while any filter
  // is active, and only for still-staged, not-yet-Approved orders in months
  // that haven't passed.
  let preSheets = null;
  function preemptSheets() {
    if (preSheets) return preSheets;
    let css = '';
    for (const ss of document.styleSheets) {
      try { for (const r of ss.cssRules) { if (r.type !== CSSRule.IMPORT_RULE) css += r.cssText + '\n'; } } catch { /* cross-origin sheet (fonts) -- already global */ }
    }
    // Unwrap the board's pane/column chrome
    const override = `
      #tab-board { height: auto !important; overflow: visible !important; background: transparent !important; }
      #tab-board .board { display: block !important; padding: 0 !important; min-height: 0 !important; gap: 0 !important; width: auto !important; }
      #tab-board .month { display: block !important; width: auto !important; max-width: none !important; height: auto !important; overflow: visible !important; border: 0 !important; border-radius: 0 !important; background: transparent !important; }
      #tab-board .month-list { display: block !important; padding: 0 !important; min-height: 0 !important; }`;
    preSheets = { css, override };
    if (typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype && 'adoptedStyleSheets' in Document.prototype) {
      try {
        const a = new CSSStyleSheet(), b = new CSSStyleSheet();
        a.replaceSync(css); b.replaceSync(override);
        preSheets.adopted = [a, b]; // shared by every mirror; order matters (override last)
      } catch { /* fall back to <style> elements below */ }
    }
    return preSheets;
  }
  function mirrorOf(shipEl) {
    const clone = shipEl.cloneNode(true);
    // an input's live .value isn't in its attributes -- carry what's actually typed
    const src = shipEl.querySelectorAll('input');
    clone.querySelectorAll('input').forEach((inp, i) => {
      const v = src[i] ? src[i].value : inp.value;
      inp.setAttribute('value', v); inp.value = v;
    });
    clone.querySelectorAll('[data-id]').forEach((e) => e.removeAttribute('data-id'));
    clone.removeAttribute('data-id');
    clone.querySelectorAll('.search-hide').forEach((e) => e.classList.remove('search-hide'));
    clone.classList.remove('search-hide', 'is-collapsed');
    return clone;
  }

  // ── mirror <-> real order mapping ──
  // The mirror is kept structurally identical to the real order (same
  // element tree -- syncMirror morphs it to match), so an element maps to its
  // counterpart by its child-index path from the shipment root.
  // The real order a preview stands for. The element is remembered when the
  // preview is synced (host._real) -- the board never replaces an order's
  // element in place -- so this is a property read, not a search of the whole
  // board, which matters: it sits on hot paths (every event replayed from a
  // preview, every getBoundingClientRect while one is being worked in).
  const realShipOf = (host) => (host._real && host._real.isConnected
    ? host._real
    : (host._real = board.querySelector(`:scope > .month > .month-list > .shipment[data-id="${host.dataset.preSid}"]`)));
  function counterpart(fromRoot, toRoot, el) {
    // Walk up from el until something maps (deep inside a contenteditable
    // being typed into, the two trees can briefly differ).
    for (let node = el; node && fromRoot.contains(node); node = node.parentElement) {
      const path = [];
      let n = node;
      while (n && n !== fromRoot) { path.unshift([...n.parentElement.children].indexOf(n)); n = n.parentElement; }
      let t = toRoot;
      for (const i of path) { t = t && t.children[i]; }
      if (t) return t;
    }
    return null;
  }
  // Patches `a` in place to match `b` (both shipment trees), leaving
  // whatever's focused in the mirror alone so typing there never loses its
  // caret: an active input keeps its value, an active contenteditable keeps
  // its contents (both already equal the real order's -- they're what's being
  // forwarded to it).
  function morph(a, b, active) {
    if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b); return b; }
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return a; }
    for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
    for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
    if (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') {
      if (a !== active && a.value !== b.value) a.value = b.value;
      return a;
    }
    if (a === active && a.isContentEditable) return a;
    const ac = [...a.childNodes], bc = [...b.childNodes];
    bc.forEach((bn, i) => { if (i < ac.length) morph(ac[i], bn, active); else a.appendChild(bn); });
    for (let i = bc.length; i < ac.length; i++) ac[i].remove();
    return a;
  }
  function syncMirror(host, shipEl = realShipOf(host)) {
    if (!shipEl) return;
    host._real = shipEl;
    const fresh = mirrorOf(shipEl);
    const sig = fresh.outerHTML;
    if (host._sig === sig) return;
    host._sig = sig;
    if (!host._mship) { host._mlist.appendChild(fresh); host._mship = fresh; }
    else host._mship = morph(host._mship, fresh, host.shadowRoot.activeElement);
    // (a morph can swap the list element out, and a fresh clone carries no
    // Sortable instance -- hence checked on every sync)
    const body = host._mship.querySelector(':scope > .ship-body');
    if (body && !body._mirrorSortable) body._mirrorSortable = makeMirrorSortable(body);
  }

  // ── which mirror is being worked in ──
  // While someone's working in a mirror, the board's own code still acts on
  // the REAL order's elements -- including code that positions a popup off
  // an element's rect (context menu, item picker, calendar) or moves focus
  // to a field (opening notes, a newly added item). mirrorCtx redirects
  // those (getBoundingClientRect / focus / blur on any element of that real
  // order) to the mirror's counterpart, so the popup opens and the caret
  // lands where the user actually is, not over in the next month. Set by any
  // interaction inside a mirror; cleared by a real interaction anywhere else
  // on the board.
  let mirrorCtx = null;
  const mirrorObserver = new MutationObserver(onBoardMutations);
  function redirectToMirror(el) {
    const host = mirrorCtx;
    if (!host || !host.isConnected || !el || el.nodeType !== 1) return null;
    // Mid-drag, Sortable is measuring the real lists themselves.
    if (document.body.classList.contains('sb-dragging')) return null;
    const ship = realShipOf(host);
    if (!ship || !ship.contains(el)) return null;
    // Changes made a moment ago (a just-added item about to be focused, a
    // notes row just opened) may not be mirrored yet -- catch up first, or
    // the counterpart could be missing or still hidden. Cheap when nothing
    // changed (syncMirror bails on an identical snapshot).
    syncMirror(host, ship);
    const m = counterpart(ship, host._mship, el);
    return m && m !== el ? m : null;
  }
  {
    const rect = Element.prototype.getBoundingClientRect;
    const focus = HTMLElement.prototype.focus, blur = HTMLElement.prototype.blur;
    Element.prototype.getBoundingClientRect = function () { return rect.call((mirrorCtx && redirectToMirror(this)) || this); };
    HTMLElement.prototype.focus = function (opts) { return focus.call((mirrorCtx && redirectToMirror(this)) || this, opts); };
    HTMLElement.prototype.blur = function () { return blur.call((mirrorCtx && redirectToMirror(this)) || this); };
  }
  ['pointerdown', 'mouseover', 'focusin'].forEach((type) => board.addEventListener(type, (e) => {
    // Inside a mirror the event arrives retargeted to its .pre-host; replayed
    // copies (untrusted) land on the real order and mustn't count either.
    if (mirrorCtx && e.isTrusted && !e.target.closest('.pre-host')) mirrorCtx = null;
  }, true));

  // ── real order -> mirror ──
  // A change to a previewed order's DOM (or a value typed into it) re-syncs
  // THAT order's preview on the next frame -- nothing else. Mutations inside
  // the previews themselves aren't seen (shadow DOM), so this can't feed back
  // into itself.
  //
  // This runs on every keystroke anywhere on the board, so it has to cost
  // nothing when there's nothing to do: mirrorHosts (kept by
  // renderPreemptMirrors) says which orders have a preview, so with none the
  // handlers return before touching the DOM, and with some, a keystroke in an
  // order that isn't one of them is a single Map lookup. (It used to re-run
  // renderMonthSections -- a re-layout of every month's sections -- on every
  // keystroke in any order, which on a large board took long enough to make
  // typing in Notes visibly lag.)
  const mirrorHosts = new Map();   // real order id -> its .pre-host
  // order id -> what changed since the last sync: { full } (something
  // structural, re-sync the whole preview) and/or { edits } (real editable
  // elements whose TEXT changed)
  const dirtyMirrors = new Map();
  let mirrorSyncQueued = false;
  function queueMirror(sid, editEl) {
    if (!mirrorHosts.has(sid)) return;
    let d = dirtyMirrors.get(sid);
    if (!d) dirtyMirrors.set(sid, (d = { full: false, edits: new Set() }));
    if (editEl) d.edits.add(editEl); else d.full = true;
    if (mirrorSyncQueued) return;
    mirrorSyncQueued = true;
    requestAnimationFrame(flushMirrors);
  }
  function flushMirrors() {
    mirrorSyncQueued = false;
    const todo = [...dirtyMirrors];
    dirtyMirrors.clear();
    if (document.body.classList.contains('sb-dragging')) return; // the drop's own recalc re-renders
    for (const [sid, d] of todo) {
      const host = mirrorHosts.get(sid);
      if (!host || !host.isConnected) continue;
      if (d.full) { syncMirror(host); continue; }
      // Text-only changes (typing in Notes, an order's name...): copy just
      // those fields across instead of re-cloning and re-serializing the whole
      // order on every keystroke. Anything that doesn't line up falls back to
      // the full sync, and the snapshot is cleared so that sync can't mistake
      // the preview for being up to date.
      const ship = realShipOf(host);
      let ok = !!(ship && host._mship);
      for (const el of d.edits) {
        if (!ok) break;
        const m = ship.contains(el) ? counterpart(ship, host._mship, el) : null;
        if (!m || m.tagName !== el.tagName) { ok = false; break; }
        if (m === host.shadowRoot.activeElement) continue; // being typed in -- it already has it
        if (m.matches('input, textarea')) { if (m.value !== el.value) m.value = el.value; }
        else if (m.textContent !== el.textContent) m.textContent = el.textContent;
      }
      if (ok) host._sig = null; else syncMirror(host);
    }
  }
  const shipIdOf = (n) => { const el = n && (n.nodeType === 1 ? n : n.parentElement); const ship = el && el.closest('.shipment'); return ship ? ship.dataset.id : null; };
  // The editable a mutation happened inside, if it only touched its text.
  const EDITABLE = '[contenteditable]:not([contenteditable="false"])';
  function textEditOf(r) {
    if (r.type === 'attributes') return null;
    const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
    const ed = el && el.closest(EDITABLE);
    if (!ed) return null;
    if (r.type === 'childList' && ![...r.addedNodes, ...r.removedNodes].every((n) => n.nodeType === 3 || n.nodeName === 'BR')) return null;
    return ed;
  }
  function onBoardMutations(recs) {
    if (!mirrorHosts.size) return;
    for (const r of recs) {
      const sid = shipIdOf(r.target);
      if (sid && mirrorHosts.has(sid)) queueMirror(sid, textEditOf(r));
    }
  }
  mirrorObserver.observe(board, { subtree: true, childList: true, attributes: true, characterData: true });
  // An <input>'s typed value is a property, not a DOM change, so the observer
  // can't see it -- typing in Price/Qty comes through here instead. (Typing in
  // a contenteditable DOES change the DOM, so the observer above already has
  // it; queueing it again here as a full sync is what made Notes typing in a
  // previewed order cost a whole-order re-clone per keystroke.)
  board.addEventListener('input', (e) => {
    if (!mirrorHosts.size || !e.isTrusted || !e.target.matches?.('input, textarea')) return;
    const sid = shipIdOf(e.target);
    if (sid && mirrorHosts.has(sid)) queueMirror(sid, e.target);
  });

  // ── mirror -> real order ──
  // Each interaction inside the mirror is replayed on the real order's
  // matching element as an ordinary DOM event, so it runs through exactly
  // the same board handlers (and side effects) as the real thing. The
  // original event is stopped where a replay replaces it, so nothing on
  // the page handles both.
  const isField = (el) => el.matches?.('input, textarea, [contenteditable]');
  function copyValue(from, to) {
    if (from.matches('input, textarea')) { if (to.value !== from.value) to.value = from.value; }
    else if (to.textContent !== from.textContent) to.textContent = from.textContent;
  }
  const mouseInit = (e, extra) => ({
    bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
    button: e.button, buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    ...extra,
  });
  function wireMirror(host) {
    const root = host.shadowRoot;
    const real = (el) => { const ship = realShipOf(host); return ship && host._mship ? counterpart(host._mship, ship, el) : null; };
    const related = (rt) => (rt && root.contains(rt) ? real(rt) : rt) || null;
    const on = (type, fn) => root.addEventListener(type, (e) => { mirrorCtx = host; fn(e); }, true);

    for (const type of ['click', 'contextmenu']) {
      on(type, (e) => {
        e.stopImmediatePropagation();
        const o = real(e.target);
        if (!o) return;
        // A link is followed by the replayed click instead of this one.
        if (e.target.closest('a[href]')) e.preventDefault();
        if (!o.dispatchEvent(new MouseEvent(type, mouseInit(e)))) e.preventDefault();
      });
    }
    // Hover-driven UI (the grip's dwell-to-open menu, the Status dropdown).
    // Native hover events still reach the board, but retargeted to the
    // .pre-host, which no handler acts on.
    for (const type of ['mouseover', 'mouseout']) {
      on(type, (e) => {
        const o = real(e.target);
        if (o) o.dispatchEvent(new MouseEvent(type, mouseInit(e, { relatedTarget: related(e.relatedTarget) })));
      });
    }
    // Never replayed (it would start a real drag of the real order); only
    // the one thing the board does with it -- cancelling a pending grip
    // dwell-open -- is applied directly.
    on('mousedown', (e) => { if (e.target.closest('.card-grip, .ship-grip')) cancelGripHoverOpen(); });
    on('focusin', (e) => {
      const o = isField(e.target) && real(e.target);
      if (o) o.dispatchEvent(new FocusEvent('focus')); // lets the board note the starting value
    });
    on('focusout', (e) => {
      const m = e.target, o = isField(m) && real(m);
      if (!o) return;
      copyValue(m, o);
      o.dispatchEvent(new FocusEvent('blur', { relatedTarget: related(e.relatedTarget) }));
      copyValue(o, m); // blur may have tidied it, e.g. "12*2" -> 24
    });
    for (const type of ['input', 'change']) {
      on(type, (e) => {
        // Real typing only: Sortable dispatches its own 'change' event on
        // the item list mid-drag, which must never be copied anywhere.
        if (!e.isTrusted || !isField(e.target)) return;
        const o = real(e.target);
        if (!o) return;
        copyValue(e.target, o);
        o.dispatchEvent(new Event(type, { bubbles: true }));
      });
    }
    on('keydown', (e) => {
      e.stopImmediatePropagation();
      const m = e.target, o = real(m);
      if (!o) return;
      const ev = new KeyboardEvent('keydown', {
        key: e.key, code: e.code, location: e.location, repeat: e.repeat, isComposing: e.isComposing,
        ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
        bubbles: true, cancelable: true, composed: true,
      });
      if (!o.dispatchEvent(ev)) e.preventDefault();
      if (m.matches('input, textarea')) copyValue(o, m); // e.g. "-" flips the real price's sign
    });
    // Touch: the board's own tap/hold handlers (initTapFix,
    // initGripTapContextMenu, initAutoshipHoldToOpen) only ever see the
    // .pre-host, so their mirror-side equivalents live here.
    //  - Sortable on the mirror's item list (see makeMirrorSortable) eats
    //    the first tap's click on controls inside a draggable item, same as
    //    on the real board -- so a tap is rebuilt by hand as a click on the
    //    mirror element (with the touch's coordinates, which a menu opened
    //    from it positions by), and that click is replayed like any other.
    //  - Holding an Autoship date opens its calendar, for the real record,
    //    over the mirror (mirrorCtx redirects the positioning).
    if (window.matchMedia('(pointer: coarse)').matches) {
      const TAP_SEL = '.notes-toggle, .incl-toggle, .add-btn, .ship-stage-select, .card-name[data-act="search-item"], .proj .pv[data-act="open-inv-item"], .autoship-date, .autoship-date-badge, .ship-autoship-date, .card-grip, .ship-grip';
      const HOLD_SEL = '.autoship-date, .autoship-date-badge, .ship-autoship-date';
      const MOVE_TOLERANCE = 10, HOLD_MS = 450;
      let touch = null;
      root.addEventListener('touchstart', (e) => {
        if (touch) clearTimeout(touch.timer);
        touch = null;
        if (e.touches.length !== 1) return;
        mirrorCtx = host;
        const t = e.touches[0];
        touch = { el: e.target.closest(TAP_SEL), x: t.clientX, y: t.clientY, moved: false, fired: false, timer: 0 };
        const holdEl = e.target.closest(HOLD_SEL);
        if (holdEl) {
          const mine = touch;
          mine.timer = setTimeout(() => {
            if (touch !== mine || mine.moved) return;
            mine.fired = !!openAutoshipCalFor(real(holdEl));
            if (mine.fired) {
              suppressAutoshipLinkClick = true;
              setTimeout(() => { suppressAutoshipLinkClick = false; }, 1000);
            }
          }, HOLD_MS);
        }
      }, { passive: true });
      root.addEventListener('touchmove', (e) => {
        if (!touch) return;
        const t = e.touches[0];
        if (Math.abs(t.clientX - touch.x) > MOVE_TOLERANCE || Math.abs(t.clientY - touch.y) > MOVE_TOLERANCE) {
          touch.moved = true;
          clearTimeout(touch.timer);
        }
      }, { passive: true });
      root.addEventListener('touchend', (e) => {
        const tc = touch;
        touch = null;
        if (!tc) return;
        clearTimeout(tc.timer);
        if (tc.fired) { e.preventDefault(); e.stopImmediatePropagation(); return; } // the hold opened the calendar -- no tap
        if (!tc.el || tc.moved) return;
        e.preventDefault(); // no native click on top of the rebuilt one
        tc.el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: tc.x, clientY: tc.y }));
      }, { passive: false });
    }
    // Plain text only, same rule as the board's own paste handler.
    on('paste', (e) => {
      if (!e.target.closest('[contenteditable]')) return;
      e.preventDefault(); e.stopImmediatePropagation();
      document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
    });
  }
  function createMirrorHost(sid) {
    const host = document.createElement('div');
    host.className = 'pre-host';
    host.dataset.preSid = sid;
    const root = host.attachShadow({ mode: 'open' });
    const sheets = preemptSheets();
    if (sheets.adopted) root.adoptedStyleSheets = sheets.adopted;
    else [sheets.css, sheets.override].forEach((txt) => { const st = document.createElement('style'); st.textContent = txt; root.appendChild(st); });
    const shell = document.createElement('div');
    shell.id = 'tab-board'; shell.className = 'pre-root';
    shell.innerHTML = '<div class="' + escAttr(board.className) + '"><div class="month"><div class="month-list"></div></div></div>';
    root.append(shell);
    host._mlist = shell.querySelector('.month-list');
    host._mship = null;
    wireMirror(host);
    return host;
  }
  // ── dragging into / out of / within a mirror ──
  // The mirror's item list is a regular Sortable in the board's own 'sb'
  // group, so items drag in, out and around it like anywhere else (Sortable
  // hit-tests through shadow roots). Nothing is decided mid-drag: once the
  // item is dropped, resolveMirrorDrop reads where it ended up, makes that
  // same move on the REAL elements -- the real item into the real list the
  // drop corresponds to -- and runs the board's usual post-drop steps; the
  // mirror then re-syncs from the real order.
  const hostOfList = (el) => {
    const r = el && el.getRootNode && el.getRootNode();
    return r instanceof ShadowRoot && r.host.classList.contains('pre-host') ? r.host : null;
  };
  // The month a list really belongs to -- a mirror's is its real order's
  // month, not the copy's own stand-in .month wrapper.
  function realMonthOf(el) {
    const host = hostOfList(el);
    return host ? realShipOf(host)?.closest('.month') || null : el.closest('.month');
  }
  function makeMirrorSortable(bodyEl) {
    return new Sortable(bodyEl, Object.assign({}, COMMON, {
      group: {
        name: 'sb', pull: true,
        put: (to, from, drag) => drag.classList.contains('card')
          && (!drag.classList.contains('card--ghost') || realMonthOf(to.el) === realMonthOf(from.el)),
      },
      draggable: '.card',
      handle: '.card-grip',
    }));
  }
  // mirror element -> real element, for every mirror, captured as a drag
  // starts (while the two trees still line up index for index)
  let dragMirrorMap = null;
  function snapshotMirrors() {
    dragMirrorMap = new WeakMap();
    const pair = (a, b) => {
      dragMirrorMap.set(a, b);
      for (let i = 0; i < a.children.length && i < b.children.length; i++) pair(a.children[i], b.children[i]);
    };
    board.querySelectorAll('.pre-host').forEach((host) => {
      const ship = realShipOf(host);
      if (ship && host._mship) pair(host._mship, ship);
    });
  }
  // Returns true when the drop involved a mirror (and has been fully handled).
  function resolveMirrorDrop(evt) {
    const fromHost = hostOfList(evt.from), toHost = hostOfList(evt.to);
    if (!fromHost && !toHost) return false;
    const map = dragMirrorMap || new WeakMap();
    dragMirrorMap = null;
    document.body.classList.remove('sb-dragging');
    const item = evt.item;
    const realItem = fromHost ? map.get(item) : item; // a real item dragged in IS the item
    const fromMonth = fromHost ? realShipOf(fromHost)?.closest('.month') : evt.from.closest('.month');
    if (realItem) {
      if (toHost) {
        // Dropped into a mirror: the real list it stands for, before the
        // real counterpart of whatever it landed in front of.
        const realList = map.get(evt.to);
        let next = item.nextElementSibling;
        while (next && !next.matches('.card')) next = next.nextElementSibling;
        if (realList) realList.insertBefore(realItem, (next && map.get(next)) || null);
        else if (!fromHost) evt.from.appendChild(realItem); // nowhere real to go -- put it back
      } else {
        // Dragged out of a mirror into a real list: the real item takes the
        // copy's place.
        item.replaceWith(realItem);
      }
    }
    if (fromHost) fromHost._sig = null;
    if (toHost) toHost._sig = null;
    if (realItem) {
      reconcileMovedRecurring(realItem);
      reapplySearchTo(fromMonth);
      reapplySearchTo(realItem.closest('.month'));
    }
    recalcAll(); persist();
    return true;
  }
  // Whole preview orders reorder among themselves by their own grip, like
  // orders anywhere else. Same idea as resolveMirrorDrop: the drag plays out
  // on the previews, then on release the real orders take that same
  // relative order in their own month (each keeping the slot one of them
  // already held, so nothing else in that month moves), and the usual
  // recalc + save follows; the previews re-render from the result.
  function makePreemptOrderSortable(wrap) {
    let cloneWatch = null;
    return new Sortable(wrap, {
      animation: COMMON.animation, easing: COMMON.easing,
      ghostClass: 'sb-ghost', chosenClass: 'sb-chosen', dragClass: 'sb-drag',
      forceFallback: true, fallbackOnBody: false,
      group: { name: 'sb-preempt', pull: false, put: false }, // reorder only -- never in/out of the section
      draggable: '.pre-host',
      handle: '.ship-grip', // inside the preview's shadow root -- Sortable resolves it through composedPath()
      onStart: (evt) => {
        document.body.classList.add('sb-dragging');
        cancelGripHoverOpen();
        closeCtxMenu();
        // The floating drag image is a cloneNode() of the preview host,
        // which can't carry its shadow root -- fill it in (whether Sortable
        // has already appended it by now or does so on the next move).
        const dragged = evt.item;
        const fill = () => wrap.querySelectorAll(':scope > .sortable-fallback').forEach((n) => {
          if (n.shadowRoot || !dragged?.shadowRoot) return;
          const root = n.attachShadow({ mode: 'open' });
          const sheets = preemptSheets();
          if (sheets.adopted) root.adoptedStyleSheets = sheets.adopted;
          else [sheets.css, sheets.override].forEach((txt) => { const st = document.createElement('style'); st.textContent = txt; root.appendChild(st); });
          root.append(dragged.shadowRoot.querySelector('.pre-root').cloneNode(true));
        });
        fill();
        cloneWatch = new MutationObserver(fill);
        cloneWatch.observe(wrap, { childList: true });
      },
      onEnd: (evt) => {
        cloneWatch?.disconnect(); cloneWatch = null;
        document.body.classList.remove('sb-dragging');
        if (evt.oldIndex === evt.newIndex) return;
        const ships = [...wrap.querySelectorAll(':scope > .pre-host')]
          .map((h) => realShipOf(h)).filter(Boolean);
        // The slots these orders hold now, in page order, then refilled in
        // the new order -- markers first so no move disturbs another's slot.
        const slots = [...ships].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        const marks = slots.map((sh) => { const m = document.createComment(''); sh.before(m); return m; });
        marks.forEach((m, i) => m.replaceWith(ships[i]));
        recalcAll(); persist();
      },
    });
  }
  function renderPreemptMirrors() {
    const monthEls = [...board.querySelectorAll('.month')];
    const today = SB.today();
    const curStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const filterActive = !!globalSearchQuery.trim() || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || !!globalPinnedMerchant;
    monthEls.forEach((monthEl, mi) => {
      const list = monthEl.querySelector(':scope > .month-list');
      if (!list) return;
      const start = monthStartOf(monthEl);
      const nextEl = nextRealMonthEl(monthEls, mi);
      const items = [];
      let nextName = '';
      if (nextEl && start && start >= curStart && !filterActive) {
        nextName = nextEl.querySelector('.mname')?.textContent.trim() || '';
        nextEl.querySelectorAll(':scope > .month-list > .shipment').forEach((shipEl) => {
          const sd = STATE.shipmentData[shipEl.dataset.id];
          // Approved orders need no early heads-up -- their own month's
          // Approved Orders section is enough.
          if (!sd || sd.stage || !isShipPreemptive(shipEl) || shipEl.classList.contains('is-approved')) return;
          items.push({ sid: shipEl.dataset.id, shipEl });
        });
      }
      let wrap = list.querySelector(':scope > .month-preempt');
      let mh = list.querySelector(':scope > .month-mirror-head');
      if (!items.length) {
        if (wrap && mirrorCtx && wrap.contains(mirrorCtx)) mirrorCtx = null;
        if (wrap) [...wrap.children].forEach((h) => { if (mirrorHosts.get(h.dataset.preSid) === h) mirrorHosts.delete(h.dataset.preSid); });
        wrap?.remove(); mh?.remove();
        return;
      }
      // (layoutMonthLists puts the header + block in place: after the in-month orders, before Completed)
      if (!wrap) { wrap = document.createElement('div'); wrap.className = 'month-preempt month-aux'; list.appendChild(wrap); makePreemptOrderSortable(wrap); }
      if (!mh) { mh = document.createElement('div'); mh.className = 'month-sec-head month-mirror-head month-aux'; list.appendChild(mh); }
      // Only touch the light DOM when something actually changed -- the
      // mirror sync observer would otherwise keep re-triggering itself.
      const text = 'Preemptive Orders · ' + nextName;
      const title = 'Orders tracked in ' + nextName + ' but placed during this month -- edits here apply to the order itself';
      const labelNode = mh.firstChild && mh.firstChild.nodeType === 3 ? mh.firstChild : null;
      if (!labelNode) mh.insertBefore(document.createTextNode(text), mh.firstChild);
      else if (labelNode.nodeValue !== text) labelNode.nodeValue = text;
      if (mh.title !== title) mh.title = title;
      const existing = new Map([...wrap.children].map((h) => [h.dataset.preSid, h]));
      const hosts = items.map(({ sid, shipEl }) => {
        const host = existing.get(sid) || createMirrorHost(sid);
        existing.delete(sid);
        mirrorHosts.set(sid, host);
        syncMirror(host, shipEl);
        return host;
      });
      existing.forEach((h, sid) => {
        if (mirrorCtx === h) mirrorCtx = null;
        if (mirrorHosts.get(sid) === h) mirrorHosts.delete(sid);
        h.remove();
      });
      hosts.forEach((h, i) => { if (wrap.children[i] !== h) wrap.insertBefore(h, wrap.children[i] || null); });
    });
  }

  async function postWarningAction(action, key) {
    const undo = () => { if (action === 'dismiss') dismissedWarnings.delete(key); else dismissedWarnings.add(key); };
    if (action === 'dismiss') dismissedWarnings.add(key); else dismissedWarnings.delete(key);
    renderWarnings();
    try {
      const res = await fetch('/api/board-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, key }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
    } catch (e) {
      console.error(`Board: /api/board-settings ${action} failed —`, e.message);
      undo();
      renderWarnings();
    }
  }

  // The Needs Attention panel shows ONE row per item (or order) + date, however
  // many stored records carry it -- an order's autoship is pushed onto every
  // later month's copy of that order, and a recurring item can leave several
  // records on the same date -- and the row only counts as approved once every
  // one of them is (see computeWarnings). Its own Approve button approves all
  // of them (its targets), but approving from anywhere else -- an order's
  // Status menu, the calendar's Approve on a single date -- only named the
  // records it was looking at, so the others stayed pending and the row never
  // cleared. This widens any set of targets to every record the panel would
  // fold into the same row(s), so approving (or revoking) an autoship is one
  // action wherever it comes from. Eligibility mirrors the panel's own: live,
  // dated items, and orders that aren't placed or only holding projections.
  function withAutoshipTwins(targets) {
    const dateKey = (d) => { const t = d && SB.parseDate(d); return t && !isNaN(t) ? toISODate(t) : null; };
    const recOf = ({ kind, id }) => (kind === 'ship' ? STATE.shipmentData[id] : STATE.cardData[id]);
    const keyOf = (kind, r) => { const dk = dateKey(r.autoshipNextDate); return dk ? String(kind === 'ship' ? (r.name || 'Order') : r.name).trim().toLowerCase() + '|' + dk : null; };
    const wanted = new Set();
    targets.forEach((t) => { const r = recOf(t); const k = r && r.autoshipNextDate ? keyOf(t.kind, r) : null; if (k) wanted.add(k); });
    const out = [...targets];
    if (!wanted.size) return out;
    const have = new Set(targets.map((t) => t.kind + ':' + t.id));
    const add = (kind, id) => { if (!have.has(kind + ':' + id)) { have.add(kind + ':' + id); out.push({ kind, id }); } };
    board.querySelectorAll('.month').forEach((monthEl) => {
      monthEl.querySelectorAll('.card[data-id]').forEach((cardEl) => {
        const c = STATE.cardData[cardEl.dataset.id];
        if (!c || c.name === '__divider__' || c.ghostOf || !c.autoshipNextDate || !(Number(c.qty) > 0)) return;
        if (cardEl.closest('.shipment.is-locked')) return;
        if (wanted.has(keyOf('card', c))) add('card', cardEl.dataset.id);
      });
      monthEl.querySelectorAll(':scope > .month-list > .shipment').forEach((shipEl) => {
        const sd = STATE.shipmentData[shipEl.dataset.id];
        if (!sd || !sd.autoshipNextDate || sd.stage) return;
        const cards = [...shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]')]
          .map((el) => STATE.cardData[el.dataset.id]).filter((c) => c && c.name !== '__divider__');
        if (cards.length && cards.every((c) => c.ghostOf)) return;
        if (wanted.has(keyOf('ship', sd))) add('ship', shipEl.dataset.id);
      });
    });
    return out;
  }

  // Approving (or revoking) an ORDER's Autoship date does the same for every item inside it that has a date of its own. An item with
  // Autoship details takes its order's date (syncItemDatesFromShip) but is approved separately (see shipAllApproved), so approving the
  // order alone used to leave each of them pending. An item without a date is covered by the order's own approval; a projected copy
  // (a ghost) never carries one; a placed (locked) order is not approved at all.
  function approveItemsOfShip(shipId, on) {
    const s = STATE.shipmentData[shipId];
    if (!s || s.stage) return;
    const shipEl = board.querySelector(`.shipment[data-id="${shipId}"]`);
    if (!shipEl) return;
    shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]').forEach((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c || c.name === '__divider__' || c.ghostOf || !c.autoshipNextDate) return;
      c.autoshipApproved = on ? c.autoshipNextDate : '';
    });
  }
  function setAutoshipApprovedMany(targets, on) {
    targets = withAutoshipTwins(targets);
    let any = false;
    targets.forEach(({ kind, id }) => {
      const d = kind === 'ship' ? STATE.shipmentData[id] : STATE.cardData[id];
      if (!d || !d.autoshipNextDate) return;
      d.autoshipApproved = on ? d.autoshipNextDate : '';
      if (kind === 'ship') approveItemsOfShip(id, on);
      any = true;
    });
    if (!any) return false;
    recalcAll();
    persist();
    return true;
  }
  function setAutoshipApproved(kind, id, on) { return setAutoshipApprovedMany([{ kind, id }], on); }

  // Mirror each visible month's Planned total into the top bar. Reads the rendered
  // values rather than recomputing so the strip can never disagree with the board.
  // Rebuilding the strip measures layout (see updateStripOverflow /
  // updateCurrentMonthFromScroll), so doing it once per month while a filter
  // walks every month meant a forced layout per month -- most of a filter
  // click's cost. holdMonthStrip runs fn with strip updates deferred and does
  // ONE update at the end.
  let stripHold = 0, stripDirty = false;
  function holdMonthStrip(fn) {
    stripHold++;
    try { fn(); } finally { if (--stripHold === 0 && stripDirty) { stripDirty = false; updateMonthStrip(); } }
  }
  // The header's "unfiltered totals" button (left of Settings): while a search / filter is on, hovering it shows the month
  // strip's amounts as they are WITHOUT the filter (every other filter stays as it is), and clicking it keeps them showing.
  let stripAllPeek = false, stripAllPinned = false;
  // Months picked in the strip: drag across them or Ctrl/Cmd-click (toggles) / Shift-click (range). The pill under the
  // strip shows the Sum and Average of what the picked cells display. A plain click, Esc or a click elsewhere clears it.
  const stripSel = new Set();
  let stripAnchor = '', stripSuppressClick = false;
  const stripEl = () => document.getElementById('month-strip');
  const stripCells = () => [...(stripEl()?.querySelectorAll('.month-strip-cell') || [])];
  function stripPopEl() {
    let p = document.getElementById('strip-sel-pop');
    if (p) return p;
    p = document.createElement('div');
    p.id = 'strip-sel-pop'; p.className = 'strip-sel-pop'; p.setAttribute('role', 'status');
    p.innerHTML = '<span class="ssp-n"></span><span><span class="ssp-k">Sum</span><b class="ssp-sum"></b></span>' +
      '<span><span class="ssp-k">Avg</span><b class="ssp-avg"></b></span><button type="button" class="ssp-x" aria-label="Clear selection" title="Clear selection">\u00d7</button>';
    p.querySelector('.ssp-x').addEventListener('click', () => clearStripSelection());
    document.body.appendChild(p);
    return p;
  }
  function positionStripPop() {
    const p = document.getElementById('strip-sel-pop'), strip = stripEl();
    if (!p || !strip || !p.classList.contains('is-open')) return;
    const sel = stripCells().filter((c) => c.classList.contains('is-selected'));
    if (!sel.length) return;
    const sr = strip.getBoundingClientRect();
    const l = Math.max(sel[0].getBoundingClientRect().left, sr.left), r = Math.min(sel[sel.length - 1].getBoundingClientRect().right, sr.right);
    const w = p.offsetWidth;
    p.style.top = Math.round(sr.bottom + 4) + 'px';
    p.style.left = Math.round(Math.max(8, Math.min((l + r) / 2 - w / 2, window.innerWidth - w - 8))) + 'px';
  }
  function applyStripSelection() {
    const cells = stripCells(), present = new Set(cells.map((c) => c.dataset.monthId));
    [...stripSel].forEach((id) => { if (!present.has(id)) stripSel.delete(id); }); // (a month that left the strip leaves the selection)
    let sum = 0, n = 0;
    cells.forEach((c) => {
      const on = stripSel.has(c.dataset.monthId);
      c.classList.toggle('is-selected', on);
      if (on) { sum += parseFloat((c.querySelector('.month-strip-amt')?.textContent || '').replace(/[^0-9.\-]/g, '')) || 0; n++; }
    });
    const pop = document.getElementById('strip-sel-pop');
    if (!n) { if (pop) pop.classList.remove('is-open'); return; }
    const p = stripPopEl();
    p.querySelector('.ssp-n').textContent = n + (n === 1 ? ' month' : ' months');
    p.querySelector('.ssp-sum').textContent = SB.fmtMoney(sum);
    p.querySelector('.ssp-avg').textContent = SB.fmtMoney(sum / n);
    p.classList.add('is-open');
    positionStripPop();
  }
  function clearStripSelection() { if (!stripSel.size) return; stripSel.clear(); applyStripSelection(); }
  function setStripRange(fromId, toId, base) {
    const ids = stripCells().map((c) => c.dataset.monthId);
    let a = ids.indexOf(fromId), b = ids.indexOf(toId);
    if (a < 0 || b < 0) return;
    if (a > b) [a, b] = [b, a];
    stripSel.clear();
    if (base) base.forEach((id) => stripSel.add(id));
    for (let i = a; i <= b; i++) stripSel.add(ids[i]);
    applyStripSelection();
  }
  // ── "Yr Avg": the first cell of the month strip in the top bar ──
  // The average Planned figure per column over a 12-month "year" that starts at the MOST RECENT pseudo-month (Black Friday /
  // Prime Day -- the one whose timing month has arrived, see PSEUDO_MONTHS) and runs up to, not including, the next one of the
  // same name. With both pseudo-months that is 14 columns: from Black Friday 2026 -- BF, Dec, Jan..Jun, Prime Day, Jul..Nov 2027 --
  // and it stays so until Prime Day 2027 arrives (then: Prime Day 2027 .. June 2028). It follows the same figures the header
  // shows (Planned, so filters apply) and averages over the columns of the window that exist on the board.
  let yearAvg = null; // { text, tip }: drawn as the first cell of the strip by updateMonthStrip
  function yearAvgStart() {
    const now = SB.today(), ty = now.getFullYear(), ord = ty * 12 + now.getMonth();
    let best = null;
    for (let y = ty - 1; y <= ty; y++) {
      Object.keys(PSEUDO_MONTHS).forEach((name) => {
        if (monthTimingOrd(name, y) > ord) return;
        const key = monthSortKey(name, y);
        if (!best || key > best.key) best = { name, year: y, key };
      });
    }
    return best;
  }
  function updateYearAvg() {
    const st = yearAvgStart();
    if (!st) return;
    let sum = 0, n = 0;
    board.querySelectorAll('.month').forEach((monthEl) => {
      const key = monthSortKey(monthEl.querySelector('.mname')?.textContent.trim() || '', monthEl.querySelector('.msub')?.textContent.trim());
      if (key < st.key || key >= st.key + 12) return;
      sum += monthEl._planned || 0; n++;
    });
    yearAvg = {
      text: SB.fmtMoney(n ? sum / n : 0),
      tip: 'Average Planned per column over the year starting at ' + st.name + ' ' + st.year + ' (up to the next ' + st.name + '; ' + n + ' column' + (n === 1 ? '' : 's') + ' on the board)',
    };
  }
  const anyFilterOn = () => !!(globalSearchQuery.trim() || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
  function updateMonthStrip() {
    if (stripHold) { stripDirty = true; return; }
    const strip = document.getElementById('month-strip');
    if (!strip) return;
    const filtered = anyFilterOn();
    if (!filtered) { stripAllPinned = false; stripAllPeek = false; }
    const allBtn = document.getElementById('unfiltered-btn');
    if (allBtn) {
      allBtn.classList.toggle('is-shown', filtered);
      allBtn.classList.toggle('is-on', stripAllPinned);
      allBtn.setAttribute('aria-pressed', String(stripAllPinned));
    }
    const showAll = filtered && (stripAllPinned || stripAllPeek);
    document.getElementById('tab-board')?.classList.toggle('is-filtered', filtered);
    // Today's real-world month is only the bootstrap default, for the very
    // first render before the board has been scrolled at all --
    // updateCurrentMonthFromScroll() below immediately re-syncs it to
    // whatever's actually in view, and stays authoritative from then on
    // (rebuilding the strip's innerHTML here would otherwise wipe out
    // whatever the scroll listener had set, every time this reruns).
    const now = SB.today();
    const curKey = MONTH_NAMES[now.getMonth()] + '_' + now.getFullYear();
    const cells = [];
    board.querySelectorAll('.month').forEach((monthEl) => {
      if (monthEl.style.display === 'none') return;
      const name = monthEl.querySelector('.mname')?.textContent.trim() || '';
      const year = monthEl.querySelector('.msub')?.textContent.trim() || '';
      { const nm = monthEl.querySelector('.mname'); const tip = filtered ? 'Clear the filters and stay on this month' : ''; if (nm && nm.title !== tip) nm.title = tip; }
      let amt  = monthEl.querySelector('.plannedv')?.textContent.trim() || '';
      if (showAll && monthEl._plannedAll != null) amt = SB.fmtMoney(monthEl._plannedAll);
      if (!name || !amt) return;
      const isCur = (name + '_' + year) === curKey;
      const isZero = parseFloat(amt.replace(/[^0-9.\-]/g, '')) === 0;
      // While the strip shows the UNFILTERED totals (the button pinned), a month in it is "show me this month as it really is": clicking
      // clears the filters and goes there (see the strip's click handler), so even a month the filter hides has something to go to.
      const clearGo = filtered && stripAllPinned;
      const noCol = monthEl.classList.contains('search-hide') && !clearGo; // (no column on the board right now: nothing to jump to)
      cells.push(
        `<div class="month-strip-cell${isCur ? ' is-current' : ''}${isZero ? ' is-zero' : ''}${noCol ? ' is-nocol' : ''}" data-month-id="${esc(monthEl.dataset.id)}"${noCol ? '' : ` title="${clearGo ? 'Clear the filters and go to ' : 'Jump to '}${esc(name)}"`}>` +
        `<span class="month-strip-amt">${amt}</span>` +
        `<span class="month-strip-mon">${name}</span></div>`
      );
    });
    // Yr Avg leads the row (not a month cell: it is not picked, summed or jumped to)
    const yaCell = yearAvg ? `<div class="month-strip-yavg" title="${esc(yearAvg.tip)}"><span class="month-strip-amt">${yearAvg.text}</span><span class="month-strip-mon">Yr Avg</span></div>` : '';
    strip.innerHTML = yaCell + cells.join('');
    updateStripOverflow();
    updateCurrentMonthFromScroll();
    applyStripSelection();
  }
  // Mobile centers the strip's cells when they all fit (see .month-strip's
  // own mobile rule) but that reads oddly once they don't -- the natural
  // scroll position (scrollLeft 0) then sits mid-way through the centered
  // row, hiding the start of the first cell behind the left edge instead of
  // showing it flush. is-overflowing switches back to flex-start (left-
  // aligned, first cell flush at scrollLeft 0) whenever there's actually
  // something to scroll to. Re-measured on resize too, not just on
  // content changes, since a fit/no-fit call can flip either way as the
  // viewport itself resizes (e.g. rotation).
  function updateStripOverflow() {
    const strip = document.getElementById('month-strip');
    if (!strip) return;
    strip.classList.toggle('is-overflowing', strip.scrollWidth > strip.clientWidth + 1);
  }
  window.addEventListener('resize', updateStripOverflow);
  // Desktop strip scrollbar: visible only while the pointer is over the strip
  // (see .strip-hot's CSS). Tracked by hand because :hover stays latched after
  // dragging the bar's thumb off the strip -- any pointer move or release
  // re-checks what is actually under the cursor. A plain mouse wheel (vertical
  // only) scrolls the strip sideways while it overflows.
  (function initStripScrollbar() {
    const strip = document.getElementById('month-strip');
    if (!strip) return;
    function syncHot(e) {
      // (a hit test on every mouse move is not free: only look once the strip is, or is being, involved)
      if (!strip.classList.contains('strip-hot') && !(e.target && e.target.nodeType === 1 && strip.contains(e.target))) return;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const over = (e.buttons && strip.classList.contains('strip-hot')) || (!!under && strip.contains(under));
      strip.classList.toggle('strip-hot', !!over);
    }
    strip.addEventListener('mouseenter', syncHot);
    document.addEventListener('mousemove', syncHot, { passive: true });
    document.addEventListener('mouseup', syncHot, { passive: true });
    document.addEventListener('mouseleave', () => strip.classList.remove('strip-hot'));
    window.addEventListener('blur', () => strip.classList.remove('strip-hot'));
    strip.addEventListener('wheel', (e) => {
      if (strip.scrollWidth <= strip.clientWidth + 1 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY;
    }, { passive: false });
  })();
  // Middle-button ("scroll wheel held down") autoscroll for the board on desktop.
  // The browser's own autoscroll is picky about what it will start over and which
  // axis it pans (a filter leaves a short, narrow board and it often just doesn't
  // move sideways), so the board does it itself: hold the middle button and move
  // the pointer away from where it went down -- the further, the faster, in both
  // directions; release to stop. A plain click (no hold) leaves it running until
  // the next click or Escape, like the native one. Links keep their native middle-click.
  (function initMiddleAutoscroll() {
    const tb = document.getElementById('tab-board');
    if (!tb || !window.matchMedia('(pointer: fine)').matches) return;
    const DEAD = 10, SPEED = 6, HOLD_MS = 350; // px dead zone, px/s per px of distance, hold vs click
    let on = false, ox = 0, oy = 0, mx = 0, my = 0, raf = 0, last = 0, accX = 0, accY = 0, downAt = 0, moved = false;
    const vel = (d) => (Math.abs(d) <= DEAD ? 0 : (d - Math.sign(d) * DEAD) * SPEED);
    function frame(now) {
      if (!on) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      accX += vel(mx - ox) * dt; accY += vel(my - oy) * dt;
      const ix = Math.trunc(accX), iy = Math.trunc(accY);
      if (ix) { tb.scrollLeft += ix; accX -= ix; }
      if (iy) { tb.scrollTop += iy; accY -= iy; }
      raf = requestAnimationFrame(frame);
    }
    function start(e) {
      on = true; ox = mx = e.clientX; oy = my = e.clientY; accX = accY = 0; moved = false; downAt = performance.now();
      document.body.classList.add('mid-scrolling');
      last = performance.now(); raf = requestAnimationFrame(frame);
    }
    function stop() {
      if (!on) return;
      on = false; cancelAnimationFrame(raf);
      document.body.classList.remove('mid-scrolling');
    }
    tb.addEventListener('mousedown', (e) => {
      if (e.button !== 1) { stop(); return; }
      if (e.target.closest && e.target.closest('a[href]')) return;
      e.preventDefault(); // also keeps the native autoscroll from starting on top of this one
      if (on) { stop(); return; }
      start(e);
    });
    document.addEventListener('mousemove', (e) => {
      if (!on) return;
      mx = e.clientX; my = e.clientY;
      if (Math.abs(mx - ox) > DEAD || Math.abs(my - oy) > DEAD) moved = true;
    }, { passive: true });
    document.addEventListener('mouseup', (e) => {
      if (!on || e.button !== 1) return;
      if (moved || performance.now() - downAt > HOLD_MS) stop(); // held (and/or dragged): release ends it
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') stop(); });
    window.addEventListener('blur', stop);
    tb.addEventListener('auxclick', (e) => { if (e.button === 1 && !(e.target.closest && e.target.closest('a[href]'))) e.preventDefault(); });
  })();
  // Scrolls #tab-board so targetEl's leading edge sits flush against the
  // scroller's edge, with the same gap the board already uses between
  // months -- scrollIntoView pins flush with no breathing room, so the
  // offset is computed by hand instead. Shared by the month-strip cell
  // click and the Spent/Planned metric jumps below.
  //
  // Each month's header is position:sticky at the top of the pane, so anything
  // INSIDE a month (an order, a card) that's aligned to the pane's top edge
  // ends up underneath it. A month itself lands on its own header, which is
  // why those jumps were always right; for anything else the header's height
  // is added to the offset so the target's top edge sits just below it.
  function scrollElementIntoBoardView(targetEl, instant) {
    const scroller = document.getElementById('tab-board');
    if (!scroller || !targetEl) return;
    if (targetEl.closest('.month') !== targetEl) holdMonthRendered(targetEl.closest('.month')); // see holdMonthRendered
    const gap = parseFloat(getComputedStyle(board).columnGap) || 16;
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const stickyHead = targetEl.classList.contains('month') ? null : targetEl.closest('.month')?.querySelector(':scope > .month-head');
    const stuck = stickyHead ? stickyHead.getBoundingClientRect().height : 0;
    const behavior = instant ? 'auto' : 'smooth';
    // Mobile: each month card is its own vertical scroller (see the
    // max-width:680px CSS), so the board only moves sideways -- to the
    // target's month -- and the vertical part happens inside that month.
    const monthEl = targetEl.closest('.month');
    if (monthEl && getComputedStyle(monthEl).overflowY !== 'visible') {
      const monthRect = monthEl.getBoundingClientRect();
      scroller.scrollTo({ left: Math.max(0, scroller.scrollLeft + (monthRect.left - scrollerRect.left) - gap), behavior });
      const top = targetEl === monthEl ? 0 : monthEl.scrollTop + (targetRect.top - monthRect.top) - stuck - gap;
      monthEl.scrollTo({ top: Math.max(0, top), behavior });
      return;
    }
    scroller.scrollTo({
      left: Math.max(0, scroller.scrollLeft + (targetRect.left - scrollerRect.left) - gap),
      top: Math.max(0, scroller.scrollTop + (targetRect.top - scrollerRect.top) - gap - stuck),
      behavior,
    });
  }
  // Planned jumps to the month's own top (same target as its month-strip
  // cell). Spent jumps to the "completed orders" section -- the locked
  // (Ordered/Entered/Received, greyed-out) shipments render() always sorts
  // to the end of the month's list -- or falls back to the month's top if
  // nothing's locked yet.
  function jumpToMonthSection(monthEl, which) {
    if (!monthEl) return;
    if (which === 'spent') {
      const firstLocked = monthEl.querySelector(':scope > .month-list > .shipment.is-locked');
      scrollElementIntoBoardView(firstLocked || monthEl);
    } else {
      scrollElementIntoBoardView(monthEl);
    }
  }
  // Scroll-spy: highlights whichever month is actually scrolled into view
  // (months lay out in a row on both desktop and mobile now, but the axis
  // is still read from #board's flex-direction rather than assumed)
  // instead of always today's real-world month.
  // Same pass also flags each month's Spent metric teal while the completed
  // (locked) section is the one in view, mirroring the month-strip's own
  // is-current highlight rather than a one-shot click effect.
  function updateCurrentMonthFromScroll() {
    const tb = document.getElementById('tab-board');
    if (!tb) return;
    const vertical = getComputedStyle(board).flexDirection === 'column';
    const tbRect = tb.getBoundingClientRect();
    // Months hidden by a search/filter (.search-hide, display:none) have no
    // position at all -- they used to count as having reached the edge, so the
    // "current" month while filtering was often one that wasn't even on screen.
    const months = [...board.querySelectorAll('.month')].filter((m) => m.style.display !== 'none' && !m.classList.contains('search-hide'));
    if (!months.length) return;
    // The last month whose leading edge has reached near the top/left of the
    // viewport is "current" -- same idea as a scroll-spy nav highlight.
    let currentId = months[0].dataset.id;
    const EDGE_TOLERANCE = 40;
    for (const m of months) {
      const r = m.getBoundingClientRect();
      const edge = vertical ? r.top : r.left;
      const containerEdge = vertical ? tbRect.top : tbRect.left;
      if (edge <= containerEdge + EDGE_TOLERANCE) currentId = m.dataset.id;
    }
    document.querySelectorAll('.month-strip-cell').forEach((cell) => {
      cell.classList.toggle('is-current', cell.dataset.monthId === currentId);
    });
    for (const m of months) {
      const spentMetric = m.querySelector(':scope > .month-head .metric.spent');
      const plannedMetric = m.querySelector(':scope > .month-head .metric.is-total');
      if (!spentMetric || !plannedMetric) continue;
      // Always .top here, regardless of `vertical` (which axis MONTHS are
      // arranged on) -- shipments always stack top-to-bottom WITHIN a
      // month's own card, on both desktop and mobile, so scrolling down
      // into the completed section is a vertical concern either way. Using
      // `.left` on desktop compared a shipment's horizontal position, which
      // never changes as you scroll down inside one month -- the first
      // locked shipment in the left-most month always read "in view", teal
      // on Spent even sitting at the very top of the page.
      const firstLocked = m.querySelector(':scope > .month-list > .shipment.is-locked');
      const inCompletedSection = !!firstLocked && firstLocked.getBoundingClientRect().top <= tbRect.top + EDGE_TOLERANCE;
      // Mutually exclusive: exactly one of the two reads teal at a time.
      spentMetric.classList.toggle('is-current-section', inCompletedSection);
      plannedMetric.classList.toggle('is-current-section', !inCompletedSection);
    }
  }
  {
    let scrollSpyTicking = false;
    // capture: scroll doesn't bubble, and on mobile the vertical scrolling
    // happens inside each month card rather than on #tab-board itself.
    document.getElementById('tab-board')?.addEventListener('scroll', () => {
      if (scrollSpyTicking) return;
      scrollSpyTicking = true;
      requestAnimationFrame(() => { updateCurrentMonthFromScroll(); scrollSpyTicking = false; });
    }, { passive: true, capture: true });
  }
  // Mobile month-swipe release. Dragging between months is the browser's own
  // horizontal scroll; what happens when the finger lifts is decided here,
  // not by CSS scroll snapping:
  //  - ANY sideways swipe completes a full month change in its direction
  //    (a flick's direction if there is one, else the way the finger
  //    travelled) -- no settling back for a swipe that didn't reach halfway.
  //  - Native momentum is cut off at release (overflow-x:hidden for a couple
  //    of frames is what actually stops it on iOS; a scrollLeft write alone
  //    doesn't). On iOS a touch landing on a still-gliding scroller gets
  //    captured by it, so a vertical drag right after a month change went
  //    nowhere until the glide finished.
  //  - The rest of the move is a short eased scrollLeft animation driven
  //    from here. Nothing about the board's layers or snap settings changes
  //    mid-move -- toggling those on an ancestor makes iOS rebuild the
  //    month's own native scroller, which killed its vertical inertia
  //    partway through -- so a vertical scroll started mid-animation runs
  //    its full course.
  {
    const tb = document.getElementById('tab-board');
    const mobile = window.matchMedia('(max-width: 680px)');
    const DIR_PX_MS = 0.1, VEL_WINDOW_MS = 100;
    let touching = false, startLeft = 0, samples = [], touchX = 0, touchY = 0;
    let anim = 0, animTarget = 0, pinUntil = 0, ridingAnim = false;
    // Resting scroll positions, one per visible month (month i at the same
    // 12px margin month 0 has at scrollLeft 0).
    const monthStops = () => {
      const months = [...board.querySelectorAll('.month')].filter((m) => m.style.display !== 'none');
      const max = tb.scrollWidth - tb.clientWidth;
      return months.map((m) => Math.min(max, Math.max(0, m.offsetLeft - months[0].offsetLeft)));
    };
    const nearest = (stops, left) => stops.reduce((bi, st, i) => (Math.abs(st - left) < Math.abs(stops[bi] - left) ? i : bi), 0);
    const stopAnim = () => { cancelAnimationFrame(anim); anim = 0; pinUntil = 0; };
    tb?.addEventListener('touchstart', (e) => {
      if (!mobile.matches) return;
      if (!touching) {
        startLeft = tb.scrollLeft; samples = [[e.timeStamp, startLeft]];
        // Began while a month was still sliding in: the board moving under
        // this touch isn't a swipe of its own (see touchmove/release).
        ridingAnim = !!(anim || pinUntil);
      }
      touching = true;
      touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
    }, { passive: true });
    // A touch during the month animation lets it finish (a vertical drag
    // scrolls the arriving month while it slides in) -- unless the touch
    // itself heads sideways: a quick next swipe takes over from here.
    tb?.addEventListener('touchmove', (e) => {
      if (!(anim || pinUntil) || e.touches.length !== 1) return;
      const dx = Math.abs(e.touches[0].clientX - touchX), dy = Math.abs(e.touches[0].clientY - touchY);
      if (dx > 6 && dx > dy) { stopAnim(); ridingAnim = false; startLeft = tb.scrollLeft; samples = [[e.timeStamp, startLeft]]; }
    }, { passive: true });
    tb?.addEventListener('scroll', (e) => {
      if (e.target !== tb || anim) return;
      if (performance.now() < pinUntil) {
        // Hold the landed month against any native momentum that outlived
        // the release, until the board's been still for a moment.
        if (Math.abs(tb.scrollLeft - animTarget) > 0.5) {
          tb.scrollLeft = animTarget;
          pinUntil = Math.max(pinUntil, performance.now() + 100);
        }
        return;
      }
      if (touching) {
        samples.push([e.timeStamp, tb.scrollLeft]);
        if (samples.length > 8) samples.shift();
      }
    }, { passive: true });
    const release = (e) => {
      if (!touching || e.touches.length) return;
      touching = false;
      if (ridingAnim) return; // a vertical touch during the animation -- let it run
      const s0 = tb.scrollLeft;
      if (Math.abs(s0 - startLeft) < 2) return; // not a sideways swipe
      const stops = monthStops();
      if (!stops.length) return;
      const recent = samples.filter(([t]) => e.timeStamp - t <= VEL_WINDOW_MS);
      const [t1, l1] = recent[0] || samples[0], [t2, l2] = samples[samples.length - 1];
      const vel = t2 > t1 ? (l2 - l1) / (t2 - t1) : 0;
      const dir = Math.abs(vel) > DIR_PX_MS ? Math.sign(vel) : Math.sign(s0 - startLeft);
      // The next month past the swipe's start in its direction -- or, if the
      // finger already dragged further than that, the next one past it.
      let to = dir > 0
        ? stops.findIndex((st) => st > startLeft + 1 && st >= s0 - 1)
        : stops.findLastIndex((st) => st < startLeft - 1 && st <= s0 + 1);
      if (to < 0) to = nearest(stops, s0); // already at the first/last month
      const from = s0, target = stops[to];
      const dur = Math.min(320, Math.max(180, 120 + Math.abs(target - from) * 0.5));
      // Cut native momentum: hidden for two frames, then scrollable again so
      // a quick second swipe still works mid-animation.
      tb.style.overflowX = 'hidden';
      requestAnimationFrame(() => requestAnimationFrame(() => { tb.style.overflowX = ''; }));
      animTarget = target;
      const t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        tb.scrollLeft = from + (target - from) * (1 - Math.pow(1 - p, 3)); // ease-out cubic
        if (p < 1) { anim = requestAnimationFrame(step); return; }
        anim = 0; pinUntil = performance.now() + 150;
      };
      tb.scrollLeft = from;
      anim = requestAnimationFrame(step);
    };
    tb?.addEventListener('touchend', release, { passive: true });
    tb?.addEventListener('touchcancel', release, { passive: true });
  }
  // Clicking a month-strip cell scrolls the board horizontally to that month,
  // instead of requiring a manual scroll left/right to find it.
  document.getElementById('month-strip')?.addEventListener('click', (e) => {
    if (stripSuppressClick) { stripSuppressClick = false; return; } // (the mouse-up that ended a drag-select)
    const cell = e.target.closest('.month-strip-cell');
    if (cell && (e.ctrlKey || e.metaKey)) { // Ctrl/Cmd-click: add / remove this month
      const id = cell.dataset.monthId;
      if (stripSel.has(id)) stripSel.delete(id); else stripSel.add(id);
      stripAnchor = id; applyStripSelection(); return;
    }
    if (cell && e.shiftKey) { // Shift-click: everything from the last-picked month to this one
      setStripRange(stripAnchor || cell.dataset.monthId, cell.dataset.monthId, null); return;
    }
    clearStripSelection();
    if (!cell) return;
    const monthEl = board.querySelector(`.month[data-id="${cell.dataset.monthId}"]`);
    // The strip is showing the UNFILTERED totals (button pinned): a month click comes off the filters and goes to that month -- the same as
    // clicking its title while filtered (filters off with the month held where it is, then the board glides to it).
    if (monthEl && stripAllPinned && anyFilterOn()) {
      window.SupplementBoard.clearFilters(monthEl.dataset.id);
      scrollElementIntoBoardView(monthEl);
      return;
    }
    // Showing the FILTERED totals: just navigate, the filters stay (a month with no column on the board has nothing to go to)
    if (cell.classList.contains('is-nocol')) return;
    if (!monthEl || monthEl.classList.contains('search-hide')) return;
    scrollElementIntoBoardView(monthEl);
  });
  // Clicking a month's title while a filter is on clears every filter AND goes to that month: the filters come off with
  // the month held exactly where it is (the months around it appear without anything sliding), then the board glides
  // to put it at the leading edge -- and it becomes the "current" month in the strip.
  // NOT filtered: clicking an order's name filters the board to every order with that name, exactly as if it had been typed into the
  // header Search box (the same thing clicking an item's name does). Month titles do nothing here.
  board.addEventListener('click', (e) => {
    const t = e.target.closest('.month-title .mname, .month-title .msub, .ship-name:not([contenteditable])');
    if (!t) return;
    if (!anyFilterOn()) {
      if (!t.matches('.ship-name')) return;
      const name = (t.textContent || '').trim();
      const input = document.getElementById('global-search-input');
      if (!name || !input) return;
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const monthEl = t.closest('.month');
    if (!monthEl) return;
    window.SupplementBoard.clearFilters(monthEl.dataset.id);
    // (an order's title goes to THAT order, not just its month)
    scrollElementIntoBoardView(t.matches('.ship-name') ? (t.closest('.shipment') || monthEl) : monthEl);
  });
  board.addEventListener('mouseover', (e) => {
    const n = e.target.closest && e.target.closest('.ship-name:not([contenteditable])');
    if (!n) return;
    const tip = anyFilterOn() ? 'Clear the filters and go to this order' : 'Filter to every order named "' + (n.textContent || '').trim() + '" \u2014 right-click to rename';
    if (n.title !== tip) n.title = tip;
  });
  (function initStripSelect() {
    const strip = stripEl();
    if (!strip) return;
    strip.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.shiftKey) return;
      const start = e.target.closest('.month-strip-cell');
      if (!start) return;
      const startId = start.dataset.monthId, additive = e.ctrlKey || e.metaKey;
      const base = additive ? new Set(stripSel) : null;
      let dragging = false;
      const move = (ev) => {
        const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.month-strip-cell');
        if (!under) return;
        if (!dragging && under.dataset.monthId === startId) return; // (still inside the cell it began on: just a click)
        dragging = true; stripAnchor = startId;
        setStripRange(startId, under.dataset.monthId, base);
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        if (dragging) { stripSuppressClick = true; setTimeout(() => { stripSuppressClick = false; }, 0); }
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    strip.addEventListener('scroll', positionStripPop, { passive: true });
    window.addEventListener('resize', positionStripPop);
    document.addEventListener('mousedown', (e) => {
      if (!stripSel.size || e.target.closest('#month-strip, #strip-sel-pop')) return;
      clearStripSelection();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !stripSel.size || e.__escBlurred) return; // (a press that only let go of a field is spent: see the Esc handler by the search box)
      const ae = document.activeElement;
      if (ae && ae.matches && ae.matches('input, textarea, [contenteditable]')) return;
      clearStripSelection();
    });
  })();
  (function initUnfilteredBtn() {
    const btn = document.getElementById('unfiltered-btn');
    if (!btn) return;
    btn.addEventListener('mouseenter', () => { stripAllPeek = true; updateMonthStrip(); });
    btn.addEventListener('mouseleave', () => { stripAllPeek = false; updateMonthStrip(); });
    btn.addEventListener('click', () => { stripAllPinned = !stripAllPinned; updateMonthStrip(); });
  })();
  window.SBoard.recalc = recalcAll;

  // ── Recurring ghost card helpers ──────────────────────────────────────────

  // The card element of an id. `board.querySelector('.card[data-id=...]')` scans every card on the board, and the boot-time loops over
  // the recurring items (syncGhosts, cleanupAndPromote ...) asked for it thousands of times (~0.5 s on a 780-card board). The index is
  // only a hint and is checked on every use: an element that left the board (a re-render, a delete) falls through to the scan, and an id
  // the index has never seen (a card added since it was built) is found by the scan and remembered. Where a card sits is always read
  // from the element itself, so a drag needs no invalidation.
  let cardElIndex = null;
  function cardElById(id) {
    if (!cardElIndex) {
      cardElIndex = new Map();
      board.querySelectorAll('.card[data-id]').forEach((el) => { if (!cardElIndex.has(el.dataset.id)) cardElIndex.set(el.dataset.id, el); });
    }
    let el = cardElIndex.get(id);
    if (el && el.isConnected && board.contains(el)) return el;
    el = board.querySelector(`.card[data-id="${id}"]`);
    if (el) cardElIndex.set(id, el); else cardElIndex.delete(id);
    return el;
  }

  // Find which month index and shipment a card lives in.
  // Uses DOM when rendered (accurate after drags), falls back to structure.
  function findCardLocation(cardId) {
    if (board.querySelector('.month')) {
      const cardEl = cardElById(cardId);
      if (cardEl) {
        const monthEl  = cardEl.closest('.month');
        const shipEl   = cardEl.closest('.shipment');
        // #board's direct children are exclusively .month elements (see
        // render()), so a plain sibling-position lookup gives the same
        // index as board.querySelectorAll('.month').indexOf(monthEl) did,
        // without that query's own subtree walk + class match -- this ran
        // once per card in loops over every recurring item (syncGhosts,
        // cleanupAndPromote, promoteFirstGhost), so the saved work compounds.
        const monthIdx = monthEl ? [...monthEl.parentNode.children].indexOf(monthEl) : -1;
        return { monthIdx, shipId: shipEl ? shipEl.dataset.id : null };
      }
    }
    for (let mi = 0; mi < structure.length; mi++) {
      for (const b of structure[mi].blocks) {
        if (b.type === 'card' && b.id === cardId) return { monthIdx: mi, shipId: null };
        if (b.type === 'shipment' && b.cards.includes(cardId)) return { monthIdx: mi, shipId: b.id };
      }
    }
    return { monthIdx: -1, shipId: null };
  }

  // Whose Autoship link/date does this card show? A recurring ghost mirrors its
  // root -- but a card in a COMPLETED (Ordered/Entered/Received) order is a real
  // placed record with a date of its own, editable like any other's (see
  // openAutoshipCalFor / the card menu, which both let a locked card be edited).
  // Reading the root's date for it anyway meant an edit was saved on the card
  // while the screen kept showing the root's, so "nothing changed". Two kinds of
  // completed card still carry ghostOf (see promoteFirstGhost):
  //  - a FORMER ROOT (in or before the month of the card it now points at): the
  //    series moved on to a later card, so this one's own date is its real one,
  //    and the successor's is not;
  //  - a LATER ghost that was placed: its stored date starts out as a snapshot of
  //    the root's, which displays as the root's date projected forward -- so it
  //    keeps showing that until it has been changed to something else.
  // `locked` can be passed in by a caller that already knows (updateCard does).
  function cardOwnsAutoship(id, c, locked) {
    if (!c || !c.ghostOf) return false;
    if (locked === undefined) locked = isCardLocked(id);
    if (!locked) return false;
    const root = STATE.cardData[c.ghostOf];
    if (!root) return true;
    const { monthIdx: gMi } = findCardLocation(id);
    const { monthIdx: rMi } = findCardLocation(c.ghostOf);
    if (gMi >= 0 && rMi >= 0 && gMi <= rMi) return true;
    return !!c.autoshipNextDate && c.autoshipNextDate !== root.autoshipNextDate;
  }
  // The record whose link/date a card displays (see cardOwnsAutoship)
  function autoshipSourceOf(id, c) {
    return c.ghostOf && !cardOwnsAutoship(id, c) ? (STATE.cardData[c.ghostOf] || c) : c;
  }

  // Is this card sitting in a shipment that's been staged (Ordered/Entered/
  // Received)? Used to tell a real placed order apart from a projection that
  // merely shares its ghostOf linkage — see cardHTML's isGhost and the
  // recurring-series reconciliation functions below.
  function isCardLocked(cardId) {
    const { shipId } = findCardLocation(cardId);
    return !!(shipId && STATE.shipmentData[shipId]?.stage);
  }

  // Re-render one card from current STATE and swap it in place. Safe because
  // every board listener is delegated on `board` itself (see the click/input/
  // keydown handlers below), not bound per-card, so replacing the node loses
  // nothing. Used after changes (like promoting/demoting a recurring root)
  // that touch several of cardHTML's derived attributes at once, where
  // patching each one by hand would be easy to get subtly wrong.
  function refreshCardDom(id) {
    const oldEl = cardElById(id);
    if (!oldEl) return;
    oldEl.replaceWith(el(cardHTML(id)));
  }

  // Renaming a shipment that holds a recurring series' root (or one of its
  // ghosts) used to only ever change that one month -- syncGhosts links a
  // ghost card back to its root via c.ghostOf, but a ghost SHIPMENT is only
  // ever matched/created by NAME (see findShipByName above), with no
  // persistent link back to the shipment that spawned it. So editing the
  // name later had nothing to propagate through: every other month's
  // shipment just kept whatever name it was originally created with. Walks
  // the OTHER direction instead -- from the cards actually inside the
  // shipment that was just renamed, out to every card in the same
  // recurring series (root + every ghost, via ghostOf), and renames
  // WHATEVER shipment each of those currently lives in to match. Runs on
  // blur (see the .ship-name case in the contenteditable blur handler),
  // not on every keystroke, so mid-type edits don't flicker other months'
  // DOM while still being typed.
  function propagateShipmentRename(shipNameEl) {
    const shipEl = shipNameEl.closest('.shipment');
    if (!shipEl) return;
    const newName = shipNameEl.textContent;
    const rootIds = new Set();
    shipEl.querySelectorAll(':scope .ship-body > .card[data-id]').forEach((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c) return;
      if (c.ghostOf) rootIds.add(c.ghostOf);
      else if (c.recur) rootIds.add(cardEl.dataset.id);
    });
    if (!rootIds.size) return; // nothing recurring in here -- no other month to touch
    const renamedShipIds = new Set([shipEl.dataset.id]);
    Object.keys(STATE.cardData).forEach((id) => {
      const c = STATE.cardData[id];
      if (!c) return;
      const isFamily = rootIds.has(id) || (c.ghostOf && rootIds.has(c.ghostOf));
      if (!isFamily) return;
      const memberEl = cardElById(id);
      const memberShipEl = memberEl?.closest('.shipment');
      if (!memberShipEl || renamedShipIds.has(memberShipEl.dataset.id)) return;
      renamedShipIds.add(memberShipEl.dataset.id);
      (STATE.shipmentData[memberShipEl.dataset.id] || (STATE.shipmentData[memberShipEl.dataset.id] = {})).name = newName;
      const nmEl = memberShipEl.querySelector('.ship-name');
      if (nmEl) nmEl.textContent = newName;
    });
  }

  // An item with Autoship details (a link, a date or a Repeats Every) in an order that has an Autoship date takes that date as its
  // own and cannot be given another: the order's is what the merchant delivers on. Items without Autoship details are left alone.
  const hasAutoshipDetails = (c) => !!(c && (c.autoshipLink || c.autoshipNextDate || c.autoshipEvery));
  function shipAutoshipDateOf(cardEl) {
    const sh = cardEl && cardEl.closest && cardEl.closest('.shipment'), s = sh && STATE.shipmentData[sh.dataset.id];
    return (s && s.autoshipNextDate) || '';
  }
  function syncItemDatesFromShip(shipEl) {
    const s = shipEl && STATE.shipmentData[shipEl.dataset.id], d = s && s.autoshipNextDate;
    if (!d) return;
    shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]').forEach((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c || c.ghostOf || c.name === '__divider__' || !hasAutoshipDetails(c) || c.autoshipNextDate === d) return;
      c.autoshipNextDate = d; cardEl.dataset.autoshipNext = d;
    });
  }

  // Saving a shipment's own Autoship date (see saveShipAutoship) assumes
  // monthly recurrence -- same "future instances get the updated date"
  // treatment an item's own recurring ghosts already get (see syncGhosts'
  // autoshipNextDate copy + updateCard's per-ghost month-offset projection),
  // just pushed to STORAGE here instead of computed at render time, since
  // there's no persistent ghost-shipment-to-root link the way ghost CARDS
  // have via c.ghostOf -- shipments are only ever matched by name. Reuses
  // propagateShipmentRename's exact "family" walk (out from this
  // shipment's own recurring root/ghost cards, to every OTHER shipment
  // holding a card in that same family) so it only touches shipments that
  // are genuinely later instances of THIS recurring series, not some
  // unrelated shipment that coincidentally shares a name. A shipment with
  // no recurring items in it has no "future instances" at all -- nothing
  // to push to, same restriction the rename propagation already has.
  function propagateShipmentAutoship(shipEl, link, nextDate, every) {
    const rootIds = new Set();
    shipEl.querySelectorAll(':scope .ship-body > .card[data-id]').forEach((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      if (!c) return;
      if (c.ghostOf) rootIds.add(c.ghostOf);
      else if (c.recur) rootIds.add(cardEl.dataset.id);
    });
    if (!rootIds.size) return;
    const srcMonthEl = shipEl.closest('.month');
    if (!srcMonthEl) return;
    const srcMonthIdx = [...srcMonthEl.parentNode.children].indexOf(srcMonthEl);
    const baseDate = nextDate ? SB.parseDate(nextDate) : null;
    const famRecur = [...rootIds].map((rid) => Number(STATE.cardData[rid] && STATE.cardData[rid].recur)).find((n) => n > 0) || 0;
    const touchedShipIds = new Set([shipEl.dataset.id]);
    Object.keys(STATE.cardData).forEach((id) => {
      const c = STATE.cardData[id];
      if (!c) return;
      const isFamily = rootIds.has(id) || (c.ghostOf && rootIds.has(c.ghostOf));
      if (!isFamily) return;
      const memberEl = cardElById(id);
      const memberShipEl = memberEl?.closest('.shipment');
      if (!memberShipEl || touchedShipIds.has(memberShipEl.dataset.id)) return;
      const memberMonthEl = memberShipEl.closest('.month');
      if (!memberMonthEl) return;
      const memberMonthIdx = [...memberMonthEl.parentNode.children].indexOf(memberMonthEl);
      if (memberMonthIdx <= srcMonthIdx) return; // only future instances, never past ones
      touchedShipIds.add(memberShipEl.dataset.id);
      const offset = monthShift(srcMonthIdx, memberMonthIdx);
      const projected = baseDate ? autoshipProject(baseDate, every, offset, famRecur) : null;
      const projectedDate = projected ? toISODate(projected) : '';
      const sd = STATE.shipmentData[memberShipEl.dataset.id] || (STATE.shipmentData[memberShipEl.dataset.id] = {});
      sd.autoshipLink = link;
      sd.autoshipEvery = every >= 1 ? every : null;
      sd.autoshipNextDate = projectedDate;
      sd.autoshipApproved = ''; // a projected future date never inherits an approval
      memberShipEl.dataset.autoshipLink = link || '';
      memberShipEl.dataset.autoshipNext = projectedDate || '';
      syncItemDatesFromShip(memberShipEl);
      updateShipAutoship(memberShipEl);
    });
  }

  // Shared by the card's "Move to" / "Copy to" order pickers and the month-count
  // hover summary (both describe a month's orders the same way) -- "Name (qty)" for
  // an empty order, "Name (qty) | $price" once it actually holds something (the | keeps a negative total readable),
  // matching .ship-total's own live-rendered $ text so this never drifts
  // out of sync with what the shipment's own header already shows.
  // A card copied to another month / order is a new item as far as its Price goes: the record the original's Price came from may not be
  // usable there (a stack limited to other months, another merchant), so the link is dropped and the Price is worked out again for
  // where the copy lands (see defaultItemRecord). No record fits: a Price that came from a record is cleared; one typed by hand stays.
  function freshPriceFor(id, shipName, monthEl) {
    const c = STATE.cardData[id]; if (!c) return;
    const wasLinked = c.priceRecordId != null;
    c.priceRecordId = null;
    const monthName = monthEl?.querySelector('.mname')?.textContent.trim() || '';
    const d = window.InventoryWriter?.defaultItemRecord?.(c.name, (shipName || '').trim(), monthName);
    if (d && d.price > 0) { c.price = calcPrice(d.price); c.priceRecordId = Number(d.rec.id); }
    else if (wasLinked) c.price = '';
  }
  // withItems (the Move to / Copy to order pickers): "Name (qty) | $price | First, Second, Third..." -- the first three items, so
  // two orders from the same merchant can be told apart.
  function formatOrderSummary(shipEl, withItems) {
    const name = (shipEl.querySelector('.ship-name')?.textContent || '').trim() || 'Order';
    const cards = [...shipEl.querySelectorAll(':scope .ship-body > .card[data-id]:not(.card--divider)')];
    const qty = cards.length;
    const amt = shipEl.querySelector('.ship-total .amt')?.textContent || '';
    if (!qty) return `${name} (${qty})`;
    let out = `${name} (${qty}) | ${amt}`;
    if (withItems) {
      const names = cards.map((c) => (STATE.cardData[c.dataset.id]?.name || '').trim()).filter(Boolean);
      if (names.length) out += ' | ' + names.slice(0, 3).join(', ') + (names.length > 3 ? '...' : '');
    }
    return out;
  }

  // Reads a shipment's own live-rendered $ total (the same text
  // formatOrderSummary/the header badge show) back into a number, so
  // "largest order first" sorts off exactly what the user sees rather
  // than recomputing it a second way.
  function shipCostValue(shipEl) {
    const t = shipEl.querySelector('.ship-total .amt')?.textContent || '';
    return parseFloat(t.replace(/[^0-9.-]/g, '')) || 0;
  }
  // Used by the month-count hover summary: a month's orders largest to smallest.
  function sortShipsByCostDesc(ships) {
    return [...ships].sort((a, b) => shipCostValue(b) - shipCostValue(a));
  }
  // Used by the "Move to" / "Copy to" order pickers: alphabetical by shipment
  // name (case-insensitive, numbers in natural order), so an order is easy to
  // find in a long list. Equal names keep the month's own order.
  function sortShipsByName(ships) {
    const nameOf = (el) => (el.querySelector('.ship-name')?.textContent || '').trim();
    return [...ships].sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true }));
  }

  // Find the first shipment in a target month whose name matches (case-insensitive).
  // (A completed order -- Ordered / Entered / Received -- is never a match: a recurring series adding its
  // projection to one would put an item in an order that was already placed, with no inventory behind it.)
  function findShipByName(targetMonthIdx, name) {
    const lc = name.trim().toLowerCase();
    // DOM first
    const monthEls = board.querySelectorAll('.month');
    if (monthEls[targetMonthIdx]) {
      let found = null;
      monthEls[targetMonthIdx].querySelectorAll('.month-list > .shipment').forEach(s => {
        if (s.classList.contains('is-locked')) return;
        if (!found && (STATE.shipmentData[s.dataset.id]?.name || '').trim().toLowerCase() === lc) found = s.dataset.id;
      });
      if (found) return found;
    }
    // Fall back to structure
    const m = structure[targetMonthIdx];
    if (!m) return null;
    for (const b of m.blocks) {
      if (b.type === 'shipment' && !STATE.shipmentData[b.id]?.stage && (STATE.shipmentData[b.id]?.name || '').trim().toLowerCase() === lc) return b.id;
    }
    return null;
  }

  // Remove all ghost cards (and their structure refs) for a given source ID.
  // Drop a set of card ids from STATE, the DOM and the structure model.
  function removeCards(ids) {
    const set = ids instanceof Set ? ids : new Set(ids);
    if (!set.size) return;
    set.forEach(id => {
      cardElById(id)?.remove();
      delete STATE.cardData[id];
    });
    for (const m of structure) {
      for (let bi = m.blocks.length - 1; bi >= 0; bi--) {
        const b = m.blocks[bi];
        if (b.type === 'card' && set.has(b.id)) { m.blocks.splice(bi, 1); }
        else if (b.type === 'shipment') { b.cards = b.cards.filter(cid => !set.has(cid)); }
      }
    }
    dropEmptyGhostShipments();
  }

  // A gs_ shipment is auto-created purely to hold ghosts, so once the last one
  // leaves, the empty shell goes too. Shipments the user made are left alone even
  // when empty — there an empty shipment is a deliberate placeholder — and so is
  // any shipment that has been staged.
  // Reads the live DOM, not `structure` -- structure is only a snapshot from
  // the initial load (and ghost-creation's own bookkeeping writes into it),
  // never kept in sync with the many DOM-only moves elsewhere (drag-drop,
  // context-menu Move/Copy to, etc.). Checking structure's stale `b.cards`
  // here previously meant a ghost-shipment that had since gained real cards
  // in the DOM could still read as empty in structure and get deleted --
  // taking those actually-present cards down with it. See the "Clarkia"
  // report: moving a card into a shipment removed 2 cards, not 1, because
  // an unrelated gs_ shipment elsewhere got wiped by this stale check.
  function dropEmptyGhostShipments() {
    board.querySelectorAll('.shipment[data-id^="gs_"]').forEach((shipEl) => {
      const sid = shipEl.dataset.id;
      if (STATE.shipmentData[sid]?.stage) return; // locked = a real placed order, never auto-remove
      if (shipEl.querySelector('.ship-body > .card[data-id]')) return;
      shipEl.remove();
      delete STATE.shipmentData[sid];
    });
  }

  // Ghosts of sourceId that are still pure projections. A locked one is a real
  // placed order (see promoteFirstGhost/reconcileOnUnlock, which keep ghostOf
  // set on a demoted former-root purely to track it for future reconciliation)
  // and must never be swept by projection bookkeeping.
  function unlockedGhostsOf(sourceId) {
    return Object.keys(STATE.cardData).filter(id =>
      STATE.cardData[id]?.ghostOf === sourceId && !isCardLocked(id));
  }

  // Push a field edited on a recurring root out to its still-unlocked ghost
  // projections, so e.g. changing the price or notes on the source is
  // reflected in every future month it hasn't actually been ordered in yet.
  // A locked ghost is a real placed order with its own history and is
  // deliberately left alone (see unlockedGhostsOf).
  function propagateFieldToGhosts(sourceId, field, value) {
    unlockedGhostsOf(sourceId).forEach((gid) => {
      const g = STATE.cardData[gid];
      if (!g) return;
      g[field] = value;
      refreshCardDom(gid);
    });
  }

  // Typing in a recurring root's Notes (or an untracked item's name) pushes the
  // text to its ghosts. Doing that per keystroke re-renders every ghost card --
  // each found by a search of the whole board -- which is the bulk of what a
  // keystroke costs there, for copies sitting in other months that nobody is
  // looking at while typing. So it waits for a short pause instead, and
  // persist() flushes it first, so a save never goes out ahead of it.
  const ghostTextPending = new Map(); // "sourceId|field" -> { sourceId, field, timer }
  function propagateTextSoon(sourceId, field) {
    const key = sourceId + '|' + field;
    clearTimeout(ghostTextPending.get(key)?.timer);
    ghostTextPending.set(key, { sourceId, field, timer: setTimeout(() => flushGhostText(key), 200) });
  }
  // One pending propagation by key, or (no argument) every pending one.
  function flushGhostText(key) {
    if (key === undefined) { [...ghostTextPending.keys()].forEach(flushGhostText); return; }
    const job = ghostTextPending.get(key);
    if (!job) return;
    clearTimeout(job.timer);
    ghostTextPending.delete(key);
    const c = STATE.cardData[job.sourceId];
    if (c && !c.ghostOf && c.recur) propagateFieldToGhosts(job.sourceId, job.field, c[job.field]);
  }

  function cleanGhostsForSource(sourceId) {
    removeCards(unlockedGhostsOf(sourceId));
  }

  // ── Ending a recurring series ──
  // Deleting a projection (one of a root's future ghosts) doesn't punch a hole
  // in the series -- it ends it there: that month and every later one go, the
  // earlier ones stay, and the root's note starts with "Ends after Dec" so
  // there's visible evidence the series was cut short. The note IS the setting
  // (nothing else is stored): syncGhosts reads it back to know where to stop, so
  // deleting that prefix -- or clearing and re-entering "ev N mo" -- puts the
  // series back to recurring indefinitely, and the user can keep typing after it
  // ("Ends after Dec.  Need to figure this one out").
  const MONTH_RE = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
  // Two forms of the same prefix: "Ends after Dec" (the last month it recurs in) or "Ends after 3 times" (how many times it is placed in all:
  // the item itself counts as the first, so 2 = this one and one more, at the interval, then no more). Groups: 1 month, 2 year, 3 count.
  const SERIES_END_RE = new RegExp('^\\s*Ends after (?:' + MONTH_RE + '(?: (\\d{4}))?|(\\d+) times?)(?![A-Za-z])\\.?[\\s\\u00a0]*', 'i');
  // The count form's number, or null (no end, or a date end)
  function seriesEndCount(src) {
    const m = SERIES_END_RE.exec((src && src.notes) || '');
    const n = m && m[3] ? Math.round(Number(m[3])) : NaN;
    return n >= 1 ? n : null;
  }
  const countLabel = (n) => n + (n === 1 ? ' time' : ' times');
  // Month index in the board's own timeline as year*12 + month, or null if unknown.
  // A pseudo-month counts as the real month it stands in for (Black Friday = Dec, Prime Day = Jun).
  function monthOrd(mi) {
    const m = structure[mi];
    return m ? monthTimingOrd(m.name, m.sub) : null;
  }
  // Calendar months from structure[aMi] to structure[bMi] (timing months, so Black Friday -> Prime Day is 6).
  function monthShift(aMi, bMi) {
    const a = monthOrd(aMi), b = monthOrd(bMi);
    return a != null && b != null ? b - a : bMi - aMi;
  }
  // The column a recurring item lands in n months after structure[srcMi]: the real
  // month of that timing -- unless the source itself sits in a pseudo-month, which then
  // prefers the pseudo-month of that timing (Black Friday every 6 months -> Prime Day
  // -> Black Friday, never the plain Jun/Dec). -1 when the board has no such month.
  // A series that lives in the pseudo-months needs its next pseudo-month to exist even
  // when the board hasn't padded that far ahead yet (it only pads ~10 months): Black Friday
  // 2026 every 6 months must reach "Black Friday 2027", not fall back to the plain Dec 2027
  // that happens to be on the board. So create the columns the chain will land in.
  function ensurePseudoTargets(srcMi, n) {
    const src = structure[srcMi], srcOrd = monthOrd(srcMi);
    if (!src || srcOrd == null || !isPseudoName(src.name)) return;
    let lastOrd = -Infinity;
    structure.forEach((m, i) => { const o = monthOrd(i); if (o != null && o > lastOrd) lastOrd = o; });
    for (let off = n; srcOrd + off <= lastOrd; off += n) {
      const want = srcOrd + off;
      const pn = Object.keys(PSEUDO_MONTHS).find((p) => PSEUDO_MONTHS[p].timing === want % 12);
      if (!pn) continue;
      if (!structure.some((m, i) => m.name === pn && monthOrd(i) === want)) ensureMonthEl(Math.floor(want / 12), PSEUDO_MONTHS[pn].after, pn);
    }
  }
  function recurTargetIndex(srcMi, n) {
    const src = structure[srcMi], srcOrd = monthOrd(srcMi);
    if (!src || srcOrd == null) return -1;
    const want = srcOrd + n;
    let normal = -1, pseudo = -1;
    structure.forEach((m, i) => {
      if (monthOrd(i) !== want) return;
      if (isPseudoName(m.name)) pseudo = i; else normal = i;
    });
    return isPseudoName(src.name) && pseudo >= 0 ? pseudo : normal;
  }
  // Where the root's note says the series stops (a monthOrd), or null for "no end".
  // With no year ("Ends after Dec") it's the first such month on or after the root's; "Ends after N times" is the Nth occurrence.
  function seriesEndOrd(src, srcOrd) {
    const m = SERIES_END_RE.exec(src.notes || '');
    if (!m) return null;
    if (m[3]) { // "Ends after N times": the root, then N-1 more at the interval (the interval may change later: the count stays)
      const n = seriesEndCount(src);
      return n == null ? null : srcOrd + (n - 1) * Math.max(1, Math.min(MAX_RECUR_MONTHS, Math.round(Number(src.recur)) || 1));
    }
    const mon = MONTH_NAMES.findIndex((n) => n.toLowerCase() === m[1].toLowerCase());
    if (mon < 0) return null;
    return m[2] ? Number(m[2]) * 12 + mon : srcOrd + ((mon - (srcOrd % 12) + 12) % 12);
  }
  // A note with its "Ends after ..." prefix (and the ".  " after it) taken off.
  const stripSeriesEnd = (text) => String(text || '').replace(SERIES_END_RE, '');
  // The same note with the prefix set to `label` ("Dec"), or removed for no label.
  function withSeriesEnd(text, label) {
    const rest = stripSeriesEnd(text);
    return label ? 'Ends after ' + label + (rest.trim() ? '.  ' + rest : '') : rest;
  }
  // Puts a changed note back on a card that is already on screen.
  function showCardNotes(id) {
    const cardEl = cardElById(id);
    if (!cardEl) return;
    const nEl = cardEl.querySelector('.card-notes');
    const text = (STATE.cardData[id] || {}).notes || '';
    if (nEl && nEl.textContent !== text) nEl.textContent = text;
    cardEl.classList.toggle('notes-open', !!text.trim());
  }

  // ── "Add End Date" / the * after "ev N mo": a dialog with a month dropdown ("Continue Through"). The end is the same
  // "Ends after <Mon>" note prefix that deleting a projection writes (see planEndSeries) -- so it is saved with the item's
  // notes, projections stop (or resume) at it, and the series' next live copy inherits it.
  let endOv = null;
  function openSeriesEndDialog(cardId) {
    const clicked = STATE.cardData[cardId];
    if (!clicked) return;
    const rootId = clicked.ghostOf && STATE.cardData[clicked.ghostOf] && !STATE.cardData[clicked.ghostOf].ghostOf ? clicked.ghostOf : cardId;
    const root = STATE.cardData[rootId];
    if (!root || root.ghostOf || !root.recur) return;
    const rootMi = findCardLocation(rootId).monthIdx;
    const rootOrd = rootMi >= 0 ? monthOrd(rootMi) : null;
    if (rootOrd == null) return;
    if (!endOv) {
      endOv = document.createElement('div');
      endOv.id = 'series-end-overlay'; endOv.className = 'scan-overlay'; endOv.style.display = 'none';
      endOv.innerHTML = `
        <div class="scan-modal">
          <div class="scan-modal-head">
            <span>End Date \u2014 <span id="series-end-name"></span></span>
            <button class="scan-close-btn" id="series-end-close">\u00d7</button>
          </div>
          <div class="snm-fields">
            <div class="snm-field full"><label for="series-end-month">Continue Through</label>
              <div class="snm-dd" id="series-end-dd">
                <button type="button" class="snm-dd-btn" id="series-end-month" aria-haspopup="listbox" aria-expanded="false"><span class="snm-dd-val is-empty">Month</span><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5"/></svg></button>
                <div class="snm-dd-list" role="listbox"></div>
              </div>
            </div>
            <div class="se-or">or</div>
            <div class="snm-field full"><label for="series-end-count">End After</label>
              <input id="series-end-count" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="# of times" title="How many times in all it is placed: this item counts as the first, so 2 = this one and one more, at its interval, then no more">
            </div>
          </div>
          <div class="pr-note" id="series-end-hint">Either a last month or a number of times, not both. The item itself counts as the first time (2 = this one and one more).</div>
          <div class="scan-status-msg" id="series-end-msg"></div>
          <div class="snm-footer">
            <button class="autoship-clear-btn" id="series-end-clear" style="display:none">Clear End Date</button>
            <button class="snm-cancel" id="series-end-cancel">Cancel</button>
            <button class="snm-confirm" id="series-end-save">Save</button>
          </div>
        </div>`;
      document.body.appendChild(endOv);
    }
    const dd = endOv.querySelector('#series-end-dd'), btn = endOv.querySelector('#series-end-month'), list = dd.querySelector('.snm-dd-list');
    const curCount = seriesEndCount(root);
    const cur = curCount == null ? seriesEndOrd(root, rootOrd) : null; // (a date end: the count form fills the other field)
    const countInp = endOv.querySelector('#series-end-count');
    countInp.value = curCount != null ? String(curCount) : '';
    // Every month from the item's own one on, with Black Friday / Prime Day right after the month they follow. A pseudo-month
    // ends the series at the real month it stands in for (Black Friday = Dec), so picking it stores that month.
    const rootPseudo = findCardLocation(rootId).monthIdx >= 0 ? structure[rootMi].name : '';
    const yy = (o) => String(Math.floor(o / 12)).slice(-2);
    const opts = [];
    for (let o = rootOrd; o <= rootOrd + MAX_RECUR_MONTHS; o++) {
      opts.push({ key: 'r' + o, ord: o, text: MONTH_NAMES[o % 12] + " '" + yy(o) });
      const year = Math.floor(o / 12), mIdx = o % 12;
      pseudoNamesAfter(mIdx).forEach((pn) => {
        const po = year * 12 + PSEUDO_MONTHS[pn].timing;
        if (po >= rootOrd && po <= rootOrd + MAX_RECUR_MONTHS) opts.push({ key: 'p' + po + pn, ord: po, text: pn + " '" + yy(po), pseudo: true });
      });
    }
    if (cur != null && !opts.some((x) => x.ord === cur)) opts.push({ key: 'r' + cur, ord: cur, text: MONTH_NAMES[cur % 12] + " '" + yy(cur) });
    let chosen = null; // the option picked (null = none yet)
    if (cur != null) chosen = (isPseudoName(rootPseudo) ? opts.find((x) => x.pseudo && x.ord === cur && x.text.startsWith(rootPseudo)) : null) || opts.find((x) => !x.pseudo && x.ord === cur) || null;
    list.innerHTML = opts.map((x, i) => `<div class="snm-dd-opt${x.pseudo ? ' is-pseudo' : ''}" role="option" data-i="${i}">${x.text}</div>`).join('');
    let active = -1;
    const optEls = () => [...list.querySelectorAll('.snm-dd-opt')];
    const paint = () => {
      const valEl = btn.querySelector('.snm-dd-val');
      valEl.textContent = chosen ? chosen.text : 'Month';
      valEl.classList.toggle('is-empty', !chosen);
      optEls().forEach((e, i) => { e.classList.toggle('is-selected', !!chosen && opts[i] === chosen); e.classList.toggle('is-active', i === active); });
    };
    const isOpen = () => dd.classList.contains('open');
    const closeList = () => { dd.classList.remove('open', 'flip'); btn.setAttribute('aria-expanded', 'false'); };
    const openList = () => {
      dd.classList.remove('flip'); dd.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
      // opens DOWN unless there is clearly no room below and more above
      const r = btn.getBoundingClientRect(), need = Math.min(240, list.scrollHeight) + 8;
      if (window.innerHeight - r.bottom < need && r.top > window.innerHeight - r.bottom) dd.classList.add('flip');
      active = chosen ? opts.indexOf(chosen) : 0;
      paint();
      const a = optEls()[active]; if (a) list.scrollTop = Math.max(0, a.offsetTop - list.clientHeight / 2 + a.offsetHeight / 2);
    };
    const choose = (i) => { chosen = opts[i] || null; active = i; if (chosen) countInp.value = ''; closeList(); paint(); btn.focus(); }; // (either / or: a month clears the count)
    // ...and a number clears the month. Digits only.
    countInp.oninput = () => {
      const d = countInp.value.replace(/\D/g, '').slice(0, 2);
      if (d !== countInp.value) countInp.value = d;
      if (d) { chosen = null; paint(); }
      endOv.querySelector('#series-end-msg').textContent = '';
    };
    btn.onclick = () => { if (isOpen()) closeList(); else openList(); };
    list.onmousedown = (e) => e.preventDefault(); // (keeps the focus on the button)
    list.onclick = (e) => { const o = e.target.closest('.snm-dd-opt'); if (o) choose(Number(o.dataset.i)); };
    btn.onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen()) { openList(); return; }
        active = Math.max(0, Math.min(opts.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
        paint(); const a = optEls()[active]; if (a) a.scrollIntoView({ block: 'nearest' });
      } else if ((e.key === 'Enter' || e.key === ' ') && isOpen()) { e.preventDefault(); e.stopPropagation(); choose(active); }
      else if (e.key === ' ') { e.preventDefault(); openList(); }
      else if (e.key === 'Escape' && isOpen()) { e.preventDefault(); e.stopPropagation(); closeList(); }
    };
    closeList(); paint();
    endOv.querySelector('#series-end-name').textContent = root.name || 'Item';
    endOv.querySelector('#series-end-clear').style.display = cur != null || curCount != null ? '' : 'none';
    endOv.querySelector('#series-end-msg').textContent = '';
    endOv.style.display = 'flex';
    const close = () => { endOv.style.display = 'none'; document.removeEventListener('keydown', onKey); };
    const apply = (label) => {
      const r = STATE.cardData[rootId];
      if (!r) return close();
      r.notes = withSeriesEnd(r.notes, label);
      showCardNotes(rootId);
      propagateFieldToGhosts(rootId, 'notes', r.notes); // the projections still ahead carry it too
      syncGhosts(rootId);                               // and any past the new end go (or the ones it now allows appear)
      persist();
      close();
    };
    const onSave = () => {
      const msg = endOv.querySelector('#series-end-msg');
      if (countInp.value.trim() !== '') {
        const n = Number(countInp.value.trim());
        if (!Number.isInteger(n) || n < 1 || n > MAX_RECUR_MONTHS) { msg.textContent = 'Enter a whole number of times, 1 to ' + MAX_RECUR_MONTHS + '.'; return; }
        apply(countLabel(n)); // ("Ends after 3 times")
        return;
      }
      if (!chosen) { msg.textContent = 'Pick the last month this item should recur in, or how many times.'; return; }
      const o = chosen.ord;
      apply(MONTH_NAMES[o % 12] + (o - rootOrd >= 12 ? ' ' + Math.floor(o / 12) : '')); // (a year only when "Dec" alone would be ambiguous)
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { if (isOpen()) closeList(); else close(); }
      else if (e.key === 'Enter' && (e.target.tagName !== 'BUTTON' || e.target.id === 'series-end-month')) { e.preventDefault(); onSave(); }
    };
    const bind = (id, fn) => { const b = endOv.querySelector(id); b.onclick = fn; };
    bind('#series-end-close', close); bind('#series-end-cancel', close); bind('#series-end-save', onSave); bind('#series-end-clear', () => apply(''));
    endOv.onclick = (e) => { if (e.target === endOv) close(); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => (curCount != null ? countInp : btn).focus(), 50);
  }

  // What deleting this projection would do, or null when it isn't a pure
  // projection (a real placed order, or no longer linked to a live root).
  function planEndSeries(ghostId) {
    const g = STATE.cardData[ghostId];
    if (!g || !g.ghostOf || isCardLocked(ghostId)) return null;
    const rootId = g.ghostOf, root = STATE.cardData[rootId];
    if (!root || root.ghostOf) return null;
    const gMi = findCardLocation(ghostId).monthIdx, rootMi = findCardLocation(rootId).monthIdx;
    if (gMi < 0 || rootMi < 0 || gMi <= rootMi) return null;
    const doomed = unlockedGhostsOf(rootId).filter((id) => findCardLocation(id).monthIdx >= gMi);
    // The last occurrence that survives: the root, or a placed (locked) one that
    // came after it, or an earlier unplaced projection.
    let lastMi = rootMi;
    Object.keys(STATE.cardData).forEach((id) => {
      if (STATE.cardData[id]?.ghostOf !== rootId) return;
      const mi = findCardLocation(id).monthIdx;
      if (mi < gMi && mi > lastMi) lastMi = mi;
    });
    const last = structure[lastMi];
    const long = (monthOrd(lastMi) ?? 0) - (monthOrd(rootMi) ?? 0) >= 12; // "Dec" alone would be ambiguous
    const label = last ? (isPseudoName(last.name) ? MONTH_NAMES[PSEUDO_MONTHS[last.name].timing] : last.name) + (long ? ' ' + last.sub : '') : '';
    const first = structure[gMi];
    const n = doomed.length;
    return {
      rootId, doomed, label,
      message: `Delete "${root.name}" from ${first ? first.name + ' ' + first.sub : 'this month'} onward (${n} recurring order${n !== 1 ? 's' : ''})?\n\nThe series will end after ${label}. Earlier orders aren't touched.`,
    };
  }
  function applyEndSeries(plan) {
    const root = STATE.cardData[plan.rootId];
    removeCards(plan.doomed);
    if (!root) return;
    root.notes = withSeriesEnd(root.notes, plan.label);
    showCardNotes(plan.rootId);
    propagateFieldToGhosts(plan.rootId, 'notes', root.notes); // the ones still ahead carry it too
  }

  // Shared by the price-sign toggle circle's click and typing "-" directly
  // into the Price field (see the keydown handler below) -- both just flip
  // whichever sign the field currently has. With something already typed,
  // this only touches the raw text (toggling a leading "-") and replays it
  // through the field's own 'input' handler, so evalExpr/ghost-propagation/
  // recalc all run exactly as they would for a real keystroke -- including
  // an expression like "12*3", which flips to "-12*3" and evaluates fine.
  // An empty field has no text to toggle, so it flips the already-committed
  // value directly instead (prepending "-" to "" would still evalExpr to 0,
  // silently swallowing the toggle).
  function unlinkPrice(cardEl) {
    const id = cardEl && cardEl.dataset.id, c = id && STATE.cardData[id];
    if (!c || c.priceRecordId == null) return;
    c.priceRecordId = null; hidePriceTip(true);
    const wrap = cardEl.querySelector('.input-wrap.is-linked');
    if (wrap) { wrap.classList.remove('is-linked'); wrap.removeAttribute('data-act'); wrap.removeAttribute('title'); }
    const inp = cardEl.querySelector('input[data-field="price"]');
    if (inp) { inp.readOnly = false; inp.removeAttribute('tabindex'); inp.removeAttribute('title'); }
    persistSoon();
  }
  // The record's details, in a popover like the Autoship calendar's (not the browser's tooltip), when the pointer rests on a locked
  // Price. They are read when it arrives (the price records may load after the board); a record that has been deleted since lets the
  // Price go. Right-click pins it (see the pin list at the top of the page); Escape, a click or a scroll closes it.
  let priceTip = null, priceTipTimer = null, priceTipFor = null;
  function hidePriceTip(force) {
    clearTimeout(priceTipTimer); priceTipTimer = null;
    if (priceTip && (force || !priceTip._pinned)) { priceTip.remove(); priceTip = null; priceTipFor = null; }
  }
  function showPriceTip(wrap) {
    const card = wrap.closest('.card'), c = card && STATE.cardData[card.dataset.id];
    if (!c || c.priceRecordId == null || !wrap.isConnected) return;
    const info = window.InventoryWriter?.priceRecordInfo?.(c.priceRecordId);
    if (info === null) { unlinkPrice(card); return; }
    if (!info) return;
    if (priceTip && priceTip._pinned) return; // (a pinned one stays until it is clicked away)
    hidePriceTip(true);
    const tip = document.createElement('div');
    tip.className = 'price-tip'; tip.setAttribute('role', 'tooltip');
    tip.innerHTML = '<div class="pt-head"><span class="pt-merchant">' + esc(info.merchant) + '</span>' + (info.type ? '<span class="pt-type">' + esc(info.type) + '</span>' : '') + '</div>'
      + ((info.brand || info.rows.length) ? '<dl class="pt-rows">' + (info.brand ? [['Brand', info.brand]] : []).concat(info.rows).map((r) => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl>' : '')
      + '<div class="pt-foot">Price Record linked. Click the price to unlink it and type your own.</div>';
    document.body.appendChild(tip);
    priceTip = tip; priceTipFor = wrap;
    const r = wrap.getBoundingClientRect(), pr = tip.getBoundingClientRect();
    let left = r.right - pr.width, top = r.bottom + 6;
    left = Math.max(8, Math.min(left, window.innerWidth - pr.width - 8));
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 6);
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  }
  board.addEventListener('pointerover', (e) => {
    const wrap = e.target.closest && e.target.closest('.input-wrap.is-linked');
    if (!wrap || (e.relatedTarget && wrap.contains(e.relatedTarget)) || e.pointerType === 'touch') return;
    clearTimeout(priceTipTimer);
    priceTipTimer = setTimeout(() => showPriceTip(wrap), 140);
  });
  board.addEventListener('pointerout', (e) => {
    const wrap = e.target.closest && e.target.closest('.input-wrap.is-linked');
    if (!wrap || (e.relatedTarget && wrap.contains(e.relatedTarget))) return;
    hidePriceTip(false);
  });
  // Right-click on the locked price pins its popover (opening it first if the pointer has not rested there yet), so it can be inspected;
  // the browser's own menu still opens. A right-button press on the price or the popover never closes it.
  document.addEventListener('contextmenu', (e) => {
    const wrap = e.target.closest && e.target.closest('.input-wrap.is-linked');
    if (!wrap) return;
    if (!priceTip || priceTipFor !== wrap) { if (priceTip && priceTip._pinned) return; showPriceTip(wrap); }
    if (priceTip) { priceTip._pinned = true; priceTip.classList.add('is-pinned'); }
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (!priceTip || priceTip.contains(e.target)) return;
    if (e.button !== 0 && (priceTip._pinned || (priceTipFor && priceTipFor.contains(e.target)))) return;
    hidePriceTip(true);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePriceTip(true); }, true);
  window.addEventListener('scroll', () => hidePriceTip(false), true);
  function togglePriceSign(inp) {
    const raw = inp.value.trim();
    if (raw === '') {
      const cardEl = inp.closest('.card');
      const id = cardEl.dataset.id;
      const c = STATE.cardData[id];
      const newVal = -(c.price || 0);
      c.price = newVal;
      inp.value = newVal === 0 ? '' : fmtPriceField(newVal);
      if (!c.ghostOf && c.recur) propagateFieldToGhosts(id, 'price', newVal);
      recalcAll();
      persistSoon();
      return;
    }
    // Flipping zero's sign is a no-op either way (-0 === 0) but would
    // otherwise leave the field showing the visually odd "-0" -- skip it.
    const evaluated = evalExpr(raw);
    if (!isNaN(evaluated) && evaluated === 0) return;
    inp.value = raw.startsWith('-') ? raw.slice(1) : '-' + raw;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Shared by the card context menu's "Delete" item (formerly the standalone
  // × button in card-end) -- same recurring-ghost confirm/cascade as before.
  function deleteCard(cardEl) {
    const id = cardEl.dataset.id;
    const c = STATE.cardData[id];
    const plan = planEndSeries(id);
    if (plan) {
      if (!confirm(plan.message)) return;
      applyEndSeries(plan);
      recalcAll(); persist();
      return;
    }
    if (c && !c.ghostOf && c.recur) {
      const ghostCount = unlockedGhostsOf(id).length;
      if (ghostCount > 0 && !confirm(`Delete "${c.name}" and its ${ghostCount} recurring ghost${ghostCount !== 1 ? 's' : ''}?`)) return;
      cleanGhostsForSource(id);
    }
    removeCards([id]);
    recalcAll(); persist();
  }

  // "Punt" on ONE recurring item: what a Receive does to its series -- the earliest later copy becomes the live item and
  // this one leaves the board -- without touching Inventory. An "ev 6 mo" item in January is kicked to July.
  function puntCard(cardEl) {
    const id = cardEl.dataset.id, c = STATE.cardData[id];
    if (!c || c.ghostOf || !c.recur || !hasLaterCopy(id)) return;
    promoteFirstGhost(id);
    // (the old root is now a projection of the new one, so the series' own sync may already have dropped it)
    removeCards([id]);
    recalcAll(); persist();
  }
  const hasLaterCopy = (id) => Object.keys(STATE.cardData).some((gid) => STATE.cardData[gid]?.ghostOf === id);

  // Shared by deleteShipment (the context menu's Delete item) and the
  // auto-delete-on-Received automation -- a recurring root living in the
  // shipment has projections scattered across other months as ghosts, which
  // a plain DOM removal here would never touch (they'd survive pointing at
  // an id that's about to stop existing anywhere on the board), so those
  // get cascaded first. recurCards is passed in rather than recomputed
  // since deleteShipment's caller already walked the shipment once to run
  // its own pre-delete confirms.
  function deleteShipmentCascade(shipEl, recurCards) {
    (recurCards || [...shipEl.querySelectorAll('.card[data-id]')].filter((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      return c && !c.ghostOf && c.recur;
    })).forEach((cardEl) => cleanGhostsForSource(cardEl.dataset.id));
    shipEl.remove();
    recalcAll(); persist();
  }

  // ── Merge an order into another order of the same month ──
  // Every item moves to the target (after its own), the source's notes are appended to the target's notes joined by " | ",
  // and the source -- now empty -- is deleted. Reached from the order menu ("Merge into") and by dropping an order on top of
  // another one (which asks first, see dropShipOnOrder).
  const shipNotesText = (shipEl) => (shipEl.querySelector(':scope > .ship-head .ship-notes')?.textContent || '').trim();
  function mergeShipInto(srcEl, targetEl) {
    if (!srcEl || !targetEl || srcEl === targetEl || !srcEl.isConnected || !targetEl.isConnected) return;
    const monthEl = srcEl.closest('.month'), targetMonthEl = targetEl.closest('.month');
    const cards = [...srcEl.querySelectorAll(':scope > .ship-body > .card[data-id]')]
      .filter((c) => (STATE.cardData[c.dataset.id] || {}).name !== '__divider__');
    const body = targetEl.querySelector(':scope > .ship-body');
    cards.forEach((c) => body.appendChild(c));
    const notes = [shipNotesText(targetEl), shipNotesText(srcEl)].filter(Boolean).join(' | ');
    const tData = STATE.shipmentData[targetEl.dataset.id] || (STATE.shipmentData[targetEl.dataset.id] = {});
    tData.notes = notes;
    const notesEl = targetEl.querySelector(':scope > .ship-head .ship-notes');
    if (notesEl) notesEl.textContent = notes;
    targetEl.classList.toggle('notes-open', !!notes);
    targetEl.classList.remove('is-collapsed'); // open, so the merged items are in view
    srcEl.remove();
    cards.forEach((c) => reconcileMovedRecurring(c));
    reapplySearchTo(monthEl);
    if (targetMonthEl !== monthEl) reapplySearchTo(targetMonthEl);
    recalcAll(); persist();
  }
  // "Are you sure?" for a merge made by dragging (placement alone must not merge two orders by accident).
  let mergeOv = null;
  function confirmMerge(srcEl, targetEl) {
    return new Promise((resolve) => {
      if (!mergeOv) {
        mergeOv = document.createElement('div');
        mergeOv.id = 'merge-order-overlay'; mergeOv.className = 'scan-overlay'; mergeOv.style.display = 'none';
        mergeOv.innerHTML = `
          <div class="scan-modal" role="dialog" aria-modal="true" aria-labelledby="merge-order-title">
            <div class="scan-modal-head">
              <span id="merge-order-title">Merge orders?</span>
              <button class="scan-close-btn" id="merge-order-close" aria-label="Cancel">\u00d7</button>
            </div>
            <div class="scan-status-msg" id="merge-order-msg" style="padding:6px 2px 14px;line-height:1.45"></div>
            <div class="snm-footer">
              <button class="snm-cancel" id="merge-order-cancel">Cancel</button>
              <button class="snm-confirm" id="merge-order-ok">Merge</button>
            </div>
          </div>`;
        document.body.appendChild(mergeOv);
      }
      const nm = (s) => (s.querySelector('.ship-name')?.textContent || '').trim() || 'Order';
      const n = [...srcEl.querySelectorAll(':scope > .ship-body > .card[data-id]')].filter((c) => (STATE.cardData[c.dataset.id] || {}).name !== '__divider__').length;
      mergeOv.querySelector('#merge-order-msg').textContent = 'Merge "' + nm(srcEl) + '" (' + n + (n === 1 ? ' item' : ' items') + ') into "' + nm(targetEl) + '"? Its items move into "' + nm(targetEl) + '", its notes are added to that order\'s notes, and "' + nm(srcEl) + '" is deleted.';
      mergeOv.style.display = 'flex';
      const done = (ok) => { mergeOv.style.display = 'none'; document.removeEventListener('keydown', onKey, true); resolve(ok); };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      mergeOv.querySelector('#merge-order-ok').onclick = () => done(true);
      mergeOv.querySelector('#merge-order-cancel').onclick = () => done(false);
      mergeOv.querySelector('#merge-order-close').onclick = () => done(false);
      mergeOv.onclick = (e) => { if (e.target === mergeOv) done(false); };
      document.addEventListener('keydown', onKey, true);
      setTimeout(() => mergeOv.querySelector('#merge-order-ok').focus(), 30);
    });
  }
  // An order let go inside another order's items: it goes back where it came from, and the merge happens only if confirmed.
  let dragHome = null; // where a dragged order started: { parent, next }
  function dropShipOnOrder(evt) {
    const src = evt.item, target = evt.to.closest('.shipment');
    document.querySelectorAll('.merge-target').forEach((n) => n.classList.remove('merge-target'));
    const home = dragHome; dragHome = null;
    if (home && home.parent && home.parent.isConnected) home.parent.insertBefore(src, home.next && home.next.parentNode === home.parent ? home.next : null);
    else evt.from.appendChild(src);
    recalcAll();
    if (!target) return;
    confirmMerge(src, target).then((ok) => { if (ok) mergeShipInto(src, target); });
  }

  // Formerly the standalone × in ship-head -- now the context menu's
  // "Delete" item (see openShipCtxMenu). Same confirms as before: a plain
  // native confirm() on mobile only (desktop never had one), plus a
  // per-recurring-card confirm if deleting would orphan its ghosts.
  function deleteShipment(shipEl) {
    if (window.matchMedia('(pointer: coarse)').matches) {
      const shipName = (STATE.shipmentData[shipEl.dataset.id] || {}).name || 'this order';
      if (!confirm(`Delete "${shipName}" and everything in it?`)) return;
    }
    const recurCards = [...shipEl.querySelectorAll('.card[data-id]')].filter((cardEl) => {
      const c = STATE.cardData[cardEl.dataset.id];
      return c && !c.ghostOf && c.recur;
    });
    for (const cardEl of recurCards) {
      const cid = cardEl.dataset.id;
      const c = STATE.cardData[cid];
      const ghostCount = unlockedGhostsOf(cid).length;
      if (ghostCount > 0 && !confirm(`Delete "${c.name}" and its ${ghostCount} recurring ghost${ghostCount !== 1 ? 's' : ''}?`)) return;
    }
    // A projection in here (a future month's copy of a recurring item) ends its series
    // at this month rather than leaving a gap -- see planEndSeries.
    const plans = [], seen = new Set();
    shipEl.querySelectorAll('.ship-body > .card[data-id]').forEach((cardEl) => {
      const plan = planEndSeries(cardEl.dataset.id);
      if (plan && !seen.has(plan.rootId)) { seen.add(plan.rootId); plans.push(plan); }
    });
    for (const plan of plans) if (!confirm(plan.message)) return;
    plans.forEach(applyEndSeries);
    deleteShipmentCascade(shipEl, recurCards);
  }

  // Generate ghost cards/shipments for a recurring source card.
  // Reconciles rather than rebuilds: a ghost already sitting in a month this
  // source still wants is left alone, so re-running this (on load, or after a
  // promote) neither churns ghost ids nor rewrites the whole board to Turso.
  const MAX_RECUR_MONTHS = 60; // longest "ev N mo" interval
  // A recurring projection ("ghost") that sits inside an order that is already PLACED, but that order's
  // inventory log has no row for it, and whose series' active root is a LATER, not-yet-placed month's:
  // it was never ordered -- a projection can't precede the item it projects -- it got into the
  // completed order afterwards (the series' own sync did, before projections were kept out of placed
  // orders). It would sit in that order's total and run-out math next to the real root, so it is removed.
  // (A placed order's own items always have log rows, so a genuinely placed copy is never touched.)
  function purgeStrayProjections(invMap) {
    const rows = window._INV_LOG_ROWS;
    if (!window._INV_CACHE_OK || !Array.isArray(rows)) return 0;
    const key = (n) => String(n || '').trim().toLowerCase();
    const loggedBy = new Map(); // order id -> Map(item name -> total caps logged for it)
    rows.forEach((r) => {
      if (!r.order_id) return;
      if (!loggedBy.has(r.order_id)) loggedBy.set(r.order_id, new Map());
      const m = loggedBy.get(r.order_id), k = key(r.item);
      m.set(k, (m.get(k) || 0) + (Number(r.amount) || 0));
    });
    const doomed = [];
    board.querySelectorAll('.shipment.is-locked').forEach((shipEl) => {
      const logged = loggedBy.get(shipEl.dataset.id);
      if (!logged) return; // never logged at all (an older order): nothing to judge by
      // per item name: the cards of that name in this order, the caps they should have logged, the caps that were
      const byName = new Map();
      shipEl.querySelectorAll(':scope > .ship-body > .card[data-id]').forEach((cardEl) => {
        const id = cardEl.dataset.id, c = STATE.cardData[id];
        if (!c || c.name === '__divider__') return;
        const k = key(c.name);
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push({ id, c });
      });
      byName.forEach((cards, k) => {
        const bottle = Number((invMap && invMap[k] && invMap[k].bottleSize) || cards[0].c.bottleSize) || 0;
        const have = logged.get(k);
        // candidates: projections (g_ ids) of a later, unplaced root -- earlier than it, which a real projection never is
        const strays = cards.filter(({ id, c }) => {
          if (!id.startsWith('g_') || !c.ghostOf) return false;
          const root = STATE.cardData[c.ghostOf];
          if (!root || root.ghostOf || isCardLocked(c.ghostOf)) return false; // the root must be the series' live, unplaced one
          const gMi = findCardLocation(id).monthIdx, rMi = findCardLocation(c.ghostOf).monthIdx;
          const go = gMi >= 0 ? monthOrd(gMi) : null, ro = rMi >= 0 ? monthOrd(rMi) : null;
          return go != null && ro != null && go < ro;
        });
        if (!strays.length) return;
        if (have == null) { strays.forEach(({ id }) => doomed.push(id)); return; } // no row at all for this item in this order
        if (!(bottle > 0)) return; // can't compare quantities: leave it
        // the item IS logged: keep as many cards as the log covers (real ones first), drop the surplus projections
        let needed = cards.reduce((s, { c }) => s + (Number(c.qty) || 0) * bottle, 0);
        for (const { id } of strays) {
          if (needed <= have + 1e-6) break;
          doomed.push(id);
          needed -= (Number(STATE.cardData[id].qty) || 0) * bottle;
        }
      });
    });
    if (!doomed.length) return 0;
    removeCards(doomed);
    dropEmptyGhostShipments();
    persistSoon();
    return doomed.length;
  }

  function syncGhosts(sourceId, skipRecalc) {
    const src = STATE.cardData[sourceId];
    if (!src || !src.recur || src.recur < 1) { cleanGhostsForSource(sourceId); if (!skipRecalc) recalcAll(); return; }
    // (up to 60 months: an 18-month series was silently saved as 12 when this stopped at 12)
    const N = Math.max(1, Math.min(MAX_RECUR_MONTHS, Math.round(Number(src.recur))));
    { const at = findCardLocation(sourceId).monthIdx; if (at !== -1) ensurePseudoTargets(at, N); } // (may add columns, so the indexes are read after it)
    const { monthIdx: srcMi, shipId: srcShipId } = findCardLocation(sourceId);
    if (srcMi === -1) return;
    const srcShipName = srcShipId ? (STATE.shipmentData[srcShipId]?.name || '').trim() : null;
    const monthEls = Array.from(board.querySelectorAll('.month'));

    // Every remaining month at an N-month interval from the source.
    const wanted = [];
    const srcOrd = monthOrd(srcMi);
    const endOrd = srcOrd == null ? null : seriesEndOrd(src, srcOrd); // "Ends after Dec" in the root's note
    let lastOrd = -Infinity;
    structure.forEach((m, i) => { const o = monthOrd(i); if (o != null && o > lastOrd) lastOrd = o; });
    for (let off = N; srcOrd != null && srcOrd + off <= lastOrd; off += N) {
      if (endOrd != null && srcOrd + off > endOrd) break;
      const ti = recurTargetIndex(srcMi, off);
      if (ti >= 0) wanted.push(ti);
    }
    const wantedSet = new Set(wanted);

    // Keep one existing ghost per wanted month; discard duplicates and strays.
    // Locked ghosts are real placed orders, not projections — never up for
    // renumbering or removal here, regardless of where they now fall relative
    // to "wanted" (see unlockedGhostsOf).
    const kept = new Map();
    const strays = [];
    Object.keys(STATE.cardData).forEach(id => {
      if (STATE.cardData[id]?.ghostOf !== sourceId || isCardLocked(id)) return;
      const { monthIdx } = findCardLocation(id);
      if (wantedSet.has(monthIdx) && !kept.has(monthIdx)) kept.set(monthIdx, id);
      else strays.push(id);
    });
    removeCards(strays);

    // Finds (or creates, "gs_"-prefixed so dropEmptyGhostShipments can clean
    // it up once empty -- see removeCards) the shipment named srcShipName in
    // month tMi, seeding its Autoship date/link from the root's own
    // shipment the same way a brand-new ghost instance already does.
    function ghostShipFor(tMi, tMonth, tMonthEl) {
      let tShipId = srcShipName ? findShipByName(tMi, srcShipName) : null;
      if (!tShipId && srcShipName) {
        tShipId = uid('gs_');
        // Seed the new shipment's own Autoship date from its root's shipment
        // (monthly, same cadence as everything else here -- see
        // propagateShipmentAutoship for the equivalent push when the date is
        // edited AFTER instances already exist; this covers the other
        // direction, a brand new instance appearing after the date was set).
        const srcShipData = srcShipId ? STATE.shipmentData[srcShipId] : null;
        const projectedAt = srcShipData?.autoshipNextDate
          ? autoshipProject(SB.parseDate(srcShipData.autoshipNextDate), srcShipData.autoshipEvery, monthShift(srcMi, tMi), N)
          : null;
        const projectedDate = projectedAt ? toISODate(projectedAt) : '';
        STATE.shipmentData[tShipId] = {
          name: srcShipName, notes: '',
          autoshipLink: srcShipData?.autoshipLink || '',
          autoshipNextDate: projectedDate,
          autoshipEvery: srcShipData?.autoshipEvery || null,
        };
        tMonth.blocks.push({ type: 'shipment', id: tShipId, cards: [] });
        if (tMonthEl) {
          const sEl = el(shipmentHTML({ type: 'shipment', id: tShipId, cards: [] }));
          tMonthEl.querySelector('.month-list').appendChild(sEl);
          makeShipSortable(sEl.querySelector('.ship-body'));
        }
      }
      return tShipId;
    }

    let added = 0;
    let reparented = false;
    let recurFixed = false;
    for (const tMi of wanted) {
      const tMonth = structure[tMi];
      const tMonthEl = monthEls[tMi] || null;
      if (!tMonth) break;

      if (kept.has(tMi)) {
        // An existing projection already covers this month -- but if the
        // root itself has since moved to a different order (e.g. "Neurogan
        // Health" -> "iHerb", by drag or "Move to [Order]"), this ghost is
        // still sitting under the OLD merchant's shipment from whenever it
        // was created, since the loop below only ever ran for months that
        // didn't have a ghost yet. Follow the root: move it into whichever
        // shipment currently matches srcShipName (or out to a loose card if
        // the root itself is loose now), same find-or-create rule a
        // brand-new instance already gets.
        const gId = kept.get(tMi);
        const gEl = tMonthEl?.querySelector(`.card[data-id="${gId}"]`);
        // The ghost's own "ev N mo" is whatever it was created with. Left alone
        // after the root's interval changes it kept showing (and saving) the old
        // one -- and when it became the root (the root's order was placed) the
        // series snapped back to the old spacing.
        const gData = STATE.cardData[gId];
        if (gData && Number(gData.recur) !== N) {
          gData.recur = N;
          recurFixed = true;
          if (gEl) {
            gEl.dataset.recur = String(N);
            const rInp = gEl.querySelector('.recur-ctl-n');
            if (rInp) rInp.value = String(N);
          }
        }
        const curShipEl = gEl?.closest('.shipment') || null;
        const curShipId = curShipEl?.dataset.id || null;
        const curShipName = curShipId ? (STATE.shipmentData[curShipId]?.name || '').trim() : null;
        if (curShipName !== srcShipName) {
          const tShipId = ghostShipFor(tMi, tMonth, tMonthEl);
          if (curShipId) {
            const oldBlock = tMonth.blocks.find((b) => b.type === 'shipment' && b.id === curShipId);
            if (oldBlock) oldBlock.cards = oldBlock.cards.filter((cid) => cid !== gId);
          } else {
            const idx = tMonth.blocks.findIndex((b) => b.type === 'card' && b.id === gId);
            if (idx !== -1) tMonth.blocks.splice(idx, 1);
          }
          if (tShipId) {
            const newBlock = tMonth.blocks.find((b) => b.type === 'shipment' && b.id === tShipId);
            if (newBlock) newBlock.cards.push(gId);
            const shipBody = tMonthEl?.querySelector(`.shipment[data-id="${tShipId}"] .ship-body`);
            if (gEl && shipBody) shipBody.appendChild(gEl);
          } else {
            tMonth.blocks.push({ type: 'card', id: gId });
            if (gEl && tMonthEl) tMonthEl.querySelector('.month-list').appendChild(gEl);
          }
          reparented = true;
          // Same reason the "Move to Order" path already calls this after
          // relocating a card: a search/filter's search-hide state is
          // computed per-card/shipment at the time it's set, and stays
          // stale on anything moved afterward without a fresh pass.
          reapplySearchTo(tMonthEl);
        }
        continue;
      }

      const tShipId = ghostShipFor(tMi, tMonth, tMonthEl);

      // Create ghost card in STATE
      const gId = uid('g_');
      STATE.cardData[gId] = {
        name: src.name, price: src.price, qty: src.qty,
        includeInMonthTotal: src.includeInMonthTotal !== false,
        notes: '', untracked: !!src.untracked,
        dose: src.dose, amount: src.amount, bottleSize: src.bottleSize, loggedOn: src.loggedOn,
        autoshipLink: src.autoshipLink || '', autoshipNextDate: src.autoshipNextDate || '', autoshipEvery: src.autoshipEvery || null,
        ghostOf: sourceId, recur: N,
      };

      // Add to structure + DOM
      if (tShipId) {
        const shipBlock = tMonth.blocks.find(b => b.id === tShipId && b.type === 'shipment');
        if (shipBlock) shipBlock.cards.push(gId);
        if (tMonthEl) {
          const shipBody = tMonthEl.querySelector(`.shipment[data-id="${tShipId}"] .ship-body`);
          if (shipBody) shipBody.appendChild(el(cardHTML(gId)));
        }
      } else {
        tMonth.blocks.push({ type: 'card', id: gId });
        if (tMonthEl) tMonthEl.querySelector('.month-list').appendChild(el(cardHTML(gId)));
      }
      added++;
      // A freshly created ghost (and its shipment, if also new) starts with
      // no search-hide state at all -- correct by accident while nothing's
      // filtered, but under an active search/filter it needs the same pass
      // every other card already got, or it (and a month that had nothing
      // else matching) stays wrongly hidden/shown until something else
      // happens to trigger a refresh.
      if (tMonthEl) reapplySearchTo(tMonthEl);
    }
    if (reparented) dropEmptyGhostShipments();
    if (!skipRecalc) recalcAll();
    // Only save when the ghost set actually changed, so a plain page load that
    // reconciles to the same result doesn't rewrite Turso.
    if (added || strays.length || reparented || recurFixed) persistSoon();
  }

  // On initial load: auto-promote ghosts whose source is already in an ordered shipment.
  function cleanupAndPromote() {
    let pass = true;
    while (pass) {
      pass = false;
      Object.keys(STATE.cardData).forEach(id => {
        const c = STATE.cardData[id];
        if (!c || c.ghostOf || !c.recur) return;
        const { shipId } = findCardLocation(id);
        if (!shipId || !STATE.shipmentData[shipId]?.stage) return;
        const hasGhosts = Object.values(STATE.cardData).some(d => d.ghostOf === id);
        if (hasGhosts) { promoteFirstGhost(id); pass = true; }
      });
    }
  }

  // When a source card's shipment is ordered, promote the earliest ghost to a source.
  function promoteFirstGhost(sourceId) {
    const src = STATE.cardData[sourceId];
    if (!src || !src.recur) return;
    const { monthIdx: sourceMi } = findCardLocation(sourceId);
    let firstId = null, firstMi = Infinity;
    Object.keys(STATE.cardData).forEach(id => {
      const c = STATE.cardData[id];
      if (c?.ghostOf !== sourceId) return;
      const { monthIdx } = findCardLocation(id);
      if (monthIdx >= 0 && monthIdx < firstMi) { firstMi = monthIdx; firstId = id; }
    });
    if (!firstId) return;

    // Advance the promoted ghost's own Autoship date by however many
    // "ev N mo" cycles it sits ahead of the outgoing root -- the same
    // projection updateCard already showed on it as a ghost, now becoming
    // its real, editable value as the new root. Link is unconditional (it
    // needs no date math, and re-syncs from src in case it changed after
    // this ghost was created) -- it used to be gated behind the same
    // `if` as the date shift, which meant a link set on src AFTER this
    // ghost's own creation, with no autoshipNextDate set at promotion
    // time, would silently never carry over at all. The date itself still
    // needs src.autoshipNextDate to compute a shift from; without one,
    // keep whatever this ghost already had rather than blanking it.
    STATE.cardData[firstId].autoshipLink = src.autoshipLink || '';
    // It becomes the series' driver, so it must carry the series' interval and
    // (if the root's note says the series ends) that end too.
    STATE.cardData[firstId].recur = src.recur;
    // "Ends after N times": the outgoing root has used one up, so the new root has N-1 left (whatever it carried as a projection is
    // replaced). The outgoing root keeps its own N, so handing the root role back (an un-ordered order) restores the count.
    const srcCount = seriesEndCount(src);
    if (srcCount != null) STATE.cardData[firstId].notes = withSeriesEnd(STATE.cardData[firstId].notes, countLabel(Math.max(1, srcCount - 1)));
    else if (SERIES_END_RE.test(src.notes || '') && !SERIES_END_RE.test(STATE.cardData[firstId].notes || '')) {
      STATE.cardData[firstId].notes = (src.notes.match(SERIES_END_RE)[0].replace(/[.\s\u00a0]+$/, '')) + (STATE.cardData[firstId].notes ? '.  ' + STATE.cardData[firstId].notes : '');
    }
    STATE.cardData[firstId].autoshipEvery = src.autoshipEvery || null;
    if (sourceMi >= 0 && firstMi > sourceMi && src.autoshipNextDate) {
      const shifted = autoshipProject(SB.parseDate(src.autoshipNextDate), src.autoshipEvery, monthShift(sourceMi, firstMi), src.recur);
      if (shifted) STATE.cardData[firstId].autoshipNextDate = toISODate(shifted);
    }

    // Promote: clear ghostOf on the new root...
    delete STATE.cardData[firstId].ghostOf;
    // ...and point the demoted old root at it instead of leaving ghostOf
    // unset. sourceId is locked (that's why this ran), so isGhost stays
    // false for it and it keeps rendering as the real placed order it is —
    // but this stops it from ever again satisfying "active root" (!ghostOf
    // && recur), which is what let a stale root linger here indefinitely
    // with its own "ev N mo" control, ghosts long since re-parented away
    // from it, quietly implying it was still driving the series. It also
    // keeps sourceId reachable from the series graph, so if this shipment is
    // later un-ordered, reconcileOnUnlock can hand the root role back.
    src.ghostOf = firstId;
    refreshCardDom(sourceId);
    refreshCardDom(firstId);

    // Hand the source's remaining ghosts over to the promoted card instead of
    // deleting and regenerating them: regenerating gave every ghost a new id on
    // each load, which rewrote the whole board to Turso and lost the linkage.
    Object.keys(STATE.cardData).forEach(id => {
      const g = STATE.cardData[id];
      if (!g || g.ghostOf !== sourceId || id === firstId) return;
      g.ghostOf = firstId;
      const gEl = cardElById(id);
      if (gEl) gEl.dataset.ghostOf = firstId;
    });
    if (srcCount != null) propagateFieldToGhosts(firstId, 'notes', STATE.cardData[firstId].notes); // (the projections carry the new count too)
    syncGhosts(firstId);
  }

  // Reverse of promoteFirstGhost, run when a shipment un-locks (Ordered/
  // Entered/Received back to Staged). Any card in it that's still tracked as
  // part of a recurring series (ghostOf set, pointing at the series' current
  // active root) may now be earlier than that root — if so, swap the active
  // role back to this card, matching what the user sees: the current-month
  // occurrence becomes the root again instead of leaving both it and the
  // later occurrence looking like independent roots.
  function reconcileOnUnlock(shipEl) {
    shipEl.querySelectorAll('.ship-body > .card[data-id]').forEach((cEl) => {
      const id = cEl.dataset.id;
      const c = STATE.cardData[id];
      if (!c || !c.ghostOf || !c.recur) return;
      const rootId = c.ghostOf;
      const root = STATE.cardData[rootId];
      // The thing it points at has to actually be the current active root
      // (unset ghostOf of its own) for a swap to make sense.
      if (!root || root.ghostOf) return;
      const { monthIdx: myMi } = findCardLocation(id);
      const { monthIdx: rootMi } = findCardLocation(rootId);
      if (myMi === -1 || rootMi === -1 || myMi >= rootMi) return; // not earlier — nothing to reclaim

      // Swap: this card becomes root, the current root becomes a ghost of it.
      delete c.ghostOf;
      root.ghostOf = id;
      refreshCardDom(id);
      refreshCardDom(rootId);

      // Re-parent every other series member still pointing at the old root.
      Object.keys(STATE.cardData).forEach((otherId) => {
        if (otherId === id || otherId === rootId) return;
        const g = STATE.cardData[otherId];
        if (!g || g.ghostOf !== rootId) return;
        g.ghostOf = id;
        const gEl = cardElById(otherId);
        if (gEl) gEl.dataset.ghostOf = id;
      });
      // an "Ends after N times" series: this card has its own full count back, and the projections (the former root among them) carry it
      if (seriesEndCount(c) != null) propagateFieldToGhosts(id, 'notes', c.notes);
      syncGhosts(id);
    });
  }

  function updateMonthVisibility() {
    const now = SB.today();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth(); // 0-indexed
    board.querySelectorAll('.month').forEach((monthEl) => {
      const name = monthEl.querySelector('.mname')?.textContent.trim() || '';
      const year = parseInt(monthEl.querySelector('.msub')?.textContent.trim(), 10) || 0;
      const isPast = monthSortKey(name, year) < curYear * 12 + curMonth;
      // Empty = no real orders. The list also holds .month-aux blocks (Needs
      // Attention panel, section headers, previews) that don't count -- the
      // panel in particular exists, hidden, in every month, so counting
      // children let every empty PAST month reappear.
      // (a Needs Attention panel with rows in it is content too: a past month stays until those are closed out)
      const isEmpty = ![...monthEl.querySelector('.month-list').children].some((n) => !n.classList.contains('month-aux') || n.classList.contains('warn-box'));
      monthEl.style.display = isPast && isEmpty ? 'none' : '';
    });
  }

  // ── persistence: serialize the DOM to the /api/orders shape and PUT it ──
  function pushItem(items, id, orderId, month, year, blockPos, itemPos, cardEl) {
    const c = STATE.cardData[id] || {};
    // Read recur/ghostOf/autoship from DOM attributes (stamped at render/
    // create time and on every change -- see cardHTML, the recur-ctl-n
    // input handler, saveCardAutoship, and promoteFirstGhost) as the
    // authoritative source -- STATE can drift if cleanGhostsForSource runs
    // async. autoship_link/autoship_next_date used to be read from STATE
    // alone with no such fallback, which is what let a drifted/empty STATE
    // value silently wipe a real saved link on the next save with nothing
    // to catch it -- same treatment as recur/ghostOf now closes that gap.
    // (cardEl is passed in by toApi, which already has it from walking the
    // board -- looking it up here searched the WHOLE board once per card,
    // which made every save quadratic in board size: ~half of a save's time
    // on a board of a few hundred cards.)
    if (!cardEl) cardEl = cardElById(id);
    const domRecur = cardEl && cardEl.dataset.recur ? Number(cardEl.dataset.recur) : null;
    const domGhostOf = cardEl ? (cardEl.dataset.ghostOf || null) : null;
    const domAutoshipLink = cardEl && cardEl.dataset.autoshipLink ? cardEl.dataset.autoshipLink : null;
    const domAutoshipNext = cardEl && cardEl.dataset.autoshipNext ? cardEl.dataset.autoshipNext : null;
    items.push({
      order_item_id: id,
      order_id: orderId,
      month,
      year,
      block_position: blockPos,
      item_position: itemPos,
      supplement: c.name || '',
      // Send null (not 0) for a genuinely blank Price so it round-trips as
      // blank on reload instead of silently becoming a real "0" -- would
      // otherwise flip a quantity-mode withdraw into a deposit after a
      // refresh (see calcQtyCard / fromApi).
      price_per_bottle: (c.price === '' || c.price == null) ? null : (Number(c.price) || 0),
      order_qty_bottles: Number(c.qty) || 0,
      include_in_total: c.includeInMonthTotal ? 1 : 0,
      untracked: c.untracked ? 1 : 0,
      notes: c.notes || '',
      recur: domRecur || c.recur || null,
      recur_source: domGhostOf !== null ? domGhostOf : (c.ghostOf || null),
      autoship_link: domAutoshipLink !== null ? (domAutoshipLink || null) : (c.autoshipLink || null),
      autoship_next_date: domAutoshipNext !== null ? (domAutoshipNext || null) : (c.autoshipNextDate || null),
      autoship_approved: c.autoshipApproved || null,
      autoship_every: c.autoshipEvery >= 1 ? Number(c.autoshipEvery) : null,
      price_record_id: c.priceRecordId == null ? null : Number(c.priceRecordId),
    });
  }
  function toApi() {
    const months = [], orders = [], items = [];
    [...board.querySelectorAll('.month')].forEach((m, mi) => {
      const month = m.querySelector('.mname').textContent.trim();
      const year = parseInt(m.querySelector('.msub').textContent.trim(), 10) || null;
      months.push({
        month,
        year,
        position: mi + 1,
        notes: m.querySelector('.month-notes')?.textContent || '',
      });
      const blocks = [...m.querySelector('.month-list').children]
        .filter((n) => n.classList.contains('shipment') || n.classList.contains('card'))
        .filter((n) => !(CLEAR_EMPTY && n.classList.contains('shipment') && isEmptyOrder(n))); // (positions count only what is saved)
      blocks.forEach((n, bi) => {
        const blockPos = bi + 1;
        if (n.classList.contains('shipment')) {
          const oid = n.dataset.id;
          const s = STATE.shipmentData[oid] || {};
          const stageStatus = s.stage ? (s.stage[0].toUpperCase() + s.stage.slice(1)) : 'Staged';
          // Same dom-first-then-STATE-fallback read as pushItem's own
          // autoship fields, for the same reason: STATE can drift, and this
          // is exactly the class of gap that silently wiped real card
          // Autoship data earlier in this project.
          const domAutoshipLink = n.dataset.autoshipLink ? n.dataset.autoshipLink : null;
          const domAutoshipNext = n.dataset.autoshipNext ? n.dataset.autoshipNext : null;
          orders.push({
            order_id: oid, month, year, merchant: s.name || '', position: blockPos, status: stageStatus, notes: s.notes || '',
            autoship_link: domAutoshipLink !== null ? (domAutoshipLink || null) : (s.autoshipLink || null),
            autoship_next_date: domAutoshipNext !== null ? (domAutoshipNext || null) : (s.autoshipNextDate || null),
            autoship_approved: s.autoshipApproved || null,
            autoship_every: s.autoshipEvery >= 1 ? Number(s.autoshipEvery) : null,
            preemptive: typeof s.preemptive === 'boolean' ? (s.preemptive ? 1 : 0) : null,
            ynab_txn_id: s.ynabTxnId || null,
            ynab_txn: s.ynabTxn ? JSON.stringify(s.ynabTxn) : null,
          });
          [...n.querySelectorAll(':scope .ship-body > .card')].forEach((cardEl, ci) => {
            pushItem(items, cardEl.dataset.id, oid, month, year, blockPos, ci + 1, cardEl);
          });
        } else {
          pushItem(items, n.dataset.id, null, month, year, blockPos, 1, n);
        }
      });
    });
    return { months, orders, items };
  }

  // Saving writes only what CHANGED. This tab remembers what it last knew the
  // database to hold (what it loaded, or what its own previous save left there)
  // and, on every save, sends just the rows that differ -- and for a row that
  // already exists, just the columns that differ. It never re-sends the rest of
  // the board, so a tab showing an old copy can't overwrite what another device
  // did to anything this tab didn't change itself (the whole board used to be
  // rewritten on every edit, which is exactly how a stale tab wiped a phone's
  // edits). Keys: how a row is identified; cols: how each column is compared
  // (t text, i integer, f real, b flag) -- '' and NULL count as the same.
  const SAVE_TABLES = {
    months: { key: ['month', 'year'], cols: { position: 'i', notes: 't' }, id: (r) => r.month + '|' + (r.year == null ? '' : r.year) },
    orders: {
      key: ['order_id'], id: (r) => r.order_id,
      cols: { month: 't', year: 'i', merchant: 't', position: 'i', status: 't', notes: 't', autoship_link: 't', autoship_next_date: 't', autoship_approved: 't', autoship_every: 'i', preemptive: 'i', ynab_txn_id: 't', ynab_txn: 't' },
    },
    items: {
      key: ['order_item_id'], id: (r) => r.order_item_id,
      cols: {
        order_id: 't', month: 't', year: 'i', block_position: 'i', item_position: 'i', supplement: 't', price_per_bottle: 'f', order_qty_bottles: 'f',
        include_in_total: 'b', notes: 't', untracked: 'b', recur: 'i', recur_source: 't', autoship_link: 't', autoship_next_date: 't', autoship_approved: 't', price_record_id: 'i', autoship_every: 'i',
      },
    },
  };
  function canonCell(kind, v) {
    if (kind === 'b') return v ? 1 : 0;
    if (v == null || v === '') return null;
    if (kind === 't') return String(v);
    const n = kind === 'i' ? Math.trunc(Number(v)) : Number(v);
    return Number.isNaN(n) ? null : n;
  }
  // rows -> Map(id -> { c: comparable copy, raw: the row as given })
  function indexRows(spec, rows) {
    const map = new Map();
    for (const raw of rows || []) {
      const c = {};
      for (const k of spec.key) c[k] = canonCell(k === 'year' ? 'i' : 't', raw[k]);
      for (const [col, kind] of Object.entries(spec.cols)) c[col] = canonCell(kind, raw[col]);
      map.set(spec.id(c), { c, raw });
    }
    return map;
  }
  const indexBoard = (data) => Object.fromEntries(Object.entries(SAVE_TABLES).map(([name, spec]) => [name, indexRows(spec, data[name])]));
  // The last state this tab knows the database to hold (null until the board has loaded).
  let serverSnap = null;
  // null when nothing differs from the snapshot
  function diffBoard(snap, cur) {
    const patch = {}; let n = 0;
    for (const [name, spec] of Object.entries(SAVE_TABLES)) {
      const add = [], set = [], del = [];
      const pickKey = (row) => Object.fromEntries(spec.key.map((k) => [k, row[k] == null ? null : row[k]]));
      for (const [id, now] of cur[name]) {
        const was = snap[name].get(id);
        if (!was) { add.push(now.raw); continue; }
        const cols = {};
        for (const col of Object.keys(spec.cols)) if (now.c[col] !== was.c[col]) cols[col] = now.raw[col] === undefined ? null : now.raw[col];
        if (Object.keys(cols).length) set.push({ key: pickKey(now.c), cols });
      }
      for (const [id, was] of snap[name]) if (!cur[name].has(id)) del.push(pickKey(was.c));
      if (add.length || set.length || del.length) { patch[name] = { add, set, del }; n += add.length + set.length + del.length; }
    }
    return n ? patch : null;
  }

  let saveTimer = null;
  let saving = false, saveAgain = false;
  // One save at a time: a second request racing the first could arrive out of
  // order and put an older value back. Anything edited meanwhile is picked up
  // by the next pass (which diffs against whatever the last pass achieved).
  async function persist() {
    flushGhostText(); // pending ghost copies of typed text go out with this save, not after it
    if (sweepEmptiedOrders()) recalcAll(); // (an order whose last item just left)
    // Never touch Turso if the board failed to load (structure would be empty).
    if (!structure || structure.length === 0 || !serverSnap) return;
    if (saving) { saveAgain = true; return; }
    saving = true;
    try { do { saveAgain = false; await saveChanges(); } while (saveAgain); }
    finally { saving = false; }
  }
  async function saveChanges() {
    const raw = toApi();
    const cur = indexBoard(raw);
    const patch = diffBoard(serverSnap, cur);
    if (!patch) return; // nothing differs from what the database already holds
    try {
      const res = await fetch('/api/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      serverSnap = cur; // a failed save leaves this alone, so the next save re-sends everything still unsaved
      clearSaveFailedBanner();
    } catch (e) {
      console.error('Board: save to /api/orders failed —', e.message);
      if (!IS_LOCAL) {
        // A lapsed sign-in (or being offline) shows up as a bare TypeError -- say so
        if (e instanceof TypeError) showSaveFailedBanner();
        else showSaveFailedBanner('Couldn\'t save — the server returned an error (' + e.message + '). Your changes are kept on this page and will be tried again on your next edit; refresh to reload what is actually saved.');
      }
    }
  }
  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 400);
  }

  // ── drag and drop (SortableJS, nested) ──
  // Dragging a recurring root (or a shipment containing one) to a different
  // month changes which months it should be projecting into -- re-run
  // syncGhosts so the ghost set is rebuilt around the card's new position
  // instead of leaving a stale ghost sitting right where the root just
  // landed (or a gap where a ghost used to cover).
  function reconcileMovedRecurring(item) {
    if (!item) return;
    const cards = item.classList.contains('card') ? [item] : [...item.querySelectorAll('.card[data-id]')];
    cards.forEach((cardEl) => {
      if (cardEl.classList.contains('card--ghost')) return;
      const c = STATE.cardData[cardEl.dataset.id];
      if (c && !c.ghostOf && c.recur) syncGhosts(cardEl.dataset.id);
    });
  }
  let multiDrag = null; // { group: [cards], months: Set } while a multi-selection is being dragged
  const COMMON = {
    animation: 160, easing: 'cubic-bezier(.2,.7,.3,1)',
    // select wasn't filtered -- Sortable's touch handling treated a tap on
    // the mobile Status <select> as a potential drag start (it lives inside
    // a draggable .shipment) and called preventDefault on touchstart,
    // swallowing the synthetic click that opens a select's native picker.
    // The tap-fix elsewhere in this file worked around the same class of
    // bug for buttons by firing a manual .click(), but that trick doesn't
    // apply here: calling .click() on a <select> doesn't open its picker in
    // most mobile browsers (only a genuine, untouched user gesture does) --
    // so the real fix is keeping Sortable off it entirely, not reconstructing
    // the click by hand.
    // .card-grip/.ship-grip are real <button>s (menu-openers doubling as
    // the drag handles -- see handle: '.card-grip'/'.block-grip' below), so
    // they'd otherwise get caught by the plain "button" filter here same as
    // any other button. Excluding them specifically keeps the filter's real
    // job (stopping a click on incl-toggle/notes-toggle/etc from
    // accidentally starting a drag) while not disabling dragging via their
    // own designated handle.
    filter: 'input,select,[contenteditable],button:not(.card-grip):not(.ship-grip)',
    preventOnFilter: false,
    ghostClass: 'sb-ghost', chosenClass: 'sb-chosen', dragClass: 'sb-drag',
    // forceFallback: pointer-driven drag clone for consistent cross-browser behavior.
    // fallbackOnBody: false keeps the clone inside the board hierarchy so the
    // compact CSS selectors apply, eliminating the "detailed card" drag artifact.
    // The clone uses position:fixed so overflow:hidden on .shipment doesn't clip it;
    // we additionally toggle .sb-dragging on body during drag to un-clip if needed.
    forceFallback: true, fallbackOnBody: false, swapThreshold: 0.65,
    // Dragging one item of a multi-selection takes the whole selection with it: the badge says how many while
    // dragging, and at the drop the others are placed right after the dragged one, in their old order.
    onChoose: (evt) => {
      multiDrag = null;
      const it = evt.item;
      if (!it || !it.classList.contains('card')) return;
      if (selected.has(it.dataset.id)) {
        const g = selectedCards();
        if (g.length > 1) { multiDrag = { group: g, months: new Set(g.map((c) => c.closest('.month'))) }; it.dataset.multi = String(g.length); }
      } else if (selected.size) clearSelection(); // picking up something that is not selected: back to one item
    },
    onUnchoose: (evt) => { if (evt.item) delete evt.item.dataset.multi; },
    // an order held over another order's items shows that order as the merge target
    onChange: (evt) => {
      if (!evt.item || !evt.item.classList.contains('shipment')) return;
      document.querySelectorAll('.merge-target').forEach((n) => n.classList.remove('merge-target'));
      if (evt.to && evt.to.classList.contains('ship-body')) evt.to.closest('.shipment')?.classList.add('merge-target');
    },
    onStart: (evt) => {
      dragHome = evt && evt.item && evt.item.classList.contains('shipment') ? { parent: evt.item.parentNode, next: evt.item.nextElementSibling } : null;
      document.body.classList.add('sb-dragging');
      snapshotMirrors(); // see resolveMirrorDrop
      // Belt-and-suspenders alongside the sb-dragging check in the grip's
      // own mouseover handler below: kill any dwell-open already ticking
      // and close a menu that happened to be open the instant a drag starts.
      cancelGripHoverOpen();
      closeCtxMenu();
    },
    onEnd: (evt) => {
      if (evt.item) delete evt.item.dataset.multi;
      if (resolveMirrorDrop(evt)) { multiDrag = null; return; } // into / out of / within a preemptive mirror
      document.body.classList.remove('sb-dragging');
      document.querySelectorAll('.merge-target').forEach((n) => n.classList.remove('merge-target'));
      if (evt.item && evt.item.classList.contains('shipment') && evt.to && evt.to.classList.contains('ship-body')) { multiDrag = null; dropShipOnOrder(evt); return; }
      dragHome = null;
      if (multiDrag && multiDrag.group.includes(evt.item)) {
        let anchor = evt.item;
        multiDrag.group.forEach((c) => { if (c === evt.item) return; anchor.after(c); anchor = c; });
        multiDrag.group.forEach((c) => { if (c !== evt.item) reconcileMovedRecurring(c); });
        multiDrag.months.forEach((m) => reapplySearchTo(m));
      }
      multiDrag = null;
      reconcileMovedRecurring(evt.item);
      reapplySearchTo(evt.from?.closest('.month'));
      reapplySearchTo(evt.to?.closest('.month'));
      recalcAll(); persist();
    },
  };
  function makeMonthSortable(listEl) {
    new Sortable(listEl, Object.assign({}, COMMON, {
      // A ghost can be dragged between orders (see makeShipSortable) but
      // never dropped here directly -- that would leave it as a loose,
      // order-less card, which isn't a thing the "Move to [Order]" picker
      // (its own slimmed context menu, see openCardCtxMenu) offers either.
      group: { name: 'sb', pull: true, put: (to, from, drag) => !drag.classList.contains('card--ghost') },
      draggable: '.card:not(.card--ghost), .shipment',
      handle: '.block-grip',
      // Overrides COMMON's plain string filter with a function doing the
      // same job (same three exemptions) plus one more: a locked
      // shipment's own grip needs to stay clickable/hoverable for its menu
      // (Delete has to keep working on an already-placed shipment, same as
      // any other card) while still refusing to actually drag it -- and
      // this list's one Sortable instance governs every shipment AND loose
      // card in the month together, so there's no per-item way to do that
      // except filtering the drag attempt itself, unlike makeShipSortable's
      // list-wide .option('disabled') toggle in applyShipmentStage.
      filter: (evt) => {
        const t = evt.target;
        if (t.closest('input,select,[contenteditable]')) return true;
        if (t.closest('button') && !t.closest('.card-grip,.ship-grip')) return true;
        return false;
      },
    }));
  }
  function makeShipSortable(bodyEl) {
    new Sortable(bodyEl, Object.assign({}, COMMON, {
      group: {
        name: 'sb', pull: true,
        put: (to, from, drag) => {
          if (drag.classList.contains('shipment')) { // an order dropped on top of this one: asks to merge (see dropShipOnOrder)
            const tgt = to.el.closest('.shipment');
            return !!tgt && tgt !== drag && !drag.contains(to.el) && !tgt.classList.contains('is-locked') && !drag.classList.contains('is-locked')
              && !!drag.closest('.month') && realMonthOf(to.el) === realMonthOf(from.el);
          }
          if (!drag.classList.contains('card')) return false;
          // Ghosts can move between orders, but only within the month
          // they're already a projection for -- crossing into a different
          // month's shipment would separate them from the recurring
          // series' own month-by-month projection (see reconcileMovedRecurring).
          if (drag.classList.contains('card--ghost')) {
            return realMonthOf(to.el) === realMonthOf(from.el);
          }
          return true;
        },
      },
      draggable: '.card',
      handle: '.card-grip',
    }));
  }

  // Mobile stage dropdown -- a small custom popup (not a native <select>,
  // see the comment on the button's markup in shipmentHTML for why) that
  // routes through the exact same set-stage click handling as the desktop
  // 3-way toggle (promote/demote, the Received confirm gate, InventoryWriter,
  // persist) rather than a parallel code path, by just clicking the
  // equivalent hidden button. Its own label only updates once
  // applyShipmentStage() runs for real, so a cancelled pick (e.g. the
  // Received confirm dialog) never shows something that didn't happen.
  function openStageMenu(btn) {
    closeCtxMenu();
    const shipEl = btn.closest('.shipment');
    const currentStage = STATE.shipmentData[shipEl.dataset.id]?.stage || '';
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu';
    menu._forBtn = btn; // tags this menu as the hover-openable stage dropdown, see hover handling below
    // "Approved" is derived (see shipAllApproved): picking it approves every item
    // in the order (enabled only if each has an autoship date), picking it while
    // Approved -- or "Status (clear)" -- revokes them; the status follows.
    const approvedNow = shipAllApproved(shipEl);
    const canApprove = shipCanApprove(shipEl);
    ['', 'approved', 'ordered', 'entered', 'received'].forEach((st) => {
      const item = document.createElement('div');
      const active = st === currentStage || (st === 'approved' && approvedNow);
      const disabled = st === 'approved' && !approvedNow && !canApprove;
      item.className = 'ship-ctx-item' + (active ? ' ctx-active' : '') + (disabled ? ' ctx-disabled' : '');
      item.textContent = st ? st[0].toUpperCase() + st.slice(1) : 'Status (clear)';
      if (disabled) item.title = 'Every item needs an Autoship date to approve the whole order';
      item.addEventListener('click', () => {
        if (disabled) return;
        closeCtxMenu();
        if (st === 'approved' || (st === '' && approvedNow && !currentStage)) { toggleShipApproved(shipEl); return; }
        const targetBtn = st
          ? shipEl.querySelector(`.stage-btn[data-stage="${st}"]`)
          : shipEl.querySelector('.stage-btn.active');
        targetBtn?.click();
      });
      menu.appendChild(item);
    });
    const r = btn.getBoundingClientRect();
    menu.style.left = r.left + 'px';
    menu.style.top = (r.bottom + 4) + 'px';
    document.body.appendChild(menu);
    activeCtxMenu = menu;
    requestAnimationFrame(() => {
      const mr = menu.getBoundingClientRect();
      if (mr.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - mr.width - 8) + 'px';
      if (mr.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, r.top - mr.height - 4) + 'px';
    });
  }

  // Same popover chrome as the Status dropdown above (.ship-ctx-menu), just
  // a read-only list of this month's orders instead of choices to click --
  // hovering/tapping the month's own item-count badge (.mcount) shows what
  // formatCardOptionLabel/formatOrderSummary already use for "Move to
  // Order", so the two stay consistent with each other.
  function openMonthOrderSummary(btn) {
    closeCtxMenu();
    const monthEl = btn.closest('.month');
    const ships = sortShipsByCostDesc(monthEl.querySelectorAll(':scope > .month-list > .shipment'));
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu';
    menu._forBtn = btn;
    if (!ships.length) {
      const item = document.createElement('div');
      item.className = 'ship-ctx-item ctx-disabled';
      item.textContent = 'No orders this month';
      menu.appendChild(item);
    } else {
      // Largest order first (see sortShipsByCostDesc). Clicking a row jumps
      // straight to that shipment -- same scrollIntoView pattern
      // jumpToNextOrder already uses for an Inventory item's next order.
      ships.forEach((shipEl) => {
        const item = document.createElement('div');
        item.className = 'ship-ctx-item';
        item.textContent = formatOrderSummary(shipEl);
        item.addEventListener('click', () => {
          closeCtxMenu();
          holdMonthRendered(shipEl.closest('.month'));
          shipEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        menu.appendChild(item);
      });
    }
    const r = btn.getBoundingClientRect();
    menu.style.left = r.left + 'px';
    menu.style.top = (r.bottom + 4) + 'px';
    document.body.appendChild(menu);
    activeCtxMenu = menu;
    requestAnimationFrame(() => {
      const mr = menu.getBoundingClientRect();
      if (mr.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - mr.width - 8) + 'px';
      if (mr.bottom > window.innerHeight - 8) menu.style.top = Math.max(8, r.top - mr.height - 4) + 'px';
    });
  }

  // Hover-to-open for the stage dropdown -- only for mice/trackpads (a
  // touch tap already opens it via the click delegation below; hover events
  // on touch devices are unreliable/synthetic, so this is opt-in per device
  // rather than assumed from the button just being visible). A short close
  // delay lets the pointer travel from the button down into the menu
  // without it vanishing first, same idea as any hover dropdown.
  const HOVER_CAPABLE = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  let stageHoverCloseTimer = null;
  function cancelStageHoverClose() {
    if (stageHoverCloseTimer) { clearTimeout(stageHoverCloseTimer); stageHoverCloseTimer = null; }
  }
  function scheduleStageHoverClose() {
    cancelStageHoverClose();
    stageHoverCloseTimer = setTimeout(() => { if (!(activeCtxMenu && activeCtxMenu._pinned)) closeCtxMenu(); stageHoverCloseTimer = null; }, 200);
  }
  if (HOVER_CAPABLE) {
    board.addEventListener('mouseover', (e) => {
      const btn = e.target.closest('.ship-stage-select');
      if (!btn || (activeCtxMenu && activeCtxMenu._pinned)) return;
      cancelStageHoverClose();
      if (activeCtxMenu && activeCtxMenu._forBtn === btn) return;
      openStageMenu(btn);
    });
    board.addEventListener('mouseout', (e) => {
      const btn = e.target.closest('.ship-stage-select');
      if (!btn || (e.relatedTarget && e.relatedTarget.closest('.ship-ctx-menu'))) return;
      scheduleStageHoverClose();
    });
    document.addEventListener('mouseover', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      cancelStageHoverClose();
    });
    document.addEventListener('mouseout', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      const rt = e.relatedTarget;
      if (rt && (rt.closest('.ship-ctx-menu') === activeCtxMenu || rt === activeCtxMenu._forBtn)) return;
      scheduleStageHoverClose();
    });
  }

  // Hover-to-open for the month's own item-count badge (.mcount) -- same
  // pattern as the stage dropdown above, sharing activeCtxMenu/closeCtxMenu
  // (hovering from one onto the other just swaps which is open). Touch taps
  // it via the click delegation below (see 'open-month-orders').
  let monthCountHoverCloseTimer = null;
  function cancelMonthCountHoverClose() {
    if (monthCountHoverCloseTimer) { clearTimeout(monthCountHoverCloseTimer); monthCountHoverCloseTimer = null; }
  }
  function scheduleMonthCountHoverClose() {
    cancelMonthCountHoverClose();
    monthCountHoverCloseTimer = setTimeout(() => { if (!(activeCtxMenu && activeCtxMenu._pinned)) closeCtxMenu(); monthCountHoverCloseTimer = null; }, 200);
  }
  if (HOVER_CAPABLE) {
    board.addEventListener('mouseover', (e) => {
      const btn = e.target.closest('.mcount');
      if (!btn || (activeCtxMenu && activeCtxMenu._pinned)) return;
      cancelMonthCountHoverClose();
      if (activeCtxMenu && activeCtxMenu._forBtn === btn) return;
      openMonthOrderSummary(btn);
    });
    board.addEventListener('mouseout', (e) => {
      const btn = e.target.closest('.mcount');
      if (!btn || (e.relatedTarget && e.relatedTarget.closest('.ship-ctx-menu'))) return;
      scheduleMonthCountHoverClose();
    });
    document.addEventListener('mouseover', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      cancelMonthCountHoverClose();
    });
    document.addEventListener('mouseout', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      const rt = e.relatedTarget;
      if (rt && (rt.closest('.ship-ctx-menu') === activeCtxMenu || rt === activeCtxMenu._forBtn)) return;
      scheduleMonthCountHoverClose();
    });
  }

  // Hover-to-open for the card-grip button -- same idea as the stage
  // dropdown above (mouse/trackpad only; touch already opens this via
  // initGripTapContextMenu's tap-on-grip further down). Card menus and the
  // stage dropdown share the one activeCtxMenu/closeCtxMenu, so hovering
  // from one onto the other just swaps which is open, same as clicking would.
  let gripHoverCloseTimer = null;
  function cancelGripHoverClose() {
    if (gripHoverCloseTimer) { clearTimeout(gripHoverCloseTimer); gripHoverCloseTimer = null; }
  }
  function scheduleGripHoverClose() {
    cancelGripHoverClose();
    gripHoverCloseTimer = setTimeout(() => { if (!(activeCtxMenu && activeCtxMenu._pinned)) closeCtxMenu(); gripHoverCloseTimer = null; }, 200);
  }
  // Opening on a bare mouseover (like the stage dropdown does) would fire on
  // every drag too -- grabbing the grip to reorder a card starts with the
  // exact same hover. A short dwell delay lets a real drag's near-instant
  // hover-then-mousedown pass through untouched, while a pointer that
  // actually lingers (someone looking for the menu, not about to drag)
  // still opens quickly. mousedown always cancels a pending open outright.
  let gripHoverOpenTimer = null;
  function cancelGripHoverOpen() {
    if (gripHoverOpenTimer) { clearTimeout(gripHoverOpenTimer); gripHoverOpenTimer = null; }
  }
  if (HOVER_CAPABLE) {
    board.addEventListener('mouseover', (e) => {
      // A drag in progress (forceFallback's pointer-driven clone -- see
      // COMMON above) moves the real cursor over the board like any other
      // mouse movement, so it fires genuine mouseover on whatever grip
      // happens to be underneath, even though nothing was actually hovered
      // on purpose. Suppress the dwell-open outright while dragging so the
      // menu can never appear mid-drag no matter whose handle it passes over.
      if (document.body.classList.contains('sb-dragging')) return;
      const grip = e.target.closest('.card-grip, .ship-grip');
      if (!grip || (activeCtxMenu && activeCtxMenu._pinned)) return;
      const isShip = grip.classList.contains('ship-grip');
      const ownerEl = isShip ? grip.closest('.shipment') : grip.closest('.card[data-id]');
      if (!ownerEl) return;
      cancelGripHoverClose();
      if (activeCtxMenu && activeCtxMenu._forBtn === ownerEl) return;
      cancelGripHoverOpen();
      gripHoverOpenTimer = setTimeout(() => {
        gripHoverOpenTimer = null;
        // Re-check at fire time too: a drag can start (mousedown on a
        // different grip, with no mouseout in between to cancel this timer)
        // after the dwell was already scheduled but before it fires.
        if (document.body.classList.contains('sb-dragging')) return;
        const r = grip.getBoundingClientRect();
        const openFn = isShip ? openShipCtxMenu : openCardCtxMenu;
        openFn(ownerEl, { clientX: r.left, clientY: r.bottom + 4, avoidRect: r });
      }, 350);
    });
    board.addEventListener('mouseout', (e) => {
      const grip = e.target.closest('.card-grip, .ship-grip');
      if (!grip || (e.relatedTarget && e.relatedTarget.closest('.ship-ctx-menu'))) return;
      cancelGripHoverOpen();
      scheduleGripHoverClose();
    });
    board.addEventListener('mousedown', (e) => {
      if (e.target.closest('.card-grip, .ship-grip')) cancelGripHoverOpen();
    });
    document.addEventListener('mouseover', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      cancelGripHoverClose();
    });
    document.addEventListener('mouseout', (e) => {
      if (!activeCtxMenu || !activeCtxMenu._forBtn || e.target.closest('.ship-ctx-menu') !== activeCtxMenu) return;
      const rt = e.relatedTarget;
      if (rt && (rt.closest('.ship-ctx-menu') === activeCtxMenu || rt === activeCtxMenu._forBtn)) return;
      scheduleGripHoverClose();
    });
  }

  // Hovering a card's own Autoship date opens the shared calendar popover
  // to pick a NEW date directly, no full modal needed -- clicking still
  // follows the link unchanged (see 'open-autoship-link' above). Ghosts are
  // excluded: their date is a computed projection of the root's, not a
  // value of their own to edit (same restriction "Add/Edit Autoship" in
  // the context menu already applies -- see isGhostCard there).
  let autoshipCalCloseTimer = null;
  function cancelAutoshipCalClose() {
    if (autoshipCalCloseTimer) { clearTimeout(autoshipCalCloseTimer); autoshipCalCloseTimer = null; }
  }
  function scheduleAutoshipCalClose() {
    cancelAutoshipCalClose();
    autoshipCalCloseTimer = setTimeout(() => { autoshipCalCloseTimer = null; if (document.querySelector('.autoship-cal')?._pinned) return; window.closeDatePicker?.(); }, 200);
  }
  // Shared by the hover-open below (mouse/trackpad) and the hold-to-open
  // touch handler further down -- same guard either way: no date shown, a
  // card that's a ghost (whose date is a computed projection of the root's,
  // not a value of its own to edit -- see openAutoshipModal's isGhostCard),
  // or neither a card nor a shipment. A shipment's own date (.ship-autoship-
  // date) has no ghost/root distinction to guard against -- see
  // saveShipAutoship.
  function openAutoshipCalFor(dateEl) {
    if (!dateEl || dateEl.style.display === 'none') return false;
    // Checking dateEl.matches(...) here, not just dateEl.closest('.shipment')
    // truthiness -- a card's own .autoship-date/.autoship-date-badge is
    // ALSO nested inside a .shipment for any card that lives in one (which
    // is most of them), so closest('.shipment[data-id]') alone matched on
    // ancestry regardless of which element was actually hovered/held,
    // silently reading/writing the CONTAINING SHIPMENT's Autoship fields
    // for a card's own date instead of the card's.
    // A Needs-attention date stands for one or more stored records (see the
    // dedupe in computeWarnings) -- edit/clear/approve all of them together so
    // a twin can't be left behind on the old date.
    if (dateEl.matches('.warn-date')) {
      const ts = parseTargets(dateEl.dataset.wtargets);
      const get = (t) => (t.kind === 'ship' ? STATE.shipmentData[t.id] : STATE.cardData[t.id]);
      const save = (t, link, iso) => (t.kind === 'ship'
        ? window.SupplementBoard.saveShipAutoship(t.id, link, iso)
        : window.SupplementBoard.saveCardAutoship(t.id, link, iso));
      const first = ts.length && get(ts[0]);
      if (!first) return false;
      const allApproved = () => ts.every((t) => isAutoshipApproved(get(t)));
      window.openDatePicker({
        anchorEl: dateEl,
        value: first.autoshipNextDate || null,
        onPick: (iso) => ts.forEach((t) => { const d = get(t); if (d) save(t, d.autoshipLink || '', iso); }),
        onClear: () => ts.forEach((t) => save(t, '', '')),
        approval: { approved: allApproved(), onToggle: () => setAutoshipApprovedMany(ts, !allApproved()) },
      });
      return true;
    }
    const shipEl = dateEl.matches('.ship-autoship-date') ? dateEl.closest('.shipment[data-id]') : null;
    if (shipEl) {
      const sId = shipEl.dataset.id;
      const sData = STATE.shipmentData[sId];
      if (!sData) return false;
      window.openDatePicker({
        anchorEl: dateEl,
        value: sData.autoshipNextDate || null,
        onPick: (iso) => window.SupplementBoard.saveShipAutoship(sId, sData.autoshipLink || '', iso),
        onClear: () => window.SupplementBoard.saveShipAutoship(sId, '', ''),
        approval: sData.autoshipNextDate ? {
          approved: isAutoshipApproved(sData),
          onToggle: () => setAutoshipApproved('ship', sId, !isAutoshipApproved(STATE.shipmentData[sId])),
        } : null,
      });
      return true;
    }
    const cardEl = dateEl.closest('.card[data-id]');
    if (!cardEl) return false;
    const cId = cardEl.dataset.id;
    const cData = STATE.cardData[cId];
    if (!cData || (!!cData.ghostOf && !isCardLocked(cId))) return false;
    window.openDatePicker({
      anchorEl: dateEl,
      value: cData.autoshipNextDate || null,
      onPick: (iso) => window.SupplementBoard.saveCardAutoship(cId, cData.autoshipLink || '', iso),
      onClear: () => window.SupplementBoard.saveCardAutoship(cId, '', ''),
      approval: cData.autoshipNextDate ? {
        approved: isAutoshipApproved(cData),
        onToggle: () => setAutoshipApproved('card', cId, !isAutoshipApproved(STATE.cardData[cId])),
      } : null,
    });
    return true;
  }
  if (HOVER_CAPABLE) {
    board.addEventListener('mouseover', (e) => {
      const dateEl = e.target.closest('.autoship-date, .autoship-date-badge, .ship-autoship-date, .warn-date');
      if (!dateEl || document.querySelector('.autoship-cal')?._pinned) return; // (a pinned calendar is not swapped for another date's)
      cancelAutoshipCalClose();
      openAutoshipCalFor(dateEl);
    });
    board.addEventListener('mouseout', (e) => {
      const dateEl = e.target.closest('.autoship-date, .autoship-date-badge, .ship-autoship-date, .warn-date');
      if (!dateEl || (e.relatedTarget && e.relatedTarget.closest('.autoship-cal'))) return;
      scheduleAutoshipCalClose();
    });
    document.addEventListener('mouseover', (e) => {
      if (e.target.closest('.autoship-cal')) cancelAutoshipCalClose();
    });
    document.addEventListener('mouseout', (e) => {
      if (!e.target.closest('.autoship-cal')) return;
      const rt = e.relatedTarget;
      if (rt && rt.closest('.autoship-cal')) return;
      scheduleAutoshipCalClose();
    });
  }

  // Set by initAutoshipHoldToOpen right when a hold actually opens the
  // calendar, checked (and cleared) by the 'open-autoship-link' action
  // handler above -- the authoritative place this gets suppressed,
  // regardless of exactly how the click that follows a touchend reaches it
  // (the browser's own synthetic click, initTapFix's manual reconstruction,
  // or anything else). A bare timeout is also set as a safety net in case
  // no click ever arrives to consume it, so a stray hold can't leave it
  // stuck suppressing some LATER, unrelated tap on the link.
  let suppressAutoshipLinkClick = false;

  // ── mobile: HOLD the Autoship date/badge to open the calendar picker --
  // touch has no hover to stand in for the desktop behavior above, and a
  // plain tap there already means "follow the link" (see initTapFix's SEL
  // list further down). Without this, holding just triggered the browser's
  // own text-selection callout (now suppressed via user-select:none in CSS)
  // and did nothing useful. Registered before initTapFix below so that when
  // a hold actually opens the calendar, stopImmediatePropagation() on its
  // touchend reliably beats initTapFix's own touchend listener on the same
  // element and swallows the tap-click that would otherwise also follow the
  // link right after -- suppressAutoshipLinkClick above is the second,
  // authoritative layer of that same protection.
  (function initAutoshipHoldToOpen() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const MOVE_TOLERANCE = 10;
    const HOLD_MS = 450;
    let startX = 0, startY = 0, target = null, moved = false, fired = false, holdTimer = null;
    function cancelHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }
    board.addEventListener('touchstart', (e) => {
      target = e.target.closest('.autoship-date, .autoship-date-badge, .ship-autoship-date, .warn-date') || null;
      moved = false; fired = false;
      cancelHold();
      if (!target) return;
      const t = e.touches[0];
      startX = t.clientX; startY = t.clientY;
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (moved || !target) return;
        fired = openAutoshipCalFor(target);
        if (fired) {
          suppressAutoshipLinkClick = true;
          setTimeout(() => { suppressAutoshipLinkClick = false; }, 1000);
        }
      }, HOLD_MS);
    }, { passive: true });
    board.addEventListener('touchmove', (e) => {
      if (!target) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE) {
        moved = true;
        cancelHold();
      }
    }, { passive: true });
    board.addEventListener('touchend', (e) => {
      cancelHold();
      if (fired) { e.stopImmediatePropagation(); e.preventDefault(); }
      target = null; fired = false;
    }, { passive: false });
  })();

  // ── editing ──
  board.addEventListener('input', (e) => {
    const t = e.target;
    if (t.matches('.recur-ctl-n')) {
      const cardEl = t.closest('.card');
      const id = cardEl.dataset.id;
      const c = STATE.cardData[id];
      const newVal = t.value.trim() ? Math.max(1, Math.min(MAX_RECUR_MONTHS, Math.round(Number(t.value)))) : null;
      if (newVal !== c.recur && isCardLocked(id)) {
        // a placed (Ordered / Entered / Received) order: the series is driven by its
        // active root, so this just records the number
        c.recur = newVal;
        cardEl.dataset.recur = String(newVal || '');
        persistSoon();
      } else if (newVal !== c.recur) {
        c.recur = newVal;
        cardEl.dataset.recur = String(newVal || '');
        // Clearing the interval is the "start over" gesture: the series' end goes with it.
        if (newVal == null && SERIES_END_RE.test(c.notes || '')) { c.notes = stripSeriesEnd(c.notes); showCardNotes(id); }
        syncGhosts(id); // reconciles, and clears the ghosts when newVal is null
        persistSoon();
      }
    } else if (t.matches('input[data-field]')) {
      const cardEl = t.closest('.card');
      const id = cardEl.dataset.id;
      const c = STATE.cardData[id];
      const field = t.dataset.field;
      // Live totals while typing: only commit a value once the expression
      // parses cleanly (e.g. skip the moment mid-typing "12*" is invalid) --
      // the field itself gets finalized/replaced with the plain number on
      // blur, below, same as the Inventory On Hand field.
      if (t.value.trim() === '') {
        // A genuinely blank Price is its own meaningful state (the
        // withdraw/deposit trigger for quantity-mode Inventory items --
        // see calcQtyCard/isQtyMode), not the same as "0". Qty has no such
        // distinction and still collapses to 0. Matches the same rule
        // applied again on blur, below.
        c[field] = field === 'price' ? '' : 0;
      } else {
        const val = evalExpr(t.value);
        // Negative is intentionally allowed for Price -- credit/discount/
        // coupon lines use a negative amount (existing pattern on the
        // board) -- but not for Qty, where it means nothing. Matches the
        // same rule applied again on blur, below.
        if (isNaN(val) || !isFinite(val) || (field === 'qty' && val < 0)) return;
        c[field] = val;
      }
      if (!c.ghostOf && c.recur) propagateFieldToGhosts(id, field, c[field]);
      recalcAll();
      persistSoon();
    } else if (t.matches('.card-name')) {
      const id = t.closest('.card').dataset.id;
      const c = STATE.cardData[id];
      c.name = t.textContent;
      // Only reachable for an untracked/free-text card in the first place
      // (an Inventory-matched one searches for the item instead of
      // editing inline here -- see cardHTML's data-act="search-item"),
      // same recurring-root propagation every other editable field here
      // already gets.
      if (!c.ghostOf && c.recur) propagateTextSoon(id, 'name');
      persistSoon();
    } else if (t.matches('.ship-name')) {
      const ship = t.closest('.shipment');
      (STATE.shipmentData[ship.dataset.id] || (STATE.shipmentData[ship.dataset.id] = {})).name = t.textContent;
      applyShortNames();
      persistSoon();
    } else if (t.matches('.ship-notes')) {
      // Backspacing out the last character often leaves a stray <br> behind
      // instead of a truly empty element, which defeats the :empty::before
      // placeholder CSS -- force it empty so "notes..." reappears.
      if (!t.textContent.trim()) t.innerHTML = '';
      const ship = t.closest('.shipment');
      (STATE.shipmentData[ship.dataset.id] || (STATE.shipmentData[ship.dataset.id] = {})).notes = t.textContent;
      persistSoon();
    } else if (t.matches('.card-notes')) {
      if (!t.textContent.trim()) t.innerHTML = '';
      const id = t.closest('.card').dataset.id;
      const c = STATE.cardData[id];
      c.notes = t.textContent;
      if (!c.ghostOf && c.recur) propagateTextSoon(id, 'notes');
      persistSoon();
    } else if (t.matches('.month-notes')) {
      if (!t.textContent.trim()) t.innerHTML = '';
      // Desktop (shares the search box) and mobile (its own row below the
      // header) are two separate elements holding the same value -- mirror
      // keystrokes into the other one live so neither goes stale if the
      // viewport crosses the breakpoint mid-session, and so toApi() (which
      // just reads the first '.month-notes' match) never picks up an
      // outdated copy.
      const monthEl = t.closest('.month');
      monthEl?.querySelectorAll('.month-notes').forEach((el) => {
        if (el !== t) el.textContent = t.textContent;
      });
      persistSoon();
    }
  });

  function recalcTotalsFor(node) {
    const monthEl = node.closest('.month');
    if (!monthEl) return;
    const list = monthEl.querySelector('.month-list');
    let plannedItems = 0, maxItems = 0;
    [...list.children].forEach((n) => {
      if (n.classList.contains('shipment')) {
        const shipLocked = !!(STATE.shipmentData[n.dataset.id] || {}).stage;
        let sTot = 0, sMax = 0, minRunOut = null;
        n.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => {
          const c = STATE.cardData[cardEl.dataset.id];
          const r = c ? calcForCard(c) : null;
          const cost = r ? r.cost : 0;
          // A month-level search hides non-matching items (see
          // applyMonthSearch) but the shipment's own $ badge always totals
          // everything inside it regardless -- so sTot (badge) is unaffected,
          // only the Planned/Max figures this feeds into below skip
          // search-hidden items, the same way they'd skip an item that
          // wasn't there at all. The shipment's own Max (sMax) mirrors the
          // month's Max, not the badge -- it does skip search-hidden items.
          const hiddenBySearch = cardEl.classList.contains('search-hide');
          if (!hiddenBySearch) sMax += cost;
          if (!shipLocked) {
            if (!hiddenBySearch) {
              maxItems += cost;
              if (countsTowardPlanned(c)) plannedItems += cost;
            }
            if (countsTowardPlanned(c)) sTot += cost;
            if (c && c.dose && c.loggedOn && r && r.hasOrder && isFinite(r.newRunOut)) {
              if (!minRunOut || r.newRunOut < minRunOut) minRunOut = r.newRunOut;
            }
          } else if (countsTowardPlanned(c)) { sTot += cost; }
        });
        n.querySelector('.ship-total .amt').textContent = SB.fmtMoney(sTot);
        n.querySelector('.ship-total .ship-max').textContent = ' / ' + SB.fmtMoney(sMax);
        n._planned = sTot; n._max = sMax;
        const md = n.querySelector('.ship-min-date');
        if (md) md.textContent = minRunOut ? SB.fmtDateShort(minRunOut) : '';
      } else if (n.classList.contains('card')) {
        if (n.classList.contains('search-hide')) return;
        const c = STATE.cardData[n.dataset.id];
        const cost = c ? calcForCard(c).cost : 0;
        n._max = cost; n._planned = countsTowardPlanned(c) ? cost : 0;
        maxItems += cost;
        if (countsTowardPlanned(c)) plannedItems += cost;
      }
    });
    // While searching, monthSpent drops the unattributable YNAB base but
    // keeps matching "Ordered" shipment totals -- a completed order that
    // matches the search still counts toward Spent.
    const searchActive = !!globalSearchQuery.trim() || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || !!globalPinnedMerchant;
    const spent = monthSpent(monthEl, searchActive);
    const spentEl = monthEl.querySelector('.spentv');
    if (spentEl) spentEl.textContent = SB.fmtMoney(spent);
    monthEl.querySelector('.plannedv').textContent = SB.fmtMoney(spent + plannedItems);
    monthEl._planned = spent + plannedItems;
    monthEl.querySelector('.maxv').textContent = SB.fmtMoney(spent + maxItems);
    updateYearAvg();
    updateMonthStrip();
  }

  // Opens the Inventory tab filtered to one item -- what clicking a linked
  // card's name does, shared with the Needs Attention rows.
  function openInventoryFor(name) {
    if (!name) return;
    document.getElementById('inv-search-link')?.click();
    requestAnimationFrame(() => {
      const input = document.getElementById('inv-filter-item');
      if (!input) return;
      // Start from a clean slate: a No Order / Soon filter left on from an
      // earlier visit would hide the very item that was just clicked.
      ['inv-noorder-btn', 'inv-soon-btn'].forEach((id) => { const b = document.getElementById(id); if (b?.classList.contains('active')) b.click(); });
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  // ── actions (add / delete / toggle) ──
  board.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;

    if (a === 'set-stage') {
      const shipEl = act.closest('.shipment');
      const id = shipEl.dataset.id;
      STATE.shipmentData[id] = STATE.shipmentData[id] || {};
      const sd = STATE.shipmentData[id];
      const oldStage = sd.stage || null;
      const clicked = act.dataset.stage;
      const newStage = clicked === oldStage ? null : clicked;
      const monthEl = shipEl.closest('.month');
      // Untracked cards (free-text items typed via "+ Add" that don't match an
      // existing Inventory catalog entry, e.g. a "Coupon" line item) are
      // deliberately excluded here -- writing them to inventory_log is what
      // used to make them show up as phantom rows in the Inventory tab even
      // though they were never added there. Only the explicit "Add to
      // Inventory" flow should ever create a catalog entry; ordering an
      // untracked item should never do that as a side effect.
      const invCards = [...shipEl.querySelectorAll('.ship-body > .card')]
        .map((c) => STATE.cardData[c.dataset.id] || {})
        .filter((d) => !d.untracked)
        // price/dose/loggedOn ride along because receiveDelta decides between
        // "buy bottles" and "withdraw" from them (a quantity-mode card with a
        // blank Price withdraws). Without them every card read as a purchase and
        // a decrement item was previewed -- and logged -- as an INCREASE.
        .map((d) => ({ name: d.name || '', bottleSize: d.bottleSize || 0, qty: Number(d.qty) || 0, price: d.price, dose: d.dose, loggedOn: d.loggedOn, untracked: false }));

      // Nothing below runs — no stage flip, no persist, no inventory write — until
      // this resolves. Kept as a function so the "Received" gate below can defer
      // it behind a confirmation instead of skipping straight to it.
      function commitStageChange() {
        // Stepped BACK by hand from Entered / Received to Ordered (or cleared): any YNAB match on
        // record is dropped, and 'n/a' stays in its place so the matching never tries this order again.
        if (!ynabAutoFlip && (STAGE_PRI[oldStage] ?? -1) >= 1 && (newStage == null || newStage === 'ordered')) {
          sd.ynabTxnId = 'n/a';
          delete sd.ynabTxn;
        }
        if (newStage == null) delete sd.stage; else sd.stage = newStage;
        // An order placed (Ordered/Entered) while sitting in a FUTURE month was
        // necessarily placed early, so it is flagged Launch Preemptively -- even
        // if nothing about its dates said so. Sticks (it's the manual override)
        // if the stage is later cleared.
        if (newStage === 'ordered' || newStage === 'entered') {
          const start = monthStartOf(monthEl);
          const t = SB.today();
          if (start && start > new Date(t.getFullYear(), t.getMonth(), 1) && !isShipPreemptive(shipEl)) sd.preemptive = true;
        }

        if (newStage != null) {
          const list = monthEl.querySelector('.month-list');
          const myPri = STAGE_PRI[newStage] ?? 0;
          // Find first locked sibling whose stage is later than ours and insert before it
          const anchor = [...list.querySelectorAll(':scope > .shipment.is-locked')]
            .filter((el) => el !== shipEl)
            .find((el) => (STAGE_PRI[(STATE.shipmentData[el.dataset.id] || {}).stage] ?? 0) > myPri);
          if (anchor) list.insertBefore(shipEl, anchor);
          else list.appendChild(shipEl);
        } else {
          // Un-marking a stage restores its color/unlocked state already, but
          // left its DOM position wherever it happened to sit among the
          // locked ones -- move it back down into the open section, at the
          // very end of it, symmetric to how locking sorts it into the
          // locked section instead of leaving it wherever it started.
          const list = monthEl.querySelector('.month-list');
          const firstLocked = [...list.querySelectorAll(':scope > .shipment.is-locked')]
            .find((el) => el !== shipEl);
          if (firstLocked) list.insertBefore(shipEl, firstLocked);
          else list.appendChild(shipEl);
        }

        // A recurring root locked into this shipment hands the active-role off
        // to its next occurrence; a shipment un-locking hands it back if what's
        // inside is now the earliest unlocked occurrence again. Keyed off
        // whether the shipment's lock state actually changed, not specifically
        // which stage — entering or receiving a shipment directly (skipping
        // Ordered) needs the same handling, and so does un-marking any of them.
        // Runs before applyShipmentStage, not after: both promote and demote
        // replace card DOM nodes via refreshCardDom, and those fresh nodes
        // still need applyShipmentStage's disabled-input pass to actually run
        // over them -- doing this first means it does.
        if (oldStage == null && newStage != null) {
          shipEl.querySelectorAll('.ship-body > .card[data-id]').forEach(cEl => {
            const cd = STATE.cardData[cEl.dataset.id];
            if (cd && !cd.ghostOf && cd.recur) promoteFirstGhost(cEl.dataset.id);
          });
          // Freshly locked -- defaults to collapsed, same as a locked
          // shipment does on page load. Advancing Ordered -> Entered ->
          // Received (oldStage already non-null) leaves whatever the user
          // already chose alone.
          shipEl.classList.add('is-collapsed');
        } else if (oldStage != null && newStage == null) {
          reconcileOnUnlock(shipEl);
          shipEl.classList.remove('is-collapsed');
        }

        applyShipmentStage(shipEl, newStage);
        recalcAll();
        persist();

        if (window.InventoryWriter && newStage != null) {
          window.InventoryWriter.writeShipment({ orderId: id, merchantName: sd.name || '', cards: invCards, newStage, oldStage });
        }
      }

      // Marking Received is the one transition that bulk-bumps On Hand, so it's
      // gated behind a before/after review. Every other transition (including
      // un-marking Received) is unaffected and commits immediately as before.
      if (newStage === 'received' && window.InventoryWriter?.confirmReceive) {
        window.InventoryWriter.confirmReceive({ orderId: id, merchantName: sd.name || '', cards: invCards })
          .then((approved) => {
            if (!approved) return; // Cancel: stage stays unchanged, shipment stays put
            commitStageChange();
            // Once Received is confirmed (On Hand already bumped), the
            // shipment has nothing left to do on the board -- same cleanup
            // as the manual x, just without its extra confirms, since
            // approving the receive-confirmation just now already served as
            // this whole action's "are you sure".
            deleteShipmentCascade(shipEl);
          });
      } else {
        commitStageChange();
      }
      return;
    }

    if (a === 'search-item') {
      // Clicking a tracked item's name filters the whole board to it, exactly
      // as if its name had been typed into the header Search box.
      const cardEl = act.closest('.card');
      const name = (cardEl && STATE.cardData[cardEl.dataset.id]?.name || '').trim();
      const input = document.getElementById('global-search-input');
      if (!name || !input) return;
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (a === 'open-inv-item') {
      // Shortcut (the run-out metrics, e.g. "12x → 37d, 11/29") to check/
      // update On Hand for a supplement without hunting for it in the
      // Inventory table -- only meaningful for cards actually linked to
      // Inventory (a run-out projection showing means there's a match; see
      // updateCard's hasInv/.no-proj). An untracked/free-text item has no
      // projection to click, but a tracked item can still be .no-proj at the
      // moment of click if Inventory data hasn't loaded/matched yet -- bail
      // rather than open the modal to a search with nothing to show.
      const cardEl = act.closest('.card');
      if (!cardEl || cardEl.classList.contains('no-proj')) return;
      openInventoryFor(STATE.cardData[cardEl.dataset.id]?.name || '');
      return;
    }
    if (a === 'toggle-include') {
      e.preventDefault();
      const cardEl = act.closest('.card');
      const id = cardEl.dataset.id;
      const c = STATE.cardData[id];
      c.includeInMonthTotal = !c.includeInMonthTotal;
      cardEl.classList.toggle('counted', c.includeInMonthTotal);
      if (!c.ghostOf && c.recur) propagateFieldToGhosts(id, 'includeInMonthTotal', c.includeInMonthTotal);
      recalcAll();
      persist();
      return;
    }
    if (a === 'toggle-price-sign') {
      e.preventDefault();
      const cardEl = act.closest('.card');
      const inp = cardEl.querySelector('input[data-field="price"]');
      if (inp) { unlinkPrice(cardEl); togglePriceSign(inp); }
      return;
    }
    // A Price defaulted from a Price Record is locked; clicking it lets go of the record and makes it an ordinary editable number.
    if (a === 'unlink-price') {
      e.preventDefault();
      const cardEl = act.closest('.card');
      unlinkPrice(cardEl);
      const inp = cardEl && cardEl.querySelector('input[data-field="price"]');
      if (inp) { inp.focus(); inp.select(); }
      return;
    }
    if (a === 'open-card-menu') {
      e.stopPropagation();
      const cardEl = act.closest('.card[data-id]');
      if (!cardEl) return;
      if (activeCtxMenu && activeCtxMenu._forBtn === cardEl) { closeCtxMenu(); return; }
      openCardCtxMenu(cardEl, e);
      return;
    }
    if (a === 'toggle-ship-collapse') {
      const shipEl = act.closest('.shipment');
      if (!shipEl) return;
      shipEl.classList.toggle('is-collapsed');
      updateShipNames(shipEl); // (re-fit the name list now that it may be showing)
      return;
    }
    if (a === 'open-ship-menu') {
      e.stopPropagation();
      const shipEl = act.closest('.shipment');
      if (!shipEl) return;
      if (activeCtxMenu && activeCtxMenu._forBtn === shipEl) { closeCtxMenu(); return; }
      openShipCtxMenu(shipEl, e);
      return;
    }
    if (a === 'add-card-ship') {
      if (act.closest('.shipment').classList.contains('is-locked')) return;
      if (activePicker) { closeItemPicker(); return; }
      const shipEl = act.closest('.shipment');
      const body = shipEl.querySelector('.ship-body');
      const shipName = (STATE.shipmentData[shipEl.dataset.id]?.name || '').trim();
      showItemPicker(act, (id) => {
        // the price starts as the item's price-record subtotal when that record is from this order's merchant (see defaultItemPrice)
        // (and only from a record usable in this month: one whose Payment Stack is limited to other months is passed over)
        const monthName = act.closest('.month')?.querySelector('.mname')?.textContent.trim() || '';
        const d = window.InventoryWriter?.defaultItemRecord?.(STATE.cardData[id]?.name, shipName, monthName);
        if (d && d.price > 0 && STATE.cardData[id]) { STATE.cardData[id].price = calcPrice(d.price); STATE.cardData[id].priceRecordId = Number(d.rec.id); } // (locked until clicked: see unlink-price)
        const c = el(cardHTML(id)); body.prepend(c); finishAdd(c);
      }, shipName || null);
      return;
    }
    if (a === 'add-ship') {
      if (activePicker) { closeItemPicker(); return; }
      const monthEl = act.closest('.month');
      showMerchantPicker(act, monthEl);
      return;
    }
    if (a === 'open-stage-menu') {
      e.stopPropagation();
      // An Entered order's button reads "Receive": a click goes straight to Received, which opens the Confirm Receive dialog (the
      // same path as picking Received from the menu; the status only flips once that is approved). The menu stays on hover / hold.
      if (act.classList.contains('is-receive')) {
        closeCtxMenu();
        act.closest('.shipment')?.querySelector('.stage-btn[data-stage="received"]')?.click();
        return;
      }
      if (activeCtxMenu && activeCtxMenu._forBtn === act) { closeCtxMenu(); return; }
      openStageMenu(act);
      return;
    }
    if (a === 'open-month-orders') {
      e.stopPropagation();
      if (activeCtxMenu && activeCtxMenu._forBtn === act) { closeCtxMenu(); return; }
      openMonthOrderSummary(act);
      return;
    }
    if (a === 'edit-series-end') {
      e.preventDefault(); e.stopPropagation();
      const cardEl = act.closest('.card[data-id]');
      if (cardEl && !cardEl.classList.contains('card--ghost')) openSeriesEndDialog(cardEl.dataset.id);
      return;
    }
    if (a === 'open-autoship-link') {
      // A hold that just opened the calendar (see initAutoshipHoldToOpen)
      // sets this so the click that follows right behind it on touchend --
      // whether the browser's own synthetic click or initTapFix's manual
      // reconstruction -- doesn't ALSO follow the link out from under the
      // calendar that was just opened. Checked here, not just suppressed at
      // the touch layer, so it holds regardless of exactly how that click
      // ends up reaching this handler.
      if (suppressAutoshipLinkClick) { suppressAutoshipLinkClick = false; return; }
      const link = act.dataset.link;
      if (link) openInSystemBrowser(link);
      return;
    }
    if (a === 'toggle-notes') {
      // Reveals the notes field and focuses it. Card/shipment notes get
      // their own full-width row (grid-area on desktop, flex-basis:100% on
      // mobile -- see the .board.layout-compact CSS), so the toggle state
      // lives on .card/.shipment itself. Month notes were relocated to
      // their own row below month-head so they're never part of its sticky
      // box (see monthHTML).
      // The icon itself is only ever visible while the field is blank (CSS
      // hides it once there's saved text -- the field is already showing
      // then), so a click here always means either "open it" or "it's open
      // and still blank, collapse it back" -- never "hide text I typed".
      const scope = act.closest('.card') || act.closest('.shipment') || act.closest('.month')?.querySelector('.month-notes-row');
      if (!scope) return;
      // :scope-qualified for the shipment case specifically -- ship-notes
      // lives in its own ship-head, but a plain descendant selector would
      // also match any card-notes nested inside this shipment's ship-body.
      const notesEl = scope.matches('.shipment')
        ? scope.querySelector(':scope > .ship-head .ship-notes')
        : scope.querySelector('.card-notes, .month-notes');
      if (!notesEl) return;
      if (scope.classList.contains('notes-open')) {
        scope.classList.remove('notes-open');
        if (document.activeElement === notesEl) notesEl.blur();
      } else {
        scope.classList.add('notes-open');
        requestAnimationFrame(() => notesEl.focus());
      }
      return;
    }
    if (a === 'toggle-preempt') { toggleShipPreempt(act.closest('.shipment')); return; }
    if (a === 'warn-inv') { openInventoryFor(act.dataset.wname); return; }
    if (a === 'warn-search') {
      // the name in a Needs Attention row: filter the whole board to the item, exactly as if
      // it had been typed into the header Search box
      const input = document.getElementById('global-search-input');
      const name = String(act.dataset.wname || '').trim();
      if (!name || !input) return;
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (a === 'warn-approve') { setAutoshipApprovedMany(parseTargets(act.dataset.wtargets), true); return; }
    if (a === 'warn-ignore') { postWarningAction('dismiss', act.dataset.wkey); return; }
    if (a === 'warn-ign') {
      // Touch has no hover, so a tap toggles; with a mouse the hover already opened it
      // (a click must not slam it shut again), so a click just keeps it open.
      if (!WIP_HOVER && ignPopYm === act.dataset.ym && ignPop && ignPop.style.display === 'block') closeIgnPop(); else openIgnPop(act);
      return;
    }
    if (a === 'warn-goto') {
      const t0 = parseTargets(act.dataset.wtargets)[0] || {};
      const target = t0.kind === 'ship'
        ? board.querySelector(`.shipment[data-id="${t0.id}"]`)
        : cardElById(t0.id);
      if (!target) return;
      // Scroll to the ORDER holding the item (the item itself if it's loose) --
      // the same target the Preemptive preview's jump uses -- so the order's own
      // top-left lands in place instead of an item deep inside it. The pulse goes
      // on the item, unless its order is collapsed (then on the order).
      const order = target.closest('.shipment') || target;
      scrollElementIntoBoardView(order);
      const pulse = order.classList.contains('is-collapsed') ? order : target;
      pulse.classList.remove('warn-flash');
      void pulse.offsetWidth; // restart the animation if it's mid-flight
      pulse.classList.add('warn-flash');
      setTimeout(() => pulse.classList.remove('warn-flash'), 1500);
      return;
    }
    if (a === 'jump-spent' || a === 'jump-planned') {
      const monthEl = act.closest('.month');
      jumpToMonthSection(monthEl, a === 'jump-spent' ? 'spent' : 'planned');
      return;
    }
  });

  // ── Settings > "Configure Merchants Shorthand" ──────────────────────────────
  // A small modal listing full merchant name -> abbreviation pairs. Names are
  // suggested from Inventory's merchants (the same list the "+ Order" picker
  // offers) plus whatever shipments are on the board, but any name can be typed.
  async function postShorthand(action, name, short) {
    try {
      const res = await fetch('/api/board-settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, name, short }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (Array.isArray(data.merchantShorthand)) { setShorthandList(data.merchantShorthand); shorthandChanged(); }
    } catch (e) {
      console.error('Board: /api/board-settings ' + action + ' failed —', e.message);
    }
  }
  function shorthandChanged() {
    applyShortNames();
    renderPinnedMerchants();
    if (shorthandOv && shorthandOv.style.display !== 'none') renderShorthandList();
  }
  function setShorthand(name, short) {
    name = String(name || '').trim(); short = String(short || '').trim();
    if (!name) return;
    if (!short) { clearShorthand(name); return; }
    merchantShorthand.set(shortKey(name), { name, short });   // optimistic; reconciled with the server's list
    shorthandChanged();
    postShorthand('shorthand-set', name, short);
  }
  function clearShorthand(name) {
    merchantShorthand.delete(shortKey(name));
    shorthandChanged();
    postShorthand('shorthand-clear', name, '');
  }
  let shorthandOv = null;
  function shorthandMerchantNames() {
    const seen = new Set(), names = [];
    const add = (n) => { const t = String(n || '').trim(), k = t.toLowerCase(); if (t && !seen.has(k)) { seen.add(k); names.push(t); } };
    Object.values(INV_MAP || {}).forEach((inv) => (inv.froms || []).forEach(add));
    board.querySelectorAll('.shipment .ship-name').forEach((n) => add(n.textContent));
    pinnedMerchants.forEach(add);
    return names.sort((a, b) => a.localeCompare(b));
  }
  function renderShorthandList() {
    const list = shorthandOv.querySelector('.sh-list');
    const rows = [...merchantShorthand.values()].sort((a, b) => a.name.localeCompare(b.name));
    list.innerHTML = rows.length ? '' : '<div class="sh-empty">No shorthand yet — add one below.</div>';
    rows.forEach((e) => {
      const row = document.createElement('div');
      row.className = 'sh-row';
      row.dataset.name = e.name;
      row.innerHTML = '<span class="sh-name"></span><input type="text" maxlength="24" aria-label="Shorthand"><button type="button" class="sh-del" title="Remove" aria-label="Remove">×</button>';
      row.querySelector('.sh-name').textContent = e.name;
      row.querySelector('.sh-name').title = e.name;
      const inp = row.querySelector('input');
      inp.value = e.short;
      inp.addEventListener('change', () => setShorthand(e.name, inp.value));
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') inp.blur(); });
      row.querySelector('.sh-del').addEventListener('click', () => clearShorthand(e.name));
      list.appendChild(row);
    });
  }
  function openShorthandModal() {
    if (!shorthandOv) {
      shorthandOv = document.createElement('div');
      shorthandOv.id = 'shorthand-overlay'; shorthandOv.className = 'scan-overlay'; shorthandOv.style.display = 'none';
      shorthandOv.innerHTML = `
        <div class="scan-modal shorthand-modal">
          <div class="scan-modal-head"><span>Merchants Shorthand</span><button class="scan-close-btn" id="shorthand-close-btn" aria-label="Close">×</button></div>
          <div class="sh-hint">Screens narrower than 1250px show the shorthand instead of the full name on shipments and pinned merchants. Names elsewhere (Inventory, search, filters) stay as they are.</div>
          <div class="sh-list"></div>
          <div class="sh-add">
            <input type="text" id="shorthand-name" list="shorthand-names" placeholder="Merchant (as in Inventory)" autocomplete="off">
            <input type="text" id="shorthand-short" maxlength="24" placeholder="Shorthand" autocomplete="off">
            <button type="button" class="snm-confirm" id="shorthand-add-btn">Add</button>
          </div>
          <datalist id="shorthand-names"></datalist>
        </div>`;
      document.body.appendChild(shorthandOv);
      const close = () => { shorthandOv.style.display = 'none'; };
      const nameIn = shorthandOv.querySelector('#shorthand-name'), shortIn = shorthandOv.querySelector('#shorthand-short');
      const add = () => {
        if (!nameIn.value.trim() || !shortIn.value.trim()) { (nameIn.value.trim() ? shortIn : nameIn).focus(); return; }
        setShorthand(nameIn.value, shortIn.value);
        nameIn.value = ''; shortIn.value = ''; nameIn.focus();
      };
      shorthandOv.querySelector('#shorthand-add-btn').addEventListener('click', add);
      [nameIn, shortIn].forEach((i) => i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') add(); }));
      shorthandOv.querySelector('#shorthand-close-btn').addEventListener('click', close);
      shorthandOv.addEventListener('click', (ev) => { if (ev.target === shorthandOv) close(); });
      document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && shorthandOv.style.display !== 'none') close(); });
    }
    shorthandOv.querySelector('#shorthand-names').innerHTML = shorthandMerchantNames().map((n) => '<option value="' + esc(n).replace(/"/g, '&quot;') + '"></option>').join('');
    renderShorthandList();
    shorthandOv.style.display = 'flex';
    shorthandOv.querySelector('#shorthand-name').focus();
  }
  (function initClearEmptyToggle() {
    const toggle = document.getElementById('clear-empty-toggle');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(CLEAR_EMPTY));
    toggle.addEventListener('click', () => {
      CLEAR_EMPTY = !CLEAR_EMPTY;
      try { localStorage.setItem(CLEAR_EMPTY_KEY, CLEAR_EMPTY ? '1' : '0'); } catch {}
      toggle.setAttribute('aria-pressed', String(CLEAR_EMPTY));
      persist(); // (on: the empty orders already saved are removed now; off: the ones on the page are saved)
    });
  })();
  // Settings > "Use Merchants Shorthand on Mobile Only" (default OFF, kept per device like the other toggles). ON = the abbreviations show only on
  // narrow screens (below 1250px, the CSS media rule). OFF = the pinned merchants in the top bar show theirs at every width: body.sh-top-bar.
  (function initShorthandMobileToggle() {
    const KEY = 'np_shorthand_mobile_only';
    let mobileOnly = (() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } })();
    const apply = () => document.body.classList.toggle('sh-top-bar', !mobileOnly);
    apply();
    const toggle = document.getElementById('shorthand-mobile-toggle');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(mobileOnly));
    toggle.addEventListener('click', () => {
      mobileOnly = !mobileOnly;
      try { localStorage.setItem(KEY, mobileOnly ? '1' : '0'); } catch {}
      toggle.setAttribute('aria-pressed', String(mobileOnly));
      apply();
    });
  })();
  (function initSortManualToggle() {
    const toggle = document.getElementById('sort-manual-toggle');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(SORT_MANUAL));
    toggle.addEventListener('click', () => {
      SORT_MANUAL = !SORT_MANUAL;
      try { localStorage.setItem(SORT_MANUAL_KEY, SORT_MANUAL ? '1' : '0'); } catch {}
      toggle.setAttribute('aria-pressed', String(SORT_MANUAL));
      recalcAll(); // (turning it off sorts every order right away)
    });
  })();
  document.getElementById('config-shorthand')?.addEventListener('click', () => {
    document.getElementById('settings-panel')?.classList.remove('open');
    openShorthandModal();
  });

  // ── "Pin Merchant" chips (see openShipCtxMenu's context-menu item) --
  //    persistent one-click shortcuts for "Shipment name = X", rendered
  //    into both #pinned-merchants-desktop and #pinned-merchants-mobile
  //    (identical content, CSS picks which one is actually visible -- see
  //    the .pinned-merchants rules). pinMerchant is called from the
  //    shipment context menu, well below this point in the file; declared
  //    at this outer scope (not nested in initGlobalSearch) so that call
  //    site can reach it. ──
  function renderPinnedMerchants() {
    const html = pinnedMerchants.map((name) => {
      const active = globalPinnedMerchant.toLowerCase() === name.toLowerCase();
      return `<button type="button" class="inv-scan-btn pin-chip${active ? ' active' : ''}${shortOf(name) ? ' has-short' : ''}" data-merchant="${esc(name).replace(/"/g, '&quot;')}" title="Filter to shipments containing &quot;${esc(name)}&quot; — right-click/hold to unpin"><span class="pc-full">${esc(name)}</span>${shortOf(name) ? `<span class="pc-short">${esc(shortOf(name))}</span>` : ''}</button>`;
    }).join('');
    ['pinned-merchants-desktop', 'pinned-merchants-mobile'].forEach((id) => {
      const cont = document.getElementById(id);
      if (!cont) return;
      cont.innerHTML = html;
      cont.classList.toggle('is-empty', pinnedMerchants.length === 0);
    });
  }
  // Both go through onRequestPost's atomic SQL UPDATE (add/remove computed
  // server-side against whatever the row's current value is, not a value
  // this client read earlier and might be holding stale) -- see
  // board-settings.js. Applied optimistically here for immediate feedback,
  // then reconciled against the server's own returned list once the
  // request resolves, so a stale local copy can't linger.
  function pinMerchant(name) {
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    if (!pinnedMerchants.some((m) => m.toLowerCase() === trimmed.toLowerCase())) {
      pinnedMerchants = [...pinnedMerchants, trimmed];
      renderPinnedMerchants();
    }
    postPinAction('pin', trimmed);
  }
  function unpinMerchant(name) {
    const lname = (name || '').toLowerCase();
    pinnedMerchants = pinnedMerchants.filter((m) => m.toLowerCase() !== lname);
    if (globalPinnedMerchant.toLowerCase() === lname) {
      globalPinnedMerchant = '';
      refreshBoardFilters();
    } else {
      renderPinnedMerchants();
    }
    postPinAction('unpin', name);
  }
  async function postPinAction(action, name) {
    try {
      const res = await fetch('/api/board-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, name }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!Array.isArray(data.pinnedMerchants)) return;
      pinnedMerchants = data.pinnedMerchants;
      // The active filter might reference a merchant this action (or a
      // concurrent one from elsewhere) just removed -- drop it rather than
      // keep filtering by a chip that no longer exists.
      if (globalPinnedMerchant && !pinnedMerchants.some((m) => m.toLowerCase() === globalPinnedMerchant.toLowerCase())) {
        globalPinnedMerchant = '';
        refreshBoardFilters();
      } else {
        renderPinnedMerchants();
      }
    } catch (e) {
      console.error(`Board: /api/board-settings ${action} failed —`, e.message);
    }
  }
  // Shared by initGlobalSearch (text input/Autoship button) and the pin-chip
  // click/unpin handlers below -- the one place that re-applies every active
  // filter (text, Autoship, pinned merchant) to the board and syncs the
  // header controls' own on/off appearance to match.
  // toStart: clearing a search sends the board back to its first month
  // instead of holding whichever (possibly far-future) month was in view.
  // ── Filter transitions ────────────────────────────────────────────────────
  // A filter hides/shows months and orders in one go, which reads as a jump.
  // Month columns are measured before and after and glide from where they were
  // to where they now are (FLIP -- a jump bigger than the screen fades instead);
  // orders and items a filter brings back are collected in freshList by
  // applyMonthSearch and fade in. Skipped for reduced-motion users.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const EASE = 'cubic-bezier(.2, .8, .2, 1)';
  let freshList = null;
  const monthShown = (m) => !m.classList.contains('search-hide') && m.style.display !== 'none';
  function captureMonthRects() {
    if (reduceMotion.matches) return null;
    const m = new Map();
    board.querySelectorAll(':scope > .month').forEach((el) => {
      if (!monthShown(el)) return;
      const r = el.getBoundingClientRect();
      m.set(el, { l: r.left, t: r.top });
    });
    return m;
  }
  function playBoardTransition(before, fresh) {
    if (!before) return;
    const newMonths = new Set();
    board.querySelectorAll(':scope > .month').forEach((el) => {
      if (!monthShown(el)) return;
      const r = el.getBoundingClientRect(), was = before.get(el);
      if (!was) { newMonths.add(el); el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE }); return; }
      const dx = was.l - r.left, dy = was.t - r.top;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      if (Math.abs(dx) > window.innerWidth || Math.abs(dy) > window.innerHeight) { el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 240, easing: EASE }); return; }
      el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 260, easing: EASE });
    });
    if (!fresh || !fresh.length || fresh.length > 400) return;
    const els = fresh.filter((e) => !newMonths.has(e.closest('.month')));
    els.forEach((e) => e.classList.add('sb-fresh'));
    setTimeout(() => els.forEach((e) => e.classList.remove('sb-fresh')), 340);
  }
  function refreshBoardFilters(toStart, keepId) {
    // Clearing a filter (toStart === true) used to throw the view back to the first month. It now keeps the month the user
    // is focused on (the one at the leading edge) exactly where it is, and the newly visible months appear around it.
    if (toStart === true && !keepId) {
      keepId = document.querySelector('.month-strip-cell.is-current')?.dataset.monthId || '';
      if (keepId) toStart = false;
    }
    const before = captureMonthRects();
    freshList = [];
    try { withPreemptMemo(() => refreshBoardFiltersImpl(toStart, keepId)); }
    finally { const fresh = freshList; freshList = null; playBoardTransition(before, fresh); }
  }
  function refreshBoardFiltersImpl(toStart, keepId) {
    // keepId: a month that must stay exactly where it is on screen while the filters change (clicking its title)
    const keepEl = keepId ? board.querySelector(`.month[data-id="${keepId}"]`) : null;
    const keepBefore = keepEl && monthShown(keepEl) ? keepEl.getBoundingClientRect() : null;
    const clearBtn = document.getElementById('global-search-clear');
    const autoshipBtn = document.getElementById('inv-autoship-btn');
    // Whichever month is anchored at the scroller's leading edge right now
    // (kept in sync by updateCurrentMonthFromScroll -- true whether it got
    // there via a month-strip "jump" or an ordinary manual scroll) needs to
    // stay right there after filtering. A month whose display flips to
    // none (.month.search-hide) is pulled bodily out of the row/column
    // flow, shifting every month after it by that month's full width/
    // height -- scrollLeft/scrollTop themselves don't change, so the
    // viewport silently lands on a different month than the one the user
    // was just looking at.
    let anchorId = document.querySelector('.month-strip-cell.is-current')?.dataset.monthId;
    renderWarnings(true); // the Needs Attention rows follow the same filter (before months decide whether they have content)
    holdMonthStrip(() => board.querySelectorAll('.month').forEach((monthEl) => applyMonthSearch(monthEl, globalSearchQuery)));
    renderMonthSections();
    // A pinned merchant alone no longer shows the × -- tapping the active
    // chip again already clears it, so a second affordance for the exact
    // same action was redundant. The × still shows for text/Autoship,
    // since those have no other "tap to clear" control of their own.
    // Enabled whenever ANY filter is on: text search, Autoship, or a pinned merchant
    if (clearBtn) clearBtn.disabled = !(globalSearchQuery || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
    autoshipBtn?.classList.toggle('active', globalAutoshipOnly);
    const attnBtn = document.getElementById('warn-only-btn');
    attnBtn?.classList.toggle('active', globalAttentionOnly);
    attnBtn?.setAttribute('aria-pressed', globalAttentionOnly ? 'true' : 'false');
    document.getElementById('filters-btn')?.classList.toggle('active', globalAutoshipOnly || globalAttentionOnly);
    ['recv-btn', 'recv-fab-btn'].forEach((id) => {
      const b = document.getElementById(id);
      b?.classList.toggle('active', globalReceiveOnly);
      b?.setAttribute('aria-pressed', globalReceiveOnly ? 'true' : 'false');
    });
    renderPinnedMerchants();
    if (keepBefore && monthShown(keepEl)) {
      // Whatever appeared or disappeared around it moved it; scroll by exactly that much so it has not moved at all
      // (the months before and after it then simply appear / slide in around it)
      const tb = document.getElementById('tab-board');
      const now = keepEl.getBoundingClientRect();
      const dx = now.left - keepBefore.left, dy = now.top - keepBefore.top;
      if (tb && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) tb.scrollTo({ left: Math.max(0, tb.scrollLeft + dx), top: Math.max(0, tb.scrollTop + dy), behavior: 'instant' });
      return;
    }
    const firstShown = [...board.querySelectorAll('.month')].find((m) => m.style.display !== 'none' && !m.classList.contains('search-hide'));
    if (toStart === true && firstShown) anchorId = firstShown.dataset.id;
    if (anchorId) {
      let anchorEl = board.querySelector(`.month[data-id="${anchorId}"]`);
      // The filter may have hidden the very month that was anchored: land on the first one still shown
      if (anchorEl && anchorEl.classList.contains('search-hide')) anchorEl = firstShown || null;
      if (anchorEl && anchorEl.style.display !== 'none') scrollElementIntoBoardView(anchorEl, true);
    }
  }
  // Activating a pinned-merchant chip (mouse click, or a quick tap -- these
  // chips aren't inside a Sortable drag handle, so unlike card/ship grips
  // they need no tap-reconstruction workaround; Sortable's own small-move
  // threshold is what keeps a plain click from being swallowed by the drag
  // reordering set up below). Toggles: clicking the already-active chip
  // turns it back off. Turns off the Autoship filter, same mutual-
  // exclusivity rule text search already follows -- a pinned merchant
  // stacks with text, not with the Autoship-link filter.
  document.addEventListener('click', (e) => {
    const chip = e.target.closest('.pin-chip');
    if (!chip) return;
    const name = chip.dataset.merchant;
    const isActive = globalPinnedMerchant.toLowerCase() === name.toLowerCase();
    globalPinnedMerchant = isActive ? '' : name;
    globalAutoshipOnly = false;
    globalAttentionOnly = false; globalReceiveOnly = false;
    // Typed search text and a pinned merchant are one-or-the-other (typing
    // already drops the pin), so picking a chip empties the search box too.
    globalSearchQuery = '';
    const searchInput = document.getElementById('global-search-input');
    if (searchInput) searchInput.value = '';
    refreshBoardFilters();
  });
  // Right-click (desktop) / hold (mobile) a chip -- opens a small menu with
  // "Unpin Merchant" rather than unpinning outright, same pattern as the
  // card/shipment grip menus (buildCtxMenu, defined further below --
  // referencing it here is fine since it's only ever called once this
  // whole file has finished parsing).
  function openPinChipCtxMenu(chip, e) {
    e.preventDefault?.();
    closeCtxMenu();
    const name = chip.dataset.merchant;
    buildCtxMenu(e, (menu, ctxItem) => {
      menu.appendChild(ctxItem('Unpin Merchant', false, () => unpinMerchant(name), 'ctx-danger'));
    });
    activeCtxMenu._forBtn = chip;
  }
  document.addEventListener('contextmenu', (e) => {
    const chip = e.target.closest('.pin-chip');
    if (!chip) return;
    e.preventDefault();
    openPinChipCtxMenu(chip, e);
  });
  // Mobile: hold a chip to open the same menu (no native right-click). Same
  // manual touchstart/move/end tracking as initGripTapContextMenu/
  // initAutoshipHoldToOpen, on `document` rather than `board` since these
  // chips live in the header, outside #board.
  (function initPinChipHoldToOpen() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const MOVE_TOLERANCE = 10;
    const HOLD_MS = 450;
    let startX = 0, startY = 0, target = null, moved = false, fired = false, holdTimer = null;
    function cancelHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }
    document.addEventListener('touchstart', (e) => {
      target = e.target.closest('.pin-chip') || null;
      moved = false; fired = false;
      cancelHold();
      if (!target) return;
      const t = e.touches[0];
      startX = t.clientX; startY = t.clientY;
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (moved || !target) return;
        openPinChipCtxMenu(target, { clientX: startX, clientY: startY });
        fired = true;
      }, HOLD_MS);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (!target) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE) {
        moved = true;
        cancelHold();
      }
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
      cancelHold();
      if (fired) { e.stopImmediatePropagation(); e.preventDefault(); }
      target = null; fired = false;
    }, { passive: false });
  })();

  // Drag-and-drop reorder of the pinned-merchant chips -- defaults to pin
  // order (pinnedMerchants is appended to in that order already), Sortable
  // just lets it be changed by hand afterward. Both containers get their
  // own instance since either could be the one visible depending on
  // viewport (see the .pinned-merchants CSS); onEnd reads back whichever
  // one was actually dragged and re-renders both so they stay in sync.
  // _pmSortableInit guards against double-initializing on a container that
  // already has an instance -- renderPinnedMerchants() only rewrites
  // innerHTML, it never replaces the container elements themselves, so one
  // `new Sortable(...)` per container for the page's lifetime is enough.
  function initPinnedMerchantsSortable() {
    ['pinned-merchants-desktop', 'pinned-merchants-mobile'].forEach((id) => {
      const cont = document.getElementById(id);
      if (!cont || cont._pmSortableInit) return;
      cont._pmSortableInit = true;
      new Sortable(cont, {
        animation: 150,
        draggable: '.pin-chip',
        // The mobile row scrolls horizontally, so an immediate touch-drag
        // would swallow every swipe -- reorder takes a long-press there.
        delay: 250, delayOnTouchOnly: true, touchStartThreshold: 5,
        onEnd: () => {
          const draggedOrder = [...cont.querySelectorAll('.pin-chip')].map((c) => c.dataset.merchant);
          saveReorderedMerchants(draggedOrder);
        },
      });
    });
  }

  // Filters one month's shipments/loose cards to `q` (case-insensitive), or
  // -- when globalAutoshipOnly is set instead -- to shipments/items with a
  // saved Autoship link, ignoring `q` entirely. Same shape either way: a
  // shipment that itself matches (its name in text mode, or its own
  // Autoship link in autoship mode -- see shipMatchesAutoshipFilter, added
  // once shipments got their own Autoship field) keeps every item inside it
  // visible, otherwise only its individually-matching items show (shipment
  // stays visible to hold them). Dividers hide whenever a filter is active,
  // in both modes, since they're not real content to match against.
  // Autoship link lives on the specific card (STATE.cardData), not on the
  // Inventory item it's named after -- two cards for the same item can
  // have different Autoship status, so this has to check the actual card,
  // not just its name. A ghost reads its root's own data, same as the
  // inline date display (updateCard) does, so filtering matches what's
  // actually shown.
  function cardMatchesAutoshipFilter(cardEl) {
    const c = STATE.cardData[cardEl.dataset.id];
    if (!c) return false;
    return !!autoshipSourceOf(cardEl.dataset.id, c).autoshipLink;
  }
  // A shipment can now carry its own Autoship link/date directly (see
  // saveShipAutoship), independent of any item inside it -- the header
  // "Autoship" filter needs to catch that too, not just items.
  function shipMatchesAutoshipFilter(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id];
    return !!s && !!s.autoshipLink;
  }
  // An order with a Status (Ordered / Entered / Received, or the derived Approved): what the header "Receive" filter keeps
  function shipHasStatus(shipEl) {
    const s = STATE.shipmentData[shipEl.dataset.id];
    return !!(s && s.stage) || shipEl.classList.contains('is-approved');
  }
  function applyMonthSearch(monthEl, q) {
    const lq = q.trim().toLowerCase();
    // A pinned merchant stacks with the text query (AND), not an alternate
    // mode like globalAutoshipOnly is -- "Shipment name = Amazon (pinned)
    // AND find text NMN anywhere". It narrows to the orders whose own name
    // CONTAINS the pinned term (case-insensitive) -- a term, like the search box's,
    // not an exact name: pinning "Amazon" keeps "Amazon" and "Amazon Fresh".
    const merchantActive = !!globalPinnedMerchant;
    const lpm = globalPinnedMerchant.trim().toLowerCase();
    const filterActive = globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || !!lq || merchantActive;
    const list = monthEl.querySelector('.month-list');
    if (!list) return;
    // search-hide on/off, noting what was hidden and is now shown (for the fade-in)
    const setHide = (el, hide) => {
      const was = el.classList.contains('search-hide');
      if (was === hide) return;
      el.classList.toggle('search-hide', hide);
      if (was && freshList) freshList.push(el);
    };
    [...list.children].forEach((node) => {
      // "Attention" mode: no order, item or divider is shown -- only the (aux) Needs Attention sections stay
      if (globalAttentionOnly && (node.classList.contains('shipment') || node.classList.contains('card'))) {
        if (node.classList.contains('shipment')) node.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => cardEl.classList.add('search-hide'));
        setHide(node, true);
        return;
      }
      if (node.classList.contains('shipment')) {
        const shipName = (node.querySelector('.ship-name')?.textContent || '').toLowerCase();
        // A pinned merchant is shipment-scoped -- a mismatch hides this
        // shipment and every item in it outright, regardless of any item's
        // own text match, before the usual text/autoship matching even runs.
        if (merchantActive && !shipName.includes(lpm)) {
          node.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => {
            cardEl.classList.add('search-hide');
          });
          node.classList.add('search-hide');
          return;
        }
        const shipMatches = globalReceiveOnly ? shipHasStatus(node) : globalAutoshipOnly ? shipMatchesAutoshipFilter(node) : (!lq || shipName.includes(lq));
        let anyItemMatches = false;
        node.querySelectorAll(':scope .ship-body > .card').forEach((cardEl) => {
          const itemName = cardEl.querySelector('.card-name')?.textContent || '';
          const itemMatches = !filterActive || shipMatches
            || (globalReceiveOnly ? false : globalAutoshipOnly ? cardMatchesAutoshipFilter(cardEl) : itemName.toLowerCase().includes(lq));
          setHide(cardEl, !itemMatches);
          if (itemMatches) anyItemMatches = true;
        });
        setHide(node, filterActive && !shipMatches && !anyItemMatches);
      } else if (node.classList.contains('card')) {
        if (node.classList.contains('card--divider')) {
          setHide(node, filterActive);
          return;
        }
        // A loose card belongs to no merchant, so it can never satisfy a
        // pinned-merchant filter -- hide it outright while one is active.
        if (merchantActive) { node.classList.add('search-hide'); return; }
        const itemName = node.querySelector('.card-name')?.textContent || '';
        const itemMatches = !filterActive
          || (globalReceiveOnly ? false : globalAutoshipOnly ? cardMatchesAutoshipFilter(node) : itemName.toLowerCase().includes(lq));
        setHide(node, !itemMatches);
      }
    });
    // Hide the whole month column once a search/filter is active and none
    // of its own content matches -- same idea as an unmatched shipment/card
    // already being hidden, just one level up, so a search doesn't leave a
    // string of empty columns cluttering the board. A shipment that matches
    // purely by its own name (kept visible even with zero matching items --
    // see shipMatches above) still counts as "has content" here, same as it
    // does everywhere else. Dividers are never real content.
    const anyVisible = [...list.children].some((node) =>
      !node.classList.contains('card--divider') && !node.classList.contains('search-hide')
      && (!node.classList.contains('month-aux') || node.classList.contains('month-warn') || node.classList.contains('month-warn-tail'))); // matching Needs Attention rows count as content
    monthEl.classList.toggle('search-hide', filterActive && !anyVisible);
    recalcTotalsFor(monthEl);
  }

  // A card/shipment carries its own search-hide class with it wherever it's
  // moved to -- recalcAll only ever READS that class (via hiddenBySearch),
  // it never re-evaluates it -- so moving something across months while a
  // search/filter is active used to leave stale results behind: the
  // destination month's real matches stayed hidden under whatever state
  // they had before the move, and the origin month kept showing as
  // non-empty even once nothing left in it actually matched. Called after
  // every operation that changes which month a card or shipment lives in
  // (Move to/Copy to a month, and drag-and-drop's onEnd below) so the
  // filter gets a fresh pass over whichever month(s) were actually
  // touched -- a no-op when no filter is active.
  function reapplySearchTo(monthEl) {
    if (!monthEl) return;
    if (!globalAutoshipOnly && !globalAttentionOnly && !globalReceiveOnly && !globalSearchQuery.trim() && !globalPinnedMerchant) return;
    applyMonthSearch(monthEl, globalSearchQuery);
  }

  // ── header search-all-months box: the only search UI now (per-month
  //    search boxes and the "Clear Filters" button are gone -- this filters
  //    every month at once, and its own × already does what Clear Filters
  //    did). globalSearchQuery is the one source of truth recalcAll/
  //    recalcTotalsFor read to know whether a search is active. ──
  (function initGlobalSearch() {
    const input = document.getElementById('global-search-input');
    const clearBtn = document.getElementById('global-search-clear');
    const box = document.querySelector('.global-search-box');
    const autoshipBtn = document.getElementById('inv-autoship-btn');
    if (!input || !box) return;
    const refresh = refreshBoardFilters;
    // Any text-search entry point turns the Autoship filter back off -- the
    // two are mutually exclusive views over the same board. Typing here
    // also drops an active pinned-merchant filter straight into plain
    // freeform text search, rather than stacking "pinned merchant AND
    // text" the way it used to -- the pin chip itself stays pinned, just
    // deselected (same as unpinning-by-tap already does).
    function applyToAllMonths(q, wasFiltered = !!(globalSearchQuery || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant)) {
      globalSearchQuery = q;
      globalAutoshipOnly = false;
      globalAttentionOnly = false; globalReceiveOnly = false;
      globalPinnedMerchant = '';
      // Clearing a filter returns to the root of the board (first month)
      refresh(!q.trim() && wasFiltered);
    }
    box.addEventListener('click', () => input.focus());
    input.addEventListener('input', () => applyToAllMonths(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { input.value = ''; applyToAllMonths(''); input.blur(); }
    });
    // The × is the one "clear everything" affordance -- text, Autoship, and
    // an active pinned-merchant selection all reset together (the pinned
    // chips themselves stay pinned, just deselected -- see globalPinnedMerchant).
    clearBtn.addEventListener('click', () => {
      const wasFiltered = !!(globalSearchQuery || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
      input.value = '';
      globalPinnedMerchant = '';
      applyToAllMonths('', wasFiltered);
      input.blur();
    });
    // Esc, in order:
    //  1. on the board, whatever is being edited (a name, a note, a price, a quantity ...) lets go of the focus -- and that is ALL this press
    //     does (the same press must not also clear a selection or the filters: see __escBlurred below);
    //  2. with nothing being typed in, it is the ×: every filter off. That is the LAST thing Esc does -- it first belongs to whatever is open
    //     (a menu, a dialog, a picker, the Inventory window, the settings panel) and to a selection (items / months picked in the strip), which
    //     their own handlers close or clear on the same key.
    // This runs in the capture phase, so it sees that state as it was before they ran. (The search box in the header has its own Esc: it
    // empties itself and lets go. Fields in dialogs and the Inventory window belong to those, which close on Esc.)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const ae = document.activeElement;
      if (ae && ae.matches && ae.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
        if (ae.closest('#tab-board')) { e.__escBlurred = true; ae.blur(); } // (blurring commits the edit, as Enter does)
        return; // (typing: this press is the field's)
      }
      if (!anyFilterOn() || clearBtn.disabled) return;
      if (activeCtxMenu || activePicker || selected.size || stripSel.size) return;
      if (document.getElementById('inv-modal-ov')?.classList.contains('open') || document.getElementById('settings-panel')?.classList.contains('open')) return;
      const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      if ([...document.querySelectorAll('.scan-overlay, .autoship-cal, .warn-ign-pop, .inv-picker, .price-tip, .ship-ctx-menu')].some(shown)) return;
      e.preventDefault();
      clearBtn.click(); // (the same as clicking it: text, Autoship, Attention, Receive and the pinned merchant all reset)
    }, true);
    // Header "Autoship" button -- same board-wide filtering path as the
    // search box, just matched on a saved Autoship link instead of text.
    // Toggles: clicking again while already active turns it back off.
    autoshipBtn?.addEventListener('click', () => {
      globalAutoshipOnly = !globalAutoshipOnly;
      globalAttentionOnly = false; globalReceiveOnly = false;
      input.value = '';
      globalSearchQuery = '';
      globalPinnedMerchant = '';
      refresh();
    });
    // Header "Attention" button -- only the Needs Attention sections, in every month that
    // has one. Another board-wide filter: toggling it clears the others (and vice versa).
    document.getElementById('warn-only-btn')?.addEventListener('click', () => {
      const wasFiltered = !!(globalSearchQuery || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
      globalAttentionOnly = !globalAttentionOnly;
      globalReceiveOnly = false;
      globalAutoshipOnly = false;
      globalPinnedMerchant = '';
      globalSearchQuery = '';
      input.value = '';
      refresh(!globalAttentionOnly && wasFiltered); // turning it off returns to the first month, like clearing a search
    });
    // Phones: one "Filters" button whose menu holds Autoship and Needs Attention (the two buttons
    // themselves are hidden there; the menu items just press them, so both paths do the same thing)
    document.getElementById('filters-btn')?.addEventListener('click', (e) => {
      e.stopPropagation(); // (a document click closes any open menu)
      const btn = e.currentTarget;
      if (activeCtxMenu && activeCtxMenu._filtersMenu) { closeCtxMenu(); return; }
      closeCtxMenu();
      const menu = document.createElement('div');
      menu.className = 'ship-ctx-menu';
      menu._filtersMenu = true;
      [['Autoship', globalAutoshipOnly, 'inv-autoship-btn'], ['Needs Attention', globalAttentionOnly, 'warn-only-btn']].forEach(([label, on, id]) => {
        const item = document.createElement('div');
        item.className = 'ship-ctx-item' + (on ? ' ctx-active' : '');
        item.dataset.filter = id;
        item.textContent = label;
        item.addEventListener('click', () => { closeCtxMenu(); document.getElementById(id)?.click(); });
        menu.appendChild(item);
      });
      const r = btn.getBoundingClientRect();
      menu.style.left = r.left + 'px';
      menu.style.top = (r.bottom + 4) + 'px';
      document.body.appendChild(menu);
      activeCtxMenu = menu;
      requestAnimationFrame(() => {
        const mr = menu.getBoundingClientRect();
        if (mr.right > window.innerWidth - 8) menu.style.left = Math.max(8, window.innerWidth - mr.width - 8) + 'px';
      });
    });
    // Header "Receive" button (and the round one above Inventory on a phone): only orders with a
    // Status. Another board-wide filter, exclusive with the rest.
    ['recv-btn', 'recv-fab-btn'].forEach((id) => document.getElementById(id)?.addEventListener('click', () => {
      const wasFiltered = !!(globalSearchQuery || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
      globalReceiveOnly = !globalReceiveOnly;
      globalAttentionOnly = false;
      globalAutoshipOnly = false;
      globalPinnedMerchant = '';
      globalSearchQuery = '';
      input.value = '';
      refresh(!globalReceiveOnly && wasFiltered);
    }));
    // "/" jumps to the search box, same convention as GitHub/Slack/etc --
    // only when nothing else is already capturing keystrokes (typing "/"
    // into a notes field or an item name shouldn't get hijacked).
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const ae = document.activeElement;
      const isTyping = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA'
        || ae.tagName === 'SELECT' || ae.isContentEditable);
      if (isTyping) return;
      e.preventDefault();
      input.focus();
    });
  })();

  function newCard(name) {
    const id = uid('c_');
    const inv = INV_MAP[(name || '').trim().toLowerCase()];
    const untracked = !inv; // free-text if not found in Inventory
    STATE.cardData[id] = {
      name: name || 'New supplement',
      amount: inv ? inv.amount : 0,
      dose: inv ? inv.dose : 0,
      bottleSize: inv ? inv.bottleSize : 0,
      loggedOn: inv ? inv.loggedOn : isoToday(),
      price: '', qty: 1, includeInMonthTotal: true,
      untracked,
    };
    return id;
  }
  function finishAdd(node) {
    recalcAll(); persist();
  }

  // Shared by showItemPicker/showMerchantPicker: both portal to <body> with
  // position:absolute in document coordinates (so overflow:hidden on an
  // ancestor like .shipment can't clip them, and the page can scroll to
  // reveal the full list), anchored just below/left-aligned with the
  // trigger. Clamped so no edge ever runs past the viewport, with PAD kept
  // as breathing room even after clamping.
  // Width+left are computed and applied together BEFORE the element ever
  // touches the DOM, not measured-then-corrected after appending: a mobile
  // browser that sees an absolutely-positioned element wider than the
  // device, even for one frame, responds by permanently widening its own
  // layout viewport to fit it -- after which window.innerWidth itself has
  // grown to match the overflow, so every clamp computed from it afterward
  // is measuring a viewport that no longer matches the real screen. Only
  // vertical (bottom-edge) clamping still happens post-append, since
  // vertical overflow doesn't trigger that same reflow-and-widen behavior.
  function positionPortalPopover(picker, anchor, minWidth) {
    const PAD = 8;
    const rect = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const width = Math.min(Math.max(minWidth, rect.width), vw - PAD * 2);
    const minLeft = window.scrollX + PAD;
    const maxLeft = window.scrollX + vw - width - PAD;
    const left = Math.max(minLeft, Math.min(rect.left + window.scrollX, maxLeft));
    picker.style.position = 'absolute';
    picker.style.left = left + 'px';
    picker.style.top = (rect.bottom + window.scrollY + 4) + 'px';
    picker.style.width = width + 'px';
    document.body.appendChild(picker);
    // Flipping above the trigger when the list would overflow the bottom
    // makes sense on desktop (plenty of vertical room either way, and the
    // whole list is worth seeing) but is actively disruptive on mobile: the
    // list here has no height cap of its own, so flipping could shove the
    // search box -- the part that actually matters, since typing narrows
    // the list down to a handful of matches anyway -- all the way up to
    // the top of the screen, far from the button that opened it. On a
    // coarse pointer, just stay anchored below the trigger and let the
    // list run past the bottom of the viewport; the page can scroll to it.
    if (!window.matchMedia('(pointer: coarse)').matches) {
      requestAnimationFrame(() => {
        const pr = picker.getBoundingClientRect();
        if (pr.bottom > window.innerHeight - PAD) {
          picker.style.top = Math.max(PAD, rect.top + window.scrollY - pr.height - 4) + 'px';
        }
      });
    }
  }

  // Earliest current-or-future month (abbreviated name, e.g. "Oct") where
  // `matchesMonth` finds a hit -- same month-abbreviation display the
  // Inventory tab's own "Next Order" column already uses, reused here so
  // the +Item/+Order pickers can show e.g. "Oct" instead of a plain "In
  // List" tag for something that already has an upcoming occurrence.
  function nextBoardMonth(matchesMonth) {
    const today = SB.today();
    const curKey = today.getFullYear() * 12 + today.getMonth();
    for (const m of board.querySelectorAll('.month')) {
      const mname = m.querySelector('.mname')?.textContent.trim();
      const year = parseInt(m.querySelector('.msub')?.textContent.trim(), 10);
      // (Black Friday / Prime Day count too: they are columns of the board, between Nov/Dec and Jun/Jul)
      const key = mname && year ? monthSortKey(mname, year) : NaN;
      if (!(key >= 0)) continue;
      if (key < curKey) continue;
      if (matchesMonth(m)) return mname;
    }
    return null;
  }

  // ── Inventory picklist shown when "+ Item" is clicked ──────────────────
  let activePicker = null;
  function showItemPicker(anchor, onSelect, fromFilter = null) {
    closeItemPicker();

    // Names on the board right now — exclude ghost cards (they're projections, not real orders)
    const onBoard = new Set(
      [...board.querySelectorAll('.card[data-id]:not(.card--ghost)')].map((el) => {
        const c = STATE.cardData[el.dataset.id];
        return c ? c.name.trim().toLowerCase() : '';
      }).filter(Boolean)
    );

    // Enrich each inventory entry using projected state after all board orders
    function countCoveredMonths(runOut) {
      if (!runOut) return 0;
      const today = SB.today();
      let count = 0;
      let m = new Date(today.getFullYear(), today.getMonth() + 1, 1);
      for (let i = 0; i < 12; i++) {
        // covered if runOut reaches at least 7 days into this calendar month
        const threshold = new Date(m.getFullYear(), m.getMonth(), 8);
        if (runOut >= threshold) { count++; m = new Date(m.getFullYear(), m.getMonth() + 1, 1); }
        else break;
      }
      return count;
    }

    const allItems = Object.values(INV_MAP).map((inv) => {
      const hasDose = inv.dose && inv.loggedOn;
      let tier = 'ok', meta = null, bars = 0;
      if (hasDose) {
        const key = inv.name.trim().toLowerCase();
        const proj = PROJ_MAP[key];
        let daysLeft, runOut;
        if (proj) {
          // already has orders on the board — show state after all of them
          daysLeft = proj.daysLeft;
          runOut = proj.runOut;
        } else {
          // not on the board yet — show current inventory state
          const r = SB.calc(inv);
          daysLeft = r.curDaysLeft;
          runOut = r.curRunOut;
        }
        const base = SB.tier(daysLeft, thr());
        tier = base !== 'ok' ? base : (daysLeft <= 45 ? 'reorder' : 'ok');
        meta = `${Math.round(daysLeft)}d · ${SB.fmtDateShort(runOut)}`;
        bars = countCoveredMonths(runOut);
      }
      const key = inv.name.trim().toLowerCase();
      const inList = onBoard.has(key);
      // Only worth scanning the board for a next-occurrence month when the
      // item is actually in play somewhere -- otherwise there's nothing to
      // find and nextBoardMonth would just return null anyway.
      const nextOrder = inList ? nextBoardMonth((m) => [...m.querySelectorAll('.card[data-id]')].some((el) => {
        const c = STATE.cardData[el.dataset.id];
        return c && c.name.trim().toLowerCase() === key;
      })) : null;
      return { name: inv.name, froms: inv.froms || [], tier, meta, bars, inList, nextOrder };
    }).sort((a, b) => a.name.localeCompare(b.name));

    // When called from a shipment, limit to items whose From matches the merchant name
    const items = fromFilter
      ? allItems.filter((it) => it.froms.some((f) => f.toLowerCase() === fromFilter.toLowerCase()))
      : allItems;

    const names = items.map((it) => it.name);

    const picker = document.createElement('div');
    picker.className = 'inv-picker';
    picker.innerHTML = `
      <input class="inv-picker-search" type="text" placeholder="Search or type a name…" autocomplete="off" />
      <ul class="inv-picker-list"></ul>`;

    const input = picker.querySelector('.inv-picker-search');
    const list = picker.querySelector('.inv-picker-list');

    function renderList(q) {
      const lq = q.toLowerCase();
      const matches = q ? items.filter((it) => it.name.toLowerCase().includes(lq)) : items;
      list.innerHTML = '';
      // "Use as typed" option when the query doesn't exactly match an Inventory item
      if (q && !names.some((n) => n.toLowerCase() === lq)) {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt inv-picker-free';
        li.tabIndex = 0;
        li.textContent = `+ Add "${q}"`;
        li.dataset.name = q;
        list.appendChild(li);
      }
      matches.slice(0, 50).forEach(({ name, tier, meta, bars, inList, nextOrder }) => {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt' + (tier !== 'ok' && !inList ? ` is-${tier}` : '') + (inList ? ' is-inlist' : '');
        li.tabIndex = 0;
        li.dataset.name = name;
        const left = document.createElement('span');
        left.className = 'ipm-left';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'ipm-name';
        nameSpan.textContent = name;
        left.appendChild(nameSpan);
        if (inList) {
          const tag = document.createElement('em');
          tag.className = 'ipm-inlist';
          // The month of its next upcoming occurrence (same abbreviated
          // display the Inventory tab's own "Next Order" column uses) is
          // more useful here than a bare "already in list" flag -- it's on
          // the board regardless, this says *when*. Falls back to the old
          // label only in the edge case where it's on the board solely as
          // a locked/past order with nothing current or upcoming.
          tag.textContent = nextOrder || 'In List';
          left.appendChild(tag);
        }
        li.appendChild(left);
        if (meta) {
          const metaSpan = document.createElement('span');
          metaSpan.className = 'ipm-meta';
          metaSpan.textContent = meta;
          li.appendChild(metaSpan);
        }
        if (bars > 0) {
          const barsSpan = document.createElement('span');
          barsSpan.className = 'ipm-bars';
          for (let i = 0; i < Math.min(bars, 6); i++) {
            const b = document.createElement('span');
            b.className = 'ipm-bar';
            barsSpan.appendChild(b);
          }
          li.appendChild(barsSpan);
        }
        list.appendChild(li);
      });
      if (!matches.length && !q) {
        const li = document.createElement('li');
        li.className = 'inv-picker-empty';
        li.textContent = 'No Inventory connected — type a name';
        list.appendChild(li);
      }
    }

    function commit(name) {
      closeItemPicker();
      const id = newCard(name);
      onSelect(id);
    }

    input.addEventListener('input', () => renderList(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeItemPicker(); return; }
      if (e.key === 'Enter') {
        e.preventDefault(); // suppress keypress on the contenteditable card-name that focus lands on
        const first = list.querySelector('.inv-picker-opt');
        if (first) commit(first.dataset.name);
        else if (input.value.trim()) commit(input.value.trim());
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.inv-picker-opt')?.focus(); }
    });
    list.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.closest('.inv-picker-opt')?.click(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); const p = e.target.previousElementSibling; if (p) p.focus(); else input.focus(); }
      if (e.key === 'Escape') closeItemPicker();
    });
    list.addEventListener('click', (e) => {
      const opt = e.target.closest('.inv-picker-opt');
      if (opt) commit(opt.dataset.name);
    });

    positionPortalPopover(picker, anchor, 360);
    activePicker = picker;
    renderList('');
    input.focus();

    setTimeout(() => {
      document.addEventListener('click', outsideClick, true);
    }, 0);
    function outsideClick(e) {
      if (!picker.contains(e.target) && e.target !== anchor) closeItemPicker();
    }
    picker._outsideClick = outsideClick;
  }

  function closeItemPicker() {
    if (!activePicker) return;
    document.removeEventListener('click', activePicker._outsideClick, true);
    activePicker.remove();
    activePicker = null;
  }

  function createShipment(monthEl, name) {
    const list = monthEl.querySelector('.month-list');
    const sid = uid('s_');
    STATE.shipmentData[sid] = { name: name || 'New merchant', notes: '' };
    const node = el(shipmentHTML({ type: 'shipment', id: sid, cards: [] }));
    list.prepend(node);
    makeShipSortable(node.querySelector('.ship-body'));
    recalcAll(); persist();
    if (!name) {
      const nm = node.querySelector('.ship-name');
      nm.focus({ preventScroll: true }); selectAll(nm); // the glide below does the scrolling
    }
    // It lands below whatever sits above the orders (Preemptive, Needs Attention),
    // maybe off screen -- glide to it like every other jump on the board.
    requestAnimationFrame(() => scrollElementIntoBoardView(node));
    return node;
  }

  // ── Merchant picklist shown when "+ Order" is clicked ──────────────────
  // Same look/behavior as the "+ Item" picker above, but the list comes from
  // the distinct Annual Sale / Off-Cycle / Anyday values across Inventory
  // rather than item names, and "already on the board" is checked board-wide
  // (not just this month) so its own next-order month, shown below, can
  // genuinely differ from whichever month's "+ Order" button opened this.
  function showMerchantPicker(anchor, monthEl) {
    closeItemPicker();

    const onBoard = new Set(
      [...board.querySelectorAll('.shipment .ship-name')].map((n) => n.textContent.trim().toLowerCase()).filter(Boolean)
    );

    const seen = new Set();
    const names = [];
    Object.values(INV_MAP).forEach((inv) => {
      (inv.froms || []).forEach((f) => {
        const key = f.trim().toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        names.push(f.trim());
      });
    });
    names.sort((a, b) => a.localeCompare(b));

    const picker = document.createElement('div');
    picker.className = 'inv-picker';
    picker.innerHTML = `
      <input class="inv-picker-search" type="text" placeholder="Search or type a merchant…" autocomplete="off" />
      <ul class="inv-picker-list"></ul>`;

    const input = picker.querySelector('.inv-picker-search');
    const list = picker.querySelector('.inv-picker-list');

    function renderList(q) {
      const lq = q.toLowerCase();
      const matches = q ? names.filter((n) => n.toLowerCase().includes(lq)) : names;
      list.innerHTML = '';
      if (q && !names.some((n) => n.toLowerCase() === lq)) {
        const li = document.createElement('li');
        li.className = 'inv-picker-opt inv-picker-free';
        li.tabIndex = 0;
        li.textContent = `+ Add "${q}"`;
        li.dataset.name = q;
        list.appendChild(li);
      }
      matches.slice(0, 50).forEach((name) => {
        const key = name.toLowerCase();
        const inList = onBoard.has(key);
        // Same next-occurrence-month substitution as the "+ Item" picker,
        // just matched against shipment names instead of card names.
        const nextOrder = inList ? nextBoardMonth((m) => [...m.querySelectorAll('.shipment .ship-name')]
          .some((n) => n.textContent.trim().toLowerCase() === key)) : null;
        const li = document.createElement('li');
        li.className = 'inv-picker-opt' + (inList ? ' is-inlist' : '');
        li.tabIndex = 0;
        li.dataset.name = name;
        const left = document.createElement('span');
        left.className = 'ipm-left';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'ipm-name';
        nameSpan.textContent = name;
        left.appendChild(nameSpan);
        if (inList) {
          const tag = document.createElement('em');
          tag.className = 'ipm-inlist';
          tag.textContent = nextOrder || 'In List';
          left.appendChild(tag);
        }
        li.appendChild(left);
        list.appendChild(li);
      });
      if (!matches.length && !q) {
        const li = document.createElement('li');
        li.className = 'inv-picker-empty';
        li.textContent = 'No merchants found — type a name';
        list.appendChild(li);
      }
    }

    function commit(name) {
      closeItemPicker();
      createShipment(monthEl, name);
    }

    input.addEventListener('input', () => renderList(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeItemPicker(); return; }
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = list.querySelector('.inv-picker-opt');
        if (first) commit(first.dataset.name);
        else if (input.value.trim()) commit(input.value.trim());
      }
      if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.inv-picker-opt')?.focus(); }
    });
    list.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.closest('.inv-picker-opt')?.click(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); const p = e.target.previousElementSibling; if (p) p.focus(); else input.focus(); }
      if (e.key === 'Escape') closeItemPicker();
    });
    list.addEventListener('click', (e) => {
      const opt = e.target.closest('.inv-picker-opt');
      if (opt) commit(opt.dataset.name);
    });

    positionPortalPopover(picker, anchor, 360);
    activePicker = picker;
    renderList('');
    input.focus();

    setTimeout(() => {
      document.addEventListener('click', outsideClick, true);
    }, 0);
    function outsideClick(e) {
      if (!picker.contains(e.target) && e.target !== anchor) closeItemPicker();
    }
    picker._outsideClick = outsideClick;
  }

  function selectAll(node) {
    const r = document.createRange();
    r.selectNodeContents(node);
    const s = window.getSelection();
    s.removeAllRanges(); s.addRange(r);
  }

  // An order is renamed with a right-click on its title (or "Rename" in its menu): it turns editable, holds the
  // whole name selected, and goes back to plain text when it loses focus (see the blur handler below).
  function startShipRename(nameEl) {
    if (!nameEl || nameEl.hasAttribute('contenteditable')) return;
    nameEl.setAttribute('contenteditable', 'true');
    nameEl.focus({ preventScroll: true }); // (the board is already gliding to the order, or it is in view)
    selectAll(nameEl);
  }
  board.addEventListener('contextmenu', (e) => {
    const n = e.target.closest && e.target.closest('.ship-name');
    if (!n || n.hasAttribute('contenteditable')) return; // (while renaming, the browser's own menu stays available)
    e.preventDefault();
    startShipRename(n);
  });

  // Value a contenteditable held when it was last focused -- so a blur that
  // didn't actually change anything (see the month-notes case below) can
  // skip persist() instead of writing the exact same board state again.
  const focusValues = new WeakMap();
  board.addEventListener('focus', (e) => {
    if (e.target.matches('[contenteditable]')) focusValues.set(e.target, e.target.textContent);
  }, true);

  board.addEventListener('blur', (e) => {
    if (e.target.matches('[contenteditable]')) {
      const t = e.target;
      const before = focusValues.get(t);
      const changed = before === undefined || before !== t.textContent;
      // The sync-banner diagnostics traced the repeated spurious writes to
      // THIS handler (an HTMLDivElement blurring -- the only contenteditable
      // <div> on the board is .card-name, so it's an untracked item's name
      // field losing focus with nobody having touched it) -- and then to a
      // brand new, never-typed-into .month-notes span blurring with empty
      // text. Something is focusing these elements without any user input;
      // until that's found, this at least stops the no-op write it causes:
      // if the text is identical to what it was when focus started, skip
      // persist() entirely rather than re-saving the unchanged board.
      console.log(
        '[blur-persist]', new Date().toISOString(),
        'tag=' + t.tagName, 'class=' + t.className,
        'cardId=' + (t.closest('.card')?.dataset.id || '—'),
        'shipId=' + (t.closest('.shipment')?.dataset.id || '—'),
        'monthId=' + (t.closest('.month')?.dataset.id || '—'),
        'text=' + JSON.stringify((t.textContent || '').slice(0, 40)),
        'changed=' + changed,
        'stillConnected=' + t.isConnected,
      );
      focusValues.delete(t);
      if (changed && t.matches('.ship-name')) propagateShipmentRename(t);
      if (t.matches('.ship-name')) t.removeAttribute('contenteditable'); // (back to plain text until the next right-click)
      if (changed && t.matches('.card-notes')) {
        // The root's note carries the series' end -- see planEndSeries.
        const nid = t.closest('.card')?.dataset.id;
        const nc = nid && STATE.cardData[nid];
        if (nc && !nc.ghostOf && nc.recur) syncGhosts(nid);
      }
      if (changed) persist();
      // Collapse back to the icon/menu-triggered closed state if the field
      // was opened (by tap or "Add Notes") and left blank -- otherwise an
      // empty notes row would stay visibly open forever after one stray tap.
      // A field that already had a saved value is never collapsed this way
      // since it only runs when textContent is empty. Skipped when focus is
      // headed straight for the notes-toggle button: that's the user
      // re-clicking the icon to collapse it themselves (see 'toggle-notes'),
      // and blur firing first here would strip .notes-open out from under
      // that click, which would then see it already gone and reopen it.
      if (t.matches('.card-notes, .month-notes, .ship-notes') && !t.textContent.trim()
          && !e.relatedTarget?.closest('.notes-toggle')) {
        (t.closest('.card') || t.closest('.month-notes-row') || t.closest('.shipment'))
          ?.classList.remove('notes-open');
      }
    }
    if (e.target.matches('input[data-field="price"], input[data-field="qty"]')) {
      const t = e.target;
      const cardEl = t.closest('.card');
      const id = cardEl.dataset.id;
      const c = STATE.cardData[id];
      const field = t.dataset.field;
      const raw = t.value.trim();
      let val;
      // A genuinely blank Price is its own meaningful state -- not the same
      // as "0" -- since it's the withdraw/deposit trigger for quantity-mode
      // Inventory items (see calcQtyCard/isQtyMode). Qty has no such
      // distinction, so it still collapses an empty field to 0 as before.
      if (raw === '' && field === 'price') {
        val = '';
      } else {
        val = raw === '' ? 0 : evalExpr(raw);
        // Invalid expression (e.g. left mid-typing, like "12*") -- fall back to
        // whatever was last successfully committed rather than zeroing it out.
        // Negative is only rejected for Qty (ordering a negative number of
        // bottles doesn't mean anything) -- Price allows it intentionally, for
        // credit/discount/coupon lines with a negative amount.
        if (isNaN(val) || !isFinite(val) || (field === 'qty' && val < 0)) val = c[field] || 0;
        // Round to cents/hundredths to clean up floating-point noise (e.g.
        // 12.5*2 -> 25.000000000000004) -- not to a whole number. Qty is
        // legitimately fractional (half a bottle, .5), same as Price.
        val = Math.round(val * 100) / 100;
        if (field === 'price' && !isPlainNumber(raw)) val = calcPrice(val); // (a worked-out amount: whole dollars when Show Cents is off)
      }
      c[field] = val;
      t.value = field === 'qty' ? fmtCompact(val) : fmtPriceField(val);
      if (!c.ghostOf && c.recur) propagateFieldToGhosts(id, field, val);
      recalcAll();
      persist();
    }
  }, true);
  board.addEventListener('paste', (e) => {
    if (e.target.matches('[contenteditable]')) {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, text);
    }
  });
  board.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[contenteditable]')) {
      e.preventDefault(); e.target.blur();
    }
    // "-" toggles the sign of whatever's already in the Price field (same
    // as clicking the circle) instead of literally inserting a minus
    // character -- one field-wide toggle reads more clearly than a "-"
    // that could end up buried mid-expression depending on cursor
    // position. But an EMPTY field has nothing to toggle yet -- typing "-"
    // there is someone starting a negative number from scratch ("-" then
    // "15"), so let it insert normally instead of silently swallowing it
    // (toggling committed-but-unset price 0 to -0 is a no-op that displays
    // as blank either way, which is exactly what made this look broken).
    if (e.key === '-' && e.target.matches('input[data-field="price"]') && e.target.value.trim() !== '') {
      e.preventDefault();
      togglePriceSign(e.target);
    }
  });

  // ── card/shipment context menus, opened via the grip button ──
  let activeCtxMenu = null;
  function closeCtxMenu() {
    if (activeCtxMenu) { activeCtxMenu.remove(); activeCtxMenu = null; }
  }
  // Right-clicking an open menu PINS it: it no longer closes when the pointer leaves it (the hover menus do), nor is it swapped
  // for another by hovering something else, until you click somewhere outside it (or press Escape / pick an item) -- so it can be
  // inspected in the browser's dev tools. (The browser's own right-click menu still appears.)
  document.addEventListener('contextmenu', (e) => {
    const m = e.target.closest && e.target.closest('.ship-ctx-menu');
    const own = !!(activeCtxMenu && activeCtxMenu._forBtn && activeCtxMenu._forBtn.contains && activeCtxMenu._forBtn.contains(e.target));
    if (!activeCtxMenu || !((m && m === activeCtxMenu) || own)) return;
    activeCtxMenu._pinned = true;
    activeCtxMenu.classList.add('is-pinned');
    cancelStageHoverClose(); cancelMonthCountHoverClose(); cancelGripHoverClose(); cancelGripHoverOpen();
  }, true);

  function buildCtxMenu(e, buildFn) {
    const menu = document.createElement('div');
    menu.className = 'ship-ctx-menu';
    function ctxItem(label, disabled, action, extraClass) {
      const d = document.createElement('div');
      d.className = 'ship-ctx-item' + (disabled ? ' ctx-disabled' : '') + (extraClass ? ' ' + extraClass : '');
      d.textContent = label;
      if (!disabled) d.addEventListener('mousedown', (ev) => { ev.preventDefault(); });
      if (!disabled) d.addEventListener('click', () => { closeCtxMenu(); action(); });
      return d;
    }
    function ctxDivider() {
      const d = document.createElement('div'); d.className = 'ship-ctx-divider'; return d;
    }
    // A label plus a month dropdown: the next MONTH_PICK_COUNT months starting
    // with the current one ("Nov '26", "Dec '26", "Jan '27", ...), whether or not
    // the board has a column for them yet -- a month that isn't on the board is
    // created when it's picked. Starts blank; choosing a month runs the action
    // against it straight away and closes the menu.
    function ctxMonthPick(label, currentMonthEl, onPick) {
      const now = SB.today();
      // (Black Friday / Prime Day appear in the list right after the month they follow)
      const months = [];
      for (let i = 0; i < MONTH_PICK_COUNT; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
        const yy = " '" + String(d.getFullYear()).slice(-2);
        months.push({ year: d.getFullYear(), mIdx: d.getMonth(), label: MONTH_NAMES[d.getMonth()] + yy });
        pseudoNamesAfter(d.getMonth()).forEach((pn) => months.push({ year: d.getFullYear(), mIdx: d.getMonth(), pseudo: pn, label: pn + yy }));
      }
      const row = document.createElement('div');
      row.className = 'ship-ctx-pick';
      const cap = document.createElement('span');
      cap.textContent = label;
      const sel = document.createElement('select');
      sel.innerHTML = '<option value="">Month</option>' + months.map((m, i) => `<option value="${i}">${m.label}</option>`).join('');
      // Keep the context menu from closing when the native dropdown is used
      ['mousedown', 'click'].forEach((t) => sel.addEventListener(t, (ev) => ev.stopPropagation()));
      sel.addEventListener('change', () => {
        const m = months[Number(sel.value)];
        if (!m) return;
        closeCtxMenu();
        onPick(ensureMonthEl(m.year, m.mIdx, m.pseudo));
      });
      row.append(cap, sel);
      return row;
    }
    buildFn(menu, ctxItem, ctxDivider, ctxMonthPick);
    // Shared trailing section on every context menu (card or shipment) --
    // an explicit way to back out, same effect as tapping outside the menu.
    // Mainly for touch, where there's no obvious "click elsewhere" gesture
    // once you're already looking at a popover menu.
    menu.appendChild(ctxDivider());
    menu.appendChild(ctxItem('Close Menu', false, () => {}));
    // A menu opened from a card/shipment grip must never sit ON the grip: the
    // grip is also the drag handle, and a menu parked over it (the viewport
    // clamp below used to flip a tall one upward until it covered the grip)
    // takes the drag away from someone who simply waited a moment. `avoid` is
    // the grip's rect -- passed by the hover-open, or read off a real click's
    // target -- and the menu is placed beside it instead.
    const avoid = e.avoidRect || e.target?.closest?.('.card-grip, .ship-grip')?.getBoundingClientRect() || null;
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    if (avoid) menu.style.visibility = 'hidden'; // no flash at the provisional spot
    document.body.appendChild(menu);
    activeCtxMenu = menu;
    requestAnimationFrame(() => {
      const r = menu.getBoundingClientRect();
      if (avoid) {
        const GAP = 6, M = 8, vw = window.innerWidth, vh = window.innerHeight;
        // Beside the grip: to its right if that fits, else its left, top-aligned
        // with it and clamped into the viewport vertically.
        let left = avoid.right + GAP;
        if (left + r.width > vw - M) left = avoid.left - GAP - r.width;
        let top = Math.max(M, Math.min(avoid.top, vh - r.height - M));
        // A viewport too narrow for either side: stack under (or over) the grip instead.
        if (left < M) {
          left = Math.max(M, Math.min(avoid.left, vw - r.width - M));
          top = avoid.bottom + GAP + r.height <= vh - M ? avoid.bottom + GAP : Math.max(M, avoid.top - GAP - r.height);
        }
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
        menu.style.visibility = '';
        return;
      }
      // Horizontal: flip to the pointer's left if it would run past the right
      // edge, then clamp into the screen either way (the flip alone put a menu
      // wider than the space to the pointer's left at a negative x).
      {
        const vw = document.documentElement.clientWidth || window.innerWidth;
        let left = e.clientX;
        if (left + r.width > vw - 8) left = e.clientX - r.width;
        left = Math.max(8, Math.min(left, vw - r.width - 8));
        menu.style.left = left + 'px';
      }
      // Vertical: shift up if it would run past the bottom, same as before,
      // but also clamp the result so a menu taller than the viewport (or
      // one opened near the very top) never ends up with its top above 0 --
      // it should hug the nearest edge rather than getting cut off either
      // way, instead of always originating at the click's own y position.
      let top = r.bottom > window.innerHeight - 8 ? (e.clientY - r.height) : e.clientY;
      top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
      menu.style.top = top + 'px';
    });
  }

  // An item whose Autoship date is edited into a different calendar month
  // (10/20 -> 11/3, but not 10/20 -> 10/23) follows it to that month: into
  // the same-named order there if it came from one (same as the card menu's
  // "Move to" a month), else loose. Left where it is for: no date before or
  // after, the same month, a recurring ghost (it mirrors its root), an item
  // in a placed (locked) order, or a month that isn't on the board.
  function moveCardToAutoshipMonth(cardEl, oldIso, newIso) {
    const ym = (iso) => { const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso || ''); return m ? { y: +m[1], m: +m[2] } : null; };
    const a = ym(oldIso), b = ym(newIso);
    if (!cardEl || !a || !b || (a.y === b.y && a.m === b.m)) return false;
    const c = STATE.cardData[cardEl.dataset.id];
    if (!c || c.ghostOf || isCardLocked(cardEl.dataset.id)) return false;
    const monthEl = cardEl.closest('.month');
    const targetEl = board.querySelector('.month[data-id="' + MONTH_NAMES[b.m - 1] + '_' + b.y + '"]');
    if (!monthEl || !targetEl || targetEl === monthEl) return false;
    const container = cardEl.parentElement;
    let dest;
    if (container.classList.contains('ship-body')) {
      const shipName = (STATE.shipmentData[container.closest('.shipment').dataset.id] || {}).name || '';
      dest = findOrCreateShipInMonth(targetEl, shipName);
    } else {
      dest = targetEl.querySelector('.month-list');
    }
    dest.prepend(cardEl);
    reconcileMovedRecurring(cardEl);
    reapplySearchTo(monthEl);
    reapplySearchTo(targetEl);
    return true;
  }

  function findOrCreateShipInMonth(monthEl, shipName) {
    const existing = [...monthEl.querySelectorAll('.shipment')].find(s =>
      ((STATE.shipmentData[s.dataset.id] || {}).name || '').trim().toLowerCase() === shipName.trim().toLowerCase()
    );
    if (existing) return existing.querySelector('.ship-body');
    const sid = uid('s_');
    STATE.shipmentData[sid] = { name: shipName, notes: '' };
    const newEl = el(shipmentHTML({ type: 'shipment', id: sid, cards: [] }));
    monthEl.querySelector('.month-list').prepend(newEl);
    makeShipSortable(newEl.querySelector('.ship-body'));
    return newEl.querySelector('.ship-body');
  }

  // ── mobile: tap the grip/drag-handle → open its context menu ──
  // Long-press was tried first, but on touch it lost the race to iOS/
  // Android's own text-selection callout before our timer ever fired --
  // holding a finger on a card just triggered "Select/Copy", not our menu.
  // A plain tap on the drag handle is more reliable: that's the one spot on
  // a card/shipment already reserved for touch (dragging needs press-and-
  // move there), so a tap without movement is free to mean something else,
  // and it can't be mistaken for selecting text. Scoped to touch/coarse-
  // pointer devices only -- desktop uses the grip's own hover-to-open
  // instead (see the HOVER_CAPABLE wiring near openCardCtxMenu).
  (function initGripTapContextMenu() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    // Driven directly off touchstart/touchend rather than the synthetic
    // 'click' event: Sortable's own touch handling on this exact element
    // (it's the drag handle) calls preventDefault() on touchstart to stage
    // a possible drag, and per spec that suppresses the browser's synthetic
    // click for that whole gesture -- which is why the first tap only ever
    // "highlighted" the grip and a second, separate tap was needed to
    // actually register. Tracking the touch ourselves sidesteps that
    // entirely; e.preventDefault() on touchend still stops whatever
    // click Sortable/the browser might otherwise fire from double-handling it.
    const MOVE_TOLERANCE = 10;
    let startX = 0, startY = 0, gripTarget = null, moved = false;
    board.addEventListener('touchstart', (e) => {
      gripTarget = e.target.closest('.card-grip, .ship-grip') || null;
      moved = false;
      if (gripTarget) { const t = e.touches[0]; startX = t.clientX; startY = t.clientY; }
    }, { passive: true });
    board.addEventListener('touchmove', (e) => {
      if (!gripTarget) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE) moved = true;
    }, { passive: true });
    board.addEventListener('touchend', (e) => {
      const grip = gripTarget;
      gripTarget = null;
      if (!grip || moved) return;
      const cardEl = grip.closest('.card[data-id]');
      const shipEl = !cardEl ? grip.closest('.shipment') : null;
      if (!cardEl && !shipEl) return;
      e.preventDefault();
      const coords = { clientX: startX, clientY: startY };
      if (cardEl) openCardCtxMenu(cardEl, coords); else openShipCtxMenu(shipEl, coords);
    }, { passive: false });
  })();

  // ── mobile: same preventDefault-swallowed-click problem as the grip tap
  //    above, on a handful of other controls that live inside a draggable
  //    card/shipment -- Sortable's touch handling on the item they sit
  //    inside eats the first tap's synthetic click, so a real device needed
  //    a first tap to "focus" and a second to actually register (true even
  //    though these are all <button>s and COMMON.filter above already lists
  //    "button" -- filter alone isn't reliably enough on touch in practice,
  //    this reconstructed click is what actually fixed it). Same fix here:
  //    track the touch ourselves and fire the click by hand. Covers the
  //    notes icon, the include-in-total toggle, "+ Item"/"+ Order", the
  //    mobile Status menu button, the search-for-this-item name shortcut,
  //    the open-in-Inventory run-out metrics, and the inline Autoship
  //    date. Scoped to [data-act="search-item"] specifically, not bare .card-name -- an
  //    untracked item's name is a plain contenteditable there instead (no
  //    data-act), and this fix's own .click()+preventDefault() would
  //    otherwise swallow the tap needed to place a cursor and start
  //    editing it. ──
  (function initTapFix() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const SEL = '.notes-toggle, .incl-toggle, .add-btn, .ship-stage-select, .card-name[data-act="search-item"], .proj .pv[data-act="open-inv-item"], .autoship-date, .autoship-date-badge, .ship-autoship-date';
    const MOVE_TOLERANCE = 10, HOLD_MS = 450;
    let startX = 0, startY = 0, target = null, moved = false, holdTimer = 0, held = false;
    board.addEventListener('touchstart', (e) => {
      clearTimeout(holdTimer); held = false;
      target = e.target.closest(SEL) || null;
      moved = false;
      if (target) { const t = e.touches[0]; startX = t.clientX; startY = t.clientY; }
      // Holding an Entered order's "Receive" button opens the Status menu (to step back); a tap is the shortcut to Received
      if (target && target.classList.contains('is-receive')) {
        const mine = target;
        holdTimer = setTimeout(() => { if (target === mine && !moved) { held = true; openStageMenu(mine); } }, HOLD_MS);
      }
    }, { passive: true });
    board.addEventListener('touchmove', (e) => {
      if (!target) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE) { moved = true; clearTimeout(holdTimer); }
    }, { passive: true });
    board.addEventListener('touchend', (e) => {
      const el = target, wasHeld = held;
      target = null; held = false; clearTimeout(holdTimer);
      if (!el || moved) return;
      e.preventDefault();
      if (wasHeld) return; // (the hold already opened the menu: letting go is not a tap)
      el.click();
    }, { passive: false });
  })();

  // Builds and opens a card's (or divider's) context menu -- shared by the
  // card-grip button's click (see 'open-card-menu'), its tap-to-open (see
  // initGripTapContextMenu above), and its hover-to-open (see
  // HOVER_CAPABLE wiring, further down). e only needs clientX/clientY --
  // a synthetic tap/hover "event" is just a plain object with coordinates,
  // same contract buildCtxMenu already uses.
  // "Next/Previous Month" is the CALENDAR neighbour, whether or not the board has a column for it yet (a column
  // is made when the item actually moves -- see realizeMonth): from a real month the next REAL month (Black Friday /
  // Prime Day are only reachable through the month pickers); from a pseudo-month the real month it follows
  // (previous) or the one after that (next). Still none (disabled) at either end of the board.
  function stepMonthEl(allMonths, idx, dir) {
    const here = allMonths[idx];
    if (!here) return null;
    const fromPseudo = here.classList.contains('month--pseudo');
    let any = false;
    for (let j = idx + dir; j >= 0 && j < allMonths.length; j += dir) {
      if (fromPseudo || !allMonths[j].classList.contains('month--pseudo')) { any = true; break; }
    }
    if (!any) return null;
    const name = here.querySelector('.mname')?.textContent.trim(), year = parseInt(here.querySelector('.msub')?.textContent.trim(), 10);
    if (!year) return null;
    let ord; // year*12 + month of the target
    if (isPseudoName(name)) ord = year * 12 + PSEUDO_MONTHS[name].after + (dir > 0 ? 1 : 0);
    else { const m = MONTH_NAMES.indexOf(name); if (m < 0) return null; ord = year * 12 + m + dir; }
    const tYear = Math.floor(ord / 12), tIdx = ord - tYear * 12;
    return board.querySelector('.month[data-id="' + MONTH_NAMES[tIdx] + '_' + tYear + '"]') || { pendingMonth: { year: tYear, mIdx: tIdx } };
  }
  // the column for a stepMonthEl answer (made now if it was only a calendar neighbour)
  const realizeMonth = (m) => (m && m.pendingMonth ? ensureMonthEl(m.pendingMonth.year, m.pendingMonth.mIdx) : m);
  // ── multi-select ───────────────────────────────────────────────────────────────
  // Items (cards -- not dividers, not projections) are picked by dragging a rectangle over them (mouse: drag on
  // empty space; touch: press and hold, then drag), or one at a time with Ctrl/Cmd-click. Selected items are
  // darkened. Using any of their handles then acts on all of them: dragging, and the item menu (bulk version).
  const isSelectableCard = (c) => !!c && c.classList.contains('card') && !c.classList.contains('card--divider') && !c.classList.contains('card--ghost');
  function selectedCards() {
    return [...board.querySelectorAll('.card[data-id]')].filter((c) => selected.has(c.dataset.id) && isSelectableCard(c) && c.offsetParent !== null && !c.classList.contains('search-hide'));
  }
  function syncSelectionUI() {
    if (!selected.size) { board.querySelectorAll('.card.is-selected').forEach((c) => c.classList.remove('is-selected')); const chip0 = document.getElementById('sel-chip'); if (chip0) chip0.style.display = 'none'; return; }
    const live = new Set();
    board.querySelectorAll('.card[data-id]').forEach((c) => {
      const on = selected.has(c.dataset.id) && isSelectableCard(c);
      if (on) live.add(c.dataset.id);
      c.classList.toggle('is-selected', on);
    });
    [...selected].forEach((id) => { if (!live.has(id)) selected.delete(id); }); // (gone from the board, or no longer a plain item)
    const chip = document.getElementById('sel-chip'), picked = selectedCards(), n = picked.length;
    if (chip) {
      // the same two figures a section's label shows: Planned (items counted in the month's total) and Max (all of them)
      let planned = 0, max = 0;
      picked.forEach((c) => { const cost = Number(c._cost) || 0; max += cost; if (countsTowardPlanned(STATE.cardData[c.dataset.id])) planned += cost; });
      chip.style.display = n ? 'flex' : 'none';
      document.getElementById('sel-chip-text').textContent = n + (n === 1 ? ' item selected' : ' items selected') + ' \u00b7 Planned ' + SB.fmtMoney(planned) + ' / Max ' + SB.fmtMoney(max);
    }
  }
  function setSelection(ids) { selected.clear(); ids.forEach((id) => selected.add(id)); syncSelectionUI(); }
  function clearSelection() { if (!selected.size) return; selected.clear(); syncSelectionUI(); }
  function toggleSelected(cardEl) {
    if (!isSelectableCard(cardEl)) return;
    const id = cardEl.dataset.id;
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    syncSelectionUI();
  }

  function openBulkCtxMenu(cards, cardEl, e) {
    e.preventDefault?.();
    closeCtxMenu();
    const n = cards.length;
    const monthEl = cardEl.closest('.month');
    const allMonths = [...board.querySelectorAll('.month')];
    const monthIdx = allMonths.indexOf(monthEl);
    const prevMonthEl = stepMonthEl(allMonths, monthIdx, -1), nextMonthEl = stepMonthEl(allMonths, monthIdx, 1);
    const srcMonths = () => new Set(cards.map((c) => c.closest('.month')));
    // where a card goes in another month: the order of the same name there (made if missing), or loose if it was loose
    const destFor = (card, targetMonthEl) => {
      const cont = card.parentElement;
      if (cont.classList.contains('ship-body')) {
        const shipEl = cont.closest('.shipment');
        return findOrCreateShipInMonth(targetMonthEl, (STATE.shipmentData[shipEl.dataset.id] || {}).name || '');
      }
      return targetMonthEl.querySelector('.month-list');
    };
    const finish = (touched) => {
      touched.forEach((m) => reapplySearchTo(m));
      recalcAll(); persist();
    };
    const moveAllToMonth = (targetMonthEl) => {
      const before = srcMonths();
      [...cards].reverse().forEach((c) => destFor(c, targetMonthEl).prepend(c)); // (reversed + prepend keeps their order)
      cards.forEach((c) => reconcileMovedRecurring(c));
      before.add(targetMonthEl); finish(before);
    };
    const copyOne = (c, shipName, destMonthEl) => { const id = uid('c_'); STATE.cardData[id] = Object.assign({}, STATE.cardData[c.dataset.id] || {}); if (destMonthEl) freshPriceFor(id, shipName, destMonthEl); return el(cardHTML(id)); };
    const shipNameOf = (c) => { const cont = c.parentElement; return cont.classList.contains('ship-body') ? (STATE.shipmentData[cont.closest('.shipment').dataset.id] || {}).name || '' : ''; };
    const copyAllToMonth = (targetMonthEl) => {
      [...cards].reverse().forEach((c) => { const nc = copyOne(c, shipNameOf(c), targetMonthEl); destFor(c, targetMonthEl).prepend(nc); reconcileMovedRecurring(nc); });
      finish([targetMonthEl]);
    };
    const moveAllToOrder = (shipEl) => {
      const before = srcMonths();
      [...cards].reverse().forEach((c) => shipEl.querySelector('.ship-body').prepend(c));
      cards.forEach((c) => reconcileMovedRecurring(c));
      finish(before);
    };
    const copyAllToOrder = (shipEl) => {
      [...cards].reverse().forEach((c) => { const nc = copyOne(c, (STATE.shipmentData[shipEl.dataset.id] || {}).name, shipEl.closest('.month')); shipEl.querySelector('.ship-body').prepend(nc); reconcileMovedRecurring(nc); });
      finish(srcMonths());
    };
    // "New Order": a sibling of the clicked item's own order (same name, status, notes) to move/copy the lot into
    const newOrderLikeClicked = () => {
      const cur = cardEl.closest('.shipment');
      const src = cur ? (STATE.shipmentData[cur.dataset.id] || {}) : {};
      const sid = uid('s_');
      STATE.shipmentData[sid] = { name: src.name || '', notes: src.notes || '', ...(src.stage ? { stage: src.stage } : {}) };
      const newEl = el(shipmentHTML({ type: 'shipment', id: sid, cards: [] }));
      newEl._wantPreempt = cur ? isShipPreemptive(cur) : false;
      const list = monthEl.querySelector(':scope > .month-list');
      if (cur) cur.after(newEl); else list.prepend(newEl);
      makeShipSortable(newEl.querySelector('.ship-body'));
      if (src.stage) { applyShipmentStage(newEl, src.stage); newEl.classList.remove('is-collapsed'); }
      return newEl;
    };
    const orderPickRow = (caption, action) => {
      const ships = sortShipsByName(monthEl.querySelectorAll(':scope > .month-list > .shipment')).filter((s) => !s.classList.contains('is-locked'));
      const row = document.createElement('div');
      row.className = 'ship-ctx-pick';
      const cap = document.createElement('span'); cap.textContent = caption;
      const sel = document.createElement('select');
      sel.innerHTML = '<option value="">Order</option><option value="new">New Order</option>' + ships.map((s, i) => `<option value="${i}">${esc(formatOrderSummary(s, true))}</option>`).join('');
      ['mousedown', 'click'].forEach((t) => sel.addEventListener(t, (ev) => ev.stopPropagation()));
      sel.addEventListener('change', () => {
        const target = sel.value === 'new' ? 'new' : ships[Number(sel.value)];
        if (!target) return;
        closeCtxMenu();
        if (target === 'new') {
          const newEl = newOrderLikeClicked();
          action(newEl);
          clearSelection(); // (the lot has been dealt with)
          finishNewOrder(newEl);
        } else action(target);
      });
      row.append(cap, sel);
      return row;
    };
    buildCtxMenu(e, (menu, ctxItem, ctxDivider, ctxMonthPick) => {
      const head = ctxItem(n + ' items selected', true, () => {}); head.style.fontWeight = '600'; menu.appendChild(head);
      menu.appendChild(ctxItem('Delete ' + n + ' items', false, () => {
        if (!confirm('Delete these ' + n + ' items?')) return;
        const doomed = cards.map((c) => c.dataset.id);
        doomed.forEach((id) => { const d = STATE.cardData[id]; if (d && !d.ghostOf && d.recur) cleanGhostsForSource(id); });
        removeCards(doomed);
        clearSelection();
        recalcAll(); persist();
      }, 'ctx-danger'));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Move to Top', false, () => {
        const by = new Map(); cards.forEach((c) => { if (!by.has(c.parentElement)) by.set(c.parentElement, []); by.get(c.parentElement).push(c); });
        by.forEach((list, cont) => [...list].reverse().forEach((c) => cont.prepend(c)));
        recalcAll(); persist();
      }));
      menu.appendChild(ctxItem('Move to End', false, () => {
        cards.forEach((c) => c.parentElement.append(c));
        recalcAll(); persist();
      }));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Move to Next Month', !nextMonthEl, () => moveAllToMonth(realizeMonth(nextMonthEl))));
      menu.appendChild(ctxItem('Move to Previous Month', !prevMonthEl, () => moveAllToMonth(realizeMonth(prevMonthEl))));
      menu.appendChild(ctxMonthPick('Move to', monthEl, moveAllToMonth));
      menu.appendChild(orderPickRow('Move to', moveAllToOrder));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Copy to Next Month', !nextMonthEl, () => copyAllToMonth(realizeMonth(nextMonthEl))));
      menu.appendChild(ctxItem('Copy to Previous Month', !prevMonthEl, () => copyAllToMonth(realizeMonth(prevMonthEl))));
      menu.appendChild(ctxMonthPick('Copy to', monthEl, copyAllToMonth));
      menu.appendChild(orderPickRow('Copy to', copyAllToOrder));
      menu.appendChild(ctxItem('Duplicate', false, () => {
        cards.forEach((c) => { const nc = copyOne(c); c.after(nc); reconcileMovedRecurring(nc); });
        recalcAll(); persist();
      }));
    });
    activeCtxMenu._forBtn = cardEl;
  }

  (function initSelection() {
    const scroller = document.getElementById('tab-board');
    const rectEl = document.getElementById('sel-rect');
    if (!scroller || !rectEl) return;
    const INTERACTIVE = 'input, textarea, select, button, a, [contenteditable], .card-grip, .ship-grip, .block-grip, .pre-host, .month-metrics, .sync-banner';
    const isBlank = (t) => !!t && t.nodeType === 1 && !t.closest(INTERACTIVE);
    let swallowClick = false;
    const swallow = () => { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); };
    document.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true); // (the click that ends a drag is not a click)

    // which selectable items the rectangle touches
    function hitIds(x1, y1, x2, y2) {
      const l = Math.min(x1, x2), r = Math.max(x1, x2), t = Math.min(y1, y2), b = Math.max(y1, y2);
      const out = [];
      board.querySelectorAll('.card[data-id]').forEach((c) => {
        if (!isSelectableCard(c) || c.classList.contains('search-hide') || c.offsetParent === null) return;
        const q = c.getBoundingClientRect();
        if (q.width > 0 && q.height > 0 && q.left <= r && q.right >= l && q.top <= b && q.bottom >= t) out.push(c.dataset.id);
      });
      return out;
    }
    function drawRect(x1, y1, x2, y2) {
      Object.assign(rectEl.style, { display: 'block', left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px' });
    }
    function endRect() { rectEl.style.display = 'none'; document.body.classList.remove('sb-selecting'); }

    // ── mouse: drag on empty space ──
    scroller.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || (e.ctrlKey || e.metaKey)) return;
      if (!isBlank(e.target)) return;
      const sb = scroller.getBoundingClientRect();
      if (e.clientX > sb.left + scroller.clientWidth || e.clientY > sb.top + scroller.clientHeight) return; // (a scrollbar, not the board)
      const x0 = e.clientX, y0 = e.clientY, base = e.shiftKey ? new Set(selected) : new Set();
      let dragging = false;
      const move = (m) => {
        if (!dragging) {
          if (Math.abs(m.clientX - x0) < 4 && Math.abs(m.clientY - y0) < 4) return;
          dragging = true; document.body.classList.add('sb-selecting'); window.getSelection()?.removeAllRanges();
          closeCtxMenu();
        }
        drawRect(x0, y0, m.clientX, m.clientY);
        setSelection([...base, ...hitIds(x0, y0, m.clientX, m.clientY)]);
      };
      const up = () => {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        if (dragging) { endRect(); swallow(); } else if (!e.shiftKey) clearSelection(); // a plain click on empty space: nothing selected any more
      };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    });

    // ── Ctrl / Cmd-click: add or remove one item ──
    scroller.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !(e.ctrlKey || e.metaKey)) return;
      const card = e.target.closest && e.target.closest('.card[data-id]');
      if (!card || !isSelectableCard(card)) return;
      e.preventDefault(); e.stopPropagation(); // (no focus into the card's boxes, no drag start)
      toggleSelected(card);
      swallow();
    }, true);

    // ── touch: press and hold, then drag. Always additive (there is no Ctrl): tap a selected item to drop it, blank space to clear ──
    let tTimer = null, tActive = false, tx0 = 0, ty0 = 0, tBase = null, tMoved = false;
    const touchPoint = (ev) => ev.touches[0] || ev.changedTouches[0];
    scroller.addEventListener('touchstart', (e) => {
      clearTimeout(tTimer); tActive = false; tMoved = false;
      if (e.touches.length !== 1 || !isBlank(e.target)) return;
      const p = touchPoint(e); tx0 = p.clientX; ty0 = p.clientY;
      tTimer = setTimeout(() => {
        tActive = true; tBase = new Set(selected);
        document.body.classList.add('sb-selecting'); window.getSelection()?.removeAllRanges(); closeCtxMenu();
        try { navigator.vibrate?.(12); } catch { /* not everywhere */ }
        drawRect(tx0, ty0, tx0, ty0);
        setSelection([...tBase, ...hitIds(tx0, ty0, tx0, ty0)]); // (pressing on an item picks it)
      }, 380);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (tActive) {
        e.preventDefault(); // (the board must not scroll under the rectangle)
        const p = touchPoint(e);
        drawRect(tx0, ty0, p.clientX, p.clientY);
        setSelection([...tBase, ...hitIds(tx0, ty0, p.clientX, p.clientY)]);
        tMoved = true;
      } else if (tTimer) {
        const p = touchPoint(e);
        if (p && (Math.abs(p.clientX - tx0) > 10 || Math.abs(p.clientY - ty0) > 10)) { clearTimeout(tTimer); tTimer = null; } // a scroll or swipe, not a press-and-hold
      }
    }, { passive: false });
    const touchEnd = () => {
      clearTimeout(tTimer); tTimer = null;
      if (tActive) { tActive = false; endRect(); swallow(); }
    };
    document.addEventListener('touchend', touchEnd);
    document.addEventListener('touchcancel', touchEnd);
    scroller.addEventListener('contextmenu', (e) => { if (tActive || tTimer) e.preventDefault(); }); // (a long press must not pop the browser's menu)
    // with a selection up, a plain tap on an item's blank part toggles it, on empty space clears
    scroller.addEventListener('click', (e) => {
      if (!selected.size || e.pointerType === 'mouse' || e.detail > 1) return;
      if (!window.matchMedia('(pointer: coarse)').matches) return;
      if (!isBlank(e.target)) return;
      const card = e.target.closest('.card[data-id]');
      if (card) toggleSelected(card); else clearSelection();
    });

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected.size && !e.__escBlurred) { const ae = document.activeElement; if (!(ae && ae.matches && ae.matches('input, textarea, [contenteditable]'))) clearSelection(); } });
    document.getElementById('sel-chip-clear')?.addEventListener('click', clearSelection);
  })();

  function openCardCtxMenu(cardEl, e) {
      // Handles of selected items act on ALL the selected items; the handle of anything else drops the selection first
      if (selected.size) {
        const group = selectedCards();
        if (selected.has(cardEl.dataset.id) && group.length > 1 && group.includes(cardEl)) { openBulkCtxMenu(group, cardEl, e); return; }
        clearSelection();
      }
      e.preventDefault?.();
      closeCtxMenu();
      const container = cardEl.parentElement;
      const monthEl = cardEl.closest('.month');
      const allMonths = [...board.querySelectorAll('.month')];
      const monthIdx = allMonths.indexOf(monthEl);
      const siblings = [...container.children].filter((n) => !n.classList.contains('month-aux'));
      const myIdx = siblings.indexOf(cardEl);
      const isFirst = myIdx === 0;
      const isLast = myIdx === siblings.length - 1;
      const prevMonthEl = stepMonthEl(allMonths, monthIdx, -1), nextMonthEl = stepMonthEl(allMonths, monthIdx, 1);
      const hasPrev = !!prevMonthEl;
      const hasNext = !!nextMonthEl;
      // Dividers reorder a shipment's contents, so — same as the "+ Item"
      // button already refuses to add into a locked shipment — this is a
      // no-op once the shipment is Ordered/Entered/Received. Loose cards in
      // a month have no lock concept.
      const shipLocked = container.closest('.shipment')?.classList.contains('is-locked') || false;

      function cardDest(targetMonthEl) {
        if (container.classList.contains('ship-body')) {
          const shipEl = container.closest('.shipment');
          const shipName = (STATE.shipmentData[shipEl.dataset.id] || {}).name || '';
          return findOrCreateShipInMonth(targetMonthEl, shipName);
        }
        return targetMonthEl.querySelector('.month-list');
      }

      // Shared by the Next/Previous items and the month picker, so a month several
      // steps away behaves exactly like the one-step case.
      function moveCardToMonth(targetMonthEl) {
        cardDest(targetMonthEl).prepend(cardEl);
        // Same reconciliation the drag-and-drop path already does: a
        // recurring root's ghost set is anchored to whatever month it's
        // actually in, so moving it here (not via drag) needs the same fixup
        // or the old month's ghost is left stranded/duplicated.
        reconcileMovedRecurring(cardEl);
        reapplySearchTo(monthEl);
        reapplySearchTo(targetMonthEl);
        recalcAll(); persist();
      }
      function copyCardToMonth(targetMonthEl) {
        const newId = uid('c_');
        STATE.cardData[newId] = Object.assign({}, STATE.cardData[cardEl.dataset.id] || {});
        freshPriceFor(newId, container.classList.contains('ship-body') ? (STATE.shipmentData[container.closest('.shipment').dataset.id] || {}).name : '', targetMonthEl);
        const newEl = el(cardHTML(newId));
        cardDest(targetMonthEl).prepend(newEl);
        reconcileMovedRecurring(newEl);
        reapplySearchTo(targetMonthEl);
        recalcAll(); persist();
      }
      function moveCardToOrder(targetShipEl) {
        targetShipEl.querySelector('.ship-body').prepend(cardEl);
        reconcileMovedRecurring(cardEl);
        reapplySearchTo(monthEl);
        recalcAll(); persist();
      }
      function copyCardToOrder(targetShipEl) {
        const newId = uid('c_');
        STATE.cardData[newId] = Object.assign({}, STATE.cardData[cardEl.dataset.id] || {});
        freshPriceFor(newId, (STATE.shipmentData[targetShipEl.dataset.id] || {}).name, targetShipEl.closest('.month'));
        const newEl = el(cardHTML(newId));
        targetShipEl.querySelector('.ship-body').prepend(newEl);
        reconcileMovedRecurring(newEl);
        reapplySearchTo(monthEl);
        recalcAll(); persist();
      }
      // Same shape as ctxMonthPick (see buildCtxMenu) but listing this
      // month's OTHER orders instead of every month -- built locally rather
      // than threaded through buildFn's own params since it needs
      // card-specific context (monthEl, the card's current shipment to
      // exclude) that the shipment context menu has no use for. Excludes
      // the card's own current order (nothing to move "to" there) and any
      // locked/completed one (same restriction "+ Item" already applies --
      // an order that's Ordered/Entered/Received doesn't take new items).
      // "New Order" (always the second entry) makes a sibling of this card's own order -- same
      // name, status and notes -- right after it, and does the move/copy into that: the way to split
      // one order that shipped in two parts (even a completed one) so each part is received on its own.
      function newOrderLikeCurrent() {
        const curShipEl = container.closest('.shipment') || null;
        const src = curShipEl ? (STATE.shipmentData[curShipEl.dataset.id] || {}) : {};
        const sid = uid('s_');
        STATE.shipmentData[sid] = { name: src.name || '', notes: src.notes || '', ...(src.stage ? { stage: src.stage } : {}) };
        const newEl = el(shipmentHTML({ type: 'shipment', id: sid, cards: [] }));
        newEl._wantPreempt = curShipEl ? isShipPreemptive(curShipEl) : false;
        const list = monthEl.querySelector(':scope > .month-list');
        if (curShipEl) curShipEl.after(newEl); else list.prepend(newEl);
        makeShipSortable(newEl.querySelector('.ship-body'));
        if (src.stage) { applyShipmentStage(newEl, src.stage); newEl.classList.remove('is-collapsed'); } // open, so the moved item is in view
        return newEl;
      }
      function ctxOrderPickRow(caption = 'Move to', action = moveCardToOrder) {
        const currentShipEl = container.closest('.shipment') || null;
        const ships = sortShipsByName(monthEl.querySelectorAll(':scope > .month-list > .shipment'))
          .filter((s) => s !== currentShipEl && !s.classList.contains('is-locked'));
        const row = document.createElement('div');
        row.className = 'ship-ctx-pick';
        const cap = document.createElement('span');
        cap.textContent = caption;
        const sel = document.createElement('select');
        sel.innerHTML = '<option value="">Order</option><option value="new">New Order</option>' + ships.map((s, i) =>
          `<option value="${i}">${esc(formatOrderSummary(s, true))}</option>`).join('');
        ['mousedown', 'click'].forEach((t) => sel.addEventListener(t, (ev) => ev.stopPropagation()));
        sel.addEventListener('change', () => {
          const target = sel.value === 'new' ? 'new' : ships[Number(sel.value)];
          if (!target) return;
          closeCtxMenu();
          if (target === 'new') {
            const newEl = newOrderLikeCurrent();
            action(newEl);
            finishNewOrder(newEl);
          } else action(target);
        });
        row.append(cap, sel);
        return row;
      }

      // Lives on this specific card (STATE.cardData), not on the Inventory
      // item it happens to be named after. Computed up front (rather than
      // inside buildCtxMenu's callback, where it used to live) since it now
      // also decides whether the callback builds the full menu or a ghost's
      // slimmed-down one below.
      const cData = STATE.cardData[cardEl.dataset.id] || {};
      const isGhostCard = !!cData.ghostOf && !isCardLocked(cardEl.dataset.id);

      buildCtxMenu(e, (menu, ctxItem, ctxDivider, ctxMonthPick) => {
        // A ghost is just a projection of its recurring root, not a real
        // card of its own -- Delete/Autoship/Duplicate/dividers/month moves
        // all belong to the root instead. The one thing that's genuinely
        // this ghost's own is which order it's filed under, so that's all
        // this menu offers; dragging (now enabled for ghosts too, see
        // makeShipSortable) covers the same "move to a different order"
        // ground more directly.
        if (isGhostCard) {
          // Ends the series here (see planEndSeries) -- asks first.
          menu.appendChild(ctxItem('Delete', false, () => deleteCard(cardEl), 'ctx-danger'));
          menu.appendChild(ctxDivider());
          menu.appendChild(ctxItem('Move to Top', isFirst, () => { container.prepend(cardEl); recalcAll(); persist(); }));
          menu.appendChild(ctxItem('Move to End', isLast, () => { container.append(cardEl); recalcAll(); persist(); }));
          menu.appendChild(ctxOrderPickRow());
          return;
        }
        // Formerly the standalone × in card-end -- now this menu's own
        // opener (the card-grip button) replaced it, so the action itself
        // moved here as its own leading section instead.
        menu.appendChild(ctxItem('Delete', false, () => deleteCard(cardEl), 'ctx-danger'));
        // only a recurring item's live copy has it; greyed out when the series has no later occurrence to kick it to
        if (cData.recur && !cData.ghostOf) menu.appendChild(ctxItem('Punt', !hasLaterCopy(cardEl.dataset.id), () => puntCard(cardEl)));
        menu.appendChild(ctxDivider());
        // Two unrelated cards for the same item never share a link, and
        // this one's own recurring ghosts inherit it via syncGhosts, same
        // as price/qty/notes. No actual Inventory dependency, so this works
        // for an untracked/free-text card too. Only disabled for dividers
        // (not real items) here -- a ghost never reaches this branch at all
        // now (see isGhostCard above).
        const rootData = autoshipSourceOf(cardEl.dataset.id, cData);
        const autoshipDisabled = !cData.name || cData.name === '__divider__';
        // a recurring item (its live copy, not a projection) can be given a last month
        if (cData.recur && !cData.ghostOf) menu.appendChild(ctxItem(SERIES_END_RE.test(cData.notes || '') ? 'Edit End Date' : 'Add End Date', false, () => openSeriesEndDialog(cardEl.dataset.id)));
        menu.appendChild(ctxItem(
          rootData.autoshipLink ? 'Edit Autoship' : 'Add Autoship',
          autoshipDisabled,
          () => window.InventoryWriter?.openAutoshipModal({
            id: cardEl.dataset.id,
            name: cData.name,
            link: cData.autoshipLink || '',
            nextDate: cData.autoshipNextDate || '',
            dateLocked: shipAutoshipDateOf(cardEl),
            merchant: ((STATE.shipmentData[cardEl.closest('.shipment')?.dataset.id] || {}).name) || '',
            every: cData.autoshipEvery || (cData.recur ? Math.min(6, Number(cData.recur)) : ''), // (no interval entered yet: the item's own "ev N mo" is the starting point, 6 at most -- e.g. ev 12 starts at 6)
            approved: isAutoshipApproved(cData),
          })
        ));
        menu.appendChild(ctxDivider());
        menu.appendChild(ctxItem('Move to Top', isFirst, () => { container.prepend(cardEl); recalcAll(); persist(); }));
        menu.appendChild(ctxItem('Move to End', isLast, () => { container.append(cardEl); recalcAll(); persist(); }));
        menu.appendChild(ctxDivider());
        menu.appendChild(ctxItem('Move to Next Month', !hasNext, () => moveCardToMonth(realizeMonth(nextMonthEl))));
        menu.appendChild(ctxItem('Move to Previous Month', !hasPrev, () => moveCardToMonth(realizeMonth(prevMonthEl))));
        menu.appendChild(ctxMonthPick('Move to', monthEl, moveCardToMonth));
        menu.appendChild(ctxOrderPickRow());
        menu.appendChild(ctxDivider());
        menu.appendChild(ctxItem('Copy to Next Month', !hasNext, () => copyCardToMonth(realizeMonth(nextMonthEl))));
        menu.appendChild(ctxItem('Copy to Previous Month', !hasPrev, () => copyCardToMonth(realizeMonth(prevMonthEl))));
        menu.appendChild(ctxMonthPick('Copy to', monthEl, copyCardToMonth));
        menu.appendChild(ctxOrderPickRow('Copy to', copyCardToOrder));
        menu.appendChild(ctxItem('Duplicate', false, () => {
          const newId = uid('c_');
          STATE.cardData[newId] = Object.assign({}, STATE.cardData[cardEl.dataset.id] || {});
          const newEl = el(cardHTML(newId));
          cardEl.after(newEl);
          reconcileMovedRecurring(newEl); // ...and a recurring item's copy projects its own future ghosts
          recalcAll(); persist();
        }));
        menu.appendChild(ctxDivider());
        menu.appendChild(ctxItem('Add Divider Above', shipLocked, () => {
          const did = uid('c_');
          STATE.cardData[did] = { name: '__divider__' };
          cardEl.before(el(cardHTML(did)));
          recalcAll(); persist();
        }));
        menu.appendChild(ctxItem('Add Divider Below', shipLocked, () => {
          const did = uid('c_');
          STATE.cardData[did] = { name: '__divider__' };
          cardEl.after(el(cardHTML(did)));
          recalcAll(); persist();
        }));
      });
      activeCtxMenu._forBtn = cardEl;
  }

  // The cards an order copy (Duplicate / Copy to month) carries over: everything
  // except the order's projections. A ghost is not a card of its own -- it is
  // the recurring root's projection into that month -- so the copy of a
  // recurring item gets its OWN projections (reconcileMovedRecurring below),
  // and a copied ghost would only sit there as a stray duplicate of the original's.
  function copiableCardIds(shipEl) {
    return [...shipEl.querySelectorAll(':scope .ship-body > .card[data-id]')]
      .map((c) => c.dataset.id)
      .filter((id) => !(STATE.cardData[id]?.ghostOf && !isCardLocked(id)));
  }

  // Builds and opens a shipment's context menu -- same shared contract as
  // openCardCtxMenu (e only needs clientX/clientY), reused by the
  // ship-grip button's click (see 'open-ship-menu'), its tap-to-open, and
  // its hover-to-open.
  function openShipCtxMenu(shipEl, e) {
    e.preventDefault?.();
    closeCtxMenu();

    const monthEl = shipEl.closest('.month');
    const list = monthEl.querySelector('.month-list');
    const allMonths = [...board.querySelectorAll('.month')];
    const monthIdx = allMonths.indexOf(monthEl);
    const listChildren = [...list.children].filter((n) => !n.classList.contains('month-aux'));
    const myIdx = listChildren.indexOf(shipEl);
    const isFirst = myIdx === 0;
    const firstLocked = listChildren.find((n) => n.classList.contains('shipment') && (STATE.shipmentData[n.dataset.id] || {}).stage);
    const unlockedEnd = firstLocked ? listChildren.indexOf(firstLocked) - 1 : listChildren.length - 1;
    const isLast = myIdx === unlockedEnd;
    const prevMonthEl = stepMonthEl(allMonths, monthIdx, -1), nextMonthEl = stepMonthEl(allMonths, monthIdx, 1);
    const hasPrev = !!prevMonthEl;
    const hasNext = !!nextMonthEl;

    // Shared by the Next/Previous items and the month picker, so a month several
    // steps away behaves exactly like the one-step case.
    function moveShipToMonth(targetMonthEl) {
      placeShipmentInMonth(shipEl, targetMonthEl);
      reconcileMovedRecurring(shipEl);
      reapplySearchTo(monthEl);
      reapplySearchTo(targetMonthEl);
      recalcAll(); persist();
    }
    function copyShipToMonth(targetMonthEl) {
      const sid = uid('s_');
      STATE.shipmentData[sid] = Object.assign({}, STATE.shipmentData[shipEl.dataset.id] || {});
      const oldCardIds = copiableCardIds(shipEl);
      const newCards = oldCardIds.map(oldId => {
        const newId = uid('c_');
        STATE.cardData[newId] = Object.assign({}, STATE.cardData[oldId] || {});
        freshPriceFor(newId, (STATE.shipmentData[sid] || {}).name, targetMonthEl);
        return newId;
      });
      const newEl = el(shipmentHTML({ type: 'shipment', id: sid, cards: newCards }));
      placeShipmentInMonth(newEl, targetMonthEl);
      makeShipSortable(newEl.querySelector('.ship-body'));
      reconcileMovedRecurring(newEl);
      reapplySearchTo(targetMonthEl);
      recalcAll(); persist();
    }

    // "Merge into [Order]": this month's other, not-yet-placed orders (alphabetical, like the item pickers). Off for an order
    // that is itself placed (it has inventory behind it) or when there is nothing to merge into.
    function mergePickRow() {
      const ships = sortShipsByName(monthEl.querySelectorAll(':scope > .month-list > .shipment'))
        .filter((s) => s !== shipEl && !s.classList.contains('is-locked'));
      const row = document.createElement('div');
      row.className = 'ship-ctx-pick' + (shipEl.classList.contains('is-locked') || !ships.length ? ' ctx-disabled' : '');
      const cap = document.createElement('span');
      cap.textContent = 'Merge into';
      const sel = document.createElement('select');
      sel.innerHTML = '<option value="">Order</option>' + ships.map((s, i) => `<option value="${i}">${esc(formatOrderSummary(s, true))}</option>`).join('');
      ['mousedown', 'click'].forEach((t) => sel.addEventListener(t, (ev) => ev.stopPropagation()));
      sel.addEventListener('change', () => {
        const target = ships[Number(sel.value)];
        if (!target) return;
        closeCtxMenu();
        mergeShipInto(shipEl, target);
      });
      row.append(cap, sel);
      return row;
    }

    buildCtxMenu(e, (menu, ctxItem, ctxDivider, ctxMonthPick) => {
      // Formerly the standalone × in ship-head -- see deleteShipment.
      menu.appendChild(ctxItem('Delete', false, () => deleteShipment(shipEl), 'ctx-danger'));
      menu.appendChild(ctxDivider());
      // Same idea as a card's own "Add/Edit Autoship" (see openCardCtxMenu),
      // just on STATE.shipmentData instead of STATE.cardData -- a shipment
      // has no ghost/root distinction, so unlike a card's this is never
      // disabled for that reason, only when the shipment has no name at all.
      const sData = STATE.shipmentData[shipEl.dataset.id] || {};
      menu.appendChild(ctxItem(
        sData.autoshipLink ? 'Edit Autoship' : 'Add Autoship',
        !sData.name,
        () => window.InventoryWriter?.openAutoshipModal({
          id: shipEl.dataset.id,
          name: sData.name,
          link: sData.autoshipLink || '',
          nextDate: sData.autoshipNextDate || '',
          every: sData.autoshipEvery || '',
          merchant: sData.name || '',
          approved: isAutoshipApproved(sData),
          kind: 'ship',
        })
      ));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Move to Top', isFirst, () => {
        list.prepend(shipEl); recalcAll(); persist();
      }));
      menu.appendChild(ctxItem('Move to End', isLast, () => {
        if (firstLocked) list.insertBefore(shipEl, firstLocked);
        else list.append(shipEl);
        recalcAll(); persist();
      }));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Move to Next Month', !hasNext, () => moveShipToMonth(realizeMonth(nextMonthEl))));
      menu.appendChild(ctxItem('Move to Previous Month', !hasPrev, () => moveShipToMonth(realizeMonth(prevMonthEl))));
      menu.appendChild(ctxMonthPick('Move to', monthEl, moveShipToMonth));
      menu.appendChild(mergePickRow());
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Copy to Next Month', !hasNext, () => copyShipToMonth(realizeMonth(nextMonthEl))));
      menu.appendChild(ctxItem('Copy to Previous Month', !hasPrev, () => copyShipToMonth(realizeMonth(prevMonthEl))));
      menu.appendChild(ctxMonthPick('Copy to', monthEl, copyShipToMonth));
      menu.appendChild(ctxItem('Duplicate', false, () => {
        const sid = uid('s_');
        STATE.shipmentData[sid] = Object.assign({}, STATE.shipmentData[shipEl.dataset.id] || {});
        const oldCardIds = copiableCardIds(shipEl);
        const newCards = oldCardIds.map(oldId => {
          const newId = uid('c_');
          STATE.cardData[newId] = Object.assign({}, STATE.cardData[oldId] || {});
          return newId;
        });
        const newEl = el(shipmentHTML({ type: 'shipment', id: sid, cards: newCards }));
        shipEl.after(newEl);
        makeShipSortable(newEl.querySelector('.ship-body'));
        reconcileMovedRecurring(newEl); // a recurring item in the copy projects its own future ghosts
        recalcAll(); persist();
      }));
      menu.appendChild(ctxDivider());
      menu.appendChild(ctxItem('Add Divider Above', shipEl.classList.contains('is-locked'), () => {
        const did = uid('c_');
        STATE.cardData[did] = { name: '__divider__' };
        shipEl.before(el(cardHTML(did)));
        recalcAll(); persist();
      }));
      menu.appendChild(ctxItem('Add Divider Below', shipEl.classList.contains('is-locked'), () => {
        const did = uid('c_');
        STATE.cardData[did] = { name: '__divider__' };
        shipEl.after(el(cardHTML(did)));
        recalcAll(); persist();
      }));
      menu.appendChild(ctxDivider());
      // Reads the live DOM name, same source applyMonthSearch itself
      // compares against, so what gets pinned is exactly what the filter
      // will match later, not a possibly-stale STATE.shipmentData copy.
      const shipNameNow = (shipEl.querySelector('.ship-name')?.textContent || '').trim();
      menu.appendChild(ctxItem('Rename', false, () => setTimeout(() => startShipRename(shipEl.querySelector('.ship-name')), 0)));
      menu.appendChild(ctxItem('Pin Merchant', !shipNameNow, () => pinMerchant(shipNameNow)));
    });
    activeCtxMenu._forBtn = shipEl;
  }

  document.addEventListener('click', closeCtxMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); });

  // The items of every order in their automatic order BEFORE the first recalculation. recalcAllImpl sorts after it has worked the figures
  // out (it needs each card's cost) and, when the sort moved anything, runs again so the run-out chain follows the new order -- on a
  // freshly drawn board that is a whole extra pass over every card. A card's cost is just Price x Quantity (SB.calc), known without it.
  function presortShipItems() {
    if (SORT_MANUAL) return;
    board.querySelectorAll('.ship-body > .card[data-id]').forEach((el) => {
      const c = STATE.cardData[el.dataset.id];
      el._cost = c && c.name !== '__divider__' ? (Number(c.price) || 0) * (Number(c.qty) || 0) : 0;
    });
    autoSortShipItems();
  }

  // The web fonts arrived after the board was drawn: only what measures text needs another look (the collapsed orders' name lists, the
  // month strip's overflow) -- no figure changed, so no recalculation.
  function refitAfterFonts() {
    board.querySelectorAll('.shipment.is-collapsed').forEach((shipEl) => {
      const box = shipEl.querySelector(':scope > .ship-head > .ship-names');
      if (box) box._fitSig = null;
      updateShipNames(shipEl);
    });
    updateMonthStrip();
  }

  // ── public API (lazy init from the tab switcher) ──
  let booted = false;
  window.SupplementBoard = {
    async init() {
      if (booted) return;
      booted = true;
      // Independent fetches (board data vs. pinned-merchant chips) -- run
      // them in parallel rather than making the pinned chips wait behind
      // the (much larger) board load.
      // The Inventory figures (on hand, dose ...) are asked for at the same time: their requests are already in flight from the
      // page's <head>, so by the time the board is drawn they have normally arrived and go in with it (one recalculation, not one
      // per arrival). If they are late the board is shown without them and they follow.
      const IW = window.InventoryWriter;
      const invBoot = IW && IW.loadForBoard ? IW.loadForBoard() : null;
      const bootT = { start: performance.now() };
      await Promise.all([load(), loadPinnedMerchants()]);
      bootT.ordersLoaded = performance.now();
      if (loadFailed) return; // leave the "could not load" message on screen
      // Promote any ghosts whose source is already in an ordered shipment (from DB reload)
      cleanupAndPromote();
      render(true);
      bootT.rendered = performance.now();
      // Backfill every recurring series into any newly-visible months (e.g.
      // after extending the rolling window) -- syncGhosts is otherwise only
      // re-run when a card's "ev N mo" value is edited, so a plain page load
      // never reached the newest month(s) on its own.
      // skipRecalc=true here: syncGhosts's own recalcAll() at the end of
      // every call rebuilds the whole month-strip and force-reflows every
      // month's layout via getBoundingClientRect (updateCurrentMonthFromScroll)
      // -- fine for one interactive edit, but this loop can run it once per
      // recurring item on a plain page load, and that layout-thrashing
      // dominated cold-load CPU time (~1.4s of it in a profile of a board
      // with a few dozen recurring items). One recalcAll() after the whole
      // batch produces the identical end state.
      let anyGhostChanges = false;
      Object.keys(STATE.cardData).forEach((id) => {
        const c = STATE.cardData[id];
        if (c && !c.ghostOf && c.recur) { syncGhosts(id, true); anyGhostChanges = true; }
      });
      // Inventory figures, when they are here (after the ghosts: the purge of stray projections needs them in place)
      let invApplied = false;
      if (invBoot) {
        const m = await Promise.race([invBoot, new Promise((r) => setTimeout(r, 500, undefined))]);
        if (m) { IW.applyBoot(m, true); invApplied = true; }
      }
      bootT.inventory = performance.now();
      presortShipItems(); // (so the recalculation below finds nothing to move and does not run a second time)
      recalcAll(); // the one recalculation of the boot: recurring copies + Inventory
      bootT.recalculated = performance.now();
      const asof = document.getElementById('board-asof');
      if (asof) asof.textContent = SB.fmtDate(SB.today());

      // Fonts arriving change text widths, not figures: refit what measures text instead of recalculating everything
      if (document.fonts && document.fonts.ready && document.fonts.status !== 'loaded') {
        document.fonts.ready.then(refitAfterFonts);
      }
      // keep the live countdown honest across midnight
      setInterval(recalcAll, 60 * 60 * 1000);
      // notify other modules (e.g. YNAB) that the board is ready
      document.dispatchEvent(new CustomEvent('boardReady'));
      if (droppedEmptyOnLoad) { droppedEmptyOnLoad = false; persistSoon(); } // (removes the empty orders still in the database)
      // late Inventory figures (the board was drawn without them): they follow, with their own recalculation
      if (invBoot && !invApplied) invBoot.then((m) => { if (m) IW.applyBoot(m, false); });
      bootT.ready = performance.now();
      window.__bootTimes = { ordersLoadedMs: Math.round(bootT.ordersLoaded - bootT.start), renderedMs: Math.round(bootT.rendered - bootT.start), inventoryMs: Math.round(bootT.inventory - bootT.start), recalculatedMs: Math.round(bootT.recalculated - bootT.start), readyMs: Math.round(bootT.ready - bootT.start), inventoryWithBoard: invApplied, sinceNavigationMs: Math.round(bootT.ready) };
      // where the time went on the network (Resource / Navigation Timing): read it in the console on the live site
      try {
        const nav = performance.getEntriesByType('navigation')[0];
        const rt = (re) => performance.getEntriesByType('resource').find((e) => re.test(e.name));
        const o = rt(/\/api\/orders(\?|$)/);
        window.__bootTimes.page = nav ? { htmlFirstByteMs: Math.round(nav.responseStart), scriptsDoneMs: Math.round(nav.domContentLoadedEventEnd) } : null;
        window.__bootTimes.ordersRequest = o ? { startedMs: Math.round(o.startTime), firstByteAfterMs: Math.round(o.responseStart - o.startTime), doneMs: Math.round(o.responseEnd), kb: Math.round((o.encodedBodySize || 0) / 1024) } : null;
      } catch {}
      console.info('[board] ready ' + window.__bootTimes.sinceNavigationMs + ' ms after navigation start (init: orders ' + window.__bootTimes.ordersLoadedMs + ', drawn ' + window.__bootTimes.renderedMs + ', inventory ' + window.__bootTimes.inventoryMs + ', recalculated ' + window.__bootTimes.recalculatedMs + ' ms); html first byte ' + (window.__bootTimes.page ? window.__bootTimes.page.htmlFirstByteMs : '?') + ' ms, scripts done ' + (window.__bootTimes.page ? window.__bootTimes.page.scriptsDoneMs : '?') + ' ms, /api/orders ' + (window.__bootTimes.ordersRequest ? 'started ' + window.__bootTimes.ordersRequest.startedMs + ', first byte +' + window.__bootTimes.ordersRequest.firstByteAfterMs + ', done ' + window.__bootTimes.ordersRequest.doneMs + ' ms, ' + window.__bootTimes.ordersRequest.kb + ' KB' : '?') + ' -- window.__bootTimes has the figures');
    },
    // Swaps the run-out metrics of every card of an item for a spinner while its numbers are stale (a dose or
    // bottle-size edit in Inventory reaches the board when Inventory closes). name = null clears all of them.
    setItemLoading(name, on) {
      if (!board) return;
      const k = String(name || '').trim().toLowerCase();
      board.querySelectorAll('.card[data-id]').forEach((cardEl) => {
        if (!k) { if (!on) cardEl.classList.remove('proj-loading'); return; }
        const c = STATE.cardData[cardEl.dataset.id];
        if (c && String(c.name || '').trim().toLowerCase() === k) cardEl.classList.toggle('proj-loading', !!on);
      });
    },
    // Settings > "Sort Items Manually" (default off = items in an order sort themselves)
    setSortManual(v) {
      SORT_MANUAL = !!v;
      try { localStorage.setItem(SORT_MANUAL_KEY, SORT_MANUAL ? '1' : '0'); } catch {}
      recalcAll();
    },
    getSortManual() { return SORT_MANUAL; },
    // Clears every board-wide filter -- used when something else (Inventory's Next Order link) is about to
    // take you to a card the filter may be hiding. Returns whether anything was on.
    clearFilters(keepMonthId) {
      const was = !!(globalSearchQuery.trim() || globalAutoshipOnly || globalAttentionOnly || globalReceiveOnly || globalPinnedMerchant);
      if (!was) return false;
      globalSearchQuery = ''; globalAutoshipOnly = false; globalAttentionOnly = false; globalReceiveOnly = false; globalPinnedMerchant = '';
      const input = document.getElementById('global-search-input');
      if (input) input.value = '';
      refreshBoardFilters(false, keepMonthId);
      return true;
    },
    reset() {
      localStorage.removeItem(KEY);
      location.reload();
    },
    // YNAB matching: advance "Approved" / "Ordered" orders to "Entered" when a recent transaction
    // in the Health category group matches them. txns: [{ id, date 'YYYY-MM-DD', payee, memo,
    // outflow }] (outflow = dollars spent, positive). Returns how many orders moved.
    //  - payee = the order's name, dated within 10 days of today, outflow within $2 of the
    //    order's MAX figure;
    //  - one transaction -> one order, orders taken in board order (earliest month first), so a
    //    $100 order "Ordered" in November gets a $100 transaction before a $100 "Approved" one
    //    in December does;
    //  - the transaction id is stored on the order, so it is never used again; an order whose
    //    id is 'n/a' (the user stepped it back by hand) is skipped.
    applyYnabMatches(txns) {
      if (!board || !Array.isArray(txns)) return 0;
      const today = SB.today();
      const used = new Set(Object.values(STATE.shipmentData).map((s) => s && s.ynabTxnId).filter((v) => v && v !== 'n/a'));
      const DAYMS = 86400000;
      const free = txns.filter((t) => t && t.id && !used.has(t.id) && t.payee && isFinite(t.outflow) && t.outflow > 0
        && Math.abs((SB.parseDate(t.date) - today) / DAYMS) <= 10);
      let moved = 0;
      withPreemptMemo(() => [...board.querySelectorAll('#board > .month > .month-list > .shipment')].forEach((shipEl) => {
        if (!free.length) return;
        const id = shipEl.dataset.id;
        const s = STATE.shipmentData[id];
        if (!s || s.ynabTxnId) return; // already matched, or n/a
        const eligible = s.stage === 'ordered' || (!s.stage && shipEl.classList.contains('is-approved'));
        const max = Number(shipEl._max);
        const name = String(s.name || '').trim().toLowerCase();
        if (!eligible || !name || !(max > 0)) return;
        let best = null;
        free.forEach((t, i) => {
          if (String(t.payee).trim().toLowerCase() !== name) return;
          const diff = Math.abs(t.outflow - max);
          if (diff > 2 + 1e-9) return;
          if (!best || diff < best.diff - 1e-9 || (Math.abs(diff - best.diff) <= 1e-9 && t.date < free[best.i].date)) best = { i, diff };
        });
        if (!best) return;
        const t = free.splice(best.i, 1)[0];
        s.ynabTxnId = t.id;
        s.ynabTxn = { id: t.id, date: t.date, payee: t.payee, memo: t.memo || '', amount: t.outflow };
        const btn = shipEl.querySelector('.stage-btn[data-stage="entered"]');
        if (!btn) return;
        ynabAutoFlip = true;
        try { btn.click(); } finally { ynabAutoFlip = false; } // the same path as clicking Entered by hand (lock, sort, inventory, save)
        moved++;
      }));
      if (moved) { recalcAll(); persist(); }
      return moved;
    },
    // apply YNAB-derived "Spent" values per month name (e.g. { Jun: 480.50 })
    // Display-only: SPENT_BY_MONTH/.spentv are never part of toApi()'s payload
    // (YNAB is re-fetched live on every load, not stored in Turso), so there
    // was never anything here for persist() to actually save -- it was just
    // rewriting the entire board on every automatic YNAB sync (i.e. on every
    // page load with a token cached) for no reason tied to what changed. That
    // spurious write was also what made the "data changed elsewhere" banner
    // reliably fire ~25-30s after a refresh even with zero real edits.
    applyYnabSpent(spentByMonth) {
      if (!board) return;
      Object.assign(SPENT_BY_MONTH, spentByMonth);
      board.querySelectorAll('.month').forEach((monthEl) => {
        const name = monthEl.querySelector('.mname').textContent.trim();
        const k = monthEl.dataset.id in spentByMonth ? monthEl.dataset.id : name; // by id (Jun_2027); a bare name still works
        if (!(k in spentByMonth)) return;
        const el = monthEl.querySelector('.spentv');
        if (el) el.textContent = SB.fmtMoney(spentByMonth[k]);
      });
      recalcAll();
    },
    // merge Inventory (by supplement name) into the cards so run-out computes.
    // invMap: { "<name lowercased>": { amount, bottleSize, dose, loggedOn(ISO) } }
    // These are exactly calc()'s inputs, so the board's native run-out math runs.
    // Not persisted — Orders stays staging-only.
    applyInventory(invMap, preOrderMap, skipRecalc) {
      if (!STATE || !STATE.cardData) return 0;
      INV_MAP = invMap; // keep for the add-item picker
      purgeStrayProjections(invMap);
      let matched = 0;
      const hasCatalog = Object.keys(invMap).length > 0; // (an empty map is a catalog that did not load, not one with nothing in it)
      Object.entries(STATE.cardData).forEach(([id, c]) => {
        const inv = invMap[String(c.name || '').trim().toLowerCase()];
        // A card (or a recurring ghost, which copies untracked from its root
        // at creation -- see syncGhosts) created before this name existed in
        // the Inventory catalog gets stamped untracked (free-text) for good
        // at that point (see newCard) -- this loop used to only ever refresh
        // amount/dose/bottleSize/loggedOn below, never re-check whether the
        // name has since gained a real catalog match, so adding the
        // Inventory item never reached a card already on the board under
        // that name until the card itself was deleted and re-added. Ghosts
        // never carry the card--untracked DOM class or the free-text
        // contenteditable name (see cardHTML) even when untracked in STATE,
        // so only a real card's own DOM needs updating here.
        if (inv && c.untracked) {
          c.untracked = false;
          const cardEl = cardElById(id);
          if (cardEl && !cardEl.classList.contains('card--ghost')) {
            cardEl.classList.remove('card--untracked');
            const nameEl = cardEl.querySelector('.card-name');
            if (nameEl) {
              nameEl.removeAttribute('contenteditable');
              nameEl.removeAttribute('spellcheck');
              nameEl.dataset.act = 'search-item';
              nameEl.title = 'Search for this item';
            }
          }
        }
        // No dose > 0 requirement here — a matched item with no Dose/Day set
        // still needs its amount/bottleSize/loggedOn synced on, just routed
        // through quantity mode (see updateCard's isQtyMode) instead of the
        // normal daily-use projection.
        if (inv && inv.loggedOn) {
          c.amount = inv.amount;
          c.bottleSize = inv.bottleSize;
          c.dose = inv.dose;
          c.loggedOn = inv.loggedOn;
          delete c._preOrderAmount; // will be re-set below for locked shipment cards
          matched++;
        } else if (!inv && !c.untracked && hasCatalog && (c.loggedOn || c.dose || c.amount != null)) {
          // its Inventory item is gone (deleted): the on hand / run-out figures it carried go with it
          delete c.amount; delete c.bottleSize; delete c.dose; delete c.loggedOn; delete c._preOrderAmount;
        }
      });
      // Set pre-order amounts for cards inside RECEIVED shipments: their receipt is already in On Hand, so the card shows the
      // figure from before it. An order that is only Ordered / Entered is not in On Hand yet: its card starts from On Hand as it
      // stands NOW (a bottle that arrived since the order was placed -- another order received late -- counts). The log's
      // "before this order" figure stops at the order's own date and would leave that bottle out.
      if (preOrderMap) {
        board.querySelectorAll('.shipment.is-locked').forEach((shipEl) => {
          if ((STATE.shipmentData[shipEl.dataset.id] || {}).stage !== 'received') return;
          const contrib = preOrderMap[shipEl.dataset.id];
          if (!contrib) return;
          shipEl.querySelectorAll('.ship-body > .card').forEach((cardEl) => {
            const c = STATE.cardData[cardEl.dataset.id];
            if (!c) return;
            const key = (c.name || '').trim().toLowerCase();
            if (contrib[key] != null) c._preOrderAmount = contrib[key];
          });
        });
      }
      if (!skipRecalc) recalcAll(); // (the boot passes true: it recalculates once itself)
      return matched;
    },
    // Follows an Inventory item rename onto every board card currently showing
    // the old name — including recurring ghosts, which copy their source's
    // name at creation and would otherwise go stale. Not a filter/lookup
    // rebuild: cards keep the SAME id, just a new .name, so shipments/months
    // are untouched. Persists if anything changed.
    renameItem(oldName, newName) {
      if (!STATE || !STATE.cardData || !board) return 0;
      const oldKey = String(oldName || '').trim().toLowerCase();
      const trimmedNew = String(newName || '').trim();
      if (!oldKey || !trimmedNew) return 0;
      let matched = 0;
      board.querySelectorAll('.card[data-id]').forEach((cardEl) => {
        const c = STATE.cardData[cardEl.dataset.id];
        if (!c || String(c.name || '').trim().toLowerCase() !== oldKey) return;
        c.name = trimmedNew;
        const nameEl = cardEl.querySelector('.card-name');
        if (nameEl) nameEl.textContent = trimmedNew;
        matched++;
      });
      if (matched) { recalcAll(); persist(); }
      return matched;
    },
    // Re-render every displayed money figure -- used by the "Show cents"
    // Settings toggle, which lives outside this module and only touches
    // SB.fmtMoney's own behavior, not the DOM it's already been baked into.
    recalc() { recalcAll(); },
    // Save/clear one card's own Autoship link + date (called from the
    // Autoship modal, which lives outside this module and only has the
    // card id it was opened with -- STATE/persist live here). Returns
    // false if the card no longer exists (e.g. deleted while the modal was
    // open) so the caller can surface that instead of silently no-op'ing.
    saveCardAutoship(id, link, nextDate, approved, every) {
      const c = STATE.cardData[id];
      if (!c) return false;
      const prevDate = c.autoshipNextDate || '';
      const cardEl0 = cardElById(id);
      const orderDate = !c.ghostOf && (link || nextDate || every >= 1) ? shipAutoshipDateOf(cardEl0) : '';
      if (orderDate) nextDate = orderDate; // (the order's date is the item's)
      c.autoshipLink = link;
      c.autoshipNextDate = nextDate;
      c.autoshipEvery = every >= 1 ? every : null; // blank = not set
      // `approved` omitted = leave the approval alone (it lapses on its own
      // if the date changed -- see isAutoshipApproved); explicit true/false is
      // the Autoship modal's checkbox.
      if (approved !== undefined || !nextDate) c.autoshipApproved = approved && nextDate ? nextDate : '';
      // Keep the DOM stamp in lockstep -- see pushItem's dom-first read.
      const cardEl = cardElById(id);
      if (cardEl) { cardEl.dataset.autoshipLink = link || ''; cardEl.dataset.autoshipNext = nextDate || ''; }
      moveCardToAutoshipMonth(cardEl, prevDate, nextDate);
      recalcAll();
      persist();
      return true;
    },
    // Approve / un-approve a card's or shipment's CURRENT ship date (kind
    // 'card' | 'ship'); used by the Needs-attention panel and the Autoship
    // hover/popout panels. False if there's nothing to approve.
    setAutoshipApproved(kind, id, on) { return setAutoshipApproved(kind, id, on); },
    // Same as saveCardAutoship, for a shipment's own Autoship link/date
    // instead of a card's. Unlike a card, a shipment has no persistent
    // ghost/root link back to its other-month instances (only matched by
    // name), so instead of reading a root's value at render time the way a
    // ghost card does, this pushes the (monthly-projected) date out to
    // every later instance of the same recurring series right now -- see
    // propagateShipmentAutoship.
    saveShipAutoship(id, link, nextDate, approved, every) {
      const s = STATE.shipmentData[id];
      if (!s) return false;
      s.autoshipLink = link;
      s.autoshipNextDate = nextDate;
      s.autoshipEvery = every >= 1 ? every : null;
      if (approved !== undefined || !nextDate) s.autoshipApproved = approved && nextDate ? nextDate : '';
      const shipEl = board.querySelector(`.shipment[data-id="${id}"]`);
      if (shipEl) {
        shipEl.dataset.autoshipLink = link || '';
        shipEl.dataset.autoshipNext = nextDate || '';
        propagateShipmentAutoship(shipEl, link, nextDate, s.autoshipEvery || 0);
        syncItemDatesFromShip(shipEl);
        if (approved !== undefined && nextDate) approveItemsOfShip(id, !!approved); // (after the items took the order's date: the approval is stored per date)
      }
      recalcAll();
      persist();
      return true;
    },
  };

  const resetBtn = document.getElementById('board-reset');
  if (resetBtn) resetBtn.addEventListener('click', () => window.SupplementBoard.reset());
})();