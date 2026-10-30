'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../bfcm-core.js');

// ---- the page's own parser, copied verbatim from index.html (parseCSV)
function parseCSV(text){
  const recs=[]; let rec=[], cell='', q=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){ if(q && text[i+1]==='"'){ cell+='"'; i++; } else q=!q; }
    else if(ch===',' && !q){ rec.push(cell); cell=''; }
    else if((ch==='\n'||ch==='\r') && !q){
      if(ch==='\r' && text[i+1]==='\n') i++;
      rec.push(cell); cell='';
      if(rec.length>1 || rec[0]!=='') recs.push(rec);
      rec=[];
    } else cell+=ch;
  }
  rec.push(cell);
  if(rec.length>1 || rec[0]!=='') recs.push(rec);
  return recs.map(r=>r.map(c=>String(c==null?'':c).trim()));
}

// ---- fixture builders (every cell a quoted string, like the real gviz CSV)
const HDR = C.DAILY_HEADERS;
const q = v => '"' + (v == null ? '' : String(v)) + '"';
// spec: {d, g:[spend,rev,purch], m:[spend,rev,purch], s:[storeRevCad, orders], pg, pm, ps (Pulled At)}
function dailyCsv(specs, headers) {
  const lines = [(headers || HDR).map(q).join(',')];
  for (const x of specs) {
    const g = x.g || [], m = x.m || [], s = x.s || [];
    lines.push([x.d, g[0], g[1], g[2], m[0], m[1], m[2], '', '', '', '', '', x.prov || '', s[0], s[1], x.pg, x.pm, x.ps].map(q).join(','));
  }
  return lines.join('\n');
}
const FRESH = '2026-10-16T09:03:55.690Z';
function day(d, g, m, s) { return { d, g, m, s, pg: FRESH, pm: FRESH, ps: FRESH }; }
function range(from, to) { const out = []; for (let d = from; d <= to; d = C.addDays(d, 1)) out.push(d); return out; }
const parse = specs => C.parseDaily(dailyCsv(specs), parseCSV);
const flat = (from, to, g, m, s) => range(from, to).map(d => day(d, g, m, s));
// Google 1000/day revenue 5000 (ROAS 5), Meta 200/day revenue 1000 (ROAS 5), store 3000/day, 1..15 Oct
const octSpecs = flat('2026-10-01', '2026-10-15', [1000, 5000, 10], [200, 1000, 5], [3000, 9]);
const rows = parse(octSpecs).rows;

const cfgCsv = [
  'Key,Value,Value 2', 'sale_start,2026-10-13,', 'sale_end,2026-12-06,', 'budget 2026-10,55000,60', 'budget 2026-11,,', 'budget 2026-12,20000,70',
  'target google_roas,12,', 'target meta_roas,12,', 'target mer,12,'].join('\n');
const cfgCsvJan = cfgCsv.replace('sale_end,2026-12-06,', 'sale_end,2027-01-10,');
const logHdr = 'Seq,At,Who,Key,Value,Value 2,Request ID';
const logCsv = [logHdr,
  '1,2026-10-14T01:00:00.000Z,glen@x.com,budget 2026-11,40000,50,r1',
  '2,2026-10-15T01:00:00.000Z,dan@x.com,budget 2026-11,45000,55,r2'].join('\n');
const cfg = C.resolveConfig(cfgCsv, logCsv, parseCSV);

test('DAILY_HEADERS equals the writer lib BFCM_HEADERS (dev-time cross-check)', t => {
  const lib = path.join(__dirname, '../../../clients/apollo-scooters/scripts/lib/bfcm-daily.cjs');
  if (!fs.existsSync(lib)) return t.skip('writer lib not present (page repo cloned alone)');
  assert.deepEqual(C.DAILY_HEADERS, require(lib).BFCM_HEADERS);
  assert.equal(C.DAILY_HEADERS.length, 18);
});

test('parseDaily: blank is null never 0; header mismatch -> error', () => {
  const r = parse([
    day('2026-10-01', [896.18, 5611.96, 16], [248.94, 4326.61, 12], [9585.06, 27]),
    { d: '2026-10-02', g: [100, 500, 2], m: ['', '', ''], s: ['', ''], pg: FRESH },
  ]);
  assert.equal(r.error, null);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0].google, { spend: 896.18, revenue: 5611.96, purchases: 16, pulledAt: FRESH });
  assert.equal(r.rows[0].store.revenueCad, 9585.06);
  assert.equal(r.rows[0].store.orders, 27);
  assert.equal(r.rows[1].meta, null);
  assert.equal(r.rows[1].store, null);
  assert.equal(r.rows[1].google.spend, 100);
  const bad = C.parseDaily(dailyCsv([], ['Date', 'Google Spend']), parseCSV);
  assert.deepEqual(bad.rows, []);
  assert.ok(bad.error);
  assert.ok(C.parseDaily('', parseCSV).error);
});

test('resolveConfig: defaults from config sheet, last log row per key wins', () => {
  assert.equal(cfg.saleStart, '2026-10-13');
  assert.equal(cfg.saleEnd, '2026-12-06');
  assert.deepEqual(cfg.budgets['2026-10'], { total: 55000, pct: 60 });
  assert.deepEqual(cfg.budgets['2026-11'], { total: 45000, pct: 55 });   // second log row wins
  assert.deepEqual(cfg.budgets['2026-12'], { total: 20000, pct: 70 });
  assert.deepEqual(cfg.targets, { google_roas: 12, meta_roas: 12, mer: 12 });
  assert.equal(cfg.last['budget 2026-11'].who, 'dan@x.com');
  assert.equal(cfg.last['budget 2026-11'].at, '2026-10-15T01:00:00.000Z');
  assert.equal(cfg.error, null);
  // a deleted row falls back to the previous one
  const one = C.resolveConfig(cfgCsv, logCsv.split('\n').slice(0, 2).join('\n'), parseCSV);
  assert.deepEqual(one.budgets['2026-11'], { total: 40000, pct: 50 });
  // no log rows at all: the config default (blank = null)
  const none = C.resolveConfig(cfgCsv, logHdr, parseCSV);
  assert.equal(none.budgets['2026-11'], null);
  assert.deepEqual(none.budgets['2026-10'], { total: 55000, pct: 60 });
});

test('resolveConfig: log can change targets and dates; bad header -> error and null budgets', () => {
  const log = [logHdr, '1,2026-10-14T01:00:00.000Z,g,target mer,10,,r1', '2,2026-10-14T02:00:00.000Z,g,sale_end,2026-12-10,,r2'].join('\n');
  const c = C.resolveConfig(cfgCsv, log, parseCSV);
  assert.equal(c.targets.mer, 10);
  assert.equal(c.saleEnd, '2026-12-10');
  const bad = C.resolveConfig(cfgCsv, 'Nope,Header\n1,2', parseCSV);
  assert.ok(bad.error);
  assert.equal(bad.budgets['2026-10'], null);
  const bad2 = C.resolveConfig('x,y\n1,2', logCsv, parseCSV);
  assert.ok(bad2.error);
  assert.ok(Object.values(bad2.budgets).every(v => v === null));
});

