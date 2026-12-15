'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const holdkey = require('../src/holdkey');
const { HOLD_KEYS, sanitize } = require('../src/settings');

test('every hold key but off has a virtual-key code and a label', () => {
  for (const [id, label] of HOLD_KEYS) {
    assert.ok(label, id);
    if (id === 'off') assert.equal(holdkey.VK[id], undefined);
    else assert.ok(holdkey.VK[id] > 0, id);
  }
  assert.equal(holdkey.VK.lalt, 0xa4);
  assert.equal(holdkey.label('lalt'), '왼쪽 Alt');
});

test('hold key defaults to left Alt and rejects unknown ids', () => {
  assert.equal(sanitize({}).holdKey, 'lalt');
  assert.equal(sanitize({ holdKey: 'f13' }).holdKey, 'lalt');
  assert.equal(sanitize({ holdKey: 'off' }).holdKey, 'off');
});

test('off or unknown keys are never down', () => {
  assert.equal(holdkey.isDown('off'), false);
  assert.equal(holdkey.isDown('nope'), false);
  if (process.platform !== 'win32') assert.equal(holdkey.available(), false);
});
