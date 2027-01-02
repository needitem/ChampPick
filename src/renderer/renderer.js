'use strict';

const statusEl = document.getElementById('status');
const contentEl = document.getElementById('content');
const connEl = document.getElementById('conn');
document.getElementById('close').onclick = () => window.champpick.close();

// Broken champion/skill icons are hidden. One capturing listener instead of
// inline onerror handlers, which the Content-Security-Policy forbids.
document.addEventListener(
  'error',
  (e) => {
    if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden';
  },
  true
);

let busy = false;
let lastState = null;
let settingsOpen = false;

window.champpick.onState((s) => {
  lastState = s;
  // A game started with the settings open: show the panel. The gear is hidden
  // in game, so the settings could not be closed there.
  if (settingsOpen && s.status === 'in-game') {
    settingsOpen = false;
    document.getElementById('gear').classList.remove('active');
  }
  if (!settingsOpen) render(s);
});

// Fold: keep only the title bar. The main process resizes the window.
const foldBtn = document.getElementById('fold');

// Drag to move where the native title-bar drag does not reach: the folded
// dot (the window is clipped to it) and the in-game cards. A press that
// moves less than DRAG_PX stays a click.
const DRAG_PX = 4;
let suppressClick = false;
function canDragFrom(target) {
  if (!target || !target.closest || !document.body) return false;
  if (document.body.classList.contains('collapsed')) return target === foldBtn;
  if (!document.body.classList.contains('in-game')) return false;
  if (target.closest('button, input, select, textarea, a, label, .chips')) return false;
  return !!target.closest('#content');
}
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !window.champpick.dragStart || !canDragFrom(e.target)) return;
  const sx = e.screenX;
  const sy = e.screenY;
  const el = e.target;
  let dragging = false;
  try {
    el.setPointerCapture(e.pointerId);
  } catch (err) {
    /* capture is optional */
  }
  const move = (m) => {
    const dx = m.screenX - sx;
    const dy = m.screenY - sy;
    if (!dragging) {
      if (Math.abs(dx) < DRAG_PX && Math.abs(dy) < DRAG_PX) return;
      dragging = true;
      window.champpick.dragStart();
    }
    window.champpick.dragMove(dx, dy);
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    if (dragging) {
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
    }
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
});
// a drag that ends on the dot must not also fold / unfold
document.addEventListener(
  'click',
  (e) => {
    if (suppressClick) {
      e.stopPropagation();
      e.preventDefault();
      suppressClick = false;
    }
  },
  true
);

foldBtn.onclick = () => {
  const bar = document.getElementById('titlebar');
  const h = bar && bar.getBoundingClientRect ? bar.getBoundingClientRect().height + 2 : 36; // + panel border
  window.champpick.toggleCollapse(h);
};
if (window.champpick.onCollapsed) {
  window.champpick.onCollapsed((v) => {
    if (document.body) document.body.classList.toggle('collapsed', v);
    foldBtn.innerHTML = v ? '&#9662;' : '&#9652;';
    foldBtn.title = v ? '펼치기' : '접기';
    // folded: clip the window to the dot (measured after the CSS applies)
    if (v && window.champpick.setCollapseShape && window.requestAnimationFrame) {
      requestAnimationFrame(() => {
        const r = foldBtn.getBoundingClientRect();
        window.champpick.setCollapseShape({ x: r.left, y: r.top, width: r.width, height: r.height });
      });
    }
    // the main process drops the wide width while folded; resend on unfold
    lastWide = false;
    // unfolded in game: size the window to the current content again
    if (!v && lastState && lastState.status === 'in-game') {
      syncWide();
      fitWindowToContent();
    }
  });
}

// Hold key down / up (main process polls it in game): full view while held.
if (window.champpick.onHold) {
  window.champpick.onHold((v) => {
    holdActive = v;
    if (!settingsOpen && lastState && lastState.status === 'in-game') render(lastState);
  });
}