test('phases and saleMonths', () => {
  assert.deepEqual(C.phases('2026-10-13', '2026-12-06'), [
    { key: 'early', label: 'Early Access', from: '2026-10-13', to: '2026-11-25' },
    { key: 'bfcm', label: 'Black Friday + Cyber Monday', from: '2026-11-26', to: '2026-11-30' },
    { key: 'ext', label: 'Extension', from: '2026-12-01', to: '2026-12-06' }]);
  assert.deepEqual(C.saleMonths('2026-10-13', '2026-12-06'), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(C.saleMonths('2026-10-13', '2027-01-10').slice(-1), ['2027-01']);
});

test('check-deep L2: phases are clamped to the sale window and empty ones dropped', () => {
  // a sale that starts after Early Access ends: no Early Access phase, BF + CM starts on the sale's first day
  assert.deepEqual(C.phases('2026-11-27', '2026-12-06'), [
    { key: 'bfcm', label: 'Black Friday + Cyber Monday', from: '2026-11-27', to: '2026-11-30' },
    { key: 'ext', label: 'Extension', from: '2026-12-01', to: '2026-12-06' }]);
  // a sale that ends on Black Friday weekend: no Extension, BF + CM stops at the sale end
  assert.deepEqual(C.phases('2026-10-13', '2026-11-28'), [
    { key: 'early', label: 'Early Access', from: '2026-10-13', to: '2026-11-25' },
    { key: 'bfcm', label: 'Black Friday + Cyber Monday', from: '2026-11-26', to: '2026-11-28' }]);
  // every phase that is kept lies inside the window and is never inverted
  for (const [s, e] of [['2026-10-13', '2026-12-06'], ['2026-11-30', '2026-11-30'], ['2026-12-02', '2027-01-10'], ['2026-10-01', '2026-11-10']]) {
    const ps = C.phases(s, e);
    assert.ok(ps.length >= 1, s + '..' + e);
    assert.ok(ps.every(p => p.from >= s && p.to <= e && p.from <= p.to), JSON.stringify(ps));
  }
});

test('check-deep L4: resolveConfig keeps a __proto__ key as plain data (no inherited keys, no prototype change)', () => {
  const log = [logHdr, '1,2026-10-14T01:00:00.000Z,vandal,__proto__,1,2,r1', '2,2026-10-14T02:00:00.000Z,vandal,toString,1,2,r2'].join('\n');
  const c = C.resolveConfig(cfgCsv + '\n__proto__,9,9', log, parseCSV);
  assert.equal(c.error, null);
  assert.equal(Object.getPrototypeOf(c.last), null, 'last has no prototype');
  assert.ok(Object.prototype.hasOwnProperty.call(c.last, '__proto__'), 'the __proto__ row is an own entry, not a prototype swap');
  assert.equal(c.last.constructor, undefined, 'no inherited keys');
  assert.deepEqual(c.budgets['2026-10'], { total: 55000, pct: 60 });
  assert.deepEqual(c.targets, { google_roas: 12, meta_roas: 12, mer: 12 });
});

test('check-deep L6: realDate is exported (the view uses it for typed date ranges)', () => {
  assert.equal(typeof C.realDate, 'function');
  assert.equal(C.realDate('2026-10-02'), true);
  assert.equal(C.realDate('2026-02-30'), false);
  assert.equal(C.realDate('2026-10-2'), false);
});

test('REVIEW FOCUS 1: Brisbane Saturday morning is still Friday in Toronto', () => {
  assert.equal(C.torontoDate(new Date('2026-11-27T21:30:00Z')), '2026-11-27');
  // DST edge (clocks fall back 1 Nov 2026 at 06:00Z)
  assert.equal(C.torontoDate(new Date('2026-11-01T04:30:00Z')), '2026-11-01');   // 00:30 EDT
  assert.equal(C.torontoDate(new Date('2026-11-01T03:30:00Z')), '2026-10-31');   // 23:30 EDT
  const wrows = parse(flat('2026-11-20', '2026-11-27', [1, 1, 1], [1, 1, 1], [1, 1])).rows;
  const today = C.torontoDate(new Date('2026-11-27T21:30:00Z'));
  const r = C.presetRange('week', today, cfg, wrows);   // chained: the page feeds presetRange torontoDate(now)
  assert.equal(r.from, '2026-11-23');
  assert.equal(r.to, '2026-11-27');   // clamped to rows present
});

test('presetRange: sale, last7, week, oct, nov, dec, custom', () => {
  assert.deepEqual(C.presetRange('sale', '2026-10-16', cfg, rows), { from: '2026-10-13', to: '2026-10-15', label: 'Sale to date' });
  assert.deepEqual(C.presetRange('last7', '2026-10-16', cfg, rows), { from: '2026-10-09', to: '2026-10-15', label: 'Last 7 days' });
  const w = C.presetRange('week', '2026-10-16', cfg, rows);
  assert.deepEqual([w.from, w.to, w.label], ['2026-10-12', '2026-10-15', 'This week']);
  const o = C.presetRange('oct', '2026-10-16', cfg, rows);
  assert.deepEqual([o.from, o.to], ['2026-10-01', '2026-10-15']);
  const long = parse(flat('2026-10-01', '2026-12-20', [1, 1, 1], [1, 1, 1], [1, 1])).rows;
  assert.deepEqual(C.presetRange('nov', '2026-12-20', cfg, long), { from: '2026-11-01', to: '2026-11-30', label: 'November' });
  assert.deepEqual(C.presetRange('dec', '2026-12-20', cfg, long), { from: '2026-12-01', to: '2026-12-06', label: 'December' });
  assert.deepEqual(C.presetRange('sale', '2026-12-20', cfg, long), { from: '2026-10-13', to: '2026-12-06', label: 'Sale to date' });
  const c = C.presetRange('custom', '2026-10-16', cfg, rows, { from: '2026-10-13', to: '2026-10-30' });
  assert.deepEqual(c, { from: '2026-10-13', to: '2026-10-15', label: '13 Oct to 15 Oct' });
});

test('check-deep pass 2 P9: a daily answer cut short (a row with fewer cells than the header) is an error, never partial rows', () => {
  const full = dailyCsv(octSpecs.slice(0, 3));
  assert.equal(C.parseDaily(full, parseCSV).error, null);
  const cut = full.slice(0, full.length - 30);   // cut inside the last row
  const p = C.parseDaily(cut, parseCSV);
  assert.equal(p.error, 'BFCM Daily answer was cut short');
  assert.deepEqual(p.rows, []);
  assert.equal(C.parseDaily([HDR.map(q).join(','), '"2026-10-01","617.25"'].join('\n'), parseCSV).error, 'BFCM Daily answer was cut short');
  assert.equal(C.parseDaily('', parseCSV).error, 'BFCM Daily header does not match');
});

test('check-deep pass 2 L13: presetRange custom with no (or an impossible) custom range falls back to Sale to date', () => {
  const sale = C.presetRange('sale', '2026-10-16', cfg, rows);
  assert.deepEqual(C.presetRange('custom', '2026-10-16', cfg, rows, null), sale);
  assert.deepEqual(C.presetRange('custom', '2026-10-16', cfg, rows), sale);
  assert.deepEqual(C.presetRange('custom', '2026-10-16', cfg, rows, { from: '2026-02-30', to: '2026-10-14' }), sale);
  assert.deepEqual(C.presetRange('custom', '2026-10-16', cfg, rows, { from: '2026-10-13' }), sale);
});

test('a gap inside the window nulls that source, a trailing gap shortens it', () => {
  const noMeta5 = octSpecs.map(x => x.d === '2026-10-05' ? Object.assign({}, x, { m: [] }) : x);
  const r = parse(noMeta5).rows;
  const t = C.windowTotals(r, '2026-10-01', '2026-10-15');
  assert.equal(t.meta.spend, null);
  assert.equal(t.meta.roas, null);
  assert.deepEqual(t.meta.gaps, ['2026-10-05']);
  assert.equal(t.google.spend, 15000);
  assert.deepEqual(t.google.gaps, []);
  assert.equal(t.mer.value, null);   // a spend source has a gap
  const trail = parse(octSpecs.slice(0, -1)).rows;   // newest day missing
  assert.deepEqual(C.completeThrough(trail, 'google', '2026-10-01', '2026-10-15'), { through: '2026-10-14', gaps: [] });
  assert.deepEqual(C.completeThrough(r, 'meta', '2026-10-01', '2026-10-15'), { through: '2026-10-04', gaps: ['2026-10-05'] });
  assert.deepEqual(C.completeThrough(r, 'google', '2026-10-01', '2026-10-15'), { through: '2026-10-15', gaps: [] });
  assert.deepEqual(C.completeThrough([], 'google', '2026-10-01', '2026-10-15'), { through: null, gaps: [] });
});

test('windowTotals: sum over sum ROAS and MER with the earliest through', () => {
  // Meta is one day behind: its through is 14 Oct, so MER stops at 14 Oct
  const lag = octSpecs.map(x => x.d === '2026-10-15' ? Object.assign({}, x, { m: [] }) : x);
  const t = C.windowTotals(parse(lag).rows, '2026-10-13', '2026-10-15');
  assert.equal(t.google.spend, 3000);
  assert.equal(t.google.revenue, 15000);
  assert.equal(t.google.roas, 5);
  assert.equal(t.google.through, '2026-10-15');
  assert.equal(t.meta.spend, 400);
  assert.equal(t.meta.through, '2026-10-14');
  assert.equal(t.store.revenue, 9000);
  assert.equal(t.mer.through, '2026-10-14');
  assert.equal(t.mer.value, 6000 / 2400);   // store 2 days / (google 2 days + meta 2 days)
});

test('pacing lands-at = spent + avg7 x days remaining, band thresholds', () => {
  const p = C.pacing(rows, '2026-10', { total: 55000, pct: 60 }, '2026-12-06', '2026-10-16');
  assert.equal(p.status, 'running');
  assert.equal(p.google.spent, 15000);
  assert.equal(p.google.avgMtd, 1000);
  assert.equal(p.google.avg7, 1000);
  assert.equal(p.google.landsAt, 31000);   // 15000 + 1000 x 16
  assert.equal(p.google.budget, 33000);
  assert.equal(Math.round(p.google.pct * 10) / 10, 93.9);
  assert.equal(p.google.band, 'ok');
  assert.equal(p.meta.budget, 22000);
  assert.equal(p.meta.landsAt, 3000 + 200 * 16);
  assert.equal(p.meta.band, 'under');
  assert.equal(p.total.landsAt, 31000 + 6200);
  assert.equal(p.total.budget, 55000);
  assert.equal(p.total.band, 'under');   // 37200 / 55000 = 67.6
  // Google lands at 31000; pick budgets so pct is exactly on each boundary
  const band = pct => C.pacing(rows, '2026-10', { total: 31000 / pct * 100, pct: 100 }, '2026-12-06', '2026-10-16').google.band;
  assert.equal(band(89.9), 'under');
  assert.equal(band(90), 'ok');
  assert.equal(band(100), 'ok');
  assert.equal(band(100.5), 'amber');
  assert.equal(band(105), 'amber');
  assert.equal(band(105.5), 'red');
});

test('pacing: Google and Meta use their own through, Total the earlier; avg7 reaches into the prior month', () => {
  const sp = range('2026-09-20', '2026-10-15').map(d => day(d, [100, 1, 1], d <= '2026-10-14' ? [50, 1, 1] : [], [1, 1]));
  const p = C.pacing(parse(sp).rows, '2026-10', null, '2026-12-06', '2026-10-16');
  assert.equal(p.google.spent, 1500);
  assert.equal(p.meta.spent, 700);    // to 14 Oct
  assert.equal(p.total.spent, 2100);  // to 14 Oct: google 1400 + meta 700
  assert.equal(p.google.band, 'none');
  assert.equal(p.google.budget, null);
  assert.equal(p.google.pct, null);
  const early = parse(flat('2026-09-25', '2026-10-01', [100, 1, 1], [10, 1, 1], [1, 1])).rows;
  const r1 = C.pacing(early, '2026-10', null, '2026-12-06', '2026-10-02');
  assert.equal(r1.google.avg7, 100);
  assert.equal(r1.google.spent, 100);
  assert.equal(r1.google.landsAt, 100 + 100 * 30);
});

test('REVIEW FOCUS 2: a 100% Google split gives Meta a $0 budget and no band', () => {
  const p = C.pacing(rows, '2026-10', { total: 55000, pct: 100 }, '2026-12-06', '2026-10-16');
  assert.equal(p.meta.budget, 0);
  assert.notEqual(p.meta.landsAt, null);   // real data, so only the zero-budget branch can null pct
  assert.equal(p.meta.pct, null);
  assert.equal(p.meta.band, 'none');
});

test('REVIEW FOCUS 4: December before it starts, and a January extension with no budget key', () => {
  const p = C.pacing(rows, '2026-12', { total: 20000, pct: 70 }, '2026-12-06', '2026-11-20');
  assert.equal(p.status, 'not-started');
  assert.equal(p.total.avgMtd, null);
  assert.equal(p.total.landsAt, null);
  assert.deepEqual(C.saleMonths('2026-10-13', '2027-01-10').slice(-1), ['2027-01']);
  assert.equal(C.resolveConfig(cfgCsvJan, logCsv, parseCSV).budgets['2027-01'], null);
});

test('pacing: December runs to sale end; ended when through reaches month end; zero budget is none', () => {
  const dec = parse(flat('2026-11-24', '2026-12-03', [100, 1, 1], [100, 1, 1], [1, 1])).rows;
  const p = C.pacing(dec, '2026-12', { total: 2000, pct: 50 }, '2026-12-06', '2026-12-04');
  assert.equal(p.status, 'running');
  assert.equal(p.google.spent, 300);
  assert.equal(p.google.landsAt, 300 + 100 * 3);   // 4, 5, 6 Dec remain
  const full = parse(flat('2026-11-24', '2026-12-06', [100, 1, 1], [100, 1, 1], [1, 1])).rows;
  const e = C.pacing(full, '2026-12', { total: 2000, pct: 50 }, '2026-12-06', '2026-12-07');
  assert.equal(e.status, 'ended');
  assert.equal(e.google.landsAt, 600);
  const z = C.pacing(full, '2026-12', { total: 0, pct: 50 }, '2026-12-06', '2026-12-07');
  assert.equal(z.total.pct, null);
  assert.equal(z.total.band, 'none');
});

test('weekProjection: current Mon-Sun Toronto week run-rate', () => {
  const w = C.weekProjection(rows, '2026-10-15');   // Thu; week 12..18 Oct, rows to 15 Oct
  assert.equal(w.from, '2026-10-12');
  assert.equal(w.to, '2026-10-18');
  assert.equal(w.google.spent, 4000);
  assert.equal(w.google.avgMtd, 1000);
  assert.equal(w.google.landsAt, 7000);
  assert.equal(w.total.landsAt, 7000 + 1400);
  assert.equal(w.google.budget, undefined);
});

test('staleness is per source: fresh Google, 31 h old Meta', () => {
  const now = new Date('2026-10-16T10:00:00.000Z');
  const s = parse([{ d: '2026-10-15', g: [1, 1, 1], m: [1, 1, 1], s: [1, 1],
    pg: '2026-10-16T09:00:00.000Z', pm: '2026-10-15T03:00:00.000Z', ps: '2026-10-16T09:00:00.000Z' }]).rows;
  const r = C.staleness(s, now);
  assert.equal(r.google.stale, false);
  assert.equal(r.meta.stale, true);
  assert.equal(r.store.stale, false);
  assert.equal(r.meta.newest, '2026-10-15T03:00:00.000Z');
  assert.equal(C.staleness([], now).google.stale, true);
  assert.equal(C.staleness(s, new Date('2026-10-16T09:30:00.000Z'), 36).meta.stale, false);
});

test('lag tags: Google <= 2 days, Meta <= 7 days, none for the store', () => {
  const t = '2026-10-16';
  assert.equal(C.lagTag('google', '2026-10-14', t), 'may still rise');   // age 2
  assert.equal(C.lagTag('google', '2026-10-13', t), null);              // age 3
  assert.equal(C.lagTag('meta', '2026-10-09', t), 'filling in');        // age 7
  assert.equal(C.lagTag('meta', '2026-10-08', t), null);                // age 8
  assert.equal(C.lagTag('store', '2026-10-16', t), null);
});

// ---- Task 9: forecast engine
const FC_CFG = { saleStart: '2026-10-13', saleEnd: '2026-12-06', month: '2026-10', targets: { google_roas: 12, meta_roas: 12, mer: 12 } };
const fcRows = parse(flat('2026-10-01', '2026-10-19', [1000, 10000, 10], [500, 3000, 5], [12000, 9])).rows;   // 1..12 Oct pre-sale rows count toward month spend   // 7 days, through 19 Oct
// remaining = 20 Oct .. 6 Dec = 48 days
const fcVarRows = parse(range('2026-10-13', '2026-10-19').map((d, i) => day(d, [1000, 10000, 10], [500, 3000, 5], [[8200, 9300, 13100, 15400, 7700, 16900, 11250][i], 9]))).rows;

test('mulberry32: deterministic, in [0,1), differs by seed', () => {
  const a = C.mulberry32(5), b = C.mulberry32(5), c = C.mulberry32(6);
  const xs = [a(), a(), a()], ys = [b(), b(), b()];
  assert.deepEqual(xs, ys);
  xs.forEach(v => assert.ok(v >= 0 && v < 1));
  assert.notEqual(c(), xs[0]);
});

test('forecast neutral sliders reproduce the 7-day run-rate exactly', () => {
  const f = C.forecast(fcRows, FC_CFG, {});
  assert.equal(f.throughDate, '2026-10-19');
  assert.equal(f.basis.from, '2026-10-13');
  assert.equal(f.basis.to, '2026-10-19');
  assert.equal(f.basis.label, 'last 7 days, 13 Oct to 19 Oct');
  assert.equal(f.platformRevenue.google, 70000 + 10000 * 48);
  assert.equal(f.platformRevenue.meta, 21000 + 3000 * 48);
  assert.equal(f.storeRevenue.point, 84000 + 12000 * 48);
  assert.equal(f.spendCeiling, 1000);
  // sale MER = store / (realised spend + projected spend)
  assert.equal(f.saleMer.point, (84000 + 12000 * 48) / (10500 + 1500 * 48));
  // Oct (D2, whole calendar month): spent 1..19 Oct (19 days) + 12 days left
  assert.equal(f.monthSpend.google, 19000 + 1000 * 12);
  assert.equal(f.monthSpend.meta, 9500 + 500 * 12);
  assert.equal(f.monthSpend.total, f.monthSpend.google + f.monthSpend.meta);
});

test('forecast: same seed identical, other seed moves p10/p90 not point', () => {
  const a = C.forecast(fcVarRows, FC_CFG, {}, 7), b = C.forecast(fcVarRows, FC_CFG, {}, 7), c = C.forecast(fcVarRows, FC_CFG, {}, 8);
  assert.deepEqual(a.storeRevenue, b.storeRevenue);
  assert.equal(a.storeRevenue.point, c.storeRevenue.point);
  assert.ok(a.storeRevenue.p10 !== c.storeRevenue.p10 || a.storeRevenue.p90 !== c.storeRevenue.p90);
  assert.ok(a.storeRevenue.p10 < a.storeRevenue.point && a.storeRevenue.p90 > a.storeRevenue.point);
  assert.ok(a.saleMer.p10 < a.saleMer.p90);
});

test('forecast clamps sliders: spend.google 5 -> 1.0, roas 9 -> 1.5, spend -3 -> -0.5', () => {
  const hi = C.forecast(fcRows, FC_CFG, { spend: { google: 5 } });
  const one = C.forecast(fcRows, FC_CFG, { spend: { google: 1.0 } });
  assert.deepEqual(hi, one);
  const lo = C.forecast(fcRows, FC_CFG, { spend: { meta: -3 } });
  assert.equal(C.forecast(fcRows, FC_CFG, { spend: { meta: -0.5 } }).monthSpend.meta, lo.monthSpend.meta);
  assert.equal(lo.monthSpend.meta, 9500 + 250 * 12);
  const r = C.forecast(fcRows, FC_CFG, { roas: { google: 9 } });
  assert.equal(r.platformRevenue.google, 70000 + 1000 * 10 * 1.5 * 48);
  assert.equal(C.forecast(fcRows, FC_CFG, { roas: { google: 0.1 } }).platformRevenue.google, 70000 + 1000 * 10 * 0.5 * 48);
});

test('forecast REVIEW FOCUS 3: Meta spend 0 on every basis day', () => {
  const r = parse(flat('2026-10-13', '2026-10-19', [1000, 10000, 10], [0, 0, 0], [12000, 9])).rows;
  const f = C.forecast(r, FC_CFG, {});
  assert.equal(f.platformRevenue.meta, null);
  assert.ok(Number.isFinite(f.storeRevenue.point));
  assert.ok(f.storeRevenue.point > 84000);
  assert.equal(f.storeRevenue.point, 84000 + 12000 * 48);   // baseMer 12 x google 1000 x m 1
});

test('forecast: basis windows, young sale, and not-enough-data', () => {
  const long = parse(flat('2026-10-13', '2026-10-30', [1000, 10000, 10], [500, 3000, 5], [12000, 9])).rows;
  const l7 = C.forecast(long, FC_CFG, { basis: 'last7' }), l14 = C.forecast(long, FC_CFG, { basis: 'last14' }), s = C.forecast(long, FC_CFG, { basis: 'sale' });
  assert.equal(l7.basis.from, '2026-10-24');
  assert.equal(l14.basis.from, '2026-10-17');
  assert.equal(s.basis.from, '2026-10-13');
  const young = C.forecast(fcRows, FC_CFG, { basis: 'last14' });
  assert.equal(young.basis.from, '2026-10-13');
  const none = C.forecast([], FC_CFG, {});
  assert.equal(none.throughDate, null);
  assert.equal(none.storeRevenue.point, null);
  assert.equal(none.spendCeiling, null);
  assert.equal(none.platformRevenue.google, null);
  assert.match(none.basis.label, /Not enough data yet/);
  const noStore = parse(flat('2026-10-13', '2026-10-19', [1000, 10000, 10], [500, 3000, 5], [])).rows;
  assert.equal(C.forecast(noStore, FC_CFG, {}).storeRevenue.point, null);
});

test('forecast: no NaN or Infinity anywhere, month not started', () => {
  const z = parse(flat('2026-10-13', '2026-10-19', [0, 0, 0], [0, 0, 0], [0, 0])).rows;
  const f = C.forecast(z, FC_CFG, {});
  assert.doesNotMatch(JSON.stringify(f).replace(/null/g, ''), /NaN|Infinity/);
  (function walk(o) { Object.keys(o).forEach(k => { const v = o[k]; if (typeof v === 'number') assert.ok(Number.isFinite(v), k); else if (v && typeof v === 'object') walk(v); }); })(f);
  const nov = C.forecast(fcRows, Object.assign({}, FC_CFG, { month: '2026-11' }), {});
  assert.equal(nov.monthSpend.google, 1000 * 30);
  const dec = C.forecast(fcRows, Object.assign({}, FC_CFG, { month: '2026-12' }), {});
  assert.equal(dec.monthSpend.google, 1000 * 6);
});

test('forecast monthSpend: pre-sale days counted, gap = null, stops at month end', () => {
  const f = C.forecast(fcRows, FC_CFG, {});
  assert.equal(f.monthSpend.google, 19000 + 12000);
  // missing 5 Oct -> null, not a partial sum
  const gap = parse(flat('2026-10-01', '2026-10-19', [1000, 10000, 10], [500, 3000, 5], [12000, 9]).filter(x => x.d !== '2026-10-05')).rows;
  assert.equal(C.forecast(gap, FC_CFG, {}).monthSpend.google, null);
  // through past the October end: only October spend, no projected term
  const long = parse(flat('2026-10-01', '2026-11-05', [1000, 10000, 10], [500, 3000, 5], [12000, 9])).rows;
  const o = C.forecast(long, FC_CFG, {});
  assert.equal(o.throughDate, '2026-11-05');
  assert.equal(o.monthSpend.google, 31000);
  assert.equal(o.monthSpend.meta, 15500);
});

test('final fix M1: impossible sale dates set an error and fall back to the default dates (never an empty month list)', () => {
  const ERR = 'Sale dates in the settings are not valid';
  const withDates = (end, start) => C.resolveConfig(cfgCsv.replace('sale_end,2026-12-06,', 'sale_end,' + end + ',')
    .replace('sale_start,2026-10-13,', 'sale_start,' + (start == null ? '2026-10-13' : start) + ','), logCsv, parseCSV);
  // end before start, not a real day, month 13, after 31 Jan 2027, not zero-padded, a start that is not a real day
  for (const [end, start] of [['2026-10-01'], ['2026-02-30'], ['2026-13-01'], ['2027-02-01'], ['2026-12-6'], ['2026-12-06', '2026-11-31']]) {
    const c = withDates(end, start), at = end + ' / ' + start;
    assert.equal(c.error, ERR, at);
    assert.equal(c.saleStart, '2026-10-13', at);
    assert.equal(c.saleEnd, '2026-12-06', at);
    assert.deepEqual(C.saleMonths(c.saleStart, c.saleEnd), ['2026-10', '2026-11', '2026-12'], at);
    assert.ok(Object.values(c.budgets).every(v => v === null), at);   // no guessed budget, as for any unreadable setting
    assert.deepEqual(c.targets, { google_roas: 12, meta_roas: 12, mer: 12 }, at);
  }
  // the same through the log (the page's save path)
  assert.equal(C.resolveConfig(cfgCsv, [logHdr, '1,2026-10-14T01:00:00.000Z,g,sale_end,2026-10-05,,r1'].join('\n'), parseCSV).error, ERR);
  // fine: end on the start day, end on 31 Jan 2027, a blank cell (= not set, the default, no error)
  assert.equal(withDates('2026-10-13').error, null);
  assert.equal(withDates('2026-10-13').saleEnd, '2026-10-13');
  assert.equal(withDates('2027-01-31').error, null);
  assert.equal(withDates('2027-01-31').saleEnd, '2027-01-31');
  assert.equal(withDates('').error, null);
  assert.equal(withDates('').saleEnd, '2026-12-06');
});

test('final fix M2: torontoDate reads formatToParts, whatever shape format() returns', () => {
  const Real = Intl.DateTimeFormat;
  // older ICU builds format en-CA as MM/DD/YYYY: a format() that returns any other shape must not matter
  Intl.DateTimeFormat = function (loc, opts) {
    const f = new Real(loc, opts);
    return { format: () => '10/17/2026', formatToParts: d => f.formatToParts(d), resolvedOptions: () => f.resolvedOptions() };
  };
  try {
    assert.equal(C.torontoDate(new Date('2026-11-27T21:30:00Z')), '2026-11-27');
    assert.equal(C.torontoDate(new Date('2026-11-01T04:30:00Z')), '2026-11-01');   // DST edge: 00:30 EDT
    assert.equal(C.torontoDate(new Date('2026-11-01T03:30:00Z')), '2026-10-31');   // 23:30 EDT
    assert.equal(C.torontoDate(new Date('2027-01-01T04:59:00Z')), '2026-12-31');   // year turns in Toronto at 05:00Z
  } finally { Intl.DateTimeFormat = Real; }
});

// ---------------------------------------------------------------- v4.1 BFCM Store Daily (store pacing card)
const SH = C.STORE_HEADERS;
// one store-day as {header name: cell}; extra overrides any cell by its header name
function srow(date, store, spend, value, extra) {
  const mixed = store === 'Mixed';
  return Object.assign({
    Date: date, Store: store, 'Google Spend': (spend * 0.7).toFixed(2), 'Google Value': (value * 0.7).toFixed(2), 'Google Purchases': 2,
    'Meta Spend': (spend * 0.3).toFixed(2), 'Meta Value': (value * 0.3).toFixed(2), 'Meta Purchases': 1,
    'Total Spend': spend.toFixed(2), 'Total Value': value.toFixed(2), ROAS: spend ? (value / spend).toFixed(2) : '',
    'Target ROAS': mixed ? '' : '10.00', 'Under Target': mixed ? '' : (spend && value / spend < 10 ? 'TRUE' : 'FALSE'),
    'Days Under In A Row': mixed ? '' : '0', Flag: '', 'Pulled At': FRESH,
  }, extra || {});
}
const storeCsv = (rowsIn, headers) => [(headers || SH).map(q).join(',')].concat(rowsIn.map(o => (headers || SH).map(n => q(o[n])).join(','))).join('\n');
const parseStore = (rowsIn, headers) => C.parseStoreDaily(storeCsv(rowsIn, headers), parseCSV);
// 10 days (21..30 Oct) x 4 stores: USA 700 @ 15x, CAN 250 @ 11x then the last 3 days @ 9x (streak 3, flagged), AUS 90 @ 8x
// on even days and 10x on odd days, Mixed 100 @ 6x
function tenDays() {
  const out = [];
  for (const d of range('2026-10-21', '2026-10-30')) {
    const late = d >= '2026-10-28', odd = +d.slice(8) % 2 === 1;
    out.push(srow(d, 'USA', 700, 10500));
    out.push(srow(d, 'CAN', 250, late ? 2250 : 2750, late ? { 'Days Under In A Row': String(+d.slice(8) - 27), Flag: d === '2026-10-30' ? 'HOLD SCALING' : '' } : {}));
    out.push(srow(d, 'AUS', 90, odd ? 900 : 720, { 'Days Under In A Row': odd ? '0' : '1' }));
    out.push(srow(d, 'Mixed', 100, 600));
  }
  return out;
}

test('STORE_HEADERS is the 16-column A:P contract; STORES is the card order', () => {
  assert.deepEqual(SH, ['Date', 'Store', 'Google Spend', 'Google Value', 'Google Purchases', 'Meta Spend', 'Meta Value', 'Meta Purchases',
    'Total Spend', 'Total Value', 'ROAS', 'Target ROAS', 'Under Target', 'Days Under In A Row', 'Flag', 'Pulled At']);
  assert.equal(SH.length, 16);
  assert.deepEqual(C.STORES, ['USA', 'CAN', 'AUS', 'Mixed']);
  assert.equal(C.HOLD_FLAG, 'HOLD SCALING');
});

test('STORE_HEADERS equals the store writer lib header list (dev-time cross-check, skipped until the writer exists)', t => {
  const dir = path.join(__dirname, '../../../clients/apollo-scooters/scripts/lib');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /store/i.test(f) && /\.cjs$/.test(f) && !/\.test\.cjs$/.test(f)) : [];
  let found = null;
  for (const f of files) {
    let lib = null;
    try { lib = require(path.join(dir, f)); } catch (e) { continue; }
    for (const v of Object.values(lib || {})) if (Array.isArray(v) && v[0] === 'Date' && v[1] === 'Store') found = v;
  }
  if (!found) return t.skip('store writer lib not present yet (or it exports no Date, Store, ... header list)');
  assert.deepEqual(SH, found);
});

