'use strict';

// LCU WebSocket (WAMP 1.0) subscription: pushes champ-select session changes
// the moment the client updates them, instead of waiting for the next poll.

const WebSocket = require('ws');

const EVENT = 'OnJsonApiEvent_lol-champ-select_v1_session';

let ws = null;
let wsPort = 0;

function isOpen(port) {
  return ws && wsPort === port && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
}

// onSession(session|null): null when the session was deleted (left champ select).
function connect(creds, onSession) {
  if (!creds || isOpen(creds.port)) return;
  close();
  wsPort = creds.port;
  const sock = new WebSocket('wss://127.0.0.1:' + creds.port + '/', 'wamp', {
    headers: { Authorization: creds.auth },
    rejectUnauthorized: false, // LCU uses a self-signed cert on localhost
  });
  ws = sock;
  sock.on('open', () => sock.send(JSON.stringify([5, EVENT]))); // 5 = SUBSCRIBE
  sock.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }
    // [8, topic, { data, eventType, uri }]  (8 = EVENT)
    if (!Array.isArray(msg) || msg[0] !== 8 || msg[1] !== EVENT) return;
    const ev = msg[2] || {};
    onSession(ev.eventType === 'Delete' ? null : ev.data || null);
  });
  const drop = () => {
    if (ws === sock) {
      ws = null;
      wsPort = 0;
    }
  };
  sock.on('close', drop);
  sock.on('error', drop); // 'close' follows; polling keeps working meanwhile
}

function close() {
  if (ws) {
    try {
      ws.terminate();
    } catch (e) {
      /* ignore */
    }
  }
  ws = null;
  wsPort = 0;
}

module.exports = { connect, close };
