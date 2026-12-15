'use strict';

// Champion-specific cooldown mechanics, read from the client's own skill text
// (/lol-game-data/assets/v1/champions/{id}.json), so they follow the patch the
// player is on instead of a hand-kept list.
//
//   resets:  "using / hitting with skill X resets or reduces skill Y's cooldown"
//            e.g. 처치 시 재사용 대기시간 초기화, 재사용 대기시간이 N초 감소
//   delayed: skills whose cooldown starts only after their effect ends
//            (spins, channels, recast windows) - e.g. 효과가 끝나면 재사용
//            대기시간이 시작됩니다
//   spin / channel: skills described as spinning (회전) or channelled
//            (정신 집중 / 채널링); shown as a hint, used to pick a duration
//
// Text matching is best effort (확인 필요 per patch and language). Pure
// functions, no Electron or network, so they can be tested alone.

const KEYS = ['Q', 'W', 'E', 'R'];

const COOLDOWN = '재사용 대기(?:시간|하는 시간)';
const RE_RESET = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(?:즉시\\s*|모두\\s*)?초기화');
const RE_PERCENT = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(?:남은\\s*)?(?:재사용 대기시간의\\s*)?(\\d+(?:\\.\\d+)?)\\s*%\\s*(?:만큼\\s*)?(?:감소|줄어|단축)');
const RE_SECONDS = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(\\d+(?:\\.\\d+)?)\\s*초\\s*(?:만큼\\s*)?(?:감소|줄어|단축)');
const RE_DELAYED = new RegExp(
  '(?:끝난|종료된|끝나야|종료되어야|끝나면|종료되면|끝난 후|종료된 후|마친 후|사라지면)[^.。]*?' + COOLDOWN + '[^.。]*?(?:시작|적용|돌기)' +
    '|' + COOLDOWN + '(?:은|는)[^.。]*?(?:끝난|종료된|마친)\\s*(?:후|뒤)(?:에|부터)?[^.。]*?시작'
);
const RE_CONDITION = /처치|관여|적중|맞히|명중|피해를 입히|공격하면|기본 공격|막아|흡수|회수|주우|획득|중첩/;
const RE_SPIN = /회전/;
const RE_CHANNEL = /정신 집중|채널링|집중하/;

function plain(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/@[^@]*@/g, 'N') // dynamic placeholders (@Effect1Amount@ ...)
    .replace(/\s+/g, ' ')
    .trim();
}

