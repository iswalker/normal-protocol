// MAP (see CLAUDE.md): DOMAIN LOGIC -- window.SB (money / date helpers shared by the board and Inventory).
(function () {
  const DAY = 86400000;

  // Midnight, not "now". Every loggedOn is a bare date, so measuring elapsed time
  // against a timestamped now charged the projection for the part of today that had
  // already passed. calcForCard() re-bases each carry-forward hop to isoToday(), so
  // that same partial day was charged again at every hop -- which is why a card
  // handing 32d to the next one showed up there as 31d. Whole days also match the
  // precision the log actually carries.
  function today() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
  function parseDate(iso) { return new Date(iso + 'T00:00:00'); }
  function addDays(d, n) { return new Date(d.getTime() + n * DAY); }
  function daysBetween(a, b) { return (b - a) / DAY; }

  function calc(c) {
    const dose = Number(c.dose) || 1;                  // caps/day
    const bottle = Number(c.bottleSize) || 0;          // caps/bottle
    const t = today();
    const logged = parseDate(c.loggedOn);
    const elapsed = Math.max(0, daysBetween(logged, t));
    const onHand = c.amount - dose * elapsed;           // may be < 0 (overdue)

    const curDaysLeft = onHand / dose;
    const curRunOut = addDays(logged, c.amount / dose);

    const qty = Number(c.qty) || 0;                     // BOTTLES
    const added = qty * bottle;
    const newOnHand = onHand + added;
    const newDaysLeft = newOnHand / dose;
    const newRunOut = addDays(t, newDaysLeft);

    const price = Number(c.price) || 0;                 // per bottle
    const cost = price * qty;

    return {
      dose, bottle, onHand, curDaysLeft, curRunOut,
      qty, added, newOnHand, newDaysLeft, newRunOut, price, cost,
      hasOrder: qty > 0,
    };
  }

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function fmtDate(d) {
    const now = today();
    const base = `${MON[d.getMonth()]} ${d.getDate()}`;
    return d.getFullYear() !== now.getFullYear()
      ? `${base}, '${String(d.getFullYear()).slice(2)}` : base;
  }
  function fmtDateShort(d) {
    const now = today();
    const base = `${d.getMonth() + 1}/${d.getDate()}`;
    return d.getFullYear() !== now.getFullYear()
      ? `${base}/${String(d.getFullYear()).slice(2)}` : base;
  }
  // Same m/d shape as fmtDateShort, but a full 4-digit year (m/d/yyyy)
  // instead of 2 -- used where the year needs to be unambiguous rather
  // than compact (the Autoship date picker's own trigger display).
  function fmtDateSlashYear(d) {
    const now = today();
    const base = `${d.getMonth() + 1}/${d.getDate()}`;
    return d.getFullYear() !== now.getFullYear() ? `${base}/${d.getFullYear()}` : base;
  }
  // Intl.NumberFormat is meant to be built once and reused -- .toLocaleString()
  // constructs (and throws away) an equivalent formatter internally on every
  // single call, which shows up when it's called this often: recalcAll formats
  // a price for every card, every shipment total, and every month's three
  // metrics, every time it runs.
  const MONEY_FMT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const MONEY_FMT0 = new Intl.NumberFormat('en-US');
  const SHOW_CENTS_KEY = 'np_show_cents';
  // Settings > "Show Cents" toggle, defaulted OFF. Off shows whole dollars, rounded ($129.89 reads $130).
  let showCents = (() => { try { return localStorage.getItem(SHOW_CENTS_KEY) === '1'; } catch { return false; } })();
  function getShowCents() { return showCents; }
  function applyCentsBodyClass() { document.body.classList.toggle('cents-off', !showCents); }
  applyCentsBodyClass();
  function setShowCents(v) {
    showCents = !!v;
    try { localStorage.setItem(SHOW_CENTS_KEY, showCents ? '1' : '0'); } catch {}
    applyCentsBodyClass();
  }
  // Intl puts the minus sign right against the digits ("-45.00"), so a
  // "$" + that prefix reads as "$-45.00" -- pull the sign out and put it
  // ahead of the $ instead ("-$45.00"), same convention as most invoices/
  // statements.
  // Whole dollars are ROUNDED (32.80 -> $33), not cut off ($32); a figure that rounds to nothing carries no minus sign ("$0", not "-$0").
  function fmtMoney(n) {
    const v = Number(n) || 0;
    const abs = Math.abs(v);
    const shown = showCents ? Math.round(abs * 100) : Math.round(abs);
    const sign = v < 0 && shown !== 0 ? '-' : '';
    return sign + '$' + (showCents ? MONEY_FMT.format(abs) : MONEY_FMT0.format(Math.round(abs)));
  }
  function fmtMoney0(n) {
    const v = Number(n) || 0;
    const sign = v < 0 ? '-' : '';
    return sign + '$' + MONEY_FMT0.format(Math.round(Math.abs(v)));
  }
  function fmtUnits(n) {
    const r = Math.round(n);
    return r < 0 ? '0' : `${r}`;
  }

  function tier(days, threshold) {
    if (days <= 0) return 'out';
    if (days < threshold) return 'soon';
    return 'ok';
  }

  window.SB = {
    DAY, today, parseDate, addDays, daysBetween,
    calc, fmtDate, fmtDateShort, fmtDateSlashYear, fmtMoney, fmtMoney0, fmtUnits, tier,
    getShowCents, setShowCents,
  };

  // "Show cents" Settings toggle -- lives in <header>, outside the board
  // module, but only needs SB.fmtMoney's own state plus a re-render of
  // whatever's already on screen (window.SupplementBoard.recalc, exposed by
  // the board module below -- not called until the board has booted, since
  // it's only reachable from a user click).
  (function initShowCentsToggle() {
    const toggle = document.getElementById('show-cents-toggle');
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(showCents));
    toggle.addEventListener('click', () => {
      setShowCents(!showCents);
      toggle.setAttribute('aria-pressed', String(showCents));
      window.SupplementBoard?.recalc();
    });
  })();
})();

