'use strict';

const { app, BrowserWindow, ipcMain, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { getCredentials, request } = require('./lcu');

// Plain 2D overlay: software rendering is enough and saves the GPU process
// (~100 MB). Must run before the app is ready.
app.disableHardwareAcceleration();
const liveclient = require('./liveclient');
const itemhaste = require('./itemhaste');
const ranked = require('./ranked');
const lcuws = require('./lcuws');
const settings = require('./settings');
const { computeAll, computePairs, normalizeMods, DEFAULT_MODS, AUGMENTS } = require('./cooldown');

let win = null;
let creds = null;
let championNames = {};
let aliasToId = {};
const championDetails = new Map(); // championId -> LCU champion json
let windowMode = 'pick'; // 'pick' (champ select) | 'game' (cooldown panel)
const savedBounds = { pick: null, game: null };
let pollTimer = null;
// In-game cache: champion is resolved once per game; the panel is recomputed
// only when ability haste or a skill level changes.
let liveGame = null; // { championId, champion, key }
// Augment / extra-haste modifiers entered in the panel; reset every game.
let gameMods = normalizeMods(DEFAULT_MODS);

// Champ-select automation state (reset when leaving champ select).
let lastSess = null;
let swapInFlight = false;
let lastSwapTry = 0;
let swapRetryTimer = null;
let spellsAppliedFor = 0; // champion id whose spells were last applied this champ select
let autoMsg = '';
// Champions I gave away myself this champ select (bench swap, trade, reroll):
// auto swap never takes them back.
const declined = new Set();
let lastMyChamp = 0; // my champion at the previous session update
let autoTarget = 0; // champion our own auto swap is currently requesting
let spellList = null; // summoner spells usable in ARAM / 아수라장

const POLL_MS_FAST = 1000; // champ select: swaps must feel instant
const POLL_MS_SLOW = 2000; // lobby / in game

// Phases in which the in-game cooldown panel may be shown.
const LIVE_PHASES = new Set(['GameStart', 'InProgress', 'Reconnect']);
// Phases in which the party lobby (and its members' ranks) is shown.
const LOBBY_PHASES = new Set(['Lobby', 'Matchmaking', 'ReadyCheck']);

// Phases during which the champ-select overlay must be hidden (a game is running).
const IN_GAME_PHASES = new Set([
  'GameStart',
  'InProgress',
  'Reconnect',
  'WaitingForStats',
  'PreEndOfGame',
  'EndOfGame',
]);

function setWindowVisible(visible) {
  if (!win || win.isDestroyed()) return;
  if (visible) {
    if (!win.isVisible()) win.showInactive();
  } else if (win.isVisible()) {
    win.hide();
  }
}

// Collapsed = only the title bar is shown. Tracked per mode, so the in-game
// panel can stay folded while champ select stays open.
const collapsed = { pick: false, game: false };
const expandedHeight = { pick: 0, game: 0 };
let titleHeight = 36;

// Bounds to remember for the current mode (full height even when folded).
function currentBounds() {
  const b = win.getBounds();
  if (collapsed[windowMode] && expandedHeight[windowMode]) b.height = expandedHeight[windowMode];
  return b;
}

function applyCollapse() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  if (collapsed[windowMode]) {
    if (b.height > titleHeight) expandedHeight[windowMode] = b.height;
    // Windows may keep the window a bit taller than requested; the CSS shrinks
    // the panel to the title bar so the rest stays transparent.
    win.setBounds({ ...b, height: titleHeight });
  } else {
    // Back to a full rectangular window before growing it again.
    win.setShape([]);
    // Restore the height from before folding. Do not compare with titleHeight:
    // with display scaling the folded window can measure a few px taller.
    const h = expandedHeight[windowMode];
    if (h) {
      win.setBounds({ ...b, height: h });
      expandedHeight[windowMode] = 0; // consumed; a later resize by the user wins
    }
  }
  send('collapsed', collapsed[windowMode]);
}

