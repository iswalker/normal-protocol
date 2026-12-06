/* /api/board-settings — small board-wide settings synced across devices via
   Turso, starting with the "Pin Merchant" filter chips (see
   pinMerchant/unpinMerchant/renderPinnedMerchants in js/board.js). These used
   to live in localStorage (per-device only, which is why pinning a merchant
   on one device never showed up on another) -- one row keyed by id=1, same
   shape as meta.js's sync_meta.

   GET  -> { pinnedMerchants: string[] }
   PUT  -> body { pinnedMerchants: string[] }; replaces the stored list.
           Used only for reordering (see js/board.js's Sortable onEnd) -- the
           client fetches the current server list and reconciles its drag
           order against it right before calling this, rather than trusting
           whatever it loaded at page boot, but this is still a plain
           overwrite and not immune to a concurrent write landing in that
           gap. Reordering losing a race is cheap to redo; losing track of
           WHICH merchants are pinned at all is not.
   Also holds the Needs-attention panel's "ignored for this month" list (see
   js/board.js's renderWarnings): GET -> { pinnedMerchants, dismissedWarnings }
   where dismissedWarnings is a flat string[] of keys like
   "runout|<item>|2026-10" -- one entry = "this warning is settled for this
   month", so the same item reappears on its own the next month it is seen.
   Mutated only via POST { action: 'dismiss'|'undismiss', key } below.
   Also holds the "Merchants Shorthand" map (Settings > Configure Merchants
   Shorthand): GET -> { merchantShorthand: [{ name, short }] }, mutated only via
   POST { action: 'shorthand-set', name, short } / { action: 'shorthand-clear',
   name }, each one atomic JSON1 statement like pin/unpin.

   POST -> body { action: 'pin'|'unpin', name }; the actual "which merchants
           are pinned" mutation, done as a single atomic SQL UPDATE (SQLite's
           JSON1 functions add/remove the name against whatever the row's
           CURRENT value is at execution time -- see onRequestPost) instead
           of a read-in-JS-then-overwrite round trip. That read-then-write
           shape is exactly what silently wiped out real Autoship data
           earlier in this project (a card's PUT payload built from a
           possibly-stale in-memory copy, clobbering whatever changed
           between the read and the write) -- same class of bug, this closes
           it for pin/unpin specifically by never holding the list in
           application code as a value to write back at all. */

import { touchSyncMeta } from "./meta.js";

