const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sourcePath = path.join(__dirname, '../../../js/links/clipboard-utm-sanitizer.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const {
  stripTrackingFromUrlValue,
  stripTrackingFromText,
  stripMarkdownBold,
  normalizeSmartQuotes,
  normalizeMarkdownItalics,
  convertReferenceLinksToInlineMarkdown,
  sanitizeCopiedText,
  sanitizeCopiedHtml,
} = require(sourcePath);

test('removes ChatGPT UTM tracking from copied Markdown links', () => {
  const input = '[SEC](https://www.sec.gov/rules/example?utm_source=chatgpt.com)';
  assert.equal(stripTrackingFromText(input), '[SEC](https://www.sec.gov/rules/example)');
});

test('converts copied reference-style Markdown links to inline links', () => {
  const input = [
    'Read the [SEC release][1] and [DTC filing][dtc].',
    '',
    '[1]: https://www.sec.gov/rules/example',
    '[dtc]: <https://www.dtcc.com/example> "DTC filing"',
  ].join('\n');
  assert.equal(
    convertReferenceLinksToInlineMarkdown(input),
    'Read the [SEC release](https://www.sec.gov/rules/example) and [DTC filing](<https://www.dtcc.com/example> "DTC filing").\n',
  );
});

test('reuses a reference definition and leaves unrelated definitions intact', () => {
  const input = [
    '[First][source] and [second][SOURCE].',
    '',
    '[source]: https://example.com/report',
    '[unused]: https://example.com/unused',
  ].join('\n');
  assert.equal(
    convertReferenceLinksToInlineMarkdown(input),
    '[First](https://example.com/report) and [second](https://example.com/report).\n\n[unused]: https://example.com/unused',
  );
});

test('supports collapsed reference links', () => {
  const input = [
    'Read [the filing][].',
    '',
    '[the filing]: https://example.com/filing',
  ].join('\n');
  assert.equal(
    convertReferenceLinksToInlineMarkdown(input),
    'Read [the filing](https://example.com/filing).\n',
  );
});

test('normalizes reference links even when UTM removal is disabled', () => {
  const input = [
    '[source][1]',
    '',
    '[1]: https://example.com/report?utm_source=chatgpt.com&id=7',
  ].join('\n');
  assert.equal(
    sanitizeCopiedText(input, false),
    '[source](https://example.com/report?utm_source=chatgpt.com&id=7)\n',
  );
});

test('removes orphaned ChatGPT content-reference markers from copied text', () => {
  const input = 'Useful source:chatgpt-content-reference{index="3"} text';
  assert.equal(stripTrackingFromText(input), 'Useful source text');
});

test('removes multiple content references while still stripping UTM tracking', () => {
  const input = [
    'A:chatgpt-content-reference{index="1"}',
    '[source](https://example.com/report?id=7&utm_source=chatgpt.com)',
    ':chatgpt-content-reference{index="9"}',
  ].join(' ');
  assert.equal(
    stripTrackingFromText(input),
    'A [source](https://example.com/report?id=7) ',
  );
});

test('preserves non-UTM parameters and fragments', () => {
  const input = 'https://example.com/report?id=42&utm_source=chatgpt.com&utm_medium=copy#part-2';
  assert.equal(stripTrackingFromUrlValue(input), 'https://example.com/report?id=42#part-2');
});

test('sanitizes multiple URLs and case-insensitive UTM names', () => {
  const input = 'A https://a.example/?UTM_Source=chatgpt.com&x=1 B https://b.example/?q=2&utm_campaign=test';
  assert.equal(
    stripTrackingFromText(input),
    'A https://a.example/?x=1 B https://b.example/?q=2',
  );
});

test('keeps HTML-encoded query separators valid while stripping tracking', () => {
  const input = '<a href="https://example.com/?a=1&amp;utm_source=chatgpt.com&amp;b=2">Example</a>';
  assert.equal(
    stripTrackingFromText(input),
    '<a href="https://example.com/?a=1&amp;b=2">Example</a>',
  );
});

