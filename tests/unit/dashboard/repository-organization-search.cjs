const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { JSDOM } = require("jsdom");

function source(path) {
  return readFileSync(require.resolve(path), "utf8");
}

function repository(login, name) {
  return { fullName: `${login}/${name}`, name, url: `https://github.com/${login}/${name}`,
    owner: { login, type: "Organization" }, pushedAt: "2026-10-01T00:00:00Z" };
}

async function eventually(window, predicate) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => window.setTimeout(resolve, 12));
  }
  assert.fail("Dashboard did not reach expected state");
}

test("dashboard adds, refreshes, and removes an organization without affecting manual overrides or columns", async t => {
  const dom = new JSDOM('<main><form><div id="prompt-textarea" contenteditable="true"></div></form></main>', {
    url: "https://chatgpt.com/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  const stored = {
    enableCustomRepositorySearch: true,
    customRepositorySearchOverrides: [repository("example-org", "manual")],
  };
  let onChange;
  let revision = 1;
  const requests = [];
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.__ghrcExtensionContext = { active: () => true, onStop() {}, run: fn => fn(), handleError(error) { throw error; } };
  window.chrome = {
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(Object.entries(defaults)
          .map(([key, fallback]) => [key, stored[key] ?? fallback])),
        set: async (changes) => {
          Object.assign(stored, changes);
          onChange(changes, "local");
        },
      },
      onChanged: { addListener(fn) { onChange = fn; } },
    },
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(message) {
        if (message.type === "load-repositories") {
          return { ok: true, mode: "public", ownerOrder: ["regular"], repositories: [repository("regular", "upstream")] };
        }
        assert.equal(message.type, "lookup-custom-search-organization");
        requests.push(message.login);
        const names = revision === 1 ? ["manual", "org-result"] : ["manual", "refreshed"];
        return { ok: true, organization: { login: message.login, publicOnly: true,
          repositories: names.map(name => repository(message.login, name)) } };
      },
      getURL: path => `chrome-extension://fixture/${path}`,
    },
  };
  window.eval(source("../../../js/dashboard/repository-search-shortcut.js"));
  window.eval(source("../../../js/dashboard/content.js"));
  const form = () => document.querySelector(".ghrc-search-override-form");
  const search = () => document.querySelector(".ghrc-search input");
  const toggle = () => document.querySelector(".ghrc-search-override-toggle");
  const button = label => form()?.querySelector(`button[aria-label="${label}"]`);
  const results = () => [...document.querySelectorAll(".ghrc-search-results .ghrc-repository-name")].map(x => x.textContent);
  const find = value => {
    search().value = value;
    search().dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const cancel = () => [...form().querySelectorAll("button")].find(b => b.textContent === "Cancel").click();

  await eventually(window, form);
  toggle().click();
  const input = form().querySelector("input");
  input.value = "example-org/*";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await eventually(window, () => button("Refresh example-org organization repositories"));
  assert.deepEqual(requests, ["example-org"]);
  assert.match(form().querySelector('[role="status"]').textContent, /Indexed 2 public repositories/);
  cancel();
  find("example-org/manual");
  assert.deepEqual(results(), ["example-org/manual"]);
  find("example-org/org-result");
  assert.deepEqual(results(), ["example-org/org-result"]);
  assert.equal(document.querySelector('[aria-label="example-org repositories"]'), null);

  toggle().click();
  revision = 2;
  button("Refresh example-org organization repositories").click();
  await eventually(window, () => button("Remove example-org organization from search")
    && stored.customRepositorySearchOrganizations[0].repositories[1].name === "refreshed");
  assert.deepEqual(requests, ["example-org", "example-org"]);
  cancel();
  find("example-org/refreshed");
  assert.deepEqual(results(), ["example-org/refreshed"]);

  toggle().click();
  button("Remove example-org organization from search").click();
  await eventually(window, () => form() && !button("Remove example-org organization from search"));
  cancel();
  find("example-org/refreshed");
  assert.deepEqual(results(), []);
  find("example-org/manual");
  assert.deepEqual(results(), ["example-org/manual"]);
});
