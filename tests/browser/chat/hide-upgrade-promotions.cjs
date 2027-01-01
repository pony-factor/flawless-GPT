const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

test("the opt-in hides different banners above the composer without changing subscription promotions", async () => {
  const browser = await chromium.launch({ executablePath: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>
        main { width: 550px; }
        #prompt-textarea { display: block; box-sizing: border-box; width: 100%; height: 40px; }
        #plain-notice { background: #eee; border-radius: 12px; padding: 8px; }
      </style>
      <main>
        <article data-message-author-role="assistant" id="answer"><p>GPT-6 Astra is built for work like this</p><button>Upgrade to Pro</button></article>
        <div id="composer-region">
          <form id="composer"><textarea id="prompt-textarea">Existing draft</textarea></form>
        </div>
        <div id="promotions"></div>
      </main>`);
    await page.evaluate(() => {
      window.settingListeners = [];
      window.chrome = {
        storage: {
          local: { get: async defaults => defaults },
          onChanged: { addListener: listener => settingListeners.push(listener) },
        },
      };
    });
    await page.addScriptTag({ content: fs.readFileSync(path.join(__dirname, "../../../js/chat/hide-upgrade-promotions.js"), "utf8") });
    await page.evaluate(() => {
      document.getElementById("promotions").innerHTML =
        '<aside id="promo"><div><strong>GPT-6 Astra is built for work like this</strong><p>Upgrade to Pro for more of Astra’s stronger judgment, deeper context, and more polished results.</p><button>Upgrade to Pro</button></div><button aria-label="Close">×</button></aside>';
    });
    const promotion = page.locator("#promo");
    await promotion.waitFor({ state: "hidden", timeout: 5_000 });
    assert.equal(await page.locator("#answer").isVisible(), true);
    assert.equal(await page.locator("#composer").isVisible(), true);
    await page.evaluate(() => {
      const copy = "You're currently using 5.6 Sol. This model will be retired on December 23. Try our newer, more capable models for a better experience.";
      const banner = `<div><span>${copy}</span><div><button>Try it</button><button aria-label="Dismiss">×</button></div></div>`;
      document.querySelector("#answer").insertAdjacentHTML("beforeend", banner);
      document.querySelector("#composer").insertAdjacentHTML("afterbegin", `<div id="retirement">${banner}</div>
        <div id="plain-notice">Uploads are temporarily unavailable.</div>
        <div id="attachment" data-composer-attachments role="status">Attached file <button aria-label="Dismiss">×</button></div>`);
      document.querySelector("#composer").insertAdjacentHTML("beforebegin", '<div id="release" role="alert">A new feature is available.</div>');
      document.querySelector("#composer").insertAdjacentHTML("afterend", '<aside id="other" role="alert">A notice beneath the input.</aside>');
    });
    const retirement = page.locator("#retirement > div");
    assert.equal(await retirement.isVisible(), true, "retirement banners stay visible by default");
    await page.evaluate(() => settingListeners.forEach(listener => listener({ hideModelRetirementBanners: { newValue: true } }, "local")));
    await retirement.waitFor({ state: "hidden", timeout: 5_000 });
    await page.locator("#release").waitFor({ state: "hidden", timeout: 5_000 });
    await page.locator("#plain-notice").waitFor({ state: "hidden", timeout: 5_000 });
    assert.equal(await page.locator("#composer textarea").isVisible(), true);
    assert.equal(await page.locator("#prompt-textarea").inputValue(), "Existing draft");
    assert.equal(await page.locator("#attachment").isVisible(), true);
    assert.equal(await page.locator("#answer").getByRole("button", { name: "Try it" }).isVisible(), true);
    assert.equal(await page.locator("#other").isVisible(), true);
    await page.evaluate(() => settingListeners.forEach(listener => listener({ hideUpgradePromotions: { newValue: false } }, "local")));
    assert.equal(await promotion.isVisible(), true);
    assert.equal(await retirement.isVisible(), false, "subscription and composer banner settings are independent");
    await page.evaluate(() => settingListeners.forEach(listener => listener({ hideModelRetirementBanners: { newValue: false } }, "local")));
    assert.equal(await retirement.isVisible(), true);
    assert.equal(await page.locator("#release").isVisible(), true);
    await page.evaluate(() => settingListeners.forEach(listener => listener({ hideUpgradePromotions: { newValue: true } }, "local")));
    await promotion.waitFor({ state: "hidden", timeout: 5_000 });
    await page.evaluate(() => {
      document.getElementById("promo").innerHTML = "<p>A regular application notice.</p>";
    });
    await promotion.waitFor({ state: "visible", timeout: 5_000 });
  } finally {
    await browser.close();
  }
});