document.getElementById('gear').onclick = () => {
  settingsOpen = !settingsOpen;
  document.getElementById('gear').classList.toggle('active', settingsOpen);
  if (settingsOpen) openSettings();
  else if (lastState) render(lastState);
};

function iconUrl(s, id) {
  return (
    'https://127.0.0.1:' +
    s.port +
    '/lol-game-data/assets/v1/champion-icons/' +
    id +
    '.png'
  );
}

function nameOf(s, id) {
  if (!id) return '없음';
  return (s.names && s.names[id]) || '#' + id;
}

function render(s) {
  if (s.status !== 'in-game') lastCooldownHtml = '';
  // in game: no status line, only the archmage panel
  if (statusEl.style) statusEl.style.display = s.status === 'in-game' ? 'none' : '';
  // in game: compact, translucent panel (see body.in-game in style.css)
  if (document.body) document.body.classList.toggle('in-game', s.status === 'in-game');

  if (s.status === 'no-client') {
    connEl.classList.remove('on');
    statusEl.textContent = '롤 클라이언트를 찾을 수 없습니다';
    contentEl.innerHTML =
      '<div class="empty">League of Legends 클라이언트를<br>실행해 주세요.</div>';
    return;
  }

  connEl.classList.add('on');

  if (s.status === 'idle') {
    statusEl.textContent = '대기 중 · 픽창에 들어가면 표시됩니다';
    contentEl.innerHTML =
      '<div class="empty">칼바람 / 아수라장 픽창을<br>기다리는 중...</div>';
    return;
  }

  if (s.status === 'lobby') {
    statusEl.textContent = s.phase === 'Lobby' ? '로비 · 파티원 티어' : '대기열 · 파티원 티어';
    renderLobby(s);
    return;
  }

  if (s.status === 'in-game') {
    renderCooldowns(s);
    return;
  }

  statusEl.textContent =
    trollText(s) ||
    s.autoMsg ||
    (s.benchEnabled
      ? '픽창 · 클릭: 교체 / 우클릭: 선호 등록' + (s.autoSwap && s.favorites.length ? ' · 자동 교체 ON' : '')
      : '픽창 진행 중');
  renderChampSelect(s);
}

function trollText(s) {
  const t = s.troll || {};
  if (t.running) return 'troll ' + (t.enabled ? '진행 중' : '멈추는 중') + ' · 마지막: ' + nameOf(s, t.target) + (t.enabled ? ' (클릭해서 변경)' : '');
  if (t.note) return 'troll: ' + t.note;
  if (!t.enabled) return '';
  return 'troll ON' + (t.target ? ' · 마지막: ' + nameOf(s, t.target) : ' · 교체가 열리면 바로 시작');
}

