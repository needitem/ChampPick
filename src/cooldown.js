'use strict';

// Pure cooldown math, kept free of Electron/network so it can be tested alone.
//
// Per-skill haste H = general haste (from the live API)
//                   + augment haste for that skill (빵과 버터/잼/치즈: Q/W/E +100)
//                   + item haste for that skill (궁극기 / 기본 스킬 / 이동 불가)
// actual = base * (100 / (100 + H) - c)
//   c = extra cooldown reduction additive with haste reduction
//       (순수주의자 10%p, same model as dududurit.netlify.app)
// Base values come from the client's champion data (cooldownCoefficients per
// rank). Ammo (charge) skills use their recharge time instead.

const KEYS = ['Q', 'W', 'E', 'R'];

// 아수라장 augments that change cooldowns (values: 확인 필요 each patch).
// Each "bread" augment gives +100 ability haste to one basic ability.
const AUGMENTS = [
  { id: 'breadAndButter', label: '빵과 버터', key: 'Q', haste: 100 },
  { id: 'breadAndJam', label: '빵과 잼', key: 'W', haste: 100 },
  { id: 'breadAndCheese', label: '빵과 치즈', key: 'E', haste: 100 },
  { id: 'purist', label: '순수주의자', cdr: 0.1 }, // extra 10%p, additive with haste reduction
];
const ARCHMAGE_REFUND = 0.3; // 대마법사: 30% of the cast skill's base cooldown

const DEFAULT_MODS = Object.fromEntries(AUGMENTS.map((a) => [a.id, false]));

function round2(n) {
  return Math.round(n * 100) / 100;
}

function normalizeMods(m) {
  const src = m || {};
  return Object.fromEntries(AUGMENTS.map((a) => [a.id, !!src[a.id]]));
}

// Haste added on top of the general ability haste for one skill.
// items: { ult, basic, immobile, immobileKeys: ['Q', ...] } (optional)
function extraHaste(key, mods, items) {
  let h = AUGMENTS.reduce((sum, a) => (mods[a.id] && a.key === key ? sum + a.haste : sum), 0);
  if (items) {
    h += key === 'R' ? items.ult || 0 : items.basic || 0;
    if ((items.immobileKeys || []).includes(key)) h += items.immobile || 0;
  }
  return h;
}

function extraCdr(mods) {
  return AUGMENTS.reduce((c, a) => (mods[a.id] && a.cdr ? c + a.cdr : c), 0);
}

// Fraction of the base cooldown that remains.
function cooldownFactor(haste, cdr) {
  const h = Number.isFinite(haste) && haste > 0 ? haste : 0;
  return Math.max(0, 100 / (100 + h) - (cdr || 0));
}

function rankValue(arr, rankIndex) {
  if (!Array.isArray(arr) || arr.length === 0) return 0;
  const v = arr[Math.min(rankIndex, arr.length - 1)];
  return Number.isFinite(v) ? v : 0;
}

// spell: one entry of champion.spells (cooldownCoefficients, ammo, maxLevel...)
// level: current ability level (0 = not learned yet -> rank 1 preview)
function spellCooldown(spell, level, haste, cdr = 0) {
  const rankIndex = Math.max(0, (level || 0) - 1);
  const maxAmmo = rankValue(spell && spell.ammo && spell.ammo.maxAmmo, rankIndex);
  const isAmmo = maxAmmo > 0;
  const base = isAmmo
    ? rankValue(spell.ammo.ammoRechargeTime, rankIndex)
    : rankValue(spell && spell.cooldownCoefficients, rankIndex);
  const actual = base > 0 ? round2(base * cooldownFactor(haste, cdr)) : 0;
  return { base: round2(base), actual, isAmmo, maxAmmo };
}

// Base cooldown for every rank: R has 3 ranks, basic abilities 5.
function rankCooldowns(spell, key) {
  const max = key === 'R' ? 3 : 5;
  const out = [];
  for (let lv = 1; lv <= max; lv++) out.push(spellCooldown(spell, lv, 0).base);
  return out;
}

