// Board-load profiling: the real /api handlers on a fake Turso loaded from a snapshot (scripts/snapshot-live.mjs), the real page, Playwright timing.
//   node scripts/profile-load.mjs <snap.json> [--runs 3] [--lat 60] [--cpu 2] [--gzip] [--profile] [--instr]
//   --warm    a REPEAT visit: the page is loaded once first (same browser context, so the HTTP cache is in play) and the second load is measured;
//             responses carry an ETag and answer If-None-Match with 304, like Pages does;  --cache  adds the middleware's Cache-Control headers
//   --lat N   adds N ms to every response    --cpu N   throttles the CPU Nx    --profile   top self / inclusive functions (CDP profiler)
//   --instr   times recalcAllImpl / render / syncGhosts ... per call (wraps them in the served copy of board.js; the app is not touched)
// Prints the resource waterfall, long tasks, and the MEDIAN of FCP / DOMContentLoaded / boardReady.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { cacheControlFor } from '../functions/_middleware.js';
import { chromium } from 'playwright';
import { startFakeTurso } from './fake-turso.mjs';
import * as orders from '../functions/api/orders.js';
import * as inventory from '../functions/api/inventory.js';
import * as inventoryItems from '../functions/api/inventory-items.js';
import * as priceRecords from '../functions/api/price-records.js';
import * as paymentStacks from '../functions/api/payment-stacks.js';
import * as meta from '../functions/api/meta.js';
import * as boardSettings from '../functions/api/board-settings.js';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(n);
const LAT = Number(arg('--lat', 0)), CPU = Number(arg('--cpu', 1)), RUNS = Number(arg('--runs', 3)), GZIP = flag('--gzip'), CACHE = flag('--cache'), WARM = flag('--warm'), DB_LAT = Number(arg('--dblat', 0));
const ROOT = normalize(join(fileURLToPath(import.meta.url), '..', '..'));