test('leaves non-tracking URLs and surrounding copy unchanged', () => {
  const input = 'See [source](https://example.com/?id=7) and mailto:test@example.com.';
  assert.equal(stripTrackingFromText(input), input);
});

test('strips Markdown bold while preserving its text', () => {
  assert.equal(
    stripMarkdownBold('A **bold** word and __another bold phrase__.'),
    'A bold word and another bold phrase.',
  );
});

test('converts smart quotes and apostrophes to plain ASCII', () => {
  assert.equal(
    normalizeSmartQuotes('“Quoted” and ‘apostrophe’'),
    '"Quoted" and \'apostrophe\'',
  );
});

test('normalizes single-star Markdown italics to underscores', () => {
  assert.equal(
    normalizeMarkdownItalics('*italic* and **bold**'),
    '_italic_ and **bold**',
  );
});

test('applies copied-response formatting defaults together', () => {
  assert.equal(
    sanitizeCopiedText('“**Bold** and *italic*”'),
    '"Bold and _italic_"',
  );
});

test('lets copied-response formatting transformations be disabled independently', () => {
  const input = '“**Bold** and *italic*”';
  assert.equal(
    sanitizeCopiedText(input, {
      stripTracking: false,
      stripBold: false,
      plainQuotes: false,
      underscoreItalics: false,
    }),
    input,
  );
});

test('removes rich-text bold and writes rich italics as underscore syntax', () => {
  assert.equal(
    sanitizeCopiedHtml('<p><strong>“Bold”</strong> and <em>italic</em></p>', {
      stripTracking: false,
      stripBold: true,
      plainQuotes: true,
      underscoreItalics: true,
    }),
    '<p>"Bold" and _italic_</p>',
  );
});

function runtimeFixture(settingValue, { clipboardAvailable = true } = {}) {
  const writes = [];
  const opened = [];
  class Clipboard {
    writeText(text) {
      writes.push(text);
      return Promise.resolve();
    }
  }
  const clipboard = clipboardAvailable ? new Clipboard() : undefined;
  const window = {
    open(url, ...args) {
      opened.push([url, ...args]);
      return { closed: false };
    },
  };
  const context = {
    navigator: { clipboard },
    document: {
      documentElement: {
        getAttribute: () => settingValue,
      },
    },
    URL,
    window,
  };
  if (clipboardAvailable) context.Clipboard = Clipboard;
  vm.runInNewContext(source, context);
  return { clipboard, writes, opened, window };
}

test('intercepts ChatGPT clipboard writes when the preference is enabled', async () => {
  const fixture = runtimeFixture('true');
  await fixture.clipboard.writeText('https://example.com/?utm_source=chatgpt.com&id=7');
  assert.deepEqual(fixture.writes, ['https://example.com/?id=7']);
});

test('normalizes copied response formatting in the clipboard runtime', async () => {
  const fixture = runtimeFixture('true');
  await fixture.clipboard.writeText('“**Bold** and *italic*”');
  assert.deepEqual(fixture.writes, ['"Bold and _italic_"']);
});

test('converts copied reference links in the clipboard runtime', async () => {
  const fixture = runtimeFixture('false');
  const input = '[source][1]\n\n[1]: https://example.com/report?utm_source=chatgpt.com';
  await fixture.clipboard.writeText(input);
  assert.deepEqual(
    fixture.writes,
    ['[source](https://example.com/report?utm_source=chatgpt.com)\n'],
  );
});

test('leaves ChatGPT clipboard writes untouched when the preference is disabled', async () => {
  const fixture = runtimeFixture('false');
  const input = 'https://example.com/?utm_source=chatgpt.com&id=7';
  await fixture.clipboard.writeText(input);
  assert.deepEqual(fixture.writes, [input]);
});

