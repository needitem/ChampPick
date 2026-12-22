'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createItemData } = require('../src/itemdata');

const desc = '<stats>스킬 가속 <attention>20</attention></stats>';
const ITEMS = [
  { id: 3003, name: '대천사의 지팡이', priceTotal: 2900, from: [1], to: [], description: desc },
  { id: 447123, name: '조종의 손아귀', priceTotal: 2750, from: [1], to: [], description: desc },
];
const SHOP = { data: { 3003: { maps: { 12: true } }, 447123: { maps: { 12: false, 30: true } } } };
const tick = () => new Promise((r) => setImmediate(r));
const names = (d) => d.catalog.map((c) => c.name);

test('a hanging shop request does not hold up the panel', async () => {
  const d = createItemData({ fetchItems: async () => ITEMS, fetchShop: () => new Promise(() => {}) });
  const r = await d.get(12);
  assert.deepEqual(names(r), []); // nothing advised until the shop is known
  assert.equal(r.info.get(3003).name, '대천사의 지팡이');
});

test('the catalog follows the map once the shop has loaded', async () => {
  const d = createItemData({ fetchItems: async () => ITEMS, fetchShop: async () => SHOP });
  const first = await d.get(12);
  await tick();
  const r = await d.get(12);
  assert.deepEqual(names(r), ['대천사의 지팡이']);
  assert.notEqual(r.version, first.version);
  assert.equal(await d.get(12), r); // reused while nothing changes
  assert.deepEqual(names(await d.get(30)), ['조종의 손아귀']);
});

test('shop failure: unfiltered, retried later, items.json loaded once', async () => {
  let t = 0;
  let itemCalls = 0;
  let shopCalls = 0;
  const d = createItemData({
    now: () => t,
    retryMs: 100,
    fetchItems: async () => (itemCalls++, ITEMS),
    fetchShop: async () => {
      if (++shopCalls === 1) throw new Error('offline');
      return SHOP;
    },
  });
  await d.get(12);
  await tick();
  assert.equal(names(await d.get(12)).length, 2);
  assert.equal(shopCalls, 1);
  t = 100;
  await d.get(12);
  await tick();
  assert.deepEqual(names(await d.get(12)), ['대천사의 지팡이']);
  assert.equal(shopCalls, 2);
  assert.equal(itemCalls, 1);
});

test('unknown map: unfiltered, no shop request', async () => {
  let shopCalls = 0;
  const d = createItemData({ fetchItems: async () => ITEMS, fetchShop: async () => (shopCalls++, SHOP) });
  assert.equal(names(await d.get(0)).length, 2);
  assert.equal(shopCalls, 0);
});

test('items.json failure gives empty data and is retried after the delay', async () => {
  let t = 0;
  let calls = 0;
  const d = createItemData({
    now: () => t,
    retryMs: 100,
    fetchItems: async () => {
      if (++calls === 1) throw new Error('down');
      return ITEMS;
    },
    fetchShop: async () => SHOP,
  });
  assert.equal((await d.get(0)).info.size, 0);
  await d.get(0);
  assert.equal(calls, 1);
  t = 100;
  assert.equal((await d.get(0)).info.size, 2);
});
