/* verify-nightly.mjs -- offline checks of the failure emails: the SMTP client (against a fake SMTP server on localhost), the judging of a nightly run,
   the missed-run watchdog, the mail text, and the record. Nothing leaves this computer.      Run:  npm run verify:nightly */
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendMail, readConfig, parseVars, buildMessage, missingSettings } from './notify-email.mjs';
import { assess, composeFailure, phaseOf, watchdogVerdict, addDays, etDate, loadState, saveState, emailKey, alreadyEmailed } from './amazon-nightly.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ->  ' + (detail || ''))); };

// ── a fake SMTP server ──
function fakeSmtp({ user, password }) {
  const got = { messages: [], auth: null, commands: [] };
  const server = net.createServer((sock) => {
    sock.on('error', () => {}); sock.setEncoding('utf8'); let buf = '', inData = false, data = '';
    const say = (s) => sock.write(s + '\r\n');
    say('220 fake ESMTP');
    sock.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; got.messages.push(data); data = ''; say('250 queued'); } else data += (line.startsWith('..') ? line.slice(1) : line) + '\n'; continue; }
        got.commands.push(line.split(' ')[0]);
        if (/^EHLO/i.test(line)) { sock.write('250-fake\r\n250 AUTH PLAIN\r\n'); }
        else if (/^AUTH PLAIN/i.test(line)) { const [, u, p] = Buffer.from(line.split(' ')[2], 'base64').toString('utf8').split('\0'); got.auth = { u, p }; say(u === user && p === password ? '235 ok' : '535 5.7.8 Username and Password not accepted'); }
        else if (/^MAIL FROM/i.test(line) || /^RCPT TO/i.test(line)) say('250 ok');
        else if (/^DATA/i.test(line)) { inData = true; say('354 go'); }
        else if (/^QUIT/i.test(line)) { say('221 bye'); sock.end(); }
      }
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, got, port: server.address().port })));
}
const decodeBody = (raw) => { const body = raw.split('\n\n').slice(1).join('\n\n').replace(/\n/g, ''); return Buffer.from(body, 'base64').toString('utf8'); };

