'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { powerFromBin } = require('../src/spellpower');

const stat = (over) => ({ __type: 'StatByNamedDataValueCalculationPart', ...over });
const base = (name) => ({ __type: 'NamedDataValueCalculationPart', mDataValue: name });
const bin = (mSpell) => ({
  rec: { __type: 'CharacterRecord', spellNames: ['A/Q', 'A/W', 'A/E', 'A/R'] },
  'Characters/Test/Spells/A/R': { mSpell },
});

test('reads AP and AD ratios and the top-rank base damage', () => {
  const p = powerFromBin(
    bin({
      DataValues: [{ name: 'Dmg', values: [0, 200, 400, 600, 800] }, { name: 'APRatio', values: [1.2, 1.2, 1.2, 1.2] }, { name: 'ADRatio', values: [0, 0.5, 0.5, 0.5] }],
      mSpellCalculations: { TotalDamage: { mFormulaParts: [base('Dmg'), stat({ mDataValue: 'apratio' }), stat({ mStat: 2, mDataValue: 'ADRatio' })] } },
    }),
    'test'
  );
  assert.deepEqual(p, { R: { ap: 1.2, ad: 0.5, base: 600 } });
});

test('reads the older data value names; heals and shields are not damage', () => {
  const m = (name) => bin({ mDataValues: [{ mName: 'AP', mValues: [1, 1, 1, 1] }], mSpellCalculations: { [name]: { mFormulaParts: [stat({ mDataValue: 'AP' })] } } });
  assert.equal(powerFromBin(m('Damage'), 'test').R.ap, 1);
  assert.deepEqual(powerFromBin(m('ShieldAmount'), 'test'), {});
});

test('a modified calculation is scaled; broken data gives nothing', () => {
  const p = powerFromBin(
    bin({
      mSpellCalculations: {
        HitDamage: { mFormulaParts: [{ __type: 'StatByCoefficientCalculationPart', mCoefficient: 0.5 }] },
        TotalDamage: { mModifiedGameCalculation: 'HitDamage', mMultiplier: { __type: 'NumberCalculationPart', mNumber: 3 } },
      },
    }),
    'test'
  );
  assert.equal(p.R.ap, 1.5);
  assert.deepEqual(powerFromBin(null, 'test'), {});
  assert.deepEqual(powerFromBin({}, 'test'), {});
});
