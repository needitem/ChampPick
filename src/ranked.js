'use strict';

// Per-player name + ranked tier, fetched from the LCU and cached by puuid.
// Lookups never block the poll loop: get() returns what is cached (or null)
// and starts a background fetch when the entry is missing or stale.

const { request } = require('./lcu');

const TTL_MS = 5 * 60 * 1000; // ranked data barely moves during a session
const RETRY_MS = 10 * 1000; // after a failed lookup

const QUEUES = [
  { id: 'RANKED_SOLO_5x5', label: '솔랭' },
  { id: 'RANKED_FLEX_SR', label: '자랭' },
];

const cache = new Map(); // puuid -> { data, at, ok, pending }

function isRanked(q) {
  return !!(q && q.tier && q.tier !== 'NONE' && q.tier !== 'UNRANKED');
}

// Highest-priority ranked queue (solo, then flex); unranked otherwise.
function summarize(stats) {
  const map = (stats && stats.queueMap) || {};
  for (const { id, label } of QUEUES) {
    const q = map[id];
    if (isRanked(q)) {
      return {
        queue: label,
        tier: q.tier,
        division: q.division && q.division !== 'NA' ? q.division : '',
        lp: q.leaguePoints || 0,
      };
    }
  }
  return { queue: '', tier: '', division: '', lp: 0 };
}

async function fetchPlayer(creds, puuid) {
  const enc = encodeURIComponent(puuid);
  const [summoner, stats] = await Promise.all([
    request(creds, 'GET', '/lol-summoner/v2/summoners/puuid/' + enc).catch(() => null),
    request(creds, 'GET', '/lol-ranked/v1/ranked-stats/' + enc).catch(() => null),
  ]);
  if (!summoner && !stats) throw new Error('lookup failed');
  let name = '';
  if (summoner) {
    name = summoner.gameName
      ? summoner.gameName + (summoner.tagLine ? '#' + summoner.tagLine : '')
      : summoner.displayName || '';
  }
  return { data: { name, ...summarize(stats) }, complete: !!(summoner && stats) };
}

const MAX_ENTRIES = 200; // a long session sees many lobbies; keep the cache bounded

function get(creds, puuid) {
  if (!creds || !puuid) return null;
  const now = Date.now();
  if (cache.size > MAX_ENTRIES && !cache.has(puuid)) {
    for (const [k, v] of cache) {
      if (!v.pending) cache.delete(k);
      if (cache.size <= MAX_ENTRIES / 2) break;
    }
  }
  const e = cache.get(puuid);
  const stale = !e || now - e.at > (e.ok ? TTL_MS : RETRY_MS);
  if (stale && !(e && e.pending)) {
    const entry = e || { data: null, at: 0, ok: false };
    entry.pending = true;
    cache.set(puuid, entry);
    fetchPlayer(creds, puuid)
      .then((r) => Object.assign(entry, { data: r.data, ok: r.complete }))
      .catch(() => Object.assign(entry, { ok: false }))
      .finally(() => Object.assign(entry, { at: Date.now(), pending: false }));
  }
  return e ? e.data : null;
}

module.exports = { get, summarize };