const snap = JSON.parse(await readFile(process.argv[2], 'utf8'));
const t = await startFakeTurso();
for (const tb of snap) if (!tb.index) { try { t.db.exec(tb.sql); } catch (e) { console.log('schema skip', tb.name, e.message); } }
for (const tb of snap) {
  if (tb.index) { try { t.db.exec(tb.sql); } catch { /* ignore */ } continue; }
  if (!tb.rows || !tb.rows.length) continue;
  const ins = t.db.prepare('INSERT OR REPLACE INTO "' + tb.name + '" (' + tb.cols.map((c) => '"' + c + '"').join(',') + ') VALUES (' + tb.cols.map(() => '?').join(',') + ')');
  t.db.exec('BEGIN');
  for (const row of tb.rows) ins.run(...row.map((c) => (c.type === 'null' ? null : c.type === 'integer' ? BigInt(c.value) : c.type === 'float' ? Number(c.value) : String(c.value))));
  t.db.exec('COMMIT');
}
const env = { TURSO_URL: t.url, TURSO_TOKEN: 'x' };
const ROUTES = {
  '/api/orders': { GET: orders.onRequestGet }, '/api/inventory': { GET: inventory.onRequestGet }, '/api/inventory-items': { GET: inventoryItems.onRequestGet },
  '/api/price-records': { GET: priceRecords.onRequestGet }, '/api/payment-stacks': { GET: paymentStacks.onRequestGet }, '/api/meta': { GET: meta.onRequestGet },
  '/api/board-settings': { GET: boardSettings.onRequestGet },
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INSTR = flag('--instr');
const LOGJS = "(window.__calls=window.__calls||[]).push([NAME, Math.round(performance.now()), +(performance.now()-__t0).toFixed(0)])";
function instrument(src) {
  const wrap = (name, decl, inner) => { // function declaration 'decl' -> timed wrapper + original renamed
    const re = new RegExp('(\\n\\s*)(async\\s+)?function ' + name + '\\(([^)]*)\\) \\{'); const m = re.exec(src); if (!m) throw new Error('no ' + name);
    const isAsync = !!m[2];
    src = src.replace(re, (all, ws, as, args) => ws + (isAsync ? 'async ' : '') + 'function ' + name + '(' + args + ') { const __t0 = performance.now(); try { return ' + (isAsync ? 'await ' : '') + name + '__orig.apply(this, arguments); } finally { ' + LOGJS.replace('NAME', JSON.stringify(name)) + '; } }' + ws + (isAsync ? 'async ' : '') + 'function ' + name + '__orig(' + args + ') {');
  };
  for (const n of ['recalcAllImpl', 'render', 'load', 'cleanupAndPromote', 'syncGhosts', 'autoSortShipItems', 'applyEffectiveMap', 'renderWarnings', 'renderMonthSections', 'updateMonthStrip', 'loadPinnedMerchants']) wrap(n);
  return src;
}
const apiLog = [];
const server = createServer(async (req, res) => {
  try {
    if (LAT) await sleep(LAT);
    const url = new URL(req.url, 'http://localhost');
    let body, type, status = 200;
    const route = ROUTES[url.pathname];
    const t0 = performance.now();
    if (route) {
      const r = await route[req.method]({ env, request: { url: 'http://localhost' + req.url, json: async () => ({}), text: async () => '' }, params: {} });
      body = Buffer.from(await r.text()); type = 'application/json'; status = r.status;
      apiLog.push({ path: url.pathname, ms: Math.round(performance.now() - t0), kb: Math.round(body.length / 1024) });
    } else {
      let p = decodeURIComponent(url.pathname); if (p === '/') p = '/index.html';
      const file = normalize(join(ROOT, p)); body = await readFile(file); if (INSTR && p === '/js/board.js') body = Buffer.from(instrument(body.toString('utf8'))); type = TYPES[extname(file)] || 'application/octet-stream';
    }
    const h = { 'content-type': type, 'cache-control': 'public, max-age=0, must-revalidate' };
    if (CACHE && !route) { const cc = cacheControlFor(new URL(req.url, 'http://localhost')); if (cc) h['cache-control'] = cc; }
    if (!route) { const etag = '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"'; h.etag = etag; if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); res.end(); return; } }
    if (GZIP && /json|javascript|css|html|svg/.test(type)) { body = gzipSync(body); h['content-encoding'] = 'gzip'; }
    res.writeHead(status, h); res.end(body);
  } catch (e) { if (!res.headersSent) { res.writeHead(e.code === 'ENOENT' ? 404 : 500); res.end(String(e.message)); } }
});
await new Promise((r) => server.listen(0, r));
const base = 'http://localhost:' + server.address().port;

