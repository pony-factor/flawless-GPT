const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('recover only source-backed mascot images; retain failed placeholders and restore on stop', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('https://mascots.pone.voyage/**', route => {
      if (route.request().url().includes('image01')) return route.abort();
      return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
    });
    const row = (id, name) => `<div data-d-component="row"><div id="${id}" role="img" aria-label="Image unavailable" style="width:112px;height:112px"><svg></svg></div><p>${name} — Description</p></div>`;
    await page.setContent(`<div data-dil-message-id="1"><a href="https://mascots.pone.voyage/">Source</a>${row('clipper', 'Clipper Ship')}${row('treasure', 'Treasure Trove')}${row('unknown', 'Other Pony')}</div><div data-dil-message-id="2">${row('uncited', 'Sunkissed')}</div>`);
    await page.evaluate(() => {
      window.active = true;
      window.__ghrcExtensionContext = { active: () => window.active, onStop: fn => { window.stop = fn; } };
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, url: 'https://mascots.pone.voyage/', html: '<section><h2>Clipper Ship</h2><img data-src="assets/images/image02.png"><img src="symbol.png"></section><section><h2>Treasure Trove</h2><img src="assets/images/image01.png"></section>' }) } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#clipper').getAttribute('aria-label') === 'Clipper Ship');
    await page.waitForFunction(() => !document.querySelector('#treasure img'));
    assert.equal(await page.locator('#clipper img').evaluate(img => img.naturalWidth), 1);
    assert.equal(await page.locator('#treasure').getAttribute('aria-label'), 'Image unavailable');
    assert.equal(await page.locator('#unknown img, #uncited img').count(), 0);
    await page.evaluate(() => { window.active = false; window.stop(); });
    assert.equal(await page.locator('#clipper img').count(), 0);
    assert.equal(await page.locator('#clipper').getAttribute('aria-label'), 'Image unavailable');
    assert.equal(await page.locator('#clipper svg').evaluate(icon => icon.style.display), '');
  } finally { await browser.close(); }
});

