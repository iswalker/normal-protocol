// MAP (see CLAUDE.md): YNAB -- token, category sums, order<->transaction matching.
(function () {
  const YNAB_BASE = 'https://api.ynab.com/v1';
  const TOKEN_KEY = 'np_ynab_token';
  const BUDGET_KEY = 'np_ynab_budget_id';
  const GROUP_KEY  = 'np_ynab_group';
  const MON3 = { Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',
                 Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12' };

  function getGroupName() { try { return localStorage.getItem(GROUP_KEY) || 'Health'; } catch { return 'Health'; } }

  // ── Black Friday / Prime Day ("pseudo-months") ──
  // Their Spent is not a calendar month's activity: it is the transactions that either carry
  // the period's tag (in the category group) or sit in the period's own category, taken from a
  // 3-month window around it -- Black Friday N: Nov N, Dec N, Jan N+1; Prime Day N:
  // May, Jun, Jul N. Those transactions are then left out of the ordinary month
  // they were dated in, so nothing is counted twice.
  const PSEUDO = {
    'Black Friday': { tagKey: 'np_ynab_tag_bf', catKey: 'bf', defTag: '#blackFriday', yearOf: (y, m) => (m >= 11 ? y : m === 1 ? y - 1 : null), firstMonth: '11' },
    'Prime Day':    { tagKey: 'np_ynab_tag_pd', catKey: 'pd', defTag: '#primeDay',    yearOf: (y, m) => (m >= 5 && m <= 7 ? y : null),        firstMonth: '05' },
  };
  const normTag = (s, def) => { const v = String(s || '').trim().replace(/\s+/g, ''); return v ? (v[0] === '#' ? v : '#' + v) : def; };
  function getTag(pname) {
    const p = PSEUDO[pname];
    try { return normTag(localStorage.getItem(p.tagKey), p.defTag); } catch { return p.defTag; }
  }
  function memoHasTag(memo, tag) {
    if (!memo) return false;
    const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^A-Za-z0-9_])' + esc + '(?![A-Za-z0-9_])', 'i').test(memo);
  }

  const connectBtn = document.getElementById('update-ynab');
  const warningEl  = document.getElementById('ynab-warning');
  const warningBtn = document.getElementById('ynab-warning-btn');

  function setStatus(text, cls) {
    if (cls === 'err') console.error('YNAB:', text);
    showWarning(!getToken());
  }
  function showWarning(show) {
    if (warningEl) warningEl.style.display = show ? 'flex' : 'none';
  }
  function getToken() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
  function getBudgetId() { try { return localStorage.getItem(BUDGET_KEY); } catch { return null; } }

  async function ynabFetch(path, token) {
    const r = await fetch(YNAB_BASE + path, {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (r.status === 401) throw new Error('invalid-token');
    if (!r.ok) throw new Error('YNAB API ' + r.status);
    return r.json();
  }

  // Full category list (not the per-month one) -- scheduled transactions
  // give a category_id but not the category_group_name the per-month
  // /months/{month} categories conveniently include, so this builds that
  // mapping once up front instead of guessing at an undocumented field.
  let categoryNameMap = {}; // category id -> its own name (filled by fetchCategoryGroupMap)
  async function fetchCategoryGroupMap(budgetId, token) {
    const data = await ynabFetch(`/budgets/${budgetId}/categories`, token);
    const map = {};
    categoryNameMap = {};
    for (const group of data.data.category_groups || []) {
      for (const cat of group.categories || []) { map[cat.id] = group.name; categoryNameMap[cat.id] = cat.name || ''; }
    }
    return map;
  }

  // A scheduled (not-yet-posted) transaction never shows up in a month's
  // own activity total -- that only reflects transactions YNAB has
  // actually entered. date_next is always the single upcoming occurrence
  // (past ones have already posted as real transactions and advanced past
  // it), so bucketing by date_next's month can't double-count anything
  // already counted in activityMilliunits below. A split scheduled
  // transaction carries its real categorization on subtransactions, not
  // the parent (same shape as a regular split transaction).
  // Returns EVERY categorised line (any category), flagged with whether it is in the configured group and with its
  // category's name: { date: 'YYYY-MM-DD', amount, memo, inGroup, catName }. Black Friday / Prime Day pick lines two ways
  // (see bucketTagged); the ordinary months' Spent and the order matching only ever use the in-group ones.
  async function fetchScheduledLines(budgetId, token, groupName, categoryGroupMap) {
    const data = await ynabFetch(`/budgets/${budgetId}/scheduled_transactions`, token);
    const out = [];
    for (const st of data.data.scheduled_transactions || []) {
      if (st.deleted || !st.date_next) continue;
      const lines = (st.subtransactions && st.subtransactions.length)
        ? st.subtransactions.filter((sub) => !sub.deleted)
        : [st];
      for (const line of lines) {
        if (!line.category_id || st.transfer_account_id) continue; // a transfer, or nothing categorised: not spending
        out.push({ date: st.date_next, amount: line.amount || 0, memo: [line.memo, st.memo].filter(Boolean).join(' '), inGroup: categoryGroupMap[line.category_id] === groupName, catName: categoryNameMap[line.category_id] || '' });
      }
    }
    return out;
  }

  // Posted transactions since `sinceDate`, as individual categorised lines in ANY category, flagged inGroup (a split
  // transaction contributes one line per split, carrying the parent's memo too).
  async function fetchTransactionLines(budgetId, token, groupName, categoryGroupMap, sinceDate) {
    const data = await ynabFetch(`/budgets/${budgetId}/transactions?since_date=${sinceDate}`, token);
    const out = [];
    for (const tx of data.data.transactions || []) {
      if (tx.deleted) continue;
      const lines = (tx.subtransactions && tx.subtransactions.length)
        ? tx.subtransactions.filter((sub) => !sub.deleted)
        : [tx];
      for (const line of lines) {
        if (!line.category_id || tx.transfer_account_id) continue; // a transfer, or nothing categorised: not spending
        out.push({ date: tx.date, amount: line.amount || 0, memo: [line.memo, tx.memo].filter(Boolean).join(' '), txId: tx.id, payee: tx.payee_name || '', txMemo: tx.memo || '', inGroup: categoryGroupMap[line.category_id] === groupName, catName: categoryNameMap[line.category_id] || '' });
      }
    }
    return out;
  }

  // The posted lines as whole transactions for the board's order matching: the group's total per
  // transaction id, as an outflow in dollars. Inflows (refunds) are left out.
  function transactionsForMatching(lines) {
    const byTx = new Map();
    for (const l of lines) {
      if (!l.txId || !l.inGroup) continue; // (order matching stays within the configured category group)
      const r = byTx.get(l.txId) || { id: l.txId, date: l.date, payee: l.payee, memo: l.txMemo, milli: 0 };
      r.milli += l.amount;
      byTx.set(l.txId, r);
    }
    return [...byTx.values()].filter((r) => r.milli < 0).map((r) => ({ id: r.id, date: r.date, payee: r.payee, memo: r.memo, outflow: Math.round(-r.milli) / 1000 }));
  }
  const isoDaysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // Sorts tagged lines into Black Friday / Prime Day. Returns
  //   pseudoTotals: { 'Black Friday_2026': milliunits, ... } (only for columns on the board) -- any category
  //   leaving:      { '2026-11': milliunits, ... } -- what to take back out of each ordinary month: only the part that
  //                 was counted there in the first place, i.e. the lines in the configured category group
  function bucketTagged(lines, pseudoIds) {
    const pseudoTotals = {}, leaving = {};
    for (const line of lines) {
      const y = Number(line.date.slice(0, 4)), m = Number(line.date.slice(5, 7));
      for (const pname of Object.keys(PSEUDO)) {
        const py = PSEUDO[pname].yearOf(y, m);
        if (py == null) continue;
        // Two ways in (the date window above applies to both):
        //   1. the tag in the Memo AND the line is in the configured category group, or
        //   2. the line is in the category named in Settings (a category, not a group), tag or no tag
        const wantCat = String(((window.__YNAB_CATS || {})[PSEUDO[pname].catKey]) || '').trim().toLowerCase();
        const byTag = line.inGroup && memoHasTag(line.memo, getTag(pname));
        const byCat = !!wantCat && String(line.catName || '').trim().toLowerCase() === wantCat;
        if (!byTag && !byCat) continue;
        const id = pname + '_' + py;
        if (!pseudoIds.has(id)) break; // no such column on the board: it stays in its own month
        pseudoTotals[id] = (pseudoTotals[id] || 0) + line.amount;
        if (line.inGroup) {
          const ym = line.date.slice(0, 7);
          leaving[ym] = (leaving[ym] || 0) + line.amount;
        }
        break;
      }
    }
    return { pseudoTotals, leaving };
  }

  async function sync(token) {
    setStatus('Syncing…');
    // resolve budget ID (cached to avoid an extra round-trip)
    let budgetId = getBudgetId();
    if (!budgetId) {
      const data = await ynabFetch('/budgets/last-used', token);
      budgetId = data.data.budget.id;
      try { localStorage.setItem(BUDGET_KEY, budgetId); } catch {}
    }

    const groupName = getGroupName();
    const categoryGroupMap = await fetchCategoryGroupMap(budgetId, token);
    const scheduledLines = await fetchScheduledLines(budgetId, token, groupName, categoryGroupMap);

    // collect visible months from the board DOM
    const board = document.getElementById('board');
    if (!board) { setStatus('Board not loaded', 'err'); return; }
    const monthEls = [...board.querySelectorAll('.month')];
    const spentByMonth = {};

    // Black Friday / Prime Day columns on the board -> the tagged transactions that belong to them
    const pseudoIds = new Set(monthEls.filter((m) => PSEUDO[m.querySelector('.mname')?.textContent.trim()]).map((m) => m.dataset.id));
    let tagged = { pseudoTotals: {}, leaving: {} }, taggedScheduled = { pseudoTotals: {}, leaving: {} };
    // Posted transactions: the last 10 days always (for matching orders to what was paid), reaching back
    // to the first Black Friday / Prime Day window when the board has those columns.
    let since = isoDaysAgo(10);
    pseudoIds.forEach((id) => {
      const i = id.lastIndexOf('_'), pname = id.slice(0, i), yr = id.slice(i + 1);
      const d = yr + '-' + PSEUDO[pname].firstMonth + '-01';
      if (d < since) since = d;
    });
    const posted = await fetchTransactionLines(budgetId, token, groupName, categoryGroupMap, since);
    if (pseudoIds.size) {
      tagged = bucketTagged(posted, pseudoIds);
      taggedScheduled = bucketTagged(scheduledLines, pseudoIds);
    }
    const scheduledByMonth = {};
    for (const l of scheduledLines) { if (!l.inGroup) continue; const k = l.date.slice(0, 7); scheduledByMonth[k] = (scheduledByMonth[k] || 0) + l.amount; }

    for (const monthEl of monthEls) {
      const name = monthEl.querySelector('.mname')?.textContent.trim();
      const year = parseInt(monthEl.querySelector('.msub')?.textContent.trim(), 10);
      const mm = MON3[name];
      if (!mm || !year) continue;

      const ynabMonth = `${year}-${mm}-01`;
      const ymKey = `${year}-${mm}`;
      // (tagged lines belong to Black Friday / Prime Day, so they come back out of this month)
      const scheduledMilliunits = (scheduledByMonth[ymKey] || 0) - (taggedScheduled.leaving[ymKey] || 0);
      const postedLeaving = tagged.leaving[ymKey] || 0;
      let cats = [];
      try {
        const data = await ynabFetch(`/budgets/${budgetId}/months/${ynabMonth}`, token);
        cats = data.data.month.categories || [];
      } catch (e) {
        if (e.message.includes('404')) {
          // Month not in YNAB yet -- no posted activity, but a scheduled
          // transaction can still land here (e.g. a future month YNAB
          // hasn't auto-created a budget row for) and should still count.
          spentByMonth[monthEl.dataset.id] = Math.round(Math.abs(scheduledMilliunits - postedLeaving)) / 1000;
          continue;
        }
        throw e; // re-throw real errors (401, network, etc.)
      }
      const allGroups = [...new Set(cats.map(c => c.category_group_name).filter(Boolean))];
      console.log(`YNAB ${ynabMonth}: ${cats.length} categories across groups:`, allGroups, `— filtering by "${groupName}"`);
      const activityMilliunits = cats
        .filter(c => c.category_group_name === groupName && !c.deleted)
        .reduce((s, c) => s + c.activity, 0);

      // YNAB spending = negative activity; negate to get positive "spent".
      // scheduledMilliunits is likewise negative for an outflow, so it adds
      // the same way activity already does.
      spentByMonth[monthEl.dataset.id] = Math.round(Math.abs(activityMilliunits + scheduledMilliunits - postedLeaving)) / 1000;
    }
    // Black Friday / Prime Day: just what carries their tag
    pseudoIds.forEach((id) => {
      spentByMonth[id] = Math.round(Math.abs((tagged.pseudoTotals[id] || 0) + (taggedScheduled.pseudoTotals[id] || 0))) / 1000;
    });

    if (window.SupplementBoard?.applyYnabSpent) {
      window.SupplementBoard.applyYnabSpent(spentByMonth);
    }
    // Orders the Health transactions of the last 10 days now cover move to "Entered"
    try { window.SupplementBoard?.applyYnabMatches?.(transactionsForMatching(posted)); } catch (e) { console.error('YNAB order matching failed:', e); }

    setStatus('synced', 'ok');
    try { localStorage.setItem('np_ynab_last_sync', new Date().toISOString()); } catch {}
    refreshLabels();
  }

  async function runSync(token) {
    token = token || getToken();
    if (!token) return;
    try {
      await sync(token);
    } catch (e) {
      if (e.message === 'invalid-token') {
        setStatus('Invalid token', 'err');
        try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(BUDGET_KEY); } catch {}
        refreshLabels();
      } else {
        setStatus('Sync failed: ' + e.message, 'err');
      }
    }
  }

  function promptForToken() {
    const t = window.prompt(
      'Paste your YNAB Personal Access Token.\n\n' +
      'Find it at: app.ynab.com → Account Settings → Developer Settings → New Token',
      ''
    );
    if (!t || !t.trim()) return;
    const token = t.trim();

    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(BUDGET_KEY);
    } catch {}
    refreshLabels();
    runSync(token);
  }

  function refreshLabels() { showWarning(!getToken()); }

  // ── Settings > "Configure YNAB Matching": which category group is "health
  //    spending", and the memo tags that put a transaction in Black Friday / Prime Day ──
  let cfgOv = null;
  function openConfig() {
    if (!cfgOv) {
      cfgOv = document.createElement('div');
      cfgOv.id = 'ynab-cfg-overlay'; cfgOv.className = 'scan-overlay'; cfgOv.style.display = 'none';
      cfgOv.innerHTML = `
        <div class="scan-modal shorthand-modal">
          <div class="scan-modal-head"><span>YNAB Matching</span><button class="scan-close-btn" id="ynab-cfg-close" aria-label="Close">×</button></div>
          <div class="sh-hint">Spent adds up the category group below. Black Friday and Prime Day take, from the three months around them (Nov–Jan and May–Jul), the transactions that EITHER carry their tag in the Memo AND are in the category group, OR are in the category named for them below (a category name, not a group; leave blank to skip that way). The part of those in the category group leaves the ordinary month it was dated in.</div>
          <div class="snm-fields">
            <div class="snm-field full"><label for="ynab-cfg-group">Category Group Name</label><input id="ynab-cfg-group" type="text" autocomplete="off" placeholder="Health"></div>
            <div class="snm-field"><label for="ynab-cfg-bf">Black Friday Tag</label><input id="ynab-cfg-bf" type="text" autocomplete="off" placeholder="#blackFriday"></div>
            <div class="snm-field"><label for="ynab-cfg-pd">Prime Day Tag</label><input id="ynab-cfg-pd" type="text" autocomplete="off" placeholder="#primeDay"></div>
            <div class="snm-field"><label for="ynab-cfg-bfcat">Black Friday Category</label><input id="ynab-cfg-bfcat" type="text" autocomplete="off" placeholder="Category Name"></div>
            <div class="snm-field"><label for="ynab-cfg-pdcat">Prime Day Category</label><input id="ynab-cfg-pdcat" type="text" autocomplete="off" placeholder="Category Name"></div>
          </div>
          <div class="snm-footer">
            <button type="button" class="snm-cancel" id="ynab-cfg-cancel">Cancel</button>
            <button type="button" class="snm-confirm" id="ynab-cfg-save">Save</button>
          </div>
        </div>`;
      document.body.appendChild(cfgOv);
      const close = () => { cfgOv.style.display = 'none'; };
      cfgOv.querySelector('#ynab-cfg-close').addEventListener('click', close);
      cfgOv.querySelector('#ynab-cfg-cancel').addEventListener('click', close);
      cfgOv.addEventListener('click', (ev) => { if (ev.target === cfgOv) close(); });
      document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && cfgOv.style.display !== 'none') close(); });
      const save = () => {
        const group = cfgOv.querySelector('#ynab-cfg-group').value.trim() || 'Health';
        const bf = normTag(cfgOv.querySelector('#ynab-cfg-bf').value, PSEUDO['Black Friday'].defTag);
        const pd = normTag(cfgOv.querySelector('#ynab-cfg-pd').value, PSEUDO['Prime Day'].defTag);
        try {
          localStorage.setItem(GROUP_KEY, group);
          localStorage.setItem(PSEUDO['Black Friday'].tagKey, bf);
          localStorage.setItem(PSEUDO['Prime Day'].tagKey, pd);
        } catch {}
        // the two category names are kept in the database (every device uses the same ones)
        const cats = { bf: cfgOv.querySelector('#ynab-cfg-bfcat').value.trim(), pd: cfgOv.querySelector('#ynab-cfg-pdcat').value.trim() };
        window.__YNAB_CATS = cats;
        close();
        fetch('/api/board-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ynab-categories-set', bf: cats.bf, pd: cats.pd }) })
          .catch((e) => console.error('YNAB categories save failed:', e.message))
          .finally(() => { if (getToken()) runSync(); }); // the new settings apply straight away
      };
      cfgOv.querySelector('#ynab-cfg-save').addEventListener('click', save);
      cfgOv.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.tagName === 'INPUT') { ev.preventDefault(); save(); } });
    }
    cfgOv.querySelector('#ynab-cfg-group').value = getGroupName();
    cfgOv.querySelector('#ynab-cfg-bf').value = getTag('Black Friday');
    cfgOv.querySelector('#ynab-cfg-pd').value = getTag('Prime Day');
    cfgOv.querySelector('#ynab-cfg-bfcat').value = (window.__YNAB_CATS || {}).bf || '';
    cfgOv.querySelector('#ynab-cfg-pdcat').value = (window.__YNAB_CATS || {}).pd || '';
    cfgOv.style.display = 'flex';
    cfgOv.querySelector('#ynab-cfg-group').focus();
  }
  document.getElementById('config-ynab')?.addEventListener('click', () => {
    document.getElementById('settings-panel')?.classList.remove('open');
    openConfig();
  });

  if (connectBtn) connectBtn.addEventListener('click', promptForToken);
  if (warningBtn) warningBtn.addEventListener('click', promptForToken);

  // auto-sync when the board tab is opened (if token exists and board is ready)
  document.addEventListener('boardReady', () => {
    if (getToken()) runSync();
    else showWarning(true);
  });

  refreshLabels();
})();