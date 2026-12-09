/* ───────────────────────────────────────────────────────────────────────
   verify-recurrence.mjs — headless test for recurring ("ev N mo") series:
   changing the interval, ending a series, and the series-end note prefix.

   Fully offline: serves the repo statically and mocks EVERY /api/* endpoint
   in-process (nothing reaches Turso). The mock keeps a model of the database
   (PATCH bodies applied with board-model.mjs) and serves it back on GET, so
   a reload really reloads what was saved.

   Run:  node scripts/verify-recurrence.mjs
   ─────────────────────────────────────────────────────────────────────── */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { smartWaits } from './test-idle.mjs';
import { applyPatch, clone } from './board-model.mjs';

const ROOT = normalize(join(fileURLToPath(import.meta.url), '..', '..'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png' };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const now = new Date(); now.setHours(0, 0, 0, 0);
const monthAt = (off) => { const d = new Date(now.getFullYear(), now.getMonth() + off, 1); return { month: MON[d.getMonth()], year: d.getFullYear(), start: d }; };
const M0 = monthAt(0);
const monthId = (off) => { const m = monthAt(off); return `${m.month}_${m.year}`; };

// one recurring root ("Rooty", every 1 month) in the current month
const card = (id, order_id, m, bp, ip, name, extra = {}) => ({
  order_item_id: id, order_id, month: m.month, year: m.year, block_position: bp, item_position: ip,
  supplement: name, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: true, notes: null, ...extra,
});
const FIXTURE = () => ({
  months: [monthAt(-1), M0, monthAt(1)].map((m, i) => ({ month: m.month, year: m.year, position: i + 1 })),
  orders: [{ order_id: 'o_root', month: M0.month, year: M0.year, merchant: 'Root Shop', position: 1, status: 'Staged', notes: null }],
  items: [card('oi_root', 'o_root', M0, 1, 1, 'Rooty', { recur: 1 })],
});

let serverBoard = FIXTURE();
const patches = [];
const meta = { at: '2000-01-01T00:00:00.000Z' };
const json = (res, obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p.startsWith('/api/')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
      if (p === '/api/orders') {
        if (req.method === 'PATCH') {
          patches.push(body); applyPatch(serverBoard, body);
          const prev = meta.at; meta.at = new Date().toISOString();
          return json(res, { ok: true, updated_at: meta.at, prev_updated_at: prev });
        }
        if (req.method === 'PUT') return json(res, { ok: true });
        return json(res, serverBoard);
      }
      if (p === '/api/board-settings') return json(res, req.method === 'GET' ? { pinnedMerchants: [], dismissedWarnings: [] } : { ok: true });
      if (p === '/api/inventory-items') return json(res, []);
      if (p === '/api/inventory') return json(res, []);
      if (p === '/api/meta') return json(res, { updated_at: meta.at });
      return json(res, { error: 'stub' }, 502);
    }
    let fp = decodeURIComponent(p); if (fp === '/' || fp === '') fp = '/' + (process.env.APP_FILE || 'index.html'); // (APP_FILE=archive/index.single-file.html runs the suite against the archived single-file app)
    const file = normalize(join(ROOT, fp));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (!res.headersSent) { res.writeHead(e && e.code === 'ENOENT' ? 404 : 500); res.end('not found'); }
  }
});

const checks = [];
const check = (name, cond, detail = '') => checks.push({ name, ok: !!cond, detail });

await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
smartWaits(browser); // (page.waitForTimeout(ms) = up to ms; see test-idle.mjs)
const errors = [];

