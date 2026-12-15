'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../src/cooldown');

// Minimal LCU-like champion: Q/W/E 10 s at every rank, R 60 s.
function champ(cds = { Q: 10, W: 10, E: 10, R: 60 }) {
  return {
    name: 'Test',
    spells: Object.entries(cds).map(([k, v]) => ({
      spellKey: k.toLowerCase(),
      name: k,
      cooldownCoefficients: Array(k === 'R' ? 3 : 5).fill(v),
    })),
  };
}
const lv = (q, w, e, r) => ({ Q: { abilityLevel: q }, W: { abilityLevel: w }, E: { abilityLevel: e }, R: { abilityLevel: r } });

test('README check values: equal base cooldowns need 234, with 순수주의자 150', () => {
  assert.equal(c.requiredHaste(10, 10, { refund: 0.3 }), 234);
  assert.equal(c.requiredHaste(10, 10, { refund: 0.3, purist: true }), 150);
});

test('a skill that stays active before its cooldown starts needs more haste', () => {
  // 10 * 100/(100+H) <= 3 - 1  ->  H = 400
  assert.equal(c.requiredHaste(10, 10, { refund: 0.3, delayB: 1 }), 400);
  // active longer than the whole refund: never loops
  assert.equal(c.requiredHaste(10, 10, { refund: 0.3, delayB: 3 }), null);
});

test('a skill that ignores haste either always or never qualifies', () => {
  assert.equal(c.requiredHaste(10, 10, { refund: 0.3, noHasteB: true }), null);
  // B (10 s, no haste) always fits in 0.3 x 40 = 12 s; A then needs 40 * f <= 3
  assert.equal(c.requiredHaste(40, 10, { refund: 0.3, noHasteB: true }), 1234);
});

test('computePairs ranks the easiest pair first and applies per-rank delays', () => {
  const ch = champ({ Q: 10, W: 10, E: 5, R: 60 });
  const { rows } = c.computeAll(ch, lv(1, 1, 1, 0), 0, null, { delays: { Q: [1, 1, 1, 1, 1] } });
  const pairs = c.computePairs(rows, 0, null);
  assert.ok(pairs.length > 0);
  for (let i = 1; i < pairs.length; i++) assert.ok(pairs[i - 1].best.required <= pairs[i].best.required);
  const qw = pairs.find((p) => p.keys === 'Q+W');
  assert.ok(qw.best.required > 234, 'Q delay must raise Q+W above the no-delay 234');
});

test('adviseBuild suggests the augment and item that close the gap', () => {
  const ch = champ();
  const catalog = [
    { id: 1, name: '일반 가속템', price: 3000, haste: 20, ult: 0, basic: 0, immobile: 0 },
    { id: 2, name: '기본 가속템', price: 3000, haste: 0, ult: 0, basic: 25, immobile: 0 },
    { id: 3, name: '궁 가속템', price: 3000, haste: 0, ult: 30, basic: 0, immobile: 0 },
  ];
  const a = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, mods: null, items: {}, catalog, ownedNames: [] });
  assert.equal(a.base.required, 234);
  assert.equal(a.base.shortfall, 134);
  // 빵 augments add +100 to one skill: Q+W then needs 134 general haste
  assert.ok(a.augments.length >= 1);
  assert.ok(a.augments[0].shortfall < a.base.shortfall);
  // 기본 스킬 가속 +25 helps both skills of a basic pair: -25; general +20: -20
  assert.equal(a.items[0].name, '기본 가속템');
  assert.equal(a.items[0].shortfall, 109);
  assert.ok(!a.items.some((x) => x.name === '궁 가속템' && x.gain > 0 && x.shortfall >= a.base.shortfall));
});

test('adviseBuild skips owned items and is empty when the loop already works', () => {
  const ch = champ();
  const catalog = [{ id: 2, name: '기본 가속템', price: 3000, haste: 0, ult: 0, basic: 25, immobile: 0 }];
  const owned = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, ownedNames: ['기본 가속템'] });
  assert.equal(owned.items.length, 0);
  const done = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 300, items: {}, catalog, ownedNames: [] });
  assert.equal(done.base.shortfall, 0);
  assert.equal(done.augments.length + done.items.length, 0);
});
