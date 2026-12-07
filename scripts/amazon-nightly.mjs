/* amazon-nightly.mjs -- the nightly Amazon job as plain code, with the email when it goes wrong.

     node scripts/amazon-nightly.mjs               the nightly run: the gate (amazon-sync.mjs --due), then `sync` on a day-before / day-of night or just `arrive`
                                                   otherwise; records the result; EMAILS if anything could not be done; exits 1 then
     node scripts/amazon-nightly.mjs --watchdog    the missed-run check (every nightly run starts with it; it can also run on its own, e.g. in the morning): if a sync was due YESTERDAY and nothing was recorded for it
                                                   (computer off, app closed, task never started), EMAILS
     node scripts/amazon-nightly.mjs --test-email  sends a test mail so you know the settings (scripts/notify-email.mjs) work

   What counts as a failure (the run is judged by what the browser script printed, see assess): it crashed or timed out, Amazon signed the saved session out,
   the arrival-day change failed or could not be verified, or any product landed in SKIPPED (not found, a value Amazon does not offer, ...).
   Parked items (the board's month is further out than Amazon offers yet) are normal and not a failure.
   The record lives outside the repo (AMAZON_STATE_DIR, default ~/.normal-protocol-amazon-state/nightly.json). One mail per failure per day. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readConfig, missingSettings, sendMail } from './notify-email.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const STATE_DIR = process.env.AMAZON_STATE_DIR || path.join(os.homedir(), '.normal-protocol-amazon-state');
export const RUN_LIMIT_MS = 25 * 60 * 1000;

export const etDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const dayNo = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; };
export const addDays = (iso, n) => new Date((dayNo(iso) + n) * 86400000).toISOString().slice(0, 10);

// ── judging a run ──
export const signedOut = (out) => /SIGNED OUT/.test(out || '');
export function assess({ kind, code, out, timedOut }) {
  const problems = [];
  out = String(out || '');
  if (timedOut) problems.push('the run took longer than ' + Math.round(RUN_LIMIT_MS / 60000) + ' minutes and was stopped');
  if (signedOut(out)) problems.push('Amazon has signed the saved session out -- run: node scripts\\amazon-browser.mjs setup  (sign in, then close the window)');
  else if (code !== 0 && !timedOut) problems.push('the script failed (exit code ' + code + '): ' + (out.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || 'no output').slice(0, 200));
  const arrival = /^Arrival day: .*$/m.exec(out);
  if (arrival && /(check failed|NOT VERIFIED|could not find)/.test(arrival[0])) problems.push(arrival[0]);
  if (code === 0 && !arrival) problems.push('the run printed no arrival-day line, so it is unclear it did its work');
  const sk = /\nSKIPPED \((\d+)\)\n((?:  .*(?:\n|$))+)/.exec(out);
  if (sk) sk[2].split(/\r?\n/).filter((l) => l.trim()).forEach((l) => problems.push('not updated: ' + l.trim()));
  return { ok: problems.length === 0, problems };
}

export function phaseOf(due) {
  const items = (due && due.items) || [];
  const parts = [];
  if (items.some((i) => i.daysAway === 1)) parts.push('day-before');
  if (items.some((i) => i.daysAway === 0)) parts.push('day-of');
  return parts.join(' + ');
}
export function composeFailure({ date, due, kind, problems, tail }) {
  const phase = phaseOf(due);
  const subject = phase ? 'Amazon board sync FAILED (' + phase + ') - ' + date : 'Amazon nightly check FAILED (not a sync night) - ' + date;
  const lines = [
    phase ? 'The ' + phase + ' Amazon sync did not complete cleanly, so Amazon may not match the board.' : 'The nightly Amazon check did not complete cleanly (no Autoship date is due tonight, but fix it before the next one).',
    '', 'What went wrong:', ...problems.map((p) => '  - ' + p), '',
  ];
  if (due && due.items && due.items.length) { lines.push('Items due (' + phase + '):'); due.items.slice(0, 12).forEach((i) => lines.push('  - ' + i.name + ' (' + i.boardDate + ', ' + i.why + ')')); if (due.items.length > 12) lines.push('  ... and ' + (due.items.length - 12) + ' more'); lines.push(''); }
  lines.push('To fix: if it says signed out, run  node scripts\\amazon-browser.mjs setup  and sign in; then  node scripts\\amazon-browser.mjs sync  (add --dry first to preview).');
  if (tail) lines.push('', 'End of the run\'s output:', ...String(tail).trim().split(/\r?\n/).slice(-40).map((l) => '  ' + l));
  return { subject, text: lines.join('\n') + '\n' };
}

// ── the record ──
export function loadState(dir = STATE_DIR) { try { const s = JSON.parse(fs.readFileSync(path.join(dir, 'nightly.json'), 'utf8')); return { runs: s.runs || [], emails: s.emails || [] }; } catch { return { runs: [], emails: [] }; } }
export function saveState(s, dir = STATE_DIR) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'nightly.json'), JSON.stringify({ runs: s.runs.slice(-60), emails: s.emails.slice(-60) }, null, 1)); }
export const emailKey = (kind, date, problems) => kind + '|' + date + '|' + String((problems || [])[0] || '').slice(0, 80);
export const alreadyEmailed = (s, key) => s.emails.some((e) => e.key === key);

// ── the missed-run check ──
// A sync was due on `y` if some Staged Amazon item's Autoship date was y (the day of) or y+1 (the day before). Nothing recorded for y at all => the job never ran.
// A run that was recorded as failed has already sent its own mail, so it is not reported twice.
export function watchdogVerdict({ dates, runs, today }) {
  const y = addDays(today, -1);
  const due = (dates || []).some((d) => { const n = dayNo(d) - dayNo(y); return n === 0 || n === 1; });
  if (!due) return { due: false, date: y, email: false };
  const mine = runs.filter((r) => r.date === y);
  if (mine.some((r) => r.kind === 'sync' && r.ok)) return { due: true, date: y, email: false, why: 'synced' };
  if (mine.length) return { due: true, date: y, email: false, why: 'ran but failed (that run emailed already)' };
  return { due: true, date: y, email: true, why: 'nothing was recorded for ' + y };
}

// ── running things ──
const node = (script, args = [], limit) => { const r = spawnSync(process.execPath, [path.join(here, script), ...args], { encoding: 'utf8', timeout: limit, maxBuffer: 1 << 26 }); return { code: r.status == null ? 1 : r.status, out: (r.stdout || '') + (r.stderr || ''), timedOut: !!(r.error && r.error.code === 'ETIMEDOUT') }; };

async function mailFailure(msg, state, key) {
  console.log('\n=== FAILURE: ' + msg.subject + '\n' + msg.text);
  if (alreadyEmailed(state, key)) { console.log('(already emailed about this today)'); return; }
  const cfg = readConfig();
  if (!cfg) { console.log('EMAIL NOT SENT: settings missing (' + missingSettings().join(', ') + ') -- add them to .dev.vars, see scripts/notify-email.mjs'); return; }
  const r = await sendMail(cfg, msg);
  console.log(r.ok ? 'Email: ' + r.detail : 'EMAIL FAILED: ' + r.detail);
  if (r.ok) { state.emails.push({ key, at: new Date().toISOString() }); saveState(state); }
}

async function nightly() {
  const date = etDate(), at = new Date().toISOString();
  try { await watchdog(); } catch (e) { console.log('watchdog failed: ' + e.message); } // first: was YESTERDAY's day-before / day-of sync missed? (mails if so; does not change this run's result)
  const state = loadState();
  const g = node('amazon-sync.mjs', ['--due'], 120000);
  let due = null; try { due = JSON.parse(g.out.slice(g.out.indexOf('{'))); } catch { /* handled below */ }
  if (g.code !== 0 || !due) {
    const problems = ['could not read the board (amazon-sync.mjs --due): ' + g.out.trim().split(/\r?\n/).slice(-1)[0]];
    state.runs.push({ date, at, kind: 'gate', due: null, ok: false, problems }); saveState(state);
    await mailFailure(composeFailure({ date, due: null, kind: 'gate', problems, tail: g.out }), state, emailKey('gate', date, problems));
    return 1;
  }
  const kind = due.due ? 'sync' : 'arrive';
  console.log('[' + date + '] due=' + due.due + (due.due ? ' (' + phaseOf(due) + ')' : '') + ' -> ' + kind);
  let res = node('amazon-browser.mjs', [kind], RUN_LIMIT_MS);
  if (res.code !== 0 && !signedOut(res.out) && !res.timedOut) { console.log('first attempt failed; trying once more'); res = node('amazon-browser.mjs', [kind], RUN_LIMIT_MS); }
  console.log(res.out);
  const a = assess({ kind, ...res });
  state.runs.push({ date, at, kind, due: due.due, ok: a.ok, problems: a.problems }); saveState(state);
  if (a.ok) { console.log('OK: nothing needs attention.'); return 0; }
  await mailFailure(composeFailure({ date, due, kind, problems: a.problems, tail: res.out }), state, emailKey(kind, date, a.problems));
  return 1;
}

