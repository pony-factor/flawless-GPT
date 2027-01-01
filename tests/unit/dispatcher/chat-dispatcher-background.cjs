const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const sha = 'a'.repeat(40);
async function harness(t, { confirmed = false, merged = true, busy = false, afterPrepare, phase = 'running' } = {}) {
  const sandbox = { Date, URL, AbortSignal, structuredClone, console, crypto: webcrypto, __GHRC_DISPATCHER_TEST__: {} };
  const calls = [];
  let handler;
  let windowRemoved;
  const openWindows = new Set([11, 22, 33]);
  let pausedFlag = false;
  const sessionStorage = {};
  const reads = [], writes = [];
  let splitLegacy = false;
  let state = { version: 1, paused: false, repository: 'example/project', events: [],
    tasks: [{ id: 'task-0059', prompt: 'Old task', status: 'running' }, { id: 'task-0060', prompt: 'Next task', status: 'pending' }],
    workers: Array.from({ length: 10 }, (_, slot) => ({ slot: slot + 1, tabId: slot + 1, url: `https://chatgpt.com/c/thread-${slot + 1}`, taskId: slot === 0 ? 'task-0059' : `other-${slot}`, phase: slot === 0 ? phase : 'running', reminderSent: false })),
  };
  const snapshots = state.workers.map((worker, index) => ({ url: worker.url, known: true, composerReady: true,
    active: index !== 0 || busy, queueLength: 0, submissionPending: false, latestUserAnswered: true,
    assistantComplete: true, signature: `turn-${index}`, stableSince: Date.now() - 2000, observedAt: Date.now(), draftPresent: false,
    reply: confirmed ? `MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27 ${sha}` : 'PR is open.' }));
  const event = { addListener() {} };
  sandbox.chrome = {
    storage: { session: { get: async () => ({ chatDispatcherWindowEpoch: 'fixture-browser' }), set: async () => {} }, local: { get: async keys => {
      reads.push([...keys]);
      let legacy = structuredClone(state);
      if (splitLegacy && legacy) delete legacy.tasks;
      const values = { ...sessionStorage, chatDispatcherState: legacy, chatDispatcherPaused: pausedFlag,
        chatDispatcherTasks: splitLegacy ? structuredClone(state?.tasks) : undefined };
      return Object.fromEntries(keys.map(key => [key, values[key]]));
    }, set: async values => {
      writes.push(structuredClone(values));
      if (values.chatDispatcherState) {
        const previousTasks = state?.tasks;
        state = structuredClone(values.chatDispatcherState);
        splitLegacy = !Array.isArray(state.tasks);
        if (splitLegacy) state.tasks = previousTasks;
      }
      if ('chatDispatcherTasks' in values && state) state.tasks = structuredClone(values.chatDispatcherTasks);
      if ('chatDispatcherPaused' in values) pausedFlag = values.chatDispatcherPaused;
      for (const [key, value] of Object.entries(values)) {
        if (!['chatDispatcherState', 'chatDispatcherPaused', 'chatDispatcherTasks'].includes(key)) sessionStorage[key] = structuredClone(value);
      }
    }, remove: async keys => {
      for (const key of keys) {
        if (key === 'chatDispatcherState') { state = undefined; splitLegacy = false; }
        else if (key === 'chatDispatcherPaused') pausedFlag = false;
        else delete sessionStorage[key];
      }
    } } },
    runtime: { id: 'test', getURL: path => `chrome-extension://test/${path}`, onMessage: { addListener: fn => { handler = fn; } }, onStartup: event, onInstalled: event },
    scripting: { executeScript: async () => {} },
    action: { onClicked: event }, alarms: { create: async () => {}, onAlarm: event },
    windows: { get: async id => {
      if (!openWindows.has(id)) throw Error('Window closed');
      return { id, type: 'normal' };
    }, onRemoved: { addListener: listener => { windowRemoved = listener; } } },
    tabs: { onRemoved: event, get: async id => ({ id, windowId: 11, url: snapshots[id - 1].url }),
      sendMessage: async (id, message) => {
        calls.push({ id, ...message });
        if (message.type === 'ghrc-chat-dispatcher:snapshot') return { ...snapshots[id - 1], observedAt: Date.now() };
        if (message.type === 'ghrc-chat-dispatcher:prepare') { if (afterPrepare) await afterPrepare({ setPaused: () => { state.paused = true; } }); return { ok: true }; }
        if (message.type === 'ghrc-chat-dispatcher:commit') { snapshots[id - 1].active = true; return { ok: true }; }
        if (message.type === 'ghrc-chat-dispatcher:review' || message.type === 'ghrc-chat-dispatcher:observe') return { ok: true };
      } },
  };
  sandbox.TokenVault = { loadTokens: async () => [{ token: 'fixture-only' }] };
  sandbox.fetchGitHub = async () => ({ number: 27, state: 'closed', merged, merge_commit_sha: sha,
    html_url: 'https://github.com/example/project/pull/27', base: { repo: { full_name: 'example/project' } } });
  vm.createContext(sandbox);
  for (const file of ['../../../js/dispatcher/core.js', '../../../js/dispatcher/background.js'])
    vm.runInContext(readFileSync(path.join(__dirname, file), 'utf8'), sandbox);
  return { module: sandbox.__GHRC_DISPATCHER_TEST__, calls, snapshots, state: () => state, handler: () => handler,
    sessionStorage, sandbox, reads, writes, openWindows, closeWindow: id => { openWindows.delete(id); windowRemoved(id); } };

}

test('100 worker wakes during a running tick create exactly one trailing tick', async t => {
  const h = await harness(t, { busy: true });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const send = h.sandbox.chrome.tabs.sendMessage;
  let blocked = false;
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === 'ghrc-chat-dispatcher:snapshot' && !blocked) {
      blocked = true;
      entered();
      await gate;
    }
    return send(id, message);
  };
  const first = h.module.scheduleTick('legacy');
  await started;
  h.reads.length = 0;
  for (let i = 0; i < 100; i++) {
    const id = i % 10 + 1;
    h.handler()({ type: 'ghrc-chat-dispatcher:wake' }, { id: 'test', tab: { id }, url: h.snapshots[id - 1].url }, response => assert.equal(response.ok, true));
  }
  await h.module.drainWakeRouting();
  assert.equal(h.module.runtimeCounts().pendingTicks, 1);
  assert.equal(h.reads.filter(keys => keys.includes('chatDispatcherSessionIds')).length, 1, 'one batched routing lookup');
  release();
  await first;
  await h.module.locked('legacy', () => {});
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 20);
  assert.equal(h.module.runtimeCounts().pendingTicks, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.module.runtimeCounts().queues, 0);
});

test('queued ticks coalesce without moving or discarding explicit commands', async t => {
  const h = await harness(t, { busy: true });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const order = [];
  const head = h.module.locked('legacy', async () => { await gate; order.push('head'); });
  const before = h.module.locked('legacy', () => { order.push('command-before'); });
  const send = h.sandbox.chrome.tabs.sendMessage;
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    if (id === 1 && message.type === 'ghrc-chat-dispatcher:snapshot') order.push('tick');
    return send(id, message);
  };
  const pending = h.module.scheduleTick('legacy');
  const after = h.module.locked('legacy', () => { order.push('command-after'); });
  for (let i = 0; i < 1000; i++) assert.equal(h.module.scheduleTick('legacy'), pending);
  assert.equal(h.module.runtimeCounts().pendingTicks, 1);
  release();
  await Promise.all([head, before, pending, after]);
  assert.deepEqual(order, ['head', 'command-before', 'tick', 'command-after']);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 10);
});

