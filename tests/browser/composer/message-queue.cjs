// Run with Playwright available: node --test tests/browser/composer/message-queue.cjs
// Uses an isolated browser and a local ChatGPT fixture; never sends real messages.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const source = fs.readFileSync(path.join(__dirname, '../../../js/composer/message-queue.js'), 'utf8');
const clipboardSource = fs.readFileSync(path.join(__dirname, '../../../js/composer/clipboard-send.js'), 'utf8');
const queueCss = fs.readFileSync(path.join(__dirname, '../../../css/composer/message-queue.css'), 'utf8');
const hatCss = fs.readFileSync(path.join(__dirname, '../../../css/composer/top-hat-send-button.css'), 'utf8');
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: true,
  });
});
after(async () => { await browser?.close(); });

async function fixture({ active = false, voice = false, editable = true, stored = {}, route = '/c/test', liveMarkup = false, clipboard = false, searches = false, delayQueueStorage = false, queueButton = true, preserveScroll = false, loadingHistory = false } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://queue.test/**', r => r.fulfill({ contentType: 'text/html', body: `
    <style>body {font-family: sans-serif; margin: 30px} form {display:flex;gap:8px} [contenteditable],textarea {width:400px;min-height:50px} button {min-width:32px;min-height:32px}</style>
    <main id="turns"></main><div><form>
    ${editable ? '<div data-composer-markdown contenteditable="true" role="textbox"><p><br class="ProseMirror-trailingBreak"></p></div>' : '<textarea id="prompt-textarea"></textarea>'}
    <button id="composer-submit-button" type="button"><svg viewBox="0 0 24 24"><rect width="10" height="10"/></svg></button>
    </form></div>` }));
  await page.goto(`https://queue.test${route}`);
  await page.evaluate(({ active, voice, stored, liveMarkup, clipboard, delayQueueStorage, queueButton, loadingHistory }) => {
    window.liveMarkup = liveMarkup;
    if (liveMarkup) document.documentElement.setAttribute('data-theme', 'dark');
    window.sent = [];
    window.rejectSend = false;
    window.stops = 0;
    window.deferStop = false;
    window.storage = { ...structuredClone(stored), showClipboardSendButton: clipboard, showMessageQueueButton: queueButton };
    window.chrome = { runtime: { id: "fixture" }, storage: { local: {
      async get(defaults) {
        if (delayQueueStorage && !window.queueStorageReleased && "queuedChatMessages" in defaults) await new Promise(resolve => {
          window.resolveQueueStorage = () => { window.queueStorageReleased = true; resolve(); };
        });
        return { ...defaults, ...structuredClone(window.storage) };
      },
      async set(values) {
        if (window.delayQueueSave && "queuedChatMessages" in values) await new Promise(resolve => { window.resolveQueueSave = resolve; });
        if (window.rejectQueueSave && "queuedChatMessages" in values) throw new Error('Queue storage unavailable');
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          if (JSON.stringify(window.storage[key]) !== JSON.stringify(value))
            changes[key] = { oldValue: window.storage[key], newValue: structuredClone(value) };
          window.storage[key] = structuredClone(value);
        }
        for (const listener of window.storageListeners) listener(changes, 'local');
      },
    }, onChanged: { addListener(fn) { window.storageListeners.push(fn); } } } };
    window.storageListeners = [];
    window.editor = document.querySelector('[contenteditable],textarea');
    window.button = document.getElementById('composer-submit-button');
    window.read = () => {
      if (editor.tagName === 'TEXTAREA') return editor.value;
      const paragraphs = [...editor.children];
      return paragraphs.length && paragraphs.every(e => e.tagName === 'P')
        ? paragraphs.map(e => e.textContent).join('\n') : editor.innerText;
    };
    window.clear = () => {
      if (editor.tagName === 'TEXTAREA') editor.value = '';
      else editor.innerHTML = '<p><br class="ProseMirror-trailingBreak"></p>';
    };
    window.addTurn = (role, complete = false) => {
      if (window.liveMarkup) {
        let group;
        if (role === 'user') {
          group = document.createElement('div');
          group.className = 'group flex flex-col';
          group.dataset.fixtureTurn = document.querySelectorAll('[data-fixture-turn]').length;
          document.getElementById('turns').append(group);
        } else group = document.querySelector('[data-fixture-turn]:last-child');
        const content = document.createElement('div');
        content.setAttribute('data-content-search-unit-key', `fallback-turn-${group.dataset.fixtureTurn}:${role === 'user' ? 0 : 1}:${role}`);
        if (role === 'user') content.innerHTML = '<button aria-label="Copy message">Copy user</button>';
        group.append(content);
        if (complete) group.insertAdjacentHTML('beforeend', '<div class="turn-action-controls"><button aria-label="Copy">Copy assistant</button></div>');
        return;
      }
      const article = document.createElement('article');
      article.dataset.testid = `conversation-turn-${document.querySelectorAll('article').length}`;
      article.innerHTML = `<div data-message-author-role="${role}"></div>`;
      if (complete) article.innerHTML += '<button data-testid="copy-turn-action-button">Copy</button>';
      document.getElementById('turns').append(article);
    };
    window.active = active;
    window.voice = voice;
    window.update = () => {
      button.dataset.testid = window.active ? 'stop-button' : (window.voice && !read().trim() ? 'voice-button' : 'send-button');
      button.setAttribute('aria-label', window.active ? 'Stop generating' : (window.voice && !read().trim() ? 'Start Voice' : 'Send prompt'));
      button.disabled = !window.active && !window.voice && !read().trim();
      if (window.liveMarkup) {
        button.removeAttribute('data-testid');
        button.removeAttribute('id');
        button.setAttribute('aria-label', window.active ? 'Stop' : (window.voice && !read().trim() ? 'Start Voice' : 'Send'));
      }
    };
    window.finish = () => {
      const assistants = document.querySelectorAll('[data-message-author-role="assistant"], [data-content-search-unit-key$=":assistant"]');
      assistants[assistants.length - 1]?.parentElement.insertAdjacentHTML('beforeend', window.liveMarkup
        ? '<div class="turn-action-controls"><button aria-label="Copy">Copy assistant</button></div>'
        : '<button data-testid="copy-turn-action-button">Copy</button>');
      window.active = false;
      update();
    };
    editor.addEventListener('input', update);
    editor.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.defaultPrevented) {
        event.preventDefault();
        if (!button.disabled && !window.active) button.click();
      }
    });
    button.addEventListener('click', () => {
      if (window.active) { window.stops++; if (!window.deferStop) window.finish(); return; }
      if (window.rejectSend || !read().trim()) return;
      sent.push(read().trim());
      addTurn('user'); addTurn('assistant');
      clear(); window.active = true; update();
    });
    if (active) { addTurn('user'); addTurn('assistant'); }
    else if (location.pathname.startsWith('/c/') && !loadingHistory) {
      addTurn('user'); addTurn('assistant', true);
    }
    update();
  }, { active, voice, stored, liveMarkup, clipboard, delayQueueStorage, queueButton, loadingHistory });
  await page.addStyleTag({ content: queueCss + hatCss });
  if (searches) await page.evaluate(() => {
    const search = document.createElement('button');
    search.type = 'submit';
    search.className = 'ghrc-wooten-link-submit';
    search.setAttribute('aria-label', 'Search WootenLink');
    document.querySelector('form').prepend(search);
  });
  await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, "../../../js/core/extension-context.js"), "utf8") });
  if (clipboard) await page.addScriptTag({ content: clipboardSource });
  if (preserveScroll) {
    await page.evaluate(() => { storage.preserveScrollPositionOnSend = true; });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/composer/preserve-scroll-on-send.js'), 'utf8') });
  }
  await page.addScriptTag({ content: source });
  if (!delayQueueStorage && queueButton && !route.startsWith('/dots/')) await page.locator('#ghrc-message-queue-button').waitFor();
  else if (!delayQueueStorage) await page.waitForFunction(() => window.storageListeners.length > 0);
  page.errors = errors;
  return page;
}

test('Dot uses native Enter and Send, including after in-page navigation', async () => {
  const page = await fixture({ route: '/dots/test' });
  try {
    const editor = page.getByRole('textbox');
    const send = page.locator('#composer-submit-button');
    const queueButton = page.locator('#ghrc-message-queue-button');
    await page.evaluate(() => {
      document.querySelector('[role=textbox]').addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          document.querySelector('#composer-submit-button').click();
        }
      });
    });
    await editor.fill('Native Enter');
    await editor.press('Enter');
    assert.deepEqual(await page.evaluate(() => sent), ['Native Enter']);
    assert.equal(await queueButton.count(), 0);
    await page.evaluate(() => {
      finish();
      history.pushState({}, '', '/c/test');
    });
    await queueButton.waitFor();
    await page.evaluate(() => history.pushState({}, '', '/dots/test'));
    await editor.fill('Native click');
    await queueButton.waitFor({ state: 'detached' });
    await send.click();
    assert.deepEqual(await page.evaluate(() => sent), ['Native Enter', 'Native click']);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('PR request sends from an empty composer in a saved chat', async () => {
  const p = await fixture();
  try {
    await p.waitForFunction(() => window.__ghrcMessageQueue.getPrComposerDraft()?.text === '');
    assert.equal(await p.evaluate(() => {
      const queue = window.__ghrcMessageQueue;
      return queue.sendPrComposerPrompt(queue.getPrComposerDraft(), 'Use this conversation as my PR request.');
    }), true);
    assert.deepEqual(await p.evaluate(() => window.sent), ['Use this conversation as my PR request.']);
  } finally {
    await p.close();
  }
});

test('queue height tracks the viewport and scrolling preserves editors', async () => {
  const queued = Array.from({ length: 14 }, (_, index) => ({
    id: `viewport-item-${index}`,
    text: `Queued message ${index}: ${'long text '.repeat(5)}`,
    createdAt: index + 1,
  }));
  const p = await fixture({
    active: true,
    stored: {
      messageQueueMaxHeightPercent: 45,
      queuedChatMessages: { 'conversation:test': queued },
    },
  });
  await p.setViewportSize({ width: 820, height: 600 });
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-message-queue-item').length === 14);

  const initial = await p.evaluate(() => {
    const panel = document.getElementById('ghrc-message-queue');
    return {
      height: panel.getBoundingClientRect().height,
      maxHeight: getComputedStyle(panel).maxHeight,
      canScroll: panel.scrollHeight > panel.clientHeight,
      rowCount: panel.querySelectorAll('.ghrc-message-queue-item').length,
    };
  });
  assert.ok(initial.height <= 271, 'queue must not exceed 45% of viewport height');
  assert.equal(initial.maxHeight, '270px');
  assert.equal(initial.canScroll, true);
  assert.equal(initial.rowCount, 14);

  await p.evaluate(() => {
    const first = document.querySelector('.ghrc-message-queue-editor');
    window.firstQueueEditor = first;
    first.focus();
    first.setSelectionRange(5, 5);
  });
  await p.evaluate(async () => chrome.storage.local.set({ messageQueueMaxHeightPercent: 25 }));
  await p.waitForFunction(() =>
    document.getElementById('ghrc-message-queue')?.style.getPropertyValue('--ghrc-queue-max-height') === '25dvh');
  const changed = await p.evaluate(() => {
    const panel = document.getElementById('ghrc-message-queue');
    panel.scrollTop = 100;
    return {
      height: panel.getBoundingClientRect().height,
      maxHeight: getComputedStyle(panel).maxHeight,
      scrollTop: panel.scrollTop,
      sameEditor: panel.querySelector('.ghrc-message-queue-editor') === window.firstQueueEditor,
      focused: document.activeElement === window.firstQueueEditor,
      selectionStart: window.firstQueueEditor.selectionStart,
    };
  });
  assert.ok(changed.height <= 151, 'queue must honor updated 25% limit');
  assert.equal(changed.maxHeight, '150px');
  assert.ok(changed.scrollTop > 0, 'entire queue must scroll');
  assert.equal(changed.sameEditor, true);
  assert.equal(changed.focused, true);
  assert.equal(changed.selectionStart, 5);

  await p.setViewportSize({ width: 820, height: 400 });
  const resizedHeight = await p.locator('#ghrc-message-queue').evaluate(element => element.getBoundingClientRect().height);
  assert.ok(resizedHeight <= 101, 'queue cap must follow viewport resizing');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queue stays inside the composer and viewport as the chat column narrows', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Keep this queued draft visible in a compact window');
  await p.evaluate(() => {
    const form = document.querySelector('form');
    const host = form.parentElement;
    host.style.width = 'min(100%, 610px)';
    host.style.marginLeft = 'auto';
    form.style.width = '100%';
    const composer = form.querySelector('[data-composer-markdown]');
    composer.style.minWidth = '0';
    composer.style.flex = '1';
  });

  for (const width of [850, 540, 390, 320, 820]) {
    await p.setViewportSize({ width, height: 700 });
    await p.waitForFunction(() => {
      const panel = document.getElementById('ghrc-message-queue');
      if (!panel) return false;
      const bounds = panel.getBoundingClientRect();
      const parent = panel.parentElement.getBoundingClientRect();
      const form = document.querySelector('form').getBoundingClientRect();
      return bounds.left >= Math.max(14, parent.left) - 1
        && bounds.right <= Math.min(window.innerWidth - 14, parent.right, form.right) + 1;
    });
    const layout = await p.evaluate(() => {
      const panel = document.getElementById('ghrc-message-queue');
      const bounds = panel.getBoundingClientRect();
      const controls = panel.querySelector('.ghrc-message-queue-controls').getBoundingClientRect();
      const editor = panel.querySelector('.ghrc-message-queue-editor').getBoundingClientRect();
      return {
        width: bounds.width,
        controlsRight: controls.right,
        panelRight: bounds.right,
        editorRight: editor.right,
        controlsTop: controls.top,
        editorBottom: editor.bottom,
      };
    });
    assert.ok(layout.width > 0, `panel collapsed at ${width}px`);
    assert.ok(layout.controlsRight <= layout.panelRight + 1, `controls clipped at ${width}px`);
    assert.ok(layout.editorRight <= layout.panelRight + 1, `editor clipped at ${width}px`);
    if (layout.width <= 480) {
      assert.ok(layout.controlsTop >= layout.editorBottom - 1, `controls did not wrap at ${width}px`);
    }
  }
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('generating dots keep Enter in the queue when the native Stop control is stale', async () => {
  const p = await fixture({ active: true });
  await p.locator('[data-composer-markdown]').fill('Queue while the dots are active');
  await p.evaluate(() => {
    button.dataset.testid = 'send-button';
    button.setAttribute('aria-label', 'Send prompt');
    const turn = document.querySelector('[data-testid^="conversation-turn-"]:last-child');
    turn.insertAdjacentHTML('beforeend', '<div role="status"><span>•••</span></div>');
  });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.locator('.ghrc-message-queue-editor').waitFor();
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Queue while the dots are active');
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => stops), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const pending of ['generation', 'image-load']) test(`image-only reply advances the queue after ${pending} finishes`, async () => {
  const p = await fixture({ active: true, liveMarkup: true });
  await p.evaluate(async pending => {
    document.querySelector('[data-content-search-unit-key$=":assistant"]').remove();
    const group = document.querySelector('[data-fixture-turn]');
    group.insertAdjacentHTML('beforeend', '<div data-testid="generated-image-gallery"><button data-testid="generated-image-preview"><img></button></div>');
    window.loadImage = async () => {
      const image = document.querySelector('[data-testid="generated-image-preview"] img');
      image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=';
      await image.decode();
    };
    if (pending === 'generation') await loadImage();
    else { window.active = false; update(); }
  }, pending);
  await enqueue(p, 'After the image');
  await p.waitForTimeout(2000);
  assert.equal(await p.evaluate(() => sent.length), 0);
  await p.evaluate(async pending => {
    if (pending === 'generation') { window.active = false; update(); }
    else await loadImage();
  }, pending);
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['After the image']);
  await p.waitForFunction(() => !document.querySelector('.ghrc-message-queue-editor'));
  assert.deepEqual(p.errors, []);
  await p.close();
});
async function enqueue(page, text, enter = false) {
  const count = await page.locator('.ghrc-message-queue-editor').count();
  const editor = page.locator('[data-composer-markdown],#prompt-textarea');
  await editor.fill(text);
  if (enter) await editor.press('Enter');
  else await page.locator('#ghrc-message-queue-button').click();
  await page.waitForFunction(n => document.querySelectorAll('.ghrc-message-queue-editor').length === n + 1, count);
  await page.waitForFunction(() => !read().trim());
}
async function sentCount(page, count) {
  await page.waitForFunction(n => sent.length === n, count, { timeout: 10000 });
}

