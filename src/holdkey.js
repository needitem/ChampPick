'use strict';

// "Hold a key to show the full panel": reads whether one key is down right
// now with the Windows API GetAsyncKeyState, polled a few times a second.
// It only reads the key state: no keyboard hook is installed and no input is
// blocked, delayed or sent, so the game gets every key press as usual.
// Loaded lazily; on other systems, or if the FFI module is missing, the
// feature reports itself unavailable and the panel offers a button instead.

const { HOLD_KEYS } = require('./settings');

// Virtual-key codes (winuser.h) for the keys offered in settings.
const VK = {
  lalt: 0xa4, // VK_LMENU
  ralt: 0xa5, // VK_RMENU
  lctrl: 0xa2, // VK_LCONTROL
  lshift: 0xa0, // VK_LSHIFT
  tab: 0x09,
  capslock: 0x14,
  backquote: 0xc0, // VK_OEM_3 (`) on US / Korean layouts
  mouse4: 0x05, // VK_XBUTTON1
  mouse5: 0x06, // VK_XBUTTON2
};

let getKeyState = null;
let tried = false;

function load() {
  if (tried) return getKeyState;
  tried = true;
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    getKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
  } catch (e) {
    getKeyState = null;
  }
  return getKeyState;
}

function available() {
  return !!load();
}

// true while the key is held; false for 'off', unknown ids or no API.
function isDown(id) {
  const vk = VK[id];
  const fn = load();
  if (!vk || !fn) return false;
  try {
    return (fn(vk) & 0x8000) !== 0;
  } catch (e) {
    return false;
  }
}

function label(id) {
  const k = HOLD_KEYS.find((x) => x[0] === id);
  return k ? k[1] : '';
}

module.exports = { VK, available, isDown, label };
