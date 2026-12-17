const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "js/settings/options.js"), "utf8");
const sharedIds = [...source.matchAll(/document\.getElementById\("([^"]+)"\)/g)]
  .map((match) => match[1]);

for (const page of ["popup.html", "options.html"]) {
  test(`${page} supplies every control required by the shared settings script`, () => {
    const html = fs.readFileSync(path.join(root, page), "utf8");
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    for (const id of sharedIds) {
      assert.equal(ids.filter((candidate) => candidate === id).length, 1,
        `${page} must contain exactly one #${id}`);
    }
  });
}

test("web commit guidance sync status is centered below the editor", () => {
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "css/settings/options.css"), "utf8");
  assert.match(html, /<p\s+id="web-commit-guidance-status"[^>]*role="status"/);
  assert.match(css, /#web-commit-guidance-status\s*\{\s*text-align:\s*center\s*;/);
});

test("standalone settings section headings are centered", () => {
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "css/settings/options.css"), "utf8");
  assert.match(html, /<legend>Interaction<\/legend>/);
  assert.match(html, /<legend>Display<\/legend>/);
  assert.match(css, /\.standalone-options fieldset > legend,\s*\.standalone-options fieldset > h3\s*\{\s*text-align:\s*center;/);
  assert.match(css, /\.standalone-options fieldset > legend\s*\{[^}]*width:\s*100%;/);
});

test("both settings pages expose the queue height percentage control", () => {
  for (const page of ["popup.html", "options.html"]) {
    const html = fs.readFileSync(path.join(root, page), "utf8");
    assert.match(html, /id="message-queue-max-height-percent" type="number" min="20" max="90" step="1" value="60"/);
    assert.match(html, /id="message-queue-max-height-help"/);
  }
});

test("dashboard colors and Chat Dispatcher controls live in their respective settings tabs", () => {
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8");
  const panel = (id) => {
    const start = html.indexOf(`<section id="settings-panel-${id}"`);
    assert.notEqual(start, -1);
    return html.slice(start, html.indexOf("</section>", start));
  };
  const dashboard = panel("dashboard");
  const personalization = panel("personalization");
  const chatgpt = panel("chatgpt");
  assert.match(personalization, /id="dashboard-color-settings"/);
  assert.match(personalization, /id="dashboard-color-grid"/);
  assert.match(personalization, /id="dashboard-color-reset"/);
  assert.doesNotMatch(dashboard, /id="dashboard-color-settings"|id="chat-dispatcher-project-url"/);
  assert.match(dashboard, /id="show-bulk-merge-button"/);
  const dispatcher = chatgpt.match(/<fieldset id="chat-dispatcher-settings"[^>]*>([\s\S]*?)<\/fieldset>/);
  assert.ok(dispatcher);
  assert.match(dispatcher[1], /<legend>Chat Dispatcher<\/legend>/);
  assert.match(dispatcher[1], /id="open-chat-dispatcher"/);
  assert.match(dispatcher[1], /id="chat-dispatcher-project-url"/);
  assert.match(dispatcher[1], /id="chat-dispatcher-project-help"/);
});

test("dashboard settings place pinned issues and highlights above pinned repositories", () => {
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8");
  const dashboard = html.match(/<section id="settings-panel-dashboard"[^>]*>([\s\S]*?)<\/section>/)[1];
  const issues = dashboard.indexOf("<legend>Pinned issues &amp; PRs</legend>");
  const highlights = dashboard.indexOf("<legend>Highlights</legend>");
  const repositories = dashboard.indexOf("<legend>Pinned repositories</legend>");
  assert.ok(issues >= 0 && issues < highlights && highlights < repositories);
});


test("ChatGPT display settings expose the optional sidebar hover preference", () => {
  const source = fs.readFileSync(path.join(root, "js/settings/autofocus-options.js"), "utf8");
  assert.match(source, /HOVER_REVEAL_SIDEBAR_SETTING_KEY = "hoverRevealSidebar"/);
  assert.match(source, /<strong>Reveal sidebar on hover<\/strong>/);
  assert.match(source, /bindCheckbox\(sidebarHoverInput, HOVER_REVEAL_SIDEBAR_SETTING_KEY, false\)/);
});

test("ChatGPT options expose an unchecked Spellcheck draft restore preference", () => {
  const html = fs.readFileSync(path.join(root, "options.html"), "utf8");
  const source = fs.readFileSync(path.join(root, "js/settings/autofocus-options.js"), "utf8");
  const panel = html.match(/<section id="settings-panel-chatgpt"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.match(panel, /<input id="restore-spellcheck-drafts" type="checkbox" \/>/);
  assert.match(panel, /Restore Spellcheck drafts in new tabs/);
  assert.match(source, /bindCheckbox\(document\.getElementById\("restore-spellcheck-drafts"\), "restoreSpellcheckDrafts", false\)/);
});