// champion: LCU /lol-game-data/assets/v1/champions/{id}.json
// abilities: activeplayer.abilities ({ Q: { abilityLevel }, ... })
function computeAll(champion, abilities, abilityHaste, modsIn, items) {
  const mods = normalizeMods(modsIn);
  const cdr = extraCdr(mods);
  const spells = (champion && champion.spells) || [];
  const reduction = round2((1 - cooldownFactor(abilityHaste, cdr)) * 100);
  const rows = KEYS.map((key) => {
    const spell = spells.find((s) => (s.spellKey || '').toUpperCase() === key) || null;
    const level = (abilities && abilities[key] && abilities[key].abilityLevel) || 0;
    const extra = extraHaste(key, mods, items);
    const haste = (abilityHaste || 0) + extra;
    const cd = spell ? spellCooldown(spell, level, haste, cdr) : { base: 0, actual: 0, isAmmo: false, maxAmmo: 0 };
    return {
      key,
      level,
      ranks: spell ? rankCooldowns(spell, key) : [],
      name: spell ? spell.name : key,
      iconPath: spell ? spell.abilityIconPath : null,
      extraHaste: extra,
      haste: round2(haste),
      ...cd,
    };
  });
  return { reduction, rows };
}

// Archmage-style mutual reset: casting A refunds p * base(A) seconds of B's
// cooldown and vice versa. Returns the minimum GENERAL ability haste needed,
// given each skill's extra haste and the additive cdr.
//   cd(B) = B * (100 / (100 + AH + eB) - c) <= p * A
//   => AH >= 100 / (p * A / B + c) - 100 - eB
function requiredHaste(a, b, opts = {}) {
  const p = opts.refund != null ? opts.refund : 0.3;
  const c = opts.cdr != null ? opts.cdr : opts.purist ? 0.1 : 0;
  const ea = opts.extraA || 0;
  const eb = opts.extraB || 0;
  if (!(a > 0) || !(b > 0)) return null;
  const need = (x, y, ey) => {
    const k = (p * x) / y + c;
    if (k <= 0) return Infinity;
    return k >= 1 ? -Infinity : 100 / k - 100 - ey; // k >= 1: reset even with 0 haste
  };
  const req = Math.max(need(a, b, eb), need(b, a, ea));
  if (!Number.isFinite(req)) return req > 0 ? null : 0;
  // epsilon guards float noise (e.g. 150.0000001 must stay 150)
  return Math.max(0, Math.ceil(req - 1e-9));
}

// Every skill pair, with
//  - current: required haste at the current skill levels (null if not learned)
//  - best:    the reachable level combination (>= current levels) that needs
//             the least haste (ties: fewer total skill points)
// Sorted by best.required, easiest first.
function computePairs(rows, abilityHaste, modsIn) {
  const mods = normalizeMods(modsIn);
  const opts = { refund: ARCHMAGE_REFUND, cdr: extraCdr(mods) };
  const pairs = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      const o = { ...opts, extraA: a.extraHaste || 0, extraB: b.extraHaste || 0 };

      // Skill points cannot be taken back: only levels >= the current ones.
      const minA = Math.max(1, a.level || 0);
      const minB = Math.max(1, b.level || 0);
      let best = null;
      (a.ranks || []).forEach((ca, ia) => {
        if (ia + 1 < minA) return;
        (b.ranks || []).forEach((cb, ib) => {
          if (ib + 1 < minB) return;
          const req = requiredHaste(ca, cb, o);
          if (req == null) return;
          const pts = ia + ib;
          if (!best || req < best.required || (req === best.required && pts < best.pts)) {
            best = { required: req, levelA: ia + 1, levelB: ib + 1, pts };
          }
        });
      });
      if (!best) continue;

      const learned = a.level > 0 && b.level > 0;
      const cur = learned ? requiredHaste(a.base, b.base, o) : null;
      pairs.push({
        keys: a.key + '+' + b.key,
        keyA: a.key,
        keyB: b.key,
        best: { required: best.required, levelA: best.levelA, levelB: best.levelB },
        current: cur == null ? null : { required: cur, met: (abilityHaste || 0) >= cur, levelA: a.level, levelB: b.level },
      });
    }
  }
  pairs.sort((x, y) => x.best.required - y.best.required);
  return pairs;
}

module.exports = {
  AUGMENTS,
  DEFAULT_MODS,
  normalizeMods,
  spellCooldown,
  computeAll,
  requiredHaste,
  computePairs,
};
