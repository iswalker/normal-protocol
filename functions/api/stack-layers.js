/* (Code map: see CLAUDE.md, "Data model (pricing)".)
    /api/stack-layers — the layers a Payment Stack is made of (see payment-stacks.js).

     POST   /api/stack-layers          create  { stack_id, name, percent, affects_subtotal }
     PATCH  /api/stack-layers?id=N     change any of name / percent / affects_subtotal / sort_order / excluded_brands
     DELETE /api/stack-layers?id=N     remove one layer

   Excluded Brands belong to every layer of the same Merchant + Name + % (see payment-stacks.js): saving them on one layer
   changes them on all of those, and the answer to POST / PATCH lists the layers whose list is now in force:
   layers: [{ id, excluded_brands }]. (cont.)
   Reading is part of GET /api/payment-stacks (each stack arrives with its layers). */
import { touchSyncMeta } from './meta.js';
import { ensureStackTables, pipeline, T, N, I, cell, normBrands, exclusionState, exclusionGroup, resolveExclusions, setExclusion, pruneExclusions } from './payment-stacks.js';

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
      { type: 'execute', stmt: { sql: 'INSERT INTO stack_layers (stack_id,name,percent,affects_subtotal,sort_order,excluded_brands) VALUES (?,?,?,?,?,?) RETURNING id', args: [I(b.stack_id), T(b.name), N(b.percent), I(b.affects_subtotal ? 1 : 0), I(sortOrder), T(normBrands(b.excluded_brands))] } },
      { type: 'close' },
    ]);
    const id = Number(cell(r.results[0].response.result.rows[0][0]));
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, id, sort_order: sortOrder, layers: exclusionGroup(await exclusionState(env), id), updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

const COLS = { name: 'text', percent: 'num', affects_subtotal: 'flag', sort_order: 'int', excluded_brands: 'brands' };

export async function onRequestPatch({ request, env }) {
  try {
    await ensureStackTables(env);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return Response.json({ error: 'id required' }, { status: 400 });
    const body = await request.json();
    const entries = Object.entries(body).filter(([k]) => k in COLS);
    if (!entries.length) return Response.json({ error: 'no valid fields' }, { status: 400 });
    const before = await exclusionState(env);
    const old = before.layers.find((l) => l.id === Number(id));
    const oldBrands = old ? resolveExclusions(before).get(old.id) : [];
    const args = [
      ...entries.map(([k, v]) => (COLS[k] === 'text' ? T(v) : COLS[k] === 'brands' ? T(normBrands(v)) : COLS[k] === 'flag' ? I(v ? 1 : 0) : COLS[k] === 'int' ? I(v || 0) : N(v))),
      I(id),
    ];
    await pipeline(env, [
      { type: 'execute', stmt: { sql: `UPDATE stack_layers SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`, args } },
      { type: 'close' },
    ]);
    // Excluded Brands: one list for every layer of this merchant with this name and %
    let st = await exclusionState(env);
    const cur = st.layers.find((l) => l.id === Number(id));
    if (cur && cur.key) {
      if ('excluded_brands' in body) await setExclusion(env, cur, normBrands(body.excluded_brands));
      else if (old && cur.key !== old.key && !st.entries.has(cur.key) && st.layers.filter((l) => l.key === cur.key).length === 1 && oldBrands.length) {
        // renamed / re-valued into a layer of its own: it keeps the list it had
        await setExclusion(env, cur, JSON.stringify(oldBrands));
      }
      st = await exclusionState(env);
    }
    await pruneExclusions(env, st);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, layers: exclusionGroup(st, id), updated_at });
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
    await pruneExclusions(env, await exclusionState(env));
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
