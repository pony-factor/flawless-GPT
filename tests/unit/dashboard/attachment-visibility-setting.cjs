const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../..", "js/dashboard/content.js"), "utf8");
const attr = "data-ghrc-hide-attachment";

function fixture(initial = {}) {
  const attributes = new Set();
  // Disable repository loading to isolate the actual display-preference listener.
  const stored = { hideRepositoryDashboard: true, showRepositorySearch: false, ...initial };
  let onStorageChanged;
  let displayReads = 0;
  const sandbox = {
    document: {
      documentElement: {
        toggleAttribute(name, enabled) {
          if (enabled) attributes.add(name);
          else attributes.delete(name);
        },
      },
      addEventListener() {},
      getElementById() { return null; },
    },
    window: { addEventListener() {} },
    chrome: {
      storage: {
        local: {
          async get(defaults) {
            if ("hideAttachmentButton" in defaults) displayReads++;
            return { ...defaults, ...stored };
          },
        },
        onChanged: { addListener(callback) { onStorageChanged = callback; } },
      },
      runtime: { onMessage: { addListener() {} } },
    },
    __ghrcExtensionContext: {
      active() { return true; },
      onStop() {},
      run(callback) { return callback(); },
    },
    __ghrcRepositorySearchShortcut: { normalize() { return ""; } },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame() {},
  };
  vm.runInNewContext(source, sandbox);
  return {
    attributes,
    get displayReads() { return displayReads; },
    async ready() { await new Promise(resolve => setImmediate(resolve)); },
    update(value, area = "local") {
      const oldValue = stored.hideAttachmentButton;
      if (area === "local") {
        if (value === undefined) delete stored.hideAttachmentButton;
        else stored.hideAttachmentButton = value;
      }
      const change = { oldValue };
      if (value !== undefined) change.newValue = value;
      onStorageChanged({ hideAttachmentButton: change }, area);
    },
  };
}

test("attachment button is visible by default and responds to local changes", async () => {
  const f = fixture();
  await f.ready();
  assert.equal(f.attributes.has(attr), false);
  f.update(true);
  await f.ready();
  assert.equal(f.attributes.has(attr), true);
  f.update(false);
  await f.ready();
  assert.equal(f.attributes.has(attr), false);
});

test("removing the attachment preference restores visibility", async () => {
  const f = fixture({ hideAttachmentButton: true });
  await f.ready();
  assert.equal(f.attributes.has(attr), true);
  f.update(undefined);
  await f.ready();
  assert.equal(f.attributes.has(attr), false);
});

test("stored attachment preference is restored on startup", async () => {
  const f = fixture({ hideAttachmentButton: true });
  await f.ready();
  assert.equal(f.attributes.has(attr), true);
});

test("attachment preference ignores non-local storage changes", async () => {
  const f = fixture({ hideAttachmentButton: true });
  await f.ready();
  const reads = f.displayReads;
  f.update(false, "sync");
  await f.ready();
  assert.equal(f.displayReads, reads);
  assert.equal(f.attributes.has(attr), true);
});
