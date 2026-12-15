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

const sp = (key, name, description) => ({ spellKey: key, name, description });

test('cooldown cuts between skills: named, other basics, every skill, other casts', () => {
  const { refundsFromResets } = require('../src/mechanics');
  const zilean = extractMechanics({
    spells: [sp('q', '시간 폭탄', '폭탄'), sp('w', '되감기', '다른 기본 스킬의 재사용 대기시간이 10초 감소합니다.'), sp('e', '시간 왜곡', 'x'), sp('r', '시간 역행', 'x')],
  });
  assert.deepEqual(zilean.resets.map((r) => [r.from, r.target, r.value, r.use]), [['W', 'Q', 10, 'yes'], ['W', 'E', 10, 'yes']]);
  const ryze = extractMechanics({
    spells: [sp('q', '과부하', '라이즈가 다른 기본 스킬을 사용하면 과부하의 재사용 대기시간이 초기화됩니다.'), sp('w', '룬 감옥', 'x'), sp('e', '주문 플럭스', 'x'), sp('r', '공간 왜곡', 'x')],
  });
  assert.deepEqual(refundsFromResets(ryze.resets), {
    W: { Q: { seconds: 0, percent: 0, reset: true, hit: false } },
    E: { Q: { seconds: 0, percent: 0, reset: true, hit: false } },
  });
  const ezreal = extractMechanics({
    spells: [sp('q', '신비한 화살', '적에게 적중하면 모든 스킬의 재사용 대기시간이 1.5초 감소합니다.'), sp('w', 'w', 'x'), sp('e', 'e', 'x'), sp('r', 'r', 'x')],
  });
  assert.deepEqual(ezreal.resets.map((r) => r.target), ['Q', 'W', 'E', 'R']);
  assert.ok(ezreal.resets.every((r) => r.use === 'hit' && r.value === 1.5));
  assert.deepEqual(refundsFromResets(ezreal.resets), {}); // hit-only cuts are shown, not counted
});

test('kill-conditioned and passive cuts are shown but not calculated', () => {
  const { refundsFromResets } = require('../src/mechanics');
  const m = extractMechanics(champ);
  assert.equal(m.resets.find((r) => r.from === 'Q').use, 'no'); // 처치하면 초기화
  assert.ok(m.resets.filter((r) => r.from === 'P').every((r) => r.use === 'no'));
  assert.deepEqual(refundsFromResets(m.resets), { W: { Q: { seconds: 0, percent: 50, reset: false, hit: false } } });
});

test('a skill named as the trigger, not the target (키아나 W resets Q)', () => {
  const { refundsFromResets } = require('../src/mechanics');
  const q = (qd, wd) => extractMechanics({
    spells: [sp('q', '익스탈의 칼날', qd), sp('w', '지형 조작', wd), sp('e', '대담함', 'x'), sp('r', '최고의 재능', 'x')],
  });
  const onQ = q('지형 조작으로 원소를 획득하면 재사용 대기시간이 초기화됩니다.', '돌진합니다.');
  const onW = q('휘두릅니다.', '원소를 얻으면 익스탈의 칼날의 재사용 대기시간이 초기화됩니다.');
  for (const m of [onQ, onW]) {
    assert.deepEqual(refundsFromResets(m.resets), { W: { Q: { seconds: 0, percent: 0, reset: true, hit: false } } });
  }
});
