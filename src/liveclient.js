'use strict';

// Minimal client for the in-game Live Client Data API.
// Served by the running game process on https://127.0.0.1:2999 (self-signed
// cert, no auth). Only reachable once the loading screen has finished.

const https = require('https');

const PORT = 2999;

// The Live Client Data API is served by the game process itself. One kept-
// alive TLS connection instead of a new handshake on every poll keeps the
// load on the game as small as possible.
const agent = new https.Agent({ keepAlive: true, maxSockets: 1, rejectUnauthorized: false });

function get(apiPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: apiPath,
        method: 'GET',
        headers: { Accept: 'application/json' },
        rejectUnauthorized: false,
        agent,
        timeout: 1500,
      },
      (res) => {
        let chunks = '';
        res.setEncoding('utf8'); // keeps multi-byte (Korean) chars split across chunks intact
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error('HTTP ' + res.statusCode));
          }
          try {
            resolve(JSON.parse(chunks));
          } catch (e) {
            reject(new Error('invalid JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

// Throws while the game is not ready (loading screen etc.).
async function getActivePlayer() {
  const ap = await get('/liveclientdata/activeplayer');
  if (!ap || !ap.championStats) throw new Error('game not ready');
  return ap;
}

async function getPlayerList() {
  const list = await get('/liveclientdata/playerlist');
  if (!Array.isArray(list)) throw new Error('game not ready');
  return list;
}

// Item ids the given player currently holds (riotId = "name#tag").
async function getPlayerItemIds(riotId) {
  const list = await get('/liveclientdata/playeritems?riotId=' + encodeURIComponent(riotId));
  if (!Array.isArray(list)) throw new Error('bad items');
  return list.map((i) => i.itemID).filter((id) => id > 0);
}

// Map of the running game (12 = Howling Abyss: ARAM / 아수라장, 30 = Arena).
async function getMapNumber() {
  const s = await get('/liveclientdata/gamestats');
  const n = s && Number(s.mapNumber);
  if (!(n > 0)) throw new Error('no map');
  return n;
}

module.exports = { getActivePlayer, getPlayerList, getPlayerItemIds, getMapNumber };
