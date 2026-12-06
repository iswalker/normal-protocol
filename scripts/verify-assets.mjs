/* verify-assets.mjs -- the browser-cache safety net (see scripts/stamp-assets.mjs and the caching comment in functions/_middleware.js).

   A versioned file is cached for a year; that is only safe while the version in index.html is the hash of the file as it is NOW.
   This fails the moment a js/ css/ vendor/ file was edited without index.html being re-stamped, so a stale page can never be pushed.
   No browser, no network.     Run:  npm run verify:assets */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, stamp, references, hashOf } from './stamp-assets.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ->  ' + (detail || ''))); };
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// ── the real index.html ──
{
  const { stale } = stamp(html);
  check('every asset stamp in index.html is the hash of the file as it is now' + (stale.length ? '  (run: node scripts/stamp-assets.mjs)' : ''), stale.length === 0, JSON.stringify(stale));
  const refs = references(html);
  check('...and there are stamped references to the app\'s own scripts and stylesheets', refs.length >= 10 && refs.every((r) => /^\?v=[0-9a-f]{10}$/.test(r.v || '')), JSON.stringify(refs.filter((r) => !r.v)));
  const local = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^(https?:)?\/\//.test(s));
  const unstamped = local.filter((s) => !/\?v=[0-9a-f]{10}$/.test(s));
  check('no local <script src> is left without a version (it would be fetched on every visit, or worse, cached unversioned)', unstamped.length === 0, unstamped.join(', '));
  const sheets = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^(https?:)?\/\//.test(s));
  check('...nor a local stylesheet', sheets.length >= 3 && sheets.every((s) => /\?v=[0-9a-f]{10}$/.test(s)), sheets.join(', '));
  check('index.html pulls nothing from a third-party host (fonts are self-hosted)', !/(googleapis|gstatic|cdn\.|unpkg|jsdelivr)/i.test(html.replace(/<!--[\s\S]*?-->/g, '')));
}

// ── the stamping itself ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stamp-'));
  fs.mkdirSync(path.join(dir, 'js')); fs.mkdirSync(path.join(dir, 'css'));
  fs.writeFileSync(path.join(dir, 'js/a.js'), 'console.log(1);\nconsole.log(2);\n');
  fs.writeFileSync(path.join(dir, 'css/a.css'), 'body{margin:0}\n');
  const page = '<link rel="stylesheet" href="css/a.css">\r\n<link rel="icon" href="Logos/x.png">\r\n<script src="js/a.js"></script>\r\n<script src="https://cdn.example/x.js"></script>\r\n';
  const s1 = stamp(page, dir);
  check('stamping adds ?v=<hash> to local js / css only (not icons, not remote scripts), keeping the page\'s line endings', /css\/a\.css\?v=[0-9a-f]{10}"/.test(s1.html) && /js\/a\.js\?v=[0-9a-f]{10}"/.test(s1.html) && s1.html.includes('href="Logos/x.png"') && s1.html.includes('src="https://cdn.example/x.js"') && s1.html.split('\r\n').length === page.split('\r\n').length, s1.html);
  check('...it is idempotent (stamping a stamped page changes nothing)', stamp(s1.html, dir).stale.length === 0 && stamp(s1.html, dir).html === s1.html);
  const before = hashOf(path.join(dir, 'js/a.js'));
  fs.writeFileSync(path.join(dir, 'js/a.js'), 'console.log(1);\r\nconsole.log(2);\r\n'); // same text, Windows line endings
  check('...the hash does not depend on the line endings (same on every machine)', hashOf(path.join(dir, 'js/a.js')) === before);
  fs.writeFileSync(path.join(dir, 'js/a.js'), 'console.log(1);\nconsole.log(3);\n');
  const s2 = stamp(s1.html, dir);
  check('...and changing a file changes its stamp (a deploy makes the browser ask for a new url) and reports the stale one', s2.stale.length === 1 && s2.stale[0].file === 'js/a.js' && s2.html !== s1.html && s2.html.match(/css\/a\.css\?v=([0-9a-f]+)/)[1] === s1.html.match(/css\/a\.css\?v=([0-9a-f]+)/)[1]);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── fonts ──
{
  const css = fs.readFileSync(path.join(ROOT, 'css/fonts.css'), 'utf8');
  const used = [...css.matchAll(/url\(\.\.\/fonts\/([^)]+)\)/g)].map((m) => m[1]);
  const missing = used.filter((f) => !fs.existsSync(path.join(ROOT, 'fonts', f)));
  check('css/fonts.css declares faces and every font file it names exists in fonts/', used.length >= 8 && missing.length === 0, missing.join(', '));
  check('...they are real woff2 files', used.every((f) => fs.readFileSync(path.join(ROOT, 'fonts', f)).subarray(0, 4).toString('latin1') === 'wOF2'));
  const pre = [...html.matchAll(/<link\b[^>]*rel="preload"[^>]*as="font"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  check('the preloaded fonts exist, are declared in fonts.css under the same path, and carry crossorigin (or the browser fetches them twice)', pre.length >= 1 && pre.every((h) => used.includes(h.replace(/^fonts\//, '')) && new RegExp('href="' + h.replace(/[.]/g, '\\.') + '"[^>]*crossorigin').test(html)), pre.join(', '));
  check('the font licence (SIL OFL) ships with the fonts', fs.existsSync(path.join(ROOT, 'fonts/OFL.txt')) && /SIL OPEN FONT LICENSE/i.test(fs.readFileSync(path.join(ROOT, 'fonts/OFL.txt'), 'utf8')));
}

console.log('\n' + pass + '/' + (pass + fail) + ' passed'); process.exit(fail ? 1 : 0);
