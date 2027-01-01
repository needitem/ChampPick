'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('../src/settings');

test('sanitize drops bad values and duplicate favorites', () => {
  const s = settings.sanitize({ autoSwap: 0, favorites: [3, '3', -1, 'x', 5], championSpells: { 1: { spell1Id: 4, spell2Id: 4 }, 2: { spell1Id: 4, spell2Id: 32 } }, extra: 1 });
  assert.equal(s.autoSwap, true);
  assert.deepEqual(s.favorites, [3, 5]);
  assert.deepEqual(s.championSpells, { 2: { spell1Id: 4, spell2Id: 32 } });
  assert.equal('extra' in s, false);
});

test('update writes atomically and a broken file is kept aside', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken');
  settings.load(dir);
  assert.ok(fs.existsSync(path.join(dir, 'settings.json.broken')));
  settings.update({ favorites: [7] });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).favorites, [7]);
  assert.equal(fs.existsSync(path.join(dir, 'settings.json.tmp')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('overlay settings are clamped to known values', () => {
  const { sanitize } = require('../src/settings');
  assert.deepEqual(sanitize({}).overlay, { size: 'm', opacity: 80 });
  assert.deepEqual(sanitize({ overlay: { size: 'l', opacity: 10 } }).overlay, { size: 'l', opacity: 40 });
  assert.deepEqual(sanitize({ overlay: { size: 'huge', opacity: '95' } }).overlay, { size: 'm', opacity: 95 });
});

test('target pairs are kept per champion and cleaned', () => {
  const { sanitize } = settings;
  const s = sanitize({ targetPairs: { 10: 'W+Q', 11: 'Q+Q', abc: 'Q+W', 12: 'E+R', 13: 5 } });
  assert.deepEqual(s.targetPairs, { 10: 'Q+W', 12: 'E+R' });
  assert.deepEqual(sanitize({}).targetPairs, {});
});

test('build side per champion: only ap / ad survives', () => {
  const { sanitize } = settings;
  const s = sanitize({ buildSides: { 102: 'ap', 22: 'ad', 1: 'tank', x: 'ap', '-3': 'ad' } });
  assert.deepEqual(s.buildSides, { 102: 'ap', 22: 'ad' });
  assert.deepEqual(sanitize({ buildSides: 'ap' }).buildSides, {});
  assert.deepEqual(sanitize({}).buildSides, {});
});
