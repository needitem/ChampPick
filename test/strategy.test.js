'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { strategyTips, MAX_TIPS } = require('../src/strategy');

const catalog = [
  { id: 3118, name: '악의', price: 2800, haste: 20, ult: 20, basic: 0, immobile: 0, dmg: 'ap', boots: false, mana: true },
  { id: 4005, name: '제국의 명령', price: 2250, haste: 20, ult: 0, basic: 0, immobile: 20, dmg: 'ap', boots: false, mana: false },
  { id: 3161, name: '쇼진의 창', price: 3100, haste: 20, ult: 0, basic: 25, immobile: 0, dmg: 'ad', boots: false, mana: false },
  { id: 6655, name: '루덴의 메아리', price: 2750, haste: 20, ult: 0, basic: 0, immobile: 0, dmg: 'ap', boots: false, mana: true },
  { id: 3158, name: '명석함의 아이오니아 장화', price: 900, haste: 10, ult: 0, basic: 0, immobile: 0, dmg: 'none', boots: true, mana: false },
];
const base = (over) => ({
  pair: { keyA: 'W', keyB: 'E', best: { levelA: 5, levelB: 4 } },
  levels: { Q: 1, W: 2, E: 2, R: 1 },
  shortfall: 100,
  immobileKeys: [],
  build: 'ap',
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

test('ultimate in the pair: ultimate haste item first', () => {
  const t = strategyTips(base({ pair: { keyA: 'Q', keyB: 'R', best: { levelA: 1, levelB: 1 } } }));
  assert.equal(t.find((x) => x.kind === 'item').text, '궁 가속 먼저: 악의');
});

test('CC skill in the pair: CC haste item', () => {
  const t = strategyTips(base({ immobileKeys: ['E'] }));
  assert.equal(t.find((x) => x.kind === 'item').text, 'CC 스킬 가속 먼저: 제국의 명령');
});

test('two basic skills: basic haste for AD, general haste for AP', () => {
  assert.equal(strategyTips(base({ build: 'ad' })).find((x) => x.kind === 'item').text, '기본 스킬 가속 먼저: 쇼진의 창');
  assert.match(strategyTips(base()).find((x) => x.kind === 'item').text, /^일반 스킬 가속 아이템 위주: /);
});

test('owned items are not suggested again', () => {
  const t = strategyTips(base({ immobileKeys: ['E'], owned: [{ name: '제국의 명령' }] }));
  assert.ok(!/제국의 명령/.test(t.find((x) => x.kind === 'item').text));
});

test('boots and mana only when missing', () => {
  const t = strategyTips(base());
  assert.match(t.find((x) => x.kind === 'boots').text, /명석함의 아이오니아 장화/);
  assert.ok(kinds(t).includes('mana'));
  const has = strategyTips(base({ owned: [{ name: '마법사의 신발', boots: true }, { name: '어둠불꽃 횃불', mana: true }] }));
  assert.ok(!kinds(has).includes('boots'));
  assert.ok(!kinds(has).includes('mana'));
  assert.ok(!kinds(strategyTips(base({ resourceType: 'ENERGY' }))).includes('mana'));
});

test('loop already works: no buying tips', () => {
  const t = strategyTips(base({ shortfall: 0, levels: { W: 5, E: 4 } }));
  assert.deepEqual(kinds(t), ['done', 'note']);
});

test('at most MAX_TIPS tips', () => {
  assert.ok(strategyTips(base()).length <= MAX_TIPS);
});

test('an item of the build kind beats a tank item with more haste', () => {
  const tank = { id: 446667, name: '광휘의 미덕', price: 2700, haste: 0, ult: 30, basic: 0, immobile: 0, dmg: 'none', boots: false, mana: false };
  const t = strategyTips(base({ catalog: [...catalog, tank], pair: { keyA: 'W', keyB: 'R', best: { levelA: 1, levelB: 1 } } }));
  assert.equal(t.find((x) => x.kind === 'item').text, '궁 가속 먼저: 악의');
  const tankBuild = strategyTips(base({ build: '', catalog: [...catalog, tank], pair: { keyA: 'W', keyB: 'R', best: { levelA: 1, levelB: 1 } } }));
  assert.equal(tankBuild.find((x) => x.kind === 'item').text, '궁 가속 먼저: 광휘의 미덕');
});
