'use strict';

// Text helpers for the in-game cards: advice results and champion mechanics
// read from the client's skill text (resets, skills whose cooldown starts
// after a spin or channel, cast times). Loaded after renderer.js.

function afterText(x) {
  return x.shortfall > 0 ? '부족 ' + x.shortfall : '가능';
}

// e.g. "Q→W 초기화(조건부)", "W 쿨 2초↓", "P→QWE 쿨 10%↓"
const FROM_LABEL = { AA: '평타', ANY: '스킬' };

function resetText(r) {
  const n = r.value != null ? r.value : '';
  const what =
    r.type === 'reset' ? '초기화' : r.type === 'setTo' ? '쿨 ' + (n !== '' ? n + '초로' : '감소') : '쿨 ' + n + (r.type === 'percent' ? '%↓' : n !== '' ? '초↓' : '↓');
  const from = FROM_LABEL[r.from] || r.from;
  const head = r.from === r.target ? r.target : from + '→' + r.target;
  const use =
    r.use === 'yes'
      ? r.trigger === 'target'
        ? ' (대상 지정 적중, 반영됨)'
        : ' (반영됨)'
      : r.use === 'hit'
        ? ' (적중 조건, 미반영)'
        : r.trigger === 'kill'
          ? ' (처치 조건, 미반영)'
          : r.conditional
            ? ' (조건부, 미반영)'
            : ' (미반영)';
  return head + ' ' + what + use;
}

function mechLines(m) {
  if (!m) return [];
  const lines = [];
  // one line per source and effect: "P→QWE 쿨 2초↓(조건부)"
  const groups = new Map();
  for (const r of m.resets || []) {
    const id = [r.from, r.type, r.value, r.use, r.trigger, r.conditional, r.from === r.target].join('|');
    const g = groups.get(id);
    if (g) g.target += r.target;
    else groups.set(id, { ...r });
  }
  for (const r of groups.values()) lines.push({ cls: '', text: resetText(r), title: r.text });
  if (m.resetNote) lines.push({ cls: 'warn', text: m.resetNote, title: '' });
  for (const k of m.delayedKeys || []) {
    const d = (m.delays || {})[k];
    const kind = (m.spinKeys || []).includes(k) ? '회전' : (m.channelKeys || []).includes(k) ? '정신 집중' : '효과';
    lines.push(
      d && d.length
        ? { cls: '', text: k + ' ' + kind + ' 끝난 뒤 쿨 시작 (반영됨)', title: '지속시간 ' + d.join('/') + '초를 쿨타임 창에서 뺌' }
        : { cls: 'warn', text: k + ' ' + kind + ' 끝난 뒤 쿨 시작 (지속시간 확인 필요, 미반영)', title: '' }
    );
  }
  // Skills the 승리를 위한 회전 augment speeds up (tag or skill text).
  if ((m.spinKeys || []).length) {
    lines.push({ cls: '', text: '회전 스킬 ' + m.spinKeys.join('') + ' (승리를 위한 회전 대상)', title: '태그 또는 스킬 설명 기준, 확인 필요' });
  }
  // Cast times (선딜) counted in the calculation; 후딜 is not in the data.
  const casts = Object.entries(m.castTimes || {}).filter(([, v]) => (Array.isArray(v) ? v.some((x) => x > 0) : v > 0));
  if (casts.length) {
    const txt = casts.map(([k, v]) => k + ' ' + (Array.isArray(v) ? v[0] : v) + '초').join(' ');
    lines.push({ cls: '', text: '선딜 반영 ' + txt, title: '시전 중에도 상대 스킬 쿨이 돌아서 그만큼 유리하게 계산. 후딜은 데이터에 없어 미반영' });
  }
  return lines;
}
