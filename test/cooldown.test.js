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
  const a = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, mods: null, items: {}, catalog, owned: [] });
  assert.equal(a.base.required, 234);
  assert.equal(a.base.shortfall, 134);
  // equal cooldowns: +100 on one skill alone does not shorten the pair, and
  // 순수주의자 (every skill alike) is no longer offered, so no augment helps
  assert.equal(a.augments.length, 0);
  // 기본 스킬 가속 +25 helps both skills of a basic pair: -25; general +20: -20
  assert.equal(a.items[0].name, '기본 가속템');
  assert.equal(a.items[0].shortfall, 109);
  assert.ok(!a.items.some((x) => x.name === '궁 가속템' && x.gain > 0 && x.shortfall >= a.base.shortfall));
  // general ability haste on an item counts too
  const gen = a.items.find((x) => x.name === '일반 가속템');
  assert.ok(gen && gen.shortfall === 114, 'general +20 haste: 134 - 20');
  assert.ok(!a.augments.some((x) => x.id === 'purist'));
});

test('isSpecificAugment keeps per-skill and situational haste only', () => {
  const byId = Object.fromEntries(c.AUGMENTS.map((a) => [a.id, a]));
  assert.equal(c.isSpecificAugment(byId.purist), false);
  assert.equal(c.isSpecificAugment(byId.spinToWin), true);
  for (const a of c.AUGMENTS) {
    if (a.id === 'purist') continue;
    assert.equal(c.isSpecificAugment(a), true, a.id);
  }
});

test('adviseBuild offers the per-skill augment for the slow skill of the pair', () => {
  const a = c.adviseBuild({ champion: champ({ Q: 16, W: 8, E: 20, R: 60 }), abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog: [], owned: [] });
  assert.equal(a.base.keys, 'Q+E');
  const bread = a.augments.find((x) => x.id === 'breadAndCheese');
  assert.ok(bread && bread.shortfall < a.base.shortfall);
  assert.ok(!a.augments.some((x) => x.id === 'purist'));
});

test('adviseBuild offers 가속 추구 on the best single skill while no quest is set', () => {
  const ch = champ({ Q: 16, W: 8, E: 20, R: 60 });
  const a = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog: [], owned: [] });
  const p = a.augments.find((x) => x.id === 'pursuit');
  assert.ok(p && p.key === 'E' && p.shortfall < a.base.shortfall);
  const set = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, mods: { pursuit: { Q: 80 } }, items: {}, catalog: [], owned: [] });
  assert.ok(!set.augments.some((x) => x.id === 'pursuit'));
});

test('adviseBuild judges an item by its general and skill-specific haste together', () => {
  const ch = champ();
  const catalog = [{ id: 4, name: '혼합템', price: 3000, haste: 20, ult: 0, basic: 25, immobile: 0 }];
  const a = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, owned: [] });
  assert.equal(a.items[0].shortfall, 89); // 134 - 20 general - 25 basic
});

test('adviseBuild skips owned items and is empty when the loop already works', () => {
  const ch = champ();
  const catalog = [{ id: 2, name: '기본 가속템', price: 3000, haste: 0, ult: 0, basic: 25, immobile: 0 }];
  const owned = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, owned: [{ id: 0, name: '기본 가속템' }] });
  assert.equal(owned.items.length, 0);
  const done = c.adviseBuild({ champion: ch, abilities: lv(5, 5, 5, 3), haste: 300, items: {}, catalog, owned: [] });
  assert.equal(done.base.shortfall, 0);
  assert.equal(done.augments.length + done.items.length, 0);
});

test('cast time (선딜) of the refunding skill widens the window', () => {
  assert.equal(c.requiredHaste(10, 10), 234); // 100/0.3 - 100 = 233.3
  // 3 s refund + 0.5 s of cooldown that passes while the other skill is cast
  assert.equal(c.requiredHaste(10, 10, { castA: 0.5, castB: 0.5 }), 186); // 100/0.35 - 100
  // only one side cast: the other direction still decides
  assert.equal(c.requiredHaste(10, 10, { castA: 0.5 }), 234);
});

test('승리를 위한 회전 adds 30 haste to spinning skills only', () => {
  const items = { spinKeys: ['E'] };
  const { rows } = c.computeAll(champ(), { Q: { abilityLevel: 1 }, E: { abilityLevel: 1 } }, 0, { spinToWin: true }, items);
  assert.equal(rows.find((r) => r.key === 'E').extraHaste, 30);
  assert.equal(rows.find((r) => r.key === 'Q').extraHaste, 0);
  const off = c.computeAll(champ(), {}, 0, {}, items).rows.find((r) => r.key === 'E');
  assert.equal(off.extraHaste, 0);
});

