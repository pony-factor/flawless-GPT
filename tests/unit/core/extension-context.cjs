const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../../..", "js/core/extension-context.js"), "utf8");

function fixture() {
  const warnings = [];
  const sandbox = {
    chrome: { runtime: { id: "fixture" }, storage: { local: {} } },
    console: { warn: (...args) => warnings.push(args) },
  };
  vm.runInNewContext(source, sandbox, { filename: "extension-context.js" });
  return { context: sandbox.__ghrcExtensionContext, sandbox, warnings };
}

test("DOMException diagnostics contain a readable name, message, and action", async () => {
  const { context, warnings } = fixture();
  const error = new DOMException("Access denied", "SecurityError");
  // Even an exception from another execution context without a stack should
  // expose both its message and the source of the asynchronous action.
  Object.defineProperty(error, "stack", { value: undefined });
  async function loadPreferences() { throw error; }
  assert.equal(await context.run(loadPreferences), undefined);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].length, 1, "Chrome must receive a single readable string");
  assert.match(warnings[0][0], /loadPreferences/);
  assert.match(warnings[0][0], /extension-context\.cjs:\d+/);
  assert.match(warnings[0][0], /SecurityError: Access denied/);
  assert.doesNotMatch(warnings[0][0], /\[object DOMException\]/);
  assert.equal(context.active(), true);
  assert.equal(await context.run(() => 42), 42);
});

test("direct stackless DOMExceptions identify the reporting call site", () => {
  const { context, warnings } = fixture();
  const error = new DOMException("Access denied", "SecurityError");
  Object.defineProperty(error, "stack", { value: undefined });
  function reportStorageFailure() { context.handleError(error); }
  reportStorageFailure();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][0], /reportStorageFailure/);
  assert.match(warnings[0][0], /SecurityError: Access denied/);
  assert.equal(context.active(), true);
});

test("direct errors retain their stack and message", () => {
  const { context, warnings } = fixture();
  const error = new Error("Unexpected failure");
  context.handleError(error);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][0], /Error: Unexpected failure/);
  assert.ok(warnings[0][0].includes(error.stack));
});

test("extension invalidation stays silent and cleans up once", async () => {
  const { context, warnings } = fixture();
  let cleanups = 0;
  context.onStop(() => cleanups++);
  await context.run(async () => { throw new Error("Extension context invalidated."); });
  await context.run(() => assert.fail("Stopped action must not run"));
  context.handleError(new DOMException("Aborted", "AbortError"));
  assert.equal(context.active(), false);
  assert.equal(cleanups, 1);
  assert.deepEqual(warnings, []);
});
