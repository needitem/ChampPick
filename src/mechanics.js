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

const KNOWN = require('./data/cooldown-effects.json');

const KEYS = ['Q', 'W', 'E', 'R'];
const BASIC = ['Q', 'W', 'E'];

const COOLDOWN = '재사용 대기(?:시간|하는 시간)';
const RE_RESET = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(?:즉시\\s*|모두\\s*)?초기화');
const RE_PERCENT = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(?:남은\\s*)?(?:재사용 대기시간의\\s*)?(\\d+(?:\\.\\d+)?)\\s*%\\s*(?:만큼\\s*)?(?:감소|줄어|단축)');
const RE_SECONDS = new RegExp(COOLDOWN + '(?:이|을|가)?\\s*(\\d+(?:\\.\\d+)?)\\s*초\\s*(?:만큼\\s*)?(?:감소|줄어|단축)');
const RE_DELAYED = new RegExp(
  '(?:끝난|종료된|끝나야|종료되어야|끝나면|종료되면|끝난 후|종료된 후|마친 후|사라지면)[^.。]*?' + COOLDOWN + '[^.。]*?(?:시작|적용|돌기)' +
    '|' + COOLDOWN + '(?:은|는)[^.。]*?(?:끝난|종료된|마친)\\s*(?:후|뒤)(?:에|부터)?[^.。]*?시작'
);
const RE_CONDITION = /처치|관여|적중|맞히|맞은|맞으면|명중|피해를 입히|공격하면|기본 공격|막아|흡수|회수|주우|획득|중첩/;
// Conditions the archmage loop cannot count on (kills, pick-ups, stacks,
// blocking): such effects are shown but never calculated.
const RE_KILL = /처치|관여|막아|흡수|회수|주우|획득|중첩|기본 공격/;
// Something the skill itself always grants on cast, so gaining it is not an
// extra condition (키아나 W 지형 조작 always gathers an element: LoL wiki V26.21).
const RE_CAST_GAIN = /원소를\s*(?:획득|얻)/;
// "If it hits": shown only (적중 조건), never counted: a miss gives nothing.
const RE_HIT = /적중|맞히|맞은|맞으면|명중|피해를 입히|공격하면/;
// "When Ryze casts another basic ability, Overload's cooldown resets":
// the trigger is the OTHER skills, the target is this one.
const RE_OTHERS_CAST = /다른\s*(기본\s*)?스킬(?:을|를|로)?\s*(?:사용|시전)/;
// Targets named as a group instead of by skill name.
const RE_OTHER_BASIC = /다른\s*기본\s*스킬/;
const RE_ALL = /모든\s*(기본\s*)?스킬/;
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

function spellName(spells, key) {
  const sp = spells.find((x) => (x.spellKey || '').toUpperCase() === key);
  return (sp && sp.name) || key;
}

function escapeRe(t) {
  return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Surveyed resets for this champion, by LCU alias, or null if not surveyed.
function knownEffects(champion) {
  const alias = String((champion && champion.alias) || '').toLowerCase();
  const c = alias && KNOWN.champions[alias];
  if (!c) return null;
  const resets = c.effects.map((e) => {
    const counted =
      // 'target': a unit-targeted skill that cannot miss, so its on-hit cut is counted
      (e.trigger === 'cast' || e.trigger === 'target') && KEYS.includes(e.from) && KEYS.includes(e.target) && (e.type === 'reset' || e.value > 0);
    return {
      from: e.from,
      target: e.target,
      type: e.type,
      value: e.value,
      trigger: e.trigger,
      conditional: e.trigger !== 'cast',
      use: counted ? 'yes' : e.trigger === 'hit' ? 'hit' : 'no',
      text: e.note + (c.patch ? ' (LoL 위키 ' + c.patch + ')' : ''),
    };
  });
  return { resets, note: c.unverified ? '확인 필요: ' + c.unverified : '' };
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
      const kill = RE_KILL.test(sent.replace(RE_CAST_GAIN, ''));
      const hit = !kill && RE_HIT.test(sent);
      const pairs = []; // [from, target]
      let m2;
      if (src.key !== 'P' && (m2 = sent.match(RE_OTHERS_CAST))) {
        // other skills' casts reset / reduce this one
        const pool = m2[1] ? BASIC : KEYS;
        for (const k of pool) if (k !== src.key) pairs.push([k, src.key]);
      } else {
        let targets = namedKeys(sent, spells, src.key);
        // "지형 조작으로 원소를 얻으면 재사용 대기시간이 초기화" written on Q: the named
        // skill is the trigger, not the target, when none is written as "<이름>의 재사용".
        const asTarget = (k) => {
          const nm = spellName(spells, k);
          return new RegExp(escapeRe(nm) + '\\s*(?:의\\s*)?(?:남은\\s*)?재사용').test(sent);
        };
        if (src.key !== 'P' && targets.length && !targets.some(asTarget) && /재사용 대기시간/.test(sent)) {
          for (const k of targets) pairs.push([k, src.key]);
          targets = [];
        } else if (!targets.length) {
          let m3;
          if (src.key === 'P') targets = /기본 스킬/.test(sent) ? BASIC.slice() : [];
          else if ((m3 = sent.match(RE_ALL))) targets = m3[1] ? BASIC.slice() : KEYS.slice();
          else if (RE_OTHER_BASIC.test(sent)) targets = BASIC.filter((k) => k !== src.key);
          else targets = [src.key]; // about the skill itself
        }
        for (const t of targets) pairs.push([src.key, t]);
      }
      for (const [from, target] of pairs) {
        const id = from + '>' + target + ':' + type;
        if (seen.has(id)) continue;
        seen.add(id);
        resets.push({
          from,
          target,
          type,
          value,
          conditional: RE_CONDITION.test(sent),
          // counted in the calculation: yes only; hit and no are shown
          use: from === 'P' || kill || (type !== 'reset' && !(value > 0)) ? 'no' : hit ? 'hit' : 'yes',
          text: trimText(sent),
        });
      }
    }
  }

  // Champions surveyed one by one (src/data/cooldown-effects.json) use that
  // data; the skill text above is the fallback for champions not in it.
  const known = knownEffects(champion);
  return {
    resets: known ? known.resets : resets,
    resetSource: known ? 'data' : 'text',
    resetNote: known ? known.note : '',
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

// Effects the calculation counts, as { from: { target: { seconds, percent,
// reset, hit } } }: casting `from` cuts `target`'s cooldown. Passive and
// kill / pick-up conditioned effects are left out (shown only).
function refundsFromResets(resets) {
  const out = {};
  for (const r of resets || []) {
    if (!r || r.use !== 'yes') continue;
    if (!KEYS.includes(r.from) || !KEYS.includes(r.target)) continue;
    const slot = ((out[r.from] = out[r.from] || {})[r.target] =
      out[r.from][r.target] || { seconds: 0, percent: 0, reset: false, hit: false });
    if (r.type === 'reset') slot.reset = true;
    else if (r.type === 'setTo') slot.setTo = Math.min(slot.setTo != null ? slot.setTo : Infinity, r.value);
    else if (r.type === 'seconds') slot.seconds += r.value;
    else if (r.type === 'percent') slot.percent = Math.min(100, Math.max(slot.percent, r.value));
    if (r.use === 'hit') slot.hit = true;
  }
  return out;
}

module.exports = { extractMechanics, knownEffects, refundsFromResets, delaysFromBin, castTimesFromBin, plain };