test('alarm and worker wakes coalesce while routing is already in flight', async t => {
  const h = await harness(t, { busy: true });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const get = h.sandbox.chrome.storage.local.get;
  let blocked = false;
  h.sandbox.chrome.storage.local.get = async keys => {
    if (keys.includes('chatDispatcherSessionIds') && !blocked) {
      blocked = true;
      entered();
      await gate;
    }
    return get(keys);
  };
  let releaseQueue;
  const head = h.module.locked('legacy', () => new Promise(resolve => { releaseQueue = resolve; }));
  const first = h.module.tickAll(1);
  await started;
  for (let i = 0; i < 100; i++) {
    assert.equal(h.module.tickAll(i % 10 + 1), first);
    assert.equal(h.module.tickAll(), first);
  }
  release();
  await first;
  assert.equal(h.module.runtimeCounts().pendingTicks, 1);
  assert.equal(h.reads.filter(keys => keys.includes('chatDispatcherSessionIds')).length, 2, 'one active and one trailing routing batch');
  releaseQueue();
  await head;
  await h.module.locked('legacy', () => {});
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 10);
});

test('unrelated tab wakes and paused sessions do not schedule ticks', async t => {
  const h = await harness(t, { busy: true });
  await h.module.tickAll(999);
  assert.equal(h.module.runtimeCounts().pendingTicks, 0);
  assert.equal(h.module.runtimeCounts().queues, 0);
  assert.equal(h.calls.length, 0);
  h.state().paused = true;
  await h.module.tickAll();
  assert.equal(h.module.runtimeCounts().queues, 0);
  assert.equal(h.calls.length, 0);
});

test('a queued trailing tick rechecks Pause without observing or sending', async t => {
  const h = await harness(t, { busy: true });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const send = h.sandbox.chrome.tabs.sendMessage;
  let blocked = false;
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === 'ghrc-chat-dispatcher:snapshot' && !blocked) {
      blocked = true;
      entered();
      await gate;
    }
    return send(id, message);
  };
  const first = h.module.scheduleTick('legacy');
  await started;
  const trailing = h.module.scheduleTick('legacy');
  assert.equal(h.module.runtimeCounts().pendingTicks, 1);
  const sender = { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html' };
  const paused = await new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:pause' }, sender, resolve));
  assert.equal(paused.ok, true);
  release();
  await Promise.all([first, trailing]);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 1);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  assert.equal((await h.module.readState()).paused, true);
});

test('failed ticks release their slot and the next wake can retry', async t => {
  const h = await harness(t, { busy: true });
  const get = h.sandbox.chrome.storage.local.get;
  let fail = true;
  h.sandbox.chrome.storage.local.get = async keys => {
    if (fail && keys.includes('chatDispatcherTasks')) { fail = false; throw Error('storage unavailable'); }
    return get(keys);
  };
  await assert.rejects(h.module.scheduleTick('legacy'), /storage unavailable/);
  assert.equal(h.module.runtimeCounts().pendingTicks, 0);
  await h.module.scheduleTick('legacy');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 10);
});

test('a blocked tick does not block another dispatcher session', async t => {
  const h = await harness(t, { busy: true });
  const other = '55555555-5555-4555-8555-555555555555';
  const state = structuredClone(h.state());
  state.id = other;
  state.workerWindowId = 22;
  state.workerWindowEpoch = 'fixture-browser';
  state.workers.forEach(worker => { worker.tabId += 10; });
  h.sessionStorage.chatDispatcherSessionIds = [other];
  h.sessionStorage['chatDispatcherState:' + other] = state;
  const getTab = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id > 10 && id <= 20
    ? { id, windowId: 22, url: h.snapshots[id - 11].url }
    : getTab(id);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const send = h.sandbox.chrome.tabs.sendMessage;
  let blocked = false;
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === 'ghrc-chat-dispatcher:snapshot' && id > 10) {
      h.calls.push({ id, ...message });
      return { ...h.snapshots[id - 11], observedAt: Date.now() };
    }
    if (message.type === 'ghrc-chat-dispatcher:snapshot' && !blocked) {
      blocked = true; entered(); await gate;
    }
    return send(id, message);
  };
  const first = h.module.scheduleTick('legacy');
  await started;
  await h.module.tickAll(11);
  await h.module.locked(other, () => {});
  assert.equal(h.calls.filter(c => c.id > 10 && c.type === 'ghrc-chat-dispatcher:snapshot').length, 10);
  assert.equal(h.calls.filter(c => c.id <= 10 && c.type === 'ghrc-chat-dispatcher:snapshot').length, 0);
  release();
  await first;
});

test('settled and rejected queue entries are reclaimed without releasing a newer tail', async t => {
  const h = await harness(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const order = [];
  const first = h.module.locked('legacy', async () => { await gate; order.push('first'); });
  const second = h.module.locked('legacy', async () => { order.push('second'); throw Error('expected'); });
  const third = h.module.locked('legacy', async () => { order.push('third'); });
  assert.equal(h.module.runtimeCounts().queues, 1);
  release();
  await Promise.allSettled([first, second, third]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['first', 'second', 'third']);
  assert.equal(h.module.runtimeCounts().queues, 0);
});

test('a durable Pause keeps its epoch until a queued Start has been canceled', async t => {
  const h = await harness(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const held = h.module.locked('legacy', () => gate);
  const sender = { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html' };
  const start = new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:start' }, sender, resolve));
  const pause = new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:pause' }, sender, resolve));
  assert.equal((await pause).ok, true);
  assert.equal(h.module.runtimeCounts().pauseEpochs, 1);
  release();
  await held;
  assert.match((await start).error, /Start was canceled by Pause/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.module.runtimeCounts().queues, 0);
  assert.equal(h.module.runtimeCounts().pauseRequests, 0);
  assert.equal(h.module.runtimeCounts().pauseEpochs, 0);
  assert.equal((await h.module.readState()).paused, true);
});

test('cleanup repairs tombstoned records without removing saved sessions or deletion guards', async t => {
  const h = await harness(t);
  const deleted = '33333333-3333-4333-8333-333333333333';
  const kept = '44444444-4444-4444-8444-444444444444';
  await h.module.command({ type: 'import', repository: 'example/project', manifest: [{ id: 'keep', prompt: 'Keep me' }] }, kept);
  h.sessionStorage.chatDispatcherDeletedSessionIds = [deleted];
  h.sessionStorage.chatDispatcherSessionIds.push(deleted);
  h.sessionStorage['chatDispatcherState:' + deleted] = { paused: true, workers: [] };
  h.sessionStorage['chatDispatcherTasks:' + deleted] = [{ id: 'orphan' }];
  h.sessionStorage['chatDispatcherPaused:' + deleted] = true;
  await h.module.cleanupDeletedSessions();
  assert.equal(h.sessionStorage['chatDispatcherState:' + deleted], undefined);
  assert.equal(h.sessionStorage['chatDispatcherTasks:' + deleted], undefined);
  assert.equal(h.sessionStorage['chatDispatcherPaused:' + deleted], undefined);
  assert.deepEqual(h.sessionStorage.chatDispatcherDeletedSessionIds, [deleted]);
  assert.equal((await h.module.readState(kept)).tasks[0].id, 'keep');
  await assert.rejects(h.module.command({ type: 'state' }, deleted), /deleted/);
});

test('worker cleanup removes only obsolete fields, preserving uncertain and identifying guards', async t => {
  const h = await harness(t, { busy: true });
  Object.assign(h.state().workers[0], { lastSeen: 123, dispatchNonce: 'old-receipt' });
  Object.assign(h.state().workers[1], { phase: 'identifying', dispatchNonce: 'needed-receipt', reservation: { nonce: 'needed-receipt' } });
  h.state().workers[1].fresh = true;
  h.state().workers[1].url = 'https://chatgpt.com/';
  h.snapshots[1].url = 'https://chatgpt.com/';
  Object.assign(h.state().workers[2], { phase: 'review', reservation: { nonce: 'uncertain' } });
  await h.module.tick();
  assert.equal(h.state().workers[0].lastSeen, undefined);
  assert.equal(h.state().workers[0].dispatchNonce, undefined);
  assert.equal(h.state().workers[1].dispatchNonce, 'needed-receipt');
  assert.equal(h.state().workers[2].reservation.nonce, 'uncertain');
});

test('new dispatcher sessions have no preselected repository', async t => {
  const h = await harness(t);
  const { state } = await h.module.command({ type: 'state' }, '33333333-3333-4333-8333-333333333333');
  assert.equal(state.repository, '');
  assert.equal(state.tasks.length, 0);
});

test('large legacy checklists migrate once and routine worker checks never rewrite tasks', async t => {
  const h = await harness(t, { busy: true });
  for (let i = 0; i < 600; i++) h.state().tasks.push({ id: 'bulk-' + i, prompt: 'x'.repeat(500), status: 'pending' });
  const original = structuredClone(h.state().tasks);
  await h.module.tick();
  const migrated = h.writes.filter(write => 'chatDispatcherTasks' in write);
  assert.equal(migrated.length, 1);
  assert.deepEqual(migrated[0].chatDispatcherTasks, original);
  assert.equal('tasks' in migrated[0].chatDispatcherState, false);
  assert.deepEqual(migrated[0].chatDispatcherState.taskSummary, { total: 602, merged: 0 });
  h.reads.length = 0;
  h.writes.length = 0;
  await h.module.tick();
  assert.equal(h.reads.filter(keys => keys.includes('chatDispatcherTasks')).length, 1, 'load tasks once per tick');
  assert.equal(h.writes.length, 0, 'unchanged worker observations do not persist anything');
  assert.deepEqual((await h.module.readState()).tasks, original);
});

test('verified merges and dispatch reservations persist tasks together with their worker state', async t => {
  const h = await harness(t, { confirmed: true });
  await h.module.tick();
  const reservation = h.writes.find(write => write.chatDispatcherTasks?.some(task => task.status === 'dispatching'));
  assert.ok(reservation);
  assert.equal(reservation.chatDispatcherState.workers[0].reservation.taskId, 'task-0060');
  const final = (await h.module.readState()).tasks;
  assert.equal(final[0].status, 'merged');
  assert.equal(final[1].status, 'running');
  assert.equal((await h.module.listSessions())[0].merged, 1);
});

test('active chats are observation-only', async t => {
  const h = await harness(t, { busy: true }); await h.module.tick();
  assert.equal(h.calls.filter(c => c.type !== 'ghrc-chat-dispatcher:snapshot').length, 0);
  assert.equal(h.state().tasks[1].status, 'pending');
});

test('running ticks enable observers and Pause disables only its workers', async t => {
  const h = await harness(t, { busy: true });
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot' && c.observe === true).length, 10);
  await new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:pause' }, { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html' }, resolve));
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:observe' && c.enabled === false).length, 10);
  h.calls.length = 0;
  await h.module.tick();
  assert.equal(h.calls.length, 0);
});

