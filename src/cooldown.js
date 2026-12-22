'use strict';

// Pure cooldown math, kept free of Electron/network so it can be tested alone.
//
// Per-skill haste H = general haste (from the live API)
//                   + augment haste for that skill (빵 시리즈, 펜타킬, 궁극기 증강 …)
//                   + item haste for that skill (궁극기 / 기본 스킬 / 이동 불가)
// actual = base * (100 / (100 + H) - c)
//   c = extra cooldown reduction additive with haste reduction
//       (순수주의자 10%p, same model as dududurit.netlify.app)
// Skills tagged "not affected by haste" in game data use H = 0.
// Base values come from the client's champion data (cooldownCoefficients per
// rank). Ammo (charge) skills use their recharge time instead.

const { suitTier } = require('./suit');

const KEYS = ['Q', 'W', 'E', 'R'];

// 아수라장 augments that change one skill's cooldown. Values: LoL wiki
// MayhemAugmentData; Korean names: the client string table (kiwi_*_name).
// Pentakill: +20 to one skill each (its names were not found in the current
// client strings, so the English names are kept).
// General ability haste augments (되풀이, 무한 반복, 유레카 …) are already part
// of the live API haste.
//   key:    the skill it applies to
//   target: 'dash' = every dash/blink skill (from game data tags)
//   group:  UI row
const AUGMENTS = [
  { id: 'breadAndButter', label: '빵과 버터', short: '버터', key: 'Q', haste: 100, group: 'bread' },
  { id: 'breadAndJam', label: '빵과 잼', short: '잼', key: 'W', haste: 100, group: 'bread' },
  { id: 'breadAndCheese', label: '빵과 치즈', short: '치즈', key: 'E', haste: 100, group: 'bread' },
  { id: 'pentakillHeavy', label: '펜타킬: HEAVY (Q 가속 +20)', short: 'Q', key: 'Q', haste: 20, group: 'penta' },
  { id: 'pentakillPower', label: '펜타킬: POWER (W 가속 +20)', short: 'W', key: 'W', haste: 20, group: 'penta' },
  { id: 'pentakillThrash', label: '펜타킬: THRASH (E 가속 +20)', short: 'E', key: 'E', haste: 20, group: 'penta' },
  { id: 'pentakillDoom', label: '펜타킬: DOOM (R 가속 +20)', short: 'R', key: 'R', haste: 20, group: 'penta' },
  { id: 'ultimateRecursion', label: '궁극의 반복 (궁극기 가속 +50)', short: '궁극의 반복', key: 'R', haste: 50, group: 'ult' },
  { id: 'stuckInHere', label: '도망갈 수 없어 (궁극기 가속 +30)', short: '도망갈 수 없어', key: 'R', haste: 30, group: 'ult' },
  { id: 'ultimateAwakening', label: '궁극의 각성 (궁극기 가속 +30)', short: '궁극의 각성', key: 'R', haste: 30, group: 'ult' },
  { id: 'dashing', label: '돌진 (돌진·점멸 스킬 가속 +175)', short: '돌진', target: 'dash', haste: 175, group: 'etc' },
  { id: 'purist', label: '순수주의자 - 마법사 (쿨타임 10%p 추가 감소)', short: '순수주의자', cdr: 0.1, group: 'etc' },
  // Spin to Win: "Your spinning abilities ... benefit from 30 ability haste"
  // (arammayhem.com, patch 26.24; 확인 필요 after a patch).
  { id: 'spinToWin', label: '승리를 위한 회전 (회전 스킬 가속 +30)', short: '회전', target: 'spin', haste: 30, group: 'etc' },
];
const ARCHMAGE_REFUND = 0.3; // 대마법사: 30% of the cast skill's base cooldown

// 가속 추구 (Pursuit of Haste): quest per ability, +80 haste after 10 hits and
// +80 more after 20 more hits (wiki data, 확인 필요 each patch).
const PURSUIT_STEPS = [0, 80, 160];

