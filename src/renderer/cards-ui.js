'use strict';

// In-game card panel (대마법사). Three cards, most important first:
//   1. 목표     one big number: haste still missing for endless cooldowns
//   2. 다음 구매 the item / augment that shrinks that number most
//   3. 내 증강   augments switched on, with an 편집 button
// The editor (augment buttons, champion notes, size / opacity / position)
// stays closed unless asked for, so the panel covers as little as possible.
// Loaded after renderer.js, mods-ui.js and advice-ui.js; shares their globals.

const SIZES = [
  ['s', '작게'],
  ['m', '보통'],
  ['l', '크게'],
];
const POSITIONS = [
  ['right', '오른쪽'],
  ['left', '왼쪽'],
  ['minimap', '미니맵 위'],
];

// Three levels: folded dot (renderer.js), the short view (left haste and the
// items to buy), and everything (while the hold key is down, or pinned by a
// click / the editor being open).
let holdActive = false;
let detailPinned = false;
let cardEditOpen = false; // starts closed each time, so the short view is the default

// "Q 2번, W 1번 더 찍기" / "스킬 레벨 완성"
function levelTodo(s, p) {
  const parts = [];
  for (const [key, target] of [[p.keyA, p.best.levelA], [p.keyB, p.best.levelB]]) {
    const more = target - levelOf(s, key);
    if (more > 0) parts.push(key + ' ' + more + '번');
  }
  return parts.length ? parts.join(', ') + ' 더 찍기' : '스킬 레벨 완성';
}

function shortOf(s, p) {
  return Math.max(0, Math.ceil(p.best.required - (s.abilityHaste || 0)));
}

// Loops right now, at the current skill levels. Enough haste alone is not it:
// shortOf() is measured at the best levels still to be reached.
function loopsNow(p) {
  return !!(p.current && p.current.met);
}

// "부족 30" / "레벨 부족" / "가능"
function pairStatus(s, p) {
  const short = shortOf(s, p);
  return short ? '부족 ' + short : loopsNow(p) ? '가능' : '레벨 부족';
}

function goalCard(s) {
  const pairs = s.pairs || [];
  if (!pairs.length) {
    return '<section class="card"><div class="c-label">무한쿨 조합 없음</div></section>';
  }
  const p = pairs[0];
  const short = shortOf(s, p);
  const now = !short && loopsNow(p);
  const name = p.keyA + '·' + p.keyB;
  const html = ['<section class="card goal' + (now ? ' done' : '') + '">'];
  html.push(
    '<div class="c-label">' + esc(name) + (now ? ' 무한쿨' : ' 무한쿨까지') +
      (p.target ? '<span class="c-pin">고정</span>' : '') + '</div>'
  );
  html.push(
    short
      ? '<div class="c-big">' + esc(short) + '<small>가속 부족</small></div>'
      : '<div class="c-big">' + (now ? '가능' : '레벨') + '<small>' + (now ? '' : '부족 · ') + '지금 가속 ' + esc(Math.round(s.abilityHaste || 0)) + '</small></div>'
  );
  html.push('<div class="c-bar"><span></span></div>');
  html.push('<div class="c-sub">' + esc(levelTodo(s, p)) + '</div>');
  const next = pairs[1];
  if (next) {
    // with a fixed goal that is not the easiest, pairs[1] is the easiest pair
    const what = p.target && next.best.required < p.best.required ? '가장 쉬운 조합 ' : '다른 조합 ';
    html.push('<div class="c-dim">' + what + esc(next.keyA + '·' + next.keyB) + ' ' + esc(pairStatus(s, next)) + '</div>');
  }
  // pick the pair to loop right here (kept per champion)
  html.push(targetRowHtml(s));
  html.push(sideRowHtml(s));
  html.push('</section>');
  return html.join('');
}

// With 순수주의자 an attack-speed item counts as haste: say so beside its name.
function asTag(x) {
  return x.asHaste ? ' <span class="as-tag">공속→가속 +' + esc(Math.round(x.asHaste)) + '</span>' : '';
}

// "→ 120" (haste still missing after it), or what the item is for
function afterHtml(x, cls) {
  if (!x.gain) return '<span class="' + cls + '">' + esc(x.role || '') + '</span>';
  return '<span class="' + cls + (x.shortfall ? '' : ' ok') + '">→ ' + (x.shortfall ? esc(x.shortfall) : '충분') + '</span>';
}