test('sanitizes popup URLs even when the Clipboard API is unavailable', () => {
  const fixture = runtimeFixture('true', { clipboardAvailable: false });
  const popup = fixture.window.open(
    'https://example.com/report?id=7&utm_source=chatgpt.com&utm_medium=referral#part',
    '_blank',
    'popup',
  );
  assert.equal(popup.closed, false);
  assert.deepEqual(fixture.opened, [[
    'https://example.com/report?id=7#part',
    '_blank',
    'popup',
  ]]);
});

test('leaves popup URLs untouched when tracking removal is disabled', () => {
  const fixture = runtimeFixture('false', { clipboardAvailable: false });
  const input = 'https://example.com/?utm_source=chatgpt.com&id=7';
  fixture.window.open(input, '_blank');
  assert.deepEqual(fixture.opened, [[input, '_blank']]);
});


test('removes a citation favicon and its standalone DOC filename from copied blockquotes', () => {
  const input = [
    'Under Part II.A.1, the report states:',
    '',
    '> Contractual claimants are generally afforded the status of mere unsecured creditors.',
    '>',
    '> [image](https://www.google.com/s2/favicons?domain=https://www.newyorkfed.org\\&sz=32)',
    '>',
    '> 2074323_5.DOC',
    '>',
    '',
    '[Open directly to page 25](https://www.newyorkfed.org/medialibrary/media/markets/Full_Report.pdf#page=30)',
  ].join('\n');
  const result = sanitizeCopiedText(input);
  assert.doesNotMatch(result, /favicons|2074323_5\.DOC|\[image\]/);
  assert.match(result, /Contractual claimants/);
  assert.match(result, /Full_Report\.pdf#page=30/);
});

test('removes a standalone favicon without swallowing the following content', () => {
  const input = 'One\n\n![image](https://www.google.com/s2/favicons?domain=sec.gov&sz=32)\n\nTwo';
  assert.equal(sanitizeCopiedText(input), 'One\n\nTwo');
});

test('keeps the authored link when the adjacent source card points to the same URL', () => {
  const input = 'See the incident.&#x20;\n\n[image](https://www.google.com/s2/favicons?domain=example.com&sz=32)'
    + '\n\nExample\n\n\n\n[Incident details](https://example.com/incident)';
  assert.equal(sanitizeCopiedText(input, {}, [{ text: 'Example', urls: ['https://example.com/incident?utm_source=chatgpt.com'] }]),
    'See the incident.\n\n[Incident details](https://example.com/incident)');
});

test('preserves image citations and document filenames that are actual content', () => {
  const input = [
    'See 2074323_5.DOC for the precise paragraph.',
    '![Figure](https://newyorkfed.org/figure.png)',
    '[image](https://newyorkfed.org/diagram.png)',
    '[Open report](https://newyorkfed.org/full.pdf)',
  ].join('\n');
  assert.equal(sanitizeCopiedText(input), input);
});

test('does not remove an unrelated filename unless immediately after a citation favicon', () => {
  const input = '[image](https://www.google.com/s2/favicons?domain=sec.gov&sz=32)\n\nThe report states:\n\nsummary.DOC';
  const result = sanitizeCopiedText(input);
  assert.doesNotMatch(result, /favicons/);
  assert.match(result, /summary\.DOC/);
});

test('removes decorative favicons from rich HTML but preserves real image content', () => {
  const input = '<p>Source <img src="https://www.google.com/s2/favicons?domain=sec.gov&amp;sz=32" alt="image"></p><img src="https://sec.gov/chart.png" alt="Chart">';
  assert.equal(sanitizeCopiedHtml(input), '<p>Source </p><img src="https://sec.gov/chart.png" alt="Chart">');
});

test('citation previews are excluded regardless of optional text-formatting settings', () => {
  const input = '[image](https://www.google.com/s2/favicons?domain=sec.gov&sz=32)\n\nexample.PDF';
  assert.doesNotMatch(sanitizeCopiedText(input, {
    stripTracking: false, stripBold: false, plainQuotes: false, underscoreItalics: false,
  }), /favicon|example\.PDF/);
});


test('rich clipboard keeps explicitly disabled formatting while removing citation favicons', async () => {
  const writes = [];
  class Clipboard {
    write(items) { writes.push(items); return Promise.resolve(); }
  }
  class ClipboardItem {
    constructor(data, options) { this.data = data; this.types = Object.keys(data); this.presentationStyle = options?.presentationStyle; }
    getType(type) { return Promise.resolve(this.data[type]); }
  }
  const clipboard = new Clipboard();
  const context = {
    navigator: { clipboard },
    Clipboard,
    ClipboardItem,
    Blob,
    URL,
    document: {
      documentElement: {
        getAttribute(name) {
          return name === 'data-ghrc-strip-copied-bold' ? 'false' : 'true';
        },
      },
    },
    window: { open() {} },
  };
  vm.runInNewContext(source, context);
  const image = '<img src="https://www.google.com/s2/favicons?domain=sec.gov&amp;sz=32">';
  await clipboard.write([new ClipboardItem({
    'text/html': Promise.resolve(new Blob(['<strong>Important</strong>' + image], { type: 'text/html' })),
    'text/plain': Promise.resolve(new Blob(['**Important**\n[image](https://www.google.com/s2/favicons?domain=sec.gov&sz=32)'], { type: 'text/plain' })),
  })]);
  const copy = writes[0][0];
  assert.equal(await (await copy.getType('text/html')).text(), '<strong>Important</strong>');
  assert.equal(await (await copy.getType('text/plain')).text(), '**Important**');
});

test('keeps repeated publisher chips tied to their own source groups', () => {
  const { restoreCopiedCitations } = require(sourcePath);
  const input = 'Consider Scooch.\nScooch\n\nMore options.\nScooch\n+2';
  assert.equal(restoreCopiedCitations(input, [
    { text: 'Scooch', urls: ['https://scooch.example/first'] },
    { text: 'Scooch+2', urls: ['https://scooch.example/second', 'https://other.example/a', 'https://other.example/b'] },
  ]), 'Consider Scooch.\n- [Scooch](https://scooch.example/first)\n\nMore options.\n- [Scooch](https://scooch.example/second)\n- [other.example](https://other.example/a)\n- [other.example](https://other.example/b)');
});

test('repairs schemeless GitHub destinations from native response Copy', () => {
  assert.equal(sanitizeCopiedText('[PR](github.com/example/repo/pull/5)'), '[PR](https://github.com/example/repo/pull/5)');
  assert.equal(sanitizeCopiedHtml('<a href="github.com/example/repo/pull/5">PR</a>'), '<a href="https://github.com/example/repo/pull/5">PR</a>');
});

test('copies split domain/count citations as titled links with at most one blank line', () => {
  const input = 'Before.\n\n\n\nvenaproducts.com\n\n+1\n\n\n\nAfter.';
  assert.equal(sanitizeCopiedText(input, {}, [{
    text: 'venaproducts.com +1',
    urls: ['https://venaproducts.com/case', 'https://bestbuy.example/case'],
    titles: ['Vena vCommute wallet case', 'Vena case specifications'],
  }]), 'Before.\n\n- [Vena vCommute wallet case](https://venaproducts.com/case)\n- [Vena case specifications](https://bestbuy.example/case)\n\nAfter.');
});


test('copies encoded spaces as real spaces without leaking HTML entities', () => {
  assert.equal(sanitizeCopiedText('Source&#x20;title and&#32;another&#X0020;source'), 'Source title and another source');
});

test('removes leading spaces from standalone copied card links while preserving code and lists', () => {
  const input = '[First](https://example.com/first)\\\n  [Second](https://example.com/second)\n&#x20;&#x20;[Third](https://example.com/third)\n\n- [List](https://example.com/list)\n    [Code](https://example.com/code)\n```md\n  [Example](https://example.com/example)\n```';
  assert.equal(sanitizeCopiedText(input), '[First](https://example.com/first)\\\n[Second](https://example.com/second)\n[Third](https://example.com/third)\n\n- [List](https://example.com/list)\n    [Code](https://example.com/code)\n```md\n  [Example](https://example.com/example)\n```');
});

test('restores item-header links without making the heading a citation bullet', () => {
  const input = 'I compared Scooch Wingmate earlier.\n\n### **Scooch Wingmate**\nDetails about the case.';
  assert.equal(sanitizeCopiedText(input, {}, [{
    text: 'Scooch Wingmate', kind: 'item', urls: ['https://scooch.example/wingmate'],
  }]), 'I compared Scooch Wingmate earlier.\n\n### [Scooch Wingmate](https://scooch.example/wingmate)\nDetails about the case.');
});

test('removes the middle dot between a copied link and a restored citation card', () => {
  const citations = [{ text: 'Scooch +1', urls: ['https://scooch.example/case', 'https://scooch.example/specs'] }];
  for (const gap of [' ', '\n', '\n\n']) {
    assert.equal(sanitizeCopiedText('[Official store](https://scooch.example/store) ·' + gap + 'Scooch\n+1', {}, citations),
      '[Official store](https://scooch.example/store)\n- [Scooch](https://scooch.example/case)\n- [scooch.example](https://scooch.example/specs)');
  }
  assert.equal(sanitizeCopiedText('[One](https://example.com/one) · [Two](https://example.com/two)'),
    '[One](https://example.com/one) · [Two](https://example.com/two)');
});

test('own-message copy collapses redundant URL wrappers without altering authored formatting', () => {
  const { normalizeUserCopiedText } = require(sourcePath);
  const url = 'https://github.com/pony-factor/sweetiebot-SCM/pull/924';
  const self = '[' + url + '](' + url + ')';
  const nested = '[[' + url + ']\\(' + url + '\\)](' + url + ']\\(' + url + '\\))';
  const named = '[PR](' + url + ')';
  const app = '[Spellcheck](app://plugin_example)';
  const expected = '**fix** “this” ' + url + ' ' + named + ' ' + app;
  assert.equal(normalizeUserCopiedText(expected.replace(url, self)), expected);
  assert.equal(normalizeUserCopiedText(expected.replace(url, nested)), expected);
  let prompt = expected;
  for (let cycle = 0; cycle < 5; cycle++) {
    prompt = normalizeUserCopiedText(prompt.replace(url, self));
    assert.equal(prompt, expected);
  }
  const code = '\x60' + self + '\x60\n\x60\x60\x60md\n' + self + '\n\x60\x60\x60\n    ' + self;
  assert.equal(normalizeUserCopiedText(code), code);
  assert.equal(normalizeUserCopiedText('![' + url + '](' + url + ')'), '![' + url + '](' + url + ')');
  assert.equal(normalizeUserCopiedText('[' + url + '](https://example.org)'), '[' + url + '](https://example.org)');
});

test('Copy message uses the own-message clipboard path for plain and rich copies', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<button aria-label="Copy message">Copy</button><button aria-label="Copy response">Copy</button>');
  const writes = [];
  class Clipboard {
    writeText(text) { writes.push(text); return Promise.resolve(); }
    write(items) { writes.push(items); return Promise.resolve(); }
  }
  class ClipboardItem {
    constructor(data) { this.data = data; this.types = Object.keys(data); }
    getType(type) { return Promise.resolve(this.data[type]); }
  }
  const clipboard = new Clipboard();
  const context = {
    navigator: { clipboard }, Clipboard, ClipboardItem, Blob, URL,
    document: dom.window.document, window: dom.window, DOMParser: dom.window.DOMParser,
  };
  try {
    vm.runInNewContext(source, context);
    const own = dom.window.document.querySelector('[aria-label="Copy message"]');
    const assistant = dom.window.document.querySelector('[aria-label="Copy response"]');
    const url = 'https://github.com/pony-factor/sweetiebot-SCM/pull/924';
    const text = '**fix** [' + url + '](' + url + ')';
    own.click();
    await clipboard.writeText(text);
    assert.equal(writes[0], '**fix** ' + url);
    const html = '<p><a href="' + url + '">' + url + '</a> <a href="' + url + '">PR</a> <a href="app://plugin_example" app-mention-path="app://plugin_example">Spellcheck</a></p>';
    own.click();
    await clipboard.write([new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    })]);
    const item = writes[1][0];
    assert.equal(await (await item.getType('text/plain')).text(), '**fix** ' + url);
    assert.equal(await (await item.getType('text/html')).text(),
      '<p>' + url + ' <a href="' + url + '">PR</a> <a href="app://plugin_example" app-mention-path="app://plugin_example">Spellcheck</a></p>');
    assistant.click();
    await clipboard.writeText('**response** [' + url + '](' + url + ')');
    assert.equal(writes[2], 'response [' + url + '](' + url + ')');
  } finally {
    dom.window.close();
  }
});

