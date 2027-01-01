const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const picker = `<!doctype html><title>Isolated picker fixture</title>
<button aria-label="Select ChatGPT model" aria-controls="picker" aria-expanded="false">Model</button>
<section id="picker" role="menu" aria-label="Select model" hidden></section>
<section id="portal" role="menu" aria-label="Power panel" hidden>
  <div id="native-power-header"><div role="menuitem" tabindex="0" aria-label="Power" aria-describedby="power-state power-help">•••••</div></div>
</section>
<p id="power-state" role="status"></p><p id="power-help">Use Left and Right arrow keys to adjust power</p>
<script>
const trigger = document.querySelector('button'), menu = document.querySelector('#picker');
const power = document.querySelector('[aria-label="Power"]');
const labels = ['Instant', 'Medium', 'High', 'Light', 'Medium'];
let position = 1;
window.fixturePositions = [];
function update() {
  window.fixturePositions.push(position);
  document.querySelector('#power-state').textContent = labels[position - 1] + ', ' +
    position + ' of 5';
}
update();
trigger.addEventListener('click', () => {
  menu.hidden = false;
  menu.style.display = "contents";
  document.querySelector("#portal").hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  power.focus();
});
power.addEventListener('keydown', event => {
  const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (offset) { position = Math.min(5, Math.max(1, position + offset)); update(); }
});
</script>`;

test("the installed extension uses the native position, keeps keyboard controls, and skips legacy pickers", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "flawless-native-power-"));
  const ext = path.join(__dirname, "../../..");
  let browser;
  try {
    browser = await chromium.launchPersistentContext(profile, { headless: true,
      executablePath: process.env.BROWSER_EXECUTABLE,
      args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext,
        "--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server"],
    });
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
    await worker.evaluate(() => chrome.storage.local.set({ hideRepositoryDashboard: true, compactNewChatHeader: false, hideModelControls: false }));
    let homeMarkup = picker;
    await browser.route("https://chatgpt.com/**", route => route.fulfill({
      contentType: "text/html", body: route.request().url().includes("legacy") ?
        picker.replace('aria-label="Power" aria-describedby="power-state power-help"', 'aria-label="Thinking"') : homeMarkup,
    }));
    const first = await browser.newPage();
    await first.goto("https://chatgpt.com/");
    await first.getByRole("button", { name: "Select ChatGPT model" }).click();
    const slider = first.getByRole("menuitem", { name: "Power" });
    const save = first.getByRole("button", { name: "Use this power by default" });
    await save.waitFor();
    assert.equal(await slider.count(), 1);
    assert.equal(await first.locator("#native-power-header button").count(), 0);
    assert.equal(await first.locator("#portal > .ghrc-native-power-default").count(), 1);
    assert.equal(await slider.getAttribute("data-ghrc-native-model-power"), "");
    for (let i = 0; i < 4; i++) await slider.press("ArrowRight");
    assert.match(await first.locator("#power-state").textContent(), /Medium, 5 of 5/);
    await save.click();
    const saved = await worker.evaluate(() => chrome.storage.local.get("nativeModelPowerDefault"));
    assert.deepEqual(saved.nativeModelPowerDefault, { label: "Medium", position: 5, count: 5 });

    const extensionId = new URL(worker.url()).host;
    const preferences = await browser.newPage();
    await preferences.goto("chrome-extension://" + extensionId + "/options.html");
    await preferences.getByRole("tab", { name: "ChatGPT" }).click();
    const overrides = [
      ["Composer model display", "Text color", "#a13448"],
      ["Composer model display", "Border color", "#2459af"],
      ["Model picker popout", "Text color", "#478034"],
      ["Model picker popout", "Border color", "#985237"],
    ];
    for (const [surface, feature, value] of overrides) {
      await preferences.getByRole("checkbox", { name: "Override " + surface + " " + feature }).check();
      await preferences.getByLabel(surface + " " + feature, { exact: true }).fill(value);
    }
    const trigger = first.getByRole("button", { name: "Select ChatGPT model" });
    const popout = first.locator("#portal");
    assert.equal(await trigger.evaluate(el => getComputedStyle(el).color), "rgb(161, 52, 72)");
    assert.equal(await popout.evaluate(el => getComputedStyle(el).color), "rgb(71, 128, 52)");
    assert.match(await trigger.evaluate(el => getComputedStyle(el).boxShadow), /rgb\(36, 89, 175\)/);
    assert.match(await popout.evaluate(el => getComputedStyle(el).boxShadow), /rgb\(152, 82, 55\)/);
    assert.equal(await first.locator("body").evaluate(el => el.style.length), 0);
    await preferences.reload();
    await preferences.getByRole("tab", { name: "ChatGPT" }).click();
    assert.equal(await preferences.getByLabel("Model picker popout Text color", { exact: true }).inputValue(), "#478034");
    await preferences.getByRole("checkbox", { name: "Override Model picker popout Text color" }).uncheck();
    assert.equal(await popout.evaluate(el => el.style.getPropertyValue("--ghrc-native-power-popout-text")), "");
    assert.equal(await popout.evaluate(el => el.style.getPropertyValue("--ghrc-native-power-popout-border")), "#985237");
    await worker.evaluate(() => chrome.storage.local.set({ nativePowerPopoutText: "url(https://example.invalid/)" }));
    assert.equal(await popout.evaluate(el => el.style.getPropertyValue("--ghrc-native-power-popout-text")), "");

    const returning = await browser.newPage();
    await returning.goto("https://chatgpt.com/");
    await returning.getByRole("button", { name: "Select ChatGPT model" }).press("Enter");
    await returning.getByRole("button", { name: "Forget default power" }).waitFor();
    assert.match(await returning.locator("#power-state").textContent(), /Medium, 5 of 5/);
    await returning.getByRole("menuitem", { name: "Power" }).press("ArrowLeft");
    assert.match(await returning.locator("#power-state").textContent(), /Light, 4 of 5/);

    homeMarkup = picker.replace("'Light', 'Medium'", "'Light', 'Different'");
    const unavailable = await browser.newPage();
    await unavailable.goto("https://chatgpt.com/");
    await unavailable.getByRole("button", { name: "Select ChatGPT model" }).click();
    await unavailable.waitForFunction(() => window.fixturePositions.join(",") === "1,2,3,4,5,4,3,2,1");
    assert.equal(await unavailable.getByRole("button", { name: "Forget default power" }).count(), 0);
    homeMarkup = picker;

    const legacy = await browser.newPage();
    await legacy.goto("https://chatgpt.com/c/legacy");
    await legacy.getByRole("button", { name: "Select ChatGPT model" }).click();
    assert.equal(await legacy.locator("[data-ghrc-native-model-power]").count(), 0);
    assert.equal(await legacy.locator(".ghrc-native-power-default").count(), 0);

    const marked = await browser.newPage();
    await marked.goto("https://chatgpt.com/?fractured-spellcheck=fixture");
    await marked.getByRole("button", { name: "Select ChatGPT model" }).click();
    assert.match(await marked.locator("#power-state").textContent(), /Instant, 1 of 5/);
    assert.equal(await marked.locator(".ghrc-native-power-default").count(), 0);
    assert.equal(await marked.locator("[data-ghrc-native-model-power]").count(), 0);
  } finally {
    await browser?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
