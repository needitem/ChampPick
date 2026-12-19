'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ih = require('../src/itemhaste');

test('generalHaste reads the stats block in either word order', () => {
  assert.equal(ih.generalHaste('<mainText><stats><attention>20</attention> 스킬 가속<br>주문력 80</stats></mainText>'), 20);
  assert.equal(ih.generalHaste('<mainText><stats>스킬 가속 <attention>15</attention></stats></mainText>'), 15);
  assert.equal(ih.generalHaste('<mainText><stats>기본 스킬 가속 25</stats></mainText>'), 0);
  assert.equal(ih.generalHaste('<mainText><stats>주문력 80</stats><passive>스킬 가속이 20 증가</passive></mainText>'), 0);
});

test('parseItemCatalog keeps buyable completed haste items, one per name', () => {
  const items = [
    { id: 3118, name: '악의', priceTotal: 2800, from: [3916], to: [], description: '<stats><attention>20</attention> 스킬 가속</stats><passive>궁극기 가속이 20 증가합니다.</passive>' },
    { id: 223118, name: '악의', priceTotal: 2800, from: [3916], to: [], description: '<stats><attention>20</attention> 스킬 가속</stats>' },
    { id: 3057, name: '광휘의 검', priceTotal: 700, to: [3078], description: '<stats><attention>10</attention> 스킬 가속</stats>' },
    { id: 3158, name: '명석함의 아이오니아 장화', priceTotal: 900, to: [999], categories: ['Boots'], description: '<stats><attention>10</attention> 스킬 가속</stats>' },
    { id: 1, name: '체력 물약', priceTotal: 50, to: [], description: '<stats></stats>' },
    { id: 2, name: '전용템', priceTotal: 3000, to: [], requiredChampion: 'Gangplank', description: '<stats>20 스킬 가속</stats>' },
  ];
  const cat = ih.parseItemCatalog(items);
  const names = cat.map((x) => x.name).sort();
  assert.deepEqual(names, ['명석함의 아이오니아 장화', '악의']);
  const mal = cat.find((x) => x.name === '악의');
  assert.equal(mal.id, 3118);
  assert.equal(mal.haste, 20);
  assert.equal(mal.ult, 20);
});

test('sumItemHaste counts a unique item once', () => {
  const eff = ih.parseItemEffects([{ id: 7, name: '쇼진의 창', description: '<passive>기본 스킬 가속이 25 증가합니다.</passive>' }]);
  const sum = ih.sumItemHaste([7, 7], eff);
  assert.equal(sum.basic, 25);
});

test('traitsFromBin marks skills with a Spin trait tag', () => {
  const bin = {
    'Characters/Foo/CharacterRecords/Root': { __type: 'CharacterRecord', spellNames: ['FooQ', 'FooW', 'FooE', 'FooR'] },
    'Characters/Foo/Spells/FooQ': { mSpell: { mSpellTags: ['Trait_Damage'] } },
    'Characters/Foo/Spells/FooE': { mSpell: { mSpellTags: ['Trait_SpinningAbility'] } },
  };
  assert.deepEqual(ih.traitsFromBin(bin, 'foo').spinKeys, ['E']);
});

test('attackSpeed reads bonus attack speed from the stats block', () => {
  assert.equal(ih.attackSpeed('<mainText><stats><attention>35%</attention> 공격 속도<br>공격력 40</stats></mainText>'), 35);
  assert.equal(ih.attackSpeed('<mainText><stats>공격 속도 <attention>25%</attention></stats></mainText>'), 25);
  assert.equal(ih.attackSpeed('<mainText><stats>주문력 80</stats><passive>공격 속도가 30% 증가</passive></mainText>'), 0);
});

test('parseItemCatalog keeps attack-speed items for 순수주의자', () => {
  const cat = ih.parseItemCatalog([
    { id: 3006, name: '광전사의 군화', priceTotal: 1100, to: [], categories: ['Boots'], description: '<stats><attention>25%</attention> 공격 속도</stats>' },
    { id: 3031, name: '무한의 대검', priceTotal: 3450, from: [1038], to: [], description: '<stats>공격력 65</stats>' },
  ]);
  assert.deepEqual(cat.map((x) => [x.name, x.attackSpeed]), [['광전사의 군화', 25]]);
});