test('parseStoreDaily: reads by header name, so reordered columns and an extra column give the same rows', () => {
  const base = parseStore(tenDays());
  assert.equal(base.error, null);
  assert.equal(base.rows.length, 40);
  const shuffled = SH.slice().reverse();
  shuffled.splice(5, 0, 'Notes');
  const moved = parseStore(tenDays().map(o => Object.assign({ Notes: 'checked, ok' }, o)), shuffled);
  assert.equal(moved.error, null);
  assert.deepEqual(moved.rows, base.rows);
  // header cells are matched without regard to case or extra spaces
  const loose = SH.map(h => '  ' + h.toUpperCase().replace(/ /g, '  ') + ' ');
  const lr = C.parseStoreDaily(storeCsv([]).replace(/^.*$/m, loose.map(q).join(',')) + '\n' + storeCsv(tenDays()).split('\n').slice(1).join('\n'), parseCSV);
  assert.equal(lr.error, null);
  assert.deepEqual(lr.rows, base.rows);
  // sorted by date, then USA, CAN, AUS, Mixed
  assert.deepEqual(base.rows.slice(0, 4).map(r => r.date + ' ' + r.store), ['2026-10-21 USA', '2026-10-21 CAN', '2026-10-21 AUS', '2026-10-21 Mixed']);
  assert.deepEqual(base.rows[0].google, { spend: 490, value: 7350, purchases: 2 });
  assert.equal(base.rows[0].pulledAt, FRESH);
});

