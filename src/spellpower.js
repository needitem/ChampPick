'use strict';

// What each skill's damage scales with, from CommunityDragon's champion
// .bin.json (the formulas behind the skill tooltips):
//   { Q: { ap, ad, base }, ... }   per point of AP / AD, and flat damage at max rank
// A skill deals AP damage on a marksman now and then (애쉬 R, 미스 포츈 E), and
// the archmage loop repeats exactly those skills, so the build follows the
// ratios and not the champion's class. Skills without a readable formula are
// left out (확인 필요 per patch).

const KEYS = ['Q', 'W', 'E', 'R'];
const AD_STAT = 2; // mStat: none = ability power, 2 = attack damage

// Data values come as { mName, mValues } or, in newer files, { name, values }.
function dataValues(mSpell) {
  const out = new Map();
  for (const d of (mSpell && (mSpell.DataValues || mSpell.mDataValues)) || []) {
    const name = d && (d.name || d.mName);
    const values = d && (d.values || d.mValues);
    if (name && Array.isArray(values)) out.set(String(name).toLowerCase(), values);
  }
  return out;
}

// The rank-0 entry comes first, so the top rank is 5 (R: 3).
function atTopRank(values, key) {
  const v = values && values[Math.min(key === 'R' ? 3 : 5, values.length - 1)];
  return Number.isFinite(v) ? v : 0;
}

function spellsOf(bin, alias) {
  const all = Object.entries(bin || {});
  const rec = all.map(([, v]) => v).find((v) => v && v.__type === 'CharacterRecord');
  const byPath = new Map(all.map(([k, v]) => [k.toLowerCase(), v]));
  const out = {};
  ((rec && rec.spellNames) || []).slice(0, 4).forEach((name, i) => {
    const s = byPath.get(('characters/' + alias + '/spells/' + name).toLowerCase());
    if (s) out[KEYS[i]] = s.mSpell || s;
  });
  return out;
}

const ZERO = { ap: 0, ad: 0, base: 0 };
const add = (a, b) => ({ ap: a.ap + b.ap, ad: a.ad + b.ad, base: a.base + b.base });
const scale = (a, n) => ({ ap: a.ap * n, ad: a.ad * n, base: a.base * n });

function readPart(part, dv, key, depth = 0) {
  if (!part || depth > 6) return ZERO;
  const named = (n) => atTopRank(dv.get(String(n || '').toLowerCase()), key);
  const byStat = (coef) => {
    if (part.mStat == null || part.mStat === 0) return { ...ZERO, ap: coef };
    return part.mStat === AD_STAT ? { ...ZERO, ad: coef } : ZERO;
  };
  switch (part.__type) {
    case 'NamedDataValueCalculationPart':
      return { ...ZERO, base: named(part.mDataValue) };
    case 'NumberCalculationPart':
      return { ...ZERO, base: part.mNumber || 0 };
    case 'StatByCoefficientCalculationPart':
      return byStat(part.mCoefficient || 0);
    case 'StatByNamedDataValueCalculationPart':
      return byStat(named(part.mDataValue));
    case 'StatBySubPartCalculationPart':
      return byStat(readPart(part.mSubpart, dv, key, depth + 1).base);
    case 'SumOfSubPartsCalculationPart':
      return (part.mSubparts || []).reduce((s, p) => add(s, readPart(p, dv, key, depth + 1)), ZERO);
    case 'ProductOfSubPartsCalculationPart': {
      const a = readPart(part.mPart1, dv, key, depth + 1);
      const b = readPart(part.mPart2, dv, key, depth + 1);
      const flat = (x) => !x.ap && !x.ad;
      return flat(a) ? scale(b, a.base) : flat(b) ? scale(a, b.base) : ZERO;
    }
    default:
      return ZERO;
  }
}

function readCalc(calcs, name, dv, key, depth = 0) {
  const c = calcs[name];
  if (!c || depth > 3) return ZERO;
  const sum = c.mModifiedGameCalculation
    ? readCalc(calcs, c.mModifiedGameCalculation, dv, key, depth + 1)
    : (c.mFormulaParts || []).reduce((s, p) => add(s, readPart(p, dv, key)), ZERO);
  const m = c.mMultiplier ? readPart(c.mMultiplier, dv, key).base : 1;
  return m > 0 && m <= 20 ? scale(sum, m) : sum;
}

// Compared at a mid-game build of either kind.
const MID = { ap: 400, ad: 250 };
const worth = (r) => r.ap * MID.ap + r.ad * MID.ad + Math.min(r.base, 1500);

const NOT_DAMAGE = /heal|shield|armor|resist|speed|slow|duration|cooldown|haste|health|regen|mana|range/i;

function powerFromBin(bin, alias) {
  const out = {};
  for (const [key, m] of Object.entries(spellsOf(bin, alias))) {
    const calcs = m.mSpellCalculations || {};
    const dv = dataValues(m);
    let best = null;
    for (const [name, c] of Object.entries(calcs)) {
      if (!c || NOT_DAMAGE.test(name)) continue;
      const r = readCalc(calcs, name, dv, key);
      if (!(r.ap > 0 || r.ad > 0) || r.ap > 10 || r.ad > 15) continue;
      const named = /damage|dmg/i.test(name);
      const w = worth(r);
      if (!best || (named && !best.named) || (named === best.named && w > best.w)) best = { r, w, named };
    }
    if (best) out[key] = { ap: round(best.r.ap), ad: round(best.r.ad), base: Math.round(best.r.base) };
  }
  return out;
}

const round = (n) => Math.round(n * 1000) / 1000;

module.exports = { powerFromBin, dataValues, spellsOf, KEYS };
