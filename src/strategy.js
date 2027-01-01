'use strict';

// General archmage (대마법사) strategy for the in-game panel: a few short
// rules derived from the current goal pair, build and items, not from any
// champion-specific guide. Item names come from the client's item catalog,
// so they follow the patch.
//
// Rules, most important first:
//   1. level the two loop skills to the levels where their cooldowns match
//   2. whether items alone can close the gap; if not, which augments do
//   3. the next item: the same one as the 다음 구매 card, with the reason
//   4. boots, if none yet
//   5. mana, if the champion uses it and has no mana item
//   6. the refund goes to another skill at random: cast only the two
// Each tip: { kind, text, cls? }.

const MAX_TIPS = 5;

// Why this item: the skill haste of the goal pair it raises.
function reasonFor(c, item, keys, immobileKeys) {
  if (c.ult && keys.includes('R')) return '궁 가속';
  if (c.immobile && keys.some((k) => immobileKeys.includes(k))) return 'CC 스킬 가속';
  if (c.basic && keys.some((k) => k !== 'R')) return '기본 스킬 가속';
  return item.role || '스킬 가속';
}

// Haste a free item slot can still bring (most finished items have 10-25).
const HASTE_PER_SLOT = 20;
const SLOTS = 6;

// state:
//   pair:          the goal pair (pairs[0]): { keyA, keyB, best: { levelA, levelB },
//                  current: { met } } (met: loops at the current skill levels)
//   levels:        current skill levels { Q, W, E, R }
//   shortfall:     haste still missing at the best skill levels (0 = enough haste)
//   immobileKeys:  skills with crowd control (제국의 명령 counts for them)
//   plan:          build.buildPlan()
//   items, boots:  build.adviseBuild() results, best first
//   purist:        순수주의자 taken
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
  const plan = s.plan || {};

  // 1. skill points
  const targetA = p.best && p.best.levelA;
  const targetB = p.best && p.best.levelB;
  if (targetA && targetB && ((lv[p.keyA] || 0) < targetA || (lv[p.keyB] || 0) < targetB)) {
    tips.push({
      kind: 'skills',
      text: '스킬: ' + p.keyA + ' ' + targetA + ', ' + p.keyB + ' ' + targetB + '까지 먼저. 나머지 스킬은 최대한 늦게',
    });
  }

  if (s.shortfall === 0) {
    const met = !!(p.current && p.current.met);
    tips.push(
      met
        ? { kind: 'done', text: '무한쿨 완성: 이제 피해 아이템', cls: 'ok' }
        : { kind: 'levels', text: '가속은 충분: 스킬 레벨만 올리면 무한쿨' }
    );
  } else {
    // 2. can items close the gap?
    const used = ownedList.filter((o) => o.boots || o.price >= 2000).length;
    if (s.shortfall > (SLOTS - used) * HASTE_PER_SLOT) {
      const augs = [s.purist ? '' : '순수주의자', '무한 반복', plan.side === 'ap' ? '유레카' : ''].filter(Boolean);
      tips.push({ kind: 'augment', text: '템만으론 무한쿨 어려움: 피해템 + 증강 ' + augs.join('·') });
    }
  }

  // 3. the next item
  const byId = (x) => x && (s.catalog || []).find((c) => c.id === x.id);
  const item = (s.items || [])[0];
  const next = byId(item);
  if (next) tips.push({ kind: 'item', text: reasonFor(next, item, keys, s.immobileKeys || []) + ' 먼저: ' + next.name });

  // 4. boots
  const boots = byId(s.boots);
  if (boots) tips.push({ kind: 'boots', text: '신발: ' + boots.name + (boots.haste ? ' (가속 ' + boots.haste + ')' : '') });

  // 5. mana
  if (s.shortfall > 0 && s.resourceType === 'MANA' && !ownedList.some((o) => o.mana) && !(next && next.mana)) {
    const m = (s.items || []).map(byId).find((c) => c && c.mana);
    tips.push({ kind: 'mana', text: '마나: 루프는 마나를 많이 씀' + (m ? ' → ' + m.name : '') });
  }

  // 6. randomness
  tips.push({ kind: 'note', text: '루프 중에는 두 스킬만 쓰기: 반환이 다른 스킬로 가면 끊김', cls: 'dim' });
  return tips.slice(0, MAX_TIPS);
}

module.exports = { strategyTips, MAX_TIPS };
