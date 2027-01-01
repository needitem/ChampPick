'use strict';

// Settings view: favorite champions (order = priority), auto swap, auto spells.
// Loaded after renderer.js and shares its globals (statusEl, contentEl, esc).

let cfg = null; // { settings, port, champions, spells }

async function toggleFavorite(id) {
  const st = await window.champpick.getSettings();
  const favs = st.settings.favorites.slice();
  const i = favs.indexOf(id);
  if (i >= 0) favs.splice(i, 1);
  else favs.push(id);
  await window.champpick.setSettings({ favorites: favs });
}

async function openSettings() {
  statusEl.textContent = '설정';
  contentEl.innerHTML = '<div class="empty">불러오는 중…</div>';
  cfg = await window.champpick.getSettings();
  if (!settingsOpen) return;
  statusEl.textContent = '설정 · ' + cfg.title;
  renderSettings();
}

async function saveSettings(patch) {
  cfg.settings = await window.champpick.setSettings(patch);
  if (!settingsOpen) return; // closed meanwhile (a game started)
  renderSettings();
}

function champIcon(id) {
  if (!cfg.port) return '<div class="champ-icon"></div>';
  return (
    '<img class="champ-icon" src="https://127.0.0.1:' + cfg.port +
    '/lol-game-data/assets/v1/champion-icons/' + id +
    '.png" />'
  );
}

function champName(id) {
  const c = cfg.champions.find((x) => x.id === id);
  return c ? c.name : '#' + id;
}

function spellSelect(slot, value) {
  const opts = cfg.spells.length ? cfg.spells : [{ id: value, name: '#' + value }];
  return (
    '<select data-slot="' + slot + '">' +
    opts
      .map((sp) => '<option value="' + sp.id + '"' + (sp.id === value ? ' selected' : '') + '>' + esc(sp.name) + '</option>')
      .join('') +
    '</select>'
  );
}

// Spells a newly registered champion starts with (점멸 D, 표식 F); edit after adding.
const NEW_CHAMP_SPELLS = { spell1Id: 4, spell2Id: 32 };

// One D/F row for a champion id.
function spellRow(key, pair) {
  return (
    '<div class="spell-row" data-key="' + key + '">' +
      champIcon(key) + '<span class="spell-who">' + esc(champName(key)) + '</span>' +
      '<span class="slot">D</span>' + spellSelect('d', pair.spell1Id) +
      '<span class="slot">F</span>' + spellSelect('f', pair.spell2Id) +
      '<button class="iconbtn" data-act="flip" title="D/F 바꾸기">&#8646;</button>' +
      '<button class="iconbtn" data-act="del" title="삭제">&#10005;</button>' +
    '</div>'
  );
}

function pushHoldKey(html, st) {
  html.push('<div class="section-label">게임 중 전체 보기 키</div>');
  const keys = cfg.holdKeys || [];
  html.push(
    '<select id="opt-holdkey">' +
      keys.map(([id, label]) => '<option value="' + esc(id) + '"' + (st.holdKey === id ? ' selected' : '') + '>' + esc(label) + '</option>').join('') +
      '</select>'
  );
  html.push(
    '<div class="hint">' +
      (cfg.holdAvailable
        ? '이 키를 누르고 있는 동안만 게임 패널이 전부 펼쳐집니다. 키 입력은 읽기만 하고 게임에는 그대로 전달됩니다.'
        : '이 PC에서는 키를 읽을 수 없어, 게임 패널을 눌러서 전체 보기로 바꿉니다.') +
      '</div>'
  );
}

