const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const coreScript = fs.readFileSync(path.join(root, 'js/dispatcher/core.js'), 'utf8');
const dashboardScript = () => coreScript + '\n' + fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');

test('dispatcher is registered after the existing GitHub and composer infrastructure', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.ok(manifest.permissions.includes('alarms'));
  assert.ok(manifest.permissions.includes('scripting'));
  const scripts = manifest.content_scripts.find(entry => entry.js?.includes('js/composer/message-queue.js')).js;
  assert.ok(scripts.indexOf('js/composer/chat-dispatcher.js') > scripts.indexOf('js/composer/message-queue.js'));
  const background = fs.readFileSync(path.join(root, 'js/core/background.js'), 'utf8');
  assert.ok(background.indexOf('../dispatcher/background.js') > background.indexOf('../core/service-worker.js'));
});

test('dispatcher launcher bundles its attributed transparent artwork', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.ok(manifest.web_accessible_resources.some(entry =>
    entry.matches.includes('https://chatgpt.com/*') && entry.resources.includes('artwork/dispatcher-headshot.png')));
  const image = fs.readFileSync(path.join(root, 'artwork/dispatcher-headshot.png'));
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(image[25], 6, 'PNG stores RGBA pixels');
  assert.ok(fs.existsSync(path.join(root, 'artwork/chat-dispatcher.jpg')));
  assert.equal(fs.existsSync(path.join(root, 'artwork/bulk-search.jpg')), false);
  const credits = fs.readFileSync(path.join(root, 'artwork/README.md'), 'utf8');
  assert.match(credits, /chat-dispatcher.*Tamers12345/);
  assert.match(credits, /dispatcher-headshot\.png/);
});

test('settings entry points preserve a single dispatcher link in each existing page', () => {
  for (const page of ['popup.html', 'options.html']) {
    const source = fs.readFileSync(path.join(root, page), 'utf8');
    assert.equal([...source.matchAll(/id="open-chat-dispatcher"/g)].length, 1);
    assert.match(source, /href="chat-dispatcher\.html"/);
  }
});

test('dashboard supplies all controls and uses namespaced storage and messages', () => {
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const ids = [...script.matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]);
  for (const id of new Set(ids)) assert.equal([...html.matchAll(new RegExp(`id="${id}"`, 'g'))].length, 1, id);
  assert.match(script, /ghrc-chat-dispatcher:/);
  assert.match(script, /chatDispatcherState/);
  assert.doesNotMatch(script, /127\.0\.0\.1|extension-id|setup-command/);
  assert.match(html, /id="replace-existing-drafts"/);
  assert.match(script, /replaceExistingDrafts/);
});

