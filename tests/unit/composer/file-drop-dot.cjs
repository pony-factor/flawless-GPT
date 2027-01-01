const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "../../../js/composer/file-drop.js"), "utf8");

test("Dot attachment transfer retains its original drag and completion lifecycle", () => {
  const dom = new JSDOM('<form><textarea id="prompt-textarea"></textarea><input type="file" multiple></form>', {
    url: "https://chatgpt.com/dots/fixture", runScripts: "outside-only",
  });
  try {
    const { window } = dom;
    const { document } = window;
    const editor = document.querySelector("textarea");
    editor.getClientRects = () => [{ width: 200, height: 50 }];
    const input = document.querySelector("input");
    // jsdom lacks native drag constructors; model the transfer object and keep
    // attachment input change observable without performing any network request.
    window.DataTransfer = class {
      constructor() {
        this.files = [];
        this.types = [];
        this.items = { add: file => { this.files.push(file); this.types = ["Files"]; } };
      }
    };
    window.DragEvent = class extends window.Event {
      constructor(type, options) {
        super(type, options);
        Object.assign(this, { dataTransfer: options.dataTransfer });
      }
    };
    Object.defineProperty(input, "files", { writable: true, value: [] });
    const original = { types: ["Files"], files: [new window.File(["fixture"], "notes.txt")] };
    const events = [];
    let inputChanges = 0;
    input.addEventListener("change", () => { inputChanges++; });
    document.addEventListener("dragenter", event => events.push(["enter", event.dataTransfer]));
    document.addEventListener("dragover", event => {
      events.push(["over", event.dataTransfer, event.defaultPrevented]);
      event.preventDefault();
    });
    document.addEventListener("drop", event => {
      events.push(["drop", event.dataTransfer, event.defaultPrevented]);
      event.preventDefault();
    });
    window.__ghrcExtensionContext = {
      active: () => true, onStop: () => {}, handleError: error => { throw error; },
    };
    window.eval(source);
    for (const type of ["dragenter", "dragover", "drop"]) {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: original });
      editor.dispatchEvent(event);
    }
    assert.deepEqual(events, [
      ["enter", original], ["over", original, false], ["drop", original, false],
    ]);
    assert.equal(inputChanges, 0);
    assert.equal(document.querySelector("#ghrc-file-drop-overlay").hidden, true);

    // The same content-script instance must resume regular chat behavior
    // when the user leaves Dot, then stop intercepting at the next Dot.
    window.history.pushState({}, "", "/c/fixture");
    window.dispatchEvent(new window.Event("ghrc:route-change"));
    const drop = () => {
      const event = new window.Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: original });
      editor.dispatchEvent(event);
    };
    drop();
    assert.equal(inputChanges, 1);
    assert.equal(events.at(-1)[1].files.length, 0);
    window.history.pushState({}, "", "/dots/another");
    window.dispatchEvent(new window.Event("ghrc:route-change"));
    drop();
    assert.equal(inputChanges, 1);
    assert.equal(events.at(-1)[1], original);
  } finally { dom.window.close(); }
});
