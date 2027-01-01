const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

test("relocated Dispatcher settings validate, persist, and open independent dispatcher tabs", async () => {
  const root = path.resolve(__dirname, "../../..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dispatcher-settings-"));
  const extension = path.join(temporary, "extension");
  fs.mkdirSync(extension);
  // Run the actual extension pages and settings scripts against real browser
  // storage. Stub only background operations unrelated to this settings flow.
  for (const file of ["options.html", "chat-dispatcher.html", "js", "css", "artwork"]) {
    fs.cpSync(path.join(root, file), path.join(extension, file), { recursive: true });
  }
  fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "Dispatcher settings fixture", version: "1.0",
    permissions: ["storage", "identity", "tabs"],
    background: { service_worker: "fixture-worker.js" },
    options_page: "options.html",
  }));
  fs.writeFileSync(path.join(extension, "fixture-worker.js"), `
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message.type === "load-repositories") {
        reply({ ok: true, ownerOrder: [], repositories: [] });
      } else if (message.type === "ghrc-chat-dispatcher:state") {
        reply({ ok: true, state: { paused: true, tasks: [], workers: [], events: [] } });
      } else if (message.type === "ghrc-chat-dispatcher:sessions") {
        reply({ ok: true, sessions: [] });
      } else {
        reply({ ok: false, error: "Not available in this fixture" });
      }
    });
  `);
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
      executablePath: process.env.BROWSER_EXECUTABLE || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const isFixture = candidate => new URL(candidate.url()).pathname === "/fixture-worker.js";
    const worker = context.serviceWorkers().find(isFixture)
      || await context.waitForEvent("serviceworker", { predicate: isFixture, timeout: 10000 });
    const optionsUrl = worker.url().replace(/fixture-worker\.js$/, "options.html");
    const initial = "https://chatgpt.com/g/g-p-0123456789abcdef0123456789abcdef/project";
    const updated = "https://chatgpt.com/g/g-p-fedcba9876543210fedcba9876543210-example/project";
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await worker.evaluate(() => Boolean(globalThis.chrome?.storage?.local))) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await worker.evaluate(value => chrome.storage.local.set({ chatDispatcherProjectUrl: value }), initial);
    const page = await context.newPage();
    await page.goto(optionsUrl);
    await page.getByRole("tab", { name: "Dashboard", exact: true }).click();
    const input = page.locator("#chat-dispatcher-project-url");
    const opener = page.locator("#open-chat-dispatcher");
    assert.equal(await input.isVisible(), false);
    assert.equal(await opener.isVisible(), false);
    await page.getByRole("tab", { name: "ChatGPT", exact: true }).click();
    const section = page.locator("#chat-dispatcher-settings");
    await section.waitFor();
    assert.equal(await section.locator("#chat-dispatcher-project-url").count(), 1);
    assert.equal(await section.locator("#open-chat-dispatcher").count(), 1);
    const waitValue = value => page.waitForFunction(expected =>
      document.getElementById("chat-dispatcher-project-url").value === expected, value);
    const waitStored = value => page.waitForFunction(async expected =>
      (await chrome.storage.local.get("chatDispatcherProjectUrl")).chatDispatcherProjectUrl === expected, value);
    const status = page.locator("#status");
    const change = async value => {
      await input.fill(value);
      await input.press("Tab");
    };
    await waitValue(initial);
    await change(updated + "/");
    await waitStored(updated);
    await page.waitForFunction(() => document.getElementById("status").dataset.state === "success");
    await page.reload();
    await section.waitFor();
    await waitValue(updated);

    for (const invalid of [
      "https://example.com/g/g-p-fedcba9876543210fedcba9876543210/project",
      "https://chatgpt.com/g/g-p-fedcba9876543210fedcba9876543210/c/example",
      "https://chatgpt.com/g/g-p-invalid/project",
    ]) {
      await change(invalid);
      await page.waitForFunction(() => document.getElementById("status").dataset.state === "error");
      assert.match(await status.textContent(), /Enter a ChatGPT Project URL ending in \/project/);
      assert.equal(await page.evaluate(async () => (await chrome.storage.local.get("chatDispatcherProjectUrl")).chatDispatcherProjectUrl), updated);
      // Reset between invalid cases so each must independently trigger validation.
      await change(updated);
      await page.waitForFunction(() => document.getElementById("status").dataset.state === "success");
    }

    const openDispatcher = async () => {
      const [dispatcher] = await Promise.all([context.waitForEvent("page"), opener.click()]);
      await dispatcher.waitForURL(url => url.pathname === "/chat-dispatcher.html" && Boolean(url.searchParams.get("session")));
      await dispatcher.getByRole("heading", { name: "Chat Dispatcher", exact: true }).waitFor();
      await dispatcher.locator("#workers .worker").last().waitFor();
      assert.equal(await dispatcher.locator("#workers .worker").count(), 10);
      assert.equal(await dispatcher.locator("#run-status").textContent(), "Paused");
      assert.equal(await dispatcher.evaluate(() => window.opener === null), true);
      assert.equal(page.url(), optionsUrl);
      return dispatcher;
    };
    const first = await openDispatcher();
    const second = await openDispatcher();
    assert.notEqual(new URL(first.url()).searchParams.get("session"), new URL(second.url()).searchParams.get("session"));
    await first.close();
    await second.close();

    await change("");
    await waitStored("");
    await page.waitForFunction(() => document.getElementById("status").dataset.state === "success");
    await page.reload();
    await section.waitFor();
    // Use a nonempty, loaded setting as a readiness marker before checking the
    // empty default (an empty input also exists before async settings load).
    await page.waitForFunction(() => document.getElementById("owner-groups-per-page").value !== "");
    assert.equal(await input.inputValue(), "");
    assert.equal(await page.evaluate(async () => (await chrome.storage.local.get("chatDispatcherProjectUrl")).chatDispatcherProjectUrl), "");
  } finally {
    await context?.close();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