test('the last verified task pauses its session and disables every observer', async t => {
  const h = await harness(t, { confirmed: true });
  h.state().tasks.pop();
  for (const worker of h.state().workers.slice(1)) {
    worker.phase = 'ready';
    worker.taskId = null;
  }
  await h.module.tick();
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().paused, true);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:observe' && c.enabled === false).length, 10);
  h.calls.length = 0;
  await h.module.tick();
  assert.equal(h.calls.length, 0);
});

test('a merge claim without GitHub merged=true cannot advance the task', async t => {
  const h = await harness(t, { confirmed: true, merged: false }); await h.module.tick();
  assert.equal(h.state().tasks[1].status, 'pending');
  const prepare = h.calls.find(c => c.type === 'ghrc-chat-dispatcher:prepare');
  assert.match(prepare.prompt, /Finish your existing.*task-0059/);
  assert.equal(h.state().workers[0].reminderSent, true);
});

test('only an independently verified merge releases the next task', async t => {
  const h = await harness(t, { confirmed: true }); await h.module.tick();
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().tasks[1].status, 'running');
  assert.equal(h.state().workers[0].taskId, 'task-0060');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1, 'a second cycle must not duplicate the send');
});

test('draft replacement is paused-only, opt-in, and passed only for text drafts', async t => {
  const h = await harness(t, { confirmed: true });
  Object.assign(h.snapshots[0], { draftPresent: true, draftTextPresent: true, hasContext: false });
  await h.module.tick();
  assert.equal(h.calls.filter(call => call.type === 'ghrc-chat-dispatcher:prepare').length, 0);
  assert.equal(h.state().tasks[1].status, 'pending');
  await assert.rejects(h.module.command({ type: 'preferences', replaceExistingDrafts: true }), /Pause/);
  h.state().paused = true;
  await h.module.command({ type: 'preferences', replaceExistingDrafts: true });
  assert.equal(h.state().replaceExistingDrafts, true);
  h.state().paused = false;
  await h.module.tick();
  const prepare = h.calls.find(call => call.type === 'ghrc-chat-dispatcher:prepare');
  assert.equal(prepare.replaceDraft, true);
  assert.match(prepare.prompt, /Task: task-0060/);
  assert.equal(h.state().tasks[1].status, 'running');
});

test('draft replacement never replaces contextual or unverified drafts', async t => {
  for (const draft of [
    { draftPresent: true, draftTextPresent: true, hasContext: true },
    { draftPresent: true, draftTextPresent: undefined, hasContext: undefined },
  ]) {
    const h = await harness(t, { confirmed: true });
    h.state().replaceExistingDrafts = true;
    Object.assign(h.snapshots[0], draft);
    await h.module.tick();
    assert.equal(h.calls.some(call => call.type === 'ghrc-chat-dispatcher:prepare'), false);
    assert.equal(h.state().tasks[1].status, 'pending');
  }
});

test('draft replacement is also applied to a merge follow-up without assigning a new task', async t => {
  const h = await harness(t);
  h.state().replaceExistingDrafts = true;
  Object.assign(h.snapshots[0], { draftPresent: true, draftTextPresent: true, hasContext: false });
  await h.module.tick();
  const prepare = h.calls.find(call => call.type === 'ghrc-chat-dispatcher:prepare');
  assert.equal(prepare.replaceDraft, true);
  assert.match(prepare.prompt, /Finish your existing/);
  assert.equal(h.state().tasks[1].status, 'pending');
});

test('pause during prepare prevents commit', async t => {
  const h = await harness(t, { confirmed: true, afterPrepare: async ({ setPaused }) => setPaused() }); await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  assert.equal(h.state().paused, true);
  assert.equal(h.state().workers[0].phase, 'review');
});

test('an uncertain reservation after restart is not replayed', async t => {
  const h = await harness(t, { confirmed: true, phase: 'dispatching' }); await h.module.tick();
  assert.equal(h.calls.some(c => c.type === 'ghrc-chat-dispatcher:prepare' || c.type === 'ghrc-chat-dispatcher:commit'), false);
});

test('content scripts cannot import tasks or start the dispatcher', async t => {
  const h = await harness(t);
  let responded = false;
  h.handler()({ type: 'ghrc-chat-dispatcher:import', manifest: [] }, { id: 'test', tab: { id: 1 }, url: 'https://chatgpt.com/c/thread-1' }, () => { responded = true; });
  assert.equal(responded, false);
  assert.equal(h.state().tasks.length, 2);
});

test('unfinished merge follow-ups resume the same task after persisted backoff', async t => {
  const h = await harness(t); await h.module.tick();
  assert.equal(h.state().workers[0].mergeRetryCount, 1);
  assert.ok(h.state().workers[0].mergeRetryAt > Date.now());
  h.snapshots[0].active = false;
  h.snapshots[0].reply = 'DNS failed; PR is still open.';
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
  h.state().workers[0].mergeRetryAt = Date.now() - 1;
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 2);
  assert.equal(h.state().workers[0].mergeRetryCount, 2);
  assert.ok(h.state().workers[0].mergeRetryAt >= Date.now() + 119000);
  assert.equal(h.state().tasks[1].status, 'pending');
  assert.equal(h.state().workers[0].taskId, 'task-0059');
  assert.match(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:prepare').at(-1).prompt,
    /Finish your existing.*task-0059/);

  // GitHub proof is checked even during backoff; it immediately releases
  // the next task and clears the old retry state.
  h.snapshots[0].active = false;
  h.snapshots[0].reply = `MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27 ${sha}`;
  await h.module.tick();
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().tasks[1].status, 'running');
  assert.equal(h.state().workers[0].mergeRetryCount, undefined);
  assert.equal(h.state().workers[0].mergeRetryAt, undefined);
});

