'use strict';

// "troll" swap: just before champ select ends the app flips through the bench
// champions in order and lands on the reserved one, or on the champion held when
// it started if none was reserved.
//
//   deadline - FINAL_MS - CYCLE_MS   start flipping
//   deadline - FINAL_MS              take the reserved champion, retry until it is mine
//
// Landing matters more than flipping: when the client refuses swaps the flipping
// stops early, and the reserved champion is confirmed from the session.
// Off at the start of every champ select.

const CYCLE_MS = 2000;
const FINAL_MS = 800; // left for the last swap and its retries
const GAP_MS = 150; // between swaps, so the client is not flooded
const MAX_FAILS = 2; // refused swaps in a row before going for the reserved one
// Bench swaps belong to FINALIZATION; in BAN_PICK champions are still being chosen.
const OPEN_PHASES_OUT = new Set(['PLANNING', 'BAN_PICK', 'GAME_STARTING']);

function myChampion(sess) {
  const me = ((sess && sess.myTeam) || []).find((p) => p.cellId === sess.localPlayerCellId);
  return (me && me.championId) || 0;
}

function benchIds(sess) {
  return ((sess && sess.benchChampions) || []).map((b) => b.championId).filter((id) => id > 0);
}

// When the current phase ends (epoch ms), or 0 when it has no usable timer.
function deadlineOf(sess, now) {
  const t = sess && sess.timer;
  if (!t || t.isInfinite || OPEN_PHASES_OUT.has(t.phase) || !(t.adjustedTimeLeftInPhase > 0)) return 0;
  const at = t.internalNowInEpochMs;
  // the client's clock is this PC's; anything far off is not a usable time
  const base = Number.isFinite(at) && Math.abs(now - at) < 5 * 60 * 1000 ? at : now;
  return base + t.adjustedTimeLeftInPhase;
}

// swap(id): asks the client, rejects when refused. getSession(): fresh session.
// onChange(): enabled / target / running changed. now, sleep, setTimer and
// clearTimer are replaceable for tests.
function createTroll({
  swap,
  getSession,
  onChange = () => {},
  onDone = () => {}, // what the run did, for finding out why one went wrong
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let enabled = false;
  let target = 0;
  let running = false;
  let note = ''; // why a reservation ended
  let sess = null;
  let timer = null;
  let deadline = 0;
  let doneIn = ''; // phase the run already happened in
  let round = 0; // changes to stop a run in progress

  const state = () => ({ enabled, target, running, note });

  function disarm() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  function arm() {
    disarm();
    if (!enabled || running || !sess) return;
    const phase = (sess.timer && sess.timer.phase) || '';
    if (doneIn === phase) return;
    deadline = deadlineOf(sess, now());
    if (!deadline) return;
    timer = setTimer(() => {
      timer = null;
      run(phase);
    }, Math.max(0, deadline - FINAL_MS - CYCLE_MS - now()));
  }

  async function run(phase) {
    const mine = ++round;
    const live = () => mine === round;
    running = true;
    doneIn = phase;
    let held = myChampion(sess);
    if (!target) target = held;
    const goal = target;
    onChange();
    const finalAt = deadline - FINAL_MS;
    const steps = []; // [champion, ms left, refusal]
    const trySwap = async (id) => {
      const step = [id, Math.round(deadline - now())];
      steps.push(step);
      try {
        await swap(id);
      } catch (e) {
        step.push(String((e && e.message) || e).slice(0, 120));
        throw e;
      }
    };
    const others = benchIds(sess).filter((id) => id !== goal);
    if (held && held !== goal) others.push(held); // mine goes to the bench with the first swap
    let fails = 0;
    for (let i = 0; others.length && live() && fails < MAX_FAILS && now() + GAP_MS < finalAt; i++) {
      const id = others[i % others.length];
      if (id === held) {
        if (others.length === 1) break;
        continue;
      }
      try {
        await trySwap(id);
        held = id;
        fails = 0;
      } catch (e) {
        fails++;
      }
      await sleep(GAP_MS);
    }
    // Take the reserved champion, and ask the session whether it is really mine.
    let got = false;
    while (live() && !got && now() < deadline) {
      try {
        if (held !== goal) await trySwap(goal);
      } catch (e) {
        /* checked below, then retried */
      }
      try {
        held = myChampion(await getSession());
      } catch (e) {
        held = 0;
      }
      got = held === goal;
      if (!got) await sleep(GAP_MS);
    }
    onDone({ goal, got, bench: benchIds(sess), steps });
    if (!live()) return;
    running = false;
    note = got ? '' : '예약한 챔피언을 가져오지 못했습니다';
    onChange();
  }

  return {
    state,
    // true while auto swap must keep its hands off
    busy: () => running || (enabled && target > 0),
    running: () => running,
    setEnabled(on) {
      if (running) return state();
      enabled = !!on;
      target = 0;
      note = '';
      arm();
      onChange();
      return state();
    },
    // Reserve a champion I hold or that is on the bench; the same one again cancels.
    reserve(id) {
      if (!enabled || running || !sess) return false;
      if (id !== myChampion(sess) && !benchIds(sess).includes(id)) return false;
      target = target === id ? 0 : id;
      note = '';
      arm();
      onChange();
      return true;
    },
    onSession(s) {
      sess = s;
      if (running) return;
      if (target && myChampion(s) !== target && !benchIds(s).includes(target)) {
        target = 0;
        note = '예약한 챔피언을 다른 사람이 가져갔습니다';
      }
      arm();
    },
    reset() {
      round++;
      disarm();
      enabled = false;
      target = 0;
      running = false;
      note = '';
      sess = null;
      doneIn = '';
    },
  };
}

module.exports = { createTroll, deadlineOf, CYCLE_MS, FINAL_MS, GAP_MS };
