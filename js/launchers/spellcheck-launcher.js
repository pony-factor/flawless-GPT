(() => {
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;
  const LAUNCHER_ID = "ghrc-spellcheck-gpt-launcher";
  const HOST_ATTR = "data-ghrc-spellcheck-launcher-host";
  const ENABLED_KEY = "showSpellcheckGptLauncher";
  const IMAGE_KEY = "spellcheckLauncherImage";
  const MAX_IMAGE_LENGTH = Math.ceil((1024 * 1024) / 3) * 4 + 64;
  const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
  const LEGACY_ICON_KEY = "spellcheckGptCanonicalIcon";
  const PLUGIN_NAME = "Spellcheck Only";
  const PLUGIN_PATH = "app://plugin_43d792ea86848191ab2ffc62c8fcd3c7";
  const ICON_PATH = "artwork/spellcheck-only.jpg";
  const MENTION_RETRY_MS = 100;
  const MENTION_TIMEOUT_MS = 5_000;
  const SUBMIT_RETRY_MS = 100;
  const SUBMIT_TIMEOUT_MS = 5_000;

  let enabled = false;
  let iconSource = chrome.runtime.getURL(ICON_PATH);

  function setIconSource(value) {
    iconSource = typeof value === "string" && value.length <= MAX_IMAGE_LENGTH && IMAGE_DATA_URL.test(value)
      ? value : chrome.runtime.getURL(ICON_PATH);
    const image = document.getElementById(LAUNCHER_ID)?.querySelector("img");
    if (image && image.src !== iconSource) image.src = iconSource;
  }
  let mountScheduled = false;
  let launchStarted = false;

  function isHomePage() {
    return location.pathname === "/";
  }

  function findComposerInput() {
    return document.querySelector('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
  }

  function findComposer() {
    const prompt = findComposerInput();
    if (!prompt) return null;
    return prompt.closest("form") || prompt.closest('[data-type="unified-composer"]');
  }

  // Stay scoped to the active composer; ChatGPT may show other plus buttons
  // in menus, sidebars, and inline editors.
  function findComposerPlusButton(composer) {
    const host = composer?.closest?.("form") || composer?.closest?.('[data-type="unified-composer"]');
    return host?.querySelector([
      'button[data-testid="composer-plus-btn"]',
      'button[data-testid="composer-plus-button"]',
      'button[data-testid="composer-attachment-button"]',
      'button[aria-label="Add files and more" i]',
      'button[aria-label^="Add photos" i]',
      'button[aria-label^="Add files" i]',
      'button[aria-label^="Attach files" i]',
    ].join(", ")) || null;
  }

  function isVisible(node) {
    return Boolean(node?.isConnected !== false && node?.getClientRects?.().length);
  }

  function actionLabels(node) {
    return [
      node?.getAttribute?.("aria-label"),
      node?.getAttribute?.("title"),
      node?.getAttribute?.("app-mention-display-name"),
      node?.getAttribute?.("app-mention-name"),
      // Suggestion titles and descriptions are adjacent spans without whitespace.
      node?.querySelector?.('[data-menu-row-content] .truncate.shrink-0')?.textContent,
      node?.textContent,
    ].filter(Boolean).map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean);
  }

  function pluginLabelMatches(node) {
    const wanted = PLUGIN_NAME.toLowerCase();
    return actionLabels(node).some((label) => {
      const normalized = label.toLowerCase();
      return normalized === wanted || normalized.startsWith(`${wanted} `);
    });
  }

  function findPluginMention(composer) {
    // ChatGPT can render the selected app as a composer-level chip, rather
    // than an inline ProseMirror node. Search the enclosing composer as well.
    const scope = composer?.closest?.("form")
      || composer?.closest?.('[data-type="unified-composer"]')
      || composer;
    const inline = [...(composer?.querySelectorAll?.("[app-mention-path]") || [])];
    const outer = scope === composer ? [] : [...(scope?.querySelectorAll?.("[app-mention-path], [app-mention-display-name]") || [])];
    return [...inline, ...outer].find((node) => {
      const path = node.getAttribute?.("app-mention-path") || "";
      return (!path || /^app:\/\//.test(path)) && pluginLabelMatches(node);
    }) || null;
  }

  function findPluginSuggestion() {
    const surfaces = [...document.querySelectorAll([
      "[data-mention-list-scroll-area]",
      '[role="listbox"]',
    ].join(", "))].filter((surface) => isVisible(surface) && !surface.closest?.("[inert]"));

    for (const surface of surfaces) {
      const actions = surface.querySelectorAll([
        "button",
        '[role="option"]',
        '[role="menuitem"]',
        '[data-list-navigation-item="true"]',
      ].join(", "));
      const match = [...actions].find((candidate) => isVisible(candidate) && pluginLabelMatches(candidate));
      if (match) return match;
    }
    return null;
  }

  function pause(ms = MENTION_RETRY_MS) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function waitUntil(test, timeout = MENTION_TIMEOUT_MS) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && isHomePage()) {
      const value = test();
      if (value) return value;
      await pause();
    }
    return null;
  }

  function replaceTextControlValue(control, text) {
    const prototype = control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) return false;

    setter.call(control, text);
    control.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text,
    }));
    return control.value === text;
  }

  function composerText(composer) {
    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      return composer.value;
    }
    const paragraphs = [...(composer.children || [])];
    if (paragraphs.length && paragraphs.every((node) => node.tagName === "P")) {
      const readNode = (node) => {
        if (node.nodeType === 3) return node.nodeValue || "";
        if (node.nodeName === "BR") {
          return node.classList.contains("ProseMirror-trailingBreak") ? "" : "\n";
        }
        return [...node.childNodes].map(readNode).join("");
      };
      return paragraphs.map(readNode).join("\n");
    }
    return composer.innerText || composer.textContent || "";
  }

  function normalizeComposerText(value) {
    return value.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  }

  function spellcheckDraftMatches(composer, text) {
    const prompt = normalizeComposerText(text);
    const draft = normalizeComposerText(composerText(composer));
    return Boolean(findPluginMention(composer) && prompt && draft.endsWith(prompt));
  }

  async function replaceComposerText(composer, text) {
    composer.focus({ preventScroll: true });

    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      return replaceTextControlValue(composer, text);
    }
    if (!composer.isContentEditable) return false;

    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("insertText", false, text);
    await pause(50);
    return normalizeComposerText(composerText(composer)) === normalizeComposerText(text);
  }

  async function pasteSpellcheckMention(input) {
    if (!input.isContentEditable) return false;
    input.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(input);
    selection.removeAllRanges();
    selection.addRange(range);
    // Allow the editor to synchronize its selection before handling the paste.
    await pause(50);
    if (!input.isConnected || !input.contains(selection.anchorNode)) return false;
    const transfer = new DataTransfer();
    transfer.setData("text/plain", `${PLUGIN_NAME} `);
    transfer.setData("text/html", `<p><span app-mention-name="spellcheck-only" app-mention-display-name="${PLUGIN_NAME}" app-mention-path="${PLUGIN_PATH}" app-mention-icon="${chrome.runtime.getURL(ICON_PATH)}" data-prompt-link-href="${PLUGIN_PATH}" data-prompt-link-label="$spellcheck-only" contenteditable="false">${PLUGIN_NAME}</span> </p>`);
    input.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }));
    return Boolean(await waitUntil(() => findPluginMention(findComposerInput()), 1000));
  }

  async function activateSpellcheckPlugin(composer) {
    if (findPluginMention(composer) || await pasteSpellcheckMention(composer)) return true;

    // Fall back to the app picker if the editor did not accept the mention.
    composer = findComposerInput();
    if (!composer) return false;
    if (!await replaceComposerText(composer, "@")) return false;

    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("insertText", false, PLUGIN_NAME);

    const pluginAction = await waitUntil(findPluginSuggestion);
    if (!pluginAction) return false;
    pluginAction.click();

    // App activation may remount the contenteditable editor.
    return Boolean(await waitUntil(() => findPluginMention(findComposerInput() || composer)));
  }

  async function appendSpellcheckText(composer, text) {
    const mention = findPluginMention(composer);
    if (!text.trim() || !mention) return false;

    // A selected app chip outside the editor should not be typed into.
    // Fill the now-empty editor normally, without replacing the app chip.
    const inlineMention = [...(composer.querySelectorAll?.("[app-mention-path]") || [])].includes(mention);
    if (!inlineMention) {
      if (!await replaceComposerText(composer, text)) return false;
      return spellcheckDraftMatches(composer, text);
    }

    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);

    // insertText triggers the editor's normal input pipeline while preserving
    // the inline app mention. A separate paragraph is a fallback for editors
    // that reject a newline after an uneditable mention node.
    document.execCommand("insertText", false, `\n${text}`);
    await pause(50);
    if (spellcheckDraftMatches(composer, text)) return true;
    if (composerText(composer).includes(text)) return false;
    document.execCommand("insertParagraph", false);
    document.execCommand("insertText", false, text);
    await pause(50);
    return spellcheckDraftMatches(composer, text);
  }

  function findSendButton(composer) {
    // Clipboard/queue controls also start with "Send" but replace the draft,
    // discarding the plugin mention. Only submit through a native control.
    const isNativeSend = (button) => (
      isVisible(button)
      && !button.id?.startsWith("ghrc-")
      && !/ghrc-/.test(button.className || "")
      && !/stop|voice|dictat|speech|search/i.test(button.getAttribute("aria-label") || "")
      && !/stop|voice|dictat|speech/i.test(button.getAttribute("data-testid") || "")
    );
    const selectors = [
      'button[data-testid="composer-submit-button"]',
      'button[data-testid="send-button"]',
      'button[aria-label^="Send" i]',
      'button#composer-submit-button:not([data-testid="stop-button"]):not([aria-label*="Stop" i]):not([aria-label*="voice" i])',
    ];
    for (let container = composer.parentElement; container; container = container.parentElement) {
      for (const selector of selectors) {
        const button = [...container.querySelectorAll(selector)].find(isNativeSend);
        if (button) return button;
      }
      if (container.matches("main, body")) break;
    }
    const form = composer.closest("form");
    return [...(form?.querySelectorAll('button[type="submit"]') || [])].find(isNativeSend) || null;
  }

  async function submitWhenReady(composer, text, deadline, shortcutAttempted = false) {
    const currentComposer = findComposerInput();
    if (
      Date.now() >= deadline
      || !isHomePage()
      || !currentComposer?.isConnected
      || !spellcheckDraftMatches(currentComposer, text)
    ) return;

    const sendButton = findSendButton(currentComposer);
    if (sendButton && !sendButton.disabled && sendButton.getAttribute("aria-disabled") !== "true") {
      const policy = globalThis.__ghrcReasoningPolicy;
      if (policy) {
        if (!await policy.prepareHigh(currentComposer) || !isHomePage()
          || currentComposer !== findComposerInput() || !spellcheckDraftMatches(currentComposer, text)
          || sendButton !== findSendButton(currentComposer)) return;
        policy.clickHigh(sendButton);
      } else sendButton.click();
      return;
    }
    if (!sendButton && !shortcutAttempted) {
      currentComposer.focus({ preventScroll: true });
      for (const type of ["keydown", "keyup"]) {
        currentComposer.dispatchEvent(new KeyboardEvent(type, {
          key: "Enter", code: "Enter", keyCode: 13, which: 13,
          bubbles: true, cancelable: true,
        }));
      }
      window.setTimeout(() => submitWhenReady(composer, text, deadline, true), 500);
      return;
    }
    window.setTimeout(() => submitWhenReady(composer, text, deadline, shortcutAttempted), SUBMIT_RETRY_MS);
  }

  async function runSpellcheckText(text) {
    if (launchStarted || !isHomePage() || !text?.trim()) return false;
    launchStarted = true;
    try {
      const composer = await waitUntil(findComposerInput);
      if (!composer || !await activateSpellcheckPlugin(composer)) {
        console.warn("Spellcheck Only plugin could not be resolved through the app mention service.");
        return false;
      }
      const activeComposer = findComposerInput();
      if (!activeComposer || !await appendSpellcheckText(activeComposer, text)) {
        console.warn("Spellcheck Only: app selected but text could not be inserted.");
        return false;
      }
      const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
      window.setTimeout(() => submitWhenReady(activeComposer, text, deadline), SUBMIT_RETRY_MS);
      return true;
    } finally {
      launchStarted = false;
    }
  }

  // The temporary Deep Research split uses the exact same verified app launcher,
  // without reading or changing the user's clipboard.
  globalThis.__ghrcSpellcheckAutomation = { runText: runSpellcheckText };

  async function launchSpellcheck() {
    try {
      const text = await navigator.clipboard.readText();
      await runSpellcheckText(text);
    } catch (error) {
      console.warn("Spellcheck Only could not read the system clipboard:", error);
    }
  }

  function removeLauncher() {
    document.getElementById(LAUNCHER_ID)?.remove();
    document.querySelectorAll(`[${HOST_ATTR}]`).forEach((host) => {
      host.removeAttribute(HOST_ATTR);
    });
  }

  function createLauncher() {
    const button = document.createElement("button");
    button.id = LAUNCHER_ID;
    button.type = "button";
    button.title = `Run ${PLUGIN_NAME}`;
    button.setAttribute("aria-label", `Run ${PLUGIN_NAME} plugin`);

    const image = document.createElement("img");
    image.src = iconSource;
    image.addEventListener("error", () => {
      const fallback = chrome.runtime.getURL(ICON_PATH);
      if (image.src !== fallback) image.src = fallback;
    });
    image.alt = "";
    image.setAttribute("aria-hidden", "true");
    button.append(image);

    button.addEventListener("click", () => {
      void launchSpellcheck();
    });

    return button;
  }

  function mountLauncher() {
    if (!context.active()) return;

    if (!enabled || !isHomePage()) {
      removeLauncher();
      return;
    }

    const composer = findComposer();
    if (!composer) return;

    const plus = window.matchMedia?.("(max-width: 700px)")?.matches
      ? findComposerPlusButton(findComposerInput()) : null;
    let launcher = document.getElementById(LAUNCHER_ID);
    if (!launcher) launcher = createLauncher();

    launcher.toggleAttribute("data-ghrc-inline-before-plus", Boolean(plus));
    if (plus) {
      // Place the controls on the actual native toolbar, ahead of +.
      // Moving the existing node preserves its click handler across resizes.
      if (launcher.parentElement !== plus.parentElement || launcher.nextElementSibling !== plus) {
        plus.before(launcher);
      }
    } else if (launcher.parentElement !== composer) {
      composer.append(launcher);
    }
    composer.setAttribute(HOST_ATTR, "true");
  }

  function scheduleMount() {
    if (!context.active()) return;
    if (mountScheduled) return;
    mountScheduled = true;
    requestAnimationFrame(() => {
      mountScheduled = false;
      mountLauncher();
    });
  }

  async function loadSettings() {
    const settings = await chrome.storage.local.get({ [ENABLED_KEY]: false, [IMAGE_KEY]: null });
    if (!context.active()) return;
    enabled = Boolean(settings[ENABLED_KEY]);
    setIconSource(settings[IMAGE_KEY]);
    await chrome.storage.local.remove(LEGACY_ICON_KEY);
    scheduleMount();
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[IMAGE_KEY]) setIconSource(changes[IMAGE_KEY].newValue);
    if (changes[ENABLED_KEY]) {
      enabled = Boolean(changes[ENABLED_KEY].newValue);
      scheduleMount();
    }
  });


  async function prepareSplitSpellcheck() {
    const result = await chrome.runtime.sendMessage({ type: "research-spellcheck-pending" });
    if (!result?.pending || !isHomePage()) return;
    const input = await waitUntil(() => {
      const editor = findComposerInput();
      return isVisible(editor) ? editor : null;
    }, 20_000);
    if (!input || !context.active()) return;
    const activated = await activateSpellcheckPlugin(input);
    if (activated) {
      await chrome.runtime.sendMessage({ type: "research-spellcheck-ready" });
    } else {
      console.warn("Spellcheck Only was opened, but ChatGPT did not expose the plugin suggestion.");
    }
  }

  void context.run(loadSettings);
  void context.run(prepareSplitSpellcheck);
  const observer = new MutationObserver(scheduleMount);
  const narrowViewport = window.matchMedia?.("(max-width: 700px)");
  narrowViewport?.addEventListener("change", scheduleMount);
  context.onStop(() => {
    narrowViewport?.removeEventListener("change", scheduleMount);
    observer.disconnect();
    removeLauncher();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