for (const liveMarkup of [false, true]) {
  for (const assistantRole of [false, true]) test(`queue resumes after stopped thinking (${liveMarkup ? 'grouped' : 'article'}, assistant role=${assistantRole})`, async () => {
    const p = await fixture({ active: true, liveMarkup });
    await enqueue(p, 'Continue after cancellation');
    await p.locator('[data-composer-markdown]').fill('Keep my draft');
    await p.evaluate(assistantRole => {
      const assistant = document.querySelector('[data-message-author-role="assistant"], [data-content-search-unit-key$=":assistant"]');
      const turn = assistant.parentElement;
      if (!assistantRole) assistant.remove();
      turn.insertAdjacentHTML('beforeend', '<button aria-label="Stopped thinking">Stopped thinking</button>');
    }, assistantRole);
    // The marker cannot override a native Stop control while work is active.
    await p.waitForTimeout(1800);
    assert.deepEqual(await p.evaluate(() => sent), []);
    await p.evaluate(() => { window.active = false; update(); });
    await sentCount(p, 1);
    await p.waitForFunction(() => read() === 'Keep my draft' && !document.querySelector('.ghrc-message-queue-editor'));
    assert.deepEqual(await p.evaluate(() => sent), ['Continue after cancellation']);
    assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('old, hidden, and side-panel stopped-thinking controls cannot release a newer unanswered turn', async () => {
  const p = await fixture({ liveMarkup: true });
  await p.evaluate(() => {
    document.getElementById('turns').setAttribute('aria-label', 'Conversation');
    addTurn('user'); addTurn('assistant');
    document.querySelector('[data-fixture-turn]').insertAdjacentHTML('beforeend', '<button>Stopped thinking</button>');
    addTurn('user');
    document.querySelector('[data-fixture-turn]:last-child').insertAdjacentHTML('beforeend', '<button hidden>Stopped thinking</button>');
    document.body.insertAdjacentHTML('beforeend', '<aside><button>Stopped thinking</button></aside>');
  });
  await enqueue(p, 'Wait for the current reply');
  await p.waitForTimeout(2000);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.evaluate(() => addTurn('assistant', true));
  await sentCount(p, 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const liveMarkup of [false, true]) test(`queue follows the latest reply after unanswered earlier messages (${liveMarkup ? 'grouped' : 'article'} turns)`, async () => {
  const p = await fixture({ liveMarkup });
  await p.evaluate(() => {
    addTurn('user');
    addTurn('user');
    addTurn('assistant', true);
  });
  await enqueue(p, 'Continue after the completed reply');
  await sentCount(p, 1);
  await p.waitForFunction(() => !document.querySelector('.ghrc-message-queue-editor') && !read().trim());
  await p.evaluate(() => finish());
  await p.evaluate(() => addTurn('user'));
  await enqueue(p, 'Wait for the newest reply');
  await p.waitForTimeout(2000);
  assert.equal(await p.evaluate(() => sent.length), 1);
  await p.evaluate(() => addTurn('assistant', true));
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Continue after the completed reply', 'Wait for the newest reply']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queue follows the visible conversation when a hidden conversation precedes it', async () => {
  const p = await fixture({ active: true, liveMarkup: true });
  try {
    await p.evaluate(() => {
      const turns = document.getElementById('turns');
      turns.setAttribute('aria-label', 'Conversation');
      turns.insertAdjacentHTML('beforebegin', '<div hidden aria-label="Conversation"></div>');
    });
    await enqueue(p, 'Follow the visible reply');
    await p.evaluate(() => finish());
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sent), ['Follow the visible reply']);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('dispatcher reads receipts and merge confirmations from the populated conversation', async () => {
  const p = await fixture({ liveMarkup: true });
  try {
    const receipt = 'DISPATCH_RECEIVED task-nonce';
    const confirmation = `MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27 ${'a'.repeat(40)}`;
    await p.evaluate(({ receipt, confirmation }) => {
      const turns = document.getElementById('turns');
      turns.setAttribute('aria-label', 'Conversation');
      turns.setAttribute('data-app-action-timeline-scroll', '');
      turns.insertAdjacentHTML('beforebegin', '<div aria-label="Conversation" data-app-action-timeline-scroll><div>Empty pane</div></div>');
      const assistant = turns.querySelector('[data-content-search-unit-key$=":assistant"]');
      for (const line of [receipt, confirmation]) {
        const paragraph = document.createElement('p');
        paragraph.textContent = line;
        assistant.append(paragraph);
      }
      chrome.runtime.onMessage = { addListener() {}, removeListener() {} };
      chrome.runtime.sendMessage = async () => {};
    }, { receipt, confirmation });
    await p.addScriptTag({ path: path.join(__dirname, '../../../js/composer/chat-dispatcher.js') });
    const result = await p.evaluate(() => {
      const { known, assistantComplete, latestUserAnswered, confirmationText } = __ghrcChatDispatcherAdapter.snapshot();
      return { known, assistantComplete, latestUserAnswered, lines: confirmationText.split(/\n+/) };
    });
    assert.deepEqual(result, { known: true, assistantComplete: true, latestUserAnswered: true, lines: [receipt, confirmation] });
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('standalone queue button is opt-in and follows setting changes', async () => {
  const p = await fixture({ queueButton: false });
  assert.equal(await p.locator('#ghrc-message-queue-button').count(), 0);
  await p.evaluate(() => chrome.storage.local.set({ showMessageQueueButton: true }));
  await p.locator('#ghrc-message-queue-button').waitFor();
  await p.evaluate(() => chrome.storage.local.set({ showMessageQueueButton: false }));
  await p.waitForFunction(() => !document.getElementById('ghrc-message-queue-button'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('inline message edits with app mentions stay outside the queue and clipboard composer', async () => {
  const p = await fixture({ active: true, clipboard: true });
  await p.locator('#ghrc-clipboard-send-button').waitFor();
  await p.evaluate(() => {
    const editForm = document.createElement('form');
    editForm.id = 'inline-edit-form';
    editForm.innerHTML = `
      <div id="inline-edit" data-composer-markdown contenteditable="true" role="textbox">
        <p>Edited with <span app-mention-name="Plugin" app-mention-display-name="Plugin" app-mention-path="app://plugin" contenteditable="false">Plugin</span></p>
      </div>
      <button id="inline-edit-send" type="submit" aria-label="Send edit">Send edit</button>
    `;
    document.getElementById('turns').prepend(editForm);
    window.inlineEditSubmits = 0;
    editForm.addEventListener('submit', event => {
      event.preventDefault();
      window.inlineEditSubmits++;
    });
    editForm.querySelector('#inline-edit').addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.defaultPrevented) {
        event.preventDefault();
        editForm.requestSubmit();
      }
    });
  });

  await p.waitForFunction(() => document.getElementById('ghrc-message-queue-button')?.closest('form') !== document.getElementById('inline-edit-form'));
  await p.waitForTimeout(200);
  assert.equal(await p.locator('#inline-edit-form [id^="ghrc-"]').count(), 0);
  await p.evaluate(() => {
    window.editMoves = 0;
    new MutationObserver(records => { window.editMoves += records.length; })
      .observe(document.body, { childList: true, subtree: true });
  });
  await p.waitForTimeout(400);
  assert.equal(await p.evaluate(() => editMoves), 0);
  await p.locator('#inline-edit').press('Enter');

  assert.equal(await p.evaluate(() => window.inlineEditSubmits), 1);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  assert.equal(await p.evaluate(() => document.getElementById('ghrc-message-queue-button')?.closest('form')?.id || ''), '');
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const menuMarkup of [
  '<div data-mention-list-scroll-area><button type="button" data-list-navigation-item="true">Deep research</button></div>',
  '<div id="plugin-options" role="listbox"><div id="plugin-option" role="option">Deep research</div></div>',
]) {
  test(`busy Enter selects a partial plugin mention instead of queueing (${menuMarkup.includes('scroll-area') ? 'native portal' : 'ARIA autocomplete'})`, async () => {
    const p = await fixture({ active: true });
    await p.locator('[data-composer-markdown]').fill('@deep-re');
    await p.evaluate(markup => {
      const popup = document.createElement('section');
      popup.id = 'autocomplete-fixture';
      popup.innerHTML = markup;
      document.body.append(popup);
      if (popup.querySelector('[role="listbox"]')) {
        editor.setAttribute('aria-expanded', 'true');
        editor.setAttribute('aria-controls', 'plugin-options');
        editor.setAttribute('aria-activedescendant', 'plugin-option');
      }
      window.pluginSelections = 0;
      // Model the native document capture handler, before composer send handlers.
      document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !popup.isConnected) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        window.pluginSelections++;
        editor.textContent = 'Deep research';
        popup.remove();
        editor.removeAttribute('aria-expanded');
        editor.removeAttribute('aria-controls');
        editor.removeAttribute('aria-activedescendant');
      }, true);
    }, menuMarkup);
    await p.locator('[data-composer-markdown]').press('Enter');
    assert.equal(await p.evaluate(() => window.pluginSelections), 1);
    assert.equal(await p.locator('[data-composer-markdown]').innerText(), 'Deep research');
    assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
    assert.equal(await p.evaluate(() => window.stops), 0);
    assert.equal(await p.evaluate(() => window.sent.length), 0);
    // Once autocomplete closes, the next Enter follows the usual queue behavior.
    await enqueue(p, 'Research this topic', true);
    assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 1);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('hidden or inert autocomplete does not swallow a normal busy Enter', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div data-mention-list-scroll-area style="display:none"><button>Deep research</button></div><div data-mention-list-scroll-area inert><button>Deep research</button></div>');
  });
  await enqueue(p, 'Queue normally', true);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const route of ['/', '/?temporary-chat=true', '/c/test']) {
  test(`busy Enter queues before a host document capture handler on ${route}`, async () => {
    const p = await fixture({ active: true, route });
    await p.evaluate(() => {
      document.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.defaultPrevented) button.click();
      }, true);
    });
    await enqueue(p, 'Keep generating; queue this', true);
    assert.equal(await p.evaluate(() => stops), 0);
    assert.deepEqual(await p.evaluate(() => sent), []);
    assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Keep generating; queue this');
    await p.close();
  });
}

test('busy Enter waits for initial storage and suppresses repeated Enter', async () => {
  const p = await fixture({ active: true, route: '/', delayQueueStorage: true });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('Wait for storage');
  await editor.press('Enter');
  await editor.press('Enter');
  assert.equal(await editor.innerText(), 'Wait for storage');
  assert.equal(await p.evaluate(() => stops), 0);
  await p.evaluate(() => resolveQueueStorage());
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-message-queue-editor').length === 1);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Wait for storage');
  await p.waitForFunction(() => !read().trim());
  await p.close();
});

test('queue save preserves a draft edited while storage is pending', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => { window.delayQueueSave = true; });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('Save this');
  await editor.press('Enter');
  await p.waitForFunction(() => typeof resolveQueueSave === 'function');
  assert.equal(await editor.innerText(), 'Save this');
  await editor.fill('My next draft');
  await p.evaluate(() => { window.delayQueueSave = false; resolveQueueSave(); });
  await p.waitForTimeout(100);
  assert.equal(await editor.innerText(), 'My next draft');
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Save this');
  await p.close();
});

test('failed queue storage keeps the draft and allows a single retry', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => { window.rejectQueueSave = true; });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('Retry this');
  await editor.press('Enter');
  await p.waitForTimeout(100);
  assert.equal(await editor.innerText(), 'Retry this');
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  await p.evaluate(() => { window.rejectQueueSave = false; });
  await editor.press('Enter');
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-message-queue-editor').length === 1);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Retry this');
  assert.equal(await p.evaluate(() => stops), 0);
  await p.close();
});

test('distinct Enter requests save in FIFO order while the first save is pending', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => { window.delayQueueSave = true; });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('First pending message');
  await editor.press('Enter');
  await p.waitForFunction(() => typeof resolveQueueSave === 'function');
  await editor.fill('Second pending message');
  await editor.press('Enter');
  await p.evaluate(() => { window.delayQueueSave = false; resolveQueueSave(); });
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-message-queue-editor').length === 2 && !read().trim());
  assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(items => items.map(item => item.value)), ['First pending message', 'Second pending message']);
  assert.equal(await p.evaluate(() => stops), 0);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.close();
});

for (const route of ['/', '/?temporary-chat=true']) test(`Enter during delayed native submission queues without sending another message on ${route}`, async () => {
  const p = await fixture({ route });
  await p.evaluate(() => {
    window.delayedNativeSends = 0;
    document.addEventListener('click', event => {
      if (event.target === button && !event.defaultPrevented) {
        event.preventDefault(); event.stopImmediatePropagation();
        window.delayedNativeSends++;
        clear(); update();
      }
    }, true);
  });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('First native message');
  await editor.press('Enter');
  await enqueue(p, 'Second message', true);
  await p.waitForTimeout(2000);
  assert.equal(await p.evaluate(() => delayedNativeSends), 1);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Second message');
  await p.close();
});

test('empty disabled send button does not deadlock; FIFO waits for complete responses', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'First\nsecond line', true);
  await enqueue(p, 'Second', true);
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  // Thinking-to-answer gap: stop disappears before completion actions arrive.
  await p.evaluate(() => { window.active = false; update(); });
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['First\nsecond line']);
  await p.waitForTimeout(1800);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 1);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  await p.waitForFunction(() => !document.getElementById('ghrc-message-queue'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queue advances after a completed reply to an attachment-only prompt with mixed turn markers', async () => {
  const p = await fixture({ active: true, liveMarkup: true });
  await p.evaluate(() => {
    const user = document.querySelector('[data-content-search-unit-key$=":user"]');
    user.setAttribute('data-chatgpt-search-unit-key', user.getAttribute('data-content-search-unit-key'));
    user.removeAttribute('data-content-search-unit-key');
    user.innerHTML = '<button aria-label="Pasted text attachment">Pasted text attachment</button>';
    window.active = false;
    update();
  });
  await enqueue(p, 'After the attachment');
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['After the attachment']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('Stop queue preserves messages across reload; Resume sends them', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Saved');
  await p.getByRole('button', { name: 'Wait', exact: true }).click();
  await p.evaluate(() => finish());
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  const stored = await p.evaluate(() => window.storage);
  const restored = await fixture({ stored });
  await restored.getByRole('button', { name: 'Resume', exact: true }).waitFor();
  await restored.waitForTimeout(1800);
  assert.deepEqual(await restored.evaluate(() => sent), []);
  await restored.getByRole('button', { name: 'Resume', exact: true }).click();
  await sentCount(restored, 1);
  assert.deepEqual(await restored.evaluate(() => sent), ['Saved']);
  await p.close(); await restored.close();
});

test('queue delivers completed follow-ups when a visible tab stops rendering frames', async () => {
  const p = await fixture({ active: true });
  try {
    const longPrompt = 'A long queued follow-up.\n'.repeat(350).trim();
    await enqueue(p, longPrompt, true);
    await enqueue(p, 'Second follow-up', true);
    await p.locator('[data-composer-markdown]').fill('Unsent draft');
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: false });
      window.requestAnimationFrame = () => 1;
      finish();
    });
    await p.waitForFunction(() => sent.length === 1, null, { polling: 100, timeout: 5000 });
    assert.deepEqual(await p.evaluate(() => sent), [longPrompt]);
    assert.equal(await p.evaluate(() => stops), 0);
    await p.evaluate(() => finish());
    await p.waitForFunction(() => sent.length === 2 && read() === 'Unsent draft'
      && !document.getElementById('ghrc-message-queue'), null, { polling: 100, timeout: 5000 });
    assert.deepEqual(await p.evaluate(() => sent), [longPrompt, 'Second follow-up']);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('ArrowUp from an empty composer edits the lowest-priority queued message', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'First priority');
  await enqueue(p, 'Lowest priority');

  const composer = p.locator('[data-composer-markdown]');
  await composer.focus();
  await composer.press('ArrowUp');

  const queued = p.locator('.ghrc-message-queue-editor');
  assert.equal(await queued.nth(1).evaluate(el => document.activeElement === el), true);
  await p.keyboard.type(' updated');
  assert.deepEqual(await queued.evaluateAll(editors => editors.map(editor => editor.value)), [
    'First priority',
    'Lowest priority updated',
  ]);

  await composer.fill('Draft stays in the composer');
  await composer.press('ArrowUp');
  assert.equal(await composer.evaluate(el => document.activeElement === el), true);
  assert.equal(await composer.innerText(), 'Draft stays in the composer');
  assert.equal(await queued.nth(1).inputValue(), 'Lowest priority updated');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('clearing a queued composer does not steal focus from a queued message editor', async () => {
  const p = await fixture({ active: true });
  try {
    await enqueue(p, 'First priority');
    await p.evaluate(() => {
      const composer = document.querySelector('[data-composer-markdown]');
      const onClear = () => {
        if (read().trim() || document.querySelectorAll('.ghrc-message-queue-editor').length !== 2) return;
        composer.removeEventListener('input', onClear);
        composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        window.focusedDuringClear = document.activeElement === document.querySelectorAll('.ghrc-message-queue-editor')[1];
      };
      composer.addEventListener('input', onClear);
    });
    await enqueue(p, 'Lowest priority');
    await p.waitForFunction(() => window.focusedDuringClear === true);
    // The contenteditable clear awaits a 40 ms native-editor settle delay.
    await p.waitForTimeout(100);
    const queued = p.locator('.ghrc-message-queue-editor').nth(1);
    assert.equal(await queued.evaluate(el => document.activeElement === el), true);
    await p.keyboard.type(' updated');
    assert.equal(await queued.inputValue(), 'Lowest priority updated');
    // The empty ProseMirror paragraph retains a visual trailing line break.
    assert.equal(await p.evaluate(() => read()), '');
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('edit, reorder, and remove preserve FIFO while Send bypasses the queue', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'First'); await enqueue(p, 'Second'); await enqueue(p, 'Remove');
  await p.locator('.ghrc-message-queue-editor').nth(1).fill('Edited');
  await p.getByRole('button', { name: 'Move queued message earlier', exact: true }).nth(1).click();
  await p.getByRole('button', { name: 'Remove queued message', exact: true }).nth(2).click();
  await p.evaluate(() => finish());
  await p.locator('[data-composer-markdown]').fill('Third');
  await p.locator('#composer-submit-button').click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Third']);
  assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(es => es.map(e => e.value)), ['Edited', 'First']);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Third', 'Edited']);
  await p.close();
});

