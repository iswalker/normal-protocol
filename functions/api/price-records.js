/* (Code map: see CLAUDE.md, "Data model (pricing)".)
    /api/price-records — what an Inventory item can be bought for: one row per
   (item, merchant, price, autoship, bottle size, pack count).

     GET    /api/price-records[?item_id=N]   every record (or one item's), as JSON
     POST   /api/price-records               create  { item_id, merchant, price, autoship_rate, autoship_price, bottle_size, pack_count }
     PATCH  /api/price-records?id=N          change any of those columns
     DELETE /api/price-records?id=N          remove (and un-select it on its item)

   Records point at their item by inventory_items.id (not by name), so renaming an item keeps them.
   The record an item actually uses is inventory_items.price_record_id (see inventory-items.js).
   Numbers that were left blank are NULL (autoship_rate / autoship_price / bottle_size / pack_count). */
import { touchSyncMeta } from './meta.js';

function httpUrl(env) {
  return env.TURSO_URL.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
}
async function pipeline(env, requests) {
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
const T = (v) => ({ type: 'text', value: v == null ? '' : String(v) });
// A number column: blank / non-numeric -> NULL
const N = (v) => {
  if (v == null || v === '') return NULL;
  const n = Number(v);
  return Number.isFinite(n) ? { type: 'float', value: n } : NULL;
};
const I = (v) => ({ type: 'integer', value: String(Math.round(Number(v))) });
const cell = (c) => (!c || c.type === 'null' ? null : c.value);
const num = (c) => { const v = cell(c); return v == null ? null : Number(v); };

export const PRICE_TABLE_DDL = `CREATE TABLE IF NOT EXISTS price_records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id        INTEGER NOT NULL,
  merchant       TEXT    NOT NULL DEFAULT '',
  price          REAL,
  autoship_rate  REAL,
  autoship_price REAL,
  bottle_size    REAL,
  pack_count     REAL,
  sort_order     INTEGER NOT NULL DEFAULT 0
)`;
const INDEX_DDL = 'CREATE INDEX IF NOT EXISTS idx_price_records_item ON price_records(item_id)';

let ensured = false;
export async function ensurePriceTable(env) {
  if (ensured) return;
  await pipeline(env, [
    { type: 'execute', stmt: { sql: PRICE_TABLE_DDL } },
    { type: 'execute', stmt: { sql: INDEX_DDL } },
    { type: 'close' },
  ]);
  // the item's chosen record (also added by inventory-items.js; whichever endpoint runs first does it)
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: 'ALTER TABLE inventory_items ADD COLUMN price_record_id INTEGER' } }, { type: 'close' }]); } catch { /* already there */ }
  // the Payment Stack (see payment-stacks.js) this record is paid through
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: 'ALTER TABLE price_records ADD COLUMN payment_stack_id INTEGER' } }, { type: 'close' }]); } catch { /* already there */ }
  // which of the item's Annual Sale / Off-Cycle / Anyday columns this record's merchant feeds ('' = none)
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: "ALTER TABLE price_records ADD COLUMN type TEXT NOT NULL DEFAULT ''" } }, { type: 'close' }]); } catch { /* already there */ }
  // the record's Brand (free text; a Payment Stack layer can be set not to apply to some brands)
  try { await pipeline(env, [{ type: 'execute', stmt: { sql: "ALTER TABLE price_records ADD COLUMN brand TEXT NOT NULL DEFAULT ''" } }, { type: 'close' }]); } catch { /* already there */ }
  ensured = true;
}
const TYPES = ['annual_sale', 'off_cycle_sale', 'anyday'];
const normType = (v) => (TYPES.includes(String(v == null ? '' : v)) ? String(v) : '');

