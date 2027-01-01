'use strict';

// Lite edition: the normal build config with the in-game panel switched off
// (src/edition.js) and its own file names. Settings are shared with the full
// edition, because the packaged app name stays the same.

const { build } = require('./package.json');

module.exports = {
  ...build,
  productName: 'ChampPick Lite',
  artifactName: 'ChampPick-Lite-${version}-${arch}.${ext}',
  portable: { ...build.portable, artifactName: 'ChampPick-Lite-${version}-portable.exe' },
  extraMetadata: { edition: 'lite' },
  // koffi only reads the in-game hold key
  files: [...build.files.filter((f) => !f.includes('koffi')), '!node_modules/koffi/**'],
  asarUnpack: [],
};
