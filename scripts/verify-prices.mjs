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
import { smartWaits } from './test-idle.mjs';
import { startFakeTurso } from './fake-turso.mjs';
import * as priceRecords from '../functions/api/price-records.js';
import * as inventoryItems from '../functions/api/inventory-items.js';
import * as paymentStacks from '../functions/api/payment-stacks.js';
import * as stackLayers from '../functions/api/stack-layers.js';
import * as merchants from '../functions/api/merchants.js';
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
  // record Type
  const t1 = await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'Typed Co', price: 5, type: 'anyday' });
  const t2 = await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'Odd Co', price: 5, type: 'nonsense' });
  let typed = (await call(priceRecords, 'Get', 'item_id=' + zn.id)).body;
  check('A price record has a Type (annual_sale / off_cycle_sale / anyday), blank by default; anything else is stored as blank', typed.find((r) => r.id === t1.body.id).type === 'anyday' && typed.find((r) => r.id === t2.body.id).type === '' && typed.find((r) => r.id === c3.body.id).type === '', JSON.stringify(typed.map((r) => r.type)));
  await call(priceRecords, 'Patch', 'id=' + t2.body.id, { type: 'off_cycle_sale' });
  await call(priceRecords, 'Patch', 'id=' + t1.body.id, { type: 'bogus' });
  typed = (await call(priceRecords, 'Get', 'item_id=' + zn.id)).body;
  check('...and can be changed (or cleared) with PATCH', typed.find((r) => r.id === t2.body.id).type === 'off_cycle_sale' && typed.find((r) => r.id === t1.body.id).type === '');
  await call(priceRecords, 'Delete', 'id=' + t1.body.id); await call(priceRecords, 'Delete', 'id=' + t2.body.id);
  // Payment Stacks
  check('A stack needs a merchant', (await call(paymentStacks, 'Post', '', { layers: [] })).status === 400);
  const s1 = await call(paymentStacks, 'Post', '', { merchant: 'iHerb', layers: [{ name: 'Black Friday sale', percent: 10, affects_subtotal: 1 }, { name: 'loyalty', percent: 4, affects_subtotal: 0 }] });
  const s2 = await call(paymentStacks, 'Post', '', { merchant: 'Amazon' });
  check('POST creates a stack with its layers (returns the ids)', s1.body.ok && s1.body.id > 0 && s1.body.layer_ids.length === 2 && s2.body.id > s1.body.id, JSON.stringify([s1.body, s2.body]));
  let stacks = (await call(paymentStacks, 'Get')).body;
  const g1 = stacks.find((s) => s.id === s1.body.id);
  check('GET returns each stack with its layers, in order, flags as 0/1', g1.merchant === 'iHerb' && g1.layers.length === 2 && g1.layers[0].name === 'Black Friday sale' && g1.layers[0].percent === 10 && g1.layers[0].affects_subtotal === 1 && g1.layers[1].name === 'loyalty' && g1.layers[1].affects_subtotal === 0 && stacks.find((s) => s.id === s2.body.id).layers.length === 0, JSON.stringify(g1));
  check('?merchant= finds a merchant\'s stacks, ignoring case', (await call(paymentStacks, 'Get', 'merchant=IHERB')).body.length === 1 && (await call(paymentStacks, 'Get', 'merchant=nobody')).body.length === 0);
  const l3 = await call(stackLayers, 'Post', '', { stack_id: s1.body.id, name: 'card', percent: 3, affects_subtotal: 0 });
  check('A layer can be added to a stack', l3.body.ok && l3.body.sort_order === 3 && (await call(paymentStacks, 'Get')).body.find((s) => s.id === s1.body.id).layers.length === 3);
  check('A layer needs a stack_id', (await call(stackLayers, 'Post', '', { name: 'x' })).status === 400);
  await call(stackLayers, 'Patch', 'id=' + l3.body.id, { name: 'card 3', percent: 2.5, affects_subtotal: 1 });
  const pl = (await call(paymentStacks, 'Get')).body.find((s) => s.id === s1.body.id).layers.find((l) => l.id === l3.body.id);
  check('...changed (name, %, flag) with PATCH', pl.name === 'card 3' && pl.percent === 2.5 && pl.affects_subtotal === 1, JSON.stringify(pl));
  await call(stackLayers, 'Delete', 'id=' + l3.body.id);
  check('...and deleted', (await call(paymentStacks, 'Get')).body.find((s) => s.id === s1.body.id).layers.length === 2);
  const rec3 = await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'iHerb', price: 10 });
  await call(priceRecords, 'Patch', 'id=' + rec3.body.id, { payment_stack_id: s1.body.id });
  check('A price record points at a stack (payment_stack_id)', (await call(priceRecords, 'Get')).body.find((r) => r.id === rec3.body.id).payment_stack_id === s1.body.id);
  await call(paymentStacks, 'Patch', 'id=' + s2.body.id, { merchant: 'Amazon US' });
  check('A stack can be moved to another merchant name', (await call(paymentStacks, 'Get', 'merchant=amazon us')).body.length === 1);
  await call(paymentStacks, 'Delete', 'id=' + s1.body.id);
  check('Deleting a stack deletes its layers and un-attaches it from price records', (await call(paymentStacks, 'Get')).body.every((s) => s.id !== s1.body.id) && (await call(priceRecords, 'Get')).body.find((r) => r.id === rec3.body.id).payment_stack_id === null && turso.db.prepare('SELECT COUNT(*) c FROM stack_layers WHERE stack_id = ?').get(s1.body.id).c === 0);
  // a stack's Month
  const sm = await call(paymentStacks, 'Post', '', { merchant: 'Month Co', month: 'Black Friday', layers: [{ name: 'bf', percent: 20 }] });
  const sm2 = await call(paymentStacks, 'Post', '', { merchant: 'Month Co', layers: [{ name: 'plain', percent: 5 }] });
  let sms = (await call(paymentStacks, 'Get', 'merchant=month co')).body;
  check('A stack can be associated with a Month ("Black Friday", "Prime Day", a calendar month); none by default', sms.find((s) => s.id === sm.body.id).month === 'Black Friday' && sms.find((s) => s.id === sm2.body.id).month === '', JSON.stringify(sms.map((s) => s.month)));
  await call(paymentStacks, 'Patch', 'id=' + sm2.body.id, { month: 'Prime Day' });
  await call(paymentStacks, 'Patch', 'id=' + sm.body.id, { month: '' });
  sms = (await call(paymentStacks, 'Get', 'merchant=month co')).body;
  check('...changed (or cleared) with PATCH, which no longer needs a merchant', sms.find((s) => s.id === sm2.body.id).month === 'Prime Day' && sms.find((s) => s.id === sm.body.id).month === '' && (await call(paymentStacks, 'Patch', 'id=' + sm.body.id, {})).status === 400);
  await call(paymentStacks, 'Delete', 'id=' + sm.body.id); await call(paymentStacks, 'Delete', 'id=' + sm2.body.id);
  // a layer's Excluded Brands (the Brand names it does not apply to), and a price record's Brand
  const sx = await call(paymentStacks, 'Post', '', { merchant: 'Excl Co', layers: [{ name: 'code', percent: 10, excluded_brands: [' Acme ', 'acme', 'Zeta Labs', '', 7] }, { name: 'plain', percent: 5 }] });
  let sxl = (await call(paymentStacks, 'Get', 'merchant=excl co')).body[0].layers;
  check('A layer has Excluded Brands: names, stored cleaned (trimmed, blanks dropped, each once whatever the case); none by default', JSON.stringify(sxl.map((l) => l.excluded_brands)) === '[["Acme","Zeta Labs","7"],[]]', JSON.stringify(sxl.map((l) => l.excluded_brands)));
  await call(stackLayers, 'Patch', 'id=' + sxl[1].id, { excluded_brands: ['Now'] });
  const sxn = await call(stackLayers, 'Post', '', { stack_id: sx.body.id, name: 'third', percent: 1, excluded_brands: ['B1', 'b2'] });
  sxl = (await call(paymentStacks, 'Get', 'merchant=excl co')).body[0].layers;
  check('...and can be changed with PATCH, or given when a layer is added', JSON.stringify(sxl.map((l) => l.excluded_brands)) === '[["Acme","Zeta Labs","7"],["Now"],["B1","b2"]]', JSON.stringify(sxl.map((l) => l.excluded_brands)));
  // Excluded Brands are shared by every layer of the same Merchant + Name + % (across that merchant's stacks)
  {
    const mk = async (merchant, layers) => (await call(paymentStacks, 'Post', '', { merchant, layers })).body;
    const sharedAtStart = turso.db.prepare('SELECT count(*) c FROM layer_exclusions').get().c;
    const sA = await mk('Share Co', [{ name: 'GOLDUS code', percent: 10, excluded_brands: ['Solgar'] }, { name: 'loyalty', percent: 3 }]);
    const sB = await mk('share co', [{ name: 'goldus CODE', percent: 10 }]);
    const sOdd = await mk('Share Co', [{ name: 'GOLDUS code', percent: 12 }]);
    const sOther = await mk('Other Co', [{ name: 'GOLDUS code', percent: 10 }]);
    const exOf = async (merchant) => Object.fromEntries((await call(paymentStacks, 'Get', 'merchant=' + encodeURIComponent(merchant))).body.flatMap((s) => s.layers.map((l) => [l.id, l.excluded_brands])));
    let ex = await exOf('Share Co');
    check('Excluded Brands entered before sharing existed are merged across the same Merchant + Name + % (a layer with its own list shares it)', JSON.stringify(ex[sB.layer_ids[0]]) === '["Solgar"]' && JSON.stringify(ex[sA.layer_ids[0]]) === '["Solgar"]', JSON.stringify(ex));
    check('...but not a different % (12%), a different name, or another merchant', JSON.stringify(ex[sOdd.layer_ids[0]]) === '[]' && JSON.stringify(ex[sA.layer_ids[1]]) === '[]' && JSON.stringify((await exOf('Other Co'))[sOther.layer_ids[0]]) === '[]');
    const pr = await call(stackLayers, 'Patch', 'id=' + sB.layer_ids[0], { excluded_brands: ['Now Foods', 'Solgar'] });
    ex = await exOf('Share Co');
    check('Changing them on one layer changes them on every layer sharing its Merchant + Name + % (and the answer says which)', JSON.stringify(ex[sA.layer_ids[0]]) === '["Now Foods","Solgar"]' && JSON.stringify(ex[sB.layer_ids[0]]) === '["Now Foods","Solgar"]' && JSON.stringify(ex[sOdd.layer_ids[0]]) === '[]' && JSON.stringify(pr.body.layers.map((l) => l.id).sort()) === JSON.stringify([sA.layer_ids[0], sB.layer_ids[0]].sort()), JSON.stringify([ex, pr.body.layers]));
    const sC = await mk('Share Co', []);
    const nl = await call(stackLayers, 'Post', '', { stack_id: sC.id, name: 'Goldus Code', percent: 10 });
    check('A new layer with that Merchant + Name + % has the list at once', JSON.stringify(nl.body.layers.find((l) => l.id === nl.body.id).excluded_brands) === '["Now Foods","Solgar"]', JSON.stringify(nl.body.layers));
    await call(stackLayers, 'Patch', 'id=' + sA.layer_ids[0], { excluded_brands: [] });
    ex = await exOf('Share Co');
    check('Emptying the list on one layer empties it for all of them (a stale list on another layer does not come back)', JSON.stringify(ex[sB.layer_ids[0]]) === '[]' && JSON.stringify(ex[nl.body.id]) === '[]', JSON.stringify(ex));
    await call(stackLayers, 'Patch', 'id=' + sB.layer_ids[0], { excluded_brands: ['Kept'] });
    await call(stackLayers, 'Patch', 'id=' + sA.layer_ids[0], { name: 'renamed code' });
    ex = await exOf('Share Co');
    check('Renaming a layer into one of its own keeps the list it had; the layers left behind keep theirs', JSON.stringify(ex[sA.layer_ids[0]]) === '["Kept"]' && JSON.stringify(ex[sB.layer_ids[0]]) === '["Kept"]', JSON.stringify(ex));
    await call(stackLayers, 'Patch', 'id=' + sA.layer_ids[0], { excluded_brands: ['Solo'] });
    check('...and a layer that is alone under its name has its own', JSON.stringify((await exOf('Share Co'))[sB.layer_ids[0]]) === '["Kept"]');
    const shared = () => turso.db.prepare('SELECT count(*) c FROM layer_exclusions').get().c;
    const before = shared();
    await call(stackLayers, 'Delete', 'id=' + sA.layer_ids[0]);
    check('A list nobody uses any more (its last layer is deleted) is dropped', shared() === before - 1, before + ' -> ' + shared());
    for (const s of [sA, sB, sC, sOdd, sOther]) await call(paymentStacks, 'Delete', 'id=' + s.id);
    check('...and so are those of deleted stacks', shared() === sharedAtStart, shared() + ' vs ' + sharedAtStart);
  }
  const bi = await call(priceRecords, 'Post', '', { item_id: 1, merchant: 'M', brand: '  Acme ' });
  const bj = await call(priceRecords, 'Get', 'item_id=1');
  check('A price record has a Brand (trimmed; blank by default), changed with PATCH', bj.body.find((r) => r.id === bi.body.id).brand === 'Acme' && (await call(priceRecords, 'Patch', 'id=' + bi.body.id, { brand: 'Zeta' })).status === 200 && (await call(priceRecords, 'Get', 'item_id=1')).body.find((r) => r.id === bi.body.id).brand === 'Zeta');
  await call(priceRecords, 'Delete', 'id=' + bi.body.id);
  await call(paymentStacks, 'Delete', 'id=' + sx.body.id);
  await call(paymentStacks, 'Delete', 'id=' + s2.body.id);
  await call(priceRecords, 'Delete', 'id=' + rec3.body.id);
  await call(priceRecords, 'Delete', 'id=' + c3.body.id);
  turso.db.exec('DELETE FROM inventory_items');
}

