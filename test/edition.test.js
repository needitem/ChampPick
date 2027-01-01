'use strict';

const test = require('node:test');
const assert = require('node:assert');
const edition = require('../src/edition');
const lite = require('../electron-builder.lite.js');
const { build } = require('../package.json');

test('the source tree and unknown values are the full edition', () => {
  assert.strictEqual(edition.inGamePanel, true);
  for (const pkg of [null, {}, { edition: 'x' }]) {
    assert.strictEqual(edition.resolveEdition(pkg).inGamePanel, true);
  }
});

test('the lite build config turns the in-game panel off', () => {
  const e = edition.resolveEdition(lite.extraMetadata);
  assert.strictEqual(e.inGamePanel, false);
  assert.strictEqual(e.title, 'ChampPick Lite');
});

test('the two editions never write the same file', () => {
  assert.notStrictEqual(lite.artifactName, build.artifactName);
  assert.notStrictEqual(lite.portable.artifactName, build.portable.artifactName);
  assert.ok(lite.files.includes('src/**/*'));
});
