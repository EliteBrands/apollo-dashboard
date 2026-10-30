/* BFCM 2026 page maths: pure, no DOM, no fetch. UMD: module.exports under node, window.BFCM_CORE in the browser.
   parseCSV is injected (the page's own quote-aware parser) so tests and the page share one behaviour.
   Rule everywhere: a blank / uncomputable figure is null, never 0, NaN or Infinity. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BFCM_CORE = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAILY_HEADERS = ['Date', 'Google Spend', 'Google Revenue', 'Google Purchases', 'Meta Spend', 'Meta Revenue', 'Meta Purchases',
    'USA Revenue USD', 'CAN Revenue CAD', 'AUS Revenue AUD', 'FX USDCAD', 'FX AUDCAD', 'FX Provisional',
    'Store Revenue CAD', 'Store Orders', 'Google Pulled At', 'Meta Pulled At', 'Store Pulled At'];
  var CONFIG_HEADERS = ['Key', 'Value', 'Value 2'];
  var LOG_HEADERS = ['Seq', 'At', 'Who', 'Key', 'Value', 'Value 2', 'Request ID'];

  // the blank-target default 12 MUST equal TARGET_DEFAULT in clients/apollo-scooters/apps-script/bfcm-config.gs (the
  // endpoint compares a save's expect against it; a mismatch makes every first save of a blank target read "changed")
  var DEFAULTS = { saleStart: '2026-10-13', saleEnd: '2026-12-06', google_roas: 12, meta_roas: 12, mer: 12 };
  var SALE_END_MAX = '2027-01-31';   // the page and the daily task both stop by then
  var SALE_DATES_ERROR = 'Sale dates in the settings are not valid';
  var ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
  var MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAY_MS = 86400000;

  // ---- small helpers
  function num(s) {   // nullable number: blank / junk -> null (the page's nullableNum)
    if (s == null || s === '') return null;
    var v = parseFloat(String(s).replace(/[,$%\s]/g, ''));
    return isFinite(v) ? v : null;
  }
  function utc(iso) { return Date.parse(iso + 'T00:00:00Z'); }
  function addDays(iso, n) { return new Date(utc(iso) + n * DAY_MS).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / DAY_MS); }
  function eachDay(from, to) {
    var out = [];
    if (!from || !to || from > to) return out;
    for (var d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }
  function minDate(a, b) { return a < b ? a : b; }
  function maxDate(a, b) { return a > b ? a : b; }
  function monthEnd(month) {   // 'YYYY-MM' -> last calendar day
    var y = +month.slice(0, 4), m = +month.slice(5, 7);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  function weekStart(iso) { var dow = new Date(utc(iso)).getUTCDay(); return addDays(iso, -((dow + 6) % 7)); }   // Monday
  function shortDate(iso) { return +iso.slice(8, 10) + ' ' + MONTH_NAMES[+iso.slice(5, 7) - 1].slice(0, 3); }
  function div(a, b) { return (a == null || b == null || b === 0) ? null : a / b; }
  function checkHeader(head, expected, exact) {
    if (!head || head.length < expected.length) return false;
    if (exact && head.length !== expected.length) return false;
    for (var i = 0; i < expected.length; i++) if (head[i] !== expected[i]) return false;
    return true;
  }

  // built from formatToParts, never from format(): the shape of a formatted date string differs between ICU builds
  function torontoDate(instant) {
    var p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(instant).forEach(function (o) { p[o.type] = o.value; });
    return p.year + '-' + p.month + '-' + p.day;
  }
  // a real calendar day written YYYY-MM-DD (so 2026-02-30 and 2026-12-6 are not)
  function realDate(s) {
    if (!ISO_RE.test(s)) return false;
    var t = utc(s);
    return isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
  }

  // ---- phases / months
  // each phase clamped to the sale window; a phase the window does not reach is left out (never an inverted range)
  function phases(saleStart, saleEnd) {
    return [
      { key: 'early', label: 'Early Access', from: saleStart, to: '2026-11-25' },
      { key: 'bfcm', label: 'Black Friday + Cyber Monday', from: '2026-11-26', to: '2026-11-30' },
      { key: 'ext', label: 'Extension', from: '2026-12-01', to: saleEnd }
    ].map(function (p) { return { key: p.key, label: p.label, from: maxDate(p.from, saleStart), to: minDate(p.to, saleEnd) }; })
      .filter(function (p) { return p.from <= p.to; });
  }
  function saleMonths(saleStart, saleEnd) {
    var out = [], y = +saleStart.slice(0, 4), m = +saleStart.slice(5, 7);
    var last = saleEnd.slice(0, 7);
    for (var guard = 0; guard < 60; guard++) {
      var key = y + '-' + (m < 10 ? '0' : '') + m;
      if (key > last) break;
      out.push(key);
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }

  // ---- parse the daily sheet
  function parseDaily(csvText, parseCSV) {
    var recs;
    try { recs = parseCSV(csvText); } catch (e) { return { rows: [], error: 'BFCM Daily could not be parsed' }; }
    if (!recs || !recs.length || !checkHeader(recs[0], DAILY_HEADERS, false)) return { rows: [], error: 'BFCM Daily header does not match' };
    var byDate = {};
    for (var i = 1; i < recs.length; i++) {
      var r = recs[i], date = r[0];
      // gviz writes every column of every row, so a record with fewer cells than the header is an answer that was cut
      // short (check-deep pass 2 P9): an error, never partial rows (the view then keeps its last good rows)
      if (r.length < DAILY_HEADERS.length) return { rows: [], error: 'BFCM Daily answer was cut short' };
      if (!ISO_RE.test(date)) continue;
      var gs = num(r[1]), ms = num(r[4]), sr = num(r[13]);
      byDate[date] = {
        date: date,
        google: gs == null ? null : { spend: gs, revenue: num(r[2]), purchases: num(r[3]), pulledAt: r[15] || null },
        meta: ms == null ? null : { spend: ms, revenue: num(r[5]), purchases: num(r[6]), pulledAt: r[16] || null },
        store: sr == null ? null : { revenueCad: sr, orders: num(r[14]), fxProvisional: /^true$/i.test(r[12] || ''), pulledAt: r[17] || null },
        pulled: { google: r[15] || null, meta: r[16] || null, store: r[17] || null }   // kept even when the source cell is blank, for staleness
      };
    }
    var rows = Object.keys(byDate).sort().map(function (d) { return byDate[d]; });
    return { rows: rows, error: null };
  }

  // ---- parse the per-store tab (v4.1, Maria 30 Oct: daily pacing per store, hold scaling after 3 days under target)
  // Read BY HEADER NAME, never by position, so the writer can reorder or add columns. Anything wrong (no tab, an empty
  // tab, a header that does not match, an answer cut short, input that is not text) is an error and never a throw: the
  // card then says "no data yet" and the rest of the BFCM page does not depend on this tab at all. Careful: gviz answers
  // a tab that does not exist with the FIRST sheet (Sheet1), so a missing tab shows up here as a header that does not match.
  var STORE_HEADERS = ['Date', 'Store', 'Google Spend', 'Google Value', 'Google Purchases', 'Meta Spend', 'Meta Value', 'Meta Purchases',
    'Total Spend', 'Total Value', 'ROAS', 'Target ROAS', 'Under Target', 'Days Under In A Row', 'Flag', 'Pulled At'];
  var STORES = ['USA', 'CAN', 'AUS', 'Mixed'];   // the card's row order; Mixed = spend that serves more than one store (no target)
  var HOLD_FLAG = 'HOLD SCALING';
  var STORE_TAB = 'BFCM Store Daily';
  function headKey(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); }
  function storeOf(s) { var k = headKey(s); for (var i = 0; i < STORES.length; i++) if (STORES[i].toLowerCase() === k) return STORES[i]; return null; }
  function boolOf(s) { var k = headKey(s); return k === 'true' ? true : k === 'false' ? false : null; }
  function addN(a, b) { return (a == null || b == null) ? null : a + b; }
  function parseStoreDaily(csvText, parseCSV) {
    if (typeof csvText !== 'string' || !csvText.trim()) return { rows: [], error: STORE_TAB + ' is empty' };
    var recs;
    try { recs = parseCSV(csvText); } catch (e) { return { rows: [], error: STORE_TAB + ' could not be parsed' }; }
    if (!recs || !recs.length) return { rows: [], error: STORE_TAB + ' is empty' };
    var head = recs[0], col = Object.create(null), dup = Object.create(null), i;
    for (i = 0; i < head.length; i++) { var hk = headKey(head[i]); if (!hk) continue; if (hk in col) dup[hk] = true; else col[hk] = i; }
    var at = {};
    for (i = 0; i < STORE_HEADERS.length; i++) {
      var k = headKey(STORE_HEADERS[i]);
      if (!(k in col) || dup[k]) return { rows: [], error: STORE_TAB + ' header does not match' };
      at[STORE_HEADERS[i]] = col[k];
    }
    var byKey = Object.create(null);
    for (var j = 1; j < recs.length; j++) {
      var r = recs[j];
      // gviz writes every column of every row: a shorter record is an answer that was cut short, never partial rows
      if (r.length < head.length) return { rows: [], error: STORE_TAB + ' answer was cut short' };
      var date = String(r[at.Date] || '').trim(), store = storeOf(r[at.Store]);
      if (!realDate(date) || !store) continue;   // a note row, a blank row or a store the card does not know
      var mixed = store === 'Mixed', spend = num(r[at['Total Spend']]), value = num(r[at['Total Value']]);
      // the newest 2 complete days are PROVISIONAL (Google keeps adding sales for ~2 days): Under Target says so, and the
      // streak + flag on those rows are carried from the last settled day. Mixed rows are not marked.
      var provisional = !mixed && headKey(r[at['Under Target']]) === 'provisional';
      // ROAS is blank when the day had no spend; a blank cell on a day with spend is worked out from value / spend
      var roas = (spend == null || spend === 0) ? null : num(r[at.ROAS]);
      if (roas == null && spend) roas = div(value, spend);
      byKey[date + '|' + store] = {
        date: date, store: store, mixed: mixed,
        google: { spend: num(r[at['Google Spend']]), value: num(r[at['Google Value']]), purchases: num(r[at['Google Purchases']]) },
        meta: { spend: num(r[at['Meta Spend']]), value: num(r[at['Meta Value']]), purchases: num(r[at['Meta Purchases']]) },
        spend: spend, value: value, roas: roas, provisional: provisional,
        // Mixed has no target, so nothing about a target is read for it (whatever the cells say)
        target: mixed ? null : num(r[at['Target ROAS']]),
        under: mixed ? null : boolOf(r[at['Under Target']]),
        streak: mixed ? null : num(r[at['Days Under In A Row']]),
        flag: !mixed && headKey(r[at.Flag]) === HOLD_FLAG.toLowerCase(),
        pulledAt: String(r[at['Pulled At']] || '').trim() || null
      };
    }
    var rows = Object.keys(byKey).map(function (key) { return byKey[key]; }).sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : STORES.indexOf(a.store) - STORES.indexOf(b.store);
    });
    return { rows: rows, error: null };
  }
  // under target on that day: the sheet's Under Target cell, else ROAS below target when both are known, else unknown.
  // A provisional day is never under or over: it never counts toward the hold rule
  function underOf(r) {
    if (!r || r.mixed || r.provisional) return null;
    if (r.under === true || r.under === false) return r.under;
    return (r.roas == null || r.target == null) ? null : r.roas < r.target;
  }
  // per store, the last nDays days of the tab (ending on its newest day, the last complete Toronto day): totals,
  // ROAS vs the newest target, a state per day, days under, the current streak and the flag of the store's newest day.
  // Totals follow the page rule: a day missing in the window makes them null, never a partial sum. null when no rows.
  // A day is provisional when any store's row that day says so (Mixed rows are not marked, so they follow the date);
  // provisional days count in the totals but are never judged. todayISO (Toronto): rows dated on or after it are ignored,
  // so a hand-typed future row cannot move the window and blank the totals.
  function storeSummary(rows, nDays, todayISO) {
    var n = (typeof nDays === 'number' && isFinite(nDays) && nDays >= 1) ? Math.floor(nDays) : 7;
    if (rows && todayISO && realDate(todayISO)) rows = rows.filter(function (r) { return r.date < todayISO; });
    if (!rows || !rows.length) return null;
    var by = Object.create(null), provDate = Object.create(null), first = null, last = null, pulled = null, pulledMs = -Infinity, pulls = [];
    rows.forEach(function (r) {
      by[r.store + '|' + r.date] = r;
      if (r.provisional) provDate[r.date] = true;
      if (first == null || r.date < first) first = r.date;
      if (last == null || r.date > last) last = r.date;
      var t = r.pulledAt ? Date.parse(r.pulledAt) : NaN;
      if (isFinite(t) && pulls.indexOf(r.pulledAt) < 0) pulls.push(r.pulledAt);
      if (isFinite(t) && t > pulledMs) { pulledMs = t; pulled = r.pulledAt; }
    });
    var from = maxDate(first, addDays(last, -(n - 1))), days = eachDay(from, last);
    var stores = STORES.map(function (s) {
      var mixed = s === 'Mixed', spend = 0, value = 0, sSpend = 0, sValue = 0, settled = 0, under = 0, judged = 0, latest = null, lastSettled = null, gaps = [];
      var cells = days.map(function (d) {
        var r = by[s + '|' + d];
        if (!r) { gaps.push(d); if (!provDate[d]) { sSpend = null; sValue = null; } return { date: d, state: 'gap', spend: null, value: null, roas: null, target: null }; }
        latest = r;
        spend = addN(spend, r.spend); value = addN(value, r.value);
        if (!provDate[d]) { settled++; lastSettled = r; sSpend = addN(sSpend, r.spend); sValue = addN(sValue, r.value); }
        var u = provDate[d] ? null : underOf(r), state = provDate[d] ? 'provisional' : u === true ? 'under' : u === false ? 'over' : 'none';
        if (state === 'under') under++;
        if (state === 'under' || state === 'over') judged++;
        return { date: d, state: state, spend: r.spend, value: r.value, roas: r.roas, target: r.target };
      });
      if (gaps.length) { spend = null; value = null; }
      if (!settled) { sSpend = null; sValue = null; }
      var streak = null;
      if (!mixed && latest) {
        if (latest.streak != null) streak = latest.streak;
        else {   // the column is blank: count the days under in a row back from the newest SETTLED day (any span of the tab)
          streak = 0;
          var d = latest.date;
          while (by[s + '|' + d] && (by[s + '|' + d].provisional || provDate[d])) d = addDays(d, -1);
          for (; by[s + '|' + d] && underOf(by[s + '|' + d]) === true; d = addDays(d, -1)) streak++;
        }
      }
      var flag = !!(latest && latest.flag && !mixed);
      var target = mixed || !latest ? null : (latest.target != null ? latest.target : lastSettled ? lastSettled.target : null);
      // WATCH (early signal): no flag yet, but counting the days still coming in (ROAS and target are written on those
      // rows) the store is under target 3 or more days in a row up to its newest day. The run is read back from the
      // newest day: provisional days under target, plus the settled streak only when every provisional day is under.
      var watch = null;
      if (!mixed && latest && !flag) {
        var k = 0, all = true;
        for (var w = last; provDate[w]; w = addDays(w, -1)) {
          var pr = by[s + '|' + w], tg = pr && pr.target != null ? pr.target : target;
          if (pr && pr.roas != null && tg != null && pr.roas < tg) k++; else { all = false; break; }
        }
        var run = all && k ? k + (streak || 0) : k;
        if (k && run >= 3) watch = { n: run, prov: k };
      }
      return { store: s, mixed: mixed, days: cells, spend: spend, value: value, roas: div(value, spend),
        // the verdict (colour, at or over / below) is read from the settled days only: the newest days read low while filling
        settledDays: settled, settledSpend: sSpend, settledValue: sValue, settledRoas: div(sValue, sSpend),
        target: target, underDays: mixed ? null : under, judgedDays: mixed ? null : judged,
        streak: streak, flag: flag, watch: watch, latest: latest ? latest.date : null, gaps: gaps };
    });
    var tSpend = 0, tValue = 0, tGaps = [];
    stores.forEach(function (st) {
      tSpend = addN(tSpend, st.spend); tValue = addN(tValue, st.value);
      st.gaps.forEach(function (g) { if (tGaps.indexOf(g) < 0) tGaps.push(g); });
    });
    return { from: from, to: last, n: days.length, days: days, stores: stores,
      total: { spend: tSpend, value: tValue, roas: div(tValue, tSpend), gaps: tGaps.sort() },
      provisional: days.filter(function (d) { return !!provDate[d]; }),
      holds: stores.filter(function (st) { return st.flag; }).map(function (st) { return st.store; }),
      watches: stores.filter(function (st) { return st.watch; }).map(function (st) { return st.store; }),
      pulledAt: pulled, pulls: pulls };
  }
  // is the store tab still being written? stale when its newest day is older than the earlier of (Toronto today minus 2
  // days) and the sale end (the writer normally has yesterday, or the day before until its afternoon run, and stops at the
  // sale end), or its newest pull is over `hours` (30) old. A Pulled At later than now is ignored; no usable Pulled At is
  // an unknown age, so stale. pulledAt = the newest usable pull. null when there is no summary.
  function storeStaleness(sum, todayISO, now, hours, saleEnd) {
    if (!sum) return null;
    var limit = (hours == null ? 30 : hours) * 3600000, nowMs = now.getTime(), best = null, bestMs = -Infinity;
    (sum.pulls || (sum.pulledAt ? [sum.pulledAt] : [])).forEach(function (p) {
      var t = Date.parse(p);
      if (isFinite(t) && t <= nowMs && t > bestMs) { bestMs = t; best = p; }
    });
    var dayLimit = (todayISO && realDate(todayISO)) ? addDays(todayISO, -2) : null;
    if (dayLimit && saleEnd && realDate(saleEnd) && saleEnd < dayLimit) dayLimit = saleEnd;
    var oldDay = !!(dayLimit && sum.to < dayLimit);
    var oldPull = best == null || (nowMs - bestMs) > limit;
    return { stale: oldDay || oldPull, oldDay: oldDay, oldPull: oldPull, newest: sum.to, pulledAt: best };
  }

  // ---- resolve config + log
  function resolveConfig(configCsv, logCsv, parseCSV) {
    function failed(msg, saleStart, saleEnd) {
      var b = {};
      saleMonths(saleStart || DEFAULTS.saleStart, saleEnd || DEFAULTS.saleEnd).forEach(function (m) { b[m] = null; });
      return { saleStart: saleStart || DEFAULTS.saleStart, saleEnd: saleEnd || DEFAULTS.saleEnd, budgets: b,
        targets: { google_roas: DEFAULTS.google_roas, meta_roas: DEFAULTS.meta_roas, mer: DEFAULTS.mer }, last: {}, error: msg };
    }
    var cfgRecs, logRecs;
    try { cfgRecs = parseCSV(configCsv); } catch (e) { return failed('BFCM Config could not be parsed'); }
    try { logRecs = parseCSV(logCsv); } catch (e2) { return failed('BFCM Config Log could not be parsed'); }
    if (!cfgRecs || !cfgRecs.length || !checkHeader(cfgRecs[0], CONFIG_HEADERS, false)) return failed('BFCM Config header does not match');
    if (!logRecs || !logRecs.length || !checkHeader(logRecs[0], LOG_HEADERS, false)) return failed('BFCM Config Log header does not match');

    // keys come from the sheet, so these maps have no prototype: a '__proto__' or 'toString' row is plain data
    var vals = Object.create(null);   // key -> {v, v2}
    var last = Object.create(null);
    cfgRecs.slice(1).forEach(function (r) { if (r[0]) vals[r[0]] = { v: r[1] || '', v2: r[2] || '' }; });
    var logRows = logRecs.slice(1).filter(function (r) { return r[3]; });
    var seqOk = logRows.every(function (r) { return num(r[0]) != null; });
    if (seqOk) logRows = logRows.map(function (r, i) { return { r: r, i: i }; })
      .sort(function (a, b) { return (num(a.r[0]) - num(b.r[0])) || (a.i - b.i); }).map(function (x) { return x.r; });
    logRows.forEach(function (r) {
      vals[r[3]] = { v: r[4] || '', v2: r[5] || '' };
      last[r[3]] = { who: r[2] || '', at: r[1] || '' };
    });

    // a blank cell means not set (the default); a typed date must be a real day, end on or after the start, by 31 Jan 2027.
    // Anything else is one owner typo away from an empty month list, so it is an error and the defaults are used.
    var saleStart = vals.sale_start && vals.sale_start.v !== '' ? vals.sale_start.v : DEFAULTS.saleStart;
    var saleEnd = vals.sale_end && vals.sale_end.v !== '' ? vals.sale_end.v : DEFAULTS.saleEnd;
    if (!realDate(saleStart) || !realDate(saleEnd) || saleEnd < saleStart || saleEnd > SALE_END_MAX) return failed(SALE_DATES_ERROR);
    function target(k) { var t = vals['target ' + k] ? num(vals['target ' + k].v) : null; return t == null ? DEFAULTS[k] : t; }
    var budgets = {};
    saleMonths(saleStart, saleEnd).forEach(function (m) { budgets[m] = null; });
    Object.keys(vals).forEach(function (k) {
      var mm = /^budget (\d{4}-\d{2})$/.exec(k);
      if (!mm) return;
      var total = num(vals[k].v), pct = num(vals[k].v2);
      budgets[mm[1]] = total == null ? null : { total: total, pct: pct };
    });
    return { saleStart: saleStart, saleEnd: saleEnd, budgets: budgets,
      targets: { google_roas: target('google_roas'), meta_roas: target('meta_roas'), mer: target('mer') }, last: last, error: null };
  }

  // ---- row lookups
  function indexRows(rows) { var m = {}; rows.forEach(function (r) { m[r.date] = r; }); return m; }
  function has(map, d, source) { return !!(map[d] && map[d][source]); }

  // ---- complete-through (spec 13)
  function completeThroughMap(map, source, from, to) {
    var days = eachDay(from, to), through = null, broken = false, lastPresent = -1, i;
    for (i = 0; i < days.length; i++) {
      if (has(map, days[i], source)) { lastPresent = i; if (!broken) through = days[i]; } else broken = true;
    }
    var gaps = [];
    for (i = 0; i < lastPresent; i++) if (!has(map, days[i], source)) gaps.push(days[i]);
    return { through: through, gaps: gaps };
  }
  function completeThrough(rows, source, from, to) { return completeThroughMap(indexRows(rows), source, from, to); }

  // sum a field over from..to; null if any day is absent or the field blank
  function sumField(map, source, field, from, to) {
    var total = 0, days = eachDay(from, to);
    if (!days.length) return null;
    for (var i = 0; i < days.length; i++) {
      var o = map[days[i]] && map[days[i]][source];
      if (!o || o[field] == null) return null;
      total += o[field];
    }
    return total;
  }

  function windowTotals(rows, from, to) {
    var map = indexRows(rows);
    function spendSource(source) {
      var ct = completeThroughMap(map, source, from, to), out = { spend: null, revenue: null, purchases: null, roas: null, through: ct.through, gaps: ct.gaps };
      if (ct.through && !ct.gaps.length) {
        out.spend = sumField(map, source, 'spend', from, ct.through);
        out.revenue = sumField(map, source, 'revenue', from, ct.through);
        out.purchases = sumField(map, source, 'purchases', from, ct.through);
        out.roas = div(out.revenue, out.spend);
      }
      return out;
    }
    var g = spendSource('google'), m = spendSource('meta');
    var sct = completeThroughMap(map, 'store', from, to);
    var store = { revenue: null, through: sct.through, gaps: sct.gaps };
    if (sct.through && !sct.gaps.length) store.revenue = sumField(map, 'store', 'revenueCad', from, sct.through);
    var mer = { value: null, through: null };
    if (g.through && m.through && store.through) {
      mer.through = minDate(minDate(g.through, m.through), store.through);
      if (!g.gaps.length && !m.gaps.length && !store.gaps.length) {
        var gs = sumField(map, 'google', 'spend', from, mer.through), ms = sumField(map, 'meta', 'spend', from, mer.through);
        var sr = sumField(map, 'store', 'revenueCad', from, mer.through);
        mer.value = (gs == null || ms == null) ? null : div(sr, gs + ms);
      }
    }
    return { google: g, meta: m, store: store, mer: mer };
  }

  // ---- pacing
  function emptyBar() { return { spent: null, avgMtd: null, avg7: null, landsAt: null, through: null }; }
  // spendOf(date) -> number or null (missing). Bar runs start..through, projects to end.
  function bar(spendOf, through, start, end) {
    var b = emptyBar();
    if (!through || through < start) return b;
    var spent = 0, days = eachDay(start, through), i;
    for (i = 0; i < days.length; i++) { var v = spendOf(days[i]); if (v == null) return b; spent += v; }
    b.through = through;
    b.spent = spent;
    b.avgMtd = spent / days.length;
    var sum7 = 0, n7 = 0, w = eachDay(addDays(through, -6), through);
    for (i = 0; i < w.length; i++) { var x = spendOf(w[i]); if (x != null) { sum7 += x; n7++; } }
    b.avg7 = n7 ? sum7 / n7 : null;   // mean over the days of the last 7 that have a value
    var remaining = Math.max(0, daysBetween(through, end));
    b.landsAt = b.avg7 == null ? null : spent + b.avg7 * remaining;
    return b;
  }
  function bars(map, start, end) {
    var gct = completeThroughMap(map, 'google', start, end), mct = completeThroughMap(map, 'meta', start, end);
    var tthrough = (gct.through && mct.through) ? minDate(gct.through, mct.through) : null;
    var gs = function (d) { return has(map, d, 'google') ? map[d].google.spend : null; };
    var ms = function (d) { return has(map, d, 'meta') ? map[d].meta.spend : null; };
    var ts = function (d) { var a = gs(d), b = ms(d); return (a == null || b == null) ? null : a + b; };
    return { google: bar(gs, gct.through, start, end), meta: bar(ms, mct.through, start, end), total: bar(ts, tthrough, start, end), totalThrough: tthrough };
  }
  function bandOf(pct) {
    if (pct == null) return 'none';
    if (pct < 90) return 'under';
    if (pct <= 100) return 'ok';
    if (pct <= 105) return 'amber';
    return 'red';
  }
  function withBudget(b, budget) {
    var out = {};
    Object.keys(b).forEach(function (k) { out[k] = b[k]; });
    out.budget = budget;
    out.pct = (budget == null || budget === 0 || b.landsAt == null) ? null : b.landsAt / budget * 100;
    out.band = bandOf(out.pct);
    return out;
  }
  function pacing(rows, month, budget, saleEnd, todayISO) {
    var map = indexRows(rows), start = month + '-01', end = monthEnd(month);
    if (saleEnd && saleEnd.slice(0, 7) === month) end = saleEnd;
    var gB = null, mB = null, tB = null;
    if (budget && budget.total != null) {
      tB = budget.total;
      if (budget.pct != null) { gB = budget.total * budget.pct / 100; mB = budget.total * (100 - budget.pct) / 100; }
    }
    var status;
    var b = todayISO < start ? { google: emptyBar(), meta: emptyBar(), total: emptyBar(), totalThrough: null } : bars(map, start, end);
    if (todayISO < start) status = 'not-started';
    else if (b.totalThrough && b.totalThrough >= end) status = 'ended';
    else status = 'running';
    return { status: status, google: withBudget(b.google, gB), meta: withBudget(b.meta, mB), total: withBudget(b.total, tB) };
  }

  function weekProjection(rows, todayISO) {
    var from = weekStart(todayISO), to = addDays(from, 6), b = bars(indexRows(rows), from, to);
    return { from: from, to: to, google: b.google, meta: b.meta, total: b.total };
  }

  // ---- date presets
  function presetRange(name, todayISO, cfg, rows, custom) {
    var dates = rows.map(function (r) { return r.date; }).sort();
    var oldest = dates.length ? dates[0] : null, newest = dates.length ? dates[dates.length - 1] : null;
    var year = cfg.saleStart.slice(0, 4), from, to, label;
    switch (name) {
      case 'sale': from = cfg.saleStart; to = newest ? minDate(newest, cfg.saleEnd) : cfg.saleEnd; label = 'Sale to date'; break;
      case 'last7': to = newest || todayISO; from = addDays(to, -6); label = 'Last 7 days'; break;
      case 'week': from = weekStart(todayISO); to = addDays(from, 6); label = 'This week'; break;
      case 'oct': from = year + '-10-01'; to = year + '-10-31'; label = 'October'; break;
      case 'nov': from = year + '-11-01'; to = year + '-11-30'; label = 'November'; break;
      case 'dec': from = year + '-12-01'; to = minDate(year + '-12-31', cfg.saleEnd); label = 'December'; break;
      default:
        // a custom window needs two real days; anything else (none given, an impossible date) is Sale to date (pass 2 L13)
        if (!custom || !realDate(custom.from) || !realDate(custom.to)) return presetRange('sale', todayISO, cfg, rows, null);
        from = custom.from; to = custom.to; label = null;
    }
    if (oldest) from = maxDate(from, oldest);
    if (newest) to = minDate(to, newest);
    if (to < from) to = from;
    if (label == null) label = shortDate(from) + ' to ' + shortDate(to);
    return { from: from, to: to, label: label };
  }

  // ---- staleness (spec 33), each source on its own
  function staleness(rows, now, hours) {
    var limit = (hours == null ? 30 : hours) * 3600000, out = {};
    ['google', 'meta', 'store'].forEach(function (s) {
      var best = null, bestMs = -Infinity;
      rows.forEach(function (r) {
        var p = (r.pulled && r.pulled[s]) || (r[s] && r[s].pulledAt) || null, t = p ? Date.parse(p) : NaN;
        if (isFinite(t) && t > bestMs) { bestMs = t; best = p; }
      });
      out[s] = { stale: best == null || (now.getTime() - bestMs) > limit, newest: best };
    });
    return out;
  }

  // ---- recent-day tags (spec 17)
  function lagTag(source, dateISO, todayISO) {
    var age = daysBetween(dateISO, todayISO);
    if (age < 0) return null;
    if (source === 'google' && age <= 2) return 'may still rise';
    if (source === 'meta' && age <= 7) return 'filling in';
    return null;
  }

  // ---- forecast (spec 19, 20)
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function clamp(v, lo, hi, neutral) { v = (typeof v === 'number' && isFinite(v)) ? v : neutral; return Math.min(hi, Math.max(lo, v)); }
  function fin(v) { return (typeof v === 'number' && isFinite(v)) ? v : null; }

  function forecast(rows, cfg, sliders, seed) {
    sliders = sliders || {};
    if (seed == null) seed = 1;
    var sp = sliders.spend || {}, ro = sliders.roas || {};
    var spendAdj = { google: clamp(sp.google, -0.5, 1.0, 0), meta: clamp(sp.meta, -0.5, 1.0, 0) };
    var roasAdj = { google: clamp(ro.google, 0.5, 1.5, 1), meta: clamp(ro.meta, 0.5, 1.5, 1) };
    var basisKey = (sliders.basis === 'last14' || sliders.basis === 'sale') ? sliders.basis : 'last7';
    var map = indexRows(rows), saleStart = cfg.saleStart, saleEnd = cfg.saleEnd;
    var gT = completeThroughMap(map, 'google', saleStart, saleEnd).through, mT = completeThroughMap(map, 'meta', saleStart, saleEnd).through,
      sT = completeThroughMap(map, 'store', saleStart, saleEnd).through;
    var empty = {
      basis: { from: null, to: null, label: 'Not enough data yet' }, monthSpend: { google: null, meta: null, total: null },
      platformRevenue: { google: null, meta: null }, storeRevenue: { point: null, p10: null, p90: null },
      saleMer: { point: null, p10: null, p90: null }, spendCeiling: null, throughDate: null
    };
    if (!gT || !mT || !sT) return empty;
    var through = minDate(minDate(gT, mT), sT);

    var from = saleStart;
    if (basisKey !== 'sale') from = maxDate(saleStart, addDays(through, -((basisKey === 'last14' ? 14 : 7) - 1)));
    var B = eachDay(from, through), n = B.length;
    var label = (basisKey === 'sale' ? 'sale to date' : 'last ' + n + (n === 1 ? ' day' : ' days')) + ', ' + shortDate(from) + ' to ' + shortDate(through);
    var out = JSON.parse(JSON.stringify(empty));
    out.basis = { from: from, to: through, label: label };
    out.throughDate = through;

    function val(d, src, f) { var o = map[d] && map[d][src]; return o ? o[f] : null; }
    function bsum(src, f) { return sumField(map, src, f, from, through); }
    var gSpendB = bsum('google', 'spend'), mSpendB = bsum('meta', 'spend'), storeB = bsum('store', 'revenueCad');
    var gRevB = bsum('google', 'revenue'), mRevB = bsum('meta', 'revenue');
    var remaining = Math.max(0, daysBetween(through, saleEnd));
    var spendDay = { google: gSpendB == null ? null : gSpendB / n * (1 + spendAdj.google), meta: mSpendB == null ? null : mSpendB / n * (1 + spendAdj.meta) };
    var roas = {
      google: div(gRevB, gSpendB) == null ? null : gRevB / gSpendB * roasAdj.google,
      meta: div(mRevB, mSpendB) == null ? null : mRevB / mSpendB * roasAdj.meta
    };

    // realised (saleStart..through) and platform revenue (never summed across platforms)
    var realGRev = sumField(map, 'google', 'revenue', saleStart, through), realMRev = sumField(map, 'meta', 'revenue', saleStart, through);
    var realGSp = sumField(map, 'google', 'spend', saleStart, through), realMSp = sumField(map, 'meta', 'spend', saleStart, through);
    var realStore = sumField(map, 'store', 'revenueCad', saleStart, through);
    out.platformRevenue.google = (roas.google == null || realGRev == null || spendDay.google == null) ? null : fin(realGRev + spendDay.google * roas.google * remaining);
    out.platformRevenue.meta = (roas.meta == null || realMRev == null || spendDay.meta == null) ? null : fin(realMRev + spendDay.meta * roas.meta * remaining);

    // store revenue: store-basis MER x blended ROAS-slider multiplier x total daily spend
    var sdG = spendDay.google, sdM = spendDay.meta;
    var totalSd = (sdG == null || sdM == null) ? null : sdG + sdM;
    var mult = null;
    if (totalSd) {
      mult = 0;
      if (roas.google != null) mult += sdG / totalSd * roasAdj.google;
      if (roas.meta != null) mult += sdM / totalSd * roasAdj.meta;
    }
    var spendB = (gSpendB == null || mSpendB == null) ? null : gSpendB + mSpendB;
    var baseMer = div(storeB, spendB);
    var projSpend = totalSd == null ? null : totalSd * remaining;
    function storeAt(mer) { return (mer == null || mult == null || realStore == null) ? null : fin(realStore + totalSd * mer * mult * remaining); }
    var point = storeAt(baseMer);
    var realSpend = (realGSp == null || realMSp == null) ? null : realGSp + realMSp;
    var denom = (realSpend == null || projSpend == null) ? null : realSpend + projSpend;
    out.storeRevenue.point = point;
    out.saleMer.point = div(point, denom);

    if (point != null && n > 0) {
      var rnd = mulberry32(seed), draws = [], i, k;
      var sS = [], sSp = [];
      for (i = 0; i < n; i++) { sS.push(val(B[i], 'store', 'revenueCad')); sSp.push(val(B[i], 'google', 'spend') + val(B[i], 'meta', 'spend')); }
      for (k = 0; k < 1000; k++) {
        var ds = 0, dsp = 0;
        for (i = 0; i < n; i++) { var j = Math.floor(rnd() * n); ds += sS[j]; dsp += sSp[j]; }
        draws.push(storeAt(div(ds, dsp)));
      }
      draws = draws.filter(function (v) { return v != null; }).sort(function (a, b) { return a - b; });
      if (draws.length) {
        // percentile rule: sorted draws, P10 = draws[floor(0.1 * (len - 1))], P90 = draws[floor(0.9 * (len - 1))] (len 1000 -> index 99 and 899)
        out.storeRevenue.p10 = draws[Math.floor(0.1 * (draws.length - 1))];
        out.storeRevenue.p90 = draws[Math.floor(0.9 * (draws.length - 1))];
        out.saleMer.p10 = div(out.storeRevenue.p10, denom);
        out.saleMer.p90 = div(out.storeRevenue.p90, denom);
      }
    }

    // month spend: spent over the whole calendar month up to min(through, month end), pre-sale days included (D2), + spendDay x days left in the month (month end capped at saleEnd).
    // A missing day in that span makes the figure null, never a partial sum.
    if (cfg.month) {
      var mStart = cfg.month + '-01', mEnd = minDate(monthEnd(cfg.month), saleEnd);
      var monthOf = function (src, sd) {
        if (sd == null) return null;
        if (mStart > through) return fin(sd * eachDay(mStart, mEnd).length);
        var spent = sumField(map, src, 'spend', mStart, minDate(through, mEnd));
        if (spent == null) return null;
        return fin(spent + sd * eachDay(addDays(through, 1), mEnd).length);
      };
      out.monthSpend.google = monthOf('google', sdG);
      out.monthSpend.meta = monthOf('meta', sdM);
      out.monthSpend.total = (out.monthSpend.google == null || out.monthSpend.meta == null) ? null : out.monthSpend.google + out.monthSpend.meta;
    }

    var tm = cfg.targets && cfg.targets.mer;
    out.spendCeiling = (storeB == null || !tm) ? null : fin(storeB / n / tm);
    return out;
  }

  return {
    DAILY_HEADERS: DAILY_HEADERS, CONFIG_HEADERS: CONFIG_HEADERS, LOG_HEADERS: LOG_HEADERS, SALE_DATES_ERROR: SALE_DATES_ERROR,
    STORE_HEADERS: STORE_HEADERS, STORES: STORES, HOLD_FLAG: HOLD_FLAG, parseStoreDaily: parseStoreDaily, storeSummary: storeSummary, storeStaleness: storeStaleness,
    phases: phases, saleMonths: saleMonths, parseDaily: parseDaily, resolveConfig: resolveConfig, torontoDate: torontoDate, realDate: realDate,
    presetRange: presetRange, completeThrough: completeThrough, windowTotals: windowTotals, pacing: pacing,
    weekProjection: weekProjection, staleness: staleness, lagTag: lagTag,
    addDays: addDays, daysBetween: daysBetween, eachDay: eachDay,
    mulberry32: mulberry32, forecast: forecast
  };
}));
