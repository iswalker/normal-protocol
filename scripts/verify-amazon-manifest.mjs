// Offline check of the board half of the Amazon sync: which items it would ever touch, and what it asks for.
import { buildManifest, asinOf } from './amazon-sync.mjs';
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
  it('real', 'oA', { recur: 6 }),
  it('later', 'oA2', { recur: 6, autoship_every: 6 }),
  it('ghost', 'oA2', { recur_source: 'real' }),
  it('wrongMerchant', 'oI'),
  it('placed', 'oP', { autoship_link: 'https://www.amazon.com/dp/B000000001/' }),
  it('noLink', 'oA', { autoship_link: null }),
  it('noQty', 'oA', { order_qty_bottles: 0, autoship_link: 'https://www.amazon.com/dp/B000000002/' }),
  it('other', 'oA', { autoship_link: 'https://www.amazon.com/dp/B000000003/', autoship_every: 12, autoship_next_date: '2027-01-05' }),
  it('loose', null),
];
let m = buildManifest({ orders, items });
check('Only real Amazon items that are still Staged, with a quantity and an Amazon link, are listed (not other merchants, placed orders, projected copies, link-less ones)', JSON.stringify(m.map((e) => e.itemId).sort()) === '["other","real"]', JSON.stringify(m.map((e) => e.itemId)));
const real = m.find((e) => e.itemId === 'real');
check('An item asks for its quantity, its Repeats Every (falling back to ev N mo), and the month of its Autoship date (its order\'s when it has none)', real.asin === 'B00GK618MM' && real.qty === 2 && real.everyMonths === 6 && real.nextDelivery.year === 2026 && real.nextDelivery.month === 12, JSON.stringify(real));
check('The Autoship date of the order wins over a stale date on the item itself', m.find((e) => e.itemId === 'other').nextDelivery.month === 12 && m.find((e) => e.itemId === 'other').nextDelivery.year === 2026, JSON.stringify(m.find((e) => e.itemId === 'other').nextDelivery));
check('The same product in a later month is noted, not asked for', real.later.length === 1 && real.later[0].itemId === 'later', JSON.stringify(real.later));
check('Repeats Every above what Amazon allows is flagged, not silently changed', m.find((e) => e.itemId === 'other').problems.some((p) => /more than Amazon allows/.test(p)) && real.problems.length === 0, JSON.stringify(m.map((e) => e.problems)));
console.log('\n' + pass + '/' + (pass + fail) + ' passed'); process.exit(fail ? 1 : 0);