const browser = await chromium.launch();
const results = [];
for (let i = 0; i < RUNS; i++) {
  apiLog.length = 0;
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e.message).slice(0, 200)));
  const cdp = await ctx.newCDPSession(page);
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  if (flag('--profile') && i === RUNS - 1) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
  await page.addInitScript(() => {
    window.__t = {}; window.__long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ entryTypes: ['longtask'] });
    document.addEventListener('boardReady', () => { window.__t.boardReady = performance.now(); });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__t.fcp = e.startTime; }).observe({ type: 'paint', buffered: true });
  });
  if (WARM) { await page.goto(base + '/', { waitUntil: 'commit' }); await page.waitForFunction(() => window.__t && window.__t.boardReady, null, { timeout: 60000, polling: 20 }); await page.waitForFunction(() => window._INV_LOADING === false, null, { timeout: 60000, polling: 20 }).catch(() => {}); await page.waitForTimeout(400); }
  const t0 = performance.now();
  await page.goto(base + '/', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__t && window.__t.boardReady, null, { timeout: 60000, polling: 20 });
  const ready = await page.evaluate(() => window.__t.boardReady);
  // inventory merged into the board: the loading flag clears
  await page.waitForFunction(() => window._INV_LOADING === false, null, { timeout: 60000, polling: 20 }).catch(() => {});
  const invDone = await page.evaluate(() => performance.now());
  await page.waitForTimeout(500);
  const info = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    return { fcp: Math.round(window.__t.fcp || 0), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), long: window.__long, calls: window.__calls || [], cards: document.querySelectorAll('.card').length, months: document.querySelectorAll('#board > .month').length,
      res: performance.getEntriesByType('resource').map((r) => [r.name.replace(location.origin, ''), Math.round(r.startTime), Math.round(r.responseEnd), r.transferSize]) };
  });
  let prof = null;
  if (flag('--profile') && i === RUNS - 1) prof = (await cdp.send('Profiler.stop')).profile;
  results.push({ ready: Math.round(ready), invDone: Math.round(invDone), ...info });
  if (i === RUNS - 1) {
    console.log('\nresource waterfall (start -> end ms):');
    info.res.sort((a, b) => a[1] - b[1]).forEach((r) => console.log('  ' + String(r[1]).padStart(5) + ' -> ' + String(r[2]).padStart(5) + '  ' + r[0].slice(0, 70)));
    if (info.calls.length) { const tot = {}; info.calls.forEach((c) => { tot[c[0]] = tot[c[0]] || [0, 0]; tot[c[0]][0]++; tot[c[0]][1] += c[2]; }); console.log('instrumented calls (count, total ms; nested calls overlap):'); Object.entries(tot).forEach(([k, v]) => console.log('  ' + k.padEnd(22) + v[0] + 'x  ' + v[1] + ' ms')); console.log('recalcAllImpl calls (end-time ms, duration):', info.calls.filter((c) => c[0] === 'recalcAllImpl').map((c) => c[1] + '+' + c[2]).join('  ')); }
    console.log('API server time:', apiLog.map((a) => a.path.replace('/api/', '') + ' ' + a.ms + 'ms/' + a.kb + 'KB').join(', '));
    const longTotal = info.long.reduce((s, x) => s + x[1], 0);
    console.log('long tasks (start,dur):', info.long.map((x) => x.join('+')).join('  '), ' total', longTotal + ' ms');
    if (prof) {
      const self = new Map(); const nodes = new Map(prof.nodes.map((n) => [n.id, n]));
      const dt = prof.timeDeltas; prof.samples.forEach((id, k) => { const n = nodes.get(id); const key = n.callFrame.functionName + ' ' + n.callFrame.url.split('/').pop() + ':' + n.callFrame.lineNumber; self.set(key, (self.get(key) || 0) + dt[k] / 1000); });
      // inclusive time per function (a function counted once per sample, however deep / recursive it is)
      const parent = new Map(); prof.nodes.forEach((n) => (n.children || []).forEach((c) => parent.set(c, n.id)));
      const incl = new Map();
      prof.samples.forEach((id, k) => { const seen = new Set(); for (let cur = id; cur != null; cur = parent.get(cur)) { const n = nodes.get(cur); const key = n.callFrame.functionName + ' ' + n.callFrame.url.split('/').pop() + ':' + n.callFrame.lineNumber; if (!seen.has(key)) { seen.add(key); incl.set(key, (incl.get(key) || 0) + dt[k] / 1000); } } });
      console.log('\ntop INCLUSIVE time (ms):'); [...incl.entries()].filter(([k]) => !/^\(/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 45).forEach(([k, v]) => console.log('  ' + v.toFixed(0).padStart(5) + '  ' + k));
      console.log('\ntop self time (ms):'); [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([k, v]) => console.log('  ' + v.toFixed(0).padStart(5) + '  ' + k));
    }
  }
  await ctx.close();
}
const med = (k) => results.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(results.length / 2)];
console.log('\nruns:', results.map((r) => 'ready ' + r.ready + ' / inv ' + r.invDone).join(' | '));
console.log('MEDIAN  FCP ' + med('fcp') + '  DCL ' + med('dcl') + '  boardReady ' + med('ready') + '  invApplied ' + med('invDone') + '  load ' + med('load') + '   (cards ' + results[0].cards + ', months ' + results[0].months + ')');
await browser.close(); server.close(); process.exit(0);
