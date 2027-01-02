'use strict';

// "troll" swap: from the moment it is switched on, the app flips through the
// bench champions in turn, and shortly before champ select ends it takes the
// chosen champion: the one clicked, or the one held when it started. Switching
// it off stops the flipping and takes the chosen champion at once.
//
// Landing matters more than flipping: the last FINAL_MS are only for taking the
// chosen champion, which is confirmed from the session and retried until then.
// Off at the start of every champ select.

const FINAL_MS = 1200;
const GAP_MS = 250; // between swaps, so the client is not flooded
const RETRY_MS = 150; // while taking the chosen champion
const BACKOFF_MS = 500; // after a refused swap, doubling up to BACKOFF_MAX_MS
const BACKOFF_MAX_MS = 2000;
const STOP_MS = 3000; // at most this long for taking it after switching off
// Bench swaps belong to FINALIZATION; in BAN_PICK champions are still being chosen.
const CLOSED_PHASES = new Set(['PLANNING', 'BAN_PICK', 'GAME_STARTING']);

function myChampion(sess) {
  const me = ((sess && sess.myTeam) || []).find((p) => p.cellId === sess.localPlayerCellId);
  return (me && me.championId) || 0;
}

function benchIds(sess) {
  return ((sess && sess.benchChampions) || []).map((b) => b.championId).filter((id) => id > 0);
}

// When the swap phase ends (epoch ms), or 0 when it is not open. The client sends
// the time left as of internalNowInEpochMs, not as of now.
function deadlineOf(sess, now) {
  const t = sess && sess.timer;
  if (!t || t.isInfinite || CLOSED_PHASES.has(t.phase) || !(t.adjustedTimeLeftInPhase > 0)) return 0;
  const at = t.internalNowInEpochMs;
  // the client's clock is this PC's; anything far off is not a usable time
  const base = Number.isFinite(at) && Math.abs(now - at) < 5 * 60 * 1000 ? at : now;
  return base + t.adjustedTimeLeftInPhase;
}

// swap(id): asks the client, rejects when refused. getSession(): fresh session.
// onChange(): what state() returns changed. onEvent(e): for finding out later why
// a run went wrong. now and sleep are replaceable for tests.
function createTroll({
  swap,
  getSession,
  onChange = () => {},
  onEvent = () => {},
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  let enabled = false;
  let target = 0;
  let running = false;
  let note = ''; // why it did not end on the chosen champion
  let sess = null;
  let finished = false; // ran to the end of this champ select
  let round = 0; // changes to abandon a run in progress
  let pool = []; // while running: every champion in play, in a fixed order

  const state = () => ({ enabled, target, running, note, pool: running ? [...pool] : [] });

  function start() {
    if (!enabled || running || finished || !sess) return;
    const deadline = deadlineOf(sess, now());
    if (deadline > now() && myChampion(sess)) run(deadline);
  }

  async function run(deadline) {
    const mine = ++round;
    const live = () => mine === round;
    let held = myChampion(sess);
    running = true;
    note = '';
    if (!target) target = held;
    pool = [held, ...benchIds(sess)];
    onChange();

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

    const used = new Map(); // champion -> turn it was last held or tried
    let turn = 0;
    let wait = BACKOFF_MS;
    while (live() && enabled && now() + GAP_MS < deadline - FINAL_MS) {
      // the one left alone the longest; the bench changes while teammates swap
      let next = 0;
      for (const id of benchIds(sess)) {
        if (id === target || id === held) continue;
        if (!next || (used.get(id) || 0) < (used.get(next) || 0)) next = id;
      }
      if (!next) {
        await sleep(GAP_MS);
        continue;
      }
      used.set(held, ++turn);
      used.set(next, ++turn);
      try {
        await trySwap(next);
        held = next;
        wait = BACKOFF_MS;
        await sleep(GAP_MS);
      } catch (e) {
        held = myChampion(sess) || held;
        await sleep(Math.min(wait, Math.max(0, deadline - FINAL_MS - now())));
        wait = Math.min(BACKOFF_MAX_MS, wait * 2);
      }
    }

    // Take the chosen champion, and ask the session whether it is really mine.
    const until = enabled ? deadline : Math.min(deadline, now() + STOP_MS);
    let got = false;
    while (live() && !got && now() < until) {
      try {
        if (held !== target) await trySwap(target);
      } catch (e) {
        /* checked below, then retried */
      }
      try {
        held = myChampion(await getSession());
      } catch (e) {
        held = 0;
      }
      got = held === target;
      if (!got) await sleep(RETRY_MS);
    }
    onEvent({ event: 'done', target, got, abandoned: !live(), steps });
    if (!live()) return;
    running = false;
    pool = [];
    if (!got) note = '고른 챔피언을 가져오지 못했습니다';
    if (enabled) finished = true;
    else target = 0;
    onChange();
  }

  return {
    state,
    // true while auto swap must keep its hands off
    busy: () => running || (enabled && target > 0),
    running: () => running,
    setEnabled(on) {
      if (!!on === enabled || (on && running)) return state(); // still taking the last one
      enabled = !!on;
      const phase = (sess && sess.timer && sess.timer.phase) || '';
      onEvent({ event: enabled ? 'on' : 'off', phase, left: Math.max(0, Math.round(deadlineOf(sess, now()) - now())) });
      if (!running) {
        target = 0;
        note = '';
        finished = false;
        start();
      }
      onChange();
      return state();
    },
    // Choose the champion to end on; before the start the same one again cancels.
    reserve(id) {
      if (!enabled || !sess) return false;
      if (id !== myChampion(sess) && !benchIds(sess).includes(id) && !pool.includes(id)) return false;
      target = target === id && !running ? 0 : id;
      note = '';
      onChange();
      return true;
    },
    onSession(s) {
      sess = s;
      const mine = myChampion(s);
      const bench = benchIds(s);
      if (running) {
        const inPlay = [mine, ...bench].filter((id) => id > 0);
        pool = [...pool.filter((id) => inPlay.includes(id)), ...inPlay.filter((id) => !pool.includes(id))];
      }
      if (target && mine !== target && !bench.includes(target)) {
        target = running ? mine : 0;
        note = '고른 챔피언을 다른 사람이 가져갔습니다';
      }
      start();
    },
    reset() {
      if (enabled) onEvent({ event: 'left champ select', running });
      round++;
      enabled = false;
      target = 0;
      running = false;
      note = '';
      sess = null;
      finished = false;
      pool = [];
    },
  };
}

module.exports = { createTroll, deadlineOf, FINAL_MS, GAP_MS };
