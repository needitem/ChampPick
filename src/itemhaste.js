'use strict';

const https = require('https');

// Skill-specific haste from items, read from the client's own item data so
// values follow the current patch. The live API's general ability haste does
// NOT include these (확인 필요 in game), so they are added per skill:
//   궁극기 가속          -> R            (e.g. 악의 +20, 실험적 마공학판 +30)
//   기본 스킬 가속        -> Q/W/E        (e.g. 쇼진의 창 +25)
//   이동 불가 스킬 가속    -> immobilizing skills (e.g. 제국의 명령 +20)

const PATTERNS = {
  ult: /궁극기(?:의 스킬)? 가속이 (\d+) 증가/,
  basic: /기본 스킬 가속이 (\d+) 증가/,
  immobile: /이동 불가 효과를 지닌 스킬의 스킬 가속이 (\d+) 증가/,
};

// Fallback only (game data unreachable): description words that suggest an
// immobilizing effect.
const IMMOBILE_RE = /기절|속박|공중으로|띄웁|에어본|제압|수면|이동 불가|밀쳐|끌어당|도발|매혹|공포/;

// Champion game data published by CommunityDragon (Riot spell tags).
const BIN_URL = 'https://raw.communitydragon.org/latest/game/data/characters/';

function plain(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

// items: LCU /lol-game-data/assets/v1/items.json -> Map(id -> {ult, basic, immobile})
function parseItemEffects(items) {
  const map = new Map();
  for (const it of items || []) {
    const text = plain(it.description);
    const eff = {};
    for (const [k, re] of Object.entries(PATTERNS)) {
      const m = text.match(re);
      if (m) eff[k] = parseInt(m[1], 10);
    }
    if (Object.keys(eff).length) map.set(it.id, { name: it.name, ...eff });
  }
  return map;
}

// Sum over the items I own; the same item twice counts once (unique passive).
function sumItemHaste(itemIds, effects) {
  const out = { ult: 0, basic: 0, immobile: 0, sources: [] };
  for (const id of new Set(itemIds || [])) {
    const e = effects && effects.get(id);
    if (!e) continue;
    for (const k of ['ult', 'basic', 'immobile']) out[k] += e[k] || 0;
    out.sources.push(e.name);
  }
  return out;
}

function getJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Riot spell tags (game data) that matter for cooldown math.
//   immobile: what 제국의 명령 checks (both tag spellings exist, e.g. 야스오 Q)
//   dash:     돌진/점멸형 스킬 for the 돌진 augment (best effort: not every
//             dash carries a tag)
//   noHaste:  the skill's cooldown ignores ability haste
const TRAIT_TAGS = {
  immobile: ['Trait_ImmobilizingCCSpell', 'Trait_ImmobilizingCCAbility'],
  dash: ['Trait_PlayerSelectedDashDirection', 'Trait_PositiveEffect_Teleport'],
  noHaste: ['Trait_NotBenefitFromHaste'],
};

// bin: characters/<alias>/<alias>.bin.json -> { immobileKeys, dashKeys, noHasteKeys }
function traitsFromBin(bin, alias) {
  const rec = Object.values(bin || {}).find((v) => v && v.__type === 'CharacterRecord');
  const names = (rec && rec.spellNames) || [];
  const byPath = new Map(Object.entries(bin).map(([k, v]) => [k.toLowerCase(), v]));
  const out = { immobileKeys: [], dashKeys: [], noHasteKeys: [] };
  names.slice(0, 4).forEach((name, i) => {
    const spell = byPath.get(('characters/' + alias + '/spells/' + name).toLowerCase());
    const tags = spell && ((spell.mSpell && spell.mSpell.mSpellTags) || spell.mSpellTags);
    const json = tags ? JSON.stringify(tags) : JSON.stringify(spell || '');
    const key = 'QWER'[i];
    if (TRAIT_TAGS.immobile.some((t) => json.includes('"' + t + '"'))) out.immobileKeys.push(key);
    if (TRAIT_TAGS.dash.some((t) => json.includes('"' + t + '"'))) out.dashKeys.push(key);
    if (TRAIT_TAGS.noHaste.some((t) => json.includes('"' + t + '"'))) out.noHasteKeys.push(key);
  });
  return out;
}

// Back-compat helper used by older callers/tests.
function immobileKeysFromBin(bin, alias) {
  return traitsFromBin(bin, alias).immobileKeys;
}

const binCache = new Map(); // alias -> Promise<traits>

// alias: LCU champion json "alias" (e.g. "MonkeyKing"). Cached per session.
function fetchSpellTraits(alias) {
  const a = String(alias || '').toLowerCase();
  if (!a) return Promise.reject(new Error('no alias'));
  if (!binCache.has(a)) {
    const p = getJson(BIN_URL + a + '/' + a + '.bin.json').then((bin) => traitsFromBin(bin, a));
    p.catch(() => binCache.delete(a)); // allow a retry later
    binCache.set(a, p);
  }
  return binCache.get(a);
}

function fetchImmobileKeys(alias) {
  return fetchSpellTraits(alias).then((t) => t.immobileKeys);
}

// champion: LCU champion json -> e.g. ['Q', 'E'] (fallback guess)
function guessImmobileKeys(champion) {
  return ((champion && champion.spells) || [])
    .filter((s) => IMMOBILE_RE.test(plain(s.description)))
    .map((s) => (s.spellKey || '').toUpperCase())
    .filter((k) => ['Q', 'W', 'E', 'R'].includes(k));
}

module.exports = {
  parseItemEffects,
  sumItemHaste,
  guessImmobileKeys,
  fetchImmobileKeys,
  fetchSpellTraits,
  traitsFromBin,
  immobileKeysFromBin,
};