function nextCard(s) {
  const a = s.advice;
  if (!a || !a.base) return '';
  if (!(a.items || []).length && !(a.augments || []).length && !a.boots) return ''; // nothing left to buy
  const html = ['<section class="card"><div class="c-label">다음 구매</div>'];
  const items = (a.items || []).slice(0, 3);
  if (!items.length) html.push('<div class="c-dim">도움 되는 아이템 없음</div>');
  for (const x of items) {
    html.push(
      '<div class="c-row"><span class="c-name">' + esc(x.name) + asTag(x) + '</span>' +
        afterHtml(x, 'c-after') + '</div>'
    );
  }
  const aug = (a.augments || [])[0];
  if (aug) {
    html.push(
      '<div class="c-row c-aug"><span class="c-name">증강 ' + esc(aug.name) + '</span>' +
        '<span class="c-after' + (aug.shortfall ? '' : ' ok') + '">→ ' + (aug.shortfall ? esc(aug.shortfall) : '충분') + '</span></div>'
    );
  }
  html.push('</section>');
  return html.join('');
}

// General archmage strategy (strategy.js in the main process).
function strategyCard(s) {
  const tips = s.strategy || [];
  if (!tips.length) return '';
  const html = ['<section class="card strategy"><div class="c-label">전략</div>'];
  for (const t of tips) {
    const cls = t.cls === 'dim' ? ' c-dim' : t.cls === 'ok' ? ' ok' : '';
    html.push('<div class="c-tip' + cls + '">' + esc(t.text) + '</div>');
  }
  html.push('</section>');
  return html.join('');
}

function augCard(s) {
  const summary = activeSummary(s.augmentList || [], s.mods || {});
  const chips = summary ? summary.split(' · ').map((t) => '<span class="chip on">' + esc(t) + '</span>').join('') : '<span class="c-dim">없음</span>';
  const warn = mechLines(s.mech).some((l) => l.cls === 'warn');
  return (
    '<section class="card aug-card"><div class="c-head"><span class="c-label">내 증강</span>' +
      '<button class="c-edit" id="card-edit">' + (cardEditOpen ? '닫기' : '편집') + (warn ? ' !' : '') + '</button></div>' +
      '<div class="chips">' + chips + '</div></section>'
  );
}

function editorHtml(s) {
  if (!cardEditOpen) return '';
  const ov = s.overlay || {};
  const html = ['<section class="card editor">', augRowsHtml(s)];
  const lines = mechLines(s.mech);
  if (lines.length) {
    html.push('<div class="ed-notes">');
    for (const l of lines) html.push('<div class="' + l.cls + '" title="' + esc(l.title || '') + '">' + esc(l.text) + '</div>');
    html.push('</div>');
  }
  html.push('<div class="ed-row"><span class="aug-label">크기</span>');
  for (const [id, label] of SIZES) {
    html.push('<button class="aug' + ((ov.size || 'm') === id ? ' on' : '') + '" data-size="' + id + '">' + label + '</button>');
  }
  html.push('</div><div class="ed-row"><span class="aug-label">진하기</span>');
  html.push('<button class="aug" data-op="-10">−</button><span class="ed-val">' + esc(ov.opacity || 80) + '%</span><button class="aug" data-op="10">+</button>');
  html.push('</div><div class="ed-row"><span class="aug-label">위치</span>');
  for (const [id, label] of POSITIONS) html.push('<button class="aug" data-pos="' + id + '">' + label + '</button>');
  html.push('</div></section>');
  return html.join('');
}

// 목표 조합: 자동 (easiest pair) or one fixed pair, kept per champion.
function targetRowHtml(s) {
  const pairs = (s.pairs || []).slice().sort((a, b) => keyOrder(a) - keyOrder(b));
  if (!pairs.length) return '';
  const cur = s.targetPair || '';
  const html = ['<div class="ed-row ed-target"><span class="aug-label" title="고른 조합은 이 챔피언에 계속 적용">조합</span>'];
  html.push('<button class="aug' + (cur ? '' : ' on') + '" data-target="">자동</button>');
  for (const p of pairs) {
    const k = p.keyA + '+' + p.keyB;
    const short = shortOf(s, p);
    html.push(
      '<button class="aug' + (cur === k ? ' on' : '') + '" data-target="' + esc(k) + '" title="' + (short ? '가속 ' + esc(short) + ' 부족' : loopsNow(p) ? '지금 무한쿨' : '가속은 충분, 스킬 레벨 부족') + '">' +
        esc(p.keyA + '·' + p.keyB) + '</button>'
    );
  }
  html.push('</div>');
  return html.join('');
}

// 빌드: 자동 (from the loop skills and the items held) or AP / AD, kept per
// champion. Only for champions whose skills have both ratios.
function sideRowHtml(s) {
  const plan = s.advice && s.advice.plan;
  if (!plan || !(plan.both || plan.picked)) return '';
  const auto = { ap: 'AP', ad: 'AD', tank: '탱커' }[plan.side];
  const html = ['<div class="ed-row ed-side"><span class="aug-label" title="고른 빌드는 이 챔피언에 계속 적용">빌드</span>'];
  html.push('<button class="aug' + (plan.picked ? '' : ' on') + '" data-side="">자동' + (plan.picked ? '' : ' ' + auto) + '</button>');
  for (const [id, label] of [['ap', 'AP'], ['ad', 'AD']]) {
    html.push('<button class="aug' + (plan.picked === id ? ' on' : '') + '" data-side="' + id + '">' + label + '</button>');
  }
  html.push('</div>');
  return html.join('');
}

