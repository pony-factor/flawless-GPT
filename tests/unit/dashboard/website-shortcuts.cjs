const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const model = require("../../../js/dashboard/website-shortcuts-model.js");

test("website shortcut URLs are canonicalized, safe, bounded, and ordered", () => {
  const first = { url: "example.com/path", label: " Work ", icon: "data:image/png;base64,YQ==" };
  const result = model.normalizedShortcuts([
    first, { url: "https://example.com/path" },
    { url: "javascript://example.com" }, { url: "https://user:pass@example.com" },
    { url: "https://example.org/", icon: "https://tracking.example/icon.png" },
  ]);
  assert.deepEqual(result, [
    { url: "https://example.com/path", label: "Work", icon: first.icon },
    { url: "https://example.org/", label: "", icon: "" },
  ]);
  assert.equal(model.displayLabel(result[1]), "example.org");
  assert.equal(model.normalizedShortcuts(Array.from({ length: 30 }, (_, i) => ({ url: `https://example.com/${i}` }))).length, 20);
});

test("favicon discovery uses only same-origin requests, strips private shortcut paths, and caches bounded image data", async () => {
  const dom = new JSDOM("");
  global.document = dom.window.document;
  const requests = [];
  try {
    const icon = await model.loadFavicon("https://example.com/private?token=secret", async (url, options) => {
      requests.push(url);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.referrerPolicy, "no-referrer");
      return url.endsWith("/")
        ? new Response('<link rel="icon" href="/logo.png"><link rel="icon" href="https://tracker.example/icon.png">', { headers: { "content-type": "text/html" } })
        : new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/png" } });
    });
    assert.equal(icon, "data:image/png;base64,AQID");
    assert.deepEqual(requests, ["https://example.com/", "https://example.com/logo.png"]);
  } finally {
    delete global.document;
    dom.window.close();
  }
});

test("favicon lookup falls back without saving oversize or non-image responses", async () => {
  assert.equal(await model.loadFavicon("https://example.com", async (url) =>
    new Response(new Uint8Array(70000), { headers: { "content-type": url.endsWith("/") ? "text/plain" : "image/png" } })), "");
  assert.equal(await model.loadFavicon("https://example.com", async () => {
    throw new Error("Network offline");
  }), "");
});

test("full dashboard settings add, relabel, reorder, and remove persisted shortcuts", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "../../..");
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8")
    .match(/<fieldset id="website-shortcuts-settings">[\s\S]*?<\/fieldset>/)[0];
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  const { window } = dom;
  let saved = [];
  window.chrome = {
    storage: { local: {
      get: async () => ({ websiteShortcuts: saved }),
      set: async (data) => { saved = data.websiteShortcuts; },
    } },
    permissions: { contains: async () => false, request: async () => false },
  };
  window.__ghrcWebsiteShortcuts = model;
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const find = (id) => window.document.getElementById(id);
  const add = async (url, label) => {
    find("website-shortcut-url").value = url;
    find("website-shortcut-label").value = label;
    find("add-website-shortcut").click();
    await wait();
  };
  try {
    window.eval(fs.readFileSync(path.join(root, "js/settings/website-shortcuts-options.js"), "utf8"));
    await wait();
    await add("example.com", "Example");
    await add("https://example.org/path", "Other");
    assert.equal(saved.length, 2);
    assert.equal(saved[0].icon, "");
    await add("https://example.com/", "Duplicate");
    assert.equal(saved.length, 2);
    assert.match(find("website-shortcuts-status").textContent, /already saved/);
    window.document.querySelector('[aria-label="Move Other up"]').click();
    await wait();
    assert.equal(saved[0].label, "Other");
    const label = window.document.querySelector('[aria-label="Label for https://example.org/path"]');
    label.value = "Renamed";
    label.dispatchEvent(new window.Event("change"));
    await wait();
    assert.equal(saved[0].label, "Renamed");
    window.document.querySelector('[aria-label="Remove Renamed"]').click();
    await wait();
    assert.deepEqual(saved.map(entry => entry.label), ["Example"]);
  } finally {
    window.close();
  }
});

test("shortcut row mounts above repository controls, survives rebuilds, updates, and hides when disabled", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const dom = new JSDOM('<form id="composer"></form><section id="github-repositories-for-chatgpt"><header>Repositories</header></section>', { runScripts: "outside-only" });
  const { window } = dom;
  const doc = window.document;
  let listener;
  let cleanup;
  window.__ghrcWebsiteShortcuts = model;
  window.__ghrcExtensionContext = {
    active: () => true,
    run: action => action(),
    onStop: action => { cleanup = action; },
  };
  window.chrome = { storage: {
    local: { get: async () => ({ websiteShortcuts: [{ url: "https://example.com", label: "Example", icon: "data:image/png;base64,YQ==" }] }) },
    onChanged: { addListener: action => { listener = action; } },
  } };
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const widget = doc.querySelector("#github-repositories-for-chatgpt");
  try {
    window.eval(fs.readFileSync(path.join(__dirname, "../../../js/dashboard/website-shortcuts.js"), "utf8"));
    await wait();
    assert.equal(widget.previousElementSibling.id, "composer");
    assert.equal(widget.firstElementChild.getAttribute("aria-label"), "Website shortcuts");
    const original = widget.firstElementChild;
    assert.equal(original.querySelector("img").src, "data:image/png;base64,YQ==");
    original.querySelector("img").dispatchEvent(new window.Event("error"));
    assert.equal(original.querySelector("img"), null);
    assert.equal(original.querySelector(".ghrc-website-shortcut-fallback").textContent, "E");
    widget.replaceChildren(doc.createElement("header"));
    await wait();
    assert.equal(widget.firstElementChild, original);
    listener({ websiteShortcuts: { newValue: [{ url: "https://example.org", label: "New" }] } }, "local");
    await wait();
    assert.equal(widget.firstElementChild.querySelector("a").href, "https://example.org/");
    widget.setAttribute("data-ghrc-search-only", "");
    await wait();
    assert.equal(widget.querySelector(".ghrc-website-shortcuts"), null);
    widget.removeAttribute("data-ghrc-search-only");
    await wait();
    assert.equal(widget.querySelectorAll(".ghrc-website-shortcuts").length, 1);
    listener({ websiteShortcuts: { newValue: [] } }, "local");
    await wait();
    assert.equal(widget.querySelector(".ghrc-website-shortcuts"), null);
  } finally {
    cleanup?.();
    window.close();
  }
});
