'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { strategyTips, MAX_TIPS } = require('../src/strategy');

const catalog = [
  { id: 3118, name: '악의', price: 2800, haste: 20, ult: 20, basic: 0, immobile: 0, kind: 'ap', boots: false, mana: true },
  { id: 4005, name: '제국의 명령', price: 2250, haste: 20, ult: 0, basic: 0, immobile: 20, kind: 'ap', boots: false, mana: false },
  { id: 3161, name: '쇼진의 창', price: 3100, haste: 20, ult: 0, basic: 25, immobile: 0, kind: 'ad', boots: false, mana: false },
  { id: 6655, name: '루덴의 메아리', price: 2750, haste: 20, ult: 0, basic: 0, immobile: 0, kind: 'ap', boots: false, mana: true },
  { id: 3158, name: '명석함의 아이오니아 장화', price: 900, haste: 10, ult: 0, basic: 0, immobile: 0, kind: 'boots', boots: true, mana: false },
];
const base = (over) => ({
  pair: { keyA: 'W', keyB: 'E', best: { levelA: 5, levelB: 4 } },
  levels: { Q: 1, W: 2, E: 2, R: 1 },
  shortfall: 100,
  immobileKeys: [],
  plan: { side: 'ap' },
  boots: { id: 3158 },
  items: [{ id: 6655 }],
  catalog,
  owned: [],
  resourceType: 'MANA',
  ...over,
});
const kinds = (tips) => tips.map((t) => t.kind);

test('no pair, no tips', () => {
  assert.deepEqual(strategyTips({}), []);
});

test('skill points until the matching levels', () => {
  const t = strategyTips(base());
  assert.equal(t[0].kind, 'skills');
  assert.match(t[0].text, /W 5, E 4/);
  const done = strategyTips(base({ levels: { W: 5, E: 4 } }));
  assert.ok(!kinds(done).includes('skills'));
});

test('the item tip is the first advised item, with the reason', () => {
  const item = (over) => strategyTips(base(over)).find((x) => x.kind === 'item').text;
  const pair = { keyA: 'Q', keyB: 'R', best: { levelA: 1, levelB: 1 } };
  assert.equal(item({ pair, items: [{ id: 3118 }] }), '궁 가속 먼저: 악의');
  assert.equal(item({ items: [{ id: 3118 }] }), '스킬 가속 먼저: 악의'); // no R in the pair
  assert.equal(item({ immobileKeys: ['E'], items: [{ id: 4005 }] }), 'CC 스킬 가속 먼저: 제국의 명령');
  assert.equal(item({ items: [{ id: 3161 }] }), '기본 스킬 가속 먼저: 쇼진의 창');
  assert.equal(item({ items: [{ id: 6655, role: '피해' }] }), '피해 먼저: 루덴의 메아리');
  assert.ok(!kinds(strategyTips(base({ items: [] }))).includes('item'));
});

test('boots and mana only when missing', () => {
  const t = strategyTips(base({ items: [{ id: 4005 }] }));
  assert.match(t.find((x) => x.kind === 'boots').text, /명석함의 아이오니아 장화/);
  assert.ok(!kinds(strategyTips(base({ boots: null }))).includes('boots'));
  assert.ok(kinds(t).includes('mana'));
  const has = strategyTips(base({ owned: [{ name: '마법사의 신발', boots: true }, { name: '어둠불꽃 횃불', mana: true }] }));
  assert.ok(!kinds(has).includes('mana'));
  assert.ok(!kinds(strategyTips(base({ resourceType: 'ENERGY' }))).includes('mana'));
});

test('loop already works: damage items only', () => {
  const t = strategyTips(base({ shortfall: 0, levels: { W: 5, E: 4 }, pair: { ...base().pair, current: { met: true } } }));
  assert.deepEqual(kinds(t), ['done', 'item', 'boots', 'note']);
});

test('at most MAX_TIPS tips', () => {
  assert.ok(strategyTips(base()).length <= MAX_TIPS);
});

test('enough haste but levels missing is not called finished', () => {
  const t = strategyTips(base({ shortfall: 0, pair: { ...base().pair, current: { met: false } } }));
  assert.ok(!kinds(t).includes('done'));
  assert.ok(kinds(t).includes('levels'));
});


test('mana tip: not when the item tip already gives mana', () => {
  assert.ok(!kinds(strategyTips(base())).includes('mana'));
});

test('a gap items cannot close: say so and name the augments', () => {
  const text = (over) => (strategyTips(base(over)).find((x) => x.kind === 'augment') || {}).text || '';
  assert.equal(text({ shortfall: 100 }), '');
  assert.match(text({ shortfall: 200 }), /순수주의자·무한 반복·유레카/);
  assert.ok(!/순수주의자|유레카/.test(text({ shortfall: 200, purist: true, plan: { side: 'ad' } })));
  const full = Array.from({ length: 5 }, (_, i) => ({ name: 'x' + i, price: 3000 }));
  assert.match(text({ shortfall: 30, owned: full }), /무한 반복/); // one slot left
});
