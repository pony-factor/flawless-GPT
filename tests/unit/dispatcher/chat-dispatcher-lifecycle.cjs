const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../../js/composer/chat-dispatcher.js"), "utf8");

function fixture({ activate = true } = {}) {
  let alive = true;
  let observer;
  let listener;
  let observing = false;
  let stop;
  let disconnected = 0;
  let sends = 0;
  let removed = 0;
  let send = () => Promise.resolve();
  const timers = new Map();
  let nextTimer = 0;
  let now = 100000;
  const wakeTimes = [];
  const queries = [];
  let activity = false;
  let reply = '';
  let userText = 'Task: task-0001';
  let transcriptPresent = false;
  let historicalReads = 0;
  let draftReads = 0;
  const visibleNode = {
    isConnected: true,
    getClientRects: () => [{}],
    matches: () => false,
    getAttribute: () => null,
    querySelectorAll: () => [],
  };
  const oldAssistant = { ...visibleNode, get innerText() { historicalReads++; return 'Earlier MERGE_CONFIRMED'; } };
  const user = { ...visibleNode, get textContent() { return userText; }, compareDocumentPosition: () => 4 };
  const assistant = {
    ...visibleNode,
    get innerText() { return reply; },
    closest: () => assistant,
    matches: selector => selector.includes('finished'),
    querySelectorAll: selector => {
      queries.push(selector);
      return activity && selector.includes('in_progress') ? [visibleNode] : [];
    },
  };
  const input = {
    ...visibleNode,
    get value() { draftReads++; return ''; },
    closest: () => null,
  };
  const select = selector => {
    queries.push(selector);
    if (!transcriptPresent) return [];
    if (selector.startsWith('#prompt-textarea')) return [input];
    if (selector.startsWith('[data-message-author-role="assistant"]')) return [oldAssistant, assistant];
    if (selector.startsWith('[data-message-author-role="user"]')) return [user];
    return [];
  };
  const sandbox = {
    Date: class extends Date { static now() { return now; } },
    location: { href: "https://chatgpt.com/" },
    document: {
      querySelector: () => null,
      querySelectorAll: select,
      documentElement: { hasAttribute: () => false },
    },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    getComputedStyle: () => ({ visibility: 'visible' }),
    __ghrcExtensionContext: { active: () => true, onStop: callback => { stop = callback; } },
    chrome: { runtime: {
      id: "extension",
      getManifest() { if (!alive) throw new Error("Extension context invalidated."); return {}; },
      onMessage: { addListener(callback) { listener = callback; }, removeListener() { removed++; } },
      sendMessage(message) { sends++; wakeTimes.push(now); assert.equal(message.type, "ghrc-chat-dispatcher:wake"); return send(); },
    } },
    MutationObserver: class {
      constructor(callback) { observer = callback; }
      observe() { observing = true; }
      disconnect() { observing = false; disconnected++; }
    },
    setTimeout(callback, delay) { timers.set(++nextTimer, { callback, at: now + delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source, sandbox);
  function observe(enabled) {
    listener({ type: "ghrc-chat-dispatcher:observe", enabled }, { id: "extension" }, result => assert.equal(result.ok, true));
  }
  if (activate) observe(true);
  return {
    observe,
    get observing() { return observing; },
    mutate: () => { if (observing) observer(); },
    fire() {
      const pending = [...timers.values()]; timers.clear();
      for (const { callback, at } of pending) { now = Math.max(now, at); callback(); }
    },
    advance(ms) {
      const target = now + ms;
      for (const [id, timer] of timers) {
        if (timer.at > target) continue;
        timers.delete(id); now = Math.max(now, timer.at); timer.callback();
      }
      now = target;
    },
    wakeTimes,
    snapshot: () => sandbox.__ghrcChatDispatcherAdapter.snapshot(),
    idle: snapshot => sandbox.__ghrcChatDispatcherAdapter.idle(snapshot),
    showConversation(text = 'Done') { transcriptPresent = true; reply = text; sandbox.location.href = 'https://chatgpt.com/c/thread'; },
    setReply(text) { reply = text; },
    setUser(text) { userText = text; },
    setActivity(active) { activity = active; },
    setURL(url) { sandbox.location.href = url; },
    setShared(shared) { sandbox.__ghrcMessageQueue = { getDispatcherLifecycle: () => shared }; },
    queries,
    get historicalReads() { return historicalReads; },
    get draftReads() { return draftReads; },
    invalidate() { alive = false; },
    setSend(callback) { send = callback; },
    stop: () => stop(),
    get pending() { return timers.size; },
    get disconnected() { return disconnected; },
    get sends() { return sends; },
    get removed() { return removed; },
    get alive() { return sandbox.__ghrcChatDispatcherAdapter.isAlive(); },
  };
}

test("ordinary tabs are dormant, and disabling a worker cancels its wake until resumed", () => {
  const f = fixture({ activate: false });
  f.mutate();
  assert.equal(f.observing, false);
  assert.equal(f.pending, 0);
  f.observe(true);
  f.mutate();
  assert.equal(f.pending, 1);
  f.observe(false);
  f.observe(false);
  f.fire();
  f.mutate();
  assert.equal(f.observing, false);
  assert.equal(f.pending, 0);
  assert.equal(f.sends, 0);
  assert.equal(f.disconnected, 1);
  assert.equal(f.alive, true);
  f.observe(true);
  f.mutate();
  f.fire();
  assert.equal(f.sends, 1);
});

test("a dormant worker must settle again after releasing its cached signature", () => {
  const f = fixture();
  f.advance(5000);
  assert.equal(f.snapshot().stableSince, 100000);
  f.observe(false);
  f.advance(5000);
  f.observe(true);
  assert.equal(f.snapshot().stableSince, 110000);
});

test("a live dispatcher debounces mutations and sends its wake", () => {
  const f = fixture();
  f.mutate(); f.mutate();
  assert.equal(f.pending, 1);
  f.fire();
  assert.equal(f.sends, 1);
  assert.equal(f.disconnected, 0);
});

test("routine wakes are at least five seconds apart without losing the trailing wake", () => {
  const f = fixture();
  f.mutate();
  f.advance(1699);
  assert.equal(f.sends, 0);
  f.advance(1);
  assert.equal(f.sends, 1);
  f.mutate();
  f.advance(2000);
  f.mutate();
  f.advance(2999);
  assert.equal(f.sends, 1);
  assert.equal(f.pending, 1);
  f.advance(1);
  assert.equal(f.sends, 2);
  assert.equal(f.wakeTimes[1] - f.wakeTimes[0], 5000);
  f.advance(6000);
  f.mutate();
  f.advance(1700);
  assert.equal(f.sends, 3);
});

test("wake samples never read historical assistant text, draft text, or queue items", () => {
  const f = fixture();
  f.showConversation();
  f.queries.length = 0;
  f.mutate();
  f.fire();
  assert.equal(f.sends, 1);
  assert.equal(f.historicalReads, 0);
  assert.equal(f.draftReads, 0);
  assert.equal(f.queries.some(selector => selector.includes('ghrc-message-queue-item')), false);
  const observed = f.snapshot();
  assert.equal(f.historicalReads, 1, 'authoritative snapshot still reads historical merge proof');
  assert.ok(f.draftReads > 0);
  assert.match(observed.confirmationText, /Earlier MERGE_CONFIRMED/);
  assert.equal(observed.reply, 'Done');
});

test("completion text changed at a wake must settle before dispatch", () => {
  const f = fixture();
  f.showConversation('Working');
  f.snapshot();
  f.advance(5000);
  assert.equal(f.idle(f.snapshot()), true);
  f.setReply('Finished');
  f.mutate();
  f.fire();
  const observed = f.snapshot();
  assert.equal(observed.stableSince, f.wakeTimes[0]);
  assert.equal(f.idle(observed), false);
  f.advance(1499);
  assert.equal(f.idle(f.snapshot()), false);
  f.advance(1);
  assert.equal(f.idle(f.snapshot()), true);
});

test("active turn at wake resets stability even when its text has not changed", () => {
  const f = fixture();
  f.showConversation();
  f.snapshot();
  f.advance(5000);
  f.setActivity(true);
  f.mutate();
  f.fire();
  f.setActivity(false);
  const observed = f.snapshot();
  assert.equal(observed.active, false);
  assert.equal(observed.stableSince, f.wakeTimes[0]);
  assert.equal(f.idle(observed), false);
  f.advance(1500);
  assert.equal(f.idle(f.snapshot()), true);
});

test("shared response activity at wake resets stability even without DOM activity", () => {
  const f = fixture();
  f.showConversation();
  const shared = { responseActive: false, stateReady: true, roleStateKnown: true, latestAssistantComplete: true, latestUserAnswered: true };
  f.setShared(shared);
  f.snapshot();
  f.advance(5000);
  shared.responseActive = true;
  f.mutate();
  f.fire();
  shared.responseActive = false;
  assert.equal(f.idle(f.snapshot()), false);
  f.advance(1500);
  assert.equal(f.idle(f.snapshot()), true);
});

test("unchanged idle turn retains its stability across repeated wakes", () => {
  const f = fixture();
  f.showConversation();
  const original = f.snapshot().stableSince;
  f.advance(5000);
  for (let i = 0; i < 4; i++) {
    f.mutate();
    f.fire();
    assert.equal(f.snapshot().stableSince, original);
    assert.equal(f.idle(f.snapshot()), true);
  }
});

test("wake detects user or route identity changes independently of reply text", () => {
  const f = fixture();
  f.showConversation();
  f.snapshot();
  f.advance(5000);
  f.setUser('New user prompt');
  f.mutate();
  f.fire();
  assert.equal(f.idle(f.snapshot()), false);
  f.advance(5000);
  assert.equal(f.idle(f.snapshot()), true);
  f.setURL('https://chatgpt.com/c/new-thread');
  f.mutate();
  f.fire();
  assert.equal(f.idle(f.snapshot()), false);
});

test("a full snapshot still blocks new activity after an unchanged wake", () => {
  const f = fixture();
  f.showConversation();
  f.snapshot();
  f.advance(5000);
  f.mutate();
  f.fire();
  f.setActivity(true);
  assert.equal(f.snapshot().active, true);
  assert.equal(f.idle(f.snapshot()), false);
});

test("invalidation after scheduling cancels wake and stops observing", () => {
  const f = fixture();
  f.mutate(); f.invalidate(); f.fire(); f.mutate();
  assert.equal(f.sends, 0);
  assert.equal(f.disconnected, 1);
  assert.equal(f.pending, 0);
  assert.equal(f.alive, false);
});

test("synchronous runtime invalidation during wake is contained", () => {
  const f = fixture();
  f.setSend(() => { throw new Error("Extension context invalidated."); });
  f.mutate(); f.fire(); f.mutate();
  assert.equal(f.sends, 1);
  assert.equal(f.disconnected, 1);
  assert.equal(f.pending, 0);
  assert.equal(f.alive, false);
});

test("asynchronous runtime invalidation during wake is contained", async () => {
  const f = fixture();
  f.setSend(() => Promise.reject(new Error("Extension context invalidated.")));
  f.mutate(); f.fire();
  await Promise.resolve();
  f.mutate();
  assert.equal(f.disconnected, 1);
  assert.equal(f.pending, 0);
  assert.equal(f.alive, false);
});

test("ordinary rejected wake does not stop a live dispatcher", async () => {
  const f = fixture();
  f.setSend(() => Promise.reject(new Error("No receiver")));
  f.mutate(); f.fire();
  await Promise.resolve();
  assert.equal(f.disconnected, 0);
  assert.equal(f.alive, true);
});

test("shared lifecycle cleanup cancels pending wake and removes listener once", () => {
  const f = fixture();
  f.mutate(); f.stop(); f.stop(); f.fire(); f.mutate();
  assert.equal(f.pending, 0);
  assert.equal(f.sends, 0);
  assert.equal(f.removed, 1);
  assert.equal(f.disconnected, 1);
});
