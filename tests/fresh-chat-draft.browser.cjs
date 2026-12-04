const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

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
    await page.addScriptTag({ path: path.join(__dirname, '../js/composer/fresh-chat-draft.js') });
    const input = page.locator('#prompt-textarea');
    await input.evaluate(node => {
      node.innerHTML = '<p><span class="ProseMirror-widget" contenteditable="false"><span contenteditable="false"></span></span>Restored draft</p>';
    });
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search');

    await input.click();
    await page.keyboard.type('Intentional draft');
    assert.equal(await input.textContent(), 'Intentional draft');
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    await input.evaluate(node => { node.textContent = 'Late restore'; });
    await page.waitForFunction(() => !document.querySelector('#prompt-textarea').textContent);
    await input.click();
    await page.keyboard.type('New intentional draft');
    await page.waitForTimeout(250);
    assert.equal(await input.textContent(), 'New intentional draft');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
