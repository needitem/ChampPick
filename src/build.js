'use strict';

// Item recommendations for the archmage panel.
//
// An item's score is what it is worth to this kind of build, plus what its
// haste does for the loop:
//   1. buildPlan(): which build, from what the loop skills scale with
//      (spellpower.js), the champion's role and the items held
//   2. TABLES: how good each finished item is for that build (0-100), our own
//      ranking; conditions (burn, ultimate or CC in the loop, mana) adjust it
//   3. loopValue(): how much more often the two loop skills are cast with the
//      item's haste. Ultimate haste counts as well, although one fast skill
//      alone never completes the loop.
// Ranking by haste alone is what this replaces: six AP items hold about 130
// haste while a loop mostly needs 234, so it gave every mage the same list
// without a single damage item.

const { orderPairs, computePairs, computeAll, normalizeMods, bestShortfall, adviseAugments, usedUpHaste, PURIST_AS_RATE, ARCHMAGE_REFUND } = require('./cooldown');

const KEYS = ['Q', 'W', 'E', 'R'];

// Item ids (names in the client's language come from the catalog).
const ID = {
  archangel: 3003, manamune: 3004, infinity: 3031, yuntal: 3032, lordDominik: 3036, phantom: 3046,
  sterak: 3053, visage: 3065, cleaver: 3071, bloodthirster: 3072, hydra: 3074, thornmail: 3075, trinity: 3078,
  warmog: 3083, heartsteel: 3084, runaan: 3085, rabadon: 3089, firecannon: 3094, lichBane: 3100, banshee: 3102,
  redemption: 3107, frozenHeart: 3110, rylai: 3116, malignance: 3118, winter: 3119, voidStaff: 3135, cryptbloom: 3137,
  randuin: 3143, youmuu: 3142, botrk: 3153, zhonya: 3157, shojin: 3161, morello: 3165, solari: 3190, ardent: 3504,
  essence: 3508, titanic: 3748, mandate: 4005, horizon: 4628, cosmic: 4629, riftmaker: 4633, shadowflame: 4645,
  stormsurge: 4646, deathsDance: 6333, sundered: 6610, flowing: 6616, moonstone: 6617, helia: 6620, dawncore: 6621,
  stridebreaker: 6631, liandry: 6653, luden: 6655, rod: 6657, jaksho: 6665, immortal: 6673, collector: 6676,
  eclipse: 6692, serylda: 6694, axiom: 6696, hubris: 126697, hubris2: 6697, profane: 6698, cyclosword: 6699,
  despair: 2502, blackfire: 2503, kaenic: 2504, duskDawn: 2510, endlessHunger: 2517, diadem: 2526,
  shurelya: 2065, sorcerer: 3020, ionian: 3158, berserker: 3006, mercury: 3111, steelcaps: 3047, swiftness: 3009,
};