test('queued prompt edits survive a delayed storage echo without losing focus', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Original');
  const editor = p.locator('.ghrc-message-queue-editor');

  await p.evaluate(() => { window.delayQueueSave = true; });
  await editor.fill('First edit');
  await p.waitForFunction(() => typeof window.resolveQueueSave === 'function');
  await editor.fill('Second edit');
  await p.evaluate(() => {
    window.delayQueueSave = false;
    window.resolveQueueSave();
  });

  await p.waitForTimeout(350);
  assert.equal(await editor.inputValue(), 'Second edit');
  assert.equal(await editor.evaluate(el => document.activeElement === el), true);
  assert.equal(await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0].text), 'Second edit');
  await p.close();
});

test('queued editor keeps its node and caret through cross-tab queue updates', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Original');
  const editor = p.locator('.ghrc-message-queue-editor').first();
  await editor.click();
  await editor.evaluate(el => {
    window.originalQueueEditor = el;
    el.setSelectionRange(3, 3);
  });
  for (const character of ['x', 'y', 'z']) {
    await p.keyboard.type(character);
    await p.evaluate(async () => {
      // Another tab saves its pause state while this tab is typing.
      window.otherQueuePaused = !window.otherQueuePaused;
      await chrome.storage.local.set({ queuedChatMessagesPaused: {
        'conversation:test': true, 'conversation:other': window.otherQueuePaused,
      } });
    });
    assert.equal(await editor.evaluate(el => el === originalQueueEditor && document.activeElement === el), true);
  }
  assert.equal(await editor.inputValue(), 'Orixyzginal');
  assert.equal(await editor.evaluate(el => el.selectionStart), 6);
  await p.evaluate(async () => {
    const items = structuredClone(storage.queuedChatMessages);
    // A remote queue addition must also leave the existing editor connected.
    items['conversation:test'] = [{ ...items['conversation:test'][0], text: originalQueueEditor.value },
      { id: 'remote-item', text: 'Remote addition', createdAt: Date.now() }];
    await chrome.storage.local.set({ queuedChatMessages: items });
  });
  assert.equal(await editor.evaluate(el => el === originalQueueEditor && document.activeElement === el), true);
  assert.equal(await editor.evaluate(el => el.selectionStart), 6);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 2);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queue drains while preserving a partial draft and Shift+Enter newline', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Queued');
  await enqueue(p, 'Next');
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('Draft'); await editor.press('Shift+Enter');
  const draft = await p.evaluate(() => read());
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  await p.waitForFunction(d => read().replace(/\n+$/, '') === d.replace(/\n+$/, ''), draft);
  assert.deepEqual(await p.evaluate(() => sent), ['Queued']);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  await p.waitForFunction(d => read().replace(/\n+$/, '') === d.replace(/\n+$/, ''), draft);
  assert.deepEqual(await p.evaluate(() => sent), ['Queued', 'Next']);
  await p.close();
});

test('voice-only empty composer mounts queue; hat tilts without hiding native stop', async () => {
  const p = await fixture({ voice: true });
  await enqueue(p, 'Voice layout');
  await sentCount(p, 1);
  assert.equal(await p.locator('[data-testid="stop-button"] svg').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await p.locator('[data-testid="stop-button"]').evaluate(el => getComputedStyle(el, '::before').content), 'none');
  await p.evaluate(() => { finish(); editor.textContent = 'Draft'; update(); });
  const transform = await p.locator('#composer-submit-button').evaluate(el => getComputedStyle(el, '::before').transform);
  assert.match(transform, /0\.984808/); // cos(10 degrees)
  assert.deepEqual(p.errors, []);
  await p.waitForFunction(() => !document.getElementById('ghrc-message-queue'));
  await p.screenshot({ path: '/tmp/flawless-queue-hat.png' });
  await p.close();
});

test('saved queue remains visible through display contents composer wrappers', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => {
    const form = document.querySelector('form');
    const host = form.parentElement;
    host.style.width = '700px';
    for (let i = 0; i < 3; i++) {
      const wrapper = document.createElement('div');
      wrapper.style.display = 'contents';
      form.before(wrapper);
      wrapper.append(form);
    }
  });
  await enqueue(p, 'Preserve this message');
  await p.waitForFunction(() => document.getElementById('ghrc-message-queue')?.getBoundingClientRect().width > 300);
  const rect = await p.locator('#ghrc-message-queue').boundingBox();
  assert.ok(rect.width > 300);
  assert.ok(rect.x >= 14);
  assert.ok(rect.x + rect.width <= 730);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Preserve this message');
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.close();
});