test('integrated worker uses existing GitHub access and has no companion dependency', () => {
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/background.js'), 'utf8');
  assert.match(script, /TokenVault\.loadTokens/);
  assert.match(script, /fetchGitHub\(/);
  assert.doesNotMatch(script, /VERIFIER|127\.0\.0\.1|localhost/);
  const adapter = fs.readFileSync(path.join(root, 'js/composer/chat-dispatcher.js'), 'utf8');
  assert.match(adapter, /getDispatcherLifecycle/);
  assert.doesNotMatch(adapter, /\.enqueueText\(|\.sendClipboardText\(|\.stop\.click\(/);
});

test('dispatcher dashboard exposes independent session navigation', () => {
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const page = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  assert.match(script, /sessionId/);
  assert.match(script, /type: 'sessions'/);
  assert.match(page, /id="session-name"/);
  assert.match(page, /id="session-list"/);
  assert.match(page, /Open another dispatcher/);
});

test('switching dispatcher sessions uses the current tab without changing external links', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const otherId = '33333333-3333-4333-8333-333333333333';
  const dom = new JSDOM(html, { url: 'https://example.test/chat-dispatcher.html?session=legacy', runScripts: 'outside-only' });
  const { window } = dom;
  try {
    window.chrome = {
      runtime: { id: 'test', sendMessage: async message => {
        if (message.type === 'ghrc-chat-dispatcher:state') return { ok: true, state: {
          paused: true, tasks: [], events: [], workers: [{
            phase: 'ready', url: 'https://chatgpt.com/c/example',
            merge: { number: 1, url: 'https://github.com/owner/repo/pull/1' },
          }],
        } };
        assert.equal(message.type, 'ghrc-chat-dispatcher:sessions');
        return { ok: true, sessions: [
          { id: 'legacy', repository: 'owner/current', paused: true, merged: 0, tasks: 1 },
          { id: otherId, repository: 'owner/other', paused: true, merged: 0, tasks: 1 },
        ] };
      } },
      storage: { onChanged: { addListener() {} } },
    };
    window.eval(dashboardScript());
    await new Promise(resolve => setImmediate(resolve));
    const links = window.document.querySelectorAll('#session-list a');
    assert.equal(links.length, 1);
    assert.equal(links[0].href, 'https://example.test/chat-dispatcher.html?session=' + otherId);
    assert.equal(links[0].target, '', 'ordinary session navigation stays in the current tab');
    assert.equal(window.document.querySelector('.new-dispatcher').target, '_blank');
    assert.deepEqual(Array.from(window.document.querySelectorAll('#workers a'), link => link.target), ['_blank', '_blank']);
  } finally {
    window.close();
  }
});

test('a new dispatcher loads its session URL before contacting the background worker', () => {
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const dashboardUrl = 'chrome-extension://test/chat-dispatcher.html';
  const sessionId = '33333333-3333-4333-8333-333333333333';
  for (const href of [dashboardUrl, dashboardUrl + '?session=invalid']) {
    const navigations = [];
    vm.runInNewContext(dashboardScript(), {
      URL,
      chrome: { runtime: { id: 'test', sendMessage: () => assert.fail('Message sent before navigation') } },
      crypto: { randomUUID: () => sessionId },
      location: { href, replace: url => navigations.push(url) },
    });
    assert.deepEqual(navigations, [dashboardUrl + '?session=' + sessionId]);
  }
});


test('unconnected dashboard preview cannot dispatch tasks', () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://example.test/chat-dispatcher.html', runScripts: 'outside-only' });
  try {
    Object.defineProperty(dom.window.crypto, 'randomUUID', {
      configurable: true, value: () => '33333333-3333-4333-8333-333333333333',
    });
    dom.window.eval(dashboardScript());
    const notice = dom.window.document.getElementById('notice');
    assert.match(notice.textContent, /Open the dispatcher from Flawless/);
    assert.equal(dom.window.document.getElementById('repository').value, '');
    assert.equal(dom.window.document.getElementById('start').disabled, true);
    assert.equal(dom.window.document.getElementById('pause').disabled, true);
    assert.equal(dom.window.document.getElementById('active-count').textContent, '0 / 10');
    assert.doesNotMatch(script, /127\.0\.0\.1|localhost|companion\/server/);
  } finally {
    dom.window.close();
  }
});

test('dashboard worker limit updates the slider, count, and worker cards', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://example.test/chat-dispatcher.html?session=legacy', runScripts: 'outside-only' });
  const { window } = dom;
  const messages = [];
  let onChange;
  let state = { paused: true, workerLimit: 3, tasks: [{ status: 'pending' }], workers: [], events: [] };
  let finishSave;
  try {
    window.chrome = { runtime: { id: 'test', sendMessage: async message => {
      messages.push(message);
      if (message.type === 'ghrc-chat-dispatcher:preferences') {
        await new Promise(resolve => { finishSave = resolve; });
        state = { ...state, workerLimit: message.workerLimit };
        return { ok: true };
      }
      if (message.type === 'ghrc-chat-dispatcher:state') return { ok: true, state };
      return { ok: true, sessions: [] };
    } }, storage: { onChanged: { addListener: listener => { onChange = listener; } } } };
    window.eval(dashboardScript());
    await new Promise(resolve => setImmediate(resolve));
    const slider = window.document.getElementById('worker-limit');
    const count = window.document.getElementById('active-count');
    const cards = () => window.document.querySelectorAll('#workers .worker').length;
    assert.equal(slider.value, '3');
    assert.equal(count.textContent, '0 / 3');
    assert.equal(cards(), 3);
    slider.value = '5';
    slider.dispatchEvent(new window.Event('input'));
    const output = window.document.getElementById('worker-limit-value');
    assert.equal(output.textContent, '5');
    // A worker or another session may trigger both an immediate render and an
    // asynchronous session-list refresh before the slider's change event.
    onChange({ chatDispatcherState: { newValue: state } }, 'local');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(slider.value, '5');
    assert.equal(output.textContent, '5');
    slider.dispatchEvent(new window.Event('change'));
    assert.ok(messages.some(message => message.type === 'ghrc-chat-dispatcher:preferences' && message.workerLimit === 5));
    assert.equal(slider.disabled, true, 'prevent overlapping preference writes');
    assert.equal(window.document.getElementById('start').disabled, true, 'do not start with an unsaved worker limit');
    onChange({ chatDispatcherState: { newValue: state } }, 'local');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(slider.value, '5');
    assert.equal(output.textContent, '5');
    finishSave();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(slider.disabled, false);
    assert.equal(slider.value, '5');
    assert.equal(count.textContent, '0 / 5');
    assert.equal(cards(), 5);
    state = { ...state, workerLimit: 2, paused: false, workers: Array.from({ length: 4 }, (_, i) => ({ slot: i + 1, tabId: i + 1, phase: 'running' })) };
    onChange({ chatDispatcherState: { newValue: state } }, 'local');
    assert.equal(count.textContent, '4 / 2');
    assert.equal(cards(), 4, 'show draining workers rather than hiding assignments');
    assert.equal(slider.disabled, true);
    // Let the storage listener's asynchronous session refresh finish before closing jsdom.
    await new Promise(resolve => setImmediate(resolve));
  } finally { window.close(); }
});


test('worker card details shorten commit hashes and wrap inside the card', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'css/composer/chat-dispatcher.css'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const detail = `PR #1002, branch birch-bucket, head ${sha} Workflow 49007282657 remains with three jobs outstanding.`;
  const issue = { taskId: 'checklist-0120', code: 'ci-pending', detail };
  const state = {
    paused: true,
    workerLimit: 1,
    tasks: [{ status: 'pending' }],
    workers: [{ slot: 1, tabId: 1, taskId: issue.taskId, phase: 'merge-review',
      activity: 'CI pending', mergeIssue: issue }],
    events: [],
  };
  const dom = new JSDOM(html, {
    url: 'https://example.test/chat-dispatcher.html?session=legacy',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    window.chrome = {
      runtime: { id: 'test', sendMessage: async message => {
        if (message.type === 'ghrc-chat-dispatcher:state') return { ok: true, state };
        if (message.type === 'ghrc-chat-dispatcher:sessions') return { ok: true, sessions: [] };
        return { ok: true };
      } },
      storage: { onChanged: { addListener() {} } },
    };
    window.eval(dashboardScript());
    await new Promise(resolve => setImmediate(resolve));
    const error = window.document.querySelector('#workers .worker .error');
    assert.ok(error, 'the merge diagnostic is rendered in its worker card');
    assert.ok(error.textContent.includes(sha.slice(0, 10) + '…'));
    assert.ok(!error.textContent.includes(sha), 'visible text uses the abbreviated SHA');
    assert.ok(error.title.includes(sha), 'hover text preserves the complete diagnostic');
    assert.ok(error.getAttribute('aria-label').includes(sha), 'assistive text preserves the complete diagnostic');
    assert.ok(styles.includes('.worker{min-width:0;max-width:100%}'));
    assert.ok(styles.includes('.worker p{min-width:0;max-width:100%;overflow-wrap:anywhere}'));
  } finally {
    window.close();
  }
});

test('dashboard offers explicit window recovery only when the pin needs review', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://example.test/chat-dispatcher.html?session=legacy', runScripts: 'outside-only' });
  const { window } = dom;
  const messages = [];
  let onChange;
  let state = { paused: true, tasks: [{ status: 'pending' }], workers: [], events: [], workerWindowId: 11, windowIssue: null };
  try {
    window.chrome = { runtime: { id: 'test', sendMessage: async message => {
      messages.push(message);
      if (message.type === 'ghrc-chat-dispatcher:confirm-window') { state = { ...state, windowIssue: null, workerWindowId: 22 }; return { ok: true }; }
      if (message.type === 'ghrc-chat-dispatcher:state') return { ok: true, state };
      return { ok: true, sessions: [] };
    } }, storage: { onChanged: { addListener: listener => { onChange = listener; } } } };
    window.eval(dashboardScript());
    await new Promise(resolve => setImmediate(resolve));
    const recovery = window.document.getElementById('confirm-window');
    assert.equal(recovery.hidden, true);
    state = { ...state, windowIssue: 'Original worker window closed.' };
    onChange({ chatDispatcherState: { newValue: state } }, 'local');
    assert.equal(recovery.hidden, false);
    assert.equal(window.document.getElementById('start').disabled, true);
    recovery.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(messages.some(message => message.type === 'ghrc-chat-dispatcher:confirm-window'));
    assert.equal(recovery.hidden, true);
    assert.equal(window.document.getElementById('start').disabled, false);
  } finally { window.close(); }
});

