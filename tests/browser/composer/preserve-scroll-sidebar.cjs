// Run with Playwright installed: node --test tests/browser/composer/preserve-scroll-sidebar.cjs
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const source = fs.readFileSync(path.join(__dirname, '../../../js/composer/preserve-scroll-on-send.js'), 'utf8');
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: true,
  });
});
after(async () => { await browser?.close(); });

async function fixture(withConversation, trackResizeWrites = false) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const links = Array.from({ length: 75 }, (_, i) =>
    `<a href="/c/history-${i}">History ${i}</a>`).join('');
  await page.route('https://chatgpt.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: `
      <style>
        html, body { margin: 0; height: 100%; overflow: hidden; }
        aside { position: fixed; inset: 0 auto 0 0; width: 260px; overflow-y: auto; }
        nav a { display: block; height: 32px; }
        main { margin-left: 290px; height: 100vh; }
        #conversation-scroller { max-height: 300px; overflow-y: auto; }
        article { height: 100px; }
      </style>
      <aside id="sidebar" class="overflow-y-auto"><nav id="history">${links}</nav></aside>
      <main>
        <div id="conversation-scroller">
          ${withConversation ? Array.from({ length: 12 }, (_, i) =>
            `<article data-testid="conversation-turn-${i}"><div data-message-author-role="assistant">Reply ${i}</div></article>`).join('') : ''}
        </div>
        <button data-testid="send-button">Send</button>
      </main>
    `,
  }));
  await page.goto('https://chatgpt.com/c/sidebar-scroll-test');
  await page.evaluate(trackResizeWrites => {
    if (trackResizeWrites) {
      const NativeResizeObserver = window.ResizeObserver;
      let deliveringResize = false;
      window.resizeScrollWrites = 0;
      window.ResizeObserver = class extends NativeResizeObserver {
        constructor(callback) {
          super((entries, observer) => {
            deliveringResize = true;
            try { callback(entries, observer); }
            finally { deliveringResize = false; }
          });
        }
      };
      const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      Object.defineProperty(Element.prototype, 'scrollTop', {
        ...scrollTop,
        set(value) {
          if (deliveringResize) window.resizeScrollWrites++;
          scrollTop.set.call(this, value);
        },
      });
    }
    window.chrome = {
      storage: {
        local: { async get(defaults) { return { ...defaults, preserveScrollPositionOnSend: true }; } },
        onChanged: { addListener() {} },
      },
    };
  }, trackResizeWrites);
  await page.addScriptTag({ content: source });
  await page.waitForTimeout(25);
  return { page, errors };
}

test('response resizes preserve the reading position without scrolling during resize delivery', async () => {
  const { page, errors } = await fixture(true, true);
  await page.locator('#conversation-scroller').evaluate(el => { el.scrollTop = 400; });
  await page.locator('[data-testid="send-button"]').click();
  await page.waitForTimeout(400);
  const anchor = page.locator('[data-testid="conversation-turn-4"]');
  const before = await anchor.evaluate(el => el.getBoundingClientRect().top);
  // A previously collapsed response expands above the visible reading block.
  await page.evaluate(() => {
    // A stylesheet update changes layout without waking the DOM observer first.
    document.styleSheets[0].insertRule('[data-testid="conversation-turn-0"] { height: 220px; }');
  });
  await page.waitForFunction(top => {
    const anchor = document.querySelector('[data-testid="conversation-turn-4"]');
    return Math.abs(anchor.getBoundingClientRect().top - top) < 1;
  }, before);
  assert.equal(await page.evaluate(() => window.resizeScrollWrites), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('sending a follow-up guards the scrolling ancestor of a non-scrolling conversation wrapper', async () => {
  const { page, errors } = await fixture(true);
  const scroller = page.locator('#conversation-scroller');
  await scroller.evaluate(el => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('aria-label', 'Conversation');
    wrapper.style.overflowX = 'auto';
    wrapper.append(...el.children);
    el.append(wrapper);
    el.scrollTop = 400;
    document.querySelector('[data-testid="send-button"]').onclick = () => { el.scrollTop = el.scrollHeight; };
  });
  await page.locator('[data-testid="send-button"]').click();
  await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop === 400,
    null, { timeout: 2000 });
  assert.deepEqual(errors, []);
  await page.close();
});

test('a streaming follow-up keeps the visible paragraph when ChatGPT remounts the conversation', async () => {
  const { page, errors } = await fixture(true);
  const paragraph = page.locator('[data-testid="conversation-turn-4"] p');
  await page.locator('#conversation-scroller').evaluate(el => {
    for (const article of el.children) article.innerHTML = '<p>Visible reply text</p>';
    el.scrollTop = 400;
    document.querySelector('[data-testid="send-button"]').onclick = () => {
      const replacement = el.cloneNode(true);
      replacement.firstElementChild.style.height = '220px';
      el.replaceWith(replacement);
      replacement.scrollTop = replacement.scrollHeight;
    };
  });
  const before = await paragraph.evaluate(el => el.getBoundingClientRect().top);
  await page.locator('[data-testid="send-button"]').click();
  await page.waitForFunction(top => {
    const anchor = document.querySelector('[data-testid="conversation-turn-4"] p');
    return Math.abs(anchor.getBoundingClientRect().top - top) < 1;
  }, before, { timeout: 2000 });
  assert.deepEqual(errors, []);
  await page.close();
});

test('a Work follow-up keeps the timeline anchor across temporary turn eviction', async () => {
  const { page, errors } = await fixture(false);
  const scroller = page.locator('#conversation-scroller');
  await scroller.evaluate(el => {
    el.setAttribute('data-app-action-timeline-scroll', '');
    el.innerHTML = `<div aria-label="Conversation">${Array.from({ length: 12 }, (_, i) =>
      `<article data-turn-key="turn-${i}"><p>Reply ${i}</p></article>`).join('')}</div>`;
    el.scrollTop = 400;
    document.querySelector('[data-testid="send-button"]').onclick = () => {
      const anchor = el.querySelector('[data-turn-key="turn-4"]');
      const placeholder = document.createElement('article');
      anchor.replaceWith(placeholder);
      el.scrollTop = el.scrollHeight;
      window.restoreTurn = () => {
        placeholder.replaceWith(anchor.cloneNode(true));
        el.querySelector('[data-turn-key="turn-0"]').style.height = '220px';
      };
    };
  });
  const paragraph = scroller.locator('[data-turn-key="turn-4"] p');
  const before = await paragraph.evaluate(el => el.getBoundingClientRect().top);
  await page.locator('[data-testid="send-button"]').click();
  await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop === 400);
  await page.evaluate(() => window.restoreTurn());
  await page.waitForFunction(top => {
    const anchor = document.querySelector('[data-turn-key="turn-4"] p');
    return Math.abs(anchor.getBoundingClientRect().top - top) < 1;
  }, before, { timeout: 2000 });
  assert.deepEqual(errors, []);
  await page.close();
});

for (const withConversation of [false, true]) {
  test(`chat history scrolls with ${withConversation ? 'active conversation guard' : 'empty chat fallback'}`, async () => {
    const { page, errors } = await fixture(withConversation);
    if (withConversation) {
      await page.locator('[data-testid="send-button"]').click();
    }
    const history = page.locator('#sidebar');
    assert.equal(await history.evaluate(el => el.scrollTop), 0);

    // The sidebar must never have its wheel input cancelled by the
    // conversation scroll guard, even when it is the largest scroll pane.
    const cancelled = await page.locator('#history').evaluate(el => {
      const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 180 });
      el.dispatchEvent(wheel);
      return wheel.defaultPrevented;
    });
    assert.equal(cancelled, false);

    await page.mouse.move(125, 240);
    await page.mouse.wheel(0, 280);
    await page.waitForFunction(() => document.querySelector('#sidebar').scrollTop > 0);
    const afterDown = await history.evaluate(el => el.scrollTop);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(previous => document.querySelector('#sidebar').scrollTop < previous, afterDown);

    if (withConversation) {
      await page.mouse.move(400, 100);
      await page.mouse.wheel(0, 140);
      await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop > 0);
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('main conversation remains scrollable after assistant details opens beside it', async () => {
  const { page, errors } = await fixture(true);
  await page.locator('#conversation-scroller').evaluate(el => {
    el.setAttribute('aria-label', 'Conversation');
    el.scrollTop = 400;
  });
  await page.locator('[data-testid="send-button"]').click();
  await page.evaluate(() => {
    const details = document.createElement('div');
    details.id = 'details';
    details.style.cssText = 'position:fixed;right:0;top:0;width:200px;height:300px;overflow-y:scroll';
    details.innerHTML = '<div data-message-author-role="assistant" style="height:1500px">Entity details</div>';
    document.body.append(details);
  });
  await page.mouse.move(400, 100);
  await page.mouse.wheel(0, -180);
  await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop < 350, null, { timeout: 2000 });
  const mainTop = await page.locator('#conversation-scroller').evaluate(el => el.scrollTop);
  await page.mouse.move(900, 100);
  await page.mouse.wheel(0, 180);
  await page.waitForFunction(() => document.getElementById('details').scrollTop > 0);
  assert.equal(await page.locator('#conversation-scroller').evaluate(el => el.scrollTop), mainTop);
  assert.deepEqual(errors, []);
  await page.close();
});

test('wheel input stays native before and after sending a follow-up', async () => {
  const { page, errors } = await fixture(true);
  const visibleReply = page.locator('[data-testid="conversation-turn-4"]');
  await page.locator('#conversation-scroller').evaluate(el => { el.scrollTop = 400; });
  const wheelWasCancelled = () => visibleReply.evaluate(el => !el.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 5 }),
  ));
  assert.equal(await wheelWasCancelled(), false, 'idle wheel input');
  await page.locator('[data-testid="send-button"]').click();
  assert.equal(await wheelWasCancelled(), false, 'wheel input during a send');
  await page.mouse.move(400, 100);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop > 400);
  assert.deepEqual(errors, []);
  await page.close();
});

test('the send guard releases when the response finishes', async () => {
  const { page, errors } = await fixture(true);
  const scroller = page.locator('#conversation-scroller');
  await scroller.evaluate(el => {
    const stop = document.createElement('button');
    stop.setAttribute('aria-label', 'Stop');
    document.querySelector('[data-testid="send-button"]').onclick = () => {
      el.scrollTop = el.scrollHeight;
      el.after(stop);
    };
    window.finishResponse = () => stop.remove();
    el.scrollTop = 400;
  });
  await page.locator('[data-testid="send-button"]').click();
  await page.waitForFunction(() => document.querySelector('#conversation-scroller').scrollTop === 400);
  await page.evaluate(() => window.finishResponse());
  await page.waitForFunction(() => !document.querySelector('#conversation-scroller').style.overflowAnchor,
    null, { timeout: 2500 });
  assert.deepEqual(errors, []);
  await page.close();
});