const t = (o) => new Map(Object.entries(o).map(([k, v]) => [ID[k], v]));
const TABLES = {
  // spells that hit at once
  burst: t({ shadowflame: 100, luden: 86, rabadon: 90, stormsurge: 70, malignance: 62, voidStaff: 60, blackfire: 50, zhonya: 50, liandry: 42, horizon: 46, archangel: 42, cosmic: 38, cryptbloom: 40, mandate: 30, banshee: 28, lichBane: 25, morello: 22, rod: 22, rylai: 15, riftmaker: 15 }),
  // spells that burn or last
  burn: t({ liandry: 100, blackfire: 98, shadowflame: 76, rabadon: 72, rylai: 56, malignance: 58, voidStaff: 52, zhonya: 40, cryptbloom: 40, luden: 36, stormsurge: 32, morello: 32, horizon: 36, archangel: 38, cosmic: 36, riftmaker: 28, mandate: 24, banshee: 24, rod: 24 }),
  // AP in melee range
  melee: t({ shadowflame: 100, lichBane: 92, rabadon: 88, stormsurge: 72, duskDawn: 64, zhonya: 62, voidStaff: 60, malignance: 50, cryptbloom: 36, banshee: 32, luden: 30, liandry: 30, cosmic: 36, riftmaker: 36, horizon: 30, blackfire: 24 }),
  // heals and shields
  enchanter: t({ diadem: 96, moonstone: 100, dawncore: 82, ardent: 74, flowing: 66, redemption: 58, helia: 50, mandate: 50, shurelya: 36, archangel: 34, cosmic: 30, luden: 26, horizon: 26, malignance: 20 }),
  // crit marksman
  crit: t({ infinity: 100, collector: 94, lordDominik: 78, axiom: 46, hubris: 48, hubris2: 48, essence: 52, runaan: 40, firecannon: 46, bloodthirster: 50, yuntal: 46, botrk: 40, immortal: 36, phantom: 34, cyclosword: 30, serylda: 24 }),
  // AD from skills
  lethality: t({ hubris: 100, hubris2: 100, collector: 76, axiom: 74, cyclosword: 72, endlessHunger: 52, serylda: 58, lordDominik: 56, youmuu: 46, profane: 44, infinity: 40, essence: 40, eclipse: 42, manamune: 30, deathsDance: 30 }),
  bruiser: t({ deathsDance: 100, endlessHunger: 88, shojin: 70, hubris: 56, hubris2: 56, sundered: 60, eclipse: 58, hydra: 60, trinity: 56, sterak: 52, cleaver: 50, stridebreaker: 36, titanic: 30 }),
  juggernaut: t({ deathsDance: 92, heartsteel: 90, stridebreaker: 76, sterak: 70, visage: 62, warmog: 50, trinity: 50, phantom: 40, infinity: 40, cleaver: 52, titanic: 46, despair: 44 }),
  tank: t({ heartsteel: 100, despair: 88, warmog: 84, thornmail: 66, randuin: 52, jaksho: 50, visage: 46, kaenic: 46, frozenHeart: 40, titanic: 34, winter: 30, solari: 30 }),
};
const SIDE_OF = { burst: 'ap', burn: 'ap', melee: 'ap', enchanter: 'ap', crit: 'ad', lethality: 'ad', bruiser: 'ad', juggernaut: 'ad', tank: 'tank' };
const BOOTS = { ap: [ID.sorcerer, ID.ionian], ad: [ID.ionian, ID.swiftness], crit: [ID.berserker, ID.ionian], tank: [ID.mercury, ID.steelcaps], enchanter: [ID.ionian] };

const BURN_RE = /매초|초에 걸쳐|초마다|중독|불타|불태|지속적으로 피해|지대를 생성|지역에 서 있는/;
const NEXT_ATTACK_RE = /다음[^.]{0,12}공격|기본 공격/; // skills that empower attacks
const ALLY_HEAL_RE = /아군[^.]*(?:회복|보호막)|(?:회복|보호막)[^.]*아군/;
const MANA_SCALING_RE = /(?:최대|추가) 마나에 비례|최대 마나가 [^.]*증가/;
const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const textOf = (s) => plain((s && s.description) + ' ' + ((s && s.dynamicDescription) || ''));

// Damage one cast adds at a mid-game build, per side. Whole-channel totals
// (미스 포츈 R) are capped so that one skill cannot decide alone.
function castWorth(p) {
  if (!p) return { ap: 0, ad: 0 };
  return { ap: Math.min(p.ap, 2) * 400, ad: Math.min(p.ad, 2.5) * 250 };
}

const HELD_GOLD = 2500; // a finished item settles AP or AD

// An AD champion is built AP when the two skills being looped deal AP damage
// (쉬바나 W·E, 애쉬 E·R): the loop repeats exactly those. A ratio on the side is
// not enough. Marksmen also attack, so they need a bigger one, and enough
// readable skills to tell (아펠리오스 has one).
const AP_LOOP_MARGIN = 2.5; // AP worth of the pair against its AD worth
function loopIsAp(pairKeys, pw, marksman) {
  if (marksman && Object.keys(pw).length < 3) return false;
  const w = pairKeys.map((k) => castWorth(pw[k]));
  const ap = w.reduce((s, x) => s + x.ap, 0);
  const ad = w.reduce((s, x) => s + x.ad, 0);
  return ap > ad * AP_LOOP_MARGIN && pairKeys.some((k) => pw[k] && pw[k].ap >= (marksman ? 1 : 0.5));
}

