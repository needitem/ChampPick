'use strict';

// In-game augment toggles (the live API does not expose augments).
// Values live in the main process and reset every game. The buttons sit in the
// card panel's editor; the 내 증강 card shows what is switched on.
// Loaded after renderer.js and shares its globals.

const PURSUIT_CYCLE = [0, 80, 160];
const AUG_GROUPS = [
  { id: 'bread', label: '빵' },
  { id: 'penta', label: '펜타' },
  { id: 'ult', label: '궁극' },
  { id: 'etc', label: '기타' },
];

// e.g. "잼W · 펜타Q · 추구Q80"
function activeSummary(list, m) {
  const parts = list
    .filter((a) => m[a.id])
    .map((a) => (a.group === 'penta' ? '펜타' + a.short : a.short + (a.group === 'bread' ? a.key : '')));
  for (const k of ['Q', 'W', 'E', 'R']) {
    const v = (m.pursuit || {})[k];
    if (v) parts.push('추구' + k + v);
  }
  return parts.join(' · ');
}

// Augment buttons, shown inside the card panel's editor.
function augRowsHtml(s) {
  const list = s.augmentList || [];
  if (!list.length) return '';
  const m = s.mods || {};
  const html = [];
  for (const g of AUG_GROUPS) {
    const items = list.filter((a) => a.group === g.id);
    if (!items.length) continue;
    html.push('<div class="aug-row"><span class="aug-label">' + g.label + '</span>');
    for (const a of items) {
      const on = !!m[a.id];
      const text = g.id === 'bread' ? esc(a.short) + '<em>' + esc(a.key) + '</em>' : esc(a.short);
      html.push('<button class="aug' + (on ? ' on' : '') + '" data-aug="' + esc(a.id) + '" title="' + esc(a.label) + '">' + text + '</button>');
    }
    html.push('</div>');
  }

  // 가속 추구: each click steps the skill through 0 -> +80 -> +160 -> 0
  const pur = m.pursuit || {};
  html.push('<div class="aug-row"><span class="aug-label" title="가속 추구: 퀘스트 1단계 +80, 2단계 +160">추구</span>');
  for (const k of ['Q', 'W', 'E', 'R']) {
    const v = pur[k] || 0;
    const stage = v === 160 ? '2단계' : v === 80 ? '1단계' : '없음';
    html.push(
      '<button class="aug pur' + (v ? ' on' : '') + '" data-pur="' + k + '" title="가속 추구 ' + k + ': ' + stage + ' (클릭: 0 → +80 → +160)">' +
        k + (v ? '+' + v : '') +
      '</button>'
    );
  }
  html.push('</div>');
  return html.join('');
}

function bindMods(s) {
  const m = s.mods || {};
  contentEl.querySelectorAll('.aug[data-aug]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.aug;
      window.champpick.setMods({ [id]: !m[id] });
    };
  });
  contentEl.querySelectorAll('.aug[data-pur]').forEach((btn) => {
    btn.onclick = () => {
      const k = btn.dataset.pur;
      const pur = { Q: 0, W: 0, E: 0, R: 0, ...(m.pursuit || {}) };
      const i = PURSUIT_CYCLE.indexOf(pur[k] || 0);
      pur[k] = PURSUIT_CYCLE[(i + 1) % PURSUIT_CYCLE.length];
      window.champpick.setMods({ pursuit: pur });
    };
  });
}
