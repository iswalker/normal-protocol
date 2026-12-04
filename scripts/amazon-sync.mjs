/* Amazon Subscribe & Save sync -- the BOARD half (read-only).
     node scripts/amazon-sync.mjs            prints what Amazon should look like, from the live board (one SELECT-only read)
   The clicking half is done in the user's own logged-in Chrome (Claude in Chrome) following scripts/amazon-sync.md.

   Rules (push only, the board is the source of truth):
     * only items of an order whose Merchant is "Amazon" and that are still Staged (not placed yet)
     * only real cards (not the projected copies of a recurring item), with a quantity, and an Autoship Link holding an Amazon product
       URL -- the ASIN in it (…/dp/B00GK618MM/…) is the key; an item without one is never touched
     * nothing outside the allow-list in amazon-sync.config.json (empty list = every linked item)
     * if one ASIN is on the board in several months, the earliest is the next delivery; the rest are listed as "later" and ignored
   Fields: qty = the card's quantity; everyMonths = its Repeats Every (the interval stored at Amazon; falls back to the item's own
   ev N mo); next delivery = the item's Autoship date (which is its order's) as a month + year -- Amazon delivers on a fixed day
   (the 11th on this account) and the board's date is the day to edit by, so only the month is matched. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const asinOf = (link) => { const m = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?]|$)/i.exec(String(link || '')); return m ? m[1].toUpperCase() : null; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNo = (name) => MONTHS.indexOf(String(name || '').trim().slice(0, 3).toLowerCase()) + 1;
const MAX_AMAZON_MONTHS = 6; // (Amazon offers 2/3/5/6/7 weeks and 1-6 months)

export function buildManifest({ orders, items, allow = [] }) {
  const orderById = new Map(orders.map((o) => [o.order_id, o]));
  const allowSet = new Set((allow || []).map((a) => String(a).toUpperCase()));
  const found = [];
  for (const it of items) {
    const o = it.order_id ? orderById.get(it.order_id) : null;
    const asin = asinOf(it.autoship_link);
    if (!o || !asin || it.recur_source || !(Number(it.order_qty_bottles) > 0)) continue;
    if (String(o.merchant || '').trim().toLowerCase() !== 'amazon') continue;
    if (o.status && o.status !== 'Staged') continue;
    if (allowSet.size && !allowSet.has(asin)) continue;
    const date = it.autoship_next_date || o.autoship_next_date || null;
    const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || '');
    const every = Number(it.autoship_every) > 0 ? Number(it.autoship_every) : Number(it.recur) > 0 ? Number(it.recur) : null;
    found.push({
      asin, name: it.supplement, qty: Number(it.order_qty_bottles), everyMonths: every,
      boardDate: date, nextDelivery: dm ? { year: +dm[1], month: +dm[2] } : (monthNo(o.month) ? { year: Number(o.year), month: monthNo(o.month) } : null),
      itemId: it.order_item_id, orderId: it.order_id, orderMonth: o.month, orderYear: Number(o.year),
      problems: [
        ...(every == null ? ['no Repeats Every (nor ev N mo) on the board'] : every > MAX_AMAZON_MONTHS ? ['Repeats Every ' + every + ' is more than Amazon allows (' + MAX_AMAZON_MONTHS + ' months)'] : []),
        ...(dm ? [] : ['no Autoship date']),
      ],
    });
  }
  const when = (e) => (e.nextDelivery ? e.nextDelivery.year * 12 + e.nextDelivery.month : Infinity);
  const byAsin = new Map();
  for (const e of found.sort((a, b) => when(a) - when(b) || a.itemId.localeCompare(b.itemId))) {
    if (!byAsin.has(e.asin)) byAsin.set(e.asin, { ...e, later: [] });
    else byAsin.get(e.asin).later.push({ itemId: e.itemId, orderMonth: e.orderMonth, orderYear: e.orderYear });
  }
  return [...byAsin.values()];
}

async function main() {
  const env = Object.fromEntries(fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
  const url = env.TURSO_URL.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '') + '/v2/pipeline';
  const q = async (sql) => {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURSO_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql } }, { type: 'close' }] }) });
    const j = await r.json(); if (!r.ok || j.results[0].type !== 'ok') throw new Error('Turso: ' + JSON.stringify(j).slice(0, 300));
    const res = j.results[0].response.result;
    return res.rows.map((row) => Object.fromEntries(res.cols.map((c, i) => [c.name, row[i].type === 'null' ? null : row[i].value])));
  };
  const hasEvery = (await q("SELECT name FROM pragma_table_info('order_items') WHERE name = 'autoship_every'")).length > 0;
  const orders = await q('SELECT order_id, month, year, merchant, status, autoship_next_date FROM orders');
  const items = await q('SELECT order_item_id, order_id, supplement, order_qty_bottles, recur, recur_source, autoship_link, autoship_next_date, ' + (hasEvery ? 'autoship_every' : 'NULL AS autoship_every') + ' FROM order_items');
  let allow = [];
  try { allow = JSON.parse(fs.readFileSync(new URL('./amazon-sync.config.json', import.meta.url), 'utf8')).allow || []; } catch { /* no config: every linked item */ }
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), allow, items: buildManifest({ orders, items, allow }) }, null, 2));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message); process.exit(1); });