test('legacy exhausted reminder recovers automatically without replaying an uncertain send', async t => {
  const h = await harness(t, { phase: 'awaiting-merge' });
  h.state().workers[0].reminderSent = true;
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
  h.snapshots[0].active = false;
  Object.assign(h.state().workers[0], {
    phase: 'review', mergeRetryAt: Date.now() - 1,
    reservation: { kind: 'follow-up', taskId: 'task-0059', nonce: 'uncertain' },
  });
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
  assert.equal(h.state().tasks[1].status, 'pending');
});

test('elapsed retry deadlines do not override a busy chat, protected draft, or pause', async t => {
  const h = await harness(t, { busy: true, phase: 'awaiting-merge' });
  Object.assign(h.state().workers[0], { reminderSent: true, mergeRetryCount: 1, mergeRetryAt: 0 });
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  Object.assign(h.snapshots[0], { active: false, draftPresent: true });
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  h.snapshots[0].draftPresent = false;
  h.state().paused = true;
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
});

test('unverified duplicate and no-op outcomes stop automatic retries without counting a merge', async t => {
  for (const code of ['duplicate-unverified', 'not-needed', 'permission', 'attribution', 'unsupported']) {
    const h = await harness(t);
    h.snapshots[0].reply = `MERGE_BLOCKED task-0059 https://github.com/example/project ${code} | Needs review`;
    await h.module.tick();
    assert.equal(h.state().workers[0].phase, 'merge-review');
    assert.equal(h.state().workers[0].mergeIssue.code, code);
    assert.equal(h.state().tasks[0].status, 'running');
    assert.equal(h.state().tasks[1].status, 'pending');
    await h.module.tick();
    assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  }
});

test('an operator can retry an exact merge review without approving a merge or bypassing a draft', async t => {
  const h = await harness(t);
  h.snapshots[0].reply = 'MERGE_BLOCKED task-0059 https://github.com/example/project not-needed | No useful change';
  await h.module.tick();
  const issue = h.state().workers[0].mergeIssue;
  await assert.rejects(h.module.command({ type: 'retry-merge-review', slot: 1,
    issue: { ...issue, detail: 'stale' } }), /review changed/);
  await h.module.command({ type: 'retry-merge-review', slot: 1, issue });
  h.snapshots[0].draftPresent = true;
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  h.snapshots[0].draftPresent = false;
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
  assert.equal(h.state().tasks[0].status, 'running');
  assert.equal(h.state().tasks[1].status, 'pending');
  h.snapshots[0].active = false;
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'merge-review');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
});

test('reviewed duplicate advances only through independently verified existing merge proof', async t => {
  const h = await harness(t);
  h.snapshots[0].reply = 'MERGE_BLOCKED task-0059 https://github.com/example/project duplicate-unverified | No PR found';
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'merge-review');
  h.snapshots[0].reply = `MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27 ${sha}`;
  await h.module.tick();
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().tasks[1].status, 'running');
  assert.equal(h.state().workers[0].mergeIssue, undefined);
});

test('retryable outcomes use backoff and historical blocker text cannot stop a new response', async t => {
  const h = await harness(t);
  h.snapshots[0].reply = 'MERGE_BLOCKED task-0059 https://github.com/example/project duplicate-open | Existing PR pending';
  await h.module.tick();
  assert.equal(h.state().workers[0].mergeIssue.code, 'duplicate-open');
  assert.equal(h.state().workers[0].mergeRetryCount, 1);
  assert.match(h.calls.find(c => c.type === 'ghrc-chat-dispatcher:prepare').prompt, /Previous outcome: Equivalent PR still open/);
  h.snapshots[0].active = false;
  h.snapshots[0].confirmationText = 'MERGE_BLOCKED task-0059 https://github.com/example/project not-needed | Old reply';
  h.snapshots[0].reply = 'Checks are still running.';
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'awaiting-merge');
  assert.equal(h.state().workers[0].mergeIssue, undefined);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
});

test('an earlier unverified task in an adopted chat also blocks advancement', async t => {
  const h = await harness(t, { confirmed: true });
  h.state().workers[0].pendingTaskIds = ['task-0058', 'task-0059'];
  await h.module.tick();
  assert.equal(h.state().tasks[1].status, 'pending');
  assert.match(h.calls.find(c => c.type === 'ghrc-chat-dispatcher:prepare').prompt, /task-0058/);
  assert.deepEqual(h.state().workers[0].verifiedTaskIds, ['task-0059']);
});

test('reviewing an unsent merge follow-up does not requeue its existing task', async t => {
  const h = await harness(t);
  h.state().paused = true;
  h.state().workers[0].phase = 'review';
  h.state().workers[0].reservation = { nonce: 'review-me', taskId: 'task-0059', kind: 'follow-up', previousPhase: 'awaiting-merge' };
  await h.module.command({ type: 'review', slot: 1, decision: 'not-sent' });
  assert.equal(h.state().tasks[0].status, 'running');
  assert.equal(h.state().workers[0].phase, 'awaiting-merge');
});

test('immediate Pause changes only its separate gate and preserves task progress', async t => {
  const h = await harness(t);
  h.state().tasks[0].status = 'merged';
  await new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:pause' }, { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html' }, resolve));
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal((await h.module.command({ type: 'state' })).state.paused, true);
});

test('the installed full-page extension dashboard can address its worker', async t => {
  const h = await harness(t);
  const response = await new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:state' }, { id: 'test', tab: { id: 42 }, url: 'chrome-extension://test/chat-dispatcher.html' }, resolve));
  assert.equal(response.ok, true);
  assert.equal(response.state.workers.length, 10);
});

test('GitHub failure blocks advancement and never changes credentials', async t => {
  const h = await harness(t, { confirmed: true });
  h.sandbox.fetchGitHub = async () => { throw Error('Unavailable'); };
  await h.module.tick();
  assert.equal(h.state().tasks[1].status, 'pending');
  assert.equal(h.calls.some(c => c.type === 'ghrc-chat-dispatcher:prepare'), false);
  assert.match(h.state().workers[0].error, /GitHub verification failed/);
});

test('publishing preference can only change while paused', async t => {
  const h = await harness(t);
  await assert.rejects(h.module.command({ type: 'preferences', preferCodexPony: true }), /Pause/);
  h.state().paused = true;
  await h.module.command({ type: 'preferences', preferCodexPony: true });
  assert.equal(h.state().preferCodexPony, true);
  await h.module.command({ type: 'preferences', replaceExistingDrafts: true });
  assert.equal(h.state().preferCodexPony, true, 'independent preference update preserves publishing choice');
  assert.equal(h.state().replaceExistingDrafts, true);
  await h.module.command({ type: 'preferences', replaceExistingDrafts: false });
  assert.equal(h.state().replaceExistingDrafts, false);
});


test('worker limits are paused-only integers and default to ten', async t => {
  const h = await harness(t);
  assert.equal((await h.module.readState()).workerLimit, 10);
  await assert.rejects(h.module.command({ type: 'preferences', workerLimit: 3 }), /Pause/);
  h.state().paused = true;
  for (const value of [0, 21, 1.5, '3', null]) {
    await assert.rejects(h.module.command({ type: 'preferences', workerLimit: value }), /whole number/);
  }
  for (const value of [1, 20, 3]) {
    await h.module.command({ type: 'preferences', workerLimit: value });
    assert.equal((await h.module.readState()).workerLimit, value);
  }
});

