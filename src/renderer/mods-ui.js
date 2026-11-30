'use strict';

// In-game augment toggles (the live API does not expose augments).
// One click per augment; values live in the main process and reset every game.
// Loaded after renderer.js and shares its globals.

function modsHtml(s) {
  const list = s.augmentList || [];
  if (!list.length) return '';
  const html = ['<div class="section-label">증강 (클릭해서 켜기 · 매판 초기화)</div>', '<div class="aug-row">'];
  for (const a of list) {
    const on = !!(s.mods && s.mods[a.id]);
    html.push(
      '<button class="aug' + (on ? ' on' : '') + '" data-aug="' + esc(a.id) + '">' +
        esc(a.label) + (a.key ? '<em>' + esc(a.key) + '</em>' : '') +
      '</button>'
    );
  }
  html.push('</div>');
  return html.join('');
}

function bindMods(s) {
  contentEl.querySelectorAll('.aug').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.aug;
      window.champpick.setMods({ [id]: !(s.mods && s.mods[id]) });
    };
  });
}
