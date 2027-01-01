'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { adviseBuild, rankItems, ID } = require('../src/build');
const { buildProfile } = require('../src/suit');
const { PURIST_AS_RATE } = require('../src/cooldown');

// Champions reduced to what the engine reads; ratios and cooldowns as in patch 26.24.
const champ = (roles, damageType, attackType, cds, texts = {}, play = {}) => ({
  roles,
  tacticalInfo: { damageType, attackType },
  playstyleInfo: play,
  spells: ['Q', 'W', 'E', 'R'].map((k) => ({ spellKey: k, name: k, description: texts[k] || '', cooldownCoefficients: cds[k] })),
});
const flat = (v) => Array(5).fill(v);
const P = 'kPhysical';
const M = 'kMagic';
const CHAMPS = {
  ashe: { ch: champ(['marksman', 'support'], P, 'ranged', { Q: flat(0), W: [18, 15, 12, 9, 6], E: [90, 80, 70, 60, 50], R: [80, 70, 60] }), power: { Q: { ap: 0, ad: 1.3, base: 0 }, W: { ap: 0, ad: 1, base: 200 }, R: { ap: 1.2, ad: 0, base: 600 } }, cc: ['R'] },
  irelia: { ch: champ(['fighter', 'assassin'], P, 'melee', { Q: flat(8), W: flat(12), E: flat(12), R: [125, 105, 85] }), power: { Q: { ap: 0, ad: 0.8, base: 85 }, W: { ap: 1.5, ad: 1.2, base: 150 }, E: { ap: 1, ad: 0, base: 230 } }, target: 'Q+E' },
  shyvana: { ch: champ(['fighter', 'tank'], P, 'melee', { Q: flat(7), W: flat(12), E: flat(12), R: [0, 0, 0] }), power: { Q: { ap: 0.45, ad: 1.65, base: 100 }, W: { ap: 0.65, ad: 0, base: 160 }, E: { ap: 1, ad: 0, base: 200 } }, target: 'W+E' },
  missFortune: { ch: champ(['marksman', 'mage'], P, 'ranged', { Q: flat(7), W: flat(12), E: flat(18), R: [120, 110, 100] }, { E: '매초 마법 피해' }), power: { Q: { ap: 0.35, ad: 1, base: 120 }, R: { ap: 4.5, ad: 10.8, base: 720 }, E: { ap: 1.2, ad: 0, base: 210 } }, target: 'W+E' },
  jayce: { ch: champ(['fighter', 'marksman'], P, 'ranged', { Q: flat(10), W: flat(10), E: flat(16), R: [6, 6, 6] }), power: { Q: { ap: 0, ad: 1.35, base: 260 }, W: { ap: 0.5, ad: 0, base: 300 }, E: { ap: 0, ad: 1, base: 0 } } },
  lucian: { ch: champ(['marksman', 'assassin'], P, 'ranged', { Q: flat(7), W: flat(12), E: flat(16), R: [100, 90, 80] }), power: { Q: { ap: 0, ad: 1, base: 250 }, W: { ap: 0.9, ad: 0, base: 215 } } },
  ahri: { ch: champ(['mage', 'assassin'], M, 'ranged', { Q: flat(7), W: flat(7), E: flat(12), R: [130, 115, 100] }), power: { Q: { ap: 0.5, ad: 0, base: 135 }, W: { ap: 0.4, ad: 0, base: 120 }, E: { ap: 0.85, ad: 0, base: 240 } } },
  leblanc: { ch: champ(['assassin', 'mage'], M, 'ranged', { Q: flat(6), W: flat(12), E: flat(12), R: [60, 50, 40] }), power: { Q: { ap: 0.35, ad: 0, base: 165 }, W: { ap: 0.9, ad: 0, base: 235 }, E: { ap: 0.85, ad: 0, base: 240 }, R: { ap: 0.9, ad: 0, base: 480 } }, cc: ['E'], target: 'W+E' },
  brand: { ch: champ(['mage', 'support'], M, 'ranged', { Q: flat(8), W: flat(9), E: flat(9), R: [100, 90, 80] }, { Q: '불타는 적', W: '불타는 적', E: '불타는 적' }), power: { Q: { ap: 0.65, ad: 0, base: 190 }, W: { ap: 0.87, ad: 0, base: 319 }, E: { ap: 0.6, ad: 0, base: 155 } } },
  sona: { ch: champ(['support', 'mage'], M, 'ranged', { Q: flat(8), W: flat(10), E: flat(14), R: [140, 120, 100] }, { W: '아군의 체력을 회복시킵니다' }, { damage: 2, utility: 2 }), power: { Q: { ap: 0.4, ad: 0, base: 190 } } },
  renekton: { ch: champ(['fighter', 'tank'], P, 'melee', { Q: flat(7), W: flat(9), E: flat(14), R: [120, 100, 80] }, {}, { mobility: 2 }), power: { Q: { ap: 0, ad: 1.4, base: 270 }, W: { ap: 0, ad: 2.25, base: 195 } } },
  maokai: { ch: champ(['tank', 'support'], M, 'melee', { Q: flat(7), W: flat(12), E: flat(12), R: [130, 110, 90] }), power: { Q: { ap: 0.5, ad: 0, base: 255 }, W: { ap: 0.4, ad: 0, base: 160 } } },
};