test('a smaller initial pool dispatches and expands without replacing existing workers or Project', async t => {
  const h = await harness(t, { busy: true });
  const home = 'https://chatgpt.com/g/g-p-' + 'a'.repeat(32) + '-project/project';
  h.state().paused = true;
  h.state().workers = [];
  await h.sandbox.chrome.storage.local.set({ chatDispatcherProjectUrl: home });
  await h.module.command({ type: 'preferences', workerLimit: 3 });
  const created = [];
  h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: created.length, windowId: options.windowId }; };
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(h.state().workers.length, 3);
  const original = structuredClone(h.state().workers);
  await h.sandbox.chrome.storage.local.set({ chatDispatcherProjectUrl: '' });
  h.state().paused = true;
  await h.module.command({ type: 'preferences', workerLimit: 5 });
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(created.length, 5);
  assert.ok(created.every(tab => tab.url === home && tab.active === false));
  assert.deepEqual(h.state().workers.slice(0, 3), original);
  assert.equal(new Set(h.state().workers.map(w => w.slot)).size, 5);
  h.state().workers.forEach((worker, index) => {
    worker.fresh = false;
    worker.url = h.snapshots[index].url;
  });
  await h.module.tick();
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:snapshot').length, 5);
});

test('shrinking drains verified and idle workers without closing tabs or losing history', async t => {
  const h = await harness(t, { busy: true });
  h.state().paused = true;
  const old = h.state().workers[9];
  old.phase = 'merged';
  old.taskId = 'finished';
  h.state().tasks.push({ id: 'finished', prompt: 'Done', status: 'merged', chatUrl: old.url });
  h.snapshots[9].active = false;
  Object.assign(h.state().workers[8], { phase: 'ready', taskId: null });
  // This ready worker is still busy with manually initiated work.
  h.sandbox.chrome.tabs.remove = async () => assert.fail('reduction must never close a tab');
  await h.module.command({ type: 'preferences', workerLimit: 8 });
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  await h.module.tick();
  assert.equal(h.state().workers.length, 9);
  assert.equal(h.state().workers.some(w => w.slot === 10), false);
  assert.equal(h.state().workers.some(w => w.slot === 9), true);
  assert.equal(h.state().tasks.find(t => t.id === 'finished').chatUrl, old.url);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:prepare').length, 0);
  h.snapshots[8].active = false;
  await h.module.tick();
  assert.equal(h.state().workers.length, 8);
  assert.equal(h.state().workers.some(w => w.slot === 9), false);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:observe' && c.enabled === false).length, 2);
});

test('oversized pools retain uncertain reservations and do not start new work', async t => {
  const h = await harness(t, { busy: true });
  h.state().paused = true;
  h.state().workers[9].phase = 'review';
  h.state().workers[9].reservation = { nonce: 'uncertain', kind: 'follow-up' };
  await h.module.command({ type: 'preferences', workerLimit: 1 });
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  await h.module.tick();
  assert.equal(h.state().workers.length, 10);
  assert.equal(h.state().workers[9].reservation.nonce, 'uncertain');
  assert.equal(h.calls.some(c => c.type === 'ghrc-chat-dispatcher:prepare'), false);
});

test('initial worker creation uses the actual dashboard sender window, and expansion ignores dashboard focus', async t => {
  const h = await harness(t, { busy: true });
  h.state().paused = true;
  h.state().workers = [];
  await h.module.command({ type: 'preferences', workerLimit: 2 });
  const created = [];
  h.sandbox.chrome.tabs.create = async options => {
    created.push(options);
    return { id: created.length, windowId: options.windowId };
  };
  // Prevent the automatic post-Start tick from needing fresh-page fixture URLs.
  const sender = { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html', tab: { windowId: 22 } };
  const response = await new Promise(resolve => h.handler()({
    type: 'ghrc-chat-dispatcher:start', dashboardWindowId: 33,
  }, sender, resolve));
  assert.equal(response.ok, true);
  await h.module.locked('legacy', () => {});
  assert.equal(h.state().workerWindowId, 22);
  assert.deepEqual(created.map(tab => tab.windowId), [22, 22]);
  h.state().paused = true;
  await h.module.command({ type: 'preferences', workerLimit: 3 });
  await h.module.command({ type: 'start', dashboardWindowId: 33 });
  assert.deepEqual(created.map(tab => tab.windowId), [22, 22, 22]);
});

test('legacy migration uses the earliest surviving worker window rather than the dashboard', async t => {
  const h = await harness(t, { busy: true });
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => {
    if (id === 1) throw Error('Tab closed');
    return { ...await get(id), windowId: id === 2 ? 22 : 33 };
  };
  h.state().paused = true;
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(h.state().workerWindowId, 22);
  assert.equal(h.state().workerWindowEpoch, 'fixture-browser');
});

test('closed original window pauses and never opens in a focused fallback', async t => {
  const h = await harness(t, { busy: true });
  await h.module.tick();
  assert.equal(h.state().workerWindowId, 11);
  h.closeWindow(11);
  await new Promise(resolve => setImmediate(resolve));
  await h.module.locked('legacy', () => {});
  assert.equal(h.state().paused, true);
  assert.match(h.state().windowIssue, /original worker window closed/i);
  h.sandbox.chrome.tabs.create = async () => assert.fail('must not open in another window');
  await assert.rejects(h.module.command({ type: 'start', dashboardWindowId: 22 }), /Confirm a new window/);
  const assignments = h.state().workers.map(w => w.taskId);
  const sender = { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html', tab: { windowId: 22 } };
  const confirmed = await new Promise(resolve => h.handler()({ type: 'ghrc-chat-dispatcher:confirm-window', dashboardWindowId: 33 }, sender, resolve));
  assert.equal(confirmed.ok, true);
  assert.equal(h.state().workerWindowId, 22);
  assert.equal(h.state().windowIssue, null);
  assert.deepEqual(h.state().workers.map(w => w.taskId), assignments);
});

test('a stale browser-session window ID requires explicit confirmation even when reused', async t => {
  const h = await harness(t, { busy: true });
  Object.assign(h.state(), { workerWindowId: 11, workerWindowEpoch: 'previous-browser' });
  await h.module.tick();
  assert.equal(h.state().paused, true);
  assert.match(h.state().windowIssue, /browser session changed/i);
  assert.equal(h.calls.some(c => c.type === 'ghrc-chat-dispatcher:snapshot'), false);
  await h.module.command({ type: 'confirm-window', dashboardWindowId: 22 });
  assert.equal(h.state().workerWindowId, 22);
  assert.equal(h.state().workerWindowEpoch, 'fixture-browser');
});

test('a missing dashboard window refuses first Start without creating tabs', async t => {
  const h = await harness(t);
  h.state().paused = true;
  h.state().workers = [];
  h.sandbox.chrome.tabs.create = async () => assert.fail('must not choose a focused window');
  await assert.rejects(h.module.command({ type: 'start' }), /window could not be determined/);
  assert.equal(h.state().workers.length, 0);
});

test('a replacement that leaves the pinned window cannot close the original chat', async t => {
  const h = await harness(t, { confirmed: true });
  const original = h.state().workers[0].url;
  h.state().tasks.unshift({ id: 'prior-1', status: 'merged', chatUrl: original }, { id: 'prior-2', status: 'merged', chatUrl: original });
  const created = [];
  h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: 101, windowId: 11 }; };
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id === 101 ? { id, windowId: 22, url: 'https://chatgpt.com/' } : get(id);
  h.sandbox.chrome.tabs.remove = async () => assert.fail('original must remain open');
  await h.module.tick();
  assert.equal(created.length, 1);
  assert.equal(created[0].windowId, 11);
  assert.equal(h.state().paused, true);
  assert.equal(h.state().workers[0].tabId, 1);
  assert.equal(h.state().workers[0].rotation.newTabId, 101);
  assert.match(h.state().windowIssue, /outside the pinned worker window/);
});

test('first Start creates ten fresh tabs, and resume reuses them', async t => {
  const h = await harness(t);
  const state = h.state(); state.paused = true; state.workers = [];
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state });
  const created = [];
  h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: 100 + created.length, windowId: options.windowId }; };
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(created.length, 10);
  assert.ok(created.every(tab => tab.url === 'https://chatgpt.com/' && tab.active === false));
  assert.ok(h.state().workers.every(worker => worker.fresh && worker.phase === 'ready'));
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(created.length, 10);
});