test('ordinary and user selections remove UTM without changing formatting or other formats', () => {
  const { JSDOM } = require('jsdom');
  const tracked = 'https://example.com/report?utm_source=chatgpt.com&q=a%20b#page=4';
  const clean = 'https://example.com/report?q=a%20b#page=4';
  const dom = new JSDOM(`<button aria-label="Copy message">Copy</button><p id="selection"><strong>Keep bold</strong> <a href="${tracked}">${tracked}</a></p>`);
  const { document } = dom.window;
  class DataTransfer {
    constructor() { this.data = new Map(); }
    get types() { return [...this.data.keys()]; }
    getData(type) { return this.data.get(type) ?? ''; }
    setData(type, value) { this.data.set(type, value); }
  }
  const fireCopy = () => {
    const data = new DataTransfer();
    const event = new dom.window.Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    document.querySelector('#selection').dispatchEvent(event);
    return { data, event };
  };
  try {
    vm.runInNewContext(source, { navigator: {}, window: dom.window, document, DataTransfer, URL, DOMParser: dom.window.DOMParser });
    const text = new DataTransfer();
    text.setData('text/plain', '**keep** ' + tracked);
    text.setData('text/uri-list', tracked + '\r\n');
    text.setData('application/x-example', tracked);
    assert.equal(text.getData('text/plain'), '**keep** ' + clean);
    assert.equal(text.getData('text/uri-list'), clean + '\r\n');
    assert.equal(text.getData('application/x-example'), tracked);
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#selection'));
    dom.window.getSelection().addRange(range);
    let copy = fireCopy();
    assert.equal(copy.event.defaultPrevented, true);
    assert.equal(copy.data.getData('text/plain'), 'Keep bold ' + clean);
    assert.match(copy.data.getData('text/html'), /<strong>Keep bold<\/strong>/);
    assert.ok(!copy.data.getData('text/html').includes('utm_source'));
    document.querySelector('button').click();
    copy = fireCopy();
    assert.equal(copy.data.getData('text/plain'), 'Keep bold ' + clean);
    assert.ok(!copy.data.getData('text/html').includes('utm_source'));
    document.documentElement.setAttribute('data-ghrc-strip-utm-tracking', 'false');
    assert.equal(fireCopy().event.defaultPrevented, false);
    text.setData('text/plain', tracked);
    assert.equal(text.getData('text/plain'), tracked);
  } finally {
    dom.window.close();
  }
});

