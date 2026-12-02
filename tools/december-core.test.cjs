// node tools/december-core.test.cjs
const test = require('node:test'), assert = require('node:assert');
const C = require('../bfcm-core.js'), D = require('../december-core.js');
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-6, `${m || ''} ${a} vs ${b}`);

// n December days (Google 1000 at 12x, Meta 500 at 6x, store 13500), after 20 November days (Google 800 at 10x, Meta 400 at 5x)
function rows(n, tweak) {
  const out = [];
  const add = (date, g, gr, m, mr, s) => out.push({ date, google: { spend: g, revenue: g * gr, purchases: 10 }, meta: { spend: m, revenue: m * mr, purchases: 5 }, store: { revenueCad: s, orders: 9 }, pulled: {} });
  for (const d of C.eachDay('2026-11-11', '2026-11-30')) add(d, 800, 10, 400, 5, 9000);
  for (let i = 0; i < n; i++) add(C.addDays('2026-12-01', i), 1000, 12, 500, 6, 13500);
  return tweak ? tweak(out) : out;
}
const cfg = (total, pct) => ({ error: null, targets: { google_roas: 12, meta_roas: 12, mer: 12 }, budgets: { '2026-12': total == null ? null : { total, pct } } });

test('plan is 65 / 35 of 50,000 until something is saved', () => {
  assert.deepEqual(D.budgetOf(cfg(null)), { total: 50000, pct: 65, saved: false });
  assert.deepEqual(D.budgetOf({ error: 'x', budgets: { '2026-12': { total: 1, pct: 1 } } }), { total: 50000, pct: 65, saved: false });
  assert.deepEqual(D.budgetOf(cfg(45000, 66)), { total: 45000, pct: 66, saved: true });
  assert.deepEqual(D.budgetOf(cfg(0, 0)), { total: 0, pct: 0, saved: true });
  assert.deepEqual(D.shares({ total: 50000, pct: 65 }), { google: 32500, meta: 17500 });
  const s = D.shares({ total: 49999, pct: 33 });
  assert.equal(s.google + s.meta, 49999);
});

test('ten days in: spend against the even plan, per day from here, landing', () => {
  const v = D.build(C, rows(10), cfg(50000, 65), '2026-12-11'), g = v.google;
  assert.equal(g.days, 10); assert.equal(g.daysLeft, 21); assert.equal(g.through, '2026-12-10');
  near(g.spent, 10000); near(g.planToDate, 32500 * 10 / 31); near(g.ahead, 10000 - 32500 * 10 / 31);
  near(g.perDay, 22500 / 21); near(g.pace, 1000); near(g.landsAt, 31000); near(g.landsPct, 31000 / 325); near(g.roas, 12);
  near(g.perDay * g.daysLeft + g.spent, g.budget, 'per day from here lands exactly on the budget');
  near(v.meta.landsAt, 15500); near(v.both.spent, 15000); near(v.both.googleShare, 200 / 3); near(v.both.storeReturn, 9);
  assert.equal(D.paceWord(g), 'on');   // 10,000 against 10,484 = 4.6% under
});

test('too early: no landing before three full days, and November never leaks into the December pace', () => {
  for (const n of [1, 2]) {
    const g = D.build(C, rows(n), cfg(50000, 65), C.addDays('2026-12-01', n)).google;
    assert.equal(g.pace, null); assert.equal(g.landsAt, null); assert.equal(g.days, n);
  }
  near(D.build(C, rows(3), cfg(50000, 65), '2026-12-04').google.pace, 1000);
});

test('no December day yet: nothing spent is null, not 0', () => {
  const v = D.build(C, rows(0), cfg(50000, 65), '2026-12-01');
  assert.equal(v.google.spent, null); assert.equal(v.google.roas, null); assert.equal(v.both.spent, null);
  near(v.google.perDay, 32500 / 31);
  assert.equal(D.range(C, 'month', rows(0)), null);
  assert.deepEqual(D.weeks(C, rows(0)), []);
});

test('a missing day stops the count there instead of reading as 0', () => {
  const v = D.build(C, rows(10, r => r.map(x => x.date === '2026-12-06' ? Object.assign({}, x, { meta: null }) : x)), cfg(50000, 65), '2026-12-11');
  assert.equal(v.meta.through, '2026-12-05'); near(v.meta.spent, 2500); assert.equal(v.google.through, '2026-12-10');
  assert.equal(v.both.through, '2026-12-05'); near(v.both.spent, 7500);
});