test('recover arbitrary captions and original proxy URLs without replacing healthy or ambiguous images', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    await page.route('https://pictures.example/**', route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.route('https://proxy.example/**', route => route.fulfill({ status: 404, body: '' }));
    const row = (id, label) => `<div data-d-component="row"><div id="${id}" role="img" aria-label="Image unavailable"><svg></svg></div><p><strong>${label}</strong> — Description</p></div>`;
    await page.setContent(`<div data-dil-message-id="arbitrary"><a href="https://catalog.example/photos/">Source</a>${row('garden', 'Moon Garden')}${row('ambiguous', 'Blue Lake')}<img id="proxy" alt="Original photo" width="112" height="112" src="https://proxy.example/image?url=https%3A%2F%2Fpictures.example%2Foriginal.png"><img id="healthy" src="https://pictures.example/healthy.png"></div>`);
    await page.evaluate(() => {
      window.calls = 0;
      window.active = true;
      window.__ghrcExtensionContext = { active: () => window.active, onStop: fn => { window.stop = fn; } };
      window.chrome = { runtime: { sendMessage: async () => {
        window.calls++;
        return { ok: true, url: 'https://pictures.example/catalog/', html: '<img alt="Moon Garden" src="../garden.png"><img alt="Blue Lake" src="lake1.png"><img alt="Blue Lake" src="lake2.png">' };
      } } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#garden img')?.naturalWidth === 1 && document.querySelector('#proxy').style.visibility === 'hidden');
    assert.equal(await page.locator('#garden img').getAttribute('src'), 'https://pictures.example/garden.png');
    assert.equal(await page.locator('#ambiguous img').count(), 0);
    assert.equal(await page.locator('#healthy').evaluate(img => img.style.visibility), '');
    assert.equal(await page.evaluate(() => window.calls), 1);
    assert.equal(await page.locator('#proxy').evaluate(img => img.parentElement.querySelector('img:last-child').src), 'https://pictures.example/original.png');
    await page.evaluate(() => { window.active = false; window.stop(); });
    assert.equal(await page.locator('#proxy').evaluate(img => img.style.visibility), '');
  } finally { await browser.close(); }
});

test('recover original image URLs from image renderer metadata', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    await page.setContent('<div id="image" role="img" aria-label="Image unavailable"></div>');
    await page.evaluate(() => {
      document.querySelector('#image').__reactFiber$fixture = { memoizedProps: {}, return: { memoizedProps: { resetKey: { props: { src: 'https://pictures.example/renderer.png' } } } } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/image-recovery-main.js'), 'utf8') });
    await page.evaluate(() => document.querySelector('#image').dispatchEvent(new Event('ghrc-resolve-image-source', { bubbles: true })));
    assert.equal(await page.locator('#image').getAttribute('data-ghrc-original-image'), 'https://pictures.example/renderer.png');
  } finally { await browser.close(); }
});

test('recover DIL citations and catalog artwork after an original image fails', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('https://pictures.example/broken.png', route => route.fulfill({ status: 404, body: '' }));
    await page.route('https://pictures.example/pony.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') }));
    await page.setContent('<div data-markdown-text-style="assistant-message"><div data-dil-message-id="image"><div data-d-component="row"><div id="image" role="img" aria-label="Image unavailable" data-original-src="https://pictures.example/broken.png"></div><span data-d-default-strong>End Zone</span></div></div><span id="citation" data-d-component="popover-trigger" role="button">Fandom</span></div>');
    await page.evaluate(() => {
      const trigger = document.querySelector('#citation');
      trigger.__reactFiber$fixture = { memoizedProps: { __dilHostElement: { props: { content: { props: { children: [{ props: { onVisibleKey: 'https://catalog.example/ponies' } }] } } } } } };
      window.__ghrcExtensionContext = { active: () => true, onStop: () => {} };
      window.chrome = { runtime: { sendMessage: async message => {
        window.sourceUrl = message.url;
        return { ok: true, url: message.url, html: '<table><tr><td id="End_Zone">End Zone</td><td><img alt="earth" data-relevant="0" data-src="https://pictures.example/icon.png"></td><td><img alt="End Zone ID S8E1" data-relevant="1" data-src="https://pictures.example/pony.png"></td></tr></table>' };
      } } };
    });
    for (const file of ['image-recovery-main.js', 'unavailable-images.js']) await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links', file), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#image img')?.naturalWidth === 1);
    assert.equal(await page.locator('#image img').getAttribute('src'), 'https://pictures.example/pony.png');
    assert.equal(await page.evaluate(() => window.sourceUrl), 'https://catalog.example/ponies');
    assert.equal(await page.locator('#image').getAttribute('aria-label'), 'End Zone');
  } finally { await browser.close(); }
});


test('ignores failed citation favicon images instead of recovering them as artwork', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: true,
  });
  const page = await browser.newPage();
  try {
    await page.route('https://www.google.com/s2/favicons**', route => route.abort());
    await page.setContent('<div data-message-author-role="assistant"><a href="https://source.example/report">Report</a><img id="citation-icon" alt="image" src="https://www.google.com/s2/favicons?domain=https://www.newyorkfed.org&sz=32"></div>');
    await page.locator('#citation-icon').evaluate(image => image.decode().catch(() => {}));
    await page.evaluate(() => {
      window.recoveryCalls = 0;
      window.__ghrcExtensionContext = { active: () => true, onStop: () => {} };
      window.chrome = { runtime: { sendMessage: async () => {
        window.recoveryCalls++;
        return { ok: true, url: 'https://source.example/report', html: '<img alt="image" src="photo.png">' };
      } } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => recoveryCalls), 0);
    assert.equal(await page.locator('#citation-icon').getAttribute('src'), 'https://www.google.com/s2/favicons?domain=https://www.newyorkfed.org&sz=32');
    assert.equal(await page.locator('#citation-icon').evaluate(img => img.parentElement.querySelectorAll('img').length), 1);
  } finally {
    await browser.close();
  }
});