test('parseStoreDaily: a missing tab, an empty tab, a bad header or a cut answer fail soft (no rows, an error, never a throw)', () => {
  const fails = (text, why, pc) => {
    let r;
    assert.doesNotThrow(() => { r = C.parseStoreDaily(text, pc === undefined ? parseCSV : pc); }, why);
    assert.deepEqual(r.rows, [], why);
    assert.ok(typeof r.error === 'string' && r.error.length > 0, why);
  };
  // gviz answers a tab that does not exist with the FIRST sheet: the weekly Sheet1 header must never be read as store rows
  fails('"Week","Date Range","ALL Spend","ALL Revenue"\n"1","05/28/2025 - 06/03/2025","100","500"\n', 'missing tab (gviz falls back to Sheet1)');
  fails('', 'empty answer'); fails('   \n', 'blank answer'); fails(null, 'null'); fails(undefined, 'undefined'); fails(42, 'a number');
  fails('<html><body>Google error</body></html>', 'an HTML error page');
  fails(storeCsv(tenDays(), SH.map(h => h === 'Total Value' ? 'Total Revenue' : h)), 'one header renamed');
  fails(storeCsv(tenDays(), SH.filter(h => h !== 'Flag')), 'one header missing');
  fails(storeCsv(tenDays(), SH.concat(['Store'])), 'a required header twice');
  fails(storeCsv(tenDays()) + '\n"2026-10-31","USA","1"', 'a record cut short');
  fails(storeCsv(tenDays()), 'parseCSV throws', () => { throw new Error('boom'); });
  fails(storeCsv(tenDays()), 'parseCSV not given', null);
  // the tab exists with only its header: no rows and no error (the card then says "no data yet" from the empty rows)
  assert.deepEqual(C.parseStoreDaily(storeCsv([]), parseCSV), { rows: [], error: null });
  assert.equal(C.storeSummary([], 7), null);
  assert.equal(C.storeSummary(null), null);
});

