'use strict';

const { app, BrowserWindow, ipcMain, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { getCredentials, request } = require('./lcu');

// Plain 2D overlay: software rendering is enough and leaves the GPU to the
// game. Must run before the app is ready. (A small GPU process still runs;
// 'in-process-gpu' was measured and used more memory in total.)
app.disableHardwareAcceleration();
// Chromium puts the renderer back to normal priority whenever the window is
// shown, undoing lowerProcessPriority(). This makes it leave priorities alone.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const liveclient = require('./liveclient');
const itemhaste = require('./itemhaste');
const { createItemData } = require('./itemdata');
const ranked = require('./ranked');
const lcuws = require('./lcuws');
const settings = require('./settings');
const edition = require('./edition');
const holdkey = require('./holdkey');
const mechanics = require('./mechanics');
const { computeAll, computePairs, orderPairs, normalizeTarget, normalizeMods, DEFAULT_MODS, AUGMENTS } = require('./cooldown');
const { adviseBuild } = require('./build');
const { strategyTips } = require('./strategy');
const { buildProfile } = require('./suit');
const { createTroll } = require('./troll');

// One overlay at a time: a second copy would double every automatic swap.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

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
let swapRetries = 0; // failed attempts for the current target
let swapRetryFor = 0;
const SWAP_RETRY_MAX = 12; // 0.25 s, then backing off to 2 s: ~10 s in total
let spellsAppliedFor = 0; // champion id whose spells were last applied this champ select
let autoMsg = '';
// Champions I gave away myself this champ select (bench swap, trade, reroll):
// auto swap never takes them back.
const declined = new Set();
let lastMyChamp = 0; // my champion at the previous session update
let autoTarget = 0; // champion our own auto swap is currently requesting
let spellList = null; // summoner spells usable in ARAM / 아수라장

// Flips through the bench at the end of champ select (troll.js).
const troll = createTroll({
  swap: (id) => request(creds, 'POST', '/lol-champ-select/v1/session/bench/swap/' + id, null, { timeout: 1000 }),
  getSession: async () => {
    const sess = await request(creds, 'GET', '/lol-champ-select/v1/session', null, { timeout: 1000 });
    lastSess = sess; // the panel and the spells follow the champion it landed on
    trackMyChampion(sess);
    return sess;
  },
  // The last run only, so a swap the client refused can be told from no run at all.
  onDone: (r) => {
    const f = path.join(app.getPath('userData'), 'troll-last.json');
    fs.writeFile(f, JSON.stringify({ at: new Date().toISOString(), ...r }), () => {});
  },
  onChange: () => {
    if (!creds || !lastSess) return;
    if (!troll.running()) runAutomation(lastSess); // spells for the champion it landed on
    send('state', buildState(lastSess));
  },
});

const POLL_MS_FAST = 1000; // champ select: swaps must feel instant
const POLL_MS_SLOW = 2000; // lobby / in game
// In game every request is answered by the game process (live API) or the
// client running next to it (LCU), so they are kept to what the panel needs:
const PHASE_CHECK_MS_GAME = 10 * 1000; // LCU phase only to notice the game end
const ITEMS_MS_GAME = 6 * 1000; // items change far less often than haste
const POLL_MS_FOLDED = 5000; // folded panel: no live API calls at all
let lastPhase = null;
let lastPhaseAt = 0;
let lastItemIds = [];
let lastItemsAt = 0;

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

// In-game card panel width per size preset (settings.overlay.size).
const GAME_WIDTHS = { s: 240, m: 280, l: 330 };
// The full view (hold key / editor) is wider so no line has to wrap.
const GAME_WIDE_WIDTHS = { s: 380, m: 440, l: 520 };
let panelWide = false;
function gameWidth() {
  const size = settings.get().overlay.size;
  const table = panelWide ? GAME_WIDE_WIDTHS : GAME_WIDTHS;
  return table[size] || table.m;
}

// Apply the current width, growing / shrinking toward the screen's centre:
// a panel on the right half keeps its right edge, one on the left its left.
function applyGameWidth() {
  if (!win || win.isDestroyed() || windowMode !== 'game' || collapsed.game) return;
  const b = win.getBounds();
  const width = gameWidth();
  if (b.width === width) return;
  const wa = screen.getDisplayMatching(b).workArea;
  const onRight = b.x + b.width / 2 > wa.x + wa.width / 2;
  const x = onRight ? b.x + b.width - width : b.x;
  win.setBounds({ ...b, x: Math.max(wa.x, Math.min(x, wa.x + wa.width - width)), width });
}

// Champ select and in-game use separate window sizes; each is remembered.
function setWindowMode(mode) {
  if (!win || win.isDestroyed() || windowMode === mode) return;
  savedBounds[windowMode] = currentBounds();
  windowMode = mode;
  if (mode !== 'game') panelWide = false;
  let b = savedBounds[mode];
  if (!b && mode === 'game') {
    const wa = screen.getPrimaryDisplay().workArea;
    const width = gameWidth();
    b = { width, height: 176, x: wa.x + wa.width - width - 10, y: wa.y + Math.round(wa.height * 0.35) };
  } else if (b && mode === 'game') {
    b = { ...b, width: gameWidth() }; // the size preset may have changed since
  }
  // In game the size is managed by the app (fixed width, height fits the
  // content), so the user cannot drag the edges; champ select stays resizable.
  win.setResizable(mode !== 'game');
  if (b) win.setBounds(b);
  applyCollapse();
  updateHoldPoll();
}

// Hold key (default 왼쪽 Alt): while it is down the panel shows everything.
// Polled every 50 ms only in game with the panel unfolded; reading the key
// state is a single Windows API call (holdkey.js), so the cost is tiny and
// the game's own input is untouched.
const HOLD_MS = 50;
let holdTimer = null;
let holdDown = false;
function updateHoldPoll() {
  const want =
    !!win && !win.isDestroyed() && windowMode === 'game' && !collapsed.game &&
    settings.get().holdKey !== 'off' && holdkey.available();
  if (want && !holdTimer) {
    holdTimer = setInterval(() => {
      const down = holdkey.isDown(settings.get().holdKey);
      if (down !== holdDown) {
        holdDown = down;
        send('hold', down);
      }
    }, HOLD_MS);
  } else if (!want && holdTimer) {
    clearInterval(holdTimer);
    holdTimer = null;
  }
  if (!want && holdDown) {
    holdDown = false;
    send('hold', false);
  }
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
    title: edition.title,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.on('page-title-updated', (e) => e.preventDefault()); // keep the edition's title
  // a (re)loaded page has no state yet: allow the next identical payload through
  win.webContents.on('did-finish-load', () => {
    lastStateJson = '';
    lowerProcessPriority(); // the renderer process exists now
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
  const c = await getCredentials();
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
let pollRunning = false;
async function pollLoop() {
  if (pollRunning) return;
  pollRunning = true;
  pollTimer = null;
  let next = POLL_MS_SLOW;
  try {
    next = await poll();
  } catch (e) {
    /* keep looping */
  }
  pollRunning = false;
  if (!pollTimer) pollTimer = setTimeout(pollLoop, next || POLL_MS_SLOW);
}

// Run the next poll now (e.g. the in-game panel was unfolded) instead of
// waiting for the timer; a poll already in flight simply reschedules.
function pollSoon() {
  if (pollRunning) return;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  pollLoop();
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
  // While a game runs and the live API answers, the client phase is only
  // re-checked every PHASE_CHECK_MS_GAME (it changes once, at the game end).
  const inLiveGame = liveGame && LIVE_PHASES.has(lastPhase) && Date.now() - lastPhaseAt < PHASE_CHECK_MS_GAME;
  const phase = inLiveGame ? lastPhase : await getPhase();
  if (!inLiveGame) {
    lastPhase = phase;
    lastPhaseAt = Date.now();
  }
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

  // Lite edition: no in-game panel, so the live API is never queried; the code
  // below hides the window until the game is over.
  if (edition.inGamePanel && LIVE_PHASES.has(phase)) {
    // Folded to the dot: nothing to show, so do not query the game at all.
    if (liveGame && windowMode === 'game' && collapsed.game) {
      liveGame.key = ''; // repaint with fresh values when unfolded
      lastPhaseAt = 0; // keep checking the phase so the game end is noticed
      return POLL_MS_FOLDED;
    }
    const game = await buildGameState();
    if (game === null) {
      lastPhaseAt = 0;
      setWindowVisible(false); // loading screen: live API not up yet
    } else {
      setWindowMode('game');
      setWindowVisible(true);
      if (game !== 'unchanged') send('state', game);
    }
    return POLL_MS_SLOW;
  }
  liveGame = null;
  lastItemIds = [];
  lastItemsAt = 0;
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
  troll.onSession(sess);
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
  if (lastMyChamp && cur !== autoTarget && !troll.running()) {
    declined.add(lastMyChamp);
    if (favRank(lastMyChamp) !== Infinity) {
      autoMsg = '자동 교체 제외: ' + (championNames[lastMyChamp] || '#' + lastMyChamp);
    }
  }
  if (cur === autoTarget) autoTarget = 0;
  lastMyChamp = cur;
}

function resetChampSelect() {
  troll.reset();
  declined.clear();
  lastMyChamp = 0;
  autoTarget = 0;
  lastSess = null;
  spellsAppliedFor = 0;
  autoMsg = '';
  if (swapRetryTimer) clearTimeout(swapRetryTimer);
  swapRetryTimer = null;
  swapRetries = 0;
  swapRetryFor = 0;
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
  if (troll.running()) return; // neither swaps nor spells while it flips
  autoSwap(sess);
  autoSpells(sess);
}

async function autoSwap(sess) {
  if (!settings.get().autoSwap || swapInFlight || troll.busy()) return;
  const target = pickSwapTarget(sess);
  if (!target) return;
  if (target !== swapRetryFor) {
    swapRetryFor = target;
    swapRetries = 0;
  }
  if (swapRetries >= SWAP_RETRY_MAX) return; // gave up on this one; a new target resets
  swapInFlight = true;
  lastSwapTry = Date.now();
  autoTarget = target; // so the resulting change is not seen as a manual one
  try {
    await request(creds, 'POST', '/lol-champ-select/v1/session/bench/swap/' + target);
    autoMsg = '자동 교체: ' + (championNames[target] || '#' + target);
    swapRetries = 0;
  } catch (e) {
    // e.g. bench swap still locked or someone else took it: retry shortly,
    // backing off so a stuck swap does not hammer the client.
    autoTarget = 0;
    swapRetries++;
    autoMsg = swapRetries >= SWAP_RETRY_MAX ? '자동 교체 실패' : '자동 교체 재시도 중…';
    if (!swapRetryTimer && swapRetries < SWAP_RETRY_MAX) {
      const delay = Math.min(2000, 250 * 2 ** Math.max(0, swapRetries - 1));
      swapRetryTimer = setTimeout(() => {
        swapRetryTimer = null;
        if (lastSess) autoSwap(lastSess);
      }, delay);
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

// Haste items of the client and of the current map's shop (itemdata.js).
const itemData = createItemData({
  fetchItems: () => request(creds, 'GET', '/lol-game-data/assets/v1/items.json', null, { timeout: 10000 }),
  fetchShop: () => itemhaste.fetchDdragonItems(),
});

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
    // the map decides which items the shop sells (0 = unknown: no filter)
    const map = await liveclient.getMapNumber().catch(() => 0);
    // Skill traits from Riot's spell tags in game data: immobilizing (제국의
    // 명령), dash (돌진 augment), not affected by haste. Until they arrive (or
    // if they cannot be fetched) immobilizing skills are guessed from text.
    // Resets / delayed-start / spinning skills from the client's skill text (this patch).
    const mech = mechanics.extractMechanics(champion);
    const game = {
      championId,
      champion,
      map,
      key: '',
      traits: {
        immobileKeys: itemhaste.guessImmobileKeys(champion),
        dashKeys: [],
        noHasteKeys: [],
        spinKeys: mech.spinKeys.slice(),
      },
      traitsExact: false,
      mech,
      // cooldown cuts the calculation counts (casts and hits, not kills)
      refunds: mechanics.refundsFromResets(mech.resets),
      delays: {}, // delayed skills' active time per rank, once the bin arrives
      castTimes: {}, // cast time (선딜) per skill, once the bin arrives
      power: {}, // what each skill's damage scales with, once the bin arrives
    };
    liveGame = game;
    itemhaste
      .fetchSpellTraits(champion.alias)
      .then((t) => {
        game.traits = {
          immobileKeys: t.immobileKeys,
          dashKeys: t.dashKeys,
          noHasteKeys: t.noHasteKeys,
          // tagged spinning skills, plus those the skill text calls 회전
          spinKeys: ['Q', 'W', 'E', 'R'].filter(
            (k) => (t.spinKeys || []).includes(k) || game.mech.spinKeys.includes(k)
          ),
        };
        game.castTimes = t.castTimes || {};
        game.power = t.power || {};
        game.delays = Object.fromEntries(
          Object.entries(t.delays || {}).filter(([k]) => game.mech.delayedKeys.includes(k))
        );
        game.traitsExact = true;
        game.key = ''; // recompute on the next poll
      })
      .catch(() => {});
  }
  // The game can end (or the client close) during the awaits below, when a
  // button press runs this beside the poll loop: then there is nothing to show.
  const game = liveGame;
  const { championId, champion } = game;

  const haste = activePlayer.championStats.abilityHaste || 0;
  const ab = activePlayer.abilities || {};
  let itemIds = lastItemIds;
  if (Date.now() - lastItemsAt >= ITEMS_MS_GAME) {
    try {
      itemIds = await getMyItemIds(activePlayer);
      lastItemIds = itemIds;
      lastItemsAt = Date.now();
    } catch (e) {
      /* keep going with the last known items */
    }
    if (!game.map) game.map = await liveclient.getMapNumber().catch(() => 0);
  }
  const data = await itemData.get(game.map);
  if (liveGame !== game || !creds) return null;
  const items = {
    ...itemhaste.sumItemHaste(itemIds, data.effects),
    ...liveGame.traits,
    delays: liveGame.delays,
    castTimes: liveGame.castTimes,
    refunds: liveGame.refunds,
  };
  const target = settings.get().targetPairs[championId] || null;
  const side = settings.get().buildSides[championId] || null;
  const key = [
    haste,
    target,
    side,
    ...['Q', 'W', 'E', 'R'].map((k) => (ab[k] && ab[k].abilityLevel) || 0),
    JSON.stringify(gameMods),
    JSON.stringify(items),
    itemIds.join(','), // any item can change the AP / AD build the advice follows
    JSON.stringify(settings.get().overlay),
    settings.get().holdKey,
    data.version, // advice refreshes once the item catalog has loaded
  ].join('|');
  if (key === liveGame.key) return 'unchanged';
  liveGame.key = key;

  const { reduction, rows } = computeAll(champion, activePlayer.abilities, haste, gameMods, items);
  const owned = itemIds.map((id) => data.info.get(id)).filter(Boolean);
  const profile = buildProfile(champion, owned);
  // Cheap (a few hundred formula evaluations) and only run when the key changed.
  const advice = adviseBuild({
    champion,
    abilities: activePlayer.abilities,
    haste,
    mods: gameMods,
    items,
    catalog: data.catalog,
    owned,
    info: data.info,
    target,
    side,
    profile,
    power: liveGame.power,
    resourceType: activePlayer.championStats.resourceType,
  });
  const pairs = orderPairs(computePairs(rows, haste, gameMods), target);
  const strategy = strategyTips({
    pair: pairs[0],
    levels: Object.fromEntries(['Q', 'W', 'E', 'R'].map((k) => [k, (ab[k] && ab[k].abilityLevel) || 0])),
    shortfall: advice && advice.base ? advice.base.shortfall : null,
    immobileKeys: liveGame.traits.immobileKeys,
    plan: advice && advice.plan,
    items: advice ? advice.items : [],
    boots: advice && advice.boots,
    purist: !!gameMods.purist,
    catalog: data.catalog,
    owned,
    resourceType: activePlayer.championStats.resourceType,
  });
  return {
    status: 'in-game',
    port: creds.port,
    championId,
    championName: championNames[championId] || champion.name,
    abilityHaste: Math.round(haste * 10) / 10,
    reduction,
    rows,
    pairs,
    targetPair: target,
    mods: gameMods,
    augmentList: AUGMENTS.map((a) => ({ id: a.id, label: a.label, short: a.short, key: a.key || '', group: a.group })),
    items: { ...items, traitsExact: liveGame.traitsExact },
    advice,
    strategy,
    overlay: settings.get().overlay,
    hold: {
      key: settings.get().holdKey,
      label: holdkey.label(settings.get().holdKey),
      available: holdkey.available(),
    },
    mech: { ...liveGame.mech, spinKeys: liveGame.traits.spinKeys, delays: liveGame.delays, castTimes: liveGame.castTimes },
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
    troll: troll.state(),
  };
}

ipcMain.handle('swap', async (_e, championId) => {
  if (!creds) return { ok: false, error: '클라이언트 연결 없음' };
  // The id goes into the LCU URL path: accept a plain positive integer only.
  if (!Number.isInteger(championId) || championId <= 0 || championId > 100000) {
    return { ok: false, error: '잘못된 챔피언' };
  }
  if (troll.running()) return { ok: false, error: 'troll 진행 중' };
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

ipcMain.handle('troll-enable', (_e, on) => troll.setEnabled(on === true));
ipcMain.handle('troll-reserve', (_e, id) => Number.isInteger(id) && troll.reserve(id));

ipcMain.handle('reroll', async () => {
  if (!creds) return { ok: false, error: '클라이언트 연결 없음' };
  if (troll.running()) return { ok: false, error: 'troll 진행 중' };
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
    holdKeys: settings.HOLD_KEYS,
    holdAvailable: edition.inGamePanel && holdkey.available(),
    inGamePanel: edition.inGamePanel,
    title: edition.title,
  };
});

ipcMain.handle('set-settings', async (_e, patch) => {
  const next = settings.update(patch || {});
  if (patch && 'holdKey' in patch) updateHoldPoll();
  if (patch && ('overlay' in patch || 'holdKey' in patch)) {
    // new size: widen / narrow the in-game window
    applyGameWidth();
    if (liveGame) {
      liveGame.key = '';
      const game = await buildGameState();
      if (game && game !== 'unchanged') send('state', game);
    }
  }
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

// Goal pair for the current champion ("Q+W"), or null for the easiest pair.
// Kept per champion in settings, so the next game with it starts the same.
ipcMain.handle('set-target', async (_e, pair) => {
  if (!liveGame) return null;
  const t = pair == null ? null : normalizeTarget(pair);
  if (pair != null && !t) return null;
  const all = { ...settings.get().targetPairs };
  if (t) all[liveGame.championId] = t;
  else delete all[liveGame.championId];
  settings.update({ targetPairs: all });
  const game = await buildGameState();
  if (game && game !== 'unchanged') send('state', game);
  return t;
});

// AP or AD build for the current champion, or null to decide automatically.
// Kept per champion in settings, like the goal pair.
ipcMain.handle('set-side', async (_e, side) => {
  if (!liveGame || ![null, 'ap', 'ad'].includes(side)) return null;
  const all = { ...settings.get().buildSides };
  if (side) all[liveGame.championId] = side;
  else delete all[liveGame.championId];
  settings.update({ buildSides: all });
  const game = await buildGameState();
  if (game && game !== 'unchanged') send('state', game);
  return side;
});

// In-game panel: move to a preset place on the screen it is on.
ipcMain.on('overlay-pos', (_e, pos) => {
  if (!win || win.isDestroyed() || windowMode !== 'game') return;
  if (!['right', 'left', 'minimap'].includes(pos)) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const right = wa.x + wa.width - b.width - 10;
  const at = {
    right: { x: right, y: wa.y + Math.round(wa.height * 0.35) },
    left: { x: wa.x + 10, y: wa.y + Math.round(wa.height * 0.35) },
    // just above the minimap (bottom right, about a quarter of the height)
    minimap: { x: right, y: Math.max(wa.y, wa.y + wa.height - b.height - Math.round(wa.height * 0.3)) },
  }[pos];
  win.setBounds({ ...b, ...at });
});

// In-game panel asks for the height its content needs (unfolded only).
// The renderer switched between the short and the full view.
ipcMain.on('panel-wide', (_e, wide) => {
  panelWide = wide === true;
  applyGameWidth();
});

ipcMain.on('fit-height', (_e, h) => {
  if (!win || win.isDestroyed() || windowMode !== 'game' || collapsed.game) return;
  const maxH = screen.getDisplayMatching(win.getBounds()).workArea.height;
  const height = Math.max(60, Math.min(maxH, Math.round(Number(h) || 0)));
  const b = win.getBounds();
  if (Math.abs(b.height - height) > 1) win.setBounds({ ...b, height });
});

// Fold / unfold the window (title bar stays). height: title bar height in px.
ipcMain.on('toggle-collapse', (_e, height) => {
  if (Number.isFinite(height) && height > 20 && height < 80) titleHeight = Math.round(height);
  collapsed[windowMode] = !collapsed[windowMode];
  if (collapsed[windowMode]) panelWide = false;
  applyCollapse();
  updateHoldPoll();
  applyGameWidth();
  if (windowMode === 'game' && !collapsed.game) pollSoon();
});

// Folded: the renderer reports where the small dot is; the window is clipped
// to that rectangle so the rest is invisible and clicks pass through.
ipcMain.on('collapse-shape', (_e, r) => {
  if (!win || win.isDestroyed() || !collapsed[windowMode] || !r) return;
  if (![r.x, r.y, r.width, r.height].every(Number.isFinite)) return;
  const rect = {
    x: Math.max(0, Math.round(r.x)),
    y: Math.max(0, Math.round(r.y)),
    width: Math.max(4, Math.round(r.width)),
    height: Math.max(4, Math.round(r.height)),
  };
  win.setShape([rect]);
});

// Manual drag (folded dot, in-game cards): the renderer sends how far the
// pointer moved since drag-start, in DIP like the window position.
let dragOrigin = null;
ipcMain.on('drag-start', () => {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  dragOrigin = { x, y };
});
ipcMain.on('drag-move', (_e, dx, dy) => {
  if (!win || win.isDestroyed() || !dragOrigin) return;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  win.setPosition(Math.round(dragOrigin.x + dx), Math.round(dragOrigin.y + dy));
});

ipcMain.on('close-app', () => app.quit());

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) win.showInactive();
});

// The overlay should never compete with the game for CPU: every process of
// the app (main, renderer, network service...) runs at below-normal priority.
function lowerProcessPriority() {
  const os = require('os');
  const low = os.constants.priority.PRIORITY_BELOW_NORMAL;
  let metrics = [];
  try {
    metrics = app.getAppMetrics();
  } catch (e) {
    metrics = [{ pid: process.pid }];
  }
  for (const m of metrics) {
    try {
      os.setPriority(m.pid, low);
    } catch (e) {
      /* process gone or not allowed: ignore */
    }
  }
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return; // quitting: the first copy keeps running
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
