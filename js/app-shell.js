
// MAP (see CLAUDE.md, "Front-end files"): APP SHELL -- tabs, settings panel, Inventory open/close (openInventory / closeInventory / finishCloseInventory), header buttons.

  // ── Touch screens ──
  // Every :hover style in the stylesheet is wrapped in @media (hover: hover), so a
  // tap no longer leaves a button looking hovered (the teal outline that used to
  // stick until you tapped somewhere else). The tapped button also gives up focus,
  // as a click on a desktop does once the pointer moves on.
  (function () {
    const touch = window.matchMedia('(hover: none)');
    document.addEventListener('click', (e) => {
      if (!touch.matches) return;
      const b = e.target.closest && e.target.closest('button');
      if (b) setTimeout(() => { if (document.activeElement === b) b.blur(); }, 0); // not if the tap moved focus on (e.g. into a field)
    }, true);
  })();

  // ── Board is the page; Inventory opens over it as a modal ──
  // Off-screen shipments are only size placeholders (content-visibility:auto, see
  // the board CSS), so anything that scrolls to something inside a month first
  // renders that one month in full -- the position it works out is then exact --
  // and lets it go back to lazy rendering once the move is over.
  function holdMonthRendered(monthEl) {
    if (!monthEl || !monthEl.classList.contains('month')) return;
    monthEl.classList.add('no-cv');
    clearTimeout(monthEl._cvTimer);
    monthEl._cvTimer = setTimeout(() => monthEl.classList.remove('no-cv'), 2500);
  }
  let boardInitialized = false;
  function initBoardOnce() {
    if (boardInitialized) return;
    boardInitialized = true;
    if (window.SupplementBoard) {
      window.SupplementBoard.init();
    } else {
      setTimeout(() => window.SupplementBoard && window.SupplementBoard.init(), 500);
    }
  }

  const invOv = document.getElementById('inv-modal-ov');
  let invClosing = false, invCloseTimer = 0;
  function openInventory() {
    if (!invOv) return;
    if (invClosing) { clearTimeout(invCloseTimer); invClosing = false; invOv.classList.remove('closing'); } // reopened mid-close
    invOv.classList.add('open');
    // Land the cursor in the Item filter so you can type straight away.
    // Focus() itself always "succeeds" (the border/background react to
    // :focus-within right away) -- but on mobile that used to be all it
    // did: a deferred focus() (rAF/setTimeout) doesn't count as happening
    // inside the user's own tap anymore as far as iOS is concerned, and it
    // silently refuses to raise the on-screen keyboard for a focus call
    // that arrives outside that window, even though the input still looks
    // focused. Calling it synchronously, before anything else here, keeps
    // it inside the original tap so the keyboard actually shows. The input
    // itself is static markup (not re-rendered by inventoryActivated
    // below), so there's nothing it needs to wait for.
    // preventScroll: on a phone the sheet is still off the bottom of the screen
    // (mid slide-up) at this instant, and a plain focus() scrolls the fixed overlay
    // to bring the box into view -- which is what pushed the search bar off the top.
    const f = document.getElementById('inv-filter-item');
    if (f) { f.focus({ preventScroll: true }); f.select?.(); }
    invOv.scrollTop = 0; invOv.scrollLeft = 0;
    // The table only renders its rows on this event.
    document.dispatchEvent(new CustomEvent('inventoryActivated'));
  }
  // The window plays its closing animation first (.closing), then goes away and
  // does the housekeeping -- so the work below can't hold up the first frame of it.
  function finishCloseInventory() {
    clearTimeout(invCloseTimer);
    invClosing = false;
    invOv.classList.remove('open', 'closing');
    // Inventory edits feed the board's projections, so push the (cache, kept
    // current by every edit) to the board on the way out -- and, only if
    // something was edited, re-read from Turso to pick up the server's own
    // copy. A look-around with no edits costs no network.
    // (A look-around with no edits pushes nothing: syncBoard recalculates the WHOLE board, which used to run on every close and kept the
    // page too busy to react to the pointer for a few seconds. With edits it still runs, but when the browser is idle.)
    const edited = !!window._INV_DIRTY || !!(window._INV_STALE_ITEMS && window._INV_STALE_ITEMS.size);
    if (!edited) return;
    const clearSpinners = () => {
      // the board now holds the new numbers: the spinners of the items edited meanwhile can go
      if (window._INV_STALE_ITEMS && window._INV_STALE_ITEMS.size) { window._INV_STALE_ITEMS.clear(); window.SupplementBoard?.setItemLoading?.(null, false); }
    };
    const push = () => {
      // After edits, run() re-reads from Turso AND applies the result to the board: pushing the cache first as well made the board
      // recalculate twice in a row (the slow part). Only an edit that is not saved server-side (nothing dirty) pushes the cache alone.
      if (window._INV_DIRTY) window.InventoryWriter?.run().catch(() => {}).then(clearSpinners);
      else { if (window._INV_LOG_ROWS) window.InventoryWriter?.syncBoard(window._INV_LOG_ROWS); clearSpinners(); }
    };
    if (window.requestIdleCallback) window.requestIdleCallback(push, { timeout: 1500 }); else setTimeout(push, 150);
  }
  function closeInventory() {
    if (!invOv || invClosing || !invOv.classList.contains('open')) return;
    // Drop the keyboard / focus ring now rather than when the window finally vanishes
    if (document.activeElement && invOv.contains(document.activeElement)) document.activeElement.blur();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { finishCloseInventory(); return; }
    invClosing = true;
    invOv.classList.add('closing');
    const modal = document.getElementById('tab-inventory');
    const onEnd = (e) => { if (e.target !== modal) return; modal.removeEventListener('animationend', onEnd); if (invClosing) finishCloseInventory(); };
    modal?.addEventListener('animationend', onEnd);
    invCloseTimer = setTimeout(() => { modal?.removeEventListener('animationend', onEnd); if (invClosing) finishCloseInventory(); }, 400); // never stuck open
  }
  // The keyboard comes up while the sheet is still sliding in, and the phone then
  // pans the page to keep the focused search box above it -- by the time the sheet
  // has landed, the page is still panned and the top of Inventory (the search bar)
  // is off screen. So while Inventory is open the overlay is pinned to the part of
  // the screen that is actually visible (top = how far the page was panned, bottom =
  // what the keyboard covers): a pan can't push the search bar out of view, and the
  // list ends above the keyboard instead of running under it.
  // Every dialog (Add Item, Scan, Autoship, Settings dialogs ...) is a .scan-overlay centred in the screen. On a
  // phone the keyboard covers the bottom of the screen without resizing the layout the overlay is centred in, so a
  // dialog stayed where it was, half behind the keyboard. Pinned to the visual viewport (what is actually visible),
  // it re-centres in the space above the keyboard -- and goes back when the keyboard does.
  (function pinDialogsToVisibleArea() {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    function pin() {
      raf = 0;
      const live = vv.scale < 1.01; // pinch-zoomed: leave it alone
      document.querySelectorAll('.scan-overlay').forEach((ov) => {
        if (!live || ov.style.display === 'none') { ov.style.removeProperty('--vv-top'); ov.style.removeProperty('--vv-bottom'); return; }
        ov.style.setProperty('--vv-top', Math.max(0, vv.offsetTop) + 'px');
        ov.style.setProperty('--vv-bottom', Math.max(0, window.innerHeight - vv.offsetTop - vv.height) + 'px');
      });
    }
    const queue = () => { if (!raf) raf = requestAnimationFrame(pin); };
    vv.addEventListener('resize', queue);
    vv.addEventListener('scroll', queue);
    document.addEventListener('focusin', () => { queue(); setTimeout(queue, 350); }); // (the keyboard slides in over a few frames)
    document.addEventListener('focusout', () => setTimeout(queue, 350));
  })();
  (function pinInventoryToVisibleArea() {
    const vv = window.visualViewport;
    if (!vv || !invOv) return;
    let raf = 0;
    function pin() {
      raf = 0;
      const live = invOv.classList.contains('open') && vv.scale < 1.01; // pinch-zoomed: leave it alone
      if (!live) { invOv.style.removeProperty('--vv-top'); invOv.style.removeProperty('--vv-bottom'); return; }
      invOv.style.setProperty('--vv-top', Math.max(0, vv.offsetTop) + 'px');
      invOv.style.setProperty('--vv-bottom', Math.max(0, window.innerHeight - vv.offsetTop - vv.height) + 'px');
      invOv.scrollTop = 0; invOv.scrollLeft = 0;
      if (window.scrollY) window.scrollTo(0, 0);
    }
    const queue = () => { if (!raf) raf = requestAnimationFrame(pin); };
    vv.addEventListener('resize', queue);
    vv.addEventListener('scroll', queue);
    new MutationObserver(queue).observe(invOv, { attributes: true, attributeFilter: ['class'] });
  })();
  ['inv-search-link', 'inv-fab-btn'].forEach((id) => document.getElementById(id)?.addEventListener('click', openInventory));
  document.getElementById('inv-modal-close')?.addEventListener('click', closeInventory);
  invOv?.addEventListener('click', (e) => { if (e.target === invOv) closeInventory(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !invOv?.classList.contains('open')) return;
    // The scan search and its "Add New Item" dialog stack on top of this modal
    // and register their own Escape handler further down. Since this listener
    // was attached first, it would otherwise fire first on every Escape and
    // close the modal out from under whichever of those is on top. Defer to it.
    const scanOpen = document.getElementById('scan-overlay')?.style.display === 'flex';
    const nmOpen = document.getElementById('snm-overlay')?.style.display === 'flex';
    const prOpen = document.getElementById('price-overlay')?.style.display === 'flex';
    if (scanOpen || nmOpen || prOpen) return;
    closeInventory();
  });

  // ── cross-device staleness banner ──────────────────────────────────────
  // No live sync between tabs/devices here -- instead of merging concurrent
  // edits (risky given the board's whole persistence model is "walk the DOM,
  // PUT the full state"), poll a cheap "when did anything last change"
  // timestamp (see /api/meta, touched by every board/inventory write) and
  // prompt a refresh if it moved since this tab loaded.
  (function initSyncBanner() {
    const banner = document.getElementById('sync-banner');
    if (!banner) return;
    const msgEl = banner.querySelector('.sync-banner-msg');
    const CHANGED_MSG = msgEl ? msgEl.textContent : '';
    // (the same banner also reports a failed save -- always put the right words back)
    function showChanged() {
      if (msgEl) msgEl.textContent = CHANGED_MSG;
      banner.dataset.kind = 'changed';
      banner.style.display = 'flex';
    }
    const pageLoadedAt = Date.now();
    // The single source of truth for "the latest updated_at this tab knows
    // to be true" -- monotonically increasing. Fed by two inputs: whatever
    // /api/meta polling observes, AND (authoritatively) the updated_at each
    // of this tab's own writes echoes back in its own response. Comparing
    // against a max like this, instead of guessing from timing/DOM state
    // whether a write was "ours", means own-write false positives are
    // structurally impossible: the moment our write's response lands, this
    // tab already knows the new value, so no later poll can look newer.
    let baseline = null;
    function bump(updated_at) {
      if (updated_at && (!baseline || updated_at > baseline)) baseline = updated_at;
    }
    // Ring buffer of every write this tab has made, purely for the console
    // dump below when something genuinely foreign does show up.
    const writeLog = [];
    // Every updated_at one of this tab's own writes produced.
    const ownStamps = new Set();

    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const method = ((init && init.method) || 'GET').toUpperCase();
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const promise = origFetch(input, init);
      if (method !== 'GET' && url.startsWith('/api/')) {
        const knownAtSend = baseline;
        const stack = (new Error().stack || '').split('\n').slice(2).join('\n');
        const entry = { at: Date.now(), method, url, stack, updated_at: null };
        writeLog.push(entry);
        if (writeLog.length > 20) writeLog.shift();
        // Read the write's own response for the updated_at it produced --
        // authoritative, not inferred -- and fold it into baseline the
        // moment it's known. Cloned so the caller can still read the body.
        promise.then((res) => res.clone().json()).then((data) => {
          if (data && data.updated_at) {
            entry.updated_at = data.updated_at; ownStamps.add(data.updated_at);
            // The server also says what the timestamp was just before this write.
            // If that is newer than anything this tab knew when it sent, and isn't
            // one of its own writes, another device changed things in between --
            // folding our own write's timestamp into baseline would hide that for
            // good (the poll would then see nothing newer), so say so now. Judged
            // a moment later so an overlapping write of ours has time to report in.
            const prev = data.prev_updated_at;
            if (prev && knownAtSend && prev > knownAtSend) {
              setTimeout(() => { if (!ownStamps.has(prev) && banner.style.display === 'none') showChanged(); }, 2000);
            }
            bump(data.updated_at);
          }
        }).catch(() => {});
      }
      return promise;
    };

    async function fetchUpdatedAt() {
      const r = await fetch('/api/meta', { cache: 'no-store' });
      const data = await r.json();
      return data.updated_at || null;
    }
    let lastCheckAt = 0;
    async function checkStale() {
      lastCheckAt = Date.now();
      if (banner.style.display !== 'none') return; // already showing -- wait for dismiss/refresh
      try {
        const updated_at = await fetchUpdatedAt();
        if (!updated_at) return;
        // Only genuinely newer than anything this tab already knows (polled
        // OR confirmed via one of its own writes) counts as "changed
        // elsewhere". A poll response describing an older state than a
        // write we've since confirmed is just late, not new -- ignored
        // rather than regressing baseline backward.
        if (baseline && updated_at > baseline) {
          console.log(
            '%c[sync-banner] showing — data changed elsewhere',
            'color:#2f7fb0;font-weight:bold',
            '\n  old baseline:      ', baseline,
            '\n  new updated_at:    ', updated_at,
            '\n  this tab loaded:   ', new Date(pageLoadedAt).toISOString(), '(' + Math.round((Date.now() - pageLoadedAt) / 1000) + 's ago)',
            '\n  all writes this tab has made:', writeLog.map(w => `${w.method} ${w.url} @ +${Math.round((w.at - pageLoadedAt) / 1000)}s -> confirmed ${w.updated_at || '(pending/failed)'}`),
          );
          showChanged();
        }
        bump(updated_at);
      } catch (e) { console.log('[sync-banner] poll failed (offline or API hiccup), will retry next tick:', e.message); }
    }

    document.getElementById('sync-banner-refresh')?.addEventListener('click', () => location.reload());
    document.getElementById('sync-banner-dismiss')?.addEventListener('click', () => {
      banner.style.display = 'none';
      fetchUpdatedAt().then(bump).catch(() => {});
    });

    fetchUpdatedAt().then(bump).catch(() => {});
    setInterval(checkStale, 25000);
    // A tab in the background has its timers slowed to a crawl (or frozen) and
    // can sit on an old copy for ages -- look the moment it is in front again,
    // before anything gets edited.
    const recheck = () => { if (document.visibilityState === 'visible' && Date.now() - lastCheckAt > 3000) checkStale(); };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    window.addEventListener('online', recheck);
    window.addEventListener('pageshow', recheck);
    // debug/test hook only -- not used by the app itself. Run
    // __syncBanner.getWriteLog() in the console any time to see every write
    // this tab has made, without waiting for the banner to show again.
    window.__syncBanner = { checkStale, getBaseline: () => baseline, getWriteLog: () => writeLog.slice() };
  })();

  // start the board once all scripts (incl. the board itself) have parsed
  document.addEventListener("DOMContentLoaded", initBoardOnce);

  // Dialogs (.scan-overlay) and the Inventory window (.inv-modal-ov) close when their dark backdrop is clicked. A click that
  // STARTED inside the dialog -- dragging to select text in a box, released outside it -- is reported on the backdrop
  // too, and used to close the dialog. Such a click is now swallowed before the dialog's own handler sees it.
  (function guardBackdropClicks() {
    let downOn = null;
    document.addEventListener('pointerdown', (e) => { downOn = e.target; }, true);
    document.addEventListener('click', (e) => {
      const t = e.target, began = downOn; downOn = null;
      if (began && t && t.nodeType === 1 && began !== t && (t.classList.contains('scan-overlay') || t.classList.contains('inv-modal-ov'))) { e.stopPropagation(); e.stopImmediatePropagation(); }
    }, true);
  })();

  // settings gear popout toggle
  (function () {
    const btn = document.getElementById('settings-btn');
    const panel = document.getElementById('settings-panel');
    if (!btn || !panel) return;
    btn.addEventListener('click', (e) => { e.stopPropagation(); panel.classList.toggle('open'); });
    let pressedInside = false;
    document.addEventListener('pointerdown', (e) => { pressedInside = panel.contains(e.target) || e.target === btn; }, true);
    document.addEventListener('click', (e) => {
      const startedInside = pressedInside; pressedInside = false;
      if (startedInside) return; // clicks that began in the menu -- even a drag-select that ends outside it -- never close it
      if (!panel.contains(e.target) && e.target !== btn) panel.classList.remove('open');
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.classList.contains('open')) panel.classList.remove('open'); });
  })();