function renderChampSelect(s) {
  const html = [];
  const troll = s.troll || {};
  // while it flips, champions keep their places so they can be clicked
  const bench = troll.running ? troll.pool : s.bench;
  const reserved = (id) => (troll.enabled && id && troll.target === id ? ' reserved' : '');
  const trollTag = (id) => (reserved(id) ? '<span class="troll-badge">마지막</span>' : '');

  html.push('<div class="section-label">내 챔피언</div>');
  html.push('<div class="mychamp' + (troll.enabled ? ' pickable' : '') + reserved(s.myChampId) + '" id="mychamp">');
  html.push(champImg(s, s.myChampId, 'champ-icon'));
  html.push('<span class="name">' + nameOf(s, s.myChampId) + '</span>' + trollTag(s.myChampId));
  html.push('</div>');

  if (s.benchEnabled) {
    html.push(
      '<div class="section-label">교체 가능 (벤치 ' + s.bench.length + ')</div>'
    );
    if (bench.length === 0) {
      html.push(
        '<div class="empty compact">교체 가능한 챔피언이 없습니다</div>'
      );
    } else {
      html.push('<div class="grid">');
      for (const id of bench) {
        const fav = (s.favorites || []).indexOf(id);
        html.push('<div class="bench-item' + (fav >= 0 ? ' fav' : '') + reserved(id) + '" data-id="' + id + '">');
        html.push(champImg(s, id, 'champ-icon'));
        if (fav >= 0) {
          // given away on purpose this champ select: auto swap skips it
          const off = (s.declined || []).includes(id);
          html.push('<span class="fav-badge' + (off ? ' off' : '') + '" title="' + (off ? '직접 넘긴 챔피언 - 자동 교체 안 함' : '') + '">★' + (fav + 1) + (off ? ' 제외' : '') + '</span>');
        }
        html.push(trollTag(id));
        html.push('<span class="cname">' + nameOf(s, id) + '</span>');
        html.push('</div>');
      }
      html.push('</div>');
    }
  }

  if (s.team && s.team.some((p) => p.name)) {
    html.push('<div class="section-label">팀</div>');
    html.push('<div class="plist">');
    for (const p of s.team) {
      html.push(playerRow(p, p.championId ? champImg(s, p.championId, 'champ-icon') : '<div class="champ-icon"></div>'));
    }
    html.push('</div>');
  } else if (s.team && s.team.length) {
    html.push('<div class="section-label">팀</div>');
    html.push('<div class="team-row">');
    for (const p of s.team) {
      const cls = 'champ-icon' + (p.isLocal ? ' local' : '');
      if (p.championId) {
        html.push(
          '<img class="' +
            cls +
            '" title="' +
            nameOf(s, p.championId) +
            '" src="' +
            iconUrl(s, p.championId) +
            '" />'
        );
      } else {
        html.push('<div class="' + cls + '"></div>');
      }
    }
    html.push('</div>');
  }

  html.push('<div class="toolbar">');
  html.push(
    '<button class="btn" id="reroll">다시 굴리기 (' + s.rerolls + ')</button>'
  );
  if (s.benchEnabled) {
    html.push(
      '<button class="btn' + (troll.enabled ? ' on' : '') + '" id="troll" title="벤치 챔피언을 계속 차례로 바꾸다가 픽창이 끝나기 직전에 고른 챔피언으로 마무리"' +
        (troll.running && !troll.enabled ? ' disabled' : '') + '>troll ' + (troll.enabled ? 'ON' : 'OFF') + '</button>'
    );
  }
  html.push('</div>');
  html.push('<div class="err" id="err"></div>');

  contentEl.innerHTML = html.join('');

  contentEl.querySelectorAll('.bench-item').forEach((el) => {
    const id = parseInt(el.dataset.id, 10);
    if (busy || (troll.running && !troll.enabled)) el.classList.add('busy');
    // redrawn several times a second while it flips: a press must count at once,
    // the element may be gone before the button is released
    if (troll.running) el.onpointerdown = (ev) => ev.button === 0 && window.champpick.trollReserve(id);
    else el.onclick = () => (troll.enabled ? window.champpick.trollReserve(id) : doSwap(id));
    el.oncontextmenu = (ev) => {
      ev.preventDefault();
      toggleFavorite(parseInt(el.dataset.id, 10));
    };
  });
  const rr = document.getElementById('reroll');
  if (rr) {
    rr.disabled = busy || troll.running || s.rerolls < 1;
    rr.onclick = doReroll;
  }
  const tr = s.benchEnabled && document.getElementById('troll');
  if (tr) tr[troll.running ? 'onpointerdown' : 'onclick'] = () => window.champpick.trollEnable(!troll.enabled);
  const mc = troll.enabled && !troll.running && document.getElementById('mychamp');
  if (mc) mc.onclick = () => window.champpick.trollReserve(s.myChampId);
}

const TIER_KO = {
  IRON: '아이언', BRONZE: '브론즈', SILVER: '실버', GOLD: '골드', PLATINUM: '플래티넘',
  EMERALD: '에메랄드', DIAMOND: '다이아몬드', MASTER: '마스터', GRANDMASTER: '그랜드마스터', CHALLENGER: '챌린저',
};

