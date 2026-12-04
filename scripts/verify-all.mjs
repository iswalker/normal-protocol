/* Runs every test suite at the same time and prints one summary:   npm run verify:all
   (they are independent: each starts its own web server on a free port and mocks every /api call or uses its own in-memory database, so
   the wall time is that of the slowest suite instead of the sum.)

     node scripts/verify-all.mjs               all six suites in parallel
     node scripts/verify-all.mjs --serial      one after another (e.g. a slow machine)
     node scripts/verify-all.mjs --jobs 2      at most 2 at a time
     node scripts/verify-all.mjs --no-retry    a suite that fails is NOT run once more
     node scripts/verify-all.mjs warnings prices     only these suites
   A suite that fails is run once more on its own (load can make a timing-sensitive check wobble); one that then passes is reported as
   FLAKY, not as a pass, and the failed lines of the first run are shown. Exit code 1 if any suite still fails. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const SUITES = [
  { name: 'warnings', args: ['verify-warnings.mjs'] },
  { name: 'prices', args: ['--no-warnings', 'verify-prices.mjs'] },
  { name: 'recurrence', args: ['verify-recurrence.mjs'] },
  { name: 'sync', args: ['--no-warnings', 'verify-orders-sync.mjs'] },
  { name: 'access', args: ['verify-access-middleware.mjs'] },
  { name: 'amazon', args: ['verify-amazon-manifest.mjs'] },
];

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const jobsAt = argv.indexOf('--jobs');
const jobs = flag('--serial') ? 1 : jobsAt >= 0 ? Math.max(1, Number(argv[jobsAt + 1]) || 1) : SUITES.length;
const retry = !flag('--no-retry');
const wanted = argv.filter((a, i) => !a.startsWith('--') && !(jobsAt >= 0 && i === jobsAt + 1));
const chosen = wanted.length ? SUITES.filter((s) => wanted.includes(s.name)) : SUITES;
if (!chosen.length) { console.error('No such suite. Choose from: ' + SUITES.map((s) => s.name).join(', ')); process.exit(2); }

function run(suite) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [...suite.args.slice(0, -1), join(dir, suite.args[suite.args.length - 1])], { cwd: join(dir, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => {
      const lines = out.split(/\r?\n/);
      const failed = lines.filter((l) => /^FAIL\b/.test(l));
      const sum = [...lines].reverse().find((l) => /\d+\s*\/\s*\d+\s*(checks\s+)?passed/.test(l)) || '';
      resolve({ name: suite.name, code, secs: Math.round((Date.now() - t0) / 100) / 10, failed, sum: sum.trim(), out });
    });
  });
}

const results = new Map();
const started = Date.now();
let next = 0;
async function worker() {
  while (next < chosen.length) {
    const s = chosen[next++];
    process.stdout.write('  started  ' + s.name + '\n');
    let r = await run(s);
    r.firstFailed = null;
    if (r.code !== 0 && retry) {
      process.stdout.write('  retrying ' + s.name + ' (' + r.failed.length + ' failed line(s))\n');
      const again = await run(s);
      if (again.code === 0) { again.firstFailed = r.failed; again.secs = Math.round((r.secs + again.secs) * 10) / 10; r = again; }
    }
    results.set(s.name, r);
    process.stdout.write('  finished ' + s.name + '  ' + (r.code === 0 ? (r.firstFailed ? 'FLAKY' : 'ok') : 'FAILED') + '  ' + r.secs + 's\n');
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, chosen.length) }, worker));

console.log('\n' + '-'.repeat(64));
let bad = 0, flaky = 0;
for (const s of chosen) {
  const r = results.get(s.name);
  const state = r.code === 0 ? (r.firstFailed ? 'FLAKY ' : 'ok    ') : 'FAILED';
  if (r.code !== 0) bad++; else if (r.firstFailed) flaky++;
  console.log(state + ' ' + s.name.padEnd(11) + String(r.secs).padStart(6) + 's   ' + (r.sum || '(no summary line)'));
}
console.log('-'.repeat(64));
for (const s of chosen) {
  const r = results.get(s.name);
  const lines = r.code !== 0 ? r.failed : r.firstFailed || [];
  if (!lines.length && r.code !== 0) { console.log('\n' + s.name + ' failed without a FAIL line; its output ends:\n' + r.out.split(/\r?\n/).slice(-15).join('\n')); continue; }
  if (lines.length) console.log('\n' + s.name + (r.code === 0 ? ' (passed on the second run; failed the first time with:)' : ' failed:') + '\n' + lines.slice(0, 15).map((l) => '  ' + l.slice(0, 220)).join('\n'));
}
console.log('\n' + (bad ? bad + ' suite(s) FAILED' : flaky ? 'all passed (' + flaky + ' only on a second run)' : 'all passed') + ' -- ' + Math.round((Date.now() - started) / 1000) + 's in all');
process.exit(bad ? 1 : 0);