// champion: LCU json; power: spellpower.powerFromBin() or {}; pair: { keyA, keyB }
// profile: suit.buildProfile() result (what the items held say)
// side: 'ap' | 'ad' when the user picked one for this champion; beats the rest
// Returns { kind, attacks, side, burn, manaScaling, ranged, pairKeys, both, picked }.
//   both: AP and AD both do something for the champion: offer the choice
function buildPlan({ champion, power, pair, profile, side: picked }) {
  const ch = champion || {};
  const roles = ch.roles || [];
  const info = ch.tacticalInfo || {};
  const play = ch.playstyleInfo || {};
  const spells = ch.spells || [];
  const pw = power || {};
  const pairKeys = pair ? [pair.keyA, pair.keyB] : [];
  const ranged = info.attackType === 'ranged';
  const physical = info.damageType === 'kPhysical' || (info.damageType === 'kMixed' && roles[0] === 'fighter');

  let ap = 0;
  let ad = 0;
  for (const k of KEYS) {
    const w = castWorth(pw[k]);
    const share = pairKeys.includes(k) ? 1 : 0.3;
    ap += w.ap * share;
    ad += w.ad * share;
  }
  // what the champion is made for weighs more when the two are close
  if (physical) ad *= 1.5;
  else ap *= 1.5;
  let side = ap || ad ? (ap >= ad ? 'ap' : 'ad') : 'ap';
  if (physical) side = loopIsAp(pairKeys, pw, roles[0] === 'marksman') ? 'ap' : 'ad';
  // a tank with real spell damage and a mage's role (말파이트) is played as AP
  if (roles[0] === 'tank' && !roles.includes('mage')) side = 'tank';
  const p = profile || {};
  const spent = (p.decided && p.gold && p.gold[p.build]) || 0;
  // one tank item for survival does not make a mage a tank
  if (spent >= HELD_GOLD && (p.build !== 'tank' || roles.includes('tank') || spent >= 2 * HELD_GOLD)) side = p.build;
  if (picked === 'ap' || picked === 'ad') side = picked;

  const burnKeys = spells.filter((s) => BURN_RE.test(textOf(s))).map((s) => (s.spellKey || '').toUpperCase());
  const loopAp = pairKeys.filter((k) => pw[k] && pw[k].ap > 0);
  const burn = burnKeys.filter((k) => pw[k] && pw[k].ap > 0).length >= 2 || (loopAp.length > 0 && loopAp.every((k) => burnKeys.includes(k)));
  const heals = spells.filter((s) => ALLY_HEAL_RE.test(textOf(s))).length;

  let kind;
  if (side === 'tank') kind = 'tank';
  else if (side === 'ap') {
    if (roles[0] === 'support' && heals > 0 && (play.damage || 0) <= 2) kind = 'enchanter';
    else if (!ranged && roles.includes('assassin') && !physical) kind = 'melee';
    else kind = burn ? 'burn' : 'burst';
  } else if (roles[0] === 'fighter' && !roles.includes('marksman')) {
    kind = roles.includes('tank') && (play.mobility || 0) < 2 ? 'juggernaut' : 'bruiser';
  } else if (roles[0] === 'marksman' && !roles.includes('mage')) kind = 'crit';
  else if (roles[0] === 'marksman' && !(pairKeys.some((k) => pw[k] && pw[k].ap >= 0.7))) kind = 'crit';
  else kind = 'lethality';

  const manaScaling = [ch.passive, ...spells].some((s) => MANA_SCALING_RE.test(textOf(s)));
  const has = (stat) => KEYS.some((k) => pw[k] && pw[k][stat] >= 0.3);
  const both = has('ap') && (physical || has('ad')); // AD champions all attack
  const attacks = spells.some((s) => pairKeys.includes((s.spellKey || '').toUpperCase()) && NEXT_ATTACK_RE.test(textOf(s)));
  return { kind, attacks, side: SIDE_OF[kind], burn, manaScaling, ranged, pairKeys, both, picked: picked === 'ap' || picked === 'ad' ? picked : null };
}