test('a fresh send waits for its unique assistant receipt without replaying', async t => {
  const h = await harness(t);
  const state = h.state();
  Object.assign(state.workers[0], { fresh: true, taskId: null, phase: 'ready', url: 'https://chatgpt.com/' });
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state });
  Object.assign(h.snapshots[0], { url: 'https://chatgpt.com/', fresh: true });
  const send = h.sandbox.chrome.tabs.sendMessage;
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    const result = await send(id, message);
    return message.type === 'ghrc-chat-dispatcher:commit' ? { ok: true, pendingIdentity: true } : result;
  };
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'identifying');
  const nonce = h.state().workers[0].dispatchNonce;
  Object.assign(h.snapshots[0], { url: 'https://chatgpt.com/c/fresh-thread', fresh: false, confirmationText: 'Unrelated reply' });
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'identifying');
  h.snapshots[0].confirmationText = `DISPATCH_RECEIVED ${nonce}`;
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'running');
  assert.equal(h.state().workers[0].url, 'https://chatgpt.com/c/fresh-thread');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 1);
});

test('uncertain submission recovers only through exact independently verified merge proof', async t => {
  const h = await harness(t, { confirmed: true, phase: 'review' });
  const state = h.state();
  state.workers[0].reservation = { kind: 'task', taskId: 'task-0059', nonce: 'old-send' };
  state.workers[0].error = 'Uncertain send';
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state });
  await h.module.tick();
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().workers[0].taskId, 'task-0060');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:prepare').length, 1);
  assert.match(h.calls.find(c => c.type === 'ghrc-chat-dispatcher:prepare').prompt, /Task: task-0060/);
});

test('a missing content listener reconnects without reloading or sending a prompt', async t => {
  const h = await harness(t, { busy: true });
  const send = h.sandbox.chrome.tabs.sendMessage;
  let first = true; let injections = 0;
  h.sandbox.chrome.scripting.executeScript = async () => { injections++; };
  h.sandbox.chrome.tabs.sendMessage = async (id, message) => {
    if (first) { first = false; throw Error('Receiving end does not exist'); }
    return send(id, message);
  };
  await h.module.tick();
  assert.equal(injections, 1);
  assert.equal(h.calls.filter(c => c.type !== 'ghrc-chat-dispatcher:snapshot').length, 0);
  assert.equal(h.state().workers[0].error, '');
});

test('temporary tab URLs bind through the authoritative main frame and unique receipt', async t => {
  const h = await harness(t, { busy: true });
  const state = h.state();
  Object.assign(state.workers[0], { phase: 'identifying', fresh: true, dispatchNonce: 'frame-receipt' });
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state });
  h.snapshots[0].confirmationText = 'DISPATCH_RECEIVED frame-receipt';
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id === 1 ? { id, url: 'https://chatgpt.com/c/local-chatgpt%3Atemporary-thread' } : get(id);
  h.sandbox.chrome.webNavigation = { getFrame: async () => ({ url: h.snapshots[0].url }) };
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'running');
  assert.equal(h.state().workers[0].url, h.snapshots[0].url);
  assert.equal(h.calls.some(c => c.type === 'ghrc-chat-dispatcher:commit'), false);
});

test('the third GitHub-verified job closes only the idle old chat and opens a fresh one', async t => {
  const h = await harness(t, { confirmed: true });
  const original = h.state().workers[0].url;
  h.state().tasks.unshift(
    { id: 'prior-1', status: 'merged', chatUrl: original },
    { id: 'prior-2', status: 'merged', chatUrl: original },
  );
  const created = [], removed = [];
  h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: 101, windowId: options.windowId, url: options.url }; };
  h.sandbox.chrome.tabs.remove = async id => { removed.push(id); };
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id === 101 ? { id, windowId: 11, url: 'https://chatgpt.com/' } : get(id);
  await h.module.tick();
  assert.equal(h.state().tasks.find(task => task.id === 'task-0059').status, 'merged');
  assert.equal(h.state().tasks.find(task => task.id === 'task-0060').status, 'pending');
  assert.equal(created.length, 1);
  assert.equal(created[0].url, 'https://chatgpt.com/');
  assert.equal(created[0].active, false);
  assert.equal(created[0].windowId, 11);
  assert.deepEqual(removed, [1]);
  assert.equal(h.state().workers[0].tabId, 101);
  assert.equal(h.state().workers[0].url, 'https://chatgpt.com/');
  assert.equal(h.state().workers[0].taskId, null);
  assert.equal(h.state().workers[0].fresh, true);
  assert.equal(h.state().workers[0].phase, 'ready');
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
  assert.equal(h.state().tasks[0].chatUrl, original, 'completed task history stays attached to its old conversation');
});

test('fewer than three merged jobs do not rotate a chat', async t => {
  const h = await harness(t, { confirmed: true });
  h.state().tasks.unshift({ id: 'prior-1', status: 'merged', chatUrl: h.state().workers[0].url });
  let created = 0, removed = 0;
  h.sandbox.chrome.tabs.create = async () => { created++; };
  h.sandbox.chrome.tabs.remove = async () => { removed++; };
  await h.module.tick();
  assert.equal(created, 0);
  assert.equal(removed, 0);
  assert.equal(h.state().tasks.find(task => task.id === 'task-0060').status, 'running');
});

test('interrupted rotation reuses the reserved new chat and never resends a job', async t => {
  const h = await harness(t, { confirmed: true });
  const original = h.state().workers[0].url;
  h.state().tasks.unshift(
    { id: 'prior-1', status: 'merged', chatUrl: original },
    { id: 'prior-2', status: 'merged', chatUrl: original },
  );
  let creations = 0, attempts = 0;
  h.sandbox.chrome.tabs.create = async options => { creations++; return { id: 101, windowId: options.windowId }; };
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id === 101 ? { id, windowId: 11, url: 'https://chatgpt.com/' } : get(id);
  h.sandbox.chrome.tabs.remove = async () => { if (++attempts === 1) throw Error('Closing the tab failed'); };
  await h.module.tick();
  assert.equal(h.state().workers[0].phase, 'rotating');
  assert.equal(h.state().workers[0].tabId, 1);
  assert.equal(h.state().workers[0].rotation.newTabId, 101);
  assert.equal(h.state().tasks.find(task => task.id === 'task-0060').status, 'pending');
  await h.module.tick();
  assert.equal(creations, 1);
  assert.equal(attempts, 2);
  assert.equal(h.state().workers[0].phase, 'ready');
  assert.equal(h.state().workers[0].tabId, 101);
  assert.equal(h.calls.filter(c => c.type === 'ghrc-chat-dispatcher:commit').length, 0);
});

test('busy or drafted chats are not closed during rotation', async t => {
  const h = await harness(t, { confirmed: true });
  const original = h.state().workers[0].url;
  h.state().tasks.unshift(
    { id: 'prior-1', status: 'merged', chatUrl: original },
    { id: 'prior-2', status: 'merged', chatUrl: original },
  );
  h.snapshots[0].draftPresent = true;
  let created = 0, closed = 0;
  h.sandbox.chrome.tabs.create = async options => { created++; return { id: 101, windowId: options.windowId }; };
  h.sandbox.chrome.tabs.remove = async () => { closed++; };
  await h.module.tick();
  assert.equal(created, 0);
  assert.equal(closed, 0);
  assert.equal(h.state().tasks.find(task => task.id === 'task-0060').status, 'pending');
  h.snapshots[0].draftPresent = false;
  const get = h.sandbox.chrome.tabs.get;
  h.sandbox.chrome.tabs.get = async id => id === 101 ? { id, windowId: 11, url: 'https://chatgpt.com/' } : get(id);
  const send = h.sandbox.chrome.tabs.sendMessage;
  h.sandbox.chrome.tabs.sendMessage = async (id, msg) => {
    if (id === 1 && msg.type === 'ghrc-chat-dispatcher:snapshot' && created) h.snapshots[0].active = true;
    return send(id, msg);
  };
  await h.module.tick();
  assert.equal(created, 1);
  assert.equal(closed, 0);
  assert.equal(h.state().workers[0].phase, 'rotating');
});

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

