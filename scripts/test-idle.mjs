/* Smarter waits for the browser tests.

   The suites used to pause for a fixed time after an action ("wait 700 ms for the save to go out", "wait 1500 ms for the glide to
   finish"): over half of their run time was that sleeping. Here page.waitForTimeout(ms) means "up to ms": it returns as soon as the page
   has nothing left going on -- no timer pending that would fire within ms (debounced saves, hover delays, ...), no animation frame or idle
   callback queued, no request in flight, no CSS animation / transition running, and the DOM has been still for a moment. If the page never
   settles it simply takes the full ms, as before.

     import { smartWaits } from './test-idle.mjs';   // right after chromium.launch()
     smartWaits(browser);
   SLOW_WAITS=1 node scripts/verify-xxx.mjs  puts the fixed pauses back (to tell a timing flake from a real failure).
   A context made with { realClock: true } keeps the plain pauses too: a test of something that really waits for wall-clock time. */

const IDLE_SCRIPT = `(() => {
  if (window.__idleInstalled) return;
  window.__idleInstalled = true;
  const st = window.setTimeout.bind(window), ct = window.clearTimeout.bind(window);
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  const ric = window.requestIdleCallback ? window.requestIdleCallback.bind(window) : null, cic = window.cancelIdleCallback ? window.cancelIdleCallback.bind(window) : null;
  const timers = new Map(), rafs = new Set(), rics = new Set();
  let inflight = 0, lastMut = performance.now();
  window.setTimeout = function (fn, delay) {
    if (typeof fn !== 'function') return st.apply(window, arguments);
    const args = Array.prototype.slice.call(arguments, 2), d = Number(delay) || 0;
    const id = st(function () { timers.delete(id); return fn.apply(this, args); }, d);
    timers.set(id, d);
    return id;
  };
  window.clearTimeout = function (id) { timers.delete(id); return ct(id); };
  window.requestAnimationFrame = function (cb) { const id = raf(function (t) { rafs.delete(id); cb(t); }); rafs.add(id); return id; };
  window.cancelAnimationFrame = function (id) { rafs.delete(id); return caf(id); };
  if (ric) {
    window.requestIdleCallback = function (cb, o) { const id = ric(function (d) { rics.delete(id); cb(d); }, o); rics.add(id); return id; };
    window.cancelIdleCallback = function (id) { rics.delete(id); return cic(id); };
  }
  const f0 = window.fetch.bind(window);
  // (a request counts as going on a little after its response arrives: reading the body, and what the page does next, are separate steps)
  window.fetch = function () { inflight++; const done = () => { st(() => { inflight--; }, 100); }; const p = f0.apply(window, arguments); p.then(done, done); return p; };
  new MutationObserver(() => { lastMut = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  // (a browser smooth-scroll is neither a timer nor an animation: it shows up as scroll events, on window or any scroller)
  document.addEventListener('scroll', () => { lastMut = performance.now(); }, true);
  window.__idleWait = (max) => new Promise((resolve) => {
    const t0 = performance.now();
    // how long the DOM / scroll must have been still: longer for a long pause (those wait on a chain of requests and timers
    // that can have gaps between its links, especially when the machine is busy)
    const quiet = max >= 1000 ? 300 : max >= 500 ? 150 : 70;
    const busy = () => {
      for (const d of timers.values()) if (d <= max) return true;
      if (rafs.size || rics.size || inflight > 0) return true;
      if (document.getAnimations && document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity)) return true;
      return performance.now() - lastMut < quiet;
    };
    const tick = () => { if (performance.now() - t0 >= max || !busy()) resolve(performance.now() - t0); else st(tick, 15); };
    st(tick, 40);
  });
})();`;

export function smartWaits(browser) {
  const newContext = browser.newContext.bind(browser);
  const open = new Set();
  browser.newContext = async (opts) => {
    // A page that is still holding a debounced save (400 ms) must send it before another page starts: the shared mock would otherwise
    // change under the new page, which then shows its "data changed on another device" banner. (Plain pauses used to cover this by luck.)
    await Promise.all([...open].map((p) => p.evaluate(() => window.__idleWait && window.__idleWait(1500)).catch(() => {})));
    const ctx = await newContext(opts);
    if (process.env.SLOW_WAITS || (opts && opts.realClock)) return ctx;
    await ctx.addInitScript(IDLE_SCRIPT);
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...a) => {
      const page = await newPage(...a);
      open.add(page); page.on('close', () => open.delete(page));
      const real = page.waitForTimeout.bind(page);
      page.waitForTimeout = async (ms) => {
        const t0 = Date.now();
        try { await page.evaluate((m) => window.__idleWait && window.__idleWait(m), ms); }
        catch { await real(Math.max(0, Math.min(ms, 120) - (Date.now() - t0))); } // (the page navigated or closed under it)
      };
      return page;
    };
    return ctx;
  };
}