async function openBoard() {
  const ctx = await browser.newContext({ viewport: { width: 1700, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => { dialogs.push(d.message()); dialogAnswer ? d.accept() : d.dismiss(); });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('#tab-board #board .month', { state: 'attached' });
  await page.waitForSelector('.card--ghost', { state: 'attached', timeout: 10000 });
  await page.waitForTimeout(400);
  return { ctx, page };
}
const dialogs = []; let dialogAnswer = true;
const settle = (page) => page.waitForTimeout(700);

// every card of the series, in month order: { id, month: offset from M0, ghost, ev (the "ev N mo" value shown), notes }
const series = (page, name = 'Rooty') => page.evaluate(({ name }) => {
  const months = [...document.querySelectorAll('#board > .month:not(.month--pseudo)')];
  const out = [];
  months.forEach((m, mi) => {
    m.querySelectorAll('.card[data-id]').forEach((c) => {
      const n = c.querySelector('.card-name');
      if (!n || n.textContent.trim() !== name) return;
      out.push({
        id: c.dataset.id, mi, mid: m.dataset.id,
        ghost: c.classList.contains('card--ghost'),
        ev: c.querySelector('.recur-ctl-n').value,
        notes: c.querySelector('.card-notes').textContent,
      });
    });
  });
  return out;
}, { name });
const gaps = (cards) => cards.slice(1).map((c, i) => c.mi - cards[i].mi);
const setEv = async (page, id, v) => { await page.fill(`.card[data-id="${id}"] .recur-ctl-n`, String(v)); await settle(page); };
const dbItems = (name = 'Rooty') => serverBoard.items.filter((i) => i.supplement === name);

try {
  // ── 2. changing the interval ────────────────────────────────────────────
  {
    const { ctx, page } = await openBoard();
    let s = await series(page);
    check('starts as a monthly series (root + a ghost every month)', s.length > 5 && gaps(s).every((g) => g === 1), JSON.stringify(gaps(s)));

    await setEv(page, 'oi_root', 2);
    s = await series(page);
    check('1 → 2: ghosts move to every other month', gaps(s).every((g) => g === 2), JSON.stringify(gaps(s)));
    check('1 → 2: EVERY ghost now reads "ev 2 mo" (not the old 1)', s.every((c) => c.ev === '2'), JSON.stringify(s.map((c) => c.ev)));
    check('1 → 2: saved ghosts carry recur 2', dbItems().every((i) => Number(i.recur) === 2), JSON.stringify(dbItems().map((i) => i.recur)));

    // Place the root's order: the first ghost (a KEPT one, from the 1 → 2 edit) takes over as the root and must keep the interval.
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_root"] [data-act="set-stage"][data-stage="ordered"]').click());
    await settle(page);
    s = await series(page);
    check('ordering the root: the series keeps its 2-month spacing', gaps(s).every((g) => g === 2) && s.length >= 3, JSON.stringify({ g: gaps(s), n: s.length }));
    check('ordering the root: the new root still says "ev 2 mo"', s.slice(1).every((c) => c.ev === '2'), JSON.stringify(s.map((c) => c.ev)));
    await ctx.close();
  }
  {
    serverBoard = FIXTURE(); patches.length = 0;
    const { ctx, page } = await openBoard();
    await setEv(page, 'oi_root', 2);
    await setEv(page, 'oi_root', 3);
    const s = await series(page);
    check('2 → 3: spacing and every ghost label follow', gaps(s).every((g) => g === 3) && s.every((c) => c.ev === '3'), JSON.stringify({ g: gaps(s), ev: s.map((c) => c.ev) }));
    await ctx.close();
  }

  // a stored series whose ghosts carry a stale interval (what the bug left behind) heals on load
  {
    serverBoard = FIXTURE();
    serverBoard.items[0].recur = 2;
    const pos = (n) => n;
    [2, 4].forEach((off, i) => {
      const m = monthAt(off); // ghosts at +2 and +4, but still labelled ev 1
      if (!serverBoard.months.find((x) => x.month === m.month && x.year === m.year)) serverBoard.months.push({ month: m.month, year: m.year, position: 10 + i });
      serverBoard.items.push(card(`g_stale${i}`, null, m, 1, 1, 'Rooty', { recur: 1, recur_source: 'oi_root' }));
    });
    patches.length = 0;
    const { ctx, page } = await openBoard();
    const s = await series(page);
    check('stale ghosts from an older edit heal on load (all read "ev 2 mo")', s.every((c) => c.ev === '2'), JSON.stringify(s.map((c) => c.ev)));
    await settle(page);
    check('…and the healed value is saved', dbItems().every((i) => Number(i.recur) === 2), JSON.stringify(dbItems().map((i) => i.recur)));
    await ctx.close();
  }
  // ── 1. ending a series by deleting a projection ─────────────────────────
  const lab = (off) => monthAt(off).month;
  const clickMenu = async (page, gripSel, label) => {
    await page.evaluate((sel) => document.querySelector(sel).click(), gripSel);
    await page.waitForSelector('.ship-ctx-menu');
    await page.evaluate((label) => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].find((e) => e.textContent.trim() === label).click(), label);
    await settle(page);
  };
  const deleteGhostCard = (page, id) => clickMenu(page, `.card[data-id="${id}"] [data-act="open-card-menu"]`, 'Delete');
  const rootNotes = (page, id = 'oi_root') => page.evaluate((id) => document.querySelector(`.card[data-id="${id}"] .card-notes`).textContent, id);
  const blur = (page) => page.evaluate(() => document.activeElement && document.activeElement.blur());
  const fresh = async (mutate) => { serverBoard = FIXTURE(); if (mutate) mutate(serverBoard); patches.length = 0; dialogs.length = 0; dialogAnswer = true; return openBoard(); };

  {
    const { ctx, page } = await fresh();
    let s = await series(page);
    const total = s.length;
    const target = s[3];
    check('ghost menu offers Delete', await page.evaluate((id) => { document.querySelector(`.card[data-id="${id}"] [data-act="open-card-menu"]`).click(); const r = [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].some((e) => e.textContent.trim() === 'Delete'); return r; }, target.id));
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);

    dialogAnswer = false;
    await deleteGhostCard(page, target.id);
    s = await series(page);
    check('cancelling the confirmation changes nothing', s.length === total && (await rootNotes(page)) === '' && dialogs.length === 1, JSON.stringify({ n: s.length, total, d: dialogs }));
    check('the confirmation says what will happen', /Delete "Rooty"/.test(dialogs[0]) && /recurring order/.test(dialogs[0]) && new RegExp(`end after ${lab(2)}`).test(dialogs[0]), dialogs[0]);

    dialogAnswer = true;
    await deleteGhostCard(page, target.id);
    s = await series(page);
    check('deleting a projection ends the series: root + the 2 months before it remain', s.length === 3 && gaps(s).every((g) => g === 1) && s[0].id === 'oi_root', JSON.stringify(s.map((c) => c.mi)));
    check('the root note says where it ends', (await rootNotes(page)) === `Ends after ${lab(2)}`, await rootNotes(page));
    check('the surviving projections carry the same note', s.slice(1).every((c) => c.notes === `Ends after ${lab(2)}`), JSON.stringify(s.map((c) => c.notes)));
    await settle(page);
    check('saved: nothing past the end, root note saved', dbItems().length === 3 && serverBoard.items.find((i) => i.order_item_id === 'oi_root').notes === `Ends after ${lab(2)}`, JSON.stringify({ n: dbItems().length }));
    await ctx.close();

    // a reload must not refill the gap / extend the series
    const again = await openBoard();
    const s2 = await series(again.page);
    check('after a reload the series is still cut short (no refill)', s2.length === 3, JSON.stringify(s2.map((c) => c.mi)));
    await again.ctx.close();
  }

  {
    // with a note already there: ".  " delimiter, original text kept
    const { ctx, page } = await fresh((b) => { b.items[0].notes = 'Buy in bulk'; });
    const s = await series(page);
    await deleteGhostCard(page, s[2].id);
    check('existing note: prefix + period + 2 spaces, text kept', (await rootNotes(page)) === `Ends after ${lab(1)}.  Buy in bulk`, JSON.stringify(await rootNotes(page)));

    // typing after the prefix is fine -- the series stays ended
    await page.click('.card[data-id="oi_root"] .card-notes');
    await page.keyboard.press('End');
    await page.keyboard.type(' Need to figure this one out');
    await blur(page); await settle(page);
    const s2 = await series(page);
    check('adding text after the prefix keeps the series ended', s2.length === 2 && (await rootNotes(page)).startsWith(`Ends after ${lab(1)}.  Buy in bulk`) && (await rootNotes(page)).endsWith('figure this one out'), JSON.stringify({ n: s2.length, notes: await rootNotes(page) }));

    // a second cut shortens it (replaces the prefix, doesn't stack)
    await deleteGhostCard(page, s2[1].id);
    check('cutting again replaces the prefix instead of stacking', (await rootNotes(page)).startsWith(`Ends after ${lab(0)}.  Buy in bulk`) && !/Ends after.*Ends after/.test(await rootNotes(page)), JSON.stringify(await rootNotes(page)));
    check('…and leaves only the root', (await series(page)).length === 1);
    await ctx.close();
  }

  {
    // removing the prefix puts the series back to indefinite
    const { ctx, page } = await fresh();
    let s = await series(page);
    const total = s.length;
    await deleteGhostCard(page, s[3].id);
    await page.click('.card[data-id="oi_root"] .card-notes');
    await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
    await blur(page); await settle(page);
    s = await series(page);
    check('deleting the "Ends after" prefix restores the indefinite series', s.length === total && gaps(s).every((g) => g === 1), JSON.stringify({ n: s.length, total }));
    check('…and the note is empty again on every card', s.every((c) => c.notes === ''), JSON.stringify(s.map((c) => c.notes)));
    await ctx.close();
  }

  {
    // retyping the prefix with a different month moves the end
    const { ctx, page } = await fresh();
    let s = await series(page);
    await deleteGhostCard(page, s[3].id); // ends after +2
    await page.click('.card[data-id="oi_root"] .card-notes');
    await page.keyboard.press('Control+A'); await page.keyboard.type(`Ends after ${lab(4)}`);
    await blur(page); await settle(page);
    s = await series(page);
    check('editing the prefix to a later month extends the series to it', s.length === 5 && s[4].mi - s[0].mi === 4, JSON.stringify(s.map((c) => c.mi)));
    await page.click('.card[data-id="oi_root"] .card-notes');
    await page.keyboard.press('Control+A'); await page.keyboard.type(`Ends after ${lab(1)}`);
    await blur(page); await settle(page);
    s = await series(page);
    check('…and to an earlier month shortens it', s.length === 2, JSON.stringify(s.map((c) => c.mi)));
    await ctx.close();
  }

  {
    // clearing "ev N mo" and re-entering it is the other way back to indefinite
    const { ctx, page } = await fresh();
    let s = await series(page);
    const total = s.length;
    await deleteGhostCard(page, s[3].id);
    await page.fill('.card[data-id="oi_root"] .recur-ctl-n', '');
    await settle(page);
    check('clearing ev: the prefix goes with it', (await rootNotes(page)) === '' && (await series(page)).length === 1, JSON.stringify(await rootNotes(page)));
    await setEv(page, 'oi_root', 1);
    s = await series(page);
    check('re-entering ev: the series is indefinite again', s.length === total, JSON.stringify({ n: s.length, total }));
    await ctx.close();
  }

  {
    // changing the interval keeps the end
    const { ctx, page } = await fresh();
    let s = await series(page);
    await deleteGhostCard(page, s[3].id); // root + 2 ghosts, ends after +2
    await setEv(page, 'oi_root', 2);
    s = await series(page);
    check('changing ev on an ended series keeps the end (root + the +2 month)', s.length === 2 && s[1].mi - s[0].mi === 2, JSON.stringify(s.map((c) => c.mi)));
    await ctx.close();
  }

  const pickEnd = async (page, k) => { await page.click('#series-end-month'); await page.locator('#series-end-dd .snm-dd-opt:not(.is-pseudo)').nth(k).click(); };
  {
    // "Add End Date" from the item menu: a month dropdown ("Continue Through"), saved with the item; a * after "ev N mo" marks it
    const { ctx, page } = await fresh();
    let s = await series(page);
    const total = s.length;
    const menuItems = async () => {
      await page.evaluate(() => document.querySelector('.card[data-id="oi_root"] [data-act="open-card-menu"]').click());
      await page.waitForSelector('.ship-ctx-menu');
      return page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim()));
    };
    let items = await menuItems();
    const ai = items.indexOf('Add Autoship');
    check('End Date: a recurring item\'s menu has "Add End Date" right above "Add Autoship"', ai > 0 && items[ai - 1] === 'Add End Date', JSON.stringify(items));
    {
      // adding an Autoship to an item that recurs on the board starts Repeats Every at the item's own "ev N mo"
      const evN = await page.evaluate(() => document.querySelector('.card[data-id="oi_root"]').dataset.recur);
      await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Add Autoship' }).click();
      await page.waitForSelector('#autoship-overlay', { state: 'visible' });
      const evDef = await page.inputValue('#autoship-every');
      check('Autoship: Repeats Every starts at ev N mo of the item (and can be changed)', evN && evDef === evN, evN + ' vs ' + evDef);
      await page.click('#autoship-cancel-btn'); await page.waitForTimeout(200);
      await page.evaluate(() => { document.querySelectorAll('.ship-ctx-menu').forEach((m) => m.remove()); });
    }
    check('End Date: ...and a ghost (projection) has no such entry', await (async () => { await page.keyboard.press('Escape'); await page.mouse.click(5, 5); await page.waitForTimeout(200); await page.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), s[1].id); await page.waitForSelector('.ship-ctx-menu'); const it = await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim())); await page.keyboard.press('Escape'); await page.mouse.click(5, 5); await page.waitForTimeout(200); return !it.includes('Add End Date') && !it.includes('Edit End Date'); })());
    await menuItems();
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Add End Date' }).click();
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    await page.click('#series-end-month');
    const dlg = await page.evaluate(() => ({ label: document.querySelector('#series-end-overlay label').textContent, first: document.querySelector('#series-end-dd .snm-dd-opt').textContent, cleared: document.getElementById('series-end-clear').style.display === 'none' }));
    const down = await page.evaluate(() => { const b = document.getElementById('series-end-month').getBoundingClientRect(), l = document.querySelector('#series-end-dd .snm-dd-list').getBoundingClientRect(); return { opensBelow: l.top >= b.bottom - 1, inView: l.bottom <= innerHeight + 1, flipped: document.getElementById('series-end-dd').classList.contains('flip') }; });
    check('End Date: the month list opens DOWN from the field when there is room (not the browser\'s own up-or-down guess)', down.opensBelow && down.inView && !down.flipped, JSON.stringify(down));
    const pseudoOpts = await page.evaluate(() => [...document.querySelectorAll('#series-end-dd .snm-dd-opt')].map((o) => o.textContent));
    const iNov = pseudoOpts.findIndex((t) => /^Nov /.test(t));
    check('End Date: Black Friday and Prime Day are in the list, right after the month they follow', iNov >= 0 && /^Black Friday /.test(pseudoOpts[iNov + 1]) && /^Dec /.test(pseudoOpts[iNov + 2]) && pseudoOpts.some((t) => /^Prime Day /.test(t)) && /^Prime Day /.test(pseudoOpts[pseudoOpts.findIndex((t) => /^Jun /.test(t)) + 1]), JSON.stringify(pseudoOpts.slice(0, 16)));
    await page.click('#series-end-month');
    check('End Date: the dialog offers "Continue Through" with a month dropdown (starting at the item\'s own month), no Clear yet', dlg.label === 'Continue Through' && dlg.first.startsWith(lab(0)) && dlg.cleared, JSON.stringify(dlg));
    await pickEnd(page, 3); // +3 months
    await page.click('#series-end-save');
    await settle(page);
    s = await series(page);
    check('End Date: choosing a month lets the series recur in it but not after (root + 3 more)', s.length === 4 && s[3].mi - s[0].mi === 3, JSON.stringify(s.map((c) => c.mi)));
    check('...it is written to the item\'s note (Ends after <month>) and saved to the database', (await rootNotes(page)) === 'Ends after ' + lab(3) && dbItems().some((i) => String(i.notes || '').startsWith('Ends after ' + lab(3))), JSON.stringify({ n: await rootNotes(page), db: dbItems().map((i) => i.notes) }));
    const star = await page.evaluate(() => { const b = document.querySelector('.card[data-id="oi_root"] .recur-end'); return { shown: getComputedStyle(b).display !== 'none', title: b.title, text: b.textContent }; });
    check('End Date: a * appears after "ev N mo", and hovering it names the month', star.shown && star.text === '*' && star.title.includes(lab(3)), JSON.stringify(star));
    check('...and the projections carry it too', (await series(page)).every((c) => c.notes === 'Ends after ' + lab(3)));
    await page.click('.card[data-id="oi_root"] .recur-end');
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    const re = await page.evaluate(() => ({ sel: document.querySelector('#series-end-month .snm-dd-val').textContent, clear: document.getElementById('series-end-clear').style.display !== 'none' }));
    check('End Date: clicking the * opens the dialog on the current end, with Clear End Date', re.sel.startsWith(lab(3)) && re.clear, JSON.stringify(re));
    await page.click('#series-end-clear');
    await settle(page);
    s = await series(page);
    check('End Date: Clear End Date puts the series back to indefinite, note and * gone', s.length === total && (await rootNotes(page)) === '' && !(await page.evaluate(() => getComputedStyle(document.querySelector('.card[data-id="oi_root"] .recur-end')).display !== 'none')), JSON.stringify({ n: s.length, total }));
    items = await menuItems();
    check('End Date: the menu says "Add End Date" again after clearing', items.includes('Add End Date') && !items.includes('Edit End Date'), JSON.stringify(items.slice(0, 5)));
    await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
    // an end already in place reads "Edit End Date"; text typed in the note keeps its place
    await page.click('.card[data-id="oi_root"] .card-notes');
    await page.keyboard.type('Buy in bulk'); await blur(page); await settle(page);
    await menuItems();
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Add End Date' }).click();
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    await pickEnd(page, 1);
    await page.keyboard.press('Enter'); await settle(page);
    check('End Date: Enter saves; existing note text stays after the prefix', (await rootNotes(page)) === 'Ends after ' + lab(1) + '.  Buy in bulk' && (await series(page)).length === 2, JSON.stringify(await rootNotes(page)));
    await menuItems();
    check('End Date: with one set the item menu reads "Edit End Date"', (await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim()))).includes('Edit End Date'));
    await ctx.close();
  }
  {
    // "End After": a number of times in all (the item itself is the first), either / or with "Continue Through"
    const { ctx, page } = await fresh();
    let s = await series(page);
    const total = s.length;
    const openEnd = async () => {
      await page.evaluate(() => document.querySelector('.card[data-id="oi_root"] [data-act="open-card-menu"]').click());
      await page.waitForSelector('.ship-ctx-menu');
      await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /End Date/ }).click();
      await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    };
    const dlg = () => page.evaluate(() => ({ count: document.getElementById('series-end-count').value, month: document.querySelector('#series-end-month .snm-dd-val').textContent, clear: document.getElementById('series-end-clear').style.display !== 'none', msg: document.getElementById('series-end-msg').textContent, open: getComputedStyle(document.getElementById('series-end-overlay')).display !== 'none' }));
    const saveCount = async (v) => { await page.fill('#series-end-count', String(v)); await page.click('#series-end-save'); await settle(page); };
    await openEnd();
    const labels = await page.evaluate(() => [...document.querySelectorAll('#series-end-overlay label')].map((l) => l.textContent));
    let d = await dlg();
    check('End After: the End Date dialog has "Continue Through" and "End After", both empty to begin with (no Clear yet)', labels.join('|') === 'Continue Through|End After' && d.count === '' && d.month === 'Month' && !d.clear, JSON.stringify({ labels, d }));
    await saveCount(3);
    s = await series(page);
    check('End After 3: the item itself and 2 more at the interval, then no more', s.length === 3 && gaps(s).every((g) => g === 1) && !s[0].ghost && s[1].ghost && s[2].ghost, JSON.stringify(s.map((c) => c.mi)));
    check('...written to the note ("Ends after 3 times"), carried by the projections and saved', (await rootNotes(page)) === 'Ends after 3 times' && s.every((c) => c.notes === 'Ends after 3 times') && dbItems().some((i) => i.notes === 'Ends after 3 times'), JSON.stringify({ n: await rootNotes(page), db: dbItems().map((i) => i.notes) }));
    const star = await page.evaluate(() => { const b = document.querySelector('.card[data-id="oi_root"] .recur-end'); return { shown: getComputedStyle(b).display !== 'none', title: b.title }; });
    check('...a * appears after "ev N mo", and hovering it says how many times', star.shown && /3 times/.test(star.title), JSON.stringify(star));
    await page.click('.card[data-id="oi_root"] .recur-end');
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    d = await dlg();
    check('End After: reopening shows the count (3) in its field, no month chosen, and Clear End Date', d.count === '3' && d.month === 'Month' && d.clear, JSON.stringify(d));
    // either / or
    await pickEnd(page, 2);
    d = await dlg();
    check('Either/or: choosing a month empties the count', d.count === '' && d.month !== 'Month', JSON.stringify(d));
    await page.fill('#series-end-count', '4');
    d = await dlg();
    check('...and typing a count empties the month', d.count === '4' && d.month === 'Month', JSON.stringify(d));
    await page.fill('#series-end-count', '4x5');
    check('...the count takes digits only', (await dlg()).count === '45');
    await page.fill('#series-end-count', '0'); await page.click('#series-end-save');
    d = await dlg();
    check('Validation: 0 is refused with a message, and nothing changes (dialog stays open, note as it was)', d.open && /whole number/.test(d.msg) && (await rootNotes(page)) === 'Ends after 3 times', JSON.stringify(d));
    await page.fill('#series-end-count', '99'); await page.click('#series-end-save');
    d = await dlg();
    check('...and so is a number over 60', d.open && /1 to 60/.test(d.msg) && (await rootNotes(page)) === 'Ends after 3 times', JSON.stringify(d));
    await page.fill('#series-end-count', '4'); await page.click('#series-end-save'); await settle(page);
    s = await series(page);
    check('Changing 3 to 4 replaces the prefix (no stacking) and adds one more occurrence', (await rootNotes(page)) === 'Ends after 4 times' && s.length === 4, JSON.stringify({ n: await rootNotes(page), len: s.length }));
    // switching to a date replaces the count form
    await openEnd();
    await pickEnd(page, 1);
    check('Either/or: the count field is empty once a month is chosen, so Save writes the month', (await dlg()).count === '');
    await page.click('#series-end-save'); await settle(page);
    s = await series(page);
    check('Switching to "Continue Through" replaces "Ends after 4 times" with the month (root + 1 more)', (await rootNotes(page)) === 'Ends after ' + lab(1) && !/times/.test(await rootNotes(page)) && s.length === 2, JSON.stringify({ n: await rootNotes(page), len: s.length }));
    await openEnd();
    check('...and the dialog then shows that month with the count field empty', await (async () => { const x = await dlg(); return x.count === '' && x.month.startsWith(lab(1)); })());
    await saveCount(1);
    s = await series(page);
    check('End After 1: just the item itself, no projections', s.length === 1 && (await rootNotes(page)) === 'Ends after 1 time', JSON.stringify({ n: await rootNotes(page), len: s.length }));
    await openEnd(); await page.click('#series-end-clear'); await settle(page);
    s = await series(page);
    check('Clear End Date from a count end: back to indefinite, note and * gone', s.length === total && (await rootNotes(page)) === '', JSON.stringify({ n: await rootNotes(page), len: s.length, total }));
    await ctx.close();
  }
  {
    // the count is of OCCURRENCES at the interval: 2 with ev 3 = the item and one more 3 months on; changing the interval keeps the count
    const { ctx, page } = await fresh();
    await setEv(page, 'oi_root', 3);
    await page.evaluate(() => document.querySelector('.card[data-id="oi_root"] [data-act="open-card-menu"]').click());
    await page.waitForSelector('.ship-ctx-menu');
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /End Date/ }).click();
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    await page.fill('#series-end-count', '2'); await page.click('#series-end-save'); await settle(page);
    let s = await series(page);
    check('End After 2 every 3 months: placed once at the root and once 3 months later, then no more', s.length === 2 && s[1].mi - s[0].mi === 3 && s[1].ghost, JSON.stringify(s.map((c) => c.mi)));
    await setEv(page, 'oi_root', 2);
    s = await series(page);
    check('...changing the interval to 2 keeps "2 times": the item and one more, now 2 months on', s.length === 2 && s[1].mi - s[0].mi === 2 && (await rootNotes(page)) === 'Ends after 2 times', JSON.stringify({ g: s.map((c) => c.mi), n: await rootNotes(page) }));
    await setEv(page, 'oi_root', '');
    check('...clearing "ev N mo" ends the recurrence altogether and takes the end with it', (await series(page)).length === 1 && (await rootNotes(page)) === '', JSON.stringify({ n: await rootNotes(page), len: (await series(page)).length }));
    await ctx.close();
  }
  {
    // ordering the item uses up one: the next copy becomes the root with one fewer left
    const { ctx, page } = await fresh();
    await page.evaluate(() => document.querySelector('.card[data-id="oi_root"] [data-act="open-card-menu"]').click());
    await page.waitForSelector('.ship-ctx-menu');
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /End Date/ }).click();
    await page.waitForSelector('#series-end-overlay', { state: 'visible' });
    await page.fill('#series-end-count', '3'); await page.click('#series-end-save'); await settle(page);
    let s = await series(page);
    check('End After 3 (ordering): to begin with the root and 2 projections', s.length === 3 && s.every((c) => c.notes === 'Ends after 3 times'), JSON.stringify(s.map((c) => c.notes)));
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_root"] [data-act="set-stage"][data-stage="ordered"]').click());
    await settle(page);
    s = await series(page);
    check('Ordering the root: the next copy takes over with ONE FEWER left ("Ends after 2 times") and the series is that copy plus one more', s.length === 3 && !s[1].ghost && s[1].notes === 'Ends after 2 times' && s[2].ghost && s[2].notes === 'Ends after 2 times', JSON.stringify(s.map((c) => [c.ghost, c.notes])));
    check('...the order just placed keeps its own count (3), so un-ordering it hands the role back unchanged', s[0].notes === 'Ends after 3 times', JSON.stringify(s.map((c) => c.notes)));
    // un-order it: the role goes back to the first card, with its count, and every copy carries it again
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_root"] [data-act="set-stage"][data-stage="ordered"]').click());
    await settle(page);
    s = await series(page);
    check('Un-ordering hands the root role back with the full count: all copies read "Ends after 3 times" again', s.length === 3 && !s[0].ghost && s.every((c) => c.notes === 'Ends after 3 times'), JSON.stringify(s.map((c) => [c.ghost, c.notes])));
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_root"] [data-act="set-stage"][data-stage="ordered"]').click());
    await settle(page);
    check('...and ordering it again counts down the same way (2 left on the next copy)', (await series(page))[1].notes === 'Ends after 2 times');
    check('...and it is saved (no 4th occurrence appears: the series still ends after the same last month)', dbItems().filter((i) => !String(i.order_item_id).startsWith('oi_root')).length === 2, JSON.stringify(dbItems().map((i) => [i.order_item_id, i.notes])));
    await ctx.close();
  }

  {
    // an every-2-months series: the label is the last occurrence, not the deleted month
    const { ctx, page } = await fresh((b) => { b.items[0].recur = 2; });
    let s = await series(page);
    await deleteGhostCard(page, s[2].id); // ghosts at +2, +4, ...; delete the +4 one
    s = await series(page);
    check('ev 2: ends after the last month that still has one', s.length === 2 && (await rootNotes(page)) === `Ends after ${lab(2)}`, JSON.stringify({ mi: s.map((c) => c.mi), notes: await rootNotes(page) }));
    await ctx.close();
  }

  {
    // deleting the ORDER holding a projection does the same thing (this is how the gap used to happen)
    const { ctx, page } = await fresh();
    let s = await series(page);
    const shipId = await page.evaluate((id) => document.querySelector(`.card[data-id="${id}"]`).closest('.shipment').dataset.id, s[2].id);
    dialogAnswer = false;
    await clickMenu(page, `.shipment[data-id="${shipId}"] [data-act="open-ship-menu"]`, 'Delete');
    check('cancelling the order delete keeps the whole series', (await series(page)).length === s.length);
    dialogAnswer = true;
    await clickMenu(page, `.shipment[data-id="${shipId}"] [data-act="open-ship-menu"]`, 'Delete');
    s = await series(page);
    check('deleting the order ends the series there too (no gap)', s.length === 2 && gaps(s).every((g) => g === 1) && (await rootNotes(page)) === `Ends after ${lab(1)}`, JSON.stringify({ mi: s.map((c) => c.mi), notes: await rootNotes(page) }));
    check('the future months of that order are gone too (no empty shells)', await page.evaluate(() => [...document.querySelectorAll('.shipment[data-id^="gs_"]')].length) === 1);
    await ctx.close();
  }

  {
    // placing the root's order afterwards: the new root carries the end, earlier items untouched
    const { ctx, page } = await fresh();
    let s = await series(page);
    await deleteGhostCard(page, s[4].id); // root + 3 ghosts, ends after +3
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_root"] [data-act="set-stage"][data-stage="ordered"]').click());
    await settle(page);
    s = await series(page);
    check('after ordering the root the series is still cut short', s.length === 4 && s[3].mi - s[0].mi === 3, JSON.stringify(s.map((c) => c.mi)));
    check('the new root still says where it ends', s[1].notes.startsWith(`Ends after ${lab(3)}`), JSON.stringify(s.map((c) => c.notes)));
    // now delete again from the new root's series: the placed (locked) first order must stay
    await deleteGhostCard(page, s[3].id);
    s = await series(page);
    check('past (placed) items are never deleted', s.length === 3 && s[0].id === 'oi_root' && s[0].ghost === false, JSON.stringify(s.map((c) => c.mi)));
    check('the end moves to the new last month', s[1].notes.startsWith(`Ends after ${lab(2)}`), JSON.stringify(s.map((c) => c.notes)));
    await ctx.close();
  }
  // ── duplicating a recurring item / its order: the copy gets its OWN future ghosts ──
  const perMonth = (page, name = 'Rooty') => page.evaluate((name) => [...document.querySelectorAll('#board > .month:not(.month--pseudo)')].map((m) => [...m.querySelectorAll('.card[data-id] .card-name')].filter((n) => n.textContent.trim() === name).length), name);
  const dupMenu = async (page, sel) => clickMenu(page, sel, 'Duplicate');
  {
    const { ctx, page } = await fresh();
    const before = await perMonth(page);
    check('(setup) one Rooty per month from the current one on', before.filter(Boolean).length > 5 && before.every((n) => n <= 1), JSON.stringify(before));
    await dupMenu(page, '.shipment[data-id="o_root"] [data-act="open-ship-menu"]');
    const after = await perMonth(page);
    check('duplicating the ORDER: every month now holds a second one (the copy\'s own ghosts)', after.every((n, i) => n === before[i] * 2), JSON.stringify({ before, after }));
    const twoRoots = await page.evaluate(() => [...document.querySelectorAll('.card[data-id]')].filter((c) => c.querySelector('.card-name')?.textContent.trim() === 'Rooty' && !c.classList.contains('card--ghost')).length);
    check('…with exactly 2 real (non-ghost) ones, both still recurring', twoRoots === 2);
    await settle(page);
    check('saved: both series persisted (2 per month)', dbItems().length === before.reduce((a, b) => a + b, 0) * 2, JSON.stringify({ n: dbItems().length }));
    await ctx.close();
    const again = await openBoard();
    check('after a reload nothing changes (no extra ghosts, none missing)', JSON.stringify(await perMonth(again.page)) === JSON.stringify(after), JSON.stringify(await perMonth(again.page)));
    await again.ctx.close();
  }
  {
    const { ctx, page } = await fresh();
    const before = await perMonth(page);
    await dupMenu(page, '.card[data-id="oi_root"] [data-act="open-card-menu"]');
    const after = await perMonth(page);
    check('duplicating the ITEM: its copy gets its own ghosts too', after.every((n, i) => n === before[i] * 2), JSON.stringify({ before, after }));
    await ctx.close();
  }
  {
    // duplicating an order that only holds projections doesn't copy the projections (nothing to put in the copy)
    const { ctx, page } = await fresh();
    const s = await series(page);
    const shipId = await page.evaluate((id) => document.querySelector(`.card[data-id="${id}"]`).closest('.shipment').dataset.id, s[2].id);
    const before = await perMonth(page);
    await dupMenu(page, `.shipment[data-id="${shipId}"] [data-act="open-ship-menu"]`);
    check('duplicating an order of projections adds no stray duplicate ghosts', JSON.stringify(await perMonth(page)) === JSON.stringify(before), JSON.stringify(await perMonth(page)));
    await ctx.close();
  }
  {
    // a recurring series never adds its projection to an order that is already placed (it gets its own order)
    serverBoard = FIXTURE();
    const next = monthAt(1);
    serverBoard.orders.push({ order_id: 'o_done', month: next.month, year: next.year, merchant: 'Root Shop', position: 1, status: 'Entered', notes: null });
    serverBoard.items.push(card('oi_done', 'o_done', next, 1, 1, 'Something Else'));
    patches.length = 0;
    const { ctx, page } = await openBoard();
    await settle(page);
    const where = await page.evaluate(({ mid }) => {
      const m = document.querySelector('.month[data-id="' + mid + '"]');
      const g = [...m.querySelectorAll('.card[data-id]')].find((c) => c.querySelector('.card-name').textContent.trim() === 'Rooty');
      const done = m.querySelector('.shipment[data-id="o_done"]');
      return { ghostShip: g ? (g.closest('.shipment')?.dataset.id || '(loose)') : null, doneCards: [...done.querySelectorAll('.card .card-name')].map((n) => n.textContent.trim()) };
    }, { mid: monthId(1) });
    check('a recurring projection does not go into a completed (Entered) order of the same name -- it gets an order of its own', where.ghostShip && where.ghostShip !== 'o_done' && JSON.stringify(where.doneCards) === JSON.stringify(['Something Else']), JSON.stringify(where));
    await ctx.close();
  }
  // ── pseudo-months: Black Friday (counts as Dec) and Prime Day (counts as Jun) ──
  {
    const Y = now.getMonth() <= 10 ? now.getFullYear() : now.getFullYear() + 1; // year of the next Nov
    const months = [];
    for (let k = 0; k < 28; k++) { // Oct Y .. Jan Y+3, a Black Friday after every Nov and a Prime Day after every Jun
      const d = new Date(Y, 9 + k, 1);
      months.push({ month: MON[d.getMonth()], year: d.getFullYear() });
      if (d.getMonth() === 10) months.push({ month: 'Black Friday', year: d.getFullYear() });
      if (d.getMonth() === 5) months.push({ month: 'Prime Day', year: d.getFullYear() });
    }
    serverBoard = {
      months: months.map((m, p) => ({ ...m, position: p + 1, notes: '' })),
      orders: [],
      items: [
        card('oi_bf', null, { month: 'Black Friday', year: Y }, 1, 1, 'BFRoot', { recur: 6 }),
        card('oi_nov', null, { month: 'Nov', year: Y }, 1, 1, 'NovRoot', { recur: 1 }),
        card('oi_may', null, { month: 'May', year: Y + 1 }, 1, 1, 'MayRoot', { recur: 1 }),
        card('oi_pd', null, { month: 'Prime Day', year: Y + 1 }, 1, 1, 'PDRoot', { recur: 1 }),
      ],
    };
    patches.length = 0;
    const { ctx, page } = await openBoard();
    await settle(page);
    const idsOf = (name) => page.evaluate((name) => [...document.querySelectorAll('#board > .month')]
      .filter((m) => [...m.querySelectorAll('.card[data-id] .card-name')].some((n) => n.textContent.trim() === name)).map((m) => m.dataset.id), name);
    const order = await page.evaluate(() => [...document.querySelectorAll('#board > .month')].map((m) => m.dataset.id));
    const ix = (id) => order.indexOf(id);
    check('Black Friday sits between Nov and Dec, Prime Day between Jun and Jul', ix('Black Friday_' + Y) === ix('Nov_' + Y) + 1 && ix('Dec_' + Y) === ix('Black Friday_' + Y) + 1 && ix('Prime Day_' + (Y + 1)) === ix('Jun_' + (Y + 1)) + 1 && ix('Jul_' + (Y + 1)) === ix('Prime Day_' + (Y + 1)) + 1, order.join(' '));
    check('they are marked as pseudo-months', (await page.locator('.month--pseudo').count()) >= 2 && (await page.locator('.month[data-id="Black Friday_' + Y + '"]').evaluate((m) => m.classList.contains('month--pseudo'))));
    const bf = await idsOf('BFRoot');
    check('every 6 months from Black Friday (Dec): Prime Day, Black Friday, Prime Day, Black Friday -- never the plain Jun / Dec',
      JSON.stringify(bf) === JSON.stringify(['Black Friday_' + Y, 'Prime Day_' + (Y + 1), 'Black Friday_' + (Y + 1), 'Prime Day_' + (Y + 2), 'Black Friday_' + (Y + 2)]), JSON.stringify(bf));
    const nov = await idsOf('NovRoot');
    check('every month from a normal Nov: Dec next (not Black Friday), then Jan ... -- the pseudo-months are skipped',
      nov[0] === 'Nov_' + Y && nov[1] === 'Dec_' + Y && nov[2] === 'Jan_' + (Y + 1) && !nov.some((id) => id.startsWith('Black Friday') || id.startsWith('Prime Day')), JSON.stringify(nov));
    const may = await idsOf('MayRoot');
    check('every month from May: Jun next, never Prime Day', may[0] === 'May_' + (Y + 1) && may[1] === 'Jun_' + (Y + 1) && !may.some((id) => id.startsWith('Prime Day')), JSON.stringify(may.slice(0, 4)));
    const pd = await idsOf('PDRoot');
    check('every month from Prime Day (Jun): Jul next, then Aug (a pseudo-month is only chosen when its timing matches)', pd[0] === 'Prime Day_' + (Y + 1) && pd[1] === 'Jul_' + (Y + 1) && pd[2] === 'Aug_' + (Y + 1), JSON.stringify(pd.slice(0, 4)));
    const saved = serverBoard.items.filter((it) => it.supplement === 'BFRoot').map((it) => it.month + '_' + it.year);
    check('the ghosts are saved against the pseudo-month names', saved.includes('Prime Day_' + (Y + 1)) && saved.includes('Black Friday_' + (Y + 1)), JSON.stringify(saved));
    check('the pseudo-months are saved as months of their own', patches.some((p) => ((p.months || {}).add || []).some((m) => m.month === 'Black Friday')) || serverBoard.months.some((m) => m.month === 'Black Friday'));
    await ctx.close();
  }
  {
    // Black Friday N every 6 months: Prime Day N+1, then Black Friday N+1 -- even though the board
    // only holds a plain Dec N+1 (no Black Friday column that far ahead yet)
    const Y = now.getMonth() <= 10 ? now.getFullYear() : now.getFullYear() + 1;
    const months = [];
    for (let k = 0; k < 15; k++) { // Oct Y .. Dec Y+1; Black Friday Y and Prime Day Y+1 exist, Black Friday Y+1 does not
      const d = new Date(Y, 9 + k, 1);
      months.push({ month: MON[d.getMonth()], year: d.getFullYear() });
      if (d.getMonth() === 10 && d.getFullYear() === Y) months.push({ month: 'Black Friday', year: Y });
      if (d.getMonth() === 5) months.push({ month: 'Prime Day', year: d.getFullYear() });
    }
    serverBoard = { months: months.map((m, p) => ({ ...m, position: p + 1, notes: '' })), orders: [], items: [card('oi_bf', null, { month: 'Black Friday', year: Y }, 1, 1, 'BFRoot', { recur: 6 })] };
    patches.length = 0;
    const { ctx, page } = await openBoard();
    await settle(page);
    const ids = await page.evaluate(() => [...document.querySelectorAll('#board > .month')].filter((m) => [...m.querySelectorAll('.card[data-id] .card-name')].some((n) => n.textContent.trim() === 'BFRoot')).map((m) => m.dataset.id));
    check('Black Friday every 6 months reaches "Black Friday N+1" (its column is created), not the plain Dec N+1', JSON.stringify(ids) === JSON.stringify(['Black Friday_' + Y, 'Prime Day_' + (Y + 1), 'Black Friday_' + (Y + 1)]), JSON.stringify(ids));
    const order = await page.evaluate(() => [...document.querySelectorAll('#board > .month')].map((m) => m.dataset.id));
    check('…and that new column sits between Nov and Dec', order.indexOf('Black Friday_' + (Y + 1)) === order.indexOf('Nov_' + (Y + 1)) + 1 && order.indexOf('Dec_' + (Y + 1)) === order.indexOf('Black Friday_' + (Y + 1)) + 1, order.join(' '));
    check('…and is saved as a month', serverBoard.months.some((m) => m.month === 'Black Friday' && m.year === Y + 1), JSON.stringify(serverBoard.months.filter((m) => m.month === 'Black Friday')));
    await ctx.close();
  }
  {
    // a long interval typed into "ev N mo" is kept (it used to be cut to 12)
    serverBoard = FIXTURE(); patches.length = 0;
    const { ctx, page } = await openBoard();
    await setEv(page, 'oi_root', 18);
    const shown = await page.locator('.card[data-id="oi_root"] .recur-ctl-n').inputValue();
    check('"ev 18 mo" stays 18 (not clamped to 12), on the card and in the saved row', shown === '18' && dbItems().some((i) => i.order_item_id === 'oi_root' && Number(i.recur) === 18), JSON.stringify({ shown, saved: dbItems().map((i) => i.recur) }));
    await ctx.close();
  }
  // other intervals from a pseudo-month: 12 (Black Friday -> Black Friday), 3 / 4 (hit Prime Day / Black Friday only when the timing lines up)
  for (const [N, expectFn] of [
    [12, (Y) => ['Black Friday_' + Y, 'Black Friday_' + (Y + 1), 'Black Friday_' + (Y + 2)]],
    [18, (Y) => ['Black Friday_' + Y, 'Prime Day_' + (Y + 2)]], // Dec Y + 18 months = Jun Y+2 -> Prime Day, never Black Friday Y+1
    [4, (Y) => ['Black Friday_' + Y, 'Apr_' + (Y + 1), 'Aug_' + (Y + 1), 'Black Friday_' + (Y + 1), 'Apr_' + (Y + 2), 'Aug_' + (Y + 2), 'Black Friday_' + (Y + 2)]],
    [3, (Y) => ['Black Friday_' + Y, 'Mar_' + (Y + 1), 'Prime Day_' + (Y + 1), 'Sep_' + (Y + 1), 'Black Friday_' + (Y + 1), 'Mar_' + (Y + 2), 'Prime Day_' + (Y + 2), 'Sep_' + (Y + 2), 'Black Friday_' + (Y + 2)]],
  ]) {
    const Y = now.getMonth() <= 10 ? now.getFullYear() : now.getFullYear() + 1;
    const months = [];
    for (let k = 0; k < 27; k++) { // Oct Y .. Dec Y+2, with only Black Friday Y and the Prime Days -- no later Black Friday column yet
      const d = new Date(Y, 9 + k, 1);
      months.push({ month: MON[d.getMonth()], year: d.getFullYear() });
      if (d.getMonth() === 10 && d.getFullYear() === Y) months.push({ month: 'Black Friday', year: Y });
      if (d.getMonth() === 5) months.push({ month: 'Prime Day', year: d.getFullYear() });
    }
    serverBoard = { months: months.map((m, p) => ({ ...m, position: p + 1, notes: '' })), orders: [], items: [card('oi_bf', null, { month: 'Black Friday', year: Y }, 1, 1, 'BFRoot', { recur: N })] };
    patches.length = 0;
    const { ctx, page } = await openBoard();
    await settle(page);
    const ids = await page.evaluate(() => [...document.querySelectorAll('#board > .month')].filter((m) => [...m.querySelectorAll('.card[data-id] .card-name')].some((n) => n.textContent.trim() === 'BFRoot')).map((m) => m.dataset.id));
    check('from Black Friday every ' + N + ' months: ' + expectFn(Y).join(' > '), JSON.stringify(ids) === JSON.stringify(expectFn(Y)), JSON.stringify(ids));
    const evs = await page.evaluate(() => [...document.querySelectorAll('.card[data-id]')].filter((c) => c.querySelector('.card-name').textContent.trim() === 'BFRoot').map((c) => c.querySelector('.recur-ctl-n').value));
    check('…every copy reads "ev ' + N + ' mo"', evs.length > 0 && evs.every((v) => v === String(N)), JSON.stringify(evs));
    await ctx.close();
  }
  // ── "Move to Next / Previous Month" is the calendar neighbour even where the board has no column for it yet ──
  {
    const Y = now.getFullYear() + 2; // (far past the months the board pads, so Oct / Nov Y really are absent)
    const months = [];
    for (let k = 0; k < 28; k++) { // Aug Y .. Nov Y+2, except October and November of Y (Black Friday Y is there)
      const d = new Date(Y, 7 + k, 1);
      if (d.getFullYear() === Y && (d.getMonth() === 9 || d.getMonth() === 10)) { if (d.getMonth() === 10) months.push({ month: 'Black Friday', year: Y }); continue; }
      months.push({ month: MON[d.getMonth()], year: d.getFullYear() });
    }
    serverBoard = {
      months: months.map((m, p) => ({ ...m, position: p + 1, notes: '' })), orders: [],
      items: [
        card('oi_bf', null, { month: 'Black Friday', year: Y }, 1, 1, 'Betaine', { recur: 12 }),
        card('oi_sep', null, { month: 'Sep', year: Y }, 1, 1, 'Sepcard', { recur: 12 }),
      ],
    };
    patches.length = 0;
    const { ctx, page } = await openBoard();
    await settle(page);
    const hasCol = (id) => page.evaluate((i) => !!document.querySelector('.month[data-id="' + i + '"]'), id);
    const monthOf = (id) => page.evaluate((i) => { const c = document.querySelector('.card[data-id="' + i + '"]'); return c ? c.closest('.month').dataset.id : null; }, id);
    const pick = async (id, label) => {
      await page.evaluate((i) => { const b = document.querySelector('.card[data-id="' + i + '"] [data-act="open-card-menu"]'); b.scrollIntoView({ block: 'center', inline: 'center' }); b.click(); }, id);
      await page.waitForSelector('.ship-ctx-menu');
      await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: label }).first().click();
      await settle(page);
    };
    check('(setup) the board has no October / November column that year', !(await hasCol('Oct_' + Y)) && !(await hasCol('Nov_' + Y)));
    // the default for a new Autoship: the item's ev N mo, 6 at most (ev 12 starts at 6)
    await page.evaluate((i) => { const b = document.querySelector('.card[data-id="' + i + '"] [data-act="open-card-menu"]'); b.scrollIntoView({ block: 'center', inline: 'center' }); b.click(); }, 'oi_bf');
    await page.waitForSelector('.ship-ctx-menu');
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Add Autoship' }).click();
    await page.waitForSelector('#autoship-overlay', { state: 'visible' });
    check('Autoship: an item that recurs every 12 months starts Repeats Every at 6', (await page.inputValue('#autoship-every')) === '6', await page.inputValue('#autoship-every'));
    // not for an ordinary link: 12 stays 12; with an Amazon link the box takes 6 at most
    await page.fill('#autoship-every', '12');
    check('Autoship: Repeats Every takes 12 for an item that is not from Amazon', (await page.inputValue('#autoship-every')) === '12' && !(await page.locator('#autoship-every-note').isVisible()));
    await page.fill('#autoship-link', 'https://www.amazon.com/dp/B00GK618MM/');
    check('Autoship: ...but an Amazon link brings it down to 6, with a note', (await page.inputValue('#autoship-every')) === '6' && (await page.locator('#autoship-every-note').isVisible()), await page.inputValue('#autoship-every'));
    await page.fill('#autoship-every', '9');
    check('Autoship: ...and typing more than 6 for an Amazon item gives 6', (await page.inputValue('#autoship-every')) === '6', await page.inputValue('#autoship-every'));
    await page.fill('#autoship-every', '4');
    check('Autoship: ...while 4 stays 4', (await page.inputValue('#autoship-every')) === '4');
    await page.click('#autoship-cancel-btn'); await page.waitForTimeout(200);
    await pick('oi_bf', 'Move to Previous Month');
    check('From Black Friday, Previous Month is November that year (made, though the board had no column for it)', (await monthOf('oi_bf')) === 'Nov_' + Y, await monthOf('oi_bf'));
    check('...and nothing in between (no October) was made', !(await hasCol('Oct_' + Y)));
    await pick('oi_sep', 'Move to Next Month');
    check('From September, Next Month is October (made), not the next column that exists', (await monthOf('oi_sep')) === 'Oct_' + Y, await monthOf('oi_sep'));
    await pick('oi_sep', 'Move to Next Month');
    check('...and then November, in sequence', (await monthOf('oi_sep')) === 'Nov_' + Y, await monthOf('oi_sep'));
    await pick('oi_sep', 'Move to Next Month');
    check('...then December', (await monthOf('oi_sep')) === 'Dec_' + Y, await monthOf('oi_sep'));
    await pick('oi_bf', 'Move to Next Month');
    check('From November, Next Month is December', (await monthOf('oi_bf')) === 'Dec_' + Y, await monthOf('oi_bf'));
    await ctx.close();
  }
} catch (e) {
  errors.push('TEST CRASH: ' + (e && e.stack || e));
}

await browser.close();
server.close();
const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  ' + c.detail}`);
if (errors.length) console.log('\nPAGE ERRORS:\n' + errors.join('\n'));
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length || errors.length ? 1 : 0);