function sentences(text) {
  return plain(text)
    .split(/(?<=[.!?。])\s+|\.\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function spellText(s) {
  return [s && s.description, s && s.dynamicDescription].filter(Boolean).join('. ');
}

// Skill keys named in a sentence (by the skill's Korean name), excluding `self`.
function namedKeys(sentence, spells, self) {
  const out = [];
  for (const sp of spells) {
    const key = (sp.spellKey || '').toUpperCase();
    if (!KEYS.includes(key) || key === self || !sp.name) continue;
    if (sentence.includes(sp.name)) out.push(key);
  }
  return out;
}

function trimText(t, max = 60) {
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// champion: LCU champion json -> { resets, delayedKeys, spinKeys, channelKeys }
function extractMechanics(champion) {
  const spells = ((champion && champion.spells) || []).filter((s) => KEYS.includes((s.spellKey || '').toUpperCase()));
  const sources = spells.map((s) => ({ key: s.spellKey.toUpperCase(), text: spellText(s) }));
  if (champion && champion.passive) sources.push({ key: 'P', text: spellText(champion.passive) });

  const resets = [];
  const seen = new Set();
  const delayed = new Set();
  const spin = new Set();
  const channel = new Set();

  for (const src of sources) {
    for (const sent of sentences(src.text)) {
      if (src.key !== 'P') {
        if (RE_DELAYED.test(sent)) delayed.add(src.key);
        if (RE_SPIN.test(sent)) spin.add(src.key);
        if (RE_CHANNEL.test(sent)) channel.add(src.key);
      }
      let type = null;
      let value = 0;
      let m;
      if (RE_RESET.test(sent)) type = 'reset';
      else if ((m = sent.match(RE_PERCENT))) (type = 'percent'), (value = parseFloat(m[1]));
      else if ((m = sent.match(RE_SECONDS))) (type = 'seconds'), (value = parseFloat(m[1]));
      if (!type) continue;
      let targets = namedKeys(sent, spells, src.key);
      // No other skill named: the sentence is about the skill itself (or, in
      // the passive, about "기본 스킬" - every basic ability).
      if (!targets.length) targets = src.key === 'P' ? (/기본 스킬/.test(sent) ? ['Q', 'W', 'E'] : []) : [src.key];
      for (const target of targets) {
        const id = src.key + '>' + target + ':' + type;
        if (seen.has(id)) continue;
        seen.add(id);
        resets.push({
          from: src.key,
          target,
          type,
          value,
          conditional: RE_CONDITION.test(sent),
          text: trimText(sent),
        });
      }
    }
  }

  return {
    resets,
    delayedKeys: KEYS.filter((k) => delayed.has(k)),
    spinKeys: KEYS.filter((k) => spin.has(k)),
    channelKeys: KEYS.filter((k) => channel.has(k)),
  };
}

// Seconds per rank that a delayed skill stays active before its cooldown
// starts, from CommunityDragon's champion .bin.json (mChannelDuration, else a
// data value named like "...Duration"). Returns { Q: [..], ... } for the given
// keys only; missing data means "not counted" (확인 필요 in game).
function delaysFromBin(bin, alias, keys) {
  const out = {};
  if (!bin || !alias || !keys || !keys.length) return out;
  const rec = Object.values(bin).find((v) => v && v.__type === 'CharacterRecord');
  const names = (rec && rec.spellNames) || [];
  const byPath = new Map(Object.entries(bin).map(([k, v]) => [k.toLowerCase(), v]));
  names.slice(0, 4).forEach((name, i) => {
    const key = KEYS[i];
    if (!keys.includes(key)) return;
    const spell = byPath.get(('characters/' + alias + '/spells/' + name).toLowerCase());
    const m = (spell && spell.mSpell) || spell || {};
    let vals = Array.isArray(m.mChannelDuration) ? m.mChannelDuration : null;
    if (!vals || !vals.some((v) => v > 0)) {
      // Prefer names that describe the skill's own active time over e.g. SlowDuration.
      const dvs = (m.mDataValues || []).filter((d) => d && Array.isArray(d.mValues) && /duration$/i.test(d.mName || ''));
      const pick = (re) => dvs.find((d) => re.test(d.mName));
      const dv = pick(/^spinduration$/i) || pick(/^channelduration$/i) || pick(/^(active|buff|total)?duration$/i) || pick(/spin|channel/i);
      vals = dv ? dv.mValues : null;
    }
    if (!vals) return;
    // bin arrays carry a leading rank-0 entry: ranks start at index 1
    const ranks = vals.length >= 6 ? vals.slice(1) : vals;
    const clean = ranks.map((v) => (Number.isFinite(v) && v > 0 && v < 30 ? Math.round(v * 100) / 100 : 0));
    if (clean.some((v) => v > 0)) out[key] = clean;
  });
  return out;
}

// Cast time (선딜) of each basic/ultimate spell from the champion .bin.json
// (mSpell.mCastTime: one number, or a list per rank). A missing value means
// "unknown" and is left out, so the calculation counts it as 0. Recovery time
// after the cast (후딜) is not in this data. 확인 필요 in game.
function castTimesFromBin(bin, alias) {
  const out = {};
  if (!bin || !alias) return out;
  const rec = Object.values(bin).find((v) => v && v.__type === 'CharacterRecord');
  const names = (rec && rec.spellNames) || [];
  const byPath = new Map(Object.entries(bin).map(([k, v]) => [k.toLowerCase(), v]));
  names.slice(0, 4).forEach((name, i) => {
    const spell = byPath.get(('characters/' + alias + '/spells/' + name).toLowerCase());
    const m = (spell && spell.mSpell) || spell || {};
    let v = m.mCastTime;
    if (Array.isArray(v)) {
      v = v.filter((x) => Number.isFinite(x) && x >= 0 && x < 5);
      if (v.length >= 6) v = v.slice(1); // leading rank-0 entry
      if (v.some((x) => x > 0)) out[KEYS[i]] = v;
    } else if (Number.isFinite(v) && v > 0 && v < 5) {
      out[KEYS[i]] = v;
    }
  });
  return out;
}

module.exports = { extractMechanics, delaysFromBin, castTimesFromBin, plain };