// Casts per second of the two loop skills, weighted by their damage. Each cast
// takes ARCHMAGE_REFUND of its base cooldown off the other skill, so
//   rateA = (1 + refund * baseB * rateB) / cooldownA   and the same for B.
// The loop is infinite when the two cooldowns multiply to less than the two
// refunds; cast times then set the pace.
const CAST_MIN = 0.5;
function loopValue(rows, pair, power, side) {
  const get = (k) => rows.find((r) => r.key === k);
  const a = get(pair.keyA);
  const b = get(pair.keyB);
  if (!a || !b || !(a.actual > 0) || !(b.actual > 0)) return 0;
  const ra = ARCHMAGE_REFUND * a.base;
  const rb = ARCHMAGE_REFUND * b.base;
  const floor = Math.max(CAST_MIN, a.castTime || 0) + Math.max(CAST_MIN, b.castTime || 0);
  const det = a.actual * b.actual - ra * rb;
  const top = 1 / floor;
  const fa = det > 0 ? Math.min(top, (b.actual + rb) / det) : top;
  const fb = det > 0 ? Math.min(top, (a.actual + ra) / det) : top;
  const w = (k) => 150 + (castWorth((power || {})[k])[side === 'ad' ? 'ad' : 'ap'] || 0);
  return fa * w(pair.keyA) + fb * w(pair.keyB);
}

const LOOP_WEIGHT = 45; // points for casting twice as often; higher lets haste crowd out damage
const LOOP_MAX = 60;
const LOOP_DONE = 40; // the item that completes the loop
const OTHER_ITEM = 12; // fits the build but is in no table
const FINISHED_PRICE = 2000; // below: starter items

function tableScore(item, plan, state) {
  const table = TABLES[plan.kind];
  const listed = table.get(item.id);
  if (listed == null && !(item.price >= FINISHED_PRICE && plan.side === item.side)) return null;
  let s = listed != null ? listed : OTHER_ITEM;
  const id = item.id;
  const inPair = (k) => plan.pairKeys.includes(k);
  if (plan.side === 'ap' && plan.kind !== 'enchanter') {
    // its burn and its extra haste are for the ultimate only
    if (id === ID.malignance && plan.pairKeys.length) s += inPair('R') ? 55 : -35;
    // one burst on a target, no haste: repeating two skills gets little from it
    if (id === ID.stormsurge && plan.pairKeys.length) s -= 15;
    // extra haste for CC skills, and each CC marks the target to take more damage
    const cc = plan.ranged && plan.pairKeys.some((k) => (state.immobileKeys || []).includes(k));
    const ccUlt = cc && inPair('R');
    if (id === ID.mandate && cc) s += ccUlt ? 70 : 20;
    // no damage of its own: haste for an ultimate fired from afar
    if (id === ID.horizon && ccUlt) s += 45;
    // multiplies AP, so it wants some first
    if (id === ID.rabadon && state.apItems < 1) s -= 20;
    if (id === ID.voidStaff && state.apItems < 2) s -= 20;
    if (plan.manaScaling && (id === ID.archangel || id === ID.rod)) s += 70;
  }
  if (plan.kind === 'bruiser' && id === ID.trinity && plan.attacks) s += 35;
  if (plan.kind === 'lethality' && id === ID.manamune && plan.ranged && state.mana) s += 55;
  return s;
}

function sideOfKind(kind) {
  return { ap: 'ap', support: 'heal', mixed: 'ap', ad: 'ad', bruiser: 'ad', tank: 'tank' }[kind] || '';
}

const SLOTS = 6;