test('rich copy strips tracking through a formatting error and never retries with raw text', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<button aria-label="Copy message">Copy</button>');
  const tracked = 'https://example.com/?id=7&utm_source=chatgpt.com';
  const clean = 'https://example.com/?id=7';
  const writes = [];
  let rejectItem = false;
  class Clipboard {
    write(items) { writes.push(items); return Promise.all(items.flatMap(item => Object.values(item.data))); }
    writeText(text) { writes.push(text); return Promise.resolve(); }
  }
  class ClipboardItem {
    constructor(data) {
      if (rejectItem) throw new TypeError('Cannot wrap clipboard item');
      this.data = data;
      this.types = Object.keys(data);
    }
    getType(type) { return Promise.resolve(this.data[type]); }
  }
  const clipboard = new Clipboard();
  const image = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const input = new ClipboardItem({
    'text/plain': new Blob(['**keep** ' + tracked], { type: 'text/plain' }),
    'text/html': new Blob([`<b>Keep</b> <a href="${tracked}">Link</a>`], { type: 'text/html' }),
    'image/png': image,
  });
  const { document } = dom.window;
  try {
    vm.runInNewContext(source, {
      navigator: { clipboard }, Clipboard, ClipboardItem, Blob, document, window: dom.window, URL,
      DOMParser: class { constructor() { throw new Error('Formatting unavailable'); } },
    });
    document.querySelector('button').click();
    await clipboard.writeText('**keep** ' + tracked);
    assert.equal(writes[0], '**keep** ' + clean);
    document.querySelector('button').click();
    await clipboard.write([input]);
    const output = writes[1][0];
    assert.equal(await (await output.getType('text/plain')).text(), '**keep** ' + clean);
    assert.equal(await (await output.getType('text/html')).text(), `<b>Keep</b> <a href="${clean}">Link</a>`);
    assert.equal(await output.getType('image/png'), image);
    rejectItem = true;
    await assert.rejects(clipboard.write([input]), /Cannot wrap clipboard item/);
    assert.equal(writes.length, 2, 'a synchronous wrapper failure must not call native write with tracked text');
    document.documentElement.setAttribute('data-ghrc-strip-utm-tracking', 'false');
    await clipboard.write([input]);
    assert.equal(writes[2][0], input);
  } finally {
    dom.window.close();
  }
});

