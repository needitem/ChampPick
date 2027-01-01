'use strict';

// Which items suit my champion: the haste math alone would hand a marksman a
// tank item because it has 20 haste. Two inputs, both from client data:
//   itemKind():     what an item is for, from its store categories
//   buildProfile(): what I am building, from the items held first and the
//                   champion's role / damage type otherwise
// build.js turns both into a recommendation.

// Kinds: 'boots', 'tank', 'support' (heal / shield), 'bruiser' (AD with
// health), 'ad', 'ap', 'mixed' (AP and AD).
//   specific: the item has ultimate / basic / CC skill haste. 제국의 명령 looks
//   like a support item by category but is a loop item.
function itemKind(categories, description, specific) {
  const c = categories || [];
  const has = (x) => c.includes(x);
  if (has('Boots')) return 'boots';
  const ap = has('SpellDamage');
  const damage = has('Damage') || has('CriticalStrike') || has('ArmorPenetration');
  // attack speed on an armor item (밴들파이프) is still a tank item
  const ad = damage || (has('AttackSpeed') && !has('Armor'));
  const stats = (String(description || '').match(/<stats>([\s\S]*?)<\/stats>/i) || [])[1] || '';
  const heals = /회복 및 보호막/.test(stats.replace(/<[^>]+>/g, ''));
  if (!specific && !damage && (heals || (ap && has('ManaRegen')))) return 'support';
  if (ap && ad) return 'mixed';
  if (ap) return 'ap';
  if (ad) return has('Health') ? 'bruiser' : 'ad';
  return 'tank';
}

const SIDE = { ap: 'ap', support: 'ap', ad: 'ad', bruiser: 'ad', tank: 'tank' };

// champion: LCU champion json; owned: [{ kind, price }] of the items held.
// Items are weighed by gold: one finished item says more than a component.
// Returns { build: 'ap' | 'ad' | 'tank' | '', decided, damage, ranged, tankOk, supportOk }
//   decided: the items held settled it, not the champion's default
//   gold:    gold spent per side
function buildProfile(champion, owned) {
  const ch = champion || {};
  const roles = ch.roles || [];
  const info = ch.tacticalInfo || {};
  const play = ch.playstyleInfo || {};
  const damage = info.damageType === 'kMagic' ? 'ap' : info.damageType === 'kPhysical' ? 'ad' : '';

  const gold = { ap: 0, ad: 0, tank: 0 };
  for (const o of owned || []) {
    const side = o && SIDE[o.kind];
    if (side) gold[side] += o.price || 1;
  }
  const top = ['ap', 'ad', 'tank'].sort((a, b) => gold[b] - gold[a]);
  const decided = gold[top[0]] > gold[top[1]];
  const isTank = roles[0] === 'tank';
  return {
    build: decided ? top[0] : isTank ? 'tank' : damage,
    decided,
    gold,
    damage,
    ranged: info.attackType === 'ranged',
    tankOk: roles.includes('tank'),
    supportOk: roles[0] === 'support' && (play.utility || 0) >= 3,
  };
}

module.exports = { itemKind, buildProfile };