test('failed submission pauses and keeps the message for retry', async () => {
  const p = await fixture({ editable: false });
  await p.evaluate(() => { window.rejectSend = true; });
  await enqueue(p, 'Retry me');
  await p.getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Retry me');
  assert.equal(await p.evaluate(() => read()), '');
  await p.evaluate(() => { window.rejectSend = false; });
  await p.getByRole('button', { name: 'Resume', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Retry me']);
  await p.close();
});

test('conversation navigation isolates queues and migrates a new-chat queue', async () => {
  const p = await fixture({ active: true, route: '/' });
  await enqueue(p, 'New chat queue');
  await p.getByRole('button', { name: 'Wait', exact: true }).click();
  await p.evaluate(() => { history.pushState({}, '', '/g/g-example/c/created'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:created']?.length === 1);
  assert.equal(await p.evaluate(() => storage.queuedChatMessagesPaused['conversation:created']), true);
  await p.evaluate(() => { history.pushState({}, '', '/c/other'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await p.waitForFunction(() => !document.getElementById('ghrc-message-queue'));
  await p.evaluate(() => { history.pushState({}, '', '/g/g-example/c/created'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await p.getByRole('button', { name: 'Resume', exact: true }).waitFor();
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'New chat queue');
  await p.close();
});

test('queue UI observer settles instead of rewriting its own DOM every frame', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Waiting');
  await p.waitForTimeout(300);
  await p.evaluate(() => {
    window.queueMutations = 0;
    new MutationObserver(records => { window.queueMutations += records.length; })
      .observe(document.body, { subtree: true, childList: true });
  });
  await p.waitForTimeout(1000);
  assert.equal(await p.evaluate(() => window.queueMutations), 0);
  await p.close();
});

test('first queued send can create a conversation without resending its migrated item', async () => {
  const p = await fixture({ route: '/' });
  await p.evaluate(() => {
    button.addEventListener('click', () => {
      if (sent.length === 1 && location.pathname === '/') {
        history.pushState({}, '', '/c/created-by-send');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    });
  });
  await enqueue(p, 'Create conversation');
  await sentCount(p, 1);
  await p.waitForFunction(() => !document.getElementById('ghrc-message-queue'));
  await p.evaluate(() => finish());
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), ['Create conversation']);
  assert.equal(await p.evaluate(() => storage.queuedChatMessages['conversation:created-by-send']), undefined);
  await p.close();
});


test('stopping during the completion settle period prevents the next send on a narrow screen', async () => {
  const p = await fixture({ active: true });
  await p.setViewportSize({ width: 390, height: 844 });
  await enqueue(p, 'Stay queued');
  await p.evaluate(() => finish());
  await p.waitForTimeout(500);
  const stop = p.getByRole('button', { name: 'Wait', exact: true });
  const box = await stop.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390);
  await stop.click();
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Stay queued');
  await p.screenshot({ path: '/tmp/flawless-queue-stopped-mobile.png' });
  await p.close();
});


for (const route of ['/', '/c/test']) {
  test(`idle Enter sends immediately without a queue panel on ${route}`, async () => {
    const p = await fixture({ route });
    await p.locator('[data-composer-markdown]').fill('Send directly');
    await p.locator('[data-composer-markdown]').press('Enter');
    assert.deepEqual(await p.evaluate(() => sent), ['Send directly']);
    assert.equal(await p.locator('#ghrc-message-queue').count(), 0);
    await p.close();
  });
}


for (const route of ['/', '/?temporary-chat=true']) {
  test(`overview Enter sends the first message before queue storage loads on ${route}`, async () => {
    const p = await fixture({ route, delayQueueStorage: true });
    await p.locator('[data-composer-markdown]').fill('First message');
    await p.locator('[data-composer-markdown]').press('Enter');
    assert.deepEqual(await p.evaluate(() => sent), ['First message']);
    assert.equal(await p.locator('#ghrc-message-queue').count(), 0);
    await p.evaluate(() => resolveQueueStorage());
    await p.waitForTimeout(200);
    assert.deepEqual(await p.evaluate(() => sent), ['First message']);
    assert.equal(await p.locator('#ghrc-message-queue').count(), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('temporary chat queues through an incomplete response even if the Stop control disappears', async () => {
  const p = await fixture({ route: '/?temporary-chat=true', active: true });
  await p.evaluate(() => {
    window.active = false;
    update();
  });
  await enqueue(p, 'Wait for the temporary reply', true);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => stops), 0);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Wait for the temporary reply']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('new-chat Enter stays native when homepage shell has incomplete turn markup', async () => {
  const p = await fixture({ route: '/' });
  await p.evaluate(() => {
    document.getElementById('turns').insertAdjacentHTML(
      'beforeend',
      '<div data-testid="conversation-turn-loading"></div>',
    );
  });
  await p.locator('[data-composer-markdown]').fill('First message');
  await p.locator('[data-composer-markdown]').press('Enter');
  assert.deepEqual(await p.evaluate(() => sent), ['First message']);
  assert.equal(await p.locator('#ghrc-message-queue').count(), 0);
  assert.equal(await p.evaluate(() => storage.queuedChatMessages), undefined);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('new-chat Enter stays native while repository dashboard is still loading', async () => {
  const p = await fixture({ route: '/' });
  await p.evaluate(() => {
    const dashboard = document.createElement('section');
    dashboard.id = 'github-repositories-for-chatgpt';
    dashboard.setAttribute('aria-label', 'GitHub repositories');
    dashboard.innerHTML = '<p class="ghrc-state">Loading repositories…</p>';
    document.querySelector('form').after(dashboard);
    let loadedRepositories = 0;
    window.repositoryLoadTicker = setInterval(() => {
      const repository = document.createElement('a');
      repository.className = 'ghrc-repository';
      repository.textContent = `repo-${++loadedRepositories}`;
      dashboard.append(repository);
    }, 10);
  });
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-repository').length > 0);
  await p.locator('[data-composer-markdown]').fill('First message before repositories load');
  await p.locator('[data-composer-markdown]').press('Enter');
  assert.deepEqual(await p.evaluate(() => sent), ['First message before repositories load']);
  assert.equal(await p.locator('#ghrc-message-queue').count(), 0);
  assert.equal(await p.locator('#github-repositories-for-chatgpt .ghrc-state').textContent(), 'Loading repositories…');
  assert.equal(await p.evaluate(() => storage.queuedChatMessages), undefined);
  await p.evaluate(() => clearInterval(repositoryLoadTicker));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('after the overview creates a chat, Enter queues behind its active response', async () => {
  const p = await fixture({ route: '/' });
  await p.evaluate(() => {
    button.addEventListener('click', () => {
      if (sent.length === 1 && location.pathname === '/') {
        history.pushState({}, '', '/c/native-first-send');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    });
  });
  await p.locator('[data-composer-markdown]').fill('First message');
  await p.locator('[data-composer-markdown]').press('Enter');
  assert.deepEqual(await p.evaluate(() => sent), ['First message']);
  await p.waitForTimeout(100);
  await enqueue(p, 'Second message', true);
  assert.deepEqual(await p.evaluate(() => sent), ['First message']);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Second message');
  assert.equal(await p.evaluate(() => stops), 0);
  await p.close();
});

const hardPrompt = 'Prove the dynamic programming recurrence for counting linear extensions.\n'
  + 'Give pseudocode and a worked example with incomparable vertices, then compare time and space bounds.\n'
  + 'Use the same notation throughout and account for each boundary condition.\n'.repeat(70);

test('Enter in a reloaded chat waits for history and sends long follow-ups in order', async () => {
  const p = await fixture({ loadingHistory: true, liveMarkup: true });
  await p.evaluate(() => {
    document.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.defaultPrevented) window.stops++;
    }, true);
  });
  await enqueue(p, hardPrompt.trim(), true);
  await p.evaluate(() => {
    addTurn('user'); addTurn('assistant', true);
    document.querySelector('[data-fixture-turn]:last-child').dataset.state = 'streaming';
  });
  await enqueue(p, 'Compare against a subset recurrence and show an example with two isolated vertices.', true);
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => [stops, sent]), [0, []]);
  await p.evaluate(() => {
    delete document.querySelector('[data-fixture-turn]:last-child').dataset.state;
    finish();
  });
  await sentCount(p, 1);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), [hardPrompt.trim(), 'Compare against a subset recurrence and show an example with two isolated vertices.']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a fast follow-up survives a new conversation URL appearing during queue initialization', async () => {
  const p = await fixture({ route: '/', delayQueueStorage: true });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill(hardPrompt.trim());
  await editor.press('Enter');
  await editor.fill('Include a proof for the equal-weight edge case.');
  await editor.press('Enter');
  await p.evaluate(() => {
    history.pushState({}, '', '/c/local-chatgpt%3Ajust-created');
    window.dispatchEvent(new PopStateEvent('popstate'));
    resolveQueueStorage();
  });
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Include a proof for the equal-weight edge case.');
  await p.waitForFunction(() => Object.keys(storage.queuedChatMessages || {}).some(key => key.startsWith('new:')));
  await p.evaluate(() => {
    history.replaceState({}, '', '/c/just-created');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:just-created']?.length === 1);
  assert.deepEqual(await p.evaluate(() => [stops, sent.length]), [0, 1]);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), [hardPrompt.trim(), 'Include a proof for the equal-weight edge case.']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('typing immediately after a long first send queues only the new follow-up', async () => {
  const p = await fixture({ route: '/' });
  await p.evaluate(() => {
    button.addEventListener('click', event => {
      if (sent.length) return;
      event.stopImmediatePropagation();
      const prompt = read();
      window.confirmFirstSend = () => {
        sent.push(prompt);
        addTurn('user'); addTurn('assistant');
        window.active = true; update();
      };
    }, true);
  });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill(hardPrompt.trim());
  await editor.evaluate(node => getSelection().collapse(node, node.childNodes.length));
  await editor.press('Enter');
  await editor.press('Enter');
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  const followup = 'Derive the base cases independently and compare their complexity.';
  await p.keyboard.insertText(followup);
  await editor.press('Enter');
  await p.evaluate(() => confirmFirstSend());
  await p.locator('.ghrc-message-queue-editor').waitFor();
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), followup);
  assert.deepEqual(await p.evaluate(() => [stops, sent.length]), [0, 1]);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), [hardPrompt.trim(), followup]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('clicking the hat interrupts and sends immediately ahead of queued messages', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Queued earlier', true);
  await p.locator('[data-composer-markdown]').fill('Send now');
  const hat = p.getByRole('button', { name: 'Interrupt and send', exact: true });
  await hat.waitFor();
  const transform = await hat.evaluate(el => getComputedStyle(el, '::before').transform);
  assert.match(transform, /0\.984808/);
  await hat.click();
  await sentCount(p, 1);
  assert.equal(await p.evaluate(() => stops), 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Send now']);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Queued earlier');
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Send now', 'Queued earlier']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('native Stop only stops, and the idle hat sends a draft immediately', async () => {
  const p = await fixture({ active: true });
  await p.locator('[data-composer-markdown]').fill('Draft');
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).waitFor();
  await p.locator('[data-testid="stop-button"]').click();
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => read()), 'Draft');
  await p.locator('#composer-submit-button').click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Draft']);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  await p.close();
});

test('native Send overrides a stale Stop instead of showing two hats', async () => {
  const p = await fixture({ active: true, queueButton: false });
  await p.locator('[data-composer-markdown]').fill('Draft during generation');
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).waitFor();
  await p.evaluate(() => {
    const send = document.createElement('button');
    send.id = 'concurrent-native-send';
    send.type = 'button';
    send.dataset.testid = 'send-button';
    send.setAttribute('aria-label', 'Send prompt');
    send.textContent = 'Send';
    window.button.after(send);
  });
  await p.waitForFunction(() => !document.querySelector('#ghrc-message-interrupt-button'));
  assert.equal(await p.locator('button[data-testid="send-button"]').count(), 1);
  await p.evaluate(() => { document.querySelector('#concurrent-native-send').disabled = true; });
  await p.waitForTimeout(100);
  assert.equal(await p.locator('#ghrc-message-interrupt-button').count(), 0);
  await p.evaluate(() => document.querySelector('#concurrent-native-send').remove());
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).waitFor();
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('aria-label-only Voice to Send transitions remove the stale empty hat', async () => {
  const p = await fixture({ voice: true, liveMarkup: true, queueButton: false });
  await p.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../../../css/composer/hide-dictation.css'), 'utf8') });
  await p.evaluate(() => document.documentElement.setAttribute('data-ghrc-hide-dictation', ''));
  await p.getByRole('button', { name: 'Send message', exact: true }).waitFor();
  // Selection-only sends can update the native action without an input event.
  await p.evaluate(() => { window.button.setAttribute('aria-label', 'Send'); });
  await p.waitForFunction(() => !document.querySelector('#ghrc-message-interrupt-button'));
  assert.equal(await p.getByRole('button', { name: 'Send', exact: true }).count(), 1);
  await p.evaluate(() => { window.button.setAttribute('aria-label', 'Start Voice'); });
  await p.getByRole('button', { name: 'Send message', exact: true }).waitFor();
  await p.evaluate(() => {
    window.button.setAttribute('aria-label', 'Submit prompt');
    window.button.dataset.testid = 'composer-submit-button';
  });
  await p.waitForFunction(() => !document.querySelector('#ghrc-message-interrupt-button'));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('an empty disabled hat remains visible with voice hidden and yields to native Send', async () => {
  const p = await fixture({ voice: true, liveMarkup: true, queueButton: false });
  await p.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../../../css/composer/hide-dictation.css'), 'utf8') });
  await p.evaluate(() => document.documentElement.setAttribute('data-ghrc-hide-dictation', ''));
  const hat = p.getByRole('button', { name: 'Send message', exact: true });
  await hat.waitFor();
  assert.equal(await hat.isDisabled(), true);
  assert.equal(await p.getByRole('button', { name: 'Start Voice', includeHidden: true }).isVisible(), false);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.locator('[data-composer-markdown]').fill('Hello');
  await p.waitForFunction(() => !document.getElementById('ghrc-message-interrupt-button'));
  await p.getByRole('button', { name: 'Send', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Hello']);
  await p.evaluate(() => finish());
  await hat.waitFor();
  await p.evaluate(() => document.documentElement.removeAttribute('data-ghrc-hide-dictation'));
  await p.waitForFunction(() => !document.getElementById('ghrc-message-interrupt-button'));
  assert.equal(await p.getByRole('button', { name: 'Start Voice', exact: true }).isVisible(), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('extension invalidation removes its empty hat before native Send appears', async () => {
  const p = await fixture({ voice: true, liveMarkup: true, queueButton: false });
  await p.addStyleTag({ content: fs.readFileSync(path.join(__dirname, '../../../css/composer/hide-dictation.css'), 'utf8') });
  await p.evaluate(() => document.documentElement.setAttribute('data-ghrc-hide-dictation', ''));
  await p.getByRole('button', { name: 'Send message', exact: true }).waitFor();
  // Reloading an unpacked extension invalidates scripts in already-open tabs.
  // React can still turn Voice into Send after those scripts stop observing.
  await p.evaluate(() => {
    delete chrome.runtime.id;
    window.__ghrcExtensionContext.active();
  });
  await p.locator('[data-composer-markdown]').fill('Keep this draft');
  assert.equal(await p.locator('#ghrc-message-interrupt-button').count(), 0);
  assert.equal(await p.getByRole('button', { name: 'Send', exact: true }).count(), 1);
  assert.equal(await p.evaluate(() => read()), 'Keep this draft');
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('interrupt waits for Stop to finish and cancels if the draft changes', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => { window.deferStop = true; });
  await p.locator('[data-composer-markdown]').fill('Original');
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).click();
  assert.equal(await p.evaluate(() => stops), 1);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.locator('[data-composer-markdown]').fill('Updated draft');
  await p.waitForTimeout(200);
  await p.evaluate(() => finish());
  await p.waitForTimeout(200);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => read()), 'Updated draft');
  await p.close();
});

test('interrupt cancels on navigation without submitting in another chat', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => { window.deferStop = true; });
  await p.locator('[data-composer-markdown]').fill('Original chat');
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).click();
  await p.evaluate(() => {
    history.pushState({}, '', '/c/different');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await p.waitForTimeout(200);
  await p.evaluate(() => finish());
  await p.waitForTimeout(200);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.close();
});


test('live grouped markup, label-only Stop, clipboard integration, and dark theme work together', async () => {
  const p = await fixture({ active: true, liveMarkup: true, clipboard: true });
  await enqueue(p, 'Live queue', true);
  assert.equal(await p.locator('#ghrc-message-queue').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(33, 33, 33)');
  await p.evaluate(() => { window.active = false; update(); });
  // User Copy message exists; the assistant toolbar has not arrived yet.
  await p.waitForTimeout(1800);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Live queue']);
  await p.locator('[data-composer-markdown]').fill('Interrupt draft');
  await p.getByRole('button', { name: 'Interrupt and send', exact: true }).click();
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Live queue', 'Interrupt draft']);
  await p.evaluate(() => finish());
  await p.locator('[data-composer-markdown]').fill('Keep draft');
  await p.locator('#ghrc-clipboard-send-button').waitFor();
  await p.waitForTimeout(300);
  await p.evaluate(() => {
    window.buttonMoves = 0;
    new MutationObserver(rs => { window.buttonMoves += rs.length; }).observe(document.querySelector('form'), { childList: true, subtree: true });
  });
  await p.waitForTimeout(1000);
  assert.equal(await p.evaluate(() => buttonMoves), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});


test('homepage queue anchors to Start Voice instead of embedded dashboard search buttons', async () => {
  const p = await fixture({ voice: true, searches: true });
  assert.equal(await p.locator('#ghrc-message-queue-button').evaluate(e => e.nextElementSibling.getAttribute('aria-label')), 'Start Voice');
  await p.locator('[data-composer-markdown]').fill('Native send');
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Native send']);
  await p.close();
});

for (const active of [false, true]) {
  test(`clipboard button sends when idle and queues when active (active=${active})`, async () => {
    const p = await fixture({ active, voice: true, clipboard: true, liveMarkup: true });
    await p.locator('#ghrc-clipboard-send-button').waitFor();
    await p.evaluate(active => {
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => 'Clipboard prompt' } });
      // Idle sends must work without writing an intermediate queue item.
      if (!active) window.rejectQueueSave = true;
    }, active);
    await p.locator('[data-composer-markdown]').fill('Keep this draft');
    await p.locator('#ghrc-clipboard-send-button').click();
    if (active) {
      await p.locator('.ghrc-message-queue-editor').waitFor();
      assert.equal(await p.evaluate(() => read()), 'Keep this draft');
    } else {
      await sentCount(p, 1);
      assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
      assert.equal(await p.evaluate(() => Object.values(storage.queuedChatMessages || {}).flat().length), 0);
    }
    assert.equal(await p.evaluate(() => stops), 0);
    if (active) await p.evaluate(() => finish());
    await sentCount(p, 1);
    await p.waitForFunction(() => read() === 'Keep this draft');
    assert.deepEqual(await p.evaluate(() => sent), ['Clipboard prompt']);
    assert.equal(await p.evaluate(() => stops), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

for (const assistantPresent of [false, true]) {
  test(`clipboard waits for Work completion with an enabled Send control (assistant=${assistantPresent})`, async () => {
    const p = await fixture({ active: true, clipboard: true, liveMarkup: true });
    await p.locator('#ghrc-clipboard-send-button').waitFor();
    await p.evaluate(assistantPresent => {
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => 'After Work finishes' } });
      if (!assistantPresent) document.querySelector('[data-content-search-unit-key$=":assistant"]').remove();
      // Native Work submission would steer the running task despite Send being
      // enabled. There is no Stop control or streaming marker in this state.
      window.active = false;
      button.setAttribute('aria-label', 'Send');
      button.disabled = false;
    }, assistantPresent);
    await p.locator('[data-composer-markdown]').fill('Keep my draft');
    await p.locator('#ghrc-clipboard-send-button').click();
    await p.locator('.ghrc-message-queue-editor').waitFor();
    assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'After Work finishes');
    await p.waitForTimeout(2000);
    assert.deepEqual(await p.evaluate(() => sent), []);
    assert.equal(await p.evaluate(() => stops), 0);
    assert.equal(await p.evaluate(() => read()), 'Keep my draft');
    await p.evaluate(assistantPresent => {
      if (!assistantPresent) addTurn('assistant');
      finish();
    }, assistantPresent);
    await sentCount(p, 1);
    await p.waitForFunction(() => read() === 'Keep my draft');
    assert.deepEqual(await p.evaluate(() => sent), ['After Work finishes']);
    assert.equal(await p.evaluate(() => stops), 0);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('idle clipboard joins an existing paused queue in FIFO order', async () => {
  const p = await fixture({ clipboard: true, stored: {
    queuedChatMessages: { 'conversation:test': [{ id: 'first', text: 'First prompt' }] },
    queuedChatMessagesPaused: { 'conversation:test': true },
  } });
  await p.locator('#ghrc-clipboard-send-button').waitFor();
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => 'Clipboard prompt' } });
  });
  await p.locator('#ghrc-clipboard-send-button').click();
  await p.waitForFunction(() => document.querySelectorAll('.ghrc-message-queue-editor').length === 2);
  assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(elements => elements.map(e => e.value)), ['First prompt', 'Clipboard prompt']);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => stops), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('clipboard stays immediately left of the hat without repeated button moves in a conversation', async () => {
  const p = await fixture({ active: true, clipboard: true });
  await p.locator('[data-composer-markdown]').fill('Keep draft');
  await p.waitForFunction(() => document.getElementById('ghrc-clipboard-send-button')?.nextElementSibling?.id === 'ghrc-message-interrupt-button');
  assert.equal(await p.locator('#ghrc-message-queue-button').evaluate(e => e.nextElementSibling.id), 'ghrc-clipboard-send-button');
  assert.equal(await p.locator('#ghrc-clipboard-open-url-button').count(), 0);
  await p.evaluate(() => {
    window.buttonMoves = 0;
    new MutationObserver(rs => { window.buttonMoves += rs.length; }).observe(document.querySelector('form'), { childList: true, subtree: true });
  });
  await p.waitForTimeout(400);
  assert.equal(await p.evaluate(() => buttonMoves), 0);
  await p.evaluate(() => { window.active = false; update(); });
  await p.waitForFunction(() => document.getElementById('ghrc-clipboard-send-button')?.nextElementSibling?.id === 'composer-submit-button');
  await p.close();
});

test('URL and queue controls settle on the homepage when clipboard sending is disabled', async () => {
  const p = await fixture({ route: '/' });
  await p.addScriptTag({ content: clipboardSource });
  await p.locator('[data-composer-markdown]').fill('Keep draft');
  await p.waitForFunction(() => document.getElementById('ghrc-message-queue-button')?.nextElementSibling?.id === 'ghrc-clipboard-open-url-button');
  assert.equal(await p.locator('#ghrc-clipboard-send-button').count(), 0);
  assert.equal(await p.locator('#ghrc-clipboard-open-url-button').evaluate(e => e.nextElementSibling.id), 'composer-submit-button');
  await p.evaluate(() => {
    window.buttonMoves = 0;
    new MutationObserver(records => { window.buttonMoves += records.length; })
      .observe(document.querySelector('form'), { childList: true, subtree: true });
  });
  await p.waitForTimeout(400);
  assert.equal(await p.evaluate(() => buttonMoves), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('homepage clipboard and URL buttons keep a stable order and URL disappears in a conversation', async () => {
  const p = await fixture({ route: '/', clipboard: true });
  try {
    await p.locator('[data-composer-markdown]').fill('Keep draft');
    await p.waitForFunction(() =>
      document.getElementById('ghrc-message-queue-button')?.nextElementSibling?.id === 'ghrc-clipboard-send-button'
      && document.getElementById('ghrc-clipboard-send-button')?.nextElementSibling?.id === 'ghrc-clipboard-open-url-button'
      && document.getElementById('ghrc-clipboard-open-url-button')?.nextElementSibling?.id === 'composer-submit-button');
    await p.evaluate(() => {
      window.buttonMoves = 0;
      new MutationObserver(records => { window.buttonMoves += records.length; })
        .observe(document.querySelector('form'), { childList: true, subtree: true });
    });
    await p.waitForTimeout(400);
    assert.equal(await p.evaluate(() => buttonMoves), 0);
    await p.evaluate(() => {
      history.pushState({}, '', '/c/test');
      window.dispatchEvent(new Event('ghrc:route-change'));
    });
    await p.locator('#ghrc-clipboard-open-url-button').waitFor({ state: 'detached' });
    await p.waitForFunction(() => document.getElementById('ghrc-clipboard-send-button')?.nextElementSibling?.id === 'composer-submit-button');
    assert.equal(await p.evaluate(() => read()), 'Keep draft');
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('clipboard permission failure falls back to native paste while preserving the draft', async () => {
  const p = await fixture({ active: true, clipboard: true });
  await p.locator('[data-composer-markdown]').fill('Keep draft');
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => { throw new DOMException('Blocked', 'NotAllowedError'); } } });
    const original = document.execCommand.bind(document);
    document.execCommand = (command, ...args) => {
      if (command !== 'paste') return original(command, ...args);
      document.activeElement.value = 'Fallback clipboard prompt';
      return true;
    };
  });
  await p.locator('#ghrc-clipboard-send-button').click();
  await p.locator('.ghrc-message-queue-editor').waitFor();
  assert.equal(await p.evaluate(() => read()), 'Keep draft');
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Fallback clipboard prompt');
  assert.equal(await p.evaluate(() => stops), 0);
  assert.equal(await p.locator('textarea[aria-hidden="true"]').count(), 0);
  await p.close();
});

test('clipboard without text reports the reason and leaves the queue empty', async () => {
  const p = await fixture({ active: true, clipboard: true });
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => '' } });
  });
  await p.locator('#ghrc-clipboard-send-button').click();
  await p.getByRole('button', { name: 'Clipboard has no text or images to queue', exact: true }).waitFor();
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  await p.close();
});

test('disclaimer is hidden by default, toggles live, and leaves message content visible', async () => {
  const p = await fixture();
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="notice">ChatGPT can make mistakes. Check important info.</div><article><p id="message">ChatGPT can make mistakes. This is message content.</p></article>');
  });
  await p.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/chat/disclaimer.js'), 'utf8') });
  await p.waitForFunction(() => getComputedStyle(document.getElementById('notice')).display === 'none');
  assert.equal(await p.locator('#message').isVisible(), true);
  await p.evaluate(() => chrome.storage.local.set({ showChatgptDisclaimer: true }));
  await p.waitForFunction(() => getComputedStyle(document.getElementById('notice')).display !== 'none');
  await p.evaluate(() => chrome.storage.local.set({ showChatgptDisclaimer: false }));
  await p.waitForFunction(() => getComputedStyle(document.getElementById('notice')).display === 'none');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('failed queued send restores a partial draft and preserves the queue for retry', async () => {
  const p = await fixture({ active: true, editable: false });
  await enqueue(p, 'Queued prompt');
  await p.locator('#prompt-textarea').fill('Unfinished draft');
  await p.evaluate(() => { window.rejectSend = true; finish(); });
  await p.getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await p.evaluate(() => read()), 'Unfinished draft');
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Queued prompt');
  await p.evaluate(() => { window.rejectSend = false; });
  await p.getByRole('button', { name: 'Resume', exact: true }).click();
  await sentCount(p, 1);
  await p.waitForFunction(() => read() === 'Unfinished draft');
  assert.deepEqual(await p.evaluate(() => sent), ['Queued prompt']);
  await p.close();
});

for (const paused of [false, true]) {
  test(`Steer sends a selected queued item and preserves the remaining FIFO and draft (paused=${paused})`, async () => {
    const p = await fixture({ active: true });
    await enqueue(p, 'First'); await enqueue(p, 'Selected'); await enqueue(p, 'Last');
    if (paused) await p.getByRole('button', { name: 'Wait', exact: true }).click();
    await p.locator('[data-composer-markdown]').fill('Partial draft');
    await p.getByRole('button', { name: 'Steer queued message', exact: true }).nth(1).click();
    await sentCount(p, 1);
    await p.waitForFunction(() => read() === 'Partial draft' && document.querySelectorAll('.ghrc-message-queue-editor').length === 2);
    assert.equal(await p.evaluate(() => stops), 1);
    assert.deepEqual(await p.evaluate(() => sent), ['Selected']);
    assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(es => es.map(e => e.value)), ['First', 'Last']);
    if (paused) {
      await p.evaluate(() => finish());
      await p.waitForTimeout(1800);
      assert.deepEqual(await p.evaluate(() => sent), ['Selected']);
      await p.getByRole('button', { name: 'Resume', exact: true }).click();
    } else await p.evaluate(() => finish());
    await sentCount(p, 2);
    await p.waitForFunction(() => read() === 'Partial draft');
    assert.deepEqual(await p.evaluate(() => sent), ['Selected', 'First']);
    await p.evaluate(() => finish());
    await sentCount(p, 3);
    await p.waitForFunction(() => read() === 'Partial draft' && !document.getElementById('ghrc-message-queue'));
    assert.deepEqual(await p.evaluate(() => sent), ['Selected', 'First', 'Last']);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('failed Steer retains every queued message in order and restores the draft', async () => {
  const p = await fixture({ active: true, editable: false });
  await enqueue(p, 'First'); await enqueue(p, 'Selected'); await enqueue(p, 'Last');
  await p.locator('#prompt-textarea').fill('Keep draft');
  await p.evaluate(() => { window.rejectSend = true; });
  await p.getByRole('button', { name: 'Steer queued message', exact: true }).nth(1).click();
  await p.getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => read()), 'Keep draft');
  assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(es => es.map(e => e.value)), ['First', 'Selected', 'Last']);
  await p.evaluate(() => { window.rejectSend = false; });
  await p.getByRole('button', { name: 'Steer queued message', exact: true }).nth(1).click();
  await sentCount(p, 1);
  await p.waitForFunction(() => read() === 'Keep draft' && document.querySelectorAll('.ghrc-message-queue-editor').length === 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Selected']);
  assert.deepEqual(await p.locator('.ghrc-message-queue-editor').evaluateAll(es => es.map(e => e.value)), ['First', 'Last']);
  await p.close();
});

test('Steer cancels on navigation while waiting for Stop without sending in another chat', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'First'); await enqueue(p, 'Selected');
  await p.evaluate(() => { window.deferStop = true; });
  await p.getByRole('button', { name: 'Steer queued message', exact: true }).nth(1).click();
  await p.evaluate(() => {
    history.pushState({}, '', '/c/other');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await p.waitForTimeout(200);
  await p.evaluate(() => finish());
  await p.waitForTimeout(200);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.deepEqual(await p.evaluate(() => storage.queuedChatMessages['conversation:test'].map(i => i.text)), ['First', 'Selected']);
  await p.close();
});

test('Steer preserves draft edits made while waiting for the response to stop', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Selected');
  await p.locator('[data-composer-markdown]').fill('Original draft');
  await p.evaluate(() => { window.deferStop = true; });
  await p.getByRole('button', { name: 'Steer queued message', exact: true }).click();
  await p.locator('[data-composer-markdown]').fill('Updated draft');
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  await p.waitForFunction(() => read() === 'Updated draft' && !document.getElementById('ghrc-message-queue'));
  assert.deepEqual(await p.evaluate(() => sent), ['Selected']);
  assert.equal(await p.evaluate(() => stops), 1);
  await p.close();
});

