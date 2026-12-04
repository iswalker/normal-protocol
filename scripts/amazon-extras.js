// "On Amazon but not on the board": plain script (no imports) so its text can be pasted into the Amazon page's console call AND loaded by
// the offline test. amazonExtras(tiles, board, today) -> array of report lines.
//   tiles: what the Subscribe & Save page shows: [{ asin, title, next: 'Dec 11', qty, every, unit: 'month'|'week' }]
//   board: the items of Staged orders named Amazon, grouped by month: [{ y: year, m: month 1-12, a: [ASINs of the linked items], n: [names of the items without a link] }]
//   today: 'YYYY-MM-DD' (the page gives no year: a delivery date already past means next year)
// Only the SOONEST delivery month on Amazon is reported (the one about to go out; later months are not). A tile is "on the board" when an
// item with its ASIN sits in that delivery's month; unlinked board items of the same month that look like the product are offered as the
// likely match.
function amazonExtras(tiles, board, today) {
  var MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var NAME = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var t0 = new Date(today + 'T00:00:00');
  var norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var seen = {}, unlinked = {};
  board.forEach(function (b) {
    var k = b.y + '-' + b.m;
    (b.a || []).forEach(function (a) { seen[a + '|' + k] = true; });
    unlinked[k] = (unlinked[k] || []).concat(b.n || []);
  });
  var soonest = null, extras = [];
  tiles.forEach(function (t) {
    var mm = /^([A-Za-z]{3})[a-z]* (\d+)/.exec(t.next || '');
    if (!mm) return;
    var mi = MON.indexOf(mm[1].toLowerCase());
    if (mi < 0) return;
    var y = t0.getFullYear();
    if (new Date(y, mi, +mm[2]) < t0) y++;
    var o = y * 12 + mi, k = y + '-' + (mi + 1);
    if (soonest === null || o < soonest.o) soonest = { o: o, k: k, label: NAME[mi] + ' ' + y };
    extras.push({ t: t, o: o, k: k, on: !!(t.asin && seen[t.asin + '|' + k]) });
  });
  if (!soonest) return ['No subscriptions found on the page.'];
  var missing = extras.filter(function (e) { return e.o === soonest.o && !e.on; });
  if (!missing.length) return ['Every item on Amazon for the ' + soonest.label + ' delivery is on the board.'];
  var un = unlinked[soonest.k] || [];
  var lines = [soonest.label + ' delivery: ' + missing.length + ' on Amazon, not on the board' + (un.length ? '  (board items there without an Autoship link: ' + un.join(', ') + ')' : '  (the board has no Amazon order that month)')];
  missing.forEach(function (e) {
    var t = e.t, title = String(t.title || '').split(/ [|–-] /)[0].slice(0, 60), nt = norm(t.title);
    var hint = un.filter(function (n) { return norm(n) && nt.indexOf(norm(n)) >= 0; });
    lines.push('  - ' + title + '  (' + t.qty + ' every ' + t.every + ' ' + t.unit + (t.every > 1 ? 's' : '') + ')' + (hint.length ? '  <- looks like the board\'s "' + hint[0] + '", which has no link' : ''));
  });
  return lines;
}