async function watchdog() {
  const today = etDate(), state = loadState();
  const g = node('amazon-sync.mjs', ['--due'], 120000);
  let due = null; try { due = JSON.parse(g.out.slice(g.out.indexOf('{'))); } catch { /* below */ }
  if (!due) { console.log('watchdog: could not read the board: ' + g.out.trim().slice(-200)); return 1; }
  const v = watchdogVerdict({ dates: due.dates, runs: state.runs, today });
  console.log('watchdog: ' + JSON.stringify(v));
  if (!v.email) return 0;
  const problems = ['no Amazon sync was recorded for ' + v.date + ', a day-before / day-of night: the nightly job did not run (computer off or asleep, app closed, task paused?)'];
  const msg = { subject: 'Amazon board sync DID NOT RUN (' + v.date + ')', text: 'An Amazon Autoship date was due on ' + v.date + ' (or the next day), but no sync was recorded.\n\n  - ' + problems[0] + '\n\nRun it now:  node scripts\\amazon-browser.mjs sync  (add --dry first to preview). Then check why the 11 pm job did not run.\n' };
  await mailFailure(msg, state, emailKey('watchdog', v.date, problems));
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = process.argv.includes('--test-email')
    ? (async () => { const cfg = readConfig(); if (!cfg) { console.log('Not configured: add ' + missingSettings().join(', ') + ' to .dev.vars (see scripts/notify-email.mjs).'); return 1; } const r = await sendMail(cfg, { subject: 'Normal Protocol: test email', text: 'If you can read this, the Amazon sync can email you when it needs attention.\n' }); console.log(r.ok ? r.detail : 'FAILED: ' + r.detail); return r.ok ? 0 : 1; })()
    : process.argv.includes('--watchdog') ? watchdog() : nightly();
  run.then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
}
