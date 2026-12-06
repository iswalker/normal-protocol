/* Amazon browser driver -- Playwright launches its OWN Chrome window (no Claude in Chrome extension), the same pattern as the
   cbr-automation importers (persistent profile, login done once by hand, later runs reuse the saved session).
     node scripts/amazon-browser.mjs setup     opens a visible Chrome window on Amazon: sign in yourself (password / 2FA / captcha stay with you); closes when signed in
     node scripts/amazon-browser.mjs sync      pushes the board's Amazon Autoship items (scripts/amazon-sync.mjs manifest) to Subscribe & Save: quantity, Delivered every, Next delivery by.
                                               --dry only reads and prints the differences; --only ASIN limits it to one product; --show watches it in a visible window
     node scripts/amazon-browser.mjs arrive    Amazon's monthly "Arrive by the Nth" (delivery preferences) must be the day of (soonest board Autoship date + 6 days): reads it,
                                               and changes it through the calendar when it differs (--dry only reports). `sync` does this first as well.
     node scripts/amazon-browser.mjs probe     headless, READ-ONLY: is the saved session still signed in? how many Subscribe & Save tiles load? what does the
                                               "Monthly subscriptions" block of the delivery preferences page say? (add --show to watch it in a visible window)
   The profile lives OUTSIDE the repo and OneDrive (AMAZON_PROFILE_DIR to override). It holds the Amazon session cookies: never commit or sync it. */
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

export const PROFILE_DIR = process.env.AMAZON_PROFILE_DIR || path.join(os.homedir(), '.normal-protocol-amazon-profile');
export const URLS = {
  subs: 'https://www.amazon.com/gp/subscribe-and-save/manager/viewsubscriptions',
  prefs: 'https://www.amazon.com/auto-deliveries/preferences',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const isSignin = (url) => /\/ap\/(signin|cvf|mfa|challenge)|\/errors\/validateCaptcha/.test(url);

export async function launch({ headless }) {
  return chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless,
    args: ['--disable-blink-features=AutomationControlled'], ignoreDefaultArgs: ['--enable-automation'],
    viewport: headless ? { width: 1400, height: 1000 } : null,
  });
}

async function setup() {
  console.log('Opening Chrome with the profile ' + PROFILE_DIR + '\nSign in to Amazon in the window, then CLOSE THE WINDOW yourself when you are done (waits up to 2 hours)...');
  const ctx = await launch({ headless: false });
  let closed = false, sawSignedIn = false;
  ctx.on('close', () => { closed = true; });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(URLS.subs, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 1440 && !closed; i++) { // 2 h, 5 s steps; never closes the window itself
    await sleep(5000);
    try {
      if (!isSignin(page.url()) && /subscribe-and-save|auto-deliveries/.test(page.url()) && !sawSignedIn) { sawSignedIn = true; console.log('Signed in -- close the window when you are ready to save the session.'); }
    } catch { /* page navigating or closed */ }
  }
  if (!closed) { console.log('Timed out waiting for the window to be closed; closing it now.'); try { await ctx.close(); } catch { /* already closed */ } }
  console.log(sawSignedIn ? 'Window closed -- session saved.' : 'Window closed, but it never reached the Subscribe & Save page signed in; run probe to check.');
  return sawSignedIn ? 0 : 1;
}

