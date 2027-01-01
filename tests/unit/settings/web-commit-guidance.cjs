const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "../../..", "js", "settings/web-commit-guidance.js"),
  "utf8",
);

function element() {
  const listeners = new Map();
  return {
    value: "",
    textContent: "",
    dataset: {},
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatch(type) { listeners.get(type)?.(); },
  };
}

async function fixture(initial = {}) {
  const textarea = element();
  const status = element();
  const storage = { ...initial };
  const removed = [];
  const storageListeners = [];
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          return Object.fromEntries(
            keys.filter((key) => Object.prototype.hasOwnProperty.call(storage, key))
              .map((key) => [key, storage[key]]),
          );
        },
        async set(values) { Object.assign(storage, values); },
        async remove(keys) {
          for (const key of keys) {
            removed.push(key);
            delete storage[key];
          }
        },
      },
      onChanged: {
        addListener(listener) { storageListeners.push(listener); },
      },
    },
  };
  const document = {
    getElementById(id) {
      if (id === "web-commit-guidance") return textarea;
      if (id === "web-commit-guidance-status") return status;
      throw new Error(`Unexpected element: ${id}`);
    },
  };

  vm.runInNewContext(SOURCE, { chrome, clearTimeout, document, setTimeout });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  return { textarea, status, storage, removed, storageListeners };
}

test("stores direct edits as webCommitGuidance without clipboard access", async () => {
  assert.doesNotMatch(SOURCE, /clipboard/i);
  const state = await fixture({ webCommitGuidance: "Keep commits focused." });
  assert.equal(state.textarea.value, "Keep commits focused.");

  state.textarea.value = "Explain the intent of each commit.";
  state.textarea.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(state.storage.webCommitGuidance, "Explain the intent of each commit.");
});

test("reflects guidance changed by ChatGPT sync", async () => {
  const state = await fixture({ webCommitGuidance: "Local" });
  state.storageListeners[0]({
    webCommitGuidance: { oldValue: "Local", newValue: "Web" },
  }, "local");
  assert.equal(state.textarea.value, "Web");
});

test("migrates old guidance and folds in the co-author preference", async () => {
  const state = await fixture({
    codexCustomInstructions: "Use concise commit titles.",
    codexWebCoauthor: true,
  });

  assert.match(state.storage.webCommitGuidance, /Use concise commit titles\./);
  assert.match(
    state.storage.webCommitGuidance,
    /Co-authored-by: Codex Web <noreply@openai\.com>/,
  );
  assert.equal(state.storage.codexCustomInstructions, undefined);
  assert.equal(state.storage.codexWebCoauthor, undefined);
});


test("preserves oversized saved guidance and explains the sync limit on load and edit", async () => {
  const guidance = "x".repeat(7492);
  const state = await fixture({ webCommitGuidance: guidance,
    webCommitGuidanceSyncStatus: { message: "Update failed (422).", state: "error" } });
  assert.equal(state.textarea.value, guidance);
  assert.match(state.status.textContent, /7,492.*2,492/);
  state.textarea.value = "y".repeat(5001);
  state.textarea.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.storage.webCommitGuidance.length, 5001);
  assert.match(state.status.textContent, /5,001.*1 characters/);
  state.storageListeners[0]({ webCommitGuidanceSyncStatus: {
    newValue: { message: "Update failed (422).", state: "error" },
  } }, "local");
  assert.match(state.status.textContent, /5,001/);
  state.textarea.value = "Valid guidance";
  state.textarea.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(state.status.textContent, /syncing with ChatGPT/);
});
