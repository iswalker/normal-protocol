/* (Code map: see CLAUDE.md, "Data model (pricing)".)
    /api/merchants — the central list of Merchants, each with a Lead Time (days) and Notes.

     GET    /api/merchants           every merchant: [{ id, name, lead_time, notes, records, stacks }]  (A-Z)
                                     `records` / `stacks` = how many Price Records / Payment Stacks use the name
     POST   /api/merchants           { name, lead_time?, notes? }  add one -- idempotent: a name already there (case ignored)
                                     is left as it is and returned with created:false
     PATCH  /api/merchants?id=N      { lead_time?, notes? }
     DELETE /api/merchants?id=N[&clear=1]
                                     remove. Refused (409) while a Payment Stack uses the name (the list would refill from it). A name still on
                                     Price Records is refused too, unless clear=1: then it is cleared from those records (merchant '', prices
                                     stay) in the same call -- the answer carries cleared: how many.

   Merchants are matched to Price Records and Payment Stacks by NAME (case ignored; price_records.merchant, payment_stacks.merchant).
   Every merchant already typed on a Price Record / Stack joins the list on the first GET, so it fills itself from existing data;
   after that a merchant entered on a Price Record is added by the page with POST.
   Lead Time: a number of days ("7") or a range ("1-2"), blank = unknown. */
import { touchSyncMeta } from './meta.js';
import { pipeline, T, I, cell, ensureStackTables } from './payment-stacks.js';

const DDL = `CREATE TABLE IF NOT EXISTS merchants (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  lead_time TEXT NOT NULL DEFAULT '',
  notes     TEXT NOT NULL DEFAULT ''
)`;

// "7", "1-2", "1 – 2" -> "7", "1-2", "1-2"; '' for blank; null for anything that is not days
export function normLeadTime(v) {
  const s = String(v == null ? '' : v).trim().replace(/\s*[-–—]\s*/g, '-');
  if (!s) return '';
  const m = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?$/.exec(s);
  if (!m) return null;
  if (m[2] != null && Number(m[2]) < Number(m[1])) return m[2] + '-' + m[1];
  return s;
}

let ensured = false;
async function ensureMerchantTable(env) {
  if (ensured) return;
  await ensureStackTables(env); // (price_records + payment_stacks, which the list is filled from)
  await pipeline(env, [{ type: 'execute', stmt: { sql: DDL } }, { type: 'close' }]);
  ensured = true;
}

const SEL_BASE = `SELECT m.id, m.name, m.lead_time, m.notes,
  (SELECT COUNT(*) FROM price_records p WHERE lower(trim(p.merchant)) = lower(m.name)),
  (SELECT COUNT(*) FROM payment_stacks s WHERE lower(trim(s.merchant)) = lower(m.name))
  FROM merchants m`;
const SEL = SEL_BASE + ' ORDER BY m.name COLLATE NOCASE';
const toMerchant = (row) => ({ id: Number(cell(row[0])), name: cell(row[1]) || '', lead_time: cell(row[2]) || '', notes: cell(row[3]) || '', records: Number(cell(row[4])) || 0, stacks: Number(cell(row[5])) || 0 });
const FILL = [
  { type: 'execute', stmt: { sql: "INSERT OR IGNORE INTO merchants (name) SELECT trim(merchant) FROM price_records WHERE id IN (SELECT MIN(id) FROM price_records WHERE trim(merchant) <> '' GROUP BY lower(trim(merchant))) ORDER BY id" } },
  { type: 'execute', stmt: { sql: "INSERT OR IGNORE INTO merchants (name) SELECT trim(merchant) FROM payment_stacks WHERE id IN (SELECT MIN(id) FROM payment_stacks WHERE trim(merchant) <> '' GROUP BY lower(trim(merchant))) ORDER BY id" } },
];

export async function onRequestGet({ env }) {
  try {
    // Read first, repair only if that fails (the tables may not exist yet)
    const read = () => pipeline(env, [...FILL, { type: 'execute', stmt: { sql: SEL } }, { type: 'close' }]);
    let r;
    try { r = await read(); } catch { ensured = false; await ensureMerchantTable(env); r = await read(); }
    return Response.json(r.results[FILL.length].response.result.rows.map(toMerchant), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPost({ request, env }) {
  try {
    await ensureMerchantTable(env);
    const b = await request.json();
    const name = String(b.name == null ? '' : b.name).trim();
    if (!name) return Response.json({ error: 'name required' }, { status: 400 });
    const lead = normLeadTime(b.lead_time);
    if (lead === null) return Response.json({ error: 'lead_time must be days, e.g. 7 or 1-2' }, { status: 400 });
    const notes = String(b.notes == null ? '' : b.notes);
    const r = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'INSERT OR IGNORE INTO merchants (name,lead_time,notes) VALUES (?,?,?)', args: [T(name), T(lead), T(notes)] } },
      { type: 'execute', stmt: { sql: 'SELECT id,name,lead_time,notes,0,0 FROM merchants WHERE name = ? COLLATE NOCASE', args: [T(name)] } },
      { type: 'close' },
    ]);
    const created = Number(r.results[0].response.result.affected_row_count) > 0;
    const m = toMerchant(r.results[1].response.result.rows[0]);
    const updated_at = created ? await touchSyncMeta(env) : null;
    return Response.json({ ok: true, created, ...m, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPatch({ request, env }) {
  try {
    await ensureMerchantTable(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const b = await request.json();
    const sets = [], args = [];
    if (b.lead_time != null) {
      const lead = normLeadTime(b.lead_time);
      if (lead === null) return Response.json({ error: 'lead_time must be days, e.g. 7 or 1-2' }, { status: 400 });
      sets.push('lead_time = ?'); args.push(T(lead));
    }
    if (b.notes != null) { sets.push('notes = ?'); args.push(T(String(b.notes))); }
    if (!sets.length) return Response.json({ error: 'no valid fields' }, { status: 400 });
    await pipeline(env, [
      { type: 'execute', stmt: { sql: 'UPDATE merchants SET ' + sets.join(', ') + ' WHERE id = ?', args: [...args, I(id)] } },
      { type: 'close' },
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, lead_time: b.lead_time != null ? normLeadTime(b.lead_time) : undefined, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    await ensureMerchantTable(env);
    const q = new URL(request.url).searchParams, id = q.get('id'), clear = q.get('clear') === '1';
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const r = await pipeline(env, [{ type: 'execute', stmt: { sql: SEL_BASE + ' WHERE m.id = ?', args: [I(id)] } }, { type: 'close' }]);
    const row = r.results[0].response.result.rows[0];
    if (!row) return Response.json({ ok: true, cleared: 0 });
    const m = toMerchant(row);
    if (m.stacks || (m.records && !clear)) return Response.json({ error: 'in use', records: m.records, stacks: m.stacks }, { status: 409 });
    const stmts = [];
    // (the records keep everything else; only the name goes. Same match as the counts above: case and surrounding spaces ignored.)
    if (m.records) stmts.push({ type: 'execute', stmt: { sql: "UPDATE price_records SET merchant = '' WHERE lower(trim(merchant)) = lower(?)", args: [T(m.name)] } });
    stmts.push({ type: 'execute', stmt: { sql: 'DELETE FROM merchants WHERE id = ?', args: [I(id)] } }, { type: 'close' });
    await pipeline(env, stmts);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, cleared: m.records, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