test('cast times reach the pair calculation', () => {
  const lv = { Q: { abilityLevel: 1 }, W: { abilityLevel: 1 } };
  const plain = c.computePairs(c.computeAll(champ(), lv, 0, {}, {}).rows, 0, {});
  const cast = c.computePairs(c.computeAll(champ(), lv, 0, {}, { castTimes: { Q: 0.5, W: [0.5, 0.5, 0.5, 0.5, 0.5] } }).rows, 0, {});
  const qw = (ps) => ps.find((p) => p.keys === 'Q+W');
  assert.equal(qw(plain).best.required, 234);
  assert.equal(qw(cast).best.required, 186);
});

test('a fixed target pair leads the list and drives the advice', () => {
  assert.equal(c.normalizeTarget('W+Q'), 'Q+W');
  assert.equal(c.normalizeTarget('Q+Q'), null);
  assert.equal(c.normalizeTarget('X+Q'), null);
  const ch = champ({ Q: 16, W: 8, E: 20, R: 60 });
  const ab = lv(5, 5, 5, 3);
  const auto = c.adviseBuild({ champion: ch, abilities: ab, haste: 100, items: {}, catalog: [], owned: [] });
  assert.equal(auto.base.keys, 'Q+E');
  const fixed = c.adviseBuild({ champion: ch, abilities: ab, haste: 100, items: {}, catalog: [], owned: [], target: 'W+Q' });
  assert.equal(fixed.base.keys, 'Q+W');
  assert.notEqual(fixed.base.shortfall, auto.base.shortfall);
  const { rows } = c.computeAll(ch, ab, 100, null, {});
  const pairs = c.orderPairs(c.computePairs(rows, 100, null), 'E+W');
  assert.equal(pairs[0].keyA + pairs[0].keyB, 'WE');
  assert.equal(pairs[0].target, true);
  assert.equal(pairs.filter((p) => p.keyA === 'W' && p.keyB === 'E').length, 1);
  // unknown target: unchanged order, nothing marked
  const same = c.orderPairs(c.computePairs(rows, 100, null), 'bad');
  assert.ok(!same.some((p) => p.target));
});

test('requiredHaste counts the champion own cooldown cuts', () => {
  const { requiredHaste } = require('../src/cooldown');
  const o = { refund: 0.3 };
  assert.equal(requiredHaste(10, 10, o), 234);
  // 2 s off each skill per loop: window 3 + 2 = 5 -> 100
  assert.equal(requiredHaste(10, 10, { ...o, gainA: { seconds: 2 }, gainB: { seconds: 2 } }), 100);
  // only B is reset: A still needs the plain 234
  assert.equal(requiredHaste(10, 10, { ...o, gainB: { reset: true } }), 234);
  assert.equal(requiredHaste(10, 10, { ...o, gainA: { reset: true }, gainB: { reset: true } }), 0);
  // 50% of the remaining cooldown, 1 s casts: window 3 + 1 / 0.5 = 5 -> 100
  assert.equal(requiredHaste(10, 10, { ...o, castA: 1, castB: 1, gainA: { percent: 50 }, gainB: { percent: 50 } }), 100);
});

test('computePairs reads cuts from the rows (W cast takes 10 s off Q)', () => {
  const { computePairs } = require('../src/cooldown');
  const row = (key, ranks, refunds) => ({ key, level: 1, ranks, base: ranks[0], extraHaste: 0, refunds: refunds || {} });
  const plain = computePairs([row('Q', [10]), row('W', [20])], 0, {});
  const cut = computePairs([row('Q', [10]), row('W', [20], { Q: { seconds: 10 } })], 0, {});
  // Q needs: 10 * 100/(100+h) <= 0.3*20 (+10). Plain: 67, with the cut: always.
  // W needs: 20 * 100/(100+h) <= 3 -> 567 either way.
  assert.equal(plain[0].best.required, 567);
  assert.equal(cut[0].best.required, 567);
  const both = computePairs([row('Q', [10], { W: { seconds: 10 } }), row('W', [20], { Q: { seconds: 10 } })], 0, {});
  // W: window 3 + 10 = 13 -> 100/(13/20) - 100 = 53.8 -> 54
  assert.equal(both[0].best.required, 54);
});

const { requiredHaste } = c;
test('a cast that sets the partner cooldown low enough needs no haste for that direction', () => {
  // Kindred style: W sets Q's remaining cooldown to 4s. Q 4s fits any window.
  const none = requiredHaste(6, 18, { refund: 0.3 });
  const set = requiredHaste(6, 18, { refund: 0.3, gainA: { setTo: 1 } });
  assert.ok(set <= none);
  const big = requiredHaste(6, 18, { refund: 0.3, gainA: { setTo: 100 } });
  assert.equal(big, none);
});