test('parseStoreDaily: ROAS blank on 0 spend; Mixed never has a target; junk rows skipped; names and flags read loosely', () => {
  const r = parseStore([
    srow('2026-10-29', 'USA', 0, 0, { ROAS: '5.00' }),                               // no spend: ROAS null whatever the cell says
    srow('2026-10-29', 'CAN', 200, 1800, { ROAS: '' }),                               // spend but a blank cell: value / spend
    srow('2026-10-29', 'AUS', 100, 950, { 'Total Spend': '$1,000.00', 'Total Value': '$9,500.00', ROAS: '9.50', 'Under Target': 'true', Flag: ' hold scaling ' }),
    srow('2026-10-29', 'Mixed', 100, 600, { 'Target ROAS': '9.00', 'Under Target': 'TRUE', 'Days Under In A Row': '4', Flag: 'HOLD SCALING' }),
    srow('2026-10-29', 'EU', 50, 300),                                                // a store the card does not know
    srow('Total', 'USA', 50, 300), srow('10/29/2026', 'USA', 50, 300), srow('2026-02-30', 'USA', 50, 300),   // not a real ISO day
    srow('2026-10-30', ' usa ', 300, 3000), srow('2026-10-30', 'mixed', 10, 0),
    srow('2026-10-30', 'CAN', 1, 1), srow('2026-10-30', 'CAN', 250, 2500),            // the same store-day twice: the last wins
  ]);
  assert.equal(r.error, null);
  const at = (d, s) => r.rows.find(x => x.date === d && x.store === s);
  assert.equal(r.rows.length, 7);
  assert.equal(at('2026-10-29', 'USA').roas, null);
  assert.equal(at('2026-10-29', 'USA').spend, 0);
  assert.equal(at('2026-10-29', 'CAN').roas, 9);
  const aus = at('2026-10-29', 'AUS');
  assert.equal(aus.spend, 1000); assert.equal(aus.value, 9500); assert.equal(aus.roas, 9.5);
  assert.equal(aus.under, true); assert.equal(aus.flag, true); assert.equal(aus.target, 10);
  const mix = at('2026-10-29', 'Mixed');
  assert.equal(mix.mixed, true);
  assert.equal(mix.target, null); assert.equal(mix.under, null); assert.equal(mix.streak, null); assert.equal(mix.flag, false);
  assert.equal(mix.roas, 6);
  assert.ok(at('2026-10-30', 'USA') && at('2026-10-30', 'Mixed'));
  assert.equal(at('2026-10-30', 'CAN').spend, 250);
  assert.ok(!r.rows.some(x => x.store === 'EU'));
});