// Champ select and in-game use separate window sizes; each is remembered.
function setWindowMode(mode) {
  if (!win || win.isDestroyed() || windowMode === mode) return;
  savedBounds[windowMode] = currentBounds();
  windowMode = mode;
  let b = savedBounds[mode];
  if (!b && mode === 'game') {
    const wa = screen.getPrimaryDisplay().workArea;
    b = { width: 236, height: 176, x: wa.x + wa.width - 246, y: wa.y + Math.round(wa.height * 0.35) };
  }
  // In game the size is managed by the app (fixed width, height fits the
  // content), so the user cannot drag the edges; champ select stays resizable.
  win.setResizable(mode !== 'game');
  if (b) win.setBounds(b);
  applyCollapse();
}

function createWindow() {
  const wb = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: 470,
    height: 410,
    x: wb.x + wb.width - 490,
    y: wb.y + 60,
    minWidth: 220,
    minHeight: 30, // folded window = title bar only
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: 'ChampPick',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // a (re)loaded page has no state yet: allow the next identical payload through
  win.webContents.on('did-finish-load', () => {
    lastStateJson = '';
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// Trust the LCU's self-signed cert and inject auth so the renderer can load
// champion icons directly from https://127.0.0.1:<port>/...
function setupLcuNetwork() {
  const ses = session.defaultSession;
  ses.setCertificateVerifyProc((req, callback) => {
    callback(req.hostname === '127.0.0.1' ? 0 : -3);
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (creds && details.url.startsWith('https://127.0.0.1:' + creds.port + '/')) {
      details.requestHeaders['Authorization'] = creds.auth;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
}

// 'state' is pushed every poll / WebSocket event; skip identical payloads so
// the renderer only rebuilds its DOM when something actually changed.
let lastStateJson = '';
function send(channel, payload) {
  if (!win || win.isDestroyed()) return;
  if (channel === 'state') {
    const json = JSON.stringify(payload);
    if (json === lastStateJson) return;
    lastStateJson = json;
  }
  win.webContents.send(channel, payload);
}

async function refreshCreds() {
  const c = getCredentials();
  if (!c) {
    creds = null;
    return false;
  }
  try {
    await request(c, 'GET', '/lol-summoner/v1/current-summoner');
    creds = c;
    lcuws.connect(creds, onWsSession);
    return true;
  } catch (e) {
    creds = null;
    return false;
  }
}

async function loadChampionNames() {
  if (Object.keys(championNames).length > 5) return;
  try {
    const summary = await request(
      creds,
      'GET',
      '/lol-game-data/assets/v1/champion-summary.json'
    );
    const map = {};
    const aliases = {};
    for (const c of summary) {
      if (c.id > 0) {
        map[c.id] = c.name;
        if (c.alias) aliases[c.alias.toLowerCase()] = c.id;
      }
    }
    championNames = map;
    aliasToId = aliases;
  } catch (e) {
    /* retry next poll */
  }
}

// Self-scheduling loop: the next poll starts only after this one finishes,
// at a rate that depends on the current phase.
async function pollLoop() {
  let next = POLL_MS_SLOW;
  try {
    next = await poll();
  } catch (e) {
    /* keep looping */
  }
  pollTimer = setTimeout(pollLoop, next || POLL_MS_SLOW);
}

async function getPhase() {
  if (!creds && !(await refreshCreds())) return null;
  try {
    return await request(creds, 'GET', '/lol-gameflow/v1/gameflow-phase');
  } catch (e) {
    creds = null;
    if (!(await refreshCreds())) return null;
    try {
      return await request(creds, 'GET', '/lol-gameflow/v1/gameflow-phase');
    } catch (e2) {
      return null;
    }
  }
}

// Returns the delay (ms) until the next poll.
async function poll() {
  const phase = await getPhase();
  if (phase !== 'ChampSelect') resetChampSelect();
  if (phase == null) {
    lcuws.close();
    liveGame = null;
    setWindowVisible(true);
    send('state', { status: 'no-client' });
    return POLL_MS_SLOW;
  }

  await loadChampionNames();
  lcuws.connect(creds, onWsSession); // no-op while connected

  if (LIVE_PHASES.has(phase)) {
    const game = await buildGameState();
    if (game === null) {
      setWindowVisible(false); // loading screen: live API not up yet
    } else {
      setWindowMode('game');
      setWindowVisible(true);
      if (game !== 'unchanged') send('state', game);
    }
    return POLL_MS_SLOW;
  }
  liveGame = null;
  gameMods = normalizeMods(DEFAULT_MODS); // augments are per game
  setWindowMode('pick');

  if (LOBBY_PHASES.has(phase)) {
    const lobby = await buildLobbyState(phase);
    setWindowVisible(true);
    send('state', lobby || { status: 'idle', phase });
    return POLL_MS_SLOW;
  }

  if (phase !== 'ChampSelect') {
    // Hidden entirely once a game starts; visible otherwise.
    setWindowVisible(!IN_GAME_PHASES.has(phase));
    send('state', { status: 'idle', phase });
    return POLL_MS_SLOW;
  }

  let sess;
  try {
    sess = await request(creds, 'GET', '/lol-champ-select/v1/session');
  } catch (e) {
    setWindowVisible(!IN_GAME_PHASES.has(phase));
    send('state', { status: 'idle', phase });
    return POLL_MS_SLOW;
  }

  onChampSelectSession(sess);
  return POLL_MS_FAST; // fallback only; WebSocket events arrive instantly
}

// ---------------------------------------------------------------------------
// Champ select: instant updates + automation (favorite auto-swap, spells)
// ---------------------------------------------------------------------------

function onWsSession(sess) {
  if (sess) onChampSelectSession(sess);
}

function onChampSelectSession(sess) {
  if (!creds || !sess) return;
  lastSess = sess;
  trackMyChampion(sess);
  runAutomation(sess);
  setWindowMode('pick');
  setWindowVisible(true);
  send('state', buildState(sess));
}

// When my champion changes and it was not our auto swap, the previous one
// was given away on purpose: remember it so auto swap leaves it alone.
function trackMyChampion(sess) {
  const me = (sess.myTeam || []).find((p) => p.cellId === sess.localPlayerCellId);
  const cur = (me && me.championId) || 0;
  if (!cur || cur === lastMyChamp) return;
  if (lastMyChamp && cur !== autoTarget) {
    declined.add(lastMyChamp);
    if (favRank(lastMyChamp) !== Infinity) {
      autoMsg = '자동 교체 제외: ' + (championNames[lastMyChamp] || '#' + lastMyChamp);
    }
  }
  if (cur === autoTarget) autoTarget = 0;
  lastMyChamp = cur;
}

function resetChampSelect() {
  declined.clear();
  lastMyChamp = 0;
  autoTarget = 0;
  lastSess = null;
  spellsAppliedFor = 0;
  autoMsg = '';
  if (swapRetryTimer) clearTimeout(swapRetryTimer);
  swapRetryTimer = null;
}

function favRank(id) {
  const i = settings.get().favorites.indexOf(id);
  return i < 0 ? Infinity : i;
}

// Best favorite on the bench that outranks my current champion, or 0.
function pickSwapTarget(sess) {
  if (!sess.benchEnabled) return 0;
  const me = (sess.myTeam || []).find((p) => p.cellId === sess.localPlayerCellId);
  if (!me) return 0;
  let best = 0;
  for (const b of sess.benchChampions || []) {
    const id = b.championId;
    if (id > 0 && !declined.has(id) && favRank(id) < favRank(best)) best = id;
  }
  return best && favRank(best) < favRank(me.championId || 0) ? best : 0;
}

function runAutomation(sess) {
  autoSwap(sess);
  autoSpells(sess);
}

async function autoSwap(sess) {
  if (!settings.get().autoSwap || swapInFlight) return;
  const target = pickSwapTarget(sess);
  if (!target) return;
  swapInFlight = true;
  lastSwapTry = Date.now();
  autoTarget = target; // so the resulting change is not seen as a manual one
  try {
    await request(creds, 'POST', '/lol-champ-select/v1/session/bench/swap/' + target);
    autoMsg = '자동 교체: ' + (championNames[target] || '#' + target);
  } catch (e) {
    // e.g. bench swap still locked or someone else took it: retry shortly
    autoTarget = 0;
    autoMsg = '자동 교체 재시도 중…';
    if (!swapRetryTimer) {
      swapRetryTimer = setTimeout(() => {
        swapRetryTimer = null;
        if (lastSess) autoSwap(lastSess);
      }, 250);
    }
  } finally {
    swapInFlight = false;
  }
}

// Spells registered for this champion (D = spell1Id, F = spell2Id), or null:
// champions without an entry keep whatever the client has.
function desiredSpells(championId) {
  return settings.get().championSpells[championId] || null;
}

// Applied once per champion: again after a swap to another champion, but a
// manual change in the client for the same champion is left alone.
async function autoSpells(sess) {
  const me = (sess.myTeam || []).find((p) => p.cellId === sess.localPlayerCellId);
  const champ = me && me.championId;
  if (!champ || spellsAppliedFor === champ) return;
  spellsAppliedFor = champ;
  const want = desiredSpells(champ);
  if (!want) return;
  if (me.spell1Id === want.spell1Id && me.spell2Id === want.spell2Id) return;
  try {
    await request(creds, 'PATCH', '/lol-champ-select/v1/session/my-selection', want);
  } catch (e) {
    autoMsg = '스펠 설정 실패';
  }
}

async function getSpellList() {
  if (spellList && spellList.length) return spellList;
  try {
    const all = await request(creds, 'GET', '/lol-game-data/assets/v1/summoner-spells.json');
    spellList = all
      .filter((sp) => sp.id > 0 && (sp.gameModes || []).some((m) => m === 'ARAM' || m === 'KIWI'))
      .map((sp) => ({ id: sp.id, name: sp.name, iconPath: sp.iconPath }));
  } catch (e) {
    spellList = null;
  }
  return spellList || [];
}

async function getChampionDetails(id) {
  if (championDetails.has(id)) return championDetails.get(id);
  const data = await request(creds, 'GET', '/lol-game-data/assets/v1/champions/' + id + '.json');
  championDetails.set(id, data);
  return data;
}

// Find the local player's champion id from the live playerlist.
function resolveMyChampionId(activePlayer, players) {
  const myId = activePlayer.riotId || activePlayer.summonerName;
  const me = players.find((p) => myId && (p.riotId === myId || p.summonerName === myId));
  if (!me) return 0;
  const raw = (me.rawChampionName || '').replace('game_character_displayname_', '').toLowerCase();
  if (raw && aliasToId[raw]) return aliasToId[raw];
  for (const [id, name] of Object.entries(championNames)) {
    if (name === me.championName) return parseInt(id, 10);
  }
  return 0;
}

// Item id -> skill-specific haste, parsed once from the client's item data.
let itemEffects = null;
async function getItemEffects() {
  if (itemEffects) return itemEffects;
  try {
    itemEffects = itemhaste.parseItemEffects(await request(creds, 'GET', '/lol-game-data/assets/v1/items.json'));
  } catch (e) {
    return new Map(); // retry next poll
  }
  return itemEffects;
}

// My current item ids; falls back to the (heavier) playerlist.
async function getMyItemIds(activePlayer) {
  const riotId = activePlayer.riotId || activePlayer.summonerName;
  try {
    return await liveclient.getPlayerItemIds(riotId);
  } catch (e) {
    const players = await liveclient.getPlayerList();
    const me = players.find((p) => p.riotId === riotId || p.summonerName === riotId);
    return ((me && me.items) || []).map((i) => i.itemID);
  }
}

// Returns the panel state, 'unchanged' when nothing relevant changed since
// the last call, or null while the game is not ready.
async function buildGameState() {
  let activePlayer;
  try {
    activePlayer = await liveclient.getActivePlayer();
  } catch (e) {
    return null;
  }

  // Resolve the champion once per game (playerlist is the heavy endpoint).
  if (!liveGame) {
    let championId = 0;
    let champion = null;
    try {
      championId = resolveMyChampionId(activePlayer, await liveclient.getPlayerList());
      if (championId) champion = await getChampionDetails(championId);
    } catch (e) {
      return null;
    }
    if (!champion) return null;
    // Skill traits from Riot's spell tags in game data: immobilizing (제국의
    // 명령), dash (돌진 augment), not affected by haste. Until they arrive (or
    // if they cannot be fetched) immobilizing skills are guessed from text.
    const game = {
      championId,
      champion,
      key: '',
      traits: { immobileKeys: itemhaste.guessImmobileKeys(champion), dashKeys: [], noHasteKeys: [] },
      traitsExact: false,
    };
    liveGame = game;
    itemhaste
      .fetchSpellTraits(champion.alias)
      .then((traits) => {
        game.traits = traits;
        game.traitsExact = true;
        game.key = ''; // recompute on the next poll
      })
      .catch(() => {});
  }
  const { championId, champion } = liveGame;

  const haste = activePlayer.championStats.abilityHaste || 0;
  const ab = activePlayer.abilities || {};
  let itemIds = [];
  try {
    itemIds = await getMyItemIds(activePlayer);
  } catch (e) {
    /* keep going without item haste */
  }
  const items = {
    ...itemhaste.sumItemHaste(itemIds, await getItemEffects()),
    ...liveGame.traits,
  };
  const key = [
    haste,
    ...['Q', 'W', 'E', 'R'].map((k) => (ab[k] && ab[k].abilityLevel) || 0),
    JSON.stringify(gameMods),
    JSON.stringify(items),
  ].join('|');
  if (key === liveGame.key) return 'unchanged';
  liveGame.key = key;

  const { reduction, rows } = computeAll(champion, activePlayer.abilities, haste, gameMods, items);
  return {
    status: 'in-game',
    port: creds.port,
    championId,
    championName: championNames[championId] || champion.name,
    abilityHaste: Math.round(haste * 10) / 10,
    reduction,
    rows,
    pairs: computePairs(rows, haste, gameMods),
    mods: gameMods,
    augmentList: AUGMENTS.map((a) => ({ id: a.id, label: a.label, short: a.short, key: a.key || '', group: a.group })),
    items: { ...items, traitsExact: liveGame.traitsExact },
  };
}

// Name + rank for one player; rank is null until the background lookup lands.
function playerInfo(puuid, fallbackName) {
  const r = ranked.get(creds, puuid);
  return {
    name: (r && r.name) || fallbackName || '',
    rank: r ? { queue: r.queue, tier: r.tier, division: r.division, lp: r.lp } : null,
  };
}

async function buildLobbyState(phase) {
  let lobby;
  try {
    lobby = await request(creds, 'GET', '/lol-lobby/v2/lobby');
  } catch (e) {
    return null;
  }
  const localPuuid = lobby && lobby.localMember && lobby.localMember.puuid;
  const members = ((lobby && lobby.members) || [])
    .filter((m) => m.puuid)
    .map((m) => ({
      isLocal: m.puuid === localPuuid,
      isLeader: !!m.isLeader,
      ...playerInfo(m.puuid, m.gameName || m.summonerName),
    }));
  return { status: 'lobby', phase, members };
}

function buildState(sess) {
  const localCellId = sess.localPlayerCellId;
  const myTeam = sess.myTeam || [];
  const me = myTeam.find((p) => p.cellId === localCellId) || {};
  const bench = (sess.benchChampions || [])
    .map((b) => b.championId)
    .filter((id) => id > 0);
  const team = myTeam.map((p) => ({
    championId: p.championId || 0,
    isLocal: p.cellId === localCellId,
    // puuid can be empty when names are hidden in champ select
    ...(p.puuid ? playerInfo(p.puuid, p.gameName) : { name: '', rank: null }),
  }));
  return {
    status: 'champ-select',
    port: creds.port,
    names: championNames,
    benchEnabled: !!sess.benchEnabled,
    myChampId: me.championId || 0,
    bench,
    team,
    rerolls: me.rerollsRemaining != null ? me.rerollsRemaining : 0,
    favorites: settings.get().favorites,
    declined: [...declined],
    autoSwap: settings.get().autoSwap,
    autoMsg,
  };
}

ipcMain.handle('swap', async (_e, championId) => {
  if (!creds) return { ok: false, error: '클라이언트 연결 없음' };
  try {
    await request(
      creds,
      'POST',
      '/lol-champ-select/v1/session/bench/swap/' + championId
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('reroll', async () => {
  if (!creds) return { ok: false, error: '클라이언트 연결 없음' };
  try {
    await request(creds, 'POST', '/lol-champ-select/v1/session/my-selection/reroll');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('get-settings', async () => {
  const champions = Object.entries(championNames)
    .map(([id, name]) => ({ id: parseInt(id, 10), name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return {
    settings: settings.get(),
    port: creds ? creds.port : 0,
    champions,
    spells: creds ? await getSpellList() : [],
  };
});

ipcMain.handle('set-settings', (_e, patch) => {
  const next = settings.update(patch || {});
  // spell settings changed: apply again in the current champ select
  if (patch && 'championSpells' in patch) spellsAppliedFor = 0;
  if (lastSess) onChampSelectSession(lastSess); // e.g. a new favorite already on the bench
  return next;
});

// In-game modifiers (augments, extra haste): recompute and push immediately.
ipcMain.handle('set-mods', async (_e, patch) => {
  gameMods = normalizeMods({ ...gameMods, ...(patch || {}) });
  if (liveGame) {
    const game = await buildGameState();
    if (game && game !== 'unchanged') send('state', game);
  }
  return gameMods;
});

// In-game panel asks for the height its content needs (unfolded only).
ipcMain.on('fit-height', (_e, h) => {
  if (!win || win.isDestroyed() || windowMode !== 'game' || collapsed.game) return;
  const maxH = screen.getDisplayMatching(win.getBounds()).workArea.height;
  const height = Math.max(60, Math.min(maxH, Math.round(Number(h) || 0)));
  const b = win.getBounds();
  if (Math.abs(b.height - height) > 1) win.setBounds({ ...b, height });
});

// Fold / unfold the window (title bar stays). height: title bar height in px.
ipcMain.on('toggle-collapse', (_e, height) => {
  if (height > 20 && height < 80) titleHeight = Math.round(height);
  collapsed[windowMode] = !collapsed[windowMode];
  applyCollapse();
});

// Folded: the renderer reports where the small dot is; the window is clipped
// to that rectangle so the rest is invisible and clicks pass through.
ipcMain.on('collapse-shape', (_e, r) => {
  if (!win || win.isDestroyed() || !collapsed[windowMode] || !r) return;
  const rect = {
    x: Math.max(0, Math.round(r.x)),
    y: Math.max(0, Math.round(r.y)),
    width: Math.max(4, Math.round(r.width)),
    height: Math.max(4, Math.round(r.height)),
  };
  win.setShape([rect]);
});

ipcMain.on('close-app', () => app.quit());

app.whenReady().then(() => {
  settings.load(app.getPath('userData'));
  setupLcuNetwork();
  createWindow();
  pollLoop();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (pollTimer) clearTimeout(pollTimer);
  app.quit();
});