const SEL = 'SELECT id,item_id,merchant,price,autoship_rate,autoship_price,bottle_size,pack_count,sort_order,payment_stack_id,type,brand FROM price_records';
function toRecord(row) {
  return {
    id: Number(cell(row[0])),
    item_id: Number(cell(row[1])),
    merchant: cell(row[2]) || '',
    price: num(row[3]),
    autoship_rate: num(row[4]),
    autoship_price: num(row[5]),
    bottle_size: num(row[6]),
    pack_count: num(row[7]),
    sort_order: num(row[8]) || 0,
    payment_stack_id: num(row[9]), // null = paid at the plain price
    type: cell(row[10]) || '', // 'annual_sale' | 'off_cycle_sale' | 'anyday' | '' (none)
    brand: cell(row[11]) || '',
  };
}

export async function onRequestGet({ env, request }) {
  try {
    // Read first, repair only if the read fails: the schema work (a string of ALTER TABLEs, one round trip each) used to run before the first
  // read of every cold isolate, and the read itself already names every column it needs -- if it works, the schema is current.
    const itemId = new URL(request.url).searchParams.get('item_id');
    const stmt = itemId
      ? { sql: SEL + ' WHERE item_id = ? ORDER BY sort_order, id', args: [I(itemId)] }
      : { sql: SEL + ' ORDER BY item_id, sort_order, id' };
    const read = () => pipeline(env, [{ type: 'execute', stmt }, { type: 'close' }]);
    let r;
    try { r = await read(); } catch { await ensurePriceTable(env); r = await read(); }
    return Response.json(r.results[0].response.result.rows.map(toRecord), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPost({ request, env }) {
  try {
    await ensurePriceTable(env);
    const b = await request.json();
    if (b.item_id == null || b.item_id === '' || !Number.isFinite(Number(b.item_id))) return Response.json({ error: 'item_id required' }, { status: 400 });
    const next = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'SELECT COALESCE(MAX(sort_order), 0) + 1 FROM price_records WHERE item_id = ?', args: [I(b.item_id)] } },
      { type: 'close' },
    ]);
    const sortOrder = Number(cell(next.results[0].response.result.rows[0][0])) || 1;
    const r = await pipeline(env, [
      { type: 'execute', stmt: {
        sql: 'INSERT INTO price_records (item_id,merchant,price,autoship_rate,autoship_price,bottle_size,pack_count,sort_order,type,payment_stack_id,brand) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id',
        args: [I(b.item_id), T(b.merchant), N(b.price), N(b.autoship_rate), N(b.autoship_price), N(b.bottle_size), N(b.pack_count), I(sortOrder), T(normType(b.type)), (b.payment_stack_id == null || b.payment_stack_id === '' ? NULL : I(b.payment_stack_id)), T(String(b.brand == null ? '' : b.brand).trim())],
      } },
      { type: 'close' },
    ]);
    const id = Number(cell(r.results[0].response.result.rows[0][0]));
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, id, sort_order: sortOrder, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

const COLS = { brand: 'text', merchant: 'text', price: 'num', autoship_rate: 'num', autoship_price: 'num', bottle_size: 'num', pack_count: 'num', sort_order: 'int', payment_stack_id: 'nullint', type: 'type' };

export async function onRequestPatch({ request, env }) {
  try {
    await ensurePriceTable(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const body = await request.json();
    const entries = Object.entries(body).filter(([k]) => k in COLS);
    if (!entries.length) return Response.json({ error: 'no valid fields' }, { status: 400 });
    const args = [
      ...entries.map(([k, v]) => (COLS[k] === 'text' ? T(v) : COLS[k] === 'type' ? T(normType(v)) : COLS[k] === 'int' ? I(v || 0) : COLS[k] === 'nullint' ? (v == null || v === '' ? NULL : I(v)) : N(v))),
      I(id),
    ];
    await pipeline(env, [
      { type: 'execute', stmt: { sql: `UPDATE price_records SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`, args } },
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
    await ensurePriceTable(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    await pipeline(env, [
      // an item that was using this record goes back to having none selected
      { type: 'execute', stmt: { sql: 'UPDATE inventory_items SET price_record_id = NULL WHERE price_record_id = ?', args: [I(id)] } },
      { type: 'execute', stmt: { sql: 'DELETE FROM price_records WHERE id = ?', args: [I(id)] } },
      { type: 'close' },
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