async function attachmentFixture(page, { images = false, portalInput = false, genericRemove = false, attachmentOnly = images } = {}) {
  await page.evaluate(({ images, portalInput, genericRemove, attachmentOnly }) => {
    document.querySelector('form').insertAdjacentHTML('afterbegin', '<input type="file" aria-label="Attach files" multiple><div data-composer-attachments></div>');
    window.sentContexts = [];
    const input = document.querySelector('input[type=file]');
    if (portalInput) document.body.append(input);
    const renderFiles = files => {
      const surface = document.querySelector('[data-composer-attachments]');
      for (const file of files) {
        const chip = document.createElement('div');
        chip.className = 'group/composer-attachment';
        chip.dataset.filename = file.name;
        if (images) {
          const image = document.createElement('img');
          image.alt = file.name;
          chip.append(image);
        } else chip.textContent = file.name;
        const remove = document.createElement('button');
        remove.type = 'button'; remove.setAttribute('aria-label', genericRemove ? 'Remove' : (images ? 'Remove image' : `Remove file ${file.name}`));
        remove.addEventListener('click', () => chip.remove());
        chip.append(remove); surface.append(chip);
      }
    };
    input.addEventListener('change', () => renderFiles(input.files));
    editor.addEventListener('paste', event => {
      if (!event.clipboardData?.files.length) return;
      event.preventDefault();
      renderFiles(event.clipboardData.files);
      update();
    });
    button.addEventListener('click', () => {
      if (!window.active || window.rejectSend) return;
      const surface = document.querySelector('[data-composer-attachments]');
      sentContexts.push([...surface.children].map(e => e.dataset.filename));
      surface.replaceChildren();
    });
    if (attachmentOnly) {
      const nativeUpdate = window.update;
      window.update = () => {
        nativeUpdate();
        if (document.querySelector('[data-composer-attachments]').childElementCount && !window.active) button.disabled = false;
      };
      input.addEventListener('change', () => update());
      editor.addEventListener('input', () => update());
      button.addEventListener('click', () => {
        if (window.active || window.rejectSend || read().trim() || !document.querySelector('[data-composer-attachments]').childElementCount) return;
        sent.push('');
        addTurn('user'); addTurn('assistant');
        sentContexts.push([...document.querySelector('[data-composer-attachments]').children].map(e => e.dataset.filename));
        document.querySelector('[data-composer-attachments]').replaceChildren();
        window.active = true;
        update();
      });
    }
  }, { images, portalInput, genericRemove, attachmentOnly });
}


test('queued attachment info cards coexist with image thumbnails and survive editing and reorder', async () => {
  const p = await fixture({ active: true, stored: {
    queuedChatMessages: { 'conversation:test': [
      { id: 'mixed-files', text: 'Review these attachments', attachments: [
        { name: 'brief.pdf', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,SGVsbG8=' },
        { name: 'picture.png', type: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=' },
        { name: 'results.csv', type: 'text/csv', dataUrl: 'data:text/csv;base64,YWJj' },
      ] },
      { id: 'second-file', text: 'Later prompt', attachments: [
        { name: 'draft.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,SGk=' },
      ] },
    ] },
    queuedChatMessagesPaused: { 'conversation:test': true },
  } });
  const first = p.locator('[data-queue-id="mixed-files"]');
  await first.waitFor();
  assert.equal(await first.locator('.ghrc-message-queue-thumbnails img').count(), 1);
  assert.equal(await first.locator('.ghrc-message-queue-thumbnails img').first().getAttribute('alt'), 'picture.png');
  assert.deepEqual(await first.locator('.ghrc-message-queue-file-name').allTextContents(), ['brief.pdf', 'results.csv']);
  assert.deepEqual(await first.locator('.ghrc-message-queue-file-meta').allTextContents(), ['PDF · 5 B', 'CSV · 3 B']);
  assert.equal(await first.locator('.ghrc-message-queue-file-card').first().getAttribute('title'), 'brief.pdf (application/pdf, 5 B)');
  const position = await first.evaluate(row => {
    const index = row.querySelector('.ghrc-message-queue-index').getBoundingClientRect();
    const rail = row.querySelector('.ghrc-message-queue-attachments').getBoundingClientRect();
    const editor = row.querySelector('.ghrc-message-queue-editor').getBoundingClientRect();
    return {
      order: [...row.children].map(child => child.className),
      indexRight: index.right,
      railLeft: rail.left,
      railRight: rail.right,
      editorLeft: editor.left,
      imageInRail: Boolean(row.querySelector('.ghrc-message-queue-attachments .ghrc-message-queue-thumbnails')),
      filesInRail: Boolean(row.querySelector('.ghrc-message-queue-attachments .ghrc-message-queue-files')),
    };
  });
  assert.deepEqual(position.order, [
    'ghrc-message-queue-index', 'ghrc-message-queue-attachments',
    'ghrc-message-queue-editor', 'ghrc-message-queue-controls',
  ]);
  assert.ok(position.indexRight <= position.railLeft + 1, 'attachments follow queue order number');
  assert.ok(position.railRight <= position.editorLeft + 1, 'attachments stay to the left of prompt text');
  assert.equal(position.imageInRail, true);
  assert.equal(position.filesInRail, true);
  await p.evaluate(() => {
    window.savedFileCard = document.querySelector('[data-queue-id="mixed-files"] .ghrc-message-queue-file-card');
  });
  await first.locator('.ghrc-message-queue-editor').fill('Updated text');
  await first.getByRole('button', { name: 'Move queued message later' }).click();
  assert.equal(await p.evaluate(() => window.savedFileCard ===
    document.querySelector('[data-queue-id="mixed-files"] .ghrc-message-queue-file-card')), true);
  assert.equal(await p.locator('[data-queue-id="second-file"] .ghrc-message-queue-file-meta').textContent(), 'TXT · 2 B');
  await p.setViewportSize({ width: 355, height: 720 });
  const narrow = await first.evaluate(row => {
    const index = row.querySelector('.ghrc-message-queue-index').getBoundingClientRect();
    const rail = row.querySelector('.ghrc-message-queue-attachments').getBoundingClientRect();
    const editor = row.querySelector('.ghrc-message-queue-editor').getBoundingClientRect();
    const card = row.querySelector('.ghrc-message-queue-file-card').getBoundingClientRect();
    const controls = row.querySelector('.ghrc-message-queue-controls').getBoundingClientRect();
    return {
      indexRight: index.right, railLeft: rail.left, railRight: rail.right,
      editorLeft: editor.left, editorRight: editor.right, cardRight: card.right,
      controlsTop: controls.top, editorBottom: editor.bottom,
    };
  });
  assert.ok(narrow.indexRight <= narrow.railLeft + 1, 'narrow queue keeps order before attachments');
  assert.ok(narrow.railRight <= narrow.editorLeft + 1, 'narrow queue keeps attachments left of text');
  assert.ok(narrow.cardRight <= narrow.railRight + 1, 'file card fits inside its rail');
  assert.ok(narrow.controlsTop >= narrow.editorBottom - 1, 'narrow queue puts controls beneath prompt');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queued file cards update when stored attachments change and disappear when cleared', async () => {
  const p = await fixture({ active: true, stored: {
    queuedChatMessages: { 'conversation:test': [
      { id: 'update-files', text: 'Read attachment', attachments: [
        { name: 'file.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,YWJj' },
        { name: 'scan.png', type: 'image/png', dataUrl: 'data:image/png;base64,YWJj' },
      ] },
    ] },
    queuedChatMessagesPaused: { 'conversation:test': true },
  } });
  const row = p.locator('[data-queue-id="update-files"]');
  await row.waitFor();
  assert.equal(await row.locator('.ghrc-message-queue-file-card').count(), 1);
  await p.evaluate(async () => {
    const next = structuredClone(storage.queuedChatMessages);
    next['conversation:test'][0].attachments = next['conversation:test'][0].attachments.slice(1);
    await chrome.storage.local.set({ queuedChatMessages: next });
  });
  await p.waitForFunction(() => document.querySelector('[data-queue-id="update-files"]')
    && !document.querySelector('[data-queue-id="update-files"] .ghrc-message-queue-files'));
  assert.equal(await row.locator('.ghrc-message-queue-thumbnails img').count(), 1);
  assert.equal(await row.locator('.ghrc-message-queue-attachments').count(), 1);
  assert.equal(await row.evaluate(el => el.classList.contains('ghrc-message-queue-has-files')), false);
  await p.evaluate(async () => {
    const next = structuredClone(storage.queuedChatMessages);
    next['conversation:test'][0].attachments = [];
    await chrome.storage.local.set({ queuedChatMessages: next });
  });
  await p.waitForFunction(() => !document.querySelector('[data-queue-id="update-files"] .ghrc-message-queue-thumbnails'));
  assert.equal(await row.evaluate(el => el.classList.contains('ghrc-message-queue-has-images')), false);
  assert.equal(await row.locator('.ghrc-message-queue-attachments').count(), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a portal-mounted upload input and generic remove control queue the real file bytes', async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p, { portalInput: true, genericRemove: true });
  const bytes = Buffer.from('Attachment uploaded outside the composer');
  await p.locator('input[type=file]').setInputFiles({ name: 'portal.txt', mimeType: 'text/plain', buffer: bytes });
  await enqueue(p, 'Read attached file', true);
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1);
  const item = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0]);
  assert.deepEqual(Buffer.from(item.attachments[0].dataUrl.split(',')[1], 'base64'), bytes);
  assert.equal(await p.locator('[data-composer-attachments]').textContent(), '');
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentContexts), [['portal.txt']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a React replacement of an attachment chip during queue save does not strand the file', async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p);
  await p.locator('input[type=file]').setInputFiles({ name: 'rerender.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep these exact bytes') });
  await p.locator('[data-composer-markdown]').fill('Keep the attachment');
  await p.evaluate(() => { window.delayQueueSave = true; });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.waitForFunction(() => typeof window.resolveQueueSave === 'function');
  await p.evaluate(() => {
    const chip = document.querySelector('[data-composer-attachments]').firstElementChild;
    const next = chip.cloneNode(true);
    next.querySelector('button').addEventListener('click', () => next.remove());
    chip.replaceWith(next);
    window.delayQueueSave = false;
    resolveQueueSave();
  });
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1
    && !document.querySelector('[data-composer-attachments]').childElementCount);
  assert.notEqual(await p.evaluate(() => storage.queuedChatMessagesPaused?.['conversation:test']), true);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentContexts), [['rerender.txt']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const gesture of ['Enter', 'button', 'paste']) for (const prompt of ['', 'Describe this image']) test(`queues an image ${prompt ? 'with text' : 'without text'} using ${gesture}`, async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p, { images: true });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=', 'base64');
  if (gesture === 'paste') {
    await p.evaluate(data => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(atob(data), char => char.charCodeAt(0))], 'picture.png', { type: 'image/png' }));
      editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
    }, bytes.toString('base64'));
  } else await p.locator('input[type=file]').setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: bytes });
  await p.locator('[data-composer-markdown]').fill(prompt);
  if (gesture !== 'button') await p.locator('[data-composer-markdown]').press('Enter');
  else await p.locator('#ghrc-message-queue-button').click();
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1 && !document.querySelector('[data-composer-attachments]').childElementCount);
  const item = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0]);
  assert.equal(item.text, prompt);
  assert.equal(item.attachments[0].type, 'image/png');
  assert.deepEqual(Buffer.from(item.attachments[0].dataUrl.split(',')[1], 'base64'), bytes);
  assert.equal(await p.evaluate(() => stops), 0);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), [prompt]);
  assert.deepEqual(await p.evaluate(() => sentContexts), [['picture.png']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queues separately pasted images with generic previews and the same clipboard filename', async () => {
  const p = await fixture({ active: true });
  try {
    await attachmentFixture(p, { images: true });
    const images = ['first image bytes', 'second image bytes'];
    await p.evaluate(images => {
      const surface = document.querySelector('[data-composer-attachments]');
      editor.addEventListener('paste', () => {
        const chip = surface.lastElementChild;
        chip.removeAttribute('data-filename');
        chip.querySelector('img').alt = 'Image';
        chip.querySelector('button').setAttribute('aria-label', 'Remove attachment');
      });
      for (const bytes of images) {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
        editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
      }
    }, images);
    await p.locator('[data-composer-markdown]').press('Enter');
    await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1
      && !document.querySelector('[data-composer-attachments]').childElementCount, null, { timeout: 5000 });
    const item = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0]);
    assert.equal(item.text, '');
    assert.deepEqual(item.attachments.map(attachment => Buffer.from(attachment.dataUrl.split(',')[1], 'base64').toString()), images);
    assert.deepEqual(await p.evaluate(() => sent), []);
    await p.evaluate(() => finish());
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sentContexts), [['image.png', 'image.png']]);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

