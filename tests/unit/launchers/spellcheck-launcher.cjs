const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../../../js/launchers/spellcheck-launcher.js'), 'utf8');

function fixture({ clipboard = 'clipboard text', draft = '', suggestionAvailable = true, adjacentDescription = false, externalAppChip = false, nativeSendWithoutTestId = false, acceptMentionPaste = false } = {}) {
  let now = 0;
  let suggestionOpen = false;
  let pluginSelected = false;
  let pluginSuggestionClicks = 0;
  let pickerLookups = 0;

  const makeAction = (text, onClick = () => {}) => ({
    textContent: text,
    isConnected: true,
    disabled: false,
    getClientRects: () => [{}],
    getAttribute(name) { return name === 'aria-label' ? text : null; },
    click() { onClick(); },
  });

  const send = makeAction('Send', () => { send.clicks++; });
  send.clicks = 0;
  const clipboardSend = makeAction('Send clipboard or queue as prompt', () => { clipboardSend.clicks++; });
  clipboardSend.id = 'ghrc-clipboard-send-button';
  clipboardSend.clicks = 0;

  const mention = {
    textContent: 'Spellcheck Only',
    isConnected: true,
    getClientRects: () => [{}],
    getAttribute(name) {
      return ({
        'app-mention-name': 'spellcheck-only',
        'app-mention-display-name': 'Spellcheck Only',
        'app-mention-path': 'app://plugin/spellcheck-only',
      })[name] ?? null;
    },
  };

  const plugin = makeAction('Spellcheck Only', () => {
    pluginSuggestionClicks++;
    pluginSelected = true;
    suggestionOpen = false;
    composer.innerText = externalAppChip ? '' : 'Spellcheck Only';
  });
  if (adjacentDescription) {
    plugin.textContent = 'Spellcheck Onlyfixes typos and outputs in markdown';
    plugin.getAttribute = () => null;
    plugin.querySelector = selector => selector === '[data-menu-row-content] .truncate.shrink-0'
      ? { textContent: 'Spellcheck Only' } : null;
  }

  const suggestionSurface = {
    isConnected: true,
    getClientRects: () => [{}],
    closest: () => null,
    querySelectorAll() { return suggestionAvailable ? [plugin] : []; },
  };

  const container = {
    parentElement: null,
    matches: () => false,
    querySelectorAll(selector) {
      if (/aria-label\*="add"|aria-label\*="attach"|aria-label\*="tools"|aria-label\*="more"/.test(selector)) pickerLookups++;
      if (selector.includes('[app-mention-path]') || selector.includes('[app-mention-display-name]')) {
        return externalAppChip && pluginSelected ? [mention] : [];
      }
      if (selector.includes('aria-label^="Send"')) return [clipboardSend, send];
      if (/send-button|composer-submit-button/.test(selector)) return nativeSendWithoutTestId ? [] : [send];
      return [];
    },
  };

  const composer = {
    parentElement: container,
    innerText: draft,
    children: [],
    isContentEditable: true,
    isConnected: true,
    contains(node) { return node === this; },
    dispatchEvent(event) {
      if (!acceptMentionPaste || event.type !== 'paste') return;
      const html = event.clipboardData.getData('text/html');
      if (!html.includes('app-mention-path="app://plugin_43d792ea86848191ab2ffc62c8fcd3c7"')) return;
      pluginSelected = true;
      this.innerText = externalAppChip ? '' : 'Spellcheck Only';
    },
    focus() {},
    closest(selector) { return selector === 'form' ? container : null; },
    querySelectorAll(selector) {
      return selector === '[app-mention-path]' && pluginSelected && !externalAppChip ? [mention] : [];
    },
  };

  const selection = { anchorNode: composer, removeAllRanges() {}, addRange() {} };
  const context = {
    __ghrcExtensionContext: { active: () => true },
    chrome: { runtime: { getURL: (x) => x }, storage: { local: {} } },
    Date: { now: () => now },
    location: { pathname: '/' },
    navigator: { clipboard: { readText: async () => clipboard } },
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    InputEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    KeyboardEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    ClipboardEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    DataTransfer: class {
      data = new Map();
      setData(type, value) { this.data.set(type, value); }
      getData(type) { return this.data.get(type); }
    },
    window: {
      getSelection: () => selection,
      setTimeout(fn, delay) { now += delay; queueMicrotask(fn); },
    },
    document: {
      querySelector() { return composer; },
      querySelectorAll(selector) {
        if (/data-mention-list-scroll-area|role="listbox"/.test(selector)) {
          return suggestionOpen ? [suggestionSurface] : [];
        }
        return [];
      },
      createRange: () => ({ selectNodeContents() {}, collapse() {} }),
      execCommand(command, ui, text) {
        if (command !== 'insertText') return false;
        if (text === '@') {
          composer.innerText = '@';
          pluginSelected = false;
          suggestionOpen = true;
          return true;
        }
        if (composer.innerText === '@' && text === 'Spellcheck Only') {
          composer.innerText = '@Spellcheck Only';
          suggestionOpen = true;
          return true;
        }
        if (pluginSelected && text.startsWith('\n')) {
          composer.innerText += text;
          return true;
        }
        composer.innerText = text;
        return true;
      },
    },
    console: { warn() {} },
  };

  vm.createContext(context);
  const prefix = source.slice(0, source.indexOf('  chrome.storage.onChanged'));
  vm.runInContext(prefix + `
    globalThis.api = { launchSpellcheck, activateSpellcheckPlugin, appendSpellcheckText, submitWhenReady, createLauncher, setIconSource };
  })();`, context);

  return {
    context, composer, send, clipboardSend, api: context.api,
    get pluginSelected() { return pluginSelected; },
    get pluginSuggestionClicks() { return pluginSuggestionClicks; },
    get pickerLookups() { return pickerLookups; },
  };
}

