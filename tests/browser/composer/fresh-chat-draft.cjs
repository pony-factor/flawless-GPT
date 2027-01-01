const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

test('a normal new window preserves an unattributed draft with an empty attachment area', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<form><div data-testid="composer-attachments"></div>
        <div id="prompt-textarea" contenteditable="true"><p>Restored draft</p></div>
        <button type="button" data-testid="composer-attachment-button">Add files and more</button>
      </form>`,
    }));
    const source = await context.newPage();
    await source.goto('https://chatgpt.com/c/original');
    const opened = source.waitForEvent('popup');
    await source.evaluate(() => { window.open('/', '_blank', 'popup'); });
    const fresh = await opened;
    await fresh.waitForLoadState();
    await fresh.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop() {} };
    });
    await fresh.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    assert.equal(await fresh.locator('#prompt-textarea').textContent(), 'Restored draft');
    assert.equal(await source.locator('#prompt-textarea').textContent(), 'Restored draft');
    assert.equal(await fresh.getByRole('button', { name: 'Add files and more' }).isVisible(), true);
  } finally {
    await browser.close();
  }
});

test('native Chromium deletion, focus preservation, and repeat New Chat', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<input id="search"><button data-testid="create-new-chat-button">New chat</button><form><div id="prompt-textarea" contenteditable="true" style="min-height:30px"></div></form>',
    }));
    await page.goto('https://chatgpt.com/');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop() {} };
    });
    await page.locator('#search').focus();
    await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    const input = page.locator('#prompt-textarea');
    await input.evaluate(node => {
      node.innerHTML = '<p><span class="ProseMirror-widget" contenteditable="false"><span contenteditable="false"></span></span>Spellcheck Only</p><p>Spellcheck this GitHub issue or pull request draft.</p><p>Input JSON: {"title":"Fixture"}</p>';
    });
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search');

    await input.click();
    await page.keyboard.type('Intentional draft');
    assert.equal(await input.textContent(), 'Intentional draft');
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    await input.evaluate(node => { node.textContent = 'Intentional draft'; });
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    await input.evaluate(node => { node.textContent = 'Different restored draft'; });
    await page.waitForTimeout(250);
    assert.equal(await input.textContent(), 'Different restored draft');
    await input.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.type('New intentional draft');
    await page.waitForTimeout(250);
    assert.equal(await input.textContent(), 'New intentional draft');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('a separate root tab clears a generated restored Spellcheck draft without modifying the source', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    const draft = '<p><span contenteditable="false" app-mention-path="app://plugin_43d792ea86848191ab2ffc62c8fcd3c7">Spellcheck Only</span></p>'
      + '<p>Spellcheck this GitHub issue or pull request draft.</p><p>Input JSON: {"title":"Example","body":"Example"}</p>';
    const body = '<form><div id="prompt-textarea" contenteditable="true" style="min-height:30px"></div></form>';
    await context.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body }));
    const source = await context.newPage();
    await source.goto('https://chatgpt.com/c/original');
    const original = source.locator('#prompt-textarea');
    await original.evaluate((input, value) => { input.innerHTML = value; }, draft);

    const fresh = await context.newPage();
    const errors = [];
    fresh.on('pageerror', error => errors.push(error.message));
    await fresh.goto('https://chatgpt.com/');
    await fresh.evaluate(() => { window.__ghrcExtensionContext = { active: () => true, onStop() {} }; });
    await fresh.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    const restored = fresh.locator('#prompt-textarea');
    await restored.evaluate((input, value) => {
      input.innerHTML = value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }, draft);
    await fresh.waitForFunction(() => !document.querySelector('#prompt-textarea')?.textContent);
    assert.match(await original.textContent(), /Input JSON/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('late duplicate plaintext comment restores clear without touching user typing', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    const body = '<form><div id="prompt-textarea" contenteditable="true" style="min-height:30px"></div></form>';
    await context.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body }));
    const page = await context.newPage();
    await page.goto('https://chatgpt.com/');
    const comment = 'Spellcheck Only\nSpellcheck this GitHub issue or pull request comment.\nInput JSON: {"body":"Example"}';
    const draft = comment + "\n\n" + comment;
    await page.evaluate(value => {
      localStorage.setItem('synthetic-previous-draft', value);
      window.__ghrcExtensionContext = { active: () => true, onStop() {} };
    }, draft);
    await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    const input = page.locator('#prompt-textarea');
    await input.evaluate(node => {
      node.dispatchEvent(new InputEvent('input', { bubbles: true }));
      setTimeout(() => {
        node.textContent = localStorage.getItem('synthetic-previous-draft');
        node.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }, 60);
    });
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    await page.waitForTimeout(150);
    assert.equal(await input.textContent(), '');
    assert.equal(await page.evaluate(() => localStorage.getItem('synthetic-previous-draft')), draft);
    await input.click();
    await page.keyboard.type('Keep my new draft');
    await input.evaluate(node => node.dispatchEvent(new InputEvent('input', { bubbles: true })));
    await page.waitForTimeout(150);
    assert.equal(await input.textContent(), 'Keep my new draft');
  } finally { await browser.close(); }
});

test('fresh tabs clear restored blank-title Spellcheck jobs but existing and explicit-launch tabs keep them', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    const plain = 'Spellcheck Only\nGenerate a title and proofread this GitHub issue or pull request draft.\n'
      + 'The title is blank: generate a concise, specific 4–12 word title that describes the body.\n'
      + 'Input JSON: {"title":"","body":"Fixture"}';
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<form><div id="prompt-textarea" contenteditable="true" style="min-height:30px"></div></form>',
    }));
    for (const [suffix, withChip, shouldClear] of [
      ['/c/previous', true, false],
      ['/?fractured-spellcheck=job', false, false],
      ['/', true, true],
      ['/', false, true],
    ]) {
      const page = await context.newPage();
      await page.goto('https://chatgpt.com' + suffix);
      await page.evaluate(() => {
        window.__ghrcExtensionContext = { active: () => true, onStop() {} };
      });
      await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
      const input = page.locator('#prompt-textarea');
      await input.evaluate((node, { draft, withChip }) => {
        if (withChip) {
          node.innerHTML = '<p><span contenteditable="false" app-mention-path="app://plugin_43d792ea86848191ab2ffc62c8fcd3c7">Spellcheck Only</span></p>';
          node.append(document.createTextNode(draft.replace(/^Spellcheck Only\n/, '')));
        } else {
          node.textContent = draft;
        }
        node.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }, { draft: plain, withChip });
      if (shouldClear) {
        await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent, null, { timeout: 1200 });
        assert.equal(await input.textContent(), '');
      } else {
        await page.waitForTimeout(150);
        assert.match(await input.textContent(), /Input JSON:/);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('only opted-in, browser-confirmed new tabs clear ordinary text, and can restore it', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    let markup;
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html', body: markup,
    }));
    for (const [enabled, allowed, suffix, expected, rich] of [
      [true, true, '/', true],
      [false, true, '/', false],
      [true, false, '/', false],
      [true, true, '/c/conversation', false],
      [true, true, '/?prompt=explicit', false],
      [true, true, '/', false, 'attachment'],
      [true, true, '/', false, 'formatting'],
      [true, true, '/', false, 'heading'],
      [true, true, '/', false, 'styled'],
    ]) {
      const page = await context.newPage();
      const formats = { formatting: '<strong>Draft from another tab</strong>',
        heading: '<h2>Draft from another tab</h2>', styled: '<p style="color: red">Draft from another tab</p>' };
      markup = formats[rich]
        ? '<form><div id="prompt-textarea" contenteditable="true">' + formats[rich] + '</div></form>'
        : '<form><textarea id="prompt-textarea">Draft from another tab</textarea>' +
          (rich === 'attachment' ? '<span data-filename="example.png">example.png</span>' : '') + '</form>';
      await page.goto('https://chatgpt.com' + suffix);
      await page.evaluate(({ enabled, allowed }) => {
        window.__ghrcExtensionContext = { active: () => true, onStop() {} };
        window.chrome = {
          storage: { local: { get: async () => ({ blankNewBrowserTabs: enabled }) } },
          runtime: { sendMessage: async () => ({ allowed }) },
        };
      }, { enabled, allowed });
      await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
      const input = page.locator('#prompt-textarea');
      const restore = page.getByRole('button', { name: 'Restore previous draft' });
      if (expected) {
        await restore.waitFor();
        assert.equal(await input.inputValue(), '');
        await input.fill('A new intentional draft');
        assert.equal(await restore.isDisabled(), true);
        await input.fill('');
        await restore.click();
        assert.equal(await input.inputValue(), 'Draft from another tab');
        assert.equal(await restore.count(), 0);
      } else {
        await page.waitForTimeout(150);
        assert.equal(await (formats[rich] ? input.textContent() : input.inputValue()), 'Draft from another tab');
        assert.equal(await restore.count(), 0);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('a verified fresh tab retries when the editor cannot yet receive focus', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<form><div id="prompt-textarea" contenteditable="true"><p>Restored plain draft</p></div></form>',
    }));
    const page = await context.newPage();
    await page.goto('https://chatgpt.com/');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop() {} };
      window.chrome = {
        storage: { local: { get: async () => ({ blankNewBrowserTabs: true }) } },
        runtime: { sendMessage: async () => ({ allowed: true }) },
      };
      const input = document.querySelector('#prompt-textarea');
      input.focus = () => { document.documentElement.dataset.focusAttempted = 'true'; };
    });
    await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    await page.waitForSelector('html[data-focus-attempted]');
    const input = page.locator('#prompt-textarea');
    assert.equal(await input.textContent(), 'Restored plain draft');
    await input.evaluate(node => { delete node.focus; });
    const restore = page.getByRole('button', { name: 'Restore previous draft' });
    await restore.waitFor({ timeout: 2000 });
    assert.equal(await input.textContent(), '');
    await restore.click();
    assert.equal(await input.textContent(), 'Restored plain draft');
  } finally {
    await browser.close();
  }
});

test('typing after a failed startup focus attempt cancels the pending clear', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<form><div id="prompt-textarea" contenteditable="true"><p>Restored plain draft</p></div></form>',
    }));
    const page = await context.newPage();
    await page.goto('https://chatgpt.com/');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop() {} };
      window.chrome = {
        storage: { local: { get: async () => ({ blankNewBrowserTabs: true }) } },
        runtime: { sendMessage: async () => ({ allowed: true }) },
      };
      document.querySelector('#prompt-textarea').focus = () => {
        document.documentElement.dataset.focusAttempted = 'true';
      };
    });
    await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
    await page.waitForSelector('html[data-focus-attempted]');
    const input = page.locator('#prompt-textarea');
    await input.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' typed by the user');
    await input.evaluate(node => { delete node.focus; });
    await page.waitForTimeout(250);
    assert.match(await input.textContent(), /typed by the user/);
    assert.equal(await page.getByRole('button', { name: 'Restore previous draft' }).count(), 0);
  } finally {
    await browser.close();
  }
});

test('only reversible ChatGPT-generated link decorations count as plain startup drafts', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const context = await browser.newContext();
    const link = '<span data-rich-text-generated-autolink="" text-link-href="https://example.com/path"'
      + ' data-layout="inline" class="inline-url"><span class="label">https://example.com/path</span></span>';
    const widget = '<span aria-hidden="true" class="ProseMirror-widget" contenteditable="false"'
      + ' data-inline-url-icon="" data-layout="inline"></span>';
    const draft = '<p><span data-prompt-literal-paste="">Paste:<br>' + link + widget + '</span></p>';
    let markup;
    await context.route('https://chatgpt.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<form><div id="prompt-textarea" contenteditable="true" style="white-space:pre-wrap">' + markup + '</div></form>',
    }));
    for (const [name, html, eligible] of [
      ['generated link and empty adjacent widget', draft, true],
      ['generated link with nested inert icon decoration', draft.replace('data-layout="inline"></span>',
        'data-layout="inline"><span class="icon"><svg aria-hidden="true" focusable="false" viewBox="0 0 12 12">'
        + '<path d="M0 0h2v2" fill="currentColor"/></svg></span></span>'), true],
      ['icon with custom attribution', draft.replace('data-layout="inline"></span>',
        'data-layout="inline"><span class="icon" title="Explicit label"></span></span>'), false],
      ['icon with an embedded link', draft.replace('data-layout="inline"></span>',
        'data-layout="inline"><svg><a href="https://example.com/"> </a></svg></span>'), false],
      ['icon with remote SVG content', draft.replace('data-layout="inline"></span>',
        'data-layout="inline"><svg><use href="https://example.com/remote.svg#icon"/></svg></span>'), false],
      ['literal paste without links', '<p><span data-prompt-literal-paste="">Plain pasted text</span></p>', true],
      ['icon with external paint', draft.replace('data-layout="inline"></span>',
        'data-layout="inline"><svg><path fill="url(https://example.com/paint.svg#paint)"/></svg></span>'), false],
      ['named generated link', draft.replace('>https://example.com/path</span>', '>Display label</span>'), false],
      ['manual link', draft.replace('data-rich-text-generated-autolink="" ', ''), false],
      ['manual anchor', '<p><a href="https://example.com/path">https://example.com/path</a></p>', false],
      ['relative destination', draft.replace('text-link-href="https://example.com/path"', 'text-link-href="/path"'), false],
      ['invalid destination', draft.replace('text-link-href="https://example.com/path"', 'text-link-href="(:invalid"'), false],
      ['different query', draft.replace('text-link-href="https://example.com/path"', 'text-link-href="https://example.com/path?q=different"'), false],
      ['unknown link attribute', draft.replace('data-layout="inline" class="inline-url"', 'data-layout="inline" title="explicit" class="inline-url"'), false],
      ['styled paragraph', draft.replace('<p>', '<p style="color:red">'), false],
      ['formatting inside generated link', draft.replace('>https://example.com/path</span>', '><strong>https://example.com/path</strong></span>'), false],
      ['labelled widget', draft.replace('data-layout="inline"></span>', 'data-layout="inline">Icon label</span>'), false],
      ['unassociated widget', '<p>Ordinary pasted draft' + widget + '</p>', false],
      ['literal wrapper with unknown metadata', draft.replace('data-prompt-literal-paste=""', 'data-prompt-literal-paste="" data-app-mention=""'), false],
      ['attachment', draft + '<p><span data-filename="attachment.pdf">attachment.pdf</span></p>', false],
    ]) {
      markup = html;
      const page = await context.newPage();
      await page.goto('https://chatgpt.com/');
      const input = page.locator('#prompt-textarea');
      const before = await input.innerText();
      const beforeHTML = await input.innerHTML();
      await page.evaluate(() => {
        window.__ghrcExtensionContext = { active: () => true, onStop() {} };
        window.chrome = {
          storage: { local: { get: async () => ({ blankNewBrowserTabs: true }) } },
          runtime: { sendMessage: async () => ({ allowed: true }) },
        };
      });
      await page.addScriptTag({ path: path.join(__dirname, '../../../js/composer/fresh-chat-draft.js') });
      const restore = page.getByRole('button', { name: 'Restore previous draft' });
      if (eligible) {
        await restore.waitFor({ timeout: 1200 });
        assert.equal(await input.textContent(), '', name);
        await restore.click();
        assert.equal(await input.innerText(), before, name);
      } else {
        await page.waitForTimeout(160);
        assert.equal(await input.innerHTML(), beforeHTML, name);
        assert.equal(await restore.count(), 0, name);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
