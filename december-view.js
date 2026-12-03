/* December 2026 daily pacing view (browser only): window.DECEMBER_VIEW = { mount(el, ctx), unmount(), refresh(), _state }.
   ctx = { CHANNELS, parseCSV, esc, Chart } from index.html. Reads the same daily sheet and the same saved settings as the
   BFCM view (CHANNELS.bfcm urls); maths is in december-core.js (DECEMBER_CORE) on top of bfcm-core.js; saving goes through
   bfcm-save.js, key "budget 2026-12", so a split saved here is the one the BFCM view shows too.
   Rules: pacing cards and charts always follow the SAVED budget; only the allocation card follows the slider, until it is
   saved. Every sheet string goes through ctx.esc into text. Clock = Date.now() only. Toronto days and times throughout. */
(function (root) {
  'use strict';
  const COL = { google: '#2393BE', meta: '#d55181', surface: '#0B1B26', plan: 'rgba(229,233,240,0.75)' };
  const NAME = { google: 'Google', meta: 'Meta', store: 'Store' };
  const PRESETS = [['month', 'December so far'], ['yesterday', 'Latest day'], ['last7', 'Last 7 days'], ['week', 'Latest week']];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const HOLD_MS = 120000;          // the sheet can answer with the old split for a short while after a save
  const STALE_REFETCH_MS = 300000;
  const TYPING_MS = 120000;        // a box left with the cursor in it stops holding the page back after this
  let C = null, D = null, ctx = null, el = null, S = null, charts = [], timers = [], handlers = [], gen = 0;
  let hold = null;   // the split just saved; outside S so it survives a switch to another view and back

  // ---------------------------------------------------------------- helpers
  const fin = v => typeof v === 'number' && isFinite(v);
  const m$ = v => { if (!fin(v)) return '-'; const r = Math.round(Math.abs(v)); return (v < 0 && r > 0 ? '-$' : '$') + r.toLocaleString('en-US'); };
  const n0 = v => fin(v) ? Math.round(v).toLocaleString('en-US') : '-';
  const x = v => fin(v) ? v.toFixed(1) + 'x' : '-';
  const tx = v => fin(v) ? +v.toFixed(1) + 'x' : '-';   // a target: 12x, 12.5x
  const div = (a, b) => (fin(a) && fin(b) && b !== 0) ? a / b : null;
  const dshort = iso => +iso.slice(8, 10) + ' ' + MON[+iso.slice(5, 7) - 1];
  const dlong = iso => DOW[new Date(iso + 'T00:00:00Z').getUTCDay()] + ' ' + dshort(iso);
  const drange = (a, b) => a === b ? dshort(a) : (a.slice(0, 7) === b.slice(0, 7) ? +a.slice(8, 10) + ' to ' + dshort(b) : dshort(a) + ' to ' + dshort(b));
  const days = n => n + (n === 1 ? ' day' : ' days');
  const clampPct = v => Math.max(0, Math.min(100, v));
  const rgba = (hex, a) => 'rgba(' + parseInt(hex.slice(1, 3), 16) + ',' + parseInt(hex.slice(3, 5), 16) + ',' + parseInt(hex.slice(5, 7), 16) + ',' + a + ')';
  const today = () => C.torontoDate(new Date(Date.now()));
  function ttime(iso) {
    const t = iso ? Date.parse(iso) : NaN;
    if (!isFinite(t)) return '';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(t)); } catch (e) { return ''; }
  }
  const $ = id => document.getElementById(id);
  const put = (id, html) => { const n = $(id); if (n) n.innerHTML = html; };
  function listen(t, ev, fn) { if (t && typeof t.addEventListener === 'function') { t.addEventListener(ev, fn); handlers.push([t, ev, fn]); } }
  function announce(t) { const n = $('bf-live'); if (n) n.textContent = t; }
  // true while a repaint would break what someone is doing: a press or drag in progress, or a box typed in just now
  function typing() {
    if (S.press) return true;
    const a = document.activeElement;
    return !!(a && el && typeof el.contains === 'function' && el.contains(a) && a.tagName === 'INPUT' && a.type !== 'range' && Date.now() - S.typedAt < TYPING_MS);
  }
  const paintIfWaiting = ms => { const my = gen; setTimeout(() => { if (my === gen && S && S.mounted && S.waiting && !typing()) paint(); }, ms); };
  const SAVER = () => root.BFCM_SAVE || null;

  // ---------------------------------------------------------------- life
  function mount(target, context) {
    if (S && S.mounted) unmount();
    C = root.BFCM_CORE; D = root.DECEMBER_CORE; ctx = context; el = target; gen++;
    S = api._state = { mounted: true, loaded: false, rows: [], cfg: null, view: null, dailyError: null, fetchError: null, cfgError: false,
      preset: 'month', tryTotal: null, tryPct: null, tryRoas: { google: null, meta: null }, who: SAVER() ? SAVER().loadName() : '',
      save: null, saving: false, pendingRid: null, press: false, typedAt: 0, lastFetchAt: 0, sig: '', waiting: false, today: today(), daysOpen: false };
    el.className = '';
    el.innerHTML = '<div class="bf dc"><div class="loading" role="status">Loading the December figures…</div></div>';
    listen(el, 'click', onClick); listen(el, 'input', onInput); listen(el, 'focusin', e => { if (e.target && e.target.tagName === 'INPUT') S.typedAt = Date.now(); }); listen(el, 'focusout', () => paintIfWaiting(0));
    // a repaint between press and click would swap the button away: wait until the click has landed
    const up = () => { if (S && S.press) { const my = gen; setTimeout(() => { if (my === gen) { S.press = false; paintIfWaiting(0); } }, 350); } };
    listen(el, 'pointerdown', () => { S.press = true; }); listen(document, 'pointerup', up); listen(document, 'pointercancel', up);
    listen(document, 'visibilitychange', () => { if (S && S.mounted && document.visibilityState !== 'hidden' && Date.now() - S.lastFetchAt > STALE_REFETCH_MS) refresh(); });
    timers.push(setInterval(() => { if (document.visibilityState !== 'hidden') refresh(); }, ctx.CHANNELS.december.refreshMs || 900000));
    return refresh();
  }
  function unmount() {
    timers.forEach(t => clearInterval(t)); timers = [];
    handlers.forEach(h => { if (typeof h[0].removeEventListener === 'function') h[0].removeEventListener(h[1], h[2]); }); handlers = [];
    killCharts(); announce('');
    if (S) S.mounted = false;
    gen++;   // an answer still on its way never paints
  }
  function killCharts() { charts.forEach(c => c.destroy()); charts = []; }

  // ---------------------------------------------------------------- data
  function get(url) {
    return fetch(url, { cache: 'no-store' }).then(r => { if (r.ok === false) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(t => /^\s*</.test(t) ? { err: 'html' } : { text: t }).catch(() => ({ err: 'net' }));
  }
  function refresh() {
    if (!S || !S.mounted) return Promise.resolve();
    const my = gen, B = ctx.CHANNELS.bfcm, seq = S.lastFetchAt = Date.now();
    return Promise.all([get(B.dailyCsvUrl), get(B.configCsvUrl), get(B.logCsvUrl)]).then(r => {
      if (my !== gen || !S.mounted || seq !== S.lastFetchAt) return;
      const sig = r.map(o => o.err ? '!' + o.err : o.text).join('\n~\n') + today() + (hold ? 'h' : '');
      if (S.loaded && sig === S.sig) return;
      S.sig = sig;
      try {
        read(r[0], r[1], r[2]);
        if (typing() && S.view) S.waiting = true; else paint();   // never rebuild a box someone is typing in or a slider being dragged
      } catch (e) {
        try { console.error('December view could not show the figures:', e); } catch (_) { /* no console */ }
        killCharts(); S.sig = '';
        el.innerHTML = '<div class="bf dc"><div class="bf-alert" role="alert">Something went wrong showing these figures. Please refresh the page.</div></div>';
      }
    });
  }
  function read(d, c, l) {
    const p = d.err ? { error: d.err } : C.parseDaily(d.text, ctx.parseCSV);
    if (p.error) { S.fetchError = S.rows.length ? 'kept' : 'none'; } else { S.fetchError = null; S.rows = p.rows; }
    const cfg = (c.err || l.err) ? { error: 'net' } : C.resolveConfig(c.text, l.text, ctx.parseCSV);
    if (!cfg.error) { S.cfg = cfg; S.cfgError = false; keepHold(); } else if (!S.cfg) S.cfgError = true;
    S.loaded = true;
  }
  function keepHold() {
    const h = hold; if (!h) return;
    const b = S.cfg.budgets[D.MONTH], last = S.cfg.last[D.KEY];
    if (Date.now() > h.until || (b && b.total === h.b.total && b.pct === h.b.pct) || (last && String(last.at) > h.at)) { hold = null; return; }
    S.cfg.budgets[D.MONTH] = { total: h.b.total, pct: h.b.pct };
    S.cfg.last[D.KEY] = { who: h.who, at: h.at };
  }

  // ---------------------------------------------------------------- the split being tried
  const saved = () => S.view.budget;
  const tried = () => ({ total: S.tryTotal == null ? saved().total : S.tryTotal, pct: S.tryPct == null ? saved().pct : S.tryPct });
  const changed = () => { const t = tried(), s = saved(); return t.total !== s.total || t.pct !== s.pct; };
  const roasFor = s => S.tryRoas[s] == null ? (S.view.usual[s].roas == null ? null : Math.round(S.view.usual[s].roas * 10) / 10) : S.tryRoas[s];
  const canPress = () => changed() && !S.saving && !(S.save && S.save.bad);
  const canSave = () => { const E = ctx.CHANNELS.december; return !!(E.configWrites && ctx.CHANNELS.bfcm.endpointUrl && SAVER() && S.cfg && !S.cfgError); };

  function onClick(e) {
    const b = e.target && e.target.closest ? e.target.closest('[data-dc]') : null;
    if (!b || !S.view) return;
    const a = b.getAttribute('data-dc');
    if (a === 'preset') { S.preset = b.getAttribute('data-v'); put('dc-results', resultsHTML()); const n = el.querySelector('[data-v="' + S.preset + '"]'); if (n) n.focus(); }
    if (a === 'reset') { S.tryTotal = S.tryPct = null; S.tryRoas = { google: null, meta: null }; S.save = null; put('dc-alloc', allocHTML()); fillName(); const r = $('dc-split'); if (r) r.focus(); }
    if (a === 'save') save();
  }
  function onInput(e) {
    const id = e.target && e.target.id; if (!S.view || !id) return;
    const v = String(e.target.value).trim(), clear = () => { if (!(S.save && S.save.bad)) S.save = null; };   // a wrong total keeps its message until the total is right
    S.typedAt = Date.now();
    if (id === 'dc-split') { S.tryPct = Math.round(clampPct(+v)); clear(); }
    else if (id === 'dc-total') { S.tryTotal = /^\d{1,6}$/.test(v) && +v <= 500000 ? +v : null; S.save = v && S.tryTotal == null ? { bad: true, text: 'Type a whole number from 0 to 500,000.' } : null; }
    else if (id === 'dc-r-google' || id === 'dc-r-meta') { const s = id.slice(5); S.tryRoas[s] = v !== '' && isFinite(+v) && +v >= 0 && +v <= 100 ? +v : null; clear(); if (v !== '' && S.tryRoas[s] == null && !S.save) S.save = { text: 'Type a return from 0 to 100.' }; }
    else if (id === 'dc-who') { S.who = v.slice(0, 40); if (SAVER()) SAVER().saveName(S.who); clear(); }
    else return;
    patchAlloc();
  }
  function patchAlloc() {
    const t = tried(), r = $('dc-split');
    if (r) { r.style.setProperty('--p', t.pct + '%'); r.setAttribute('aria-valuetext', 'Google ' + t.pct + '%, Meta ' + (100 - t.pct) + '%'); }
    put('dc-heads', headsHTML()); put('dc-out', outHTML()); put('dc-status', statusHTML());
    const b = $('dc-save'); if (b) b.setAttribute('aria-disabled', String(!canPress()));
    const z = $('dc-reset'); if (z) z.hidden = !changed() && S.tryRoas.google == null && S.tryRoas.meta == null;
  }
  function save() {
    if (S.saving || !canSave() || !changed()) return;
    if (S.save && S.save.bad) return;
    if (!S.who) { S.save = { text: 'Type your name first, so everyone can see who set it.' }; patchAlloc(); const w = $('dc-who'); if (w) w.focus(); return; }
    const my = gen, t = tried(), raw = S.cfg.budgets[D.MONTH], s = v => v == null ? '' : String(v);
    const f = { key: D.KEY, value: String(t.total), value2: String(t.pct), expect: s(raw && raw.total), expect2: s(raw && raw.pct), who: S.who };
    const bodySig = JSON.stringify(f);
    if (S.pendingRid && S.pendingRid.sig === bodySig) f.rid = S.pendingRid.rid;   // same change again after "not confirmed": the server can tell it already landed
    S.saving = true; S.save = { text: 'Saving…' }; patchAlloc(); announce('Saving');
    SAVER().saveKey(ctx.CHANNELS.bfcm.endpointUrl, f, { onRetry: () => { if (my === gen) { S.save = { text: 'Still checking…' }; patchAlloc(); } } }).catch(() => ({ state: 'unconfirmed' })).then(r => {
      if (my !== gen || !S.mounted) return;
      S.saving = false;
      const o = r.response || {}, cur = o.current && o.current[D.KEY];
      if (r.state === 'unconfirmed') { S.pendingRid = r.rid ? { rid: r.rid, sig: bodySig } : null; S.save = { text: 'Not confirmed. Reload the page to see what is saved.' }; patchAlloc(); announce(S.save.text); return; }
      S.pendingRid = null;
      if (cur && typeof cur === 'object' && /^\d+$/.test(cur.value)) {   // the server's own answer, also when someone else saved first
        S.cfg.budgets[D.MONTH] = { total: +cur.value, pct: /^\d+$/.test(cur.value2) ? +cur.value2 : null };
        S.cfg.last[D.KEY] = { who: String(cur.who || ''), at: String(cur.at || '') };
      } else if (o.ok) { S.cfg.budgets[D.MONTH] = { total: t.total, pct: t.pct }; S.cfg.last[D.KEY] = { who: S.who, at: new Date(Date.now()).toISOString() }; }
      if (o.ok) {
        const now = tried(), b = S.cfg.budgets[D.MONTH], last = S.cfg.last[D.KEY];
        hold = { until: Date.now() + HOLD_MS, b: { total: b.total, pct: b.pct }, who: last.who, at: String(last.at) };
        if (now.total === t.total && now.pct === t.pct) S.tryTotal = S.tryPct = null;   // a change made while saving stays as a new try
        S.save = { text: 'Saved for everyone.', good: true };
      } else S.save = { text: 'Not saved: ' + SAVER().reasonText(o) + '.' };
      announce(S.save.text); paint();
    });
  }

  // ---------------------------------------------------------------- page
  function fillName() { const w = $('dc-who'); if (w) w.value = S.who; }
  function paint() {
    if (!S || !S.mounted) return;
    S.waiting = false; S.today = today(); if (S.save && S.save.bad) S.save = null;   // the box is rebuilt with the last good total
    const keep = document.activeElement && el.contains && el.contains(document.activeElement) ? document.activeElement.id : '', dt = $('dc-days');
    if (dt) S.daysOpen = !!dt.open;
    killCharts();
    if (!S.rows.length) { S.view = null; el.innerHTML = '<div class="bf dc"><div class="bf-alert" role="alert">We could not load the December figures. Please refresh the page in a few minutes.</div></div>'; return; }
    S.view = D.build(C, S.rows, S.cfg, S.today);
    el.innerHTML = '<div class="bf dc">' + alertsHTML() + monthHTML()
      + '<div class="dc-cards">' + channelCard('google') + channelCard('meta') + bothCard() + '</div>'
      + '<section class="card dc-alloc" id="dc-alloc" aria-label="Budget allocation">' + allocHTML() + '</section>'
      + '<section class="card" id="dc-results" aria-label="Results">' + resultsHTML() + '</section>'
      + chartsHTML() + weeksHTML() + daysHTML() + notesHTML() + '</div>';
    fillName();
    const f = keep ? $(keep) : null; if (f && f.focus) f.focus();
    drawCharts();
  }

  function alertsHTML() {
    let h = '';
    if (S.fetchError) h += '<div class="bf-stale dc-warn">The newest figures could not be loaded, so this page shows the last good ones.</div>';
    if (S.cfgError) h += '<div class="bf-stale dc-warn">The saved budget could not be read. The page uses the December plan: ' + m$(D.PLAN.total) + ', ' + D.PLAN.pct + '% Google.</div>';
    const st = C.staleness(S.rows, new Date(Date.now())), old = ['google', 'meta', 'store'].filter(s => st[s].stale);
    if (old.length && S.today <= '2027-01-08') h += '<div class="bf-stale dc-warn"><b>Not up to date:</b> ' + old.map(s => NAME[s] + ' last updated ' + (ttime(st[s].newest) || 'never')).join(' · ') + ' (Toronto time).</div>';
    const L = S.view.late, src = ['google', 'meta', 'store'], gap = src.filter(s => L[s].gaps.length), slow = src.filter(s => L[s].behind >= 2 && old.indexOf(s) < 0);
    if (gap.length) h += '<div class="bf-stale dc-warn"><b>Days missing:</b> ' + gap.map(s => NAME[s] + ' ' + L[s].gaps.slice(0, 5).map(dshort).join(', ') + (L[s].gaps.length > 5 ? ' and ' + (L[s].gaps.length - 5) + ' more' : '')).join(' · ') + '. Totals for that channel stop at the day before until the missing day arrives.</div>';
    if (slow.length) h += '<div class="bf-stale dc-warn"><b>Newest days not in yet:</b> ' + slow.map(s => NAME[s] + (L[s].newest ? ' stops at ' + dshort(L[s].newest) : ' has no figures')).join(' · ') + '.</div>';
    return h;
  }
  function monthHTML() {
    const t = S.today, n = t < D.START ? 0 : t > D.END ? D.DAYS : C.daysBetween(D.START, t) + 1;
    const say = !n ? 'December starts in ' + days(C.daysBetween(t, D.START)) : t > D.END ? 'December is finished' : 'Today ' + dlong(t) + ' · day ' + n + ' of 31';
    let ticks = '';
    for (let i = 1; i <= D.DAYS; i++) ticks += '<i class="' + (i < n || t > D.END ? 'past' : i === n ? 'now' : '') + '"></i>';
    const up = S.view.both.through;
    return '<div class="dc-month"><div class="dc-mrow"><span class="bf-today">' + say + '</span><span class="bf-note">' + (up ? 'Figures count full days to ' + dshort(up) : 'No full December day yet') + ' · refreshes by itself</span></div><div class="dc-ticks" aria-hidden="true">' + ticks + '</div></div>';
  }

  const upto = (have, want) => have && want && have < want ? ' to ' + dshort(have) : '';   // says so when a source has fewer days than its neighbours
  const row = (k, v) => '<div class="dc-kv"><span>' + k + '</span><b>' + v + '</b></div>';
  function track(spent, budget, plan, cls) {
    const p = budget > 0 && fin(spent) ? clampPct(spent / budget * 100) : 0, q = budget > 0 && fin(plan) ? clampPct(plan / budget * 100) : null;
    return '<div class="bf-track"><div class="bf-fill ' + cls + '" style="width:' + p.toFixed(2) + '%"></div>' + (q == null ? '' : '<div class="dc-mark" style="left:' + q.toFixed(2) + '%"></div>') + '</div>';
  }
  function paceLine(c) {
    const w = D.paceWord(c);
    if (w === 'none') return '<div class="dc-say">No full December day yet</div>';
    if (w === 'nobudget') return '<div class="dc-say">No budget set for this channel</div>';
    if (w === 'over') return '<div class="dc-say"><b class="bf-amber">' + m$(-c.left) + ' over the ' + (c.budget ? 'month budget' : 'budget of $0') + '</b></div>';
    const cls = w === 'ahead' ? 'bf-amber' : w === 'behind' ? 'bf-under' : 'bf-ok';
    const say = w === 'on' ? 'On plan' : m$(Math.abs(c.ahead)) + (w === 'ahead' ? ' ahead of plan' : ' behind plan');
    return '<div class="dc-say"><b class="' + cls + '">' + say + '</b> <span>even plan by ' + dshort(c.through) + ': ' + m$(c.planToDate) + '</span></div>';
  }
  function fromHere(c) {
    if (!c.daysLeft) return '-';
    return c.left <= 0 ? 'nothing left to spend' : m$(c.perDay) + ' a day for ' + days(c.daysLeft);
  }
  function channelCard(s) {
    const c = S.view[s], under = fin(c.roas) && c.roas < c.target;
    const lands = c.daysLeft === 0 && c.spent != null ? 'month finished' : c.landsAt == null ? 'shown after 3 full days' : m$(c.landsAt) + (c.landsPct == null ? '' : ' (' + Math.round(c.landsPct) + '% of budget)');
    return '<section class="card dc-card" id="dc-c-' + s + '"><h2><span class="bf-sw ' + s[0] + '"></span>' + NAME[s] + ' Ads</h2>'
      + '<div class="dc-big">' + m$(c.spent) + ' <small>spent of ' + m$(c.budget) + '</small></div>' + track(c.spent, c.budget, c.planToDate, s) + paceLine(c)
      + row('To land on budget', fromHere(c)) + row('Month spend lands at' + (c.pace == null || !c.daysLeft ? '' : ' (last ' + days(c.paceDays) + ': ' + m$(c.pace) + ' a day)'), lands)
      + '<div class="dc-rev"><div><span>' + NAME[s] + ' revenue</span><b>' + m$(c.revenue) + '</b></div><div><span>Return</span><b class="' + (c.roas == null ? '' : under ? 'bf-amber' : 'bf-ok') + '">' + x(c.roas) + '</b></div><div><span>Target</span><b>' + tx(c.target) + '</b></div></div>'
      + '<p class="bf-note">' + (c.roas == null ? (c.days ? 'No spend, so no return.' : 'Return appears with the first full day.') : (under ? 'Below target so far' : 'At or above target so far') + (c.filling ? '. The newest days are still filling in, so this usually rises.' : '.')) + '</p></section>';
  }
  function bothCard() {
    const b = S.view.both, below = fin(b.storeReturn) && b.storeReturn < b.goal;
    return '<section class="card dc-card" id="dc-c-both"><h2><span class="bf-sw g"></span><span class="bf-sw m"></span>Both together</h2>'
      + '<div class="dc-big">' + m$(b.spent) + ' <small>spent of ' + m$(b.budget) + '</small></div>' + track(b.spent, b.budget, b.planToDate, 'total') + paceLine(b)
      + row('To land on budget', fromHere(b)) + row('Split so far', b.googleShare == null ? '-' : Math.round(b.googleShare) + '% Google · ' + (100 - Math.round(b.googleShare)) + '% Meta')
      + '<div class="dc-rev"><div><span>Store sales' + upto(b.storeThrough, b.through) + '</span><b>' + m$(b.store) + '</b></div><div><span>Store return</span><b class="' + (b.storeReturn == null ? '' : below ? 'bf-amber' : 'bf-ok') + '">' + x(b.storeReturn) + '</b></div><div><span>Goal</span><b>' + tx(b.goal) + '</b></div></div>'
      + '<p class="bf-note">Store return = all store sales divided by Google + Meta spend.</p></section>';
  }

  // ---------------------------------------------------------------- allocation
  function allocHTML() {
    const t = tried(), w = canSave(), edit = S.tryRoas;
    const num = (id, v, lab, max, step) => '<label class="dc-in">' + lab + '<input type="number" id="' + id + '" min="0" max="' + max + '" step="' + step + '" inputmode="decimal" value="' + (v == null ? '' : v) + '"></label>';
    return '<div class="cardhead"><h2>Budget allocation</h2><span class="sub">Drag the slider to see what a different split would mean</span>'
      + '<button type="button" class="expandbtn" id="dc-reset" data-dc="reset"' + (changed() || edit.google != null || edit.meta != null ? '' : ' hidden') + '>Back to the saved split</button></div>'
      + '<div id="dc-heads" class="dc-heads">' + headsHTML() + '</div>'
      + '<input type="range" id="dc-split" class="dc-split" min="0" max="100" step="1" value="' + t.pct + '" style="--p:' + t.pct + '%" aria-label="Google share of the December budget" aria-valuetext="Google ' + t.pct + '%, Meta ' + (100 - t.pct) + '%">'
      + '<div class="dc-ctl">' + num('dc-total', t.total, 'December budget, both (CAD)', 500000, 500) + num('dc-r-google', roasFor('google'), 'Google return to assume', 100, 0.1) + num('dc-r-meta', roasFor('meta'), 'Meta return to assume', 100, 0.1) + '</div>'
      + '<div class="bf-tw" id="dc-out" tabindex="0" role="region" aria-label="What this split means">' + outHTML() + '</div>'
      + '<p class="bf-note">' + usualText() + ' A channel given a lot more money usually returns less on the extra, so treat the revenue as a best case.</p>'
      + '<div class="dc-saverow">' + (w ? '<label class="dc-in">Your name<input type="text" id="dc-who" maxlength="40" autocomplete="name"></label><button type="button" class="bf-save" id="dc-save" data-dc="save" aria-disabled="' + !canPress() + '">Save for everyone</button>' : '')
      + '<div id="dc-status" class="bf-status">' + statusHTML() + '</div></div>';
  }
  function usualText() {
    const u = S.view.usual, p = s => u[s].roas == null ? '' : NAME[s] + ' ' + x(u[s].roas) + ' (' + drange(u[s].from, u[s].to) + ')', l = [p('google'), p('meta')].filter(Boolean);
    return l.length ? 'The returns start at what each platform reported over its last 14 finished days: ' + l.join(', ') + '.' : 'Type the return you expect for each channel.';
  }
  function headsHTML() {
    const t = tried(), sh = D.shares(t), one = (s, pct) => '<div class="dc-h-' + s + '"><span><i class="bf-sw ' + s[0] + '"></i>' + NAME[s] + ' ' + pct + '%</span><b>' + m$(sh[s]) + '</b></div>';
    return one('google', t.pct) + one('meta', 100 - t.pct);
  }
  function outHTML() {
    const t = tried(), r = { google: roasFor('google'), meta: roasFor('meta') }, a = D.allocate(S.view, t, r), base = D.allocate(S.view, saved(), r), diff = changed();
    const line = s => {
      const o = a[s], b = base[s], d = v => !diff || !fin(v) || Math.abs(v) < 0.5 ? '' : '<small>' + (v > 0 ? '+' : '-') + m$(Math.abs(v)) + ' vs saved</small>';
      return '<tr><td><i class="bf-sw ' + s[0] + '"></i>' + NAME[s] + '</td><td class="opt">' + m$(o.budget) + d(o.budget - b.budget) + '</td><td class="opt">' + m$(o.spent) + '</td><td>' + (o.over ? '$0<small>' + m$(o.over) + ' over</small>' : m$(o.left)) + '</td><td><b>' + m$(o.perDay) + '</b>' + d(o.perDay == null ? null : o.perDay - b.perDay) + '</td><td>' + m$(o.revenue) + d(o.revenue == null ? null : o.revenue - b.revenue) + '</td></tr>';
    };
    return '<table class="bf-table dc-outt"><thead><tr><th>Channel</th><th class="opt">Budget</th><th class="opt">Spent</th><th>Left</th><th>Per day from here</th><th>Month revenue, best case</th></tr></thead><tbody>' + line('google') + line('meta') + '</tbody></table>';
  }
  function statusHTML() {
    if (S.save) return '<span class="' + (S.save.good ? 'bf-st-saved' : 'bf-amber') + '">' + ctx.esc(S.save.text) + '</span>';
    const s = saved(), last = S.cfg && S.cfg.last ? S.cfg.last[D.KEY] : null, is = m$(s.total) + ', ' + s.pct + '% Google / ' + (100 - s.pct) + '% Meta';
    if (changed()) return '<span class="bf-unsaved">Trying</span>Saved: ' + is + (canSave() ? '. The rest of the page changes only when you save.' : '. Only you see this try.');
    return (s.saved ? 'Saved: ' : 'Plan: ') + is + (s.saved && last && last.who ? ' · set by <bdi>' + ctx.esc(last.who) + '</bdi> ' + ttime(last.at) + ' Toronto time' : '');
  }

  // ---------------------------------------------------------------- results, weeks, days
  function resultsHTML() {
    const w = D.range(C, S.preset, S.rows), pills = PRESETS.map(p => '<button type="button" class="bf-pre" id="dc-p-' + p[0] + '" data-dc="preset" data-v="' + p[0] + '" aria-pressed="' + (S.preset === p[0]) + '">' + p[1] + '</button>').join('');
    const head = '<div class="dc-pills">' + pills + '<span class="bf-wl">' + (w ? drange(w.from, w.to) : '') + '</span></div>';
    if (!w) return head + '<p class="bf-note">No full December day yet.</p>';
    const t = C.windowTotals(S.rows, w.from, w.to), v = S.view, tone = (r, g) => r == null ? '' : r < g ? 'bf-amber' : 'bf-ok';
    const short = o => { const u = upto(o.through, w.to); return u ? '<small>' + u.trim() + '</small>' : ''; };
    const line = s => { const o = t[s]; return '<tr><td><i class="bf-sw ' + s[0] + '"></i>' + NAME[s] + short(o) + '</td><td>' + m$(o.spend) + '</td><td>' + m$(o.revenue) + '</td><td>' + n0(o.purchases) + '</td><td><b class="' + tone(o.roas, v[s].target) + '">' + x(o.roas) + '</b></td><td>' + tx(v[s].target) + '</td></tr>'; };
    const g = t.google, m = t.meta, spend = fin(g.spend) && fin(m.spend) && g.through === m.through ? g.spend + m.spend : null;
    let orders = 0; C.eachDay(w.from, w.to).forEach(d => { const r = S.rows.find(q => q.date === d); orders = orders == null || !r || !r.store || !fin(r.store.orders) ? null : orders + r.store.orders; });
    return head + '<div class="bf-tw" tabindex="0" role="region" aria-label="Results table"><table class="bf-table dc-res"><thead><tr><th></th><th>Spend</th><th>Revenue</th><th>Orders</th><th>Return</th><th>Target</th></tr></thead><tbody>' + line('google') + line('meta')
      + '<tr class="dc-store"><td>Whole store' + short(t.store) + '</td><td>' + m$(spend) + '</td><td>' + m$(t.store.revenue) + '</td><td>' + n0(orders) + '</td><td><b class="' + tone(t.mer.value, D.STORE_GOAL) + '">' + x(t.mer.value) + '</b></td><td>' + tx(D.STORE_GOAL) + '</td></tr></tbody></table></div>'
      + '<p class="bf-note">Google and Meta rows are what each platform reports. Both can claim the same order, so they are not added up: the store row is the real total.</p>';
  }
  const tag = (s, d) => C.lagTag(s, d, S.today) ? '<small>still filling</small>' : '';
  function weeksHTML() {
    const w = D.weeks(C, S.rows), v = S.view;
    if (!w.length) return '';
    const body = w.slice().reverse().map(k => {
      const t = C.windowTotals(S.rows, k.from, k.to), n = C.daysBetween(k.from, k.to) + 1;
      const short = o => { const u = upto(o.through, k.to); return u ? '<small>' + u.trim() + '</small>' : ''; };
      const cells = s => '<td>' + m$(t[s].spend) + short(t[s]) + '</td><td class="dc-dim">' + m$(v[s].evenPerDay * (t[s].through ? C.daysBetween(k.from, t[s].through) + 1 : n)) + '</td><td>' + m$(t[s].revenue) + tag(s, k.to) + '</td><td>' + x(t[s].roas) + '</td>';
      return '<tr><td>' + drange(k.from, k.end) + (k.part ? '<small>' + days(n) + ' so far</small>' : '') + '</td>' + cells('google') + cells('meta') + '<td>' + m$(t.store.revenue) + short(t.store) + '</td><td>' + x(t.mer.value) + '</td></tr>';
    }).join('');
    return '<section class="card"><div class="cardhead"><h2>Week by week</h2><span class="sub">Monday to Sunday, plan = even spread for the same days</span></div>' + table(body, 'Week', 'Weeks table') + '</section>';
  }
  function table(body, first, label) {
    const g = s => '<th>Spend</th><th>Plan</th><th>Revenue</th><th>Return</th>';
    return '<div class="bf-tw" tabindex="0" role="region" aria-label="' + label + '"><table class="bf-table dc-wide"><thead><tr class="dc-grp"><th></th><th colspan="4" class="g">Google</th><th colspan="4" class="m">Meta</th><th colspan="2">Store</th></tr><tr><th>' + first + '</th>' + g() + g() + '<th>Sales</th><th>Return</th></tr></thead><tbody>' + body + '</tbody></table></div>';
  }
  function daysHTML() {
    const v = S.view, list = S.rows.filter(r => r.date >= D.START && r.date <= D.END).reverse();
    if (!list.length) return '';
    const body = list.map(r => {
      const c = s => { const o = r[s]; return o ? '<td>' + m$(o.spend) + '</td><td class="dc-dim">' + m$(v[s].evenPerDay) + '</td><td>' + m$(o.revenue) + tag(s, r.date) + '</td><td>' + x(div(o.revenue, o.spend)) + '</td>' : '<td>-</td><td class="dc-dim">' + m$(v[s].evenPerDay) + '</td><td>-</td><td>-</td>'; };
      const ad = r.google && r.meta ? r.google.spend + r.meta.spend : null;
      return '<tr><td>' + dlong(r.date) + '</td>' + c('google') + c('meta') + '<td>' + (r.store ? m$(r.store.revenueCad) : '-') + '</td><td>' + x(r.store ? div(r.store.revenueCad, ad) : null) + '</td></tr>';
    }).join('');
    return '<details class="card dc-days" id="dc-days"' + (S.daysOpen || list.length <= 10 ? ' open' : '') + '><summary id="dc-days-s">Every day</summary>' + table(body, 'Day', 'Days table') + '</details>';
  }
  function notesHTML() {
    return '<section class="dc-notes"><ul><li><b>Google revenue</b> is what Google Ads reports for purchases, on the day of the purchase. The newest 2 days can still rise.</li>'
      + '<li><b>Meta revenue</b> is what Meta reports (7 days after a click, 1 day after a view), on the day of the ad. It keeps filling in for about 7 days.</li>'
      + '<li><b>Store sales</b> are all three Shopify stores in CAD, after discounts, before shipping and tax.</li>'
      + '<li><b>Plan</b> is the saved December budget spread evenly over 31 days. <b>Return</b> (ROAS) is revenue for every $1 of ad spend.</li></ul></section>';
  }

  // ---------------------------------------------------------------- charts: one measure per plot, the same six plots always
  function chartsHTML() {
    const cell = (s, k, title) => '<figure class="dc-fig"><figcaption>' + title + '</figcaption><div class="dc-box"><canvas id="dc-' + s + '-' + k + '" role="img" aria-label="' + title + ', each December day. The figures are in the Every day table."></canvas></div></figure>';
    return '<section class="card"><div class="cardhead"><h2>Day by day</h2><div class="legend"><span><i class="bf-sw g"></i>Google</span><span><i class="bf-sw m"></i>Meta</span><span><i class="dc-lite"></i>Still filling in</span><span><i class="dc-dash"></i>Even plan / ROAS target</span><span><i class="dc-dash dot"></i>Revenue needed that day</span></div></div>'
      + (typeof ctx.Chart === 'function' ? '<div class="dc-charts">' + cell('google', 'spend', 'Google spend') + cell('meta', 'spend', 'Meta spend') + cell('google', 'rev', 'Google revenue') + cell('meta', 'rev', 'Meta revenue') + cell('google', 'roas', 'Google daily ROAS') + cell('meta', 'roas', 'Meta daily ROAS') + '</div>' : '<p class="bf-note">The charts could not load. The figures are in the tables below.</p>') + '</section>';
  }
  function drawCharts() {
    if (typeof ctx.Chart !== 'function') return;
    const all = C.eachDay(D.START, D.END), by = {}; S.rows.forEach(r => { by[r.date] = r; });
    const val = (s, k) => all.map(d => { const o = by[d] && by[d][s], v = !o ? null : k === 'roas' ? div(o.revenue, o.spend) : o[k]; return fin(v) ? v : null; });
    const peak = k => Math.max(0, ...val('google', k).concat(val('meta', k)).filter(fin));
    ['google', 'meta'].forEach(s => ['spend', 'rev', 'roas'].forEach(k => {
      const cv = $('dc-' + s + '-' + k); if (!cv) return;
      const c = S.view[s], spend = k === 'spend', roas = k === 'roas', data = val(s, k === 'rev' ? 'revenue' : k);
      const line = spend || roas ? all.map(() => spend ? c.evenPerDay : c.target) : val(s, 'spend').map(v => v == null ? null : v * c.target);
      const lite = all.map(d => !spend && C.lagTag(s, d, S.today));
      // the two plots of one measure share a top: bar heights compare across channels
      const top = spend ? Math.max(peak('spend'), S.view.google.evenPerDay, S.view.meta.evenPerDay) : roas ? Math.max(peak('roas'), S.view.google.target, S.view.meta.target) : Math.max(peak('revenue'), ...['google', 'meta'].map(q => Math.max(0, ...val(q, 'spend').filter(fin)) * S.view[q].target));
      const mag = Math.pow(10, Math.floor(Math.log10((top || 1) / 4))), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k * 5 >= (top || 1) * 1.02) || 10 * mag, max = Math.ceil((top || 1) * 1.02 / step) * step;
      const tick = { color: '#9CA3AF', font: { family: 'JetBrains Mono', size: 10 } };
      charts.push(new ctx.Chart(cv, {
        data: { labels: all.map(dshort), datasets: [
          { type: 'bar', label: NAME[s] + (spend ? ' spend' : roas ? ' ROAS' : ' revenue'), data, backgroundColor: all.map((d, i) => lite[i] ? rgba(COL[s], 0.35) : COL[s]), borderColor: COL[s], borderWidth: all.map((d, i) => lite[i] ? 1 : 0), borderRadius: 4, borderSkipped: 'bottom', maxBarThickness: 18, order: 2 },
          { type: 'line', label: spend ? 'Even plan' : roas ? 'Target' : 'Needed for ' + tx(c.target), data: line, borderColor: COL.plan, borderWidth: 1.5, borderDash: spend || roas ? [6, 4] : [2, 3], stepped: spend || roas ? false : 'middle', pointRadius: !spend && line.filter(fin).length < 2 ? 3 : 0, pointBackgroundColor: COL.plan, pointHitRadius: 0, order: 1 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
          plugins: { legend: { display: false }, tooltip: { backgroundColor: '#050816', borderColor: 'rgba(42,174,224,0.5)', borderWidth: 1, padding: 10, titleFont: { family: 'Space Grotesk' }, bodyFont: { family: 'JetBrains Mono' },
            callbacks: { title: i => i.length ? dlong(all[i[0].dataIndex]) : '', label: i => i.dataset.label + ': ' + (fin(i.parsed.y) ? (roas ? x(i.parsed.y) : m$(i.parsed.y)) : 'no data'),
              afterBody: i => { if (!i.length) return []; const r = by[all[i[0].dataIndex]], o = r && r[s], out = []; if (o && k === 'rev') out.push('ROAS: ' + x(div(o.revenue, o.spend))); if (o && roas) out.push(m$(o.revenue) + ' from ' + m$(o.spend)); if (i[0] && lite[i[0].dataIndex] && o) out.push('Still filling in'); return out; } } } },
          scales: { x: { grid: { display: false }, ticks: Object.assign({ maxRotation: 0, autoSkip: true, autoSkipPadding: 14 }, tick) }, y: { min: 0, max, grid: { color: 'rgba(148,163,184,0.10)' }, ticks: Object.assign({ stepSize: step, callback: v => roas ? +v.toFixed(1) + 'x' : '$' + (v >= 1000 ? (v / 1000) + 'k' : v) }, tick) } } },
      }));
    }));
  }

  const api = { mount: mount, unmount: unmount, refresh: refresh, _state: null };
  root.DECEMBER_VIEW = api;
}(typeof self !== 'undefined' ? self : this));
