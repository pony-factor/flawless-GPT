const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "../../..", file), "utf8");
const marker = "ghrc-manual-deep-research-first-turn";
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ enabled = true, fail = null, draft = "Research topic", mention = true } = {}) {
  const warnings = [], calls = [];
  const storage = new Map();
  let storageAttempts = 0;
  let observer, poll;
  let messages = [];
  const input = { value: draft, querySelector: () => mention ? {} : null };
  const location = { pathname: "/" };
  const document = {
    body: {},
    querySelector: () => input,
    querySelectorAll: selector => selector.includes("data-message-author-role") ? messages : [],
    getElementById: () => null,
  };
  function check(operation) {
    storageAttempts++;
    if (fail === operation || fail === "all") throw new DOMException("Storage blocked", "SecurityError");
  }
  const sessionStorage = {
    getItem(key) { check("get"); return storage.get(key) ?? null; },
    setItem(key, value) { check("set"); storage.set(key, value); },
    removeItem(key) { check("remove"); storage.delete(key); },
  };
  const sandbox = {
    document, location, window: {},
    chrome: {
      runtime: {
        id: "fixture",
        async sendMessage(message) {
          calls.push(message);
          // An acknowledged start must clear the marker even before the
          // next worker poll returns an active manual job.
          return { ok: true, job: null };
        },
      },
      storage: {
        local: { get: async () => ({ researchPublisherEnabled: enabled }) },
        onChanged: { addListener() {} },
      },
    },
    console: { warn: (...args) => warnings.push(args) },
    MutationObserver: class {
      constructor(callback) { observer = callback; }
      observe() {}
      disconnect() {}
    },
    setInterval(callback) { poll = callback; },
    clearInterval() {},
  };
  Object.defineProperty(sandbox.window, "sessionStorage", {
    get() { if (fail === "access") check("access"); return sessionStorage; },
  });
  vm.createContext(sandbox);
  vm.runInContext(read("js/core/extension-context.js"), sandbox, { filename: "extension-context.js" });
  vm.runInContext(read("js/research/manual-import.js"), sandbox, { filename: "manual-import.js" });
  return {
    calls, warnings, storage, get storageAttempts() { return storageAttempts; },
    async changeDraft(value, isResearch) {
      input.value = value;
      mention = isResearch;
      observer();
      await settle();
    },
    async submit() {
      messages = [{ textContent: input.value }];
      location.pathname = "/c/research";
      await this.poll();
    },
    async poll() { poll(); await settle(); },
  };
}

for (const fail of ["access", "set", "get", "remove", null]) {
  test(`manual first-turn research does not duplicate or throw when storage ${fail || "works"}`, async () => {
    const f = fixture({ fail });
    await settle();
    if (!fail) assert.ok(f.storage.has(marker));
    await f.submit();
    await f.poll();
    assert.equal(f.calls.filter(call => call.type === "start-manual-research").length, 1);
    assert.equal(f.calls.find(call => call.type === "start-manual-research").title, "Research topic");
    assert.deepEqual(f.warnings, []);
    if (fail) {
      const attempts = f.storageAttempts;
      await f.poll();
      assert.equal(f.storageAttempts, attempts, "blocked storage must not be retried by polling");
    } else assert.equal(f.storage.has(marker), false);
  });
}

test("ordinary drafts disarm the in-document marker when persistent storage is blocked", async () => {
  const f = fixture({ fail: "access" });
  await settle();
  await f.changeDraft("Ordinary chat", false);
  await f.submit();
  assert.equal(f.calls.some(call => call.type === "start-manual-research"), false);
  assert.deepEqual(f.warnings, []);
});

test("disabled research publisher does not produce exception spam in storage-blocked tabs", async () => {
  const f = fixture({ enabled: false, fail: "access" });
  await settle();
  await f.poll();
  await f.changeDraft("Ordinary chat", false);
  await f.submit();
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.warnings, []);
  assert.equal(f.storageAttempts, 1);
});