const PAIR_ORDER = ['Q+W', 'Q+E', 'Q+R', 'W+E', 'W+R', 'E+R'];
function keyOrder(p) {
  const i = PAIR_ORDER.indexOf(p.keyA + '+' + p.keyB);
  return i < 0 ? 99 : i;
}

function holdHint(s) {
  const h = s.hold || {};
  return h.available && h.key !== 'off' && h.label ? h.label + ' 누르는 동안 전체 보기' : '눌러서 전체 보기';
}

// Short view: one big number and the items to buy, nothing else.
function miniHtml(s) {
  const pairs = s.pairs || [];
  if (!pairs.length) {
    return '<section class="mini" id="mini-open"><div class="m-cap">무한쿨 조합 없음</div><div class="m-hint">' + esc(holdHint(s)) + '</div></section>';
  }
  const p = pairs[0];
  const short = shortOf(s, p);
  const now = !short && loopsNow(p);
  const name = p.keyA + '·' + p.keyB + (p.target ? ' 고정' : '');
  const html = ['<section class="mini' + (now ? ' done' : '') + '" id="mini-open">'];
  html.push(
    '<div class="m-top"><span class="m-num">' + (short ? esc(short) : now ? '가능' : '레벨') + '</span>' +
      '<span class="m-cap">' + esc(name) + '<br>' + (short ? '남은 가속' : now ? '무한쿨' : esc(levelTodo(s, p))) + '</span></div>'
  );
  if (s.advice) {
    const items = ((s.advice && s.advice.items) || []).slice(0, 2);
    html.push('<div class="m-items">');
    if (!items.length) html.push('<div class="m-item m-none">추천 아이템 없음</div>');
    for (const x of items) {
      html.push(
        '<div class="m-item"><span class="m-name">' + esc(x.name) + asTag(x) + '</span>' +
          afterHtml(x, 'm-after') + '</div>'
      );
    }
    html.push('</div>');
  }
  html.push('<div class="m-hint">' + esc(holdHint(s)) + '</div></section>');
  return html.join('');
}

function cardsHtml(s) {
  if (!(holdActive || detailPinned || cardEditOpen)) return miniHtml(s);
  const pin = detailPinned && !holdActive
    ? '<button class="c-close" id="detail-close">간단히 보기</button>'
    : '';
  return goalCard(s) + nextCard(s) + strategyCard(s) + augCard(s) + editorHtml(s) + pin;
}

// After the markup is in place: values that CSP keeps out of inline styles.
function applyCardStyle(s) {
  const ov = s.overlay || {};
  contentEl.dataset.size = ov.size || 'm';
  if (contentEl.style && contentEl.style.setProperty) {
    contentEl.style.setProperty('--card-op', String((ov.opacity || 80) / 100));
  }
  const bar = contentEl.querySelector && contentEl.querySelector('.c-bar span');
  const p = (s.pairs || [])[0];
  if (bar && p && p.best.required > 0) {
    bar.style.width = Math.round(Math.min(1, (s.abilityHaste || 0) / p.best.required) * 100) + '%';
  }
}

function bindCards(s) {
  const mini = document.getElementById('mini-open');
  if (mini) {
    mini.onclick = () => {
      detailPinned = true;
      if (lastState) render(lastState);
    };
  }
  const close = document.getElementById('detail-close');
  if (close) {
    close.onclick = () => {
      detailPinned = false;
      if (lastState) render(lastState);
    };
  }
  const edit = document.getElementById('card-edit');
  if (edit) {
    edit.onclick = () => {
      cardEditOpen = !cardEditOpen;
      if (lastState) render(lastState);
    };
  }
  const ov = s.overlay || {};
  const q = (sel) => (contentEl.querySelectorAll ? contentEl.querySelectorAll(sel) : []);
  q('[data-size]').forEach((b) => {
    b.onclick = () => window.champpick.setSettings({ overlay: { ...ov, size: b.dataset.size } });
  });
  q('[data-op]').forEach((b) => {
    b.onclick = () => {
      const v = Math.max(40, Math.min(100, (ov.opacity || 80) + parseInt(b.dataset.op, 10)));
      window.champpick.setSettings({ overlay: { ...ov, opacity: v } });
    };
  });
  q('[data-target]').forEach((b) => {
    b.onclick = () => window.champpick.setTargetPair(b.dataset.target || null);
  });
  q('[data-side]').forEach((b) => {
    b.onclick = () => window.champpick.setBuildSide(b.dataset.side || null);
  });
  q('[data-pos]').forEach((b) => {
    b.onclick = () => window.champpick.setOverlayPos(b.dataset.pos);
  });
}