async function probe(show) {
  const ctx = await launch({ headless: !show });
  const page = ctx.pages()[0] || await ctx.newPage();
  try {
    await page.goto(URLS.subs, { waitUntil: 'load', timeout: 60000 });
    await sleep(3000);
    if (isSignin(page.url())) { console.log('SIGNED OUT -- run: node scripts/amazon-browser.mjs setup'); return 2; }
    await page.reload({ waitUntil: 'load' }); await sleep(3000);
    const n = await page.evaluate(async () => {
      const tiles = () => document.querySelectorAll('div[data-edit-url]');
      for (let i = 0; i < 12; i++) { const t = tiles(); if (t.length) t[t.length - 1].scrollIntoView(); await new Promise((r) => setTimeout(r, 800)); }
      return tiles().length;
    });
    console.log('Subscribe & Save tiles loaded: ' + n);
    await page.goto(URLS.prefs, { waitUntil: 'load', timeout: 60000 }); await sleep(3000);
    if (isSignin(page.url())) { console.log('Preferences page asked for sign-in again: ' + page.url().split('?')[0]); return 2; }
    const body = await page.evaluate(() => document.body.innerText);
    const at = body.search(/Monthly subscriptions/i);
    console.log('--- Monthly subscriptions block ---\n' + (at < 0 ? '(heading not found; page text starts: ' + body.slice(0, 300).replace(/\s+/g, ' ') + ')' : body.slice(at, at + 400)));
    return 0;
  } finally { await ctx.close(); }
}

const pad2 = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Opens the tile's "Change your delivery schedule" panel and returns the three selects' current values. Closes nothing.
async function openSchedule(page, asin) {
  const tile = page.locator('div[data-edit-url*="' + asin + '"]').first();
  if (!(await tile.count())) return null;
  await tile.scrollIntoViewIfNeeded();
  await tile.getByText('Edit', { exact: true }).first().click();
  await page.getByText('Change your delivery schedule').first().click({ timeout: 15000 });
  await page.locator('select[name="changeQuantity"]').waitFor({ state: 'attached', timeout: 15000 });
  return page.evaluate(() => {
    const v = (n) => document.querySelector('select[name="' + n + '"]');
    const q = v('changeQuantity'), f = v('changeFrequency'), d = v('changeNextDeliveryDate');
    return { qty: Number(q.value), every: f.value, date: d.value, dateLabel: d.selectedOptions[0].text.trim(), dates: [...d.options].map((o) => ({ value: o.value, label: o.text.trim() })), everies: [...f.options].map((o) => o.value) };
  });
}
async function closeDialog(page) {
  const x = page.locator('.a-popover-modal .a-button-close, .a-popover .a-button-close').first();
  if (await x.count()) await x.click().catch(() => {}); else await page.keyboard.press('Escape');
  await sleep(700);
}
async function loadTiles(page) {
  await page.goto(URLS.subs, { waitUntil: 'load', timeout: 60000 }); await sleep(2500);
  if (isSignin(page.url())) throw new Error('SIGNED OUT -- run: node scripts/amazon-browser.mjs setup');
  await page.reload({ waitUntil: 'load' }); await sleep(3000);
  await page.evaluate(async () => { for (let i = 0; i < 12; i++) { const t = document.querySelectorAll('div[data-edit-url]'); if (t.length) t[t.length - 1].scrollIntoView(); await new Promise((r) => setTimeout(r, 700)); } });
}

