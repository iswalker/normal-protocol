/* stamp-assets.mjs -- puts a content hash on every local script / stylesheet in index.html:  js/board.js?v=3fa9c01b2d

   Why: the middleware (functions/_middleware.js) tells browsers to keep a versioned file for a YEAR ("immutable"), so a repeat visit
   fetches no JS / CSS at all. That is only safe because the URL changes whenever the file does: index.html (never cached without
   asking) names the NEW url after a deploy, and the browser has never seen it.  So: change a js/ css/ vendor/ file -> run this ->
   commit index.html with it.  (The git pre-commit hook in .githooks does it for you; `npm run verify:assets` fails if a stamp is stale.)

     node scripts/stamp-assets.mjs            rewrite index.html (prints what changed)
     node scripts/stamp-assets.mjs --check    change nothing; exit 1 listing the stale stamps

   The hash is over the file's text with CRLF turned into LF, so it is the same on every machine (and on Cloudflare's build, if this is
   ever used as the Pages build command -- it is idempotent). Fonts are not stamped: they are immutable by FILE NAME (see fonts/README.md). */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.normalize(path.join(fileURLToPath(import.meta.url), '..', '..'));
// <script src="js/x.js[?v=..]"> and <link ... href="css/x.css[?v=..]"> for the three versioned folders (nothing remote, nothing else)
export const REF = /(<script\b[^>]*?\bsrc="|<link\b[^>]*?\bhref=")((?:js|css|vendor)\/[^"?#]+)(\?v=[0-9a-f]*)?(")/g;

export const hashOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 10);

// html -> html with every reference stamped; `stale` lists the ones that were missing or wrong
export function stamp(html, root = ROOT) {
  const stale = [];
  const out = html.replace(REF, (all, pre, p, old, q) => {
    const want = '?v=' + hashOf(path.join(root, p));
    if (old !== want) stale.push({ file: p, had: old || '(none)', want });
    return pre + p + want + q;
  });
  return { html: out, stale };
}
export const references = (html) => [...html.matchAll(REF)].map((m) => ({ file: m[2], v: m[3] || null }));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const f = path.join(ROOT, 'index.html');
  const html = fs.readFileSync(f, 'utf8');
  const { html: out, stale } = stamp(html);
  if (process.argv.includes('--check')) {
    if (stale.length) { console.log('index.html has stale asset stamps (run: node scripts/stamp-assets.mjs):'); stale.forEach((s) => console.log('  ' + s.file + '  ' + s.had + ' -> ' + s.want)); process.exit(1); }
    console.log('asset stamps are current');
  } else if (stale.length) {
    fs.writeFileSync(f, out);
    console.log('stamped index.html:'); stale.forEach((s) => console.log('  ' + s.file + '  ' + s.had + ' -> ' + s.want));
  } else console.log('asset stamps already current');
}