function httpUrl(env) {
  return env.TURSO_URL.replace(/^libsql:\/\//, "https://").replace(/\/$/, "");
}

async function pipeline(env, requests) {
  const res = await fetch(`${httpUrl(env)}/v2/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.TURSO_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ requests: [...requests, { type: "close" }] }),
  });
  if (!res.ok) throw new Error(`Turso HTTP ${res.status}`);
  const data = await res.json();
  for (const r of data.results) {
    if (r.type !== "ok") throw new Error("Statement failed: " + JSON.stringify(r.error || r));
  }
  return data.results;
}

const exec = (sql, args) => ({ type: "execute", stmt: args ? { sql, args } : { sql } });
const T = (v) => (v == null ? { type: "null" } : { type: "text", value: String(v) });

const CREATE = exec(
  "CREATE TABLE IF NOT EXISTS board_settings (id INTEGER PRIMARY KEY CHECK (id = 1), pinned_merchants TEXT)"
);

// dismissed_warnings was added after the table already existed in production,
// so it needs an ALTER -- which errors once the column is there, hence its own
// swallowed-failure call instead of riding along in the CREATE pipeline (one
// failed statement fails the whole pipeline). Cached per isolate like
// orders.js's ensureSchema so a warm isolate skips the round-trip.
let schemaEnsured = false;
async function ensureSchema(env) {
  if (schemaEnsured) return;
  await pipeline(env, [CREATE]);
  try { await pipeline(env, [exec("ALTER TABLE board_settings ADD COLUMN dismissed_warnings TEXT")]); } catch { /* already exists */ }
  try { await pipeline(env, [exec("ALTER TABLE board_settings ADD COLUMN merchant_shorthand TEXT")]); } catch { /* already exists */ }
  // the YNAB category whose transactions make up Black Friday / Prime Day (JSON { bf, pd }) -- shared by every device
  try { await pipeline(env, [exec("ALTER TABLE board_settings ADD COLUMN ynab_categories TEXT")]); } catch { /* already exists */ }
  // free-text notes for the whole board (Settings > Notes)
  try { await pipeline(env, [exec("ALTER TABLE board_settings ADD COLUMN notes TEXT")]); } catch { /* already exists */ }
  schemaEnsured = true;
}

function parseList(cell) {
  const raw = cell && cell.type !== "null" ? cell.value : null;
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v.filter((s) => typeof s === "string");
  } catch { /* corrupt row -- fall back to empty rather than fail the load */ }
  return [];
}

// merchant_shorthand is a JSON object keyed by the lower-cased, URI-encoded
// merchant name (no characters that need escaping inside a JSON path) with
// { name, short } values -- returned to the client as a flat list.
function parseShorthand(cell) {
  const raw = cell && cell.type !== "null" ? cell.value : null;
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.values(v).filter((e) => e && typeof e.name === "string" && typeof e.short === "string");
    }
  } catch { /* corrupt row -- fall back to empty rather than fail the load */ }
  return [];
}

export async function onRequestGet({ env }) {
  try {
    // Read first, repair only if the read fails: the schema work (a string of ALTER TABLEs, one round trip each) used to run before the first
  // read of every cold isolate, and the read itself already names every column it needs -- if it works, the schema is current.
    const read = () => pipeline(env, [exec("SELECT pinned_merchants, dismissed_warnings, merchant_shorthand, notes, ynab_categories FROM board_settings WHERE id = 1")]);
    let results;
    try { results = await read(); } catch { await ensureSchema(env); results = await read(); }
    const row = results[0].response.result.rows[0] || [];
    const notes = row[3] && row[3].type !== "null" ? String(row[3].value) : "";
    let ynabCategories = { bf: "", pd: "" };
    try { const v = row[4] && row[4].type !== "null" ? JSON.parse(row[4].value) : null; if (v && typeof v === "object") ynabCategories = { bf: String(v.bf || ""), pd: String(v.pd || "") }; } catch { /* corrupt: blank */ }
    return Response.json(
      { pinnedMerchants: parseList(row[0]), dismissedWarnings: parseList(row[1]), merchantShorthand: parseShorthand(row[2]), notes, ynabCategories },
    );
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPut({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  const pinnedMerchants = Array.isArray(body.pinnedMerchants)
    ? body.pinnedMerchants.filter((s) => typeof s === "string")
    : [];
  try {
    await ensureSchema(env);
    await pipeline(env, [
      exec(
        "INSERT INTO board_settings (id, pinned_merchants) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET pinned_merchants = excluded.pinned_merchants",
        [T(JSON.stringify(pinnedMerchants))]
      ),
    ]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

// Seeds the row with a real '[]' (not NULL) the first time, so the JSON1
// expressions in onRequestPost always have valid JSON to operate on even on
// a brand-new board that's never called PUT.
const SEED = exec("INSERT INTO board_settings (id, pinned_merchants) VALUES (1, '[]') ON CONFLICT(id) DO NOTHING");

// The board-wide Notes text (Settings > Notes): replaced as a whole, capped so a paste can't bloat the row.
const MAX_NOTES = 20000;
async function setNotes(env, text) {
  const value = String(text == null ? "" : text).slice(0, MAX_NOTES);
  try {
    await ensureSchema(env);
    await pipeline(env, [SEED, exec("UPDATE board_settings SET notes = ? WHERE id = 1", [T(value)])]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

// "Black Friday / Cyber Monday" and "Prime Day" category names (Settings > Configure YNAB Matching)
async function setYnabCategories(env, bf, pd) {
  const value = JSON.stringify({ bf: String(bf == null ? "" : bf).trim().slice(0, 200), pd: String(pd == null ? "" : pd).trim().slice(0, 200) });
  try {
    await ensureSchema(env);
    await pipeline(env, [SEED, exec("UPDATE board_settings SET ynab_categories = ? WHERE id = 1", [T(value)])]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, ynabCategories: JSON.parse(value), updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  const action = body.action;
  if (action === "dismiss" || action === "undismiss") return mutateDismissed(env, action, String(body.key || "").trim());
  if (action === "notes-set") return setNotes(env, body.text);
  if (action === "ynab-categories-set") return setYnabCategories(env, body.bf, body.pd);
  if (action === "shorthand-set" || action === "shorthand-clear") return mutateShorthand(env, action, String(body.name || "").trim(), String(body.short || "").trim());
  const name = String(body.name || "").trim();
  if (action !== "pin" && action !== "unpin") return Response.json({ error: "action must be 'pin', 'unpin', 'dismiss', 'undismiss', 'shorthand-set' or 'shorthand-clear'" }, { status: 400 });
  if (!name) return Response.json({ error: "Missing name" }, { status: 400 });

  // Single UPDATE statement per action, computed entirely by SQLite's JSON1
  // functions against whatever the row's value is AT THE MOMENT THIS
  // STATEMENT RUNS -- there is no separate "read the list into JS, decide
  // the new value, write it back" step for this server to have a stale copy
  // of in the first place, so two of these landing back to back (from two
  // different devices) can't clobber each other the way a full-array
  // overwrite built from a stale client-side snapshot could.
  const mutate = action === "pin"
    ? exec(
        `UPDATE board_settings SET pinned_merchants = CASE
           WHEN EXISTS (SELECT 1 FROM json_each(pinned_merchants) WHERE lower(value) = lower(?))
           THEN pinned_merchants
           ELSE json_insert(pinned_merchants, '$[#]', ?)
         END WHERE id = 1`,
        [T(name), T(name)]
      )
    : exec(
        `UPDATE board_settings SET pinned_merchants = (
           SELECT COALESCE(json_group_array(value), '[]') FROM json_each(pinned_merchants) WHERE lower(value) != lower(?)
         ) WHERE id = 1`,
        [T(name)]
      );

  try {
    await ensureSchema(env);
    const results = await pipeline(env, [
      SEED,
      mutate,
      exec("SELECT pinned_merchants FROM board_settings WHERE id = 1"),
    ]);
    const cell = results[2].response.result.rows[0]?.[0];
    const raw = cell && cell.type !== "null" ? cell.value : "[]";
    let pinnedMerchants = [];
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) pinnedMerchants = v.filter((s) => typeof s === "string");
    } catch { /* shouldn't happen -- the column only ever holds what these statements wrote */ }
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, pinnedMerchants, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

// Same single-statement, JSON1-computed-at-execution-time shape as pin/unpin
// above (and for the same reason: no read-into-JS-then-write-back window for
// two devices to clobber each other in). COALESCE because the row is seeded
// with only pinned_merchants -- dismissed_warnings starts out NULL.
async function mutateDismissed(env, action, key) {
  if (!key) return Response.json({ error: "Missing key" }, { status: 400 });
  const mutate = action === "dismiss"
    ? exec(
        `UPDATE board_settings SET dismissed_warnings = CASE
           WHEN EXISTS (SELECT 1 FROM json_each(COALESCE(dismissed_warnings, '[]')) WHERE value = ?)
           THEN COALESCE(dismissed_warnings, '[]')
           ELSE json_insert(COALESCE(dismissed_warnings, '[]'), '$[#]', ?)
         END WHERE id = 1`,
        [T(key), T(key)]
      )
    : exec(
        `UPDATE board_settings SET dismissed_warnings = (
           SELECT COALESCE(json_group_array(value), '[]') FROM json_each(COALESCE(dismissed_warnings, '[]')) WHERE value != ?
         ) WHERE id = 1`,
        [T(key)]
      );
  try {
    await ensureSchema(env);
    const results = await pipeline(env, [SEED, mutate, exec("SELECT dismissed_warnings FROM board_settings WHERE id = 1")]);
    const dismissedWarnings = parseList(results[2].response.result.rows[0]?.[0]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, dismissedWarnings, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}

// Same single-statement, computed-at-execution-time shape as the others. The
// JSON path is bound as a parameter ('$."<key>"'), and the key is the
// URI-encoded lower-cased name, which can never contain a double quote.
async function mutateShorthand(env, action, name, short) {
  if (!name) return Response.json({ error: "Missing name" }, { status: 400 });
  if (action === "shorthand-set" && (!short || short.length > 24)) return Response.json({ error: "short must be 1-24 characters" }, { status: 400 });
  const path = '$."' + encodeURIComponent(name.toLowerCase()) + '"';
  const mutate = action === "shorthand-set"
    ? exec(
        "UPDATE board_settings SET merchant_shorthand = json_set(COALESCE(merchant_shorthand, '{}'), ?, json(?)) WHERE id = 1",
        [T(path), T(JSON.stringify({ name, short }))]
      )
    : exec(
        "UPDATE board_settings SET merchant_shorthand = json_remove(COALESCE(merchant_shorthand, '{}'), ?) WHERE id = 1",
        [T(path)]
      );
  try {
    await ensureSchema(env);
    const results = await pipeline(env, [SEED, mutate, exec("SELECT merchant_shorthand FROM board_settings WHERE id = 1")]);
    const merchantShorthand = parseShorthand(results[2].response.result.rows[0]?.[0]);
    const updated_at = await touchSyncMeta(env);
    return Response.json({ ok: true, merchantShorthand, updated_at });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 502 });
  }
}