const item = (id, name, kind, over = {}) => ({ id, name, price: 2900, haste: 0, ult: 0, basic: 0, immobile: 0, attackSpeed: 0, kind, boots: false, mana: false, from: [], ...over });
const CATALOG = [
  item(ID.shadowflame, '그림자불꽃', 'ap'),
  item(ID.rabadon, '라바돈의 죽음모자', 'ap'),
  item(ID.luden, '루덴의 메아리', 'ap', { haste: 10, mana: true }),
  item(ID.malignance, '악의', 'ap', { haste: 15, ult: 20, mana: true }),
  item(ID.mandate, '제국의 명령', 'ap', { haste: 20, immobile: 20 }),
  item(ID.liandry, '리안드리의 고통', 'ap'),
  item(ID.blackfire, '어둠불꽃 횃불', 'ap', { haste: 20, mana: true }),
  item(ID.cosmic, '우주의 추진력', 'ap', { haste: 25 }),
  item(ID.moonstone, '월석 재생기', 'support', { haste: 20 }),
  item(ID.hubris, '오만', 'ad', { haste: 10 }),
  item(ID.infinity, '무한의 대검', 'ad'),
  item(ID.collector, '징수의 총', 'ad'),
  item(ID.deathsDance, '죽음의 무도', 'bruiser', { haste: 15 }),
  item(ID.heartsteel, '강철심장', 'tank'),
  item(ID.frozenHeart, '얼어붙은 심장', 'tank', { haste: 20, mana: true }),
  item(ID.sorcerer, '마법사의 신발', 'boots', { boots: true, price: 1100 }),
  item(ID.ionian, '명석함의 아이오니아 장화', 'boots', { boots: true, haste: 10, price: 900 }),
];
const held = (id) => {
  const c = CATALOG.find((x) => x.id === id);
  return { id, name: c.name, base: '', boots: c.boots, mana: c.mana, haste: c.haste, kind: c.kind, price: c.price, from: [] };
};
const ctx = (name, over = {}) => {
  const c = CHAMPS[name];
  const owned = over.owned || [];
  return {
    champion: c.ch, abilities: {}, haste: owned.reduce((h, o) => h + o.haste, 0), mods: null, items: { immobileKeys: c.cc || [] },
    catalog: CATALOG, owned, info: new Map(), target: c.target, power: c.power, resourceType: 'MANA',
    profile: buildProfile(c.ch, owned), ...over,
  };
};
const names = (name, over) => rankItems(ctx(name, over)).items.map((x) => x.c.name);

test('the first item is what the build is about, haste or not', () => {
  const first = Object.fromEntries(Object.keys(CHAMPS).map((n) => [n, names(n)[0]]));
  assert.deepEqual(first, {
    ashe: '악의',
    missFortune: '어둠불꽃 횃불',
    irelia: '죽음의 무도',
    shyvana: '그림자불꽃',
    jayce: '오만',
    lucian: '무한의 대검',
    ahri: '그림자불꽃',
    leblanc: '그림자불꽃',
    brand: '어둠불꽃 횃불',
    sona: '월석 재생기',
    renekton: '죽음의 무도',
    maokai: '강철심장',
  });
});

test('애쉬: her ultimate scales with AP, so the loop build is 악의 and 제국의 명령', () => {
  assert.deepEqual(names('ashe').slice(0, 2), ['악의', '제국의 명령']);
  assert.equal(names('ashe', { owned: [held(ID.malignance)] })[0], '제국의 명령');
});

test('르블랑 W·E: no ultimate in the loop, so 악의 and 폭풍 쇄도 give way to loop items', () => {
  const catalog = [...CATALOG, item(ID.stormsurge, '폭풍 쇄도', 'ap')];
  const owned = [ID.luden, ID.shadowflame, ID.rabadon].map(held);
  const at = (target) => names('leblanc', { catalog, owned, target });
  const we = at('W+E');
  assert.equal(we[0], '제국의 명령'); // her E roots
  for (const n of ['악의', '폭풍 쇄도']) assert.ok(we.indexOf('어둠불꽃 횃불') < we.indexOf(n), n);
  assert.equal(at('W+R')[0], '악의'); // with the ultimate in the loop it is back
});

test('no tank items outside tanks, no items of the other damage kind', () => {
  const kinds = (n, over) => new Set(rankItems(ctx(n, over)).items.map((x) => x.c.kind));
  for (const n of Object.keys(CHAMPS)) if (!CHAMPS[n].ch.roles.includes('tank')) assert.ok(!kinds(n).has('tank'), n);
  for (const n of ['ashe', 'ahri', 'brand']) assert.ok(!kinds(n).has('ad') && !kinds(n).has('bruiser'), n);
  for (const n of ['irelia', 'jayce', 'lucian', 'renekton']) assert.ok(!kinds(n).has('ap'), n);
});

