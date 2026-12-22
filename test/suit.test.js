'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { itemKind, buildProfile, suitTier } = require('../src/suit');

const ASHE = { roles: ['marksman', 'support'], tacticalInfo: { damageType: 'kPhysical', attackType: 'ranged' }, playstyleInfo: { utility: 2 } };
const LEONA = { roles: ['tank', 'support'], tacticalInfo: { damageType: 'kMagic', attackType: 'melee' } };
const SORAKA = { roles: ['support', 'mage'], tacticalInfo: { damageType: 'kMagic', attackType: 'ranged' }, playstyleInfo: { utility: 3 } };

test('itemKind from the store categories', () => {
  assert.equal(itemKind(['Armor', 'Mana', 'Aura', 'AbilityHaste']), 'tank'); // 얼어붙은 심장
  assert.equal(itemKind(['Health', 'SpellBlock', 'Armor', 'AttackSpeed']), 'tank'); // 밴들파이프
  assert.equal(itemKind(['SpellBlock', 'AttackSpeed', 'OnHit']), 'ad'); // 마법사의 최후
  assert.equal(itemKind(['Health', 'Damage', 'AbilityHaste']), 'bruiser');
  assert.equal(itemKind(['Damage', 'CriticalStrike', 'ManaRegen']), 'ad'); // 정수 약탈자
  assert.equal(itemKind(['SpellDamage', 'Mana']), 'ap');
  assert.equal(itemKind(['AttackSpeed', 'SpellDamage']), 'mixed');
  assert.equal(itemKind(['AttackSpeed', 'Boots']), 'boots');
  assert.equal(itemKind(['SpellDamage', 'ManaRegen']), 'support'); // 구원
  assert.equal(itemKind(['SpellDamage', 'ManaRegen'], '', true), 'ap'); // 제국의 명령
  assert.equal(itemKind(['Health', 'SpellDamage'], '<stats><attention>10%</attention> 체력 회복 및 보호막</stats>'), 'support');
});

test('buildProfile: items held first, by gold, then the champion', () => {
  assert.equal(buildProfile(ASHE, []).build, 'ad');
  assert.equal(buildProfile(ASHE, []).decided, false);
  const ap = buildProfile(ASHE, [{ kind: 'ap', price: 2700 }, { kind: 'ad', price: 350 }]);
  assert.equal(ap.build, 'ap');
  assert.equal(ap.decided, true);
  assert.equal(buildProfile(LEONA, []).build, 'tank');
  assert.equal(buildProfile(LEONA, [{ kind: 'ap', price: 2700 }]).build, 'ap');
  assert.equal(buildProfile(null, null).build, '');
});

test('a marksman never gets tank or heal items', () => {
  for (const owned of [[], [{ kind: 'ap', price: 2700 }], [{ kind: 'ad', price: 3000 }]]) {
    const p = buildProfile(ASHE, owned);
    assert.equal(suitTier({ kind: 'tank' }, p), null);
    assert.equal(suitTier({ kind: 'support' }, p), null);
  }
});

test('AD champion before the first item: AP loop items stay open', () => {
  const start = buildProfile(ASHE, []);
  assert.equal(suitTier({ kind: 'ap', ult: 20 }, start), 0); // 악의
  assert.equal(suitTier({ kind: 'ap' }, start), null);
  assert.equal(suitTier({ kind: 'bruiser' }, start), 1); // ranged: second choice
  assert.equal(suitTier({ kind: 'ap', ult: 20 }, buildProfile(ASHE, [{ kind: 'ad', price: 3000 }])), null);
});

test('tanks and healers keep their own items', () => {
  assert.equal(suitTier({ kind: 'tank' }, buildProfile(LEONA, [])), 0);
  assert.equal(suitTier({ kind: 'ap' }, buildProfile(LEONA, [])), 1);
  assert.equal(suitTier({ kind: 'support' }, buildProfile(SORAKA, [])), 1);
  assert.equal(suitTier({ kind: 'tank' }, buildProfile(SORAKA, [])), null);
});
