'use strict';

// Item data for the in-game panel, parsed once from the client's items.json:
//   effects: item id -> skill-specific haste (owned items)
//   catalog: buyable haste items for the build advice, for the current map
//   info:    item id -> what the panel needs of a held item (itemhaste.itemInfo)
//   version: changes whenever the contents do (part of the panel's cache key)
//
// Which items a map sells comes from Riot's Data Dragon. That request goes to
// the internet, so it runs in the background and never holds up the panel:
//   pending -> no item is advised yet
//   failed  -> the catalog is unfiltered, and the request is tried again later
// Dependencies are passed in, so this can be tested without a client.

const itemhaste = require('./itemhaste');

const RETRY_MS = 30 * 1000;

function createItemData({ fetchItems, fetchShop, now = Date.now, retryMs = RETRY_MS }) {
  let base = null; // { effects, info, candidates }
  let basePromise = null;
  let baseFailedAt = -Infinity;
  let shop = null; // Data Dragon item.json, reduced to { data: { id: { maps } } }
  let shopPending = false;
  let shopFailedAt = -Infinity;
  let version = 0;
  let view = null; // last result, reused until the map or the shop changes

  const empty = () => ({ effects: new Map(), catalog: [], info: new Map(), version: 0 });

  async function loadBase() {
    if (base || now() - baseFailedAt < retryMs) return;
    if (!basePromise) {
      basePromise = (async () => {
        const items = ((await fetchItems()) || []).filter((i) => i && i.id > 0);
        base = {
          effects: itemhaste.parseItemEffects(items),
          info: itemhaste.itemInfo(items),
          candidates: itemhaste.catalogCandidates(items),
        };
      })()
        .catch(() => {
          baseFailedAt = now();
        })
        .finally(() => {
          basePromise = null;
        });
    }
    await basePromise;
  }

  function loadShop() {
    if (shop || shopPending || now() - shopFailedAt < retryMs) return;
    shopPending = true;
    Promise.resolve()
      .then(fetchShop)
      .then((dd) => {
        const data = {};
        for (const [id, it] of Object.entries((dd && dd.data) || {})) data[id] = { maps: it && it.maps };
        if (!Object.keys(data).length) throw new Error('empty shop data');
        shop = { data };
      })
      .catch(() => {
        shopFailedAt = now();
      })
      .finally(() => {
        shopPending = false;
      });
  }

  // mapNumber: 0 = unknown, then nothing is filtered.
  async function get(mapNumber) {
    await loadBase();
    if (!base) return empty();
    if (mapNumber) loadShop();
    const failed = shopFailedAt > -Infinity;
    const mode = !mapNumber ? 'all' : shop ? 'map' : failed ? 'all' : 'pending';
    if (view && view.map === mapNumber && view.mode === mode) return view.data;

    let catalog = [];
    if (mode !== 'pending') {
      const onMap = mode === 'map' ? itemhaste.itemsOnMap(shop, mapNumber) : null;
      // a map Data Dragon does not know: better unfiltered than nothing
      catalog = itemhaste.onePerName(base.candidates, onMap && onMap.size ? (id) => onMap.has(id) : null);
    }
    view = {
      map: mapNumber,
      mode,
      data: { effects: base.effects, info: base.info, catalog, version: ++version },
    };
    return view.data;
  }

  return { get };
}

module.exports = { createItemData, RETRY_MS };
