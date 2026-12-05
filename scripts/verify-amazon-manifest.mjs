// Offline check of the board half of the Amazon sync: which items it would ever touch, and what it asks for.
import fs from 'node:fs';
import { buildManifest, boardAmazonItems, groupBoard, syncDue, arriveBy, asinOf } from './amazon-sync.mjs';
const amazonExtras = new Function(fs.readFileSync(new URL('./amazon-extras.js', import.meta.url), 'utf8') + '; return amazonExtras;')();
let pass = 0, fail = 0;
const check = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  →  ' + (extra || ''))); };
const L = 'https://www.amazon.com/dp/B00GK618MM/ref=sns_myd_detail_page?th=1';
check('The ASIN is read out of a product URL (any extra path / query)', asinOf(L) === 'B00GK618MM' && asinOf('https://www.amazon.com/Some-Name/dp/b00gk618mm') === 'B00GK618MM' && asinOf('https://www.amazon.com/gp/product/B00GK618MM?x=1') === 'B00GK618MM');
check('...and nothing from other links', asinOf('https://iherb.com/pr/x/1234') === null && asinOf('') === null && asinOf(null) === null);
const orders = [
  { order_id: 'oA', month: 'Dec', year: '2026', merchant: 'Amazon', status: 'Staged', autoship_next_date: '2026-12-05' },
  { order_id: 'oA2', month: 'Jun', year: '2027', merchant: ' amazon ', status: 'Staged', autoship_next_date: '2027-06-05' },
  { order_id: 'oI', month: 'Dec', year: '2026', merchant: 'iHerb', status: 'Staged', autoship_next_date: '2026-12-05' },
  { order_id: 'oP', month: 'Nov', year: '2026', merchant: 'Amazon', status: 'Ordered', autoship_next_date: '2026-11-05' },
];
const it = (id, order, extra) => ({ order_item_id: id, order_id: order, supplement: id, order_qty_bottles: 2, recur: null, recur_source: null, autoship_link: L, autoship_next_date: null, autoship_every: null, ...extra });
const items = [
  it('real', 'oA', { recur: 12 }), // (no Repeats Every: its ev 12 mo, capped at 6 for Amazon)
  it('later', 'oA2', { recur: 6, autoship_every: 6 }),
  it('ghost', 'oA2', { recur_source: 'real' }),
  it('wrongMerchant', 'oI'),
  it('placed', 'oP', { autoship_link: 'https://www.amazon.com/dp/B000000001/' }),
  it('noLink', 'oA', { autoship_link: null }),
  it('noQty', 'oA', { order_qty_bottles: 0, autoship_link: 'https://www.amazon.com/dp/B000000002/' }),
  it('other', 'oA', { autoship_link: 'https://www.amazon.com/dp/B000000003/', autoship_every: 18, autoship_next_date: '2027-01-05' }),
  it('loose', null),
];
let m = buildManifest({ orders, items });
check('Only real Amazon items that are still Staged, with a quantity and an Amazon link, are listed (not other merchants, placed orders, projected copies, link-less ones)', JSON.stringify(m.map((e) => e.itemId).sort()) === '["other","real"]', JSON.stringify(m.map((e) => e.itemId)));
const real = m.find((e) => e.itemId === 'real');
check('An item asks for its quantity, its Repeats Every (falling back to ev N mo), and the month of its Autoship date (its order\'s when it has none)', real.asin === 'B00GK618MM' && real.qty === 2 && real.everyMonths === 6 && real.nextDelivery.year === 2026 && real.nextDelivery.month === 12, JSON.stringify(real));
check('The Autoship date of the order wins over a stale date on the item itself', m.find((e) => e.itemId === 'other').nextDelivery.month === 12 && m.find((e) => e.itemId === 'other').nextDelivery.year === 2026, JSON.stringify(m.find((e) => e.itemId === 'other').nextDelivery));
check('The same product in a later month is noted, not asked for', real.later.length === 1 && real.later[0].itemId === 'later', JSON.stringify(real.later));
check('Repeats Every above what Amazon allows is flagged, not silently changed', m.find((e) => e.itemId === 'other').problems.some((p) => /more than Amazon offers/.test(p)) && real.problems.length === 0, JSON.stringify(m.map((e) => e.problems)));
// ── "on Amazon but not on the board" ──
const board = boardAmazonItems({ orders, items });
check('The board feed lists every item of a Staged Amazon order, a projected copy under the ASIN of its source, none from other merchants / placed orders', board.length === 6 && board.filter((b) => b.a === 'B00GK618MM').length === 3 && !board.some((b) => b.n === 'wrongMerchant' || b.n === 'placed'), JSON.stringify(board));
const tiles = [
  { asin: 'B00GK618MM', title: 'BulkSupplements.com D-Ribose - Energy Supplements', next: 'Dec 11', qty: 2, every: 6, unit: 'month' }, // on the board (Dec 2026, asin matches)
  { asin: 'B000000009', title: 'Some Protein Powder | whey isolate', next: 'Dec 11', qty: 1, every: 6, unit: 'week' }, // NOT on the board
  { asin: 'B0000000AB', title: 'noLink Supplement 90 caps', next: 'Dec 11', qty: 1, every: 1, unit: 'month' }, // the board's unlinked "noLink" is that product
  { asin: 'B00GK618MM', title: 'D-Ribose again, next delivery in June', next: 'Jun 11', qty: 1, every: 6, unit: 'month' }, // same product, a month the board has it (Jun 2027 order, via its source)
  { asin: 'B0000000CD', title: 'Far away thing', next: 'Mar 11', qty: 3, every: 3, unit: 'month' }, // a month with no Amazon order on the board
];
const grouped = groupBoard(board);
check('The board feed is grouped by month, linked ASINs apart from the names of unlinked items', grouped.length === 2 && grouped[0].m === 12 && grouped[0].a.includes('B00GK618MM') && grouped[0].n.includes('noLink') && grouped[1].y === 2027, JSON.stringify(grouped));
const lines = amazonExtras(tiles, grouped, '2026-12-03');
const text = lines.join('\n');
check('Items on Amazon that are not on the board are listed under their delivery month (the one on the board is not)', /Dec 2026 delivery: 2 on Amazon/.test(text) && /Some Protein Powder/.test(text) && !/D-Ribose/.test(text), text);
check('...with quantity and interval', /Some Protein Powder.*\(1 every 6 weeks\)/.test(text) && /noLink Supplement 90 caps.*\(1 every 1 month\)/.test(text), text);
check('...an unlinked board item that looks like it is offered as the likely match', /noLink Supplement 90 caps.*looks like the board's "noLink"/.test(text), text);
check('...only the soonest delivery month is reported (not the later ones)', !/Far away/.test(text) && !/Mar 2027/.test(text) && !/Also on Amazon/.test(text) && lines.filter((l) => /delivery:/.test(l)).length === 1, text);
check('...and a clean board says so', amazonExtras([tiles[0]], grouped, '2026-12-03')[0] === 'Every item on Amazon for the Dec 2026 delivery is on the board.', amazonExtras([tiles[0]], grouped, '2026-12-03').join('|'));
// ── the nightly gate: a sync is due the night BEFORE an Autoship date and on the night OF it ──
{
  const at = (d) => ({ asin: 'B00GK618MM', name: 'x', boardDate: d });
  const names = (r) => r.items.map((i) => i.why.split(' ')[1]).join(',');
  check('Nightly gate: an Autoship date of tomorrow is due (the eve)', syncDue([at('2026-12-05')], '2026-12-04').due && syncDue([at('2026-12-05')], '2026-12-04').items[0].daysAway === 1);
  check('...and the date itself is due (the day of)', syncDue([at('2026-12-05')], '2026-12-05').due && syncDue([at('2026-12-05')], '2026-12-05').items[0].daysAway === 0);
  check('...but not two days before, nor the day after (it is over by then)', !syncDue([at('2026-12-05')], '2026-12-03').due && !syncDue([at('2026-12-05')], '2026-12-06').due);
  check('...across a month and a year end (12/31 -> eve of 1/1)', syncDue([at('2027-01-01')], '2026-12-31').due && syncDue([at('2027-03-01')], '2027-02-28').due && !syncDue([at('2027-03-01')], '2027-02-27').due);
  check('...any one item makes the night due, and the others are listed only if they are', (() => { const r = syncDue([at('2027-06-05'), { ...at('2026-12-05'), name: 'soon' }, at('2026-12-20')], '2026-12-04'); return r.due && r.items.length === 1 && r.items[0].name === 'soon'; })());
  check('...an item with no date, or no items at all, is never due', !syncDue([at(null), at(undefined), at('')], '2026-12-04').due && !syncDue([], '2026-12-04').due);
}
// ── Amazon's arrival day = the soonest board date + 6 days ──
{
  const at = (d) => ({ asin: 'B00GK618MM', name: 'x', boardDate: d });
  const a = arriveBy([at('2026-12-05'), at('2027-01-05')], '2026-12-04');
  check('Arrival day: a board date of 12/5 means Amazon arrives on the 11th (12/11)', a && a.basis === '2026-12-05' && a.arriveOn === '2026-12-11' && a.day === 11, JSON.stringify(a));
  const b = arriveBy([at('2026-12-06'), at('2027-01-06')], '2026-12-05');
  check('...and the board date moved to 12/6 means the 12th (12/12)', b && b.arriveOn === '2026-12-12' && b.day === 12, JSON.stringify(b));
  check('...the SOONEST upcoming date decides it (a date already past does not)', arriveBy([at('2026-12-01'), at('2027-01-09')], '2026-12-05').day === 15 && arriveBy([at('2026-12-01'), at('2027-01-09')], '2026-12-05').basis === '2027-01-09');
  check('...it can roll into the next month (12/28 -> 1/3) and year', arriveBy([at('2026-12-28')], '2026-12-05').arriveOn === '2027-01-03' && arriveBy([at('2026-12-28')], '2026-12-05').day === 3);
  check('...with nothing upcoming there is no answer', arriveBy([at('2026-11-01'), at(null)], '2026-12-05') === null && arriveBy([], '2026-12-05') === null);
}
console.log('\n' + pass + '/' + (pass + fail) + ' passed'); process.exit(fail ? 1 : 0);
