// MAP (see CLAUDE.md): CALENDAR POPOVER -- window.openDatePicker / closeDatePicker.
(function () {
  const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const DOW = ['S','M','T','W','T','F','S'];
  let popEl = null;
  let state = null; // { year, month, selectedISO, onPick }

  function isoToday() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function onOutsideClick(e) {
    if (!popEl) return;
    if (popEl.contains(e.target)) return;
    // A click landing back on the anchor that opened this isn't "elsewhere"
    // -- most notably, mobile's hold-to-open (see initAutoshipHoldToOpen)
    // opens the calendar mid-gesture, before the finger has even lifted, so
    // whatever click-like event the browser ends up synthesizing once it
    // does still targets the anchor itself; without this check that read as
    // an immediate "outside click" and closed the calendar right back.
    // Desktop already gets the equivalent behavior for free (hovering back
    // onto the date re-cancels its own close timer -- see
    // cancelAutoshipCalClose in the mouseover handler).
    if (state && e.target === state.anchorEl) return;
    closeDatePicker();
  }
  function onEscape(e) {
    if (e.key === 'Escape') closeDatePicker();
  }
  function closeDatePicker() {
    if (popEl) { popEl.remove(); popEl = null; }
    document.removeEventListener('click', onOutsideClick, true);
    document.removeEventListener('keydown', onEscape);
    state = null;
  }

  function render() {
    const { year, month, selectedISO } = state;
    const first = new Date(year, month, 1);
    const startDow = first.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrevMonth = new Date(year, month, 0).getDate();
    const todayISO = isoToday();
    const cells = [];
    for (let i = 0; i < startDow; i++) cells.push({ day: daysInPrevMonth - startDow + 1 + i, muted: true, iso: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, muted: false, iso: `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` });
    }
    let trail = 1;
    while (cells.length % 7 !== 0) cells.push({ day: trail++, muted: true, iso: null });

    popEl.innerHTML = `
      <div class="autoship-cal-head">
        <button type="button" class="autoship-cal-nav" data-dir="-1" aria-label="Previous month">‹</button>
        <span class="autoship-cal-title">${MONTH_NAMES[month]} ${year}</span>
        <button type="button" class="autoship-cal-nav" data-dir="1" aria-label="Next month">›</button>
      </div>
      <div class="autoship-cal-grid">
        ${DOW.map((d, i) => `<div class="autoship-cal-dow">${d}</div>`).join('')}
        ${cells.map((c) => {
          const cls = ['autoship-cal-day'];
          if (c.muted) cls.push('is-muted');
          // c.iso is null for muted filler days -- without the truthiness
          // check, "no date selected yet" (selectedISO also null) made
          // every filler day match via null === null and light up teal
          // (is-selected) instead of reading as the disabled/muted grey
          // they're actually styled for.
          if (c.iso && c.iso === selectedISO) cls.push('is-selected');
          if (c.iso === todayISO) cls.push('is-today');
          return `<button type="button" class="${cls.join(' ')}"${c.iso ? ` data-iso="${c.iso}"` : ' disabled'}>${c.day}</button>`;
        }).join('')}
      </div>
      <div class="autoship-cal-footer${state.approval ? ' has-approval' : ''}">
        <button type="button" class="autoship-cal-today-btn">Today</button>
        ${state.approval ? `<button type="button" class="autoship-cal-approve-btn${state.approval.approved ? ' is-approved' : ''}">${state.approval.approved ? 'Approved' : 'Approve'}</button>` : ''}
        ${state.onClear ? '<button type="button" class="autoship-cal-clear-btn">Clear Autoship</button>' : ''}
      </div>
    `;
    popEl.querySelectorAll('.autoship-cal-nav').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        let m = state.month + Number(btn.dataset.dir), y = state.year;
        if (m < 0) { m = 11; y--; } else if (m > 11) { m = 0; y++; }
        state.month = m; state.year = y;
        render();
      });
    });
    popEl.querySelectorAll('.autoship-cal-day[data-iso]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.onPick(btn.dataset.iso);
        closeDatePicker();
      });
    });
    // Toggles approval of the date this popover was opened on, then closes
    // like every other action here (onToggle first -- closing nulls state).
    popEl.querySelector('.autoship-cal-approve-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      state.approval.onToggle();
      closeDatePicker();
    });
    popEl.querySelector('.autoship-cal-today-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.onPick(todayISO);
      closeDatePicker();
    });
    // Only present when the caller opted in (see openDatePicker's onClear) --
    // the modal's own date field re-uses this same popover just to pick a
    // date into an unsaved form, where "clear" only means the same as
    // picking no date, not clearing a saved Autoship link/date outright, so
    // it never passes onClear and never gets this button.
    popEl.querySelector('.autoship-cal-clear-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const clear = state.onClear;
      closeDatePicker();
      // asked first: a stray tap on this button must not wipe the Autoship
      window.npConfirm({ title: 'Clear Autoship?', message: 'This removes the Autoship link and date.', confirmLabel: 'Clear Autoship' }).then((ok) => { if (ok) clear(); });
    });
  }

  // anchorEl: element to position the popover under. value: current ISO
  // date string (or falsy for none -- opens on today's month). onPick(iso):
  // called with the chosen date; the caller decides what to do with it
  // (this module has no idea what an "Autoship date" even means). onClear
  // (optional): when provided, shows a "Clear Autoship" footer button that
  // calls it instead of onPick -- for the board's own inline hover/hold
  // calendar, where clearing means wiping the whole saved link+date, not
  // just picking an empty date (see openAutoshipCalFor).
  // approval (optional): { approved, onToggle } adds an "Approve this ship
  // date" button -- the board passes it for a date that's actually set.
  function openDatePicker({ anchorEl, value, onPick, onClear, approval }) {
    closeDatePicker();
    popEl = document.createElement('div');
    popEl.className = 'autoship-cal';
    document.body.appendChild(popEl);
    const d = value ? new Date(value + 'T00:00:00') : new Date();
    state = { year: d.getFullYear(), month: d.getMonth(), selectedISO: value || null, onPick, onClear, approval: approval || null, anchorEl };
    render();
    const r = anchorEl.getBoundingClientRect();
    popEl.style.left = r.left + 'px';
    popEl.style.top = (r.bottom + 4) + 'px';
    requestAnimationFrame(() => {
      if (!popEl) return;
      const pr = popEl.getBoundingClientRect();
      let left = r.left, top = r.bottom + 4;
      if (pr.right > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pr.width - 8);
      if (pr.bottom > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 4);
      popEl.style.left = left + 'px';
      popEl.style.top = top + 'px';
    });
    setTimeout(() => {
      document.addEventListener('click', onOutsideClick, true);
      document.addEventListener('keydown', onEscape);
    }, 0);
  }

  window.openDatePicker = openDatePicker;
  window.closeDatePicker = closeDatePicker;
})();