{
  const s = await fakeSmtp({ user: 'sender@example.com', password: 'app-pass-123' });
  const cfg = { host: '127.0.0.1', port: s.port, secure: false, user: 'sender@example.com', password: 'app-pass-123', from: 'sender@example.com', to: 'me@example.com' };
  const r = await sendMail(cfg, { subject: 'Amazon sync FAILED – düsseldorf', text: 'line one\n.a line starting with a dot\nlast line' });
  check('a mail goes through the SMTP conversation (EHLO, AUTH, MAIL, RCPT, DATA, QUIT)', r.ok && ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA'].every((c) => s.got.commands.includes(c)), JSON.stringify([r, s.got.commands]));
  check('...with the configured credentials and recipient', s.got.auth && s.got.auth.u === 'sender@example.com' && s.got.auth.p === 'app-pass-123' && /To: me@example\.com/.test(s.got.messages[0]));
  check('...the subject survives non-ASCII (encoded) and the body arrives intact, a line starting with "." included', /Subject: =\?UTF-8\?B\?/.test(s.got.messages[0]) && decodeBody(s.got.messages[0]) === 'line one\n.a line starting with a dot\nlast line', JSON.stringify(decodeBody(s.got.messages[0])));
  const bad = await sendMail({ ...cfg, password: 'wrong' }, { subject: 's', text: 't' });
  check('a rejected login answers { ok:false } with the server\'s words (it does not throw, and never echoes the password)', bad.ok === false && /535/.test(bad.detail) && !/wrong/.test(bad.detail), JSON.stringify(bad));
  check('no mail was queued by the rejected login', s.got.messages.length === 1);
  const refused = await sendMail({ ...cfg, host: 'smtp.example.com' }, { subject: 's', text: 't' });
  check('a plain (non-TLS) connection to a real host is refused', refused.ok === false && /non-TLS/.test(refused.detail), JSON.stringify(refused));
  const down = await sendMail({ ...cfg, port: 1 }, { subject: 's', text: 't' });
  check('an unreachable server answers { ok:false } (no exception)', down.ok === false && /SMTP/.test(down.detail), JSON.stringify(down));
  check('no settings -> { ok:false } "not configured"', (await sendMail(null, { subject: 's', text: 't' })).ok === false);
  s.server.close();
}

// ── settings ──
{
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-')), '.dev.vars');
  fs.writeFileSync(f, '# c\nTURSO_URL=libsql://x\nNOTIFY_EMAIL="me@example.com"\nSMTP_USER=a@example.com\nSMTP_PASSWORD=abcd efgh ijkl mnop\n');
  const cfg = readConfig({}, f);
  check('settings are read from .dev.vars (quotes stripped, defaults: smtp.gmail.com:465, from = user)', cfg && cfg.to === 'me@example.com' && cfg.user === 'a@example.com' && cfg.password === 'abcd efgh ijkl mnop' && cfg.host === 'smtp.gmail.com' && cfg.port === 465 && cfg.from === 'a@example.com', JSON.stringify(cfg && { ...cfg, password: '***' }));
  check('...the environment wins over the file', readConfig({ NOTIFY_EMAIL: 'other@example.com' }, f).to === 'other@example.com');
  check('...missing settings give null and name what is missing', readConfig({}, '/nonexistent/.dev.vars') === null && missingSettings({}, '/nonexistent/.dev.vars').join() === 'NOTIFY_EMAIL,SMTP_USER,SMTP_PASSWORD');
  check('parseVars ignores comments and blank lines', Object.keys(parseVars('# a\n\nA=1\nb=2\nC_D="x y"')).join() === 'A,C_D');
}

// ── judging a run ──
const okSync = 'Arrival day: Amazon arrives on the 13th (board 2026-12-07 + 6 days = the 13th) -- ok.\n\nALREADY MATCHING (23)\n  Shower Filter (B072YXV467)\n\nPARKED AT THE FURTHEST DATE AMAZON OFFERS (1)\n  Betaine HCl (B00GW6L3SE): board 2027-11 is not offered yet\n\nON AMAZON, NOT ON THE BOARD\n  Every item on Amazon for the Dec 2026 delivery is on the board.\n';
check('a clean sync (matching items, parked ones, nothing missing) is OK', assess({ kind: 'sync', code: 0, out: okSync }).ok);
check('a clean arrival-only check is OK', assess({ kind: 'arrive', code: 0, out: 'Arrival day: Amazon arrives on the 13th (board 2026-12-07 + 6 days = the 13th) -- ok.\n' }).ok);
check('a change that was made and verified is OK', assess({ kind: 'sync', code: 0, out: 'Arrival day: changed Amazon from the 12th to the 13th (x); now reads the 13th -- verified.\n\nCHANGED (1)\n  AKG (B00PKLEHP8): next delivery December 12 -> January 12, 2027\n' }).ok);
let a = assess({ kind: 'sync', code: 1, out: 'Error: SIGNED OUT -- run: node scripts/amazon-browser.mjs setup\n    at arrive' });
check('signed out is a failure that says how to fix it', !a.ok && a.problems.length === 1 && /signed the saved session out/.test(a.problems[0]) && /setup/.test(a.problems[0]), JSON.stringify(a));
a = assess({ kind: 'sync', code: 0, out: 'Arrival day: changed Amazon from the 12th to the 13th (x); now reads the 12th -- NOT VERIFIED.\n' });
check('an arrival-day change that could not be verified is a failure', !a.ok && /NOT VERIFIED/.test(a.problems[0]), JSON.stringify(a));
a = assess({ kind: 'arrive', code: 0, out: 'Arrival day: could not find the "Arrive by the Nth" setting on the preferences page.\n' });
check('...so is a missing setting', !a.ok && /could not find/.test(a.problems[0]));
a = assess({ kind: 'sync', code: 0, out: okSync + '\nSKIPPED (2)\n  Trash Bags (B075X2DGBF): not found on the Subscribe & Save page\n  AKG (B00PKLEHP8): Amazon does not offer "9-m"\n\nON AMAZON, NOT ON THE BOARD\n  x\n' });
check('every SKIPPED item is a failure of its own (not found, a value Amazon does not offer)', !a.ok && a.problems.length === 2 && /Trash Bags/.test(a.problems[0]) && /9-m/.test(a.problems[1]), JSON.stringify(a));
a = assess({ kind: 'sync', code: 1, out: 'boom', timedOut: true });
check('a run that timed out is a failure', !a.ok && /longer than 25 minutes/.test(a.problems[0]));
a = assess({ kind: 'sync', code: 1, out: 'node:internal/x\nError: browserType.launch failed' });
check('a crash is a failure and carries the last line', !a.ok && /exit code 1/.test(a.problems[0]) && /launch failed/.test(a.problems[0]));
check('a clean exit that printed no arrival line is not trusted', !assess({ kind: 'sync', code: 0, out: 'ALREADY MATCHING (1)\n  x\n' }).ok);

// ── the mail text ──
const dueEve = { due: true, items: [{ name: 'D-Ribose', boardDate: '2026-12-07', daysAway: 1, why: 'ships tomorrow (the eve)' }] };
const dueBoth = { due: true, items: [{ name: 'A', boardDate: '2026-12-07', daysAway: 1, why: 'x' }, { name: 'B', boardDate: '2026-12-06', daysAway: 0, why: 'y' }] };
check('the phase is day-before, day-of, or both', phaseOf(dueEve) === 'day-before' && phaseOf({ items: [{ daysAway: 0 }] }) === 'day-of' && phaseOf(dueBoth) === 'day-before + day-of' && phaseOf({ items: [] }) === '');
let m = composeFailure({ date: '2026-12-06', due: dueEve, kind: 'sync', problems: ['Amazon has signed the saved session out'], tail: 'line1\nline2' });
check('the subject names the failure and the phase; the body says what, which items, and how to fix it', /FAILED \(day-before\)/.test(m.subject) && /signed the saved session out/.test(m.text) && /D-Ribose/.test(m.text) && /amazon-browser\.mjs setup/.test(m.text) && /line2/.test(m.text), m.subject);
m = composeFailure({ date: '2026-12-09', due: { due: false, items: [] }, kind: 'arrive', problems: ['x'], tail: '' });
check('on a quiet night the mail says so (fix it before the next sync night)', /not a sync night/.test(m.subject) && /before the next one/.test(m.text), m.subject);

// ── the missed-run watchdog ──
{
  const dates = ['2026-12-07', '2027-01-07'];
  check('addDays crosses month and year ends', addDays('2026-12-31', 1) === '2027-01-01' && addDays('2027-03-01', -1) === '2027-02-28');
  check('a sync was due yesterday the day before the date (date 12/7: yesterday 12/6 -> due) and nothing is recorded -> email', (() => { const v = watchdogVerdict({ dates, runs: [], today: '2026-12-07' }); return v.due && v.email && v.date === '2026-12-06'; })());
  check('...and the day of it (yesterday 12/7)', watchdogVerdict({ dates, runs: [], today: '2026-12-08' }).email === true);
  check('...but not two days before, nor the day after (yesterday 12/8)', !watchdogVerdict({ dates, runs: [], today: '2026-12-05' }).due && !watchdogVerdict({ dates, runs: [], today: '2026-12-09' }).due && !watchdogVerdict({ dates, runs: [], today: '2026-12-09' }).email);
  check('a recorded successful sync for that day: no email', watchdogVerdict({ dates, runs: [{ date: '2026-12-06', kind: 'sync', ok: true }], today: '2026-12-07' }).email === false);
  check('a run that failed was already emailed by itself: the watchdog stays quiet', (() => { const v = watchdogVerdict({ dates, runs: [{ date: '2026-12-06', kind: 'sync', ok: false }], today: '2026-12-07' }); return !v.email && /emailed already/.test(v.why); })());
  check('a record from another day does not count', watchdogVerdict({ dates, runs: [{ date: '2026-12-05', kind: 'sync', ok: true }], today: '2026-12-07' }).email === true);
  check('no dates on the board: nothing was due', watchdogVerdict({ dates: [], runs: [], today: '2026-12-07' }).due === false);
}

// ── the record ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-'));
  check('an empty record loads as empty', JSON.stringify(loadState(dir)) === '{"runs":[],"emails":[]}');
  const s = loadState(dir); s.runs.push({ date: '2026-12-06', kind: 'sync', ok: false }); const key = emailKey('sync', '2026-12-06', ['signed out']); s.emails.push({ key, at: 'x' }); saveState(s, dir);
  const back = loadState(dir);
  check('runs and sent mails are kept between runs', back.runs.length === 1 && alreadyEmailed(back, key) && !alreadyEmailed(back, emailKey('sync', '2026-12-07', ['signed out'])) && !alreadyEmailed(back, emailKey('sync', '2026-12-06', ['another problem'])));
  for (let i = 0; i < 80; i++) s.runs.push({ date: 'd' + i });
  saveState(s, dir);
  check('the record is capped', loadState(dir).runs.length === 60);
  check('etDate gives YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(etDate()));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n' + pass + '/' + (pass + fail) + ' passed'); process.exit(fail ? 1 : 0);