// ── the Merchants API ──
{
  await call(inventoryItems, 'Post', '', { name: 'Merch Probe', bottle_size: 10, daily_dose: 1 });
  const om = (await call(inventoryItems, 'Get')).body.find((i) => i.name === 'Merch Probe');
  check('GET /api/merchants starts empty (and creates the table)', (await call(merchants, 'Get')).body.length === 0);
  await call(priceRecords, 'Post', '', { item_id: om.id, merchant: 'iHerb', price: 5 });
  await call(priceRecords, 'Post', '', { item_id: om.id, merchant: 'IHERB ', price: 6 });
  await call(paymentStacks, 'Post', '', { merchant: 'Vitacost', layers: [] });
  let ms = (await call(merchants, 'Get')).body;
  check('The list fills itself from the merchants on Price Records and Payment Stacks (a name once, case and spaces ignored), A-Z', ms.map((m) => m.name).join('|') === 'iHerb|Vitacost', JSON.stringify(ms));
  const ih = ms.find((m) => m.name === 'iHerb'), vc = ms.find((m) => m.name === 'Vitacost');
  check('...with how many records / stacks use each name, and a blank Lead Time and Notes', ih.records === 2 && ih.stacks === 0 && vc.records === 0 && vc.stacks === 1 && ih.lead_time === '' && ih.notes === '', JSON.stringify(ms));
  const add = await call(merchants, 'Post', '', { name: 'Amazon', lead_time: '1 – 2', notes: 'Prime: free over $35' });
  check('POST adds a merchant (with Lead Time and Notes); a range is stored as 1-2', add.body.ok && add.body.created === true && add.body.id > 0 && add.body.lead_time === '1-2' && add.body.notes === 'Prime: free over $35', JSON.stringify(add.body));
  const again = await call(merchants, 'Post', '', { name: ' amazon', lead_time: '9', notes: 'x' });
  check('POSTing a name that is there already (case ignored) changes nothing and returns the existing entry', again.body.created === false && again.body.id === add.body.id && again.body.lead_time === '1-2' && again.body.notes === 'Prime: free over $35' && (await call(merchants, 'Get')).body.length === 3, JSON.stringify(again.body));
  check('A merchant needs a name', (await call(merchants, 'Post', '', { name: '  ' })).status === 400);
  check('Lead Time must be days: "abc" and "3 weeks" are refused', (await call(merchants, 'Post', '', { name: 'Bad', lead_time: 'abc' })).status === 400 && (await call(merchants, 'Post', '', { name: 'Bad', lead_time: '3 weeks' })).status === 400 && (await call(merchants, 'Get')).body.length === 3);
  check('PATCH changes Lead Time and Notes (a backwards range is put right: 5-2 -> 2-5)', (await call(merchants, 'Patch', 'id=' + ih.id, { lead_time: '5-2', notes: 'Ships from CA' })).body.ok);
  ms = (await call(merchants, 'Get')).body;
  check('...and they are read back', ms.find((m) => m.name === 'iHerb').lead_time === '2-5' && ms.find((m) => m.name === 'iHerb').notes === 'Ships from CA', JSON.stringify(ms));
  check('PATCH refuses a Lead Time that is not days', (await call(merchants, 'Patch', 'id=' + ih.id, { lead_time: 'soon' })).status === 400 && (await call(merchants, 'Patch', 'id=' + ih.id, {})).status === 400);
  check('A merchant still used by a Price Record or Payment Stack cannot be deleted (409)', (await call(merchants, 'Delete', 'id=' + ih.id)).status === 409 && (await call(merchants, 'Delete', 'id=' + vc.id)).status === 409 && (await call(merchants, 'Get')).body.length === 3);
  check('An unused one can', (await call(merchants, 'Delete', 'id=' + add.body.id)).body.ok && (await call(merchants, 'Get')).body.map((m) => m.name).join('|') === 'iHerb|Vitacost');
  check('A name that a Payment Stack uses is refused even with clear=1 (the list would refill from the stack; its layers are not a side effect)', (await call(merchants, 'Delete', 'id=' + vc.id + '&clear=1')).status === 409 && (await call(merchants, 'Get')).body.length === 2);
  const recs = () => turso.db.prepare('SELECT merchant, price FROM price_records ORDER BY id').all().map((r) => ({ ...r }));
  check('A name on Price Records is refused without clear=1, and nothing changes', (await call(merchants, 'Delete', 'id=' + ih.id)).status === 409 && JSON.stringify(recs()) === JSON.stringify([{ merchant: 'iHerb', price: 5 }, { merchant: 'IHERB ', price: 6 }]), JSON.stringify(recs()));
  const gone = await call(merchants, 'Delete', 'id=' + ih.id + '&clear=1');
  check('With clear=1 it is removed from the list AND cleared from every price record that used it (any capitals / spaces); the prices stay', gone.body.ok && gone.body.cleared === 2 && (await call(merchants, 'Get')).body.map((m) => m.name).join('|') === 'Vitacost' && JSON.stringify(recs()) === JSON.stringify([{ merchant: '', price: 5 }, { merchant: '', price: 6 }]), JSON.stringify([gone.body, recs()]));
  check('...and it does not come back (nothing names it any more)', (await call(merchants, 'Get')).body.length === 1);
  turso.db.exec('DELETE FROM merchants; DELETE FROM payment_stacks; DELETE FROM price_records; DELETE FROM inventory_items');
}

// ── the page ──
const ROUTES = {
  '/api/inventory-items': inventoryItems, '/api/price-records': priceRecords, '/api/payment-stacks': paymentStacks, '/api/stack-layers': stackLayers, '/api/merchants': merchants, '/api/meta': meta,
};
const orderWrites = []; // (the bodies of what the board saved to /api/orders)
let layerDelayMs = 0; // (a test can slow the saving of stack layers down, to see the spinner)
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const chunks = []; for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const json = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (url.pathname === '/api/orders' && req.method !== 'GET') orderWrites.push(buf.toString());
    if (url.pathname === '/api/orders') return json(req.method === 'GET' ? ORDERS : { ok: true, updated_at: 'p', prev_updated_at: 'p' });
    if (url.pathname === '/api/inventory') return json(req.method === 'GET' ? [] : { ok: true });
    if (url.pathname === '/api/board-settings') return json({ pinnedMerchants: [], dismissedWarnings: [], merchantShorthand: [] });
    if (ROUTES[url.pathname]) {
      const h = ROUTES[url.pathname]['onRequest' + req.method[0] + req.method.slice(1).toLowerCase()];
      if (!h) { res.writeHead(405); res.end(); return; }
      if (layerDelayMs && url.pathname === '/api/stack-layers' && req.method === 'PATCH') await new Promise((r) => setTimeout(r, layerDelayMs));
      const r = await h({ env, request: { url: 'http://localhost' + req.url, json: async () => JSON.parse(buf.toString('utf8') || '{}') }, params: {} });
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text()); return;
    }
    if (url.pathname.startsWith('/api/')) return json({});
    let p = decodeURIComponent(url.pathname); if (p === '/') p = '/' + (process.env.APP_FILE || 'index.html'); // (APP_FILE=archive/index.single-file.html runs the suite against the archived single-file app)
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
  orders: [
    { order_id: 'o1', month: MON[d.getMonth()], year: d.getFullYear(), merchant: 'Alpha', position: 1, status: 'Staged', notes: null },
    { order_id: 'o2', month: MON[d.getMonth()], year: d.getFullYear(), merchant: 'Amazon', position: 2, status: 'Staged', notes: null },
  ],
  items: [
    { order_item_id: 'i1', order_id: 'o1', month: MON[d.getMonth()], year: d.getFullYear(), block_position: 1, item_position: 1, supplement: 'Omega 3', price_per_bottle: 10, order_qty_bottles: 1, include_in_total: true, notes: null },
    { order_item_id: 'i2', order_id: 'o2', month: MON[d.getMonth()], year: d.getFullYear(), block_position: 2, item_position: 1, supplement: 'Filler', price_per_bottle: 5, order_qty_bottles: 1, include_in_total: true, notes: null },
  ],
};
await call(inventoryItems, 'Post', '', { name: 'Omega 3', bottle_size: 100, daily_dose: 2 });
const itemId = (await call(inventoryItems, 'Get')).body[0].id;

