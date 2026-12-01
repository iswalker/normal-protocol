/* ───────────────────────────────────────────────────────────────────────
   verify-prices.mjs — Inventory "Price Records" (what an item can be bought
   for) and the Price / Monthly Cost columns built on them.

   Fully offline: the REAL functions/api handlers (price-records.js,
   inventory-items.js, meta.js) run against an in-memory SQLite behind the
   fake Turso pipeline, so the SQL itself is exercised; nothing reaches the live
   database. The page is served statically with /api/orders etc. mocked.

   Run:  npm run verify:prices
   ─────────────────────────────────────────────────────────────────────── */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startFakeTurso } from './fake-turso.mjs';
import * as priceRecords from '../functions/api/price-records.js';
import * as inventoryItems from '../functions/api/inventory-items.js';
import * as meta from '../functions/api/meta.js';

const ROOT = normalize(join(fileURLToPath(import.meta.url), '..', '..'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png' };

let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log('PASS  ' + name); } else { fail++; console.log('FAIL  ' + name + (detail !== undefined ? '  →  ' + detail : '')); } };
const near = (a, b, eps = 0.006) => typeof a === 'number' && Math.abs(a - b) <= eps;

const turso = await startFakeTurso();
turso.db.exec(`CREATE TABLE inventory_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, bottle_size REAL, daily_dose REAL, annual_sale TEXT, off_cycle_sale TEXT, anyday TEXT, barcode TEXT, sort_order INTEGER)`);
turso.db.exec(`CREATE TABLE inventory_log (id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT)`);
const env = turso.env;
const call = async (mod, method, qs, body) => {
  const request = { url: 'http://x/api' + (qs ? '?' + qs : ''), json: async () => body ?? {} };
  const r = await mod['onRequest' + method]({ env, request, params: {} });
  return { status: r.status, body: await r.json() };
};

// ── the API ──
{
  await call(inventoryItems, 'Post', '', { name: 'Omega 3', bottle_size: 100, daily_dose: 2 });
  await call(inventoryItems, 'Post', '', { name: 'Zinc', bottle_size: 60, daily_dose: 1 });
  let items = (await call(inventoryItems, 'Get')).body;
  const om = items.find((i) => i.name === 'Omega 3'), zn = items.find((i) => i.name === 'Zinc');
  check('Items now carry price_record_id (null until one is picked)', om.price_record_id === null && zn.price_record_id === null, JSON.stringify(om));
  check('GET /api/price-records starts empty (and creates the table)', (await call(priceRecords, 'Get')).body.length === 0);
  const bad = await call(priceRecords, 'Post', '', { merchant: 'x' });
  check('A record needs an item_id', bad.status === 400);
  const c1 = await call(priceRecords, 'Post', '', { item_id: om.id, merchant: 'iHerb', price: 100, autoship_rate: 5, autoship_price: 95, bottle_size: 100, pack_count: 3 });
  const c2 = await call(priceRecords, 'Post', '', { item_id: om.id, merchant: 'Amazon', price: 80 });
  const c3 = await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'iHerb', price: 10 });
  check('POST creates a record and returns its id', c1.body.ok && c1.body.id > 0 && c2.body.id > c1.body.id && c3.body.id > c2.body.id, JSON.stringify([c1.body, c2.body]));
  let all = (await call(priceRecords, 'Get')).body;
  const r1 = all.find((r) => r.id === c1.body.id), r2 = all.find((r) => r.id === c2.body.id);
  check('GET returns every column; blanks are null', r1.merchant === 'iHerb' && r1.price === 100 && r1.autoship_rate === 5 && r1.autoship_price === 95 && r1.bottle_size === 100 && r1.pack_count === 3 && r2.autoship_rate === null && r2.autoship_price === null && r2.bottle_size === null && r2.pack_count === null, JSON.stringify([r1, r2]));
  check('...in the order they were added (sort_order grows per item)', r1.sort_order === 1 && r2.sort_order === 2 && all.find((r) => r.id === c3.body.id).sort_order === 1);
  check('?item_id= returns just that item\'s records', (await call(priceRecords, 'Get', 'item_id=' + om.id)).body.length === 2 && (await call(priceRecords, 'Get', 'item_id=' + zn.id)).body.length === 1);
  await call(priceRecords, 'Patch', 'id=' + c1.body.id, { price: 120, autoship_rate: 7.9, autoship_price: 110.52, merchant: 'iHerb US', pack_count: null });
  const p1 = (await call(priceRecords, 'Get')).body.find((r) => r.id === c1.body.id);
  check('PATCH changes only what it is given (and a blank number goes back to null)', p1.price === 120 && p1.autoship_rate === 7.9 && p1.autoship_price === 110.52 && p1.merchant === 'iHerb US' && p1.pack_count === null && p1.bottle_size === 100, JSON.stringify(p1));
  check('PATCH with nothing valid is refused', (await call(priceRecords, 'Patch', 'id=' + c1.body.id, { nope: 1 })).status === 400);
  await call(inventoryItems, 'Patch', 'id=' + om.id, { price_record_id: c2.body.id });
  items = (await call(inventoryItems, 'Get')).body;
  check('An item\'s chosen record is saved on the item', items.find((i) => i.id === om.id).price_record_id === c2.body.id && items.find((i) => i.id === zn.id).price_record_id === null);
  await call(inventoryItems, 'Patch', 'id=' + om.id, { price_record_id: null });
  check('...and can be cleared again', (await call(inventoryItems, 'Get')).body.find((i) => i.id === om.id).price_record_id === null);
  await call(inventoryItems, 'Patch', 'id=' + om.id, { price_record_id: c2.body.id });
  await call(priceRecords, 'Delete', 'id=' + c2.body.id);
  check('Deleting the record an item uses un-selects it on the item', (await call(priceRecords, 'Get')).body.every((r) => r.id !== c2.body.id) && (await call(inventoryItems, 'Get')).body.find((i) => i.id === om.id).price_record_id === null);
  await call(inventoryItems, 'Patch', 'id=' + om.id, { name: 'Omega 3 Ultra' });
  check('Renaming the item keeps its records (they follow the id)', (await call(priceRecords, 'Get', 'item_id=' + om.id)).body.length === 1);
  await call(inventoryItems, 'Delete', 'id=' + om.id);
  all = (await call(priceRecords, 'Get')).body;
  check('Deleting an item deletes its records (and only its)', all.length === 1 && all[0].item_id === zn.id, JSON.stringify(all));
  await call(priceRecords, 'Delete', 'id=' + c3.body.id);
  turso.db.exec('DELETE FROM inventory_items');
}