test('collapses exhausted empty image columns and retries when original metadata arrives', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('https://pictures.example/late.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') }));
    await page.setContent('<div data-message-author-role="assistant"><div data-d-component="row"><div id="column" data-d-component="box" style="width:144px"><div data-d-component="box"><div id="missing" role="img" aria-label="Image unavailable" style="width:112px;height:112px"><svg></svg></div></div></div><div id="text">Swoon Song, Fond Feather, Dear Darling</div></div></div>');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop: fn => { window.stop = fn; } };
      window.chrome = { runtime: { sendMessage: async () => ({ ok: false }) } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#column').style.display === 'none');
    assert.equal(await page.locator('#text').isVisible(), true);
    assert.equal(await page.locator('#missing').count(), 1);
    await page.locator('#missing').evaluate(e => e.setAttribute('data-original-src', 'https://pictures.example/late.png'));
    await page.waitForFunction(() => document.querySelector('#missing img')?.naturalWidth === 1);
    assert.equal(await page.locator('#column').isVisible(), true);
    await page.evaluate(() => window.stop());
    assert.equal(await page.locator('#column').evaluate(e => e.style.display), '');
    assert.equal(await page.locator('#missing svg').evaluate(e => e.style.display), '');
  } finally { await browser.close(); }
});

test('matches source image filenames when alt text is an unrelated caption', async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('https://pictures.example/group.png', route => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') }));
    await page.setContent('<div data-message-author-role="assistant"><a href="https://catalog.example/episode">Source</a><div data-d-component="row"><div id="missing" role="img" aria-label="Image unavailable" style="width:112px;height:112px"></div><strong>Swooning Ponies</strong></div></div>');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop: () => {} };
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, url: 'https://catalog.example/episode', html: '<img alt="...but he has stiff competition." data-image-name="Swooning Ponies.png" src="https://pictures.example/group.png">' }) } };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#missing img')?.naturalWidth === 1);
    assert.equal(await page.locator('#missing').isVisible(), true);
  } finally { await browser.close(); }
});

test('source SVG event handlers cannot execute during image recovery parsing', async () => {
  const browser = await chromium.launch({
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}),
    headless: true,
  });
  const page = await browser.newPage();
  try {
    await page.route('https://pictures.example/pony.png', route => route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    }));
    await page.setContent('<div data-message-author-role="assistant"><a href="https://catalog.example/artwork">Source</a><div data-d-component="row"><div id="missing" role="img" aria-label="Image unavailable"></div><strong>Moon Garden</strong></div></div>');
    await page.evaluate(() => {
      window.__ghrcExtensionContext = { active: () => true, onStop: () => {} };
      window.chrome = { runtime: { sendMessage: async () => ({
        ok: true, url: 'https://catalog.example/artwork',
        html: '<section><svg onload="window.svgHandlerRan=true"><animate onbegin="window.svgHandlerRan=true"></animate></svg><img alt="Moon Garden" src="https://pictures.example/pony.png"></section>',
      }) } };
      const parse = DOMParser.prototype.parseFromString;
      DOMParser.prototype.parseFromString = function(html, mimeType) {
        window.parsedSourceHtml = html;
        return parse.call(this, html, mimeType);
      };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../../../js/links/unavailable-images.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#missing img')?.naturalWidth === 1);
    const parsed = await page.evaluate(() => ({
      html: window.parsedSourceHtml,
      handlerRan: window.svgHandlerRan,
    }));
    assert.doesNotMatch(parsed.html, /<\/?svg(?=[\s/>])/i);
    assert.doesNotMatch(parsed.html, /\son(?:load|begin)\s*=/i);
    assert.match(parsed.html, /data-ghrc-onload=/);
    assert.match(parsed.html, /data-ghrc-onbegin=/);
    assert.match(parsed.html, /data-ghrc-src=/);
    assert.equal(parsed.handlerRan, undefined);
    assert.equal(await page.locator('#missing img').getAttribute('src'), 'https://pictures.example/pony.png');
  } finally {
    await browser.close();
  }
});
