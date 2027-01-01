const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const scripts = ["js/core/extension-context.js", "js/research/manual-import.js"]
  .map(file => fs.readFileSync(path.join(__dirname, "../../..", file), "utf8"));
const key = "ghrc-manual-deep-research-first-turn";
const mention = '<span app-mention-path="app://connector_openai_deep_research">Deep research</span>';
const draft = '<div id="prompt-textarea" contenteditable="true">Research this topic' + mention + '</div>';
const turn = '<article data-message-author-role="user">First submitted prompt</article>';
let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
});
after(async () => { await browser?.close(); });

async function fixture(t, blocked) {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "warning") errors.push(message.text());
  });
  await page.route("https://manual-research.test/**", route => route.fulfill({
    contentType: "text/html",
    body: new URL(route.request().url()).pathname === "/" ? draft : turn,
  }));
  await page.addInitScript(({blocked}) => {
    window.calls = [];
    window.storageAttempts = 0;
    if (blocked) Object.defineProperty(window, "sessionStorage", {
      get() {
        window.storageAttempts++;
        throw new DOMException("Storage is disabled in this fixture", "SecurityError");
      },
    });
    window.chrome = {
      runtime: {
        id: "fixture",
        async sendMessage(message) {
          window.calls.push(message);
          return { ok: true, job: null };
        },
      },
      storage: {
        local: { get: async () => ({ researchPublisherEnabled: true }) },
        onChanged: { addListener() {} },
      },
    };
  }, {blocked});
  await page.goto("https://manual-research.test/");
  await page.clock.install();
  async function loadScripts() {
    for (const content of scripts) await page.addScriptTag({ content });
    await page.clock.runFor(1600);
  }
  await loadScripts();
  return {page, errors, loadScripts};
}

async function navigateWithFirstTurn(page) {
  await page.evaluate(html => {
    history.pushState({}, "", "/c/fixture");
    document.body.innerHTML = html;
  }, turn);
  await page.clock.runFor(3100);
}
const starts = page => page.evaluate(() => window.calls.filter(call => call.type === "start-manual-research"));

for (const blocked of [false, true]) {
  test(`manual research imports only once across client navigation (storage blocked: ${blocked})`, async t => {
    const {page, errors, loadScripts} = await fixture(t, blocked);
    if (!blocked) assert.ok(await page.evaluate(key => sessionStorage.getItem(key), key));
    await navigateWithFirstTurn(page);
    assert.deepEqual(await starts(page), [{type: "start-manual-research", title: "First submitted prompt"}]);
    if (blocked) assert.equal(await page.evaluate(() => window.storageAttempts), 1);
    else assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), null);
    await page.reload();
    await loadScripts();
    assert.deepEqual(await starts(page), [], "reloading an already imported turn must not duplicate it");
    assert.deepEqual(errors, []);
  });

  test(`replacing the research mention with ordinary text disarms import (storage blocked: ${blocked})`, async t => {
    const {page, errors} = await fixture(t, blocked);
    await page.locator("#prompt-textarea").fill("Ordinary draft");
    await page.clock.runFor(1600);
    await navigateWithFirstTurn(page);
    assert.deepEqual(await starts(page), []);
    assert.deepEqual(errors, []);
  });

  test(`full document navigation preserves only a persistent marker (storage blocked: ${blocked})`, async t => {
    const {page, errors, loadScripts} = await fixture(t, blocked);
    await page.goto("https://manual-research.test/c/fixture");
    await loadScripts();
    assert.equal((await starts(page)).length, blocked ? 0 : 1);
    assert.deepEqual(errors, []);
  });
}
