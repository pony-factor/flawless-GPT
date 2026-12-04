const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const script = readFileSync(path.join(__dirname, '../js/composer/fresh-chat-draft.js'), 'utf8');

function fixture(t, { url = 'https://chatgpt.com/', navigation = 'navigate', markup } = {}) {
  const dom = new JSDOM(markup || '<form><div id="prompt-textarea" contenteditable="true"></div></form>', {
    url, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  window.performance.getEntriesByType = () => [{ type: navigation }];
  window.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 30 }];
  window.__ghrcExtensionContext = { active: () => true, onStop() {} };
  const input = document.querySelector('#prompt-textarea');
  let deletes = 0;
  document.execCommand = command => {
    assert.equal(command, 'delete');
    assert.equal(document.activeElement, input);
    assert.equal(window.getSelection().toString(), input.textContent);
    input.textContent = '';
    input.dispatchEvent(new window.InputEvent('input', { bubbles: true }));
    deletes++;
    return true;
  };
  window.eval(script);
  return { window, document, input, deletes: () => deletes };
}

test('a fresh chat clears a late restore without editing its source conversation', async t => {
  const source = fixture(t, { url: 'https://chatgpt.com/c/original' });
  source.input.textContent = 'Input from the other conversation';
  const fresh = fixture(t);
  fresh.input.textContent = source.input.textContent;
  await Promise.resolve();
  assert.equal(fresh.input.textContent, '');
  assert.equal(fresh.deletes(), 1);
  assert.equal(source.input.textContent, 'Input from the other conversation');
  assert.equal(source.deletes(), 0);
});

test('dispatcher and other intentional composer input remains after a fresh start', async t => {
  const { window, input, deletes } = fixture(t);
  input.textContent = 'A new task';
  input.dispatchEvent(new window.InputEvent('input', { bubbles: true }));
  await Promise.resolve();
  assert.equal(input.textContent, 'A new task');
  assert.equal(deletes(), 0);
});

test('new SPA chats clear stale text and history navigation preserves a draft', async t => {
  const { window, input } = fixture(t, { url: 'https://chatgpt.com/c/original' });
  input.textContent = 'Previous text';
  window.history.pushState(null, '', '/?temporary-chat=true');
  window.dispatchEvent(new window.Event('ghrc:route-change'));
  await Promise.resolve();
  assert.equal(input.textContent, '');
  window.history.replaceState(null, '', '/');
  window.dispatchEvent(new window.PopStateEvent('popstate'));
  window.dispatchEvent(new window.Event('ghrc:route-change'));
  input.textContent = 'Draft restored from history';
  await Promise.resolve();
  assert.equal(input.textContent, 'Draft restored from history');
});

test('reloads, explicit prompt links, and contextual drafts keep their input', async t => {
  const kept = [
    fixture(t, { navigation: 'reload' }),
    fixture(t, { url: 'https://chatgpt.com/?q=Prompt' }),
    fixture(t, { markup: '<form><div data-testid="attachment-chip"></div><textarea id="prompt-textarea"></textarea></form>' }),
  ];
  for (const { input } of kept) {
    if (input instanceof input.ownerDocument.defaultView.HTMLTextAreaElement) input.value = 'Keep this';
    else input.textContent = 'Keep this';
  }
  await Promise.resolve();
  for (const { input } of kept) assert.equal(input.value ?? input.textContent, 'Keep this');
});