// ── window.npConfirm({ title, message, confirmLabel }) -> Promise<boolean> ──
// The app's own confirmation modal (the .scan-overlay / .scan-modal chrome, not the OS confirm()): Cancel is focused, so a stray
// Enter or tap does nothing; Esc, the x and a tap on the backdrop all cancel. Resolves true only for the confirm button.
(function () {
  window.npConfirm = function npConfirm({ title, message, confirmLabel }) {
    return new Promise((resolve) => {
      const ov = document.createElement('div');
      ov.className = 'scan-overlay np-confirm-overlay';
      ov.style.zIndex = '500'; // (above any dialog or popover the question came from)
      ov.innerHTML = '<div class="scan-modal" role="alertdialog" aria-modal="true">' +
        '<div class="scan-modal-head"><span class="npc-title"></span><button type="button" class="scan-close-btn npc-x" aria-label="Cancel">\u00d7</button></div>' +
        '<div class="scan-status-msg npc-msg" style="margin-top:0"></div>' +
        '<div class="snm-footer"><button type="button" class="snm-cancel npc-cancel">Cancel</button><button type="button" class="snm-danger npc-ok"></button></div></div>';
      ov.querySelector('.npc-title').textContent = title || 'Are you sure?';
      ov.querySelector('.npc-msg').textContent = message || '';
      ov.querySelector('.npc-ok').textContent = confirmLabel || 'Confirm';
      let done = false;
      const finish = (v) => {
        if (done) return; done = true;
        document.removeEventListener('keydown', onKey, true);
        ov.remove();
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); // (this Esc closes only the question)
        finish(false);
      };
      document.addEventListener('keydown', onKey, true);
      ov.addEventListener('click', (e) => {
        if (e.target === ov || e.target.closest('.npc-x, .npc-cancel')) finish(false);
        else if (e.target.closest('.npc-ok')) finish(true);
      });
      document.body.appendChild(ov);
      ov.querySelector('.npc-cancel').focus();
    });
  };
})();
