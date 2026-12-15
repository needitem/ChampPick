'use strict';

// In-game build advice for 대마법사: which augment / item closes the remaining
// haste gap fastest, plus champion mechanics read from the client's skill
// text (resets, skills whose cooldown starts after a spin or channel).
// Folded by default to a single line so it never covers the map.
// Loaded after renderer.js and shares its globals (esc, contentEl, render,
// lastState).

let advOpen = false;
try {
  advOpen = localStorage.getItem('advOpen') === '1';
} catch (e) {
  /* storage unavailable: default folded */
}
function setAdvOpen(v) {
  advOpen = v;
  try {
    localStorage.setItem('advOpen', v ? '1' : '0');
  } catch (e) {
    /* ignore */
  }
}

function afterText(x) {
  return x.shortfall > 0 ? '부족 ' + x.shortfall : '가능';
}

// e.g. "Q→W 초기화(조건부)", "W 쿨 2초↓", "P→QWE 쿨 10%↓"
function resetText(r) {
  const what = r.type === 'reset' ? '초기화' : '쿨 ' + r.value + (r.type === 'percent' ? '%↓' : '초↓');
  const head = r.from === r.target ? r.target : r.from + '→' + r.target;
  return head + ' ' + what + (r.conditional ? '(조건부)' : '');
}

function mechLines(m) {
  if (!m) return [];
  const lines = [];
  // one line per source and effect: "P→QWE 쿨 2초↓(조건부)"
  const groups = new Map();
  for (const r of m.resets || []) {
    const id = [r.from, r.type, r.value, r.conditional, r.from === r.target].join('|');
    const g = groups.get(id);
    if (g) g.target += r.target;
    else groups.set(id, { ...r });
  }
  for (const r of groups.values()) lines.push({ cls: '', text: resetText(r), title: r.text });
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

function adviceHtml(s) {
  const a = s.advice;
  const mLines = mechLines(s.mech);
  if (!a && !mLines.length) return '';

  let summary;
  let ok = false;
  if (!a) summary = '특성 ' + mLines.length;
  else if (a.base.shortfall === 0) {
    summary = '지금 무한쿨 가능';
    ok = true;
  } else {
    const picks = [a.augments[0], a.items[0]].filter(Boolean).map((x) => x.name);
    summary = picks.length ? '추천: ' + picks.join(' · ') : '도움 되는 증강·아이템 없음';
  }

  const html = [
    '<button class="adv-head" id="adv-toggle" title="조언 ' + (advOpen ? '접기' : '펼치기') + '">' +
      (advOpen ? '▾' : '▸') + ' 조언' +
      '<span class="adv-sum' + (ok ? ' ok' : '') + '">' + esc(summary) + '</span>' +
    '</button>',
  ];
  if (!advOpen) return html.join('');

  html.push('<div class="adv-list">');
  if (a && a.base.shortfall > 0) {
    for (const x of a.augments) {
      html.push('<div>증강 <b>' + esc(x.name) + '</b> → <span class="' + (x.shortfall ? '' : 'ok') + '">' + esc(afterText(x)) + '</span></div>');
    }
    for (const x of a.items) {
      html.push(
        '<div>템 <b>' + esc(x.name) + '</b>' + (x.price ? ' ' + esc(x.price) + 'G' : '') +
          ' → <span class="' + (x.shortfall ? '' : 'ok') + '">' + esc(afterText(x)) + '</span></div>'
      );
    }
  }
  for (const l of mLines) {
    html.push('<div class="' + l.cls + '" title="' + esc(l.title || '') + '">특성 ' + esc(l.text) + '</div>');
  }
  html.push('</div>');
  return html.join('');
}

function bindAdvice() {
  const head = document.getElementById('adv-toggle');
  if (!head) return;
  head.onclick = () => {
    setAdvOpen(!advOpen);
    if (lastState) render(lastState);
  };
}