const DEFAULT_MODS = {
  ...Object.fromEntries(AUGMENTS.map((a) => [a.id, false])),
  pursuit: { Q: 0, W: 0, E: 0, R: 0 },
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

function normalizeMods(m) {
  const src = m || {};
  const out = Object.fromEntries(AUGMENTS.map((a) => [a.id, !!src[a.id]]));
  const pur = src.pursuit || {};
  out.pursuit = Object.fromEntries(KEYS.map((k) => [k, PURSUIT_STEPS.includes(pur[k]) ? pur[k] : 0]));
  return out;
}

// Haste added on top of the general ability haste for one skill.
// items (optional): { ult, basic, immobile, immobileKeys, dashKeys, spinKeys }
function extraHaste(key, mods, items) {
  const dashKeys = (items && items.dashKeys) || [];
  const spinKeys = (items && items.spinKeys) || [];
  let h = 0;
  for (const a of AUGMENTS) {
    if (!mods[a.id] || !a.haste) continue;
    if (
      a.key === key ||
      (a.target === 'dash' && dashKeys.includes(key)) ||
      (a.target === 'spin' && spinKeys.includes(key))
    )
      h += a.haste;
  }
  h += (mods.pursuit && mods.pursuit[key]) || 0;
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

// Cast times may come as one number for every rank or as a per-rank list.
function castList(v) {
  if (Array.isArray(v)) return v.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  return Number.isFinite(v) && v > 0 ? [v] : [];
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
// items: item haste + spell traits (see extraHaste), noHasteKeys optional
function computeAll(champion, abilities, abilityHaste, modsIn, items) {
  const mods = normalizeMods(modsIn);
  const cdr = extraCdr(mods);
  const noHasteKeys = (items && items.noHasteKeys) || [];
  const spells = (champion && champion.spells) || [];
  const reduction = round2((1 - cooldownFactor(abilityHaste, cdr)) * 100);
  const rows = KEYS.map((key) => {
    const spell = spells.find((s) => (s.spellKey || '').toUpperCase() === key) || null;
    const level = (abilities && abilities[key] && abilities[key].abilityLevel) || 0;
    const noHaste = noHasteKeys.includes(key);
    const extra = noHaste ? 0 : extraHaste(key, mods, items);
    const haste = noHaste ? 0 : (abilityHaste || 0) + extra;
    const cd = spell ? spellCooldown(spell, level, haste, cdr) : { base: 0, actual: 0, isAmmo: false, maxAmmo: 0 };
    // Seconds the skill stays active before its cooldown starts (spin, channel,
    // recast window), per rank; empty when the skill has no such delay.
    const delays = (items && items.delays && items.delays[key]) || [];
    // Cast time (선딜) in seconds, per rank or one value; 0 when unknown.
    const castTimes = castList(items && items.castTimes && items.castTimes[key]);
    // Cooldown cuts this skill's cast gives to skills (itself included), read
    // from the skill text: { W: { seconds, percent, reset, hit } }.
    const refunds = (items && items.refunds && items.refunds[key]) || {};
    return {
      key,
      level,
      refunds,
      ranks: spell ? rankCooldowns(spell, key) : [],
      name: spell ? spell.name : key,
      iconPath: spell ? spell.abilityIconPath : null,
      extraHaste: extra,
      noHaste,
      haste: round2(haste),
      delays,
      delay: rankValue(delays, Math.max(0, level - 1)),
      castTimes,
      castTime: rankValue(castTimes, Math.max(0, level - 1)),
      ...cd,
    };
  });
  return { reduction, rows };
}

// Archmage-style mutual reset: casting A refunds p * base(A) seconds of B's
// cooldown and vice versa. Returns the minimum GENERAL ability haste needed,
// given each skill's extra haste and the additive cdr.
//   cd(B) = B * (100 / (100 + AH + eB) - c) <= p * A - dB
//   => AH >= 100 / ((p * A - dB) / B + c) - 100 - eB
// dB: seconds B stays active before its cooldown starts (spinning skills,
// channels): that time is lost from the window the refund has to cover.
// tA: A's cast time (선딜). B's cooldown keeps running while A is being cast,
// so it adds to the window:  cd(B) <= p * A + tA - dB.
// Unknown cast/recovery times count as 0, which never makes a pair look
// easier than it is.
// gainB: the champion's own cooldown cuts on B per loop, from A's cast and
// from B's own cast (e.g. 질리언 W -> Q 10초, 이즈리얼 Q 적중 -> 전부 1.5초,
// 라이즈 W/E -> Q 초기화). Flat seconds add to the window; a reset makes that
// direction always hold; a percent cut of the remaining cooldown is counted
// after the refund, the conservative order (확인 필요):
//   (cd(B) + dB - p * A - s) * (1 - q) <= tA
//   => cd(B) <= p * A + s + tA / (1 - q) - dB
// A skill that ignores haste either always qualifies or never does.
function requiredHaste(a, b, opts = {}) {
  const p = opts.refund != null ? opts.refund : 0.3;
  const c = opts.cdr != null ? opts.cdr : opts.purist ? 0.1 : 0;
  const ea = opts.extraA || 0;
  const eb = opts.extraB || 0;
  const da = opts.delayA || 0;
  const db = opts.delayB || 0;
  const ta = Math.max(0, opts.castA || 0);
  const tb = Math.max(0, opts.castB || 0);
  if (!(a > 0) || !(b > 0)) return null;
  const gain = (g) => ({
    seconds: Math.max(0, (g && g.seconds) || 0),
    percent: Math.min(100, Math.max(0, (g && g.percent) || 0)) / 100,
    reset: !!(g && g.reset),
    // the cast sets the remaining cooldown to this many seconds at most
    setTo: g && Number.isFinite(g.setTo) ? Math.max(0, g.setTo) : Infinity,
  });
  const ga = gain(opts.gainA);
  const gb = gain(opts.gainB);
  const need = (x, y, ey, yNoHaste, dy, tx, g) => {
    if (g.reset || g.percent >= 1) return -Infinity; // y is always ready again
    const window = p * x + g.seconds + tx / (1 - g.percent) - dy;
    if (g.setTo <= window + 1e-9) return -Infinity; // ready again within the window whatever the haste
    if (yNoHaste) return y * Math.max(0, 1 - c) <= window + 1e-9 ? -Infinity : Infinity;
    if (window <= 0) return Infinity;
    const k = window / y + c;
    if (k <= 0) return Infinity;
    return k >= 1 ? -Infinity : 100 / k - 100 - ey; // k >= 1: reset even with 0 haste
  };
  const req = Math.max(need(a, b, eb, opts.noHasteB, db, ta, gb), need(b, a, ea, opts.noHasteA, da, tb, ga));
  if (!Number.isFinite(req)) return req > 0 ? null : 0;
  // epsilon guards float noise (e.g. 150.0000001 must stay 150)
  return Math.max(0, Math.ceil(req - 1e-9));
}

// Cuts on one skill from the partner's cast and from its own cast, combined.
function mergeGain(fromOther, fromSelf) {
  const g = { seconds: 0, percent: 0, reset: false, hit: false };
  for (const x of [fromOther, fromSelf]) {
    if (!x) continue;
    g.seconds += x.seconds || 0;
    if (x === fromOther) g.percent = x.percent || 0; // a percent cut of its own fresh cooldown is not modelled
    g.reset = g.reset || (!!x.reset && x === fromOther);
    if (x === fromOther && Number.isFinite(x.setTo)) g.setTo = x.setTo;
    g.hit = g.hit || !!x.hit;
  }
  return g;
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
      const o = {
        ...opts,
        extraA: a.extraHaste || 0,
        extraB: b.extraHaste || 0,
        noHasteA: !!a.noHaste,
        noHasteB: !!b.noHaste,
        gainA: mergeGain((b.refunds || {})[a.key], (a.refunds || {})[a.key]),
        gainB: mergeGain((a.refunds || {})[b.key], (b.refunds || {})[b.key]),
      };

      // Skill points cannot be taken back: only levels >= the current ones.
      const minA = Math.max(1, a.level || 0);
      const minB = Math.max(1, b.level || 0);
      let best = null;
      (a.ranks || []).forEach((ca, ia) => {
        if (ia + 1 < minA) return;
        (b.ranks || []).forEach((cb, ib) => {
          if (ib + 1 < minB) return;
          const req = requiredHaste(ca, cb, {
            ...o,
            delayA: rankValue(a.delays, ia),
            delayB: rankValue(b.delays, ib),
            castA: rankValue(a.castTimes, ia),
            castB: rankValue(b.castTimes, ib),
          });
          if (req == null) return;
          const pts = ia + ib;
          if (!best || req < best.required || (req === best.required && pts < best.pts)) {
            best = { required: req, levelA: ia + 1, levelB: ib + 1, pts };
          }
        });
      });
      if (!best) continue;

      const learned = a.level > 0 && b.level > 0;
      const cur = learned
        ? requiredHaste(a.base, b.base, {
            ...o,
            delayA: a.delay || 0,
            delayB: b.delay || 0,
            castA: a.castTime || 0,
            castB: b.castTime || 0,
          })
        : null;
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

// Least general haste still missing for the best archmage pair.
// Returns { required, shortfall, keys } or null when no pair works.
// Normalize a target pair to "Q+W" order; null when it is not two different
// skills.
function normalizeTarget(t) {
  if (typeof t !== 'string') return null;
  const m = /^([QWER])\+([QWER])$/.exec(t);
  if (!m || m[1] === m[2]) return null;
  return KEYS.indexOf(m[1]) < KEYS.indexOf(m[2]) ? m[1] + '+' + m[2] : m[2] + '+' + m[1];
}

// The pair the user fixed as the goal goes first (marked target: true); the
// rest keep their easiest-first order. Unknown or impossible targets change
// nothing, so the goal falls back to the easiest pair.
function orderPairs(pairs, target) {
  const t = normalizeTarget(target);
  if (!t) return pairs;
  const i = pairs.findIndex((p) => normalizeTarget(p.keyA + '+' + p.keyB) === t);
  if (i < 0) return pairs;
  return [{ ...pairs[i], target: true }, ...pairs.slice(0, i), ...pairs.slice(i + 1)];
}

function bestShortfall(champion, abilities, haste, mods, items, target) {
  const { rows } = computeAll(champion, abilities, haste, mods, items);
  const pairs = orderPairs(computePairs(rows, haste, mods), target);
  if (!pairs.length) return null;
  const p = pairs[0];
  return {
    required: p.best.required,
    shortfall: Math.max(0, Math.ceil(p.best.required - (haste || 0))),
    keys: p.keyA + '+' + p.keyB,
  };
}

// Build advice: which augment not yet taken, and which item not yet owned,
// brings the best archmage pair closest to an infinite loop.
//   catalog:   itemhaste.parseItemCatalog() entries
//   owned:     items held (itemhaste.itemInfo entries). Not suggested again:
//              the same item, what it was transformed from, a second pair of boots.
//   profile:   suit.buildProfile(): items that do not suit the champion are
//              left out, second choices come after the fitting ones
//   info:      item id -> itemInfo, to look into recipes
// Each suggestion: { kind, id, name, shortfall (after), gain, price? }.
// Items: best suit first, then remaining shortfall, bigger gain, cheaper item.
// An augment counts as specific when its haste goes to one skill or one kind
// of skill (key or target), not to every skill alike (cdr, general haste).
function isSpecificAugment(a) {
  return !!a.haste && !!(a.key || a.target);
}

// 순수주의자 - 마법사: "Convert all of your bonus attack speed into ability
// haste at a rate of 0.65 ability haste per 1% bonus attack speed."
// (arammayhem.com/augments/purist-caster, patch 26.24; 확인 필요 per patch)
const PURIST_AS_RATE = 0.65;

// General haste of the held components a purchase uses up: buying the item
// takes their haste away, so only the difference is gained.
function usedUpHaste(item, owned, info) {
  const left = (owned || []).slice();
  const walk = (ids, depth) => {
    let h = 0;
    for (const id of ids || []) {
      const i = left.findIndex((o) => o.id === id);
      if (i >= 0) h += left.splice(i, 1)[0].haste || 0;
      else if (depth < 3 && info && info.get(id)) h += walk(info.get(id).from, depth + 1);
    }
    return h;
  };
  return walk(item.from, 0);
}

function adviseBuild({ champion, abilities, haste, mods: modsIn, items, catalog, owned, info, target, profile, limit = 3 }) {
  const mods = normalizeMods(modsIn);
  const h = haste || 0;
  const it = items || {};
  const base = bestShortfall(champion, abilities, h, mods, it, target);
  if (!base) return null;
  const out = { base, augments: [], items: [] };
  if (base.shortfall === 0) return out;

  const rank = (a, b) => (a.tier || 0) - (b.tier || 0) || a.shortfall - b.shortfall || b.gain - a.gain || (a.price || 0) - (b.price || 0);

  // Augments: only skill-specific or situational haste is recommended (one
  // skill, the ultimate, dash / spinning / immobilizing skills, basic skills);
  // 순수주의자 (every skill alike) is left out. Items count general haste too.
  for (const a of AUGMENTS) {
    if (mods[a.id] || !isSpecificAugment(a)) continue;
    const r = bestShortfall(champion, abilities, h, { ...mods, [a.id]: true }, it, target);
    if (!r) continue;
    const gain = base.shortfall - r.shortfall;
    if (gain > 0) out.augments.push({ kind: 'augment', id: a.id, name: a.label.replace(/\s*\(.*\)$/, ''), shortfall: r.shortfall, gain, keys: r.keys });
  }

  // 가속 추구: a quest on one chosen ability ("Hit enemy champions with your
  // chosen ability ..." - arammayhem.com, patch 26.24), so it is specific
  // haste. Offered for the best single key at the finished quest (+160,
  // wiki value, 확인 필요), only while no key has the quest yet.
  const pur = mods.pursuit || {};
  if (!KEYS.some((k) => pur[k])) {
    const top = PURSUIT_STEPS[PURSUIT_STEPS.length - 1];
    let best = null;
    for (const k of KEYS) {
      const r = bestShortfall(champion, abilities, h, { ...mods, pursuit: { ...pur, [k]: top } }, it, target);
      if (r && (!best || r.shortfall < best.r.shortfall)) best = { k, r };
    }
    if (best) {
      const gain = base.shortfall - best.r.shortfall;
      if (gain > 0)
        out.augments.push({ kind: 'augment', id: 'pursuit', key: best.k, name: '가속 추구 (' + best.k + ' 퀘스트 완료)', shortfall: best.r.shortfall, gain, keys: best.r.keys });
    }
  }

  // With 순수주의자 an item's bonus attack speed becomes ability haste, so
  // attack-speed items join the list. The haste the game reports already holds
  // what my own attack speed gives (확인 필요), so only the new item's part is
  // added here. Without 순수주의자 nothing changes.
  const asRate = mods.purist ? PURIST_AS_RATE : 0;
  const held = owned || [];
  const heldNames = new Set(held.flatMap((o) => [o.name, o.base]).filter(Boolean));
  const hasBoots = held.some((o) => o.boots);
  for (const c of catalog || []) {
    if (heldNames.has(c.name) || (hasBoots && c.boots)) continue;
    const asHaste = asRate * (c.attackSpeed || 0);
    let tier = suitTier(c, profile);
    // 순수주의자 turns an AD item's attack speed into haste, also for AP
    if (tier === null && asHaste > 0 && (c.kind === 'ad' || c.kind === 'bruiser')) tier = 1;
    if (tier === null) continue;
    const general = (c.haste || 0) - usedUpHaste(c, held, info);
    if (!(general > 0 || c.ult > 0 || c.basic > 0 || c.immobile > 0 || asHaste > 0)) continue;
    const withItem = {
      ...it,
      ult: (it.ult || 0) + (c.ult || 0),
      basic: (it.basic || 0) + (c.basic || 0),
      immobile: (it.immobile || 0) + (c.immobile || 0),
    };
    // judged on all the haste it adds: general ability haste (every skill),
    // skill-specific haste and, with 순수주의자, its attack speed as haste
    const r = bestShortfall(champion, abilities, h + general + asHaste, mods, withItem, target);
    if (!r) continue;
    const gain = base.shortfall - r.shortfall;
    if (gain > 0) {
      const row = { kind: 'item', id: c.id, name: c.name, price: c.price, tier, shortfall: r.shortfall, gain, keys: r.keys };
      if (asHaste > 0) row.asHaste = Math.round(asHaste * 10) / 10;
      out.items.push(row);
    }
  }

  out.augments.sort(rank).splice(limit);
  out.items.sort(rank).splice(limit);
  return out;
}

module.exports = {
  AUGMENTS,
  adviseBuild,
  PURIST_AS_RATE,
  isSpecificAugment,
  bestShortfall,
  normalizeTarget,
  orderPairs,
  PURSUIT_STEPS,
  DEFAULT_MODS,
  normalizeMods,
  spellCooldown,
  computeAll,
  requiredHaste,
  computePairs,
};
