'use strict';

// Champ select in renderer.js, run with a tiny fake page: after a swap or a
// reroll the bench must be clickable again, whatever the client answered.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '../src/renderer/renderer.js'), 'utf8');

function element() {
  const classes = new Set();
  return {
    style: {}, dataset: {}, textContent: '', innerHTML: '',
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    querySelectorAll: () => [],
  };
}

function page(api) {
  const els = {};
  const byId = (id) => (els[id] = els[id] || element());
  const content = byId('content');
  let html = '';
  let bench = [];
  Object.defineProperty(content, 'innerHTML', {
    get: () => html,
    set: (v) => {
      html = v;
      bench = [...v.matchAll(/class="bench-item[^"]*" data-id="(\d+)"/g)].map((m) => Object.assign(element(), { dataset: { id: m[1] } }));
      els.err = element(); // the error line is part of the content
      els.reroll = element();
    },
  });
  content.querySelectorAll = (q) => (q === '.bench-item' ? bench : []);
  let onState;
  const window = { champpick: { onState: (f) => (onState = f), close() {}, ...api } };
  const document = { getElementById: byId, addEventListener() {}, body: element() };
  vm.runInNewContext(CODE, { window, document, setTimeout, console });
  const greyed = () => bench.filter((e) => e.classList.contains('busy')).length;
  return { send: (s) => onState(s), bench: () => bench, greyed, err: () => els.err.textContent, reroll: () => els.reroll, status: () => byId('status').textContent };
}

const state = (bench = [2, 3]) => ({ status: 'champ-select', port: 1, names: {}, benchEnabled: true, myChampId: 1, bench, team: [], rerolls: 1, favorites: [] });
const deferred = () => {
  const d = {};
  d.promise = new Promise((res, rej) => Object.assign(d, { res, rej }));
  return d;
};
const settle = () => new Promise((r) => setImmediate(r));

test('a failed swap leaves the bench clickable and shows the error', async () => {
  const d = deferred();
  const p = page({ swap: () => d.promise });
  p.send(state());
  p.bench()[0].onclick();
  assert.equal(p.greyed(), 2); // while the client answers
  d.res({ ok: false, error: 'HTTP 500' });
  await settle();
  assert.equal(p.greyed(), 0);
  assert.match(p.err(), /HTTP 500/);
  assert.ok(!/교체 중/.test(p.status()));
});

test('the new bench arriving before the answer does not stay grey', async () => {
  const d = deferred();
  const p = page({ swap: () => d.promise });
  p.send(state());
  p.bench()[0].onclick();
  p.send(state([1, 3]));
  assert.equal(p.greyed(), 2);
  d.res({ ok: true });
  await settle();
  assert.equal(p.greyed(), 0);
  assert.equal(p.bench()[0].dataset.id, '1');
});

test('a call that throws does not lock the bench either', async () => {
  const p = page({ swap: () => Promise.reject(new Error('gone')), reroll: () => Promise.reject(new Error('gone')) });
  p.send(state());
  p.bench()[0].onclick();
  await settle();
  assert.equal(p.greyed(), 0);
  p.reroll().onclick();
  await settle();
  assert.equal(p.reroll().disabled, false);
  assert.match(p.err(), /gone/);
});

test('the answer does not draw over another screen', async () => {
  const d = deferred();
  const p = page({ swap: () => d.promise });
  p.send(state());
  p.bench()[0].onclick();
  p.send({ status: 'idle' });
  d.res({ ok: false, error: 'x' });
  await settle();
  assert.equal(p.bench().length, 0);
  assert.match(p.status(), /대기 중/);
});

test('troll: clicks choose the last champion, also while it flips, and places stay put', () => {
  const calls = [];
  const p = page({ swap: (id) => calls.push(['swap', id]), trollReserve: (id) => calls.push(['reserve', id]) });
  const at = (troll) => p.send({ ...state(), troll: { enabled: true, target: 0, running: false, note: '', pool: [], ...troll } });
  at({});
  p.bench()[1].onclick();
  assert.deepEqual(calls, [['reserve', 3]]);
  assert.match(p.status(), /troll ON/);
  at({ target: 3, running: true, pool: [1, 2, 3] });
  assert.equal(p.greyed(), 0);
  assert.equal(p.bench().length, 3);
  p.bench()[0].onpointerdown({ button: 0 });
  assert.deepEqual(calls[1], ['reserve', 1]);
  assert.match(p.status(), /진행 중/);
  at({ enabled: false, target: 3, running: true, pool: [1, 2, 3] });
  assert.equal(p.greyed(), 3);
});
