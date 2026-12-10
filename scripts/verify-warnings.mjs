/* ───────────────────────────────────────────────────────────────────────
   verify-warnings.mjs — headless test for the per-month "Needs attention"
   panel (Autoship approvals + run-out warnings).

   Fully offline: serves the repo statically and mocks EVERY /api/* endpoint
   in-process (nothing reaches Turso -- dev:local shares the live database, so
   a test must never write to a real endpoint). Dates are all computed from
   "now", so the suite doesn't go stale.

   Run:  npm run verify:warnings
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

// ── dates ──
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// The calendar day the whole suite runs on: the 10th of the real current month, so fixtures a few days out never spill
// into the next month (or a bunch of checks would fail in the last days of every month). The pages are pinned to it too.
const realNow = new Date();
const now = new Date(realNow.getFullYear(), realNow.getMonth(), 10);
const PAGE_TIME = new Date(now.getFullYear(), now.getMonth(), 10, 12, 0, 0);
const plusDays = (n) => { const d = new Date(now); d.setDate(d.getDate() + n); return d; };
const monthAt = (off) => { const d = new Date(now.getFullYear(), now.getMonth() + off, 1); return { month: MON[d.getMonth()], year: d.getFullYear(), start: d }; };
const M0 = monthAt(0), M1 = monthAt(1), M2 = monthAt(2), M3 = monthAt(3);
const P1 = monthAt(-1), P2 = monthAt(-2); // empty PAST months (should never be shown)
const ym0 = `${M0.year}-${String(M0.start.getMonth() + 1).padStart(2, '0')}`;

const D_ALPHA = iso(plusDays(2));                                   // in the current window
const D_LATER = iso(plusDays(3));                                   // card sits in month+2, date is in the current window
const D_SHIP = iso(plusDays(1));
const D_APPROVED = iso(plusDays(2));
const D_STALE = iso(plusDays(2));
const D_DUP = iso(plusDays(1));
const D_NEXT_EARLY = iso(new Date(M1.start.getFullYear(), M1.start.getMonth(), 3));   // inside the current window's tail (first week of next month)
const D_NEXT_MID = iso(new Date(M1.start.getFullYear(), M1.start.getMonth(), 20));   // next month proper
const D_FAR = iso(new Date(M3.start.getFullYear(), M3.start.getMonth(), 20)); // well outside the current window
const D_LOCKED = iso(plusDays(2));
const D_OVERDUE = iso(plusDays(-3));                                // only meaningful in the current month's panel

// ── mock board ──
const card = (id, order_id, m, bp, ip, name, extra = {}) => ({
  order_item_id: id, order_id, month: m.month, year: m.year, block_position: bp, item_position: ip,
  supplement: name, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: true, notes: null, ...extra,
});
const ORDERS_BODY = {
  months: [P2, P1, M0, M1, M2].map((m, i) => ({ month: m.month, year: m.year, position: i + 1 })),
  orders: [
    { order_id: 'o_a', month: M0.month, year: M0.year, merchant: 'Alpha Shop', position: 1, status: 'Staged', notes: null },
    { order_id: 'o_ship', month: M0.month, year: M0.year, merchant: 'Ship-level Co', position: 2, status: 'Staged', notes: null, autoship_next_date: D_SHIP },
    { order_id: 'o_locked', month: M0.month, year: M0.year, merchant: 'Locked Co', position: 3, status: 'Ordered', notes: null },
    // the same shipment-level autoship stored on later months' instances of one merchant
    { order_id: 'o_dup1', month: M1.month, year: M1.year, merchant: 'Dup Co', position: 5, status: 'Staged', notes: null, autoship_next_date: D_DUP },
    { order_id: 'o_dup2', month: M2.month, year: M2.year, merchant: 'Dup Co', position: 5, status: 'Staged', notes: null, autoship_next_date: D_DUP },
    // Launch Preemptively: next-month orders. o_pre's autoship date is BEFORE its month (auto-on); o_norm has none
    { order_id: 'o_pre', month: M1.month, year: M1.year, merchant: 'Pre Auto Co', position: 6, status: 'Staged', notes: null, autoship_next_date: iso(now) },
    { order_id: 'o_norm', month: M1.month, year: M1.year, merchant: 'Normal Co', position: 7, status: 'Staged', notes: null },
    // no autoship date of its own, but an ITEM in it carries one from before its month -> auto-on
    { order_id: 'o_cardpre', month: M1.month, year: M1.year, merchant: 'Item Date Co', position: 8, status: 'Staged', notes: null },
    // a preemptive order in the month AFTER M1 (so M1 gets a "from next month" preview group), and a completed one in M1
    { order_id: 'o_pre2', month: M2.month, year: M2.year, merchant: 'Pre Two Co', position: 9, status: 'Staged', notes: null, autoship_next_date: iso(now) },
    { order_id: 'o_lock1', month: M1.month, year: M1.year, merchant: 'Locked Nov', position: 9, status: 'Ordered', notes: null },
    // every item an approved autoship -> shows the "Approved" status (its date is mid-M1, so it isn't preemptive)
    { order_id: 'o_appr', month: M1.month, year: M1.year, merchant: 'Approved Co', position: 10, status: 'Staged', notes: null },
    // a 1-item order whose item has NO autoship date of its own, but the ORDER's autoship date is approved
    { order_id: 'o_appr2', month: M1.month, year: M1.year, merchant: 'Order-Level Approved Co', position: 11, status: 'Staged', notes: null, autoship_next_date: D_NEXT_MID, autoship_approved: D_NEXT_MID },
    // a 1-item order whose item is an approved autoship but whose ORDER-level date is still pending
    { order_id: 'o_appr3', month: M1.month, year: M1.year, merchant: 'Pending Order Date Co', position: 12, status: 'Staged', notes: null, autoship_next_date: D_NEXT_MID },
    { order_id: 'o_ghost', month: M0.month, year: M0.year, merchant: 'Ghost Shop', position: 4, status: 'Staged', notes: null },
  ],
  items: [
    card('oi_alpha', 'o_a', M0, 1, 1, 'Alpha', { autoship_next_date: D_ALPHA, autoship_link: 'https://example.com/alpha' }),
    card('oi_approved', 'o_a', M0, 1, 2, 'Approved One', { autoship_next_date: D_APPROVED, autoship_approved: D_APPROVED }),
    card('oi_stale', 'o_a', M0, 1, 3, 'Stale Approval', { autoship_next_date: D_STALE, autoship_approved: iso(plusDays(-40)) }),
    card('oi_overdue', 'o_a', M0, 1, 4, 'Overdue One', { autoship_next_date: D_OVERDUE }),
    card('oi_noqty', 'o_a', M0, 1, 5, 'No Qty', { autoship_next_date: D_ALPHA, order_qty_bottles: 0 }),
    card('oi_locked', 'o_locked', M0, 3, 1, 'Locked One', { autoship_next_date: D_LOCKED }),
    // placed in a later month, but its date is inside the CURRENT window
    card('oi_later', null, M2, 1, 1, 'Later Placement', { autoship_next_date: D_LATER }),
    // date outside the window -> never listed in the current month
    card('oi_far', null, M1, 1, 1, 'Far Date', { autoship_next_date: D_FAR }),
    // recurring root: its projected ghosts must never produce rows of their own
    card('oi_ghosty', 'o_ghost', M0, 4, 1, 'Ghosty', { autoship_next_date: D_ALPHA, recur: 1 }),
    // has an order this month -> not a run-out warning even though it runs out soon
    card('oi_early', 'o_pre', M1, 6, 1, 'Early'),
    card('oi_late', 'o_norm', M1, 7, 1, 'Late'),
    // runs out on the 3rd of NEXT month, and sits in the preemptive order o_pre (also next month)
    card('oi_precov', 'o_pre', M1, 6, 2, 'Pre Covered'),
    card('oi_cardpre', 'o_cardpre', M1, 8, 1, 'Card Pre', { autoship_next_date: iso(now) }),
    card('oi_nextearly', 'o_a', M0, 1, 6, 'Next Early', { autoship_next_date: D_NEXT_EARLY }),
    card('oi_nextmid', 'o_a', M0, 1, 7, 'Next Mid', { autoship_next_date: D_NEXT_MID }),
    card('oi_pre2', 'o_pre2', M2, 9, 1, 'Pre2 Item'),
    card('oi_lock1', 'o_lock1', M1, 9, 1, 'Locked Nov Item'),
    card('oi_appr', 'o_appr', M1, 10, 1, 'Appr Item', { autoship_next_date: D_NEXT_MID, autoship_approved: D_NEXT_MID }),
    card('oi_gap', 'o_a', M0, 1, 8, 'Gap Item', { autoship_next_date: iso(plusDays(5)) }),
    card('oi_plain2', 'o_appr2', M1, 11, 1, 'Plain Item Two'),
    card('oi_appr3', 'o_appr3', M1, 12, 1, 'Appr Item Three', { autoship_next_date: D_NEXT_MID, autoship_approved: D_NEXT_MID }),
    card('oi_covered', null, M0, 5, 1, 'Covered', {}),
  ],
};
// run-outs landing in the first week of next month / mid next month (whole days from today, dose 1/day)
const daysTo = (d) => Math.round((d - now) / 86400000);
const NEXT_RUNNER_DAYS = daysTo(new Date(M1.start.getFullYear(), M1.start.getMonth(), 3));
const MID_RUNNER_DAYS = daysTo(new Date(M1.start.getFullYear(), M1.start.getMonth(), 20));
const INV_ITEMS = [
  { id: 7, name: 'Next Runner', bottle_size: 60, daily_dose: 1 },
  { id: 8, name: 'Mid Runner', bottle_size: 60, daily_dose: 1 },
  { id: 1, name: 'Runner', bottle_size: 60, daily_dose: 1 },
  { id: 2, name: 'Covered', bottle_size: 60, daily_dose: 1 },
  { id: 3, name: 'Plenty', bottle_size: 60, daily_dose: 1 },
  { id: 4, name: 'Alpha', bottle_size: 60, daily_dose: 1 },
  { id: 9, name: 'Gap Item', bottle_size: 60, daily_dose: 1 },
  { id: 5, name: 'Early', bottle_size: 60, daily_dose: 1 },
  { id: 6, name: 'Late', bottle_size: 60, daily_dose: 1 },
  { id: 10, name: 'Pre Covered', bottle_size: 60, daily_dose: 1 },
];
const INV_LOG = [
  { id: 7, item: 'Next Runner', type: 'Reset', amount: NEXT_RUNNER_DAYS, logged_on: iso(now), order_id: null },
  { id: 8, item: 'Mid Runner', type: 'Reset', amount: MID_RUNNER_DAYS, logged_on: iso(now), order_id: null },
  { id: 1, item: 'Runner', type: 'Reset', amount: 2, logged_on: iso(now), order_id: null },
  { id: 2, item: 'Covered', type: 'Reset', amount: 2, logged_on: iso(now), order_id: null },
  { id: 3, item: 'Plenty', type: 'Reset', amount: 400, logged_on: iso(now), order_id: null },
  { id: 4, item: 'Alpha', type: 'Reset', amount: 400, logged_on: iso(now), order_id: null },
  // runs out in 2 days -- but its autoship (below) doesn't ship for 5: it runs out FIRST
  { id: 9, item: 'Gap Item', type: 'Reset', amount: 2, logged_on: iso(now), order_id: null },
  { id: 5, item: 'Early', type: 'Reset', amount: 2, logged_on: iso(now), order_id: null },
  { id: 6, item: 'Late', type: 'Reset', amount: 2, logged_on: iso(now), order_id: null },
  { id: 10, item: 'Pre Covered', type: 'Reset', amount: NEXT_RUNNER_DAYS, logged_on: iso(now), order_id: null },
];

const dismissed = new Set();
const puts = [];      // the whole board as the server holds it after each /api/orders save (PATCH applied to a model of the database)
const patches = [];   // the /api/orders PATCH bodies exactly as sent
const legacyPuts = []; // whole-board PUTs -- the board must not send these any more
let serverBoard = null; // created on first use (ORDERS_BODY is defined above)
const meta = { at: '2000-01-01T00:00:00.000Z' };
const posts = [];     // /api/board-settings POST bodies

const json = (res, obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p.startsWith('/api/')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
      if (p === '/api/orders') {
        if (req.method === 'PUT') { legacyPuts.push(body); return json(res, { ok: true }); }
        if (req.method === 'PATCH') {
          serverBoard = serverBoard || clone(ORDERS_BODY);
          patches.push(body); applyPatch(serverBoard, body); puts.push(clone(serverBoard));
          const prev = meta.at; meta.at = new Date().toISOString();
          return json(res, { ok: true, updated_at: meta.at, prev_updated_at: prev });
        }
        return json(res, ORDERS_BODY);
      }
      if (p === '/api/board-settings') {
        if (req.method === 'POST') {
          posts.push(body);
          if (body.action === 'dismiss') dismissed.add(body.key);
          if (body.action === 'undismiss') dismissed.delete(body.key);
          return json(res, { ok: true, dismissedWarnings: [...dismissed] });
        }
        if (req.method === 'PUT') return json(res, { ok: true });
        return json(res, { pinnedMerchants: [], dismissedWarnings: [...dismissed] });
      }
      if (p === '/api/inventory-items') return json(res, INV_ITEMS);
      if (p === '/api/inventory') return json(res, INV_LOG);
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
// Items inside an order now sort themselves by default (Settings > "Sort Items Manually" off). Most of these checks
// assume items stay where the fixture put them, so their pages start with the setting ON; the sort tests below switch it off.
{ const nc = browser.newContext.bind(browser); browser.newContext = async (o) => { const { realClock, ...opts } = o || {}; const c = await nc(opts); if (!realClock) await c.clock.setFixedTime(PAGE_TIME); await c.addInitScript(() => { try { if (localStorage.getItem('np_sort_manual') === null) localStorage.setItem('np_sort_manual', '1'); if (localStorage.getItem('np_clear_empty') === null) localStorage.setItem('np_clear_empty', '0'); } catch {} }); return c; }; }
smartWaits(browser); // (page.waitForTimeout(ms) = up to ms; see test-idle.mjs)

// ── Shards ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// node scripts/verify-warnings.mjs --shard 2/4   (or SHARD=2/4) runs only the 2nd of 4 shards; with no argument everything runs.
// The suite is a chain on one shared board page ('main', always shard 1) followed by independent blocks, each `if (mine('id')) { ... }`
// with its own page and mock data. The blocks are dealt out so every shard takes about the same time: SEG_SECONDS says how long each
// takes (SEG_TIMES=1 node scripts/verify-warnings.mjs prints the current figures). A NEW block: give it an id, wrap it in
// if (mine('id')) { ... }, and add the id here (a block missing from the table runs in shard 1 and is reported).
const SHARD = (() => {
  const a = process.argv.indexOf('--shard'), m = /^(\d+)\/(\d+)$/.exec(process.env.SHARD || (a >= 0 ? process.argv[a + 1] : '') || '');
  return m && +m[2] >= 1 && +m[1] >= 1 && +m[1] <= +m[2] ? { i: +m[1], n: +m[2] } : { i: 1, n: 1 };
})();
const SEG_SECONDS = {
  'main': 77,
  'a-brand-new-order-glides': 3,
  'receive-a-quantity-mode-decrement': 1,
  'a-month-that-has-just': 1,
  'merge-an-order-into-another': 6,
  'right-clicking-an-open-context': 5,
  'the-month-strip-0-months': 5,
  'clicking-a-month-s-title': 6,
  'settings-clear-empty-orders-on': 9,
  'two-cards-of-one-supplement': 1,
  'an-entered-order-s-status-button': 4,
  'dollar-figures-round-properly': 2,
  'month-strip-click-with-unfiltered-totals': 3,
  'a-pinned-merchant-is-a-search-term': 3,
  'escape-with-nothing-focused-clears-the': 4,
  'clicking-an-order-s-name-filters': 3,
  'approving-an-order-s-autoship-approves': 3,
  'the-board-boots-in-one-pass': 4,
  'punt-on-one-recurring-item': 2,
  'black-friday-prime-day-spent': 4,
  'black-friday-orders-cover-december': 1,
  'preemptive-on-a-black-friday': 2,
  'ynab-matching-ordered-approved-orders': 2,
  'inventory-track-via-separate-budget': 10,
  'carry-forward-the-next-month': 2,
  'projections-stuck-in-a-completed': 1,
  'settings-sort-items-manually-off': 3,
  'settings-notes-a-free-text': 4,
  'multi-select-drag-a-rectangle': 12,
  'saving-writes-only-what-changed': 18,
  'placing-an-order-ordered-entered': 1,
  'settings-configure-merchants-shorthand-abbreviations': 4,
  'settings-use-merchants-shorthand-on-mobile': 3,
  'month-header-yearly-average': 5,
  'clear-autoship-confirmation': 4,
  'a-big-board-1-000': 5,
  'touch-screens-taps-leave-nothing': 7,
  'phone-inventory-stays-pinned-to': 2,
  'mobile-panel-renders-and-approve': 2,
  'phone-a-card-with-no-run-out': 2,
  'a-worked-out-price-is-whole': 3,
  'a-lapsed-cloudflare-access-sign': 4,
};
const SEG_PLAN = (() => {
  const loads = Array(SHARD.n).fill(0), plan = {};
  loads[0] = SEG_SECONDS.main; plan.main = 1;
  Object.keys(SEG_SECONDS).filter((k) => k !== 'main').sort((a, b) => SEG_SECONDS[b] - SEG_SECONDS[a] || (a < b ? -1 : 1)).forEach((k) => {
    const s = loads.indexOf(Math.min(...loads)); loads[s] += SEG_SECONDS[k]; plan[k] = s + 1;
  });
  return plan;
})();
const SEG_LOG = [];
const mine = (id) => {
  if (!(id in SEG_PLAN) && SHARD.i === 1) console.log('NOTE  block "' + id + '" is not in SEG_SECONDS: it runs in shard 1');
  if (process.env.SEG_TIMES) SEG_LOG.push([id, Date.now()]);
  return (SEG_PLAN[id] || 1) === SHARD.i;
};
process.on('exit', () => {
  if (!process.env.SEG_TIMES || !SEG_LOG.length) return;
  const out = {}; SEG_LOG.forEach(([id, at], k) => { out[id] = Math.round(((SEG_LOG[k + 1] ? SEG_LOG[k + 1][1] : Date.now()) - at) / 1000); });
  console.log('SEGTIMES ' + JSON.stringify(out));
});
const errors = [];

async function openBoard(viewport, setup) {
  const ctx = await browser.newContext({ viewport });
  if (setup) await setup(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('#tab-board #board .month', { state: 'attached' });
  // inventory loads after boardReady -- wait for the run-out row it produces
  await page.waitForSelector('.month-warn .warn-row', { timeout: 10000 });
  return { ctx, page };
}

// the CURRENT month's panel
// the Needs Attention title label (a sibling just above the box, not inside it)
const panelHead = (page) => page.locator(`.month[data-id="${M0.month}_${M0.year}"] .month-warn-head`);
const panel = (page) => page.locator(`.month[data-id="${M0.month}_${M0.year}"] .month-warn`);
const rowNames = (page) => panel(page).locator('.warn-row .warn-name').allTextContents();
const rowFor = (page, name) => panel(page).locator('.warn-row', { has: page.locator('.warn-name', { hasText: new RegExp(`^${name}$`) }) });
// is the element's top edge just below its month's sticky header (rather than hidden under it)?
const clearOfHead = (page, sel) => page.evaluate((q) => { const el = document.querySelector(q); const head = el.closest('.month').querySelector(':scope > .month-head'); const t = el.getBoundingClientRect().top, hb = head.getBoundingClientRect().bottom; return { ok: t >= hb - 1 && t <= hb + 80, t, hb }; }, sel);

try {
  if (mine('main')) {
  const { ctx, page } = await openBoard({ width: 1700, height: 1000 });
  const names = await rowNames(page);
  // SHOT_DIR=<dir> saves screenshots of the panel for eyeballing
  if (process.env.SHOT_DIR) await page.locator(`.month[data-id="${M0.month}_${M0.year}"]`).screenshot({ path: join(process.env.SHOT_DIR, 'warn-desktop.png') });
  if (process.env.SHOT_DIR) {
    await page.locator(`.month[data-id="${M1.month}_${M1.year}"]`).screenshot({ path: join(process.env.SHOT_DIR, 'preempt-next-month.png') });
    await page.locator('header').screenshot({ path: join(process.env.SHOT_DIR, 'header-desktop.png') });
  }

  // ── which rows exist ──
  check('listed: unapproved autoship in the current month', names.includes('Alpha'), names.join(', '));
  check('listed: autoship whose card is placed in a LATER month', names.includes('Later Placement'));
  check('listed: shipment-level autoship', names.includes('Ship-level Co'));
  check('listed: unapproved because stored approval is for a different date', names.includes('Stale Approval'));
  check('listed: overdue autoship (current month only)', names.includes('Overdue One'));
  check('not listed: already-approved autoship', !names.includes('Approved One'));
  check('not listed: autoship with no quantity ordered', !names.includes('No Qty'));
  check('not listed: autoship in an Ordered shipment', !names.includes('Locked One'));
  check('not listed: autoship dated outside the window', !names.includes('Far Date'));
  check('recurring root listed exactly once (ghosts excluded)', names.filter((n) => n === 'Ghosty').length === 1, String(names.filter((n) => n === 'Ghosty').length));
  check('run-out: item running out with no order this month', names.includes('Runner'));
  check('run-out: not listed when an order exists this month', !names.includes('Covered'));
  check('run-out: not listed when plenty on hand', !names.includes('Plenty'));
  const hiddenPast = await page.evaluate((ids) => ids.map((id) => { const e = document.querySelector('.month[data-id="' + id + '"]'); return !e || getComputedStyle(e).display === 'none'; }), [P2.month + '_' + P2.year, P1.month + '_' + P1.year]);
  check('empty PAST months stay hidden (the panel/headers inside a list don\'t count as content)', hiddenPast.every(Boolean), JSON.stringify(hiddenPast));
  check('heading reads "Needs Attention"', (await panelHead(page).textContent()).trim().startsWith('Needs Attention'));
  const detailOf = async (n) => (await rowFor(page, n).locator('.warn-detail').textContent()).replace(/\s+/g, ' ').trim();
  check('autoship row text: "<item> autoships <date> ..."', /^autoships \d+\/\d+/.test(await detailOf('Alpha')), await detailOf('Alpha'));
  check('run-out row text: "<item> runs out <date> ..."', /^runs out \d+\/\d+/.test(await detailOf('Runner')), await detailOf('Runner'));
  // the item's run-out sits beside the autoship date, to compare the two
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'ro-rows.png'), clip: { x: 0, y: 100, width: 760, height: 460 } });
  check('autoship row shows the item\'s run-out next to the autoship date', /^autoships \d+\/\d+ · runs out \d+\/\d+/.test(await detailOf('Alpha')), await detailOf('Alpha'));
  check('a run-out later than the autoship is not flagged', (await rowFor(page, 'Alpha').locator('.warn-ro.is-gap').count()) === 0 && (await rowFor(page, 'Alpha').locator('.warn-ro').count()) === 1);
  // (the row sits in the month's main box -- or its 'Autoships . next month 1-7' box when the autoship date falls past the month's end)
  const gapRow = page.locator('.month[data-id="' + M0.month + '_' + M0.year + '"] .warn-row', { has: page.locator('.warn-name', { hasText: /^Gap Item$/ }) });
  check('a run-out BEFORE the autoship ships is flagged red', (await gapRow.locator('.warn-ro.is-gap').count()) === 1 && /runs out/.test(await gapRow.locator('.warn-ro').textContent()));
  check('items with no Inventory data show no run-out', !/runs out/.test(await detailOf('Stale Approval')) && !/runs out/.test(await detailOf('Ship-level Co')));
  check('no label pills left', (await panel(page).locator('.warn-tag').count()) === 0);
  check('item name comes first in the row', await rowFor(page, 'Runner').locator('.warn-main').evaluate((e) => e.firstElementChild.classList.contains('warn-name')));
  const later = await rowFor(page, 'Later Placement').locator('.warn-detail').textContent();
  check('later-placed row says which month it sits in', later.includes(M2.month), later);
  check('overdue row is flagged', /overdue/.test(await rowFor(page, 'Overdue One').locator('.warn-detail').textContent()));
  check('no count badge next to the Needs Attention title', (await panelHead(page).locator('.warn-count').count()) === 0 && !/\d\s*$/.test((await panelHead(page).evaluate((h) => h.firstChild.textContent)).trim()));
  // past months get no panel; the panel lives outside .month-list
  check('panel is a (non-order) child of the month list, so Preemptive orders can sit above it', (await page.locator('.month-list > .month-warn.month-aux').count()) > 0 && (await page.locator('.month > .month-warn').count()) === 0);

  // ── Launch Preemptively ──
  const pbtn = (id) => page.locator(`.shipment[data-id="${id}"] > .ship-head > .ship-preempt`);
  const lastOrder = (id) => puts[puts.length - 1]?.orders.find((o) => o.order_id === id);
  check('preemptive: an order whose autoship date is before its month is ON automatically', (await pbtn('o_pre').getAttribute('class')).includes('is-on'));
  check('preemptive: ON automatically when an ITEM in it has an autoship date from before its month', (await pbtn('o_cardpre').getAttribute('class')).includes('is-on'));
  check('preemptive: an ordinary order is off', !(await pbtn('o_norm').getAttribute('class')).includes('is-on'));
  check('needs-attention: an item running out THIS month is NOT covered by a preemptive next-month order', names.includes('Early'));
  check('needs-attention: an item running out in the preemptive order OWN month (next month 3rd) IS covered by it', !(await page.locator('.month[data-id="' + M0.month + '_' + M0.year + '"] .warn-name').allTextContents()).includes('Pre Covered'));
  check('needs-attention: item in an ordinary next-month order still warns', names.includes('Late'));
  await pbtn('o_norm').click(); await page.waitForTimeout(700);
  check('preemptive: manually turning one on does not cover the current month run-out either', (await rowNames(page)).includes('Late'));
  check('preemptive: a manual ON is stored as 1', lastOrder('o_norm')?.preemptive === 1, JSON.stringify(lastOrder('o_norm')));
  // turning Preemptive ON jumps the order to the TOP of the Preemptive group and scrolls to it
  await page.waitForTimeout(900); // smooth scroll
  const normPos = await page.evaluate(() => {
    const sh = document.querySelector('.shipment[data-id="o_norm"]');
    const ships = [...sh.parentElement.querySelectorAll(':scope > .shipment')];
    const pre = ships.filter((s) => s.querySelector(':scope > .ship-head > .ship-preempt.is-on') && !s.classList.contains('is-locked') && !s.classList.contains('is-approved'));
    const sc = document.getElementById('tab-board').getBoundingClientRect(), r = sh.getBoundingClientRect();
    return { firstPre: pre[0] === sh, preCount: pre.length, inView: r.top >= sc.top - 2 && r.top < sc.bottom - 40, top: Math.round(r.top - sc.top) };
  });
  check('preemptive: turning one ON puts it first in the Preemptive Orders list and scrolls to it', normPos.firstPre && normPos.preCount >= 2 && normPos.inView, JSON.stringify(normPos));
  check('preemptive: the automatic one is stored as automatic (null)', lastOrder('o_pre')?.preemptive == null, JSON.stringify(lastOrder('o_pre')?.preemptive));
  await pbtn('o_pre').click(); await page.waitForTimeout(700);
  check('preemptive: manually turning an automatic one OFF is stored as 0 (the run-out warning is unaffected)', lastOrder('o_pre')?.preemptive === 0 && (await rowNames(page)).includes('Early'), JSON.stringify(lastOrder('o_pre')?.preemptive));
  await pbtn('o_pre').click(); await page.waitForTimeout(700);
  check('preemptive: turning it back on returns to automatic (null), warning still there', lastOrder('o_pre')?.preemptive == null && (await rowNames(page)).includes('Early'));
  // header filter
  const visibleShips = () => page.evaluate((m) => [...document.querySelectorAll(`.month[data-id="${m}"] .month-list > .shipment:not(.search-hide) .ship-name`)].map((e) => e.textContent), `${M1.month}_${M1.year}`);
  check('the header "Preemptive" filter button is gone', (await page.locator('#inv-preempt-btn').count()) === 0);
  await pbtn('o_norm').click(); await page.waitForTimeout(500); // back to automatic/off
  await page.locator('#inv-autoship-btn').click();
  await page.locator('#inv-autoship-btn').click();
  check('filter: turning filters off restores the board', (await visibleShips()).includes('Normal Co'));

  // ── preemptive mirrors in the PREVIOUS month ──
  const m0list = page.locator(`.month[data-id="${M0.month}_${M0.year}"] > .month-list`);
  const mirrorNames = () => m0list.locator('.month-preempt > .pre-host').evaluateAll((els) => els.map((e) => e.shadowRoot.querySelector('.ship-name')?.textContent.trim()));
  const mnames = await mirrorNames();
  check('mirror: a preemptive next-month order appears in this month', mnames.includes('Pre Auto Co') && mnames.includes('Dup Co') && mnames.includes('Item Date Co'), mnames.join(', '));
  check('mirror: an ordinary next-month order does not', !mnames.includes('Normal Co'));
  check('mirror: sits at the bottom of the open orders (just above the completed ones)', await m0list.evaluate((l) => { const w = l.querySelector(':scope > .month-preempt'); const h = w && w.nextElementSibling; return !!w && !!h && h.classList.contains('month-done-head') && h.nextElementSibling.classList.contains('is-locked') && !w.previousElementSibling.classList.contains('is-locked'); }));
  check('mirror: invisible to the board (document-wide .shipment/.card/data-id queries never see it)', await page.evaluate(() => {
    const host = document.querySelector('.pre-host'); const root = host.shadowRoot;
    return !!root.querySelector('.shipment') && !host.querySelector('.shipment, .card') && ![...document.querySelectorAll('.shipment, .card')].some((e) => e.closest('.month-preempt'));
  }));
  // the FULL order structure: same header + every item with its fields, same colours as the real order, expanded
  const full = await page.evaluate(() => {
    const host = [...document.querySelectorAll('.pre-host')].find((h) => h.shadowRoot.querySelector('.ship-name')?.textContent.trim() === 'Pre Auto Co');
    const sh = host.shadowRoot.querySelector('.shipment');
    const real = [...document.querySelectorAll('.shipment')].find((e) => e.querySelector('.ship-name')?.textContent === 'Pre Auto Co');
    const body = sh.querySelector('.ship-body');
    const names = (el) => [...el.querySelectorAll('.card-name')].map((n) => n.textContent.trim());
    const vals = (el) => [...el.querySelectorAll('.ship-body input')].map((i) => i.value);
    return {
      standardColour: !sh.classList.contains('is-locked') && getComputedStyle(sh).backgroundColor === getComputedStyle(real).backgroundColor, expanded: !sh.classList.contains('is-collapsed') && body.getBoundingClientRect().height > 20,
      hasHead: !!sh.querySelector('.ship-head .ship-name') && !!sh.querySelector('.ship-total'), preemptBtn: !!sh.querySelector('.ship-preempt.is-on'),
      sameItems: JSON.stringify(names(sh)) === JSON.stringify(names(real)) && names(sh).length > 0,
      sameFields: JSON.stringify(vals(sh)) === JSON.stringify(vals(real)) && vals(sh).length > 0,
      fields: !!sh.querySelector('.card .proj') && !!sh.querySelector('.card .order') && !!sh.querySelector('.card .card-foot'),
      editable: sh.querySelectorAll('.ship-body input').length > 0 && [...sh.querySelectorAll('.ship-body input')].every((i) => !i.disabled),
      sameTotal: sh.querySelector('.ship-total .amt').textContent === real.querySelector('.ship-total .amt').textContent,
    };
  });
  if (process.env.SHOT_DIR) {
    await page.evaluate(() => document.querySelector('.month-preempt').scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.SHOT_DIR, 'mirror-full.png') });
  }
  // colour scheme: grey = contains an Autoship item, teal = none; previews follow it too
  const GREY = 'rgb(243, 244, 244)', TEAL = 'rgb(234, 246, 244)';
  const bgOf = (sel) => page.evaluate((q) => getComputedStyle(document.querySelector(q)).backgroundColor, sel);
  const mirrorBg = (name) => page.evaluate((n) => getComputedStyle([...document.querySelectorAll('.pre-host')].find((h) => h.shadowRoot.querySelector('.ship-name')?.textContent.trim() === n).shadowRoot.querySelector('.shipment')).backgroundColor, name);
  check('colour: an order containing an Autoship item is grey', (await bgOf('.shipment[data-id="o_a"]')) === GREY, await bgOf('.shipment[data-id="o_a"]'));
  check('colour: an order with a shipment-level autoship is grey', (await bgOf('.shipment[data-id="o_ship"]')) === GREY);
  check('colour: an order with no Autoship is the standard teal', (await bgOf('.shipment[data-id="o_norm"]')) === TEAL, await bgOf('.shipment[data-id="o_norm"]'));
  check('colour: a preemptive preview of an autoship order is grey too', (await mirrorBg('Pre Auto Co')) === GREY && (await mirrorBg('Item Date Co')) === GREY);
  // completed-orders header
  const doneHead = await page.evaluate((id) => {
    const list = document.querySelector('.month[data-id="' + id + '"] > .month-list');
    const h = list.querySelector(':scope > .month-done-head');
    return { text: h && h.firstChild.nodeValue, before: !!h && h.nextElementSibling && h.nextElementSibling.classList.contains('is-locked'), after: !!h && !h.previousElementSibling.classList.contains('is-locked') };
  }, M0.month + '_' + M0.year);
  check('completed header: "Completed Orders" sits right above the first completed order', doneHead.text === 'Completed Orders' && doneHead.before && doneHead.after, JSON.stringify(doneHead));
  check('completed header: a month with no completed orders has none', (await page.locator('.month[data-id="' + M2.month + '_' + M2.year + '"] > .month-list > .month-done-head').count()) === 0);
  // ── the sandwich: Preemptive / Needs Attention / In-Month / Preemptive-from-next / Completed ──
  const m1id = M1.month + '_' + M1.year;
  const seq = await page.evaluate((id) => [...document.querySelectorAll('.month[data-id="' + id + '"] > .month-list > *')].map((n) => {
    const c = n.classList;
    if (c.contains('month-pre-head')) return 'pre-head';
    if (c.contains('month-warn-head')) return 'warn-head';
    if (c.contains('month-warn')) return 'warn';
    if (c.contains('month-in-head')) return 'in-head';
    if (c.contains('month-mirror-head')) return 'mirror-head';
    if (c.contains('month-preempt')) return 'mirrors';
    if (c.contains('month-done-head')) return 'done-head';
    if (c.contains('month-appr-head')) return 'appr-head';
    if (c.contains('shipment')) return c.contains('is-locked') ? 'locked' : c.contains('is-approved') ? 'approved' : (n.querySelector(':scope > .ship-head > .ship-preempt.is-on') ? 'pre' : 'std');
    return 'other';
  }), m1id);
  check('month layout: Preemptive / Needs Attention / In-Month / Preemptive-from-next / Completed', /^pre-head( pre)+ warn-head warn in-head( (std|other))+ mirror-head mirrors appr-head( approved)+ done-head( locked)+$/.test(seq.join(' ')), seq.join(' '));
  const heads = await page.evaluate((id) => Object.fromEntries(['pre-head', 'in-head', 'mirror-head', 'done-head'].map((k) => [k, document.querySelector('.month[data-id="' + id + '"] > .month-list > .month-' + k.replace('-head', '') + (k === 'mirror-head' ? '-head' : '-head'))?.firstChild.nodeValue])), m1id);
  check('section headers read Preemptive Orders / In-Month Orders / Preemptive Orders · <next month> / Completed Orders', heads['pre-head'] === 'Preemptive Orders' && heads['in-head'] === 'In-Month Orders' && heads['mirror-head'] === 'Preemptive Orders · ' + M2.month && heads['done-head'] === 'Completed Orders', JSON.stringify(heads));
  check('the panel really is below the Preemptive group and above In-Month', seq.indexOf('warn') > seq.lastIndexOf('pre') && seq.indexOf('warn') < seq.indexOf('in-head'));
  // ── the "Approved" status: every item an approved autoship ──
  const apprSel = '.shipment[data-id="o_appr"]';
  const apprInfo = () => page.evaluate((sel) => {
    const sh = document.querySelector(sel), body = sh.querySelector(':scope > .ship-body');
    return { approved: sh.classList.contains('is-approved'), locked: sh.classList.contains('is-locked'), label: sh.querySelector(':scope > .ship-head > .ship-stage-select').textContent.trim(), bodyHidden: getComputedStyle(body).display === 'none' };
  }, apprSel);
  const m1Planned = () => page.locator('.month[data-id="' + m1id + '"] .plannedv').textContent();
  const a0 = await apprInfo();
  check('Approved: an order whose items are all approved autoships reads "Approved", collapsed -- and is NOT locked', a0.approved && !a0.locked && a0.label === 'Approved' && a0.bodyHidden, JSON.stringify(a0));
  const isAppr = (id) => page.evaluate((i) => document.querySelector('.shipment[data-id="' + i + '"]').classList.contains('is-approved'), id);
  check('Approved: a 1-item order whose own (order-level) autoship date is approved becomes Approved', await isAppr('o_appr2'));
  check('Approved: a 1-item order whose item is an approved autoship becomes Approved even with its order-level date still pending', await isAppr('o_appr3'));
  check('Approved: …and that pending order-level date still has its own row in Needs Attention', (await page.locator('.month[data-id="' + m1id + '"] .month-warn .warn-name', { hasText: 'Pending Order Date Co' }).count()) === 1);
  check('Approved: it has its own "Approved Orders" header above Completed', (await page.locator('.month[data-id="' + m1id + '"] > .month-list > .month-appr-head').evaluate((h) => h.firstChild.nodeValue)) === 'Approved Orders');
  check('Approved: an order with items that are NOT all approved autoships is not Approved', !(await page.evaluate(() => document.querySelector('.shipment[data-id="o_a"]').classList.contains('is-approved'))) && !(await page.evaluate(() => document.querySelector('.shipment[data-id="o_norm"]').classList.contains('is-approved'))));
  const planned0 = await m1Planned();
  // revoke one approval -> pulled straight back out to blank
  await page.evaluate(() => window.SupplementBoard.setAutoshipApproved('card', 'oi_appr', false));
  await page.waitForTimeout(300);
  const a1 = await apprInfo();
  check('Approved: revoking the approval pulls the order back out (status blank, expanded)', !a1.approved && a1.label === 'Status' && !a1.bodyHidden, JSON.stringify(a1));
  check('Approved: back among the In-Month orders (not in the Approved group)', await page.evaluate(() => { const sh = document.querySelector('.shipment[data-id="o_appr"]'); let n = sh.previousElementSibling; while (n && !n.classList.contains('month-sec-head')) n = n.previousElementSibling; return !!n && n.classList.contains('month-in-head'); }));
  check('Approved: neither state changes the month\'s Planned figure (it is not placed yet)', (await m1Planned()) === planned0, planned0 + ' vs ' + await m1Planned());
  // status dropdown: approve the whole order from its Status menu...
  const stageBtn = (sel) => page.locator(sel + ' > .ship-head > .ship-stage-select');
  // the Status menu opens on hover (desktop) -- a click on top of that would just close it again
  const openStatus = async (sel) => { await page.keyboard.press('Escape'); await page.mouse.move(5, 5); await page.waitForTimeout(350); await stageBtn(sel).hover(); await page.waitForSelector('.ship-ctx-menu .ship-ctx-item'); };
  const menuItems = () => page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => ({ t: e.textContent, active: e.classList.contains('ctx-active'), disabled: e.classList.contains('ctx-disabled') })));
  await openStatus(apprSel);
  await page.waitForSelector('.ship-ctx-menu .ship-ctx-item');
  const mi = await menuItems();
  check('Status menu lists Approved first after clear, before Ordered', mi.map((x) => x.t).join('|') === 'Status (clear)|Approved|Ordered|Entered|Received', mi.map((x) => x.t).join('|'));
  check('…and "Approved" is enabled (every item has an autoship date)', !mi.find((x) => x.t === 'Approved').disabled);
  await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /^Approved$/ }).click();
  await page.waitForTimeout(400);
  check('picking Approved in the Status menu approves every item and the order flips to Approved', (await apprInfo()).approved && (await apprInfo()).label === 'Approved');
  check('Approved stays "Staged" in storage (derived, never written as a status)', puts[puts.length - 1]?.orders.find((o) => o.order_id === 'o_appr')?.status === 'Staged');
  // ...and "Status (clear)" while Approved revokes it
  await openStatus(apprSel);
  await page.waitForSelector('.ship-ctx-menu .ship-ctx-item');
  check('while Approved the menu shows Approved as the active status', (await menuItems()).find((x) => x.t === 'Approved').active);
  await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /^Status \(clear\)$/ }).click();
  await page.waitForTimeout(400);
  check('"Status (clear)" while Approved revokes the approvals (back to blank)', !(await apprInfo()).approved);
  await page.evaluate(() => window.SupplementBoard.setAutoshipApproved('card', 'oi_appr', true)); // fixture back to Approved
  await page.waitForTimeout(250);
  // an order whose items aren't all autoships can't be approved from the menu
  await openStatus('.shipment[data-id="o_norm"]');
  await page.waitForSelector('.ship-ctx-menu .ship-ctx-item');
  check('an order with non-autoship items has "Approved" disabled in its Status menu', (await menuItems()).find((x) => x.t === 'Approved').disabled);
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5); await page.waitForTimeout(300);

  // grouping rules: order WITHIN a group sticks; an order dropped in the wrong group snaps back
  const unlockedOrder = () => page.evaluate((id) => [...document.querySelectorAll('.month[data-id="' + id + '"] > .month-list > .shipment:not(.is-locked)')].map((sh) => sh.querySelector('.ship-name').textContent + (sh.querySelector(':scope > .ship-head > .ship-preempt.is-on') ? '*' : '')), m1id);
  const orderBefore = await unlockedOrder();
  const preNames = orderBefore.filter((n) => n.endsWith('*')).map((n) => n.slice(0, -1));
  await page.evaluate(({ id, a, b }) => {
    const list = document.querySelector('.month[data-id="' + id + '"] > .month-list');
    const byName = (n) => [...list.querySelectorAll(':scope > .shipment')].find((sh) => sh.querySelector('.ship-name').textContent === n);
    list.insertBefore(byName(b), byName(a));            // swap two Preemptive orders (a drag within their group)
    list.insertBefore(byName('Normal Co'), byName(a));  // and drop an in-month order up into that group
    window.SupplementBoard.recalc();
  }, { id: m1id, a: preNames[0], b: preNames[1] });
  const after = await unlockedOrder();
  const afterPre = after.filter((n) => n.endsWith('*')).map((n) => n.slice(0, -1));
  check('dragging a Preemptive order within its group sticks', afterPre[0] === preNames[1] && afterPre[1] === preNames[0], afterPre.join(', '));
  check('an in-month order dropped among the Preemptive ones snaps back below them', after.indexOf('Normal Co') > after.lastIndexOf(preNames[0] + '*'), after.join(', '));
  check('Preemptive orders are all grouped at the top of their own month', after.slice(0, afterPre.length).every((n) => n.endsWith('*')), after.join(', '));

  // a REAL pointer drag (Sortable's fallback) within the Preemptive group
  await page.evaluate((id) => document.querySelector('.month[data-id="' + id + '"] > .month-list > .month-pre-head').scrollIntoView({ block: 'start' }), m1id);
  await page.waitForTimeout(300);
  const preList = async () => (await unlockedOrder()).filter((n) => n.endsWith('*')).map((n) => n.slice(0, -1));
  const p0 = await preList();
  const gripOf = (name) => page.locator('.month[data-id="' + m1id + '"] > .month-list > .shipment', { has: page.locator('.ship-name', { hasText: new RegExp('^' + name + '$') }) }).first();
  const gb = await gripOf(p0[p0.length - 1]).locator(':scope > .ship-head > .ship-grip').boundingBox();
  const tb = await gripOf(p0[0]).locator(':scope > .ship-head').boundingBox();
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) { await page.mouse.move(gb.x + gb.width / 2, gb.y + (tb.y + 4 - gb.y) * i / 14, { steps: 2 }); await page.waitForTimeout(25); }
  await page.mouse.up();
  await page.waitForTimeout(500);
  const p1 = await preList();
  check('a real drag reorders orders within the Preemptive group (and they stay grouped)', p1[0] === p0[p0.length - 1] && p1.length === p0.length, p0.join(',') + ' -> ' + p1.join(','));
  if (process.env.SHOT_DIR) {
    await page.evaluate((id) => document.querySelector('.month[data-id="' + id + '"]').scrollIntoView({ block: 'start', inline: 'start' }), m1id);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(process.env.SHOT_DIR, 'sandwich.png') });
  }

  check('mirror: shows the real order\'s full structure (header, every item, every field), expanded and editable', Object.values(full).every(Boolean), JSON.stringify(full));
  const plannedBefore = await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .plannedv`).textContent();
  const countBefore = await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .mcount`).textContent();
  await pbtn('o_norm').click(); await page.waitForTimeout(700); // flag one more order -> one more mirror
  check('mirror: flagging another order adds its mirror', (await mirrorNames()).includes('Normal Co'));
  check('colour: a preview of a non-autoship order is the standard teal', (await mirrorBg('Normal Co')) === TEAL, await mirrorBg('Normal Co'));
  check('mirror: does not change the month metrics or count', (await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .plannedv`).textContent()) === plannedBefore && (await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .mcount`).textContent()) === countBefore);
  const savedOrders = puts[puts.length - 1].orders.map((o) => o.order_id);
  check('mirror: never saved (no duplicate or extra orders)', new Set(savedOrders).size === savedOrders.length && savedOrders.length === (await page.evaluate(() => document.querySelectorAll('.shipment').length)), `${savedOrders.length}`);
  check('mirror: has no caption line (the Preemptive button says it all)', await page.evaluate(() => [...document.querySelectorAll('.pre-host')].every((h) => !h.shadowRoot.querySelector('.pre-cap') && !/placed early/.test(h.shadowRoot.textContent))));
  await pbtn('o_norm').click(); await page.waitForTimeout(700); // back to off
  check('mirror: turning the flag off removes it', !(await mirrorNames()).includes('Normal Co'));
  await page.locator('#inv-autoship-btn').click();
  check('mirror: hidden while a filter is active', (await m0list.locator('.month-preempt').count()) === 0);
  await page.locator('#inv-autoship-btn').click();

  const m1Panel = await page.locator(`.month[data-id="${M1.month}_${M1.year}"] .month-warn .warn-name`).allTextContents();
  // ── links: name -> filters the board, run-out text -> Inventory, order month -> the order ──
  await rowFor(page, 'Runner').locator('.warn-name').click();
  await page.waitForTimeout(400);
  check('item name filters the board to that item (the header search box), without opening Inventory', (await page.locator('#global-search-input').inputValue()) === 'Runner' && !(await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
  check('…and that is a real board filter (the clear-filters button lights up)', await page.evaluate(() => !document.getElementById('global-search-clear').disabled));
  await page.locator('#global-search-clear').click();
  await page.waitForTimeout(400);
  // ── header "Attention" button: only the Needs Attention sections, across all months ──
  {
    const btn = page.locator('#warn-only-btn');
    const order = await btn.evaluate((b) => { const a = document.getElementById('inv-autoship-btn'); return { exists: true, afterAutoship: a.nextElementSibling === b, text: b.textContent.trim() }; });
    check('header: an "Attention" filter button sits right after Autoship', order.exists && order.afterAutoship && order.text === 'Attention', JSON.stringify(order));
    const before = await page.evaluate(() => document.querySelectorAll('.shipment:not(.search-hide)').length);
    await btn.click(); await page.waitForTimeout(500);
    const on = await page.evaluate(() => {
      const shown = [...document.querySelectorAll('#board > .month')].filter((m) => m.style.display !== 'none' && !m.classList.contains('search-hide'));
      return {
        active: document.getElementById('warn-only-btn').classList.contains('active'),
        clearEnabled: !document.getElementById('global-search-clear').disabled,
        months: shown.length,
        ordersShown: shown.reduce((n, m) => n + m.querySelectorAll('.shipment:not(.search-hide), .month-list > .card:not(.search-hide)').length, 0),
        allHavePanel: shown.every((m) => !!m.querySelector(':scope > .month-list > .month-warn, :scope > .month-list > .month-warn-tail')),
        rows: shown.reduce((n, m) => n + m.querySelectorAll('.warn-row').length, 0),
      };
    });
    check('Attention filter: on, the × lights up, and only months with a Needs Attention section remain', on.active && on.clearEnabled && on.months > 0 && on.allHavePanel && on.rows > 0, JSON.stringify(on));
    check('Attention filter: no order or item is shown -- only the Needs Attention rows', on.ordersShown === 0, JSON.stringify(on));
    await btn.click(); await page.waitForTimeout(500);
    const off = await page.evaluate(() => ({ active: document.getElementById('warn-only-btn').classList.contains('active'), orders: document.querySelectorAll('.shipment:not(.search-hide)').length }));
    check('Attention filter: clicking again brings every order back', !off.active && off.orders === before, JSON.stringify({ off, before }));
    await btn.click(); await page.waitForTimeout(400);
    await page.locator('#inv-autoship-btn').click(); await page.waitForTimeout(400);
    check('Attention filter and Autoship are exclusive (picking one clears the other)', await page.evaluate(() => !document.getElementById('warn-only-btn').classList.contains('active') && document.getElementById('inv-autoship-btn').classList.contains('active')));
    await page.locator('#global-search-clear').click(); await page.waitForTimeout(400);
  }
  // the "runs out 12/3 · 23d" part is a link to the same Inventory item
  const roLinkEl = rowFor(page, 'Runner').locator('.warn-ro-link[data-act="warn-inv"]');
  check('run-out row: "runs out <date> · #d" is a link', (await roLinkEl.count()) === 1 && /^runs out \d+\/\d+ · \d+d$/.test((await roLinkEl.textContent()).trim()), await roLinkEl.allTextContents());
  await roLinkEl.click();
  await page.waitForTimeout(300);
  check('clicking the run-out text opens Inventory filtered to that item', (await page.locator('#inv-filter-item').inputValue()) === 'Runner' && await page.locator('#tab-inventory').isVisible());
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(200);
  // typing a very long note must not scroll the card sideways (the item name slid off the left edge)
  {
    const nCard = page.locator('.month .card[data-id="oi_runner"], .month .card:has(.card-notes)').first();
    const nId = await nCard.getAttribute('data-id');
    const nNotes = nCard.locator('.card-notes');
    await nNotes.scrollIntoViewIfNeeded();
    const before = await nCard.locator('.card-name').first().evaluate((e) => e.getBoundingClientRect().left - e.closest('.card').getBoundingClientRect().left);
    await nNotes.click();
    await page.keyboard.press('End');
    await page.keyboard.type('x '.repeat(300) + 'the very end', { delay: 0 });
    await page.waitForTimeout(150);
    const after = await nCard.locator('.card-name').first().evaluate((e) => { const c = e.closest('.card'); return { gap: e.getBoundingClientRect().left - c.getBoundingClientRect().left, scroll: c.scrollLeft }; });
    check('typing a long note leaves the card (and the item name) where it was', after.scroll === 0 && Math.abs(after.gap - before) < 1, JSON.stringify({ before, after, nId }));
    await page.keyboard.press('Control+z'); // keep the fixture's note as it was (undo isn't reliable in contenteditable; the page is reloaded below anyway)
    await nNotes.evaluate((e) => { e.textContent = ''; e.blur(); });
  }
  await rowFor(page, 'Later Placement').locator('.warn-month').first().click();
  await page.waitForTimeout(250);
  await page.waitForTimeout(900); // let the smooth scroll settle
  const cJump = await clearOfHead(page, '.card[data-id="oi_later"]');
  check('jumping to an item lands just BELOW the sticky month header (not under it)', cJump.ok, JSON.stringify(cJump));
  check('order month jumps to (and highlights) that order', await page.locator('.card[data-id="oi_later"]').evaluate((e) => e.classList.contains('warn-flash')));
  // a month link for an item that sits INSIDE an order scrolls to the ORDER (same as the Preemptive preview jump)
  await rowFor(page, 'Alpha').locator('.warn-month').first().click();
  await page.waitForTimeout(1000);
  const oJump = await clearOfHead(page, '.shipment[data-id="o_a"]');
  check('jumping from Needs Attention to an item in an order lands the ORDER just below the sticky header', oJump.ok, JSON.stringify(oJump));
  const lateNext = rowFor(page, 'Late').locator('.warn-month');
  check('run-out row offers its next order month', (await lateNext.count()) === 1 && (await lateNext.textContent()).trim() === M1.month);
  await lateNext.click();
  await page.waitForTimeout(250);
  check('next-order month jumps to that card', await page.locator('.card[data-id="oi_late"]').evaluate((e) => e.classList.contains('warn-flash')));
  check('item with no later card has no next-order link', (await rowFor(page, 'Runner').locator('.warn-month').count()) === 0);
  check('shipment-level row name is plain text (no Inventory link)', (await rowFor(page, 'Ship-level Co').locator('.warn-name[data-act]').count()) === 0);

  const dates = await panel(page).locator('.warn-row').evaluateAll((els) => els.map((e) => e.dataset.wdate));
  check('rows are ordered by date, soonest first', dates.length > 3 && dates.every((d, i) => i === 0 || dates[i - 1] <= d), dates.join(' '));
  check('Autoship and Runs-out rows are interlaced, not grouped', names.indexOf('Runner') < names.indexOf('Later Placement') && names.indexOf('Runner') > names.indexOf('Overdue One'), names.join(', '));
  check('panel title is OUTSIDE the box, a section label like the others', await page.evaluate((id) => {
    const list = document.querySelector('.month[data-id="' + id + '"] > .month-list');
    const h = list.querySelector(':scope > .month-warn-head'), b = list.querySelector(':scope > .month-warn');
    return !!h && !!b && h.classList.contains('month-sec-head') && !b.contains(h) && h.getBoundingClientRect().bottom <= b.getBoundingClientRect().top + 1
      && getComputedStyle(h).textTransform === 'uppercase' && b.querySelectorAll('.warn-row').length > 0;
  }, M0.month + '_' + M0.year));
  // margin-top: ONLY the label that is truly first in a month's list gets the 4px "first" spacing
  const firstOnly = await page.evaluate((ids) => ids.map((id) => {
    const list = document.querySelector('.month[data-id="' + id + '"] > .month-list');
    const heads = [...list.querySelectorAll(':scope > .month-sec-head')];
    return heads.map((h) => ({ first: h === list.firstElementChild, mt: getComputedStyle(h).marginTop })).filter((x) => x.first || x.mt === '-4px');
  }), [M0.month + '_' + M0.year, M1.month + '_' + M1.year]);
  check('only the label that is really first in a month gets the -4px first-child margin', firstOnly.every((m) => m.length === 1 && m[0].first && m[0].mt === '-4px'), JSON.stringify(firstOnly));
  check('other section labels keep the normal 8px top margin', await page.evaluate((id) => [...document.querySelectorAll('.month[data-id="' + id + '"] > .month-list > .month-sec-head')].filter((h) => h !== h.parentNode.firstElementChild).every((h) => getComputedStyle(h).marginTop === '8px'), M1.month + '_' + M1.year));
  check('the "n completed" chip has no border and the 1px 9px 2px 9px padding', await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.warn-ign')); return c.borderTopStyle === 'none' && c.paddingTop === '1px' && c.paddingRight === '9px' && c.paddingBottom === '2px' && c.paddingLeft === '9px'; }));
  check('the title label matches the other section labels (same size/weight/colour)', await page.evaluate((id) => {
    const q = (sel) => { const e = document.querySelector('.month[data-id="' + id + '"] ' + sel); const c = getComputedStyle(e); return [c.fontSize, c.fontWeight, c.color, c.textTransform].join('|'); };
    return q('.month-list > .month-warn-head') === q('.month-list > .month-in-head');
  }, M0.month + '_' + M0.year));
  // ── search / filters apply to the Needs Attention rows too ──
  const q = page.locator('#global-search-input');
  const rowTexts = async () => (await panel(page).locator('.warn-row').allTextContents()).map((x) => x.replace(/\s+/g, ' ').trim());
  const nameList = async () => (await rowNames(page));
  const allRows = (await nameList()).length;
  await q.fill('alpha'); await page.waitForTimeout(300);
  const aRows = await rowTexts();
  check('search: Needs Attention shows only rows with a partial match (item OR order name)', aRows.length > 0 && aRows.length < allRows && aRows.every((x) => x.toLowerCase().includes('alpha')), aRows.join(' | '));
  check('search: a matching item is kept, and so are items in a matching order', (await nameList()).includes('Alpha') && (await nameList()).includes('Stale Approval'));
  check('search: run-out rows with no match are gone', !(await nameList()).includes('Runner') && !(await nameList()).includes('Late'));
  await q.fill('runn'); await page.waitForTimeout(300);
  check('search: a partial match also finds run-out rows (by item name)', (await nameList()).includes('Runner') && (await nameList()).every((n) => /runn/i.test(n)), (await nameList()).join(', '));
  await q.fill('zzqx'); await page.waitForTimeout(300);
  check('search: with no match the whole Needs Attention block is gone', (await panel(page).count()) === 0 && (await panelHead(page).count()) === 0);
  await q.fill(''); await page.waitForTimeout(300);
  check('clearing the search brings every row back', (await nameList()).length === allRows);
  await page.locator('#inv-autoship-btn').click(); await page.waitForTimeout(300);
  const autoNames = await nameList();
  check('Autoship filter: only rows with a saved autoship link (no run-outs)', autoNames.length > 0 && autoNames.includes('Alpha') && !autoNames.includes('Runner') && !autoNames.includes('Stale Approval'), autoNames.join(', '));
  await page.locator('#inv-autoship-btn').click(); await page.waitForTimeout(300);
  check('turning the filters off restores every row', (await nameList()).length === allRows);

  check('panel has no warning icon', (await panelHead(page).locator('svg').count()) === 0);
  const boxBg = await panel(page).evaluate((e) => getComputedStyle(e).backgroundColor);
  const shipBg = await page.evaluate(() => getComputedStyle(document.querySelector('.shipment[data-id="o_norm"]')).backgroundColor);
  check('panel background matches a shipment', boxBg === shipBg, `${boxBg} vs ${shipBg}`);
  // the first-week-of-next-month autoships are their own section (further down, above next month's Preemptive previews)
  const tailSel = `.month[data-id="${M0.month}_${M0.year}"] .month-warn-tail`;
  const tailNames = await page.locator(tailSel + ' .warn-name').allTextContents();
  check('one-month rule: a 3rd-of-next-month autoship shows in the CURRENT month -- in its own "first week of next month" section', tailNames.includes('Next Early') && !names.includes('Next Early'), JSON.stringify({ tailNames, names }));
  check('one-month rule: …and NOT again in the next month', !m1Panel.includes('Next Early'), m1Panel.join(', '));
  check('the second section is titled for next month\'s first week', (await page.locator(tailSel.replace('.month-warn-tail', '.month-warn-tail-head')).textContent()).trim().replace(/\d+ completed/, '').trim() === `Autoships · ${M1.month} 1–7`);
  check('the second section sits after In-Month Orders and right above the Preemptive Orders · next month block', await page.evaluate((id) => {
    const kids = [...document.querySelector(`.month[data-id="${id}"] > .month-list`).children];
    const cls = (c) => kids.findIndex((n) => n.classList.contains(c));
    const th = cls('month-warn-tail-head'), tb = cls('month-warn-tail'), mh = cls('month-mirror-head');
    return th > cls('month-in-head') && th > cls('month-warn') && tb === th + 1 && mh === tb + 1 && cls('month-warn') < cls('month-in-head');
  }, M0.month + '_' + M0.year));
  check('the second section\'s rows are real autoship rows with an Approve button', (await page.locator(tailSel + ' .warn-row [data-act="warn-approve"]').count()) === tailNames.length && tailNames.length > 0);
  check('run-outs stay in the main Needs Attention section (even one dated early next month)', names.includes('Next Runner') && !tailNames.includes('Next Runner'));
  check('the "n completed" chip is on the main section only (not duplicated)', (await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .warn-ign`).count()) <= 1);

  // ── every section of orders carries its own Planned / Max (just that section's orders, not the month) ──
  // For each header with a total: add up the badges of the orders actually shown under it
  // (plus loose items in In-Month), and compare with what the header says.
  const sectionTotals = (pg) => pg.evaluate(() => {
    const money = (t) => { const m = /(-?)\$([\d,]+(?:\.\d+)?)/.exec(t || ''); return m ? (m[1] ? -1 : 1) * parseFloat(m[2].replace(/,/g, '')) : 0; };
    const out = [];
    document.querySelectorAll('#board > .month').forEach((month) => {
      const kids = [...month.querySelector(':scope > .month-list').children];
      kids.forEach((h, i) => {
        if (!h.classList.contains('month-sec-head') || !h.querySelector(':scope > .sec-total')) return;
        let p = 0, m = 0;
        for (let j = i + 1; j < kids.length && !kids[j].classList.contains('month-sec-head'); j++) {
          const n = kids[j];
          if (n.classList.contains('search-hide')) continue;
          if (n.classList.contains('shipment')) { p += money(n.querySelector('.ship-total .amt').textContent); m += money(n.querySelector('.ship-total .ship-max').textContent); }
          else if (n.classList.contains('card') && !n.classList.contains('card--divider')) { const c = money(n.querySelector('.ototal .amt').textContent); m += c; p += c; }
          else if (n.classList.contains('month-preempt')) {
            // next month's preemptive previews: the real orders' own badges
            [...n.children].forEach((host) => { const tt = host._mship && host._mship.querySelector('.ship-total'); if (tt) { p += money(tt.querySelector('.amt').textContent); m += money(tt.querySelector('.ship-max').textContent); } });
          }
        }
        const t = h.querySelector(':scope > .sec-total').textContent, mm = /^Planned (.+) \/ Max (.+)$/.exec(t);
        out.push({ month: month.dataset.id, section: [...h.classList].find((c) => /^month-.+-head$/.test(c) && c !== 'month-sec-head'), shown: t, planned: money(mm && mm[1]), max: money(mm && mm[2]), p, m });
      });
    });
    return out;
  });
  const secs = await sectionTotals(page);
  const wrong = secs.filter((x) => Math.abs(x.planned - x.p) > 0.011 || Math.abs(x.max - x.m) > 0.011);
  const kinds = new Set(secs.map((x) => x.section));
  check('section headers show a Planned / Max total (in-month, preemptive, completed, ... sections all do)', secs.length >= 6 && kinds.has('month-in-head') && kinds.has('month-pre-head') && kinds.has('month-done-head') && kinds.has('month-mirror-head'), JSON.stringify([...kinds]));
  check('each section total is exactly the sum of the orders in that section', wrong.length === 0, JSON.stringify(wrong.slice(0, 3)));
  const m0in = secs.find((x) => x.month === M0.month + '_' + M0.year && x.section === 'month-in-head');
  const m0Month = await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .plannedv`).textContent();
  check('…and it is NOT the whole month (the month figure also holds Completed orders and its Spent)', m0in && m0in.shown !== 'Planned ' + m0Month.trim() + ' / Max ' + (await page.locator(`.month[data-id="${M0.month}_${M0.year}"] .maxv`).textContent()).trim(), JSON.stringify({ section: m0in && m0in.shown, month: m0Month }));
  check('the Needs Attention sections (rows, not orders) carry no total', await page.evaluate(() => ![...document.querySelectorAll('.month-warn-head, .month-warn-tail-head')].some((h) => h.querySelector('.sec-total'))));
  check('the total is shown at the right end of the header, after the rule', await page.evaluate((id) => { const h = document.querySelector(`.month[data-id="${id}"] .month-in-head`), sp = h.querySelector('.sec-total'), r = h.getBoundingClientRect(), sr = sp.getBoundingClientRect(); return h.firstChild.nodeValue === 'In-Month Orders' && h.lastElementChild === sp && sr.right > r.right - 12 && sr.left > r.left + r.width / 2; }, M0.month + '_' + M0.year));
  // real text: it can be selected and copied
  const secSpan = page.locator(`.month[data-id="${M0.month}_${M0.year}"] .month-in-head .sec-total`);
  await secSpan.dblclick();
  await secSpan.click({ clickCount: 3 });
  check('the total can be selected (triple-click) and copied as text', await page.evaluate(() => /^Planned \$[\d,]+(\.\d\d)? \/ Max \$[\d,]+(\.\d\d)?$/i.test(window.getSelection().toString().trim())) && (await secSpan.evaluate((e) => getComputedStyle(e).userSelect)) === 'text', await page.evaluate(() => window.getSelection().toString()));
  await page.evaluate(() => window.getSelection().removeAllRanges());
  // a search narrows the orders, so it narrows the totals the same way
  await page.locator('#global-search-input').fill('Alpha');
  await page.waitForTimeout(500);
  const filtered = await sectionTotals(page);
  const wrongF = filtered.filter((x) => Math.abs(x.planned - x.p) > 0.011 || Math.abs(x.max - x.m) > 0.011);
  const inAlpha = filtered.find((x) => x.month === M0.month + '_' + M0.year && x.section === 'month-in-head');
  check('while searching, section totals follow the orders still shown', wrongF.length === 0 && inAlpha && inAlpha.max < (m0in ? m0in.max : 0), JSON.stringify({ wrongF: wrongF.slice(0, 2), inAlpha, before: m0in }));
  await page.locator('#global-search-input').fill('');
  await page.waitForTimeout(500);
  check('one-month rule (run-outs): an item running out the 3rd of next month shows in the CURRENT month', names.includes('Next Runner'), names.join(', '));
  check('one-month rule (run-outs): …and NOT again in the next month', !m1Panel.includes('Next Runner'), m1Panel.join(', '));
  check('one-month rule (run-outs): a mid-next-month run-out is only in the next month', !names.includes('Mid Runner') && m1Panel.includes('Mid Runner'), m1Panel.join(', '));
  check('one-month rule: a mid-next-month autoship is only in the next month', !names.includes('Next Mid') && m1Panel.includes('Next Mid'), m1Panel.join(', '));
  check('duplicate autoship across months collapses to one row', names.filter((n) => n === 'Dup Co').length === 1, String(names.filter((n) => n === 'Dup Co').length));
  const dupDetail = await rowFor(page, 'Dup Co').locator('.warn-detail').textContent();
  check('collapsed row names every month it sits in', dupDetail.includes(M1.month) && dupDetail.includes(M2.month), dupDetail);
  await rowFor(page, 'Dup Co').locator('[data-act="warn-approve"]').click();
  await page.waitForTimeout(700);
  check('approving the collapsed row approves every copy', ['o_dup1', 'o_dup2'].every((id) => puts[puts.length - 1]?.orders.find((o) => o.order_id === id)?.autoship_approved === D_DUP), JSON.stringify(puts[puts.length - 1]?.orders.map((o) => [o.order_id, o.autoship_approved])));
  check('…and none of them resurfaces', !(await rowNames(page)).includes('Dup Co'));
  names.splice(names.indexOf('Dup Co'), 1);

  // ── dates: m/d like the board, clickable when there's a link ──
  const alphaRow = rowFor(page, 'Alpha');
  const dateTxt = (await alphaRow.locator('.warn-date').textContent()).trim();
  const boardTxt = (await page.locator('.card[data-id="oi_alpha"] .autoship-date, .card[data-id="oi_alpha"] .autoship-date-badge').locator('visible=true').first().textContent()).trim();
  check('panel date matches the board card date format', dateTxt === boardTxt && /^\d+\/\d+/.test(dateTxt), `${dateTxt} vs ${boardTxt}`);
  check('run-out date also uses m/d', /runs out \d+\/\d+/.test(await rowFor(page, 'Runner').locator('.warn-detail').textContent()));
  check('date without a link is not a link', (await rowFor(page, 'Stale Approval').locator('.warn-date.has-link').count()) === 0 && (await rowFor(page, 'Stale Approval').locator('.warn-date').count()) === 1);
  await ctx.route('https://example.com/**', (r) => r.fulfill({ body: 'ok', contentType: 'text/html' }));
  const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }).catch(() => null), alphaRow.locator('.warn-date').click()]);
  check('clicking the date opens the Autoship link', popup && popup.url().startsWith('https://example.com/alpha'), popup ? popup.url() : 'no popup');
  await popup?.close();

  // ── "completed" chip: ignored run-outs + approved autoships, restorable ──
  const chip = panelHead(page).locator('.warn-ign');
  const popRow = (n) => page.locator('.warn-ign-pop .wip-row', { has: page.locator('.wip-name', { hasText: new RegExp(`^${n}$`) }) });
  const completedN = async () => parseInt(await chip.textContent(), 10);
  const n0 = await completedN();
  check('chip counts the already-approved autoships as completed', n0 >= 1, await chip.textContent());
  await chip.hover();
  await page.waitForSelector('.warn-ign-pop .wip-row', { state: 'visible' });
  const apprDetail = (await popRow('Approved One').locator('.wip-detail').textContent()).trim();
  check('completed list shows an approved autoship, worded like the panel rows', /^autoships \d+\/\d+ · \S/.test(apprDetail), apprDetail);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);

  await rowFor(page, 'Runner').locator('[data-act="warn-ignore"]').click();
  await page.waitForTimeout(150);
  check('Ignore removes the run-out row', !(await rowNames(page)).includes('Runner'));
  check('Ignore posts a dismiss with a month-scoped key', posts.some((b) => b.action === 'dismiss' && b.key === `runout|runner|${ym0}`), JSON.stringify(posts));
  check('"n completed" chip sits in the panel header (top right), not at the bottom', (await completedN()) === n0 + 1 && /completed$/.test((await chip.textContent()).trim()) && await chip.evaluate((c) => { const h = c.closest('.warn-head').getBoundingClientRect(), r = c.getBoundingClientRect(); return r.right > h.right - 40 && r.top < h.top + 30; }));
  check('no restore link at the bottom of the list any more', (await panel(page).locator('.warn-foot, .warn-restore').count()) === 0);
  await chip.hover();
  await page.waitForSelector('.warn-ign-pop .wip-row', { state: 'visible' });
  const runDetail = (await popRow('Runner').locator('.wip-detail').textContent()).trim();
  check('hovering the chip previews the ignored run-out (name + run-out date)', /^runs out \d+\/\d+$/.test(runDetail), runDetail);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'ign-pop.png'), clip: { x: 0, y: 0, width: 900, height: 560 } });
  // layout: one line per item, Restore all in the header
  const lay = await page.evaluate(() => {
    const pop = document.querySelector('.warn-ign-pop').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.warn-ign-pop .wip-row')];
    const oneLine = rows.every((r) => { const n = r.querySelector('.wip-name').getBoundingClientRect(), d = r.querySelector('.wip-detail').getBoundingClientRect(); return Math.abs(n.top - d.top) < 6 && r.getBoundingClientRect().height < 44; });
    const all = document.querySelector('.warn-ign-pop .wip-all');
    const a = all && all.getBoundingClientRect(), first = rows[0].getBoundingClientRect();
    return { oneLine, allTopRight: !!a && a.bottom <= first.top + 2 && a.right > pop.right - 40 };
  });
  check('each completed item is a single line', lay.oneLine, JSON.stringify(lay));
  const heights = await page.evaluate(() => ({
    panel: [...document.querySelectorAll('.month-warn .warn-row')].slice(1, 4).map((r) => r.getBoundingClientRect().height),
    pop: [...document.querySelectorAll('.warn-ign-pop .wip-row')].slice(1).map((r) => r.getBoundingClientRect().height),
  }));
  check('completed items are the same height as the Needs Attention rows', heights.pop.length > 0 && heights.pop.every((h) => Math.abs(h - heights.panel[0]) <= 1), JSON.stringify(heights));
  check('Restore all sits in the top-right of the popover', lay.allTopRight, JSON.stringify(lay));
  await popRow('Runner').locator('[data-wip="one"]').click();
  await page.waitForTimeout(250);
  check('Restore brings the run-out row back', (await rowNames(page)).includes('Runner'));
  check('Restore posts an undismiss', posts.some((b) => b.action === 'undismiss' && b.key === `runout|runner|${ym0}`));
  check('the popover stays open for what is still completed', await page.locator('.warn-ign-pop').isVisible() && (await popRow('Approved One').count()) === 1);
  // restoring an APPROVED autoship un-approves it (back to a to-do row)
  await popRow('Approved One').locator('[data-wip="one"]').click();
  await page.waitForTimeout(500);
  check('restoring an approved autoship puts its row back on the list', (await rowNames(page)).includes('Approved One'));
  check('…and un-approves it in storage', !puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_approved')?.autoship_approved);
  await rowFor(page, 'Approved One').locator('[data-act="warn-approve"]').click(); // back to the fixture's state
  await page.waitForTimeout(400);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  // …and an ignore survives a reload (server-side state), but only for THIS month's key
  await rowFor(page, 'Runner').locator('[data-act="warn-ignore"]').click();
  await page.waitForTimeout(150);
  await page.reload();
  await page.waitForSelector('#tab-board #board .month', { state: 'attached' });
  await page.waitForFunction(() => window._INV_ITEM_MAP && document.querySelector('.month-warn .warn-row'), null, { timeout: 10000 });
  await page.waitForTimeout(500);
  check('ignore survives a reload', !(await rowNames(page)).includes('Runner'));
  await panelHead(page).locator('.warn-ign').hover(); // leave the mock clean
  await popRow('Runner').locator('[data-wip="one"]').click();
  await page.waitForTimeout(250);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);

  // ── several completed: restore one, then Restore all ──
  for (const n of ['Runner', 'Late']) { await rowFor(page, n).locator('[data-act="warn-ignore"]').click(); await page.waitForTimeout(120); }
  await page.evaluate(() => window.SupplementBoard.setAutoshipApproved('card', 'oi_approved', true)); // reload dropped the fixture approval
  await page.waitForTimeout(200);
  await panelHead(page).locator('.warn-ign').hover();
  await page.waitForSelector('.warn-ign-pop .wip-row', { state: 'visible' });
  const popNames = await page.locator('.warn-ign-pop .wip-name').allTextContents();
  check('popover lists every completed item (ignored + approved)', ['Runner', 'Late', 'Approved One'].every((n) => popNames.includes(n)), popNames.join(', '));
  await popRow('Late').locator('[data-wip="one"]').click();
  await page.waitForTimeout(250);
  check('restoring one leaves the others completed (popover stays open for them)', (await rowNames(page)).includes('Late') && !(await rowNames(page)).includes('Runner') && await page.locator('.warn-ign-pop').isVisible());
  await panelHead(page).locator('.warn-ign').hover();
  await page.waitForSelector('.warn-ign-pop [data-wip="all"]');
  await page.locator('.warn-ign-pop [data-wip="all"]').click();
  await page.waitForTimeout(500);
  const afterAll = await rowNames(page);
  check('Restore all brings every completed item back', ['Runner', 'Late', 'Approved One'].every((n) => afterAll.includes(n)) && (await panelHead(page).locator('.warn-ign').count()) === 0 && !(await page.locator('.warn-ign-pop').isVisible()), afterAll.join(', '));
  await rowFor(page, 'Approved One').locator('[data-act="warn-approve"]').click(); // restore the fixture's approval for what follows
  await page.waitForTimeout(300);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);

  // ── hover the panel's date: same calendar + approve as every other autoship date ──
  await rowFor(page, 'Later Placement').locator('.warn-date').hover();
  await page.waitForSelector('.autoship-cal .autoship-cal-approve-btn');
  check('panel date hover opens the calendar, selected on its date', (await page.locator('.autoship-cal-day.is-selected').getAttribute('data-iso')) === D_LATER);
  await page.locator('.autoship-cal-approve-btn').click();
  await page.waitForTimeout(500);
  check('approving from the panel date hover removes the row', !(await rowNames(page)).includes('Later Placement'));
  check('…and persists the approval on the underlying card', puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_later')?.autoship_approved === D_LATER);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  // picking a new date from the panel changes the record itself
  await rowFor(page, 'Stale Approval').locator('.warn-date').hover();
  await page.waitForSelector('.autoship-cal');
  await page.locator('.autoship-cal-day[data-iso]:not(.is-selected)').first().click();
  await page.waitForTimeout(500);
  check('picking a date in the panel hover saves it', puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_stale')?.autoship_next_date !== D_STALE);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  await page.evaluate(({ id, d }) => window.SupplementBoard.saveCardAutoship(id, '', d), { id: 'oi_stale', d: D_STALE }); // restore for later steps
  await page.waitForTimeout(200);

  // ── Approve from the panel ──
  const before = (await rowNames(page)).length;
  await rowFor(page, 'Alpha').locator('[data-act="warn-approve"]').click();
  await page.waitForTimeout(200);
  check('Approve removes the autoship row', !(await rowNames(page)).includes('Alpha') && (await rowNames(page)).length === before - 1);
  const alphaDate = page.locator('.card[data-id="oi_alpha"] .autoship-date, .card[data-id="oi_alpha"] .autoship-date-badge').locator('visible=true').first();
  const teal = await alphaDate.evaluate((el) => getComputedStyle(el).color);
  const tealRef = await page.evaluate(() => { const e = document.createElement('span'); e.style.color = '#3f8f87'; document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; });
  check('approved date turns teal (the +#m accent colour)', teal === tealRef, `${teal} vs ${tealRef}`);
  const pendingDate = page.locator('.card[data-id="oi_stale"] .autoship-date, .card[data-id="oi_stale"] .autoship-date-badge').locator('visible=true').first();
  const orange = await pendingDate.evaluate((el) => getComputedStyle(el).color);
  check('pending date stays orange', orange !== tealRef, orange);
  await page.waitForTimeout(600);
  const lastPut = puts[puts.length - 1];
  const savedAlpha = lastPut?.items.find((i) => i.order_item_id === 'oi_alpha');
  check('approval persisted to /api/orders as the approved DATE', savedAlpha?.autoship_approved === D_ALPHA, JSON.stringify(savedAlpha?.autoship_approved));
  check('approved row of a different card untouched', lastPut?.items.find((i) => i.order_item_id === 'oi_stale')?.autoship_approved !== D_STALE);

  // ── hover panel: approve / undo ──
  await pendingDate.hover();
  await page.waitForSelector('.autoship-cal .autoship-cal-approve-btn');
  if (process.env.SHOT_DIR) await page.locator('.autoship-cal').screenshot({ path: join(process.env.SHOT_DIR, 'popout.png') });
  check('popout footer: Today is above Approve', await page.evaluate(() => { const t = document.querySelector('.autoship-cal-today-btn').getBoundingClientRect(), a = document.querySelector('.autoship-cal-approve-btn').getBoundingClientRect(); return t.bottom <= a.top + 1; }));
  check('hover panel offers "Approve"', (await page.locator('.autoship-cal-approve-btn').textContent()).trim() === 'Approve');
  await page.locator('.autoship-cal-approve-btn').click();
  await page.waitForTimeout(200);
  check('hover-panel approve removes the panel row', !(await rowNames(page)).includes('Stale Approval'));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  await alphaDate.hover();
  await page.waitForSelector('.autoship-cal .autoship-cal-approve-btn.is-approved');
  check('hover panel shows "Approved"', (await page.locator('.autoship-cal-approve-btn').textContent()).trim() === 'Approved');
  await page.locator('.autoship-cal-approve-btn').click();
  await page.waitForTimeout(200);
  check('hover-panel undo brings the row back', (await rowNames(page)).includes('Alpha'));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);

  // ── popout modal ──
  await page.evaluate(({ id, d }) => window.InventoryWriter.openAutoshipModal({ id, name: 'Overdue One', link: '', nextDate: d, approved: false }), { id: 'oi_overdue', d: D_OVERDUE });
  check('modal: approve checkbox enabled when a date is set', await page.locator('#autoship-approved').isEnabled());
  await page.locator('#autoship-approved').check();
  await page.locator('#autoship-save-btn').click();
  await page.waitForTimeout(200);
  check('modal approve removes the panel row', !(await rowNames(page)).includes('Overdue One'));
  await page.evaluate(({ id, d }) => window.InventoryWriter.openAutoshipModal({ id, name: 'Overdue One', link: '', nextDate: d, approved: true }), { id: 'oi_overdue', d: D_OVERDUE });
  check('modal reopens with the box ticked', await page.locator('#autoship-approved').isChecked());
  // change the date -> the box un-ticks itself (an approval is per-date)
  await page.locator('#autoship-date-trigger').click();
  await page.locator('.autoship-cal-day[data-iso]:not(.is-selected)').first().click();
  check('modal: picking a different date un-ticks approval', !(await page.locator('#autoship-approved').isChecked()));
  await page.locator('#autoship-save-btn').click();
  await page.waitForTimeout(200);
  await page.waitForTimeout(500);
  check('saving a moved date stores no approval for it',
    puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_overdue')?.autoship_approved == null,
    JSON.stringify(puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_overdue')));

  // ── Autoship "Repeats Every (months)": blank = 1, stored only when above 1 ──
  const farItem = () => puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_far');
  await page.evaluate(({ d }) => window.InventoryWriter.openAutoshipModal({ id: 'oi_far', name: 'Far Date', link: '', nextDate: d, approved: false }), { d: D_FAR });
  check('modal: the Repeats Every field starts blank (every month)', (await page.locator('#autoship-every').inputValue()) === '');
  await page.locator('#autoship-every').fill('12');
  await page.locator('#autoship-every').press('Enter');
  await page.waitForTimeout(700);
  check('modal: 12 is saved as autoship_every on the item', farItem()?.autoship_every === 12, JSON.stringify(farItem()));
  await page.evaluate(({ d }) => window.InventoryWriter.openAutoshipModal({ id: 'oi_far', name: 'Far Date', link: '', nextDate: d, every: 12, approved: false }), { d: D_FAR });
  await page.waitForTimeout(100);
  await page.locator('#autoship-every').fill('');
  await page.locator('#autoship-save-btn').click();
  await page.waitForTimeout(700);
  check('modal: clearing it goes back to every month (nothing stored)', farItem()?.autoship_every == null, JSON.stringify(farItem()));

  // Repeats Every is the merchant's interval: each later instance is dated for when the merchant ships next after the one before it
  // (that one's date + Repeats Every); blank follows the instance's own month
  const ghostDates = () => page.evaluate(() => [...document.querySelectorAll('.card[data-ghost-of="oi_ghosty"]')].map((c) => { const e = c.querySelector('.autoship-date, .autoship-date-badge'); return e && getComputedStyle(e).display !== 'none' ? e.textContent.trim() : ''; }));
  const fmtDMY = (isoStr, addM) => { const [y, m, d] = isoStr.split('-').map(Number); const x = new Date(y, m - 1 + addM, d); return (x.getMonth() + 1) + '/' + x.getDate() + '/' + String(x.getFullYear()).slice(2); };
  const setEvery = async (n) => { await page.evaluate(({ d, n }) => window.SupplementBoard.saveCardAutoship('oi_ghosty', '', d, undefined, n), { d: D_ALPHA, n }); await page.waitForTimeout(200); };
  const gdBlank = await ghostDates();
  check('no Repeats Every: the dates of the instances follow their months (1, 2, 3 months on)', gdBlank[0] === fmtDMY(D_ALPHA, 1) && gdBlank[1] === fmtDMY(D_ALPHA, 2), JSON.stringify(gdBlank.slice(0, 3)));
  await setEvery(6);
  const gd6 = await ghostDates();
  check('Repeats Every 6: the next instance is dated 6 months on (the next ship at the merchant), the one after 7 months on', gd6[0] === fmtDMY(D_ALPHA, 6) && gd6[1] === fmtDMY(D_ALPHA, 7), JSON.stringify(gd6.slice(0, 3)));
  await setEvery(1);
  const gd1 = await ghostDates();
  check('Repeats Every 1 typed in is kept, and reads the same as blank for a monthly series', gd1[0] === fmtDMY(D_ALPHA, 1) && gd1[1] === fmtDMY(D_ALPHA, 2), JSON.stringify(gd1.slice(0, 3)));
  await page.evaluate((d) => window.SupplementBoard.saveCardAutoship('oi_ghosty', '', d, undefined, null), D_ALPHA);
  await page.waitForTimeout(200);

  // ── an item with Autoship details takes its order's Autoship date (read-only) ──
  {
    const itemOf = (id) => puts[puts.length - 1]?.items.find((i) => i.order_item_id === id);
    const newD = iso(plusDays(45));
    await page.evaluate(({ d }) => window.SupplementBoard.saveShipAutoship('o_appr3', '', d), { d: newD });
    await page.waitForTimeout(700);
    check('Changing the Autoship date of the order changes the date of its items that have Autoship details', itemOf('oi_appr3')?.autoship_next_date === newD, JSON.stringify(itemOf('oi_appr3')));
    await page.evaluate(({ d }) => window.InventoryWriter.openAutoshipModal({ id: 'oi_appr3', name: 'Appr Item Three', link: 'https://example.com/x', nextDate: d, dateLocked: d, approved: false }), { d: newD });
    check('The Autoship window of the item shows that date but cannot change it', (await page.locator('#autoship-date-trigger').isDisabled()) && (await page.locator('#autoship-date-note').isVisible()));
    await page.locator('#autoship-save-btn').click();
    await page.waitForTimeout(500);
    await page.evaluate(() => window.SupplementBoard.saveCardAutoship('oi_appr3', 'https://example.com/x', '2031-01-01'));
    await page.waitForTimeout(700);
    check('...and an attempt to save another date for it is overridden by that of the order', itemOf('oi_appr3')?.autoship_next_date === newD, JSON.stringify(itemOf('oi_appr3')));
    await page.evaluate(({ d }) => window.SupplementBoard.saveShipAutoship('o_appr3', '', d), { d: D_NEXT_MID });
    await page.waitForTimeout(700);
    check('...and it follows the order back again', itemOf('oi_appr3')?.autoship_next_date === D_NEXT_MID, JSON.stringify(itemOf('oi_appr3')));
    await page.evaluate(({ d }) => window.SupplementBoard.saveCardAutoship('oi_appr3', '', d), { d: D_NEXT_MID });
  }

  // an item with Autoship details moved into another order takes that order's Autoship date
  {
    const d2 = D_FAR.slice(0, 8) + '27'; // (same month as the item's own date, so putting it back moves nothing)
    await page.evaluate(({ d }) => window.SupplementBoard.saveShipAutoship('o_appr3', '', d), { d: d2 });
    await page.evaluate(({ d }) => window.SupplementBoard.saveCardAutoship('oi_far', 'https://example.com/far', d), { d: D_FAR });
    await page.evaluate(() => {
      const card = document.querySelector('.card[data-id="oi_far"]');
      window.__farHome = { parent: card.parentElement, next: card.nextSibling };
      document.querySelector('.shipment[data-id="o_appr3"] .ship-body').appendChild(card);
      window.SupplementBoard.recalc();
    });
    const farDate = await page.evaluate(() => document.querySelector('.card[data-id="oi_far"]').dataset.autoshipNext);
    check('An item with Autoship details moved into an order with an Autoship date takes that date', farDate === d2, farDate + ' vs ' + d2);
    // put everything back
    await page.evaluate(() => { const card = document.querySelector('.card[data-id="oi_far"]'), h = window.__farHome; h.parent.insertBefore(card, h.next); });
    await page.evaluate(({ d, m }) => { window.SupplementBoard.saveCardAutoship('oi_far', '', d); window.SupplementBoard.saveShipAutoship('o_appr3', '', m); }, { d: D_FAR, m: D_NEXT_MID });
    await page.waitForTimeout(500);
  }

  // ── editing the date alone drops the approval ──
  await page.evaluate((d) => window.SupplementBoard.saveCardAutoship('oi_approved', '', d), iso(plusDays(3)));
  await page.waitForTimeout(200);
  check('editing an approved date lapses its approval', (await rowNames(page)).includes('Approved One'));

  // ── lifecycle: approve a recurring root, complete it, next date needs a FRESH approval ──
  await page.evaluate(() => window.SupplementBoard.setAutoshipApproved('card', 'oi_ghosty', true));
  await page.waitForTimeout(150);
  check('lifecycle: approved recurring root leaves the panel', !(await rowNames(page)).includes('Ghosty'));
  // the stage buttons are zero-size at this width (the Status dropdown replaces them), but both drive the same delegated 'set-stage' handler
  await page.evaluate(() => document.querySelector('.shipment[data-id="o_ghost"] [data-act="set-stage"][data-stage="ordered"]').click());
  await page.waitForTimeout(900);
  const gItems = puts[puts.length - 1].items.filter((i) => i.supplement === 'Ghosty');
  const newRoot = gItems.find((i) => !i.recur_source);
  const oldRoot = gItems.find((i) => i.recur_source);
  const nextD = new Date(now); nextD.setDate(nextD.getDate() + 2); nextD.setMonth(nextD.getMonth() + 1);
  check('lifecycle: next occurrence promoted to root with the advanced date', newRoot && newRoot.autoship_next_date === iso(nextD), JSON.stringify(newRoot));
  check('lifecycle: the advanced date is NOT pre-approved', newRoot && newRoot.autoship_approved == null, JSON.stringify(newRoot?.autoship_approved));
  const m1Names = await page.locator(`.month[data-id="${M1.month}_${M1.year}"] .month-warn .warn-name`).allTextContents();
  const m0Again = await rowNames(page);
  check('lifecycle: the fresh approval is asked for in exactly one month', m0Again.filter((n) => n === 'Ghosty').length + m1Names.filter((n) => n === 'Ghosty').length === 1, `${m0Again.join(',')} | ${m1Names.join(',')}`);
  check('lifecycle: pre-advance projected ghosts never produced rows before', oldRoot && oldRoot.autoship_approved === iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2)));

  // ── grip menus open BESIDE the grip, never over it (it's the drag handle too) ──
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  async function menuVsGrip(gripSel, how, anchorBottom) {
    const grip = page.locator(gripSel).first();
    await grip.evaluate((g, bottom) => g.scrollIntoView({ block: bottom ? 'end' : 'center', inline: 'center' }), anchorBottom);
    await page.mouse.move(5, 5); await page.waitForTimeout(300);
    if (how === 'hover') { await grip.hover(); await page.waitForSelector('.ship-ctx-menu', { timeout: 3000 }); await page.waitForTimeout(150); }
    else { await grip.click(); await page.waitForSelector('.ship-ctx-menu'); await page.waitForTimeout(150); }
    const res = await page.evaluate((sel) => {
      const g = document.querySelector(sel).getBoundingClientRect(), m = document.querySelector('.ship-ctx-menu').getBoundingClientRect();
      const cx = g.left + g.width / 2, cy = g.top + g.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return { g: { left: g.left, right: g.right, top: g.top, bottom: g.bottom }, m: { left: m.left, right: m.right, top: m.top, bottom: m.bottom }, gripOnTop: !!hit && !!hit.closest('.card-grip, .ship-grip'), inView: m.top >= 0 && m.bottom <= innerHeight && m.left >= 0 && m.right <= innerWidth };
    }, gripSel);
    await page.mouse.move(5, 5); await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    return res;
  }
  for (const [label, sel] of [['card grip', '.card[data-id="oi_alpha"] .card-grip'], ['shipment grip', '.shipment[data-id="o_a"] .ship-grip']]) {
    for (const how of ['hover', 'click']) {
      for (const bottom of [false, true]) {
        const r = await menuVsGrip(sel, how, bottom);
        check(`menu ${how}-opened from a ${label}${bottom ? ' near the bottom of the screen' : ''} does not cover the grip`, !overlaps(r.m, r.g) && r.gripOnTop && r.inView, JSON.stringify(r));
      }
    }
  }

  // ── "Move to" / "Copy to" order pickers list the month's orders alphabetically by shipment name ──
  await page.locator('.card[data-id="oi_early"] .card-grip').first().evaluate((g) => g.scrollIntoView({ block: 'center' }));
  await page.mouse.move(5, 5); await page.waitForTimeout(300);
  await page.locator('.card[data-id="oi_early"] .card-grip').first().click();
  await page.waitForSelector('.ship-ctx-menu .ship-ctx-pick');
  const pickers = await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')]
    .map((row) => ({ cap: row.querySelector('span').textContent, opts: [...row.querySelectorAll('select option')].map((o) => o.textContent) }))
    .filter((p) => p.opts[0] === 'Order')
    .map((p) => ({ cap: p.cap, names: p.opts.slice(2).map((x) => x.replace(/ \(\d+\).*$/, '')), second: p.opts[1] })));
  const alpha = (n) => [...n].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  check('both order pickers exist (Move to / Copy to) with several orders to choose from', pickers.length === 2 && pickers.every((p) => p.names.length >= 4), JSON.stringify(pickers));
  check('"New Order" is the second entry of both order pickers', pickers.every((p) => p.second === 'New Order'), JSON.stringify(pickers.map((p) => p.second)));
  check('"Move to" and "Copy to" list the orders alphabetically by shipment name', pickers.every((p) => JSON.stringify(p.names) === JSON.stringify(alpha(p.names))), JSON.stringify(pickers.map((p) => p.names)));
  check('the card\'s own order and completed orders are still left out', pickers.every((p) => !p.names.includes('Pre Auto Co') && !p.names.includes('Locked Nov')));
  // the month pickers: 18 months with the year, starting with the current month
  const monthPickers = await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')]
    .map((row) => ({ cap: row.querySelector('span').textContent, opts: [...row.querySelectorAll('select option')].map((o) => o.textContent) }))
    .filter((p) => p.opts[0] === 'Month'));
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const expectMonths = Array.from({ length: 18 }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() + i, 1); const yy = " '" + String(d.getFullYear()).slice(-2); return [MN[d.getMonth()] + yy, ...(d.getMonth() === 10 ? ['Black Friday' + yy] : []), ...(d.getMonth() === 5 ? ['Prime Day' + yy] : [])]; }).flat();
  check('"Move to" and "Copy to" month pickers list 18 months (plus Black Friday / Prime Day after Nov / Jun), current first, with the year (like Nov 26 as "Nov apostrophe 26")', monthPickers.length === 2 && monthPickers.every((p) => JSON.stringify(p.opts.slice(1)) === JSON.stringify(expectMonths)), JSON.stringify(monthPickers.map((p) => p.opts.slice(1, 4))));
  // pick the LAST one (beyond the months the board starts with): its column is created and the copy lands in it
  const lastD = new Date(now.getFullYear(), now.getMonth() + 17, 1); // (the last real month; selectOption below picks the last entry of the list)
  const lastId = MN[lastD.getMonth()] + '_' + lastD.getFullYear();
  const hadLast = await page.locator('.month[data-id="' + lastId + '"]').count();
  await page.locator('.ship-ctx-menu .ship-ctx-pick:has(option[value="17"])', { hasText: 'Copy to' }).locator('select').selectOption({ label: MN[lastD.getMonth()] + " '" + String(lastD.getFullYear()).slice(-2) });
  await page.waitForTimeout(600);
  const landed = await page.evaluate((id) => { const m = document.querySelector('.month[data-id="' + id + '"]'); return m ? [...m.querySelectorAll('.card .card-name')].map((c) => c.textContent.trim()) : null; }, lastId);
  check('a month the board did not have yet is created when picked (in calendar order), and the copy lands in it', hadLast === 0 && landed && landed.includes('Early') && await page.evaluate((id) => { const ms = [...document.querySelectorAll('#board .month')]; return ms[ms.length - 1].dataset.id === id; }, lastId), JSON.stringify({ hadLast, landed }));
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5); await page.waitForTimeout(300);

  // ── clicking an item's NAME searches for it; clicking its run-out METRICS opens it in Inventory ──
  const covered = '.card[data-id="oi_covered"]';
  await page.locator(covered).evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  await page.mouse.move(5, 5); await page.waitForTimeout(300);
  check('a tracked item\'s name is a "search for this item" link, its metrics an "open in Inventory" link', await page.evaluate((q) => {
    const c = document.querySelector(q);
    return c.querySelector('.card-name').dataset.act === 'search-item' && c.querySelector('.proj .pv').dataset.act === 'open-inv-item';
  }, covered));
  await page.locator(covered + ' .card-name').click();
  await page.waitForTimeout(500);
  const searched = await page.evaluate(() => ({
    box: document.getElementById('global-search-input').value,
    shown: [...document.querySelectorAll('#board .card')].filter((c) => c.offsetParent !== null).map((c) => c.querySelector('.card-name').textContent.trim()),
  }));
  check('clicking the name puts it in the Search bar', searched.box === 'Covered', searched.box);
  check('…and filters the board to that item', searched.shown.length > 0 && searched.shown.every((n) => /covered/i.test(n)), searched.shown.join(', '));
  check('…without opening Inventory', !(await page.locator('#inv-filter-item').isVisible()));
  const monthIdOfM2 = M2.month + '_' + M2.year;
  // search for something that only exists in a FUTURE month: that month becomes the leftmost one in view
  await page.locator('#global-search-input').fill('Later Placement');
  await page.waitForTimeout(500);
  const farAway = await page.evaluate(() => [...document.querySelectorAll('#board .month')].find((m) => m.offsetParent !== null).dataset.id);
  const farRectOf = () => page.evaluate((id) => { const r = document.querySelector('#board .month[data-id="' + id + '"]').getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top) }; }, farAway);
  const farBefore = await farRectOf();
  await page.locator('#global-search-clear').click();
  await page.waitForTimeout(700);
  const farAfter = await farRectOf();
  const atRoot = await page.evaluate(() => { const s = document.getElementById('tab-board').getBoundingClientRect(); const fe = [...document.querySelectorAll('#board .month')].find((m) => m.offsetParent !== null); const f = fe.getBoundingClientRect(); return { first: fe.dataset.id, dx: Math.round(f.left - s.left), dy: Math.round(f.top - s.top) }; });
  check('clearing a search keeps the month you were focused on exactly where it is (no jump back to the first month), the others appear around it', farAway === monthIdOfM2 && atRoot.first !== farAway && Math.abs(farAfter.l - farBefore.l) <= 2 && Math.abs(farAfter.t - farBefore.t) <= 2, JSON.stringify({ farAway, farBefore, farAfter, atRoot }));
  check('clearing the search brings every item back', (await page.evaluate(() => [...document.querySelectorAll('#board .card')].filter((c) => c.offsetParent !== null).length)) > 3);

  // ── filtering must not confuse which month is "current", and the board scrolls sideways on a held middle button ──
  await page.evaluate(() => { const i = document.getElementById('global-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('tab-board').scrollTo({ left: 0, top: 0, behavior: 'instant' }); }); // (back to the start, so filtering has somewhere to glide from)
  await page.waitForTimeout(500);
  const glide = await page.evaluate(() => {
    const i = document.getElementById('global-search-input');
    i.value = 'Later Placement'; i.dispatchEvent(new Event('input', { bubbles: true }));
    const n = document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.classList && a.effect.target.classList.contains('month')).length;
    return n;
  });
  check('filtering animates the month columns into their new places (a glide, not a jump)', glide >= 1, String(glide));
  await page.waitForTimeout(500);
  const unfilter = await page.evaluate(() => {
    document.getElementById('global-search-clear').click();
    return { fresh: document.querySelectorAll('#board .sb-fresh').length, monthAnims: document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.classList && a.effect.target.classList.contains('month')).length };
  });
  check('clearing the filter fades the months and orders it brings back', unfilter.monthAnims >= 1 && unfilter.fresh >= 1, JSON.stringify(unfilter));
  await page.waitForTimeout(700);
  const settled = await page.evaluate(() => ({ fresh: document.querySelectorAll('#board .sb-fresh').length, transforms: [...document.querySelectorAll('#board > .month')].filter((m) => m.offsetParent).every((m) => getComputedStyle(m).transform === 'none'), running: document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#board')).length }));
  check('…and everything settles: no leftover fade class, no stuck transform', settled.fresh === 0 && settled.transforms && settled.running === 0, JSON.stringify(settled));
  await page.locator('#global-search-input').fill('Later Placement');
  await page.waitForTimeout(500);
  const curWhileFiltered = await page.evaluate(() => ({ cur: document.querySelector('.month-strip-cell.is-current')?.dataset.monthId, shown: [...document.querySelectorAll('#board > .month')].filter((m) => m.offsetParent).map((m) => m.dataset.id) }));
  check('while filtered, the "current" month is one that is actually shown', curWhileFiltered.shown.length > 0 && curWhileFiltered.shown.includes(curWhileFiltered.cur), JSON.stringify(curWhileFiltered));
  await page.locator('#global-search-clear').click();
  await page.waitForTimeout(400);
  const tbLeft = () => page.evaluate(() => Math.round(document.getElementById('tab-board').scrollLeft));
  await page.evaluate(() => document.getElementById('tab-board').scrollTo(0, 0));
  await page.mouse.move(700, 600);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(1000, 600, { steps: 6 });
  await page.waitForTimeout(500);
  const heldRight = await tbLeft();
  const ownScroll = await page.evaluate(() => document.body.classList.contains('mid-scrolling'));
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(150);
  const afterRelease = await tbLeft();
  await page.waitForTimeout(300);
  check("holding the middle button and moving right scrolls the board sideways (by the board's own autoscroll)", heldRight > 200 && ownScroll, JSON.stringify({ heldRight, ownScroll }));
  check('…and releasing it stops', (await tbLeft()) === afterRelease && afterRelease - heldRight < 400, JSON.stringify({ heldRight, afterRelease, later: await tbLeft() }));
  await page.mouse.move(700, 600);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(400, 600, { steps: 6 });
  await page.waitForTimeout(500);
  await page.mouse.up({ button: 'middle' });
  check('…and moving left scrolls back', (await tbLeft()) < afterRelease - 100, JSON.stringify({ afterRelease, now: await tbLeft() }));
  await page.mouse.move(700, 600);
  await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' }); // a plain click: keeps going
  await page.mouse.move(1000, 600, { steps: 6 });
  const click0 = await tbLeft();
  await page.waitForTimeout(500);
  const click1 = await tbLeft();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const click2 = await tbLeft();
  await page.waitForTimeout(300);
  check('a plain middle click starts autoscroll that runs until Escape', click1 > click0 + 100 && (await tbLeft()) === click2, JSON.stringify({ click0, click1, click2, later: await tbLeft() }));
  check('…and the board shows no stuck autoscroll cursor afterwards', !(await page.evaluate(() => document.body.classList.contains('mid-scrolling'))));
  await page.evaluate(() => document.getElementById('tab-board').scrollTo(0, 0));
  await page.locator(covered).evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  await page.locator(covered + ' .proj .pv').click();
  await page.waitForSelector('#inv-filter-item', { state: 'visible' });
  await page.waitForTimeout(300);
  check('clicking the run-out metrics opens the item in Inventory', (await page.locator('#inv-filter-item').inputValue()) === 'Covered');
  check('…and leaves the board\'s Search bar alone', (await page.locator('#global-search-input').inputValue()) === '');
  await page.locator('#inv-filter-item').fill(''); // leave the Inventory filter clear for the checks after this
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(200);

  // ── changing an item's Autoship date to a DIFFERENT month moves it to that month ──
  const monthIdOf = (m) => m.month + '_' + m.year;
  const inMonth = (id) => page.evaluate((i) => { const c = document.querySelector('.card[data-id="' + i + '"]'); const m = c.closest('.month'); const s = c.closest('.shipment'); return { month: m.dataset.id, ship: s ? s.querySelector('.ship-name').textContent.trim() : null }; }, id);
  const setDate = async (id, d) => { await page.evaluate(({ id, d }) => window.SupplementBoard.saveCardAutoship(id, '', d), { id, d }); await page.waitForTimeout(150); };
  const day = (m, n) => iso(new Date(m.start.getFullYear(), m.start.getMonth(), n));
  check('move setup: the loose test item starts in next month', (await inMonth('oi_far')).month === monthIdOf(M1));
  await setDate('oi_far', day(M3, 25)); // same month as before (the original date was the 20th of that month)
  check('Autoship: a new date in the SAME month leaves the item where it is', (await inMonth('oi_far')).month === monthIdOf(M1));
  await setDate('oi_far', day(M2, 12));
  check('Autoship: a date in a DIFFERENT month moves the item to that month', (await inMonth('oi_far')).month === monthIdOf(M2), JSON.stringify(await inMonth('oi_far')));
  await page.waitForTimeout(700);
  check('…and the move is saved', puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_far')?.month === M2.month, JSON.stringify(puts[puts.length - 1]?.items.find((i) => i.order_item_id === 'oi_far')));
  await setDate('oi_far', day(M2, 14));
  check('Autoship: another date in that same month stays put', (await inMonth('oi_far')).month === monthIdOf(M2));
  await setDate('oi_far', '');
  check('Autoship: clearing the date does not move it', (await inMonth('oi_far')).month === monthIdOf(M2));
  await setDate('oi_far', day(M1, 20));
  check('Autoship: setting a date where there was none does not move it', (await inMonth('oi_far')).month === monthIdOf(M2));
  await setDate('oi_far', day(M0, 9));
  check('Autoship: an EARLIER month works too', (await inMonth('oi_far')).month === monthIdOf(M0));
  await setDate('oi_far', iso(new Date(M0.year - 5, 0, 5)));
  check('Autoship: a month that is not on the board leaves it where it is', (await inMonth('oi_far')).month === monthIdOf(M0));
  await setDate('oi_far', day(M3, 20));
  // inside an order: it follows into the same-named order of the target month
  check('move setup: an item inside "Alpha Shop" in this month', JSON.stringify(await inMonth('oi_nextmid')) === JSON.stringify({ month: monthIdOf(M0), ship: 'Alpha Shop' }));
  await setDate('oi_nextmid', day(M2, 9));
  const mvShip = await inMonth('oi_nextmid');
  check('Autoship: an item in an order moves into an order of the SAME NAME in the target month', mvShip.month === monthIdOf(M2) && mvShip.ship === 'Alpha Shop', JSON.stringify(mvShip));
  await setDate('oi_nextmid', day(M0, 11));
  check('Autoship: …and can be moved back into the original order', JSON.stringify(await inMonth('oi_nextmid')) === JSON.stringify({ month: monthIdOf(M0), ship: 'Alpha Shop' }), JSON.stringify(await inMonth('oi_nextmid')));
  // an item in a placed (locked) order never moves
  await setDate('oi_locked', day(M2, 9));
  check('Autoship: an item in a placed (Ordered) order stays in its order', (await inMonth('oi_locked')).month === monthIdOf(M0));
  await setDate('oi_locked', D_LOCKED);
  // a completed (Ordered) order stays in its section but its fields are editable, un-dimmed, like an open order's
  {
    const lc = '.card[data-id="oi_locked"]';
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_locked"]').classList.remove('is-collapsed')); // completed orders start collapsed to their header
    const st = await page.evaluate((sel) => {
      const c = document.querySelector(sel);
      const q = (s) => c.querySelector(s);
      return {
        locked: !!c.closest('.shipment.is-locked'),
        disabled: ['input[data-field="price"]', 'input[data-field="qty"]', '.recur-ctl-n', '.incl-toggle'].map((s) => q(s).disabled),
        opacity: ['input[data-field="price"]', 'input[data-field="qty"]', '.incl-toggle'].map((s) => getComputedStyle(q(s)).opacity),
      };
    }, lc);
    check('completed order: still in its (locked) section, but Price / Qty / ev / include are enabled and not dimmed', st.locked && st.disabled.every((d) => !d) && st.opacity.every((o) => o === '1'), JSON.stringify(st));
    const spentBefore = await page.locator('.month[data-id="' + monthIdOf(M0) + '"] .spentv').first().textContent();
    await page.locator(lc + ' input[data-field="price"]').fill('25');
    await page.locator(lc + ' input[data-field="qty"]').fill('2');
    await page.waitForTimeout(300);
    const after = await page.evaluate((sel) => document.querySelector(sel).querySelector('.ototal .amt').textContent, lc);
    const spentAfter = await page.locator('.month[data-id="' + monthIdOf(M0) + '"] .spentv').first().textContent();
    check('completed order: editing Price / Qty updates the line total ($50) and still counts toward Spent', parseFloat(after.replace(/[^0-9.-]/g, '')) === 50 && spentAfter !== spentBefore, JSON.stringify({ after, spentBefore, spentAfter }));
    check('completed order: it stays locked (still in its section) after the edit', await page.evaluate((sel) => !!document.querySelector(sel).closest('.shipment.is-locked'), lc));
    const grips = await page.evaluate(() => {
      const ship = document.querySelector('.shipment[data-id="o_locked"]');
      const list = ship.parentElement, body = ship.querySelector(':scope > .ship-body');
      const shipGrip = ship.querySelector(':scope > .ship-head > .ship-grip'), cardGrip = ship.querySelector('.card-grip');
      return {
        opacity: [shipGrip, cardGrip].map((g) => getComputedStyle(g).opacity),
        cursor: [shipGrip, cardGrip].map((g) => getComputedStyle(g).cursor),
        bodyDisabled: window.Sortable.get(body).option('disabled'),
        monthFilterBlocks: window.Sortable.get(list).options.filter({ target: shipGrip }),
      };
    });
    check('completed order: the drag handles look normal (not dimmed) and are live, same as any open order', grips.opacity.every((o) => o === '1') && grips.bodyDisabled === false && grips.monthFilterBlocks === false && grips.cursor.every((c) => c !== 'default'), JSON.stringify(grips));
    await page.locator(lc + ' input[data-field="price"]').fill('10');
    await page.locator(lc + ' input[data-field="qty"]').fill('1');
    await page.waitForTimeout(300);
  }
  // ── "New Order" in the card menu's Move to / Copy to Order: a sibling order (same name / status / notes) + the move or copy into it ──
  {
    // saves go nowhere: this page must not change the shared mock (the main page would show its "data changed on another device" banner)
    const { ctx: nctx, page } = await openBoard({ width: 1400, height: 900 }, (c) => c.route((u) => new URL(u).pathname === '/api/orders', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, updated_at: 'x', prev_updated_at: 'x' }) }))));
    const mid = monthIdOf(M0);
    // notes on a completed order are shown and editable
    const lockedNotes = await page.evaluate(() => { const n = document.querySelector('.shipment[data-id="o_locked"] > .ship-head > .ship-notes'); const cs = getComputedStyle(n); return { display: cs.display, editable: n.isContentEditable, w: Math.round(n.getBoundingClientRect().width) }; });
    check('completed order: its Notes field is shown and editable (not hidden / disabled)', lockedNotes.display !== 'none' && lockedNotes.editable && lockedNotes.w > 20, JSON.stringify(lockedNotes));
    // a collapsed completed order lists its item names under the header; opening it hides the list
    const names = () => page.evaluate(() => { const s = document.querySelector('.shipment[data-id="o_locked"]'); const n = s.querySelector(':scope > .ship-head > .ship-names'); return { collapsed: s.classList.contains('is-collapsed'), shown: getComputedStyle(n).display !== 'none', text: n.textContent }; });
    const n0 = await names();
    check('collapsed completed order: the item names are listed under the header (comma-separated)', n0.collapsed && n0.shown && n0.text === 'Locked One', JSON.stringify(n0));
    const geo = await page.evaluate(() => {
      const s = document.querySelector('.shipment[data-id="o_locked"]');
      const box = s.querySelector(':scope > .ship-head > .ship-names'), st = s.querySelector(':scope > .ship-head > .ship-stage-select'), amt = s.querySelector('.ship-total .amt');
      const full = box.textContent;
      const r = () => box.getBoundingClientRect();
      const base = { afterStatus: r().left >= st.getBoundingClientRect().right - 1, beforeTotal: r().right <= amt.getBoundingClientRect().left + 1, sameRow: Math.abs((r().top + r().height / 2) - (st.getBoundingClientRect().top + st.getBoundingClientRect().height / 2)) < 10 };
      box.textContent = 'Whey, Pumpkin Seed Meal, Clove, ' + 'Another Long Supplement Name, '.repeat(12); // overflows the room it has
      const over = { cut: box.scrollWidth > box.clientWidth, ellipsis: getComputedStyle(box).textOverflow === 'ellipsis', stillBeforeTotal: r().right <= amt.getBoundingClientRect().left + 1 };
      box.textContent = full;
      return { ...base, over, preemptHidden: getComputedStyle(s.querySelector(':scope > .ship-head > .ship-preempt')).display === 'none' };
    });
    check('completed order: the item names sit in the header, right of the Status and before the $ total', geo.afterStatus && geo.beforeTotal && geo.sameRow, JSON.stringify(geo));
    check('…and a long list is cut off with an ellipsis before it reaches the total', geo.over.cut && geo.over.ellipsis && geo.over.stillBeforeTotal, JSON.stringify(geo.over));
    check('completed order: the Preemptive button is not shown', geo.preemptHidden);
    check('…while an open order still has it', await page.evaluate(() => getComputedStyle(document.querySelector('.shipment:not(.is-locked) > .ship-head > .ship-preempt')).display !== 'none'));
    await page.locator('.shipment[data-id="o_locked"] > .ship-head > .ship-names').click(); await page.waitForTimeout(200);
    const n1 = await names();
    check('clicking the name list expands the order and hides the list', !n1.collapsed && !n1.shown, JSON.stringify(n1));
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_locked"] .scount').click()); await page.waitForTimeout(200);
    const n2 = await names();
    check('collapsing again (the count pill) shows the list again', n2.collapsed && n2.shown, JSON.stringify(n2));
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_locked"] .scount').click()); await page.waitForTimeout(200);
    check('…and expanding with the count pill hides it too', !(await names()).shown);
    await page.evaluate(() => document.querySelector('.shipment[data-id="o_locked"] .scount').click()); await page.waitForTimeout(200); // back to collapsed
    // Receive: only orders with a Status
    await page.locator('#recv-btn').click(); await page.waitForTimeout(500);
    const rv = await page.evaluate(() => {
      const shown = [...document.querySelectorAll('.shipment:not(.search-hide)')].filter((s) => !s.closest('.search-hide'));
      return {
        active: document.getElementById('recv-btn').classList.contains('active'),
        ships: shown.length,
        allStatus: shown.every((s) => s.classList.contains('is-locked') || s.classList.contains('is-approved')),
        looseShown: [...document.querySelectorAll('.month-list > .card:not(.search-hide)')].length,
        warnRows: [...document.querySelectorAll('.warn-row')].filter((r) => r.offsetParent).length,
      };
    });
    check('Receive filter: only orders with a Status stay (loose items and Needs Attention rows go)', rv.active && rv.ships > 0 && rv.allStatus && rv.looseShown === 0 && rv.warnRows === 0, JSON.stringify(rv));
    await page.locator('#warn-only-btn').click(); await page.waitForTimeout(300);
    check('Receive and Attention are exclusive', await page.evaluate(() => !document.getElementById('recv-btn').classList.contains('active') && document.getElementById('warn-only-btn').classList.contains('active')));
    await page.locator('#recv-btn').click(); await page.waitForTimeout(300);
    await page.locator('#recv-btn').click(); await page.waitForTimeout(400);
    check('Receive filter: clicking again turns it off and every order is back', await page.evaluate(() => !document.getElementById('recv-btn').classList.contains('active') && document.querySelectorAll('.shipment.search-hide').length === 0));
    // phone: Receive is a second round button above Inventory; Autoship / Attention fold into one Filters menu
    await page.setViewportSize({ width: 420, height: 900 }); await page.waitForTimeout(300);
    const ph = await page.evaluate(() => { const r = document.getElementById('recv-fab-btn').getBoundingClientRect(), i = document.getElementById('inv-fab-btn').getBoundingClientRect(); const vis = (id) => getComputedStyle(document.getElementById(id)).display !== 'none'; return { recvAboveInv: r.bottom <= i.top + 1 && Math.abs((r.left + r.width / 2) - (i.left + i.width / 2)) < 2 && r.width > 40, headerRecvHidden: !vis('recv-btn'), filters: vis('filters-btn'), autoship: vis('inv-autoship-btn'), attention: vis('warn-only-btn') }; });
    check('phone: Receive is a round button directly above Inventory; the header buttons Receive / Autoship / Attention are hidden', ph.recvAboveInv && ph.headerRecvHidden && !ph.autoship && !ph.attention, JSON.stringify(ph));
    check('phone: one "Filters" button takes Autoship\'s place in the top bar', ph.filters);
    await page.locator('#filters-btn').click(); await page.waitForTimeout(200);
    const menuItems = await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent));
    check('phone: the Filters menu offers Autoship and Needs Attention', JSON.stringify(menuItems) === JSON.stringify(['Autoship', 'Needs Attention']), JSON.stringify(menuItems));
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Needs Attention' }).click(); await page.waitForTimeout(500);
    check('phone: choosing Needs Attention applies that filter, closes the menu, and lights up Filters', await page.evaluate(() => document.getElementById('warn-only-btn').classList.contains('active') && document.getElementById('filters-btn').classList.contains('active') && !document.querySelector('.ship-ctx-menu')));
    await page.locator('#filters-btn').click(); await page.waitForTimeout(200);
    check('phone: the menu marks the filter that is on', await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item.ctx-active')].map((e) => e.textContent).join() === 'Needs Attention'));
    await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Needs Attention' }).click(); await page.waitForTimeout(400);
    check('phone: choosing it again turns it off', await page.evaluate(() => !document.getElementById('warn-only-btn').classList.contains('active') && !document.getElementById('filters-btn').classList.contains('active')));
    await page.setViewportSize({ width: 1400, height: 900 }); await page.waitForTimeout(300);
    const shipsNamed = () => page.evaluate(({ mid, name }) => [...document.querySelectorAll('.month[data-id="' + mid + '"] > .month-list > .shipment')]
      .filter((s) => s.querySelector('.ship-name').textContent.trim() === name)
      .map((s) => ({ id: s.dataset.id, locked: s.classList.contains('is-locked'), stage: s.querySelector(':scope > .ship-head > .ship-stage-select').textContent.trim(), notes: s.querySelector(':scope > .ship-head > .ship-notes').textContent, cards: [...s.querySelectorAll(':scope > .ship-body > .card .card-name')].map((n) => n.textContent.trim()) })), { mid, name: 'Locked Co' });
    await page.evaluate(() => { const n = document.querySelector('.shipment[data-id="o_locked"] > .ship-head > .ship-notes'); n.textContent = 'part one'; n.dispatchEvent(new Event('input', { bubbles: true })); });
    const openMenu = async () => {
      await page.evaluate(() => document.querySelector('.card[data-id="oi_locked"] [data-act="open-card-menu"]').click());
      await page.waitForSelector('.ship-ctx-menu');
    };
    const orderOpts = await (async () => { await openMenu(); const o = await page.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].filter((r) => /New Order/.test(r.textContent)).map((r) => [...r.querySelectorAll('option')].slice(0, 2).map((x) => x.textContent)));
      await page.keyboard.press('Escape'); await page.mouse.click(5, 5); await page.waitForTimeout(200); return o; })();
    check('Move to / Copy to Order: "New Order" is the second entry, under the default "Order"', orderOpts.length === 2 && orderOpts.every((o) => o[0] === 'Order' && o[1] === 'New Order'), JSON.stringify(orderOpts));
    const before = await shipsNamed();
    await openMenu();
    await page.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'New Order' }).last().locator('select').selectOption({ label: 'New Order' }); // Copy to > New Order
    await page.waitForTimeout(500);
    const afterCopy = await shipsNamed();
    const created = afterCopy.find((s) => !before.some((b) => b.id === s.id));
    check('Copy to > New Order: a new order with the same name, status (Ordered) and notes appears, holding a copy of the item', afterCopy.length === before.length + 1 && created && created.locked && created.stage === 'Ordered' && created.notes === 'part one' && created.cards.includes('Locked One'), JSON.stringify({ before, afterCopy }));
    check('…and the original keeps its item', afterCopy.find((s) => s.id === 'o_locked').cards.includes('Locked One'));
    // the new order's name (the source's, as a default) opens in edit mode: focused, all of it selected, so typing replaces it
    const editing = await page.evaluate((id) => { const n = document.querySelector('.shipment[data-id="' + id + '"] .ship-name'), sel = window.getSelection(); return { ce: n.getAttribute('contenteditable'), focused: document.activeElement === n, all: sel.toString() === n.textContent && n.textContent.length > 0, text: n.textContent }; }, created.id);
    check('Copy to > New Order: the name of the new order opens in edit mode, focused, with all of it selected', editing.ce === 'true' && editing.focused && editing.all, JSON.stringify(editing));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    check('…Enter keeps the name as it was and leaves edit mode', (await page.evaluate((id) => { const n = document.querySelector('.shipment[data-id="' + id + '"] .ship-name'); return n.getAttribute('contenteditable') + '|' + n.textContent; }, created.id)) === 'null|' + editing.text);
    await openMenu();
    await page.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'New Order' }).first().locator('select').selectOption({ label: 'New Order' }); // Move to > New Order
    await page.waitForTimeout(500);
    const afterMove = await shipsNamed();
    const moved = afterMove.find((s) => !afterCopy.some((b) => b.id === s.id));
    check('Move to > New Order: another sibling order takes the item, and the original no longer has it', afterMove.length === afterCopy.length + 1 && moved && moved.stage === 'Ordered' && moved.cards.includes('Locked One') && !afterMove.find((s) => s.id === 'o_locked').cards.includes('Locked One'), JSON.stringify(afterMove));
    check('…each completed sibling is its own order (own id), independently receivable', new Set(afterMove.map((s) => s.id)).size === afterMove.length);
    // typing straight away replaces the name; Enter saves it as plain text again
    await page.keyboard.type('Renamed Right Away');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    check('Move to > New Order: typing right away renames it (Enter saves; it is plain text again)', (await page.evaluate((id) => { const n = document.querySelector('.shipment[data-id="' + id + '"] .ship-name'); return n.getAttribute('contenteditable') + '|' + n.textContent; }, moved.id)) === 'null|Renamed Right Away');
    await nctx.close();
  }


  // ── at 0 left to act on, the whole panel goes away ──
  for (let i = 0; i < 40; i++) {
    const b = panel(page).locator('[data-act="warn-approve"], [data-act="warn-ignore"]').first();
    if (!(await b.count())) break;
    await b.click(); await page.waitForTimeout(80);
  }
  check('with 0 items left the entire panel (title and box) is gone', (await panel(page).count()) === 0 && (await panelHead(page).count()) === 0);
  dismissed.clear(); // the mock server's ignore list, so the mobile pass below starts clean

  // ── Inventory table: editing On Hand re-patches the row; "Lasts For" must stay a month figure ──
  await page.locator('#inv-search-link').click();
  await page.waitForSelector('#inv-body tr[data-key="runner"]');
  const lasts = () => page.locator('#inv-body tr[data-key="runner"] .inv-dpb').textContent();
  check('Lasts For starts as a month figure (#.#m)', /^\d+\.\dm$/.test((await lasts()).trim()), await lasts());
  const visRows = () => page.evaluate(() => [...document.querySelectorAll('#inv-body tr[data-key]')].filter((tr) => tr.style.display !== 'none').map((tr) => ({ key: tr.dataset.key, name: tr.querySelector('.inv-name').textContent.trim(), ro: tr.querySelectorAll('td')[1].textContent })));
  const visCards = () => page.evaluate(() => [...document.querySelectorAll('#inv-cards .inv-card[data-key]')].filter((c) => c.style.display !== 'none').map((c) => ({ name: c.querySelector('.inv-card-name').textContent.trim(), ro: c.querySelector('.inv-card-runout').textContent })));
  const roDays = (txt) => { const m = /\((\d+)d\)/.exec(txt); return m ? Number(m[1]) : (/EMPTY/.test(txt) ? -1 : 1e9); };
  await page.locator('#inv-soon-btn').click();
  const soonRows = await visRows(), soonCards = await visCards();
  const inOrder = (rows) => rows.every((r, i) => i === 0 || roDays(rows[i - 1].ro) <= roDays(r.ro));
  const soonNames = (rows) => rows.map((r) => r.name);
  check('"Soon" lists items by run-out date (soonest first), not alphabetically', soonRows.length >= 4 && inOrder(soonRows) && soonNames(soonRows).indexOf('Runner') >= 0 && soonNames(soonRows).indexOf('Runner') < soonNames(soonRows).indexOf('Next Runner'), JSON.stringify(soonRows.map((r) => [r.name, roDays(r.ro)])));
  check('…and so do the mobile cards', soonCards.length === soonRows.length && inOrder(soonCards) && soonNames(soonCards).join() === soonNames(soonRows).join(), JSON.stringify(soonNames(soonCards)));
  await page.locator('#inv-soon-btn').click();
  const allKeys = (await visRows()).map((r) => r.key);
  check('switching "Soon" off restores the alphabetical list', allKeys.length > soonRows.length && allKeys.every((k, i) => i === 0 || allKeys[i - 1] <= k), allKeys.join());
  await page.locator('#inv-body tr[data-key="runner"] .inv-onhand').click();
  await page.locator('#inv-body tr[data-key="runner"] input.inv-edit-input').fill('30');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const todayMD = `${now.getMonth() + 1}/${now.getDate()}`;
  check('after editing On Hand, Lasts For is still a month figure (not the reset date)', /^\d+\.\dm$/.test((await lasts()).trim()), await lasts());
  check('…and Last Reset got the date instead', (await page.locator('#inv-body tr[data-key="runner"] .inv-reset').textContent()).trim() === todayMD);
  // ── New Item dialog: Daily Dose evaluates formulas like the table's own Dose / Day edit ──
  {
    const itemPosts = [];
    await page.route('**/api/inventory-items', async (route) => {
      const rq = route.request();
      if (rq.method() === 'POST') { itemPosts.push(JSON.parse(rq.postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, id: 99 }) }); }
      // GET: the catalog plus whatever was just added (the mock server has no memory of POSTs)
      const base = await (await route.fetch()).json();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([...base, ...itemPosts.map((p, i) => ({ id: 100 + i, name: p.name, bottle_size: p.bottle_size, daily_dose: p.daily_dose }))]) });
    });
    await page.locator('#inv-filter-item').fill('Brand New Thing');
    await page.locator('#inv-add-row .inv-add-cell').click();
    await page.waitForSelector('#snm-dose', { state: 'visible' }); await page.waitForTimeout(200); // the dialog refocuses its Name box ~50ms after opening
    check('Daily Dose accepts typed math (a text field, not a number spinner)', (await page.locator('#snm-dose').getAttribute('type')) === 'text');
    await page.locator('#snm-dose').fill('2*3');
    await page.locator('#snm-confirm-btn').click();
    await page.waitForTimeout(500);
    check('Daily Dose "2*3" is saved as 6', itemPosts.length === 1 && itemPosts[0].daily_dose === 6, JSON.stringify(itemPosts));
    await page.locator('#inv-filter-item').fill('Another New Thing');
    await page.locator('#inv-add-row .inv-add-cell').click();
    await page.waitForSelector('#snm-dose', { state: 'visible' }); await page.waitForTimeout(200); // the dialog refocuses its Name box ~50ms after opening
    await page.locator('#snm-dose').fill('3*');
    await page.locator('#snm-confirm-btn').click();
    await page.waitForTimeout(400);
    check('a Daily Dose that is not a valid formula keeps the dialog open and saves nothing', itemPosts.length === 1 && await page.locator('#snm-dose').isVisible());
    await page.locator('#snm-dose').fill('1.5+1');
    await page.locator('#snm-confirm-btn').click();
    await page.waitForTimeout(500);
    check('Daily Dose "1.5+1" is saved as 2.5', itemPosts.length === 2 && itemPosts[1].daily_dose === 2.5, JSON.stringify(itemPosts));
    // On Hand: blank = one full bottle (as before); typed = that many caps (formulas work)
    const logPosts = [];
    await page.route('**/api/inventory', async (route) => {
      const rq = route.request();
      if (rq.method() === 'POST') { logPosts.push(JSON.parse(rq.postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); }
      return route.fallback();
    });
    const addNew = async (name, fields) => {
      await page.locator('#inv-filter-item').fill(name);
      await page.locator('#inv-add-row .inv-add-cell').click();
      await page.waitForSelector('#snm-dose', { state: 'visible' }); await page.waitForTimeout(200); // the dialog refocuses its Name box ~50ms after opening
      for (const [id, v] of Object.entries(fields)) await page.locator('#' + id).fill(v);
    };
    // Enter in the search box with no matching item opens the same dialog as the "+ Add" link
    await page.locator('#inv-filter-item').fill('Zzz Nothing Matches');
    await page.locator('#inv-filter-item').press('Enter');
    await page.waitForSelector('#snm-name', { state: 'visible' });
    check('Enter with no matching item opens the New Item dialog, pre-filled with the search', (await page.locator('#snm-name').inputValue()) === 'Zzz Nothing Matches' && (await page.locator('#snm-title').textContent()) === 'Add New Item');
    await page.waitForTimeout(200);
    await page.locator('#snm-cancel-btn').click();
    await page.waitForTimeout(200);
    await page.locator('#inv-filter-item').fill('Runner'); // matches existing items
    await page.locator('#inv-filter-item').press('Enter');
    await page.waitForTimeout(300);
    check('Enter while items still match does not open the dialog', !(await page.locator('#snm-name').isVisible()));
    await page.locator('#inv-filter-item').fill('');
    await page.locator('#inv-filter-item').press('Enter');
    await page.waitForTimeout(300);
    check('Enter on an empty search does nothing', !(await page.locator('#snm-name').isVisible()));
    check('the New Item dialog has an On Hand field', (await page.locator('#snm-onhand').count()) === 1);
    await addNew('Stocked Thing', { 'snm-bottle': '60', 'snm-dose': '2', 'snm-onhand': '12*2' });
    const rowsAt = await page.evaluate(() => { const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left) }; }; return { name: r('snm-name'), bottle: r('snm-bottle'), dose: r('snm-dose'), onhand: r('snm-onhand'), annual: r('snm-annual'), off: r('snm-offcycle'), any: r('snm-anyday') }; });
    check('Add Item layout: Name, then Bottle Size / Daily Dose / On Hand across, then Annual / Off-Cycle / Anyday across', rowsAt.bottle.top === rowsAt.dose.top && rowsAt.dose.top === rowsAt.onhand.top && rowsAt.bottle.left < rowsAt.dose.left && rowsAt.dose.left < rowsAt.onhand.left && rowsAt.annual.top === rowsAt.off.top && rowsAt.off.top === rowsAt.any.top && rowsAt.annual.left < rowsAt.off.left && rowsAt.off.left < rowsAt.any.left && rowsAt.name.top < rowsAt.bottle.top && rowsAt.bottle.top < rowsAt.annual.top, JSON.stringify(rowsAt));
    await page.locator('#snm-confirm-btn').click(); await page.waitForTimeout(600);
    const stockedLog = logPosts.filter((p) => p.item === 'Stocked Thing');
    check('On Hand "12*2" is logged as 24 caps (a Reset), not a full bottle', stockedLog.length === 1 && stockedLog[0].amount === 24 && stockedLog[0].type === 'Reset', JSON.stringify(stockedLog));
    await addNew('Blank Thing', { 'snm-bottle': '60', 'snm-dose': '2' });
    await page.locator('#snm-confirm-btn').click(); await page.waitForTimeout(600);
    const blankLog = logPosts.filter((p) => p.item === 'Blank Thing');
    check('blank On Hand still assumes one full bottle (Received 60)', blankLog.length === 1 && blankLog[0].amount === 60 && blankLog[0].type === 'Received', JSON.stringify(blankLog));
    // typed math is replaced by its result when leaving the field, in all three numeric fields
    await addNew('Calc Thing', { 'snm-bottle': '30*3', 'snm-dose': '4/3', 'snm-onhand': '4/7' });
    await page.locator('#snm-name').focus(); // blur the fields
    await page.waitForTimeout(100);
    const shown = await page.evaluate(() => ({ b: document.getElementById('snm-bottle').value, d: document.getElementById('snm-dose').value, o: document.getElementById('snm-onhand').value }));
    check('leaving Bottle Size / Daily Dose / On Hand turns "30*3" / "4/3" / "4/7" into 90 / 1.33 / 0.6', shown.b === '90' && shown.d === '1.33' && shown.o === '0.6', JSON.stringify(shown));
    await page.locator('#snm-onhand').fill('18*5+1'); await page.locator('#snm-onhand').press('Enter'); await page.waitForTimeout(600);
    const calcItem = itemPosts.filter((p) => p.name === 'Calc Thing' || p.item === 'Calc Thing' || JSON.stringify(p).includes('Calc Thing'));
    const calcLog = logPosts.filter((p) => p.item === 'Calc Thing');
    check('Bottle Size formula is saved as its result; Enter also computes On Hand (91)', calcItem.length === 1 && /"bottle_size":90/.test(JSON.stringify(calcItem[0])) && calcLog.length === 1 && calcLog[0].amount === 91, JSON.stringify({ calcItem, calcLog }));
    await addNew('Bad Bottle', { 'snm-bottle': '3*', 'snm-dose': '2' });
    const postsBeforeBottle = itemPosts.length;
    await page.locator('#snm-confirm-btn').click(); await page.waitForTimeout(400);
    check('a Bottle Size that is not a valid formula keeps the dialog open and saves nothing', itemPosts.length === postsBeforeBottle && await page.locator('#snm-bottle').isVisible());
    await page.locator('#snm-cancel-btn').click();
    await addNew('Bad Thing', { 'snm-bottle': '60', 'snm-onhand': '5+' });
    const postsBefore = itemPosts.length;
    await page.locator('#snm-confirm-btn').click(); await page.waitForTimeout(400);
    check('an On Hand that is not a valid formula keeps the dialog open and saves nothing', itemPosts.length === postsBefore && await page.locator('#snm-onhand').isVisible());
    await page.locator('#snm-cancel-btn').click();
    await page.unroute('**/api/inventory');
    await page.unroute('**/api/inventory-items');
    await page.locator('#inv-filter-item').fill('');
  }
  // filters left on from an earlier visit are cleared when an item is opened from the board
  await page.locator('#inv-noorder-btn').click();
  await page.locator('#inv-soon-btn').click();
  check('(setup) No Order and Soon are both on', await page.evaluate(() => ['inv-noorder-btn', 'inv-soon-btn'].every((id) => document.getElementById(id).classList.contains('active'))));
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(500);
  const openedName = (await page.locator('.month-warn .warn-ro-link[data-act="warn-inv"]').first().getAttribute('data-wname')).trim();
  await page.locator('.month-warn .warn-ro-link[data-act="warn-inv"]').first().click();
  await page.waitForSelector('#inv-modal-ov.open'); await page.waitForTimeout(500);
  check('opening an item from the board clears the No Order / Soon filters left on earlier', await page.evaluate(() => ['inv-noorder-btn', 'inv-soon-btn'].every((id) => !document.getElementById(id).classList.contains('active'))));
  check('…so the item you clicked is actually listed', await page.evaluate((n) => [...document.querySelectorAll('#inv-body tr[data-key]')].some((tr) => tr.dataset.key === n.toLowerCase() && tr.style.display !== 'none'), openedName));
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(200);

  // ── Inventory is a round button bottom-right; Scan lives in the Inventory window; one "clear all filters" button ──
  check('desktop: Inventory is a labelled button in the header, with Receive right after it and then Autoship', await page.evaluate(() => { const b = document.querySelector('header #inv-search-link'); const r = document.getElementById('recv-btn'); return !!b && b.textContent.trim() === 'Inventory' && b.nextElementSibling === r && r.textContent.trim() === 'Receive' && r.nextElementSibling === document.getElementById('inv-autoship-btn') && b.getBoundingClientRect().width > 60 && !document.querySelector('header #inv-scan-btn'); }));
  check('desktop: the Filters menu button is hidden (Autoship and Attention show as buttons)', await page.evaluate(() => getComputedStyle(document.getElementById('filters-btn')).display === 'none' && getComputedStyle(document.getElementById('inv-autoship-btn')).display !== 'none' && getComputedStyle(document.getElementById('warn-only-btn')).display !== 'none'));
  check('desktop: the header button matches Autoship (same height, 7px radius) and the round phone button is hidden', await page.evaluate(() => { const b = document.getElementById('inv-search-link'), a = document.getElementById('inv-autoship-btn'); const rb = b.getBoundingClientRect(), ra = a.getBoundingClientRect(); return Math.abs(rb.height - ra.height) <= 1 && getComputedStyle(b).borderRadius === '7px' && getComputedStyle(document.getElementById('mob-inv-fab')).display === 'none'; }));
  check('there is no "Show Scan Button" setting any more', (await page.locator('#show-scan-toggle').count()) === 0);
  await page.locator('#inv-search-link').click();
  await page.waitForSelector('#inv-modal-ov.open');
  check('popovers ease in: the Inventory window fades/rises into place', await page.evaluate(() => getComputedStyle(document.getElementById('inv-modal-ov')).animationName === 'np-backdrop-in' && getComputedStyle(document.getElementById('tab-inventory')).animationName === 'np-pop-in'));
  await page.waitForTimeout(350); // let the entrance finish before measuring anything
  const head = await page.evaluate(() => { const sc = document.getElementById('inv-scan-btn'), cl = document.getElementById('inv-modal-close'), mr = document.getElementById('inv-merchants-btn'), st = document.getElementById('inv-stacks-btn'), a = st.getBoundingClientRect(), b = cl.getBoundingClientRect(); return { inHead: !!sc.closest('.inv-modal-head'), nextIsClose: sc.nextElementSibling === mr && mr.nextElementSibling === st && st.nextElementSibling === cl, gap: Math.round(b.left - a.right), sameRow: Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 2, visible: getComputedStyle(sc).display !== 'none' }; });
  check("Scan is in the Inventory window's top-right (then Merchants, then Payment Stacks, then the close button), always shown", head.inHead && head.nextIsClose && head.visible && head.sameRow && head.gap >= 0 && head.gap <= 16, JSON.stringify(head));
  await page.locator('#inv-scan-btn').click();
  await page.waitForTimeout(300);
  check('…and it opens the scanner over the Inventory window', await page.evaluate(() => document.getElementById('scan-overlay')?.style.display === 'flex'));
  await page.evaluate(() => document.getElementById('scan-close-btn')?.click());
  await page.waitForTimeout(200);
  const sizes = await page.evaluate(() => { const q = (s) => { const e = document.querySelector(s), r = e.getBoundingClientRect(), cs = getComputedStyle(e); return [Math.round(r.height * 10) / 10, cs.borderRadius, cs.borderTopWidth]; }; return { autoship: q('#inv-autoship-btn'), search: q('.global-search-box'), clear: q('#global-search-clear'), noorder: q('#inv-noorder-btn'), soon: q('#inv-soon-btn'), scan: q('#inv-scan-btn') }; });
  // one "x" only: the native search-field clear is gone and the button is separate, like the board's
  await page.locator('#inv-filter-item').fill('');
  const xs = await page.evaluate(() => { const inp = document.getElementById('inv-filter-item'), box = inp.closest('.inv-modal-search'), btn = document.getElementById('inv-search-clear'); const rb = btn.getBoundingClientRect(), rx = box.getBoundingClientRect(), bd = document.getElementById('global-search-clear'); return { type: inp.type, inside: box.contains(btn), right: rb.left >= rx.right - 1, sameRow: Math.abs((rb.top + rb.height / 2) - (rx.top + rx.height / 2)) < 2, h: Math.round(rb.height), w: Math.round(rb.width), radius: getComputedStyle(btn).borderRadius, boardH: Math.round(bd.getBoundingClientRect().height), boardW: Math.round(bd.getBoundingClientRect().width), boardRadius: getComputedStyle(bd).borderRadius, disabled: btn.disabled }; });
  check('Inventory search has ONE clear x: a plain text field (no native x) with a separate button right of it, sized like the board one', xs.type === 'text' && !xs.inside && xs.right && xs.sameRow && xs.h === xs.boardH && xs.w === xs.boardW && xs.radius === xs.boardRadius, JSON.stringify(xs));
  check('the x is disabled while the search is empty', xs.disabled === true);
  await page.locator('#inv-filter-item').fill('abc');
  check('…enabled once something is typed', (await page.locator('#inv-search-clear').isEnabled()));
  await page.locator('#inv-search-clear').click();
  check('…and clicking it empties the search and disables it again', (await page.locator('#inv-filter-item').inputValue()) === '' && !(await page.locator('#inv-search-clear').isEnabled()));
  check("Inventory's No Order / Soon / Scan match the board's top-row controls (30px tall, 7px radius, same border)", Object.values(sizes).every((v) => v[0] === 30 && v[1] === '7px' && v[2] === sizes.search[2]), JSON.stringify(sizes));
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(200);
  const clr = await page.evaluate(() => { const c = document.getElementById('global-search-clear'), box = document.querySelector('.global-search-box'); return { outside: !box.contains(c), right: c.getBoundingClientRect().left >= box.getBoundingClientRect().right, disabled: c.disabled, tiny: !!document.querySelector('.global-search-clear') }; });
  check('the × is its own button right of the Search bar (none inside it), disabled with no filters', clr.outside && clr.right && clr.disabled && !clr.tiny, JSON.stringify(clr));
  await page.locator('#global-search-input').fill('zzz');
  check('…enabled once a search is typed', !(await page.locator('#global-search-clear').isDisabled()));
  await page.locator('#global-search-clear').click();
  await page.waitForTimeout(300);
  check('…and clicking it clears the search and disables it again', (await page.locator('#global-search-input').inputValue()) === '' && (await page.locator('#global-search-clear').isDisabled()));
  await page.locator('#inv-autoship-btn').click();
  check('…enabled for the Autoship filter too', !(await page.locator('#global-search-clear').isDisabled()));
  await page.locator('#global-search-clear').click();
  await page.waitForTimeout(300);
  check('…which it clears', !(await page.locator('#inv-autoship-btn').evaluate((e) => e.classList.contains('active'))) && (await page.locator('#global-search-clear').isDisabled()));
  check('search box: flex is "0 1 90px"', await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.global-search-box')); return c.flexGrow === '0' && c.flexShrink === '1' && c.flexBasis === '90px'; }));

  // ── layout: header and board padding, and the text logo only from 1250px wide ──
  check('header padding is 0 16px, board padding 16px', await page.evaluate(() => { const h = getComputedStyle(document.querySelector('header')), b = getComputedStyle(document.querySelector('#tab-board .board')); return h.paddingTop === '0px' && h.paddingLeft === '16px' && h.paddingRight === '16px' && [b.paddingTop, b.paddingRight, b.paddingBottom, b.paddingLeft].every((v) => v === '16px'); }));
  const h1Shown = () => page.evaluate(() => getComputedStyle(document.querySelector('.brand h1')).display !== 'none');
  await page.setViewportSize({ width: 1250, height: 900 });
  check('the "Normal Protocol" text logo shows at 1250px', await h1Shown());
  await page.setViewportSize({ width: 1249, height: 900 });
  check('…and is hidden below 1250px (the logo mark stays)', !(await h1Shown()) && (await page.locator('.brand img').isVisible()));
  await page.setViewportSize({ width: 1400, height: 900 });
  check('…and is back on a wide screen', await h1Shown());

  // ── desktop: a month strip that does not fit scrolls sideways, with a scrollbar only while the pointer is over it ──
  await page.setViewportSize({ width: 700, height: 900 });
  await page.mouse.move(600, 600);
  await page.waitForTimeout(300);
  const stripInfo = () => page.evaluate(() => { const s = document.getElementById('month-strip'); const cs = getComputedStyle(s); return { ox: cs.overflowX, over: s.scrollWidth - s.clientWidth, left: Math.round(s.scrollLeft), hot: s.classList.contains('strip-hot'), thumb: getComputedStyle(s, '::-webkit-scrollbar-thumb').backgroundColor }; });
  const s0 = await stripInfo();
  check('month strip: scrolls sideways on desktop when the months do not all fit', s0.ox === 'auto' && s0.over > 20, JSON.stringify(s0));
  check('…and shows no scrollbar while the pointer is elsewhere', !s0.hot && ['rgba(0, 0, 0, 0)', 'transparent'].includes(s0.thumb), JSON.stringify(s0));
  const sb = await page.locator('#month-strip').boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.waitForTimeout(150);
  const s1 = await stripInfo();
  check('…and shows a thin one while the pointer is over the strip', s1.hot && !['rgba(0, 0, 0, 0)', 'transparent'].includes(s1.thumb), JSON.stringify(s1));
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(300);
  const s2 = await stripInfo();
  check('…and a plain mouse wheel over it scrolls it sideways', s2.left > 0, JSON.stringify(s2));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(150);
  const s3 = await stripInfo();
  check('…and the scrollbar hides again once the pointer leaves', !s3.hot && ['rgba(0, 0, 0, 0)', 'transparent'].includes(s3.thumb), JSON.stringify(s3));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForTimeout(200);

  // ── an Inventory item that is deleted takes its On Hand / run-out figures off the board's cards ──
  {
    const res = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.card[data-id]:not(.card--ghost):not(.card--untracked)')].filter((c) => { const o = c.querySelector('.onhand'); return o && o.textContent.trim() !== '—' && window._INV_ITEM_MAP && window._INV_ITEM_MAP[c.querySelector('.card-name').textContent.trim().toLowerCase()]; });
      if (!cards.length) return null;
      const c = cards[0], name = c.querySelector('.card-name').textContent.trim(), before = c.querySelector('.onhand').textContent.trim();
      delete window._INV_ITEM_MAP[name.toLowerCase()]; // (what deleting it from Inventory does) ...
      window.InventoryWriter.syncBoard(window._INV_LOG_ROWS || []); // ... and then the board is brought up to date
      return { name, before, after: c.querySelector('.onhand').textContent.trim(), proj: c.querySelector('.dose').textContent.trim() };
    });
    check('Deleting an item from Inventory clears its On Hand / run-out figures from the board card', !!res && res.after === '—' && res.proj === '—' && res.before !== '—', JSON.stringify(res));
  }

  // ── nothing leaks into past/other structure ──
  check('no JS errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
  }

  // ── Receive: a quantity-mode "decrement" item (blank Price, no Dose/Day) must WITHDRAW -- never preview or log an increase ──
  if (mine('receive-a-quantity-mode-decrement')) {
    const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const rp = await rc.newPage();
    const logged = [];
    const rBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_v', month: M0.month, year: M0.year, merchant: 'Visits Co', position: 1, status: 'Staged', notes: null }],
      items: [
        card('oi_visit', 'o_v', M0, 1, 1, 'Visits', { price_per_bottle: null }),   // blank Price, no dose: 1 visit CONSUMED
        card('oi_bottle', 'o_v', M0, 1, 2, 'Bottled', { price_per_bottle: 10, order_qty_bottles: 2 }), // a normal purchase of 2 bottles
      ],
    };
    const rItems = [{ id: 21, name: 'Visits', bottle_size: 3, daily_dose: 0 }, { id: 22, name: 'Bottled', bottle_size: 60, daily_dose: 1 }];
    const rLog = [{ id: 21, item: 'Visits', type: 'Reset', amount: 5, logged_on: iso(now), order_id: null }, { id: 22, item: 'Bottled', type: 'Reset', amount: 100, logged_on: iso(now), order_id: null }];
    await rp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rBody) }) : r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })));
    await rp.route('**/api/inventory-items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rItems) }));
    await rp.route((u) => new URL(u).pathname === '/api/inventory', (r) => {
      const m = r.request().method();
      if (m === 'POST') { logged.push(JSON.parse(r.request().postData() || '{}')); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
      if (m === 'GET' && !r.request().url().includes('order_id=')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rLog) });
      return r.fulfill({ status: 200, contentType: 'application/json', body: m === 'GET' ? '[]' : '{"ok":true}' });
    });
    await rp.goto(base, { waitUntil: 'load' });
    await rp.waitForSelector('.shipment[data-id="o_v"]', { state: 'attached', timeout: 15000 });
    await rp.waitForSelector('.card[data-id="oi_visit"]:not(.no-proj)', { timeout: 10000 });
    await rp.evaluate(() => document.querySelector('.shipment[data-id="o_v"] [data-act="set-stage"][data-stage="received"]').click());
    await rp.waitForSelector('#recv-confirm-body tr .rc-after', { timeout: 10000 });
    const rows = await rp.evaluate(() => Object.fromEntries([...document.querySelectorAll('#recv-confirm-body tr')].map((tr) => [tr.querySelector('.rc-name')?.textContent.trim(), tr.querySelector('.rc-after')?.textContent.split(/ +/).join(' ').trim()])));
    check('Confirm Receive: a decrement item (counted in plain units, no dose) previews a DECREASE (5 -> 4, not 5 -> 8) in its own units', (rows.Visits || '').split(' ').join('') === '4(-1)', JSON.stringify(rows));
    check('…while an ordinary purchase previews an increase in BOTTLES (2 bottles of 60 on 100 capsules: 1.7 -> 3.7 (+2), not 100 -> 220 (+120))', (rows.Bottled || '').split(' ').join('') === '3.7(+2)', JSON.stringify(rows));
    check('Confirm Receive: the table is headed Bottles (not On Hand)', (await rp.locator('.recv-confirm-table th').allTextContents()).join('|') === 'Item|Bottles', (await rp.locator('.recv-confirm-table th').allTextContents()).join('|'));
    await rp.locator('#recv-confirm-approve-btn').click();
    await rp.waitForTimeout(800);
    const rec = (n) => logged.find((l) => l.item === n && l.type === 'Received');
    check('Receive logs the decrement as a negative amount', rec('Visits')?.amount === -1, JSON.stringify(logged));
    check('…and the purchase as a positive one', rec('Bottled')?.amount === 120, JSON.stringify(logged));
    await rc.close();
  }

  // ── a month that has just ended stays on the board until its Needs Attention rows are closed out ──
  if (mine('a-month-that-has-just')) {
    const P = monthAt(-1);
    const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const pm = String(MON.indexOf(P.month) + 1).padStart(2, '0');
    const dPrev = P.year + '-' + pm + '-15';
    const pc = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const pp = await pc.newPage();
    const errs = [];
    pp.on('pageerror', (e) => errs.push(String(e)));
    const model = {
      months: [{ month: P.month, year: P.year, position: 1 }, { month: M0.month, year: M0.year, position: 2 }],
      orders: [{ order_id: 'o_p0', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null }],
      items: [card('oi_p0', 'o_p0', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 1, autoship_next_date: dPrev, autoship_link: 'https://example.com/a' })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await pp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'pt', prev_updated_at: 'pt' })));
    await pp.route('**/api/inventory-items**', (r) => jf(r, []));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.card[data-id="oi_p0"]', { state: 'attached', timeout: 15000 });
    await pp.waitForTimeout(1500);
    const pid = P.month + '_' + P.year, cid = M0.month + '_' + M0.year;
    const info = () => pp.evaluate(({ pid, cid }) => { const m = (id) => document.querySelector('.month[data-id="' + id + '"]'); return { prevShown: m(pid).style.display !== 'none', prevRows: m(pid).querySelectorAll('.warn-row').length, curRows: m(cid).querySelectorAll('.warn-row').length }; }, { pid, cid });
    let i = await info();
    check('Past month: an empty month that has just ended STAYS while it has an open Needs Attention row', i.prevShown && i.prevRows === 1, JSON.stringify(i));
    check('...and the overdue row is in that month (not moved to the current one)', i.curRows === 0, JSON.stringify(i));
    await pp.locator('.month[data-id="' + pid + '"] [data-act="warn-approve"]').first().click();
    await pp.waitForTimeout(900);
    i = await info();
    check('Past month: once everything in it is closed out the month goes away', !i.prevShown && i.prevRows === 0, JSON.stringify(i));
    check('Past month: no page errors', errs.length === 0, JSON.stringify(errs));
    await pc.close();
  }

  // ── Merge an order into another: from the order menu ("Merge into") and by dropping an order on top of another ──
  if (mine('merge-an-order-into-another')) {
    const mc = await browser.newContext({ viewport: { width: 1500, height: 1500 } });
    await mc.addInitScript(() => { try { localStorage.setItem('np_clear_empty', '0'); } catch {} });
    const mp = await mc.newPage();
    const errs = [];
    mp.on('pageerror', (e) => errs.push(String(e)));
    const O = (id, name, pos, notes, status = 'Staged') => ({ order_id: id, month: M0.month, year: M0.year, merchant: name, position: pos, status, notes });
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [O('o_m1', 'Alpha Co', 1, 'note A'), O('o_m2', 'Beta Co', 2, 'note B'), O('o_m3', 'Gamma Co', 3, null), O('o_ml', 'Locked Co', 4, null, 'Ordered'), O('o_d1', 'Delta Co', 5, 'note D'), O('o_d2', 'Eps Co', 6, null)],
      items: [
        card('mi_1a', 'o_m1', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 2 }), card('mi_1b', 'o_m1', M0, 1, 2, 'Atwo', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('mi_2a', 'o_m2', M0, 2, 1, 'Bone', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('mi_3a', 'o_m3', M0, 3, 1, 'Cone', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('mi_la', 'o_ml', M0, 4, 1, 'Lone', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('mi_d1', 'o_d1', M0, 5, 1, 'Done', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('mi_d2', 'o_d2', M0, 6, 1, 'Eone', { price_per_bottle: 10, order_qty_bottles: 1 }),
      ],
    };
    let lastAt = 'mg0', npatch = 0;
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await mp.route('**/api/orders', (r) => { if (r.request().method() === 'GET') return jf(r, model); applyPatch(model, JSON.parse(r.request().postData() || '{}')); const prev = lastAt; lastAt = 'mg' + (++npatch); return jf(r, { ok: true, updated_at: lastAt, prev_updated_at: prev }); });
    await mp.route('**/api/meta', (r) => jf(r, { updated_at: lastAt }));
    await mp.route('**/api/inventory-items**', (r) => jf(r, []));
    await mp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await mp.goto(base, { waitUntil: 'load' });
    await mp.waitForSelector('.card[data-id="mi_1a"]', { state: 'attached', timeout: 15000 });
    await mp.waitForTimeout(1500);
    const shipIds = () => mp.evaluate(() => [...document.querySelectorAll('.month-list > .shipment')].map((s) => s.dataset.id));
    const cardsOf = (sid) => mp.evaluate((sid) => [...document.querySelectorAll('.shipment[data-id="' + sid + '"] > .ship-body > .card[data-id]')].map((c) => c.dataset.id), sid);
    const notesOf = (sid) => mp.evaluate((sid) => ({ dom: document.querySelector('.shipment[data-id="' + sid + '"] > .ship-head > .ship-notes').textContent, open: document.querySelector('.shipment[data-id="' + sid + '"]').classList.contains('notes-open') }), sid);
    const openMenu = async (sid) => { await mp.evaluate((sid) => document.querySelector('.shipment[data-id="' + sid + '"] > .ship-head .ship-grip').click(), sid); await mp.waitForSelector('.ship-ctx-menu'); };
    const scountOf = (sid) => mp.evaluate((sid) => document.querySelector('.shipment[data-id="' + sid + '"] .scount').textContent, sid);
    check('Order badge: items / total quantity (2 items holding 3 bottles read "2 / 3"; one item of 1 reads "1 / 1")', (await scountOf('o_m1')) === '2 / 3' && (await scountOf('o_m2')) === '1 / 1', JSON.stringify([await scountOf('o_m1'), await scountOf('o_m2')]));
    // the menu: "Merge into" sits right under "Move to [Month]"
    await openMenu('o_m1');
    const mi = await mp.evaluate(() => { const rows = [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')]; const idx = rows.findIndex((r) => /Merge into/.test(r.textContent)); const mv = rows.findIndex((r) => /^Move to/.test(r.textContent)); const row = rows[idx]; return { idx, mv, opts: row ? [...row.querySelectorAll('option')].map((o) => o.textContent) : [], disabled: row ? row.classList.contains('ctx-disabled') : null }; });
    check('Merge into: the order menu has it right after "Move to [Month]"', mi.idx === mi.mv + 1 && mi.idx > 0, JSON.stringify(mi));
    check('...listing the month\'s other, unplaced orders only (not itself, not the Ordered one)', mi.opts[0] === 'Order' && mi.opts.length === 5 && mi.opts.every((o) => !/Alpha Co|Locked Co/.test(o)) && mi.opts.some((o) => /Beta Co/.test(o)), JSON.stringify(mi.opts));
    await mp.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Merge into' }).locator('select').selectOption({ label: mi.opts.find((o) => /Beta Co/.test(o)) });
    await mp.waitForTimeout(1200);
    let ids = await shipIds();
    check('Merge into: the source order is gone and its items are in the target, after the target\'s own', !ids.includes('o_m1') && JSON.stringify(await cardsOf('o_m2')) === JSON.stringify(['mi_2a', 'mi_1a', 'mi_1b']), JSON.stringify({ ids, c: await cardsOf('o_m2') }));
    let nt = await notesOf('o_m2');
    check('Order badge follows the merge: 3 items, 1 + 2 + 1 = 4 bottles', (await scountOf('o_m2')) === '3 / 4', await scountOf('o_m2'));
    check('...the source notes are appended to the target notes with " | "', nt.dom === 'note B | note A' && nt.open, JSON.stringify(nt));
    check('...and it is saved: the order is deleted, the items point at the target, the notes are combined', !model.orders.some((o) => o.order_id === 'o_m1') && model.items.filter((x) => x.order_id === 'o_m2').length === 3 && model.orders.find((o) => o.order_id === 'o_m2').notes === 'note B | note A', JSON.stringify({ o: model.orders.map((o) => o.order_id + ':' + o.notes) }));
    // a source with no notes leaves the target's alone; a target with no notes takes the source's
    await openMenu('o_m3');
    await mp.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Merge into' }).locator('select').selectOption({ label: (await mp.evaluate(() => [...[...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].find((r) => /Merge into/.test(r.textContent)).querySelectorAll('option')].find((o) => /^Beta Co \(\d+\) \| /.test(o.textContent)).textContent)) });
    await mp.waitForTimeout(900);
    nt = await notesOf('o_m2');
    check('Merge into: a source without notes leaves the target\'s notes as they are (no stray separator)', nt.dom === 'note B | note A' && (await cardsOf('o_m2')).length === 4, JSON.stringify(nt));
    await openMenu('o_d2');
    const dRow = await mp.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].find((r) => /Merge into/.test(r.textContent)));
    { const labels = await mp.evaluate(() => [...[...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].find((r) => /Merge into/.test(r.textContent)).querySelectorAll('option')].map((o) => o.textContent));
      check('The order pickers read "Name (qty) | $total | first three items" (| not -; ... when there are more)', labels.some((l) => /^\w[\w ]* \(\d+\) \| -?\$[\d.,]+ \| [^|]+$/.test(l)) && labels.every((l) => !/ - \$/.test(l)), JSON.stringify(labels)); }
    await mp.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Merge into' }).locator('select').selectOption({ label: await mp.evaluate(() => [...[...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].find((r) => /Merge into/.test(r.textContent)).querySelectorAll('option')].find((o) => /^Delta Co \(\d+\) \| /.test(o.textContent)).textContent) });
    await mp.waitForTimeout(900);
    nt = await notesOf('o_d1');
    check('Merge into: a target without notes (here: the source has none either) stays clean; Delta keeps its own', nt.dom === 'note D' && (await cardsOf('o_d1')).join() === 'mi_d1,mi_d2', JSON.stringify(nt));
    check('Merge into: a locked (Ordered) order cannot be merged away, and has no Merge into entry enabled', await (async () => { await openMenu('o_ml'); const d = await mp.evaluate(() => document.querySelector('.ship-ctx-menu .ship-ctx-pick.ctx-disabled') && [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick.ctx-disabled')].some((r) => /Merge into/.test(r.textContent))); await mp.keyboard.press('Escape'); await mp.mouse.click(5, 5); return d; })());

    // ── dragging an order on top of another ──
    // fresh orders to drag (the menu tests used some up): add two via the model through a reload
    model.orders.push(O('o_x1', 'Xray Co', 7, 'note X'), O('o_x2', 'Yank Co', 8, 'note Y'));
    model.items.push(card('mi_x1', 'o_x1', M0, 7, 1, 'Xone', { price_per_bottle: 10, order_qty_bottles: 1 }), card('mi_x1b', 'o_x1', M0, 7, 2, 'Xtwo', { price_per_bottle: 10, order_qty_bottles: 1 }), card('mi_x2', 'o_x2', M0, 8, 1, 'Yone', { price_per_bottle: 10, order_qty_bottles: 1 }));
    await mp.goto(base, { waitUntil: 'load' });
    await mp.waitForSelector('.card[data-id="mi_x1"]', { state: 'attached', timeout: 15000 });
    await mp.waitForTimeout(1500);
    const beforeIds = await shipIds();
    const drag = async (srcId, overCardId) => {
      const g = await mp.locator('.shipment[data-id="' + srcId + '"] > .ship-head .ship-grip').boundingBox();
      await mp.evaluate((cid) => document.querySelector('.card[data-id="' + cid + '"]').scrollIntoView({ block: 'center' }), overCardId);
      const g2 = await mp.locator('.shipment[data-id="' + srcId + '"] > .ship-head .ship-grip').boundingBox();
      const c = await mp.locator('.card[data-id="' + overCardId + '"]').boundingBox();
      await mp.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2);
      await mp.mouse.down();
      await mp.mouse.move(g2.x + g2.width / 2 + 6, g2.y + g2.height / 2 + 6, { steps: 3 });
      await mp.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 12 });
      await mp.waitForTimeout(250);
    };
    await drag('o_x2', 'mi_x1b');
    const hot = await mp.evaluate(() => ({ target: [...document.querySelectorAll('.shipment.merge-target')].map((s) => s.dataset.id) }));
    check('Dragging an order over another order\'s items lights that order up as the merge target', hot.target.join() === 'o_x1', JSON.stringify(hot));
    await mp.mouse.up();
    await mp.waitForTimeout(500);
    const modal = await mp.evaluate(() => { const o = document.getElementById('merge-order-overlay'); return o && getComputedStyle(o).display !== 'none' ? o.textContent.replace(/\s+/g, ' ') : null; });
    check('Dropping it there asks first: "Merge ... into ..." (with the item count and both names)', !!modal && /Merge "Yank Co" \(1 item\) into "Xray Co"/.test(modal), modal);
    check('...and nothing has merged yet (the order is back where it started)', JSON.stringify(await shipIds()) === JSON.stringify(beforeIds) && (await cardsOf('o_x1')).join() === 'mi_x1,mi_x1b', JSON.stringify(await shipIds()));
    await mp.locator('#merge-order-cancel').click();
    await mp.waitForTimeout(700);
    check('Cancel: nothing changes (both orders, their items and notes as before)', JSON.stringify(await shipIds()) === JSON.stringify(beforeIds) && (await cardsOf('o_x1')).join() === 'mi_x1,mi_x1b' && (await cardsOf('o_x2')).join() === 'mi_x2' && (await notesOf('o_x1')).dom === 'note X' && (await notesOf('o_x2')).dom === 'note Y', JSON.stringify(await shipIds()));
    check('...and nothing was saved', model.orders.some((o) => o.order_id === 'o_x2') && model.items.find((x) => x.order_item_id === 'mi_x2').order_id === 'o_x2');
    await drag('o_x2', 'mi_x1b');
    await mp.mouse.up();
    await mp.waitForTimeout(500);
    await mp.locator('#merge-order-ok').click();
    await mp.waitForTimeout(1200);
    ids = await shipIds();
    nt = await notesOf('o_x1');
    check('Confirm: the dragged order merges into the one it was dropped on (items moved, source deleted, notes appended)', !ids.includes('o_x2') && (await cardsOf('o_x1')).join() === 'mi_x1,mi_x1b,mi_x2' && nt.dom === 'note X | note Y', JSON.stringify({ ids, c: await cardsOf('o_x1'), nt }));
    check('...and saved', !model.orders.some((o) => o.order_id === 'o_x2') && model.items.find((x) => x.order_item_id === 'mi_x2').order_id === 'o_x1' && model.orders.find((o) => o.order_id === 'o_x1').notes === 'note X | note Y');
    // an ordinary re-sort (let go between orders) still just moves the order
    const cur = await shipIds();
    const lastId = 'o_x1', firstId = cur[0];
    await mp.evaluate((id) => document.querySelector('.shipment[data-id="' + id + '"]').scrollIntoView({ block: 'center' }), lastId);
    const lg = await mp.locator('.shipment[data-id="' + lastId + '"] > .ship-head .ship-grip').boundingBox();
    await mp.evaluate(() => document.getElementById('tab-board').scrollTo(0, 0));
    await mp.evaluate((id) => document.querySelector('.shipment[data-id="' + id + '"]').scrollIntoView({ block: 'start' }), firstId);
    const lg2 = await mp.locator('.shipment[data-id="' + lastId + '"] > .ship-head .ship-grip').boundingBox();
    const fh = await mp.locator('.shipment[data-id="' + firstId + '"] > .ship-head').boundingBox();
    // pick the last order up with the viewport tall enough to see both: use JS-free mouse path over the first order's header
    if (lg2 && lg2.y > 0 && lg2.y < 1400) {
      await mp.mouse.move(lg2.x + lg2.width / 2, lg2.y + lg2.height / 2);
      await mp.mouse.down();
      await mp.mouse.move(lg2.x + 8, lg2.y - 10, { steps: 3 });
      await mp.mouse.move(fh.x + fh.width / 2, fh.y + 4, { steps: 14 });
      await mp.waitForTimeout(250);
      await mp.mouse.up();
      await mp.waitForTimeout(700);
      const after = await shipIds();
      const modalOpen = await mp.evaluate(() => { const o = document.getElementById('merge-order-overlay'); return !!o && getComputedStyle(o).display !== 'none'; });
      check('Re-sorting still works: an order let go between orders just moves (no merge, no question)', !modalOpen && after.length === cur.length && after.join() !== cur.join() && after.indexOf(lastId) < cur.indexOf(lastId), JSON.stringify({ cur, after, modalOpen }));
    } else {
      check('Re-sorting setup: both orders reachable', false, JSON.stringify({ lg, lg2, fh }));
    }
    check('Merge by drag: no page errors', errs.length === 0, JSON.stringify(errs));
    await mc.close();
  }

  // ── right-clicking an open context menu pins it until a click outside ──
  if (mine('right-clicking-an-open-context')) {
    const pc = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const pp = await pc.newPage();
    const errs = [];
    pp.on('pageerror', (e) => errs.push(String(e)));
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_pin', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null }],
      items: [card('oi_pin', 'o_pin', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 1 })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await pp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'pn', prev_updated_at: 'pn' })));
    await pp.route('**/api/inventory-items**', (r) => jf(r, []));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.card[data-id="oi_pin"]', { state: 'attached', timeout: 15000 });
    await pp.waitForTimeout(1500);
    const menuOpen = () => pp.evaluate(() => !!document.querySelector('.ship-ctx-menu'));
    const openByHover = async () => {
      const g = await pp.locator('.card[data-id="oi_pin"] .card-grip').boundingBox();
      await pp.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await pp.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
    };
    // unpinned: it goes when the pointer leaves
    await openByHover();
    let mb = await pp.locator('.ship-ctx-menu').boundingBox();
    await pp.mouse.move(mb.x + mb.width / 2, mb.y + 14, { steps: 4 });
    await pp.mouse.move(60, 700, { steps: 6 });
    await pp.waitForTimeout(500);
    check('A hover-opened menu closes when the pointer leaves it (as before)', !(await menuOpen()));
    // right-click on it: pinned
    await openByHover();
    mb = await pp.locator('.ship-ctx-menu').boundingBox();
    await pp.mouse.move(mb.x + mb.width / 2, mb.y + 14, { steps: 4 });
    await pp.mouse.click(mb.x + mb.width / 2, mb.y + 14, { button: 'right' });
    await pp.mouse.move(60, 700, { steps: 6 });
    await pp.waitForTimeout(700);
    check('Right-clicking an open menu pins it: it stays open after the pointer leaves', (await menuOpen()) && (await pp.evaluate(() => document.querySelector('.ship-ctx-menu').classList.contains('is-pinned'))));
    // hovering another opener does not swap it
    await pp.evaluate(() => document.querySelector('.card[data-id="oi_pin"]').scrollIntoView());
    const sg = await pp.locator('.shipment[data-id="o_pin"] .ship-grip').boundingBox();
    await pp.mouse.move(sg.x + sg.width / 2, sg.y + sg.height / 2, { steps: 4 });
    await pp.waitForTimeout(700);
    check('...and hovering another grip does not replace it', (await pp.evaluate(() => document.querySelectorAll('.ship-ctx-menu').length)) === 1 && (await pp.evaluate(() => /Move to Top|Delete/.test(document.querySelector('.ship-ctx-menu').textContent))));
    await pp.mouse.click(60, 700);
    await pp.waitForTimeout(300);
    check('A click outside closes it', !(await menuOpen()));
    // and after that, hover menus behave normally again
    await openByHover();
    mb = await pp.locator('.ship-ctx-menu').boundingBox();
    await pp.mouse.move(mb.x + mb.width / 2, mb.y + 14, { steps: 4 });
    await pp.mouse.move(60, 700, { steps: 6 });
    await pp.waitForTimeout(500);
    check('...after which hover menus close on leave again', !(await menuOpen()));
    // the Order Status dropdown pins the same way
    await pp.mouse.move(60, 700, { steps: 4 });
    await pp.waitForTimeout(400);
    const stageBtn = pp.locator('.shipment[data-id="o_pin"] .ship-stage-select');
    if (await stageBtn.isVisible()) {
      await stageBtn.hover();
      await pp.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
      const sb = await pp.locator('.ship-ctx-menu').boundingBox();
      await pp.mouse.move(sb.x + sb.width / 2, sb.y + 14, { steps: 4 });
      await pp.mouse.click(sb.x + sb.width / 2, sb.y + 14, { button: 'right' });
      await pp.mouse.move(60, 700, { steps: 6 });
      await pp.waitForTimeout(700);
      check('Order Status dropdown: right-clicking it pins it open after the pointer leaves', await menuOpen());
      await pp.mouse.click(60, 700);
      await pp.waitForTimeout(300);
      check('...and a click off it closes it', !(await menuOpen()));
    } else check('Order Status dropdown is on screen for the pin check', false);
    check('Pinned menu: no page errors', errs.length === 0, JSON.stringify(errs));
    await pc.close();
  }

  // ── the month strip: $0 months are greyed; a month with no column (hidden by a filter) cannot be jumped to; the unfiltered-totals button ──
  if (mine('the-month-strip-0-months')) {
    const sc = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const sp2 = await sc.newPage();
    const errs = [];
    sp2.on('pageerror', (e) => errs.push(String(e)));
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }, { month: M1.month, year: M1.year, position: 2 }],
      orders: [
        { order_id: 'o_s0', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_s1', month: M1.month, year: M1.year, merchant: 'Beta Co', position: 1, status: 'Staged', notes: null },
      ],
      items: [card('oi_s0', 'o_s0', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 1 }), card('oi_s1', 'o_s1', M1, 1, 1, 'Bone', { price_per_bottle: 20, order_qty_bottles: 1 })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await sp2.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'st', prev_updated_at: 'st' })));
    await sp2.route('**/api/inventory-items**', (r) => jf(r, []));
    await sp2.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await sp2.goto(base, { waitUntil: 'load' });
    await sp2.waitForSelector('.card[data-id="oi_s0"]', { state: 'attached', timeout: 15000 });
    await sp2.waitForTimeout(1500);
    const strip = () => sp2.evaluate(() => Object.fromEntries([...document.querySelectorAll('.month-strip-cell')].map((c) => [c.dataset.monthId, { amt: c.querySelector('.month-strip-amt').textContent, zero: c.classList.contains('is-zero'), nocol: c.classList.contains('is-nocol'), color: getComputedStyle(c.querySelector('.month-strip-amt')).color, cursor: getComputedStyle(c).cursor, title: c.title }])));
    const id0 = M0.month + '_' + M0.year, id1 = M1.month + '_' + M1.year;
    let s = await strip();
    const ink60 = await sp2.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--ink-60)'; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; });
    const emptyId = Object.keys(s).find((k) => s[k].amt === '$0');
    check('Month strip: a $0 month\'s number is greyed (--ink-60); a non-zero one keeps its colour', !!emptyId && s[emptyId].zero && s[emptyId].color === ink60 && !s[id1].zero && s[id1].color !== ink60 && s[id1].amt === '$20', JSON.stringify({ emptyId, s: s[emptyId], m1: s[id1], ink60 }));
    check('...an unfiltered $0 month still has a column, so it can be jumped to', !!emptyId && !s[emptyId].nocol && s[emptyId].title.startsWith('Jump to'));
    check('The unfiltered-totals button is hidden while nothing is filtered', await sp2.evaluate(() => getComputedStyle(document.getElementById('unfiltered-btn')).display === 'none'));
    // filter to Aone: month 1 has no column any more
    await sp2.locator('#global-search-input').fill('Aone');
    await sp2.waitForTimeout(700);
    s = await strip();
    check('Month strip (filtered): a month with no column reads $0, greyed, and is not a jump target (default cursor, no "Jump to" tip)', s[id1].amt === '$0' && s[id1].zero && s[id1].nocol && s[id1].cursor === 'default' && s[id1].title === '' && s[id0].amt === '$10' && !s[id0].nocol, JSON.stringify({ m1: s[id1], m0: s[id0] }));
    const before = await sp2.evaluate(() => document.getElementById('tab-board').scrollLeft + ':' + document.getElementById('tab-board').scrollTop);
    await sp2.locator('.month-strip-cell[data-month-id="' + id1 + '"]').click({ force: true });
    await sp2.waitForTimeout(500);
    check('...and clicking it does nothing (the board does not move)', (await sp2.evaluate(() => document.getElementById('tab-board').scrollLeft + ':' + document.getElementById('tab-board').scrollTop)) === before);
    check('The unfiltered-totals button appears (left of Settings) once a filter is on', await sp2.evaluate(() => { const b = document.getElementById('unfiltered-btn'), g = document.getElementById('settings-btn'); return getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().right <= g.getBoundingClientRect().left && b.querySelectorAll('path').length === 2; }));
    // hover peeks
    await sp2.locator('#unfiltered-btn').hover();
    await sp2.waitForTimeout(300);
    s = await strip();
    check('Hovering it shows the month totals WITHOUT the filter ($10 and $20), the other filters staying as they are', s[id0].amt === '$10' && s[id1].amt === '$20' && !s[id1].zero && (await sp2.locator('#global-search-input').inputValue()) === 'Aone' && (await sp2.locator('.card[data-id="oi_s1"]').isHidden()), JSON.stringify({ a: s[id0], b: s[id1] }));
    check('...a month still without a column stays non-clickable', s[id1].nocol);
    await sp2.mouse.move(700, 600);
    await sp2.waitForTimeout(300);
    s = await strip();
    check('Moving off it returns to the filtered totals', s[id1].amt === '$0' && s[id0].amt === '$10', JSON.stringify(s[id1]));
    // click keeps them
    await sp2.locator('#unfiltered-btn').click();
    await sp2.mouse.move(700, 600);
    await sp2.waitForTimeout(300);
    s = await strip();
    check('Clicking it keeps the unfiltered totals showing (button lit, aria-pressed)', s[id1].amt === '$20' && (await sp2.evaluate(() => document.getElementById('unfiltered-btn').classList.contains('is-on') && document.getElementById('unfiltered-btn').getAttribute('aria-pressed') === 'true')), JSON.stringify(s[id1]));
    await sp2.locator('#global-search-input').fill('Aon');
    await sp2.waitForTimeout(600);
    s = await strip();
    check('...and they stay through other changes to the filter', s[id1].amt === '$20' && s[id0].amt === '$10');
    await sp2.locator('#unfiltered-btn').click();
    await sp2.mouse.move(700, 600);
    await sp2.waitForTimeout(300);
    s = await strip();
    check('Clicking again turns it off: back to the filtered totals', s[id1].amt === '$0' && !(await sp2.evaluate(() => document.getElementById('unfiltered-btn').classList.contains('is-on'))));
    await sp2.locator('#unfiltered-btn').click(); // on again, then clear the filter
    await sp2.locator('#global-search-input').fill('');
    await sp2.waitForTimeout(700);
    s = await strip();
    check('Clearing the filter hides the button and resets it (every month shows its own total)', (await sp2.evaluate(() => getComputedStyle(document.getElementById('unfiltered-btn')).display === 'none')) && s[id1].amt === '$20' && !s[id1].nocol);
    // ── selecting months in the strip: drag / Ctrl-click / Shift-click show their Sum and Average ──
    {
      const cellsInfo = () => sp2.evaluate(() => [...document.querySelectorAll('.month-strip-cell')].map((c) => ({ id: c.dataset.monthId, amt: parseFloat(c.querySelector('.month-strip-amt').textContent.replace(/[^0-9.\-]/g, '')) || 0, sel: c.classList.contains('is-selected') })));
      const pop = () => sp2.evaluate(() => { const p = document.getElementById('strip-sel-pop'); return p && p.classList.contains('is-open') ? { n: p.querySelector('.ssp-n').textContent, sum: p.querySelector('.ssp-sum').textContent, avg: p.querySelector('.ssp-avg').textContent, top: p.getBoundingClientRect().top, stripBottom: document.getElementById('month-strip').getBoundingClientRect().bottom } : null; });
      const cen = async (i) => { const b = await sp2.locator('.month-strip-cell').nth(i).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      const fmt = (v) => '$' + Math.round(v).toLocaleString('en-US'); // (whole dollars are rounded, as the app's fmtMoney does)
      let ci = await cellsInfo();
      check('Strip select: nothing is selected, no pill, to begin with', ci.every((c) => !c.sel) && (await pop()) === null && ci.length >= 3, JSON.stringify(ci));
      const scrollBefore = await sp2.evaluate(() => document.getElementById('tab-board').scrollLeft);
      const a = await cen(0), b2 = await cen(2);
      await sp2.mouse.move(a.x, a.y); await sp2.mouse.down(); await sp2.mouse.move((a.x + b2.x) / 2, a.y, { steps: 4 }); await sp2.mouse.move(b2.x, b2.y, { steps: 4 }); await sp2.mouse.up();
      await sp2.waitForTimeout(250);
      ci = await cellsInfo();
      let pp = await pop();
      const sum3 = ci[0].amt + ci[1].amt + ci[2].amt;
      check('Strip select: dragging across 3 months selects them (the click that ends the drag does not clear them)', ci[0].sel && ci[1].sel && ci[2].sel && ci.slice(3).every((c) => !c.sel), JSON.stringify(ci));
      check('...the pill shows "3 months", their Sum and their Average, just under the strip', !!pp && pp.n === '3 months' && pp.sum === fmt(sum3) && pp.avg === fmt(sum3 / 3) && pp.top >= pp.stripBottom, JSON.stringify({ pp, sum3 }));
      check('...and the board did not move', (await sp2.evaluate(() => document.getElementById('tab-board').scrollLeft)) === scrollBefore);
      // Ctrl-click adds / removes a month
      const c3 = ci.length > 3 ? 3 : null;
      if (c3 !== null) {
        await sp2.locator('.month-strip-cell').nth(3).click({ modifiers: ['Control'] });
        await sp2.waitForTimeout(150);
        ci = await cellsInfo(); pp = await pop();
        const s4 = ci.slice(0, 4).reduce((t, c) => t + c.amt, 0);
        check('Strip select: Ctrl-click adds a month', ci[3].sel && pp.n === '4 months' && pp.sum === fmt(s4) && pp.avg === fmt(s4 / 4), JSON.stringify({ pp, s4 }));
      }
      await sp2.locator('.month-strip-cell').nth(1).click({ modifiers: ['Control'] });
      await sp2.waitForTimeout(150);
      ci = await cellsInfo(); pp = await pop();
      const nSel = ci.filter((c) => c.sel).length, sSel = ci.filter((c) => c.sel).reduce((t, c) => t + c.amt, 0);
      check('...and Ctrl-click on a selected month removes it (the Sum / Avg follow)', !ci[1].sel && pp.n === nSel + ' months' && pp.sum === fmt(sSel) && pp.avg === fmt(sSel / nSel), JSON.stringify({ pp, nSel, sSel }));
      // Shift-click makes a range from the last one picked
      await sp2.locator('.month-strip-cell').nth(0).click({ modifiers: ['Control'] }); // anchor = 0 (now off)
      await sp2.locator('.month-strip-cell').nth(2).click({ modifiers: ['Shift'] });
      await sp2.waitForTimeout(150);
      ci = await cellsInfo();
      check('Strip select: Shift-click selects the range from the last-picked month', ci[0].sel && ci[1].sel && ci[2].sel && ci.slice(3).every((c) => !c.sel), JSON.stringify(ci));
      // Esc clears
      await sp2.keyboard.press('Escape');
      await sp2.waitForTimeout(150);
      ci = await cellsInfo();
      check('Strip select: Esc clears it and the pill goes away', ci.every((c) => !c.sel) && (await pop()) === null);
      // a plain click still jumps (and clears)
      await sp2.locator('.month-strip-cell').nth(0).click({ modifiers: ['Control'] });
      await sp2.mouse.click(700, 600);
      await sp2.waitForTimeout(150);
      ci = await cellsInfo();
      check('Strip select: clicking elsewhere clears it', ci.every((c) => !c.sel) && (await pop()) === null);
      await sp2.locator('.month-strip-cell').nth(0).click({ modifiers: ['Control'] });
      await sp2.locator('#strip-sel-pop .ssp-x').click();
      await sp2.waitForTimeout(150);
      check('Strip select: the pill\'s × clears it', (await cellsInfo()).every((c) => !c.sel) && (await pop()) === null);
      await sp2.locator('.month-strip-cell').nth(0).click({ modifiers: ['Control'] });
      await sp2.locator('.month-strip-cell').nth(2).click();
      await sp2.waitForTimeout(400);
      const jumped = await sp2.evaluate((id) => { const m = document.querySelector('.month[data-id="' + id + '"]'); return !!m; }, ci[2].id);
      check('Strip select: a plain click on a month clears the selection (and still jumps to it)', (await cellsInfo()).every((c) => !c.sel) && (await pop()) === null && jumped);
    }
    check('Month strip: no page errors', errs.length === 0, JSON.stringify(errs));
    await sc.close();
  }

  // ── clicking a month's title while filtered: filters clear, and that month stays exactly where it is ──
  if (mine('clicking-a-month-s-title')) {
    const kc = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const kp = await kc.newPage();
    const errs = [];
    kp.on('pageerror', (e) => errs.push(String(e)));
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }, { month: M1.month, year: M1.year, position: 2 }, { month: M2.month, year: M2.year, position: 3 }],
      orders: [
        { order_id: 'o_k0', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_k1', month: M1.month, year: M1.year, merchant: 'Beta Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_k2', month: M2.month, year: M2.year, merchant: 'Gamma Co', position: 1, status: 'Staged', notes: null },
      ],
      items: [card('oi_k0', 'o_k0', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 1 }), card('oi_k1', 'o_k1', M1, 1, 1, 'Bone', { price_per_bottle: 20, order_qty_bottles: 1 }), card('oi_k2', 'o_k2', M2, 1, 1, 'Cone', { price_per_bottle: 30, order_qty_bottles: 1 })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await kp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'kt', prev_updated_at: 'kt' })));
    await kp.route('**/api/inventory-items**', (r) => jf(r, []));
    await kp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await kp.goto(base, { waitUntil: 'load' });
    await kp.waitForSelector('.card[data-id="oi_k1"]', { state: 'attached', timeout: 15000 });
    await kp.waitForTimeout(1500);
    const idM1 = M1.month + '_' + M1.year, idM0 = M0.month + '_' + M0.year;
    await kp.locator('#global-search-input').fill('Bone');
    await kp.waitForTimeout(800);
    const rectOf = (id) => kp.evaluate((i) => { const m = document.querySelector('.month[data-id="' + i + '"]'); const r = m.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), shown: !m.classList.contains('search-hide') && m.style.display !== 'none' }; }, id);
    const before = await rectOf(idM1);
    check('Month title (filtered): the only month showing is the matching one, and its title is a click target', before.shown && !(await rectOf(idM0)).shown && await kp.evaluate((i) => document.querySelector('.month[data-id="' + i + '"] .mname').title.length > 0, idM1), JSON.stringify(before));
    await kp.locator('.month[data-id="' + idM1 + '"] .month-title .mname').click();
    await kp.waitForTimeout(900);
    const after = await rectOf(idM1);
    const st = await kp.evaluate(() => ({ q: document.getElementById('global-search-input').value, clearOff: document.getElementById('global-search-clear').disabled, btn: getComputedStyle(document.getElementById('unfiltered-btn')).display, hidden: document.querySelectorAll('.card.search-hide').length, sl: document.getElementById('tab-board').scrollLeft }));
    check('Month title (filtered): clicking it clears every filter', st.q === '' && st.clearOff && st.btn === 'none' && st.hidden === 0, JSON.stringify(st));
    check('...the other months appear around it, and the clicked month has not moved on screen', (await rectOf(idM0)).shown && Math.abs(after.l - before.l) <= 2 && Math.abs(after.t - before.t) <= 2 && st.sl > 100, JSON.stringify({ before, after, sl: st.sl }));
    await kp.locator('.month[data-id="' + idM1 + '"] .month-title .mname').click();
    await kp.waitForTimeout(400);
    check('Month title (unfiltered): clicking it does nothing', (await rectOf(idM1)).l === after.l);
    // a month that is NOT at the leading edge: the filters come off and the board goes to it (it becomes "current")
    const idM2 = M2.month + '_' + M2.year;
    await kp.locator('#global-search-input').fill('one');
    await kp.waitForTimeout(800);
    const m2Before = await rectOf(idM2);
    await kp.locator('.month[data-id="' + idM2 + '"] .month-title .mname').click();
    await kp.waitForTimeout(1400);
    const m2After = await rectOf(idM2);
    const lead = await kp.evaluate(() => ({ cur: document.querySelector('.month-strip-cell.is-current')?.dataset.monthId, q: document.getElementById('global-search-input').value, left: Math.round(document.getElementById('tab-board').getBoundingClientRect().left) }));
    check('Month title (filtered, month further along): filters clear and the board goes to that month, which becomes the current one in the strip', lead.q === '' && lead.cur === idM2 && m2Before.l > m2After.l + 100 && Math.abs(m2After.l - lead.left) < 40, JSON.stringify({ m2Before, m2After, lead }));
    check('Month title: no page errors', errs.length === 0, JSON.stringify(errs));

    // ── an order's title: click goes to it (like a month's), right-click renames; its count pill folds any order ──
    const nameOf = (id) => kp.locator('.shipment[data-id="' + id + '"] .ship-name');
    const leftOf = (id) => kp.evaluate((i) => Math.round(document.querySelector('.shipment[data-id="' + i + '"]').getBoundingClientRect().left), id);
    await kp.locator('#global-search-input').fill('');
    await kp.waitForTimeout(800);
    check('Order title: plain text by default (not editable)', (await nameOf('o_k1').getAttribute('contenteditable')) === null);
    const l1 = await leftOf('o_k1');
    await kp.evaluate(() => document.querySelector('.shipment[data-id="o_k1"] .ship-name').click()); // (a script click: Playwright's own would scroll the order into view)
    await kp.waitForTimeout(300);
    check('Order title (unfiltered): clicking it filters to that name (typed into Search, as an item name does) and does not start editing', (await nameOf('o_k1').getAttribute('contenteditable')) === null && (await kp.locator('#global-search-input').inputValue()) === (await nameOf('o_k1').textContent()).trim() && (await kp.evaluate(() => document.getElementById('tab-board').classList.contains('is-filtered'))));
    await kp.locator('#global-search-input').fill('one');
    await kp.waitForTimeout(800);
    const g0 = await leftOf('o_k2');
    await nameOf('o_k2').click();
    await kp.waitForTimeout(1400);
    const gst = await kp.evaluate(() => ({ q: document.getElementById('global-search-input').value, filtered: document.getElementById('tab-board').classList.contains('is-filtered'), left: Math.round(document.getElementById('tab-board').getBoundingClientRect().left) }));
    const g1 = await leftOf('o_k2');
    check('Order title (filtered): clicking it clears the filters and brings you to THAT order', gst.q === '' && !gst.filtered && g0 > g1 + 100 && Math.abs(g1 - gst.left) < 60, JSON.stringify({ gst, g0, g1 }));
    await nameOf('o_k1').click({ button: 'right' });
    check('Order title: a right-click makes it editable, focused', (await nameOf('o_k1').getAttribute('contenteditable')) === 'true' && (await kp.evaluate(() => document.activeElement && document.activeElement.classList.contains('ship-name'))));
    await kp.keyboard.type('Beta Renamed');
    await kp.keyboard.press('Enter');
    await kp.waitForTimeout(400);
    check('...the typed name replaces it, and Enter leaves it plain text again', (await nameOf('o_k1').textContent()) === 'Beta Renamed' && (await nameOf('o_k1').getAttribute('contenteditable')) === null, await nameOf('o_k1').textContent());
    await kp.evaluate(() => document.querySelector('.shipment[data-id="o_k0"] [data-act="open-ship-menu"]').click());
    await kp.waitForSelector('.ship-ctx-menu');
    await kp.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /^Rename$/ }).click();
    await kp.waitForTimeout(200);
    check('Order menu: "Rename" does the same (for touch)', (await nameOf('o_k0').getAttribute('contenteditable')) === 'true');
    await kp.keyboard.press('Enter');
    await kp.waitForTimeout(200);
    // the count pill folds an ordinary (not completed) order too
    const pill = kp.locator('.shipment[data-id="o_k0"] .scount');
    const vis = () => kp.evaluate(() => { const s = document.querySelector('.shipment[data-id="o_k0"]'); return { collapsed: s.classList.contains('is-collapsed'), body: s.querySelector(':scope > .ship-body').offsetParent !== null, names: s.querySelector(':scope > .ship-head > .ship-names').textContent, namesShown: s.querySelector(':scope > .ship-head > .ship-names').offsetParent !== null }; });
    const v0 = await vis();
    check('Order count pill: an ordinary order starts open', !v0.collapsed && v0.body, JSON.stringify(v0));
    await pill.click(); await kp.waitForTimeout(200);
    const v1 = await vis();
    check('...clicking its count folds it away (items hidden, their names listed)', v1.collapsed && !v1.body && v1.namesShown && /Aone/.test(v1.names), JSON.stringify(v1));
    await pill.click(); await kp.waitForTimeout(200);
    const v2 = await vis();
    check('...and clicking it again opens it', !v2.collapsed && v2.body, JSON.stringify(v2));
    await kc.close();
  }

  // ── Settings > "Clear Empty Orders on Reload" (default ON): an order with no items is never saved and is gone after a reload ──
  if (mine('settings-clear-empty-orders-on')) {
    const ec = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ec.addInitScript(() => { try { if (!sessionStorage.getItem('ce_init')) { sessionStorage.setItem('ce_init', '1'); localStorage.removeItem('np_clear_empty'); } } catch {} }); // (the shipped default -- nothing stored -- on the first load only)
    const ep = await ec.newPage();
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [
        { order_id: 'o_a', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_empty', month: M0.month, year: M0.year, merchant: 'Empty Co', position: 2, status: 'Staged', notes: null },
        { order_id: 'o_b', month: M0.month, year: M0.year, merchant: 'Beta Co', position: 3, status: 'Staged', notes: null },
      ],
      items: [card('oi_a', 'o_a', M0, 1, 1, 'Aone', { price_per_bottle: 10, order_qty_bottles: 1 }), card('oi_b1', 'o_b', M0, 3, 1, 'Bone', { price_per_bottle: 10, order_qty_bottles: 1 }), card('oi_b2', 'o_b', M0, 3, 2, 'Btwo', { price_per_bottle: 10, order_qty_bottles: 1 })],
    };
    const patches = [], errs = [];
    let lastAt = 'ce0';
    ep.on('pageerror', (e) => errs.push(String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await ep.route('**/api/orders', (r) => { if (r.request().method() === 'GET') return jf(r, model); const b = JSON.parse(r.request().postData() || '{}'); patches.push(b); applyPatch(model, b); const prev = lastAt; lastAt = 'ce' + patches.length; return jf(r, { ok: true, updated_at: lastAt, prev_updated_at: prev }); });
    await ep.route('**/api/meta', (r) => jf(r, { updated_at: lastAt }));
    await ep.route('**/api/inventory-items**', (r) => jf(r, []));
    await ep.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    const shipIds = () => ep.evaluate(() => [...document.querySelectorAll('.shipment')].map((s) => s.dataset.id));
    const openBoard2 = async () => { await ep.goto(base, { waitUntil: 'load' }); await ep.waitForSelector('.shipment[data-id="o_a"], .card[data-id="oi_a"]', { state: 'attached', timeout: 15000 }); await ep.waitForTimeout(1500); };
    await openBoard2();
    check('Clear Empty Orders: the toggle is ON by default', await ep.evaluate(() => document.getElementById('clear-empty-toggle').getAttribute('aria-pressed') === 'true' && /Clear Empty Orders on Reload/.test(document.getElementById('clear-empty-toggle').textContent)));
    check('Clear Empty Orders: an empty order already in the database is not shown after load', !(await shipIds()).includes('o_empty') && (await shipIds()).includes('o_a'), JSON.stringify(await shipIds()));
    check('...and it is removed from the database', !model.orders.some((o) => o.order_id === 'o_empty') && patches.some((p) => (p.orders?.del || []).some((k) => k.order_id === 'o_empty')), JSON.stringify(patches.map((p) => Object.keys(p))));
    // an order with two items: moving one out leaves it; moving the LAST one out removes the shell order
    await ep.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), 'oi_b1');
    await ep.waitForSelector('.ship-ctx-menu');
    await ep.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: ep.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
    await ep.waitForTimeout(1200);
    check('Clear Empty Orders: an order that still has an item after one leaves stays', (await shipIds()).includes('o_b') && (await ep.locator('.shipment[data-id="o_b"] .card[data-id]').count()) === 1, JSON.stringify(await shipIds()));
    await ep.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), 'oi_b2');
    await ep.waitForSelector('.ship-ctx-menu');
    await ep.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: ep.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
    await ep.waitForTimeout(1200);
    check("Clear Empty Orders: moving an order's last item elsewhere deletes the emptied order from the page and the database", !(await shipIds()).includes('o_b') && !model.orders.some((o) => o.order_id === 'o_b') && model.items.find((i) => i.order_item_id === 'oi_b2').order_id !== 'o_b', JSON.stringify({ ids: await shipIds(), db: model.orders.map((o) => o.order_id) }));
    // a brand-new order may start out empty and stays until something has been in it
    await ep.locator('.month-add').first().click();
    await ep.locator('.inv-picker-search').last().fill('Zed Co');
    await ep.keyboard.press('Enter');
    await ep.waitForTimeout(1200);
    const zedId = await ep.evaluate(() => { const s = [...document.querySelectorAll('.shipment')].find((x) => /Zed Co/.test(x.querySelector('.ship-name')?.textContent || '')); return s ? s.dataset.id : null; });
    check('Clear Empty Orders: a newly added order starts empty and stays on the page', !!zedId && (await ep.locator('.shipment[data-id="' + zedId + '"] .card[data-id]').count()) === 0, JSON.stringify(await shipIds()));
    // moving oi_a (the only item of o_a) to a New Order removes o_a
    const ids0 = await shipIds();
    await ep.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), 'oi_a');
    await ep.waitForSelector('.ship-ctx-menu');
    await ep.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: ep.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
    await ep.waitForTimeout(1200);
    const ids1 = await shipIds();
    const newId = ids1.find((s) => !ids0.includes(s));
    check('Clear Empty Orders: the order emptied by moving its last item is gone, the new one is there', !ids1.includes('o_a') && !!newId && ids1.includes(zedId), JSON.stringify(ids1));
    check('...and the database keeps only the order that has the item', !model.orders.some((o) => o.order_id === 'o_a') && model.orders.some((o) => o.order_id === newId) && model.items.find((i) => i.order_item_id === 'oi_a').order_id === newId, JSON.stringify(model.orders.map((o) => o.order_id)));
    // OFF: every order is saved, empty ones included -- and an order emptied by moving its last item out stays
    await ep.locator('#settings-btn').click();
    await ep.locator('#clear-empty-toggle').click();
    await ep.waitForTimeout(600);
    await ep.keyboard.press('Escape');
    const idsOff0 = await shipIds();
    await ep.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), 'oi_a');
    await ep.waitForSelector('.ship-ctx-menu');
    await ep.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: ep.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
    await ep.waitForTimeout(1200);
    const emptiedId = (await shipIds()).find((s) => !idsOff0.includes(s));
    check('Clear Empty Orders OFF: the toggle is remembered, and an order emptied by moving its last item stays (saved empty)', await ep.evaluate(() => document.getElementById('clear-empty-toggle').getAttribute('aria-pressed') === 'false' && localStorage.getItem('np_clear_empty') === '0') && (await shipIds()).includes(newId) && model.orders.some((o) => o.order_id === newId), JSON.stringify({ ids: await shipIds(), db: model.orders.map((o) => o.order_id) }));
    await openBoard2();
    check('Clear Empty Orders OFF: an empty order survives a reload', (await shipIds()).includes(newId) && (await ep.locator('.shipment[data-id="' + newId + '"] .card[data-id]').count()) === 0, JSON.stringify(await shipIds()));
    // ON again: gone after the next reload, and removed from the database
    await ep.locator('#settings-btn').click();
    await ep.locator('#clear-empty-toggle').click();
    await ep.waitForTimeout(800);
    await openBoard2();
    check('Clear Empty Orders ON: the empty order is gone after a reload, and from the database', !(await shipIds()).includes(newId) && !model.orders.some((o) => o.order_id === newId), JSON.stringify({ ids: await shipIds(), db: model.orders.map((o) => o.order_id) }));
    check('Clear Empty Orders: no page errors', errs.length === 0, JSON.stringify(errs));
    await ec.close();
  }

  // ── two cards of one supplement in an order: the one that sorts BELOW (a toggled-OFF one) runs on from the one above it ──
  if (mine('two-cards-of-one-supplement')) {
    const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await rc.addInitScript(() => { try { localStorage.setItem('np_sort_manual', '0'); } catch {} }); // (items sort themselves)
    const rp = await rc.newPage();
    const errs = [];
    rp.on('pageerror', (e) => errs.push(String(e)));
    const rBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_b', month: M0.month, year: M0.year, merchant: 'Beta Co', position: 1, status: 'Staged', notes: null }],
      items: [
        card('oi_b_off', 'o_b', M0, 1, 1, 'Betaglu', { price_per_bottle: 26, order_qty_bottles: 2, include_in_total: 0 }),
        card('oi_b_on', 'o_b', M0, 1, 2, 'Betaglu', { price_per_bottle: 26, order_qty_bottles: 1, include_in_total: 1 }),
      ],
    };
    await rp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rBody) }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, updated_at: 'b', prev_updated_at: 'b' }) })));
    await rp.route('**/api/inventory-items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 41, name: 'Betaglu', bottle_size: 36, daily_dose: 1 }]) }));
    await rp.route((u) => new URL(u).pathname === '/api/inventory', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: r.request().method() === 'GET' ? JSON.stringify([{ id: 41, item: 'Betaglu', type: 'Reset', amount: 36, logged_on: iso(now), order_id: null }]) : '{"ok":true}' }));
    await rp.goto(base, { waitUntil: 'load' });
    await rp.waitForSelector('.card[data-id="oi_b_on"]:not(.no-proj)', { timeout: 15000 });
    await rp.waitForTimeout(1200);
    const dates = () => rp.evaluate(() => Object.fromEntries(['oi_b_on', 'oi_b_off'].map((id) => { const c = document.querySelector('.card[data-id="' + id + '"]'); return [id, { order: [...c.parentElement.children].indexOf(c), d: (c.querySelector('.proj').textContent.match(/\d+\/\d+(?:\/\d+)?/g) || []) }]; })));
    let d = await dates();
    check('Run-out chain: the toggled-ON item sorts above the OFF one', d.oi_b_on.order < d.oi_b_off.order, JSON.stringify(d));
    check('...and the item below starts from the run-out date the one above ends on (not from the same start)', d.oi_b_on.d.length >= 2 && d.oi_b_off.d.length >= 2 && d.oi_b_off.d[0] === d.oi_b_on.d[d.oi_b_on.d.length - 1] && d.oi_b_off.d[0] !== d.oi_b_on.d[0], JSON.stringify(d));
    // toggling the other one ON swaps who runs first: the figures follow at once
    // (read in the same tick as the click: the figures must be right straight away, not after a later refresh)
    d = await rp.evaluate(() => {
      document.querySelector('.card[data-id="oi_b_off"] [data-act="toggle-include"]').click();
      return Object.fromEntries(['oi_b_on', 'oi_b_off'].map((id) => { const c = document.querySelector('.card[data-id="' + id + '"]'); return [id, { order: [...c.parentElement.children].indexOf(c), d: (c.querySelector('.proj').textContent.match(/\d+\/\d+(?:\/\d+)?/g) || []) }]; }));
    });
    check('Run-out chain: toggling the lower one ON (it now sorts above, being the bigger order): right away it is the one that starts first and the other runs on from it', d.oi_b_off.order !== d.oi_b_on.order && (() => { const hi = d.oi_b_on.order < d.oi_b_off.order ? d.oi_b_on : d.oi_b_off, lo = hi === d.oi_b_on ? d.oi_b_off : d.oi_b_on; return lo.d[0] === hi.d[hi.d.length - 1]; })(), JSON.stringify(d));
    check('Run-out chain: no page errors', errs.length === 0, JSON.stringify(errs));
    await rc.close();
  }

  // ── Settings > "Use Merchants Shorthand on Mobile Only": OFF (default) = the top bar's pinned merchants show their abbreviation at every width ──
  if (mine('settings-use-merchants-shorthand-on-mobile')) {
    const hc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const hp = await hc.newPage();
    const errs = [];
    hp.on('pageerror', (e) => errs.push(String(e)));
    const hBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [
        { order_id: 'o_h1', month: M0.month, year: M0.year, merchant: 'Blue Sky Vitamin', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_h2', month: M0.month, year: M0.year, merchant: 'Other Co', position: 2, status: 'Staged', notes: null },
      ],
      items: [card('hi_1', 'o_h1', M0, 1, 1, 'Thing A', {}), card('hi_2', 'o_h2', M0, 2, 1, 'Thing B', {})],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await hp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, hBody) : jf(r, { ok: true })));
    await hp.route('**/api/board-settings', (r) => jf(r, r.request().method() === 'GET' ? { pinnedMerchants: ['Blue Sky Vitamin', 'Other Co'], dismissedWarnings: [], merchantShorthand: [{ name: 'Blue Sky Vitamin', short: 'BSV' }], notes: '', ynabCategories: { bf: '', pd: '' } } : { ok: true }));
    await hp.route('**/api/inventory-items**', (r) => jf(r, []));
    await hp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await hp.goto(base, { waitUntil: 'load' });
    await hp.waitForSelector('.shipment[data-id="o_h1"]', { state: 'attached', timeout: 15000 });
    await hp.waitForSelector('#pinned-merchants-desktop .pin-chip', { timeout: 10000 });
    await hp.waitForTimeout(600);
    const probe = () => hp.evaluate(() => {
      const vis = (e) => !!e && getComputedStyle(e).display !== 'none';
      const chip = (n) => [...document.querySelectorAll('#pinned-merchants-desktop .pin-chip')].find((c) => c.dataset.merchant === n);
      const bs = chip('Blue Sky Vitamin'), ot = chip('Other Co'), nm = document.querySelector('.shipment[data-id="o_h1"] .ship-name');
      return { bsShort: vis(bs.querySelector('.pc-short')), bsFull: vis(bs.querySelector('.pc-full')), otFull: vis(ot.querySelector('.pc-full')), otShort: vis(ot.querySelector('.pc-short')), nameAfter: getComputedStyle(nm, '::after').content, mobileOnly: localStorage.getItem('np_shorthand_mobile_only'), aria: document.getElementById('shorthand-mobile-toggle').getAttribute('aria-pressed') };
    });
    const labels = await hp.evaluate(() => [...document.querySelectorAll('.settings-toggle-row > span:first-child')].map((s) => s.textContent.trim()));
    check('Settings: "Use Merchants Shorthand on Mobile Only" is a toggle in the Settings panel, and "Show cents" now reads "Show Cents"', labels.includes('Use Merchants Shorthand on Mobile Only') && labels.includes('Show Cents') && !labels.includes('Show cents'), JSON.stringify(labels));
    let p = await probe();
    check('The toggle is OFF by default', p.aria === 'false' && p.mobileOnly === null, JSON.stringify(p));
    check('OFF: at 1400px the top bar shows the abbreviation for a merchant that has one (BSV), the full name for one that does not', p.bsShort && !p.bsFull && p.otFull && !p.otShort, JSON.stringify(p));
    check('...while the shipment name on the board keeps its full name at that width (the narrow-screen rule is unchanged)', p.nameAfter === 'none', JSON.stringify(p));
    await hp.setViewportSize({ width: 1249, height: 900 }); await hp.waitForTimeout(250);
    p = await probe();
    check('OFF: below 1250px the chip is still abbreviated and now the shipment name is too', p.bsShort && !p.bsFull && p.nameAfter === '"BSV"', JSON.stringify(p));
    await hp.setViewportSize({ width: 1400, height: 900 }); await hp.waitForTimeout(250);
    await hp.locator('#settings-btn').click();
    await hp.locator('#shorthand-mobile-toggle').click();
    p = await probe();
    check('Switching it ON: the toggle lights, it is remembered (per device), and at 1400px the chip shows the full name again', p.aria === 'true' && p.mobileOnly === '1' && p.bsFull && !p.bsShort && p.nameAfter === 'none', JSON.stringify(p));
    await hp.setViewportSize({ width: 1249, height: 900 }); await hp.waitForTimeout(250);
    p = await probe();
    check('ON: below 1250px (a narrow screen) the abbreviations show, as before', p.bsShort && !p.bsFull && p.nameAfter === '"BSV"', JSON.stringify(p));
    await hp.setViewportSize({ width: 1400, height: 900 });
    await hp.reload({ waitUntil: 'load' });
    await hp.waitForSelector('#pinned-merchants-desktop .pin-chip', { timeout: 10000 });
    await hp.waitForTimeout(400);
    p = await probe();
    check('ON survives a reload (toggle still on, chip full at 1400px)', p.aria === 'true' && p.bsFull && !p.bsShort, JSON.stringify(p));
    await hp.locator('#settings-btn').click();
    await hp.locator('#shorthand-mobile-toggle').click();
    p = await probe();
    check('Switching it OFF again: the abbreviation is back in the top bar at 1400px', p.aria === 'false' && p.bsShort && !p.bsFull && p.mobileOnly === '0', JSON.stringify(p));
    // the settings labels are left-aligned (a button centers its text by default: it showed once a label wrapped)
    await hp.setViewportSize({ width: 320, height: 800 }); await hp.waitForTimeout(250);
    if (!(await hp.locator('#settings-panel').evaluate((e) => e.classList.contains('open')))) await hp.locator('#settings-btn').click();
    await hp.waitForSelector('#settings-panel.open');
    const al = await hp.evaluate(() => [...document.querySelectorAll('.settings-toggle-row')].map((b) => {
      const s = b.querySelector('span:first-child'), r = document.createRange(); r.selectNodeContents(s);
      const lines = [...r.getClientRects()].filter((x) => x.width > 1);
      const lefts = lines.map((x) => Math.round(x.left * 10) / 10);
      return { label: s.textContent.trim(), align: getComputedStyle(b).textAlign, spanAlign: getComputedStyle(s).textAlign, lines: lines.length, spread: lefts.length ? Math.max(...lefts) - Math.min(...lefts) : 0 };
    }));
    check('Settings (phone width): every toggle label is left-aligned', al.length >= 4 && al.every((x) => x.align === 'left' && x.spanAlign === 'left'), JSON.stringify(al));
    const long = al.find((x) => /Mobile Only/.test(x.label));
    check('...including the long one that wraps onto a second line: both lines start at the same left edge (not centered)', !!long && long.lines >= 2 && long.spread < 1, JSON.stringify(long));
    check('Shorthand setting: no page errors', errs.length === 0, JSON.stringify(errs));
    await hc.close();
  }

  // ── Top bar month strip: the first cell is "Yr Avg" -- the average Planned per column over the year that starts at the MOST RECENT pseudo-month ──
  if (mine('month-header-yearly-average')) {
    const yc = await browser.newContext({ viewport: { width: 1400, height: 900 }, realClock: true });
    await yc.addInitScript(() => { try { localStorage.setItem('np_show_cents', '1'); } catch {} });
    const yp = await yc.newPage();
    const errs = [];
    yp.on('pageerror', (e) => errs.push(String(e)));
    // the whole timeline, in board order: Nov 2026 (before the window), Black Friday 2026 ... Nov 2027 (14 columns), then the next year's
    const TL = [['Nov', 2026, 7777], ['Black Friday', 2026, 100], ['Dec', 2026, 100]];
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].forEach((n) => TL.push([n, 2027, 100]));
    TL.push(['Prime Day', 2027, 100]);
    ['Jul', 'Aug', 'Sep', 'Oct', 'Nov'].forEach((n) => TL.push([n, 2027, 100]));
    TL.push(['Black Friday', 2027, 300], ['Dec', 2027, 300]);
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].forEach((n) => TL.push([n, 2028, 300]));
    TL.push(['Prime Day', 2028, 5000]);
    const yBody = {
      months: TL.map(([month, year], i) => ({ month, year, position: i + 1 })),
      orders: TL.map(([month, year], i) => ({ order_id: 'y_o' + i, month, year, merchant: 'Acme', position: 1, status: 'Staged', notes: null })),
      items: TL.map(([month, year, amt], i) => card('y_c' + i, 'y_o' + i, { month, year }, 1, 1, 'Thing ' + i, { price_per_bottle: amt })),
    };
    const jy = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await yp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jy(r, yBody) : jy(r, { ok: true })));
    await yp.route('**/api/inventory-items**', (r) => jy(r, []));
    await yp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jy(r, []));
    const at = async (when) => {
      await yc.clock.setFixedTime(new Date(when));
      await yp.goto(base, { waitUntil: 'load' });
      await yp.waitForSelector('#month-strip .month-strip-yavg', { state: 'attached', timeout: 15000 });
      await yp.waitForTimeout(500);
      return yp.evaluate(() => {
        const y = document.querySelector('#month-strip > :first-child');
        return { first: !!y && y.classList.contains('month-strip-yavg'), label: y?.querySelector('.month-strip-mon')?.textContent.trim(), v: y?.querySelector('.month-strip-amt')?.textContent, tip: y?.title, perMonth: document.querySelectorAll('.month .yavgv, .month .is-yavg').length, cells: document.querySelectorAll('#month-strip .month-strip-cell').length, yavgs: document.querySelectorAll('#month-strip .month-strip-yavg').length };
      });
    };
    let r = await at('2026-12-10T12:00:00');
    check('Yr Avg is the FIRST cell of the top month strip (labelled "Yr Avg", one only), the month cells follow it, and the month headers do not carry one', r.first && r.label === 'Yr Avg' && r.yavgs === 1 && r.cells >= TL.length && r.perMonth === 0, JSON.stringify(r));
    check('December 2026: the year starts at Black Friday 2026 and covers 14 columns (BF, Dec, Jan-Jun, Prime Day, Jul-Nov 2027) = $100.00 (Nov 2026 before it, Black Friday 2027 after it are left out)', r.v === '$100.00' && /Black Friday 2026/.test(r.tip) && /14 columns/.test(r.tip), JSON.stringify(r));
    r = await at('2027-05-10T12:00:00');
    check('May 2027: still Black Friday 2026 (the start only moves when Prime Day 2027 arrives)', r.v === '$100.00' && /Black Friday 2026/.test(r.tip) && /14 columns/.test(r.tip), JSON.stringify(r));
    r = await at('2027-06-10T12:00:00');
    check('June 2027, Prime Day 2027 has arrived: the year now runs Prime Day 2027 .. June 2028 (14 columns) = 3000 / 14 = $214.29', r.v === '$214.29' && /Prime Day 2027/.test(r.tip) && /14 columns/.test(r.tip), JSON.stringify(r));
    r = await at('2026-11-10T12:00:00');
    check('November 2026 (Black Friday 2026 not there yet): the year starts at Prime Day 2026, so the columns that exist in it are Nov 2026 .. Jun 2027 = 8577 / 9 = $953.00', r.v === '$953.00' && /Prime Day 2026/.test(r.tip), JSON.stringify(r));
    check('Strip Yr Avg: no page errors', errs.length === 0, JSON.stringify(errs));
    await yc.close();
  }

  // ── "Clear Autoship" (the date popover's button and the Autoship window's) asks first: Cancel / Esc / x / backdrop keep it, only the confirm clears ──
  if (mine('clear-autoship-confirmation')) {
    const cc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const cp = await cc.newPage();
    const errs = [];
    cp.on('pageerror', (e) => errs.push(String(e)));
    const dA = iso(plusDays(5));
    const cBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [
        { order_id: 'o_ca1', month: M0.month, year: M0.year, merchant: 'Auto One', position: 1, status: 'Staged', notes: null, autoship_next_date: dA, autoship_link: 'https://example.com/a' },
        { order_id: 'o_ca2', month: M0.month, year: M0.year, merchant: 'Auto Two', position: 2, status: 'Staged', notes: null, autoship_next_date: dA, autoship_link: 'https://example.com/b' },
      ],
      items: [card('ci_1', 'o_ca1', M0, 1, 1, 'Thing A', {}), card('ci_2', 'o_ca2', M0, 2, 1, 'Thing B', {})],
    };
    const jc = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await cp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jc(r, cBody) : jc(r, { ok: true })));
    await cp.route('**/api/inventory-items**', (r) => jc(r, []));
    await cp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jc(r, []));
    await cp.goto(base, { waitUntil: 'load' });
    await cp.waitForSelector('.shipment[data-id="o_ca1"]', { state: 'attached', timeout: 15000 });
    await cp.waitForTimeout(600);
    const dateOf = (id) => cp.evaluate((i) => { const e = document.querySelector('.shipment[data-id="' + i + '"] .ship-autoship-date'); return e && getComputedStyle(e).display !== 'none' ? e.textContent.trim() : ''; }, id); // ('' = hidden: no date)
    const before = await dateOf('o_ca1');
    check('fixture: the order shows its Autoship date', before !== '', before);
    const modal = () => cp.locator('.np-confirm-overlay');
    const openPop = async () => { await cp.locator('.shipment[data-id="o_ca1"] .ship-autoship-date').hover(); await cp.waitForSelector('.autoship-cal .autoship-cal-clear-btn'); };
    // popover button -> modal; each way of backing out keeps the date
    await openPop();
    await cp.locator('.autoship-cal-clear-btn').click();
    await cp.waitForSelector('.np-confirm-overlay');
    const txt = await modal().innerText();
    check('Clear Autoship (date popover) opens a confirmation first, nothing cleared yet', /Clear Autoship\?/.test(txt) && (await dateOf('o_ca1')) === before, txt);
    check('...Cancel is the focused button (a stray Enter does not clear)', await cp.evaluate(() => document.activeElement?.classList.contains('npc-cancel')));
    await cp.locator('.npc-cancel').click();
    check('Cancel closes the question and keeps the Autoship', (await modal().count()) === 0 && (await dateOf('o_ca1')) === before);
    await cp.mouse.move(5, 5); await cp.waitForTimeout(400);
    await openPop(); await cp.locator('.autoship-cal-clear-btn').click(); await cp.waitForSelector('.np-confirm-overlay');
    await cp.keyboard.press('Escape');
    const escOk = (await modal().count()) === 0 && (await dateOf('o_ca1')) === before;
    await cp.mouse.move(5, 5); await cp.waitForTimeout(400);
    await openPop(); await cp.locator('.autoship-cal-clear-btn').click(); await cp.waitForSelector('.np-confirm-overlay');
    await cp.mouse.click(8, 8); // the dimmed backdrop
    const bdOk = (await modal().count()) === 0 && (await dateOf('o_ca1')) === before;
    check('Esc and a tap on the backdrop also keep the Autoship', escOk && bdOk, JSON.stringify({ escOk, bdOk }));
    await cp.mouse.move(5, 5); await cp.waitForTimeout(400);
    await openPop(); await cp.locator('.autoship-cal-clear-btn').click(); await cp.waitForSelector('.np-confirm-overlay');
    await cp.locator('.npc-ok').click();
    await cp.waitForTimeout(400);
    const afterPop = await dateOf('o_ca1');
    check('Confirming clears the date (popover)', (await modal().count()) === 0 && afterPop === '', afterPop);
    // the Autoship window's own Clear Autoship button
    await cp.evaluate(({ d }) => window.InventoryWriter.openAutoshipModal({ id: 'o_ca2', kind: 'ship', name: 'Auto Two', link: 'https://example.com/b', nextDate: d, approved: false }), { d: dA });
    await cp.locator('#autoship-clear-btn').click();
    await cp.waitForSelector('.np-confirm-overlay');
    await cp.locator('.npc-x').click();
    check('Autoship window: Clear Autoship asks first; the x keeps it (window still open, date kept)', (await cp.locator('#autoship-overlay').isVisible().catch(() => true)) && (await dateOf('o_ca2')) !== '');
    await cp.locator('#autoship-clear-btn').click();
    await cp.waitForSelector('.np-confirm-overlay');
    await cp.locator('.npc-ok').click();
    await cp.waitForTimeout(400);
    check('Autoship window: confirming clears it', (await modal().count()) === 0 && (await dateOf('o_ca2')) === '', await dateOf('o_ca2'));
    check('Clear Autoship confirmation: no page errors', errs.length === 0, JSON.stringify(errs));
    await cc.close();
  }

  // ── Clicking an order's name, board NOT filtered: filter to every order with that name (like an item's name); while filtered: unfilter and go there ──
  if (mine('clicking-an-order-s-name-filters')) {
    const nc = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const np = await nc.newPage();
    const errs = [];
    np.on('pageerror', (e) => errs.push(String(e)));
    const mk = (id, name, m, pos) => ({ order_id: id, month: m.month, year: m.year, merchant: name, position: pos, status: 'Staged', notes: null });
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }, { month: M1.month, year: M1.year, position: 2 }],
      orders: [mk('o_n1', 'Alpha Co', M0, 1), mk('o_n2', 'Beta Co', M0, 2), mk('o_n3', 'Alpha Co', M1, 1), mk('o_n4', 'Gamma Co', M1, 2)],
      items: [card('oi_n1', 'o_n1', M0, 1, 1, 'Xone', {}), card('oi_n2', 'o_n2', M0, 2, 1, 'Xtwo', {}), card('oi_n3', 'o_n3', M1, 1, 1, 'Xthree', {}), card('oi_n4', 'o_n4', M1, 2, 1, 'Xfour', {})],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await np.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'st', prev_updated_at: 'st' })));
    await np.route('**/api/inventory-items**', (r) => jf(r, []));
    await np.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await np.goto(base, { waitUntil: 'load' });
    await np.waitForSelector('.shipment[data-id="o_n1"]', { state: 'attached', timeout: 15000 });
    await np.waitForTimeout(800);
    const shown = () => np.evaluate(() => ['o_n1', 'o_n2', 'o_n3', 'o_n4'].filter((id) => { const s = document.querySelector('.shipment[data-id="' + id + '"]'); return s && !s.classList.contains('search-hide') && s.getClientRects().length > 0; }));
    const q = () => np.locator('#global-search-input').inputValue();
    const filtered = () => np.evaluate(() => document.getElementById('tab-board').classList.contains('is-filtered'));
    const nameOf = (id) => np.locator('.shipment[data-id="' + id + '"] .ship-name');
    check('Order name click: to begin with nothing is filtered and every order shows', !(await filtered()) && (await shown()).length === 4);
    await nameOf('o_n1').hover();
    check('...hovering an order\'s name hints that a click filters to that name', /Filter to every order named "Alpha Co"/.test(await nameOf('o_n1').getAttribute('title') || ''), await nameOf('o_n1').getAttribute('title'));
    await np.locator('.month[data-id="' + M0.month + '_' + M0.year + '"] .month-title .mname').click(); await np.waitForTimeout(400);
    check('A month title click with nothing filtered still does nothing to the filters', !(await filtered()) && (await q()) === '');
    await nameOf('o_n1').click(); await np.waitForTimeout(600);
    check('Clicking an order name (not filtered) types it into Search and filters to every order with that name (both Alpha Co orders, in two months)', (await q()) === 'Alpha Co' && (await filtered()) && JSON.stringify(await shown()) === '["o_n1","o_n3"]', JSON.stringify([await q(), await shown()]));
    check('...and the × is lit, like after clicking an item\'s name', await np.evaluate(() => !document.getElementById('global-search-clear').disabled));
    await np.evaluate(() => { document.getElementById('global-search-clear').click(); });
    await np.waitForTimeout(500);
    // while filtered: unfilter and go to that order (as before)
    await np.locator('#global-search-input').fill('Gamma'); await np.waitForTimeout(500);
    check('Order name click: (filtered to "Gamma") only Gamma Co shows', JSON.stringify(await shown()) === '["o_n4"]', JSON.stringify(await shown()));
    await nameOf('o_n4').hover();
    check('...and now the hint says the click clears the filters and goes to the order', /Clear the filters and go to this order/.test(await nameOf('o_n4').getAttribute('title') || ''));
    await nameOf('o_n4').click(); await np.waitForTimeout(1000);
    check('Clicking an order name WHILE filtered is unchanged: the filters come off (search empty), every order is back', !(await filtered()) && (await q()) === '' && (await shown()).length === 4, JSON.stringify([await q(), await shown()]));
    // renaming is not a filter click
    await nameOf('o_n2').click({ button: 'right' });
    check('Right-click still renames (editing starts, nothing is filtered)', (await nameOf('o_n2').getAttribute('contenteditable')) === 'true' && !(await filtered()));
    await nameOf('o_n2').click(); await np.waitForTimeout(300);
    check('...and clicking inside a name that is being edited does not filter either', !(await filtered()) && (await q()) === '');
    await np.keyboard.press('Escape');
    check('Order name click: no page errors', errs.length === 0, JSON.stringify(errs));
    await nc.close();
  }

  // ── Esc with nothing being typed in clears every filter (the ×) -- after menus, dialogs, Inventory and selections have had their Esc ──
  if (mine('escape-with-nothing-focused-clears-the')) {
    const ec = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const ep = await ec.newPage();
    const errs = [];
    ep.on('pageerror', (e) => errs.push(String(e)));
    const mk = (id, name, pos) => ({ order_id: id, month: M0.month, year: M0.year, merchant: name, position: pos, status: 'Staged', notes: null });
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [mk('o_e1', 'Alpha Co', 1), mk('o_e2', 'Beta Co', 2)],
      items: [card('oi_e1', 'o_e1', M0, 1, 1, 'Aone', { price_per_bottle: 10 }), card('oi_e2', 'o_e2', M0, 2, 1, 'Bone', { price_per_bottle: 20 })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await ep.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'st', prev_updated_at: 'st' })));
    await ep.route('**/api/board-settings', (r) => jf(r, r.request().method() === 'GET' ? { pinnedMerchants: ['Alpha Co'], dismissedWarnings: [], merchantShorthand: [], notes: '', ynabCategories: { bf: '', pd: '' } } : { ok: true }));
    await ep.route('**/api/inventory-items**', (r) => jf(r, []));
    await ep.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await ep.goto(base, { waitUntil: 'load' });
    await ep.waitForSelector('.card[data-id="oi_e1"]', { state: 'attached', timeout: 15000 });
    await ep.waitForSelector('#pinned-merchants-desktop .pin-chip', { timeout: 10000 });
    await ep.waitForTimeout(800);
    const filtered = () => ep.evaluate(() => document.getElementById('tab-board').classList.contains('is-filtered') && !document.getElementById('global-search-clear').disabled);
    const shown = (id) => ep.evaluate((id) => { const c = document.querySelector('.card[data-id="' + id + '"]'); return !!c && !c.classList.contains('search-hide') && !c.closest('.search-hide'); }, id);
    const esc = async () => { await ep.keyboard.press('Escape'); await ep.waitForTimeout(450); };
    const idle = async () => { await ep.mouse.click(4, 450); await ep.waitForTimeout(150); }; // (a click on empty page: nothing is focused any more)
    const noneFocused = () => ep.evaluate(() => { const a = document.activeElement; return !a || a === document.body || !a.matches('input, textarea, select, [contenteditable]'); });
    // 1. a text search
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(500);
    await idle();
    check('Esc: with a search on and nothing being typed in, Esc clears it (like the ×): text empty, every item back', (await filtered()) && (await noneFocused()) && !(await shown('oi_e2')), '');
    await esc();
    check('...search box empty, the filter off, the other order is visible again, the × disabled', (await ep.locator('#global-search-input').inputValue()) === '' && !(await filtered()) && (await shown('oi_e2')) && (await shown('oi_e1')));
    // 2. a pinned merchant
    await ep.locator('#pinned-merchants-desktop .pin-chip').click(); await ep.waitForTimeout(400);
    check('Esc: (a pinned merchant on) the other order is hidden', (await filtered()) && !(await shown('oi_e2')));
    await esc();
    check('...Esc turns the pinned merchant off too (chip deselected, everything shown)', !(await filtered()) && (await shown('oi_e2')) && !(await ep.locator('#pinned-merchants-desktop .pin-chip').evaluate((e) => e.classList.contains('active'))));
    // 3. the Autoship button
    await ep.locator('#inv-autoship-btn').click(); await ep.waitForTimeout(400);
    check('Esc: (the Autoship filter on) the board is filtered', await filtered());
    await esc();
    check('...Esc turns the Autoship filter off', !(await filtered()) && (await shown('oi_e2')));
    // 4. typing somewhere: Esc belongs to the field, not the filters
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400);
    await ep.locator('.card[data-id="oi_e1"] input[data-field="price"]').click();
    check('Esc: a price field is focused', !(await noneFocused()));
    await esc();
    check('...with a text field focused Esc does NOT clear the filters', await filtered() && (await ep.locator('#global-search-input').inputValue()) === 'Aone');
    await idle(); await esc();
    check('...once nothing is focused, it does', !(await filtered()));
    // 4b. editing a name: Esc lets go of it (the first job of Esc), and only that
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400); await idle();
    const nameSel = '.shipment[data-id="o_e1"] .ship-name';
    await ep.locator(nameSel).click({ button: 'right' });
    check('Esc: right-clicking an order name starts editing it (contenteditable, focused)', await ep.evaluate((s) => { const n = document.querySelector(s); return n.getAttribute('contenteditable') === 'true' && document.activeElement === n; }, nameSel));
    await esc();
    check('Esc while editing an order name removes the focus (and the editing)...', await ep.evaluate((s) => { const n = document.querySelector(s); return document.activeElement !== n && !n.matches(':focus') && n.getAttribute('contenteditable') !== 'true'; }, nameSel), '');
    check('...and that press did nothing else: the filter is still on, the name is as it was', (await filtered()) && (await ep.locator(nameSel).textContent()).trim() === 'Alpha Co');
    await esc();
    check('...the next Esc then clears the filters', !(await filtered()));
    // 4c. the same for a quantity and an item's notes
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400);
    await ep.locator('.card[data-id="oi_e1"] input[data-field="qty"]').click();
    await esc();
    check('Esc while editing a quantity removes the focus and leaves the filters', (await noneFocused()) && (await ep.evaluate(() => { const a = document.activeElement; return !a || !a.matches('input'); })) && await filtered());
    await ep.evaluate(() => { const n = document.querySelector('.card[data-id="oi_e1"] .card-notes'); n.closest('.card').classList.add('notes-open'); n.focus(); });
    check('Esc: an item\'s notes are focused', await ep.evaluate(() => document.activeElement && document.activeElement.classList.contains('card-notes')));
    await esc();
    check('...Esc removes the focus from the notes too, filters untouched', (await ep.evaluate(() => !(document.activeElement && document.activeElement.classList.contains('card-notes')))) && await filtered());
    await idle(); await esc();
    check('...and with nothing focused the next Esc clears the filters', !(await filtered()));
    // 5. a menu is open: Esc closes the menu first
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400); await idle();
    await ep.evaluate(() => document.querySelector('.card[data-id="oi_e1"] [data-act="open-card-menu"]').click());
    await ep.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
    await esc();
    check('Esc with a menu open closes the menu and leaves the filters', (await ep.locator('.ship-ctx-menu').count()) === 0 && await filtered());
    await esc();
    check('...and the next Esc clears them', !(await filtered()));
    // 6. the Inventory window is open: Esc closes it first
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400);
    await ep.locator('#inv-search-link').click(); await ep.waitForSelector('#inv-modal-ov.open', { timeout: 5000 });
    await ep.mouse.click(760, 20); await ep.waitForTimeout(100); // (focus off the Inventory filter box)
    if (!(await noneFocused())) await ep.evaluate(() => document.activeElement.blur());
    await esc();
    check('Esc with the Inventory window open closes it and leaves the filters', !(await ep.evaluate(() => document.getElementById('inv-modal-ov').classList.contains('open'))) && await filtered());
    await esc();
    check('...and the next Esc clears them', !(await filtered()));
    // 7. a selection: Esc clears it first
    await ep.locator('#global-search-input').fill('Aone'); await ep.waitForTimeout(400); await idle();
    const cb = await ep.locator('.card[data-id="oi_e1"]').boundingBox();
    await ep.mouse.move(8, cb.y + cb.height / 2); await ep.mouse.down(); await ep.mouse.move(cb.x + 40, cb.y + cb.height / 2 + 3, { steps: 5 }); await ep.mouse.up();
    await ep.waitForTimeout(200);
    const picked = await ep.evaluate(() => document.querySelectorAll('.card.is-selected').length);
    if (picked === 1) {
      await esc();
      check('Esc with items selected clears the selection and leaves the filters', (await ep.evaluate(() => document.querySelectorAll('.card.is-selected').length)) === 0 && await filtered());
      await esc();
      check('...and the next Esc clears the filters', !(await filtered()));
    } else {
      check('Esc with items selected (the drag-select did not pick the card here: layering not exercised)', false, 'picked ' + picked);
    }
    // 8. nothing to clear: Esc is harmless
    await esc();
    check('Esc with no filter on does nothing (and no errors)', !(await filtered()) && errs.length === 0, JSON.stringify(errs));
    await ec.close();
  }

  // ── A pinned merchant is a search TERM: every order whose name CONTAINS it (not only an exact match) ──
  if (mine('a-pinned-merchant-is-a-search-term')) {
    const pc = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const pp = await pc.newPage();
    const errs = [];
    pp.on('pageerror', (e) => errs.push(String(e)));
    const mkOrder = (id, name, pos) => ({ order_id: id, month: M0.month, year: M0.year, merchant: name, position: pos, status: 'Staged', notes: null, autoship_next_date: D_APPROVED });
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [mkOrder('o_p1', 'Blue Sky Vitamin', 1), mkOrder('o_p2', 'Blue Sky Extra', 2), mkOrder('o_p3', 'Other Co', 3), mkOrder('o_p4', 'Sky High', 4)],
      items: [card('oi_p1', 'o_p1', M0, 1, 1, 'Pone', {}), card('oi_p2', 'o_p2', M0, 2, 1, 'Ptwo', {}), card('oi_p3', 'o_p3', M0, 3, 1, 'Pthree', {}), card('oi_p4', 'o_p4', M0, 4, 1, 'Pfour', {})],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await pp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'st', prev_updated_at: 'st' })));
    await pp.route('**/api/board-settings', (r) => jf(r, r.request().method() === 'GET' ? { pinnedMerchants: ['Blue Sky', 'sky EXT'], dismissedWarnings: [], merchantShorthand: [], notes: '', ynabCategories: { bf: '', pd: '' } } : { ok: true }));
    await pp.route('**/api/inventory-items**', (r) => jf(r, []));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.shipment[data-id="o_p1"]', { state: 'attached', timeout: 15000 });
    await pp.waitForSelector('#pinned-merchants-desktop .pin-chip', { timeout: 10000 });
    await pp.waitForTimeout(800);
    const shown = () => pp.evaluate(() => ['o_p1', 'o_p2', 'o_p3', 'o_p4'].filter((id) => { const s = document.querySelector('.shipment[data-id="' + id + '"]'); return s && !s.classList.contains('search-hide') && s.getClientRects().length > 0; }));
    const rows = () => pp.locator('.warn-row .warn-name').allTextContents().then((a) => a.map((x) => x.trim()).sort());
    const chip = (term) => pp.locator('#pinned-merchants-desktop .pin-chip', { hasText: term });
    check('Pinned merchants: to begin with every order shows, and every order has a Needs Attention row', (await shown()).length === 4 && (await rows()).length === 4, JSON.stringify([await shown(), await rows()]));
    await chip('Blue Sky').click(); await pp.waitForTimeout(500);
    check('Pinning the term "Blue Sky" keeps every order whose name CONTAINS it (Blue Sky Vitamin AND Blue Sky Extra) and hides the rest', JSON.stringify(await shown()) === '["o_p1","o_p2"]', JSON.stringify(await shown()));
    check('...Needs Attention follows: only the rows of orders containing the term', JSON.stringify(await rows()) === '["Blue Sky Extra","Blue Sky Vitamin"]', JSON.stringify(await rows()));
    check('...the chip is the active one, and its tooltip says "containing"', await chip('Blue Sky').evaluate((e) => e.classList.contains('active') && /containing/.test(e.title)));
    await chip('Blue Sky').click(); await pp.waitForTimeout(400);
    check('Clicking the active chip again turns it off: every order is back', (await shown()).length === 4);
    await chip('sky EXT').click(); await pp.waitForTimeout(500);
    check('A term from the MIDDLE of a name, in other capitals ("sky EXT"), matches "Blue Sky Extra" and nothing else', JSON.stringify(await shown()) === '["o_p2"]' && JSON.stringify(await rows()) === '["Blue Sky Extra"]', JSON.stringify([await shown(), await rows()]));
    check('...and only that chip is active', (await chip('sky EXT').evaluate((e) => e.classList.contains('active'))) && !(await chip('Blue Sky').evaluate((e) => e.classList.contains('active'))));
    check('Pinned-term match: no page errors', errs.length === 0, JSON.stringify(errs));
    await pc.close();
  }

  // ── The month strip showing UNFILTERED totals: a month click clears the filters and goes there; with filtered totals it only navigates ──
  if (mine('month-strip-click-with-unfiltered-totals')) {
    const sc = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const sp = await sc.newPage();
    const errs = [];
    sp.on('pageerror', (e) => errs.push(String(e)));
    const model = {
      months: [{ month: M0.month, year: M0.year, position: 1 }, { month: M1.month, year: M1.year, position: 2 }, { month: M2.month, year: M2.year, position: 3 }],
      orders: [
        { order_id: 'o_u0', month: M0.month, year: M0.year, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_u1', month: M1.month, year: M1.year, merchant: 'Beta Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_u2', month: M2.month, year: M2.year, merchant: 'Gamma Co', position: 1, status: 'Staged', notes: null },
      ],
      items: [card('oi_u0', 'o_u0', M0, 1, 1, 'Aone', { price_per_bottle: 10 }), card('oi_u1', 'o_u1', M1, 1, 1, 'Bone', { price_per_bottle: 20 }), card('oi_u2', 'o_u2', M2, 1, 1, 'Cone', { price_per_bottle: 30 })],
    };
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await sp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jf(r, model) : jf(r, { ok: true, updated_at: 'st', prev_updated_at: 'st' })));
    await sp.route('**/api/inventory-items**', (r) => jf(r, []));
    await sp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await sp.goto(base, { waitUntil: 'load' });
    await sp.waitForSelector('.card[data-id="oi_u0"]', { state: 'attached', timeout: 15000 });
    await sp.waitForTimeout(1500);
    const id0 = M0.month + '_' + M0.year, id1 = M1.month + '_' + M1.year, id2 = M2.month + '_' + M2.year;
    const cell = (id) => sp.locator('.month-strip-cell[data-month-id="' + id + '"]');
    const info = (id) => sp.evaluate((id) => { const c = document.querySelector('.month-strip-cell[data-month-id="' + id + '"]'); return { nocol: c.classList.contains('is-nocol'), title: c.title, cur: c.classList.contains('is-current') }; }, id);
    const q = () => sp.locator('#global-search-input').inputValue();
    const filtered = () => sp.evaluate(() => document.getElementById('tab-board').classList.contains('is-filtered'));
    const visible = (card) => sp.evaluate((id) => { const c = document.querySelector('.card[data-id="' + id + '"]'); return !!c && !c.classList.contains('search-hide') && !c.closest('.search-hide'); }, card);
    // 1. filtered totals, a month that HAS a column: it navigates and the filters stay
    await sp.locator('#global-search-input').fill('one'); // matches all three: every month has a column
    await sp.locator('#global-search-input').fill('Aone');
    await sp.waitForTimeout(700);
    check('Strip, filtered totals: the filter hides the other months (no column there)', (await info(id1)).nocol && !(await info(id0)).nocol, JSON.stringify([await info(id0), await info(id1)]));
    await cell(id0).click(); await sp.waitForTimeout(700);
    check('Strip, filtered totals: clicking a month that has a column just navigates (the filter stays on)', (await q()) === 'Aone' && (await filtered()) && (await info(id0)).cur, JSON.stringify([await q(), await info(id0)]));
    // 2. unfiltered totals pinned: a month the filter hides can be clicked -- the filters come off and the board goes there
    await sp.locator('#unfiltered-btn').click();
    await sp.mouse.move(700, 600); await sp.waitForTimeout(300);
    const pinned = await info(id1);
    check('Strip, unfiltered totals pinned: the hidden month is now clickable, and its tip says the filters will clear', !pinned.nocol && /^Clear the filters and go to /.test(pinned.title), JSON.stringify(pinned));
    await cell(id1).click(); await sp.waitForTimeout(1100);
    check('...clicking it clears the search and every other filter, and the strip returns to its normal totals', (await q()) === '' && !(await filtered()) && (await sp.evaluate(() => getComputedStyle(document.getElementById('unfiltered-btn')).display === 'none')), JSON.stringify([await q(), await filtered()]));
    check('...the month is on the board again (its order is back) and it is where the board went (the current month in the strip)', (await visible('oi_u1')) && (await info(id1)).cur && (await visible('oi_u2')) && (await visible('oi_u0')), JSON.stringify([await visible('oi_u1'), await info(id1)]));
    // 3. same with a month that does have a column: pinned means "unfilter and go"
    await sp.locator('#global-search-input').fill('Aone'); await sp.waitForTimeout(600);
    await sp.locator('#unfiltered-btn').click(); await sp.mouse.move(700, 600); await sp.waitForTimeout(300);
    await cell(id2).click(); await sp.waitForTimeout(1100);
    check('Strip, unfiltered totals pinned: any month click unfilters and goes there (Month 3 here)', (await q()) === '' && !(await filtered()) && (await visible('oi_u2')) && (await info(id2)).cur, JSON.stringify([await q(), await filtered(), await info(id2)]));
    // 4. only peeking (hovering the button) leaves the hidden month non-clickable
    await sp.locator('#global-search-input').fill('Aone'); await sp.waitForTimeout(600);
    await sp.locator('#unfiltered-btn').hover(); await sp.waitForTimeout(300);
    check('Hovering the button only peeks: a hidden month stays non-clickable there', (await info(id1)).nocol);
    check('Month strip click: no page errors', errs.length === 0, JSON.stringify(errs));
    await sc.close();
  }

  // ── Dollar figures round (32.80 -> $33, not $32); a Price reads 32.80 when it has cents and 32 when it has none ──
  if (mine('dollar-figures-round-properly')) {
    const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const rp = await rc.newPage();
    const errs = [];
    rp.on('pageerror', (e) => errs.push(String(e)));
    const body = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_rd', month: M0.month, year: M0.year, merchant: 'Round Co', position: 1, status: 'Staged', notes: null }],
      items: [
        card('oi_rd1', 'o_rd', M0, 1, 1, 'Round A', { price_per_bottle: 32.8, order_qty_bottles: 1 }),
        card('oi_rd2', 'o_rd', M0, 1, 2, 'Round B', { price_per_bottle: 32.4, order_qty_bottles: 1 }),
        card('oi_rd3', 'o_rd', M0, 1, 3, 'Round C', { price_per_bottle: 32.5, order_qty_bottles: 1 }),
        card('oi_rd4', 'o_rd', M0, 1, 4, 'Round D', { price_per_bottle: -0.4, order_qty_bottles: 1 }),
      ],
    };
    await rp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }) : r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })));
    await rp.goto(base, { waitUntil: 'load' });
    await rp.waitForSelector('.card[data-id="oi_rd1"]', { timeout: 15000 });
    await rp.waitForTimeout(600);
    const tot = (id) => rp.locator('.card[data-id="' + id + '"] .ototal .amt').textContent().then((s) => s.trim());
    const fld = (id) => rp.locator('.card[data-id="' + id + '"] input[data-field="price"]').inputValue();
    check('Item total: $32.80 reads $33 (rounded, not cut off to $32), $32.40 reads $32, $32.50 reads $33', (await tot('oi_rd1')) === '$33' && (await tot('oi_rd2')) === '$32' && (await tot('oi_rd3')) === '$33', JSON.stringify([await tot('oi_rd1'), await tot('oi_rd2'), await tot('oi_rd3')]));
    check('...and a credit that rounds to nothing reads $0, not -$0', (await tot('oi_rd4')) === '$0', await tot('oi_rd4'));
    check('Price fields show cents when there are cents (32.8 -> 32.80)', (await fld('oi_rd1')) === '32.80' && (await fld('oi_rd2')) === '32.40' && (await fld('oi_rd3')) === '32.50', JSON.stringify([await fld('oi_rd1'), await fld('oi_rd2'), await fld('oi_rd3')]));
    const type = async (id, v) => { const i = rp.locator('.card[data-id="' + id + '"] input[data-field="price"]'); await i.click(); await i.fill(v); await i.blur(); await rp.waitForTimeout(150); return fld(id); };
    check('Typing "32.8" re-formats to 32.80 once you leave the field', (await type('oi_rd1', '32.8')) === '32.80');
    check('...typing "32.0" or "32" shows 32 (no decimals when there are none)', (await type('oi_rd1', '32.0')) === '32' && (await type('oi_rd1', '32')) === '32' && (await tot('oi_rd1')) === '$32');
    check('...".5" and "0.5" read 0.50; a third decimal is rounded to cents (32.456 -> 32.46)', (await type('oi_rd1', '.5')) === '0.50' && (await type('oi_rd1', '0.5')) === '0.50' && (await type('oi_rd1', '32.456')) === '32.46');
    check('...an expression is worked out and, with Show Cents off, rounded to whole dollars (7.5*2 -> 15; 10.25*2 = 20.50 -> 21; 43*.82 = 35.26 -> 35)', (await type('oi_rd1', '7.5*2')) === '15' && (await type('oi_rd1', '10.25*2')) === '21' && (await type('oi_rd1', '43*.82')) === '35');
    check('...a negative keeps its sign (-32.8 -> -32.80) and a blank Price stays blank', (await type('oi_rd1', '-32.8')) === '-32.80' && (await type('oi_rd1', '')) === '');
    check('Rounding/price format: no page errors', errs.length === 0, JSON.stringify(errs));
    await rc.close();
  }

  // ── An Entered order's Status button reads "Receive": one click is the shortcut to Received (the confirmation still gates it) ──
  if (mine('an-entered-order-s-status-button')) {
    const mk = () => ({
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [
        { order_id: 'o_en1', month: M0.month, year: M0.year, merchant: 'Enter One', position: 1, status: 'Entered', notes: null },
        { order_id: 'o_en2', month: M0.month, year: M0.year, merchant: 'Enter Two', position: 2, status: 'Entered', notes: null },
        { order_id: 'o_ord', month: M0.month, year: M0.year, merchant: 'Just Ordered', position: 3, status: 'Ordered', notes: null },
        { order_id: 'o_stg', month: M0.month, year: M0.year, merchant: 'Still Open', position: 4, status: 'Staged', notes: null },
      ],
      items: [
        card('oi_en1', 'o_en1', M0, 1, 1, 'Recv Probe', { price_per_bottle: 10, order_qty_bottles: 2 }),
        card('oi_en2', 'o_en2', M0, 2, 1, 'Recv Probe', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('oi_ord', 'o_ord', M0, 3, 1, 'Recv Probe', { price_per_bottle: 10, order_qty_bottles: 1 }),
        card('oi_stg', 'o_stg', M0, 4, 1, 'Recv Probe', { price_per_bottle: 10, order_qty_bottles: 1 }),
      ],
    });
    const open = async (ctxOpts) => {
      const rc = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...ctxOpts });
      const rp = await rc.newPage();
      const errs = [], logged = [], saved = [];
      rp.on('pageerror', (e) => errs.push(String(e)));
      await rp.route('**/api/orders', (r) => {
        if (r.request().method() === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mk()) });
        try { saved.push(JSON.parse(r.request().postData() || '{}')); } catch { /* ignore */ }
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, updated_at: '2026-01-01T00:00:00Z' }) });
      });
      await rp.route('**/api/inventory-items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 31, name: 'Recv Probe', bottle_size: 60, daily_dose: 1 }]) }));
      await rp.route((u) => new URL(u).pathname === '/api/inventory', (r) => {
        const m = r.request().method();
        if (m === 'POST') { logged.push(JSON.parse(r.request().postData() || '{}')); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
        if (m === 'GET' && !r.request().url().includes('order_id=')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 31, item: 'Recv Probe', type: 'Reset', amount: 100, logged_on: iso(now), order_id: null }]) });
        return r.fulfill({ status: 200, contentType: 'application/json', body: m === 'GET' ? '[]' : '{"ok":true}' });
      });
      await rp.goto(base, { waitUntil: 'load' });
      await rp.waitForSelector('.shipment[data-id="o_en1"]', { state: 'attached', timeout: 15000 });
      await rp.waitForTimeout(700);
      return { rc, rp, errs, logged, saved };
    };
    const info = (rp, sid) => rp.evaluate((sid) => { const b = document.querySelector('.shipment[data-id="' + sid + '"] > .ship-head > .ship-stage-select'); if (!b) return { missing: true, ships: [...document.querySelectorAll('.shipment')].map((s) => s.dataset.id) }; return { label: b.textContent.trim(), receive: b.classList.contains('is-receive'), caret: getComputedStyle(b, '::after').content, aria: b.getAttribute('aria-label') }; }, sid);
    const confirmOpen = (rp) => rp.locator('#recv-confirm-overlay').isVisible().catch(() => false);
    {
      const { rc, rp, errs, logged } = await open({});
      let a = await info(rp, 'o_en1');
      check('Entered: the Status button reads "Receive", with no dropdown caret', a.label === 'Receive' && a.receive && (a.caret === 'none' || a.caret === 'normal'), JSON.stringify(a));
      const o = await info(rp, 'o_ord');
      check('...an Ordered order keeps its "Ordered" label and its caret', o.label === 'Ordered' && !o.receive && /▾/.test(o.caret), JSON.stringify(o));
      const btn = rp.locator('.shipment[data-id="o_en1"] > .ship-head > .ship-stage-select');
      const look = (sel) => rp.evaluate((sel) => { const b = document.querySelector(sel); const s = getComputedStyle(b); return { color: s.color, border: s.borderTopColor, bg: s.backgroundColor }; }, sel);
      const rest = await look('.shipment[data-id="o_en1"] > .ship-head > .ship-stage-select');
      const plain = await look('.shipment[data-id="o_ord"] > .ship-head > .ship-stage-select');
      const addItem = await look('.shipment[data-id="o_stg"] > .ship-head .add-btn');
      check('Receive at rest is monochrome like "+ Item" and the other Status buttons (grey text and border, not teal)', JSON.stringify(rest) === JSON.stringify(plain) && rest.color === addItem.color && rest.border === addItem.border, JSON.stringify({ rest, plain, addItem }));
      await btn.hover(); await rp.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
      const hot = await look('.shipment[data-id="o_en1"] > .ship-head > .ship-stage-select');
      await rp.mouse.move(5, 5); await rp.waitForTimeout(450); // (the Status menu closes)
      await rp.locator('.shipment[data-id="o_stg"] > .ship-head .add-btn').hover();
      await rp.waitForTimeout(300); // ("+ Item" fades its colours over 0.12s)
      const addHot = await look('.shipment[data-id="o_stg"] > .ship-head .add-btn');
      await rp.mouse.move(5, 5); await rp.waitForTimeout(450);
      check('...and turns teal on hover, exactly as "+ Item" does', hot.color !== rest.color && hot.border !== rest.border && hot.color === addHot.color && hot.border === addHot.border, JSON.stringify({ hot, addHot }));
      await btn.hover(); await rp.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
      const items = await rp.locator('.ship-ctx-menu .ship-ctx-item').allTextContents();
      check('Hovering it still shows the whole Status menu (Entered marked), so you can step back', items.join('|') === 'Status (clear)|Approved|Ordered|Entered|Received' && await rp.locator('.ship-ctx-menu .ctx-active').textContent() === 'Entered', items.join('|'));
      await btn.click();
      await rp.waitForSelector('#recv-confirm-overlay', { state: 'visible', timeout: 5000 });
      await rp.waitForSelector('#recv-confirm-body tr .rc-after', { timeout: 8000 });
      check('One click on Receive opens the Confirm Receive dialog straight away (the menu closes; nothing flips yet)', (await confirmOpen(rp)) && (await rp.locator('.ship-ctx-menu').count()) === 0 && (await info(rp, 'o_en1')).label === 'Receive', JSON.stringify(await info(rp, 'o_en1')));
      const row = await rp.evaluate(() => { const tr = document.querySelector('#recv-confirm-body tr'); return tr.textContent.replace(/\s+/g, ' ').trim(); });
      check('...which shows bottles: 100 capsules of a 60-capsule bottle, 2 bottles coming: "1.7 → 3.7 (+2)"', /1\.7\s*→\s*3\.7\s*\(\+2\)/.test(row), row);
      await rp.locator('#recv-confirm-cancel-btn').click(); await rp.waitForTimeout(400);
      check('Cancel leaves the order Entered (still "Receive") and logs nothing', (await info(rp, 'o_en1')).label === 'Receive' && logged.length === 0, JSON.stringify([await info(rp, 'o_en1'), logged]));
      await btn.click(); await rp.waitForSelector('#recv-confirm-body tr .rc-after', { timeout: 8000 });
      await rp.locator('#recv-confirm-approve-btn').click(); await rp.waitForTimeout(900);
      check('Approve: the receipt is logged (2 bottles = 120 capsules) and the order is cleared off the board, as picking Received from the menu always did', logged.some((l) => l.item === 'Recv Probe' && l.type === 'Received' && l.amount === 120) && (await rp.locator('.shipment[data-id="o_en1"]').count()) === 0, JSON.stringify([logged, await rp.locator('.shipment[data-id="o_en1"]').count()]));
      // stepping back through the hover menu: no dialog
      const btn2 = rp.locator('.shipment[data-id="o_en2"] > .ship-head > .ship-stage-select');
      await rp.mouse.move(5, 5); await rp.waitForTimeout(300);
      await btn2.hover(); await rp.waitForSelector('.ship-ctx-menu', { timeout: 3000 });
      await rp.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /^Ordered$/ }).click(); await rp.waitForTimeout(500);
      check('The hover menu steps an Entered order back to Ordered, with no Receive dialog', (await info(rp, 'o_en2')).label === 'Ordered' && !(await confirmOpen(rp)), JSON.stringify(await info(rp, 'o_en2')));
      check('Receive: no page errors', errs.length === 0, JSON.stringify(errs));
      await rc.close();
    }
    {
      // a phone: a tap is the shortcut, holding opens the Status menu
      const { rc, rp, errs } = await open({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
      const cdp = await rc.newCDPSession(rp);
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const center = async (sid) => { const b = await rp.locator('.shipment[data-id="' + sid + '"] > .ship-head > .ship-stage-select').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      await rp.locator('.shipment[data-id="o_en1"]').scrollIntoViewIfNeeded();
      let p = await center('o_en1');
      await touch('touchStart', p.x, p.y); await touch('touchEnd', p.x, p.y);
      await rp.waitForSelector('#recv-confirm-overlay', { state: 'visible', timeout: 5000 });
      check('Phone: a tap on Receive opens the Confirm Receive dialog', await confirmOpen(rp));
      await rp.locator('#recv-confirm-cancel-btn').click(); await rp.waitForTimeout(400);
      p = await center('o_en1');
      await touch('touchStart', p.x, p.y); await rp.waitForTimeout(700);
      const menuWhileHeld = await rp.locator('.ship-ctx-menu').count();
      await touch('touchEnd', p.x, p.y); await rp.waitForTimeout(400);
      check('Phone: holding Receive opens the Status menu instead (and letting go does not also receive)', menuWhileHeld === 1 && (await rp.locator('.ship-ctx-menu').count()) === 1 && !(await confirmOpen(rp)) && (await info(rp, 'o_en1')).label === 'Receive', JSON.stringify([menuWhileHeld, await info(rp, 'o_en1')]));
      check('Phone: no page errors', errs.length === 0, JSON.stringify(errs));
      await rc.close();
    }
  }

  // ── Approving an order's Autoship date approves the items inside it too (and revoking it revokes them) ──
  if (mine('approving-an-order-s-autoship-approves')) {
    const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const rp = await rc.newPage();
    const errs = [];
    rp.on('pageerror', (e) => errs.push(String(e)));
    const link = 'https://shop.example.com/p/1';
    const aBody = {
      months: [{ month: M1.month, year: M1.year, position: 1 }],
      orders: [
        { order_id: 'o_ap', month: M1.month, year: M1.year, merchant: 'Approve Co', position: 1, status: 'Staged', notes: null, autoship_next_date: D_NEXT_MID },
        { order_id: 'o_ap_locked', month: M1.month, year: M1.year, merchant: 'Placed Co', position: 2, status: 'Ordered', notes: null, autoship_next_date: D_NEXT_MID },
      ],
      items: [
        card('oi_ap_a', 'o_ap', M1, 1, 1, 'Ap Alpha', { autoship_link: link, autoship_next_date: D_NEXT_MID }),
        card('oi_ap_b', 'o_ap', M1, 1, 2, 'Ap Beta', { autoship_link: link, autoship_next_date: D_NEXT_MID }),
        card('oi_ap_c', 'o_ap', M1, 1, 3, 'Ap Gamma (no autoship details)', {}),
        card('oi_ap_l', 'o_ap_locked', M1, 2, 1, 'Ap Locked', { autoship_link: link, autoship_next_date: D_NEXT_MID }),
      ],
    };
    const saved = [];
    await rp.route('**/api/orders', (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(aBody) });
      try { saved.push(JSON.parse(r.request().postData() || '{}')); } catch { /* ignore */ }
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, updated_at: '2026-01-01T00:00:00Z' }) });
    });
    await rp.goto(base, { waitUntil: 'load' });
    await rp.waitForSelector('.card[data-id="oi_ap_a"]', { timeout: 15000 });
    await rp.waitForTimeout(600);
    const st = () => rp.evaluate(() => {
      const ap = (id) => { const c = document.querySelector('.card[data-id="' + id + '"] .autoship-date'); return c ? c.classList.contains('is-approved') : null; };
      const sh = document.querySelector('.shipment[data-id="o_ap"]');
      return { a: ap('oi_ap_a'), b: ap('oi_ap_b'), c: ap('oi_ap_c'), locked: ap('oi_ap_l'), orderDate: sh.querySelector('.ship-autoship-date')?.classList.contains('is-approved'), orderApproved: sh.classList.contains('is-approved') };
    });
    let s = await st();
    check('Order approval: to begin with nothing is approved (the order\'s own date, and the items that carry the date)', s.orderDate === false && s.a === false && s.b === false && s.orderApproved === false, JSON.stringify(s));
    await rp.evaluate(() => window.SupplementBoard.setAutoshipApproved('ship', 'o_ap', true));
    await rp.waitForTimeout(300);
    s = await st();
    check('Approving the ORDER\'s Autoship date approves every item inside that carries it', s.orderDate === true && s.a === true && s.b === true, JSON.stringify(s));
    check('...so the whole order reads Approved (it did not before: each item was still pending)', s.orderApproved === true, JSON.stringify(s));
    check('...an item with no Autoship details is covered by the order\'s own approval (nothing of its own to approve)', s.c === null || s.c === false);
    await rp.waitForTimeout(900);
    const lastSave = JSON.stringify(saved[saved.length - 1] || {});
    check('...and it is saved: both items carry the approved date in the save', (lastSave.match(new RegExp('"autoship_approved":"' + D_NEXT_MID + '"', 'g')) || []).length >= 3, lastSave.slice(0, 300));
    check('A placed (Ordered) order is left alone', (await rp.evaluate(() => window.SupplementBoard.setAutoshipApproved('ship', 'o_ap_locked', true)), (await st()).locked !== true));
    await rp.evaluate(() => window.SupplementBoard.setAutoshipApproved('ship', 'o_ap', false));
    await rp.waitForTimeout(300);
    s = await st();
    check('Revoking the order\'s approval revokes its items\' too (one switch for the whole order)', s.orderDate === false && s.a === false && s.b === false && s.orderApproved === false, JSON.stringify(s));
    // the Autoship window's own "Approved" box on an order does the same
    await rp.evaluate(([d, l]) => window.SupplementBoard.saveShipAutoship('o_ap', l, d, true, 1), [D_NEXT_MID, link]);
    await rp.waitForTimeout(300);
    s = await st();
    check('Ticking Approved in the order\'s Autoship window approves its items as well', s.orderDate === true && s.a === true && s.b === true && s.orderApproved === true, JSON.stringify(s));
    await rp.evaluate(([d, l]) => window.SupplementBoard.saveShipAutoship('o_ap', l, d, undefined, 1), [D_NEXT_MID, link]);
    await rp.waitForTimeout(200);
    check('Saving the window without touching the box leaves the approvals as they were', (await st()).a === true && (await st()).orderDate === true);
    // an item approved on its own is still its own business
    await rp.evaluate(() => { window.SupplementBoard.setAutoshipApproved('ship', 'o_ap', false); window.SupplementBoard.setAutoshipApproved('card', 'oi_ap_a', true); });
    await rp.waitForTimeout(300);
    s = await st();
    check('Approving one item alone does not approve the order or its other items', s.a === true && s.b === false && s.orderDate === false, JSON.stringify(s));
    // the order badge: items toggled on / quantity of every item (like Planned / Max)
    await rp.evaluate(() => window.SupplementBoard.setAutoshipApproved('ship', 'o_ap', false));
    const badge = () => rp.evaluate(() => document.querySelector('.shipment[data-id="o_ap"] .scount').textContent.replace(/\s+/g, ' ').trim());
    check('Order badge: 3 items of 1 each, all toggled on, read "3 / 3"', (await badge()) === '3 / 3', await badge());
    await rp.evaluate(() => document.querySelector('.card[data-id="oi_ap_c"] [data-act="toggle-include"]').click());
    await rp.waitForTimeout(300);
    check('Order badge: toggling an item OFF lowers the item count but the 2nd figure still includes it ("2 / 3", not "2 / 2")', (await badge()) === '2 / 3', await badge());
    await rp.evaluate(() => { document.querySelector('.card[data-id="oi_ap_a"] [data-act="toggle-include"]').click(); });
    await rp.waitForTimeout(300);
    check('...and with two toggled off it reads "1 / 3"', (await badge()) === '1 / 3', await badge());
    check('Approval: no page errors', errs.length === 0, JSON.stringify(errs));
    await rc.close();
  }

  // ── Boot: the board's reads start in <head> and are used once; the Inventory figures go in with the first recalculation (or follow, when late) ──
  if (mine('the-board-boots-in-one-pass')) {
    const bootBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_b', month: M0.month, year: M0.year, merchant: 'Beta Co', position: 1, status: 'Staged', notes: null }],
      items: [card('oi_b', 'o_b', M0, 1, 1, 'Betaglu', { price_per_bottle: 26, order_qty_bottles: 2, include_in_total: 1 })],
    };
    const bootRun = async (inventoryDelayMs) => {
      const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      const rp = await rc.newPage();
      const errs = [], seen = { orders: 0, settings: 0, invEvents: 0 };
      rp.on('pageerror', (e) => errs.push(String(e)));
      await rp.addInitScript(() => {
        window.__atReady = null; window.__invEvents = 0;
        document.addEventListener('boardReady', () => { const p = document.querySelector('.card[data-id="oi_b"] .proj'); window.__atReady = p ? p.textContent.trim() : '(no card)'; });
        document.addEventListener('inventoryDataReady', () => { window.__invEvents++; });
      });
      await rp.route('**/api/orders', (r) => { if (r.request().method() === 'GET') seen.orders++; return r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bootBody) }) : r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
      await rp.route('**/api/board-settings', (r) => { if (r.request().method() === 'GET') seen.settings++; return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pinnedMerchants: [], dismissedWarnings: [], merchantShorthand: [], notes: '', ynabCategories: { bf: '', pd: '' } }) }); });
      await rp.route('**/api/inventory-items', async (r) => { if (inventoryDelayMs) await new Promise((x) => setTimeout(x, inventoryDelayMs)); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 41, name: 'Betaglu', bottle_size: 36, daily_dose: 1 }]) }); });
      await rp.route((u) => new URL(u).pathname === '/api/inventory', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: r.request().method() === 'GET' ? JSON.stringify([{ id: 41, item: 'Betaglu', type: 'Reset', amount: 36, logged_on: iso(now), order_id: null }]) : '{"ok":true}' }));
      await rp.goto(base, { waitUntil: 'load' });
      await rp.waitForSelector('.card[data-id="oi_b"]', { timeout: 15000 });
      await rp.waitForFunction(() => window.__bootTimes && window._INV_LOADING === false, null, { timeout: 15000 });
      await rp.waitForFunction(() => window.__invEvents >= 1, null, { timeout: 15000 });
      await rp.waitForSelector('.card[data-id="oi_b"] .proj:not(:empty)', { timeout: 15000 });
      await rp.waitForTimeout(300);
      const out = await rp.evaluate(() => ({ atReady: window.__atReady, now: document.querySelector('.card[data-id="oi_b"] .proj').textContent.trim(), times: window.__bootTimes, invEvents: window.__invEvents }));
      await rc.close();
      return { ...out, seen, errs };
    };
    const quick = await bootRun(0);
    check('Boot: /api/orders and /api/board-settings are each read once (the <head> prefetch is the board\'s read, not an extra one)', quick.seen.orders === 1 && quick.seen.settings === 1, JSON.stringify(quick.seen));
    check('Boot: Inventory figures that are in time go in with the first drawing (run-out already shown when the board is ready)', quick.times.inventoryWithBoard === true && quick.atReady && quick.atReady !== '(no card)' && /\d/.test(quick.atReady), JSON.stringify([quick.atReady, quick.times]));
    check('Boot: ...announced once (inventoryDataReady), and the board reports how long it took', quick.invEvents === 1 && quick.times.readyMs >= 0 && quick.times.ordersLoadedMs >= 0, JSON.stringify([quick.invEvents, quick.times]));
    const late = await bootRun(1300); // slower than the board waits for them
    check('Boot: Inventory that is late does not hold the board up: it is drawn without, and the figures follow', late.times.inventoryWithBoard === false && (!late.atReady || !/\d/.test(late.atReady) || late.atReady === '(no card)' || late.atReady === '') && /\d/.test(late.now), JSON.stringify([late.atReady, late.now, late.times]));
    check('Boot: ...once only (no second load of the Inventory)', late.invEvents === 1, String(late.invEvents));
    check('Boot: no page errors', quick.errs.length === 0 && late.errs.length === 0, JSON.stringify([quick.errs, late.errs]));
  }

  // ── "Punt" on one recurring item: its series moves on to the next occurrence, Inventory is untouched ──
  if (mine('punt-on-one-recurring-item')) {
    const rc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const rp = await rc.newPage();
    const logged = [], patched = [], errs = [];
    rp.on('pageerror', (e) => errs.push(String(e)));
    const rBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [{ order_id: 'o_e', month: M0.month, year: M0.year, merchant: 'Evvy Co', position: 1, status: 'Staged', notes: null }],
      items: [
        card('oi_ev', 'o_e', M0, 1, 1, 'Evvy', { price_per_bottle: 10, order_qty_bottles: 2, recur: 6 }),
        card('oi_plain', 'o_e', M0, 1, 2, 'Plainy', { price_per_bottle: 5, order_qty_bottles: 1 }),
      ],
    };
    const rItems = [{ id: 31, name: 'Evvy', bottle_size: 60, daily_dose: 1 }, { id: 32, name: 'Plainy', bottle_size: 30, daily_dose: 1 }];
    const rLog = [{ id: 31, item: 'Evvy', type: 'Reset', amount: 10, logged_on: iso(now), order_id: null }, { id: 32, item: 'Plainy', type: 'Reset', amount: 10, logged_on: iso(now), order_id: null }];
    await rp.route('**/api/orders', (r) => { if (r.request().method() === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rBody) }); patched.push(JSON.parse(r.request().postData() || '{}')); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, updated_at: 'e' + patched.length, prev_updated_at: 'e' }) }); });
    await rp.route('**/api/inventory-items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rItems) }));
    await rp.route((u) => new URL(u).pathname === '/api/inventory', (r) => {
      const m = r.request().method();
      if (m !== 'GET') { logged.push(m); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
      if (!r.request().url().includes('order_id=')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rLog) });
      return r.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await rp.goto(base, { waitUntil: 'load' });
    await rp.waitForSelector('.card[data-id="oi_ev"]', { state: 'attached', timeout: 15000 });
    await rp.waitForTimeout(1500);
    const before = await rp.evaluate(() => { const g = [...document.querySelectorAll('.card[data-id]')].filter((c) => c.dataset.ghostOf === 'oi_ev'); return { n: g.length, ghostMonths: g.map((c) => c.closest('.month').dataset.id) }; });
    const menu = async (id) => { await rp.evaluate((i) => document.querySelector('.card[data-id="' + i + '"] [data-act="open-card-menu"]').click(), id); await rp.waitForSelector('.ship-ctx-menu'); return rp.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => ({ t: e.textContent.trim(), off: e.classList.contains('ctx-disabled') }))); };
    const closeMenu = async () => { await rp.keyboard.press('Escape'); await rp.mouse.click(5, 5); await rp.waitForTimeout(200); };
    let items = await menu('oi_plain');
    check('Punt: a NON-recurring item has no Punt entry at all', !items.some((i) => i.t === 'Punt'), JSON.stringify(items.slice(0, 3)));
    await closeMenu();
    items = await menu('oi_ev');
    check('Punt: a recurring item lists Punt right under Delete, enabled', items[0].t === 'Delete' && items[1].t === 'Punt' && !items[1].off && !items.some((i) => /Mark as Received/.test(i.t)), JSON.stringify(items.slice(0, 3)));
    check('...and it has later copies to be kicked to', before.n >= 1, JSON.stringify(before));
    await rp.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Punt' }).click();
    await rp.waitForTimeout(900);
    check('Punt: no Receive confirmation opens, and Inventory is not written to', !(await rp.locator('#recv-confirm-overlay').isVisible().catch(() => false)) && (await rp.locator('#recv-confirm-body').isVisible().catch(() => false)) === false && logged.length === 0, JSON.stringify(logged));
    const after = await rp.evaluate(() => ({ evGone: !document.querySelector('.card[data-id="oi_ev"]'), plain: !!document.querySelector('.card[data-id="oi_plain"]'), plainInOrder: document.querySelector('.card[data-id="oi_plain"]')?.closest('.shipment')?.dataset.id }));
    check('Punt: the item leaves its month and the rest of its order stays', after.evGone && after.plain && after.plainInOrder === 'o_e', JSON.stringify(after));
    const newRoot = await rp.evaluate((ghostMonths) => { const m = document.querySelector('.month[data-id="' + ghostMonths[0] + '"]'); return [...m.querySelectorAll('.card[data-id]')].filter((c) => !c.dataset.ghostOf && /Evvy/.test(c.textContent)).length; }, before.ghostMonths);
    check('...and the series moved on: the next copy (6 months out) is now the real item, no longer a projection', newRoot === 1, String(newRoot));
    check('...and it is saved, with no page errors', patched.some((p) => JSON.stringify(p).includes('oi_ev')) && errs.length === 0, JSON.stringify({ n: patched.length, errs }));
    await rc.close();
  }

  // ── Black Friday / Prime Day: Spent comes from YNAB memo tags, and the settings dialog controls them ──
  if (mine('black-friday-prime-day-spent')) {
    const Y = now.getMonth() <= 10 ? now.getFullYear() : now.getFullYear() + 1; // year of the next Nov
    const MON3 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const yc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await yc.addInitScript(() => { localStorage.setItem('np_ynab_token', 'tok'); localStorage.setItem('np_ynab_budget_id', 'b1'); });
    const yp = await yc.newPage();
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const ymMonths = [];
    for (let k = 0; k < 9; k++) { const d = new Date(Y, 9 + k, 1); ymMonths.push({ month: MON3[d.getMonth()], year: d.getFullYear() }); if (d.getMonth() === 10) ymMonths.push({ month: 'Black Friday', year: d.getFullYear() }); if (d.getMonth() === 5) ymMonths.push({ month: 'Prime Day', year: d.getFullYear() }); }
    await yp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? { months: ymMonths.map((m, p) => ({ ...m, position: p + 1, notes: '' })), orders: [], items: [] } : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
    await yp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    const catPosts = [];
    await yp.route('**/api/board-settings', (r) => {
      if (r.request().method() === 'GET') return jf(r, { pinnedMerchants: [], dismissedWarnings: [], ynabCategories: { bf: 'Black Friday Deals', pd: 'Prime Deals' } });
      const b = JSON.parse(r.request().postData() || '{}'); if (b.action === 'ynab-categories-set') catPosts.push(b); return jf(r, { ok: true });
    });
    await yp.route('**/api/inventory-items', (r) => jf(r, []));
    await yp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    const p2 = (n) => String(n).padStart(2, '0');
    const d = (y, m, day) => y + '-' + p2(m) + '-' + p2(day);
    const txns = [
      { date: d(Y, 11, 25), amount: -100000, memo: 'Supplements #blackFriday sale', category_id: 'c_h' },
      { date: d(Y, 11, 5),  amount: -200000, memo: 'regular order', category_id: 'c_h' },
      { date: d(Y, 12, 3),  amount: -50000,  memo: 'late one #BLACKFRIDAY', category_id: 'c_h' },
      { date: d(Y, 12, 9),  amount: -100000, memo: 'regular again', category_id: 'c_h' },
      { date: d(Y + 1, 1, 5), amount: -20000, memo: '#blackFriday', category_id: 'c_h' },
      { date: d(Y, 11, 26), amount: -999000, memo: '#blackFriday but not Health', category_id: 'c_f' },
      { date: d(Y, 11, 27), amount: -77000,  memo: '#blackFridayNope not the tag', category_id: 'c_h' },
      { date: d(Y + 1, 2, 5), amount: -40000, memo: '#blackFriday outside the three months', category_id: 'c_h' },
      { date: d(Y + 1, 6, 10), amount: -40000, memo: '#primeDay gadget', category_id: 'c_f' }, // tagged, but not in the Health group: no
      { date: d(Y, 12, 5), amount: -25000, memo: 'no tag at all', category_id: 'c_bfc' },        // in the Black Friday category: yes (rule 2)
      { date: d(Y + 1, 6, 12), amount: -40000, memo: '', category_id: 'c_pdc' },                  // in the Prime Day category: yes (rule 2)
      { date: d(Y + 1, 3, 12), amount: -10000, memo: '', category_id: 'c_bfc' },                  // Black Friday category but outside the window: no
    ];
    const activity = { [d(Y, 11, 1)]: -100000 - 200000 - 77000, [d(Y, 12, 1)]: -150000, [d(Y + 1, 1, 1)]: -20000 };
    let sinceDates = [], syncs = 0;
    await yp.route('https://api.ynab.com/v1/**', (r) => {
      const u = new URL(r.request().url()), path = u.pathname.replace('/v1', '');
      if (path === '/budgets/b1/categories') return jf(r, { data: { category_groups: [{ name: 'Health', categories: [{ id: 'c_h', name: 'Supplements' }] }, { name: 'Fun', categories: [{ id: 'c_f', name: 'Fun Money' }, { id: 'c_bfc', name: 'Black Friday Deals' }, { id: 'c_pdc', name: 'Prime Deals' }] }] } });
      if (path === '/budgets/b1/scheduled_transactions') return jf(r, { data: { scheduled_transactions: [{ date_next: d(Y, 11, 28), amount: -30000, memo: '#blackFriday scheduled', category_id: 'c_h' }] } });
      if (path === '/budgets/b1/transactions') { sinceDates.push(u.searchParams.get('since_date')); syncs++; return jf(r, { data: { transactions: txns } }); }
      const mm = /^\/budgets\/b1\/months\/(\d{4}-\d{2}-\d{2})$/.exec(path);
      if (mm) return jf(r, { data: { month: { categories: [{ category_group_name: 'Health', deleted: false, activity: activity[mm[1]] || 0 }, { category_group_name: 'Fun', deleted: false, activity: -5000 }] } } });
      return r.fulfill({ status: 404, body: '{}' });
    });
    await yp.goto(base, { waitUntil: 'load' });
    await yp.waitForSelector('.month[data-id="Black Friday_' + Y + '"]', { state: 'attached', timeout: 15000 });
    await yp.waitForTimeout(1500);
    const spent = (id) => yp.locator('.month[data-id="' + id + '"] .spentv').first().textContent().then((s) => parseFloat(s.replace(/[^0-9.-]/g, '')));
    const nov = await spent('Nov_' + Y), bfv = await spent('Black Friday_' + Y), dec = await spent('Dec_' + Y), jan = await spent('Jan_' + (Y + 1));
    check('YNAB: Black Friday = (tag AND in the Health group) -- $170 posted + $30 scheduled -- OR in the Black Friday category ($25, no tag needed) = $225; a tag outside Health ($999 Fun) and a category line outside the window do not count', bfv === 225, String(bfv));
    check('YNAB: only the Health lines leave the ordinary month they were dated in (Nov $277, Dec $100, Jan $0 -- the category-rule line was never in Health)', nov === 277 && dec === 100 && jan === 0, JSON.stringify({ nov, dec, jan }));
    check('YNAB: Prime Day = its category too ($40 in the Prime Day category; the tagged non-Health $40 is not counted)', (await spent('Prime Day_' + (Y + 1))) === 40, String(await spent('Prime Day_' + (Y + 1))));
    check('YNAB: the transactions request reaches back to the first window (Nov 1) -- or further, to cover the last 10 days', sinceDates.length > 0 && sinceDates.every((s) => s <= d(Y, 11, 1)), JSON.stringify(sinceDates));
    // the settings dialog
    await yp.locator('#settings-btn').click();
    await yp.locator('#config-ynab').click();
    await yp.waitForSelector('#ynab-cfg-group', { state: 'visible' });
    const cfgVals = await yp.evaluate(() => ({ g: document.getElementById('ynab-cfg-group').value, bf: document.getElementById('ynab-cfg-bf').value, pd: document.getElementById('ynab-cfg-pd').value }));
    check('Settings > Configure YNAB Matching: defaults are Health / #blackFriday / #primeDay', cfgVals.g === 'Health' && cfgVals.bf === '#blackFriday' && cfgVals.pd === '#primeDay', JSON.stringify(cfgVals));
    const catVals = await yp.evaluate(() => ({ bf: document.getElementById('ynab-cfg-bfcat').value, pd: document.getElementById('ynab-cfg-pdcat').value, labels: [...document.querySelectorAll('#ynab-cfg-overlay label')].map((l) => l.textContent.trim()), placeholders: [...document.querySelectorAll('#ynab-cfg-overlay input')].map((i) => i.placeholder) }));
    check('…and the two category fields hold the names stored in the database', catVals.bf === 'Black Friday Deals' && catVals.pd === 'Prime Deals', JSON.stringify(catVals));
    check('YNAB Matching dialog: every label is in proper case ("Black Friday Category", "... Tag", "... Name")', JSON.stringify(catVals.labels) === JSON.stringify(['Category Group Name', 'Black Friday Tag', 'Prime Day Tag', 'Black Friday Category', 'Prime Day Category']) && catVals.placeholders.every((p) => p === p.replace(/\b[a-z]/g, (c) => c) && !/\bcategory name\b/.test(p)), JSON.stringify(catVals));
    await yp.locator('#ynab-cfg-bf').fill('BFRIDAY');
    await yp.locator('#ynab-cfg-save').click();
    await yp.waitForTimeout(1500);
    const stored = await yp.evaluate(() => ({ g: localStorage.getItem('np_ynab_group'), bf: localStorage.getItem('np_ynab_tag_bf'), pd: localStorage.getItem('np_ynab_tag_pd') }));
    check('…saving stores the group and the tags (a missing # is added) and re-syncs', stored.g === 'Health' && stored.bf === '#BFRIDAY' && stored.pd === '#primeDay' && syncs >= 2, JSON.stringify({ stored, syncs }));
    const nov2 = await spent('Nov_' + Y), bf2 = await spent('Black Friday_' + Y);
    check('…and the new tag drives the matching (nothing carries #BFRIDAY, so only the category rule is left: Black Friday $25; Nov back to $407 with its scheduled one)', bf2 === 25 && nov2 === 407, JSON.stringify({ nov2, bf2 }));
    check('…the category names are saved to the database too (unchanged here)', catPosts.length >= 1 && catPosts[catPosts.length - 1].bf === 'Black Friday Deals' && catPosts[catPosts.length - 1].pd === 'Prime Deals', JSON.stringify(catPosts));
    await yp.locator('#settings-btn').click(); await yp.locator('#config-ynab').click();
    await yp.locator('#ynab-cfg-bfcat').fill('Something Else');
    await yp.locator('#ynab-cfg-save').click(); await yp.waitForTimeout(1500);
    check('…changing the Black Friday category is saved to the database and drives the matching (now nothing matches: $0)', catPosts[catPosts.length - 1].bf === 'Something Else' && (await spent('Black Friday_' + Y)) === 0, JSON.stringify({ last: catPosts[catPosts.length - 1], bf: await spent('Black Friday_' + Y) }));
    // selecting text with a drag that ends outside the dialog must not close it; only a click that begins on the backdrop does
    await yp.locator('#settings-btn').click(); await yp.locator('#config-ynab').click();
    await yp.waitForSelector('#ynab-cfg-group', { state: 'visible' });
    const gb = await yp.locator('#ynab-cfg-group').boundingBox();
    await yp.mouse.move(gb.x + 30, gb.y + gb.height / 2); await yp.mouse.down();
    for (let k = 1; k <= 6; k++) await yp.mouse.move(gb.x + 30 - k * 40, gb.y + gb.height / 2 + k * 30);
    await yp.mouse.up(); await yp.waitForTimeout(250);
    check('YNAB Matching dialog: dragging to select text in a box and letting go outside the dialog does NOT close it', await yp.locator('#ynab-cfg-overlay').isVisible());
    await yp.mouse.click(5, 300); await yp.waitForTimeout(250);
    check('…while a plain click on the dark backdrop still closes it', !(await yp.locator('#ynab-cfg-overlay').isVisible()));
    await yc.close();
  }

  // ── Black Friday orders cover December run-outs, Prime Day orders cover July's (clock fixed at Nov 12, 2026) ──
  if (mine('black-friday-orders-cover-december')) {
    const fixed = new Date(2026, 10, 12, 12, 0, 0);
    const day0 = new Date(2026, 10, 12);
    const dTo = (y, m, d) => Math.round((new Date(y, m, d) - day0) / 86400000);
    const fc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await fc.clock.setFixedTime(fixed);
    const fp = await fc.newPage();
    fp.on('pageerror', (e) => errors.push('BF/PD test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const mk = (id, month, year, name, pos) => ({ order_item_id: id, order_id: null, month, year, block_position: pos, item_position: 1, supplement: name, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: 1 });
    const names = [['Bf Covered', 2026, 11, 20], ['Bf Early Covered', 2026, 11, 3], ['Bf Control', 2026, 11, 21], ['Pd Covered', 2027, 6, 20], ['Pd Control', 2027, 6, 21], ['Pd Early Covered', 2027, 6, 3]];
    // huge bottles, so the order's own bottle pushes the NEXT run-out far past the board (it would otherwise be flagged in a later month, correctly)
    const invItems = names.map(([n], k) => ({ id: 50 + k, name: n, bottle_size: 20000, daily_dose: 1 }));
    const invLog = names.map(([n, y, m, d], k) => ({ id: 80 + k, item: n, type: 'Reset', amount: dTo(y, m, d), logged_on: '2026-11-12', order_id: null }));
    const months = [['Nov', 2026], ['Black Friday', 2026], ['Dec', 2026], ['Jan', 2027], ['Feb', 2027], ['Mar', 2027], ['Apr', 2027], ['May', 2027], ['Jun', 2027], ['Prime Day', 2027], ['Jul', 2027], ['Aug', 2027]];
    const items = [mk('c1', 'Black Friday', 2026, 'Bf Covered', 1), mk('c2', 'Black Friday', 2026, 'Bf Early Covered', 2), mk('c3', 'Prime Day', 2027, 'Pd Covered', 1), mk('c4', 'Prime Day', 2027, 'Pd Early Covered', 2)];
    await fp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? { months: months.map(([m, y], p) => ({ month: m, year: y, position: p + 1, notes: '' })), orders: [], items } : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
    await fp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await fp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await fp.route('**/api/inventory-items', (r) => jf(r, invItems));
    await fp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, r.request().method() === 'GET' ? invLog : { ok: true }));
    await fp.goto(base, { waitUntil: 'load' });
    await fp.waitForSelector('.month[data-id="Prime Day_2027"]', { state: 'attached', timeout: 15000 });
    await fp.waitForTimeout(1500);
    const warned = await fp.evaluate(() => [...document.querySelectorAll('.month-warn .warn-name')].map((e) => e.textContent.trim()));
    check('Black Friday: items ordered there are not flagged as running out in December (or in the first week of December)', !warned.includes('Bf Covered') && !warned.includes('Bf Early Covered'), JSON.stringify(warned));
    check('Prime Day: items ordered there are not flagged as running out in July (or in the first week of July)', !warned.includes('Pd Covered') && !warned.includes('Pd Early Covered'), JSON.stringify(warned));
    check('…while items with no order in either column still are', warned.includes('Bf Control') && warned.includes('Pd Control'), JSON.stringify(warned));
    await fc.close();
  }

  // ── Preemptive on a Black Friday / Prime Day order: just "pin it to the top of the column, in its own section" ──
  if (mine('preemptive-on-a-black-friday')) {
    const pc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await pc.clock.setFixedTime(new Date(2026, 10, 12, 12, 0, 0));
    const pp = await pc.newPage();
    pp.on('pageerror', (e) => errors.push('pin test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const months = [['Nov', 2026], ['Black Friday', 2026], ['Dec', 2026], ['Jan', 2027]];
    const orders = [['p_a', 'Alpha Co', 1], ['p_b', 'Beta Co', 2], ['p_c', 'Gamma Co', 3]].map(([id, name, pos]) => ({ order_id: id, month: 'Black Friday', year: 2026, merchant: name, position: pos, status: 'Staged', notes: null }));
    const items = orders.map((o, k) => ({ order_item_id: 'pi' + k, order_id: o.order_id, month: 'Black Friday', year: 2026, block_position: o.position, item_position: 1, supplement: 'Item ' + o.merchant, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: 1 }));
    const pPatches = [];
    await pp.route('**/api/orders', (r) => {
      if (r.request().method() === 'GET') return jf(r, { months: months.map(([m, y], p) => ({ month: m, year: y, position: p + 1, notes: '' })), orders, items });
      pPatches.push(JSON.parse(r.request().postData() || '{}'));
      return jf(r, { ok: true, updated_at: 'x', prev_updated_at: 'x' });
    });
    await pp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await pp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await pp.route('**/api/inventory-items', (r) => jf(r, []));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.month[data-id="Black Friday_2026"] .shipment', { state: 'attached', timeout: 15000 });
    await pp.waitForTimeout(1000);
    const bfShips = () => pp.evaluate(() => [...document.querySelectorAll('.month[data-id="Black Friday_2026"] > .month-list > .shipment')].map((s) => ({ name: s.querySelector('.ship-name').textContent.trim(), on: s.querySelector(':scope > .ship-head > .ship-preempt').classList.contains('is-on') })));
    const btnShown = await pp.evaluate(() => { const b = document.querySelector('.month[data-id="Black Friday_2026"] .shipment .ship-preempt'); return getComputedStyle(b).display !== 'none'; });
    check('Black Friday: orders have the Preemptive button again', btnShown);
    check('Black Friday: nothing is "automatically" preemptive', (await bfShips()).every((s) => !s.on));
    await pp.evaluate(() => document.querySelector('.shipment[data-id="p_c"] > .ship-head > .ship-preempt').click());
    await pp.waitForTimeout(700);
    const seq = await pp.evaluate(() => [...document.querySelectorAll('.month[data-id="Black Friday_2026"] > .month-list > *')].map((n) => n.classList.contains('month-pre-head') ? 'pre-head' : n.classList.contains('month-in-head') ? 'in-head' : n.classList.contains('shipment') ? n.querySelector('.ship-name').textContent.trim() + (n.querySelector(':scope > .ship-head > .ship-preempt.is-on') ? '*' : '') : null).filter(Boolean));
    check('Black Friday: marking an order Preemptive pins it to the top, in a "Preemptive Orders" section above the rest', JSON.stringify(seq) === JSON.stringify(['pre-head', 'Gamma Co*', 'in-head', 'Alpha Co', 'Beta Co']), JSON.stringify(seq));
    const mirrors = await pp.evaluate(() => document.querySelectorAll('.month-preempt .pre-host').length);
    check('Black Friday: a pinned order is NOT previewed in any other month', mirrors === 0, String(mirrors));
    check('Black Friday: the pin is saved (preemptive = 1)', pPatches.some((p) => ((p.orders || {}).set || []).some((s) => s.key.order_id === 'p_c' && s.cols.preemptive === 1)), JSON.stringify(pPatches.slice(-1)));
    await pp.evaluate(() => document.querySelector('.shipment[data-id="p_c"] > .ship-head > .ship-preempt').click());
    await pp.waitForTimeout(700);
    const seq2 = await pp.evaluate(() => [...document.querySelectorAll('.month[data-id="Black Friday_2026"] > .month-list > .shipment')].map((n) => n.querySelector('.ship-name').textContent.trim() + (n.querySelector(':scope > .ship-head > .ship-preempt.is-on') ? '*' : '')));
    check('Black Friday: clicking again unpins it (back to the ordinary section)', !seq2.some((s) => s.endsWith('*')) && (await pp.locator('.month[data-id="Black Friday_2026"] .month-pre-head').count()) === 0, JSON.stringify(seq2));
    await pc.close();
  }

  // ── YNAB matching: Ordered / Approved orders move to Entered when a recent Health transaction pays for them ──
  if (mine('ynab-matching-ordered-approved-orders')) {
    const mc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await mc.clock.setFixedTime(new Date(2026, 10, 12, 12, 0, 0)); // Nov 12, 2026
    await mc.addInitScript(() => { localStorage.setItem('np_ynab_token', 'tok'); localStorage.setItem('np_ynab_budget_id', 'b1'); });
    const mp = await mc.newPage();
    mp.on('pageerror', (e) => errors.push('ynab match test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const MONTHS = [['Nov', 2026], ['Dec', 2026], ['Jan', 2027]];
    const ord = (id, name, mon, pos, status = 'Ordered') => ({ order_id: id, month: mon, year: mon === 'Jan' ? 2027 : 2026, merchant: name, position: pos, status, notes: null });
    const it = (id, orderId, mon, price, extra = {}) => ({ order_item_id: id, order_id: orderId, month: mon, year: mon === 'Jan' ? 2027 : 2026, block_position: 1, item_position: 1, supplement: 'Thing ' + id, price_per_bottle: price, order_qty_bottles: 1, include_in_total: 1, ...extra });
    const model = {
      months: MONTHS.map(([m, y], p) => ({ month: m, year: y, position: p + 1, notes: '' })),
      orders: [
        ord('m_a1', 'Amazon', 'Nov', 1), ord('m_a2', 'Amazon', 'Dec', 1), ord('m_ih', 'iHerb', 'Nov', 2, 'Staged'),
        ord('m_tol', 'Tol Co', 'Nov', 3), ord('m_far', 'Far Co', 'Nov', 4), ord('m_old', 'Old Co', 'Nov', 5), ord('m_oth', 'Other Co', 'Nov', 6),
      ],
      items: [
        it('mi_a1', 'm_a1', 'Nov', 100), it('mi_a2', 'm_a2', 'Dec', 100),
        it('mi_ih', 'm_ih', 'Nov', 50, { autoship_next_date: '2026-11-20', autoship_approved: '2026-11-20' }), // an Approved order
        it('mi_tol', 'm_tol', 'Nov', 55), it('mi_far', 'm_far', 'Nov', 55), it('mi_old', 'm_old', 'Nov', 40), it('mi_oth', 'm_oth', 'Nov', 30),
      ],
    };
    const mPatches = [];
    await mp.route('**/api/orders', (r) => {
      if (r.request().method() === 'GET') return jf(r, model);
      const body = JSON.parse(r.request().postData() || '{}'); mPatches.push(body); applyPatch(model, body);
      return jf(r, { ok: true, updated_at: 'x' + mPatches.length, prev_updated_at: 'x' });
    });
    await mp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await mp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await mp.route('**/api/inventory-items', (r) => jf(r, []));
    await mp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    const tx = (id, date, payee, amt, cat = 'c_h', memo = '') => ({ id, date, payee_name: payee, amount: -Math.round(amt * 1000), memo, category_id: cat });
    const txns = [
      tx('t_a', '2026-11-10', 'Amazon', 100, 'c_h', 'Magnesium + D'),
      tx('t_a_other', '2026-11-10', 'Amazon', 100, 'c_f'), // not in the Health group: ignored
      tx('t_ih', '2026-11-11', 'iHerb', 49),
      tx('t_tol', '2026-11-11', 'Tol Co', 56.5), // within $2 of a $55 max
      tx('t_far', '2026-11-11', 'Far Co', 58),   // $3 off: no
      tx('t_old', '2026-10-20', 'Old Co', 40),   // 23 days ago: no
    ];
    let txCalls = 0;
    await mp.route('https://api.ynab.com/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname.replace('/v1', '');
      if (path === '/budgets/b1/categories') return jf(r, { data: { category_groups: [{ name: 'Health', categories: [{ id: 'c_h' }] }, { name: 'Fun', categories: [{ id: 'c_f' }] }] } });
      if (path === '/budgets/b1/scheduled_transactions') return jf(r, { data: { scheduled_transactions: [] } });
      if (path === '/budgets/b1/transactions') { txCalls++; return jf(r, { data: { transactions: txns } }); }
      return jf(r, { data: { month: { categories: [] } } });
    });
    const state = () => mp.evaluate(() => Object.fromEntries([...document.querySelectorAll('.shipment')].map((s) => [s.dataset.id, {
      label: s.querySelector(':scope > .ship-head > .ship-stage-select').textContent.trim(),
      link: getComputedStyle(s.querySelector(':scope > .ship-head > .ship-ynab')).display !== 'none',
      title: s.querySelector(':scope > .ship-head > .ship-ynab').title,
    }])));
    await mp.goto(base, { waitUntil: 'load' });
    await mp.waitForSelector('.shipment[data-id="m_a1"]', { state: 'attached', timeout: 15000 });
    await mp.waitForTimeout(2500);
    let st = await state();
    check('YNAB matching: an Ordered order whose payee, date (within 10 days) and amount ($100 max) match moves to Entered', st.m_a1.label === 'Receive' && st.m_a1.link, JSON.stringify(st.m_a1));
    check('…one transaction pays for ONE order: the later Ordered "Amazon" ($100, December) is left alone', st.m_a2.label === 'Ordered' && !st.m_a2.link, JSON.stringify(st.m_a2));
    check('…an Approved order matches too ($49 against a $50 max)', st.m_ih.label === 'Receive' && st.m_ih.link, JSON.stringify(st.m_ih));
    check('…an amount within $2 matches ($56.50 against $55)', st.m_tol.label === 'Receive' && st.m_tol.link, JSON.stringify(st.m_tol));
    check('…a $3 difference, a transaction older than 10 days, and orders nothing paid for are left alone', ['m_far', 'm_old', 'm_oth'].every((k) => st[k].label === 'Ordered' && !st[k].link), JSON.stringify([st.m_far, st.m_old, st.m_oth]));
    check('…the link icon has the transaction in its tooltip (date, payee, memo, amount)', /2026-11-10/.test(st.m_a1.title) && /Amazon/.test(st.m_a1.title) && /Magnesium \+ D/.test(st.m_a1.title) && /100/.test(st.m_a1.title), st.m_a1.title);
    const a1 = model.orders.find((o) => o.order_id === 'm_a1');
    check('…and the transaction id is saved on the order (never reused)', a1.ynab_txn_id === 't_a' && a1.status === 'Entered' && JSON.parse(a1.ynab_txn).payee === 'Amazon', JSON.stringify(a1));
    check('…a second sync with the same transactions changes nothing more (the id is already spent)', await (async () => { const n = mPatches.length; await mp.reload({ waitUntil: 'load' }); await mp.waitForSelector('.shipment[data-id="m_a1"]', { state: 'attached' }); await mp.waitForTimeout(2200); const s2 = await state(); return mPatches.length === n && s2.m_a2.label === 'Ordered' && s2.m_a1.label === 'Receive' && s2.m_a1.link; })());
    // stepping back by hand: the link goes, 'n/a' is stored, and it is never matched again
    await mp.evaluate(() => document.querySelector('.shipment[data-id="m_a1"] .stage-btn[data-stage="ordered"]').click());
    await mp.waitForTimeout(800);
    st = await state();
    const a1b = model.orders.find((o) => o.order_id === 'm_a1');
    check('manually moving it back to Ordered removes the link icon and stores "n/a" as its transaction id', st.m_a1.label === 'Ordered' && !st.m_a1.link && a1b.ynab_txn_id === 'n/a' && !a1b.ynab_txn, JSON.stringify({ s: st.m_a1, a1b }));
    await mp.reload({ waitUntil: 'load' }); await mp.waitForSelector('.shipment[data-id="m_a1"]', { state: 'attached' }); await mp.waitForTimeout(2200);
    st = await state();
    check('…and a later sync does not move it again', st.m_a1.label === 'Ordered' && !st.m_a1.link && model.orders.find((o) => o.order_id === 'm_a1').ynab_txn_id === 'n/a', JSON.stringify(st.m_a1));
    await mc.close();
  }

  // ── Inventory "Track via Separate Budget": out of Planned / Spent, still in Max ──
  if (mine('inventory-track-via-separate-budget')) {
    const sc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await sc.clock.setFixedTime(new Date(2026, 10, 12, 12, 0, 0));
    // a stand-in visualViewport the test can shrink, like a phone's keyboard coming up
    await sc.addInitScript(() => { const fake = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, scale: 1, width: innerWidth, height: innerHeight }); Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true }); window.__fakeVV = fake; });
    const sp = await sc.newPage();
    sp.on('pageerror', (e) => errors.push('separate budget test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const cardRow = (id, orderId, name, price, bp, ip) => ({ order_item_id: id, order_id: orderId, month: 'Nov', year: 2026, block_position: bp, item_position: ip, supplement: name, price_per_bottle: price, order_qty_bottles: 1, include_in_total: 1 });
    const board = {
      months: [['Nov', 2026], ['Black Friday', 2026], ['Dec', 2026]].map(([m, y], p) => ({ month: m, year: y, position: p + 1, notes: '' })),
      orders: [
        { order_id: 'sb_o1', month: 'Nov', year: 2026, merchant: 'Mixed Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'sb_o2', month: 'Nov', year: 2026, merchant: 'Placed Co', position: 2, status: 'Ordered', notes: null },
      ],
      items: [cardRow('sb_a', 'sb_o1', 'Sep Item', 50, 1, 1), cardRow('sb_b', 'sb_o1', 'Plain Item', 30, 1, 2), cardRow('sb_c', null, 'Sep Item', 20, 3, 1), cardRow('sb_d', 'sb_o2', 'Sep Item', 40, 2, 1), cardRow('sb_e', 'sb_o2', 'Plain Item', 10, 2, 2),
        { ...cardRow('sb_f', null, 'Bf Only Item', 15, 1, 1), month: 'Black Friday' }],
    };
    const invItems = [{ id: 71, name: 'Sep Item', bottle_size: 60, daily_dose: 1, separate_budget: 1 }, { id: 72, name: 'Plain Item', bottle_size: 60, daily_dose: 1, separate_budget: 0 }, { id: 73, name: 'Bf Only Item', bottle_size: 60, daily_dose: 1, separate_budget: 0 }];
    const itemPatches = [], itemPosts = [];
    await sp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? board : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
    await sp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await sp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await sp.route('**/api/inventory-items**', (r) => {
      const m = r.request().method();
      if (m === 'PATCH') { const id = new URL(r.request().url()).searchParams.get('id'); const body = JSON.parse(r.request().postData() || '{}'); itemPatches.push({ id, body }); const it = invItems.find((x) => String(x.id) === id); if (it) Object.assign(it, body); return jf(r, { ok: true }); }
      if (m === 'POST') { const body = JSON.parse(r.request().postData() || '{}'); itemPosts.push(body); invItems.push({ id: 90 + itemPosts.length, ...body }); return jf(r, { ok: true }); }
      return jf(r, invItems);
    });
    await sp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, r.request().method() === 'GET' ? [{ id: 1, item: 'Plain Item', type: 'Reset', amount: 60, logged_on: '2026-11-12', order_id: null }] : { ok: true }));
    await sp.goto(base, { waitUntil: 'load' });
    await sp.waitForSelector('.card[data-id="sb_a"]', { state: 'attached', timeout: 15000 });
    await sp.waitForTimeout(1800);
    const num = (s) => parseFloat(String(s).replace(/[^0-9.-]/g, ''));
    const figs = () => sp.evaluate(() => {
      const m = document.querySelector('.month[data-id="Nov_2026"]');
      const ship = m.querySelector('.shipment[data-id="sb_o1"]');
      return { shipTot: ship.querySelector('.ship-total .amt').textContent, shipMax: ship.querySelector('.ship-total .ship-max').textContent, spent: m.querySelector('.spentv').textContent, planned: m.querySelector('.plannedv').textContent, max: m.querySelector('.maxv').textContent };
    });
    let f = await figs();
    check('Separate Budget: the order\'s Planned total leaves the item out, its Max keeps it ($30 / $80)', num(f.shipTot) === 30 && num(f.shipMax) === 80, JSON.stringify(f));
    check('Separate Budget: Spent (an Ordered order) leaves it out too -- only the $10 plain item', num(f.spent) === 10, JSON.stringify(f));
    check('Separate Budget: the month\'s Planned leaves the items out ($10 + $30) while Max keeps them ($10 + 80 + 20 loose)', num(f.planned) === 40 && num(f.max) === 110, JSON.stringify(f));
    const grey = await sp.evaluate(() => { const bg = (id) => getComputedStyle(document.querySelector('.card[data-id="' + id + '"] .incl-toggle .sw')).backgroundColor; return { sep: bg('sb_a'), plain: bg('sb_b'), sepClass: document.querySelector('.card[data-id="sb_a"]').classList.contains('separate-budget') }; });
    check('Separate Budget: its enabled toggle is grey (#999), an ordinary item\'s keeps the accent colour', grey.sepClass && grey.sep === 'rgb(153, 153, 153)' && grey.plain !== 'rgb(153, 153, 153)', JSON.stringify(grey));
    // the Inventory table: a checkbox right of the name
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(700);
    const boxes = await sp.evaluate(() => { const row = (k) => document.querySelector('#inv-body tr[data-key="' + k + '"]'); const sepRow = row('sep item'), plainRow = row('plain item'); const nm = sepRow.querySelector('.inv-name-text').getBoundingClientRect(), cb = sepRow.querySelector('.inv-sb-chk').getBoundingClientRect(); return { sep: sepRow.querySelector('.inv-sb-chk').checked, plain: plainRow.querySelector('.inv-sb-chk').checked, rightOfName: cb.left > nm.right, ownColumn: !!sepRow.querySelector('td.inv-sb-cell .inv-sb-chk') && sepRow.querySelector('td.inv-sb-cell').previousElementSibling.classList.contains('inv-name'), header: [...document.querySelectorAll('#inv-table thead th')].slice(0, 2).map((h) => h.textContent.trim()) }; });
    check('Inventory: a "Separate Budget" column (with its header) right after Item holds each item\'s checkbox, reflecting its setting', boxes.sep === true && boxes.plain === false && boxes.rightOfName && boxes.ownColumn && boxes.header[1] === 'Separate Budget', JSON.stringify(boxes));
    const nextCells = await sp.evaluate(() => Object.fromEntries(['sep item', 'plain item', 'bf only item'].map((k) => [k, document.querySelector('#inv-body tr[data-key="' + k + '"] .inv-next-order').textContent.trim()])));
    check('Inventory "Next Order" counts Black Friday / Prime Day columns (an item ordered only in Black Friday shows it), and the earlier real month still wins', nextCells['bf only item'] === 'Black Friday' && nextCells['plain item'] === 'Nov' && nextCells['sep item'] === 'Nov', JSON.stringify(nextCells));
    const tick = await sp.evaluate(() => { const cs = getComputedStyle(document.querySelector('#inv-body tr[data-key="sep item"] .inv-sb-chk')); return { appearance: cs.appearance, bg: cs.backgroundColor, img: cs.backgroundImage }; });
    check('Separate Budget: a checked box is teal with a WHITE check mark (drawn by hand, not the browser\'s dark tick)', tick.appearance === 'none' && /^url\(/.test(tick.img) && decodeURIComponent(tick.img).includes("stroke='#fff'") && tick.bg !== 'rgba(0, 0, 0, 0)', JSON.stringify(tick));
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-sb-chk').click();
    await sp.waitForTimeout(900);
    check('Inventory: ticking it saves separate_budget = 1 for that item', itemPatches.length === 1 && itemPatches[0].id === '72' && itemPatches[0].body.separate_budget === 1, JSON.stringify(itemPatches));
    check('Inventory: …and the box STAYS ticked (it used to flip straight back)', await sp.evaluate(() => document.querySelector('#inv-body tr[data-key="plain item"] .inv-sb-chk').checked), 'reverted');
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-sb-chk').click();
    await sp.waitForTimeout(900);
    check('Inventory: unticking saves 0 and it stays unticked', itemPatches.length === 2 && itemPatches[1].body.separate_budget === 0 && !(await sp.evaluate(() => document.querySelector('#inv-body tr[data-key="plain item"] .inv-sb-chk').checked)), JSON.stringify(itemPatches));
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-sb-chk').click();
    await sp.waitForTimeout(900);
    await sp.locator('#inv-modal-close').click(); await sp.waitForTimeout(500);
    f = await figs();
    check('…and the board follows at once: both items are out of Planned now ($0 / $80), Max unchanged', num(f.shipTot) === 0 && num(f.shipMax) === 80, JSON.stringify(f));
    // Inventory's Next Order link clears a board filter that would hide the card
    await sp.evaluate(() => document.getElementById('warn-only-btn').click());
    await sp.waitForTimeout(300);
    check('(setup) the Attention filter is on and hides the orders', await sp.evaluate(() => document.getElementById('warn-only-btn').classList.contains('active') && document.querySelector('.card[data-id="sb_f"]').classList.contains('search-hide')));
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(500);
    await sp.locator('#inv-body tr[data-key="bf only item"] .inv-next-order').click();
    await sp.waitForTimeout(900);
    check('Inventory > Next Order: clears the board filter (Attention) and shows the card', await sp.evaluate(() => !document.getElementById('warn-only-btn').classList.contains('active') && !document.getElementById('filters-btn').classList.contains('active') && !document.querySelector('.card[data-id="sb_f"]').classList.contains('search-hide') && !document.querySelector('#inv-modal-ov').classList.contains('open')));
    // a Dose / Day edit: the item's run-out metrics on the board give way to a spinner until the board has the new numbers
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(500);
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-dose').click();
    await sp.locator('#inv-body tr[data-key="plain item"] input.inv-edit-input').fill('2');
    await sp.locator('#inv-body tr[data-key="plain item"] input.inv-edit-input').press('Enter');
    await sp.waitForTimeout(800);
    const during = await sp.evaluate(() => { const c = document.querySelector('.card[data-id="sb_b"]'); return { boardLoading: c.classList.contains('proj-loading'), spinner: getComputedStyle(c.querySelector('.proj'), '::after').content, hidden: getComputedStyle(c.querySelector('.proj > *')).visibility, rowLoading: document.querySelector('#inv-body tr[data-key="plain item"]').classList.contains('inv-loading'), otherItemLoading: document.querySelector('.card[data-id="sb_a"]').classList.contains('proj-loading') }; });
    check('Dose edit: the item\'s run-out metrics on the board are replaced by a spinner (old figures hidden), other items untouched, and the Inventory row is back to normal', during.boardLoading && during.spinner !== 'none' && during.hidden === 'hidden' && !during.rowLoading && !during.otherItemLoading, JSON.stringify(during));
    await sp.locator('#inv-modal-close').click(); await sp.waitForTimeout(1500);
    const done = await sp.evaluate(() => ({ stuck: document.querySelectorAll('.card.proj-loading').length, dose: document.querySelector('.card[data-id="sb_b"] .dose-tag')?.textContent }));
    check('…and once the board has the new numbers the spinner is gone and the figures show the new dose (2x)', done.stuck === 0 && done.dose === '2x', JSON.stringify(done));
    // an On Hand edit: same spinner on the board until the new run-out is computed
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(500);
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-onhand').click();
    await sp.locator('#inv-body tr[data-key="plain item"] input.inv-edit-input').fill('77');
    await sp.locator('#inv-body tr[data-key="plain item"] input.inv-edit-input').press('Enter');
    await sp.waitForTimeout(800);
    const duringOh = await sp.evaluate(() => { const c = document.querySelector('.card[data-id="sb_b"]'); return { boardLoading: c.classList.contains('proj-loading'), spinner: getComputedStyle(c.querySelector('.proj'), '::after').content, hidden: getComputedStyle(c.querySelector('.proj > *')).visibility, otherItemLoading: document.querySelector('.card[data-id="sb_a"]').classList.contains('proj-loading') }; });
    check('On Hand edit: the item\'s run-out metrics on the board are replaced by a spinner (old figures hidden), other items untouched', duringOh.boardLoading && duringOh.spinner !== 'none' && duringOh.hidden === 'hidden' && !duringOh.otherItemLoading, JSON.stringify(duringOh));
    await sp.locator('#inv-modal-close').click(); await sp.waitForTimeout(1500);
    check('…and the spinner is gone once the board has the new numbers', await sp.evaluate(() => document.querySelectorAll('.card.proj-loading').length === 0));
    // re-saving the SAME On Hand changes nothing, so no spinner
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(500);
    await sp.locator('#inv-body tr[data-key="plain item"] .inv-onhand').click();
    await sp.locator('#inv-body tr[data-key="plain item"] input.inv-edit-input').press('Enter');
    await sp.waitForTimeout(600);
    check('On Hand: saving it unchanged does not start a spinner', await sp.evaluate(() => document.querySelectorAll('.card.proj-loading').length === 0));
    await sp.locator('#inv-modal-close').click(); await sp.waitForTimeout(800);
    // Add Item: the checkbox right of the Item Name
    await sp.locator('#inv-search-link').click();
    await sp.waitForSelector('#inv-modal-ov.open'); await sp.waitForTimeout(500);
    await sp.locator('#inv-filter-item').fill('Brand New Thing');
    await sp.locator('#inv-filter-item').press('Enter');
    await sp.waitForSelector('#snm-name', { state: 'visible' }); await sp.waitForTimeout(250);
    const dlg = await sp.evaluate(() => { const n = document.getElementById('snm-name').getBoundingClientRect(), c = document.getElementById('snm-sb').getBoundingClientRect(); return { rightOf: c.left >= n.right - 1, sameRow: Math.abs((c.top + c.height / 2) - (n.top + n.height / 2)) < 12, unchecked: !document.getElementById('snm-sb').checked }; });
    check('Add Item: the Separate Budget checkbox is on the right of Item Name (unchecked by default)', dlg.rightOf && dlg.sameRow && dlg.unchecked, JSON.stringify(dlg));
    const boxSize = await sp.evaluate(() => { const r = document.getElementById('snm-sb').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
    check('Add Item: …and it is a normal small checkbox (not stretched across the dialog)', boxSize.w <= 20 && boxSize.h <= 20, JSON.stringify(boxSize));
    // a phone's keyboard comes up: the dialog re-centres in the visible area above it, and returns when it goes
    const midY = () => sp.evaluate(() => { const m = document.querySelector('#snm-overlay > .scan-modal').getBoundingClientRect(); const o = document.getElementById('snm-overlay').getBoundingClientRect(); return { cy: Math.round(m.top + m.height / 2), bottom: Math.round(o.bottom), ih: innerHeight }; });
    const noKb = await midY();
    await sp.evaluate(() => { const v = window.__fakeVV; v.height = innerHeight - 340; v.dispatchEvent(new Event('resize')); });
    await sp.waitForTimeout(250);
    const kb = await midY();
    check('Add Item on a phone: with the keyboard up the dialog sits centred in the visible space above it (not where it was)', kb.bottom === kb.ih - 340 && Math.abs(kb.cy - (kb.ih - 340) / 2) <= 4 && kb.cy < noKb.cy - 100, JSON.stringify({ noKb, kb }));
    await sp.evaluate(() => { const v = window.__fakeVV; v.height = innerHeight; v.dispatchEvent(new Event('resize')); });
    await sp.waitForTimeout(250);
    const back = await midY();
    check('…and it goes back to the middle of the screen when the keyboard closes', Math.abs(back.cy - noKb.cy) <= 2 && back.bottom === back.ih, JSON.stringify({ noKb, back }));
    await sp.locator('#snm-sb').check();
    await sp.locator('#snm-confirm-btn').click(); await sp.waitForTimeout(900);
    check('Add Item: the new item is saved with separate_budget = 1', itemPosts.length === 1 && itemPosts[0].name === 'Brand New Thing' && itemPosts[0].separate_budget === 1, JSON.stringify(itemPosts));
    await sc.close();
  }

  // ── carry-forward: the next month starts after a completed order's bottle -- logged or not ──
  if (mine('carry-forward-the-next-month')) {
    const cc = await browser.newContext({ viewport: { width: 1500, height: 800 } });
    await cc.clock.setFixedTime(new Date(2026, 10, 19, 12, 0, 0)); // Nov 19, 2026
    const cp = await cc.newPage();
    cp.on('pageerror', (e) => errors.push('carry-forward test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const it = (id, oid, month, price) => ({ order_item_id: id, order_id: oid, month, year: 2026, block_position: 1, item_position: 1, supplement: 'Cand', price_per_bottle: price, order_qty_bottles: 1, include_in_total: 1 });
    const run = async (orders, items, log) => {
      const pg = await cc.newPage();
      await pg.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? { months: [{ month: 'Nov', year: 2026, position: 1 }, { month: 'Black Friday', year: 2026, position: 2 }], orders, items } : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
      await pg.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
      await pg.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
      await pg.route('**/api/inventory-items**', (r) => jf(r, [{ id: 1, name: 'Cand', bottle_size: 120, daily_dose: 1 }]));
      await pg.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, r.request().method() === 'GET' ? log : { ok: true }));
      await pg.goto(base, { waitUntil: 'load' });
      await pg.waitForSelector('.card[data-id="c_bf"]', { state: 'attached' });
      await pg.waitForTimeout(1800);
      const txt = await pg.evaluate(() => Object.fromEntries(['c_a', 'c_b', 'c_bf'].map((id) => [id, (document.querySelector('.card[data-id="' + id + '"] .proj')?.textContent || '').replace(/\s+/g, ' ')])));
      await pg.close();
      return txt;
    };
    const nov = (id, name, status) => ({ order_id: id, month: 'Nov', year: 2026, merchant: name, position: 1, status });
    const bf = { order_id: 'o_bf', month: 'Black Friday', year: 2026, merchant: 'iHerb', position: 1, status: 'Staged' };
    const reset = { id: 1, item: 'Cand', type: 'Reset', amount: 6, logged_on: '2026-11-19', order_id: null };
    const ordered = (oid) => ({ id: 2, item: 'Cand', type: 'Ordered', amount: 120, logged_on: '2026-11-19', order_id: oid });
    // one logged Entered order, plus a second Entered order that holds the same item with no inventory row
    // two completed orders of the item (the second one's Include toggle OFF -- a placed order counts anyway), then Black Friday
    const both = await run([nov('o_a', 'Blue Sky', 'Entered'), nov('o_b', 'iHerb', 'Entered'), bf], [it('c_a', 'o_a', 'Nov', 95), { ...it('c_b', 'o_b', 'Nov', 71), include_in_total: 0 }, it('c_bf', 'o_bf', 'Black Friday', 71)], [reset, ordered('o_a'), { ...ordered('o_b'), id: 3 }]);
    check('completed orders: the first starts from the inventory baseline (6d, 11/25) and ends 3/25/27', /6d/.test(both.c_a) && /11\/25/.test(both.c_a) && /3\/25\/27/.test(both.c_a), both.c_a);
    check('completed orders stack: the SECOND completed order of the item starts where the first left off (3/25/27) and runs another bottle (7/23/27) -- even with its toggle off', /126d/.test(both.c_b) && /3\/25\/27/.test(both.c_b) && /7\/23\/27/.test(both.c_b), both.c_b);
    check('carry-forward: Black Friday then starts after BOTH completed orders (7/23/27)', /246d/.test(both.c_bf) && /7\/23\/27/.test(both.c_bf), both.c_bf);
    // only an unlogged Entered order
    const solo = await run([nov('o_b', 'iHerb', 'Entered'), bf], [it('c_b', 'o_b', 'Nov', 71), it('c_bf', 'o_bf', 'Black Friday', 71)], [reset]);
    check('carry-forward: an Entered order with no inventory row still counts for the next month (starts after its bottle)', /126d/.test(solo.c_bf) && /3\/25\/27/.test(solo.c_bf), solo.c_bf);
    // an order placed (Entered) BEFORE another order of the item was received: the card starts from On Hand as it is NOW (that other
    // receipt included), not from the log's figure as of the day this order was placed
    const late = await run([nov('o_a', 'Blue Sky', 'Entered'), bf], [it('c_a', 'o_a', 'Nov', 95), it('c_bf', 'o_bf', 'Black Friday', 71)], [
      { id: 1, item: 'Cand', type: 'Reset', amount: 6, logged_on: '2026-11-01', order_id: null },
      { id: 2, item: 'Cand', type: 'Received', amount: 120, logged_on: '2026-11-05', order_id: null },
      { id: 3, item: 'Cand', type: 'Ordered', amount: 120, logged_on: '2026-11-10', order_id: 'o_a' },
      { id: 4, item: 'Cand', type: 'Received', amount: 120, logged_on: '2026-11-15', order_id: 'o_old' }, // another order, received after this one was placed
    ]);
    check('Entered order: its run-out starts from On Hand now, including an order received after it was placed (228d left, not 108d)', /228d/.test(late.c_a) && !/108d/.test(late.c_a), late.c_a);
    check('...and the next month carries on from there (228d + this order\'s 120 bottles)', /348d/.test(late.c_a) || /348d/.test(late.c_bf), late.c_a + ' | ' + late.c_bf);
    await cc.close();
  }

  // ── projections stuck in a completed order (never ordered, no inventory row, earlier than their root) are removed ──
  if (mine('projections-stuck-in-a-completed')) {
    const gc = await browser.newContext({ viewport: { width: 1500, height: 800 } });
    await gc.clock.setFixedTime(new Date(2026, 10, 19, 12, 0, 0));
    const gp = await gc.newPage();
    gp.on('pageerror', (e) => errors.push('stray projection test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const row = (id, oid, month, name, extra = {}) => ({ order_item_id: id, order_id: oid, month, year: 2026, block_position: 1, item_position: 1, supplement: name, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: 1, ...extra });
    const gModel = {
      months: [{ month: 'Nov', year: 2026, position: 1 }, { month: 'Black Friday', year: 2026, position: 2 }],
      orders: [{ order_id: 'g_nov', month: 'Nov', year: 2026, merchant: 'iHerb', position: 1, status: 'Entered' }, { order_id: 'g_bf', month: 'Black Friday', year: 2026, merchant: 'iHerb', position: 1, status: 'Staged' }],
      items: [
        row('c_k2', 'g_nov', 'Nov', 'K2'),
        row('g_legit', 'g_nov', 'Nov', 'Legit', { recur: 6, recur_source: 'c_boron' }), // placed with the order (has a log row)
        row('g_stray', 'g_nov', 'Nov', 'Boron', { recur: 6, recur_source: 'c_boron' }), // never ordered, no log row, earlier than its root
        row('c_boron', 'g_bf', 'Black Friday', 'Boron', { recur: 6 }),
        row('c_k2root', 'g_bf', 'Black Friday', 'K2', { recur: 6 }),
        row('g_k2x', 'g_nov', 'Nov', 'K2', { recur: 6, recur_source: 'c_k2root', order_qty_bottles: 3 }), // the same item as a logged real line, but 3 more bottles the log never saw
      ],
    };
    const gPatches = [];
    await gp.route('**/api/orders', (r) => { if (r.request().method() === 'GET') return jf(r, gModel); const b = JSON.parse(r.request().postData() || '{}'); gPatches.push(b); applyPatch(gModel, b); return jf(r, { ok: true, updated_at: 'x', prev_updated_at: 'x' }); });
    await gp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await gp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await gp.route('**/api/inventory-items**', (r) => jf(r, [{ id: 1, name: 'K2', bottle_size: 60, daily_dose: 1 }, { id: 2, name: 'Boron', bottle_size: 60, daily_dose: 1 }, { id: 3, name: 'Legit', bottle_size: 60, daily_dose: 1 }]));
    await gp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, r.request().method() === 'GET' ? [
      { id: 1, item: 'K2', type: 'Reset', amount: 30, logged_on: '2026-11-10', order_id: null }, { id: 2, item: 'Boron', type: 'Reset', amount: 30, logged_on: '2026-11-10', order_id: null }, { id: 3, item: 'Legit', type: 'Reset', amount: 30, logged_on: '2026-11-10', order_id: null },
      { id: 4, item: 'K2', type: 'Ordered', amount: 60, logged_on: '2026-11-19', order_id: 'g_nov' }, { id: 5, item: 'Legit', type: 'Ordered', amount: 60, logged_on: '2026-11-19', order_id: 'g_nov' },
    ] : { ok: true }));
    await gp.goto(base, { waitUntil: 'load' });
    await gp.waitForSelector('.card[data-id="c_k2"]', { state: 'attached', timeout: 15000 });
    await gp.waitForTimeout(2500);
    const left = await gp.evaluate(() => [...document.querySelectorAll('.shipment[data-id="g_nov"] > .ship-body > .card .card-name')].map((n) => n.textContent.trim()).sort());
    check('completed order: a projection that was never ordered (no inventory row, earlier than its root) is removed, what was actually ordered stays (an extra projection of an item that IS logged goes too: only what the log covers stays)', JSON.stringify(left) === JSON.stringify(['K2', 'Legit']), JSON.stringify(left));
    check('…and the removal is saved', !gModel.items.some((i) => i.order_item_id === 'g_stray') && gModel.items.some((i) => i.order_item_id === 'g_legit'), JSON.stringify(gModel.items.filter((i) => i.order_id === 'g_nov').map((i) => i.order_item_id)));
    check('…while the real Black Friday item is untouched', await gp.evaluate(() => !!document.querySelector('.month[data-id="Black Friday_2026"] .card[data-id="c_boron"]')));
    await gc.close();
  }

  // ── a Price worked out from an expression ("43*.82") is whole dollars while Show Cents is OFF; with it on, to the cent ──
  if (mine('a-worked-out-price-is-whole')) {
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    for (const cents of [false, true]) {
      const wc = await browser.newContext({ viewport: { width: 1300, height: 800 } });
      await wc.addInitScript((on) => { try { localStorage.setItem('np_show_cents', on ? '1' : '0'); } catch {} }, cents);
      const wp = await wc.newPage();
      wp.on('pageerror', (e) => errors.push('worked-out price: ' + String(e)));
      const mdl = {
        months: [{ month: M0.month, year: M0.year, position: 1 }],
        orders: [{ order_id: 'wp_o', month: M0.month, year: M0.year, merchant: 'Amazon', position: 1, status: 'Staged' }],
        items: [{ order_item_id: 'wp_a', order_id: 'wp_o', month: M0.month, year: M0.year, block_position: 1, item_position: 1, supplement: 'Alpha', price_per_bottle: 10, order_qty_bottles: 1, include_in_total: 1, untracked: 1 }],
      };
      await wp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? mdl : { ok: true, updated_at: 'x' }));
      await wp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
      await wp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
      await wp.route('**/api/inventory-items**', (r) => jf(r, []));
      await wp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
      await wp.goto(base, { waitUntil: 'load' });
      await wp.waitForSelector('.card[data-id="wp_a"] input[data-field="price"]', { state: 'attached', timeout: 15000 });
      const price = wp.locator('.card[data-id="wp_a"] input[data-field="price"]'), qty = wp.locator('.card[data-id="wp_a"] input[data-field="qty"]');
      const typeIn = async (loc, text) => { await loc.fill(text); await loc.blur(); await wp.waitForTimeout(150); return loc.inputValue(); };
      const worked = await typeIn(price, '43*.82');
      check('Show Cents ' + (cents ? 'on' : 'off') + ': "43*.82" in Price reads ' + (cents ? '35.26' : '35'), worked === (cents ? '35.26' : '35'), worked);
      const plain = await typeIn(price, '32.80');
      check('Show Cents ' + (cents ? 'on' : 'off') + ': a plain number typed by hand is kept as typed (32.80)', plain === '32.80', plain);
      const half = await typeIn(price, '12.5*2.5');
      check('Show Cents ' + (cents ? 'on' : 'off') + ': "12.5*2.5" = 31.25 reads ' + (cents ? '31.25' : '31'), half === (cents ? '31.25' : '31'), half);
      const q = await typeIn(qty, '.5*3');
      check('Show Cents ' + (cents ? 'on' : 'off') + ': Qty keeps its decimals ("1.5" reads 1.5)', q === '1.5', q);
      await wc.close();
    }
  }

  // ── phone: a card with no run-out line (no Inventory link) gives its name the row, with its Autoship date at the right end ──
  // (the name used to be held to the 90px a run-out row has to leave room for -- and the date badge took a slice of that, leaving a few letters)
  if (mine('phone-a-card-with-no-run-out')) {
    const pc = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    await pc.clock.setFixedTime(new Date(2026, 11, 5, 12, 0, 0));
    const pp = await pc.newPage();
    pp.on('pageerror', (e) => errors.push('phone no-run-out card: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const row = (id, name, pos, extra = {}) => ({ order_item_id: id, order_id: 'p_o', month: 'Dec', year: 2026, block_position: 1, item_position: pos, supplement: name, price_per_bottle: 20, order_qty_bottles: 1, include_in_total: 1, ...extra });
    const dated = { autoship_next_date: '2026-12-07', autoship_link: 'https://a.example' };
    const pModel = {
      months: [{ month: 'Dec', year: 2026, position: 1 }],
      orders: [{ order_id: 'p_o', month: 'Dec', year: 2026, merchant: 'Amazon', position: 1, status: 'Staged' }],
      items: [
        row('p_tracked', 'Aloe Water', 1, dated), // has Inventory: a run-out line with the date inline
        row('p_ft', 'Complete Multivitamin Daily', 2, { untracked: 1, ...dated }), // no Inventory: the date is a badge
        row('p_long', 'An Extraordinarily Long Free Text Item Name That Will Never Fit On One Phone Row', 3, { untracked: 1, ...dated }),
        row('p_nodate', 'Reusable Shopping Bags Large Set', 4, { untracked: 1 }),
      ],
    };
    await pp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? pModel : { ok: true, updated_at: 'x' }));
    await pp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await pp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await pp.route('**/api/inventory-items**', (r) => jf(r, [{ id: 1, name: 'Aloe Water', bottle_size: 28, daily_dose: 1 }]));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, r.request().method() === 'GET' ? [{ id: 1, item: 'Aloe Water', type: 'Reset', amount: 60, logged_on: '2026-12-01', order_id: null }] : { ok: true }));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.card[data-id="p_tracked"] .proj .autoship-date', { state: 'attached', timeout: 15000 });
    await pp.waitForTimeout(1500);
    const m = await pp.evaluate(() => {
      const shown = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
      const info = (id) => {
        const c = document.querySelector('.card[data-id="' + id + '"]'), name = c.querySelector('.card-name'), badge = c.querySelector('.autoship-date-badge'), pv = c.querySelector('.proj .pv');
        const cr = c.getBoundingClientRect(), cs = getComputedStyle(c), br = badge.getBoundingClientRect();
        return {
          noProj: c.classList.contains('no-proj'), nameW: Math.round(name.getBoundingClientRect().width), truncated: name.scrollWidth > name.clientWidth + 1,
          badgeShown: shown(badge), badgeInside: br.left >= cr.left && br.right <= cr.right + 0.5,
          contentRight: cr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth),
          badgeRight: br.right, badgeTextRight: br.right - parseFloat(getComputedStyle(badge).paddingRight),
          pvTextRight: pv && shown(pv) ? pv.getBoundingClientRect().right - parseFloat(getComputedStyle(pv).paddingRight) : null,
        };
      };
      return { tracked: info('p_tracked'), ft: info('p_ft'), long: info('p_long'), nodate: info('p_nodate') };
    });
    check('phone: a card with a run-out line keeps its 90px name box (unchanged)', !m.tracked.noProj && Math.abs(m.tracked.nameW - 90) <= 1, JSON.stringify(m.tracked));
    check('phone: a card with no run-out line gives its name the row (far more than the 90px a run-out row gets) and nothing is cut off', m.ft.noProj && m.ft.nameW >= 200 && !m.ft.truncated, JSON.stringify(m.ft));
    check('phone: …even with an Autoship date badge beside it (it was left with ~40px, "Com…")', m.ft.badgeShown && m.ft.nameW >= 200, JSON.stringify(m.ft));
    check('phone: the date badge sits at the right end of the row, not tucked against the name', m.ft.badgeShown && Math.abs(m.ft.badgeRight - m.ft.contentRight) <= 1, `${m.ft.badgeRight} vs ${m.ft.contentRight}`);
    check('phone: …its date lines up with the run-out dates of the rows around it (same right edge)', m.ft.pvTextRight == null && m.tracked.pvTextRight != null && Math.abs(m.ft.badgeTextRight - m.tracked.pvTextRight) <= 1.5, `${m.ft.badgeTextRight} vs ${m.tracked.pvTextRight}`);
    check('phone: a name too long for the row ellipsizes (never under 90px) and the date stays inside the card at the right', m.long.truncated && m.long.nameW >= 90 && m.long.badgeInside && Math.abs(m.long.badgeRight - m.long.contentRight) <= 1, JSON.stringify(m.long));
    check('phone: a no-run-out card with no date gets the row for its name too (was 90px)', m.nodate.noProj && m.nodate.nameW >= 250 && !m.nodate.truncated, JSON.stringify(m.nodate));
    await pc.close();
  }

  // ── Settings > "Sort Items Manually" (off by default): items inside an order sort themselves ──
  if (mine('settings-sort-items-manually-off')) {
    const qc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await qc.addInitScript(() => { try { localStorage.setItem('np_sort_manual', '0'); } catch {} }); // (the default: off)
    const qp = await qc.newPage();
    qp.on('pageerror', (e) => errors.push('sort test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const row = (id, name, price, pos, extra = {}) => ({ order_item_id: id, order_id: 'q_o', month: 'Nov', year: 2026, block_position: 1, item_position: pos, supplement: name, price_per_bottle: price, order_qty_bottles: 1, include_in_total: 1, ...extra });
    const qModel = {
      months: [{ month: 'Nov', year: 2026, position: 1 }, { month: 'Dec', year: 2026, position: 2 }],
      orders: [{ order_id: 'q_o', month: 'Nov', year: 2026, merchant: 'Sorty', position: 1, status: 'Staged' }],
      // deliberately listed in a jumbled order
      items: [
        row('q_g', 'Golf', 999, 1, { include_in_total: 0 }), row('q_e', 'Echo', -50, 2), row('q_c', 'Charlie', 30, 3), row('q_b', 'RecurThing', 300, 4, { recur: 6 }),
        row('q_f', 'Foxtrot', -200, 5), row('q_a', 'SepThing', 10, 6), row('q_d', 'Delta', 500, 7), row('q_h', 'Alpha', 30, 8),
      ],
    };
    await qp.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? qModel : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
    await qp.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await qp.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
    await qp.route('**/api/inventory-items**', (r) => jf(r, [{ id: 1, name: 'SepThing', bottle_size: 60, daily_dose: 1, separate_budget: 1 }]));
    await qp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await qp.goto(base, { waitUntil: 'load' });
    await qp.waitForSelector('.card[data-id="q_a"]', { state: 'attached', timeout: 15000 });
    await qp.waitForTimeout(1500);
    const names = () => qp.evaluate(() => [...document.querySelectorAll('.shipment[data-id="q_o"] > .ship-body > .card .card-name')].map((n) => n.textContent.trim()));
    check('Sort (default): ON + Separate Budget, then ON, then OFF; non-recurring first; positives big to small, then negatives; ties alphabetical', JSON.stringify(await names()) === JSON.stringify(['SepThing', 'Delta', 'Alpha', 'Charlie', 'Foxtrot', 'Echo', 'RecurThing', 'Golf']), JSON.stringify(await names()));
    check('Sort: the setting reads OFF in the Settings menu by default', await qp.evaluate(() => document.getElementById('sort-manual-toggle').getAttribute('aria-pressed') === 'false'));
    // an edit re-sorts once the box is left (not mid-typing)
    await qp.locator('.card[data-id="q_d"] input[data-field="price"]').click();
    await qp.locator('.card[data-id="q_d"] input[data-field="price"]').fill('1');
    await qp.waitForTimeout(300);
    check('Sort: typing in a price does not move the item under the cursor', (await names())[1] === 'Delta' && await qp.evaluate(() => document.activeElement && document.activeElement.matches('input[data-field="price"]')));
    await qp.keyboard.press('Tab'); await qp.waitForTimeout(500);
    check('Sort: …and once you leave the box the item takes its new place (Delta is now only $1)', JSON.stringify(await names()) === JSON.stringify(['SepThing', 'Alpha', 'Charlie', 'Delta', 'Foxtrot', 'Echo', 'RecurThing', 'Golf']), JSON.stringify(await names()));
    await qp.evaluate(() => document.querySelector('.card[data-id="q_g"] .incl-toggle').click()); await qp.waitForTimeout(500);
    check('Sort: switching an item\'s Include toggle on moves it out of the OFF group', (await names()).indexOf('Golf') < (await names()).indexOf('RecurThing') === false || (await names()).indexOf('Golf') < 7, JSON.stringify(await names()));
    // Settings > Sort Items Manually: ON leaves things where they are
    await qp.locator('#settings-btn').click();
    await qp.locator('#sort-manual-toggle').click();
    check('Sort Items Manually: the toggle turns ON (and is remembered)', await qp.evaluate(() => document.getElementById('sort-manual-toggle').getAttribute('aria-pressed') === 'true' && localStorage.getItem('np_sort_manual') === '1'));
    const before = await names();
    await qp.locator('.card[data-id="q_h"] input[data-field="price"]').click();
    await qp.locator('.card[data-id="q_h"] input[data-field="price"]').fill('9999');
    await qp.keyboard.press('Tab'); await qp.waitForTimeout(500);
    check('Sort Items Manually ON: items stay where they are even when an amount changes', JSON.stringify(await names()) === JSON.stringify(before), JSON.stringify({ before, after: await names() }));
    await qp.locator('#settings-btn').click().catch(() => {});
    await qp.evaluate(() => document.getElementById('sort-manual-toggle').click()); await qp.waitForTimeout(500);
    check('…and turning it OFF again sorts the order at once (Alpha is now the biggest)', (await names())[1] === 'Alpha' && (await names())[0] === 'SepThing', JSON.stringify(await names()));
    // a price edited, then something pressed while the box is still focused: the press is acted on FIRST, the re-sort comes after it
    await qp.locator('.card[data-id="q_h"] input[data-field="price"]').click();
    await qp.locator('.card[data-id="q_h"] input[data-field="price"]').fill('1'); // (no longer the biggest: it will have to move)
    const tg = await qp.locator('.card[data-id="q_h"] .incl-toggle').boundingBox();
    const tx = tg.x + tg.width / 2, ty = tg.y + tg.height / 2;
    await qp.mouse.move(tx, ty);
    await qp.mouse.down(); // (this takes focus out of the price box: its change is applied, but nothing may move yet)
    const held = await qp.evaluate(({ x, y }) => ({ under: !!(document.elementFromPoint(x, y) || document.body).closest('.card[data-id="q_h"] .incl-toggle'), price: document.querySelector('.card[data-id="q_h"] input[data-field="price"]').value, counted: document.querySelector('.card[data-id="q_h"]').classList.contains('counted') }), { x: tx, y: ty });
    check('Sort: pressing the Include toggle while a price box is focused applies the price but does not move the item under the pointer', held.under && (await names())[1] === 'Alpha' && held.price !== '', JSON.stringify({ held, order: await names() }));
    await qp.mouse.up();
    await qp.waitForTimeout(500);
    const after = await qp.evaluate(() => document.querySelector('.card[data-id="q_h"]').classList.contains('counted'));
    check('…and the click then lands (the toggle flipped), and only after it does the item take its new place', after === !held.counted && (await names())[1] !== 'Alpha', JSON.stringify({ was: held.counted, now: after, order: await names() }));
    await qc.close();
  }

  // ── Settings > Notes: a free-text box for the whole board, first in the menu, saved to the database ──
  if (mine('settings-notes-a-free-text')) {
    const nc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const np = await nc.newPage();
    np.on('pageerror', (e) => errors.push('notes test: ' + String(e)));
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    let stored = 'Saved earlier\nsecond line';
    const posts = [];
    await np.route('**/api/orders', (r) => jf(r, r.request().method() === 'GET' ? { months: [{ month: 'Nov', year: 2026, position: 1 }], orders: [], items: [] } : { ok: true, updated_at: 'x', prev_updated_at: 'x' }));
    await np.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
    await np.route('**/api/board-settings', (r) => {
      if (r.request().method() === 'GET') return jf(r, { pinnedMerchants: [], dismissedWarnings: [], notes: stored });
      const b = JSON.parse(r.request().postData() || '{}'); posts.push(b); if (b.action === 'notes-set') stored = b.text; return jf(r, { ok: true, updated_at: 'x' });
    });
    await np.route('**/api/inventory-items**', (r) => jf(r, []));
    await np.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
    await np.goto(base, { waitUntil: 'load' });
    await np.waitForSelector('.month', { state: 'attached' }); await np.waitForTimeout(1000);
    await np.locator('#settings-btn').click(); await np.waitForTimeout(200);
    const first = await np.evaluate(() => { const p = document.getElementById('settings-panel'); const kids = [...p.children]; return { firstTitle: kids[0].textContent.trim(), second: kids[1].id, val: document.getElementById('board-notes').value }; });
    check('Settings: the first section is Notes (a text box), loaded from the saved value', first.firstTitle === 'Notes' && first.second === 'board-notes' && first.val === 'Saved earlier\nsecond line', JSON.stringify(first));
    const h0 = await np.evaluate(() => document.getElementById('board-notes').getBoundingClientRect().height);
    await np.locator('#board-notes').click();
    await np.keyboard.press('Control+End');
    await np.keyboard.type('\nthird line that is quite long so that it has to wrap onto another line inside the narrow settings box, and then some more words to be sure');
    await np.keyboard.press('Enter'); await np.keyboard.type('and a fifth'); await np.keyboard.press('Enter'); await np.keyboard.type('and a sixth line');
    await np.waitForTimeout(1200);
    const h1 = await np.evaluate(() => document.getElementById('board-notes').getBoundingClientRect().height);
    check('Notes: wraps long lines and grows as more is typed', h1 > h0 + 30, JSON.stringify({ h0, h1 }));
    const notePosts = posts.filter((p) => p.action === 'notes-set');
    check('Notes: typing is saved to the database (one debounced save with the whole text, line breaks kept)', notePosts.length >= 1 && notePosts[notePosts.length - 1].text === stored && /\nthird line/.test(stored) && /and a sixth line$/.test(stored) && stored.startsWith('Saved earlier\nsecond line'), JSON.stringify(notePosts.slice(-1)));
    await np.reload({ waitUntil: 'load' }); await np.waitForSelector('.month', { state: 'attached' }); await np.waitForTimeout(800);
    check('Notes: after a reload they are still there', await np.evaluate(() => document.getElementById('board-notes').value) === stored);
    check('Notes: the placeholder reads "Board notes..."', await np.evaluate(() => document.getElementById('board-notes').placeholder) === 'Board notes...');
    // selecting text with the mouse must never close the menu, even when the drag ends outside it
    const isOpen = () => np.evaluate(() => document.getElementById('settings-panel').classList.contains('open'));
    await np.locator('#settings-btn').click(); await np.waitForTimeout(150);
    const nb = await np.locator('#board-notes').boundingBox();
    await np.mouse.move(nb.x + 20, nb.y + 10); await np.mouse.down();
    for (let k = 1; k <= 6; k++) await np.mouse.move(nb.x + 20 - k * 60, nb.y + 200 + k * 20); // out of the box, out of the menu
    await np.mouse.up(); await np.waitForTimeout(200);
    check('Settings: selecting text in the notes with a drag that ends outside the menu does NOT close it', await isOpen());
    await np.locator('#board-notes').click(); await np.waitForTimeout(100);
    check('Settings: clicking inside the menu never closes it', await isOpen());
    // Esc closes it (from the box, and from anywhere else)
    await np.keyboard.press('Escape'); await np.waitForTimeout(150);
    check('Settings: Esc (typed in the notes box) closes the menu', !(await isOpen()));
    await np.locator('#settings-btn').click(); await np.waitForTimeout(100);
    await np.locator('#settings-panel .settings-panel-title').first().click(); await np.keyboard.press('Escape'); await np.waitForTimeout(150);
    check('Settings: Esc with focus elsewhere in the menu closes it too', !(await isOpen()));
    // Ctrl-Enter commits the notes right away and closes the menu
    await np.locator('#settings-btn').click(); await np.waitForTimeout(100);
    await np.locator('#board-notes').click(); await np.keyboard.press('Control+End'); await np.keyboard.type(' -- committed');
    const postsBefore = posts.filter((p) => p.action === 'notes-set').length;
    await np.keyboard.press('Control+Enter'); await np.waitForTimeout(250); // (well inside the 700ms typing delay)
    const ceState = { open: await isOpen(), before: postsBefore, after: posts.filter((p) => p.action === 'notes-set').length, tail: stored.slice(-20) };
    check('Settings: Ctrl-Enter saves the notes at once and closes the menu', !ceState.open && ceState.after === ceState.before + 1 && /-- committed$/.test(stored), JSON.stringify(ceState));
    await nc.close();
  }

  // ── multi-select: drag a rectangle (mouse) / press-hold-drag (touch) / Ctrl-click; handles then act on all of them ──
  if (mine('multi-select-drag-a-rectangle')) {
    const jf = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    const crow = (id, name, oid, pos, ip) => ({ order_item_id: id, order_id: oid, month: 'Nov', year: 2026, block_position: pos, item_position: ip, supplement: name, price_per_bottle: 10, order_qty_bottles: 1, include_in_total: 1 });
    const mkModel = () => ({
      months: [{ month: 'Nov', year: 2026, position: 1 }, { month: 'Dec', year: 2026, position: 2 }],
      orders: [
        { order_id: 'ms_o1', month: 'Nov', year: 2026, merchant: 'Alpha Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'ms_o2', month: 'Nov', year: 2026, merchant: 'Beta Co', position: 2, status: 'Staged', notes: null },
      ],
      items: [crow('ms_a1', 'Aone', 'ms_o1', 1, 1), crow('ms_a2', 'Atwo', 'ms_o1', 1, 2), crow('ms_a3', 'Athree', 'ms_o1', 1, 3), crow('ms_b1', 'Bone', 'ms_o2', 2, 1), crow('ms_b2', 'Btwo', 'ms_o2', 2, 2)],
    });
    const setup = async (ctx) => {
      const model = mkModel(), patches = [];
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push('multi-select test: ' + String(e)));
      await pg.route('**/api/orders', (r) => { if (r.request().method() === 'GET') return jf(r, model); const b = JSON.parse(r.request().postData() || '{}'); patches.push(b); applyPatch(model, b); return jf(r, { ok: true, updated_at: 'x' + patches.length, prev_updated_at: 'x' }); });
      await pg.route('**/api/meta', (r) => jf(r, { updated_at: 'x' }));
      await pg.route('**/api/board-settings', (r) => jf(r, { pinnedMerchants: [], dismissedWarnings: [] }));
      await pg.route('**/api/inventory-items**', (r) => jf(r, []));
      await pg.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, []));
      await pg.goto(base, { waitUntil: 'load' });
      await pg.waitForSelector('.card[data-id="ms_a1"]', { state: 'attached', timeout: 15000 });
      await pg.waitForTimeout(1200);
      return { pg, model, patches };
    };
    const box = (pg, id) => pg.locator('.card[data-id="' + id + '"]').boundingBox();
    const sel = (pg) => pg.evaluate(() => [...document.querySelectorAll('.card.is-selected')].map((c) => c.dataset.id).sort());
    const parentOf = (pg, id) => pg.evaluate((i) => document.querySelector('.card[data-id="' + i + '"]').closest('.shipment')?.dataset.id || '(loose)', id);

    // ── desktop ──
    const mc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const { pg, model } = await setup(mc);
    pg.on('dialog', (d) => d.accept());
    const a1 = await box(pg, 'ms_a1'), a2 = await box(pg, 'ms_a2'), a3 = await box(pg, 'ms_a3');
    const dragRect = async (x1, y1, x2, y2) => { await pg.mouse.move(x1, y1); await pg.mouse.down(); for (let k = 1; k <= 8; k++) await pg.mouse.move(x1 + (x2 - x1) * k / 8, y1 + (y2 - y1) * k / 8); await pg.mouse.up(); };
    await dragRect(8, a1.y + a1.height / 2, a2.x + a2.width / 2, a2.y + a2.height - 3);
    check('Select: dragging a rectangle over items selects the ones it touches (and no others)', JSON.stringify(await sel(pg)) === JSON.stringify(['ms_a1', 'ms_a2']), JSON.stringify(await sel(pg)));
    const dark = await pg.evaluate(() => { const c = document.querySelector('.card[data-id="ms_a1"]'), o = document.querySelector('.card[data-id="ms_a3"]'); return { sel: getComputedStyle(c).boxShadow, other: getComputedStyle(o).boxShadow, chip: document.getElementById('sel-chip-text').textContent, rect: document.getElementById('sel-rect').style.display, search: document.getElementById('global-search-input').value }; });
    check('Select: the chip also shows Planned / Max for the selected items, like a section does ($20 / $20 for two $10 items)', (await pg.locator('#sel-chip-text').textContent()) === '2 items selected \u00b7 Planned $20 / Max $20', await pg.locator('#sel-chip-text').textContent());
    check('Select: they are visibly darkened, the selection chip says how many, the rectangle is gone, and nothing else was triggered', /9999px/.test(dark.sel) && !/9999px/.test(dark.other) && /^2 items selected/.test(dark.chip) && dark.rect === 'none' && !dark.search, JSON.stringify(dark));
    // Ctrl-click adds a non-adjacent item and toggles it off again
    await pg.keyboard.down('Control'); await pg.locator('.card[data-id="ms_b1"] .card-name').click(); await pg.keyboard.up('Control');
    check('Select: the chip\'s figures follow the selection (three items: $30 / $30)', (await pg.locator('#sel-chip-text').textContent()) === '3 items selected \u00b7 Planned $30 / Max $30', await pg.locator('#sel-chip-text').textContent());
    check('Select: Ctrl-click adds one more item (no search is triggered by it)', JSON.stringify(await sel(pg)) === JSON.stringify(['ms_a1', 'ms_a2', 'ms_b1']) && !(await pg.locator('#global-search-input').inputValue()), JSON.stringify(await sel(pg)));
    await pg.keyboard.down('Control'); await pg.locator('.card[data-id="ms_b1"] .card-name').click(); await pg.keyboard.up('Control');
    check('Select: Ctrl-click on a selected item takes it out again', JSON.stringify(await sel(pg)) === JSON.stringify(['ms_a1', 'ms_a2']), JSON.stringify(await sel(pg)));
    // the handle of a selected item opens a bulk menu
    const openGripMenu0 = (id) => pg.evaluate((i) => document.querySelector('.card[data-id="' + i + '"] [data-act="open-card-menu"]').click(), id);
    await pg.mouse.move(700, 5); await pg.waitForTimeout(300); // (settle after the Ctrl-clicks: nothing hovering a handle, no click left to swallow)
    await openGripMenu0('ms_a1');
    if (!(await pg.locator('.ship-ctx-menu').count())) { await pg.waitForTimeout(400); await openGripMenu0('ms_a1'); }
    await pg.waitForSelector('.ship-ctx-menu', { timeout: 5000 });
    const items = await pg.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim()));
    check('Bulk menu: the item menu of a selected item says how many it acts on (Delete N items ...), without the single-item actions', items[0] === '2 items selected' && items.includes('Delete 2 items') && !items.some((x) => /Autoship|Divider/.test(x)), JSON.stringify(items));
    // (the option's label carries the order's live summary -- name, count, total, first items: pick whichever option names Beta Co)
    const val = await pg.evaluate(() => { const row = [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-pick')].find((r) => [...r.querySelectorAll('option')].some((o) => o.textContent === 'New Order') && /Move to/.test(r.textContent)); const o = [...row.querySelectorAll('option')].find((x) => /Beta Co/.test(x.textContent)); return o && o.value; });
    await pg.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: pg.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption(val);
    await pg.waitForTimeout(600);
    check('Bulk menu: "Move to [Order]" moves ALL the selected items into that order', (await parentOf(pg, 'ms_a1')) === 'ms_o2' && (await parentOf(pg, 'ms_a2')) === 'ms_o2' && (await parentOf(pg, 'ms_a3')) === 'ms_o1' && (await parentOf(pg, 'ms_b1')) === 'ms_o2', JSON.stringify([await parentOf(pg, 'ms_a1'), await parentOf(pg, 'ms_a2'), await parentOf(pg, 'ms_a3')]));
    check('…and it is saved (the moved items belong to the new order in the database)', ['ms_a1', 'ms_a2'].every((id) => model.items.find((x) => x.order_item_id === id).order_id === 'ms_o2'));
    check('…and they stay selected', JSON.stringify(await sel(pg)) === JSON.stringify(['ms_a1', 'ms_a2']));
    // dragging one selected item's handle takes them all
    const g1 = await pg.locator('.card[data-id="ms_a1"] .card-grip').boundingBox();
    const a3b = await box(pg, 'ms_a3');
    await pg.mouse.move(g1.x + g1.width / 2, g1.y + g1.height / 2); await pg.mouse.down();
    for (let k = 1; k <= 14; k++) { await pg.mouse.move(g1.x + g1.width / 2, g1.y + g1.height / 2 + (a3b.y + 6 - g1.y - g1.height / 2) * k / 14, { steps: 2 }); await pg.waitForTimeout(25); }
    await pg.mouse.up(); await pg.waitForTimeout(700);
    check('Drag: dragging the handle of one selected item moves ALL the selected items to where it lands', (await parentOf(pg, 'ms_a1')) === 'ms_o1' && (await parentOf(pg, 'ms_a2')) === 'ms_o1' && (await parentOf(pg, 'ms_b1')) === 'ms_o2', JSON.stringify([await parentOf(pg, 'ms_a1'), await parentOf(pg, 'ms_a2'), await parentOf(pg, 'ms_b1')]));
    check('Drag: …and they keep their order relative to each other', await pg.evaluate(() => { const ids = [...document.querySelectorAll('.shipment[data-id="ms_o1"] > .ship-body > .card')].map((c) => c.dataset.id); return ids.indexOf('ms_a1') + 1 === ids.indexOf('ms_a2'); }));
    // another item's handle drops the selection
    await pg.evaluate(() => document.querySelector('.card[data-id="ms_b2"] [data-act="open-card-menu"]').click());
    await pg.waitForSelector('.ship-ctx-menu');
    const single = await pg.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim()));
    check('Using the handle of an item that is NOT selected clears the selection and gives the ordinary menu', (await sel(pg)).length === 0 && single.includes('Add Autoship') && !single.includes('2 items selected'), JSON.stringify(single));
    await pg.keyboard.press('Escape'); await pg.mouse.click(700, 5); await pg.waitForTimeout(200);
    // "New Order" from the bulk menu: takes the source order's Preemptive setting, clears the selection, scrolls to the new order
    {
      const preBtn = (id) => pg.evaluate((i) => document.querySelector('.shipment[data-id="' + i + '"] > .ship-head > .ship-preempt').classList.contains('is-on'), id);
      const ships = () => pg.evaluate(() => [...document.querySelectorAll('.shipment')].map((s) => s.dataset.id));
      const bulkNewOrder = async (verb, ids) => {
        const b0 = await box(pg, ids[0]), b1 = await box(pg, ids[ids.length - 1]);
        await dragRect(8, b0.y + b0.height / 2, b0.x + b0.width / 2, b1.y + b1.height - 3);
        await pg.mouse.move(700, 5); await pg.waitForTimeout(300);
        await openGripMenu0(ids[0]);
        if (!(await pg.locator('.ship-ctx-menu').count())) { await pg.waitForTimeout(400); await openGripMenu0(ids[0]); }
        await pg.waitForSelector('.ship-ctx-menu', { timeout: 5000 });
        await pg.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: verb }).filter({ has: pg.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
        await pg.waitForTimeout(150);
      };
      const preO1 = () => pg.locator('.shipment[data-id="ms_o1"] > .ship-head > .ship-preempt');
      if (!(await preBtn('ms_o1'))) { await preO1().click(); await pg.waitForTimeout(300); }
      const known = await ships();
      await bulkNewOrder('Move to', ['ms_a1', 'ms_a2']);
      const flashed = await pg.evaluate(() => !!document.querySelector('.shipment.warn-flash'));
      await pg.waitForTimeout(900);
      const created1 = (await ships()).find((s) => !known.includes(s));
      const st1 = await pg.evaluate((id) => { const s = document.querySelector('.shipment[data-id="' + id + '"]'), r = s.getBoundingClientRect(); return { cards: [...s.querySelectorAll(':scope > .ship-body > .card')].map((c) => c.dataset.id), inView: r.top >= 0 && r.bottom <= innerHeight + 2 }; }, created1);
      check('New Order (bulk Move): the new order is Preemptive because the source order was', !!created1 && (await preBtn(created1)) === true && (await preBtn('ms_o1')) === true, String(created1));
      check('…it holds the moved items, the selection is cleared, and the board has scrolled to it (in view, flashed)', JSON.stringify(st1.cards) === JSON.stringify(['ms_a1', 'ms_a2']) && (await sel(pg)).length === 0 && st1.inView && flashed, JSON.stringify({ st1, flashed }));
      // source NOT preemptive -> the new order is not either
      await preO1().click(); await pg.waitForTimeout(300);
      const known2 = await ships();
      await bulkNewOrder('Copy to', ['ms_a3']);
      await pg.waitForTimeout(900);
      const created2 = (await ships()).find((s) => !known2.includes(s));
      check('New Order (bulk Copy): the source order is not Preemptive, so neither is the new one', !!created2 && (await preBtn('ms_o1')) === false && (await preBtn(created2)) === false && (await sel(pg)).length === 0, String(created2));
      const savedPre = model.orders.find((o) => o.order_id === created1);
      check('…and the new order has its Preemptive flag saved', !!savedPre && Number(savedPre.preemptive) === 1, JSON.stringify(savedPre));
      // single-item menu: same rules
      await preO1().click(); await pg.waitForTimeout(300); // on again
      const known3 = await ships();
      await pg.evaluate(() => document.querySelector('.card[data-id="ms_a3"] [data-act="open-card-menu"]').click());
      await pg.waitForSelector('.ship-ctx-menu');
      await pg.locator('.ship-ctx-menu .ship-ctx-pick', { hasText: 'Move to' }).filter({ has: pg.locator('option', { hasText: 'New Order' }) }).locator('select').selectOption({ label: 'New Order' });
      await pg.waitForTimeout(1000);
      const created3 = (await ships()).find((s) => !known3.includes(s));
      check('New Order (single item menu): inherits Preemptive on and the board scrolls to it', !!created3 && (await preBtn(created3)) === true && await pg.evaluate((id) => { const r = document.querySelector('.shipment[data-id="' + id + '"]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 2; }, created3), String(created3));
    }
    // Escape and a click on empty space clear it; bulk delete
    const c1 = await box(pg, 'ms_a1');
    await pg.mouse.move(8, c1.y + c1.height / 2); await pg.mouse.down(); await pg.mouse.move(c1.x + 40, c1.y + c1.height / 2 + 3, { steps: 5 }); await pg.mouse.up();
    check('Select: a one-item rectangle selects that item', JSON.stringify(await sel(pg)) === JSON.stringify(['ms_a1']), JSON.stringify(await sel(pg)));
    await pg.keyboard.press('Escape'); await pg.waitForTimeout(100);
    check('Select: Escape clears the selection', (await sel(pg)).length === 0);
    await dragRect(8, c1.y + 2, c1.x + 60, c1.y + c1.height * 2 - 4);
    const nSel = (await sel(pg)).length;
    await pg.mouse.click(8, 400); await pg.waitForTimeout(150);
    check('Select: clicking empty space clears it', nSel >= 2 && (await sel(pg)).length === 0, String(nSel));
    await dragRect(8, c1.y + 2, c1.x + 60, c1.y + c1.height * 2 - 4);
    const toDelete = await sel(pg);
    const openGripMenu = (id) => pg.evaluate((i) => document.querySelector('.card[data-id="' + i + '"] [data-act="open-card-menu"]').click(), id);
    await openGripMenu(toDelete[0]);
    if (!(await pg.locator('.ship-ctx-menu').count())) { await pg.waitForTimeout(300); await openGripMenu(toDelete[0]); } // (a click toggles a menu a hover had already opened)
    await pg.waitForSelector('.ship-ctx-menu');
    await pg.locator('.ship-ctx-menu .ship-ctx-item', { hasText: /^Delete \d+ items$/ }).click(); await pg.waitForTimeout(700);
    check('Bulk menu: Delete removes every selected item (one confirmation) and clears the selection', toDelete.length >= 2 && (await pg.evaluate((ids) => ids.every((id) => !document.querySelector('.card[data-id="' + id + '"]')), toDelete)) && (await sel(pg)).length === 0 && toDelete.every((id) => !model.items.some((x) => x.order_item_id === id)), JSON.stringify(toDelete));
    await mc.close();

    // ── touch: press and hold, then drag ──
    const tc = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    const { pg: tp } = await setup(tc);
    const cdp = await tc.newCDPSession(tp);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    // (press on the item's name: a blank spot, away from the buttons the browser would snap a touch to)
    const nm1 = await tp.locator('.card[data-id="ms_a1"] .card-name').boundingBox(), nm2 = await tp.locator('.card[data-id="ms_a2"] .card-name').boundingBox();
    const t1 = { x: nm1.x + nm1.width / 2 - 3, y: nm1.y + nm1.height / 2 - nm1.height / 2, width: 0, height: nm1.height }, t2 = { x: 0, y: nm2.y + nm2.height / 2 - nm2.height / 2, width: 0, height: nm2.height };
    // a quick swipe is a scroll, not a selection
    await touch('touchStart', t1.x + 3, t1.y + t1.height / 2); await touch('touchMove', t1.x + 3, t1.y + t1.height / 2 + 40); await tp.waitForTimeout(500); await touch('touchEnd');
    check('Touch: a quick swipe over the board is a scroll, it selects nothing', (await sel(tp)).length === 0, JSON.stringify(await sel(tp)));
    await touch('touchStart', t1.x + 3, t1.y + t1.height / 2);
    await tp.waitForTimeout(550); // press and hold
    check('Touch: pressing and holding on an item selects it (the rectangle starts there)', JSON.stringify(await sel(tp)) === JSON.stringify(['ms_a1']), JSON.stringify(await sel(tp)));
    for (let k = 1; k <= 6; k++) { await touch('touchMove', t1.x + 3, t1.y + t1.height / 2 + (t2.y + t2.height / 2 - t1.y - t1.height / 2) * k / 6); await tp.waitForTimeout(30); }
    await touch('touchEnd'); await tp.waitForTimeout(200);
    check('Touch: dragging on after the hold extends the rectangle over more items', JSON.stringify(await sel(tp)) === JSON.stringify(['ms_a1', 'ms_a2']) && (await tp.evaluate(() => document.getElementById('sel-rect').style.display)) === 'none', JSON.stringify(await sel(tp)));
    // tapping a selected item's handle opens the bulk menu (the board's own tap-to-open)
    const tg = await tp.locator('.card[data-id="ms_a1"] .card-grip').boundingBox();
    await touch('touchStart', tg.x + tg.width / 2, tg.y + tg.height / 2); await tp.waitForTimeout(60); await touch('touchEnd');
    await tp.waitForSelector('.ship-ctx-menu', { timeout: 4000 }).catch(() => {});
    const tItems = await tp.evaluate(() => [...document.querySelectorAll('.ship-ctx-menu .ship-ctx-item')].map((e) => e.textContent.trim()));
    check('Touch: tapping the handle of a selected item opens the bulk menu', tItems[0] === '2 items selected' && tItems.includes('Delete 2 items'), JSON.stringify(tItems));
    await tc.close();
  }

  // ── saving writes only what changed; a stale tab can't undo another device ──
  if (mine('saving-writes-only-what-changed')) {
    const wc = await browser.newContext({ viewport: { width: 1400, height: 900 }, realClock: true }); // (this one compares timestamps with the live clock)
    const wp = await wc.newPage();
    const ten = Array.from({ length: 10 }, (_, i) => monthAt(i));
    const wBody = {
      months: ten.flatMap((m) => [m, ...(m.month === 'Nov' ? [{ month: 'Black Friday', year: m.year }] : []), ...(m.month === 'Jun' ? [{ month: 'Prime Day', year: m.year }] : [])])
        .map((m, i) => ({ month: m.month, year: m.year, position: i + 1, notes: '' })),
      orders: [
        { order_id: 'o_w1', month: M0.month, year: M0.year, merchant: 'Wide One', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_w2', month: M0.month, year: M0.year, merchant: 'Wide Two', position: 2, status: 'Staged', notes: null },
      ],
      items: [
        card('w_a', 'o_w1', M0, 1, 1, 'Wa', {}), card('w_b', 'o_w1', M0, 1, 2, 'Wb', {}),
        card('w_c', 'o_w2', M0, 2, 1, 'Wc', {}), card('w_d', 'o_w2', M0, 2, 2, 'Wd', {}),
      ],
    };
    const wModel = clone(wBody), wPatches = [], wOther = [];
    const wMeta = { at: '2000-01-01T00:00:00.000Z' };
    let wDelay = 0, wFail = 0, wIn = 0, wMaxIn = 0;
    const jf = (r, status, obj) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    await wp.route('**/api/orders', async (r) => {
      const m = r.request().method();
      if (m === 'GET') return jf(r, 200, wModel);
      if (m !== 'PATCH') { wOther.push(m); return jf(r, 200, { ok: true }); }
      wIn++; wMaxIn = Math.max(wMaxIn, wIn);
      const body = JSON.parse(r.request().postData() || '{}');
      if (wDelay) await new Promise((res) => setTimeout(res, wDelay));
      wIn--;
      if (wFail > 0) { wFail--; return jf(r, 502, { error: 'boom' }); }
      wPatches.push(body); applyPatch(wModel, body);
      const prev = wMeta.at; wMeta.at = new Date().toISOString();
      return jf(r, 200, { ok: true, updated_at: wMeta.at, prev_updated_at: prev });
    });
    await wp.route('**/api/meta', (r) => jf(r, 200, { updated_at: wMeta.at }));
    await wp.route('**/api/inventory-items', (r) => jf(r, 200, []));
    await wp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jf(r, 200, r.request().method() === 'GET' ? [] : { ok: true }));
    await wp.goto(base, { waitUntil: 'load' });
    await wp.waitForSelector('.card[data-id="w_d"]', { state: 'attached', timeout: 15000 });
    await wp.waitForTimeout(1200);
    check('a board that was just loaded and not touched saves nothing', wPatches.length === 0, JSON.stringify(wPatches));
    const dbItem = (id) => wModel.items.find((i) => i.order_item_id === id);
    const lastPatch = () => wPatches[wPatches.length - 1];
    const shape = (p) => JSON.stringify(Object.fromEntries(Object.entries(p || {}).map(([k, v]) => [k, { add: v.add.length, set: v.set.length, del: v.del.length }])));
    const click = (sel) => wp.evaluate((s) => document.querySelector(s).click(), sel);

    await click('.card[data-id="w_a"] .incl-toggle');
    await wp.waitForTimeout(900);
    check('flipping one item\'s toggle sends ONE change: that item, that one field', wPatches.length === 1
      && shape(lastPatch()) === '{"items":{"add":0,"set":1,"del":0}}'
      && lastPatch().items.set[0].key.order_item_id === 'w_a'
      && JSON.stringify(lastPatch().items.set[0].cols) === '{"include_in_total":0}', JSON.stringify(lastPatch()));
    check('…and it is saved (the database now has it off)', dbItem('w_a').include_in_total === 0);

    await click('.card[data-id="w_b"] [data-act="toggle-notes"]');
    const notes = wp.locator('.card[data-id="w_b"] .card-notes');
    await notes.click(); await notes.fill('call them'); await wp.keyboard.press('Enter');
    await wp.waitForTimeout(900);
    check('editing an item\'s notes sends just that item\'s notes', wPatches.length === 2 && JSON.stringify(lastPatch().items.set) === JSON.stringify([{ key: { order_item_id: 'w_b' }, cols: { notes: 'call them' } }]) && shape(lastPatch()) === '{"items":{"add":0,"set":1,"del":0}}', JSON.stringify(lastPatch()));

    const price = wp.locator('.card[data-id="w_d"] input[data-field="price"]');
    await price.click(); await wp.keyboard.press('Tab');
    await wp.waitForTimeout(700);
    check('clicking into a field and leaving it unchanged sends nothing', wPatches.length === 2, String(wPatches.length));
    await price.click(); await price.fill('12.5'); await wp.keyboard.press('Tab');
    await wp.waitForTimeout(900);
    check('changing a price sends just that item\'s price', wPatches.length === 3 && JSON.stringify(lastPatch().items.set) === JSON.stringify([{ key: { order_item_id: 'w_d' }, cols: { price_per_bottle: 12.5 } }]) && shape(lastPatch()) === '{"items":{"add":0,"set":1,"del":0}}', JSON.stringify(lastPatch()));

    // ── the incident: another device edits OTHER things while this tab sits on an old copy ──
    dbItem('w_c').notes = 'edited on the phone'; dbItem('w_c').order_qty_bottles = 7;
    dbItem('w_b').order_qty_bottles = 4; // another field of an item this tab also edited
    wModel.orders.find((o) => o.order_id === 'o_w2').merchant = 'Renamed on phone';
    await click('.card[data-id="w_a"] .incl-toggle'); // this tab flips w_a back on
    await wp.waitForTimeout(900);
    check('this tab\'s next save still goes through', dbItem('w_a').include_in_total === 1 && wPatches.length === 4);
    check('…and does not touch an item another device edited', dbItem('w_c').notes === 'edited on the phone' && dbItem('w_c').order_qty_bottles === 7);
    check('…nor another field of an item this tab edited earlier', dbItem('w_b').order_qty_bottles === 4 && dbItem('w_b').notes === 'call them');
    check('…nor an order another device renamed', wModel.orders.find((o) => o.order_id === 'o_w2').merchant === 'Renamed on phone');
    check('…and the board never sends a whole-board PUT', wOther.length === 0, JSON.stringify(wOther));

    // ── moves and deletes: only the rows whose position/existence changed ──
    const menuItem = async (cardId, label) => {
      await wp.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] [data-act="open-card-menu"]').click(), cardId);
      await wp.locator('.ship-ctx-menu .ship-ctx-item', { hasText: new RegExp('^' + label + '$') }).click();
      await wp.waitForTimeout(900);
    };
    await menuItem('w_d', 'Move to Top');
    check('moving an item to the top of its order saves just the two positions that changed', JSON.stringify(lastPatch().items.set.map((e) => [e.key.order_item_id, e.cols]).sort()) === JSON.stringify([['w_c', { item_position: 2 }], ['w_d', { item_position: 1 }]]) && shape(lastPatch()) === '{"items":{"add":0,"set":2,"del":0}}', JSON.stringify(lastPatch()));
    check('…and the other shipment is left alone', dbItem('w_a').item_position === 1 && dbItem('w_b').item_position === 2);
    await menuItem('w_a', 'Delete');
    check('deleting an item deletes that row, and re-numbers only its neighbour in the order', JSON.stringify(lastPatch().items.del) === JSON.stringify([{ order_item_id: 'w_a' }]) && JSON.stringify(lastPatch().items.set) === JSON.stringify([{ key: { order_item_id: 'w_b' }, cols: { item_position: 1 } }]), JSON.stringify(lastPatch()));
    check('…and it is gone from the database, with the other order untouched', !dbItem('w_a') && wModel.items.length === 3 && dbItem('w_c').notes === 'edited on the phone');

    // ── a failed save is not lost: the next one carries it ──
    const before = wPatches.length;
    wFail = 1;
    await click('.card[data-id="w_c"] .incl-toggle'); // fails (502)
    await wp.waitForTimeout(900);
    check('a save the server rejects changes nothing in the database', wPatches.length === before && !!dbItem('w_c').include_in_total);
    await click('.card[data-id="w_d"] .incl-toggle'); // succeeds
    await wp.waitForTimeout(900);
    check('…and the next successful save carries both the failed edit and the new one', wPatches.length === before + 1 && dbItem('w_c').include_in_total === 0 && dbItem('w_d').include_in_total === 0 && JSON.stringify(lastPatch().items.set.map((e) => e.key.order_item_id).sort()) === '["w_c","w_d"]', JSON.stringify(lastPatch()));

    // ── one save at a time, in order ──
    wDelay = 450;
    const before2 = wPatches.length;
    await click('.card[data-id="w_b"] .incl-toggle');
    await wp.waitForTimeout(500);
    await click('.card[data-id="w_c"] .incl-toggle');
    await wp.waitForTimeout(150);
    await click('.card[data-id="w_d"] .incl-toggle');
    await wp.waitForTimeout(2500);
    wDelay = 0;
    check('edits made while a save is in flight never overlap it', wMaxIn === 1, String(wMaxIn));
    check('…and all of them end up saved', dbItem('w_b').include_in_total === 0 && dbItem('w_c').include_in_total === 1 && dbItem('w_d').include_in_total === 1 && wPatches.length <= before2 + 3, JSON.stringify({ n: wPatches.length - before2, b: dbItem('w_b').include_in_total, c: dbItem('w_c').include_in_total, d: dbItem('w_d').include_in_total }));

    // ── the "changed on another device" banner ──
    const bannerShown = () => wp.evaluate(() => getComputedStyle(document.getElementById('sync-banner')).display !== 'none');
    await wp.waitForTimeout(1500);
    check('this tab\'s own saves never raise the "changed elsewhere" banner', !(await bannerShown()));
    wMeta.at = new Date().toISOString(); // another device writes (we are not told)
    await wp.waitForTimeout(20);
    await click('.card[data-id="w_d"] .incl-toggle'); // ...and this tab then saves
    await wp.waitForTimeout(3000);
    const changedMsg = await wp.locator('#sync-banner .sync-banner-msg').textContent();
    check('a save that lands after another device\'s write raises the banner at once (it used to hide it until a 25s poll that our own write had already silenced)', (await bannerShown()) && /changed on another device/.test(changedMsg), changedMsg);
    await wp.locator('#sync-banner-dismiss').click();
    await wp.waitForTimeout(500); // let the dismiss's own look at the timestamp finish first
    wMeta.at = new Date().toISOString(); // another device writes again
    await wp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await wp.waitForFunction(() => getComputedStyle(document.getElementById('sync-banner')).display !== 'none', null, { timeout: 5000 }).catch(() => {});
    check('coming back to the tab checks right away instead of waiting for the next poll', await bannerShown());
    await wc.close();
  }

  // ── placing an order (Ordered/Entered) in a FUTURE month flags it Preemptive ──
  if (mine('placing-an-order-ordered-entered')) {
    const pc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const pp = await pc.newPage();
    const pPuts = [];
    const pBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }, { month: M1.month, year: M1.year, position: 2 }],
      orders: [
        { order_id: 'o_now', month: M0.month, year: M0.year, merchant: 'Now Co', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_f1', month: M1.month, year: M1.year, merchant: 'Future One', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_f2', month: M1.month, year: M1.year, merchant: 'Future Two', position: 2, status: 'Staged', notes: null },
        { order_id: 'o_f3', month: M1.month, year: M1.year, merchant: 'Future Three', position: 3, status: 'Staged', notes: null },
        { order_id: 'o_f4', month: M1.month, year: M1.year, merchant: 'Future Four', position: 4, status: 'Staged', notes: null, preemptive: 0 },
      ],
      items: ['o_now', 'o_f1', 'o_f2', 'o_f3', 'o_f4'].map((o, i) => card('pi_' + o, o, o === 'o_now' ? M0 : M1, i + 1, 1, 'Thing ' + o, {})),
    };
    const pModel = clone(pBody);
    await pp.route('**/api/orders', (r) => {
      if (r.request().method() === 'PATCH') { applyPatch(pModel, JSON.parse(r.request().postData() || '{}')); pPuts.push(clone(pModel)); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pBody) });
    });
    await pp.route('**/api/inventory-items', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await pp.route((u) => new URL(u).pathname === '/api/inventory', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: r.request().method() === 'GET' ? '[]' : '{"ok":true}' }));
    await pp.goto(base, { waitUntil: 'load' });
    await pp.waitForSelector('.shipment[data-id="o_f1"]', { state: 'attached', timeout: 15000 });
    const stageIt = (id, st) => pp.evaluate(({ id, st }) => document.querySelector('.shipment[data-id="' + id + '"] [data-act="set-stage"][data-stage="' + st + '"]').click(), { id, st });
    const isOn = (id) => pp.evaluate((i) => document.querySelector('.shipment[data-id="' + i + '"] .ship-preempt').classList.contains('is-on'), id);
    check('future-month orders start out not Preemptive', !(await isOn('o_f1')) && !(await isOn('o_f2')) && !(await isOn('o_f4')));
    await stageIt('o_now', 'ordered');
    await stageIt('o_f1', 'ordered');
    await stageIt('o_f2', 'entered');
    await pp.waitForTimeout(900);
    check('Ordered in a future month turns Preemptive on', await isOn('o_f1'));
    check('Entered in a future month turns Preemptive on', await isOn('o_f2'));
    check('Ordered in the CURRENT month does not', !(await isOn('o_now')));
    check('an order that is merely Staged in a future month is left alone', !(await isOn('o_f3')));
    const saved = pPuts[pPuts.length - 1]?.orders || [];
    const sv = (id) => saved.find((o) => o.order_id === id)?.preemptive;
    check('…and the flag is saved with the order', sv('o_f1') === 1 && sv('o_f2') === 1 && sv('o_now') == null && sv('o_f3') == null, JSON.stringify(saved.map((o) => [o.order_id, o.preemptive])));
    await stageIt('o_f4', 'ordered'); // manually forced OFF before: placing it in a future month still flags it
    await pp.waitForTimeout(600);
    check('…even over an earlier manual "off"', await isOn('o_f4'));
    await stageIt('o_f1', 'ordered'); // clear the stage again
    await pp.waitForTimeout(600);
    check('clearing the stage afterwards leaves it Preemptive', await isOn('o_f1'));
    await pc.close();
  }

  // ── Settings > Configure Merchants Shorthand: abbreviations below 1250px, full names kept underneath ──
  if (mine('settings-configure-merchants-shorthand-abbreviations')) {
    const sc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await sc.addInitScript(() => { try { localStorage.setItem('np_shorthand_mobile_only', '1'); } catch {} }); // ("Use Merchants Shorthand on Mobile Only" ON: the narrow-screen rule this block is about)
    const sp = await sc.newPage();
    let shList = [];
    const shPosts = [];
    const sBody = {
      months: [{ month: M0.month, year: M0.year, position: 1 }],
      orders: [
        { order_id: 'o_bs', month: M0.month, year: M0.year, merchant: 'Blue Sky Vitamin', position: 1, status: 'Staged', notes: null },
        { order_id: 'o_ot', month: M0.month, year: M0.year, merchant: 'Other Co', position: 2, status: 'Staged', notes: null },
      ],
      items: [card('si_1', 'o_bs', M0, 1, 1, 'Thing A', {}), card('si_2', 'o_ot', M0, 2, 1, 'Thing B', {})],
    };
    const jsonRes = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await sp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jsonRes(r, sBody) : jsonRes(r, { ok: true })));
    await sp.route('**/api/inventory-items', (r) => jsonRes(r, []));
    await sp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jsonRes(r, r.request().method() === 'GET' ? [] : { ok: true }));
    await sp.route('**/api/board-settings', (r) => {
      if (r.request().method() === 'POST') {
        const b = JSON.parse(r.request().postData() || '{}');
        shPosts.push(b);
        if (b.action === 'shorthand-set') shList = [...shList.filter((e) => e.name.toLowerCase() !== b.name.toLowerCase()), { name: b.name, short: b.short }];
        if (b.action === 'shorthand-clear') shList = shList.filter((e) => e.name.toLowerCase() !== b.name.toLowerCase());
        return jsonRes(r, { ok: true, merchantShorthand: shList, pinnedMerchants: ['Blue Sky Vitamin'] });
      }
      return jsonRes(r, { pinnedMerchants: ['Blue Sky Vitamin'], dismissedWarnings: [], merchantShorthand: shList });
    });
    await sp.goto(base, { waitUntil: 'load' });
    await sp.waitForSelector('.shipment[data-id="o_bs"]', { state: 'attached', timeout: 15000 });
    await sp.waitForSelector('#pinned-merchants-desktop .pin-chip', { state: 'attached', timeout: 10000 });
    check('Settings has a "Configure Merchants Shorthand" button', (await sp.locator('#config-shorthand').textContent()).trim() === 'Configure Merchants Shorthand');
    await sp.locator('#settings-btn').click();
    await sp.locator('#config-shorthand').click();
    await sp.waitForSelector('#shorthand-overlay', { state: 'visible' });
    const anim = () => sp.evaluate(() => ({ ov: getComputedStyle(document.getElementById('shorthand-overlay')).animationName, modal: getComputedStyle(document.querySelector('#shorthand-overlay .scan-modal')).animationName }));
    const animOn = await anim();
    check('popovers ease in: the Merchants Shorthand backdrop fades up and its window rises', animOn.ov === 'np-backdrop-in' && animOn.modal === 'np-pop-in', JSON.stringify(animOn));
    await sp.emulateMedia({ reducedMotion: 'reduce' });
    const animRm = await anim();
    check('…and not for people who ask for reduced motion', animRm.ov === 'none' && animRm.modal === 'none', JSON.stringify(animRm));
    await sp.emulateMedia({ reducedMotion: 'no-preference' });
    check('…it opens a modal, with the board\'s merchants suggested', await sp.evaluate(() => /No shorthand yet/.test(document.querySelector('#shorthand-overlay .sh-list').textContent) && [...document.querySelectorAll('#shorthand-names option')].some((o) => o.value === 'Blue Sky Vitamin')));
    await sp.locator('#shorthand-name').fill('Blue Sky Vitamin');
    await sp.locator('#shorthand-short').fill('BSV');
    await sp.locator('#shorthand-add-btn').click();
    await sp.waitForTimeout(400);
    check('adding a pair saves it (atomic POST) and lists it', shPosts.some((p) => p.action === 'shorthand-set' && p.name === 'Blue Sky Vitamin' && p.short === 'BSV') && (await sp.locator('#shorthand-overlay .sh-row').count()) === 1 && (await sp.locator('#shorthand-overlay .sh-row input').inputValue()) === 'BSV');
    await sp.keyboard.press('Escape');
    check('Escape closes the modal', !(await sp.locator('#shorthand-overlay').isVisible()));
    const probe = () => sp.evaluate(() => {
      const nm = document.querySelector('.shipment[data-id="o_bs"] .ship-name'), other = document.querySelector('.shipment[data-id="o_ot"] .ship-name');
      const chip = document.querySelector('#pinned-merchants-desktop .pin-chip'), vis = (e) => !!e && getComputedStyle(e).display !== 'none';
      return {
        text: nm.textContent, short: nm.dataset.short, after: getComputedStyle(nm, '::after').content, width: Math.round(nm.getBoundingClientRect().width),
        otherShort: other.dataset.short, otherText: other.textContent, full: vis(chip.querySelector('.pc-full')), shortVis: vis(chip.querySelector('.pc-short')),
        merchant: chip.dataset.merchant,
      };
    });
    const wide = await probe();
    check('at 1400px wide the full names still show (name and pinned chip)', wide.after === 'none' && wide.full && !wide.shortVis && wide.width > 80, JSON.stringify(wide));
    await sp.setViewportSize({ width: 1250, height: 900 });
    check('…and at 1250px', (await probe()).after === 'none');
    await sp.setViewportSize({ width: 1249, height: 900 });
    await sp.waitForTimeout(200);
    const narrow = await probe();
    check('below 1250px the shipment name shows its shorthand', narrow.after === '"BSV"' && narrow.short === 'BSV' && narrow.width < 60, JSON.stringify(narrow));
    check('…and so does the pinned-merchant chip', !narrow.full && narrow.shortVis, JSON.stringify(narrow));
    check('…while the real name and Inventory/filter linkage are untouched', narrow.text === 'Blue Sky Vitamin' && narrow.merchant === 'Blue Sky Vitamin');
    check('…and an order without a shorthand keeps its full name', narrow.otherShort === undefined && narrow.otherText === 'Other Co');
    await sp.locator('.shipment[data-id="o_bs"] .ship-name').click({ button: 'right' });
    check('…editing the name brings the full text back', (await probe()).after === 'none');
    await sp.keyboard.press('Tab');
    await sp.reload({ waitUntil: 'load' });
    await sp.waitForSelector('.shipment[data-id="o_bs"]', { state: 'attached', timeout: 15000 });
    await sp.waitForTimeout(500);
    check('the shorthand persists across a reload', (await probe()).short === 'BSV');
    await sp.setViewportSize({ width: 390, height: 800 });
    await sp.waitForTimeout(300);
    check('…and applies on a phone too', (await sp.evaluate(() => getComputedStyle(document.querySelector('.shipment[data-id="o_bs"] .ship-name'), '::after').content)) === '"BSV"');
    await sp.setViewportSize({ width: 1400, height: 900 });
    await sp.evaluate(() => document.getElementById('config-shorthand').click());
    await sp.waitForSelector('#shorthand-overlay .sh-row .sh-del', { state: 'visible' });
    await sp.locator('#shorthand-overlay .sh-del').click();
    await sp.waitForTimeout(400);
    check('removing a pair clears it everywhere', shPosts.some((p) => p.action === 'shorthand-clear' && p.name === 'Blue Sky Vitamin') && (await probe()).short === undefined && (await sp.locator('#shorthand-overlay .sh-row').count()) === 0);
    await sp.keyboard.press('Escape'); // close the shorthand modal
    // the pinned-merchant chip matches the other header controls, and the × clears its filter too
    const chipBox = await sp.evaluate(() => { const c = document.querySelector('#pinned-merchants-desktop .pin-chip'), r = c.getBoundingClientRect(), cs = getComputedStyle(c); return [Math.round(r.height * 10) / 10, cs.borderRadius, cs.borderTopWidth]; });
    check('a pinned-merchant chip is also 30px tall with a 7px radius', chipBox[0] === 30 && chipBox[1] === '7px' && chipBox[2] === '1px', JSON.stringify(chipBox));
    check('the × starts disabled', await sp.locator('#global-search-clear').isDisabled());
    await sp.locator('#pinned-merchants-desktop .pin-chip').click();
    await sp.waitForTimeout(300);
    check('a pinned merchant filter enables the ×', !(await sp.locator('#global-search-clear').isDisabled()) && (await sp.locator('#pinned-merchants-desktop .pin-chip').evaluate((e) => e.classList.contains('active'))));
    await sp.locator('#global-search-clear').click();
    await sp.waitForTimeout(300);
    check('…and clicking the × clears it (chip deselected, × disabled again)', !(await sp.locator('#pinned-merchants-desktop .pin-chip').evaluate((e) => e.classList.contains('active'))) && (await sp.locator('#global-search-clear').isDisabled()));
    // typing drops the pin (existing rule); picking a chip must in turn empty the search box
    const chipSel = '#pinned-merchants-desktop .pin-chip', isOn = () => sp.locator(chipSel).evaluate((e) => e.classList.contains('active'));
    await sp.locator('#global-search-input').fill('Other');
    await sp.waitForTimeout(300);
    check('typing in the search box leaves no chip selected', !(await isOn()));
    await sp.locator(chipSel).click();
    await sp.waitForTimeout(300);
    check('clicking a pinned merchant empties the search text', (await sp.locator('#global-search-input').inputValue()) === '' && (await isOn()));
    check('…and the board shows that merchant, not the old text (Blue Sky visible, Other Co hidden)', await sp.evaluate(() => {
      const vis = (id) => { const s = document.querySelector(`.shipment[data-id="${id}"]`); return !!s && !s.classList.contains('search-hide') && s.getClientRects().length > 0; };
      return vis('o_bs') && !vis('o_ot');
    }));
    await sp.locator(chipSel).click();
    await sp.waitForTimeout(300);
    check('clicking the active chip again turns the filter off and leaves the search empty', !(await isOn()) && (await sp.locator('#global-search-input').inputValue()) === '');
    await sc.close();
  }

  // ── a big board (~1,000 cards): filter buttons stay snappy, and jumping to a deep order still lands right ──
  if (mine('a-big-board-1-000')) {
    const bc = await browser.newContext({ viewport: { width: 1700, height: 1000 } });
    const bp = await bc.newPage();
    const bMonths = [], bOrders = [], bItems = [], bInv = [], bLog = [];
    let bn = 0;
    for (let mi = 0; mi < 12; mi++) {
      const m = monthAt(mi);
      bMonths.push({ month: m.month, year: m.year, position: mi + 1 });
      for (let k = 0; k < 14; k++) {
        const oid = 'bo_' + mi + '_' + k;
        bOrders.push({ order_id: oid, month: m.month, year: m.year, merchant: 'Merchant ' + k, position: k + 1, status: 'Staged', notes: null });
        for (let j = 0; j < 6; j++) {
          bn++;
          bItems.push(card('bi_' + bn, oid, m, k + 1, j + 1, 'Item ' + ((k * 6 + j) % 70), j % 2 ? { autoship_next_date: iso(plusDays(mi * 30 + j * 3)), autoship_link: 'https://x.test/' + bn } : {}));
        }
      }
    }
    for (let q = 0; q < 70; q++) {
      bInv.push({ id: 100 + q, name: 'Item ' + q, bottle_size: 60, daily_dose: 1 });
      bLog.push({ id: 100 + q, item: 'Item ' + q, type: 'Reset', amount: 20 + q * 5, logged_on: iso(now), order_id: null });
    }
    const jr = (r, obj) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(obj) });
    await bp.route('**/api/orders', (r) => (r.request().method() === 'GET' ? jr(r, { months: bMonths, orders: bOrders, items: bItems }) : jr(r, { ok: true })));
    await bp.route('**/api/inventory-items', (r) => jr(r, bInv));
    await bp.route((u) => new URL(u).pathname === '/api/inventory', (r) => jr(r, r.request().method() === 'GET' ? bLog : { ok: true }));
    await bp.goto(base, { waitUntil: 'load' });
    await bp.waitForSelector('#tab-board #board .shipment', { state: 'attached', timeout: 20000 });
    await bp.waitForTimeout(2000);
    check('big board: off-screen shipments are not laid out (content-visibility)', await bp.evaluate(() => getComputedStyle(document.querySelector('#board .shipment')).contentVisibility === 'auto'));
    const firstOpen = await bp.evaluate(async () => {
      document.getElementById('inv-search-link').click();
      const sp = document.querySelector('.inv-spinner');
      const out = { rows: document.querySelectorAll('#inv-body tr[data-key]').length, spinner: !!sp && sp.offsetParent !== null };
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return out;
    });
    check('big board: the FIRST Inventory open (a couple of seconds after load) shows the full list at once -- no spinner', firstOpen.rows >= 70 && !firstOpen.spinner, JSON.stringify(firstOpen));
    await bp.locator('#inv-modal-close').click();
    await bp.waitForTimeout(250);
    const paintMs = () => bp.evaluate(async () => { const el = document.getElementById('inv-autoship-btn'); const t0 = performance.now(); el.click(); await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))); return performance.now() - t0; });
    await paintMs(); await paintMs(); // warm up
    const onMs = await paintMs(), offMs = await paintMs();
    check('big board: a filter button click paints in well under a second', Math.max(onMs, offMs) < 600, `on ${Math.round(onMs)}ms / off ${Math.round(offMs)}ms`);
    // jump (Inventory > Next Order) to a card well down its month: it must end up centred on screen
    await bp.locator('#inv-search-link').click();
    await bp.waitForSelector('#inv-body .inv-next-order.inv-clickable', { timeout: 10000 });
    const deepId = await bp.evaluate(() => {
      const found = [];
      document.querySelectorAll('#inv-body .inv-next-order.inv-clickable[data-card-id]').forEach((td) => {
        const c = document.querySelector('.card[data-id="' + td.dataset.cardId + '"]');
        if (!c) return;
        const mo = c.closest('.month');
        found.push({ id: td.dataset.cardId, rel: (c.getBoundingClientRect().top - mo.getBoundingClientRect().top) / mo.getBoundingClientRect().height });
      });
      found.sort((a, b) => Math.abs(a.rel - 0.6) - Math.abs(b.rel - 0.6));
      return found[0] && found[0].id;
    });
    await bp.evaluate((id) => document.querySelector('#inv-body .inv-next-order[data-card-id="' + id + '"]').click(), deepId);
    await bp.waitForTimeout(1600);
    const deepJump = await bp.evaluate((id) => { const c = document.querySelector('.card[data-id="' + id + '"]').getBoundingClientRect(), s = document.getElementById('tab-board').getBoundingClientRect(); return { off: Math.round((c.top + c.height / 2) - (s.top + s.height / 2)), h: Math.round(s.height) }; }, deepId);
    check('big board: jumping to a deep order (Inventory > Next Order) centres it on screen', Math.abs(deepJump.off) < 90, JSON.stringify({ deepId, deepJump }));
    await bc.close();
  }

  // ── touch screens: taps leave nothing "hot"; Inventory rides up as a sheet and eases back down ──
  if (mine('touch-screens-taps-leave-nothing')) {
    const openTouch = async (viewport, extra = {}) => {
      const c = await browser.newContext({ viewport, hasTouch: true, ...extra });
      const p = await c.newPage();
      p.on('pageerror', (e) => errors.push(String(e)));
      await p.goto(base, { waitUntil: 'load' });
      await p.waitForSelector('#tab-board #board .month', { state: 'attached', timeout: 15000 });
      await p.waitForTimeout(1500);
      return { c, p };
    };
    const { c: tc, p: tp } = await openTouch({ width: 390, height: 800 }, { isMobile: true });
    const hot = (sel) => tp.evaluate((q) => ({ border: getComputedStyle(document.querySelector(q)).borderTopColor, focused: document.activeElement === document.querySelector(q) }), sel);
    check('(touch emulation is on: the device reports no hover)', await tp.evaluate(() => matchMedia('(hover: none)').matches));
    const gearBase = await hot('#settings-btn');
    await tp.tap('#settings-btn');
    await tp.waitForTimeout(150);
    const gearAfter = await hot('#settings-btn');
    check('tapping Settings opens it, and the gear does not stay teal or focused', (await tp.evaluate(() => document.getElementById('settings-panel').classList.contains('open'))) && gearAfter.border === gearBase.border && !gearAfter.focused, JSON.stringify({ gearBase, gearAfter }));
    await tp.tap('#settings-btn'); // close it again
    // (on a phone Autoship lives in the Filters menu)
    const filtBase = await hot('#filters-btn');
    await tp.tap('#filters-btn');
    await tp.waitForTimeout(200);
    await tp.tap('.ship-ctx-menu .ship-ctx-item:has-text("Autoship")');
    await tp.waitForTimeout(250);
    const filtOn = await hot('#filters-btn');
    check('tapping Filters > Autoship filters, and the Filters button does not stay focused', (await tp.evaluate(() => document.getElementById('inv-autoship-btn').classList.contains('active') && document.getElementById('filters-btn').classList.contains('active'))) && !filtOn.focused, JSON.stringify(filtOn));
    await tp.tap('#filters-btn');
    await tp.waitForTimeout(200);
    await tp.tap('.ship-ctx-menu .ship-ctx-item:has-text("Autoship")');
    await tp.waitForTimeout(250);
    const filtOff = await hot('#filters-btn');
    check('…and once it is switched off Filters is back to its normal outline (no sticky hover teal)', filtOff.border === filtBase.border && !filtOff.focused, JSON.stringify({ filtBase, filtOff }));
    // Inventory: a sheet that rides up from the bottom...
    await tp.tap('#inv-fab-btn');
    const sheetIn = await tp.evaluate(() => getComputedStyle(document.getElementById('tab-inventory')).animationName);
    await tp.waitForTimeout(700);
    const sheetRest = await tp.evaluate(() => { const r = document.getElementById('tab-inventory').getBoundingClientRect(); return { top: Math.round(r.top), transform: getComputedStyle(document.getElementById('tab-inventory')).transform }; });
    check('on a phone the Inventory window eases up from the bottom as it opens, then rests flush', sheetIn === 'np-sheet-in' && sheetRest.top === 0 && sheetRest.transform === 'none', JSON.stringify({ sheetIn, sheetRest }));
    // ...and eases back down when closed
    await tp.tap('#inv-modal-close');
    await tp.waitForTimeout(60);
    const closing = await tp.evaluate(() => ({ cls: document.getElementById('inv-modal-ov').className, anim: getComputedStyle(document.getElementById('tab-inventory')).animationName, shown: getComputedStyle(document.getElementById('inv-modal-ov')).display }));
    check('closing it plays an ease-out first (the window is still up while it slides away)', /closing/.test(closing.cls) && closing.anim === 'np-sheet-out' && closing.shown === 'flex', JSON.stringify(closing));
    await tp.waitForTimeout(600);
    const closed = await tp.evaluate(() => ({ cls: document.getElementById('inv-modal-ov').className, shown: getComputedStyle(document.getElementById('inv-modal-ov')).display }));
    check('…and then it is gone', !/open|closing/.test(closed.cls) && closed.shown === 'none', JSON.stringify(closed));
    await tp.tap('#inv-fab-btn'); // reopening works after a close
    await tp.waitForTimeout(500);
    check('…and it reopens normally afterwards', await tp.evaluate(() => document.getElementById('inv-modal-ov').classList.contains('open') && !document.getElementById('inv-modal-ov').classList.contains('closing')));
    await tc.close();

    // touch tablet: no hover to reveal the row delete buttons, so they are simply there
    const { c: ic, p: ip } = await openTouch({ width: 1024, height: 768 });
    await ip.evaluate(() => document.getElementById('inv-search-link').click());
    await ip.waitForSelector('#inv-body .inv-del-btn', { state: 'attached', timeout: 10000 });
    check('on a touch tablet the Inventory row delete buttons are visible without hovering', (await ip.evaluate(() => Number(getComputedStyle(document.querySelector('#inv-body .inv-del-btn')).opacity))) >= 0.5);
    await ic.close();

    // desktop: hovering still lights things up, and closing eases out too
    const dc = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const dp = await dc.newPage();
    await dp.goto(base, { waitUntil: 'load' });
    await dp.waitForSelector('#tab-board #board .month', { state: 'attached', timeout: 15000 });
    await dp.waitForTimeout(1200);
    const dBase = await dp.evaluate(() => getComputedStyle(document.getElementById('settings-btn')).borderTopColor);
    await dp.hover('#settings-btn');
    await dp.waitForTimeout(300);
    const dHover = await dp.evaluate(() => getComputedStyle(document.getElementById('settings-btn')).borderTopColor);
    check('on a desktop, hovering the gear still turns its outline teal', dHover !== dBase, JSON.stringify({ dBase, dHover }));
    await dp.mouse.move(5, 500);
    await dp.click('#inv-search-link');
    await dp.waitForTimeout(450);
    await dp.click('#inv-modal-close');
    await dp.waitForTimeout(50);
    const dClosing = await dp.evaluate(() => ({ cls: document.getElementById('inv-modal-ov').className, anim: getComputedStyle(document.getElementById('tab-inventory')).animationName }));
    check('on a desktop the Inventory window also eases out when closed', /closing/.test(dClosing.cls) && dClosing.anim === 'np-pop-out', JSON.stringify(dClosing));
    await dp.waitForTimeout(500);
    check('…then it is gone', await dp.evaluate(() => !document.getElementById('inv-modal-ov').classList.contains('open')));
    await dc.close();
  }

  // ── a brand-new order glides into view (it lands below the panels at the top of the month, maybe off screen) ──
  if (mine('a-brand-new-order-glides')) {
  for (const [label, vp] of [['desktop', { width: 1700, height: 700 }], ['mobile', { width: 390, height: 700 }]]) {
    const c = await openBoard(vp), p = c.page, mid = `${M0.month}_${M0.year}`;
    await p.evaluate((mid) => { document.querySelector(`.month[data-id="${mid}"]`).scrollTop = 1e6; document.getElementById('tab-board').scrollTop = 1e6; }, mid);
    await p.waitForTimeout(300);
    const before = await p.evaluate((mid) => ({ m: document.querySelector(`.month[data-id="${mid}"]`).scrollTop, tb: document.getElementById('tab-board').scrollTop }), mid);
    check(`${label}: (setup) the month is scrolled away from its top first`, before.m > 100 || before.tb > 100, JSON.stringify(before));
    await p.evaluate((mid) => document.querySelector(`.month[data-id="${mid}"] [data-act="add-ship"]`).click(), mid);
    await p.locator('input.inv-picker-search:visible').first().waitFor();
    await p.locator('input.inv-picker-search:visible').first().fill('Zeta Merchant');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(1400); // the glide
    await p.evaluate(() => { const s = [...document.querySelectorAll('.shipment')].find((e) => e.querySelector('.ship-name')?.textContent.trim() === 'Zeta Merchant'); if (s) s.dataset.t = 'zeta'; });
    const jump = await clearOfHead(p, '.shipment[data-t="zeta"]');
    check(`${label}: a new order scrolls into view, just below the month header`, jump.ok, JSON.stringify(jump));
    await c.ctx.close();
  }
  }

  // ── phone: Inventory stays pinned to the visible part of the screen when the keyboard pans the page ──
  if (mine('phone-inventory-stays-pinned-to')) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    // a stand-in visualViewport the test can pan (headless has no on-screen keyboard)
    await ctx.addInitScript(() => {
      const fake = new EventTarget();
      Object.assign(fake, { offsetTop: 0, offsetLeft: 0, height: 800, width: 390, scale: 1 });
      window.__vv = fake;
      Object.defineProperty(window, 'visualViewport', { get: () => fake, configurable: true });
    });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(String(e)));
    await pg.goto(base, { waitUntil: 'load' });
    await pg.waitForSelector('#tab-board #board .month', { state: 'attached' });
    await pg.waitForTimeout(500);
    await pg.locator('#inv-fab-btn').click();
    await pg.waitForSelector('#inv-modal-ov.open');
    await pg.waitForTimeout(600);
    const box = () => pg.evaluate(() => { const o = document.getElementById('inv-modal-ov').getBoundingClientRect(), s = document.getElementById('inv-filter-item').getBoundingClientRect(); return { top: Math.round(o.top), bottom: Math.round(o.bottom), search: Math.round(s.top), scrollTop: document.getElementById('inv-modal-ov').scrollTop, winY: window.scrollY }; });
    const rest = await box();
    check('phone Inventory: opens flush with the screen and unscrolled, search bar on screen', rest.top === 0 && rest.bottom === 800 && rest.scrollTop === 0 && rest.winY === 0 && rest.search >= 0 && rest.search < 120, JSON.stringify(rest));
    // the keyboard rises and the phone pans the page up by 120px, leaving 500px visible
    await pg.evaluate(() => { __vv.offsetTop = 120; __vv.height = 500; __vv.dispatchEvent(new Event('scroll')); __vv.dispatchEvent(new Event('resize')); });
    await pg.waitForTimeout(200);
    const panned = await box();
    check('phone Inventory: when the page is panned the window follows the visible area (search bar stays at the top of it)', panned.top === 120 && panned.bottom === 620 && panned.search >= 120 && panned.search < 240, JSON.stringify(panned));
    await pg.evaluate(() => { __vv.offsetTop = 0; __vv.height = 800; __vv.dispatchEvent(new Event('scroll')); __vv.dispatchEvent(new Event('resize')); });
    await pg.waitForTimeout(200);
    const back = await box();
    check('phone Inventory: keyboard away -> full screen again', back.top === 0 && back.bottom === 800, JSON.stringify(back));
    await pg.locator('#inv-modal-close').click();
    await pg.waitForTimeout(600);
    check('phone Inventory: nothing left pinned once it is closed', await pg.evaluate(() => { const o = document.getElementById('inv-modal-ov'); return o.style.getPropertyValue('--vv-top') === '' && o.style.getPropertyValue('--vv-bottom') === ''; }));
    await ctx.close();
  }

  // ── mobile: panel renders and Approve is tappable ──
  if (mine('mobile-panel-renders-and-approve')) {
  const m = await openBoard({ width: 390, height: 800 });
  if (process.env.SHOT_DIR) await m.page.screenshot({ path: join(process.env.SHOT_DIR, 'warn-mobile.png') });
  if (process.env.SHOT_DIR) await m.page.locator('header').screenshot({ path: join(process.env.SHOT_DIR, 'header-mobile.png') });
  const boxW = () => m.page.locator('.global-search-box').evaluate((e) => e.getBoundingClientRect().width);
  const restW = await boxW();
  await m.page.locator('#global-search-input').focus();
  await m.page.waitForTimeout(200);
  check('mobile: focusing search gives it the room (the Autoship button steps aside)', (await boxW()) > restW + 60, `${restW} -> ${await boxW()}`);
  await m.page.locator('#global-search-input').blur();
  if (process.env.SHOT_DIR) await m.page.locator(`.month[data-id="${M1.month}_${M1.year}"]`).screenshot({ path: join(process.env.SHOT_DIR, 'preempt-mobile.png') });
  // mobile: ignore one, tap the chip -> the completed list fits the screen and Restore works
  await m.page.locator(`.month[data-id="${M0.month}_${M0.year}"] .month-warn [data-act="warn-ignore"]`).first().click();
  await m.page.waitForTimeout(200);
  const mChip = m.page.locator(`.month[data-id="${M0.month}_${M0.year}"] .warn-ign`);
  const mCount = async () => parseInt(await mChip.textContent(), 10);
  const mBefore = await mCount();
  await mChip.click();
  await m.page.waitForSelector('.warn-ign-pop .wip-row', { state: 'visible' });
  const popBox = await m.page.locator('.warn-ign-pop').boundingBox();
  check('mobile: tapping the chip opens the completed list, within the screen', popBox && popBox.x >= 0 && popBox.x + popBox.width <= 390 && popBox.y >= 0, JSON.stringify(popBox));
  check('mobile: each completed item is still one line', await m.page.evaluate(() => [...document.querySelectorAll('.warn-ign-pop .wip-row')].every((r) => r.getBoundingClientRect().height < 44)));
  if (process.env.SHOT_DIR) await m.page.screenshot({ path: join(process.env.SHOT_DIR, 'ign-pop-mobile.png') });
  await m.page.locator('.warn-ign-pop .wip-btn[data-kind="ignored"]').first().click();
  await m.page.waitForTimeout(250);
  check('mobile: Restore works (one fewer completed)', (await mCount()) === mBefore - 1, `${mBefore} -> ${await mCount()}`);
  check('mobile: panel renders', (await m.page.locator('.month-warn:not([hidden]) .warn-row').count()) > 0);
  const mBtn = m.page.locator(`.month[data-id="${M0.month}_${M0.year}"] .month-warn [data-act="warn-approve"]`).first();
  const mBox = await mBtn.boundingBox();
  check('mobile: Approve button within viewport width', mBox && mBox.x >= 0 && mBox.x + mBox.width <= 390, JSON.stringify(mBox));
  // (the mobile board now scrolls its MONTHS sideways by design, so the whole pane can't be asserted not to --
  //  what matters is that the panel itself fits inside its own month column)
  check('mobile: the Needs Attention box and its rows fit inside their month column (no sideways overflow)', await m.page.evaluate((id) => {
    const box = document.querySelector('.month[data-id="' + id + '"] > .month-list > .month-warn');
    const col = box.closest('.month').getBoundingClientRect();
    const rows = [...box.querySelectorAll('.warn-row, .warn-btn')];
    return box.scrollWidth <= box.clientWidth + 1 && rows.every((e) => e.getBoundingClientRect().right <= col.right + 1);
  }, M0.month + '_' + M0.year));
  const mfab = await m.page.evaluate(() => { const b = document.getElementById('inv-fab-btn'), r = b.getBoundingClientRect(); return { radius: getComputedStyle(b).borderRadius, right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width), svg: [Math.round(b.querySelector('svg').getBoundingClientRect().width)], hdr: getComputedStyle(document.getElementById('inv-search-link')).display }; });
  check('mobile: the round Inventory button sits bottom-right (40x40 icon), and the header button is gone', mfab.radius === '50%' && mfab.w === 52 && mfab.right === 16 && mfab.bottom === 24 && mfab.svg[0] === 40 && mfab.hdr === 'none', JSON.stringify(mfab));
  await m.page.locator('#inv-fab-btn').click();
  await m.page.waitForSelector('#inv-modal-ov.open');
  await m.page.waitForSelector('#inv-cards .inv-card', { timeout: 10000 });
  const mhead = await m.page.evaluate(() => { const g = (id) => document.getElementById(id), sc = g('inv-scan-btn'), mr = g('inv-merchants-btn'), st = g('inv-stacks-btn'), cl = g('inv-modal-close'), r = (e) => e.getBoundingClientRect(), mid = (e) => r(e).top + r(e).height / 2; return { visible: r(st).width > 0 && r(mr).width > 0, order: sc.nextElementSibling === mr && mr.nextElementSibling === st && st.nextElementSibling === cl, leftToRight: r(sc).right <= r(mr).left && r(mr).right <= r(st).left, oneRow: Math.abs(mid(sc) - mid(mr)) < 2 && Math.abs(mid(mr) - mid(st)) < 2, closeAbove: r(cl).bottom <= r(sc).top + 2, inside: r(st).right <= innerWidth && r(sc).left >= 0, rightEdge: Math.round(innerWidth - r(cl).right) }; });
  check('mobile: Scan, Merchants and Payment Stacks sit in one row under the Inventory title (left to right), the close button above them at the right edge', mhead.visible && mhead.order && mhead.leftToRight && mhead.oneRow && mhead.closeAbove && mhead.inside && mhead.rightEdge < 24, JSON.stringify(mhead));
  const msx = await m.page.evaluate(() => { const body = document.querySelector('.inv-modal-body'), modal = document.getElementById('tab-inventory'); body.scrollLeft = 120; const cs = getComputedStyle(body); return { ox: cs.overflowX, ta: cs.touchAction, modalTa: getComputedStyle(modal).touchAction, left: body.scrollLeft, over: body.scrollWidth - body.clientWidth, docOver: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('mobile: the Inventory window only scrolls vertically (no sideways scroll or pan)', msx.ox === 'hidden' && /pan-y/.test(msx.ta) && /pan-y/.test(msx.modalTa) && msx.left === 0 && msx.over <= 0, JSON.stringify(msx));
  await m.page.locator('#inv-modal-close').click();
  await m.page.waitForTimeout(200);
  await m.ctx.close();
  }

  // ── a lapsed Cloudflare Access sign-in must not look like "server down" ──
  // (localhost has no Access in front, so use a fake non-local hostname mapped to this server)
  if (mine('a-lapsed-cloudflare-access-sign')) {
  const b2 = await chromium.launch({ args: ['--host-resolver-rules=MAP np.test 127.0.0.1'] });
  { const nc = b2.newContext.bind(b2); b2.newContext = async (o) => { const { realClock, ...opts } = o || {}; const c = await nc(opts); if (!realClock) await c.clock.setFixedTime(PAGE_TIME); await c.addInitScript(() => { try { if (localStorage.getItem('np_sort_manual') === null) localStorage.setItem('np_sort_manual', '1'); if (localStorage.getItem('np_clear_empty') === null) localStorage.setItem('np_clear_empty', '0'); } catch {} }); return c; }; } // (same as the main browser: items stay where the fixture put them)
  try {
    const host = `http://np.test:${server.address().port}`;
    // (1) page load while /api/orders is unreachable -- what a lapsed sign-in looks like to fetch(): ONE reload (to reach the login page), no loop
    const c1 = await b2.newContext({ viewport: { width: 1400, height: 900 } });
    const p1 = await c1.newPage();
    let gets = 0;
    await p1.route('**/api/orders', (r) => { if (r.request().method() === 'GET') { gets++; return r.abort(); } return r.continue(); });
    await p1.goto(host, { waitUntil: 'load' });
    await p1.waitForFunction(() => /Could not reach the board API/.test(document.getElementById('board')?.textContent || ''), null, { timeout: 15000 });
    check('lapsed sign-in on page load: reloads ONCE to reach the login page, then stops (no reload loop)', gets === 2, String(gets));
    await c1.close();
    // (2) a save that fails (sign-in lapsed mid-session) says so instead of failing silently -- and does not reload away the edit
    const c2 = await b2.newContext({ viewport: { width: 1400, height: 900 } });
    const p2 = await c2.newPage();
    await p2.route('**/api/orders', (r) => (r.request().method() === 'PATCH' ? r.abort() : r.continue()));
    await p2.goto(host, { waitUntil: 'load' });
    await p2.waitForSelector('#tab-board #board .shipment', { state: 'attached', timeout: 15000 });
    await p2.evaluate(() => document.querySelector('.shipment:not(.is-locked) .card:not(.card--ghost):not(.card--divider) .incl-toggle:not([disabled])').click());
    await p2.waitForFunction(() => getComputedStyle(document.getElementById('sync-banner')).display !== 'none', null, { timeout: 10000 });
    const msg = await p2.locator('#sync-banner .sync-banner-msg').textContent();
    check('a failed save shows a "sign-in expired / offline" banner with a Refresh button', /sign-in expired/.test(msg) && (await p2.locator('#sync-banner-refresh').isVisible()), msg);
    check('…and does not reload the page out from under the unsaved edit', await p2.evaluate(() => !!document.querySelector('.shipment .card')));
    await c2.close();
    // (2a) a save the server rejects (HTTP 5xx) is reported, not swallowed -- and the banner clears itself once a save goes through
    const c2a = await b2.newContext({ viewport: { width: 1400, height: 900 } });
    const p2a = await c2a.newPage();
    let rejects = 1;
    const patchesBefore2a = patches.length;
    await p2a.route('**/api/orders', (r) => (r.request().method() === 'PATCH' && rejects-- > 0 ? r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"Statement failed"}' }) : r.continue()));
    await p2a.goto(host, { waitUntil: 'load' });
    await p2a.waitForSelector('#tab-board #board .shipment', { state: 'attached', timeout: 15000 });
    const togg = (n) => p2a.evaluate((n) => [...document.querySelectorAll('.shipment:not(.is-locked) .card:not(.card--ghost):not(.card--divider) .incl-toggle:not([disabled])')][n].click(), n);
    const toggled = await p2a.evaluate(() => [...document.querySelectorAll('.shipment:not(.is-locked) .card:not(.card--ghost):not(.card--divider) .incl-toggle:not([disabled])')].slice(0, 2).map((e) => e.closest('.card').dataset.id));
    await togg(0);
    await p2a.waitForFunction(() => getComputedStyle(document.getElementById('sync-banner')).display !== 'none', null, { timeout: 10000 });
    const msg2a = await p2a.locator('#sync-banner .sync-banner-msg').textContent();
    check('a save the server rejects (HTTP 502) shows a "couldn\'t save" banner', /Couldn.t save/.test(msg2a) && /server returned an error/.test(msg2a) && /502/.test(msg2a), msg2a);
    await togg(1);
    await p2a.waitForFunction(() => getComputedStyle(document.getElementById('sync-banner')).display === 'none', null, { timeout: 10000 });
    const lastSet = (patches[patches.length - 1].items || { set: [] }).set.filter((e) => e.cols.include_in_total != null).map((e) => e.key.order_item_id).sort();
    check('…and the banner goes away once a later save succeeds (that one save also carried the first, unsaved edit)', patches.length === patchesBefore2a + 1 && JSON.stringify(lastSet) === JSON.stringify([...toggled].sort()), JSON.stringify({ toggled, lastSet, n: patches.length - patchesBefore2a }));
    await c2a.close();
    // (2b) an On Hand edit late in the evening logs TODAY (local), not the UTC date, which is already tomorrow
    const c4 = await b2.newContext({ viewport: { width: 1400, height: 900 }, timezoneId: 'America/New_York' });
    const p4 = await c4.newPage();
    await p4.clock.setFixedTime(new Date('2026-10-24T23:30:00-04:00')); // = 2026-10-25T03:30Z
    let resetBody = null;
    await p4.route('**/api/inventory', (r) => { if (r.request().method() === 'POST') { resetBody = JSON.parse(r.request().postData() || '{}'); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); } return r.continue(); });
    await p4.goto(host, { waitUntil: 'load' });
    await p4.waitForSelector('#tab-board #board .month', { state: 'attached', timeout: 15000 });
    await p4.locator('#inv-search-link').click();
    await p4.waitForSelector('#inv-body tr[data-key="runner"]');
    await p4.locator('#inv-body tr[data-key="runner"] .inv-onhand').click();
    await p4.locator('#inv-body tr[data-key="runner"] input.inv-edit-input').fill('30');
    await p4.keyboard.press('Enter');
    await p4.waitForTimeout(800);
    check('an evening On Hand edit logs the LOCAL date (10/24), not tomorrow\'s UTC date', resetBody && resetBody.logged_on === '2026-10-24', JSON.stringify(resetBody));
    await c4.close();
    // (3) on localhost nothing changes: the dev-server message stays, and there's no reload
    const c3 = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const p3 = await c3.newPage();
    let localGets = 0;
    await p3.route('**/api/orders', (r) => { if (r.request().method() === 'GET') { localGets++; return r.abort(); } return r.continue(); });
    await p3.goto(base, { waitUntil: 'load' });
    await p3.waitForFunction(() => /dev server running/.test(document.getElementById('board')?.textContent || ''), null, { timeout: 15000 });
    await p3.waitForTimeout(500);
    check('on localhost an unreachable API still shows the dev-server message, with no reload', localGets === 1, String(localGets));
    await c3.close();
  } finally {
    await b2.close();
  }
  }
} catch (e) {
  checks.push({ name: 'test run completed', ok: false, detail: String(e && e.stack || e) });
} finally {
  await browser.close();
  server.close();
}

let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  →  ' + c.detail}`);
  if (!c.ok) failed++;
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