// rank: { queue, tier, division, lp } or null while loading
function rankHtml(rank) {
  if (!rank) return '<span class="rk-tier loading">조회 중…</span>';
  if (!rank.tier) return '<span class="rk-tier tier-none">언랭</span>';
  const tier = (TIER_KO[rank.tier] || rank.tier) + (rank.division ? ' ' + rank.division : '');
  return (
    '<span class="rk-tier tier-' + esc(rank.tier.toLowerCase()) + '">' + esc(tier) + '</span>' +
    '<span class="rk-games">' + esc(rank.queue) + ' ' + rank.lp + 'LP</span>'
  );
}

function playerRow(p, iconHtml) {
  return (
    '<div class="prow' + (p.isLocal ? ' local' : '') + '">' +
    iconHtml +
    '<span class="pname">' + esc(p.name || '(비공개)') + (p.isLeader ? ' <em>파티장</em>' : '') + '</span>' +
    '<span class="prank">' + (p.name ? rankHtml(p.rank) : '') + '</span>' +
    '</div>'
  );
}

function renderLobby(s) {
  const html = ['<div class="section-label">파티 (' + s.members.length + ')</div>', '<div class="plist">'];
  for (const m of s.members) html.push(playerRow(m, ''));
  html.push('</div>');
  contentEl.innerHTML = html.join('');
}

function esc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function levelOf(s, key) {
  const r = (s.rows || []).find((x) => x.key === key);
  return r ? r.level : 0;
}

// "W 2번 더 찍기" style hint for the skill points still to spend on a pair.
// In game: the card panel (cards-ui.js). The DOM is rebuilt only when the
// markup changes, e.g. not when only the window moved.
// The full view asks for a wider window so no line wraps; the short view and
// the dot keep the narrow width. Sent only when the level changes.
let lastWide = false;
function syncWide() {
  const wide = holdActive || detailPinned || cardEditOpen;
  if (wide === lastWide || !window.champpick.setPanelWide) return;
  lastWide = wide;
  window.champpick.setPanelWide(wide);
}

function renderCooldowns(s) {
  syncWide();
  const next = cardsHtml(s);
  if (next !== lastCooldownHtml || !contentEl.firstChild) {
    lastCooldownHtml = next;
    contentEl.innerHTML = next;
    bindMods(s);
    bindCards(s);
    fitWindowToContent();
  }
  applyCardStyle(s);
}
let lastCooldownHtml = '';

// In game the window height follows the content (e.g. folding the augment
// section shrinks it). Measured from the last element's bottom edge.
function fitWindowToContent() {
  if (!window.champpick.fitHeight || !contentEl.lastElementChild || !window.requestAnimationFrame) return;
  requestAnimationFrame(() => {
    const last = contentEl.lastElementChild;
    if (!last || !last.getBoundingClientRect) return;
    const bottom = last.getBoundingClientRect().bottom + contentEl.scrollTop;
    window.champpick.fitHeight(Math.ceil(bottom + 8)); // content padding + panel border
  });
}

function champImg(s, id, cls) {
  if (!id) return '<div class="' + cls + '"></div>';
  return (
    '<img class="' +
    cls +
    '" src="' +
    iconUrl(s, id) +
    '" />'
  );
}

// One client call at a time. The bench is greyed out (and not clickable) while
// it runs. Afterwards the screen is drawn again: the state that arrived in the
// meantime was drawn greyed out, and an identical one is not sent twice.
async function clientCall(call) {
  if (busy) return;
  busy = true;
  contentEl.querySelectorAll('.bench-item').forEach((e) => e.classList.add('busy'));
  statusEl.textContent = '교체 중...';
  let r;
  try {
    r = await call();
  } catch (e) {
    r = { ok: false, error: (e && e.message) || '알 수 없음' };
  }
  busy = false;
  if (settingsOpen || !lastState || lastState.status !== 'champ-select') return;
  render(lastState);
  if (!r || !r.ok) showErr((r && r.error) || '알 수 없음');
}

function doSwap(id) {
  return clientCall(() => window.champpick.swap(id));
}

function doReroll() {
  return clientCall(() => window.champpick.reroll());
}

function showErr(msg) {
  const e = document.getElementById('err');
  if (e) e.textContent = '오류: ' + msg;
}
