'use strict';

// User settings persisted as JSON in Electron's userData directory.

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  autoSwap: true,
  favorites: [], // champion ids, highest priority first
  // Summoner spells per champion; champions without an entry are left alone.
  championSpells: {},
};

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
  try {
    current = sanitize(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    current = { ...DEFAULTS };
  }
  return current;
}

function get() {
  return current;
}

function update(patch) {
  current = sanitize({ ...current, ...patch });
  if (file) {
    try {
      fs.writeFileSync(file, JSON.stringify(current, null, 2), 'utf8');
    } catch (e) {
      /* keep in memory even if disk write fails */
    }
  }
  return current;
}

module.exports = { load, get, update };