test('month over: nothing left to pace', () => {
  const v = D.build(C, rows(31), cfg(50000, 65), '2027-01-10');
  assert.equal(v.google.daysLeft, 0); assert.equal(v.google.perDay, null); near(v.google.landsAt, 31000); assert.equal(v.google.filling, false);
  assert.equal(D.range(C, 'last7', rows(45)).to, '2026-12-31');
});

test('allocation: every split adds back to the total, and an overspent channel has 0 left', () => {
  const v = D.build(C, rows(10), cfg(50000, 65), '2026-12-11');
  for (let p = 0; p <= 100; p++) {
    const a = D.allocate(v, { total: 50000, pct: p }, { google: 12, meta: 6 });
    assert.equal(a.google.budget + a.meta.budget, 50000);
    assert.ok(a.google.left >= 0 && a.meta.left >= 0);
  }
  const a = D.allocate(v, { total: 50000, pct: 70 }, { google: 12, meta: 6 });
  near(a.google.perDay, 25000 / 21); near(a.google.revenue, 35000 * 12); near(a.meta.revenue, 15000 * 6);
  const o = D.allocate(v, { total: 50000, pct: 10 }, { google: 12, meta: 6 });
  near(o.google.over, 5000); near(o.google.left, 0); near(o.google.revenue, 120000);
  assert.equal(D.allocate(v, { total: 50000, pct: 70 }, { google: null, meta: 6 }).google.revenue, null);
});

test('after the month the money not spent earns nothing', () => {
  const v = D.build(C, rows(31), cfg(50000, 65), '2027-01-10');
  near(D.allocate(v, v.budget, { google: 12, meta: 6 }).google.revenue, v.google.revenue);
});

test('late: a missing day is named, one day behind is normal, two is not', () => {
  const r = rows(10, l => l.map(x => x.date === '2026-12-06' ? Object.assign({}, x, { meta: null }) : x));
  assert.deepEqual(D.late(C, r, '2026-12-12').meta, { gaps: ['2026-12-06'], newest: '2026-12-10', behind: 1 });
  assert.equal(D.late(C, r, '2026-12-13').google.behind, 2);
  assert.equal(D.late(C, rows(31), '2027-01-20').google.behind, 0);
  assert.equal(D.late(C, rows(0), '2026-12-01').google.behind, 0);
});

test('usual return = last 14 finished days only', () => {
  const v = D.build(C, rows(1), cfg(50000, 65), '2026-12-02');
  assert.deepEqual([v.usual.google.from, v.usual.google.to], ['2026-11-16', '2026-11-29']); near(v.usual.google.roas, 10);
  assert.equal(v.usual.meta.to, '2026-11-24'); near(v.usual.meta.roas, 5);
});

test('weeks: Monday to Sunday, cut at the month edges', () => {
  const w = D.weeks(C, rows(31));
  assert.deepEqual(w.map(x => x.from + '>' + x.end), ['2026-12-01>2026-12-06', '2026-12-07>2026-12-13', '2026-12-14>2026-12-20', '2026-12-21>2026-12-27', '2026-12-28>2026-12-31']);
  assert.equal(w.reduce((s, x) => s + C.daysBetween(x.from, x.end) + 1, 0), 31);
  assert.equal(D.weeks(C, rows(8))[1].part, true);
  assert.deepEqual(D.range(C, 'week', rows(8)), { from: '2026-12-07', to: '2026-12-08' });
});

test('pace words', () => {
  assert.equal(D.paceWord({ ahead: 60, planToDate: 1000 }), 'ahead');
  assert.equal(D.paceWord({ ahead: -60, planToDate: 1000 }), 'behind');
  assert.equal(D.paceWord({ ahead: 40, planToDate: 1000 }), 'on');
  assert.equal(D.paceWord({ ahead: null, planToDate: null }), 'none');
  assert.equal(D.paceWord({ ahead: 0, planToDate: 0, left: 0 }), 'nobudget');
  assert.equal(D.paceWord({ ahead: 5, planToDate: 1000, left: -5 }), 'over');
});
