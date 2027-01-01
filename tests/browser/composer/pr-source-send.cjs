const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const chatId = "12345678-abcd-1234-abcd-123456789abc";
const shareUrl = `https://chatgpt.com/share/${chatId}`;
let browser;

before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    headless: true,
  });
});
after(async () => { await browser?.close(); });

for (const ludicrousMode of [false, true]) {
  for (const legacyDialog of [false, true]) {
    test(`sends once with Ludicrous Mode ${ludicrousMode ? "on" : "off"} and ${legacyDialog ? "native Copy link" : "one-click public sharing"}`, async () => {
      const page = await browser.newPage();
      try {
        await page.route("https://chatgpt.com/**", route => route.fulfill({
          contentType: "text/html",
          body: `<header><button>Share</button></header><textarea>${legacyDialog ? "PR test draft" : ""}</textarea><div><button id="send">Send</button></div>`,
        }));
        await page.goto(`https://chatgpt.com/c/${chatId}`);
        await page.evaluate(({ legacyDialog, shareUrl, ludicrousMode }) => {
          window.chrome = { storage: { local: { get: async defaults => ({ ...defaults, ludicrousMode }) } } };
          window.shareClicks = 0;
          window.sent = [];
          // One-click Share reports a successful copy even when retrying with the same link.
          let clipboard = legacyDialog ? "Unrelated clipboard text" : shareUrl;
          Object.defineProperty(navigator, "clipboard", { value: { readText: async () => clipboard } });
          const composer = document.querySelector("textarea");
          window.__ghrcExtensionContext = { active: () => true, onStop() {}, handleError(error) { throw error; } };
          window.__ghrcMessageQueue = {
            findComposerInput: () => composer,
            findActionButton: () => document.querySelector("#send"),
            getPrComposerDraft: () => ({ composer, text: composer.value, userTurns: 1, assistantTurns: 1 }),
            sendPrComposerPrompt: (draft, suffix) => { window.sent.push([draft.text, suffix]); return true; },
          };
          document.querySelector("header button").addEventListener("click", () => {
            window.shareClicks++;
            if (!legacyDialog) {
              clipboard = shareUrl;
              document.body.insertAdjacentHTML("beforeend", '<div data-sonner-toast>Public link copied<span>Anyone with the link can view this conversation.</span></div>');
              return;
            }
            const dialog = document.createElement("dialog");
            dialog.setAttribute("aria-label", "Share chat");
            dialog.innerHTML = "<button>Copy link</button>";
            dialog.querySelector("button").addEventListener("click", () => {
              clipboard = shareUrl;
              dialog.remove();
            });
            document.body.append(dialog);
            dialog.showModal();
          });
        }, { legacyDialog, shareUrl, ludicrousMode });
        await page.addScriptTag({ path: path.join(__dirname, "../../../js/composer/pr-source-send.js") });
        const pr = page.getByRole("button", { name: "Share conversation and send PR request" });
        await pr.click();
        if (ludicrousMode) {
          await page.waitForFunction(() => window.shareClicks === 1);
          assert.equal(await page.locator("#ghrc-pr-source-confirmation").count(), 0);
        } else {
          assert.equal(await page.evaluate(() => window.shareClicks), 0);
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          await pr.click();
          assert.equal(await page.evaluate(() => window.shareClicks), 0);
          await page.getByRole("button", { name: "Share and send", exact: true }).click();
        }
        if (legacyDialog) {
          assert.equal(await page.evaluate(() => window.sent.length), 0);
          await page.getByRole("button", { name: "Copy link" }).click();
        }
        await page.waitForFunction(() => window.sent.length === 1, null, { timeout: 3000 });
        const { shareClicks, sent } = await page.evaluate(() => ({ shareClicks, sent }));
        assert.equal(shareClicks, 1);
        assert.equal(sent[0][0], legacyDialog ? "PR test draft" : "");
        if (!legacyDialog) assert.match(sent[0][1], /^Use this conversation as my PR request\./);
        assert.ok(sent[0][1].includes(`[Web](${shareUrl})`));
      } finally {
        await page.close();
      }
    });
  }
}

test("opt-in branch shortcut precedes PR, sends a separate prompt, and stays out of new chats", async () => {
  const page = await browser.newPage();
  try {
    await page.route("https://chatgpt.com/**", route => route.fulfill({
      contentType: "text/html",
      body: '<textarea>Keep this draft</textarea><div><button id="send">Send</button></div>',
    }));
    await page.goto(`https://chatgpt.com/c/${chatId}`);
    await page.evaluate(() => {
      const composer = document.querySelector("textarea");
      window.sent = [];
      window.chrome = { storage: {
        local: { get: async defaults => defaults },
        onChanged: { addListener(fn) { window.changePreference = fn; }, removeListener() {} },
      } };
      window.__ghrcExtensionContext = { active: () => true, onStop() {}, handleError(error) { throw error; } };
      window.__ghrcMessageQueue = {
        findComposerInput: () => composer,
        findActionButton: () => document.querySelector("#send"),
        sendClipboardText: text => { window.sent.push(text); return true; },
      };
    });
    await page.addScriptTag({ path: path.join(__dirname, "../../../js/composer/pr-source-send.js") });
    const pr = page.getByRole("button", { name: "Share conversation and send PR request" });
    const branch = page.getByRole("button", { name: "Do on a branch", exact: true });
    await pr.waitFor();
    assert.equal(await branch.count(), 0);
    await page.evaluate(() => window.changePreference({ showBranchSendButton: { newValue: true } }, "local"));
    await branch.waitFor();
    assert.equal(await branch.evaluate(node => node.nextElementSibling.id), "ghrc-pr-source-send-button");
    await branch.click();
    assert.deepEqual(await page.evaluate(() => window.sent), ["Do on a branch"]);
    assert.equal(await page.locator("textarea").inputValue(), "Keep this draft");
    await page.evaluate(() => {
      history.pushState({}, "", "/");
      window.dispatchEvent(new Event("ghrc:route-change"));
    });
    await branch.waitFor({ state: "detached" });
    await page.evaluate(id => {
      history.pushState({}, "", "/c/" + id);
      window.dispatchEvent(new Event("ghrc:route-change"));
    }, chatId);
    await branch.waitFor();
    await page.evaluate(() => window.changePreference({ showBranchSendButton: { newValue: false } }, "local"));
    await branch.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
});