// Amazon's monthly delivery day: the board's rule is soonest Autoship date + 6 days (amazon-sync.mjs --due prints arriveBy).
async function arrive(page, { dry }) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const due = JSON.parse(execFileSync(process.execPath, [path.join(here, 'amazon-sync.mjs'), '--due'], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  if (!due.arriveBy) return 'Arrival day: no upcoming Autoship date on the board, nothing to check.';
  const want = due.arriveBy.day;
  await page.goto(URLS.prefs, { waitUntil: 'load', timeout: 60000 }); await sleep(2500);
  if (isSignin(page.url())) throw new Error('SIGNED OUT -- run: node scripts/amazon-browser.mjs setup');
  const readDay = async () => { const m = /Arrive by the (\d+)/.exec(await page.evaluate(() => document.body.innerText)); return m ? Number(m[1]) : null; };
  const have = await readDay();
  if (have == null) return 'Arrival day: could not find the "Arrive by the Nth" setting on the preferences page.';
  const why = 'board ' + due.arriveBy.basis + ' + 6 days = the ' + want + 'th';
  if (have === want) return 'Arrival day: Amazon arrives on the ' + have + 'th (' + why + ') -- ok.';
  if (dry) return 'Arrival day: Amazon arrives on the ' + have + 'th, the board says the ' + want + 'th (' + why + ')  [dry run]';
  await page.getByText(/Arrive by the \d+/).first().click();
  const cell = page.locator('a.cddLink.day.clickable[data-day="' + want + '"]').first(); // the earliest month that offers that day
  await cell.waitFor({ state: 'visible', timeout: 15000 });
  await cell.click(); await sleep(800);
  await page.locator('#changedeliverydatePrimaryBtn').first().click(); await sleep(3000);
  await page.goto(URLS.prefs, { waitUntil: 'load', timeout: 60000 }); await sleep(2500);
  const now = await readDay();
  return 'Arrival day: changed Amazon from the ' + have + 'th to the ' + want + 'th (' + why + '); now reads the ' + now + 'th' + (now === want ? ' -- verified.' : ' -- NOT VERIFIED.');
}

async function sync({ dry, only, show }) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const manifest = JSON.parse(execFileSync(process.execPath, [path.join(here, 'amazon-sync.mjs')], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  let items = manifest.items; if (only) items = items.filter((e) => e.asin === only);
  const report = { changed: [], same: [], skipped: [], parked: [] };
  const ctx = await launch({ headless: !show });
  const page = ctx.pages()[0] || await ctx.newPage();
  try {
    if (!only) { try { report.arrival = await arrive(page, { dry }); } catch (err) { if (/SIGNED OUT/.test(err.message)) throw err; report.arrival = 'Arrival day: check failed (' + String(err.message).split('\n')[0] + ')'; } }
    await loadTiles(page);
    for (const e of items) {
      const label = e.name + ' (' + e.asin + ')';
      if (e.problems && e.problems.length) { report.skipped.push(label + ': ' + e.problems.join('; ')); continue; }
      let cur;
      try {
        cur = await openSchedule(page, e.asin);
        if (!cur) { await loadTiles(page); cur = await openSchedule(page, e.asin); } // the tiles re-render after a change: reload once and look again
      } catch (err) { report.skipped.push(label + ': could not open its schedule (' + String(err.message).split('\n')[0] + ')'); await closeDialog(page); continue; }
      if (!cur) { report.skipped.push(label + ': not found on the Subscribe & Save page'); continue; }
      const wantEvery = e.everyMonths + '-m';
      const ym = e.nextDelivery.year + '-' + pad2(e.nextDelivery.month);
      let wantDate = cur.dates.find((d) => d.value.startsWith(ym));
      let parked = false;
      if (!wantDate) { wantDate = cur.dates[cur.dates.length - 1]; parked = true; } // furthest offered, pushed out further on a later sync
      const diffs = [];
      if (cur.qty !== e.qty) diffs.push('quantity ' + cur.qty + ' -> ' + e.qty);
      if (cur.every !== wantEvery) diffs.push('every ' + cur.every + ' -> ' + wantEvery);
      if (cur.date.slice(0, 10) !== wantDate.value.slice(0, 10) && cur.date.slice(0, 7) !== wantDate.value.slice(0, 7)) diffs.push('next delivery ' + cur.dateLabel + ' -> ' + wantDate.label);
      if (parked) report.parked.push(label + ': board ' + ym + ' is not offered yet; furthest is ' + wantDate.label);
      if (!diffs.length) { report.same.push(label); await closeDialog(page); continue; }
      if (!cur.everies.includes(wantEvery)) { report.skipped.push(label + ': Amazon does not offer "' + wantEvery + '"'); await closeDialog(page); continue; }
      if (dry) { report.changed.push(label + ': ' + diffs.join(', ') + '  [dry run]'); await closeDialog(page); continue; }
      if (cur.qty !== e.qty) await page.locator('select[name="changeQuantity"]').selectOption(String(e.qty));
      if (cur.every !== wantEvery) await page.locator('select[name="changeFrequency"]').selectOption(wantEvery);
      if (cur.date.slice(0, 7) !== wantDate.value.slice(0, 7)) await page.locator('select[name="changeNextDeliveryDate"]').selectOption(wantDate.value);
      await sleep(500);
      await page.locator('#copaModalApplyButton input, #copaModalApplyButton').first().click();
      await page.getByText(/changed the delivery schedule|Order is being updated/i).first().waitFor({ timeout: 20000 }).catch(() => {});
      report.changed.push(label + ': ' + diffs.join(', '));
      await closeDialog(page);
      await sleep(1500);
    }
    if (!dry && report.changed.length) { // reload and read the tiles back
      await loadTiles(page);
      const back = await page.evaluate(() => [...document.querySelectorAll('div[data-edit-url]')].map((d) => ({ url: d.getAttribute('data-edit-url') || '', text: d.innerText.replace(/\s+/g, ' ') })));
      for (const e of items.filter((x) => !(x.problems && x.problems.length))) {
        const t = back.find((b) => b.url.includes(e.asin)); if (!t) continue;
        const m = /Next delivery: (\w+ \d+).*?(\d+) units? every (\d+) (month|week)/i.exec(t.text);
        console.log('  verify ' + e.name + ': ' + (m ? 'next ' + m[1] + ', ' + m[2] + ' every ' + m[3] + ' ' + m[4] + 's' : t.text.slice(-90)));
      }
    }
    // "on Amazon but not on the board" (every real run, not --only): the soonest delivery month only
    if (!only) {
      await loadTiles(page);
      const tiles = (await page.evaluate(() => [...document.querySelectorAll('div[data-edit-url]')].map((d) => ({ url: d.getAttribute('data-edit-url') || '', text: d.innerText }))))
        .map((d) => {
          const lines = d.text.split('\n').map((s) => s.trim()).filter(Boolean);
          const nx = /Next delivery: ([A-Za-z]+ \d+)/.exec(d.text), ev = /(\d+) units? every (\d+) (month|week)/i.exec(d.text);
          return { asin: (/\b(B[0-9A-Z]{9})\b/.exec(d.url) || [])[1], title: lines[0] || '', next: nx ? nx[1] : '', qty: ev ? +ev[1] : 1, every: ev ? +ev[2] : 0, unit: ev ? ev[3].toLowerCase() : 'month' };
        });
      const board = JSON.parse(execFileSync(process.execPath, [path.join(here, 'amazon-sync.mjs'), '--board'], { encoding: 'utf8', maxBuffer: 1 << 24 }));
      const amazonExtras = new Function(fs.readFileSync(path.join(here, 'amazon-extras.js'), 'utf8') + '; return amazonExtras;')();
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      report.extras = amazonExtras(tiles, board, today);
    }
  } finally { await ctx.close(); }
  const show1 = (title, list) => { if (list.length) console.log('\n' + title + ' (' + list.length + ')\n  ' + list.join('\n  ')); };
  if (report.arrival) console.log('\n' + report.arrival);
  show1(dry ? 'WOULD CHANGE' : 'CHANGED', report.changed); show1('ALREADY MATCHING', report.same); show1('PARKED AT THE FURTHEST DATE AMAZON OFFERS', report.parked); show1('SKIPPED', report.skipped);
  if (report.extras) console.log('\nON AMAZON, NOT ON THE BOARD\n  ' + report.extras.join('\n  '));
  return 0;
}

if (import.meta.url === new URL('file:///' + process.argv[1].replace(/\\/g, '/')).href) {
  const cmd = process.argv[2];
  const arrivalOnly = async (dry, show) => { const ctx = await launch({ headless: !show }); try { console.log(await arrive(ctx.pages()[0] || await ctx.newPage(), { dry })); return 0; } finally { await ctx.close(); } };
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const run = cmd === 'setup' ? setup() : cmd === 'arrive' ? arrivalOnly(process.argv.includes('--dry'), process.argv.includes('--show')) : cmd === 'sync' ? sync({ dry: process.argv.includes('--dry'), only: arg('--only'), show: process.argv.includes('--show') }) : cmd === 'probe' ? probe(process.argv.includes('--show')) : Promise.resolve(console.log('usage: node scripts/amazon-browser.mjs setup|probe|sync|arrive [--dry] [--only ASIN] [--show]') || 1);
  run.then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
