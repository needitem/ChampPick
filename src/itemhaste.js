'use strict';

const https = require('https');
const { delaysFromBin, castTimesFromBin } = require('./mechanics');
const { itemKind } = require('./suit');
const { powerFromBin } = require('./spellpower');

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

// General ability haste listed in an item's stats block (e.g. "<attention>20</attention> 스킬 가속").
// Both word orders are accepted; "기본 스킬 가속" / "궁극기 가속" are not general haste.
// 확인 필요: exact stats markup of the Korean client may differ per patch.
// Read line by line (stats lines are split by <br>): on one flattened line
// "마나 400 / 스킬 가속 20" would read as 400.
function generalHaste(description) {
  const html = String(description || '');
  const m = html.match(/<stats>([\s\S]*?)<\/stats>/i);
  if (!m) return 0;
  for (const raw of m[1].split(/<br\s*\/?>/i)) {
    const line = plain(raw).trim();
    if (!/스킬 가속/.test(line) || /기본 스킬 가속|궁극기/.test(line)) continue;
    const n = line.match(/(\d+)/);
    if (n) return parseInt(n[1], 10);
  }
  return 0;
}

// Bonus attack speed (percent) listed in an item's stats block
// (e.g. "<attention>35%</attention> 공격 속도"). Both word orders are accepted.
// Used only for 순수주의자, which turns bonus attack speed into ability haste.
// 확인 필요: exact stats markup of the Korean client may differ per patch.
function attackSpeed(description) {
  const html = String(description || '');
  const m = html.match(/<stats>([\s\S]*?)<\/stats>/i);
  const text = plain(m ? m[1] : '');
  const a = text.match(/(\d+(?:\.\d+)?)\s*%\s*공격 속도/);
  if (a) return parseFloat(a[1]);
  const b = text.match(/공격 속도\s*(\d+(?:\.\d+)?)\s*%/);
  return b ? parseFloat(b[1]) : 0;
}

// Mana, or getting it back (정수 약탈자).
function givesMana(it) {
  const c = it.categories || [];
  return c.includes('Mana') || c.includes('ManaRegen');
}

function isBoots(it) {
  return (it.categories || []).includes('Boots');
}

// Buyable items for the build advice: { id, name, price, haste, ult, basic,
// immobile, attackSpeed, kind, boots, mana, from }. Items without haste are
// kept: the build needs its damage items too (build.js).
// Completed items only (no upgrade in the shop), boots included; one entry per name.
// items.json has no map field: allowId (optional) keeps only the items sold
// on the current map (itemsOnMap from Riot's Data Dragon). It is applied
// before one entry per name is chosen, so a map's own variant of an item
// (e.g. an ARAM id) is not lost to another map's lower id.
function parseItemCatalog(items, allowId) {
  return onePerName(catalogCandidates(items), allowId);
}

const SPECIAL_PRICE = 2000;

// Every catalog entry before the map filter and the one-per-name choice.
function catalogCandidates(items) {
  const out = [];
  const notSold = new Set((items || []).filter((i) => i && i.inStore === false).map((i) => i.id));
  for (const it of items || []) {
    if (!it || !(it.id > 0) || !it.name) continue;
    if (it.inStore === false || !(it.priceTotal > 0)) continue;
    if (it.requiredChampion || it.requiredAlly || it.requiredBuffCurrencyName) continue;
    // 속삭이는 머리띠 only turns into 악곡의 왕관 by itself: that is no upgrade to buy
    if ((it.to || []).some((id) => !notSold.has(id)) && !isBoots(it)) continue;
    // Special items with no recipe (공허의 불길, 궁극의 히드라, 황금 뒤집개 at
    // 2500-6000 g) are not in the normal shop although Data Dragon lists
    // them as purchasable. Starter items with no recipe cost far less.
    if (!(it.from || []).length && it.priceTotal >= SPECIAL_PRICE) continue;
    const text = plain(it.description);
    const eff = { haste: generalHaste(it.description), attackSpeed: attackSpeed(it.description) };
    for (const [k, re] of Object.entries(PATTERNS)) {
      const m = text.match(re);
      if (m) eff[k] = parseInt(m[1], 10);
    }
    const anyHaste = eff.haste || eff.ult || eff.basic || eff.immobile || eff.attackSpeed;
    if (!anyHaste && !isBoots(it) && it.priceTotal < SPECIAL_PRICE) continue; // potions, starter items
    out.push({
      id: it.id,
      name: it.name,
      price: it.priceTotal,
      haste: eff.haste || 0,
      ult: eff.ult || 0,
      basic: eff.basic || 0,
      immobile: eff.immobile || 0,
      attackSpeed: eff.attackSpeed || 0,
      kind: itemKind(it.categories, it.description, !!(eff.ult || eff.basic || eff.immobile)),
      boots: isBoots(it),
      mana: givesMana(it),
      from: it.from || [],
    });
  }
  return out;
}

function onePerName(entries, allowId) {
  const byName = new Map();
  for (const c of entries) {
    if (allowId && !allowId(c.id)) continue;
    const prev = byName.get(c.name);
    if (!prev || c.id < prev.id) byName.set(c.name, c);
  }
  return [...byName.values()];
}