test('with 순수주의자 attack-speed items count as haste (0.65 per 1%)', () => {
  const ch = champ();
  const catalog = [
    { id: 2, name: '기본 가속템', price: 3000, haste: 0, ult: 0, basic: 25, immobile: 0, attackSpeed: 0 },
    { id: 5, name: '공속템', price: 2600, haste: 0, ult: 0, basic: 0, immobile: 0, attackSpeed: 40 },
    { id: 6, name: '공속 신발', price: 1100, haste: 0, ult: 0, basic: 0, immobile: 0, attackSpeed: 25 },
  ];
  const args = { champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, owned: [], limit: 5 };
  // without 순수주의자 nothing changes: attack speed is not haste
  const off = c.adviseBuild(args);
  assert.equal(off.base.shortfall, 134);
  assert.deepEqual(off.items.map((x) => x.name), ['기본 가속템']);
  // with it: need 150, have 100; +40% AS = +26 haste, +25% AS = +16.25
  const on = c.adviseBuild({ ...args, mods: { purist: true } });
  assert.equal(on.base.shortfall, 50);
  assert.deepEqual(on.items.map((x) => [x.name, x.shortfall]), [['공속템', 24], ['기본 가속템', 25], ['공속 신발', 34]]);
  assert.equal(on.items[0].asHaste, 26);
  assert.equal(on.items[1].asHaste, undefined);
  assert.equal(c.PURIST_AS_RATE, 0.65);
});

test('adviseBuild leaves out items of the other damage kind', () => {
  const ch = champ();
  const catalog = [
    { id: 3161, name: 'AD 기본 가속', price: 3100, haste: 0, ult: 0, basic: 25, immobile: 0, kind: 'ad' },
    { id: 9001, name: 'AP 기본 가속', price: 3000, haste: 0, ult: 0, basic: 20, immobile: 0, kind: 'ap' },
    { id: 9002, name: '탱커 기본 가속', price: 2800, haste: 0, ult: 0, basic: 15, immobile: 0, kind: 'tank' },
  ];
  const args = { champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, owned: [] };
  const names = (profile) => c.adviseBuild({ ...args, profile: { decided: true, ...profile } }).items.map((x) => x.name);
  assert.deepEqual(names({ build: 'ap' }), ['AP 기본 가속']);
  assert.deepEqual(names({ build: 'ad' }), ['AD 기본 가속']);
  // a tank: tank items first although they add less haste
  assert.deepEqual(names({ build: 'tank', damage: 'ap', tankOk: true }), ['탱커 기본 가속', 'AP 기본 가속']);
});

test('adviseBuild keeps attack-speed items for an AP build under 순수주의자', () => {
  const ch = champ();
  const catalog = [{ id: 9003, name: '공속템', price: 2500, haste: 0, ult: 0, basic: 0, immobile: 0, attackSpeed: 50, kind: 'ad' }];
  const args = { champion: ch, abilities: lv(5, 5, 5, 3), haste: 100, items: {}, catalog, owned: [], profile: { build: 'ap', decided: true } };
  assert.equal(c.adviseBuild(args).items.length, 0);
  assert.equal(c.adviseBuild({ ...args, mods: { purist: true } }).items.length, 1);
});

test('no second pair of boots once finished boots are held', () => {
  const champion = { spells: ['Q', 'W', 'E', 'R'].map((k) => ({ spellKey: k, name: k, cooldownCoefficients: [8, 8, 8, 8, 8] })) };
  const args = {
    champion, abilities: {}, haste: 0, items: {},
    catalog: [{ id: 3158, name: '명석함의 아이오니아 장화', price: 900, haste: 10, kind: 'boots', boots: true }],
  };
  assert.equal(c.adviseBuild({ ...args, owned: [{ id: 3020, name: '마법사의 신발', boots: true }] }).items.length, 0);
  assert.equal(c.adviseBuild({ ...args, owned: [{ id: 1001, name: '장화', boots: false }] }).items.length, 1);
});

test('haste of held components is not counted as gain', () => {
  const champion = { spells: ['Q', 'W', 'E', 'R'].map((k) => ({ spellKey: k, name: k, cooldownCoefficients: [8, 8, 8, 8, 8] })) };
  const args = { champion, abilities: {}, haste: 0, items: {}, catalog: [{ id: 3, name: '완성템', price: 2700, haste: 20, kind: 'ap', from: [2, 9] }] };
  const info = new Map([[2, { id: 2, haste: 10, from: [1] }], [1, { id: 1, haste: 5, from: [] }]]);
  const gain = (owned) => c.adviseBuild({ ...args, owned, info }).items[0].gain;
  assert.equal(gain([]), 20);
  assert.equal(gain([{ id: 2, name: '재료', haste: 10 }]), 10);
  assert.equal(gain([{ id: 1, name: '재료의 재료', haste: 5 }]), 15); // one level deeper
  assert.equal(gain([{ id: 7, name: '무관', haste: 10 }]), 20);
});