test('resolves Spellcheck Only through the app mention service and sends clipboard text', async () => {
  const f = fixture();
  await f.api.launchSpellcheck();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.pluginSelected, true);
  assert.equal(f.pluginSuggestionClicks, 1);
  assert.equal(f.pickerLookups, 0);
  assert.equal(f.composer.innerText, 'Spellcheck Only\nclipboard text');
  assert.equal(f.send.clicks, 1);
});

test('launches from clipboard when the app picker does not list Spellcheck Only', async () => {
  const f = fixture({ suggestionAvailable: false, acceptMentionPaste: true, externalAppChip: true });
  await f.api.launchSpellcheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.pluginSelected, true);
  assert.equal(f.pluginSuggestionClicks, 0);
  assert.equal(f.composer.innerText, 'clipboard text');
  assert.equal(f.send.clicks, 1);
});

test('resolves a suggestion whose adjacent description has no text separator', async () => {
  const f = fixture({ adjacentDescription: true });
  await f.api.launchSpellcheck();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.pluginSelected, true);
  assert.equal(f.send.clicks, 1);
});

test('native Send without a test ID wins over the clipboard button and preserves the plugin', async () => {
  const f = fixture({ nativeSendWithoutTestId: true });
  await f.api.launchSpellcheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.clipboardSend.clicks, 0);
  assert.equal(f.send.clicks, 1);
  assert.equal(f.pluginSelected, true);
  assert.equal(f.composer.innerText, 'Spellcheck Only\nclipboard text');
});

test('replaces an existing homepage draft before resolving the plugin mention', async () => {
  const f = fixture({ draft: 'old draft', clipboard: 'replacement' });
  await f.api.launchSpellcheck();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.pluginSelected, true);
  assert.equal(f.composer.innerText, 'Spellcheck Only\nreplacement');
  assert.equal(f.send.clicks, 1);
});

test('blank clipboard does not resolve the plugin or submit', async () => {
  const f = fixture({ clipboard: '  \n' });
  await f.api.launchSpellcheck();
  assert.equal(f.pluginSelected, false);
  assert.equal(f.pluginSuggestionClicks, 0);
  assert.equal(f.send.clicks, 0);
});

test('missing Spellcheck Only mention result fails closed without submitting', async () => {
  const f = fixture({ suggestionAvailable: false });
  await f.api.launchSpellcheck();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.pluginSelected, false);
  assert.equal(f.send.clicks, 0);
  assert.equal(f.pickerLookups, 0);
});

test('submission cancels if navigation leaves the main new-chat page', async () => {
  const f = fixture();
  assert.equal(await f.api.activateSpellcheckPlugin(f.composer), true);
  assert.equal(await f.api.appendSpellcheckText(f.composer, 'clipboard text'), true);
  f.context.location.pathname = '/c/example';
  f.api.submitWhenReady(f.composer, 'clipboard text', 10_000);
  assert.equal(f.send.clicks, 0);
});

test('selected app chip outside the editor keeps the plugin and sends pasted text', async () => {
  const f = fixture({ externalAppChip: true });
  await f.api.launchSpellcheck();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.pluginSelected, true);
  assert.equal(f.composer.innerText, 'clipboard text');
  assert.equal(f.send.clicks, 1);
});

test('spellcheck launcher shows artwork without a CSS border or shadow ring', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../../css/launchers/spellcheck-launcher.css'), 'utf8');
  assert.match(css, /#ghrc-spellcheck-gpt-launcher\s*\{[^}]*border:\s*0;/s);
  assert.match(css, /#ghrc-spellcheck-gpt-launcher\s*\{[^}]*box-shadow:\s*none;/s);
});

test('Spellcheck Only artwork references the bundled JPG', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../manifest.json'), 'utf8'));
  const asset = 'artwork/spellcheck-only.jpg';
  assert.ok(fs.existsSync(path.join(__dirname, '../../..', asset)));
  assert.match(source, /const ICON_PATH = "artwork\/spellcheck-only\.jpg";/);
  assert.ok(manifest.web_accessible_resources.some(entry => entry.resources?.includes(asset)));
  assert.ok(!manifest.web_accessible_resources.some(entry => entry.resources?.includes('artwork/spellcheck-only.png')));
});


test('launcher artwork switches to a local custom image and rejects unsafe formats', () => {
  const f = fixture();
  const image = { src: '', addEventListener() {}, setAttribute() {} };
  const button = {
    append(child) { this.image = child; },
    addEventListener() {},
    setAttribute() {},
    querySelector(selector) { return selector === 'img' ? this.image : null; },
  };
  f.context.document.createElement = (tag) => tag === 'img' ? image : button;
  f.context.document.getElementById = () => button;
  f.api.createLauncher();
  assert.equal(image.src, 'artwork/spellcheck-only.jpg');
  f.api.setIconSource('data:image/png;base64,aGVsbG8=');
  assert.equal(image.src, 'data:image/png;base64,aGVsbG8=');
  f.api.setIconSource('data:image/svg+xml;base64,aGVsbG8=');
  assert.equal(image.src, 'artwork/spellcheck-only.jpg');
  f.api.setIconSource(undefined);
  assert.equal(image.src, 'artwork/spellcheck-only.jpg');
});
