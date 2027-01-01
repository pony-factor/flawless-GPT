// Verify the actual manifest timing in an isolated extension while the host page is still loading.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { chromium } = require("playwright");

test("cached dashboard controls and highlights mount before the host page finishes loading", { timeout: 120000 }, async (t) => {
  const root = path.resolve(__dirname, "../../..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-startup-"));
  const extension = path.join(temporary, "extension");
  fs.mkdirSync(extension);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const scripts = manifest.content_scripts.filter(entry => entry.matches.includes("https://chatgpt.com/*"));
  for (const entry of scripts) {
    for (const file of [...(entry.js || []), ...(entry.css || [])]) {
      fs.mkdirSync(path.dirname(path.join(extension, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(extension, file));
    }
    entry.matches = ["http://127.0.0.1/*"];
  }
  for (const file of ["artwork/calligraphy-initials.png", "artwork/detective-zip.png", "artwork/spellcheck-only.jpg", "artwork/dispatcher-headshot.png"]) {
    fs.mkdirSync(path.dirname(path.join(extension, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(extension, file));
  }
  const workerScript = "dashboard-startup-worker.js";
  fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "Dashboard startup fixture", version: "1.0",
    permissions: ["storage"], background: { service_worker: workerScript },
    content_scripts: scripts,
    web_accessible_resources: [{ resources: ["artwork/*"], matches: ["http://127.0.0.1/*"] }],
  }));
  // Control the fixture through a stable extension page, not an ephemeral
  // service-worker execution context that Playwright may lose on suspension.
  const controlFile = "dashboard-startup-control.html";
  fs.writeFileSync(path.join(extension, controlFile), "<!doctype html><title>Dashboard fixture controls</title>");
  fs.writeFileSync(path.join(extension, workerScript), `
    const pending = new Set();
    let repositoriesReleased = false;
    const releaseRepositories = () => {
      repositoriesReleased = true;
      for (const respond of pending) void respond();
      pending.clear();
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.fixtureRepositoriesReleased?.newValue === true) releaseRepositories();
    });
    const restartState = chrome.storage.local.get({ fixtureRepositoriesReleased: false })
      .then(({ fixtureRepositoriesReleased }) => {
        if (fixtureRepositoriesReleased) releaseRepositories();
      });
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message.type === "load-repositories") {
        const respond = async () => {
          const { ownerOrder, fixtureMetadataUnavailable } = await chrome.storage.local.get({
            ownerOrder: ["octo"], fixtureMetadataUnavailable: false,
          });
          const repository = (owner, name, type) => ({
            name, fullName: owner + "/" + name, url: "https://github.com/" + owner + "/" + name,
            pushedAt: new Date().toISOString(), owner: {login: owner, type, displayName: owner, avatarUrl: ""},
          });
          const local = repository("octo", "example", "User");
          const external = repository("external", "project", "Organization");
          const other = repository("external", "other", "Organization");
          const second = repository("another", "second", "Organization");
          reply({ok:true,mode:"public",ownerOrder,
            repositories:ownerOrder.includes("external") ? [local,other] : [local],
            searchRepositories:fixtureMetadataUnavailable ? [local,other,second] : [local,external,other,second]});
        };
        const respondSafely = () => respond().catch(error => reply({ok:false,error:String(error)}));
        void restartState.then(() => {
          if (repositoriesReleased) return respondSafely();
          pending.add(respondSafely);
        }).catch(error => reply({ok:false,error:String(error)}));
        return true;
      }
      else if (message.type === "lookup-custom-search-organization") {
        const login = message.login;
        void chrome.storage.local.get({ fixtureOrgRevision: 1 }).then(({ fixtureOrgRevision }) => {
          const names = fixtureOrgRevision === 1 ? ["first", "second"] : ["first", "refreshed"];
          reply({ ok: true, organization: { login, publicOnly: true, repositories: names.map(name => ({
            name, fullName: login + "/" + name, url: "https://github.com/" + login + "/" + name,
            owner: { login, type: "Organization" },
          })) } });
        });
        return true;
      }
      else {
        const observed = message.type === "open-wooten-link" ? { fixtureWootenSearchUrl: message.url }
          : message.type === "open-chat-dispatcher" ? { fixtureOpenedDispatcher: message.sameTab === true }
          : null;
        if (observed) {
          chrome.storage.local.set(observed)
            .then(() => reply({ok:true}), error => reply({ok:false,error:String(error)}));
          return true;
        }
        reply({ok:true});
      }
    });
  `);
  const stalledResponses = new Set();
  const markupTimers = new Set();
  let holdHostLoad = true;
  const releaseStalledResponses = () => {
    holdHostLoad = false;
    for (const response of stalledResponses) response.end();
    stalledResponses.clear();
  };
  const server = http.createServer((request, response) => {
    if (request.url === "/slow.png") {
      // Only first-paint coverage requires an unfinished host load. A late
      // image request or reload must not introduce another stalled connection.
      if (!holdHostLoad) {
        response.end();
        return;
      }
      stalledResponses.add(response);
      response.once("close", () => stalledResponses.delete(response));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.write(`<style>body{margin:0}.group\\/home-composer-layout{display:flex;flex-direction:column;min-height:100vh;justify-content:center}</style>
      <header>ChatGPT</header><main><div class="group/home-composer-layout"><div class="home-composer-anchor">Welcome</div>
      <script>
        window.startupFrames = [];
        function sample() {
          const welcome = document.querySelector(".home-composer-anchor");
          const composer = document.querySelector("#prompt-textarea")?.closest("form");
          startupFrames.push({
            welcomeVisible: !!welcome.getClientRects().length,
            top: composer?.getBoundingClientRect().top,
            headerVisible: document.querySelector("header").checkVisibility({opacityProperty:true,visibilityProperty:true}),
            canvasVisible: document.querySelector("main").checkVisibility({opacityProperty:true,visibilityProperty:true}),
            repositories: document.querySelectorAll(".ghrc-repository").length,
          });
          requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      </script>`);
    const timer = setTimeout(() => {
      markupTimers.delete(timer);
      response.end('<form><div id="prompt-textarea" contenteditable="true"></div><button type="button">Send</button></form></div><img src="/slow.png"></main>');
    }, 300);
    markupTimers.add(timer);
    response.once("close", () => {
      clearTimeout(timer);
      markupTimers.delete(timer);
    });
  });
  let context;
  // An aborted test must release pending HTTP requests even if a browser call hangs.
  const abort = () => {
    for (const timer of markupTimers) clearTimeout(timer);
    releaseStalledResponses();
    server.closeAllConnections();
    void context?.close().catch(() => {});
  };
  t.signal.addEventListener("abort", abort, { once: true });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
      executablePath: process.env.BROWSER_EXECUTABLE || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.protocol === "chrome-extension:" ||
        (url.hostname === "127.0.0.1" && url.port === String(server.address().port))
        ? route.continue() : route.abort();
    });
    context.setDefaultTimeout(10000);
    context.setDefaultNavigationTimeout(10000);
    // Chromium can expose unrelated service workers in a persistent context.
    // Select this fixture explicitly before touching extension-only APIs.
    const isDashboardWorker = candidate => {
      const url = new URL(candidate.url());
      return url.protocol === "chrome-extension:" && url.pathname === `/${workerScript}`;
    };
    const worker = context.serviceWorkers().find(isDashboardWorker)
      || await context.waitForEvent("serviceworker", { predicate: isDashboardWorker, timeout: 10000 });
    const controlUrl = new URL(controlFile, worker.url()).href;
    const openControlPage = async () => {
      const control = await context.newPage();
      await control.goto(controlUrl);
      await control.waitForFunction(() => Boolean(globalThis.chrome?.storage?.local));
      return control;
    };
    const control = await openControlPage();
    await control.evaluate(() => chrome.storage.local.set({
      showWootenLinkSearch: true, compactNewChatHeader: true, show2048Launcher: true,
      highlightedPages: [{ id: "saved", url: "https://example.com/", title: "Saved highlight" }],
      websiteShortcuts: [{ url: "https://example.com/a", label: "Example", icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPom3MeAAO1AfoDLFa6AAAAAElFTkSuQmCC" }],
    }));
    const page = await context.newPage();
    await page.route("https://wooten.link/search-index.json", route => route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*" },
      json: [{ key: "sweetie", href: "https://example.com/pony", comment: "Sweetie Belle" }],
    }));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // Never wait for load: the image response remains deliberately pending.
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "domcontentloaded" });
    const widget = page.locator("#github-repositories-for-chatgpt");
    await widget.getByText("Loading repositories…").waitFor({ state: "attached" });
    // The boot guard deliberately hides the entire page until repositories
    // are released. Inspect the attached nodes, not the accessibility tree.
    const shortcuts = widget.locator(".ghrc-website-shortcuts");
    const earlyLink = shortcuts.locator('a[aria-label="Example"]');
    await earlyLink.waitFor({ state: "attached" });
    assert.equal(await earlyLink.getAttribute("href"), "https://example.com/a");
    assert.equal(await shortcuts.evaluate(node => node.parentElement.firstElementChild === node), true);
    await page.waitForFunction(() => startupFrames.some(frame => frame.top !== undefined));
    const waitingFrames = await page.evaluate(() => startupFrames);
    assert.ok(waitingFrames.every(frame => !frame.headerVisible && !frame.canvasVisible), JSON.stringify(waitingFrames));
    await control.evaluate(() => chrome.storage.local.set({ fixtureRepositoriesReleased: true }));
    await widget.locator(".ghrc-repository").waitFor({ state: "visible" });
    await shortcuts.waitFor({ state: "visible" });
    assert.equal(await shortcuts.evaluate(node => node.parentElement.firstElementChild === node), true);
    await control.evaluate(() => chrome.storage.local.set({ websiteShortcuts: [
      { url: "https://example.org/path", label: "Updated" },
      { url: "https://example.com/a", label: "Example", icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPom3MeAAO1AfoDLFa6AAAAAElFTkSuQmCC" },
    ] }));
    await shortcuts.getByRole("link", { name: "Updated" }).waitFor();
    assert.deepEqual(await shortcuts.getByRole("link").allTextContents(), ["UUpdated", "EExample"]);
    const cachedIcon = shortcuts.getByRole("link", { name: "Example" }).locator("img");
    await page.waitForFunction(() => {
      const image = document.querySelector('.ghrc-website-shortcuts a[aria-label="Example"] img');
      return image?.complete && image.naturalWidth > 0;
    });
    assert.match(await cachedIcon.getAttribute("src"), /^data:image\/png;base64,/);
    await control.evaluate(() => chrome.storage.local.set({ websiteShortcuts: [] }));
    await shortcuts.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector(".ghrc-youtube-search") && document.querySelector("#ghrc-highlighted-pages"), undefined, { timeout: 2000 });
    const state = await page.evaluate(() => ({
      ready: document.readyState,
      repositories: document.querySelectorAll(".ghrc-repository").length,
      grouped: document.querySelector(".ghrc-wooten-link-search").parentElement === document.querySelector(".ghrc-youtube-search").parentElement,
      styled: getComputedStyle(document.querySelector(".ghrc-footer-searches")).display,
      imageHeight: document.querySelector(".ghrc-wooten-link-zipp-placeholder").getBoundingClientRect().height,
      launcher: Boolean(document.querySelector("#ghrc-2048-launcher")),
    }));
    assert.equal(state.ready, "interactive");
    assert.equal(state.repositories, 1);
    assert.equal(state.grouped, true);
    assert.equal(state.styled, "flex");
    assert.ok(state.imageHeight > 0 && state.imageHeight < 50);
    assert.equal(state.launcher, true);
    // Clearing a composer can leave its editor unmounted while React swaps in
    // the empty one. No visible frame should show the repository panel missing
    // or reset to a one-line loading shell, and its existing controls must stay.
    const composerGapFrames = await page.evaluate(async () => {
      const original = document.querySelector("#github-repositories-for-chatgpt");
      const originalHeight = original.getBoundingClientRect().height;
      const editor = document.querySelector("#prompt-textarea");
      const oldForm = editor.closest("form");
      editor.textContent = "Synthetic draft";
      const replacement = oldForm.cloneNode(true);
      replacement.querySelector("#prompt-textarea").textContent = "";
      editor.addEventListener("input", () => {
        if (!editor.textContent) oldForm.remove();
      });
      editor.focus();
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand("delete");
      if (oldForm.isConnected) throw new Error("Fixture did not unmount after clearing the editor");
      const frames = [];
      const sample = () => new Promise(resolve => requestAnimationFrame(() => {
        const widget = document.querySelector("#github-repositories-for-chatgpt");
        frames.push({
          sameNode: widget === original,
          height: widget?.getBoundingClientRect().height ?? 0,
          repos: widget?.querySelectorAll(".ghrc-repository").length ?? 0,
        });
        resolve();
      }));
      for (let frame = 0; frame < 8; frame++) await sample();
      original.parentElement?.insertBefore(replacement, original);
      // Keep the regression deterministic on broken builds which detached the panel.
      if (!replacement.isConnected) document.querySelector('[class~="group/home-composer-layout"]').append(replacement);
      for (let frame = 0; frame < 8; frame++) await sample();
      return { frames, originalHeight };
    });
    assert.ok(composerGapFrames.originalHeight > 100);
    assert.ok(composerGapFrames.frames.every(frame =>
      frame.sameNode && frame.repos === 1 && Math.abs(frame.height - composerGapFrames.originalHeight) <= 1
    ), JSON.stringify(composerGapFrames));

    // The real manifest and shared storage listener must hide only the native
    // plus trigger, including when ChatGPT replaces it after hydration.
    await page.evaluate(() => {
      const fixture = document.createElement("div");
      fixture.id = "attachment-visibility-fixture";
      fixture.innerHTML = '<button type="button" data-testid="composer-plus-btn">+</button><input type="file"><button type="button" aria-label="Remove attachment">Remove</button>';
      document.querySelector("form").append(fixture);
    });
    const fixture = page.locator("#attachment-visibility-fixture");
    const plus = fixture.locator("button").first();
    const upload = fixture.locator('input[type="file"]');
    const remove = fixture.getByRole("button", { name: "Remove attachment" });
    const prompt = page.locator("#prompt-textarea");
    const originalInset = await prompt.evaluate(element => getComputedStyle(element).paddingInlineStart);
    await plus.waitFor({ state: "visible" });
    await control.evaluate(() => chrome.storage.local.set({ hideAttachmentButton: true }));
    await plus.waitFor({ state: "hidden" });
    assert.equal(await plus.count(), 1);
    assert.equal(await prompt.evaluate(element => getComputedStyle(element).paddingInlineStart), "8px");
    assert.equal(await upload.isEnabled(), true);
    assert.equal(await upload.isVisible(), true);
    assert.equal(await remove.isVisible(), true);
    await plus.evaluate(button => {
      const replacement = button.cloneNode(true);
      replacement.removeAttribute("data-testid");
      replacement.setAttribute("data-composer-navigation-target", "add-context");
      button.replaceWith(replacement);
    });
    await plus.waitFor({ state: "hidden" });
    await control.evaluate(() => chrome.storage.local.set({ hideAttachmentButton: false }));
    await plus.waitFor({ state: "visible" });
    assert.equal(await prompt.evaluate(element => getComputedStyle(element).paddingInlineStart), originalInset);
    await fixture.evaluate(element => element.remove());
    const bulkMerge = page.locator(".ghrc-chat-dispatcher");
    assert.equal(await bulkMerge.count(), 1, "bulk merge stays enabled for existing users");
    assert.equal(await bulkMerge.getAttribute("aria-label"), "Bulk merge");
    assert.equal(await bulkMerge.getAttribute("title"), "Open Chat Dispatcher in this tab");
    const dispatcherArt = bulkMerge.locator("img.ghrc-dispatcher-art");
    assert.equal(await dispatcherArt.count(), 1);
    assert.equal(await dispatcherArt.getAttribute("alt"), "");
    assert.equal(await dispatcherArt.getAttribute("aria-hidden"), "true");
    assert.match(await dispatcherArt.getAttribute("src"), /\/artwork\/dispatcher-headshot\.png$/);
    await page.waitForFunction(() => {
      const image = document.querySelector(".ghrc-dispatcher-art");
      return image?.complete && image.naturalWidth > 0;
    });
    const desktopViewport = page.viewportSize();
    for (const viewport of [desktopViewport, { width: 390, height: 800 }]) {
      await page.setViewportSize(viewport);
      const corner = await bulkMerge.evaluate(button => {
        const panel = button.closest("#github-repositories-for-chatgpt").getBoundingClientRect();
        const image = button.querySelector("img");
        const bounds = button.getBoundingClientRect();
        const search = button.closest(".ghrc-toolbar").nextElementSibling.getBoundingClientRect();
        return {
          edgeGap: [bounds.top - panel.top, panel.right - bounds.right],
          fillsButton: image.getBoundingClientRect().width === bounds.width &&
            image.getBoundingClientRect().height === bounds.height,
          objectFit: getComputedStyle(image).objectFit,
          clippedCorner: !button.contains(document.elementFromPoint(bounds.right - 1, bounds.top + 1)),
          searchIsClear: search.right <= bounds.left || search.top >= bounds.bottom,
        };
      });
      assert.deepEqual(corner, {
        edgeGap: [1, 1], fillsButton: true, objectFit: "cover", clippedCorner: true, searchIsClear: true,
      });
    }
    await page.setViewportSize(desktopViewport);
    assert.equal(await bulkMerge.innerText(), "", "button is icon-only");
    await bulkMerge.click();
    // The click dispatches an asynchronous message to the extension worker.
    let openedDispatcher = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      openedDispatcher = await control.evaluate(async () => (await chrome.storage.local.get("fixtureOpenedDispatcher")).fixtureOpenedDispatcher === true);
      if (openedDispatcher) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(openedDispatcher, true, "bulk merge requested the Chat Dispatcher in the current tab");
    await control.evaluate(() => chrome.storage.local.set({ showBulkMergeButton: false }));
    await bulkMerge.waitFor({ state: "detached" });
    assert.equal(await bulkMerge.count(), 0, "hiding the shortcut does not remove the dashboard");
    await control.evaluate(() => chrome.storage.local.set({ showBulkMergeButton: true }));
    await bulkMerge.waitFor({ state: "visible" });
    const markLink = page.getByRole("link", { name: "Open WootenLink homepage" });
    const wootenInput = page.locator(".ghrc-wooten-link-search input");
    assert.equal(await markLink.locator("img.ghrc-wooten-link-mark").count(), 1);
    const searchSubmit = page.locator(".ghrc-wooten-link-submit");
    // Empty searches should focus the field instead of navigating.
    await searchSubmit.click();
    assert.equal(await wootenInput.evaluate(input => document.activeElement === input), true);
    await page.waitForFunction(() =>
      document.querySelector(".ghrc-wooten-link-zipp-placeholder")?.naturalWidth > 0);
    const desktop = page.viewportSize();
    for (const viewport of [desktop, { width: 400, height: 800 }]) {
      await page.setViewportSize(viewport);
      // ResizeObserver can reposition the dashboard between Playwright calls.
      // Read both rectangles in the same layout snapshot, without relaxing containment.
      const { inputBounds, submitBounds } = await page.locator(".ghrc-wooten-link-field").evaluate(field => ({
        inputBounds: field.querySelector("input").getBoundingClientRect().toJSON(),
        submitBounds: field.querySelector(".ghrc-wooten-link-submit").getBoundingClientRect().toJSON(),
      }));
      const geometry = JSON.stringify({ viewport, inputBounds, submitBounds });
      assert.ok(inputBounds.width > 0 && inputBounds.height > 0, geometry);
      assert.ok(submitBounds.width > 0 && submitBounds.height > 0, geometry);
      assert.ok(submitBounds.left >= inputBounds.left && submitBounds.top >= inputBounds.top, geometry);
      assert.ok(submitBounds.right <= inputBounds.right, geometry);
      assert.ok(submitBounds.bottom <= inputBounds.bottom, geometry);
      assert.ok(inputBounds.right - submitBounds.right <= 2, geometry);
    }
    await page.setViewportSize(desktop);
    await wootenInput.fill("Sweetie Belle");
    const suggestion = page.getByRole("option").filter({ hasText: "sweetie" });
    await suggestion.waitFor({ state: "visible" });
    assert.equal(await suggestion.locator("span").textContent(), "https://example.com/pony");
    await searchSubmit.click();
    let submittedUrl = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      submittedUrl = await control.evaluate(async () => (await chrome.storage.local.get("fixtureWootenSearchUrl")).fixtureWootenSearchUrl || null);
      if (submittedUrl) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(submittedUrl, "icon click submitted the search");
    assert.equal(new URL(submittedUrl).origin, "https://wooten.link");
    assert.equal(new URL(submittedUrl).searchParams.get("q"), "Sweetie Belle");

    const frames = await page.evaluate(() => startupFrames);
    assert.ok(frames.some(frame => frame.top === undefined), 'sample before React adds the composer');
    const firstVisible = frames.find(frame => frame.headerVisible || frame.canvasVisible);
    assert.ok(firstVisible?.headerVisible && firstVisible.canvasVisible);
    assert.equal(firstVisible.repositories, 1);
    assert.ok(frames.every(frame => !frame.welcomeVisible), JSON.stringify(frames));
    assert.ok(frames.filter(frame => frame.top !== undefined).every(frame => frame.top < 100), JSON.stringify(frames));
    releaseStalledResponses();
    await page.waitForLoadState("load");
    const linkTitles = ".ghrc-repository-name, .ghrc-owner-name-link h3, .ghrc-pinned-issue strong";
    await control.evaluate(() => chrome.storage.local.set({
      pinnedIssues: [{ url: "https://github.com/octo/example/issues/1" }],
    }));
    await page.locator(".ghrc-pinned-issue strong").waitFor();
    const linkColors = () => page.locator(linkTitles).evaluateAll(links =>
      links.map(link => getComputedStyle(link).color));
    await page.evaluate(() => document.documentElement.classList.add("light"));
    const defaultColors = await linkColors();
    assert.equal(defaultColors.length, 3);
    await control.evaluate(() => chrome.storage.local.set({
      dashboardColors: { repositoryLight: "#2456ab", repositoryDark: "#ac65cf" },
    }));
    await page.waitForFunction(() =>
      document.documentElement.style.getPropertyValue("--ghrc-dashboard-link-light") === "#2456ab");
    assert.deepEqual(await linkColors(), Array(3).fill("rgb(36, 86, 171)"));
    await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
    assert.deepEqual(await linkColors(), Array(3).fill("rgb(172, 101, 207)"));
    await page.evaluate(() => document.documentElement.classList.replace("dark", "light"));
    await control.evaluate(() => chrome.storage.local.remove("dashboardColors"));
    await page.waitForFunction(() =>
      !document.documentElement.style.getPropertyValue("--ghrc-dashboard-link-light"));
    assert.deepEqual(await linkColors(), defaultColors);
    assert.deepEqual(errors, []);

    const repoSearch = widget.locator(".ghrc-search input");
    const searchResults = widget.locator(".ghrc-search-results");
    const externalPin = searchResults.getByRole("button", { name: "Pin external/project", exact: true });
    await repoSearch.fill("external/project");
    await externalPin.click();
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    await repoSearch.press("Escape");
    await searchResults.waitFor({ state: "hidden" });
    await repoSearch.click();
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    assert.equal(await repoSearch.inputValue(), "");
    assert.equal(await searchResults.locator(".ghrc-repository").count(), 1);
    assert.equal(await widget.locator(".ghrc-owner-column").count(), 1);
    await repoSearch.press("Escape");
    await searchResults.waitFor({ state: "hidden" });
    await control.evaluate(async () => {
      await chrome.storage.local.set({ ownerOrder: ["octo", "external"] });
    });
    const externalColumn = widget.locator('.ghrc-owner-column[aria-label="external repositories"]');
    await externalColumn.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    await repoSearch.click();
    await searchResults.waitFor({ state: "hidden" });
    await repoSearch.fill("external/project");
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    await repoSearch.press("Escape");

    // Removing a column returns its saved pins to empty search, including
    // when search is already focused and the dashboard is rebuilt.
    await repoSearch.click();
    await control.evaluate(() => chrome.storage.local.set({ ownerOrder: ["octo"] }));
    await externalColumn.waitFor({ state: "detached" });
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    assert.equal(await repoSearch.inputValue(), "");
    await repoSearch.press("Escape");
    await searchResults.waitFor({ state: "hidden" });

    // The configured shortcut has the same behavior as a mouse click.
    await control.evaluate(() => chrome.storage.local.set({
      repositorySearchShortcut: { key: "k", ctrl: true, shift: true },
    }));
    await widget.locator(".ghrc-search kbd").filter({ hasText: "Ctrl+Shift+K" }).waitFor();
    await page.keyboard.press("Control+Shift+K");
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    assert.equal(await repoSearch.inputValue(), "");
    assert.equal(await repoSearch.evaluate(input => input === document.activeElement), true);

    // A real mouse click must reach the repository link, not be swallowed by
    // empty-search dismissal. Prevent navigation only after observing the click.
    const externalLink = searchResults.locator('a.ghrc-repository-link[href="https://github.com/external/project"]');
    await externalLink.evaluate(link => link.addEventListener("click", event => {
      event.preventDefault();
      link.dataset.testClicked = "true";
    }, { once: true }));
    await externalLink.click();
    assert.equal(await externalLink.getAttribute("data-test-clicked"), "true");
    assert.equal(await searchResults.isVisible(), true);

    // Unpinning the last result hides the empty list but keeps search usable.
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).click();
    await searchResults.waitFor({ state: "hidden" });
    await page.waitForFunction(() => {
      const input = document.querySelector(".ghrc-search input");
      return input && document.activeElement === input;
    });
    assert.deepEqual(await control.evaluate(async () => (await chrome.storage.local.get("pinnedRepositories")).pinnedRepositories), []);
    await repoSearch.fill("external/project");
    await externalPin.click();
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    await repoSearch.press("Escape");

    // Pins from multiple owners are grouped in saved order; each owner keeps
    // its own pin order. Duplicate interaction/custom results are collapsed.
    await control.evaluate(() => chrome.storage.local.set({
      pinnedRepositories: ["another/second", "external/other", "external/project", "missing/gone"],
      enableCustomRepositorySearch: true,
      customRepositorySearchOverrides: [{
        name: "project", fullName: "EXTERNAL/PROJECT", url: "https://github.com/external/project",
        owner: { login: "external", type: "Organization" },
      }],
    }));
    await widget.locator(".ghrc-search-override-toggle").waitFor();
    await repoSearch.click();
    await searchResults.getByRole("button", { name: "Unpin missing/gone", exact: true }).waitFor();
    await searchResults.locator(".ghrc-search-category").last().waitFor();
    assert.deepEqual(await searchResults.locator(".ghrc-search-category").evaluateAll(categories =>
      categories.map(category => category.querySelector(".ghrc-search-category-heading").textContent)), ["another", "external", "missing"]);
    assert.deepEqual(await searchResults.locator(".ghrc-repository-name").allTextContents(),
      ["another/second", "external/other", "external/project", "missing/gone"]);
    assert.equal(await searchResults.locator('a.ghrc-repository-link[href="https://github.com/missing/gone"]').count(), 1);
    await repoSearch.fill("external/project");
    assert.deepEqual(await searchResults.locator(".ghrc-repository-name").allTextContents(), ["external/project"]);
    await repoSearch.press("Escape");
    const customToggle = widget.getByRole("button", {
      name: "Add or remove a custom GitHub repository search override",
    });
    const overrideForm = widget.locator(".ghrc-search-override-form");
    const overrideInput = overrideForm.getByRole("textbox");
    const viewport = page.viewportSize();
    for (const width of [1280, 900, 600, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await repoSearch.fill("external/project");
      await searchResults.getByText("external/project", { exact: true }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const [field, resultsBox, dashboard, plus] = await widget.evaluate(root =>
        [".ghrc-search input", ".ghrc-search-results", null, ".ghrc-search-override-toggle"].map(selector =>
          (selector ? root.querySelector(selector) : root).getBoundingClientRect().toJSON()));
      assert.ok(Math.abs(field.x - resultsBox.x) < 0.5, `results left at ${width}px`);
      assert.ok(Math.abs(field.width - resultsBox.width) < 0.5, `results width at ${width}px`);
      assert.ok(Math.abs(field.x + field.width / 2 - dashboard.x - dashboard.width / 2) < 0.5,
        `input center at ${width}px`);
      assert.ok(plus.x >= field.x + field.width && plus.x + plus.width <= width && plus.width >= 24, JSON.stringify({width, field, plus}));
      assert.equal(await customToggle.textContent(), "+");
      assert.equal(await customToggle.evaluate(button => getComputedStyle(button).borderTopWidth), "0px");
      assert.equal(await customToggle.evaluate(button => getComputedStyle(button).outlineStyle), "none");
      await repoSearch.press("Tab");
      assert.equal(await customToggle.evaluate(button => button === document.activeElement), true);
      assert.equal(await customToggle.evaluate(button => getComputedStyle(button).outlineWidth), "2px");
      await customToggle.press("Enter");
      await overrideForm.waitFor();
      await searchResults.waitFor({ state: "hidden" });
      assert.equal(await customToggle.getAttribute("aria-expanded"), "true");
      assert.equal(await overrideInput.inputValue(), "external/project");
      assert.equal(await overrideInput.evaluate(input => input === document.activeElement), true);
      const [panel, openField] = await widget.evaluate(root =>
        [".ghrc-search-override-form", ".ghrc-search input"].map(selector =>
          root.querySelector(selector).getBoundingClientRect().toJSON()));
      assert.ok(Math.abs(panel.x - openField.x) < 0.5 && Math.abs(panel.width - openField.width) < 0.5, JSON.stringify({width, panel, field, openField}));
      assert.match(await overrideForm.evaluate(panel => getComputedStyle(panel).backgroundColor), /^rgb\(/);
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      assert.equal(await overrideForm.evaluate(panel => getComputedStyle(panel).backgroundColor), "rgb(13, 17, 23)");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      await overrideInput.fill("different/repository");
      await overrideInput.press("Escape");
      await overrideForm.waitFor({ state: "hidden" });
      await searchResults.getByText("external/project", { exact: true }).waitFor();
      assert.equal(await repoSearch.inputValue(), "external/project");
      assert.equal(await repoSearch.evaluate(input => input === document.activeElement), true);
    }
    await page.setViewportSize(viewport || { width: 1280, height: 720 });
    await customToggle.click();
    await overrideInput.fill("local/unfinished");
    // An async refresh may rebuild the search shell, but cannot expose results
    // below a still-open form or overwrite the intentionally typed query.
    await control.evaluate(() => chrome.storage.local.set({
      customRepositorySearchOverrides: [{
        name: "project", fullName: "external/project", url: "https://github.com/external/project",
        owner: { login: "external", type: "Organization" },
      }, {
        name: "sample", fullName: "local/sample", url: "https://github.com/local/sample",
        owner: { login: "local", type: "User" },
      }],
    }));
    await overrideForm.getByText("local/sample", { exact: true }).waitFor();
    assert.equal(await overrideInput.inputValue(), "local/unfinished");
    assert.equal(await searchResults.isVisible(), false);
    await overrideForm.getByRole("button", { name: "Cancel" }).click();
    await searchResults.getByText("external/project", { exact: true }).waitFor();
    assert.equal(await repoSearch.inputValue(), "external/project");
    await repoSearch.press("Escape");
    await customToggle.click();
    await overrideInput.fill("example-org/*");
    await overrideForm.getByRole("button", { name: "Add to search" }).click();
    await overrideForm.getByText("example-org · 2 repos", { exact: true }).waitFor();
    await overrideForm.getByText("Indexed 2 public repositories from example-org.", { exact: true }).waitFor();
    await overrideForm.getByRole("button", { name: "Cancel" }).click();
    await repoSearch.fill("example-org/second");
    await searchResults.getByText("example-org/second", { exact: true }).waitFor();
    assert.equal(await widget.locator('.ghrc-owner-column[aria-label="example-org repositories"]').count(), 0);
    await control.evaluate(() => chrome.storage.local.set({ fixtureOrgRevision: 2 }));
    await customToggle.click();
    await overrideForm.getByRole("button", { name: "Refresh example-org organization repositories" }).click();
    await control.waitForFunction(async () => {
      const { customRepositorySearchOrganizations } = await chrome.storage.local.get("customRepositorySearchOrganizations");
      return customRepositorySearchOrganizations[0].repositories.some(repo => repo.name === "refreshed");
    });
    await overrideForm.getByRole("button", { name: "Cancel" }).click();
    await repoSearch.fill("example-org/refreshed");
    await searchResults.getByText("example-org/refreshed", { exact: true }).waitFor();
    await customToggle.click();
    await overrideForm.getByRole("button", { name: "Remove example-org organization from search" }).click();
    await overrideForm.getByText("example-org · 2 repos", { exact: true }).waitFor({ state: "detached" });
    await overrideForm.getByText("local/sample", { exact: true }).waitFor();
    await overrideForm.getByRole("button", { name: "Cancel" }).click();
    await repoSearch.fill("example-org/refreshed");
    assert.equal(await searchResults.getByText("example-org/refreshed", { exact: true }).count(), 0);
    await repoSearch.press("Escape");
    // Simulate missing metadata after a refresh, without removing the saved pin.
    await control.evaluate(() => chrome.storage.local.set({
      fixtureMetadataUnavailable: true, enableCustomRepositorySearch: false,
    }));
    await widget.locator(".ghrc-search-override-toggle").waitFor({ state: "detached" });
    await repoSearch.click();
    await searchResults.getByRole("button", { name: "Unpin external/project", exact: true }).waitFor();
    assert.equal(await externalLink.getAttribute("href"), "https://github.com/external/project");
    await repoSearch.press("Escape");

    // A page reload must not discard the saved external pins.
    releaseStalledResponses();
    await page.reload({ waitUntil: "domcontentloaded" });
    await widget.locator(".ghrc-columns .ghrc-repository").waitFor();
    await repoSearch.click();
    await searchResults.getByRole("button", { name: "Unpin missing/gone", exact: true }).waitFor();
    assert.deepEqual(await searchResults.locator(".ghrc-repository-name").allTextContents(),
      ["another/second", "external/other", "external/project", "missing/gone"]);
    await repoSearch.press("Escape");
    assert.deepEqual(errors, []);

    await page.route("https://wooten.link/", route => route.fulfill({ body: "WootenLink" }));
    await Promise.all([
      page.waitForURL("https://wooten.link/"),
      markLink.click(),
    ]);

    // Restart Chromium with the same extension and profile, but a fresh
    // worker and page. The pin list must come from persistent storage.
    releaseStalledResponses();
    await context.close();
    context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
      executablePath: process.env.BROWSER_EXECUTABLE || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    context.setDefaultTimeout(10000);
    context.setDefaultNavigationTimeout(10000);
    // The release flag is persisted with the pins. Reopen the control page
    // at the same extension origin without evaluating the restarted worker.
    const restartedControl = await openControlPage();

    const restartedPage = await context.newPage();
    await restartedPage.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "domcontentloaded" });
    const restartedWidget = restartedPage.locator("#github-repositories-for-chatgpt");
    await restartedWidget.locator(".ghrc-columns .ghrc-repository").waitFor();
    await restartedWidget.locator(".ghrc-search input").click();
    const restartedResults = restartedWidget.locator(".ghrc-search-results");
    await restartedResults.getByRole("button", { name: "Unpin missing/gone", exact: true }).waitFor();
    assert.deepEqual(await restartedResults.locator(".ghrc-repository-name").allTextContents(),
      ["another/second", "external/other", "external/project", "missing/gone"]);

    await restartedControl.evaluate(() => chrome.storage.local.set({ hideRepositoryDashboard: true, showRepositorySearch: true }));
    await restartedWidget.locator(".ghrc-search input").waitFor();
    await restartedPage.waitForFunction(() => {
      const widget = document.querySelector("#github-repositories-for-chatgpt");
      return widget?.hasAttribute("data-ghrc-search-only")
        && !document.querySelector(".ghrc-columns, .ghrc-dashboard-footer, #ghrc-pinned-issues, #ghrc-highlighted-pages");
    }, undefined, { timeout: 10000 }).catch(async error => {
      const state = await restartedPage.evaluate(() => ({
        widget: document.querySelector("#github-repositories-for-chatgpt")?.outerHTML.slice(0, 1200) || null,
        columns: Boolean(document.querySelector(".ghrc-columns")),
        dashboardFooter: Boolean(document.querySelector(".ghrc-dashboard-footer")),
        pinnedIssues: Boolean(document.querySelector("#ghrc-pinned-issues")),
        highlightedPages: Boolean(document.querySelector("#ghrc-highlighted-pages")),
      }));
      throw new Error(`Search-only dashboard did not settle: ${JSON.stringify(state)}; ${error.message}`);
    });
    await restartedWidget.locator(".ghrc-search input").fill("external/project");
    await restartedWidget.locator(".ghrc-search-results").getByText("external/project", { exact: true }).waitFor();
    await restartedControl.evaluate(() => chrome.storage.local.set({ showRepositorySearch: false }));
    await restartedWidget.waitFor({ state: "detached" });
    await restartedControl.evaluate(() => chrome.storage.local.set({ hideRepositoryDashboard: false, showRepositorySearch: true }));
    await restartedWidget.locator(".ghrc-columns .ghrc-repository").waitFor();

    // A genuinely missing composer may not leave an orphan panel forever.
    const persistentGap = await restartedPage.evaluate(async () => {
      const form = document.querySelector("#prompt-textarea").closest("form");
      const parent = form.parentElement;
      const widget = document.querySelector("#github-repositories-for-chatgpt");
      const started = performance.now();
      form.remove();
      const removedAfter = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          observer.disconnect();
          reject(new Error("The dashboard did not leave after the composer swap grace"));
        }, 2500);
        const observer = new MutationObserver(() => {
          if (widget.isConnected) return;
          clearTimeout(timeout);
          observer.disconnect();
          resolve(performance.now() - started);
        });
        observer.observe(parent, { childList: true });
      });
      parent.prepend(form);
      return removedAfter;
    });
    assert.ok(persistentGap >= 1400 && persistentGap < 2500, String(persistentGap));
    await restartedWidget.locator(".ghrc-columns .ghrc-repository").waitFor();

    // Leaving the homepage is not a composer swap. Remove the dashboard on
    // that route change instead of keeping it for the full grace period.
    await restartedPage.evaluate(() => {
      document.querySelector("#prompt-textarea").closest("form").remove();
      history.pushState(null, "", "/c/fixture-conversation");
      window.dispatchEvent(new Event("ghrc:route-change"));
    });
    await restartedWidget.waitFor({ state: "detached", timeout: 750 });
  } finally {
    releaseStalledResponses();
    t.signal.removeEventListener("abort", abort);
    for (const timer of markupTimers) clearTimeout(timer);
    // Close the listener and destroy any remaining active sockets before
    // waiting for Chromium; a deliberately stalled response must not hang CI.
    const serverClosed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    try {
      await context?.close();
    } finally {
      await serverClosed;
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
});
