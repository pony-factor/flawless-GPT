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
  let stop;
  t.after(() => { stop?.(); dom.window.close(); });
  const { window } = dom;
  const { document } = window;
  window.performance.getEntriesByType = () => [{ type: navigation }];
  window.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 30 }];
  window.__ghrcExtensionContext = { active: () => true, onStop(callback) { stop = callback; } };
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

test('a restored draft with ProseMirror decorations clears after homepage startup', async t => {
  const { document, input, deletes } = fixture(t);
  document.documentElement.setAttribute('data-ghrc-homepage-booting', '');
  input.innerHTML = '<p><span class="ProseMirror-widget" contenteditable="false"><span contenteditable="false"></span></span>Restored draft</p>';
  await Promise.resolve();
  assert.equal(input.textContent, 'Restored draft');
  document.documentElement.removeAttribute('data-ghrc-homepage-booting');
  await Promise.resolve();
  assert.equal(input.textContent, '');
  assert.equal(deletes(), 1);
});

test('a restored draft with an embedded app remains protected', async t => {
  const { input, deletes } = fixture(t);
  input.innerHTML = '<p><span contenteditable="false" app-mention-path="app://first-app">First app</span>Draft</p>';
  await Promise.resolve();
  assert.equal(input.textContent, 'First appDraft');
  assert.equal(deletes(), 0);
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

test('known stale synthetic input is cleared, but an intentional identical insert is preserved', async t => {
  for (const deliberate of [false, true]) {
    const { window, input, deletes } = fixture(t, { url: 'https://chatgpt.com/c/original' });
    input.textContent = 'Previous draft';
    await Promise.resolve();
    window.history.pushState(null, '', '/');
    window.dispatchEvent(new window.Event('ghrc:route-change'));
    input.dispatchEvent(new window.InputEvent('input', {
      bubbles: true, ...(deliberate ? { inputType: 'insertText', data: 'Previous draft' } : {}),
    }));
    await Promise.resolve();
    assert.equal(input.textContent, deliberate ? 'Previous draft' : '');
    assert.equal(deletes(), deliberate ? 0 : 1);
  }
});

test('project landing clears a draft but project conversation and prompt links do not', async t => {
  for (const [url, clear] of [
    ['https://chatgpt.com/g/g-p-test/project', true],
    ['https://chatgpt.com/g/g-p-test/c/existing', false],
    ['https://chatgpt.com/g/g-p-test/project?prompt=Keep', false],
  ]) {
    const { input, deletes } = fixture(t, { url });
    input.textContent = 'Restored text';
    await Promise.resolve();
    assert.equal(input.textContent, clear ? '' : 'Restored text');
    assert.equal(deletes(), clear ? 1 : 0);
  }
});

test('textarea restores without DOM mutations are detected by the startup poll', async t => {
  const { input, window } = fixture(t, { markup: '<form><textarea id="prompt-textarea"></textarea></form>' });
  input.value = 'Silently restored';
  await new Promise(resolve => window.setTimeout(resolve, 250));
  assert.equal(input.value, '');
  input.value = 'Intentional';
  input.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  await new Promise(resolve => window.setTimeout(resolve, 250));
  assert.equal(input.value, 'Intentional');
});

test('multiple visible editors are never cleared', async t => {
  const { input, deletes } = fixture(t, {
    markup: '<form><div id="prompt-textarea" contenteditable="true"></div><div data-composer-markdown contenteditable="true"></div></form>',
  });
  input.textContent = 'Keep ambiguous draft';
  await Promise.resolve();
  assert.equal(input.textContent, 'Keep ambiguous draft');
  assert.equal(deletes(), 0);
});

const copiedSpellcheckDraft = '<p><span contenteditable="false" app-mention-path="app://plugin_43d792ea86848191ab2ffc62c8fcd3c7">Spellcheck Only</span></p>'
  + '<p>Spellcheck this GitHub issue or pull request draft.</p><p>Input JSON: {"title":"Example","body":"Example"}</p>';

test('a new browser tab clears a silently restored generated Spellcheck draft', async t => {
  const { input, deletes } = fixture(t);
  input.innerHTML = copiedSpellcheckDraft;
  await Promise.resolve();
  assert.equal(input.textContent, '');
  assert.equal(deletes(), 1);
});

test('an approved Spellcheck launch or intentional edit keeps its draft', async t => {
  const cases = [
    fixture(t, { url: 'https://chatgpt.com/?fractured-spellcheck=job' }),
    fixture(t, { navigation: 'reload' }),
    fixture(t),
  ];
  const { input: edited, window: editedWindow } = cases.at(-1);
  edited.dispatchEvent(new editedWindow.InputEvent('beforeinput', {
    bubbles: true, inputType: 'insertText', data: 'Intentional',
  }));
  for (const { input, deletes } of cases) {
    input.innerHTML = copiedSpellcheckDraft;
    await Promise.resolve();
    assert.match(input.textContent, /Input JSON/);
    assert.equal(deletes(), 0);
  }
});