test('storeSummary: last 7 complete days per store, totals, days under, streak + flag from the newest day', () => {
  const s = C.storeSummary(parseStore(tenDays()).rows, 7);
  assert.equal(s.from, '2026-10-24'); assert.equal(s.to, '2026-10-30'); assert.equal(s.n, 7);
  assert.deepEqual(s.days, range('2026-10-24', '2026-10-30'));
  assert.deepEqual(s.stores.map(x => x.store), ['USA', 'CAN', 'AUS', 'Mixed']);
  const [usa, can, aus, mix] = s.stores;
  assert.equal(usa.spend, 4900); assert.equal(usa.value, 73500); assert.equal(usa.roas, 15);
  assert.equal(usa.target, 10); assert.equal(usa.underDays, 0); assert.equal(usa.judgedDays, 7); assert.equal(usa.streak, 0); assert.equal(usa.flag, false);
  assert.ok(usa.days.every(d => d.state === 'over'));
  // CAN: 24..27 Oct at 11x, 28..30 Oct at 9x -> 3 under, streak 3, flagged on the newest day
  assert.equal(can.spend, 1750); assert.equal(can.value, 4 * 2750 + 3 * 2250); assert.ok(Math.abs(can.roas - 17750 / 1750) < 1e-9);
  assert.equal(can.underDays, 3); assert.equal(can.streak, 3); assert.equal(can.flag, true);
  assert.deepEqual(can.days.map(d => d.state), ['over', 'over', 'over', 'over', 'under', 'under', 'under']);
  assert.equal(aus.underDays, 4);   // 24, 26, 28, 30 Oct (even days at 8x)
  assert.equal(aus.streak, 1);      // the sheet's own count on the newest day (30 Oct) is used as written
  assert.equal(aus.flag, false);
  // Mixed: no target, no days judged, no streak, never flagged
  assert.equal(mix.target, null); assert.equal(mix.underDays, null); assert.equal(mix.judgedDays, null);
  assert.equal(mix.streak, null); assert.equal(mix.flag, false);
  assert.ok(mix.days.every(d => d.state === 'none'));
  assert.equal(mix.spend, 700); assert.equal(mix.roas, 6);
  // all stores, Mixed included
  assert.equal(s.total.spend, 4900 + 1750 + 630 + 700);
  assert.equal(s.total.value, 73500 + 17750 + (4 * 720 + 3 * 900) + 4200);
  assert.ok(Math.abs(s.total.roas - s.total.value / s.total.spend) < 1e-9);
  assert.deepEqual(s.holds, ['CAN']);
  assert.equal(s.pulledAt, FRESH);
  // the window follows nDays
  const s3 = C.storeSummary(parseStore(tenDays()).rows, 3);
  assert.equal(s3.from, '2026-10-28'); assert.equal(s3.n, 3); assert.equal(s3.stores[1].underDays, 3);
  assert.equal(C.storeSummary(parseStore(tenDays()).rows).n, 7);   // default 7
});

test('storeSummary: a flag on an older day is not the newest day\'s flag; the newest day decides', () => {
  const rowsIn = tenDays().map(o => o.Store === 'CAN' && o.Date === '2026-10-30' ? srow('2026-10-30', 'CAN', 250, 2750) : o);
  const s = C.storeSummary(parseStore(rowsIn).rows, 7);
  assert.equal(s.stores[1].flag, false);
  assert.equal(s.stores[1].streak, 0);
  assert.deepEqual(s.holds, []);
});

test('storeSummary: a missing day makes that store total (and the all-store total) null, never a partial sum', () => {
  const rowsIn = tenDays().filter(o => !(o.Store === 'AUS' && o.Date === '2026-10-27'));
  const s = C.storeSummary(parseStore(rowsIn).rows, 7);
  const aus = s.stores[2];
  assert.equal(aus.spend, null); assert.equal(aus.value, null); assert.equal(aus.roas, null);
  assert.deepEqual(aus.gaps, ['2026-10-27']);
  assert.equal(aus.days[3].state, 'gap');
  assert.equal(s.total.spend, null); assert.equal(s.total.roas, null);
  assert.deepEqual(s.total.gaps, ['2026-10-27']);
  assert.equal(s.stores[0].spend, 4900);   // the other stores still add up
  // a store missing on the newest day: its flag and streak come from its own newest row, and the day is a gap
  const late = C.storeSummary(parseStore(tenDays().filter(o => !(o.Store === 'CAN' && o.Date === '2026-10-30'))).rows, 7);
  assert.equal(late.stores[1].latest, '2026-10-29'); assert.equal(late.stores[1].streak, 2); assert.equal(late.stores[1].flag, false);
  assert.deepEqual(late.stores[1].gaps, ['2026-10-30']);
});

