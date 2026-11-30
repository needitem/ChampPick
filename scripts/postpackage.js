'use strict';

// Runs after electron-packager: keeps only the Korean and English Chromium
// locale files (the other 50+ add ~40 MB and are never used by this app).

const fs = require('fs');
const path = require('path');

const KEEP = new Set(['ko.pak', 'en-US.pak']);
const dir = path.join(__dirname, '..', 'dist', 'ChampPick-win32-x64', 'locales');

if (!fs.existsSync(dir)) {
  console.error('locales folder not found: ' + dir);
  process.exit(1);
}
let removed = 0;
let bytes = 0;
for (const f of fs.readdirSync(dir)) {
  if (KEEP.has(f)) continue;
  const p = path.join(dir, f);
  bytes += fs.statSync(p).size;
  fs.unlinkSync(p);
  removed++;
}
console.log('locales: removed ' + removed + ' files (' + (bytes / 1048576).toFixed(1) + ' MB), kept ' + [...KEEP].join(', '));
