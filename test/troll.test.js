'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTroll, deadlineOf, CYCLE_MS, FINAL_MS, GAP_MS } = require('../src/troll');

// A fake client with its own clock: swaps take `lag` ms, the clock only moves
// while something waits.
function client({ mine = 1, bench = [2, 3, 4], left = 10000, lag = 40, refuse = () => false } = {}) {
  let t = 1000000;
  const end = t + left;
  const log = [];
  let timer = null;
  const c = { mine, bench: [...bench], log, end, now: () => t };
  c.session = () => ({
    localPlayerCellId: 0,
    myTeam: [{ cellId: 0, championId: c.mine }],
    benchChampions: c.bench.map((championId) => ({ championId })),
    timer: { phase: 'FINALIZATION', adjustedTimeLeftInPhase: end - t, internalNowInEpochMs: t, isInfinite: false },
  });
  c.troll = createTroll({
    swap: async (id) => {
      t += lag;
      log.push([id, t]);
      if (t >= end || !c.bench.includes(id) || refuse(id, log.length)) throw new Error('refused');
      c.bench[c.bench.indexOf(id)] = c.mine;
      c.mine = id;
    },
    getSession: async () => c.session(),
    now: () => t,
    sleep: async (ms) => { t += ms; },
    setTimer: (fn, ms) => (timer = { fn, at: t + ms }),
    clearTimer: () => (timer = null),
    onDone: (r) => (c.done = r),
  });
  c.armed = () => timer;
  c.fire = async () => {
    const x = timer;
    timer = null;
    t = x.at;
    x.fn();
    for (let i = 0; i < 400 && c.troll.running(); i++) await new Promise((r) => setImmediate(r));
  };
  c.start = (id) => {
    c.troll.onSession(c.session());
    c.troll.setEnabled(true);
    return c.troll.reserve(id);
  };
  return c;
}

test('flips through the others in order for 2 seconds, then lands on the reserved one', async () => {
  const c = client();
  assert.ok(c.start(3));
  assert.equal(c.armed().at, c.end - FINAL_MS - CYCLE_MS);
  await c.fire();
  const ids = c.log.map((x) => x[0]);
  assert.deepEqual(ids.slice(0, 4), [2, 4, 1, 2]); // bench order, then the one I held
  assert.ok(!ids.slice(0, -1).includes(3));
  assert.equal(ids.at(-1), 3);
  assert.equal(c.mine, 3);
  const last = c.log.at(-1)[1];
  assert.ok(last > c.end - FINAL_MS - GAP_MS - 100 && last < c.end);
  assert.equal(c.troll.running(), false);
  assert.equal(c.troll.state().note, '');
});

test('the champion I already hold can be reserved and comes back', async () => {
  const c = client();
  assert.ok(c.start(1));
  await c.fire();
  assert.ok(c.log.length > 3);
  assert.equal(c.mine, 1);
});

test('nothing else on the bench: only the reserved one is taken, or nothing is done', async () => {
  const one = client({ bench: [2] });
  one.start(2);
  await one.fire();
  assert.equal(one.mine, 2);
  assert.deepEqual(one.log.map((x) => x[0]), [2]);
  const none = client({ bench: [] });
  none.start(1);
  await none.fire();
  assert.equal(none.log.length, 0);
  assert.equal(none.mine, 1);
});

test('refused swaps end the flipping early and the reserved one is retried', async () => {
  const c = client({ refuse: (_id, n) => n <= 4 }); // first four requests refused
  c.start(3);
  await c.fire();
  assert.deepEqual(c.log.map((x) => x[0]), [2, 4, 3, 3, 3]);
  assert.equal(c.mine, 3);
});

test('never obtained: stops at the deadline and says so', async () => {
  const c = client({ refuse: (id) => id === 3 });
  c.start(3);
  await c.fire();
  assert.equal(c.troll.running(), false);
  assert.ok(c.now() < c.end + 500);
  assert.match(c.troll.state().note, /가져오지 못했습니다/);
});

test('reserving: only what I hold or the bench has; again cancels; taken by someone clears', () => {
  const c = client();
  c.troll.onSession(c.session());
  assert.equal(c.troll.reserve(3), false); // off by default
  c.troll.setEnabled(true);
  assert.equal(c.troll.reserve(99), false);
  assert.ok(c.troll.reserve(3) && c.troll.busy() && c.armed());
  assert.ok(c.troll.reserve(3));
  assert.equal(c.troll.state().target, 0);
  c.troll.reserve(3);
  c.bench = [2, 4];
  c.troll.onSession(c.session());
  assert.equal(c.troll.state().target, 0);
  assert.match(c.troll.state().note, /다른 사람/);
  c.troll.setEnabled(false);
  assert.equal(c.armed(), null);
});

test('runs once per phase; leaving champ select stops it and turns it off', async () => {
  const c = client();
  c.start(3);
  await c.fire();
  c.troll.onSession(c.session());
  assert.equal(c.armed(), null);
  c.troll.reset();
  assert.deepEqual(c.troll.state(), { enabled: false, target: 0, running: false, note: '' });
  const d = client();
  d.start(3);
  d.troll.reset();
  assert.equal(d.armed(), null);
});

test('deadline: client clock, odd clocks, no timer', () => {
  const s = (timer) => ({ timer });
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, internalNowInEpochMs: 900 }), 1000), 5900);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, internalNowInEpochMs: 1 }), 1e12), 1e12 + 5000);
  assert.equal(deadlineOf(s({ phase: 'GAME_STARTING', adjustedTimeLeftInPhase: 5000 }), 0), 0);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 0 }), 0), 0);
  assert.equal(deadlineOf(s({ phase: 'FINALIZATION', adjustedTimeLeftInPhase: 5000, isInfinite: true }), 0), 0);
  assert.equal(deadlineOf({}, 0), 0);
});

test('only switched on: still flips, and ends on the champion held at the start', async () => {
  const c = client();
  c.troll.onSession(c.session());
  c.troll.setEnabled(true);
  assert.equal(c.troll.busy(), false); // favorites keep working until it starts
  await c.fire();
  assert.deepEqual(c.log.slice(0, 4).map((x) => x[0]), [2, 3, 4, 2]);
  assert.equal(c.mine, 1);
  assert.ok(c.troll.busy()); // and do not take over afterwards
  assert.equal(c.done.got, true);
  assert.equal(c.done.steps.length, c.log.length);
});

test('refusals are kept with their reason', async () => {
  const c = client({ refuse: () => true });
  c.start(3);
  await c.fire();
  assert.equal(c.done.got, false);
  assert.equal(c.done.steps[0][2], 'refused');
});

test('waits for the swap phase: no run while champions are being picked', () => {
  assert.equal(deadlineOf({ timer: { phase: 'BAN_PICK', adjustedTimeLeftInPhase: 5000 } }, 0), 0);
});