test('storeSummary: blank streak and Under Target cells fall back to the figures; a 0-spend day is not judged', () => {
  const blank = tenDays().map(o => Object.assign({}, o, o.Store === 'Mixed' ? {} : { 'Under Target': '', 'Days Under In A Row': '', Flag: '' }));
  const s = C.storeSummary(parseStore(blank).rows, 7);
  assert.equal(s.stores[1].streak, 3);        // counted back: 30, 29, 28 Oct under (9x < 10x), 27 Oct not
  assert.equal(s.stores[1].underDays, 3);
  assert.equal(s.stores[1].flag, false);      // the flag is the sheet's call (Maria's rule is applied by the writer)
  assert.equal(s.stores[0].streak, 0);
  // a whole window with no spend: ROAS null, nothing judged
  const zero = range('2026-10-24', '2026-10-30').map(d => srow(d, 'AUS', 0, 0, { 'Under Target': '' }));
  const z = C.storeSummary(parseStore(zero).rows, 7).stores[2];
  assert.equal(z.spend, 0); assert.equal(z.roas, null); assert.equal(z.judgedDays, 0); assert.equal(z.underDays, 0);
  assert.ok(z.days.every(d => d.state === 'none' && d.roas === null));
});

test('storeSummary: fewer days than N clip the window to the first day of the tab', () => {
  const s = C.storeSummary(parseStore(tenDays().filter(o => o.Date >= '2026-10-29')).rows, 7);
  assert.equal(s.from, '2026-10-29'); assert.equal(s.to, '2026-10-30'); assert.equal(s.n, 2);
  assert.equal(s.stores[0].spend, 1400); assert.deepEqual(s.stores[0].gaps, []);
});

// ---- check-deep fixes (v4.1): PROVISIONAL days (D1), rows on or after Toronto today (D8), staleness (D4)
// Contract change: the newest 2 complete days are PROVISIONAL (Google keeps adding sales for ~2 days). On those USA / CAN /
// AUS rows Under Target = PROVISIONAL and Days Under In A Row + Flag are carried from the last settled day; Mixed unchanged.
// provDays: 21..30 Oct, 29 + 30 Oct provisional. CAN under from 26 Oct (streak 1, 2, 3 + flag on 28 Oct, carried to 29 + 30);
// AUS under on 28 Oct only (streak 1, carried); USA always over; Mixed 6x.
function provDays(extra) {
  const out = [], P = (streak, flag) => ({ 'Under Target': 'PROVISIONAL', 'Days Under In A Row': String(streak), Flag: flag ? 'HOLD SCALING' : '' });
  for (const d of range('2026-10-21', '2026-10-30')) {
    const prov = d >= '2026-10-29', day = +d.slice(8), canUnder = day >= 26;
    out.push(srow(d, 'USA', 700, 10500, Object.assign(prov ? P(0) : {}, extra)));
    out.push(srow(d, 'CAN', 250, canUnder ? 2250 : 2750, Object.assign(prov ? P(3, true) : canUnder ? { 'Days Under In A Row': String(day - 25), Flag: day >= 28 ? 'HOLD SCALING' : '' } : {}, extra)));
    out.push(srow(d, 'AUS', 90, day === 28 || prov ? 720 : 900, Object.assign(prov ? P(1) : day === 28 ? { 'Days Under In A Row': '1' } : {}, extra)));
    out.push(srow(d, 'Mixed', 100, 600, extra && extra['Pulled At'] ? { 'Pulled At': extra['Pulled At'] } : {}));
  }
  return out;
}

test('D1 parseStoreDaily: Under Target PROVISIONAL is a provisional day (not under, not over); streak and flag kept as carried', () => {
  const r = parseStore(provDays()).rows, at = (d, s) => r.find(x => x.date === d && x.store === s);
  const can = at('2026-10-30', 'CAN');
  assert.equal(can.provisional, true); assert.equal(can.under, null); assert.equal(can.streak, 3); assert.equal(can.flag, true);
  assert.equal(at('2026-10-28', 'CAN').provisional, false); assert.equal(at('2026-10-28', 'CAN').under, true);
  assert.equal(at('2026-10-30', 'Mixed').provisional, false);   // Mixed rows are unchanged by the contract
  const lower = parseStore([srow('2026-10-30', 'USA', 700, 10500, { 'Under Target': ' provisional ' })]).rows[0];
  assert.equal(lower.provisional, true); assert.equal(lower.under, null);
});

test('D1 storeSummary: provisional days have their own state, count in the 7-day totals, never count as under or judged', () => {
  const s = C.storeSummary(parseStore(provDays()).rows, 7);
  assert.deepEqual(s.provisional, ['2026-10-29', '2026-10-30']);
  const [usa, can, aus, mix] = s.stores;
  assert.deepEqual(usa.days.map(d => d.state), ['over', 'over', 'over', 'over', 'over', 'provisional', 'provisional']);
  assert.equal(usa.judgedDays, 5); assert.equal(usa.underDays, 0); assert.equal(usa.streak, 0); assert.equal(usa.flag, false);
  assert.equal(usa.spend, 4900); assert.equal(usa.value, 73500);   // the provisional days are in the totals
  assert.deepEqual(can.days.map(d => d.state), ['over', 'over', 'under', 'under', 'under', 'provisional', 'provisional']);
  assert.equal(can.underDays, 3); assert.equal(can.judgedDays, 5); assert.equal(can.streak, 3); assert.equal(can.flag, true);
  assert.equal(can.spend, 1750); assert.equal(can.value, 2 * 2750 + 5 * 2250);
  assert.equal(aus.underDays, 1); assert.equal(aus.streak, 1); assert.equal(aus.flag, false);
  assert.equal(aus.value, 4 * 900 + 3 * 720);
  // Mixed: no target, but its newest 2 days are still coming in like every store's
  assert.deepEqual(mix.days.map(d => d.state), ['none', 'none', 'none', 'none', 'none', 'provisional', 'provisional']);
  assert.equal(mix.underDays, null); assert.equal(mix.flag, false);
  assert.deepEqual(s.holds, ['CAN']);
  // no provisional rows (a sheet from before the contract change): nothing is provisional
  assert.deepEqual(C.storeSummary(parseStore(tenDays()).rows, 7).provisional, []);
});

test('D1 storeSummary: with blank streak cells the count starts at the newest SETTLED day, never a provisional one', () => {
  const blank = provDays().map(o => o.Store === 'Mixed' ? o : Object.assign({}, o, { 'Days Under In A Row': '', Flag: '' }));
  const s = C.storeSummary(parseStore(blank).rows, 7);
  assert.equal(s.stores[1].streak, 3);   // 28, 27, 26 Oct
  assert.equal(s.stores[2].streak, 1);   // 28 Oct
  assert.equal(s.stores[0].streak, 0);
});

test('D8 storeSummary: rows dated on or after Toronto today are ignored (a hand-typed future row never blanks the totals)', () => {
  const clean = C.storeSummary(parseStore(provDays()).rows, 7, '2026-10-31');
  const fut = provDays().concat([srow('2026-11-05', 'USA', 50, 300), srow('2026-10-31', 'CAN', 50, 300)]);
  assert.deepEqual(C.storeSummary(parseStore(fut).rows, 7, '2026-10-31'), clean);
  assert.equal(clean.to, '2026-10-30'); assert.equal(clean.stores[0].spend, 4900);
  assert.equal(C.storeSummary(parseStore([srow('2026-10-31', 'USA', 1, 1)]).rows, 7, '2026-10-31'), null);   // nothing before today
  assert.equal(C.storeSummary(parseStore(fut).rows, 7).to, '2026-11-05');   // why the view passes today: without it the window moves
});

