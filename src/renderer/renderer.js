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
  if (!settingsOpen) render(s);
});

// Fold: keep only the title bar. The main process resizes the window.
const foldBtn = document.getElementById('fold');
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
    // unfolded in game: size the window to the current content again
    if (!v && lastState && lastState.status === 'in-game') fitWindowToContent();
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
    s.autoMsg ||
    (s.benchEnabled
      ? '픽창 · 클릭: 교체 / 우클릭: 선호 등록' + (s.autoSwap && s.favorites.length ? ' · 자동 교체 ON' : '')
      : '픽창 진행 중');
  renderChampSelect(s);
}

function renderChampSelect(s) {
  const html = [];

  html.push('<div class="section-label">내 챔피언</div>');
  html.push('<div class="mychamp">');
  html.push(champImg(s, s.myChampId, 'champ-icon'));
  html.push('<span class="name">' + nameOf(s, s.myChampId) + '</span>');
  html.push('</div>');

  if (s.benchEnabled) {
    html.push(
      '<div class="section-label">교체 가능 (벤치 ' + s.bench.length + ')</div>'
    );
    if (s.bench.length === 0) {
      html.push(
        '<div class="empty compact">교체 가능한 챔피언이 없습니다</div>'
      );
    } else {
      html.push('<div class="grid">');
      for (const id of s.bench) {
        const fav = (s.favorites || []).indexOf(id);
        html.push('<div class="bench-item' + (fav >= 0 ? ' fav' : '') + '" data-id="' + id + '">');
        html.push(champImg(s, id, 'champ-icon'));
        if (fav >= 0) {
          // given away on purpose this champ select: auto swap skips it
          const off = (s.declined || []).includes(id);
          html.push('<span class="fav-badge' + (off ? ' off' : '') + '" title="' + (off ? '직접 넘긴 챔피언 - 자동 교체 안 함' : '') + '">★' + (fav + 1) + (off ? ' 제외' : '') + '</span>');
        }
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
  html.push('</div>');
  html.push('<div class="err" id="err"></div>');

  contentEl.innerHTML = html.join('');

  contentEl.querySelectorAll('.bench-item').forEach((el) => {
    if (busy) el.classList.add('busy');
    el.onclick = () => doSwap(parseInt(el.dataset.id, 10));
    el.oncontextmenu = (ev) => {
      ev.preventDefault();
      toggleFavorite(parseInt(el.dataset.id, 10));
    };
  });
  const rr = document.getElementById('reroll');
  if (rr) {
    rr.disabled = busy || s.rerolls < 1;
    rr.onclick = doReroll;
  }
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
function pointsHint(s, p) {
  const parts = [];
  for (const [key, target] of [[p.keyA, p.best.levelA], [p.keyB, p.best.levelB]]) {
    const more = target - levelOf(s, key);
    if (more > 0) parts.push(key + ' ' + more + '번');
  }
  return parts.length ? parts.join(', ') + ' 더' : '레벨 완성';
}

// Skill-specific haste picked up from purchased items, e.g. "기본+25 이동불가(E)+20".
function itemsText(s) {
  const it = s.items;
  if (!it) return '';
  const parts = [];
  if (it.ult) parts.push('궁+' + it.ult);
  if (it.basic) parts.push('기본+' + it.basic);
  if (it.immobile) parts.push('이동불가(' + ((it.immobileKeys || []).join('') || '-') + ')+' + it.immobile);
  return parts.join(' ');
}

// Compact archmage (대마법사) table: pair, target levels, haste needed, still
// missing. The first row is the recommendation.
function renderCooldowns(s) {
  const html = [];
  const pairs = (s.pairs || []).slice(0, 4);
  if (pairs.length) {
    html.push('<table class="am-table"><thead><tr><th>대마법사</th><th>목표</th><th>필요</th><th>부족</th></tr></thead><tbody>');
    pairs.forEach((p, i) => {
      const short = Math.max(0, Math.ceil(p.best.required - (s.abilityHaste || 0)));
      html.push(
        '<tr class="' + (i === 0 ? 'top' : '') + '">' +
          '<td>' + (i === 0 ? '★' : '') + p.keyA + '↔' + p.keyB + '</td>' +
          '<td>' + p.keyA + p.best.levelA + '·' + p.keyB + p.best.levelB + '</td>' +
          '<td class="num">' + p.best.required + '</td>' +
          '<td class="num ' + (short ? 'short' : 'ok') + '">' + (short ? short : '가능') + '</td>' +
        '</tr>'
      );
    });
    html.push('</tbody></table>');
    const notes = [pointsHint(s, pairs[0]), itemsText(s)].filter(Boolean);
    html.push('<div class="am-note">' + esc(notes.join(' · ')) + '</div>');
  }
  html.push(adviceHtml(s)); // advice-ui.js
  html.push(modsHtml(s)); // mods-ui.js
  const next = html.join('');
  // Same markup as last time (e.g. only the window moved): skip the DOM rebuild.
  if (next !== lastCooldownHtml || !contentEl.firstChild) {
    lastCooldownHtml = next;
    contentEl.innerHTML = next;
    bindMods(s);
    bindAdvice();
    fitWindowToContent();
  }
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

async function doSwap(id) {
  if (busy) return;
  busy = true;
  contentEl
    .querySelectorAll('.bench-item')
    .forEach((e) => e.classList.add('busy'));
  statusEl.textContent = '교체 중...';
  const r = await window.champpick.swap(id);
  busy = false;
  if (!r.ok) showErr(r.error);
}

async function doReroll() {
  if (busy) return;
  busy = true;
  const r = await window.champpick.reroll();
  busy = false;
  if (!r.ok) showErr(r.error);
}

function showErr(msg) {
  const e = document.getElementById('err');
  if (e) e.textContent = '오류: ' + msg;
}