test('the full dispatcher still appears only after the final verified merge', () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(root, 'chat-dispatcher.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'js/dispatcher/dashboard.js'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://example.test/chat-dispatcher.html?session=legacy', runScripts: 'outside-only' });
  const { window } = dom;
  let onChange;
  try {
    window.chrome = {
      runtime: { id: 'test', sendMessage: () => new Promise(() => {}) },
      storage: { onChanged: { addListener: listener => { onChange = listener; } } },
    };
    window.eval(dashboardScript());
    const success = window.document.getElementById('dispatch-success');
    const updateTasks = (...statuses) => onChange({ chatDispatcherState: { newValue: {
      paused: false, tasks: statuses.map(status => ({ status })), workers: [], events: [],
    } } }, 'local');
    assert.equal(success.hidden, true);
    updateTasks('merged', 'running');
    assert.equal(success.hidden, true, 'an assigned but unverified task keeps the image hidden');
    updateTasks('merged', 'previously-sent');
    assert.equal(success.hidden, true, 'a previously sent task is not itself a verified merge');
    onChange({
      chatDispatcherState: { newValue: { version: 3, paused: true, taskSummary: { total: 2, merged: 2 }, workers: [], events: [] } },
      chatDispatcherTasks: { newValue: [{ status: 'merged' }, { status: 'merged' }] },
    }, 'local');
    assert.equal(success.hidden, false);
    onChange({ chatDispatcherState: { newValue: { version: 3, paused: true, workers: [], events: [] } } }, 'local');
    assert.equal(success.hidden, false, 'worker-only writes retain the checklist');
    assert.equal(success.querySelector('img').getAttribute('src'), 'artwork/chat-dispatcher.jpg');
    updateTasks('pending');
    assert.equal(success.hidden, true, 'a new dispatch clears the previous success image');
  } finally {
    window.close();
  }
});