function renderSettings() {
  const st = cfg.settings;
  const html = [];
  html.push('<label class="opt"><input type="checkbox" id="opt-swap"' + (st.autoSwap ? ' checked' : '') + ' /> 선호 챔피언 자동 교체</label>');
  html.push('<div class="hint">벤치에 더 높은 순위의 선호 챔피언이 나오면 바로 가져옵니다.</div>');

  if (cfg.inGamePanel) pushHoldKey(html, st); // the lite edition has no in-game panel

  html.push('<div class="section-label">선호 챔피언 (위가 우선)</div>');
  if (!st.favorites.length) {
    html.push('<div class="hint">아래에서 검색해 추가하세요. 픽창 벤치에서 우클릭해도 됩니다.</div>');
  }
  html.push('<div class="fav-list">');
  st.favorites.forEach((id, i) => {
    html.push(
      '<div class="fav-row" data-id="' + id + '">' +
        '<span class="fav-rank">' + (i + 1) + '</span>' + champIcon(id) +
        '<span class="fav-name">' + esc(champName(id)) + '</span>' +
        '<button class="iconbtn" data-act="up"' + (i === 0 ? ' disabled' : '') + ' title="우선순위 올리기">&#9650;</button>' +
        '<button class="iconbtn" data-act="del" title="삭제">&#10005;</button>' +
      '</div>'
    );
  });
  html.push('</div>');
  html.push('<input type="text" id="fav-search" class="search" placeholder="선호 챔피언 추가 (예: 아리)" />');
  html.push('<div class="grid" id="fav-results"></div>');

  html.push('<div class="section-label">소환사 주문</div>');
  html.push('<div class="hint">등록한 챔피언이 되면 픽창에서 D/F를 자동으로 맞춥니다. 등록 안 된 챔피언은 건드리지 않습니다.</div>');
  html.push('<div class="spell-list">');
  for (const [id, pair] of Object.entries(st.championSpells)) html.push(spellRow(parseInt(id, 10), pair));
  html.push('</div>');
  html.push('<input type="text" id="spell-search" class="search" placeholder="챔피언별 스펠 추가 (예: 신드라)" />');
  html.push('<div class="grid" id="spell-results"></div>');
  if (!cfg.port) html.push('<div class="hint">클라이언트 연결 후 챔피언·스펠 목록이 표시됩니다.</div>');

  contentEl.innerHTML = html.join('');

  document.getElementById('opt-swap').onchange = (e) => saveSettings({ autoSwap: e.target.checked });
  const hk = document.getElementById('opt-holdkey');
  if (hk) hk.onchange = (e) => saveSettings({ holdKey: e.target.value });

  contentEl.querySelectorAll('.fav-row button').forEach((btn) => {
    btn.onclick = () => {
      const id = parseInt(btn.closest('.fav-row').dataset.id, 10);
      const favs = st.favorites.slice();
      const i = favs.indexOf(id);
      if (btn.dataset.act === 'del') favs.splice(i, 1);
      else if (i > 0) [favs[i - 1], favs[i]] = [favs[i], favs[i - 1]];
      saveSettings({ favorites: favs });
    };
  });

  contentEl.querySelectorAll('.spell-row').forEach(bindSpellRow);

  bindSearch('fav-search', 'fav-results', (c) => !st.favorites.includes(c.id), (id) =>
    saveSettings({ favorites: st.favorites.concat(id) })
  );
  bindSearch('spell-search', 'spell-results', (c) => !st.championSpells[c.id], (id) =>
    saveSpellPair(id, { ...NEW_CHAMP_SPELLS })
  );
}

function saveSpellPair(key, pair) {
  return saveSettings({ championSpells: { ...cfg.settings.championSpells, [key]: pair } });
}

function bindSpellRow(row) {
  const key = parseInt(row.dataset.key, 10);
  const st = cfg.settings;
  const cur = st.championSpells[key];
  const dSel = row.querySelector('select[data-slot="d"]');
  const fSel = row.querySelector('select[data-slot="f"]');
  const onChange = (slot) => () => {
    let d = parseInt(dSel.value, 10);
    let f = parseInt(fSel.value, 10);
    if (d === f) {
      // picking the other slot's spell swaps D and F
      if (slot === 'd') f = cur.spell1Id;
      else d = cur.spell2Id;
    }
    saveSpellPair(key, { spell1Id: d, spell2Id: f });
  };
  dSel.onchange = onChange('d');
  fSel.onchange = onChange('f');
  row.querySelectorAll('button').forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.act === 'flip') {
        saveSpellPair(key, { spell1Id: cur.spell2Id, spell2Id: cur.spell1Id });
      } else if (btn.dataset.act === 'del') {
        const next = { ...st.championSpells };
        delete next[key];
        saveSettings({ championSpells: next });
      }
    };
  });
}

// Champion search box -> clickable icon grid.
function bindSearch(inputId, boxId, filter, onPick) {
  const input = document.getElementById(inputId);
  const box = document.getElementById(boxId);
  input.oninput = () => {
    const term = input.value.trim().toLowerCase();
    if (!term) {
      box.innerHTML = '';
      return;
    }
    const hits = cfg.champions.filter((c) => filter(c) && c.name.toLowerCase().includes(term)).slice(0, 24);
    box.innerHTML = hits.length
      ? hits
          .map((c) => '<div class="bench-item" data-id="' + c.id + '">' + champIcon(c.id) + '<span class="cname">' + esc(c.name) + '</span></div>')
          .join('')
      : '<div class="hint">결과 없음</div>';
    box.querySelectorAll('.bench-item').forEach((el) => {
      el.onclick = () => onPick(parseInt(el.dataset.id, 10));
    });
  };
}
