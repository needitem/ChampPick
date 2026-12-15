'use strict';

// Minimal client for the League Client Update (LCU) API.
// The running League client exposes a local HTTPS server; its port and
// password live in a "lockfile" inside the install directory.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const DEFAULT_LOCKFILE = 'C:\\Riot Games\\League of Legends\\lockfile';
// The PowerShell process lookup costs ~0.5-1 s of CPU; while the client is
// not running it is retried at most this often (the poll loop runs every 2 s).
const SEARCH_INTERVAL_MS = 10 * 1000;

let knownLockfile = null; // last lockfile path that worked (install dir rarely moves)
let lastSearch = 0;

// Async on purpose: the old execSync blocked the Electron main process (and so
// every window) for the whole PowerShell run.
function findClientExe() {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\").ExecutablePath",
      ],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
      (err, stdout) => resolve(err ? '' : String(stdout || '').split(/\r?\n/)[0].trim())
    );
  });
}

async function findLockfile() {
  for (const p of [knownLockfile, DEFAULT_LOCKFILE]) {
    if (p && fs.existsSync(p)) return p;
  }
  const now = Date.now();
  if (now - lastSearch < SEARCH_INTERVAL_MS) return null;
  lastSearch = now;
  // Fallback: locate LeagueClientUx.exe and derive the install dir from it.
  const exe = await findClientExe();
  if (exe) {
    const lf = path.join(path.dirname(exe), 'lockfile');
    if (fs.existsSync(lf)) {
      knownLockfile = lf;
      return lf;
    }
  }
  return null;
}

// Returns { port, password, auth } or null when the client is not running.
async function getCredentials() {
  const lf = await findLockfile();
  if (!lf) return null;
  let raw;
  try {
    raw = await fs.promises.readFile(lf, 'utf8');
  } catch (e) {
    return null;
  }
  const parts = raw.trim().split(':');
  if (parts.length < 5) return null;
  const port = parseInt(parts[2], 10);
  const password = parts[3];
  if (!(port > 0 && port < 65536) || !password) return null;
  return {
    port,
    password,
    auth: 'Basic ' + Buffer.from('riot:' + password).toString('base64'),
  };
}

// Reused TLS connections: without keep-alive every 1-2 s poll paid a fresh
// TLS handshake against the client.
const agent = new https.Agent({ keepAlive: true, maxSockets: 4, rejectUnauthorized: false });

// Promise-based HTTPS request to the LCU. Self-signed cert is expected.
// opts.timeout (ms): some endpoints (other players' match history) fetch from
// Riot servers on first call and can take 10s+.
function request(creds, method, apiPath, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body != null ? JSON.stringify(body) : null;
    const headers = {
      Authorization: creds.auth,
      Accept: 'application/json',
    };
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = https.request(
      {
        host: '127.0.0.1',
        port: creds.port,
        path: apiPath,
        method,
        headers,
        rejectUnauthorized: false,
        agent,
        timeout: opts.timeout || 4000,
      },
      (res) => {
        let chunks = '';
        res.setEncoding('utf8'); // keeps multi-byte (Korean) chars split across chunks intact
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            if (!chunks) return resolve(null);
            try {
              resolve(JSON.parse(chunks));
            } catch (e) {
              resolve(chunks);
            }
          } else {
            reject(new Error('HTTP ' + res.statusCode + ' ' + chunks.slice(0, 200)));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

module.exports = { getCredentials, request };
