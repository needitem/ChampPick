'use strict';

// User settings persisted as JSON in Electron's userData directory.

const fs = require('fs');
const path = require('path');
const { normalizeTarget } = require('./cooldown');

const DEFAULTS = {
  autoSwap: true,
  favorites: [], // champion ids, highest priority first
  // Summoner spells per champion; champions without an entry are left alone.
  championSpells: {},
  // In-game card panel: size preset and card background strength (%).
  overlay: { size: 'm', opacity: 80 },
  targetPairs: {}, // { [championId]: 'Q+W' } goal pair fixed by the user
  buildSides: {}, // { [championId]: 'ap' | 'ad' } build fixed by the user
  holdKey: 'lalt', // hold to show the full in-game panel (HOLD_KEYS id)
};

// Keys that can be held for the full in-game panel: [id, label].
const HOLD_KEYS = [
  ['lalt', '왼쪽 Alt'],
  ['ralt', '오른쪽 Alt'],
  ['lctrl', '왼쪽 Ctrl'],
  ['lshift', '왼쪽 Shift'],
  ['tab', 'Tab'],
  ['capslock', 'Caps Lock'],
  ['backquote', '` (물결표 키)'],
  ['mouse4', '마우스 뒤로 버튼'],
  ['mouse5', '마우스 앞으로 버튼'],
  ['off', '사용 안 함'],
];

const OVERLAY_SIZES = ['s', 'm', 'l'];

let file = null;
let current = { ...DEFAULTS };

function sanitize(s) {
  const out = { ...DEFAULTS };
  if (!s || typeof s !== 'object') return out;
  out.autoSwap = s.autoSwap !== false;
  if (Array.isArray(s.favorites)) {
    const seen = new Set();
    out.favorites = s.favorites
      .map((v) => parseInt(v, 10))
      .filter((v) => v > 0 && !seen.has(v) && seen.add(v))
      .slice(0, 50);
  }
  const ov = s.overlay && typeof s.overlay === 'object' ? s.overlay : {};
  const op = parseInt(ov.opacity, 10);
  out.overlay = {
    size: OVERLAY_SIZES.includes(ov.size) ? ov.size : 'm',
    opacity: Number.isFinite(op) ? Math.max(40, Math.min(100, op)) : 80,
  };
  out.holdKey = HOLD_KEYS.some((k) => k[0] === s.holdKey) ? s.holdKey : 'lalt';
  // Goal pair per champion: { [championId]: 'Q+W' }
  out.targetPairs = {};
  if (s.targetPairs && typeof s.targetPairs === 'object') {
    for (const [id, v] of Object.entries(s.targetPairs).slice(0, 300)) {
      const cid = parseInt(id, 10);
      const t = normalizeTarget(v);
      if (cid > 0 && t) out.targetPairs[cid] = t;
    }
  }
  out.buildSides = {};
  if (s.buildSides && typeof s.buildSides === 'object') {
    for (const [id, v] of Object.entries(s.buildSides).slice(0, 300)) {
      const cid = parseInt(id, 10);
      if (cid > 0 && (v === 'ap' || v === 'ad')) out.buildSides[cid] = v;
    }
  }
  // Per-champion overrides: { [championId]: { spell1Id (D), spell2Id (F) } }
  out.championSpells = {};
  if (s.championSpells && typeof s.championSpells === 'object') {
    for (const [id, v] of Object.entries(s.championSpells).slice(0, 300)) {
      const cid = parseInt(id, 10);
      const pair = v && sanitizePair(v.spell1Id, v.spell2Id);
      if (cid > 0 && pair) out.championSpells[cid] = pair;
    }
  }
  return out;
}

// D = spell1Id, F = spell2Id. Both positive and different, else null.
function sanitizePair(a, b) {
  const d = parseInt(a, 10);
  const f = parseInt(b, 10);
  return d > 0 && f > 0 && d !== f ? { spell1Id: d, spell2Id: f } : null;
}

function load(dir) {
  file = path.join(dir, 'settings.json');
  let raw = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    /* first run: no file yet */
  }
  try {
    current = raw == null ? { ...DEFAULTS } : sanitize(JSON.parse(raw));
  } catch (e) {
    // Unreadable JSON: keep a copy instead of silently overwriting it later.
    try {
      fs.copyFileSync(file, file + '.broken');
    } catch (e2) {
      /* ignore */
    }
    current = { ...DEFAULTS };
  }
  return current;
}

// Write to a temp file and rename, so a crash mid-write never leaves a
// half-written settings.json behind.
function writeAtomic(target, text) {
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, target);
}

function get() {
  return current;
}

function update(patch) {
  current = sanitize({ ...current, ...patch });
  if (file) {
    try {
      writeAtomic(file, JSON.stringify(current, null, 2));
    } catch (e) {
      /* keep in memory even if disk write fails */
    }
  }
  return current;
}

module.exports = { load, get, update, sanitize, HOLD_KEYS };