for (const prompt of ['', 'Describe this image']) test(`clipboard button queues image bytes ${prompt ? 'with text' : 'without text'}`, async () => {
  const p = await fixture({ active: true, clipboard: true });
  try {
    await attachmentFixture(p, { images: true });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=', 'base64');
    await p.evaluate(({ data, prompt }) => {
      const blob = new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: 'image/png' });
      Object.defineProperty(navigator, 'clipboard', { value: {
        read: async () => [{
          types: ['image/png', 'image/jpeg', ...(prompt ? ['text/plain'] : [])],
          getType: async type => {
            if (type === 'image/png') return blob;
            if (type === 'text/plain') return new Blob([prompt], { type });
            throw new Error('Unexpected alternate image flavor');
          },
        }],
        readText: async () => { throw new Error('Rich clipboard should not fall back to text'); },
      } });
    }, { data: bytes.toString('base64'), prompt });
    await p.locator('#ghrc-clipboard-send-button').click();
    await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1);
    const item = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0]);
    assert.equal(item.text, prompt);
    assert.equal(item.attachments.length, 1);
    assert.equal(item.attachments[0].type, 'image/png');
    assert.deepEqual(Buffer.from(item.attachments[0].dataUrl.split(',')[1], 'base64'), bytes);
    assert.equal(await p.evaluate(() => stops), 0);
    await p.evaluate(() => finish());
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sent), [prompt]);
    assert.deepEqual(await p.evaluate(() => sentContexts), [['clipboard-image-1.png']]);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

for (const active of [false, true]) test(`large clipboard text sends as a file (active=${active})`, async () => {
  const p = await fixture({ active, clipboard: true });
  try {
    await attachmentFixture(p, { attachmentOnly: true });
    const text = '  A long line with Unicode 📝 and accents é.\r\n'.repeat(4000);
    await p.evaluate(text => {
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => text } });
      document.querySelector('input[type="file"]').addEventListener('change', event => {
        window.uploadedText = event.target.files[0].text();
      });
      editor.addEventListener('input', () => {
        if (read().length > 10_000) throw new Error('Oversized clipboard text reached the editor');
      });
    }, text);
    await p.locator('[data-composer-markdown]').fill('Keep this draft');
    await p.locator('#ghrc-clipboard-send-button').click();
    if (active) {
      await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.length === 1);
      assert.equal(await p.evaluate(() => read()), 'Keep this draft');
      assert.deepEqual(await p.evaluate(() => sent), []);
      await p.evaluate(() => finish());
    }
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sent), ['']);
    assert.deepEqual(await p.evaluate(() => sentContexts), [['pasted-text.txt']]);
    assert.equal(await p.evaluate(() => uploadedText), text);
    await p.waitForFunction(() => read() === 'Keep this draft');
    assert.equal(await p.evaluate(() => stops), 0);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});

