// Read-only snapshot of the live DB (SELECT only; nothing is written) into a JSON file, for scripts/profile-load.mjs.
//   node scripts/snapshot-live.mjs <out.json>      (keep the file OUTSIDE the repo: it holds the real board data)
import { readFile, writeFile } from 'node:fs/promises';
const out = process.argv[2];
const env = {};
for (const line of (await readFile(new URL('../.dev.vars', import.meta.url), 'utf8')).split(/\r?\n/)) { const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/); if (m) env[m[1]] = m[2]; }
const base = env.TURSO_URL.replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
async function q(sql) {
  const t0 = performance.now();
  const r = await fetch(base + '/v2/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURSO_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql } }, { type: 'close' }] }) });
  const j = await r.json(); const ms = Math.round(performance.now() - t0);
  const x = j.results[0]; if (x.type !== 'ok') throw new Error(JSON.stringify(x));
  return { ms, cols: x.response.result.cols.map((c) => c.name), rows: x.response.result.rows };
}
const master = await q("SELECT name, sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL");
const tables = [];
for (const [n, s] of master.rows) {
  const name = n.value, sql = s.value;
  if (/^CREATE\s+(UNIQUE\s+)?INDEX/i.test(sql)) { tables.push({ name, sql, index: true }); continue; }
  const d = await q('SELECT * FROM "' + name + '"');
  tables.push({ name, sql, cols: d.cols, rows: d.rows, ms: d.ms });
  console.log(name.padEnd(24), String(d.rows.length).padStart(6), 'rows', d.ms + ' ms', Math.round(JSON.stringify(d.rows).length / 1024) + ' KB');
}
await writeFile(out, JSON.stringify(tables));
console.log('saved', out);
