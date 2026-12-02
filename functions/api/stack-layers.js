/* (Code map: see CLAUDE.md, "Data model (pricing)".)
    /api/stack-layers — the layers a Payment Stack is made of (see payment-stacks.js).

     POST   /api/stack-layers          create  { stack_id, name, percent, affects_subtotal }
     PATCH  /api/stack-layers?id=N     change any of name / percent / affects_subtotal / sort_order
     DELETE /api/stack-layers?id=N     remove one layer

   Reading is part of GET /api/payment-stacks (each stack arrives with its layers). */
import { touchSyncMeta } from './meta.js';
import { ensureStackTables, pipeline, T, N, I, cell, normExcluded } from './payment-stacks.js';

export async function onRequestPost({ request, env }) {
  try {
    await ensureStackTables(env);
    const b = await request.json();
    if (b.stack_id == null || b.stack_id === '' || !Number.isFinite(Number(b.stack_id))) return Response.json({ error: 'stack_id required' }, { status: 400 });
    const next = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'SELECT COALESCE(MAX(sort_order), 0) + 1 FROM stack_layers WHERE stack_id = ?', args: [I(b.stack_id)] } },
      { type: 'close' },
    ]);
    const sortOrder = Number(cell(next.results[0].response.result.rows[0][0])) || 1;
    const r = await pipeline(env, [
      { type: 'execute', stmt: { sql: 'INSERT INTO stack_layers (stack_id,name,percent,affects_subtotal,sort_order,excluded_items) VALUES (?,?,?,?,?,?) RETURNING id', args: [I(b.stack_id), T(b.name), N(b.percent), I(b.affects_subtotal ? 1 : 0), I(sortOrder), T(normExcluded(b.excluded_items))] } },
      { type: 'close' },
    ]);
    const id = Number(cell(r.results[0].response.result.rows[0][0]));
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, id, sort_order: sortOrder, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

const COLS = { name: 'text', percent: 'num', affects_subtotal: 'flag', sort_order: 'int', excluded_items: 'items' };

export async function onRequestPatch({ request, env }) {
  try {
    await ensureStackTables(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const body = await request.json();
    const entries = Object.entries(body).filter(([k]) => k in COLS);
    if (!entries.length) return Response.json({ error: 'no valid fields' }, { status: 400 });
    const args = [
      ...entries.map(([k, v]) => (COLS[k] === 'text' ? T(v) : COLS[k] === 'items' ? T(normExcluded(v)) : COLS[k] === 'flag' ? I(v ? 1 : 0) : COLS[k] === 'int' ? I(v || 0) : N(v))),
      I(id),
    ];
    await pipeline(env, [
      { type: 'execute', stmt: { sql: `UPDATE stack_layers SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`, args } },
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
      { type: 'execute', stmt: { sql: 'DELETE FROM stack_layers WHERE id = ?', args: [I(id)] } },
      { type: 'close' },
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
