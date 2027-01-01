'use strict';

// Two editions are built from the same source:
// - full: everything, including the in-game archmage panel
// - lite: champ select and lobby only; the window stays hidden during a game
// The lite build writes "edition": "lite" into the packaged package.json
// (electron-builder.lite.js); anything else is the full edition.

function resolveEdition(pkg) {
  const lite = !!pkg && pkg.edition === 'lite';
  return { lite, inGamePanel: !lite, title: lite ? 'ChampPick Lite' : 'ChampPick' };
}

module.exports = { ...resolveEdition(require('../package.json')), resolveEdition };
