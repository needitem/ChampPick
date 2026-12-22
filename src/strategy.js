'use strict';

const { suitTier } = require('./suit');

// General archmage (대마법사) strategy for the in-game panel: a few short
// rules derived from the current goal pair, build and items, not from any
// champion-specific guide. Item names come from the client's item catalog,
// so they follow the patch.
//
// Rules, most important first:
//   1. level the two loop skills to the levels where their cooldowns match
//   2. the next item: the same one as the 다음 구매 card, with the reason
//   3. boots with haste, if no boots yet
//   4. a mana item, if the champion uses mana and has none
//   5. 유레카 for AP builds (augment, AP -> haste)
//   6. the refund goes to a random other skill, so the loop can break
// Each tip: { kind, text, cls? }.

const MAX_TIPS = 5;

// Best catalog item by haste that suits the champion and is not held: better
// suit first, then more haste, then cheaper.
function pick(catalog, owned, profile, filter) {
  const list = [];
  for (const c of catalog || []) {
    const tier = suitTier(c, profile);
    if (tier === null || owned.has(c.name) || !(c.haste > 0) || !filter(c)) continue;
    list.push({ c, tier });
  }
  list.sort((a, b) => a.tier - b.tier || b.c.haste - a.c.haste || (a.c.price || 0) - (b.c.price || 0));
  return list.length ? list[0].c : null;
}

// Why this item: the skill haste of the goal pair it raises.
function hasteKind(c, keys, immobileKeys) {
  if (c.ult && keys.includes('R')) return '궁 가속';
  if (c.immobile && keys.some((k) => immobileKeys.includes(k))) return 'CC 스킬 가속';
  if (c.basic && keys.some((k) => k !== 'R')) return '기본 스킬 가속';
  return '스킬 가속';
}

// state:
//   pair:          the goal pair (pairs[0]): { keyA, keyB, best: { levelA, levelB },
//                  current: { met } } (met: loops at the current skill levels)
//   levels:        current skill levels { Q, W, E, R }
//   shortfall:     haste still missing at the best skill levels (0 = enough haste)
//   immobileKeys:  skills with crowd control (제국의 명령 counts for them)
//   profile:       suit.buildProfile()
//   items:         adviseBuild().items, best first
//   catalog:       itemhaste.parseItemCatalog() entries
//   owned:         [{ name, base, boots, mana }] items held (itemhaste.itemInfo)
//   resourceType:  live API championStats.resourceType ('MANA', 'ENERGY' ...)
function strategyTips(state) {
  const s = state || {};
  const tips = [];
  const p = s.pair;
  if (!p) return tips;
  const keys = [p.keyA, p.keyB];
  const lv = s.levels || {};
  const ownedList = s.owned || [];
  const owned = new Set(ownedList.flatMap((o) => [o.name, o.base]).filter(Boolean));
  const profile = s.profile || {};

  // 1. skill points
  const targetA = p.best && p.best.levelA;
  const targetB = p.best && p.best.levelB;
  if (targetA && targetB && ((lv[p.keyA] || 0) < targetA || (lv[p.keyB] || 0) < targetB)) {
    tips.push({
      kind: 'skills',
      text: '스킬: ' + p.keyA + ' ' + targetA + ', ' + p.keyB + ' ' + targetB + '까지 올리면 두 쿨이 가장 잘 맞음. 나머지는 뒤로',
    });
  }

  if (s.shortfall === 0) {
    const met = !!(p.current && p.current.met);
    tips.push(
      met
        ? { kind: 'done', text: '무한쿨 완성: 이제 피해·생존 아이템', cls: 'ok' }
        : { kind: 'levels', text: '가속은 충분: 스킬 레벨만 올리면 무한쿨' }
    );
  } else {
    // 2. the next item
    const next = (s.items || []).map((x) => (s.catalog || []).find((c) => c.id === x.id)).find((c) => c && !c.boots);
    if (next) {
      tips.push({ kind: 'item', text: hasteKind(next, keys, s.immobileKeys || []) + ' 먼저: ' + next.name });
    }

    // 3. boots
    if (!ownedList.some((o) => o.boots)) {
      const b = pick(s.catalog, owned, profile, (c) => c.boots);
      if (b) tips.push({ kind: 'boots', text: '신발: ' + b.name + ' (가속 ' + b.haste + ')' });
    }

    // 4. mana
    if (s.resourceType === 'MANA' && !ownedList.some((o) => o.mana) && !(next && next.mana)) {
      const m = pick(s.catalog, owned, profile, (c) => c.mana && !c.boots);
      tips.push({ kind: 'mana', text: '마나: 루프는 마나를 많이 씀' + (m ? ' → ' + m.name : '') });
    }

    // 5. augment
    if (profile.build === 'ap') tips.push({ kind: 'augment', text: '증강: AP면 유레카(주문력 → 스킬 가속)' });
  }

  // 6. randomness
  tips.push({ kind: 'note', text: '반환은 무작위 다른 스킬로 감: 루프가 가끔 끊김', cls: 'dim' });
  return tips.slice(0, MAX_TIPS);
}

module.exports = { strategyTips, MAX_TIPS };