test('damageClass sorts items by their store categories', () => {
  assert.equal(ih.damageClass(['Health', 'Damage', 'AbilityHaste']), 'ad'); // 쇼진의 창
  assert.equal(ih.damageClass(['CriticalStrike', 'AttackSpeed']), 'ad');
  assert.equal(ih.damageClass(['SpellDamage', 'Mana', 'AbilityHaste']), 'ap'); // 악의
  assert.equal(ih.damageClass(['Damage', 'AttackSpeed', 'SpellDamage', 'OnHit']), 'mixed');
  assert.equal(ih.damageClass(['Health', 'Armor', 'AbilityHaste']), 'none');
  assert.equal(ih.damageClass(undefined), 'none');
});

test('buildType follows owned items first, then the champion damage type', () => {
  assert.equal(ih.buildType(['ap', 'ap', 'none'], 'kPhysical'), 'ap');
  assert.equal(ih.buildType(['ad', 'none'], 'kMagic'), 'ad');
  assert.equal(ih.buildType([], 'kMagic'), 'ap');
  assert.equal(ih.buildType(['none'], 'kPhysical'), 'ad');
  assert.equal(ih.buildType(['ap', 'ad'], 'kMixed'), '');
  assert.equal(ih.buildType([], undefined), '');
});

test('parseItemCatalog records the damage class', () => {
  const cat = ih.parseItemCatalog([
    { id: 3161, name: '쇼진의 창', priceTotal: 3100, from: [3044], to: [], categories: ['Health', 'Damage', 'AbilityHaste'], description: '<stats>스킬 가속 20</stats><passive>기본 스킬 가속이 25 증가합니다.</passive>' },
  ]);
  assert.equal(cat[0].dmg, 'ad');
});

test('generalHaste reads the haste line, not a number from the line before', () => {
  const frozenHeart = '<mainText><stats>방어력 <attention> 75</attention><br>마나 <attention> 400</attention><br>스킬 가속 <attention> 20</attention></stats><br><br><passive>혹한의 포옹</passive></mainText>';
  assert.equal(ih.generalHaste(frozenHeart), 20);
  assert.equal(ih.generalHaste('<stats>주문력 <attention>90</attention><br>마나 <attention>300</attention></stats>'), 0);
});

test('damageClass counts attack-speed items as AD, boots aside', () => {
  assert.equal(ih.damageClass(['AttackSpeed', 'CooldownReduction', 'OnHit']), 'ad'); // 서풍
  assert.equal(ih.damageClass(['AttackSpeed', 'Boots']), 'none'); // 광전사의 군화
  assert.equal(ih.damageClass(['AttackSpeed', 'SpellDamage', 'OnHit']), 'mixed'); // 내셔의 이빨
});

test('itemsOnMap keeps the items sold on one map', () => {
  const dd = { data: { 3118: { maps: { 11: true, 12: true, 30: false } }, 447123: { maps: { 11: false, 12: false, 30: true } }, 126697: { maps: { 12: true } } } };
  assert.deepEqual([...ih.itemsOnMap(dd, 12)].sort((a, b) => a - b), [3118, 126697]);
  assert.deepEqual([...ih.itemsOnMap(dd, 30)], [447123]);
  assert.equal(ih.itemsOnMap(null, 12).size, 0);
});

test('parseItemCatalog filters by map before choosing one entry per name', () => {
  const desc = '<stats>스킬 가속 <attention>20</attention></stats>';
  const items = [
    { id: 6697, name: '오만', priceTotal: 3000, from: [1], to: [], description: desc },
    { id: 126697, name: '오만', priceTotal: 3000, from: [1], to: [], description: desc },
    { id: 447123, name: '조종의 손아귀', priceTotal: 2750, from: [1], to: [], description: desc },
  ];
  const onMap = new Set([126697]);
  const cat = ih.parseItemCatalog(items, (id) => onMap.has(id));
  assert.deepEqual(cat.map((c) => c.id), [126697]);
  assert.equal(ih.parseItemCatalog(items).length, 2); // no filter: lower id per name
});

test('parseItemCatalog skips special items with no recipe', () => {
  const desc = '<stats>스킬 가속 <attention>25</attention></stats>';
  const items = [
    { id: 223069, name: '공허의 불길', priceTotal: 6000, from: [], to: [], description: desc },
    { id: 3177, name: '수호자의 검', priceTotal: 950, from: [], to: [], description: desc },
    { id: 3003, name: '대천사의 지팡이', priceTotal: 2900, from: [3070, 1058], to: [], description: desc },
  ];
  assert.deepEqual(ih.parseItemCatalog(items).map((c) => c.name).sort(), ['대천사의 지팡이', '수호자의 검']);
});