/* December 2026 pacing maths (no DOM). Browser: window.DECEMBER_CORE; node: module.exports. Every function takes
   BFCM_CORE as its first argument (C) and reads the rows BFCM_CORE.parseDaily returns, so the two views can never read
   the daily sheet two ways. Rules: a figure that cannot be worked out is null, never 0. Only whole Toronto days are in
   the sheet. Google and Meta revenue are never added together (both count some of the same orders). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DECEMBER_CORE = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var START = '2026-12-01', END = '2026-12-31', DAYS = 31, KEY = 'budget 2026-12', MONTH = '2026-12';
  var PLAN = { total: 50000, pct: 65 };            // the December plan: 50K, 65% Google / 35% Meta. Used only while nothing is saved
  var STORE_GOAL = 10;                             // December goal for store sales / (Google + Meta spend)
  var MIN_PACE_DAYS = 3;                           // fewer full December days than this say nothing about where the month lands
  var SOURCES = ['google', 'meta'];

  function ok(v) { return typeof v === 'number' && isFinite(v); }
  function div(a, b) { return (ok(a) && ok(b) && b !== 0) ? a / b : null; }
  function minD(a, b) { return a < b ? a : b; }
  function byDate(rows) { var m = {}; rows.forEach(function (r) { m[r.date] = r; }); return m; }

  // the saved December budget, else the plan. A saved total without a share uses the plan's share.
  function budgetOf(cfg) {
    var b = cfg && !cfg.error && cfg.budgets ? cfg.budgets[MONTH] : null;
    if (!b || !ok(b.total)) return { total: PLAN.total, pct: PLAN.pct, saved: false };
    return { total: b.total, pct: ok(b.pct) ? b.pct : PLAN.pct, saved: true };
  }
  function shares(b) { var g = Math.round(b.total * b.pct / 100); return { google: g, meta: b.total - g }; }

  // sum of one field over whole days; null when any day or figure is missing
  function total(map, source, field, from, to) {
    if (!from || !to || to < from) return null;
    var s = 0;
    for (var t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 864e5) {
      var r = map[new Date(t).toISOString().slice(0, 10)], o = r && r[source];
      if (!o || !ok(o[field])) return null;
      s += o[field];
    }
    return s;
  }

  // one channel against its month budget. `through` = the last day with no gap before it.
  function channel(C, rows, source, budget, target, today) {
    var map = byDate(rows), ct = C.completeThrough(rows, source, START, END), th = ct.through;
    var o = { budget: budget, target: target, through: th, gaps: ct.gaps, days: 0, spent: null, revenue: null, purchases: null, roas: null,
      planToDate: null, ahead: null, pace: null, paceDays: 0, landsAt: null, landsPct: null, left: budget, daysLeft: DAYS, perDay: budget / DAYS,
      evenPerDay: budget / DAYS, filling: false };
    if (!th) return o;
    o.days = C.daysBetween(START, th) + 1;
    o.daysLeft = DAYS - o.days;
    o.spent = total(map, source, 'spend', START, th);
    o.revenue = total(map, source, 'revenue', START, th);
    o.purchases = total(map, source, 'purchases', START, th);
    o.roas = div(o.revenue, o.spent);
    o.planToDate = budget * o.days / DAYS;
    if (o.spent != null) {
      o.ahead = o.spent - o.planToDate;
      o.left = budget - o.spent;
      o.perDay = o.daysLeft ? Math.max(0, o.left) / o.daysLeft : null;
      o.paceDays = Math.min(7, o.days);
      if (o.days >= MIN_PACE_DAYS) {
        o.pace = total(map, source, 'spend', C.addDays(th, 1 - o.paceDays), th) / o.paceDays;
        o.landsAt = o.spent + o.pace * o.daysLeft;
        o.landsPct = budget > 0 ? o.landsAt / budget * 100 : null;
      }
    }
    o.filling = !!C.lagTag(source, th, today);
    return o;
  }

  // plain verdict on spend: within 5% of the even plan to date = on plan; past the whole budget = over, whatever the day
  function paceWord(c) {
    if (!ok(c.ahead)) return 'none';
    if (c.left < 0) return 'over';
    if (!c.planToDate) return 'nobudget';
    var p = c.ahead / c.planToDate;
    return p > 0.05 ? 'ahead' : p < -0.05 ? 'behind' : 'on';
  }

  // both channels together: spend against the whole budget, and store sales / ad spend up to the last day all three have
  function together(C, rows, b) {
    var map = byDate(rows), th = {};
    ['google', 'meta', 'store'].forEach(function (s) { th[s] = C.completeThrough(rows, s, START, END).through; });
    var ad = (th.google && th.meta) ? minD(th.google, th.meta) : null;
    var all = (ad && th.store) ? minD(ad, th.store) : null;
    var g = total(map, 'google', 'spend', START, ad), m = total(map, 'meta', 'spend', START, ad), days = ad ? C.daysBetween(START, ad) + 1 : 0;
    var spent = (g == null || m == null) ? null : g + m, plan = days ? b.total * days / DAYS : null, left = spent == null ? b.total : b.total - spent;
    var sg = total(map, 'google', 'spend', START, all), sm = total(map, 'meta', 'spend', START, all), st = total(map, 'store', 'revenueCad', START, all);
    var sp = (sg == null || sm == null) ? null : sg + sm;
    return { budget: b.total, through: ad, days: days, spent: spent, planToDate: plan, ahead: spent == null ? null : spent - plan,
      googleShare: spent ? g / spent * 100 : null, left: left, daysLeft: DAYS - days, perDay: DAYS - days ? Math.max(0, left) / (DAYS - days) : null,
      store: st, storeSpend: sp, storeThrough: all, storeReturn: div(st, sp), goal: STORE_GOAL };
  }

  // the return each platform has shown over its last 14 finished days (a day still filling in is left out)
  function usualReturn(C, rows, source, today) {
    var map = byDate(rows), newest = null;
    rows.forEach(function (r) { if (r[source] && r.date < today && !C.lagTag(source, r.date, today) && (!newest || r.date > newest)) newest = r.date; });
    if (!newest) return { roas: null, from: null, to: null };
    var from = C.addDays(newest, -13);
    return { roas: div(total(map, source, 'revenue', from, newest), total(map, source, 'spend', from, newest)), from: from, to: newest };
  }

  // per source: days missing inside the month (later days are there), and how many finished days the newest one is behind.
  // One day behind is normal (yesterday lands in the afternoon); two or more means something stopped.
  function late(C, rows, today) {
    var last = minD(C.addDays(today, -1), END), out = {};
    ['google', 'meta', 'store'].forEach(function (s) {
      var newest = null;
      rows.forEach(function (r) { if (r[s] && r.date <= END && (!newest || r.date > newest)) newest = r.date; });
      out[s] = { gaps: C.completeThrough(rows, s, START, END).gaps, newest: newest, behind: last < START ? 0 : newest ? Math.max(0, C.daysBetween(newest, last)) : DAYS };
    });
    return out;
  }

  // what one split means: for each channel the month budget, what is left, per day from here, and the platform's own
  // revenue if the given return holds on the money still to spend. Spent past the budget = nothing left; `over` = by how much.
  function allocate(view, b, returns) {
    var sh = shares(b), out = {};
    SOURCES.forEach(function (s) {
      var c = view[s], left = sh[s] - (c.spent || 0), use = Math.max(0, left), r = returns[s];
      out[s] = { budget: sh[s], spent: c.spent, left: use, over: left < 0 ? -left : 0, daysLeft: c.daysLeft, perDay: c.daysLeft ? use / c.daysLeft : null,
        revenue: ok(r) && (c.spent == null || ok(c.revenue)) ? (c.revenue || 0) + (c.daysLeft ? use * r : 0) : null };
    });
    return out;
  }

  function build(C, rows, cfg, today) {
    var b = budgetOf(cfg), sh = shares(b), t = (cfg && cfg.targets) || {};
    var v = { budget: b, google: channel(C, rows, 'google', sh.google, ok(t.google_roas) ? t.google_roas : 12, today),
      meta: channel(C, rows, 'meta', sh.meta, ok(t.meta_roas) ? t.meta_roas : 12, today), both: together(C, rows, b) };
    v.late = late(C, rows, today);
    v.usual = { google: usualReturn(C, rows, 'google', today), meta: usualReturn(C, rows, 'meta', today) };
    return v;
  }

  // date windows for the tiles; never past the newest day in the sheet, never past 31 December
  function range(C, name, rows) {
    var newest = null;
    rows.forEach(function (r) { if ((r.google || r.meta) && r.date <= END && (!newest || r.date > newest)) newest = r.date; });
    if (!newest) return null;
    if (name === 'yesterday') return { from: newest, to: newest };
    if (name === 'last7') return { from: C.addDays(newest, -6), to: newest };
    if (name === 'week') return { from: C.addDays(newest, -((new Date(newest + 'T00:00:00Z').getUTCDay() + 6) % 7)), to: newest };
    return newest < START ? null : { from: START, to: newest };
  }

  // Monday to Sunday weeks inside December (the first and last are part weeks), only those that have started
  function weeks(C, rows) {
    var out = [], from = START, r = range(C, 'month', rows);
    while (r && from <= r.to) {
      var end = minD(C.addDays(from, (7 - new Date(from + 'T00:00:00Z').getUTCDay()) % 7), END);
      out.push({ from: from, end: end, to: minD(end, r.to), part: r.to < end });
      from = C.addDays(end, 1);
    }
    return out;
  }

  return { START: START, END: END, DAYS: DAYS, KEY: KEY, MONTH: MONTH, PLAN: PLAN, STORE_GOAL: STORE_GOAL, MIN_PACE_DAYS: MIN_PACE_DAYS,
    budgetOf: budgetOf, shares: shares, channel: channel, paceWord: paceWord, late: late, together: together, usualReturn: usualReturn,
    allocate: allocate, build: build, range: range, weeks: weeks };
}));
