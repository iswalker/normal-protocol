/* (Code map: see CLAUDE.md, "Data model (pricing)".)
    /api/payment-stacks — a merchant's Payment Stacks: the discounts that stack on top of a price when paying there
   (e.g. "10% Black Friday sale + 4% loyalty + 3% card"). A stack is made of Stack Layers (see stack-layers.js):
   a name, a % off, and whether it "affects the subtotal" (is taken off the lowest price) or comes off the subtotal
   afterwards (in parallel with the other such layers). A Price Record points at a stack with price_records.payment_stack_id.

     GET    /api/payment-stacks[?merchant=X]   every stack with its layers: [{ id, merchant, sort_order, layers: [...] }]
     POST   /api/payment-stacks                create  { merchant ('' = not known yet), layers?: [{ name, percent, affects_subtotal }] }
     PATCH  /api/payment-stacks?id=N           { merchant }
     DELETE /api/payment-stacks?id=N           remove it, its layers, and un-attach it from any price record

   Stacks belong to a merchant by NAME (the Merchant text on a Price Record), so they are shared by every item bought there. */
import { touchSyncMeta } from './meta.js';
import { ensurePriceTable } from './price-records.js';

function httpUrl(env) {
  return env.TURSO_URL.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
}
export async function pipeline(env, requests) {
  const res = await fetch(`${httpUrl(env)}/v2/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURSO_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests }),
  });
  if (!res.ok) throw new Error(`Turso ${res.status}: ${await res.text()}`);
  const data = await res.json();
  for (const r of data.results) {
    if (r.type !== 'ok') throw new Error('Statement failed: ' + JSON.stringify(r.error || r));
  }
  return data;
}

const NULL = { type: 'null' };
export const T = (v) => ({ type: 'text', value: v == null ? '' : String(v) });
export const N = (v) => {
  if (v == null || v === '') return NULL;
  const n = Number(v);
  return Number.isFinite(n) ? { type: 'float', value: n } : NULL;
};
export const I = (v) => ({ type: 'integer', value: String(Math.round(Number(v))) });
export const cell = (c) => (!c || c.type === 'null' ? null : c.value);
const num = (c) => { const v = cell(c); return v == null ? null : Number(v); };

const STACK_DDL = `CREATE TABLE IF NOT EXISTS payment_stacks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant   TEXT    NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
)`;
const LAYER_DDL = `CREATE TABLE IF NOT EXISTS stack_layers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  stack_id         INTEGER NOT NULL,
  name             TEXT    NOT NULL DEFAULT '',
  percent          REAL,
  affects_subtotal INTEGER NOT NULL DEFAULT 0,
  sort_order       INTEGER NOT NULL DEFAULT 0
)`;
// A layer's Excluded Items: the Inventory items (by id) it does not apply to -- stored as JSON text, e.g. "[12,15]"
export const normExcluded = (v) => {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } }
  if (!Array.isArray(a)) a = [];
  return JSON.stringify([...new Set(a.map(Number).filter((n) => Number.isInteger(n) && n > 0))]);
};
// A layer's Excluded Brands: the Brand names (price_records.brand) it does NOT apply to; stored as a JSON array, each name once (case ignored)
export const normBrands = (v) => {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } }
  if (!Array.isArray(a)) a = [];
  const seen = new Set(), out = [];
  a.forEach((x) => { const s = String(x == null ? '' : x).trim(); if (s && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); } });
  return JSON.stringify(out);
};
const parseBrands = (c) => { const v = cell(c); if (v == null || v === '') return []; try { const a = JSON.parse(v); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
// A stack's Months ("Black Friday", "Prime Day", ...): any number, stored comma-separated in the month column
const splitMonths = (v) => (Array.isArray(v) ? v : String(v == null ? '' : v).split(',')).map((s) => String(s).trim()).filter(Boolean);
export const normMonths = (v) => [...new Set(splitMonths(v))].join(',');
let ensured = false;
export async function ensureStackTables(env) {
  if (ensured) return;
  await ensurePriceTable(env); // (price_records.payment_stack_id lives there)
  await pipeline(env, [
    { type: 'execute', stmt: { sql: STACK_DDL } },
    { type: 'execute', stmt: { sql: LAYER_DDL } },
    { type: 'execute', stmt: { sql: 'CREATE INDEX IF NOT EXISTS idx_stack_layers_stack ON stack_layers(stack_id)' } },
    { type: 'close' },
  ]);
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: "ALTER TABLE stack_layers ADD COLUMN excluded_items TEXT NOT NULL DEFAULT '[]'" } }, { type: 'close' }]); } catch { /* already there */ }
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: "ALTER TABLE stack_layers ADD COLUMN excluded_brands TEXT NOT NULL DEFAULT '[]'" } }, { type: 'close' }]); } catch { /* already there */ }
  // the Month (e.g. "Black Friday", "Prime Day", "November") a stack is associated with; '' = none
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: "ALTER TABLE payment_stacks ADD COLUMN month TEXT NOT NULL DEFAULT ''" } }, { type: 'close' }]); } catch { /* already there */ }
  ensured = true;
}

export const toLayer = (row) => ({
  id: Number(cell(row[0])), stack_id: Number(cell(row[1])), name: cell(row[2]) || '',
  percent: num(row[3]), affects_subtotal: Number(cell(row[4])) ? 1 : 0, sort_order: num(row[5]) || 0,
  excluded_brands: parseBrands(row[6]),
});
export const LAYER_SEL = 'SELECT id,stack_id,name,percent,affects_subtotal,sort_order,excluded_brands FROM stack_layers';

export async function onRequestGet({ env, request }) {
  try {
    await ensureStackTables(env);
    const merchant = new URL(request.url).searchParams.get('merchant');
    const r = await pipeline(env, [
      { type: 'execute', stmt: merchant != null
        ? { sql: 'SELECT id,merchant,sort_order,month FROM payment_stacks WHERE lower(merchant) = lower(?) ORDER BY sort_order, id', args: [T(merchant)] }
        : { sql: 'SELECT id,merchant,sort_order,month FROM payment_stacks ORDER BY merchant COLLATE NOCASE, sort_order, id' } },
      { type: 'execute', stmt: { sql: LAYER_SEL + ' ORDER BY stack_id, sort_order, id' } },
      { type: 'close' },
    ]);
    const layers = r.results[1].response.result.rows.map(toLayer);
    const stacks = r.results[0].response.result.rows.map((row) => {
      const id = Number(cell(row[0]));
      return { id, merchant: cell(row[1]) || '', sort_order: num(row[2]) || 0, month: cell(row[3]) || '', months: splitMonths(cell(row[3]) || ''), layers: layers.filter((l) => l.stack_id === id) };
    });
    return Response.json(stacks, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPost({ request, env }) {
  try {
    await ensureStackTables(env);
    const b = await request.json();
    const merchant = String(b.merchant == null ? '' : b.merchant).trim();
    // (the merchant may be blank for now: a stack made from a price record that has no merchant yet takes the record's merchant once one is entered)
    if (b.merchant == null) return Response.json({ error: 'merchant required' }, { status: 400 });
    const next = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'SELECT COALESCE(MAX(sort_order), 0) + 1 FROM payment_stacks WHERE lower(merchant) = lower(?)', args: [T(merchant)] } },
      { type: 'close' },
    ]);
    const sortOrder = Number(cell(next.results[0].response.result.rows[0][0])) || 1;
    const r = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'INSERT INTO payment_stacks (merchant,sort_order,month) VALUES (?,?,?) RETURNING id', args: [T(merchant), I(sortOrder), T(normMonths(b.months != null ? b.months : b.month))] } },
      { type: 'close' },
    ]);
    const id = Number(cell(r.results[0].response.result.rows[0][0]));
    const layers = Array.isArray(b.layers) ? b.layers : [];
    const layerIds = [];
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i] || {};
      const lr = await pipeline(env, [
        { type: 'execute', stmt: { sql: 'INSERT INTO stack_layers (stack_id,name,percent,affects_subtotal,sort_order,excluded_brands) VALUES (?,?,?,?,?,?) RETURNING id', args: [I(id), T(l.name), N(l.percent), I(l.affects_subtotal ? 1 : 0), I(i + 1), T(normBrands(l.excluded_brands))] } },
        { type: 'close' },
      ]);
      layerIds.push(Number(cell(lr.results[0].response.result.rows[0][0])));
    }
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, id, sort_order: sortOrder, layer_ids: layerIds, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPatch({ request, env }) {
  try {
    await ensureStackTables(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const b = await request.json();
    const sets = [], args = [];
    if (b.merchant != null) {
      if (!String(b.merchant).trim()) return Response.json({ error: 'merchant required' }, { status: 400 });
      sets.push('merchant = ?'); args.push(T(String(b.merchant).trim()));
    }
    if (b.months != null || b.month != null) { sets.push('month = ?'); args.push(T(normMonths(b.months != null ? b.months : b.month))); }
    if (!sets.length) return Response.json({ error: 'no valid fields' }, { status: 400 });
    await pipeline(env, [
      { type: 'execute', stmt: { sql: 'UPDATE payment_stacks SET ' + sets.join(', ') + ' WHERE id = ?', args: [...args, I(id)] } },
      { type: 'close' },
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    await ensureStackTables(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    await pipeline(env, [
      { type: 'execute', stmt: { sql: 'UPDATE price_records SET payment_stack_id = NULL WHERE payment_stack_id = ?', args: [I(id)] } },
      { type: 'execute', stmt: { sql: 'DELETE FROM stack_layers WHERE stack_id = ?', args: [I(id)] } },
      { type: 'execute', stmt: { sql: 'DELETE FROM payment_stacks WHERE id = ?', args: [I(id)] } },
      { type: 'close' },
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