// ctx: { champion, abilities, haste, mods, items, catalog, owned, info, target, side, profile, power, resourceType }
//   owned: itemhaste.itemInfo entries of the items held. Not suggested again:
//          the same item, what it was transformed from, a second pair of boots.
// Returns { plan, pair, items, boots }: items best first, each
// { c: catalog entry, score, loop, general, after: bestShortfall() with it }.
function rankItems(ctx) {
  const mods = normalizeMods(ctx.mods);
  const it = ctx.items || {};
  const h = ctx.haste || 0;
  const rowsAt = (haste, items) => computeAll(ctx.champion, ctx.abilities, haste, mods, items).rows;
  const pair = orderPairs(computePairs(rowsAt(h, it), h, mods), ctx.target)[0];
  // judged at the skill levels the loop is heading for
  const goal = { ...ctx.abilities };
  if (pair) {
    goal[pair.keyA] = { abilityLevel: pair.best.levelA };
    goal[pair.keyB] = { abilityLevel: pair.best.levelB };
  }
  const goalRows = (haste, items) => computeAll(ctx.champion, goal, haste, mods, items).rows;
  const base = bestShortfall(ctx.champion, ctx.abilities, h, mods, it, ctx.target);
  const asRate = mods.purist ? PURIST_AS_RATE : 0;
  const plan = buildPlan({ champion: ctx.champion, power: ctx.power, pair, profile: ctx.profile, side: ctx.side });
  const owned = ctx.owned || [];
  const names = new Set(owned.flatMap((o) => [o.name, o.base]).filter(Boolean));
  const hasBoots = owned.some((o) => o.boots);
  const state = {
    immobileKeys: it.immobileKeys,
    apItems: owned.filter((o) => (o.kind === 'ap' || o.kind === 'mixed') && o.price >= 2000).length,
    mana: ctx.resourceType == null || ctx.resourceType === 'MANA',
  };
  const before = pair ? loopValue(goalRows(h, it), pair, ctx.power, plan.side) : 0;
  const withItem = (c, general) => {
    const more = { ...it, ult: (it.ult || 0) + (c.ult || 0), basic: (it.basic || 0) + (c.basic || 0), immobile: (it.immobile || 0) + (c.immobile || 0) };
    const after = bestShortfall(ctx.champion, ctx.abilities, h + general, mods, more, ctx.target);
    const loop = before > 0 && base && base.shortfall > 0 ? loopValue(goalRows(h + general, more), pair, ctx.power, plan.side) / before - 1 : 0;
    const done = base && after && base.shortfall > 0 && after.shortfall === 0;
    return { after, loop, bonus: Math.max(0, Math.min(LOOP_MAX, loop * LOOP_WEIGHT)) + (done ? LOOP_DONE : 0) };
  };
  const out = [];
  const boots = [];
  const wanted = BOOTS[plan.kind] || BOOTS[plan.side];
  const full = owned.filter((o) => o.boots || o.price >= FINISHED_PRICE).length >= SLOTS;
  for (const c of full ? [] : ctx.catalog || []) {
    if (names.has(c.name)) continue;
    const general = (c.haste || 0) - usedUpHaste(c, owned, ctx.info) + asRate * (c.attackSpeed || 0);
    const { after, loop, bonus } = withItem(c, general);
    if (c.boots) {
      const i = wanted.indexOf(c.id);
      if (!hasBoots && i >= 0) boots.push({ c, score: 30 - i * 10 + bonus, loop, general, after });
      continue;
    }
    let s = tableScore({ ...c, side: sideOfKind(c.kind) }, plan, state);
    // 순수주의자 turns attack speed into haste, whatever the build
    if (s == null && asRate * (c.attackSpeed || 0) > 0 && c.price >= FINISHED_PRICE && plan.kind !== 'tank' && c.kind !== 'tank') s = OTHER_ITEM;
    if (s == null) continue;
    out.push({ c, score: s + bonus, loop, general, after });
  }
  const sort = (x, y) => y.score - x.score || (x.c.price || 0) - (y.c.price || 0);
  return { plan, pair, base, items: out.sort(sort), boots: boots.sort(sort)[0] || null };
}

const ROLE_TEXT = { ap: '피해', ad: '피해', bruiser: '피해', mixed: '피해', support: '회복', tank: '생존', boots: '신발' };

// What the panel shows: { base, plan, augments, items, boots }. Each item:
// { id, name, price, shortfall (after), gain, role, asHaste? }
//   gain: haste the goal pair comes closer by; 0 = bought for what it does itself
function adviseBuild(ctx, limit = 3) {
  const aug = adviseAugments(ctx);
  if (!aug) return null;
  const r = rankItems(ctx);
  const purist = normalizeMods(ctx.mods).purist;
  const row = ({ c, after }) => {
    const shortfall = after ? after.shortfall : aug.base.shortfall;
    const x = { kind: 'item', id: c.id, name: c.name, price: c.price, shortfall, gain: Math.max(0, aug.base.shortfall - shortfall), role: ROLE_TEXT[c.kind] || '' };
    if (purist && c.attackSpeed > 0) x.asHaste = Math.round(PURIST_AS_RATE * c.attackSpeed * 10) / 10;
    return x;
  };
  return { ...aug, plan: r.plan, items: r.items.slice(0, limit).map(row), boots: r.boots ? row(r.boots) : null };
}

module.exports = { adviseBuild, buildPlan, rankItems, loopValue, TABLES, ID };