test('opening or refreshing an unused dispatcher does not persist a session', async t => {
  const h = await harness(t);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state } = await h.module.command({ type: 'state' }, SESSION_A);
    assert.equal(state.tasks.length, 0);
    const { sessions } = await h.module.command({ type: 'sessions' }, SESSION_A);
    assert.deepEqual(Array.from(sessions, session => session.id), ['legacy']);
  }
  assert.equal(h.writes.length, 0);
  assert.deepEqual(Array.from(await h.module.sessionIds()), ['legacy']);
  assert.equal(h.sessionStorage['chatDispatcherState:' + SESSION_A], undefined);
});

test('old registry-only entries are deleted without blocking later real saves', async t => {
  const h = await harness(t);
  h.sessionStorage.chatDispatcherSessionIds = [SESSION_A];
  h.sessionStorage['chatDispatcherPaused:' + SESSION_A] = true;
  assert.deepEqual(Array.from(await h.module.listSessions(), session => session.id), ['legacy']);
  assert.deepEqual(h.sessionStorage.chatDispatcherSessionIds, []);
  assert.equal(h.sessionStorage['chatDispatcherPaused:' + SESSION_A], undefined);
  assert.equal(h.sessionStorage.chatDispatcherDeletedSessionIds, undefined);
  await h.module.command({ type: 'state' }, SESSION_A);
  await h.module.command({ type: 'sessions' }, SESSION_A);
  assert.deepEqual(h.sessionStorage.chatDispatcherSessionIds, []);
  await assert.rejects(h.module.command({ type: 'import', repository: '', manifest: [] }, SESSION_B), /Enter owner/);
  assert.equal(h.sessionStorage.chatDispatcherSessionIds.includes(SESSION_B), false);
  await h.module.command({ type: 'preferences', workerLimit: 5 }, SESSION_A);
  await h.module.command({ type: 'import', repository: 'example/project',
    manifest: [{ id: 'first', prompt: 'Save a real task' }] }, SESSION_B);
  assert.deepEqual(Array.from(await h.module.listSessions(), session => session.id), ['legacy', SESSION_A, SESSION_B]);
  assert.equal((await h.module.readState(SESSION_A)).workerLimit, 5);
  assert.equal((await h.module.readState(SESSION_B)).tasks[0].id, 'first');
  assert.ok(h.writes.some(write => write.chatDispatcherSessionIds?.includes(SESSION_B)
    && write['chatDispatcherState:' + SESSION_B] && write['chatDispatcherTasks:' + SESSION_B]));
});

test('empty registry cleanup preserves orphaned task data and saved sessions', async t => {
  const h = await harness(t);
  const orphan = '33333333-3333-4333-8333-333333333333';
  const orphanTasks = [{ id: 'recover', prompt: 'Recover me', status: 'pending' }];
  await h.module.command({ type: 'import', repository: 'example/project',
    manifest: [{ id: 'saved', prompt: 'Keep me' }] }, SESSION_B);
  h.sessionStorage.chatDispatcherSessionIds.push(SESSION_A, orphan);
  h.sessionStorage['chatDispatcherTasks:' + orphan] = orphanTasks;
  await h.module.listSessions();
  assert.deepEqual(h.sessionStorage.chatDispatcherSessionIds, ['legacy', SESSION_B, orphan]);
  assert.deepEqual(h.sessionStorage['chatDispatcherTasks:' + orphan], orphanTasks);
  assert.equal((await h.module.readState(SESSION_B)).tasks[0].id, 'saved');
});

test('independent dispatchers retain separate task manifests and preferences', async t => {
  const h = await harness(t);
  await h.module.command({ type: 'import', repository: 'example/project',
    manifest: [{ id: 'one', prompt: 'First manifest' }] }, SESSION_A);
  await h.module.command({ type: 'import', repository: 'pony-factor/flawless-GPT',
    manifest: [{ id: 'two', prompt: 'Second manifest' }] }, SESSION_B);
  await h.module.command({ type: 'preferences', preferCodexPony: true }, SESSION_A);
  const a = (await h.module.command({ type: 'state' }, SESSION_A)).state;
  const b = (await h.module.command({ type: 'state' }, SESSION_B)).state;
  assert.equal(a.id, SESSION_A);
  assert.equal(b.id, SESSION_B);
  assert.equal(a.repository, 'example/project');
  assert.equal(b.repository, 'pony-factor/flawless-GPT');
  assert.deepEqual(a.tasks.map(t => t.id), ['one']);
  assert.deepEqual(b.tasks.map(t => t.id), ['two']);
  assert.equal(a.preferCodexPony, true);
  assert.equal(Boolean(b.preferCodexPony), false);
  assert.equal(h.state().tasks[0].id, 'task-0059', 'legacy progress remains intact');
  const sessions = await h.module.listSessions();
  assert.deepEqual(Array.from(sessions, s => s.id), ['legacy', SESSION_A, SESSION_B]);
});

test('two dispatchers can start their own ten-chat pools without cross-session changes', async t => {
  const h = await harness(t);
  for (const [id, name] of [[SESSION_A, 'one'], [SESSION_B, 'two']]) {
    await h.module.command({ type: 'import', repository: 'example/project',
      manifest: [{ id: name, prompt: 'Independent task' }] }, id);
  }
  let nextTab = 100;
  h.sandbox.chrome.tabs.create = async options => ({ id: ++nextTab, windowId: options.windowId, url: options.url });
  await h.module.command({ type: 'start', dashboardWindowId: 11 }, SESSION_A);
  await h.module.command({ type: 'start', dashboardWindowId: 11 }, SESSION_B);
  const first = (await h.module.command({ type: 'state' }, SESSION_A)).state;
  const second = (await h.module.command({ type: 'state' }, SESSION_B)).state;
  assert.equal(first.workers.length, 10);
  assert.equal(second.workers.length, 10);
  assert.equal(new Set([...first.workers.map(w => w.tabId), ...second.workers.map(w => w.tabId)]).size, 20);
  assert.equal(first.tasks[0].id, 'one');
  assert.equal(second.tasks[0].id, 'two');
  assert.equal(h.state().workers[0].tabId, 1, 'legacy pool must be unchanged');
});