const browser = await chromium.launch();
smartWaits(browser); // (page.waitForTimeout(ms) = up to ms; see test-idle.mjs)
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => { errs.push(String(e)); console.log('PAGEERR ' + String(e.stack).split(String.fromCharCode(10)).slice(0, 4).join(' | ')); });
  const openInv = async () => { await page.locator('#inv-search-link').click(); await page.waitForSelector('#inv-modal-ov.open'); await page.waitForSelector('#inv-body tr[data-key]', { timeout: 15000 }); await page.waitForTimeout(300); };
  const rowText = (cls) => page.locator('#inv-body tr[data-key="omega 3"] .' + cls).first().evaluate((td) => (td.querySelector('.inv-cv') || td).textContent);
  const dbRecs = () => turso.db.prepare('SELECT * FROM price_records WHERE item_id = ? ORDER BY id').all(itemId).map((r) => ({ ...r }));
  const dbSel = () => turso.db.prepare('SELECT price_record_id p FROM inventory_items WHERE id = ?').get(itemId).p;
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const heads = await page.evaluate(() => [...document.querySelectorAll('#inv-table thead th')].map((t) => t.textContent.trim()));
  const iAny = heads.indexOf('Anyday');
  check('Inventory has an "Optimal Cost" column right after Anyday (and no separate Price column)', iAny > 0 && heads[iAny + 1] === 'Optimal Cost' && !heads.includes('Price'), JSON.stringify(heads));
  const tip = () => page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').getAttribute('title');
  check('...followed by "Off-Cycle Cost" and "Max Cost"; there is no Sale Savings column any more', heads[iAny + 2] === 'Off-Cycle Cost' && heads[iAny + 3] === 'Max Cost' && !heads.includes('Sale Savings'), JSON.stringify(heads));
  check('An item with no price records shows a dash', (await rowText('inv-monthly')).trim() === '—' && (await tip()) === 'Click to manage price records');
  // open the window, add a record
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  check('Clicking the Price cell opens the Price Records window for that item', (await page.locator('#pr-item').textContent()) === 'Omega 3');
  const row = page.locator('#pr-body tr').first();
  await page.waitForTimeout(150);
  check('With no records yet it opens on a blank row, ready to type in (focused, Bottle Size filled in), nothing saved yet', (await page.locator('#pr-body tr').count()) === 1 && (await row.getAttribute('data-draft')) === '1' && (await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('pr-brand'))) && (await row.locator('[data-f="bottle_size"]').inputValue()) === '100' && dbRecs().length === 0);
  await page.locator('#pr-done').click();
  await page.waitForTimeout(200);
  check('Closing it untouched creates nothing', dbRecs().length === 0 && (await rowText('inv-monthly')).trim() === '—');
  // (opened, and a field clicked into straight away -- within the 40 ms before the window picks its own field to focus)
  await page.evaluate(() => { document.querySelector('#inv-body tr[data-key="omega 3"] .inv-monthly').click(); document.querySelector('#pr-body [data-f="merchant"]').focus(); });
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(150);
  check('Price Records window: a field clicked into right after it opens keeps focus (the window does not pull it back to Brand)', await page.evaluate(() => document.activeElement && document.activeElement.dataset.f === 'merchant'));
  await row.locator('[data-f="merchant"]').fill('iHerb'); await row.locator('[data-f="merchant"]').press('Enter');
  await page.waitForFunction(() => !document.querySelector('#pr-body tr').dataset.draft);
  // (the row stops being a draft when the record is created; the merchant itself is saved right after -- wait for it to be in the database)
  for (let i = 0; i < 100 && !(dbRecs().length === 1 && dbRecs()[0].merchant === 'iHerb'); i++) await page.waitForTimeout(50);
  check('The first thing typed creates the record', dbRecs().length === 1 && dbRecs()[0].merchant === 'iHerb' && dbRecs()[0].bottle_size === 100, JSON.stringify(dbRecs()));
  await row.locator('[data-f="price"]').fill('100'); await row.locator('[data-f="price"]').press('Enter');
  check('Price is formatted as money', (await row.locator('[data-f="price"]').inputValue()) === '100.00');
  await row.locator('[data-f="autoship_rate"]').fill('5'); await row.locator('[data-f="autoship_rate"]').press('Enter');
  check('Autoship % of 5 on $100 gives an Autoship $ of 95.00', (await row.locator('[data-f="autoship_price"]').inputValue()) === '95.00');
  await row.locator('[data-f="autoship_price"]').fill('92.10'); await row.locator('[data-f="autoship_price"]').press('Enter');
  check('Setting Autoship $ to 92.10 makes Autoship % 7.9', (await row.locator('[data-f="autoship_rate"]').inputValue()) === '7.9', await row.locator('[data-f="autoship_rate"]').inputValue());
  await page.waitForTimeout(300);
  let rec = dbRecs()[0];
  check('% Off (read-only) shows the Autoship %: 7.9%', (await row.locator('.pr-off').textContent()) === '7.9%' && !(await row.locator('.pr-off').evaluate((e) => e.querySelector('input'))), await row.locator('.pr-off').textContent());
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
  check('(no "Use" toggle any more: each record row starts with its Brand, then its Merchant)', (await page.locator('#pr-body tr .pr-radio').count()) === 0 && (await row.locator('td').first().locator('.pr-brand').count()) === 1 && (await row.locator('td').nth(1).locator('.pr-merchant').count()) === 1);
  await row2.locator('[data-f="merchant"]').fill('Amazon'); await row2.locator('[data-f="merchant"]').press('Enter');
  await row2.locator('[data-f="price"]').fill('50'); await row2.locator('[data-f="price"]').press('Enter');
  await page.keyboard.press('Escape');
  check('Escape closes the price window and leaves Inventory open', !(await page.locator('#price-overlay').isVisible()) && (await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
  check('Monthly Cost shows the cost of the record in use, and its hover text says which record', (await rowText('inv-monthly')).trim() === '$18.42' && (await tip()).startsWith('iHerb') && (await tip()).includes('autoship $92.10'), (await rowText('inv-monthly')) + ' | ' + (await tip()));
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  // (Price Records are kept in Type order, so a row is found by its Merchant)
  const rowOf = async (m) => { const i = await page.locator('#pr-body tr .pr-merchant').evaluateAll((is, m) => is.findIndex((x) => x.value === m), m); return page.locator('#pr-body tr').nth(i); };
  // Type decides what is used: the cheapest typed record gives Monthly Cost, the dearest the Max Cost (only when it is more)
  check('Untyped records fall back to all of them: Monthly Cost is the cheapest ($18.42 iHerb), and there is no Max Cost yet', (await rowText('inv-monthly')).trim() === '$18.42' && (await page.locator('#inv-body tr[data-key="omega 3"] .inv-maxcost').textContent()).trim() === '');
  await (await rowOf('iHerb')).locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Annual Sale' }).click();
  await page.waitForTimeout(250);
  await (await rowOf('Amazon')).locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Off-Cycle' }).click();
  await page.waitForTimeout(350);
  const maxCell = page.locator('#inv-body tr[data-key="omega 3"] .inv-maxcost .inv-cv'), offCell = page.locator('#inv-body tr[data-key="omega 3"] .inv-offcost .inv-cv'), optSv = page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly .inv-sv'), offSv = page.locator('#inv-body tr[data-key="omega 3"] .inv-offcost .inv-sv');
  check('With both typed (iHerb Annual Sale, Amazon Off-Cycle): Optimal $18.42 with -$11.58 inside it (Optimal - Off-Cycle), Off-Cycle Cost $30.00 (equal to Max, so no saving inside it), Max Cost $30.00', (await rowText('inv-monthly')).trim() === '$18.42' && (await optSv.textContent()).trim() === '-$11.58' && (await offCell.textContent()).trim() === '$30.00' && (await offSv.count()) === 0 && (await maxCell.textContent()).trim() === '$30.00', (await optSv.textContent()) + ' ' + (await offCell.textContent()));
  // ── Up / Down move to the cell above / below ──
  const where = () => page.evaluate(() => { const a = document.activeElement; const tr = a && a.closest && a.closest('#pr-body tr'); return tr ? { row: [...tr.parentElement.children].indexOf(tr), col: a.closest('td').cellIndex, sel: a.tagName === 'INPUT' ? a.selectionStart === 0 && a.selectionEnd === a.value.length : null } : null; });
  await page.locator('#pr-body tr').first().locator('[data-f="price"]').focus();
  await page.keyboard.press('ArrowDown');
  const dn = await where();
  check('Down moves to the cell below (Price of the next record), its text selected', dn && dn.row === 1 && dn.col === 3 && dn.sel === true, JSON.stringify(dn));
  await page.keyboard.press('ArrowUp');
  const up = await where();
  check('Up moves back to the cell above', up && up.row === 0 && up.col === 3, JSON.stringify(up));
  await page.keyboard.press('ArrowUp');
  check('Up on the first record stays put (nothing above)', (await where()).row === 0);
  await page.locator('#pr-body tr').first().locator('.pr-type-btn').focus();
  await page.keyboard.press('ArrowDown');
  const dnBtn = await where();
  check('Down on the Type picker goes to the next record Type picker without opening a menu', dnBtn && dnBtn.row === 1 && dnBtn.col === 2 && (await page.locator('.pr-stack-menu').count()) === 0, JSON.stringify(dnBtn));
  await page.locator('#pr-body tr').first().locator('[data-f="merchant"]').focus();
  await page.keyboard.press('ArrowDown');
  const dnM = await where();
  check('...and the same for Merchant (a field with suggestions)', dnM && dnM.row === 1 && dnM.col === 1, JSON.stringify(dnM));
  // a dearer Anyday record: Off-Cycle now also shows its saving against Max
  await page.locator('#pr-add').click();
  await page.waitForFunction(() => document.querySelectorAll('#pr-body tr').length === 3);
  const row3 = page.locator('#pr-body tr').nth(2);
  await row3.locator('[data-f="merchant"]').fill('Walmart'); await row3.locator('[data-f="merchant"]').press('Enter');
  await row3.locator('[data-f="price"]').fill('90'); await row3.locator('[data-f="price"]').press('Enter');
  await row3.locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Anyday' }).click();
  await page.waitForTimeout(350);
  const maxNow = (await maxCell.textContent()).trim();
  check('With a dearer Anyday record: Max Cost rises above Off-Cycle, Off-Cycle Cost ($30.00) shows Off-Cycle - Max inside it, Optimal still shows Optimal - Off-Cycle (-$11.58)', maxNow !== '$30.00' && (await offCell.textContent()).trim() === '$30.00' && (await offSv.textContent()).trim() === '-$' + (parseFloat(maxNow.replace('$', '')) - 30).toFixed(2) && (await optSv.textContent()).trim() === '-$11.58', maxNow + ' | ' + (await offSv.count() ? await offSv.textContent() : '-'));
  // no Off-Cycle record: its cell is blank, and Optimal shows Optimal - Max
  await (await rowOf('Amazon')).locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'None' }).click();
  await page.waitForTimeout(350);
  check('Without an Off-Cycle record its cell is blank (no figure, no saving) and Optimal shows Optimal - Max instead', (await offCell.textContent()).trim() === '' && (await offSv.count()) === 0 && (await optSv.textContent()).trim() === '-$' + (parseFloat((await maxCell.textContent()).replace('$', '')) - 18.42).toFixed(2), (await optSv.count() ? await optSv.textContent() : '-'));
  // nothing but one typed record: no Max, so no saving anywhere
  await (await rowOf('Walmart')).locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'None' }).click();
  await page.waitForTimeout(350);
  check('With no Max Cost (only one typed record) there is no saving shown at all', (await optSv.count()) === 0 && (await offSv.count()) === 0 && (await maxCell.textContent()).trim() === '');
  // put the original Amazon Off-Cycle type back for the checks that follow
  await (await rowOf('Amazon')).locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Off-Cycle' }).click();
  await page.waitForTimeout(350);
  await (await rowOf('Walmart')).locator('.pr-del').click();
  await page.waitForTimeout(250);
  check('The header gains a Max total beside Optimal: the dearest where there is one ($30.00; Household unaffected)', (await page.locator('#inv-cost-max').textContent()) === '$30.00' && (await page.evaluate(() => [...document.querySelectorAll('.inv-metric-sub')].map((e) => e.textContent).join())) === 'Optimal,Max,Household', await page.locator('#inv-cost-max').textContent());
  // Enter inside a field only leaves it; Enter with nothing focused is Done
  await page.locator('#pr-body tr').first().locator('[data-f="price"]').focus();
  await page.keyboard.press('Enter');
  check('Enter inside a field leaves the field and keeps the window open', (await page.locator('#price-overlay').isVisible()) && (await page.evaluate(() => document.activeElement === document.body)));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('Enter again, with no field focused, does what Done does (closes the Price Records window, Inventory stays open)', !(await page.locator('#price-overlay').isVisible()) && (await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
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
  check('After a reload the record in use and its Monthly Cost are still there', (await tip()).startsWith('iHerb') && (await rowText('inv-monthly')).trim() === '$36.84', (await tip()) + ' | ' + (await rowText('inv-monthly')));
  // delete a record
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.locator('#pr-body tr').first().locator('.pr-del').click();
  await page.waitForTimeout(400);
  check('Deleting the cheapest record removes it; the other (Amazon, typed) now sets Monthly Cost ($60.00 at 4 a day), and with one left there is no Max Cost', (await page.locator('#pr-body tr').count()) === 1 && (await tip()).startsWith('Amazon') && (await rowText('inv-monthly')).trim() === '$60.00' && (await maxCell.textContent()).trim() === '' && dbRecs().length === 1, JSON.stringify(dbRecs().map((r) => r.merchant)));
  // ── Payment Stacks ──
  // the Amazon record (price 50) becomes $100; 10% sale (affects subtotal) + 4% loyalty (does not) -> 100 - 10 = 90, - 4% of 90 = 86.40
  await page.locator('#pr-done').click(); await page.waitForTimeout(250);
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(200); // (the window focuses its first field shortly after opening)
  const srow = page.locator('#pr-body tr').first();
  await srow.locator('[data-f="price"]').fill('100'); await srow.locator('[data-f="price"]').press('Enter');
  await page.waitForTimeout(250);
  const stackBtn = srow.locator('.pr-stack-btn');
  const fitAt = async (w) => { await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(250); return page.evaluate(() => { const m = document.querySelector('.pr-modal'), sc = document.querySelector('.pr-scroll'); return { modal: Math.round(m.getBoundingClientRect().width), over: sc.scrollWidth - sc.clientWidth, vw: innerWidth }; }); };
  const fit1600 = await fitAt(1600), fit1366 = await fitAt(1366), fit1100 = await fitAt(1100);
  await page.setViewportSize({ width: 1600, height: 900 });
  check('The Price Records window is as wide as its table needs (no sideways scrollbar at 1600 or 1366 wide)', fit1600.over <= 0 && fit1366.over <= 0 && fit1600.modal < fit1600.vw - 100 && fit1366.modal <= fit1366.vw - 24, JSON.stringify([fit1600, fit1366]));
  check('...and only once it has reached the width of the viewport does the table scroll (1100 wide: the window fills the screen)', fit1100.over > 0 && fit1100.modal >= fit1100.vw - 26, JSON.stringify(fit1100));
  check('A record has a Payment Stack picker (a custom dropdown, not the browser\'s); with no stacks it reads "+ New Stack"', (await stackBtn.textContent()).trim() === '+ New Stack' && (await stackBtn.isEnabled()) && (await srow.locator('select').count()) === 0);
  await stackBtn.click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(150);
  check('...and one click on it goes straight to making a stack: the stack window for that merchant on a blank layer, focused (no menu)', (await page.locator('.pr-stack-menu').count()) === 0 && (await page.locator('#st-merchant').textContent()) === 'Amazon' && (await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('st-pct'))) && (await page.locator('.st-card[data-draft]').count()) === 1 && turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === 0);
  const card = page.locator('.st-card').first();
  await card.locator('.st-name').first().fill('sale'); await card.locator('.st-name').first().press('Enter');
  await page.waitForFunction(() => !document.querySelector('.st-card').dataset.draft);
  await card.locator('.st-pct').first().fill('10'); await card.locator('.st-pct').first().press('Enter');
  await card.locator('.st-sub').first().check();
  await page.waitForTimeout(250);
  check('The first thing typed creates the stack and its first layer; later edits save', turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === 1 && (() => { const l = turso.db.prepare('SELECT * FROM stack_layers').all()[0]; return l.name === 'sale' && l.percent === 10 && l.affects_subtotal === 1; })());
  await card.locator('.st-addlayer').click();
  const lrow2 = card.locator('.st-row').nth(1);
  await lrow2.locator('.st-name').fill('loyalty'); await lrow2.locator('.st-name').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.st-row:not([data-draft])').length === 2);
  await lrow2.locator('.st-pct').fill('4'); await lrow2.locator('.st-pct').press('Enter');
  await page.waitForTimeout(250);
  check('"+ Layer" adds another (it starts unticked)', turso.db.prepare('SELECT COUNT(*) c FROM stack_layers').get().c === 2 && !(await lrow2.locator('.st-sub').isChecked()));
  check('A layer row reads % first, then its name', await card.locator('.st-row').first().evaluate((r) => { const k = [...r.querySelectorAll('input')]; return k[0].classList.contains('st-pct') && k[1].classList.contains('st-name'); }));
  const dragLayer = async (fromIdx, toIdx, after) => {
    const rows = card.locator('.st-row');
    const g = await rows.nth(fromIdx).locator('.st-grip').boundingBox();
    const t = await rows.nth(toIdx).boundingBox();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + 3, g.y + g.height / 2 + (after ? 8 : -8), { steps: 3 });
    await page.mouse.move(g.x + 20, after ? t.y + t.height - 4 : t.y + 4, { steps: 12 });
    await page.waitForTimeout(250);
    await page.mouse.up();
    await page.waitForTimeout(500);
  };
  const layerOrder = () => turso.db.prepare('SELECT name FROM stack_layers ORDER BY sort_order, id').all().map((r) => r.name).join(',');
  await dragLayer(1, 0, false);
  check('Dragging a layer by its grip re-orders it (the stack text and the saved order follow)', (await card.locator('.st-text').textContent()) === '13.6%: 4% loyalty + 10% sale' && layerOrder() === 'loyalty,sale' && (await card.locator('.st-name').first().inputValue()) === 'loyalty', (await card.locator('.st-text').textContent()) + ' | ' + layerOrder());
  await dragLayer(0, 1, true);
  check('...and back again', (await card.locator('.st-text').textContent()) === '13.6%: 10% sale + 4% loyalty' && layerOrder() === 'sale,loyalty', (await card.locator('.st-text').textContent()) + ' | ' + layerOrder());
  check('The stack reads as its layers joined with +', (await card.locator('.st-text').textContent()) === '13.6%: 10% sale + 4% loyalty', await card.locator('.st-text').textContent());
  await page.keyboard.press('Escape');
  check('Escape closes only the stack window', !(await page.locator('#stack-overlay').isVisible()) && (await page.locator('#price-overlay').isVisible()));
  check('A stack made from a record is picked for that record straight away (and shows the total % first)', (await stackBtn.textContent()).trim() === '13.6%: 10% sale + 4% loyalty' && dbRecs()[0].payment_stack_id != null && (await srow.locator('.pr-monthly').textContent()) === '$103.68');
  await stackBtn.click();
  const menuItems = await page.locator('.pr-stack-menu .pr-sm-item').allTextContents();
  const newItem = (await page.locator('.pr-stack-menu .pr-sm-new').textContent()).trim();
  check('The record\'s Payment Stack menu shows each line whole (no ellipsis)', await page.locator('.pr-stack-menu .pr-sm-text').evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth)));
  check('Its menu lists the stacks (no "None"), each with a pencil, and "+ New Stack" last', menuItems.length === 1 && menuItems[0].trim() === '13.6%: 10% sale + 4% loyalty' && (await page.locator('.pr-stack-menu .pr-sm-item .pr-sm-edit').count()) === 1 && newItem === '+ New Stack' && (await page.locator('.pr-stack-menu > *').last().evaluate((e) => e.classList.contains('pr-sm-new'))) && !(await page.locator('.pr-stack-menu').textContent()).includes('None'), JSON.stringify(menuItems));
  // keyboard: Up / Down highlight the rows (starting at the one in use), Enter picks the highlighted one
  const hiTxt = async () => (await page.locator('.pr-stack-menu .kb-hi').allTextContents()).map((s) => s.trim());
  await page.keyboard.press('ArrowDown');
  const hi1 = await hiTxt();
  await page.keyboard.press('ArrowDown');
  const hi2 = await hiTxt();
  await page.keyboard.press('ArrowDown');
  const hi3 = await hiTxt();
  await page.keyboard.press('ArrowUp');
  const hi4 = await hiTxt();
  check('Up / Down move a highlight through the stack menu (the stack in use, then + New Stack, wrapping round), the menu staying open', hi1.length === 1 && hi1[0].includes('13.6%') && hi2.length === 1 && hi2[0] === '+ New Stack' && hi3.length === 1 && hi3[0].includes('13.6%') && hi4.length === 1 && hi4[0] === '+ New Stack' && (await page.locator('.pr-stack-menu').count()) === 1, JSON.stringify([hi1, hi2, hi3, hi4]));
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('Enter on the highlighted stack in use lets it go (the way to have none): plain price again', (await stackBtn.textContent()).trim() === 'Select stack' && dbRecs()[0].payment_stack_id === null && (await srow.locator('.pr-monthly').textContent()) === '$120.00', await stackBtn.textContent());
  await stackBtn.focus();
  await page.keyboard.type('13.6');
  await page.waitForTimeout(300);
  check('Typing on the focused Payment Stack picker picks the best fit too ("13.6" -> the 13.6% stack)', (await stackBtn.textContent()).trim() === '13.6%: 10% sale + 4% loyalty' && dbRecs()[0].payment_stack_id != null && (await srow.locator('.pr-monthly').textContent()) === '$103.68');
  await page.waitForTimeout(1000);
  check('Picking it saves on the record; unit price is $86.40 / 100 = $0.8640 and Monthly = x dose 4 x 30 = $103.68', dbRecs()[0].payment_stack_id != null && (await srow.locator('.pr-unit').textContent()) === '$0.8640' && (await srow.locator('.pr-monthly').textContent()) === '$103.68', (await srow.locator('.pr-unit').textContent()) + ' ' + (await srow.locator('.pr-monthly').textContent()));
  check('% Off includes the stack\'s total: 13.6% from the stack alone', (await srow.locator('.pr-off').textContent()) === '13.6%', await srow.locator('.pr-off').textContent());
  await srow.locator('[data-f="autoship_rate"]').fill('10'); await srow.locator('[data-f="autoship_rate"]').press('Enter');
  await page.waitForTimeout(200);
  check('...and adds the Autoship % to it: 10% + 13.6% = 23.6%', (await srow.locator('.pr-off').textContent()) === '23.6%', await srow.locator('.pr-off').textContent());
  await srow.locator('[data-f="autoship_price"]').fill(''); await srow.locator('[data-f="autoship_price"]').press('Enter');
  await page.waitForTimeout(200);
  check('Clearing the autoship takes it back to the stack\'s 13.6%', (await srow.locator('.pr-off').textContent()) === '13.6%' && (await srow.locator('.pr-monthly').textContent()) === '$103.68');
  // "+ New Stack" (last in the menu) makes a second one -- the window shows just that new stack -- and it is picked for the record
  await stackBtn.click();
  await page.locator('.pr-stack-menu .pr-sm-new').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(150);
  check('"+ New Stack" in the menu opens the stack window on a blank new stack (the existing one is not shown)', (await page.locator('.st-card').count()) === 1 && (await page.locator('.st-card[data-draft]').count()) === 1);
  const c2 = page.locator('.st-card').first();
  await c2.locator('.st-name').first().fill('extra'); await c2.locator('.st-name').first().press('Enter');
  await page.waitForFunction(() => !document.querySelector('.st-card').dataset.draft);
  await c2.locator('.st-pct').first().fill('20'); await c2.locator('.st-pct').first().press('Enter');
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  check('...and is picked for the record straight away', (await stackBtn.textContent()).trim() === '20% extra' && turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === 2, await stackBtn.textContent());
  // the pencil edits THAT stack only
  await stackBtn.click();
  const rowsNow = await page.locator('.pr-stack-menu .pr-sm-item').allTextContents();
  await page.locator('.pr-stack-menu .pr-sm-item', { hasText: '20% extra' }).locator('.pr-sm-edit').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(150);
  check('The record\'s stack list is biggest total discount first (20% above 13.6%, though made later), and the pencil beside a stack opens the window on just that stack', rowsNow.length === 2 && rowsNow[0].startsWith('20% extra') && rowsNow[1].startsWith('13.6%:') && (await page.locator('.st-card').count()) === 1 && (await page.locator('.st-text').first().textContent()) === '20% extra', JSON.stringify(rowsNow));
  page.once('dialog', (d) => d.accept());
  await page.locator('.st-delstack').click();
  await page.waitForTimeout(400);
  check('Deleting it from there closes the window and the record goes back to no stack', !(await page.locator('#stack-overlay').isVisible()) && turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === 1 && dbRecs()[0].payment_stack_id === null && (await stackBtn.textContent()).trim() === 'Select stack');
  await stackBtn.click();
  await page.locator('.pr-stack-menu .pr-sm-item .pr-sm-text').click();
  await page.waitForTimeout(300);
  check('...and the first stack can be picked again from the menu', (await stackBtn.textContent()).trim() === '13.6%: 10% sale + 4% loyalty' && (await srow.locator('.pr-monthly').textContent()) === '$103.68');
  // the copy icon (right of the pencil): a new stack pre-filled from this one, picked for the record and opened to edit
  await stackBtn.click();
  check('Each stack in the menu has a copy icon to the right of its pencil', (await page.locator('.pr-stack-menu .pr-sm-item').first().evaluate((r) => { const k = [...r.querySelectorAll('button')]; return k.length === 2 && k[0].classList.contains('pr-sm-edit') && k[1].classList.contains('pr-sm-copy') && k[1].getBoundingClientRect().left >= k[0].getBoundingClientRect().right; })));
  const stacksBefore = turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c;
  await page.locator('.pr-stack-menu .pr-sm-item').first().locator('.pr-sm-copy').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const copyLayers = await page.locator('.st-row').evaluateAll((rows) => rows.map((r) => [r.querySelector('.st-pct').value, r.querySelector('.st-name').value, r.querySelector('.st-sub').checked]));
  check('Copy makes a new stack with the same merchant and layers, opened for editing', turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === stacksBefore + 1 && (await page.locator('.st-card').count()) === 1 && (await page.locator('.st-text').first().textContent()) === '13.6%: 10% sale + 4% loyalty' && JSON.stringify(copyLayers) === JSON.stringify([['10', 'sale', true], ['4', 'loyalty', false]]), JSON.stringify(copyLayers));
  check('...and it is picked for the record straight away', (await stackBtn.textContent()).trim() === '13.6%: 10% sale + 4% loyalty' && turso.db.prepare('SELECT COUNT(*) c FROM price_records WHERE payment_stack_id IN (SELECT id FROM payment_stacks ORDER BY id DESC LIMIT 1)').get().c >= 1);
  await page.locator('.st-pct').first().focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('12'); await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const tenOrTwelve = turso.db.prepare("SELECT percent p FROM stack_layers WHERE name = 'sale' ORDER BY id").all().map((r) => r.p).join(',');
  check('Editing the copy leaves the original alone (10 and 12)', tenOrTwelve === '10,12', tenOrTwelve);
  page.once('dialog', (d) => d.accept());
  await page.locator('.st-delstack').click();
  await page.waitForTimeout(400);
  await stackBtn.click();
  await page.locator('.pr-stack-menu .pr-sm-item .pr-sm-text').click();
  await page.waitForTimeout(300);
  check('(the copy is deleted again; the original is back in use)', turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === stacksBefore && (await stackBtn.textContent()).trim() === '13.6%: 10% sale + 4% loyalty');
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  check('Inventory shows the Monthly Cost on the net price, and the hover text names the stack', (await rowText('inv-monthly')).trim() === '$103.68' && (await tip()).includes('after 13.6%: 10% sale + 4% loyalty'), (await rowText('inv-monthly')) + ' | ' + (await tip()));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  check('...and after a reload', (await rowText('inv-monthly')).trim() === '$103.68' && (await tip()).startsWith('Amazon'), (await rowText('inv-monthly')) + ' | ' + (await tip()));
  // a stack belongs to a merchant: moving the record to another merchant lets go of it
  await page.locator('#inv-body tr[data-key="omega 3"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  const mrow = page.locator('#pr-body tr').first();
  await mrow.locator('[data-f="merchant"]').fill('Costco'); await mrow.locator('[data-f="merchant"]').press('Enter');
  await page.waitForTimeout(300);
  check('Changing the record\'s merchant lets go of the old merchant\'s stack (back to the plain price: $120.00)', dbRecs()[0].payment_stack_id === null && (await mrow.locator('.pr-stack-btn').textContent()).trim() === '+ New Stack' && (await mrow.locator('.pr-monthly').textContent()) === '$120.00', (await mrow.locator('.pr-monthly').textContent()));
  await mrow.locator('[data-f="merchant"]').fill('Amazon'); await mrow.locator('[data-f="merchant"]').press('Enter');
  await page.waitForTimeout(250);
  await mrow.locator('.pr-stack-btn').click();
  await page.locator('.pr-stack-menu .pr-sm-item .pr-sm-text').click();
  await page.waitForTimeout(250);
  // delete the stack from the editor (its pencil)
  await mrow.locator('.pr-stack-btn').click();
  await page.locator('.pr-stack-menu .pr-sm-item .pr-sm-edit').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  page.once('dialog', (d) => d.accept());
  await page.locator('.st-delstack').click();
  await page.waitForTimeout(400);
  check('Deleting a stack that a record uses puts that record back on the plain price', turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === 0 && dbRecs()[0].payment_stack_id === null && !(await page.locator('#stack-overlay').isVisible()) && (await mrow.locator('.pr-stack-btn').textContent()).trim() === '+ New Stack' && (await mrow.locator('.pr-monthly').textContent()) === '$120.00');
  await page.locator('#pr-done').click();
  // ── a new item's price starts as the subtotal of the price record it is costed from (when the record's merchant is the order's) ──
  await page.locator('#inv-modal-close').click();
  await page.waitForTimeout(400);
  // the Amazon record: a 3-pack for $300 with a 10% sale (subtotal) + 4% loyalty (after the subtotal): subtotal $270 = $90 a bottle
  const amzRec = dbRecs()[0];
  turso.db.prepare('UPDATE price_records SET price = 300, pack_count = 3 WHERE id = ?').run(amzRec.id);
  const stk = await call(paymentStacks, 'Post', '', { merchant: 'Amazon', layers: [{ name: 'sale', percent: 10, affects_subtotal: 1 }, { name: 'loyalty', percent: 4, affects_subtotal: 0 }] });
  await call(priceRecords, 'Patch', 'id=' + amzRec.id, { payment_stack_id: stk.body.id });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.shipment[data-id="o2"] .card[data-id="i2"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  const addItem = async (shipId, name) => {
    const before = await page.evaluate((s) => [...document.querySelectorAll('.shipment[data-id="' + s + '"] .card[data-id]')].map((c) => c.dataset.id), shipId);
    await page.locator('.shipment[data-id="' + shipId + '"] [data-act="add-card-ship"]').click();
    await page.locator('.inv-picker-search').last().fill(name);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    return page.evaluate(({ s, before }) => { const c = [...document.querySelectorAll('.shipment[data-id="' + s + '"] .card[data-id]')].find((x) => !before.includes(x.dataset.id)); return c ? c.querySelector('input[data-field="price"]').value : null; }, { s: shipId, before });
  };
  check('A new item in an order from the price record\'s merchant starts at the record\'s subtotal per bottle ($300 - 10% = $270, / 3 = 90)', (await addItem('o2', 'Omega 3')) === '90', 'got ' + await page.evaluate(() => document.querySelector('.shipment[data-id="o2"] input[data-field="price"]').value));
  check('...in an order from another merchant, the price stays blank', (await addItem('o1', 'Omega 3')) === '');
  // no stack: the lowest price (autoship if lower) per bottle
  await call(priceRecords, 'Patch', 'id=' + amzRec.id, { payment_stack_id: null, autoship_price: 240, autoship_rate: 20 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.shipment[data-id="o2"] .card[data-id="i2"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  check('With no stack it is the lowest price per bottle (autoship $240 / 3 = 80)', (await addItem('o2', 'Omega 3')) === '80');
  check('An item with no price record in use starts blank (as before)', (await addItem('o2', 'Filler')) === '');
  // ── the price is locked to the record it came from (details on hover); clicking it lets go; and a record whose stack is limited to other months is passed over ──
  const o2Month = await page.evaluate(() => document.querySelector('.shipment[data-id="o2"]').closest('.month').querySelector('.mname').textContent.trim());
  const lastCard = (s) => page.locator('.shipment[data-id="' + s + '"] .card[data-id]').first();
  const lk = lastCard('o2');
  check('A price defaulted from a record is locked: read-only, in a button-like wrapper', (await lk.locator('.input-wrap.is-linked').count()) === 1 && (await lk.locator('input[data-field="price"]').evaluate((e) => e.readOnly)) && (await lk.locator('.input-wrap.is-linked').evaluate((e) => getComputedStyle(e).cursor)) === 'pointer');
  await lk.locator('.input-wrap.is-linked').hover(); await page.waitForSelector('.price-tip', { timeout: 3000 });
  const lkTip = await page.locator('.price-tip').innerText();
  const tipBox = await page.locator('.price-tip').evaluate((e) => ({ fs: parseFloat(getComputedStyle(e).fontSize), r: e.getBoundingClientRect().toJSON(), w: innerWidth, h: innerHeight }));
  check('Hovering it opens a custom popover (not the native tooltip) with the Price Record used: merchant, price, autoship', lkTip.includes('Amazon') && /Price\s+\$300\.00/.test(lkTip) && /Autoship\s+\$240\.00/.test(lkTip) && (await lk.locator('.input-wrap.is-linked').getAttribute('title')) === null, lkTip);
  check('...in a readable size (13px or more) and fully on screen', tipBox.fs >= 13 && tipBox.r.left >= 0 && tipBox.r.right <= tipBox.w && tipBox.r.top >= 0 && tipBox.r.bottom <= tipBox.h, JSON.stringify(tipBox));
  await page.mouse.move(5, 5); await page.waitForTimeout(250);
  check('...and it goes when the pointer leaves', (await page.locator('.price-tip').count()) === 0);
  // the record's Brand is a labelled row (Brand | name), not a bare line under the merchant
  await page.evaluate((id) => { const r = (window._INV_PRICE_RECORDS || []).find((x) => Number(x.id) === Number(id)); if (r) r.brand = 'Biocidin'; }, amzRec.id);
  await lk.locator('.input-wrap.is-linked').hover(); await page.waitForSelector('.price-tip', { timeout: 3000 });
  const brandRow = await page.locator('.price-tip .pt-rows').evaluate((dl) => [...dl.children].slice(0, 2).map((e) => e.textContent));
  check('The Brand shows with its label: a "Brand" row reading the brand', JSON.stringify(brandRow) === '["Brand","Biocidin"]' && (await page.locator('.price-tip .pt-brand').count()) === 0, JSON.stringify(brandRow));
  // right-click on the price pins the popover: it stays when the pointer leaves, until a left click elsewhere
  await lk.locator('.input-wrap.is-linked').click({ button: 'right' });
  await page.mouse.move(5, 5); await page.waitForTimeout(300);
  check('Right-clicking the locked price pins its popover (it stays when the pointer leaves, so it can be inspected)', (await page.locator('.price-tip.is-pinned').count()) === 1);
  await page.mouse.click(5, 5); await page.waitForTimeout(250);
  check('...and a left click elsewhere closes it', (await page.locator('.price-tip').count()) === 0);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(900);
  check('...the link is saved with the item (price_record_id in what the board saves)', orderWrites.some((b) => b.includes('"price_record_id":' + amzRec.id)));
  const lk2 = page.locator('.shipment[data-id="o2"] .input-wrap.is-linked').first();
  const lkId = await lk2.evaluate((e) => e.closest('.card').dataset.id);
  await lk2.click(); await page.waitForTimeout(200);
  const lkCard = page.locator('.card[data-id="' + lkId + '"]');
  check('Clicking the locked price unlinks it: editable now, focused, tooltip gone', (await lkCard.locator('.input-wrap.is-linked').count()) === 0 && !(await lkCard.locator('input[data-field="price"]').evaluate((e) => e.readOnly)) && (await lkCard.locator('input[data-field="price"]').evaluate((e) => document.activeElement === e)));
  await lkCard.locator('input[data-field="price"]').fill('12'); await page.keyboard.press('Tab'); await page.waitForTimeout(900);
  check('...and it takes any number, saved without the link', (await lkCard.locator('input[data-field="price"]').inputValue()) === '12' && orderWrites.some((b) => b.includes('"price_per_bottle":12,') && b.includes('"price_record_id":null')));
  // month limits: the Amazon record ($240 autoship, 50% layer = $40 a bottle) only in Black Friday; another Amazon record at $50 a bottle has no limit
  const mstk = await call(paymentStacks, 'Post', '', { merchant: 'Amazon', months: ['Black Friday'], layers: [{ name: 'half', percent: 50, affects_subtotal: 1 }] });
  await call(priceRecords, 'Patch', 'id=' + amzRec.id, { payment_stack_id: mstk.body.id });
  const anyRec = await call(priceRecords, 'Post', '', { item_id: itemId, merchant: 'Amazon', price: 150, pack_count: 3 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.shipment[data-id="o2"] .card[data-id="i2"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  check('A record whose Payment Stack is limited to other months is not used: added in ' + o2Month + ', the unrestricted $50 record is (not the $40 Black Friday one)', (await addItem('o2', 'Omega 3')) === '50');
  await call(paymentStacks, 'Patch', 'id=' + mstk.body.id, { months: [o2Month] });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.shipment[data-id="o2"] .card[data-id="i2"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  check('...but with the stack limited to this month, the cheaper $40 record is the one', (await addItem('o2', 'Omega 3')) === '40');
  // a card copied to another month is a new item: its price is worked out again for that month (the $40 record is limited to ${o2Month}...)
  const srcCard = page.locator('.shipment[data-id="o2"] .card[data-id]').first();
  const srcId = await srcCard.evaluate((e) => e.dataset.id);
  await srcCard.locator('[data-act="open-card-menu"]').click();
  await page.locator('.ship-ctx-menu .ship-ctx-item', { hasText: 'Copy to Next Month' }).click();
  await page.waitForTimeout(600);
  const copies = await page.evaluate(({ srcId, m }) => [...document.querySelectorAll('.card[data-id]')].filter((c) => c.dataset.id !== srcId && c.querySelector('.card-name')?.textContent.trim() === 'Omega 3' && c.closest('.month').querySelector('.mname').textContent.trim() !== m).map((c) => ({ p: c.querySelector('input[data-field="price"]').value, linked: !!c.querySelector('.input-wrap.is-linked') })), { srcId, m: o2Month });
  check('A card copied to another month gets the price record that applies THERE ($50 unrestricted, not the $40 one limited to ' + o2Month + '), linked', copies.length >= 1 && copies.some((c) => c.p === '50' && c.linked), JSON.stringify(copies));
  check('...and the original keeps its own', (await page.locator('.card[data-id="' + srcId + '"] input[data-field="price"]').inputValue()) === '40');
  // (put it back as it was)
  await call(priceRecords, 'Delete', 'id=' + anyRec.body.id);
  await call(paymentStacks, 'Delete', 'id=' + mstk.body.id);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.shipment[data-id="o2"] .card[data-id="i2"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1500);
  // ── the Monthly Cost totals in the Inventory header: Optimal (not Separate Budget) and Household (Separate Budget) ──
  const zn = (await call(inventoryItems, 'Post', '', { name: 'Zinc', bottle_size: 60, daily_dose: 1, separate_budget: 1 }), (await call(inventoryItems, 'Get')).body.find((i) => i.name === 'Zinc'));
  const znRec = await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'Zed', price: 30, bottle_size: 60 });
  await call(inventoryItems, 'Patch', 'id=' + zn.id, { price_record_id: znRec.body.id });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const metric = (id) => page.locator('#' + id).textContent();
  const omegaMonthly = (await rowText('inv-monthly')).trim();
  const hdr = await page.evaluate(() => { const m = document.getElementById('inv-cost-metrics'), r = m.getBoundingClientRect(), sub = [...m.querySelectorAll('.inv-metric-sub')].map((e) => e.textContent), v = document.querySelector('#tab-inventory').getBoundingClientRect(); return { sub, center: (r.left + r.right) / 2, mid: (v.left + v.right) / 2 }; });
  check('The Inventory header has two Monthly Cost totals, captioned "Optimal", "Max" and "Household", centred in the window', hdr.sub.join() === 'Optimal,Max,Household' && Math.abs(hdr.center - hdr.mid) < 30, JSON.stringify(hdr));
  check('Optimal totals the items NOT on a Separate Budget; Household totals those that are ($30 / 60 x 1 x 30 = $15.00)', (await metric('inv-cost-optimal')) === omegaMonthly && (await metric('inv-cost-household')) === '$15.00', (await metric('inv-cost-optimal')) + ' | ' + (await metric('inv-cost-household')) + ' | ' + omegaMonthly);
  await page.locator('#inv-filter-item').fill('zinc');
  await page.waitForTimeout(300);
  check('They follow the search: with only Zinc showing, Optimal is $0.00 (greyed) and Household $15.00', (await metric('inv-cost-optimal')) === '$0.00' && (await metric('inv-cost-household')) === '$15.00' && (await page.locator('#inv-cost-optimal').evaluate((e) => e.closest('.inv-metric').classList.contains('is-zero'))));
  await page.locator('#inv-filter-item').fill('');
  await page.waitForTimeout(300);
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose').click();
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose input').fill('2');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check('...and update when a Monthly Cost changes (Zinc at 2 a day: Household $30.00)', (await metric('inv-cost-household')) === '$30.00', await metric('inv-cost-household'));
  await page.locator('#inv-body tr[data-key="zinc"] .inv-sb-chk').uncheck();
  await page.waitForTimeout(1200);
  check('...or when Separate Budget is switched off for an item (it moves from Household to Optimal)', (await metric('inv-cost-household')) === '$0.00' && (await metric('inv-cost-optimal')) !== omegaMonthly, (await metric('inv-cost-optimal')) + ' | ' + (await metric('inv-cost-household')));
  // ── an item with a price record in use takes its Bottle Size from that record ──
  await call(inventoryItems, 'Post', '', { name: 'Magnesium', bottle_size: 50, daily_dose: 1 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const bsCell = (k) => page.locator('#inv-body tr[data-key="' + k + '"] .inv-bs');
  const dbBs = (name) => turso.db.prepare('SELECT bottle_size b FROM inventory_items WHERE name = ?').get(name).b;
  check('With a price record in use the Bottle Size cell reads from it (60), and its hover says so', (await bsCell('zinc').textContent()).trim() === '60' && (await bsCell('zinc').getAttribute('title')).includes('price record'));
  await bsCell('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const foc = await page.evaluate(() => { const a = document.activeElement; return { f: a && a.dataset && a.dataset.f, whole: !!a && a.value && a.selectionStart === 0 && a.selectionEnd === a.value.length, v: a && a.value }; });
  check('Clicking it opens the Price Records window with that record\'s Bottle Size focused and fully selected', foc.f === 'bottle_size' && foc.whole && foc.v === '60', JSON.stringify(foc));
  await page.keyboard.type('90'); await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  check('Typing a new size there updates the item: its cell, Lasts For (90 / 2 a day = 1.5m) and the saved item', (await bsCell('zinc').textContent()).trim() === '90' && (await page.locator('#inv-body tr[data-key="zinc"] .inv-dpb').textContent()).trim() === '1.5m' && dbBs('Zinc') === 90, (await bsCell('zinc').textContent()) + ' ' + dbBs('Zinc'));
  await page.locator('#pr-add').click();
  await page.waitForFunction(() => document.querySelectorAll('#pr-body tr').length === 2);
  const zr2 = page.locator('#pr-body tr').nth(1);
  await zr2.locator('[data-f="bottle_size"]').fill('120'); await zr2.locator('[data-f="bottle_size"]').press('Enter');
  await page.waitForTimeout(400);
  check('A record that is not the one in use leaves the item\'s size alone', (await bsCell('zinc').textContent()).trim() === '90' && dbBs('Zinc') === 90);
  await zr2.locator('[data-f="price"]').fill('5'); await zr2.locator('[data-f="price"]').press('Enter'); // (now the cheapest per dose: it sets the item's size)
  await page.waitForTimeout(600);
  check('Picking it makes its size the item\'s (120)', (await bsCell('zinc').textContent()).trim() === '120' && dbBs('Zinc') === 120, (await bsCell('zinc').textContent()) + ' ' + dbBs('Zinc'));
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  // no price record: keyed in by hand, as before
  await bsCell('magnesium').click();
  await page.waitForTimeout(250);
  check('An item with no price record can still have its Bottle Size keyed in (the cell edits in place)', !(await page.locator('#price-overlay').isVisible()) && (await bsCell('magnesium').locator('input').count()) === 1 && (await bsCell('magnesium').getAttribute('title')) === 'Click to edit bottle size');
  await bsCell('magnesium').locator('input').fill('75'); await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  check('...and it saves', (await bsCell('magnesium').textContent()).trim() === '75' && dbBs('Magnesium') === 75);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  check('After a reload the item still shows the size of the record in use (120) and the manual one (75)', (await bsCell('zinc').textContent()).trim() === '120' && (await bsCell('magnesium').textContent()).trim() === '75');
  // ── Type: which of Annual Sale / Off-Cycle / Anyday a record's merchant feeds ──
  await call(inventoryItems, 'Patch', 'id=' + zn.id, { annual_sale: 'ManualCo' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const sup = (k, field) => page.locator('#inv-body tr[data-key="' + k + '"] .inv-supplier-edit[data-field="' + field + '"]');
  check('Before any record has a Type, the three columns show what was keyed in by hand (and edit in place)', (await sup('zinc', 'annual_sale').textContent()).trim() === 'ManualCo' && (await sup('zinc', 'anyday').textContent()).trim() === '—' && (await sup('zinc', 'anyday').getAttribute('title')) === 'Click to edit');
  await page.locator('#inv-body tr[data-key="zinc"] .inv-monthly').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const typeRow = page.locator('#pr-body tr').first();
  check('Each record has a Type picker, blank by default', (await typeRow.locator('.pr-type-btn').textContent()).trim() === 'Type' && (await page.locator('#pr-body tr').count()) === 2);
  await typeRow.locator('.pr-type-btn').click();
  const typeItems = await page.locator('.pr-stack-menu .ship-ctx-item').allTextContents();
  check('...offering None, Annual Sale, Off-Cycle and Anyday', typeItems.join('|') === 'None|Annual Sale|Off-Cycle|Anyday', JSON.stringify(typeItems));
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Anyday' }).click();
  await page.waitForTimeout(300);
  check('Picking one saves it on the record', (await typeRow.locator('.pr-type-btn').textContent()).trim() === 'Anyday' && turso.db.prepare('SELECT type FROM price_records WHERE id = ?').get(znRec.body.id).type === 'anyday');
  // typing on the focused picker jumps to the best fit, like a native dropdown
  await typeRow.locator('.pr-type-btn').focus();
  await page.keyboard.type('Ann');
  await page.waitForTimeout(300);
  check('Typing "Ann" on the focused Type picker picks "Annual Sale" (best fit), saved', (await typeRow.locator('.pr-type-btn').textContent()).trim() === 'Annual Sale' && turso.db.prepare('SELECT type FROM price_records WHERE id = ?').get(znRec.body.id).type === 'annual_sale');
  await page.waitForTimeout(1100); // (the typed letters start over)
  await page.keyboard.type('Any');
  await page.waitForTimeout(300);
  check('...and "Any" then picks Anyday', (await typeRow.locator('.pr-type-btn').textContent()).trim() === 'Anyday' && turso.db.prepare('SELECT type FROM price_records WHERE id = ?').get(znRec.body.id).type === 'anyday');
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  check('The item\'s Anyday column now shows that record\'s merchant ("Zed"), and its hover says so; the other columns are unchanged', (await sup('zinc', 'anyday').textContent()).trim() === 'Zed' && (await sup('zinc', 'anyday').getAttribute('title')).includes('price record') && (await sup('zinc', 'annual_sale').textContent()).trim() === 'ManualCo');
  await sup('zinc', 'anyday').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const mf = await page.evaluate(() => { const a = document.activeElement; return { f: a && a.dataset && a.dataset.f, v: a && a.value, whole: !!a && a.value && a.selectionStart === 0 && a.selectionEnd === a.value.length }; });
  check('Clicking a cell fed by a record opens the Price Records window on that record\'s Merchant, selected (not an inline edit)', mf.f === 'merchant' && mf.v === 'Zed' && mf.whole && (await sup('zinc', 'anyday').locator('input').count()) === 0, JSON.stringify(mf));
  await page.keyboard.type('Zeta'); await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  check('Renaming the merchant there updates the column straight away', (await sup('zinc', 'anyday').textContent()).trim() === 'Zeta');
  await page.locator('#pr-body tr').first().locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Annual Sale' }).click();
  await page.waitForTimeout(300);
  check('Re-typing it moves it to another column (Annual Sale now shows it, Anyday goes back to its own value)', (await sup('zinc', 'annual_sale').textContent()).trim() === 'Zeta' && (await sup('zinc', 'anyday').textContent()).trim() === '—');
  await page.locator('#pr-body tr').first().locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'None' }).click();
  await page.waitForTimeout(300);
  check('Clearing the Type brings back what was keyed in by hand ("ManualCo"), which was never lost', (await sup('zinc', 'annual_sale').textContent()).trim() === 'ManualCo' && turso.db.prepare('SELECT annual_sale a FROM inventory_items WHERE id = ?').get(zn.id).a === 'ManualCo');
  await page.locator('#pr-body tr').first().locator('.pr-type-btn').click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Off-Cycle' }).click();
  await page.waitForTimeout(300);
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  await sup('magnesium', 'anyday').click();
  await page.waitForTimeout(250);
  check('An item with no record of that Type still edits in place', !(await page.locator('#price-overlay').isVisible()) && (await sup('magnesium', 'anyday').locator('input').count()) === 1);
  await sup('magnesium', 'anyday').locator('input').fill('Costco'); await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  check('...and saves', (await sup('magnesium', 'anyday').textContent()).trim() === 'Costco' && turso.db.prepare('SELECT anyday a FROM inventory_items WHERE name = ?').get('Magnesium').a === 'Costco');
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  check('After a reload the record-fed Off-Cycle column and the hand-keyed ones are as left', (await sup('zinc', 'off_cycle_sale').textContent()).trim() === 'Zeta' && (await sup('zinc', 'annual_sale').textContent()).trim() === 'ManualCo' && (await sup('magnesium', 'anyday').textContent()).trim() === 'Costco');
  // ── the Payment Stacks dropdown in the Inventory header ──
  await call(paymentStacks, 'Delete', 'id=' + stk.body.id); // (left over from the new-item test above)
  const mk = async (merchant, layers) => (await call(paymentStacks, 'Post', '', { merchant, layers })).body.id;
  const bigId = await mk('Life Extension', [
    { name: 'super sale', percent: 10, affects_subtotal: 1 }, { name: 'Black Friday', percent: 15, affects_subtotal: 0 }, { name: 'Rakuten', percent: 15, affects_subtotal: 0 },
    { name: 'loyalty', percent: 4, affects_subtotal: 0 }, { name: 'BofA Offer', percent: 3, affects_subtotal: 0 }, { name: 'Customized Cash', percent: 5.25, affects_subtotal: 0 }]);
  const smallId = await mk('Life Extension', [{ name: 'test', percent: 10, affects_subtotal: 1 }]);
  await mk('Amazon', [{ name: 'prime', percent: 5, affects_subtotal: 0 }]);
  // Zinc's and Magnesium's records both use the small Life Extension stack (30 / 60 x 2 a day x 30 = $30; 50 / 50 x 1 x 30 = $30; less 10% = $27.00 each)
  const znAll = (await call(priceRecords, 'Get', 'item_id=' + zn.id)).body;
  const znSel = znAll[znAll.length - 1].id;
  for (const r of znAll.slice(0, -1)) await call(priceRecords, 'Delete', 'id=' + r.id);
  await call(priceRecords, 'Patch', 'id=' + znSel, { merchant: 'Life Extension', payment_stack_id: smallId, price: 30, bottle_size: 60 });
  const mg = (await call(inventoryItems, 'Get')).body.find((i) => i.name === 'Magnesium');
  const mgRec = await call(priceRecords, 'Post', '', { item_id: mg.id, merchant: 'Life Extension', price: 50, bottle_size: 50 });
  await call(priceRecords, 'Patch', 'id=' + mgRec.body.id, { payment_stack_id: smallId });
  await call(inventoryItems, 'Patch', 'id=' + mg.id, { price_record_id: mgRec.body.id });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  const mon = (k) => page.locator('#inv-body tr[data-key="' + k + '"] .inv-monthly .inv-cv');
  check('Setup: two items share the stack, each at $27.00 a month', (await mon('zinc').textContent()).trim() === '$27.00' && (await mon('magnesium').textContent()).trim() === '$27.00', (await mon('zinc').textContent()) + ' ' + (await mon('magnesium').textContent()));
  const order = await page.evaluate(() => { const b = document.getElementById('inv-stacks-btn'), s = document.getElementById('inv-scan-btn'), c = document.getElementById('inv-modal-close'); return b.getBoundingClientRect().left >= s.getBoundingClientRect().right && b.getBoundingClientRect().right <= c.getBoundingClientRect().left && /Payment Stacks/.test(b.textContent); });
  check('The header has a "Payment Stacks" button to the right of Scan', order);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker', { timeout: 3000 });
  await page.waitForTimeout(100);
  const rows = await page.locator('.st-picker .st-pick-opt').allTextContents();
  check('Hovering it (no click) opens the list with its search box focused', rows.length === 3 && (await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('inv-picker-search'))), JSON.stringify(rows));
  const popGeom = await page.evaluate(() => { const p = document.querySelector('.st-picker').getBoundingClientRect(), inv = document.getElementById('tab-inventory').getBoundingClientRect(); const hs = [...document.querySelectorAll('.st-picker .st-pick-opt')].map((e) => Math.round(e.getBoundingClientRect().height)); return { hs, left: Math.round(p.left - inv.left), right: Math.round(inv.right - p.right), w: Math.round(p.width) }; });
  check('The Payment Stacks list is as wide as its longest line needs (every stack on one row), inside the Inventory window', popGeom.hs.every((h) => h < 32) && popGeom.left >= 0 && popGeom.right >= 0 && popGeom.w > 700, JSON.stringify(popGeom));
  check('Each line is "Merchant | total%: layers"; merchants A-Z, then the biggest total first', rows[0].startsWith('Amazon | 5% prime') && rows[1].startsWith('Life Extension | 48.0') && rows[1].includes('10% super sale + 15% Black Friday + 15% Rakuten + 4% loyalty + 3% BofA Offer + 5.25% Customized Cash') && rows[2] === 'Life Extension | 10% test' && rows.length === 3, JSON.stringify(rows));
  await page.keyboard.type('amaz');
  await page.waitForTimeout(150);
  check('Typing narrows it', (await page.locator('.st-picker .st-pick-opt').count()) === 1 && (await page.locator('.st-picker .st-pick-opt').textContent()).startsWith('Amazon'));
  await page.keyboard.press('Escape');
  check('Escape closes it, and leaves Inventory open', !(await page.locator('.st-picker').count()) && (await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
  await page.mouse.move(40, 800, { steps: 4 }); // (off the button, so hovering it again is a fresh hover)
  await page.waitForTimeout(150);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.mouse.move(40, 800, { steps: 6 });
  await page.waitForTimeout(500);
  check('Moving away closes it again (nothing typed)', (await page.locator('.st-picker').count()) === 0);
  // right-clicking the open list pins it (also its button): it stays when the pointer leaves, and only a left click away closes it
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt').first().click({ button: 'right' });
  await page.mouse.move(40, 800, { steps: 6 });
  await page.waitForTimeout(700);
  check('Right-clicking the Payment Stacks list pins it: it stays open after the pointer leaves', (await page.locator('.st-picker').count()) === 1);
  await page.mouse.click(800, 600, { button: 'right' });
  await page.waitForTimeout(250);
  check('...a right-click elsewhere does not close it', (await page.locator('.st-picker').count()) === 1);
  await page.mouse.click(800, 600);
  await page.waitForTimeout(250);
  check('...a left click off it does', (await page.locator('.st-picker').count()) === 0);
  await page.mouse.move(700, 700, { steps: 3 });
  // its arrow is the Order Status dropdown's
  const carets = await page.evaluate(() => { const cs = (el) => { const s = getComputedStyle(el, '::after'); return s.content + '|' + s.fontSize + '|' + s.color; }; return { stacks: cs(document.getElementById('inv-stacks-btn')), status: cs(document.querySelector('.ship-stage-select')) }; });
  check('The Payment Stacks arrow is the same caret as the Order Status dropdown\'s (glyph, size, colour)', carets.stacks === carets.status && carets.stacks.startsWith('"\u25be"'), JSON.stringify(carets));
  // edit the shared stack: both items follow, with a spinner on their Monthly Cost while it saves
  layerDelayMs = 900;
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: '10% test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(200);
  check('Clicking one opens the edit window for just that stack', (await page.locator('#st-merchant').textContent()) === 'Life Extension' && (await page.locator('.st-card').count()) === 1 && (await page.locator('.st-text').first().textContent()) === '10% test' && !(await page.locator('.st-picker').count()));
  const nameOpts = await page.locator('#st-layer-names option').evaluateAll((os) => os.map((o) => o.value));
  check('Typing a layer name offers the names already used on any stack (any merchant), once each, A-Z', page.locator('.st-name').first() && (await page.locator('.st-name').first().getAttribute('list')) === 'st-layer-names' && nameOpts.join('|') === 'Black Friday|BofA Offer|Customized Cash|loyalty|prime|Rakuten|super sale|test', JSON.stringify(nameOpts));
  await page.locator('.st-pct').first().focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('25');
  await page.waitForTimeout(80);
  check('The stack\'s one-line text at the top of the window follows what is being typed (no need to leave the field): 25% test', (await page.locator('.st-text').first().textContent()) === '25% test', await page.locator('.st-text').first().textContent());
  await page.keyboard.press('Control+A');
  await page.keyboard.type('20'); await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const spin = await page.evaluate(() => [...document.querySelectorAll('#inv-body td.inv-monthly.is-calc')].map((c) => c.dataset.key).sort().join(','));
  check('While it saves, the Monthly Cost of the items using that stack (and only those) shows a spinner', spin === 'magnesium,zinc', spin);
  await page.waitForTimeout(1400);
  check('...then both items are re-priced in one go: 20% off = $24.00 each', !(await page.evaluate(() => document.querySelectorAll('#inv-body td.inv-monthly.is-calc').length)) && (await mon('zinc').textContent()).trim() === '$24.00' && (await mon('magnesium').textContent()).trim() === '$24.00', (await mon('zinc').textContent()) + ' ' + (await mon('magnesium').textContent()));
  check('...and it is saved once for all of them', turso.db.prepare("SELECT percent p FROM stack_layers WHERE name = 'test'").get().p === 20 && turso.db.prepare('SELECT COUNT(*) c FROM price_records WHERE payment_stack_id = ?').get(smallId).c === 2);
  layerDelayMs = 0;
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  // ── Excluded Brands: a layer that does not apply to some brands (set on each price record's Brand) ──
  const setBrand = async (rowLoc, v) => { const i = rowLoc.locator('[data-f="brand"]'); await i.fill(v); await i.press('Enter'); await page.waitForTimeout(350); };
  await mon('magnesium').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const brHeads = await page.locator('.pr-table thead th').allTextContents();
  check('The first column of the Price Records window is Brand, a text input at the start of each row (before Merchant)', brHeads[0] === 'Brand' && brHeads[1] === 'Merchant' && (await page.locator('#pr-body tr').first().locator('td').first().locator('input[data-f="brand"]').count()) === 1, JSON.stringify(brHeads));
  await setBrand(page.locator('#pr-body tr').first(), 'Acme');
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  await setBrand(page.locator('#pr-body tr').filter({ has: page.locator('input[data-f="merchant"][value="Life Extension"]') }).first(), 'Zeta Labs');
  const brandOpts = await page.locator('#pr-brands option').evaluateAll((os) => os.map((o) => o.value));
  check('Brand suggests the brands already entered on any price record (any item), A-Z, each once', JSON.stringify(brandOpts) === '["Acme","Zeta Labs"]', JSON.stringify(brandOpts));
  check('A brand is saved on its record', turso.db.prepare("SELECT group_concat(brand) b FROM (SELECT brand FROM price_records WHERE brand <> '' ORDER BY brand)").get().b === 'Acme,Zeta Labs');
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  await page.mouse.move(700, 700, { steps: 3 });
  await page.waitForTimeout(300);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const xrow = page.locator('.st-row').first();
  check('Each layer has an Excluded Brands lookup after "Affects subtotal"', await xrow.evaluate((r) => { const c = r.querySelector('.st-chk').getBoundingClientRect(), x = r.querySelector('.st-excl').getBoundingClientRect(); return x.left >= c.right - 1 && !!r.querySelector('.st-excl-in'); }));
  const itemNames = await page.locator('#st-brand-names option').evaluateAll((os) => os.map((o) => o.value));
  check('...which suggests the brands entered on the price records (and not the item names)', JSON.stringify(itemNames) === '["Acme","Zeta Labs"]', JSON.stringify(itemNames));
  await xrow.locator('.st-excl-in').fill('acme');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const chips = await xrow.locator('.st-chip').allTextContents();
  check('Typing a brand and pressing Enter adds it as an excluded brand (saved on the layer, by name, as spelled on the record)', chips.length === 1 && chips[0].startsWith('Acme') && JSON.stringify(JSON.parse(turso.db.prepare("SELECT excluded_brands e FROM stack_layers WHERE name = 'test'").get().e)) === JSON.stringify(['Acme']), JSON.stringify(chips));
  check('Records of that brand no longer get the layer: Magnesium (Acme) is back to the plain $30.00 while Zinc (Zeta Labs) keeps its 20% off ($24.00)', (await mon('magnesium').textContent()).trim() === '$30.00' && (await mon('zinc').textContent()).trim() === '$24.00', (await mon('magnesium').textContent()) + ' ' + (await mon('zinc').textContent()));
  // a brand can be excluded straight from the layer, before any price record has it -- and then the Brand column offers it
  await xrow.locator('.st-excl-in').fill('Nobody Inc');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const chips2 = await xrow.locator('.st-chip').allTextContents();
  check('Any brand can be typed straight into Excluded Brands, even one no price record has (saved on the layer as typed)', chips2.length === 2 && chips2.some((c) => c.startsWith('Nobody Inc')) && JSON.parse(turso.db.prepare("SELECT excluded_brands e FROM stack_layers WHERE name = 'test'").get().e).includes('Nobody Inc'), JSON.stringify(chips2));
  check('...and the Magnesium / Zinc costs are unaffected by it (nothing carries that brand)', (await mon('magnesium').textContent()).trim() === '$30.00' && (await mon('zinc').textContent()).trim() === '$24.00');
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  await mon('magnesium').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const brandOpts2 = await page.locator('#pr-brands option').evaluateAll((os) => os.map((o) => o.value));
  check('...and it is then suggested in the Brand column (both ways)', brandOpts2.includes('Nobody Inc') && brandOpts2.includes('Acme'), JSON.stringify(brandOpts2));
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  await page.locator('.st-row').first().locator('.st-chip', { hasText: 'Nobody Inc' }).locator('.st-chip-x').click();
  await page.waitForTimeout(400);
  check('Removing it again leaves just Acme', (await page.locator('.st-row').first().locator('.st-chip').allTextContents()).length === 1);
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  await mon('magnesium').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const mrow2 = page.locator('#pr-body tr').first();
  check('...and on its Price Records the layer is not there: the stack reads as empty for it, with no % off', (await mrow2.locator('.pr-stack-btn').textContent()).trim() === '(empty stack)' && (await mrow2.locator('.pr-off').textContent()).trim() === '—', (await mrow2.locator('.pr-stack-btn').textContent()) + ' ' + (await mrow2.locator('.pr-off').textContent()));
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  check('After a reload the exclusion still holds', (await mon('magnesium').textContent()).trim() === '$30.00' && (await mon('zinc').textContent()).trim() === '$24.00');
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  await page.locator('.st-row').first().locator('.st-chip-x').click();
  await page.waitForTimeout(400);
  check('Removing the excluded brand (its x) brings the layer back for it: both $24.00 again', (await page.locator('.st-chip').count()) === 0 && (await mon('magnesium').textContent()).trim() === '$24.00' && (await mon('zinc').textContent()).trim() === '$24.00');
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  // a second stack of the same merchant with the same layer shares its Excluded Brands
  {
    const lay = turso.db.prepare("SELECT l.name n, l.percent p, s.merchant m, s.id sid FROM stack_layers l JOIN payment_stacks s ON s.id = l.stack_id WHERE l.name = 'test'").get();
    const twin = (await call(paymentStacks, 'Post', '', { merchant: lay.m, layers: [{ name: lay.n, percent: lay.p }, { name: 'extra twin', percent: 2 }] })).body;
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
    await page.waitForTimeout(1200);
    await openInv();
    await page.locator('#inv-stacks-btn').hover();
    await page.waitForSelector('.st-picker');
    await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).first().click();
    await page.waitForSelector('#stack-overlay', { state: 'visible' });
    await page.waitForTimeout(250);
    const trow = page.locator('.st-row').filter({ has: page.locator('input.st-name[value="test"]') }).first();
    await trow.locator('.st-excl-in').fill('Solgar');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    const cacheEx = await page.evaluate((nm) => (window._INV_STACKS || []).flatMap((s) => s.layers).filter((l) => l.name === nm).map((l) => l.excluded_brands.join(',')), lay.n);
    check('Excluded Brands added on a layer reach the same layer on the merchant\'s other stacks at once (cached), and stay saved for it', cacheEx.length === 2 && cacheEx.every((x) => x === 'Solgar') && JSON.stringify((await call(paymentStacks, 'Get', 'merchant=' + encodeURIComponent(lay.m))).body.find((s) => s.id === twin.id).layers[0].excluded_brands) === '["Solgar"]', JSON.stringify(cacheEx));
    await trow.locator('.st-chip-x').click();
    await page.waitForTimeout(500);
    const cacheEx2 = await page.evaluate((nm) => (window._INV_STACKS || []).flatMap((s) => s.layers).filter((l) => l.name === nm).map((l) => l.excluded_brands.length), lay.n);
    check('...and removing one removes it everywhere', cacheEx2.length === 2 && cacheEx2.every((x) => x === 0), JSON.stringify(cacheEx2));
    await page.locator('#st-done').click();
    await page.waitForTimeout(250);
    await call(paymentStacks, 'Delete', 'id=' + twin.id);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
    await page.waitForTimeout(1200);
    await openInv();
  }
  // ── Inventory item names: right-click renames, a click shows the item on the board ──
  {
    const nameCell = page.locator('#inv-body tr[data-key="zinc"] .inv-name-edit');
    await nameCell.click({ button: 'right' });
    check('Inventory: right-clicking an item name opens its rename box', (await page.locator('#inv-body tr[data-key="zinc"] input.inv-edit-input').count()) === 1);
    await page.keyboard.press('Enter'); // (unchanged: nothing is renamed)
    await page.waitForTimeout(300);
    check('...left unchanged, the name goes back to text', (await page.locator('#inv-body tr[data-key="zinc"] input.inv-edit-input').count()) === 0 && (await nameCell.textContent()).trim().toLowerCase() === 'zinc');
    // the inline editors (On Hand, Bottles, Dose) stay inside their own column: the columns are % shares, narrower than the box used to be
    // (measured with the editor's own class in each cell, so nothing is committed)
    const fits = await page.evaluate(() => ['.inv-onhand', '.inv-bottles', '.inv-dose'].map((sel) => {
      const td = document.querySelector('#inv-body tr[data-key="zinc"] ' + sel); if (!td) return { sel, missing: true };
      const keep = td.innerHTML; td.textContent = ''; // (the real editor empties the cell first)
      const inp = document.createElement('input'); inp.className = 'inv-edit-input'; inp.value = '1030.5'; td.appendChild(inp);
      const a = td.getBoundingClientRect(), b = inp.getBoundingClientRect(); inp.remove(); td.innerHTML = keep;
      return { sel, left: Math.round((b.left - a.left) * 10) / 10, right: Math.round((a.right - b.right) * 10) / 10, w: Math.round(b.width) };
    }));
    check('Inventory: the On Hand / Bottles / Dose edit boxes are contained in their columns (not spilling over the next one)', fits.every((x) => !x.missing && x.left >= -0.5 && x.right >= -0.5), JSON.stringify(fits));
    await nameCell.click();
    await page.waitForTimeout(600);
    const filt = await page.evaluate(() => ({ q: document.getElementById('global-search-input').value, open: document.getElementById('inv-modal-ov').classList.contains('open') }));
    check('Inventory: a plain click on an item name closes Inventory and filters the whole board to that item', filt.q.toLowerCase() === 'zinc' && !filt.open, JSON.stringify(filt));
    await page.evaluate(() => { const i = document.getElementById('global-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(400);
    await openInv();
  }

  // ── Price Records are listed Annual Sale, then Off-Cycle, then Anyday, then untyped (dearest Monthly Cost first) ──
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const addRec = async (merchant, price, typeWord) => {
    await page.locator('#pr-add').click(); await page.waitForTimeout(400);
    const tr = page.locator('#pr-body tr').last();
    await tr.locator('.pr-merchant').fill(merchant); await tr.locator('.pr-merchant').press('Enter');
    await tr.locator('[data-f="price"]').fill(String(price)); await tr.locator('[data-f="price"]').press('Enter');
    await page.waitForTimeout(250);
    if (typeWord) { await tr.locator('.pr-type-btn').focus(); await page.keyboard.type(typeWord); await page.waitForTimeout(950); /* (the picker's type-ahead buffer empties after 900 ms: the next word must not be added to this one) */ }
  };
  await addRec('Zz Cheap', 5, '');
  await addRec('Zz Mid', 12, 'Any');
  await addRec('Zz Big', 40, 'Ann');
  await addRec('Zz Off', 9, 'Off');
  await addRec('Zz Big2', 20, 'Ann');
  await addRec('Zz Pricey', 90, '');
  const ordMerch = async () => (await page.locator('#pr-body tr .pr-merchant').evaluateAll((is) => is.map((i) => i.value))).filter((m) => m.startsWith('Zz'));
  const ordA = await ordMerch();
  check('A Type picked on a row moves it into place at once: Annual Sale (cheapest first), Off-Cycle, Anyday, then the untyped', JSON.stringify(ordA.slice(0, 4)) === '["Zz Big2","Zz Big","Zz Off","Zz Mid"]', JSON.stringify(ordA));
  await page.locator('#pr-done').click(); await page.waitForTimeout(250);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const ordB = await ordMerch();
  check('Opened afresh: Annual Sale, Off-Cycle, Anyday, then the untyped with the dearest Monthly Cost first', JSON.stringify(ordB) === '["Zz Big2","Zz Big","Zz Off","Zz Mid","Zz Pricey","Zz Cheap"]', JSON.stringify(ordB));
  const dimFlags = await page.locator('#pr-body tr').evaluateAll((trs) => trs.filter((tr) => tr.querySelector('.pr-merchant').value.startsWith('Zz')).map((tr) => tr.querySelector('.pr-merchant').value + ':' + tr.classList.contains('pr-dim')));
  check('Of the records sharing a Type, the ones that are not the cheapest are greyed (Zz Big); the cheapest, a lone record and the untyped are not', JSON.stringify(dimFlags) === '["Zz Big2:false","Zz Big:true","Zz Off:false","Zz Mid:false","Zz Pricey:false","Zz Cheap:false"]' && (await page.locator('#pr-body tr.pr-dim .pr-in').first().isEnabled()), JSON.stringify(dimFlags));
  check('The savings figure in the cost cells is italic', (await page.evaluate(() => { const e = document.querySelector('#inv-table .inv-sv'); return e ? getComputedStyle(e).fontStyle : 'none'; })) === 'italic');
  // (tidy up: the extra records go again)
  for (let k = 0; k < 6; k++) { await page.locator('#pr-body tr').filter({ has: page.locator('input[data-f="merchant"][value^="Zz"]') }).first().locator('.pr-del').click(); await page.waitForTimeout(250); }
  await page.locator('#pr-done').click(); await page.waitForTimeout(250);
  // ── a Payment Stack can be made before a merchant is entered (fields in any order) ──
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const stacksBeforeEarly = turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c;
  await page.locator('#pr-add').click(); await page.waitForTimeout(400);
  const nrow = page.locator('#pr-body tr').last();
  check('+ New Stack is usable on a row with no merchant yet', (await nrow.locator('.pr-stack-btn').isEnabled()) && (await nrow.locator('.pr-stack-btn').textContent()).trim() === '+ New Stack');
  await nrow.locator('.pr-stack-btn').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(200);
  check('...and opens the stack window (merchant not entered yet)', (await page.locator('#st-merchant').textContent()).includes('not entered yet'));
  const ncard = page.locator('.st-card').first();
  await ncard.locator('.st-name').first().fill('early'); await ncard.locator('.st-name').first().press('Enter');
  await page.waitForFunction(() => !document.querySelector('.st-card').dataset.draft);
  await ncard.locator('.st-pct').first().fill('7'); await ncard.locator('.st-pct').first().press('Enter');
  await page.waitForTimeout(250);
  await page.locator('#st-done').click(); await page.waitForTimeout(300);
  const earlyId = turso.db.prepare("SELECT id FROM payment_stacks WHERE merchant = ''").get()?.id;
  check('The stack is made and picked for the record (kept without a merchant for now)', earlyId != null && turso.db.prepare('SELECT COUNT(*) c FROM price_records WHERE payment_stack_id = ?').get(earlyId).c === 1 && (await nrow.locator('.pr-stack-btn').textContent()).trim() === '7% early');
  await nrow.locator('[data-f="merchant"]').fill('Zq Shop'); await nrow.locator('[data-f="merchant"]').press('Enter');
  await page.waitForTimeout(400);
  check('Entering the merchant afterwards gives the stack that merchant (and the record keeps it)', turso.db.prepare('SELECT merchant m FROM payment_stacks WHERE id = ?').get(earlyId).m === 'Zq Shop' && (await nrow.locator('.pr-stack-btn').textContent()).trim() === '7% early' && turso.db.prepare('SELECT COUNT(*) c FROM price_records WHERE payment_stack_id = ?').get(earlyId).c === 1);
  await nrow.locator('.pr-del').click(); await page.waitForTimeout(300);
  await page.evaluate(async (id) => { await fetch('/api/payment-stacks?id=' + id, { method: 'DELETE' }); window._INV_STACKS = window._INV_STACKS.filter((s) => Number(s.id) !== Number(id)); }, earlyId);
  // a stack started with no merchant, whose record is then deleted, does not linger
  await page.locator('#pr-add').click(); await page.waitForTimeout(400);
  const nrow2 = page.locator('#pr-body tr').last();
  await nrow2.locator('.pr-stack-btn').click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(300);
  const ncard2 = page.locator('.st-card').first();
  await ncard2.locator('.st-name').first().fill('orphan'); await ncard2.locator('.st-name').first().press('Enter');
  await page.waitForFunction(() => !document.querySelector('.st-card').dataset.draft);
  await page.locator('#st-done').click(); await page.waitForTimeout(300);
  await nrow2.locator('.pr-del').click(); await page.waitForTimeout(300);
  await page.locator('#pr-done').click(); await page.waitForTimeout(400);
  check('A merchant-less stack whose record was deleted is dropped when the window closes', turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c === stacksBeforeEarly, String(turso.db.prepare('SELECT COUNT(*) c FROM payment_stacks').get().c) + ' vs ' + stacksBeforeEarly);
  // ── several blank layers can be added in a row, and filled in any order ──
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const addL = page.locator('.st-addlayer');
  await addL.click(); await addL.click(); await addL.click();
  check('"+ Layer" can be clicked again and again: three blank layers are added without typing anything in the last', (await page.locator('.st-row').count()) === 4 && (await page.locator('.st-row[data-draft]').count()) === 3);
  const layersDb = () => turso.db.prepare("SELECT name FROM stack_layers WHERE stack_id = ? ORDER BY sort_order, id").all(smallId).map((r) => r.name).join(',');
  const third = page.locator('.st-row').nth(3), second = page.locator('.st-row').nth(2);
  await third.locator('.st-name').fill('c'); await third.locator('.st-pct').fill('5'); await third.locator('.st-pct').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.st-row[data-draft]').length === 2);
  await second.locator('.st-name').fill('b'); await second.locator('.st-pct').fill('3'); await second.locator('.st-pct').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.st-row[data-draft]').length === 1);
  await page.waitForTimeout(500);
  check('They can be filled in any order: they are saved in the order they sit in on screen (test, b, c)', layersDb() === 'test,b,c' && (await page.locator('.st-text').first().textContent()).includes('3% b + 5% c'), layersDb() + ' | ' + (await page.locator('.st-text').first().textContent()));
  await page.locator('.st-row').nth(1).locator('.st-x').click(); // the blank one
  await page.locator('.st-row').nth(1).locator('.st-x').click(); // b
  await page.locator('.st-row').nth(1).locator('.st-x').click(); // c
  await page.waitForTimeout(400);
  check('(cleaned up: a blank layer can be removed, and the saved ones deleted)', layersDb() === 'test' && (await page.locator('.st-row').count()) === 1);
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  // ── Inventory is ordered by descending Monthly Cost, then A-Z ──
  const invOrder = () => page.evaluate(() => [...document.querySelectorAll('#inv-body tr[data-key]')].map((r) => r.dataset.key).join());
  check('Inventory is listed by descending Monthly Cost, then A-Z (Omega 3 $96.00; Magnesium and Zinc tie at $24.00, so alphabetical)', (await invOrder()) === 'omega 3,magnesium,zinc', await invOrder());
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose').click();
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose input').fill('4');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  check('...and it re-sorts when a Monthly Cost changes (Zinc at 4 a day = $48.00 moves above Magnesium)', (await invOrder()) === 'omega 3,zinc,magnesium', await invOrder());
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose').click();
  await page.locator('#inv-body tr[data-key="zinc"] .inv-dose input').fill('2');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  check('...and back again', (await invOrder()) === 'omega 3,magnesium,zinc', await invOrder());
  await page.locator('#inv-filter-item').fill('zinc');
  await page.waitForTimeout(300);
  await page.locator('#inv-filter-item').fill('');
  await page.waitForTimeout(300);
  check('(filtering and clearing the search keeps that order)', (await invOrder()) === 'omega 3,magnesium,zinc', await invOrder());
  // ── duplicate a price record ──
  const znRecs = () => turso.db.prepare('SELECT * FROM price_records WHERE item_id = ? ORDER BY id').all(zn.id).map((r) => ({ ...r }));
  const srcRec = znRecs().find((r) => r.merchant === 'Life Extension');
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const rowsBefore = await page.locator('#pr-body tr').count();
  check('Each price record has a copy icon, to the left of its delete X', await page.locator('#pr-body tr[data-id="' + srcRec.id + '"]').evaluate((r) => { const c = r.querySelector('.pr-copy').getBoundingClientRect(), d = r.querySelector('.pr-del').getBoundingClientRect(); return c.right <= d.left + 1 && !!r.querySelector('.pr-copy svg'); }));
  await page.locator('#pr-body tr[data-id="' + srcRec.id + '"] .pr-copy').click();
  await page.waitForFunction((n) => document.querySelectorAll('#pr-body tr').length === n + 1, rowsBefore);
  await page.waitForTimeout(300);
  const dup = znRecs().find((r) => r.id !== srcRec.id && r.merchant === 'Life Extension');
  check('Copy duplicates the record: same merchant, type, prices, sizes and payment stack, saved as a new record', !!dup && dup.price === srcRec.price && dup.bottle_size === srcRec.bottle_size && dup.pack_count === srcRec.pack_count && dup.type === srcRec.type && dup.payment_stack_id === srcRec.payment_stack_id && dup.payment_stack_id != null && dup.autoship_price === srcRec.autoship_price, JSON.stringify([srcRec, dup]));
  const dupFocus = await page.evaluate((id) => { const a = document.activeElement; return { f: a && a.dataset && a.dataset.f, row: a && a.closest('tr') && a.closest('tr').dataset.id, whole: !!a && a.value && a.selectionStart === 0 && a.selectionEnd === a.value.length }; }, String(dup && dup.id));
  check('...and the new row opens with its Merchant selected, ready to rename', dupFocus.f === 'merchant' && dupFocus.row === String(dup.id) && dupFocus.whole, JSON.stringify(dupFocus));
  await page.locator('#pr-body tr[data-id="' + dup.id + '"] .pr-del').click();
  await page.waitForTimeout(400);
  check('(the duplicate can be deleted again)', znRecs().length === rowsBefore && (await page.locator('#pr-body tr').count()) === rowsBefore);
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  // ── no sideways scrollbar on the Price Records window, even once the list is long enough to scroll vertically ──
  const extra = [];
  for (let n = 0; n < 20; n++) extra.push((await call(priceRecords, 'Post', '', { item_id: zn.id, merchant: 'Many ' + n, price: 10 + n, bottle_size: 60 })).body.id);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.card[data-id="i1"]', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(1200);
  await openInv();
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(350);
  const geo = (w) => page.evaluate(() => { const m = document.querySelector('.pr-modal'), s = document.querySelector('.pr-scroll'), cs = getComputedStyle(m); return { rows: document.querySelectorAll('#pr-body tr').length, scrollOverX: s.scrollWidth - s.clientWidth, scrollOverY: s.scrollHeight - s.clientHeight, modalOverX: m.scrollWidth - m.clientWidth, modalW: Math.round(m.getBoundingClientRect().width), vw: innerWidth, radius: cs.borderBottomLeftRadius + '/' + cs.borderBottomRightRadius, bottomOverflow: cs.overflowX + '/' + cs.overflowY }; });
  const g1600 = await geo();
  check('A long list of price records (it scrolls vertically) still has no sideways scrollbar: the window is as wide as it needs, with room for the vertical bar', g1600.rows >= 20 && g1600.scrollOverY > 0 && g1600.scrollOverX <= 0 && g1600.modalOverX <= 0 && g1600.modalW < g1600.vw - 24, JSON.stringify(g1600));
  check('...and the window keeps all four rounded corners', /^(?!0px)[0-9.]+px\/[0-9.]+px$/.test(g1600.radius), g1600.radius);
  await page.setViewportSize({ width: 1366, height: 900 }); await page.waitForTimeout(300);
  const g1366 = await geo();
  check('(also at 1366 wide)', g1366.scrollOverX <= 0 && g1366.modalOverX <= 0, JSON.stringify(g1366));
  await page.setViewportSize({ width: 1600, height: 900 }); await page.waitForTimeout(200);
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  for (const id of extra) await call(priceRecords, 'Delete', 'id=' + id);
  // ── a stack's Month ──
  await page.mouse.move(700, 700, { steps: 3 });
  await page.waitForTimeout(300);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  await page.locator('.st-picker .st-pick-opt', { hasText: 'test' }).click();
  await page.waitForSelector('#stack-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  const monthBtn = page.locator('.st-month-btn').first();
  check('A stack has a Month picker in its header, empty to begin with', (await monthBtn.textContent()).trim() === '+ Month');
  await monthBtn.click();
  const monthItems = await page.locator('.pr-stack-menu .ship-ctx-item').allTextContents();
  check('...offering Black Friday, Prime Day, then the calendar months, each tick-able', monthItems[0].trim().endsWith('Black Friday') && monthItems[1].trim().endsWith('Prime Day') && monthItems[2].trim().endsWith('January') && monthItems.length === 14, JSON.stringify(monthItems));
  await page.keyboard.press('Escape');
  check('Escape closes just that menu, not the stack window', (await page.locator('.pr-stack-menu').count()) === 0 && (await page.locator('#stack-overlay').isVisible()));
  await monthBtn.click();
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Black Friday' }).click();
  check('Ticking a month leaves the menu open, so another can be ticked too', (await page.locator('.pr-stack-menu').count()) === 1 && (await page.locator('.pr-stack-menu .ship-ctx-item.ctx-active').count()) === 1);
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Prime Day' }).click();
  await page.waitForTimeout(300);
  check('Any number of months can be ticked; they save on the stack ("Black Friday, Prime Day") and show on its button', (await monthBtn.textContent()).trim() === 'Black Friday, Prime Day' && turso.db.prepare("SELECT month m FROM payment_stacks WHERE id = ?").get(smallId).m === 'Black Friday,Prime Day');
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Prime Day' }).click();
  await page.waitForTimeout(250);
  check('Unticking one removes just that month', (await monthBtn.textContent()).trim() === 'Black Friday' && turso.db.prepare("SELECT month m FROM payment_stacks WHERE id = ?").get(smallId).m === 'Black Friday');
  await page.locator('.pr-stack-menu .ship-ctx-item', { hasText: 'Prime Day' }).click();
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  await page.locator('#st-done').click();
  await page.waitForTimeout(250);
  await page.mouse.move(700, 700, { steps: 3 });
  await page.waitForTimeout(300);
  await page.locator('#inv-stacks-btn').hover();
  await page.waitForSelector('.st-picker');
  const lines = await page.locator('.st-picker .st-pick-opt').allTextContents();
  check('The Payment Stacks list shows them after the merchant: "Life Extension | Black Friday, Prime Day | 20% test"', lines.some((l) => l.startsWith('Life Extension | Black Friday, Prime Day | ') && l.includes('20% test')), JSON.stringify(lines));
  await page.keyboard.type('black friday test');
  await page.waitForTimeout(150);
  check('...and typing the month finds it', (await page.locator('.st-picker .st-pick-opt').count()) === 1);
  await page.keyboard.press('Escape');
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(250);
  await page.locator('#pr-body tr[data-id="' + (await page.evaluate(() => [...document.querySelectorAll('#pr-body tr')].find((r) => r.querySelector('[data-f="merchant"]').value === 'Life Extension')?.dataset.id)) + '"] .pr-stack-btn').click();
  check('On a price record\'s stack menu the stack carries a Black Friday tag', (await page.locator('.pr-stack-menu .pr-sm-tag').allTextContents()).some((x) => x.includes('Black Friday') && x.includes('Prime Day')));
  await page.keyboard.press('Escape');
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  // ── Subtotal column ──
  await mon('zinc').click();
  await page.waitForSelector('#price-overlay', { state: 'visible' });
  await page.waitForTimeout(300);
  const heads2 = await page.locator('.pr-table thead th').allTextContents();
  check('The Price Records window has a Subtotal column just left of % Off', heads2.indexOf('Subtotal') >= 0 && heads2.indexOf('% Off') === heads2.indexOf('Subtotal') + 1, JSON.stringify(heads2));
  const leRow = page.locator('#pr-body tr').filter({ has: page.locator('input[data-f="merchant"][value="Life Extension"]') }).first();
  check('Subtotal = the lowest price less the stack\'s subtotal layers only: $30 less the 20% layer = $24.00 (Unit Price and Monthly are the all-in figures)', (await leRow.locator('.pr-sub').textContent()) === '$24.00', await leRow.locator('.pr-sub').textContent());
  await page.locator('#pr-done').click();
  await page.waitForTimeout(250);
  check('The Max total on the Inventory header is not teal (regular text colour)', await page.evaluate(() => { const c = (id) => getComputedStyle(document.getElementById(id)).color; return c('inv-cost-max') === getComputedStyle(document.documentElement).getPropertyValue('--ink') || c('inv-cost-max') === 'rgb(23, 26, 28)'; }) && (await page.evaluate(() => getComputedStyle(document.getElementById('inv-cost-optimal')).color)) !== 'rgb(23, 26, 28)');
  // ── Merchants: a central list in the Inventory header, with Lead Time and Notes ──
  {
    const dbm = () => turso.db.prepare('SELECT name, lead_time, notes FROM merchants ORDER BY name COLLATE NOCASE').all().map((r) => ({ ...r }));
    const geom = await page.evaluate(() => { const m = document.getElementById('inv-merchants-btn'), st = document.getElementById('inv-stacks-btn'), sc = document.getElementById('inv-scan-btn'); const r = (e) => e.getBoundingClientRect(); return { exists: !!m, text: m && m.textContent, leftOfStacks: r(m).right <= r(st).left, rightOfScan: r(m).left >= r(sc).right, sameRow: Math.abs(r(m).top - r(st).top) < 4 }; });
    check('The header has a "Merchants" button just left of Payment Stacks', geom.exists && geom.text === 'Merchants' && geom.leftOfStacks && geom.rightOfScan && geom.sameRow, JSON.stringify(geom));
    check('The merchants already on the price records (Amazon, iHerb, ...) are on the list the first time it is read', ['Amazon', 'iHerb'].every((n) => dbm().some((r) => r.name === n)), JSON.stringify(dbm()));
    // a merchant typed on a price record joins the list (and the database)
    await page.locator('#inv-body tr[data-key="zinc"] .inv-monthly').click();
    await page.waitForSelector('#price-overlay', { state: 'visible' });
    await page.locator('#pr-add').click(); await page.waitForTimeout(400);
    const lastM = page.locator('#pr-body tr .pr-merchant').last();
    await lastM.fill('Quasar Vitamins'); await lastM.press('Enter');
    await page.waitForFunction(() => (window._INV_MERCHANTS || []).some((m) => m.name === 'Quasar Vitamins' && m.id != null), null, { timeout: 5000 });
    check('A merchant entered on a Price Record is added to the central list and saved to the database', dbm().some((r) => r.name === 'Quasar Vitamins' && r.lead_time === '' && r.notes === ''), JSON.stringify(dbm()));
    await lastM.fill('quasar vitamins'); await lastM.press('Enter'); await page.waitForTimeout(300);
    check('...typing it again with other capitals does not add a second one', dbm().filter((r) => r.name.toLowerCase() === 'quasar vitamins').length === 1);
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    // the dropdown
    await page.locator('#inv-merchants-btn').hover();
    await page.waitForSelector('.mr-picker', { timeout: 3000 });
    const mrows = await page.locator('.mr-picker .mr-pick-opt .stp-m').allTextContents();
    check('Hovering it lists every merchant A-Z', mrows.length === dbm().length && mrows.join('|') === [...mrows].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })).join('|') && mrows.includes('Quasar Vitamins'), JSON.stringify(mrows));
    await page.locator('.mr-picker .inv-picker-search').fill('quasar');
    check('Typing narrows it', (await page.locator('.mr-picker .mr-pick-opt').count()) === 1);
    await page.locator('.mr-picker .mr-pick-opt').click();
    await page.waitForSelector('#merchant-overlay', { state: 'visible' });
    check('Clicking one opens its window (named for it), with Lead Time and Notes', (await page.locator('#mr-name').textContent()) === 'Quasar Vitamins' && (await page.locator('#mr-lead').count()) === 1 && (await page.locator('#mr-notes').count()) === 1);
    check('...which says what uses it, and its Delete button is live (it is never greyed out)', /Used by 1 price record/.test(await page.locator('#mr-use').textContent()) && !(await page.locator('#mr-del').isDisabled()));
    await page.locator('#mr-lead').fill('1 - 2'); await page.locator('#mr-lead').press('Enter');
    await page.locator('#mr-notes').fill('Free shipping over $50'); await page.locator('#mr-notes').blur();
    await page.waitForFunction(() => { const m = (window._INV_MERCHANTS || []).find((x) => x.name === 'Quasar Vitamins'); return m && m.lead_time === '1-2' && m.notes; });
    await page.waitForTimeout(400);
    check('Lead Time ("1 - 2" -> 1-2) and Notes are saved to the database', JSON.stringify(dbm().find((r) => r.name === 'Quasar Vitamins')) === JSON.stringify({ name: 'Quasar Vitamins', lead_time: '1-2', notes: 'Free shipping over $50' }), JSON.stringify(dbm()));
    await page.locator('#mr-lead').fill('soon'); await page.locator('#mr-lead').press('Enter');
    check('A Lead Time that is not days is refused: it goes back to what was saved', (await page.locator('#mr-lead').inputValue()) === '1-2');
    await page.keyboard.press('Escape');
    check('Escape closes the window and leaves Inventory open', !(await page.locator('#merchant-overlay').isVisible()) && (await page.locator('#inv-modal-ov').evaluate((e) => e.classList.contains('open'))));
    await page.locator('#inv-merchants-btn').hover();
    await page.waitForSelector('.mr-picker');
    const line = await page.locator('.mr-picker .mr-pick-opt', { hasText: 'Quasar' }).textContent();
    check('The list shows each merchant\'s Lead Time and Notes', line.includes('1-2 days') && line.includes('Free shipping over $50'), line);
    // add one from the list; an unused one can be deleted
    await page.locator('.mr-picker .inv-picker-search').fill('Temp Co');
    await page.locator('.mr-picker .mr-pick-new').click();
    await page.waitForSelector('#merchant-overlay', { state: 'visible' });
    await page.waitForFunction(() => (window._INV_MERCHANTS || []).some((m) => m.name === 'Temp Co' && m.id != null));
    check('Typing a new name in the list offers "+ Add", which puts it on the list and opens its window', dbm().some((r) => r.name === 'Temp Co') && (await page.locator('#mr-name').textContent()) === 'Temp Co' && !(await page.locator('#mr-del').isDisabled()));
    await page.locator('#mr-del').click(); await page.waitForTimeout(500);
    check('An unused merchant can be deleted', !dbm().some((r) => r.name === 'Temp Co') && !(await page.locator('#merchant-overlay').isVisible()));
    // Delete on a merchant that price records use: asks, then clears the name from those records and removes it from the list
    await page.locator('#inv-body tr[data-key="zinc"] .inv-monthly').click();
    await page.waitForSelector('#price-overlay', { state: 'visible' });
    await page.locator('#pr-add').click(); await page.waitForTimeout(400);
    const doomedM = page.locator('#pr-body tr .pr-merchant').last();
    await doomedM.fill('Doomed Co'); await doomedM.press('Enter');
    await page.waitForFunction(() => (window._INV_MERCHANTS || []).some((m) => m.name === 'Doomed Co' && m.id != null), null, { timeout: 5000 });
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    const doomedRows = () => turso.db.prepare("SELECT count(*) AS n FROM price_records WHERE lower(trim(merchant)) = 'doomed co'").get().n;
    const allRows = () => turso.db.prepare('SELECT count(*) AS n FROM price_records').get().n;
    const rowsBefore = allRows();
    await page.locator('#inv-merchants-btn').hover(); await page.waitForSelector('.mr-picker');
    await page.locator('.mr-picker .inv-picker-search').fill('doomed');
    await page.locator('.mr-picker .mr-pick-opt').click();
    await page.waitForSelector('#merchant-overlay', { state: 'visible' });
    check('Delete on a merchant that a price record uses: the window says so and the button works', /Used by 1 price record/.test(await page.locator('#mr-use').textContent()) && !(await page.locator('#mr-del').isDisabled()) && doomedRows() === 1);
    // a payment stack that still belongs to it: refused, in words, nothing asked and nothing changed (the stack is faked on the page; the server side is checked above)
    await page.evaluate(() => { window._INV_STACKS = window._INV_STACKS || []; window._INV_STACKS.push({ id: 987654, merchant: 'Doomed Co', layers: [], months: [] }); });
    let asked = 0; const onDlg = (d) => { asked++; d.dismiss(); }; page.on('dialog', onDlg);
    await page.locator('#mr-del').click(); await page.waitForTimeout(200);
    check('...with a payment stack still on it: it explains why in the window (no confirm, nothing deleted)', /payment stack still belongs/.test(await page.locator('#mr-use').textContent()) && asked === 0 && (await page.locator('#merchant-overlay').isVisible()) && dbm().some((r) => r.name === 'Doomed Co') && doomedRows() === 1, await page.locator('#mr-use').textContent());
    await page.evaluate(() => { window._INV_STACKS = window._INV_STACKS.filter((s) => s.id !== 987654); });
    await page.locator('#mr-del').click(); await page.waitForTimeout(250); // (the stack is gone: now it asks, and "Cancel" answers it)
    check('Cancel on the confirmation leaves the merchant and its record alone', asked === 1 && dbm().some((r) => r.name === 'Doomed Co') && doomedRows() === 1 && (await page.locator('#merchant-overlay').isVisible()));
    page.off('dialog', onDlg);
    let msg = ''; page.once('dialog', (d) => { msg = d.message(); d.accept(); });
    await page.locator('#mr-del').click();
    await page.waitForFunction(() => !(window._INV_MERCHANTS || []).some((m) => m.name === 'Doomed Co'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    check('The confirmation says what will happen (cleared from 1 price record, prices stay)', /Doomed Co/.test(msg) && /cleared from 1 price record/.test(msg) && /prices stay/.test(msg), msg);
    check('OK: the merchant is gone from the list and the database, its price record is kept with the Merchant cleared, and the window closes', !dbm().some((r) => r.name === 'Doomed Co') && doomedRows() === 0 && allRows() === rowsBefore && !(await page.locator('#merchant-overlay').isVisible()));
    check('...and the page forgot the name too (the record on screen no longer carries it)', await page.evaluate(() => !(window._INV_PRICE_RECORDS || []).some((r) => /doomed co/i.test(r.merchant || ''))));
    // it is all still there in a later session
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => (window._INV_MERCHANTS || []).some((m) => m.name === 'Quasar Vitamins'), null, { timeout: 15000 });
    check('A later session loads the list back from the database', await page.evaluate(() => { const m = window._INV_MERCHANTS.find((x) => x.name === 'Quasar Vitamins'); return !!m && m.lead_time === '1-2' && m.notes === 'Free shipping over $50' && !window._INV_MERCHANTS.some((x) => x.name === 'Temp Co'); }));
    await openInv();
  }
  // closing Inventory with nothing edited does not recalculate the whole board
  await page.evaluate(() => { window._INV_DIRTY = false; window.__syncCalls = 0; const o = window.InventoryWriter.syncBoard; window.InventoryWriter.syncBoard = (...a) => { window.__syncCalls++; return o(...a); }; });
  await page.locator('#inv-modal-close').click();
  check('While the Inventory window fades out it no longer takes the pointer (the board under it is usable straight away)', await page.evaluate(() => { const o = document.getElementById('inv-modal-ov'); return o.classList.contains('closing') && getComputedStyle(o).pointerEvents === 'none'; }));
  await page.waitForTimeout(900);
  check('Closing Inventory without having edited anything pushes nothing to the board (that recalculation made the page sluggish for seconds)', (await page.evaluate(() => window.__syncCalls)) === 0);
  check('Price records: no page errors', errs.length === 0, JSON.stringify(errs));
  await ctx.close();
} finally {
  await browser.close(); server.close(); await turso.close();
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
