'use strict';

// General archmage (대마법사) strategy for the in-game panel: a few short
// rules derived from the current goal pair, build and items, not from any
// champion-specific guide. Item names come from the client's item catalog,
// so they follow the patch.
//
// Rules, most important first:
//   1. level the two loop skills to the levels where their cooldowns match
//   2. buy the haste kind that the pair can use: ultimate / CC / basic / general
//   3. boots with haste, if no boots yet
//   4. a mana item, if the champion uses mana and has none
//   5. 유레카 for AP builds (augment, AP -> haste)
//   6. the refund goes to a random other skill, so the loop can break
// Each tip: { kind, text, cls? }.

const MAX_TIPS = 5;

function fitsBuild(dmg, build) {
  if (build === 'ap') return dmg !== 'ad';
  if (build === 'ad') return dmg !== 'ap';
  return true;
}

// How well an item's damage kind matches the build: same kind first (an AP
// item for an AP build), then mixed, then tank / utility.
function classRank(dmg, build) {
  if (!build) return 0;
  if (dmg === build) return 2;
  if (dmg === 'mixed') return 1;
  return 0;
}

// Best catalog item for one value (ult, immobile, basic, haste), not owned,
// fitting the build: best damage-kind match, then the bigger value, then the
// cheaper one.
function pick(catalog, owned, build, value, extra) {
  let best = null;
  let bestKey = null;
  for (const c of catalog || []) {
    if (owned.has(c.name) || !fitsBuild(c.dmg, build)) continue;
    if (extra && !extra(c)) continue;
    const v = c[value] || 0;
    if (!(v > 0)) continue;
    const key = [classRank(c.dmg, build), v, -(c.price || 0)];
    if (!bestKey || key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))) {
      best = c;
      bestKey = key;
    }
  }
  return best;
}

// state:
//   pair:          the goal pair (pairs[0]): { keyA, keyB, best: { levelA, levelB } }
//   levels:        current skill levels { Q, W, E, R }
//   shortfall:     haste still missing for the pair (0 = loop works)
//   immobileKeys:  skills with crowd control (제국의 명령 counts for them)
//   build:         'ap' / 'ad' / ''
//   catalog:       itemhaste.parseItemCatalog() entries
//   owned:         [{ name, boots, mana }] items held
//   resourceType:  live API championStats.resourceType ('MANA', 'ENERGY' ...)
function strategyTips(state) {
  const s = state || {};
  const tips = [];
  const p = s.pair;
  if (!p) return tips;
  const keys = [p.keyA, p.keyB];
  const lv = s.levels || {};
  const ownedList = s.owned || [];
  const owned = new Set(ownedList.map((o) => o.name));
  const build = s.build || '';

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
    tips.push({ kind: 'done', text: '무한쿨 완성: 이제 피해·생존 아이템', cls: 'ok' });
  } else {
    // 2. which haste the pair can use
    const imm = s.immobileKeys || [];
    let item = null;
    let what = '';
    if (keys.includes('R')) {
      item = pick(s.catalog, owned, build, 'ult');
      what = '궁 가속';
    }
    if (!item && keys.some((k) => imm.includes(k))) {
      item = pick(s.catalog, owned, build, 'immobile');
      what = 'CC 스킬 가속';
    }
    if (!item && !keys.includes('R')) {
      item = pick(s.catalog, owned, build, 'basic');
      what = '기본 스킬 가속';
    }
    if (item) {
      tips.push({ kind: 'item', text: what + ' 먼저: ' + item.name });
    } else {
      const g = pick(s.catalog, owned, build, 'haste', (c) => !c.boots);
      tips.push({ kind: 'item', text: '일반 스킬 가속 아이템 위주' + (g ? ': ' + g.name : '') });
    }

    // 3. boots
    if (!ownedList.some((o) => o.boots)) {
      const b = pick(s.catalog, owned, build, 'haste', (c) => c.boots);
      if (b) tips.push({ kind: 'boots', text: '신발: ' + b.name + ' (가속 ' + b.haste + ')' });
    }

    // 4. mana
    if (s.resourceType === 'MANA' && !ownedList.some((o) => o.mana)) {
      const m = pick(s.catalog, owned, build, 'haste', (c) => c.mana && !c.boots);
      tips.push({ kind: 'mana', text: '마나: 루프는 마나를 많이 씀' + (m ? ' → ' + m.name : '') });
    }

    // 5. augment
    if (build === 'ap') tips.push({ kind: 'augment', text: '증강: AP면 유레카(주문력 → 스킬 가속)' });
  }

  // 6. randomness
  tips.push({ kind: 'note', text: '반환은 무작위 다른 스킬로 감: 루프가 가끔 끊김', cls: 'dim' });
  return tips.slice(0, MAX_TIPS);
}

module.exports = { strategyTips, MAX_TIPS };
