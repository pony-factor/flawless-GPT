const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = readFileSync(path.join(__dirname, '../../../js/dashboard/homepage-boot.js'), 'utf8');
const bootAttribute = 'data-ghrc-homepage-booting';

function start(t, { hidden = false } = {}) {
  const dom = new JSDOM('<div id="github-repositories-for-chatgpt"></div>', {
    url: 'https://chatgpt.com/',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  let failOpen;
  window.setTimeout = callback => { failOpen = callback; return 1; };
  // Background startup gets no animation frames, even once the layout is ready.
  window.requestAnimationFrame = () => 1;
  window.__ghrcExtensionContext = { active: () => true, onStop() {} };
  window.chrome = { storage: { local: { get: () => Promise.resolve({
    compactNewChatHeader: true, hideRepositoryDashboard: hidden,
  }) } } };
  window.eval(source);
  return { document: window.document, failOpen: () => failOpen() };
}

test('the homepage reveals once ready without an animation frame', async t => {
  const { document } = start(t);
  const root = document.documentElement;
  assert.equal(root.hasAttribute(bootAttribute), true);
  root.setAttribute('data-ghrc-compact-layout-ready', 'true');
  await Promise.resolve();
  assert.equal(root.hasAttribute(bootAttribute), true);
  document.getElementById('github-repositories-for-chatgpt')
    .setAttribute('data-ghrc-repositories-ready', 'true');
  await Promise.resolve();
  assert.equal(root.hasAttribute(bootAttribute), false);
});

test('the startup deadline reveals the homepage when a mounted dashboard stalls', t => {
  const { document, failOpen } = start(t);
  const root = document.documentElement;
  assert.equal(root.hasAttribute(bootAttribute), true);
  failOpen();
  assert.equal(root.hasAttribute(bootAttribute), false);
});

test('disabled dashboard does not delay the homepage waiting for a widget', async t => {
  const { document } = start(t, { hidden: true });
  document.getElementById('github-repositories-for-chatgpt').remove();
  document.documentElement.setAttribute('data-ghrc-compact-layout-ready', 'true');
  await Promise.resolve();
  assert.equal(document.documentElement.hasAttribute(bootAttribute), false);
});
