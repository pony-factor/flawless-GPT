const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../../../js/composer/fresh-chat-tab-worker.js'), 'utf8');
const url = 'https://chatgpt.com/';

function fixture() {
  const events = new Map();
  const event = name => ({ addListener: handler => events.set(name, handler) });
  let now = 0;
  vm.runInNewContext(script, {
    chrome: {
      tabs: { onCreated: event('create'), onRemoved: event('remove') },
      webNavigation: { onCommitted: event('commit'), onCreatedNavigationTarget: event('target') },
      runtime: { onMessage: event('message') },
    },
    Date: { now: () => now },
  });
  return {
    create: overrides => events.get('create')({ id: 7, ...overrides }),
    commit: overrides => events.get('commit')({ tabId: 7, frameId: 0, documentId: 'fresh', url, ...overrides }),
    target: () => events.get('target')({ tabId: 7 }),
    remove: () => events.get('remove')(7),
    elapse: milliseconds => { now += milliseconds; },
    claim: overrides => {
      let allowed;
      events.get('message')({ action: 'claimFreshChatTab' },
        { tab: { id: 7 }, url, frameId: 0, documentId: 'fresh', ...overrides },
        value => { allowed = value.allowed; });
      return allowed;
    },
  };
}

test('the browser grants the first home document from a fresh blank surface a one-use claim', () => {
  const browser = fixture();
  browser.create({ pendingUrl: 'brave://newtab/' });
  browser.commit({ transitionType: 'auto_toplevel' });
  assert.equal(browser.claim({ frameId: 1 }), false);
  assert.equal(browser.claim({ documentId: 'other' }), false);
  assert.equal(browser.claim(), true);
  assert.equal(browser.claim(), false);
});

test('a fresh opener-free typed homepage can be claimed without an observable blank URL', () => {
  const browser = fixture();
  browser.create({ pendingUrl: url });
  browser.commit({ transitionType: 'typed' });
  assert.equal(browser.claim(), true);
});

test('Brave native new-tab start pages can have an opener and hidden initial URLs', () => {
  const browser = fixture();
  browser.create({ openerTabId: 8 });
  browser.commit({ transitionType: 'start_page', transitionQualifiers: [] });
  assert.equal(browser.claim({ documentId: 'different-document' }), false);
  assert.equal(browser.claim(), true);
  assert.equal(browser.claim(), false);
});

test('reload, history/duplicate, later navigation, unknown startup and explicit launches fail closed', () => {
  for (const [created, transition, between] of [
    [{ pendingUrl: 'chrome://newtab/' }, { transitionType: 'reload' }],
    [{ pendingUrl: url }, { transitionType: 'reload' }],
    [{ pendingUrl: 'chrome://newtab/' }, { transitionQualifiers: ['forward_back'] }],
    [{ pendingUrl: url, openerTabId: 8 }, { transitionType: 'typed' }],
    [{ openerTabId: 8 }, { transitionType: 'link' }],
    [{ openerTabId: 8 }, { transitionType: 'start_page', transitionQualifiers: ['from_api'] }],
    [{ openerTabId: 8 }, { transitionType: 'start_page', transitionQualifiers: ['forward_back'] }],
    [{ openerTabId: 8 }, { transitionType: 'start_page' }, b => b.target()],
    [{ openerTabId: 8 }, { transitionType: 'start_page', url: url + '?prompt=keep' }],
    [{ pendingUrl: url }, { transitionType: 'auto_toplevel' }],
    [{ pendingUrl: url }, { transitionType: 'typed' }, b => b.target()],
    [{ pendingUrl: 'chrome://newtab/' }, {}, b => b.commit({ url: 'https://example.org' })],
    [{ pendingUrl: 'chrome://newtab/' }, { url: url + '?fractured-spellcheck=job' }],
    [{ pendingUrl: 'chrome://newtab/' }, {}, b => b.elapse(16000)],
    [{ pendingUrl: 'chrome://newtab/' }, {}, b => b.remove()],
  ]) {
    const browser = fixture();
    browser.create(created);
    between?.(browser);
    browser.commit(transition);
    assert.equal(browser.claim(), false, JSON.stringify({ created, transition }));
  }
  const existing = fixture();
  existing.commit({ transitionType: 'typed' });
  assert.equal(existing.claim(), false);
});