test('saved image-only messages reattach and send after reload', async () => {
  const p = await fixture({ stored: {
    queuedChatMessages: { 'conversation:test': [{ id: 'saved-image', text: '', attachments: [{ name: 'picture.png', type: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=' }] }] },
    queuedChatMessagesPaused: { 'conversation:test': true },
  } });
  await attachmentFixture(p, { images: true });
  await p.getByRole('button', { name: 'Resume', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['']);
  assert.deepEqual(await p.evaluate(() => sentContexts), [['picture.png']]);
  await p.waitForFunction(() => !storage.queuedChatMessages['conversation:test']?.length);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('queued attachments stay with their message behind earlier text prompts', async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p);
  await enqueue(p, 'First plain prompt', true);
  await p.locator('input[type=file]').setInputFiles({ name: 'example.txt', mimeType: 'text/plain', buffer: Buffer.from('Exact file bytes') });
  await enqueue(p, 'Use my file', true);
  assert.equal(await p.locator('[data-composer-attachments]').textContent(), '');
  const stored = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][1]);
  assert.equal(Buffer.from(stored.attachments[0].dataUrl.split(',')[1], 'base64').toString(), 'Exact file bytes');
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentContexts), [[]]);
  await p.evaluate(() => finish());
  await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['First plain prompt', 'Use my file']);
  assert.deepEqual(await p.evaluate(() => sentContexts), [[], ['example.txt']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('Ask ChatGPT selected text belongs to its queued prompt', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Earlier prompt', true);
  await p.evaluate(() => {
    const quote = document.createElement('blockquote');
    quote.dataset.composerQuote = '';
    quote.append(document.createTextNode('Selected passage'));
    const close = document.createElement('button');
    close.type = 'button'; close.setAttribute('aria-label', 'Remove quote');
    close.addEventListener('click', () => quote.remove());
    quote.append(close); document.querySelector('form').prepend(quote);
  });
  await enqueue(p, 'Explain this', true);
  assert.equal(await p.locator('blockquote').count(), 0);
  await p.evaluate(() => finish()); await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Earlier prompt']);
  await p.evaluate(() => finish()); await sentCount(p, 2);
  assert.deepEqual(await p.evaluate(() => sent), ['Earlier prompt', '> Selected passage\n\nExplain this']);
  await p.close();
});

async function selectedTextFixture(page, passages) {
  await page.evaluate(passages => {
    const surface = document.createElement('div');
    surface.dataset.composerAttachments = '';
    for (const [index, text] of passages.entries()) {
      const card = document.createElement('span');
      card.className = 'group/composer-attachment';
      const preview = document.createElement('span');
      preview.className = 'line-clamp-4 whitespace-pre-wrap';
      preview.textContent = text;
      const title = document.createElement('span');
      title.textContent = 'Selection';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove selected text ${index + 1}`);
      remove.addEventListener('click', () => {
        card.remove();
        if (!surface.childElementCount) surface.remove();
      });
      card.append(preview, title, remove);
      surface.append(card);
    }
    document.querySelector('form').prepend(surface);
    // Native Enter interrupts if the extension lets the event reach the host.
    document.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.defaultPrevented) button.click();
    }, true);
  }, passages);
}

for (const prompt of ['Explain these passages', '']) test(`Selection attachments queue without interrupting (${prompt ? 'with prompt' : 'selection only'})`, async () => {
  const p = await fixture({ active: true });
  const passages = ['First selected passage. '.repeat(30).trim(), 'Second passage\nwith another line'];
  await selectedTextFixture(p, passages);
  await enqueue(p, prompt, true);
  assert.equal(await p.evaluate(() => stops), 0);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.locator('[data-composer-attachments]').count(), 0);
  const expected = `> ${passages[0]}\n>\n> Second passage\n> with another line${prompt ? '\n\n' + prompt : ''}`;
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), expected);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), [expected]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a newer Selection attachment prevents an older queued message from sending', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Older prompt', true);
  await selectedTextFixture(p, ['New selected passage']);
  await p.evaluate(() => finish());
  await p.waitForTimeout(1900);
  assert.deepEqual(await p.evaluate(() => sent), []);
  await p.getByRole('button', { name: 'Remove selected text 1', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Older prompt']);
  await p.close();
});

test('a new attachment draft cannot be consumed by an older queued prompt', async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p);
  await enqueue(p, 'Older prompt', true);
  await p.locator('input[type=file]').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Draft') });
  await p.locator('[data-composer-markdown]').fill('Unfinished attachment draft');
  await p.evaluate(() => finish());
  await p.waitForTimeout(1900);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => read()), 'Unfinished attachment draft');
  await p.getByRole('button', { name: 'Remove file draft.txt', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentContexts), [[]]);
  await p.close();
});

test('saved attachments survive reload and reattach when their prompt sends', async () => {
  const p = await fixture({ stored: { queuedChatMessages: { 'conversation:test': [{ id: 'saved-file', text: 'Saved prompt', attachments: [{ name: 'saved.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,U2F2ZWQgYnl0ZXM=' }] }] }, queuedChatMessagesPaused: { 'conversation:test': true } } });
  await attachmentFixture(p);
  await p.getByRole('button', { name: 'Resume', exact: true }).click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentContexts), [['saved.txt']]);
  assert.deepEqual(await p.evaluate(() => sent), ['Saved prompt']);
  await p.close();
});

test('a failed attachment queue save preserves the original native draft', async () => {
  const p = await fixture({ active: true });
  await attachmentFixture(p);
  await p.locator('input[type=file]').setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep') });
  await p.locator('[data-composer-markdown]').fill('Keep file draft');
  await p.evaluate(() => { window.rejectQueueSave = true; });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.waitForTimeout(300);
  assert.equal(await p.evaluate(() => read()), 'Keep file draft');
  assert.equal(await p.getByRole('button', { name: 'Remove file keep.txt', exact: true }).count(), 1);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  await p.close();
});

async function scrollFixture(page, { modern = false, short = false } = {}) {
  await page.evaluate(({ modern, short }) => {
    const scroller = document.createElement('section');
    scroller.id = 'conversation-scroller';
    scroller.style.cssText = 'height:320px;overflow-y:auto;scroll-behavior:smooth';
    const turns = document.getElementById('turns');
    turns.before(scroller);
    scroller.append(turns);
    if (!short) for (let i = 0; i < 12; i++) {
      const turn = document.createElement('article');
      if (!modern) turn.dataset.testid = `conversation-turn-history-${i}`;
      turn.innerHTML = i % 2
        ? '<div data-message-author-role="assistant">History</div><button data-testid="copy-turn-action-button">Copy</button>'
        : '<div data-message-author-role="user">History</div>';
      turn.style.height = '180px';
      turns.append(turn);
    }
    // Model native auto-scroll, long streaming output and composer collapse.
    window.nativeAddTurn = window.addTurn;
    window.addTurn = (role, complete) => {
      nativeAddTurn(role, complete);
      turns.lastElementChild.style.minHeight = '900px';
      scroller.scrollTo({ top: scroller.scrollHeight });
    };
    window.scroller = scroller;
    scroller.scrollTo({ top: short ? 0 : 600, behavior: 'instant' });
    window.expectedScroll = scroller.scrollTop;
  }, { modern, short });
}

for (const modern of [false, true]) test(`keep scroll on long native Enter with an empty queue (${modern ? 'modern' : 'legacy'} markup)`, async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p, { modern });
  const editor = p.locator('[data-composer-markdown]');
  await editor.fill('A very long sentence with lots of detail. '.repeat(300));
  await p.evaluate(() => document.addEventListener('keydown', event => {
    if (event.key === 'Enter') scroller.scrollTo({ top: 1600, behavior: 'instant' });
  }, true));
  await editor.press('Enter');
  await sentCount(p, 1);
  await p.waitForTimeout(450);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  // Delayed streaming growth and native smooth scroll still preserve the offset.
  await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '2200px';
    scroller.scrollTo({ top: scroller.scrollHeight });
  });
  await p.waitForTimeout(450);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  // Editing a draft with arrow keys must not release the reading position.
  await editor.press('ArrowUp');
  await p.evaluate(() => { scroller.scrollTop = 1800; });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  // Synthetic wheel events have no native default scroll action. They must
  // release the guard without being cancelled or applying a synthetic delta.
  const accepted = await p.evaluate(() => scroller.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 250 }),
  ));
  assert.equal(accepted, true);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  assert.equal(await p.evaluate(() => scroller.style.overflowAnchor), '');
  assert.equal(await p.evaluate(() => scroller.style.scrollBehavior), 'smooth');
  await p.evaluate(() => scroller.scrollTo({ top: 850, behavior: 'instant' }));
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 850);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('sidebar toggles preserve visible text through width reflow and native scrolling', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.evaluate(() => {
    scroller.style.width = '600px';
    for (const message of document.querySelectorAll('[data-message-author-role]')) {
      message.textContent = 'Reading text with wrapping. '.repeat(20);
    }
    const button = document.createElement('button');
    button.setAttribute('aria-label', 'Show sidebar');
    document.body.prepend(button);
    button.onclick = () => {
      scroller.style.width = button.getAttribute('aria-label') === 'Show sidebar' ? '300px' : '600px';
      button.setAttribute('aria-label', button.getAttribute('aria-label') === 'Show sidebar' ? 'Hide sidebar' : 'Show sidebar');
      scroller.scrollTop = scroller.scrollHeight;
    };
    window.anchor = [...document.querySelectorAll('[data-message-author-role]')]
      .find(e => e.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top);
    window.anchorTop = anchor.getBoundingClientRect().top;
  });
  for (const label of ['Show sidebar', 'Hide sidebar']) {
    // Hover reveal uses a synthetic click, without pointerdown.
    await p.evaluate(label => document.querySelector(`button[aria-label="${label}"]`).click(), label);
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  }
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const zoom of [1, 1.25, 2]) test(`portrait sidebar reflow preserves the screen position at scale ${zoom}`, async () => {
  const p = await fixture({ preserveScroll: true });
  await p.setViewportSize({ width: 900, height: 1600 });
  await scrollFixture(p);
  await p.evaluate(zoom => {
    scroller.style.zoom = zoom;
    scroller.style.height = '320.5px';
    scroller.style.width = '300px';
    scroller.scrollTop = 600;
    window.anchor = [...document.querySelectorAll('[data-message-author-role]')]
      .find(e => e.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top);
    window.anchorTop = anchor.getBoundingClientRect().top;
    const button = document.createElement('button');
    button.setAttribute('aria-label', 'Show sidebar');
    button.style.position = 'fixed';
    document.body.append(button);
    button.onclick = () => {
      // Narrow layouts can move the conversation viewport as well as resize it.
      scroller.style.position = 'relative';
      scroller.style.top = `${2 / zoom}px`;
      scroller.style.width = '250px';
    };
    button.click();
  }, zoom);
  await p.waitForTimeout(150);
  assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  // A fractional native scroll must also be corrected at display scale.
  await p.evaluate(() => { scroller.scrollTop += 1 / 2; });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  await p.evaluate(zoom => {
    // This move falls exactly between two representable scroll positions.
    scroller.style.top = `${2.5 / zoom}px`;
    document.getElementById('turns').append(document.createElement('div'));
  }, zoom);
  await p.waitForTimeout(100);
  const residual = await p.evaluate(() => anchor.getBoundingClientRect().top - anchorTop);
  assert.ok(residual >= 0 && residual <= 0.51, `rounded correction moved text by ${residual}px`);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('first response remains freely scrollable after receiving its conversation URL', async () => {
  const p = await fixture({ preserveScroll: true, route: '/' });
  await scrollFixture(p, { short: true });
  await p.locator('[data-composer-markdown]').fill('First prompt');
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  await p.evaluate(() => {
    history.replaceState({}, '', '/c/first-response');
    document.getElementById('turns').lastElementChild.style.height = '2400px';
    scroller.scrollTop = scroller.scrollHeight;
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 0);
  const bounds = await p.locator('#conversation-scroller').boundingBox();
  await p.mouse.move(bounds.x + 50, bounds.y + 100);
  await p.mouse.wheel(0, 300);
  await p.waitForFunction(() => scroller.scrollTop > 0 && scroller.style.overflowAnchor === '');
  await p.waitForTimeout(350);
  await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '3200px';
    scroller.scrollTo({ top: 700, behavior: 'instant' });
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 700);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('streaming response scrolls both ways over a horizontal source carousel', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.locator('[data-composer-markdown]').fill('Scroll over sources');
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  await p.evaluate(() => {
    const carousel = document.createElement('div');
    carousel.id = 'sources';
    carousel.style.cssText = 'height:120px;overflow-x:auto;width:280px';
    carousel.innerHTML = '<div style="width:900px;height:100px">Sources</div>';
    scroller.append(carousel);
    carousel.style.position = 'sticky';
    carousel.style.bottom = '0';
  });
  const bounds = await p.locator('#sources').boundingBox();
  await p.mouse.move(bounds.x + 40, bounds.y + 40);
  await p.mouse.wheel(0, 120);
  await p.waitForFunction(() => scroller.scrollTop > 600 && scroller.style.overflowAnchor === '');
  await p.waitForTimeout(350);
  const forward = await p.evaluate(() => scroller.scrollTop);
  await p.mouse.wheel(0, -180);
  await p.waitForFunction(previous => scroller.scrollTop < previous, forward);
  await p.waitForTimeout(350);
  await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '3200px';
    scroller.scrollTo({ top: 900, behavior: 'instant' });
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 900);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('wheel scrolling releases a pending streaming restoration without cancelling input', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.locator('[data-composer-markdown]').fill('Streaming wheel race');
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  await p.waitForTimeout(100);
  const result = await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '3200px';
    scroller.scrollTop = scroller.scrollHeight;
    const before = scroller.scrollTop;
    const accepted = scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 250 }));
    return { before, after: scroller.scrollTop, accepted, anchor: scroller.style.overflowAnchor };
  });
  assert.ok(result.before > 600, 'native jump is pending restoration');
  assert.equal(result.accepted, true);
  assert.equal(result.after, result.before, 'no synthetic wheel delta');
  assert.equal(result.anchor, '', 'the guard releases before native input');
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), result.before, 'queued restoration does not override the handoff');
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const reverse of [false, true]) for (const singleParagraph of [false, true]) {
  test(`very large text-only streaming reply scrolls midway (${reverse ? 'reverse' : 'normal'}, ${singleParagraph ? 'one clipped paragraph' : 'many paragraphs'})`, async () => {
    const p = await fixture({ preserveScroll: true, liveMarkup: true });
    await scrollFixture(p, { modern: true });
    await p.locator('[data-composer-markdown]').fill('Large text-only scroll test');
    await p.locator('[data-composer-markdown]').press('Enter');
    await sentCount(p, 1);
    await p.evaluate(({ reverse, singleParagraph }) => {
      scroller.style.width = '360px';
      if (reverse) {
        scroller.style.display = 'flex';
        scroller.style.flexDirection = 'column-reverse';
        document.getElementById('turns').style.flexShrink = '0';
      }
      window.reply = document.querySelector('[data-content-search-unit-key$=":assistant"]:last-child');
      const sentence = 'A long text-only response keeps growing while the reader moves through its middle. ';
      if (singleParagraph) {
        reply.innerHTML = '<p></p>';
        reply.firstChild.textContent = sentence.repeat(2000);
      } else {
        reply.replaceChildren(...Array.from({ length: 500 }, () => {
          const paragraph = document.createElement('p');
          paragraph.textContent = sentence.repeat(4);
          return paragraph;
        }));
      }
      window.streamTicks = 0;
      window.startStreaming = () => { window.streamTimer = setInterval(() => {
        // Native follow-to-bottom is conditional on still reading the end.
        // Once the user takes over, the extension must not simulate wheel input
        // or countermand the page's own scroll position.
        const following = reverse ? Math.abs(scroller.scrollTop) < 2
          : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2;
        if (singleParagraph) reply.firstChild.firstChild.appendData(sentence);
        else {
          const paragraph = document.createElement('p');
          paragraph.textContent = sentence;
          reply.append(paragraph);
        }
        streamTicks++;
        if (following) scroller.scrollTop = reverse ? 0 : scroller.scrollHeight;
      }, 120); };
    }, { reverse, singleParagraph });
    await p.waitForTimeout(100);
    const bounds = await p.locator('#conversation-scroller').boundingBox();
    await p.mouse.move(bounds.x + 100, bounds.y + 160);
    const toMiddle = await p.evaluate(({ reverse }) => {
      const range = scroller.scrollHeight - scroller.clientHeight;
      return (reverse ? -range / 2 : range / 2) - scroller.scrollTop;
    }, { reverse });
    // Establish the starting position before native streaming can race the
    // separate read of scrollTop and delivery of this large initial wheel.
    await p.mouse.wheel(0, toMiddle);
    await p.waitForFunction(() => {
      const range = scroller.scrollHeight - scroller.clientHeight;
      return Math.abs(Math.abs(scroller.scrollTop) - range / 2) <= 2
        && scroller.style.overflowAnchor === '';
    });
    await p.evaluate(() => startStreaming());
    await p.waitForTimeout(100);
    assert.ok(await p.evaluate(() => reply.textContent.length > 150000 && active));
    assert.equal(await p.evaluate(() => scroller.querySelectorAll('img,pre').length), 0);
    for (const delta of [240, -480, 360, -180]) {
      const before = await p.evaluate(() => ({ top: scroller.scrollTop, ticks: streamTicks }));
      await p.mouse.wheel(0, delta);
      // Native scrolling can animate and content growth can shift the reverse
      // flex origin. Check direction rather than synthetic exact pixel deltas.
      await p.waitForFunction(({ top, delta }) =>
        Math.sign(delta) * (scroller.scrollTop - top) > Math.abs(delta) / 3,
      { top: before.top, delta });
      await p.waitForFunction(ticks => streamTicks > ticks, before.ticks);
      await p.waitForTimeout(250);
      assert.equal(await p.evaluate(() => scroller.style.overflowAnchor), '');
    }
    await p.evaluate(() => clearInterval(streamTimer));
    assert.ok(await p.evaluate(() => {
      const range = scroller.scrollHeight - scroller.clientHeight;
      return Math.abs(scroller.scrollTop) > range / 3
        && Math.abs(scroller.scrollTop) < range * 2 / 3;
    }), 'the reader remains midway through the growing response');
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('nested code panes scroll themselves and hand off at their vertical edges', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.evaluate(() => {
    const pane = document.createElement('pre');
    pane.id = 'code-pane';
    pane.style.cssText = 'height:100px;overflow:auto;position:sticky;bottom:0;margin:0';
    pane.innerHTML = '<code style="display:block;height:600px">Long code</code>';
    scroller.append(pane);
    document.dispatchEvent(new Event('ghrc:before-composer-send'));
  });
  const bounds = await p.locator('#code-pane').boundingBox();
  await p.mouse.move(bounds.x + 40, bounds.y + 40);
  await p.mouse.wheel(0, 120);
  await p.waitForTimeout(250);
  assert.ok(await p.evaluate(() => document.getElementById('code-pane').scrollTop > 0));
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  await p.evaluate(() => {
    const pane = document.getElementById('code-pane');
    pane.scrollTop = pane.scrollHeight;
  });
  await p.mouse.wheel(0, 120);
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 720);
  await p.evaluate(() => { document.getElementById('code-pane').scrollTop = 0; });
  await p.mouse.wheel(0, -180);
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 540);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keyboard scrolling releases streaming protection and preserves native input', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.locator('[data-composer-markdown]').fill('Keyboard scrolling');
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  await p.evaluate(() => { scroller.tabIndex = 0; scroller.focus({ preventScroll: true }); });
  await p.keyboard.press('PageDown');
  await p.waitForTimeout(400);
  const position = await p.evaluate(() => scroller.scrollTop);
  assert.ok(position > 600);
  assert.equal(await p.evaluate(() => scroller.style.overflowAnchor), '');
  await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '3200px';
    scroller.scrollTo({ top: 1200, behavior: 'instant' });
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 1200);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keep scroll finds a conversation container before it overflows', async () => {
  const p = await fixture({ active: true, preserveScroll: true });
  await scrollFixture(p, { short: true });
  await enqueue(p, 'Long queued message. '.repeat(400), true);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  await p.waitForTimeout(450);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keep scroll through three long queued prompts and composer replacement', async () => {
  const p = await fixture({ active: true, preserveScroll: true });
  await scrollFixture(p, { modern: true });
  for (let i = 1; i <= 3; i++) await enqueue(p, `Queued message ${i}. ` + 'A long sentence. '.repeat(300), true);
  for (let i = 1; i <= 3; i++) {
    await p.evaluate(() => finish());
    await sentCount(p, i);
    await p.waitForTimeout(450);
    assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  }
  await p.waitForFunction(() => !document.querySelector('.ghrc-message-queue-editor'));
  assert.deepEqual(await p.evaluate(() => sent.map(text => text.slice(0, 17))), ['Queued message 1.', 'Queued message 2.', 'Queued message 3.']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keep scroll follows a replaced conversation scroller and releases on navigation', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.locator('[data-composer-markdown]').fill('Native click send');
  await p.getByRole('button', { name: 'Send prompt', exact: true }).click();
  await sentCount(p, 1);
  await p.evaluate(() => {
    const replacement = document.createElement('section');
    replacement.id = scroller.id;
    replacement.style.cssText = 'height:320px;overflow-y:auto;scroll-behavior:smooth';
    while (scroller.firstChild) replacement.append(scroller.firstChild);
    scroller.replaceWith(replacement);
    window.oldScroller = scroller;
    window.scroller = replacement;
    scroller.scrollTo({ top: 1800, behavior: 'instant' });
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  assert.equal(await p.evaluate(() => oldScroller.style.scrollBehavior), 'smooth');
  await p.evaluate(() => {
    history.pushState({}, '', '/c/another');
    document.getElementById('turns').append(document.createElement('div'));
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.style.scrollBehavior), 'smooth');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keep visible text steady in the live reverse-flex layout during long streaming replies', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p, { modern: true });
  await p.evaluate(() => {
    scroller.style.display = 'flex';
    scroller.style.flexDirection = 'column-reverse';
    document.getElementById('turns').style.flexShrink = '0';
    scroller.scrollTo({ top: -900, behavior: 'instant' });
    window.anchor = [...document.querySelectorAll('[data-message-author-role]')]
      .find(e => e.getBoundingClientRect().top >= scroller.getBoundingClientRect().top);
    window.anchorTop = anchor.getBoundingClientRect().top;
  });
  await p.locator('[data-composer-markdown]').fill('Reverse-layout long message. '.repeat(300));
  await p.locator('[data-composer-markdown]').press('Enter');
  await sentCount(p, 1);
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  for (const height of [1800, 2600, 4000]) {
    await p.evaluate(height => {
      document.getElementById('turns').lastElementChild.style.height = `${height}px`;
      scroller.scrollTo({ top: 0 });
    }, height);
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  }
  const previous = await p.evaluate(() => scroller.scrollTop);
  const bounds = await p.locator('#conversation-scroller').boundingBox();
  await p.mouse.move(bounds.x + 50, bounds.y + 100);
  await p.mouse.wheel(0, -250);
  await p.waitForFunction(previous => scroller.scrollTop < previous && scroller.style.overflowAnchor === '', previous);
  await p.waitForTimeout(350);
  await p.evaluate(() => {
    document.getElementById('turns').lastElementChild.style.height = '4800px';
    scroller.scrollTo({ top: 0, behavior: 'instant' });
  });
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('long queued prompts use text insertion before a native paste-to-file handler', async () => {
  const p = await fixture({ active: true, preserveScroll: true });
  await scrollFixture(p);
  await p.evaluate(() => {
    window.pasteConversions = 0;
    editor.addEventListener('paste', event => {
      if (event.clipboardData.getData('text/plain').length > 2000) {
        event.preventDefault();
        window.pasteConversions++;
        clear(); update();
      }
    });
  });
  const text = 'A very long queued sentence. '.repeat(350);
  await enqueue(p, text, true);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), [text.trim()]);
  assert.equal(await p.evaluate(() => pasteConversions), 0);
  assert.equal(await p.evaluate(() => scroller.scrollTop), 600);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keep visible text steady when the document itself scrolls', async () => {
  const p = await fixture({ preserveScroll: true });
  await scrollFixture(p);
  await p.evaluate(() => {
    scroller.style.height = 'auto';
    scroller.style.overflowY = 'visible';
    window.scrollTo({ top: 600, behavior: 'instant' });
    window.anchor = [...document.querySelectorAll('[data-message-author-role]')]
      .find(e => e.getBoundingClientRect().top >= 0);
    window.anchorTop = anchor.getBoundingClientRect().top;
    const native = addTurn;
    window.addTurn = (...args) => { native(...args); window.scrollTo(0, document.body.scrollHeight); };
  });
  await p.locator('[data-composer-markdown]').fill('Document scrolling test');
  // Focus can scroll the composer into view before Enter; preserve the reading
  // position present at the actual send gesture.
  await p.evaluate(() => { window.scrollTo({ top: 600, behavior: 'instant' }); });
  await p.evaluate(() => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await sentCount(p, 1);
  await p.waitForTimeout(100);
  assert.equal(await p.evaluate(() => anchor.getBoundingClientRect().top), await p.evaluate(() => anchorTop));
  assert.deepEqual(p.errors, []);
  await p.close();
});

async function enableAppMentions(page) {
  await page.evaluate(() => {
    window.sentApps = [];
    editor.addEventListener('paste', event => {
      const html = event.clipboardData.getData('text/html');
      if (!html) return;
      event.preventDefault();
      if (document.activeElement !== editor) throw new Error('Rich paste must target the native composer, not the draft overlay');
      document.execCommand('insertHTML', false, html);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
    button.addEventListener('click', () => {
      if (!window.active && !window.rejectSend) window.sentApps.push(
        [...editor.querySelectorAll('[app-mention-path]')].map(node => node.getAttribute('app-mention-path')));
    }, true);
  });
}


for (const active of [false, true]) {
  test(`clipboard rich app mention keeps plugin identity (${active ? 'queued' : 'immediate'})`, async () => {
    const p = await fixture({ active, clipboard: true });
    await enableAppMentions(p);
    await p.evaluate(() => {
      const plain = 'Review with CourtListener, then summarize';
      const html = '<p>Review with <span app-mention-path="app://plugin_courtlistener" app-mention-name="courtlistener" app-mention-display-name="CourtListener" data-prompt-link-href="app://plugin_courtlistener" contenteditable="false">CourtListener</span>, then summarize</p>';
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async read() {
          return [{ types: ['text/plain', 'text/html'], async getType(type) {
            return new Blob([type === 'text/plain' ? plain : html], { type });
          } }];
        },
        async readText() { throw Error('rich clipboard path must be used'); },
      } });
      if (!window.active) window.rejectQueueSave = true;
    });
    await p.locator('[data-composer-markdown]').fill('Keep existing draft');
    await p.locator('#ghrc-clipboard-send-button').click();
    if (active) {
      await p.locator('.ghrc-message-queue-editor').waitFor();
      const saved = await p.evaluate(() => structuredClone(storage));
      const entry = saved.queuedChatMessages['conversation:test'][0];
      assert.equal(entry.mentions[0].attributes['app-mention-path'], 'app://plugin_courtlistener');
      assert.equal(entry.text, 'Review with CourtListener, then summarize');
      assert.equal(await p.evaluate(() => read()), 'Keep existing draft');
      await p.evaluate(() => finish());
    }
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sentApps), [['app://plugin_courtlistener']]);
    assert.deepEqual(await p.evaluate(() => sent), ['Review with CourtListener, then summarize']);
    await p.waitForFunction(() => read() === 'Keep existing draft');
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('clipboard-only Markdown app links are sent as app mentions', async () => {
  const p = await fixture({ active: false, clipboard: true });
  await enableAppMentions(p);
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      readText: async () => 'Use [CourtListener](app://plugin_courtlistener) for this research',
    } });
  });
  await p.locator('#ghrc-clipboard-send-button').click();
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['Use CourtListener for this research']);
  assert.deepEqual(await p.evaluate(() => sentApps), [['app://plugin_courtlistener']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('clipboard refuses to flatten rich plugins when their positions cannot be mapped', async () => {
  const p = await fixture({ clipboard: true });
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async read() {
        return [{ types: ['text/plain', 'text/html'], async getType(type) {
          return new Blob([type === 'text/plain' ? 'A different prompt' : '<p><span app-mention-path="app://plugin_courtlistener">CourtListener</span></p>'], { type });
        } }];
      },
    } });
  });
  await p.locator('[data-composer-markdown]').fill('Keep existing draft');
  await p.locator('#ghrc-clipboard-send-button').click();
  await p.getByRole('button', { name: 'Clipboard plugin could not be preserved; paste manually' }).waitFor();
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => read()), 'Keep existing draft');
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 0);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const [label, connector] of [['Deep research', 'connector_openai_deep_research'], ['CourtListener', 'courtlistener']]) {
  test(`queued ${label} preserves app identity through storage and prompt edits`, async () => {
    let p = await fixture({ active: true });
    await enableAppMentions(p);
    await p.evaluate(({ label, connector }) => {
      editor.innerHTML = '<p><span contenteditable="false"></span> Investigate this topic</p>';
      const mention = editor.querySelector('span');
      mention.textContent = label;
      mention.setAttribute('app-mention-path', 'app://' + connector);
      mention.setAttribute('app-mention-name', connector);
      mention.setAttribute('app-mention-display-name', label);
      mention.setAttribute('data-prompt-link-href', 'app://' + connector);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }, { label, connector });
    await p.locator('[data-composer-markdown]').press('Enter');
    await p.locator('.ghrc-message-queue-editor').waitFor();
    const saved = await p.evaluate(() => structuredClone(storage));
    assert.equal(saved.queuedChatMessages['conversation:test'][0].mentions[0].attributes['app-mention-path'], 'app://' + connector);
    await p.close();
    p = await fixture({ active: true, stored: saved });
    await enableAppMentions(p);
    await p.locator('.ghrc-message-queue-editor').fill(label + ' Investigate another topic');
    await p.evaluate(() => {
      editor.innerHTML = '<p><span app-mention-path="app://draft-app" app-mention-name="draft-app" contenteditable="false">Draft app</span> Later draft</p>';
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      finish();
    });
    await sentCount(p, 1);
    assert.deepEqual(await p.evaluate(() => sentApps), [['app://' + connector]]);
    await p.waitForFunction(() => editor.querySelector('[app-mention-path="app://draft-app"]'));
    assert.equal(await p.evaluate(() => read()), 'Draft app Later draft');
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('standalone app chip without text queues and sends with plugin identity', async () => {
  const p = await fixture({ active: true });
  await enableAppMentions(p);
  await p.evaluate(() => {
    const chip = document.createElement('span');
    chip.innerHTML = '<span app-mention-path="app://connector_openai_deep_research" app-mention-name="connector_openai_deep_research" app-mention-display-name="Deep research">Deep research</span><button type="button" aria-label="Remove Deep research">×</button>';
    chip.querySelector('button').addEventListener('click', () => chip.remove());
    document.querySelector('form').prepend(chip);
  });
  await p.locator('#ghrc-message-queue-button').click();
  await p.locator('.ghrc-message-queue-editor').waitFor();
  const saved = await p.evaluate(() => storage.queuedChatMessages['conversation:test'][0]);
  assert.equal(saved.text, 'Deep research');
  assert.equal(saved.mentions[0].attributes['app-mention-path'], 'app://connector_openai_deep_research');
  assert.equal(await p.locator('form [app-mention-path]').count(), 0);
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentApps), [['app://connector_openai_deep_research']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('inline plugin alone queues by Enter without a prompt', async () => {
  const p = await fixture({ active: true });
  await enableAppMentions(p);
  await p.evaluate(() => {
    editor.innerHTML = '<p><span app-mention-path="app://courtlistener" app-mention-name="courtlistener" contenteditable="false">CourtListener</span></p>';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.locator('.ghrc-message-queue-editor').waitFor();
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'CourtListener');
  await p.evaluate(() => finish());
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sentApps), [['app://courtlistener']]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('app restoration failure keeps the message queued and pauses instead of sending plain text', async () => {
  const p = await fixture({ active: true });
  await p.evaluate(() => {
    editor.innerHTML = '<p><span app-mention-path="app://research" contenteditable="false">Research</span> Topic</p>';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.locator('.ghrc-message-queue-editor').waitFor();
  await p.evaluate(() => finish());
  await p.waitForFunction(() => storage.queuedChatMessagesPaused?.['conversation:test'] === true);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.locator('.ghrc-message-queue-editor').count(), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('inline edit reusing prompt-textarea cannot receive an automatic queued send', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Follow up after the response');
  await p.evaluate(() => {
    const editForm = document.createElement('form');
    editForm.innerHTML = '<div id="prompt-textarea" data-composer-markdown contenteditable="true">Earlier prompt</div><button type="button" aria-label="Send edit">Send edit</button>';
    document.getElementById('turns').prepend(editForm);
    window.editSends = 0;
    editForm.querySelector('button').addEventListener('click', () => { window.editSends++; });
    finish();
  });
  await p.waitForFunction(() => editSends > 0 || sent.length > 0);
  assert.equal(await p.evaluate(() => editSends), 0);
  assert.equal(await p.locator('#prompt-textarea').innerText(), 'Earlier prompt');
  assert.deepEqual(await p.evaluate(() => sent), ['Follow up after the response']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

// The queue briefly paints a textarea over the real composer while restoring
// a queued payload. Its background must not jump to the white page color.
for (const variant of [
  { name: 'dark theme without a painted form', expected: 'rgb(48, 48, 48)' },
  { name: 'separate composer backdrop', expected: 'rgb(35, 37, 43)' },
  { name: 'custom composer surface', expected: 'rgb(20, 40, 60)' },
]) {
  test(`queued draft overlay matches ${variant.name}`, async () => {
    const p = await fixture({ active: true });
    await enqueue(p, 'Queued send');
    const composer = p.locator('[data-composer-markdown]');
    await composer.fill('Keep editing this draft');
    await composer.focus();
    await p.evaluate(({ name }) => {
      document.documentElement.setAttribute('data-theme', 'dark');
      const form = document.querySelector('form');
      const host = form.parentElement;
      host.classList.add('composer-parent');
      document.body.style.backgroundColor = '#181818';
      if (name === 'separate composer backdrop') {
        const backdrop = document.createElement('div');
        backdrop.id = 'composer-background';
        backdrop.style.backgroundColor = 'rgb(35, 37, 43)';
        host.insertBefore(backdrop, form);
      } else if (name === 'custom composer surface') {
        form.style.backgroundColor = 'rgb(20, 40, 60)';
      }
      button.addEventListener('click', event => {
        if (window.active) return;
        event.stopImmediatePropagation();
        const payload = read().trim();
        window.setTimeout(() => {
          sent.push(payload);
          addTurn('user'); addTurn('assistant');
          clear(); window.active = true; update();
        }, 800);
      }, true);
      finish();
    }, variant);

    const overlay = p.locator('.ghrc-queue-live-draft');
    await overlay.waitFor({ timeout: 7000 });
    assert.equal(await overlay.evaluate(el => getComputedStyle(el).backgroundColor), variant.expected);
    assert.equal(await overlay.inputValue(), 'Keep editing this draft');
    await sentCount(p, 1);
    await p.waitForFunction(() => !document.querySelector('.ghrc-queue-live-draft'));
    assert.deepEqual(await p.evaluate(() => sent), ['Queued send']);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('queued sends preserve typing in an independent draft overlay', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Send queued payload');
  const composer = p.locator('[data-composer-markdown]');
  await composer.fill('Unsent draft');
  await composer.focus();
  await p.evaluate(() => {
    button.addEventListener('click', event => {
      if (window.active) return;
      event.stopImmediatePropagation();
      const payload = read().trim();
      window.acknowledgeQueuedSend = () => {
        sent.push(payload);
        addTurn('user'); addTurn('assistant');
        clear(); window.active = true; update();
      };
    }, true);
    finish();
  });

  const overlay = p.locator('.ghrc-queue-live-draft');
  await overlay.waitFor({ timeout: 7000 });
  assert.equal(await overlay.inputValue(), 'Unsent draft');
  assert.equal(await overlay.evaluate(el => document.activeElement === el), true);
  const initialHeight = (await overlay.boundingBox()).height;
  await overlay.fill(Array.from({ length: 8 }, (_, index) => `Draft line ${index + 1}`).join('\n'));
  const expandedHeight = (await overlay.boundingBox()).height;
  assert.ok(expandedHeight > initialHeight, 'the overlay grows with the draft');
  assert.equal((await composer.boundingBox()).height, expandedHeight, 'the composer reserves the same space');
  await overlay.fill('Short draft');
  assert.equal((await overlay.boundingBox()).height, initialHeight, 'deleting text shrinks the overlay');
  await overlay.fill('A wrapping draft with enough words to span several lines in a narrow composer. '.repeat(4));
  const wideHeight = (await overlay.boundingBox()).height;
  await composer.evaluate(el => { el.style.width = '180px'; });
  await p.waitForFunction(() => {
    const draft = document.querySelector('.ghrc-queue-live-draft');
    return Math.abs(draft.getBoundingClientRect().width - editor.getBoundingClientRect().width) < 1;
  });
  assert.ok((await overlay.boundingBox()).height > wideHeight, 'width changes reflow the draft');
  const scrollTop = await overlay.evaluate(async el => {
    el.scrollTop = 30;
    const expected = el.scrollTop;
    el.dispatchEvent(new Event('scroll'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return expected;
  });
  assert.ok(scrollTop > 0);
  assert.equal(await overlay.evaluate(el => el.scrollTop), scrollTop, 'resizing preserves draft scrolling');
  await overlay.fill('This remains an independent draft while sending');
  await p.evaluate(() => acknowledgeQueuedSend());
  await sentCount(p, 1);
  await p.waitForFunction(() => read() === 'This remains an independent draft while sending');
  await overlay.waitFor({ state: 'detached' });
  assert.deepEqual(await p.evaluate(() => sent), ['Send queued payload']);
  assert.equal(await overlay.count(), 0);
  assert.equal(await composer.evaluate(el => document.activeElement === el), true);
  assert.equal(await composer.evaluate(el => el.style.height), '', 'temporary height is cleared');
  assert.equal(await composer.evaluate(el => el.style.minHeight), '', 'temporary minimum height is cleared');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('automatic queue send rechecks completion after restoring the composer', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Wait for all work to finish');
  await p.evaluate(() => {
    editor.addEventListener('input', () => {
      if (read().trim() !== 'Wait for all work to finish' || window.changedDuringRestore) return;
      window.changedDuringRestore = true;
      addTurn('user'); addTurn('assistant');
      window.active = false; update();
    });
    finish();
  });
  await p.waitForFunction(() => window.changedDuringRestore);
  await p.waitForFunction(() => sent.length > 0 || storage.queuedChatMessagesPaused?.['conversation:test']);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Wait for all work to finish');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('Enter during queued delivery queues the overlay text without losing newer typing', async () => {
  const p = await fixture({ active: true });
  await enqueue(p, 'Send first');
  const composer = p.locator('[data-composer-markdown]');
  await composer.fill('Working draft');
  await composer.focus();
  await p.evaluate(() => {
    button.addEventListener('click', event => {
      if (window.active) return;
      event.stopImmediatePropagation();
      const payload = read().trim();
      window.setTimeout(() => {
        sent.push(payload);
        addTurn('user'); addTurn('assistant');
        clear(); window.active = true; update();
      }, 800);
    }, true);
    finish();
  });
  const overlay = p.locator('.ghrc-queue-live-draft');
  await overlay.waitFor({ timeout: 7000 });
  await overlay.fill('Queue me second');
  await overlay.press('Enter');
  await overlay.fill('New unfinished draft');
  await sentCount(p, 1);
  await p.waitForFunction(() => read() === 'New unfinished draft');
  await overlay.waitFor({ state: 'detached' });
  await p.waitForFunction(() => storage.queuedChatMessages?.['conversation:test']?.some(item => item.text === 'Queue me second'));
  assert.deepEqual(await p.evaluate(() => sent), ['Send first']);
  assert.equal(await p.locator('.ghrc-message-queue-editor').inputValue(), 'Queue me second');
  assert.deepEqual(p.errors, []);
  await p.close();
});


test('details sidebar completion cannot release a queued prompt during main-conversation generation', async () => {
  const p = await fixture({ active: true });
  await p.locator('[data-composer-markdown]').fill('After the main reply');
  await p.evaluate(() => {
    document.getElementById('turns').setAttribute('aria-label', 'Conversation');
    const turn = document.querySelector('[data-testid^="conversation-turn-"]:last-child');
    turn.insertAdjacentHTML('beforeend', '<div role="status">•••</div>');
    // The native composer can briefly show Send when details opens.
    button.dataset.testid = 'send-button';
    button.setAttribute('aria-label', 'Send prompt');
    const details = document.createElement('aside');
    details.innerHTML = '<div data-message-author-role="assistant"><button aria-label="Copy">Copy details</button></div>';
    document.body.append(details);
  });
  await p.locator('[data-composer-markdown]').press('Enter');
  await p.locator('.ghrc-message-queue-editor').waitFor({ timeout: 2000 });
  await p.waitForTimeout(2000);
  assert.deepEqual(await p.evaluate(() => sent), []);
  assert.equal(await p.evaluate(() => stops), 0);
  await p.evaluate(() => {
    document.querySelector('[role="status"]').remove();
    document.querySelector('#turns [data-testid^="conversation-turn-"]:last-child')
      .insertAdjacentHTML('beforeend', '<button data-testid="copy-turn-action-button">Copy</button>');
    window.active = false;
    update();
  });
  await sentCount(p, 1);
  assert.deepEqual(await p.evaluate(() => sent), ['After the main reply']);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the Dot composer without a recognized form keeps its draft and does not report an action error', async () => {
  const p = await fixture({ route: '/dots/synthetic' });
  try {
    const warnings = [];
    p.on('console', message => {
      if (message.type() === 'warning' && message.text().includes('Flawless ChatGPT action failed'))
        warnings.push(message.text());
    });
    await p.evaluate(() => {
      const composer = document.querySelector('[data-composer-markdown]');
      const form = composer.closest('form');
      form.before(composer);
      form.remove();
    });
    await p.getByRole('textbox').fill('Synthetic Dot draft');
    const queued = await p.evaluate(() => __ghrcMessageQueue.enqueueComposerMessage());
    assert.deepEqual(warnings, []);
    assert.equal(queued, false);
    assert.equal(await p.getByRole('textbox').textContent(), 'Synthetic Dot draft');
    assert.deepEqual(await p.evaluate(() => Object.values(storage.queuedChatMessages || {}).flat()), []);
    assert.deepEqual(p.errors, []);
  } finally {
    await p.close();
  }
});
