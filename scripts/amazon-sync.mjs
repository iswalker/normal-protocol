/* Amazon Subscribe & Save sync -- the BOARD half (read-only).
     node scripts/amazon-sync.mjs            prints what Amazon should look like, from the live board (one SELECT-only read)
     node scripts/amazon-sync.mjs --due      the nightly gate: is a full sync due tonight? (an Amazon order item's Autoship date is tomorrow or today, US Eastern)
                                             also arriveBy: the day of the month Amazon should deliver on (soonest board date + 6 days)
     node scripts/amazon-sync.mjs --board    prints the items of Staged Amazon orders by month, compact: [{y, m, a: [ASINs], n: [names without a link]}] (feeds scripts/amazon-extras.js)
   The clicking half is done in the user's own logged-in Chrome (Claude in Chrome) following scripts/amazon-sync.md.

   Rules (push only, the board is the source of truth):
     * only items of an order whose Merchant is "Amazon" and that are still Staged (not placed yet)
     * only real cards (not the projected copies of a recurring item), with a quantity, and an Autoship Link holding an Amazon product
       URL -- the ASIN in it (…/dp/B00GK618MM/…) is the key; an item without one is never touched
     * and only if the product is then found on Amazon's Subscribe & Save page by that same ASIN (otherwise nothing is done)
     * if one ASIN is on the board in several months, the earliest is the next delivery; the rest are listed as "later" and ignored
   Fields: qty = the card's quantity; everyMonths = its Repeats Every (the interval stored at Amazon; falls back to the item's own
   ev N mo); next delivery = the Autoship date of its order (the item's own when the order has none) as a month + year -- Amazon delivers on a fixed day
   (the 11th on this account) and the board's date is the day to edit by, so only the month is matched. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const asinOf = (link) => { const m = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?]|$)/i.exec(String(link || '')); return m ? m[1].toUpperCase() : null; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNo = (name) => MONTHS.indexOf(String(name || '').trim().slice(0, 3).toLowerCase()) + 1;
const MAX_AMAZON_MONTHS = 12; // (a subscription's own schedule panel offers 2-8 weeks and 1-6 and 12 months; the new-subscription picker stops at 6)

// every item of a Staged order named Amazon (a projected copy takes the ASIN of the item it comes from), for the "on Amazon, not on the board" check
export function boardAmazonItems({ orders, items }) {
  const orderById = new Map(orders.map((o) => [o.order_id, o]));
  const linkOf = new Map(items.map((i) => [i.order_item_id, i.autoship_link]));
  const out = [];
  for (const it of items) {
    const o = it.order_id ? orderById.get(it.order_id) : null;
    if (!o || String(o.merchant || '').trim().toLowerCase() !== 'amazon' || (o.status && o.status !== 'Staged') || it.supplement === '__divider__') continue;
    const m = monthNo(o.month); if (!m) continue;
    out.push({ a: asinOf(it.autoship_link || (it.recur_source ? linkOf.get(it.recur_source) : null)), n: it.supplement, y: Number(o.year), m });
  }
  return out;
}

// the same, one entry per month (what amazon-extras.js takes)
export function groupBoard(list) {
  const g = new Map();
  for (const b of list) {
    const k = b.y * 100 + b.m;
    if (!g.has(k)) g.set(k, { y: b.y, m: b.m, a: [], n: [] });
    const e = g.get(k);
    if (b.a) { if (!e.a.includes(b.a)) e.a.push(b.a); } else if (!e.n.includes(b.n)) e.n.push(b.n);
  }
  return [...g.values()].sort((x, y) => x.y * 100 + x.m - (y.y * 100 + y.m));
}

// The nightly gate. An item whose Autoship date (the day to edit by) is TOMORROW or TODAY needs the full sync tonight: the eve, and the day
// itself, so whichever night the order gets locked on Amazon's side the last state is already there. Any other night nothing is done.
// A date that moves is caught by the next night's check. `today` is YYYY-MM-DD (US Eastern when called from the command line).
export function syncDue(items, today) {
  const dayNo = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; };
  const t0 = dayNo(today);
  const hits = [];
  for (const e of items) {
    const d = dayNo(e.boardDate);
    if (d == null || t0 == null) continue;
    const away = d - t0;
    if (away === 1 || away === 0) hits.push({ asin: e.asin, name: e.name, boardDate: e.boardDate, daysAway: away, why: away === 1 ? 'ships tomorrow (the eve)' : 'ships today (the day itself)' });
  }
  return { today, due: hits.length > 0, items: hits };
}

// Amazon's arrival date is 6 days after the board's Autoship date (the board's is the day the order is locked, Amazon's the target arrival:
// 12/5 -> 12/11). Amazon keeps ONE "arrive by the Nth" day for its monthly subscriptions, so the soonest upcoming date on the board decides it.
export const ARRIVAL_LAG_DAYS = 6;
export function arriveBy(items, today) {
  const dayNo = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; };
  const t0 = dayNo(today);
  let best = null;
  for (const e of items) { const d = dayNo(e.boardDate); if (d != null && t0 != null && d >= t0 && (best == null || d < best.d)) best = { d, iso: e.boardDate.slice(0, 10) }; }
  if (!best) return null;
  const x = new Date((best.d + ARRIVAL_LAG_DAYS) * 86400000); // (UTC day arithmetic: no daylight-saving drift)
  const pad = (n) => String(n).padStart(2, '0');
  return { basis: best.iso, arriveOn: x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()), day: x.getUTCDate() };
}

export function buildManifest({ orders, items }) {
  const orderById = new Map(orders.map((o) => [o.order_id, o]));
  const found = [];
  for (const it of items) {
    const o = it.order_id ? orderById.get(it.order_id) : null;
    const asin = asinOf(it.autoship_link);
    if (!o || !asin || it.recur_source || !(Number(it.order_qty_bottles) > 0)) continue;
    if (String(o.merchant || '').trim().toLowerCase() !== 'amazon') continue;
    if (o.status && o.status !== 'Staged') continue;
    const date = o.autoship_next_date || it.autoship_next_date || null; // (an item takes its order's date; its own is only for an order without one)
    const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || '');
    const every = Number(it.autoship_every) > 0 ? Number(it.autoship_every) : Number(it.recur) > 0 ? Math.min(Number(it.recur), 6) : null; // (no Repeats Every: the item's ev N mo, 6 at most)
    found.push({
      asin, name: it.supplement, qty: Number(it.order_qty_bottles), everyMonths: every,
      boardDate: date, nextDelivery: dm ? { year: +dm[1], month: +dm[2] } : (monthNo(o.month) ? { year: Number(o.year), month: monthNo(o.month) } : null),
      itemId: it.order_item_id, orderId: it.order_id, orderMonth: o.month, orderYear: Number(o.year),
      problems: [
        ...(every == null ? ['no Repeats Every (nor ev N mo) on the board'] : every > MAX_AMAZON_MONTHS ? ['Repeats Every ' + every + ' is more than Amazon offers (' + MAX_AMAZON_MONTHS + ' months at most)'] : []),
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
  if (process.argv.includes('--due')) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const m = buildManifest({ orders, items });
    const r = syncDue(m, today);
    console.log(JSON.stringify({ ...r, arriveBy: arriveBy(m, today), linkedItems: m.length, dates: [...new Set(m.map((e) => e.boardDate).filter(Boolean))].sort() }, null, 1));
    return;
  }
  if (process.argv.includes('--board')) { console.log(JSON.stringify(groupBoard(boardAmazonItems({ orders, items })))); return; }
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), items: buildManifest({ orders, items }) }, null, 2));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message); process.exit(1); });
