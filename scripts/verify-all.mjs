/* Runs every test suite at the same time and prints one summary:   npm run verify:all
   (they are independent: each starts its own web server on a free port and mocks every /api call or uses its own in-memory database, so
   the wall time is that of the slowest piece instead of the sum. The big board suite is itself run as several shards -- see the Shards
   note in verify-warnings.mjs -- and its pieces are added up here.)

     node scripts/verify-all.mjs               everything in parallel
     node scripts/verify-all.mjs --serial      one piece after another (e.g. a slow machine)
     node scripts/verify-all.mjs --jobs 4      at most 4 at a time
     node scripts/verify-all.mjs --shards 1    the board suite in one piece (default 3); --shards 4 etc. for more
     node scripts/verify-all.mjs --no-retry    a piece that fails is NOT run once more
     node scripts/verify-all.mjs warnings prices     only these suites
   A piece that fails is run once more on its own (load can make a timing-sensitive check wobble); one that then passes is reported as
   FLAKY, not as a pass, and the failed lines of the first run are shown. Exit code 1 if anything still fails. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const valueOf = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const shardsOpt = Number(valueOf('--shards'));
const WARN_SHARDS = shardsOpt >= 1 ? Math.floor(shardsOpt) : 3;

// node: flags for node itself; script: the file in scripts/; shards: how many pieces it can be run in (--shard i/N)
const SUITES = [
  { name: 'warnings', node: [], script: 'verify-warnings.mjs', shards: WARN_SHARDS },
  { name: 'prices', node: ['--no-warnings'], script: 'verify-prices.mjs' },
  { name: 'recurrence', node: [], script: 'verify-recurrence.mjs' },
  { name: 'sync', node: ['--no-warnings'], script: 'verify-orders-sync.mjs' },
  { name: 'access', node: [], script: 'verify-access-middleware.mjs' },
  { name: 'amazon', node: [], script: 'verify-amazon-manifest.mjs' },
  { name: 'assets', node: [], script: 'verify-assets.mjs' },
  { name: 'nightly', node: [], script: 'verify-nightly.mjs' },
];

const retry = !flag('--no-retry');
const wanted = argv.filter((a, i) => !a.startsWith('--') && !['--jobs', '--shards'].includes(argv[i - 1]));
const chosen = wanted.length ? SUITES.filter((s) => wanted.includes(s.name)) : SUITES;
if (!chosen.length) { console.error('No such suite. Choose from: ' + SUITES.map((s) => s.name).join(', ')); process.exit(2); }

// the pieces to run: a sharded suite becomes one piece per shard (the biggest suite first, so it starts at once)
const pieces = [];
for (const s of chosen) {
  const n = s.shards || 1;
  for (let i = 1; i <= n; i++) pieces.push({ suite: s.name, label: n > 1 ? `${s.name} ${i}/${n}` : s.name, node: s.node, script: s.script, extra: n > 1 ? ['--shard', `${i}/${n}`] : [] });
}
const jobsAt = valueOf('--jobs');
const jobs = flag('--serial') ? 1 : jobsAt ? Math.max(1, Number(jobsAt) || 1) : pieces.length;

function run(p) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = spawn(process.execPath, [...p.node, join(dir, p.script), ...p.extra], { cwd: join(dir, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => {
      const lines = out.split(/\r?\n/);
      const failed = lines.filter((l) => /^FAIL\b/.test(l));
      const sum = [...lines].reverse().find((l) => /\d+\s*\/\s*\d+\s*(checks\s+)?passed/.test(l)) || '';
      const m = /(\d+)\s*\/\s*(\d+)/.exec(sum);
      resolve({ code, secs: Math.round((Date.now() - t0) / 100) / 10, failed, pass: m ? +m[1] : 0, total: m ? +m[2] : 0, out });
    });
  });
}

const results = new Map();
const started = Date.now();
let next = 0;
async function worker() {
  while (next < pieces.length) {
    const p = pieces[next++];
    process.stdout.write('  started  ' + p.label + '\n');
    let r = await run(p);
    r.firstFailed = null;
    if (r.code !== 0 && retry) {
      process.stdout.write('  retrying ' + p.label + ' (' + r.failed.length + ' failed line(s))\n');
      const again = await run(p);
      if (again.code === 0) { again.firstFailed = r.failed; again.secs = Math.round((r.secs + again.secs) * 10) / 10; r = again; }
    }
    results.set(p.label, r);
    process.stdout.write('  finished ' + p.label + '  ' + (r.code === 0 ? (r.firstFailed ? 'FLAKY' : 'ok') : 'FAILED') + '  ' + r.secs + 's\n');
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, pieces.length) }, worker));

// one line per suite: the pieces of a sharded suite are added up (its time is that of its slowest piece)
console.log('\n' + '-'.repeat(72));
let bad = 0, flaky = 0;
const detail = [];
for (const s of chosen) {
  const mine = pieces.filter((p) => p.suite === s.name).map((p) => ({ p, r: results.get(p.label) }));
  const pass = mine.reduce((a, x) => a + x.r.pass, 0), total = mine.reduce((a, x) => a + x.r.total, 0);
  const secs = Math.max(...mine.map((x) => x.r.secs));
  const failedAny = mine.some((x) => x.r.code !== 0), flakyAny = mine.some((x) => x.r.code === 0 && x.r.firstFailed);
  if (failedAny) bad++; else if (flakyAny) flaky++;
  const state = failedAny ? 'FAILED' : flakyAny ? 'FLAKY ' : 'ok    ';
  const shardNote = mine.length > 1 ? `  (${mine.length} shards: ${mine.map((x) => x.r.secs + 's').join(' / ')})` : '';
  console.log(state + ' ' + s.name.padEnd(11) + String(secs).padStart(6) + 's   ' + (total ? `${pass}/${total} passed` : '(no summary line)') + shardNote);
  for (const x of mine) {
    const lines = x.r.code !== 0 ? x.r.failed : x.r.firstFailed || [];
    if (!lines.length && x.r.code !== 0) { detail.push('\n' + x.p.label + ' failed without a FAIL line; its output ends:\n' + x.r.out.split(/\r?\n/).slice(-15).join('\n')); continue; }
    if (lines.length) detail.push('\n' + x.p.label + (x.r.code === 0 ? ' (passed on the second run; failed the first time with:)' : ' failed:') + '\n' + lines.slice(0, 15).map((l) => '  ' + l.slice(0, 220)).join('\n'));
  }
}
console.log('-'.repeat(72));
detail.forEach((d) => console.log(d));
console.log('\n' + (bad ? bad + ' suite(s) FAILED' : flaky ? 'all passed (' + flaky + ' only on a second run)' : 'all passed') + ' -- ' + Math.round((Date.now() - started) / 1000) + 's in all');
process.exit(bad ? 1 : 0);