// The plain 장화 (300 g) still has to be upgraded, so it does not count as
// having boots.
const BASIC_BOOTS_PRICE = 500;

// item id -> { id, name, base, boots, mana, haste, kind, price, from } for
// items I may hold.
//   base:  name of the shop item it was transformed from (대천사의 포옹 <-
//          대천사의 지팡이): owning one means owning the other. '' if none.
//   boots: finished boots
function itemInfo(items) {
  const list = (items || []).filter((i) => i && i.id > 0);
  const nameOf = new Map(list.map((i) => [i.id, i.name]));
  return new Map(
    list.map((i) => [
      i.id,
      {
        id: i.id,
        name: i.name,
        base: (i.specialRecipe > 0 && nameOf.get(i.specialRecipe)) || '',
        boots: isBoots(i) && i.priceTotal > BASIC_BOOTS_PRICE,
        mana: givesMana(i),
        haste: generalHaste(i.description),
        kind: itemKind(i.categories, i.description, Object.values(PATTERNS).some((re) => re.test(plain(i.description)))),
        price: i.priceTotal || 0,
        from: i.from || [],
      },
    ])
  );
}

// Riot Data Dragon item.json -> Set of item ids sold on one map
// (data[id].maps["12"] === true). Arena-only items (map 30) are left out of
// an ARAM / 아수라장 (map 12) game this way.
function itemsOnMap(ddragonItems, mapNumber) {
  const ids = new Set();
  const data = (ddragonItems && ddragonItems.data) || {};
  const key = String(mapNumber);
  for (const [id, it] of Object.entries(data)) {
    if (it && it.maps && it.maps[key] === true) ids.add(Number(id));
  }
  return ids;
}

const DDRAGON = 'https://ddragon.leagueoflegends.com';

// Latest Data Dragon item.json (a few hundred KB). Throws when unreachable.
async function fetchDdragonItems() {
  const versions = await getJson(DDRAGON + '/api/versions.json');
  const v = Array.isArray(versions) && versions[0];
  if (!v || !/^[\w.]+$/.test(v)) throw new Error('no ddragon version');
  return getJson(DDRAGON + '/cdn/' + v + '/data/en_US/item.json', 10000);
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

// Upper bound for one CommunityDragon champion .bin.json (they are a few MB).
const MAX_JSON_CHARS = 32 * 1024 * 1024;

function getJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      let body = '';
      let size = 0;
      res.setEncoding('utf8');
      res.on('data', (d) => {
        size += d.length;
        if (size > MAX_JSON_CHARS) return req.destroy(new Error('response too large'));
        body += d;
      });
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
// Spinning skills (승리를 위한 회전): no confirmed tag name, so any Trait_ tag
// that mentions Spin counts. Text ("회전") fills in where no tag is found.
const SPIN_TAG = /"Trait_[A-Za-z_]*Spin[A-Za-z_]*"/i;

// bin: characters/<alias>/<alias>.bin.json -> { immobileKeys, dashKeys, noHasteKeys }
function traitsFromBin(bin, alias) {
  const rec = Object.values(bin || {}).find((v) => v && v.__type === 'CharacterRecord');
  const names = (rec && rec.spellNames) || [];
  const byPath = new Map(Object.entries(bin).map(([k, v]) => [k.toLowerCase(), v]));
  const out = { immobileKeys: [], dashKeys: [], noHasteKeys: [], spinKeys: [] };
  names.slice(0, 4).forEach((name, i) => {
    const spell = byPath.get(('characters/' + alias + '/spells/' + name).toLowerCase());
    const tags = spell && ((spell.mSpell && spell.mSpell.mSpellTags) || spell.mSpellTags);
    const json = tags ? JSON.stringify(tags) : JSON.stringify(spell || '');
    const key = 'QWER'[i];
    if (TRAIT_TAGS.immobile.some((t) => json.includes('"' + t + '"'))) out.immobileKeys.push(key);
    if (TRAIT_TAGS.dash.some((t) => json.includes('"' + t + '"'))) out.dashKeys.push(key);
    if (TRAIT_TAGS.noHaste.some((t) => json.includes('"' + t + '"'))) out.noHasteKeys.push(key);
    if (SPIN_TAG.test(json)) out.spinKeys.push(key);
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
  const a = String(alias || '').toLowerCase().replace(/[^a-z0-9_]/g, ''); // alias goes into a URL path
  if (!a) return Promise.reject(new Error('no alias'));
  if (!binCache.has(a)) {
    // Only the derived traits are kept; the multi-MB bin itself is dropped.
    const p = getJson(BIN_URL + a + '/' + a + '.bin.json').then((bin) => ({
      ...traitsFromBin(bin, a),
      delays: delaysFromBin(bin, a, ['Q', 'W', 'E', 'R']),
      castTimes: castTimesFromBin(bin, a),
      power: powerFromBin(bin, a),
    }));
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
  parseItemCatalog,
  catalogCandidates,
  onePerName,
  itemInfo,
  generalHaste,
  attackSpeed,
  itemsOnMap,
  fetchDdragonItems,
  sumItemHaste,
  guessImmobileKeys,
  fetchImmobileKeys,
  fetchSpellTraits,
  traitsFromBin,
  immobileKeysFromBin,
};