test('Dot Copy as Markdown preserves literal backticks, code spans, and code fences', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM([
    '<article class="message-row">',
    '<div class="message-text">',
    '<p>Literal &#96; and &#96;&#96;.</p>',
    '<p><code>inline</code> <code>&#96;inside&#96;</code> <code>one&#96;&#96;two</code> <code>&#96;</code>.</p>',
    '<pre><code class="language-js">const text = &#96;hi&#96;;\n&#96;&#96;&#96;\n</code></pre>',
    '</div><div class="message-inline-actions"></div>',
    '</article>',
    '<article class="message-row self"><div class="message-text">User</div><div class="message-inline-actions"></div></article>',
  ].join(''), { url: 'https://chatgpt.com/dots/fixture', runScripts: 'outside-only' });
  const { window } = dom;
  const writes = [];
  class Clipboard {
    async writeText(value) { writes.push(value); }
  }
  window.Clipboard = Clipboard;
  Object.defineProperty(window.navigator, 'clipboard', { value: new Clipboard() });
  try {
    for (const vendor of ['turndown.js', 'turndown-plugin-gfm.js']) {
      window.eval(fs.readFileSync(path.join(__dirname, '../../../vendor', vendor), 'utf8'));
    }
    window.eval(source);
    const buttons = window.document.querySelectorAll('[data-ghrc-dot-copy]');
    assert.equal(buttons.length, 1);
    buttons[0].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, [
      [
        'Literal \\` and \\`\\`.',
        '',
        '`inline` `` `inside` `` `one``two` `` ` ``.',
        '',
        '````js',
        'const text = `hi`;',
        '```',
        '````',
      ].join('\n'),
    ]);
    assert.equal(buttons[0].title, 'Copied');
    window.history.pushState({}, '', '/c/example');
    window.dispatchEvent(new window.Event('ghrc:route-change'));
    assert.equal(window.document.querySelector('[data-ghrc-dot-copy]'), null);
    await window.navigator.clipboard.writeText('Native `code` and \\` literal');
    assert.equal(writes[1], 'Native `code` and \\` literal');
  } finally {
    window.history.replaceState({}, '', '/c/fixture');
    window.dispatchEvent(new window.Event('ghrc:route-change'));
    await Promise.resolve();
    dom.window.close();
  }
});
