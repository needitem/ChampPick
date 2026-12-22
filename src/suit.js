'use strict';

// Which items suit my champion: the haste math alone would hand a marksman a
// tank item because it has 20 haste. Two inputs, both from client data:
//   itemKind():     what an item is for, from its store categories
//   buildProfile(): what I am building, from the items held first and the
//                   champion's role / damage type otherwise
// suitTier() joins them: 0 = fits, 1 = second choice, null = never suggest.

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
    damage,
    ranged: info.attackType === 'ranged',
    tankOk: roles.includes('tank'),
    supportOk: roles[0] === 'support' && (play.utility || 0) >= 3,
  };
}

// item: catalog entry ({ kind, ult, basic, immobile }).
function suitTier(item, profile) {
  const p = profile || {};
  const kind = item.kind;
  if (!kind || kind === 'boots') return 0;
  const specific = !!(item.ult || item.basic || item.immobile);
  if (kind === 'tank') return p.build === 'tank' ? 0 : p.tankOk ? 1 : null;
  if (kind === 'support') return p.supportOk && p.build !== 'ad' ? 1 : null;
  if (!p.build) return 0;
  if (kind === 'mixed') return p.build === 'tank' ? null : 1;
  const side = SIDE[kind];
  if (p.build === 'tank') return side === p.damage ? 1 : null;
  if (side === p.build) return kind === 'bruiser' && p.ranged ? 1 : 0;
  // Nothing bought yet on an AD champion: the loop is built on skills, so an
  // AP item made for it (악의, 제국의 명령 on 애쉬) is still open.
  return !p.decided && p.build === 'ad' && specific ? 0 : null;
}

module.exports = { itemKind, buildProfile, suitTier };
