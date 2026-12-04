// "On Amazon but not on the board": plain script (no imports) so its text can be pasted into the Amazon page's console call AND loaded by
// the offline test. amazonExtras(tiles, board, today) -> array of report lines.
//   tiles: what the Subscribe & Save page shows: [{ asin, title, next: 'Dec 11', qty, every, unit: 'month'|'week' }]
//   board: the items of Staged orders named Amazon, grouped by month: [{ y: year, m: month 1-12, a: [ASINs of the linked items], n: [names of the items without a link] }]
//   today: 'YYYY-MM-DD' (the page gives no year: a delivery date already past means next year)
// A tile is "on the board" when an item with its ASIN sits in that delivery's month. Months where the board has no Amazon order at all are
// only counted. Unlinked board items of the same month that look like the product are offered as the likely match.
function amazonExtras(tiles, board, today) {
  var MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var NAME = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var t0 = new Date(today + 'T00:00:00');
  var norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var seen = {}, boardMonths = {}, unlinked = {};
  board.forEach(function (b) {
    var k = b.y + '-' + b.m;
    boardMonths[k] = true;
    (b.a || []).forEach(function (a) { seen[a + '|' + k] = true; });
    unlinked[k] = (unlinked[k] || []).concat(b.n || []);
  });
  var groups = {}, order = [];
  tiles.forEach(function (t) {
    var mm = /^([A-Za-z]{3})[a-z]* (\d+)/.exec(t.next || '');
    if (!mm) return;
    var mi = MON.indexOf(mm[1].toLowerCase());
    if (mi < 0) return;
    var y = t0.getFullYear();
    if (new Date(y, mi, +mm[2]) < t0) y++;
    var k = y + '-' + (mi + 1);
    if (t.asin && seen[t.asin + '|' + k]) return;
    if (!groups[k]) { groups[k] = []; order.push(k); }
    groups[k].push(t);
  });
  order.sort(function (a, b) { var p = a.split('-'), q = b.split('-'); return (p[0] * 12 + +p[1]) - (q[0] * 12 + +q[1]); });
  var lines = [], other = {}, otherN = 0;
  order.forEach(function (k) {
    var p = k.split('-'), label = NAME[p[1] - 1] + ' ' + p[0];
    if (!boardMonths[k]) { other[label] = groups[k].length; otherN += groups[k].length; return; }
    lines.push(label + ' delivery: ' + groups[k].length + ' on Amazon, not on the board' + ((unlinked[k] || []).length ? '  (board items there without an Autoship link: ' + unlinked[k].join(', ') + ')' : ''));
    groups[k].forEach(function (t) {
      var title = String(t.title || '').split(/ [|\u2013-] /)[0].slice(0, 60), nt = norm(t.title);
      var hint = (unlinked[k] || []).filter(function (n) { return norm(n) && nt.indexOf(norm(n)) >= 0; });
      lines.push('  - ' + title + '  (' + t.qty + ' every ' + t.every + ' ' + t.unit + (t.every > 1 ? 's' : '') + ')' + (hint.length ? '  <- looks like the board\'s "' + hint[0] + '", which has no link' : ''));
    });
  });
  if (otherN) lines.push('Also on Amazon in months with no Amazon order on the board: ' + otherN + ' items (' + Object.keys(other).map(function (l) { return l + ': ' + other[l]; }).join(', ') + ')');
  if (!lines.length) lines.push('Every item on Amazon for the board\'s Amazon months is on the board.');
  return lines;
}