test('AP or AD follows the two skills being looped', () => {
  const side = (n, over) => rankItems(ctx(n, over)).plan.side;
  assert.equal(side('shyvana'), 'ap');
  assert.equal(side('shyvana', { target: 'Q+W' }), 'ad');
  assert.equal(side('irelia'), 'ad'); // Q and E: both kinds of damage
  assert.equal(side('irelia', { target: 'W+E' }), 'ap');
  assert.equal(side('shyvana', { power: {} }), 'ad'); // nothing readable: the champion's own damage
  // one readable skill is too little to turn a marksman AP
  assert.equal(side('ashe', { power: { R: { ap: 1.2, ad: 0, base: 600 } } }), 'ad');
});

test('the build picked by the user wins over the skills and the items held', () => {
  const plan = (n, over) => rankItems(ctx(n, over)).plan;
  assert.equal(plan('irelia', { side: 'ap' }).side, 'ap');
  assert.equal(plan('irelia', { side: 'ap', owned: [held(ID.deathsDance)] }).side, 'ap');
  assert.equal(plan('ashe', { side: 'ad' }).side, 'ad');
  assert.equal(plan('ashe', { side: 'ad' }).picked, 'ad');
  assert.equal(plan('ashe', { side: 'x' }).picked, null);
  assert.equal(names('irelia', { side: 'ap' })[0], '그림자불꽃');
  assert.equal(plan('irelia').both, true);
  assert.equal(plan('ahri').both, false); // no AD skill: nothing to choose
});

test('a finished item switches the build; one tank item does not', () => {
  assert.equal(rankItems(ctx('ashe', { owned: [held(ID.infinity)] })).plan.side, 'ad');
  assert.equal(rankItems(ctx('ahri', { owned: [held(ID.heartsteel)] })).plan.side, 'ap');
});

test('haste counts for more when it completes the loop', () => {
  const at = (haste) => rankItems(ctx('ahri', { haste }));
  assert.equal(at(0).base.required, 234);
  const score = (r, id) => r.items.find((x) => x.c.id === id).score;
  const gap = (r) => score(r, ID.cosmic) - score(r, ID.shadowflame);
  assert.ok(gap(at(215)) > gap(at(0))); // 215 + 25 reaches 234
  assert.equal(at(215).items.find((x) => x.c.id === ID.cosmic).after.shortfall, 0);
});

test('with the loop complete, damage items are still advised', () => {
  const a = adviseBuild(ctx('ahri', { haste: 300 }));
  assert.equal(a.base.shortfall, 0);
  assert.equal(a.augments.length, 0);
  assert.equal(a.items[0].name, '그림자불꽃');
  assert.equal(a.items[0].gain, 0);
  assert.equal(a.items[0].role, '피해');
});

test('not twice: the same item, what it was transformed from, boots; nothing with full slots', () => {
  assert.ok(!names('ahri', { owned: [held(ID.shadowflame)] }).includes('그림자불꽃'));
  assert.ok(!names('ahri', { owned: [{ ...held(ID.luden), name: '변환템', base: '루덴의 메아리' }] }).includes('루덴의 메아리'));
  assert.ok(rankItems(ctx('ahri')).boots);
  assert.equal(rankItems(ctx('ahri', { owned: [held(ID.sorcerer)] })).boots, null);
  const six = [ID.shadowflame, ID.rabadon, ID.luden, ID.malignance, ID.liandry, ID.sorcerer].map(held);
  assert.equal(names('ahri', { owned: six }).length, 0);
});

test('haste of held components is not counted as gain', () => {
  const catalog = [item(ID.cosmic, '우주의 추진력', 'ap', { haste: 25, from: [2, 9] })];
  const info = new Map([[2, { id: 2, haste: 10, from: [1] }], [1, { id: 1, haste: 5, from: [] }]]);
  const gain = (owned) => adviseBuild({ ...ctx('ahri'), haste: 0, catalog, info, owned }).items[0].gain;
  assert.equal(gain([]), 25);
  assert.equal(gain([{ id: 2, name: '재료', haste: 10 }]), 15);
  assert.equal(gain([{ id: 1, name: '재료의 재료', haste: 5 }]), 20); // one level deeper
});

test('순수주의자: attack speed counts as haste, also for an AP build', () => {
  const catalog = [item(3087, '공속템', 'ad', { attackSpeed: 40 })];
  const run = (mods) => adviseBuild({ ...ctx('ahri'), catalog, haste: 100, mods });
  assert.equal(run(null).items.length, 0);
  const on = run({ purist: true }).items[0];
  assert.equal(on.asHaste, 26);
  assert.equal(on.gain, 26);
  assert.equal(PURIST_AS_RATE, 0.65);
});

test('missing game data: no ratios, no roles, empty catalog', () => {
  const r = adviseBuild({ ...ctx('ahri'), power: {} });
  assert.equal(r.items[0].name, '그림자불꽃');
  const bare = { spells: CHAMPS.ahri.ch.spells };
  assert.ok(adviseBuild({ champion: bare, abilities: {}, haste: 0, catalog: CATALOG }).items.length > 0);
  assert.deepEqual(adviseBuild({ champion: bare, abilities: {}, haste: 0, catalog: [] }).items, []);
});
