'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTroll, deadlineOf, FINAL_MS, GAP_MS } = require('../src/troll');

// A fake client with its own clock: swaps take `lag` ms and push a session, as
// the real one does; the clock only moves while something waits.
function client({ mine = 1, bench = [2, 3, 4], left = 6000, lag = 40, phase = 'FINALIZATION', refuse = () => false, each = () => {} } = {}) {
  let t = 1000000;
  const c = { mine, bench: [...bench], phase, log: [], events: [], end: t + left, now: () => t };
  c.session = () => ({
    localPlayerCellId: 0,
    myTeam: [{ cellId: 0, championId: c.mine }],
    benchChampions: c.bench.map((championId) => ({ championId })),
    timer: { phase: c.phase, adjustedTimeLeftInPhase: c.end - t, internalNowInEpochMs: t, isInfinite: false },
  });
  c.push = () => c.troll.onSession(c.session());
  c.troll = createTroll({
    swap: async (id) => {
      t += lag;
      c.log.push([id, t]);
      each(c, c.log.length);
      if (t >= c.end || !c.bench.includes(id) || refuse(id, c.log.length)) throw new Error('refused');
      c.bench[c.bench.indexOf(id)] = c.mine;
      c.mine = id;
      c.push();
    },
    getSession: async () => c.session(),
    onEvent: (e) => c.events.push(e),
    now: () => t,
    sleep: async (ms) => {
      t += Math.max(1, ms);
    },
  });
  c.ids = () => c.log.map((x) => x[0]);
  c.finish = async () => {
    for (let i = 0; i < 3000 && c.troll.running(); i++) await new Promise((r) => setImmediate(r));
    assert.equal(c.troll.running(), false);
  };
  c.push();
  return c;
}

test('starts the moment it is switched on, flips in turn, ends on the champion held', async () => {
  const c = client();
  c.troll.setEnabled(true);
  assert.equal(c.troll.running(), true);
  await c.finish();
  assert.ok(c.log[0][1] < c.end - 5900); // at once
  assert.deepEqual(c.ids().slice(0, 6), [2, 3, 4, 2, 3, 4]);
  assert.ok(c.log.length > 12);
  assert.equal(c.mine, 1);
  const last = c.log.at(-1)[1];
  assert.ok(last > c.end - FINAL_MS - 2 * GAP_MS && last < c.end - FINAL_MS + GAP_MS);
  assert.ok(c.troll.busy()); // auto swap does not take over afterwards
  c.push();
  assert.equal(c.troll.running(), false); // once per champ select
});

test('a champion clicked while it runs is the one it ends on', async () => {
  const c = client({ each: (x, n) => n === 4 && x.troll.reserve(3) });
  c.troll.setEnabled(true);
  await c.finish();
  assert.equal(c.mine, 3);
  assert.ok(!c.ids().slice(5, -1).includes(3)); // left alone until the end
  assert.ok(c.ids().slice(5).includes(1)); // the first one now takes part
});

test('switched on while picking: waits for the swap phase, keeps the choice', async () => {
  const c = client({ phase: 'BAN_PICK' });
  c.troll.setEnabled(true);
  assert.ok(c.troll.reserve(4));
  assert.equal(c.troll.running(), false);
  c.phase = 'FINALIZATION';
  c.push();
  assert.equal(c.troll.running(), true);
  await c.finish();
  assert.equal(c.mine, 4);
});

test('switching off stops at once and takes the chosen champion; on again restarts', async () => {
  const c = client({ left: 20000, each: (x, n) => n === 5 && x.troll.setEnabled(false) });
  c.troll.setEnabled(true);
  await c.finish();
  assert.ok(c.log.length <= 7);
  assert.equal(c.mine, 1);
  assert.deepEqual(c.troll.state(), { enabled: false, target: 0, running: false, note: '', pool: [] });
  assert.equal(c.troll.busy(), false);
  c.troll.setEnabled(true);
  assert.equal(c.troll.running(), true);
  await c.finish();
  assert.equal(c.mine, 1);
});

test('refused swaps: backs off, keeps trying, still ends on the chosen one', async () => {
  const c = client({ left: 10000, refuse: (_id, n) => n <= 3 });
  c.troll.setEnabled(true);
  await c.finish();
  assert.ok(c.log[3][1] - c.log[0][1] >= 500 + 1000 + 2000);
  assert.ok(c.log.length > 8);
  assert.equal(c.mine, 1);
  assert.equal(c.events.at(-1).steps[0][2], 'refused');
});

test('follows the bench as teammates change it; a taken choice falls back to mine', async () => {
  const c = client({
    each: (x, n) => {
      if (n === 3) x.bench = x.bench.map((id) => (id === 1 ? 9 : id));
    },
  });
  c.troll.setEnabled(true); // would end on 1, which a teammate takes
  await c.finish();
  assert.ok(c.ids().includes(9));
  assert.ok(c.mine !== 1);
  assert.match(c.troll.state().note, /다른 사람/);
});

test('never obtained: stops at the end and says so', async () => {
  const c = client({ refuse: (id) => id === 3 });
  c.troll.setEnabled(true);
  c.troll.reserve(3);
  await c.finish();
  assert.ok(c.now() < c.end + 500);
  assert.match(c.troll.state().note, /가져오지 못했습니다/);
});

test('nothing on the bench: no requests', async () => {
  const c = client({ bench: [] });
  c.troll.setEnabled(true);
  await c.finish();
  assert.equal(c.log.length, 0);
});

test('choosing: only while on, only champions in play; again cancels before the start', () => {
  const c = client({ phase: 'BAN_PICK' });
  assert.equal(c.troll.reserve(3), false);
  c.troll.setEnabled(true);
  assert.equal(c.troll.reserve(99), false);
  assert.ok(c.troll.reserve(3) && c.troll.busy());
  c.troll.reserve(3);
  assert.equal(c.troll.state().target, 0);
});

test('leaving champ select abandons the run and turns it off', async () => {
  const c = client({ each: (x, n) => n === 3 && x.troll.reset() });
  c.troll.setEnabled(true);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(c.log.length <= 3);
  assert.equal(c.troll.state().enabled, false);
  assert.equal(c.events.at(-1).abandoned, true);
});

test('deadline: snapshot time, odd clocks, closed phases', () => {
  const s = (timer) => ({ timer });
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, internalNowInEpochMs: 900 }), 1000), 5900);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, internalNowInEpochMs: 1 }), 1e12), 1e12 + 5000);
  for (const phase of ['BAN_PICK', 'GAME_STARTING']) assert.equal(deadlineOf(s({ phase, adjustedTimeLeftInPhase: 5000 }), 0), 0);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 0 }), 0), 0);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, isInfinite: true }), 0), 0);
  assert.equal(deadlineOf({}, 0), 0);
});