test('D4 storeStaleness: newest day older than Toronto today minus 2, or the newest pull over 30 h old', () => {
  const sum = C.storeSummary(parseStore(provDays({ 'Pulled At': '2026-10-31T10:00:00.000Z' })).rows, 7);
  assert.equal(sum.pulledAt, '2026-10-31T10:00:00.000Z');
  const st = (today, now) => C.storeStaleness(sum, today, new Date(now));
  assert.deepEqual(st('2026-10-31', '2026-10-31T20:00:00.000Z'), { stale: false, oldDay: false, oldPull: false, newest: '2026-10-30', pulledAt: '2026-10-31T10:00:00.000Z' });
  assert.equal(st('2026-11-01', '2026-11-01T16:00:00.000Z').stale, false);   // exactly 30 h, newest day = today - 2: still fine
  const pull = st('2026-11-01', '2026-11-01T16:00:01.000Z');
  assert.equal(pull.stale, true); assert.equal(pull.oldPull, true); assert.equal(pull.oldDay, false);
  const day = st('2026-11-02', '2026-10-31T20:00:00.000Z');
  assert.equal(day.stale, true); assert.equal(day.oldDay, true); assert.equal(day.oldPull, false);
  const noPull = C.storeSummary(parseStore(provDays({ 'Pulled At': '' })).rows, 7);
  assert.equal(C.storeStaleness(noPull, '2026-10-31', new Date('2026-10-31T12:00:00Z')).stale, true);   // unknown age is not fresh
  assert.equal(C.storeStaleness(null, '2026-10-31', new Date()), null);
});

// ---- check-deep pass 2 (v4.1): settled-only verdict (P1), WATCH (P2), sale-end staleness (P8), a future Pulled At (P10)
test('P1 storeSummary: settled totals and ROAS use the settled days only (the verdict); the 7-day totals keep every day', () => {
  const s = C.storeSummary(parseStore(provDays()).rows, 7);
  const [usa, can, aus, mix] = s.stores;
  assert.equal(usa.settledDays, 5); assert.equal(usa.settledSpend, 3500); assert.equal(usa.settledValue, 52500); assert.equal(usa.settledRoas, 15);
  assert.equal(can.settledSpend, 1250); assert.equal(can.settledValue, 2 * 2750 + 3 * 2250); assert.ok(Math.abs(can.settledRoas - 9.8) < 1e-9);
  assert.equal(aus.settledValue, 4 * 900 + 720); assert.ok(Math.abs(aus.settledRoas - 9.6) < 1e-9);
  assert.equal(mix.settledDays, 5); assert.equal(mix.settledRoas, 6);
  assert.equal(can.spend, 1750);   // the 7-day total still has every day
  // a store over target on its settled days whose 2 newest (still filling) days read low: the 7-day total dips under target,
  // the settled verdict stays over (the provisional days read 2% to 7% low and must never turn a store red)
  const dip = provDays().map(o => o.Store !== 'USA' ? o : srow(o.Date, 'USA', 700, o.Date >= '2026-10-29' ? 5600 : 7140, o.Date >= '2026-10-29' ? { 'Under Target': 'PROVISIONAL' } : {}));
  const u = C.storeSummary(parseStore(dip).rows, 7).stores[0];
  assert.ok(u.roas < 10 && Math.abs(u.settledRoas - 10.2) < 1e-9, u.roas + ' / ' + u.settledRoas);
  // no provisional days: settled = the whole window
  const t = C.storeSummary(parseStore(tenDays()).rows, 7).stores[1];
  assert.equal(t.settledDays, 7); assert.equal(t.settledSpend, t.spend); assert.equal(t.settledRoas, t.roas);
  // a settled day missing: settled totals null (never a partial sum), like the 7-day totals
  const gap = C.storeSummary(parseStore(provDays().filter(o => !(o.Store === 'CAN' && o.Date === '2026-10-26'))).rows, 7).stores[1];
  assert.equal(gap.settledSpend, null); assert.equal(gap.settledRoas, null);
});

test('P2 storeSummary: WATCH = no flag, and the settled streak plus the provisional days under target in a row reach 3', () => {
  const s = C.storeSummary(parseStore(provDays()).rows, 7);
  // AUS: 1 settled day under (28 Oct) + both provisional days at 8x (under 10x) = 3 days in a row counting the 2 still coming in
  assert.deepEqual(s.stores[2].watch, { n: 3, prov: 2 });
  assert.equal(s.stores[1].watch, null);   // CAN is already held: never both
  assert.equal(s.stores[0].watch, null);   // USA provisional days over target
  assert.equal(s.stores[3].watch, null);   // Mixed has no target
  const ausWith = (d29, d30, streak) => {
    const rowsIn = provDays().map(o => {
      if (o.Store !== 'AUS') return o;
      if (o.Date === '2026-10-29') return srow(o.Date, 'AUS', 90, d29, { 'Under Target': 'PROVISIONAL', 'Days Under In A Row': String(streak) });
      if (o.Date === '2026-10-30') return srow(o.Date, 'AUS', d30 === 0 ? 0 : 90, d30, { 'Under Target': 'PROVISIONAL', 'Days Under In A Row': String(streak) });
      if (o.Date === '2026-10-28') return srow(o.Date, 'AUS', 90, streak ? 720 : 900, { 'Days Under In A Row': String(streak) });
      return o;
    });
    return C.storeSummary(parseStore(rowsIn).rows, 7).stores[2].watch;
  };
  assert.equal(ausWith(720, 900, 1), null);    // the newest day is over target: the run ends
  assert.equal(ausWith(900, 720, 1), null);    // only the newest day under: 1 in a row
  assert.equal(ausWith(720, 720, 0), null);    // 2 provisional days under and no settled streak: 2
  assert.equal(ausWith(720, 0, 1), null);      // no spend on the newest day: not under
  assert.deepEqual(ausWith(720, 720, 2), { n: 4, prov: 2 });
});

test('P8 storeStaleness: the newest day is compared with the earlier of Toronto today minus 2 and the sale end', () => {
  const dec = range('2026-11-30', '2026-12-06').map(d => srow(d, 'USA', 700, 10500, { 'Pulled At': '2026-12-10T09:00:00.000Z' }));
  const sum = C.storeSummary(parseStore(dec).rows, 7);
  const now = new Date('2026-12-10T17:00:00.000Z');
  assert.equal(C.storeStaleness(sum, '2026-12-10', now, 30, '2026-12-06').stale, false);   // the writer stops at the sale end
  assert.equal(C.storeStaleness(sum, '2026-12-10', now).oldDay, true);                      // without the sale end it would warn
  const short = C.storeSummary(parseStore(dec.filter(o => o.Date <= '2026-12-05')).rows, 7);
  assert.equal(C.storeStaleness(short, '2026-12-10', now, 30, '2026-12-06').oldDay, true);   // a day short of the sale end still warns
});

test('P10 storeStaleness: a Pulled At later than now is ignored (it can never make the tab look fresh)', () => {
  const mixedPulls = provDays({ 'Pulled At': '2026-10-31T10:00:00.000Z' }).map(o => o.Store === 'CAN' ? Object.assign({}, o, { 'Pulled At': '2027-01-01T00:00:00.000Z' }) : o);
  const sum = C.storeSummary(parseStore(mixedPulls).rows, 7);
  const st = C.storeStaleness(sum, '2026-10-31', new Date('2026-10-31T20:00:00.000Z'));
  assert.equal(st.pulledAt, '2026-10-31T10:00:00.000Z'); assert.equal(st.stale, false);
  assert.equal(C.storeStaleness(sum, '2026-11-01', new Date('2026-11-01T17:00:00.000Z')).stale, true);   // 31 h after the real pull
  const allFuture = C.storeSummary(parseStore(provDays({ 'Pulled At': '2027-01-01T00:00:00.000Z' })).rows, 7);
  const f = C.storeStaleness(allFuture, '2026-10-31', new Date('2026-10-31T20:00:00.000Z'));
  assert.equal(f.pulledAt, null); assert.equal(f.oldPull, true); assert.equal(f.stale, true);
});