test('pausing a dashboard leaves the other dispatcher running', async t => {
  const h = await harness(t);
  for (const id of [SESSION_A, SESSION_B]) {
    await h.module.command({ type: 'import', repository: 'example/project',
      manifest: [{ id: 'job', prompt: 'Run me' }] }, id);
  }
  h.sessionStorage['chatDispatcherState:' + SESSION_A].paused = false;
  h.sessionStorage['chatDispatcherState:' + SESSION_B].paused = false;
  let pauseResponse;
  h.handler()({ type: 'ghrc-chat-dispatcher:pause', sessionId: SESSION_A },
    { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html?session=' + SESSION_A },
    value => { pauseResponse = value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pauseResponse.ok, true);
  assert.equal((await h.module.command({ type: 'state' }, SESSION_A)).state.paused, true);
  assert.equal((await h.module.command({ type: 'state' }, SESSION_B)).state.paused, false);
  assert.equal(h.sessionStorage['chatDispatcherPaused:' + SESSION_B], undefined);
});

test('a dashboard cannot impersonate another dispatcher session', async t => {
  const h = await harness(t);
  let reply;
  h.handler()({ type: 'ghrc-chat-dispatcher:pause', sessionId: SESSION_B },
    { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html?session=' + SESSION_A },
    value => { reply = value; });
  assert.match(reply.error, /does not match/);
  assert.equal(h.sessionStorage['chatDispatcherPaused:' + SESSION_B], undefined);
});

test('binding rejects chats already managed by another dispatcher', async t => {
  const h = await harness(t);
  await h.module.command({ type: 'state' }, SESSION_A);
  await assert.rejects(h.module.command({ type: 'bind', tabIds: Array.from({ length: 10 }, (_, i) => i + 1) }, SESSION_A),
    /already owned by another dispatcher/);
  assert.equal((await h.module.command({ type: 'state' }, SESSION_A)).state.workers.length, 0);
});

test('session IDs reject unexpected values', async t => {
  const h = await harness(t);
  await assert.rejects(h.module.command({ type: 'state' }, '../other'), /Invalid dispatcher session/);
});


test('integrated GitHub connection reads only scoped merge metadata', async t => {
  const h = await harness(t, { confirmed: true });
  const reads = [];
  h.sandbox.fetchGitHub = async (url, token) => {
    reads.push({ url, token });
    return { number: 27, state: 'closed', merged: true, merge_commit_sha: sha,
      html_url: 'https://github.com/example/project/pull/27',
      base: { repo: { full_name: 'example/project' } } };
  };
  await h.module.tick();
  assert.deepEqual(reads, [{
    url: 'https://api.github.com/repos/example/project/pulls/27',
    token: 'fixture-only',
  }], 'merge verification should only read the selected PR through Flawless GitHub access');
  assert.equal(h.state().tasks[0].status, 'merged');
  assert.equal(h.state().tasks[1].status, 'running');
});

test('unpaired pages and invalid GitHub inputs cannot control dispatch', async t => {
  const h = await harness(t, { confirmed: true });
  const message = { type: 'ghrc-chat-dispatcher:import', repository: 'other/repo',
    manifest: [{ id: 'injected', prompt: 'Unauthorized task' }] };
  for (const sender of [
    { id: 'test', tab: { id: 1 }, url: 'https://chatgpt.com/c/thread-1' },
    { id: 'test', url: 'https://untrusted.example/chat-dispatcher.html' },
    { id: 'unrelated', url: 'chrome-extension://unrelated/chat-dispatcher.html' },
  ]) {
    let responded = false;
    h.handler()(message, sender, () => { responded = true; });
    assert.equal(responded, false, 'an unpaired sender must not receive dispatcher authority');
  }
  assert.equal(h.state().tasks.length, 2);

  h.sandbox.fetchGitHub = async () => ({ number: 27, state: 'closed', merged: true,
    merge_commit_sha: sha, html_url: 'https://github.com/other/repo/pull/27',
    base: { repo: { full_name: 'other/repo' } } });
  await h.module.tick();
  assert.equal(h.state().tasks[1].status, 'pending', 'a PR from another repository cannot release a slot');

  // Validate repository inputs in a separate, paused session with no assigned workers.
  // An active pool rejects all imports before reaching repository validation.
  await assert.rejects(h.module.command({ type: 'import',
    repository: 'example/project; echo unsafe', manifest: [{ id: 'new', prompt: 'No' }] }, SESSION_A),
  /Enter owner\/repository/);
  const forged = 'MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27;echo ' + sha;
  assert.equal(h.sandbox.__ghrcDispatcherCore.parseConfirmations(
    forged, 'example/project', 'task-0059').length, 0);
});

test('Project preference is captured at first Start and does not move the pool on resume', async t => {
  const h = await harness(t);
  const home = 'https://chatgpt.com/g/g-p-' + 'a'.repeat(32) + '-project/project';
  const state = h.state(); state.paused = true; state.workers = [];
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state, chatDispatcherProjectUrl: home });
  const created = [];
  h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: 100 + created.length, windowId: options.windowId }; };
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(h.state().projectUrl, home);
  assert.equal(created.length, 10);
  assert.ok(created.every(tab => tab.url === home && tab.active === false));
  await h.sandbox.chrome.storage.local.set({ chatDispatcherProjectUrl: '' });
  await h.module.command({ type: 'start', dashboardWindowId: 11 });
  assert.equal(created.length, 10);
  assert.equal(h.state().projectUrl, home);
});

test('Project rotation retains the old tab if the new tab redirects outside its destination', async t => {
  for (const redirect of [false, true]) {
    const h = await harness(t, { confirmed: true });
    const home = 'https://chatgpt.com/g/g-p-' + 'a'.repeat(32) + '-project/project';
    h.state().projectUrl = home;
    const original = home.replace(/\/project$/, '/c/thread-1');
    h.state().workers[0].url = original;
    h.snapshots[0].url = original;
    h.state().tasks.unshift(
      { id: 'prior-1', status: 'merged', chatUrl: original },
      { id: 'prior-2', status: 'merged', chatUrl: original },
    );
    const created = [], removed = [];
    h.sandbox.chrome.tabs.create = async options => { created.push(options); return { id: 101, windowId: options.windowId }; };
    h.sandbox.chrome.tabs.remove = async id => { removed.push(id); };
    const get = h.sandbox.chrome.tabs.get;
    h.sandbox.chrome.tabs.get = async id => id === 101 ? { id, windowId: 11, url: redirect ? 'https://chatgpt.com/' : home } : get(id);
    await h.module.tick();
    assert.equal(created.length, 1);
    assert.equal(created[0].url, home);
    assert.deepEqual(removed, redirect ? [] : [1]);
    if (!redirect) assert.equal(h.state().workers[0].url, home);
  }
});

test('an invalid saved Project destination cannot open any workers', async t => {
  const h = await harness(t);
  const state = h.state(); state.paused = true; state.workers = [];
  await h.sandbox.chrome.storage.local.set({ chatDispatcherState: state, chatDispatcherProjectUrl: 'https://example.com/project' });
  h.sandbox.chrome.tabs.create = async () => { assert.fail('invalid destination must never open a tab'); };
  await assert.rejects(h.module.command({ type: 'start', dashboardWindowId: 11 }), /Invalid Chat Dispatcher Project URL/);
  assert.equal(h.state().workers.length, 0);
});

test('deleting a paused session removes its data without touching other sessions or worker tabs', async t => {
  const h = await harness(t);
  await h.module.command({ type: 'state' }, SESSION_A);
  await h.module.command({ type: 'import', repository: 'example/project',
    manifest: [{ id: 'one', prompt: 'Old task' }] }, SESSION_B);
  h.sessionStorage['chatDispatcherPaused:' + SESSION_B] = true;
  h.sessionStorage['chatDispatcherState:' + SESSION_B].workers = [{ tabId: 77 }];
  const send = targetId => new Promise(resolve => h.handler()({
    type: 'ghrc-chat-dispatcher:delete-session', sessionId: SESSION_A, targetId
  }, { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html?session=' + SESSION_A }, resolve));
  assert.equal((await send('legacy')).ok, false, 'running legacy session is protected');
  assert.equal((await send(SESSION_A)).ok, false, 'current session is protected');
  assert.equal((await send(SESSION_B)).ok, true);
  assert.equal(h.sessionStorage['chatDispatcherState:' + SESSION_B], undefined);
  assert.equal(h.sessionStorage['chatDispatcherTasks:' + SESSION_B], undefined);
  assert.equal(h.sessionStorage['chatDispatcherPaused:' + SESSION_B], undefined);
  assert.deepEqual(Array.from(await h.module.sessionIds()), ['legacy']);
  assert.deepEqual(h.calls.map(({ id, type, enabled }) => ({ id, type, enabled })), [
    { id: 77, type: 'ghrc-chat-dispatcher:observe', enabled: false },
  ], 'only the deleted session observer is disconnected');
  await assert.rejects(h.module.command({ type: 'state' }, SESSION_B), /deleted/);
  assert.equal((await send(SESSION_B)).ok, false);
  await h.module.command({ type: 'state' }, SESSION_A);
});

test('a paused legacy session can also be deleted', async t => {
  const h = await harness(t);
  h.state().paused = true;
  await h.module.command({ type: 'state' }, SESSION_A);
  const result = await new Promise(resolve => h.handler()({
    type: 'ghrc-chat-dispatcher:delete-session', sessionId: SESSION_A, targetId: 'legacy'
  }, { id: 'test', url: 'chrome-extension://test/chat-dispatcher.html?session=' + SESSION_A }, resolve));
  assert.equal(result.ok, true);
  assert.equal(h.state(), undefined);
  assert.deepEqual(Array.from(await h.module.sessionIds()), []);
  await assert.rejects(h.module.command({ type: 'state' }, 'legacy'), /deleted/);
});