test('all 27 Studio scenarios remain covered after removing the obsolete prototype', () => {
  const inventory = JSON.parse(fs.readFileSync(
    path.join(root, 'tests/fixtures/chat-dispatcher-studio-coverage.json'), 'utf8'));
  assert.equal(inventory.length, 27, 'preserve the 27 original Studio scenarios');
  assert.equal(new Set(inventory.map(item => item.legacy)).size, 27, 'legacy cases must be unique');
  assert.equal(new Set(inventory.map(item => item.active)).size, 27, 'each case needs a distinct active counterpart');

  const activeSuites = new Map(['core', 'background', 'content', 'integration'].map(group => {
    const source = fs.readFileSync(path.join(root, 'tests', 'chat-dispatcher-' + group + '.test.cjs'), 'utf8');
    return [group, new Set([...source.matchAll(/\btest\(\s*['"\x60]([^'"\x60]+)['"\x60]/g)]
      .map(match => match[1]))];
  }));
  for (const item of inventory) {
    assert.ok(activeSuites.get(item.activeSuite)?.has(item.active),
      'Missing active test for former Studio case: ' + item.legacy);
  }
  assert.equal(fs.existsSync(path.join(root, 'tools/chat-dispatcher-prototype')), false,
    'the unused standalone Studio runtime must not be restored');
});
