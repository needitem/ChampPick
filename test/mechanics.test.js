'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractMechanics, delaysFromBin } = require('../src/mechanics');

const champ = {
  passive: { name: '패시브', description: '적을 처치하면 기본 스킬의 재사용 대기시간이 2초 감소합니다.' },
  spells: [
    { spellKey: 'q', name: '돌진 베기', description: '적에게 돌진합니다. 이 스킬로 적을 처치하면 재사용 대기시간이 초기화됩니다.' },
    { spellKey: 'w', name: '방패', description: '방패를 얻습니다. 돌진 베기의 재사용 대기시간이 50% 감소합니다.' },
    { spellKey: 'e', name: '회전 베기', description: '3초 동안 회전하며 주변 적을 벱니다. 회전이 끝난 후부터 재사용 대기시간이 시작됩니다.' },
    { spellKey: 'r', name: '집중 포화', description: '정신 집중하여 포격합니다.' },
  ],
};

test('extractMechanics finds resets, reductions and delayed-start skills', () => {
  const m = extractMechanics(champ);
  const q = m.resets.find((r) => r.from === 'Q' && r.target === 'Q');
  assert.equal(q.type, 'reset');
  assert.equal(q.conditional, true);
  const w = m.resets.find((r) => r.from === 'W' && r.target === 'Q');
  assert.equal(w.type, 'percent');
  assert.equal(w.value, 50);
  assert.equal(w.conditional, false);
  const p = m.resets.filter((r) => r.from === 'P');
  assert.deepEqual(p.map((r) => r.target).sort(), ['E', 'Q', 'W']);
  assert.ok(p.every((r) => r.type === 'seconds' && r.value === 2));
  assert.deepEqual(m.delayedKeys, ['E']);
  assert.deepEqual(m.spinKeys, ['E']);
  assert.deepEqual(m.channelKeys, ['R']);
});

test('extractMechanics tolerates missing data', () => {
  assert.deepEqual(extractMechanics(null), { resets: [], delayedKeys: [], spinKeys: [], channelKeys: [] });
});

test('delaysFromBin reads mChannelDuration or a ...Duration data value', () => {
  const bin = {
    'Characters/Test/CharacterRecords/Root': { __type: 'CharacterRecord', spellNames: ['TestQ', 'TestW', 'TestE', 'TestR'] },
    'Characters/Test/Spells/TestE': { mSpell: { mDataValues: [{ mName: 'SlowDuration', mValues: [0, 1, 1, 1, 1, 1, 1] }, { mName: 'SpinDuration', mValues: [3, 3, 3, 3, 3, 3, 3] }] } },
    'Characters/Test/Spells/TestR': { mSpell: { mChannelDuration: [0, 2.5, 2.5, 2.5, 0, 0, 0] } },
  };
  const d = delaysFromBin(bin, 'test', ['E', 'R']);
  assert.deepEqual(d.R.slice(0, 3), [2.5, 2.5, 2.5]);
  assert.deepEqual(d.E, [3, 3, 3, 3, 3, 3]); // SpinDuration wins over SlowDuration
});

test('castTimesFromBin reads mCastTime and skips unknown values', () => {
  const { castTimesFromBin } = require('../src/mechanics');
  const bin = {
    'Characters/Foo/CharacterRecords/Root': { __type: 'CharacterRecord', spellNames: ['FooQ', 'FooW', 'FooE', 'FooR'] },
    'Characters/Foo/Spells/FooQ': { mSpell: { mCastTime: 0.25 } },
    'Characters/Foo/Spells/FooW': { mSpell: {} },
    'Characters/Foo/Spells/FooE': { mSpell: { mCastTime: [0, 0.4, 0.4, 0.4, 0.4, 0.4] } },
    'Characters/Foo/Spells/FooR': { mSpell: { mCastTime: 99 } },
  };
  assert.deepEqual(castTimesFromBin(bin, 'foo'), { Q: 0.25, E: [0.4, 0.4, 0.4, 0.4, 0.4] });
});