// ── the page ──
const ROUTES = {
  '/api/inventory-items': inventoryItems, '/api/price-records': priceRecords, '/api/meta': meta,
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const chunks = []; for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const json = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (url.pathname === '/api/orders') return json(req.method === 'GET' ? ORDERS : { ok: true, updated_at: 'p', prev_updated_at: 'p' });
    if (url.pathname === '/api/inventory') return json(req.method === 'GET' ? [] : { ok: true });
    if (url.pathname === '/api/board-settings') return json({ pinnedMerchants: [], dismissedWarnings: [], merchantShorthand: [] });
    if (ROUTES[url.pathname]) {
      const h = ROUTES[url.pathname]['onRequest' + req.method[0] + req.method.slice(1).toLowerCase()];
      if (!h) { res.writeHead(405); res.end(); return; }
      const r = await h({ env, request: { url: 'http://localhost' + req.url, json: async () => JSON.parse(buf.toString('utf8') || '{}') }, params: {} });
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text()); return;
    }
    if (url.pathname.startsWith('/api/')) return json({});
    let p = decodeURIComponent(url.pathname); if (p === '/') p = '/index.html';
    const file = normalize(join(ROOT, p));
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const base = 'http://localhost:' + server.address().port + '/';
const d = new Date(); const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ORDERS = {
  months: [{ month: MON[d.getMonth()], year: d.getFullYear(), position: 1 }],
  orders: [{ order_id: 'o1', month: MON[d.getMonth()], year: d.getFullYear(), merchant: 'Alpha', position: 1, status: 'Staged', notes: null }],
  items: [{ order_item_id: 'i1', order_id: 'o1', month: MON[d.getMonth()], year: d.getFullYear(), block_position: 1, item_position: 1, supplement: 'Omega 3', price_per_bottle: 10, order_qty_bottles: 1, include_in_total: true, notes: null }],
};
await call(inventoryItems, 'Post', '', { name: 'Omega 3', bottle_size: 100, daily_dose: 2 });
const itemId = (await call(inventoryItems, 'Get')).body[0].id;

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  const openInv = async () => { await page.locator('#inv-search-link').click(); await page.waitForSelector('#inv-modal-ov.open'); await page.waitForSelector('#inv-body tr[data-key]', { timeout: 15000 }); await page.waitForTimeout(300); };
  const rowText = (cls) => page.locator('#inv-body tr[data-key="omega 3"] .' + cls).textContent();
  const dbRecs = () => turso.db.prepare('SELECT * FROM price_records WHERE item_id = ? ORDER BY id').all(itemId).map((r) => ({ ...r }));
  const dbSel = () => turso.db.prepare('SELECT price_record_id p FROM inventory_items WHERE id = ?').get(itemId).p;
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const heads = await page.evaluate(() => [...document.querySelectorAll('#inv-table thead th')].map((t) => t.textContent.trim()));
  const iAny = heads.indexOf('Anyday');
  check('Inventory has "Price" and "Monthly Cost" columns right after Anyday', iAny > 0 && heads[iAny + 1] === 'Price' && heads[iAny + 2] === 'Monthly Cost', JSON.stringify(heads));
  check('An item with no price records shows dashes', (await rowText('inv-price')).trim() === '—' && (await rowText('inv-monthly')).trim() === '—');
  // open the window, add a record
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-price').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  check('Clicking the Price cell opens the Price Records window for that item', (await page.locator('#pr-item').textContent()) === 'Omega 3');
  const row = page.locator('#pr-body tr').first();
  await page.waitForTimeout(150);
  check('With no records yet it opens on a blank row, ready to type in (focused, Bottle Size filled in), nothing saved yet', (await page.locator('#pr-body tr').count()) === 1 && (await row.getAttribute('data-draft')) === '1' && (await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('pr-merchant'))) && (await row.locator('[data-f="bottle_size"]').inputValue()) === '100' && dbRecs().length === 0);
  await page.locator('#pr-done').click();
  await page.waitForTimeout(200);
  check('Closing it untouched creates nothing', dbRecs().length === 0 && (await rowText('inv-price')).trim() === '—');
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-price').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await row.locator('[data-f="merchant"]').fill('iHerb'); await row.locator('[data-f="merchant"]').press('Enter');
  await page.waitForFunction(() => !document.querySelector('#pr-body tr').dataset.draft);
  check('The first thing typed creates the record, and it is the one in use (first record)', (await row.locator('.pr-radio').isChecked()) && dbRecs().length === 1 && dbRecs()[0].merchant === 'iHerb' && dbRecs()[0].bottle_size === 100 && dbSel() === dbRecs()[0].id, JSON.stringify(dbRecs()));
  await row.locator('[data-f="price"]').fill('100'); await row.locator('[data-f="price"]').press('Enter');
  check('Price is formatted as money', (await row.locator('[data-f="price"]').inputValue()) === '100.00');
  await row.locator('[data-f="autoship_rate"]').fill('5'); await row.locator('[data-f="autoship_rate"]').press('Enter');
  check('Autoship % of 5 on $100 gives an Autoship $ of 95.00', (await row.locator('[data-f="autoship_price"]').inputValue()) === '95.00');
  await row.locator('[data-f="autoship_price"]').fill('92.10'); await row.locator('[data-f="autoship_price"]').press('Enter');
  check('Setting Autoship $ to 92.10 makes Autoship % 7.9', (await row.locator('[data-f="autoship_rate"]').inputValue()) === '7.9', await row.locator('[data-f="autoship_rate"]').inputValue());
  await page.waitForTimeout(300);
  let rec = dbRecs()[0];
  check('...and it is all saved', rec.merchant === 'iHerb' && rec.price === 100 && near(rec.autoship_price, 92.1) && near(rec.autoship_rate, 7.9) && rec.bottle_size === 100 && rec.pack_count === null, JSON.stringify(rec));
  check('Unit Price = lowest price / (Bottle Size x Pack Count): 92.10 / 100 = $0.9210; Monthly = x Dose 2 x 30 = $55.26', (await row.locator('.pr-unit').textContent()) === '$0.9210' && (await row.locator('.pr-monthly').textContent()) === '$55.26', await row.locator('.pr-monthly').textContent());
  await row.locator('[data-f="pack_count"]').fill('3'); await row.locator('[data-f="pack_count"]').press('Enter');
  check('A Pack Count of 3 spreads it over 300 doses: $0.3070 each, $18.42 a month', (await row.locator('.pr-unit').textContent()) === '$0.3070' && (await row.locator('.pr-monthly').textContent()) === '$18.42', await row.locator('.pr-monthly').textContent());
  await row.locator('[data-f="price"]').fill('200'); await row.locator('[data-f="price"]').press('Enter');
  check('Changing Price keeps the Autoship % and re-prices the Autoship $ (7.9% off $200 = 184.20)', (await row.locator('[data-f="autoship_price"]').inputValue()) === '184.20' && (await row.locator('[data-f="autoship_rate"]').inputValue()) === '7.9');
  await row.locator('[data-f="price"]').fill('100'); await row.locator('[data-f="price"]').press('Enter');
  await row.locator('[data-f="autoship_rate"]').fill(''); await row.locator('[data-f="autoship_rate"]').press('Enter');
  check('Clearing Autoship % leaves the Autoship $ for manual entry', (await row.locator('[data-f="autoship_price"]').inputValue()) === '92.10' && (await row.locator('[data-f="autoship_rate"]').inputValue()) === '');
  // the lowest of Price / Autoship Price is used: an autoship price ABOVE the price is ignored
  await row.locator('[data-f="autoship_price"]').fill('150'); await row.locator('[data-f="autoship_price"]').press('Enter');
  await page.waitForTimeout(200);
  check('The lowest price is the basis: an Autoship $ above the Price does not raise the cost ($100 / 300 = $0.3333)', (await row.locator('.pr-unit').textContent()) === '$0.3333', await row.locator('.pr-unit').textContent());
  await row.locator('[data-f="autoship_price"]').fill('92.10'); await row.locator('[data-f="autoship_price"]').press('Enter');
  // a second record, picked instead
  await page.locator('#pr-add').click();
  await page.waitForFunction(() => document.querySelectorAll('#pr-body tr').length === 2);
  const row2 = page.locator('#pr-body tr').nth(1);
  check('A second record does not take over the selection', (await row.locator('.pr-radio').isChecked()) && !(await row2.locator('.pr-radio').isChecked()));
  await row2.locator('[data-f="merchant"]').fill('Amazon'); await row2.locator('[data-f="merchant"]').press('Enter');
  await row2.locator('[data-f="price"]').fill('50'); await row2.locator('[data-f="price"]').press('Enter');
  await page.keyboard.press('Escape');
  check('Escape closes the price window and leaves Inventory open', !(await page.locator('#price-overlay').isVisible()) && (await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
  check('The Price column shows the record in use (merchant and its lowest price) and Monthly Cost its cost', (await rowText('inv-price')).trim() === 'iHerb · $92.10' && (await rowText('inv-monthly')).trim() === '$18.42', (await rowText('inv-price')) + ' | ' + (await rowText('inv-monthly')));
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.locator('#pr-body tr').nth(1).locator('.pr-radio').click();
  await page.waitForTimeout(300);
  check('Picking the other record switches the item to it (saved on the item)', (await rowText('inv-price')).trim() === 'Amazon · $50.00' && (await rowText('inv-monthly')).trim() === '$30.00' && dbSel() === dbRecs()[1].id, (await rowText('inv-price')) + ' | ' + (await rowText('inv-monthly')) + ' | ' + dbSel());
  await page.locator('#pr-body tr').nth(1).locator('.pr-radio').click();
  await page.waitForTimeout(300);
  check('Clicking the ticked record again un-picks it (dashes; nothing selected)', (await rowText('inv-price')).trim() === '2 records' && (await rowText('inv-monthly')).trim() === '—' && dbSel() === null, (await rowText('inv-price')) + ' | ' + dbSel());
  await page.locator('#pr-body tr').first().locator('.pr-radio').click();
  await page.locator('#pr-done').click();
  await page.waitForTimeout(300);
  // Monthly Cost follows Dose / Day
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-dose').click();
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-dose input').fill('4');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check('Monthly Cost follows Dose / Day (4 a day doubles it)', (await rowText('inv-monthly')).trim() === '$36.84', await rowText('inv-monthly'));
  // reload: everything comes back
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  check('After a reload the record in use and its Monthly Cost are still there', (await rowText('inv-price')).trim() === 'iHerb · $92.10' && (await rowText('inv-monthly')).trim() === '$36.84', (await rowText('inv-price')) + ' | ' + (await rowText('inv-monthly')));
  // delete a record
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-price').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.locator('#pr-body tr').first().locator('.pr-del').click();
  await page.waitForTimeout(400);
  check('Deleting the record in use removes it and the item goes back to none picked', (await page.locator('#pr-body tr').count()) === 1 && (await rowText('inv-price')).trim() === '1 record' && (await rowText('inv-monthly')).trim() === '—' && dbRecs().length === 1 && dbSel() === null, JSON.stringify(dbRecs().map((r) => r.merchant)));
  check('Price records: no page errors', errs.length === 0, JSON.stringify(errs));
  await ctx.close();
} finally {
  await browser.close(); server.close(); await turso.close();
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
