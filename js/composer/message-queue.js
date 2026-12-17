(() => {
  "use strict";

  const STORAGE_KEY = "queuedChatMessages";
  const PAUSED_STORAGE_KEY = "queuedChatMessagesPaused";
  const QUEUE_BUTTON_SETTING_KEY = "showMessageQueueButton";
  const QUEUE_MAX_HEIGHT_SETTING_KEY = "messageQueueMaxHeightPercent";
  const DEFAULT_QUEUE_MAX_HEIGHT_PERCENT = 60;
  const PANEL_ID = "ghrc-message-queue";
  const QUEUE_BUTTON_ID = "ghrc-message-queue-button";
  const INTERRUPT_BUTTON_ID = "ghrc-message-interrupt-button";
  const COMPLETE_SETTLE_MS = 1_500;
  const PUMP_INTERVAL_MS = 250;
  const SUBMIT_TIMEOUT_MS = 5_000;
  const SAVE_DEBOUNCE_MS = 180;
  const SEARCH_UNIT_SELECTOR = "[data-content-search-unit-key], [data-chatgpt-search-unit-key]";
  const GENERATED_IMAGE_SELECTOR = '[data-testid="generated-image-gallery"]';

  const pageSessionId = globalThis.crypto?.randomUUID?.()
    || `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let activeKey = conversationKey();
  let queue = [];
  let stateLoaded = false;
  let routeSyncRunning = false;
  let lastHref = location.href;
  let mountScheduled = false;
  let pumpScheduleHandle = null;
  let completionCandidateSince = null;
  let completionCandidateUser = null;
  let completionCandidateAssistant = null;
  let sendingItemId = null;
  let saveTimer = null;
  let interruptRunning = false;
  let enqueueRunning = false;
  let queuePaused = false;
  let showQueueButton = false;
  let queueMaxHeightPercent = DEFAULT_QUEUE_MAX_HEIGHT_PERCENT;
  let persistPending = Promise.resolve();
  const pendingQueueStorageWrites = new Set();
  let queueStateRequest = null;
  let enterPending = 0;
  let enterChain = Promise.resolve();
  const pendingEnterTexts = new Set();
  let nativeSubmission = null;
  let nativeDraft = null;
  let enterDraft = null;
  const capturedFiles = new Map();
  const pastedImageFiles = new WeakMap();
  let pendingImagePaste = null;
  const IMAGE_PASTE_PREVIEW_MS = 2_000;
  const CAPTURED_FILE_SWEEP_MS = 30_000;
  let capturedFilesSweepTimer = null;

  // ChatGPT sometimes mounts the upload input in a portal outside the form.
  // Prefer the composer's own input; use an orphaned input only if unambiguous.
  function findAttachmentInput(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    const ownInput = form?.querySelector('input[type="file"]');
    if (ownInput) return ownInput;
    if (!form) return null;
    const outsideInputs = [...document.querySelectorAll('input[type="file"]')]
      .filter(input => !input.closest("form"));
    return outsideInputs.length === 1 ? outsideInputs[0] : null;
  }

  const ATTACHMENT_CARD_SELECTOR = '[data-filename], [data-file-name], .group\\/composer-attachment';

  function attachmentCard(button) {
    return button.closest(ATTACHMENT_CARD_SELECTOR) || button.parentElement;
  }

  function bindPastedImage(form, buttons) {
    const paste = pendingImagePaste;
    if (!paste) return;
    if (paste.form !== form || paste.key !== conversationKey() || Date.now() > paste.deadline) {
      pendingImagePaste = null;
      return;
    }
    const cards = new Set(buttons.map(attachmentCard));
    if (cards.size <= paste.cards.size) return;
    if (cards.size !== paste.cards.size + 1 || [...paste.cards].some(card => !cards.has(card))) {
      pendingImagePaste = null;
      return;
    }
    const [added] = [...cards].filter(card => !paste.cards.has(card));
    // Clipboard images can share a filename, while their native previews may
    // only say "Image". Match the single new preview to this paste event.
    if (!added?.querySelector("img")) return;
    pastedImageFiles.set(added, paste.file);
    pendingImagePaste = null;
  }

  function capturedFileForButton(button) {
    const card = attachmentCard(button);
    if (!card) return null;
    const pastedImage = pastedImageFiles.get(card);
    if (pastedImage) return pastedImage;
    const labels = [button.getAttribute("aria-label") || "", card.textContent || ""];
    for (const node of [card, ...card.querySelectorAll('[title], [data-filename], [data-file-name], img')]) {
      labels.push(node.getAttribute("title") || "", node.getAttribute("data-filename") || "",
        node.getAttribute("data-file-name") || "", node.getAttribute("alt") || "");
    }
    // Ambiguous filenames must not result in the wrong file being sent.
    const matches = [...capturedFiles.values()].filter(file =>
      labels.some(label => label.includes(file.name)));
    return matches.length === 1 ? matches[0] : null;
  }

  // ChatGPT may keep an app selection in a chip outside its text editor.
  function standaloneAppMentions(composer) {
    const form = findComposerForm(composer);
    if (!form || !composer) return [];
    return [...form.querySelectorAll("[app-mention-path]")].filter(node => !composer.contains(node))
      .flatMap(node => {
        const label = (node.getAttribute("app-mention-display-name") || node.textContent || "").trim();
        const path = node.getAttribute("app-mention-path") || "";
        if (!label || !/^app:\/\//.test(path)) return [];
        const attributes = Object.fromEntries(MENTION_ATTRIBUTES
          .filter(name => node.hasAttribute(name)).map(name => [name, node.getAttribute(name)]));
        // Use only a native removal control; otherwise pause instead of
        // mutating ChatGPT's React state or losing the selected plugin.
        const remove = node.querySelector('button[aria-label*="Remove" i], button[aria-label*="Clear" i]')
          || node.parentElement?.querySelector('button[aria-label*="Remove" i], button[aria-label*="Clear" i]');
        return [{ label, attributes, remove }];
      });
  }

  function queuedComposerPayload(text, snapshot) {
    const content = textWithQuote(text, snapshot.quote);
    let prefix = "";
    const mentions = snapshot.state.standaloneMentions.map(app => {
      const start = prefix.length;
      prefix += app.label + " ";
      return { start, end: start + app.label.length, label: app.label, attributes: app.attributes };
    });
    const queuedText = (prefix + content).trimEnd();
    const offset = prefix.length + content.length - text.length;
    mentions.push(...snapshot.mentions.map(mention => ({
      ...mention, start: mention.start + offset, end: mention.end + offset,
    })));
    return { text: queuedText, mentions };
  }

  function composerContext(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    if (!form) return { files: [], selections: [], quote: null, mentions: [], standaloneMentions: [] };
    const standaloneMentions = standaloneAppMentions(composer);
    const attachmentSurface = form.querySelector('[data-composer-attachments], [data-testid="composer-attachments"]');
    const files = [...form.querySelectorAll('button[aria-label*="Remove" i]')]
      .filter(button => {
        const label = button.getAttribute("aria-label") || "";
        return !/selected text|quote|quoted/i.test(label)
          && !standaloneMentions.some(app => app.remove === button)
          && (/file|attachment|image|upload/i.test(label) || attachmentSurface?.contains(button)
            || button.closest(ATTACHMENT_CARD_SELECTOR));
      });
    bindPastedImage(form, files);
    const fileTokens = files.map(capturedFileForButton);
    const quoteRoot = form.querySelector('[data-composer-quote], [data-testid="composer-reply-preview"], [data-testid="composer-quote"], blockquote');
    const quoteButton = quoteRoot?.querySelector("button") || form.querySelector('button[aria-label*="Remove quote" i], button[aria-label*="Remove quoted" i], button[aria-label*="Clear quote" i]');
    const quote = quoteRoot || quoteButton?.closest('[data-composer-quote], blockquote')
      || quoteButton?.parentElement;
    const selections = [...form.querySelectorAll('button[aria-label^="Remove selected text" i]')]
      .map(button => ({
        button,
        root: button.parentElement,
        text: button.parentElement?.querySelector('.whitespace-pre-wrap')?.textContent || "",
      }));
    return { files, fileTokens, selections, quote, quoteButton, mentions: composerMentions(composer), standaloneMentions, unknown: Boolean(attachmentSurface?.childElementCount && !files.length && !quote && !selections.length && !standaloneMentions.length) };
  }

  function hasComposerContext(composer) {
    const state = composerContext(composer);
    return Boolean(state.files.length || state.selections.length || state.quote || state.unknown || state.standaloneMentions.length);
  }

  async function captureComposerContext(composer) {
    const state = composerContext(composer);
    if (state.unknown || state.fileTokens.some(file => !file)
      || new Set(state.fileTokens).size !== state.fileTokens.length) return null;
    const attachments = [];
    for (const file of state.fileTokens) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      attachments.push({ name: file.name, type: file.type, lastModified: file.lastModified, dataUrl });
    }
    const quotedContent = state.quote?.cloneNode(true);
    for (const button of quotedContent?.querySelectorAll("button") || []) button.remove();
    const legacyQuote = (quotedContent?.textContent || "").trim();
    if (state.quote && (!legacyQuote || !state.quoteButton)) return null;
    if (state.selections.some(selection => !selection.text.trim())) return null;
    const quote = [legacyQuote, ...state.selections.map(selection => selection.text.trim())].filter(Boolean).join("\n\n");
    return { attachments, quote, mentions: state.mentions, state };
  }

  async function clearComposerContext(snapshot, composer) {
    // Upload chips may be replaced by React while file bytes are read/saved.
    // Click the current controls only if they still represent this snapshot.
    if (!contextMatches(snapshot.state, composer)) return false;
    const current = composerContext(composer);
    for (const button of [...current.files, current.quoteButton, ...current.selections.map(selection => selection.button),
      ...current.standaloneMentions.map(app => app.remove)].filter(Boolean)) button.click();
    await new Promise(resolve => window.setTimeout(resolve, 80));
    const cleared = !hasComposerContext(composer);
    if (cleared) releaseCapturedSnapshotFiles(capturedFiles, snapshot.state.fileTokens);
    return cleared;
  }

  function contextMatches(snapshot, composer) {
    const current = composerContext(composer);
    return current.quote === snapshot.quote && current.unknown === snapshot.unknown
      && JSON.stringify(current.mentions) === JSON.stringify(snapshot.mentions)
      && JSON.stringify(current.standaloneMentions.map(({ label, attributes }) => ({ label, attributes })))
        === JSON.stringify(snapshot.standaloneMentions.map(({ label, attributes }) => ({ label, attributes })))
      && current.selections.length === snapshot.selections.length
      && current.selections.every((selection, index) => selection.button === snapshot.selections[index].button
        && selection.root === snapshot.selections[index].root && selection.text === snapshot.selections[index].text)
      && current.files.length === snapshot.files.length
      && current.files.every((button, index) => button === snapshot.files[index]
        || (snapshot.fileTokens[index] && current.fileTokens[index] === snapshot.fileTokens[index]));
  }

  async function restoreAttachments(item, composer) {
    const key = activeKey;
    if (!item.attachments?.length) return true;
    const input = findAttachmentInput(composer);
    if (!input) return false;
    const transfer = new DataTransfer();
    for (const attachment of item.attachments) {
      if (typeof attachment?.name !== "string" || typeof attachment.dataUrl !== "string"
        || !/^data:[^,]*;base64,/.test(attachment.dataUrl)) return false;
      const bytes = Uint8Array.from(atob(attachment.dataUrl.slice(attachment.dataUrl.indexOf(",") + 1)), char => char.charCodeAt(0));
      transfer.items.add(new File([bytes], attachment.name, { type: attachment.type, lastModified: attachment.lastModified }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (!context.active() || composer !== findComposerInput() || conversationKey() !== key || activeKey !== key) return false;
      const state = composerContext(composer);
      if (state.files.length === item.attachments.length
        && !findComposerForm(composer)?.querySelector('[role="progressbar"], [aria-busy="true"]')) return true;
      await new Promise(resolve => window.setTimeout(resolve, 80));
    }
    return false;
  }

  const MENTION_ATTRIBUTES = [
    "app-mention-name", "app-mention-display-name", "app-mention-path",
    "app-mention-icon", "app-mention-brand-color",
    "data-prompt-link-href", "data-prompt-link-label",
  ];

  function normalizeMentions(mentions, text) {
    if (!Array.isArray(mentions)) return [];
    let end = 0;
    return mentions.filter(mention => {
      if (!mention || !Number.isInteger(mention.start) || !Number.isInteger(mention.end)
        || mention.start < end || mention.end <= mention.start || mention.end > text.length
        || text.slice(mention.start, mention.end) !== mention.label
        || !/^app:\/\//.test(mention.attributes?.["app-mention-path"] || "")) return false;
      end = mention.end;
      return true;
    }).map(mention => ({
      start: mention.start, end: mention.end, label: mention.label,
      attributes: Object.fromEntries(MENTION_ATTRIBUTES
        .filter(name => typeof mention.attributes[name] === "string")
        .map(name => [name, mention.attributes[name]])),
    }));
  }

  function composerMentions(composer) {
    if (!composer?.querySelector("[app-mention-path]")) return [];
    const clone = composer.cloneNode(true);
    const mentions = [...clone.querySelectorAll("[app-mention-path]")].map((node, index) => {
      const label = composerText(node);
      const marker = `\u0000ghrc-mention-${index}\u0000`;
      const attributes = Object.fromEntries(MENTION_ATTRIBUTES
        .filter(name => node.hasAttribute(name)).map(name => [name, node.getAttribute(name)]));
      node.replaceWith(document.createTextNode(marker));
      return { marker, label, attributes };
    });
    let text = composerText(clone);
    return mentions.map(mention => {
      const start = text.indexOf(mention.marker);
      text = text.replace(mention.marker, mention.label);
      return { start, end: start + mention.label.length, label: mention.label, attributes: mention.attributes };
    });
  }

  function mentionsMatch(composer, mentions) {
    return JSON.stringify(composerMentions(composer)) === JSON.stringify(mentions);
  }

  function moveMentions(mentions, before, after) {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = before.length;
    let newEnd = after.length;
    while (end > start && newEnd > start && before[end - 1] === after[newEnd - 1]) { end--; newEnd--; }
    const delta = after.length - before.length;
    return mentions.flatMap(mention => {
      if (mention.end <= start) return [mention];
      if (mention.start >= end) return [{ ...mention, start: mention.start + delta, end: mention.end + delta }];
      return [];
    });
  }

  function mentionClipboardHtml(text, mentions) {
    const escape = value => value.replace(/[&<>"']/g, char =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    let cursor = 0;
    let html = "";
    for (const mention of mentions) {
      html += escape(text.slice(cursor, mention.start)).replace(/\n/g, "<br>");
      const attributes = MENTION_ATTRIBUTES.filter(name => name in mention.attributes)
        .map(name => `${name}="${escape(mention.attributes[name])}"`).join(" ");
      html += `<span ${attributes} contenteditable="false">${escape(mention.label)}</span>`;
      cursor = mention.end;
    }
    return `<p>${html}${escape(text.slice(cursor)).replace(/\n/g, "<br>")}</p>`;
  }

  function conversationIdFromPath(pathname = location.pathname) {
    return String(pathname || "").match(/\/c\/([^/?#]+)(?:[/?#]|$)/i)?.[1] || "";
  }

  function conversationKey(pathname = location.pathname) {
    const conversationId = conversationIdFromPath(pathname);
    // ChatGPT may paint a local conversation URL before assigning its server ID.
    return conversationId && !/^local-chatgpt(?::|%3a)/i.test(conversationId)
      ? `conversation:${conversationId}` : `new:${pageSessionId}`;
  }

  function normalizedText(value) {
    return typeof value === "string" ? value.replace(/\r\n/g, "\n") : "";
  }

  function textWithQuote(text, quote) {
    if (!quote) return text;
    const quoted = quote.split("\n").map(line => line.trim() ? `> ${line}` : ">").join("\n");
    return text.trim() ? `${quoted}\n\n${text}` : quoted;
  }

  function normalizeQueueItems(items) {
    if (!Array.isArray(items)) return [];

    return items.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const text = normalizedText(item.text);
      const attachments = Array.isArray(item.attachments) ? item.attachments : [];
      const mentions = normalizeMentions(item.mentions, text);
      if (!text.trim() && !attachments.length) return [];
      return [{
        id: typeof item.id === "string" && item.id
          ? item.id
          : `queued-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        text,
        attachments,
        mentions,
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      }];
    });
  }

  function queueCanAdvance(snapshot, settledMs) {
    if (!snapshot?.roleStateKnown) return false;
    if (snapshot.responseActive || !snapshot.composerReady) return false;
    if (snapshot.userTurns > 0 && !snapshot.latestUserAnswered) return false;
    if (snapshot.userTurns > 0 && !snapshot.latestAssistantComplete) return false;
    return settledMs >= COMPLETE_SETTLE_MS;
  }

  function queueSendCanProceed(responseActive, sendReady, steer) {
    return !responseActive || Boolean(steer && sendReady);
  }

  function shouldQueueComposerEnter(event) {
    return Boolean(
      event
      && event.key === "Enter"
      && !event.shiftKey
      && !event.altKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.isComposing
      && event.keyCode !== 229
    );
  }

  function normalizeQueueMaxHeightPercent(value) {
    const parsed = (typeof value === "number" || (typeof value === "string" && value.trim()))
      ? Number(value) : NaN;
    return Number.isFinite(parsed)
      ? Math.min(90, Math.max(20, Math.round(parsed)))
      : DEFAULT_QUEUE_MAX_HEIGHT_PERCENT;
  }

  // Queued items have their own saved attachment bytes; retain originals
  // only for upload chips that could still be added to the queue.
  function retainOnlyCapturedFiles(files, activeFiles, uncertain = false) {
    if (uncertain) return;
    const active = new Set(activeFiles);
    for (const [name, file] of files) if (!active.has(file)) files.delete(name);
  }

  function releaseCapturedSnapshotFiles(files, snapshotFiles) {
    for (const file of snapshotFiles) {
      if (file && files.get(file.name) === file) files.delete(file.name);
    }
  }

  const testApi = {
    COMPLETE_SETTLE_MS,
    conversationIdFromPath,
    normalizeQueueItems,
    normalizeQueueMaxHeightPercent,
    queueCanAdvance,
    queueSendCanProceed,
    shouldQueueComposerEnter,
    retainOnlyCapturedFiles,
    releaseCapturedSnapshotFiles,
    queueStorageSignature,
  };

  if (globalThis.__GHRC_TEST__) {
    Object.assign(globalThis.__GHRC_TEST__, testApi);
    return;
  }

  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;

  // Native sends can remove upload chips without involving the queue. The
  // sweep releases stale File objects even after a tab has been idle for days.
  function scheduleCapturedFileSweep() {
    if (!capturedFiles.size || capturedFilesSweepTimer !== null) return;
    capturedFilesSweepTimer = window.setTimeout(() => {
      capturedFilesSweepTimer = null;
      if (!context.active()) {
        capturedFiles.clear();
        return;
      }
      const state = composerContext();
      const uploading = Boolean(findComposerForm()?.querySelector('[role="progressbar"], [aria-busy="true"]'));
      // Preserve bytes for uploads still in progress or not yet recognized.
      const uncertain = uploading || state.files.some((_, index) => !state.fileTokens[index]);
      retainOnlyCapturedFiles(capturedFiles, (state.fileTokens || []).filter(Boolean), uncertain);
      scheduleCapturedFileSweep();
    }, CAPTURED_FILE_SWEEP_MS);
  }

  // Keep the original bytes: uploaded chips alone cannot recreate a file.
  for (const type of ["change", "drop", "paste"]) {
    document.addEventListener(type, event => {
      if (!context.active()) return;
      const form = findComposerForm();
      const target = event.target;
      const composerInput = findAttachmentInput();
      if (!form || !(form.contains(target) || (type === "change" && target === composerInput))) return;
      const files = [...(target?.files || event.dataTransfer?.files || event.clipboardData?.files || [])];
      if (!files.length) return;
      const singlePastedImage = type === "paste" && files.length === 1 && files[0].type.startsWith("image/");
      const state = (pendingImagePaste || singlePastedImage) && composerContext();
      pendingImagePaste = singlePastedImage && !pendingImagePaste ? {
        form, key: conversationKey(), file: files[0], cards: new Set(state.files.map(attachmentCard)),
        deadline: Date.now() + IMAGE_PASTE_PREVIEW_MS,
      } : null;
      for (const file of files) capturedFiles.set(file.name, file);
      scheduleCapturedFileSweep();
    }, true);
  }

  function isVisible(element) {
    return Boolean(element?.isConnected && element.getClientRects().length);
  }

  function findComposerInput() {
    // Inline edits reuse ChatGPT's composer markup and can appear earlier in
    // the conversation DOM. The persistent bottom composer is the last visible
    // markdown editor; keeping queue hooks scoped to it prevents edit submits
    // (including app/plugin mentions) from being intercepted or reparented.
    const editors = [...document.querySelectorAll('#prompt-textarea, [data-composer-markdown][contenteditable="true"]')]
      .filter(isVisible);
    return editors[editors.length - 1] || null;
  }

  function findComposerForm(composer = findComposerInput()) {
    return composer?.closest("form")
      || composer?.closest('[data-type="unified-composer"]')
      || null;
  }

  function findStopButton(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    if (!form) return null;
    return [...form.querySelectorAll(
      'button[data-testid="stop-button"], button[data-testid*="stop" i], '
      + 'button[aria-label="Stop" i], button[aria-label*="Stop generating" i], '
      + 'button[aria-label*="Stop response" i]'
    )].find(isVisible) || null;
  }

  function findActionButton(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    if (!composer || !form) return null;

    const selectors = [
      'button[data-testid="stop-button"]',
      'button[aria-label="Stop" i]',
      'button[data-testid="send-button"]',
      'button[aria-label*="Stop generating" i]',
      'button[aria-label*="Stop response" i]',
      'button[aria-label^="Send" i]:not([id^="ghrc-"])',
      'button#composer-submit-button',
      'button[aria-label="Start Voice" i]',
      'button[aria-label*="voice mode" i]',
      'button[type="submit"]:not([id^="ghrc-"]):not([class*="ghrc-"]):not([aria-label*="Search" i])',
    ];

    for (const selector of selectors) {
      const button = [...form.querySelectorAll(selector)].find(isVisible);
      if (button) return button;
    }
    // The hidden voice control still provides the correct position for an empty hat.
    if (document.documentElement.hasAttribute("data-ghrc-hide-dictation")) {
      return form.querySelector('button[aria-label="Start Voice" i], button[aria-label*="voice mode" i], button[data-testid*="voice" i], button[data-testid="composer-speech-button"]');
    }
    return null;
  }

  async function prepareNormalReasoning(composer) {
    const policy = globalThis.__ghrcReasoningPolicy;
    return !policy || await policy.prepareHigh(composer);
  }

  function clickNormalSend(button) {
    const policy = globalThis.__ghrcReasoningPolicy;
    if (policy) return policy.clickHigh(button);
    button.click();
    return true;
  }

  function findSendButton(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    if (!composer || !form) return null;

    // ChatGPT can momentarily render Send and Stop together or change the
    // native action in place. Do not mistake Stop or Voice for Send.
    const isNativeSend = (button) => (
      isVisible(button)
      && !button.id.startsWith("ghrc-")
      && !button.className.includes("ghrc-")
      && !/stop|voice|dictat|speech|search/i.test(button.getAttribute("aria-label") || "")
      && !/stop|voice|dictat|speech/i.test(button.getAttribute("data-testid") || "")
    );
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label^="Send" i]',
      'button[data-testid="composer-submit-button"]',
      'button#composer-submit-button',
      'button[type="submit"]',
    ];

    for (const selector of selectors) {
      const button = [...form.querySelectorAll(selector)].find(isNativeSend);
      if (button) return button;
    }
    return null;
  }

  function roleMarkerSelector(role) {
    const markers = `[data-message-author-role="${role}"], [data-content-search-unit-key$=":${role}"], [data-chatgpt-search-unit-key$=":${role}"]`;
    return role === "assistant" ? `${markers}, ${GENERATED_IMAGE_SELECTOR}` : markers;
  }

  function conversationRoot() {
    // ChatGPT can keep an empty conversation pane mounted before the transcript.
    const panes = [...document.querySelectorAll('[aria-label="Conversation"], [data-app-action-timeline-scroll]')].filter(isVisible);
    return panes.find(pane => pane.querySelector(`[data-message-author-role], ${SEARCH_UNIT_SELECTOR}, ${GENERATED_IMAGE_SELECTOR}`))
      || panes.find(pane => pane.matches('[aria-label="Conversation"]')) || document;
  }

  function isStoppedThinkingControl(node) {
    return node.matches('button') && isVisible(node)
      && [node.getAttribute("aria-label"), node.textContent]
        .some(label => /^stopped thinking$/i.test((label || "").trim()));
  }

  function latestResponseWasStopped(latestUser) {
    if (!latestUser) return false;
    // A cancelled thinking-only reply may have no assistant role or toolbar.
    // Ignore stopped replies before the current user message and side panels.
    return [...conversationRoot().querySelectorAll('button')].some(button =>
      isStoppedThinkingControl(button)
      && Boolean(latestUser.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING));
  }

  function generationIndicatorIsActive() {
    const latestAssistant = [...conversationRoot().querySelectorAll(roleMarkerSelector("assistant"))].at(-1);
    const root = latestAssistant?.closest('[data-testid^="conversation-turn-"], .group') || latestAssistant;
    if (!root) return false;

    const selectors = [
      '[data-message-status="in_progress"]',
      '[data-message-status="streaming"]',
      '[data-state="streaming"]',
      '[data-state="generating"]',
      '[data-testid*="streaming" i]',
      '[data-testid*="generating" i]',
      '[aria-label*="generating" i]',
      '[aria-label*="thinking" i]',
      '[aria-busy="true"]',
    ];
    const activeSelector = selectors.join(", ");
    if ([...(root.matches(activeSelector) ? [root] : []), ...root.querySelectorAll(activeSelector)]
      .some(node => isVisible(node) && !isStoppedThinkingControl(node))) return true;

    return [...root.querySelectorAll('[role="status"], [aria-live="polite"], [aria-live="assertive"]')]
      .filter(isVisible)
      .some((status) => {
        const text = (status.textContent || "").replace(/\s+/g, "");
        if (/^(?:\.{2,4}|…|[·•]{2,4})$/u.test(text)) return true;

        const animatedDots = [...status.querySelectorAll("span, i")].filter((dot) => {
          if (!isVisible(dot)) return false;
          const rect = dot.getBoundingClientRect();
          const style = getComputedStyle(dot);
          return rect.width > 0 && rect.height > 0
            && rect.width <= 16 && rect.height <= 16
            && style.borderRadius !== "0px"
            && dot.getAnimations?.().some((animation) => animation.playState === "running");
        });
        return animatedDots.length >= 2 && animatedDots.length <= 4;
      });
  }

  function responseIsActive(composer = findComposerInput()) {
    const form = findComposerForm(composer);
    const selectors = [
      'button[data-testid="stop-button"]',
      'button[data-testid*="stop" i]',
      'button[aria-label*="Stop generating" i]',
      'button[aria-label*="Stop response" i]',
      'button[aria-label="Stop" i]',
    ];

    const root = form || document;
    return selectors.some((selector) =>
      [...root.querySelectorAll(selector)].some(isVisible)
    ) || generationIndicatorIsActive();
  }

  function composerText(composer = findComposerInput()) {
    if (!composer) return "";
    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      return composer.value;
    }

    const paragraphs = [...(composer.children || [])];
    if (paragraphs.length && paragraphs.every((node) => node.tagName === "P")) {
      const readNode = (node) => {
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
        if (node.nodeName === "BR") {
          return node.classList.contains("ProseMirror-trailingBreak") ? "" : "\n";
        }
        return [...node.childNodes].map(readNode).join("");
      };
      return paragraphs.map(node => node.childNodes.length === 1
        && node.firstChild.nodeName === "BR" ? "" : readNode(node)).join("\n");
    }

    return composer.innerText || composer.textContent || "";
  }

  function textMatchesComposer(composer, text) {
    const normalize = (value) => normalizedText(value).replace(/\n+$/, "");
    return normalize(composerText(composer)) === normalize(text);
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
      inputType: text ? "insertText" : "deleteContentBackward",
      data: text || null,
    }));
    return control.value === text;
  }

  async function replaceComposerText(composer, text, mentions = [], resumeDraft = null) {
    if (!composer) return false;
    if (textMatchesComposer(composer, text) && mentionsMatch(composer, mentions)) return true;

    composer.focus({ preventScroll: true });

    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      const result = replaceTextControlValue(composer, text);
      resumeDraft?.();
      return result;
    }

    if (!composer.isContentEditable) return false;

    const selection = window.getSelection();
    if (!selection) return false;

    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);

    if (!text) {
      document.execCommand("delete");
      resumeDraft?.();
      composer.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        inputType: "deleteContentBackward",
        data: null,
      }));
      await new Promise((resolve) => window.setTimeout(resolve, 40));
      return !composerText(composer).trim();
    }

    if (mentions.length) {
      // Let the host editor parse app nodes so React/ProseMirror retains their identity.
      // Never fall back to plain text when that would silently lose the selected app.
      try {
        document.execCommand("delete");
        resumeDraft?.();
        await new Promise(resolve => window.setTimeout(resolve, 40));
        if (!composer.isConnected || composer !== findComposerInput()) return false;
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        clipboardData.setData("text/html", mentionClipboardHtml(text, mentions));
        // The draft overlay owns focus during asynchronous work. Native paste
        // handlers can use the active selection, so briefly target the actual
        // composer before dispatch and return focus to the overlay afterward.
        composer.focus({ preventScroll: true });
        range.selectNodeContents(composer);
        selection.removeAllRanges();
        selection.addRange(range);
        try {
          composer.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        } finally {
          resumeDraft?.();
        }
        await new Promise(resolve => window.setTimeout(resolve, 60));
        return textMatchesComposer(composer, text) && mentionsMatch(composer, mentions);
      } catch {
        return false;
      }
    }

    // Native text insertion keeps large queued prompts as text. ChatGPT's
    // paste handler converts long clipboard text into a file attachment.
    document.execCommand("insertText", false, text);
    resumeDraft?.();
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    if (textMatchesComposer(composer, text)) return true;

    if (resumeDraft) composer.focus({ preventScroll: true });
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      const unhandled = composer.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }));
      resumeDraft?.();
      if (!unhandled) {
        await new Promise((resolve) => window.setTimeout(resolve, 60));
        if (textMatchesComposer(composer, text)) return true;
      }
    } catch {
      // Fall through to insertText for browsers that reject synthetic clipboard data.
    }

    if (resumeDraft) composer.focus({ preventScroll: true });
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("insertText", false, text);
    resumeDraft?.();
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    return textMatchesComposer(composer, text);
  }

  function roleTurns(role, roleNodes = conversationRoot().querySelectorAll(roleMarkerSelector(role))) {
    const turns = [];
    const seen = new Set();

    for (const node of roleNodes) {
      const turn = node.closest('[data-testid^="conversation-turn-"]')
        || node.closest("article")
        || (node.matches(`${SEARCH_UNIT_SELECTOR}, ${GENERATED_IMAGE_SELECTOR}`) ? node.closest(".group") : null)
        || node;
      if (!seen.has(turn)) {
        seen.add(turn);
        turns.push(turn);
      }
    }
    return turns;
  }

  function latestAssistantIsComplete(assistantTurns) {
    const latest = assistantTurns[assistantTurns.length - 1];
    if (!latest) return false;

    // Image-only replies can omit the assistant role and text action toolbar.
    // Require a decoded generated preview, rather than a loading placeholder.
    const generatedImages = [...latest.querySelectorAll('[data-testid="generated-image-preview"] img')];
    if (generatedImages.length && generatedImages.every(image => image.complete && image.naturalWidth > 0)
      && !latest.querySelector('[aria-busy="true"], [role="progressbar"]')) return true;

    // Current ChatGPT groups user and assistant content in the same container.
    // Its user "Copy message" action must not count as assistant completion.
    if (latest.querySelector(SEARCH_UNIT_SELECTOR)
      && !latest.querySelector('[data-message-author-role="assistant"]')) {
      return Boolean(latest.querySelector(
        '.turn-action-controls button[aria-label="Copy"], '
        + '.turn-action-controls button[aria-label*="Good response" i], '
        + '.turn-action-controls button[aria-label*="Bad response" i], '
        + '.turn-action-controls button[aria-label*="Regenerate" i]'
      ));
    }

    const completionSelectors = [
      '[data-message-status="finished"]',
      '[data-state="complete"]',
      'button[data-testid="copy-turn-action-button"]',
      'button[data-testid*="copy" i]',
      'button[aria-label^="Copy" i]',
      'button[aria-label*="Good response" i]',
      'button[aria-label*="Bad response" i]',
      'button[aria-label*="Regenerate" i]',
    ];

    return completionSelectors.some((selector) =>
      Boolean(latest.matches?.(selector) || latest.querySelector?.(selector))
    );
  }

  function lifecycleSnapshot() {
    const composer = findComposerInput();
    const root = conversationRoot();
    const userMarkers = [...root.querySelectorAll(roleMarkerSelector("user"))];
    const assistantMarkers = [...root.querySelectorAll(roleMarkerSelector("assistant"))];
    const userTurns = roleTurns("user", userMarkers);
    const assistantTurns = roleTurns("assistant", assistantMarkers);
    // Earlier interrupted replies can leave more user messages than answers.
    // Check message order instead of requiring lifetime counts to balance.
    const latestUser = userMarkers.at(-1);
    const latestAssistant = assistantMarkers.at(-1);
    const responseStopped = latestResponseWasStopped(latestUser);
    const latestUserAnswered = responseStopped || Boolean(latestUser && latestAssistant
      && (latestUser.compareDocumentPosition(latestAssistant) & Node.DOCUMENT_POSITION_FOLLOWING));
    const hasTurns = Boolean(root.querySelector(`[data-testid^="conversation-turn-"], ${SEARCH_UNIT_SELECTOR}`));
    // On a conversation URL the composer can mount before any history. An
    // empty transcript there is not evidence that it is safe to submit.
    const roleStateKnown = userTurns.length > 0 || (!conversationIdFromPath() && !hasTurns);

    return {
      responseActive: responseIsActive(composer),
      composerReady: Boolean(composer && isVisible(composer) && !composer.disabled
        && composer.getAttribute("aria-disabled") !== "true"),
      userTurns: userTurns.length,
      assistantTurns: assistantTurns.length,
      latestUserAnswered,
      latestAssistantComplete: responseStopped || latestAssistantIsComplete(assistantTurns),
      roleStateKnown,
      latestUser,
      latestAssistant,
    };
  }

  function itemId() {
    return globalThis.crypto?.randomUUID?.()
      || `queued-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function storageCopy() {
    return queue.map(({ id, text, createdAt, attachments, mentions }) => ({ id, text, createdAt, attachments, mentions }));
  }

  function queueStorageSignature(state) {
    if (!state || typeof state !== "object") return "";
    // Avoid retaining the entire Base64 payload in echo-suppression signatures.
    let hashA = 2166136261;
    let hashB = 2246822519;
    let length = 0;
    const add = (value) => {
      length += value.length;
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        hashA = Math.imul(hashA ^ code, 16777619);
        hashB = Math.imul(hashB ^ code, 3266489917);
      }
    };
    for (const key of Object.keys(state).sort()) {
      add(JSON.stringify(key));
      add(":");
      add(JSON.stringify(state[key]));
      add(";");
    }
    return `${length}:${(hashA >>> 0).toString(16)}:${(hashB >>> 0).toString(16)}`;
  }

  function persistQueue() {
    if (!context.active()) return Promise.resolve();
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    // Capture the conversation before asynchronous storage reads or navigation.
    const key = activeKey;
    const items = storageCopy();
    const paused = queuePaused;
    persistPending = persistPending.catch(() => {}).then(async () => {
      if (!context.active()) return;
      const stored = await chrome.storage.local.get({
        [STORAGE_KEY]: {}, [PAUSED_STORAGE_KEY]: {},
      });
      if (!context.active()) return;
      const next = { ...stored[STORAGE_KEY] };
      const pausedState = { ...stored[PAUSED_STORAGE_KEY] };
      if (items.length) next[key] = items;
      else delete next[key];
      if (paused) pausedState[key] = true;
      else delete pausedState[key];
      const queueChanged = queueStorageSignature(stored[STORAGE_KEY]) !== queueStorageSignature(next);
      const queueWriteSignature = queueStorageSignature(next);
      if (queueChanged) pendingQueueStorageWrites.add(queueWriteSignature);
      try {
        await chrome.storage.local.set({
          [STORAGE_KEY]: next, [PAUSED_STORAGE_KEY]: pausedState,
        });
      } catch (error) {
        pendingQueueStorageWrites.delete(queueWriteSignature);
        throw error;
      }
    });
    return persistPending;
  }

  function schedulePersist() {
    if (!context.active()) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      void context.run(() => persistQueue());
    }, SAVE_DEBOUNCE_MS);
  }

  async function loadQueueState() {
    if (!context.active()) return;
    const stored = await chrome.storage.local.get({
      [STORAGE_KEY]: {},
      [PAUSED_STORAGE_KEY]: {},
      [QUEUE_BUTTON_SETTING_KEY]: false,
      [QUEUE_MAX_HEIGHT_SETTING_KEY]: DEFAULT_QUEUE_MAX_HEIGHT_PERCENT,
    });
    if (!context.active()) return;
    showQueueButton = Boolean(stored[QUEUE_BUTTON_SETTING_KEY]);
    queueMaxHeightPercent = normalizeQueueMaxHeightPercent(stored[QUEUE_MAX_HEIGHT_SETTING_KEY]);
    const storedQueues = stored[STORAGE_KEY] && typeof stored[STORAGE_KEY] === "object"
      ? stored[STORAGE_KEY] : {};
    queuePaused = Boolean(stored[PAUSED_STORAGE_KEY]?.[activeKey]);
    queue = normalizeQueueItems(storedQueues[activeKey]);
    stateLoaded = true;
    renderQueue();
    scheduleMount();
    schedulePump();
  }

  async function syncConversationKey() {
    if (!context.active()) return;
    if (routeSyncRunning) return;
    const nextKey = conversationKey();
    if (nextKey === activeKey) return;

    routeSyncRunning = true;
    try {
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
        await persistQueue();
      }

      await persistPending;
      if (!context.active()) return;
      const previousKey = activeKey;
      const stored = await chrome.storage.local.get({ [STORAGE_KEY]: {}, [PAUSED_STORAGE_KEY]: {} });
      if (!context.active()) return;
      const nextState = stored[STORAGE_KEY] && typeof stored[STORAGE_KEY] === "object"
        ? { ...stored[STORAGE_KEY] }
        : {};
      const previousItems = normalizeQueueItems(nextState[previousKey]);
      const nextItems = normalizeQueueItems(nextState[nextKey]);

      if (
        previousKey.startsWith("new:")
        && nextKey.startsWith("conversation:")
        && previousItems.length
      ) {
        nextState[nextKey] = [...previousItems, ...nextItems];
        delete nextState[previousKey];
        const pausedState = { ...stored[PAUSED_STORAGE_KEY] };
        if (pausedState[previousKey]) pausedState[nextKey] = true;
        delete pausedState[previousKey];
        stored[PAUSED_STORAGE_KEY] = pausedState;
        await chrome.storage.local.set({ [STORAGE_KEY]: nextState, [PAUSED_STORAGE_KEY]: pausedState });
      }

      activeKey = nextKey;
      queuePaused = Boolean(stored[PAUSED_STORAGE_KEY]?.[nextKey]);
      queue = normalizeQueueItems(nextState[nextKey]);
      completionCandidateSince = null;
      renderQueue();
      scheduleMount();
      schedulePump();
    } finally {
      routeSyncRunning = false;
    }
  }

  function autosizeTextarea(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(180, Math.max(44, textarea.scrollHeight))}px`;
  }

  function moveItem(id, direction) {
    const index = queue.findIndex((item) => item.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= queue.length) return;
    [queue[index], queue[target]] = [queue[target], queue[index]];
    void context.run(() => persistQueue());
    renderQueue();
    schedulePump();
  }

  function removeItem(id) {
    queue = queue.filter((item) => item.id !== id);
    void context.run(() => persistQueue());
    renderQueue();
    schedulePump();
  }

  function attachmentRail(row) {
    let rail = row.querySelector(".ghrc-message-queue-attachments");
    if (!rail) {
      rail = document.createElement("div");
      rail.className = "ghrc-message-queue-attachments";
      row.querySelector(".ghrc-message-queue-index").after(rail);
    }
    return rail;
  }

  function updateAttachmentThumbnails(row, item) {
    const images = (item.attachments || []).filter(file =>
      /^data:image\//i.test(file.dataUrl || "")
    );
    let previews = row.querySelector(".ghrc-message-queue-thumbnails");
    row.classList.toggle("ghrc-message-queue-has-images", images.length > 0);
    if (!images.length) {
      previews?.remove();
      return;
    }
    if (!previews) {
      previews = document.createElement("div");
      previews.className = "ghrc-message-queue-thumbnails";
      attachmentRail(row).append(previews);
    }
    // Keep loaded previews mounted during text edits and queue reordering.
    if (previews.children.length === images.length && images.every((file, index) =>
      previews.children[index].getAttribute("src") === file.dataUrl
      && previews.children[index].alt === file.name
    )) return;
    previews.replaceChildren(...images.map(file => {
      const image = document.createElement("img");
      image.src = file.dataUrl;
      image.alt = file.name;
      image.title = file.name;
      image.draggable = false;
      return image;
    }));
  }


  function queuedAttachmentSize(file) {
    if (Number.isSafeInteger(file.size) && file.size >= 0) return file.size;
    const dataUrl = file.dataUrl;
    if (typeof dataUrl !== "string") return null;
    const comma = dataUrl.indexOf(",");
    if (comma < 0 || !/;base64$/i.test(dataUrl.slice(0, comma))) return null;
    const length = dataUrl.length - comma - 1;
    if (length % 4) return null;
    return Math.max(0, length / 4 * 3 - (dataUrl.endsWith("==") ? 2 : dataUrl.endsWith("=") ? 1 : 0));
  }

  function formatQueuedAttachmentSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "";
    if (bytes < 1024) return bytes + " B";
    const units = ["KB", "MB", "GB"];
    let value = bytes;
    let index = -1;
    do {
      value /= 1024;
      index += 1;
    } while (value >= 1024 && index < units.length - 1);
    return (value < 10 ? Math.round(value * 10) / 10 : Math.round(value)) + " " + units[index];
  }

  function queuedAttachmentType(file) {
    const extension = /\.([a-z\d]{1,8})$/i.exec(file.name || "")?.[1];
    if (extension) return extension.toUpperCase();
    if (file.type === "application/pdf") return "PDF";
    if (/^text\//i.test(file.type || "")) return "TEXT";
    return "FILE";
  }

  function updateAttachmentCards(row, item) {
    const files = (item.attachments || []).filter(file =>
      file && !/^data:image\//i.test(file.dataUrl || "")
    );
    let list = row.querySelector(".ghrc-message-queue-files");
    row.classList.toggle("ghrc-message-queue-has-files", files.length > 0);
    if (!files.length) {
      list?.remove();
      return;
    }
    if (!list) {
      list = document.createElement("div");
      list.className = "ghrc-message-queue-files";
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", "Queued file attachments");
      attachmentRail(row).append(list);
    }
    const entries = files.map(file => ({
      name: typeof file.name === "string" && file.name ? file.name : "Unnamed file",
      mime: typeof file.type === "string" ? file.type : "",
      label: queuedAttachmentType(file),
      size: formatQueuedAttachmentSize(queuedAttachmentSize(file)),
    }));
    // Reuse cards on text edits, moves, and unrelated queue updates.
    if (list.children.length === entries.length && entries.every((file, index) => {
      const card = list.children[index];
      return card.dataset.name === file.name && card.dataset.mime === file.mime
        && card.dataset.size === file.size;
    })) return;
    list.replaceChildren(...entries.map(file => {
      const card = document.createElement("div");
      card.className = "ghrc-message-queue-file-card";
      card.setAttribute("role", "group");
      card.dataset.name = file.name;
      card.dataset.mime = file.mime;
      card.dataset.size = file.size;
      const summary = file.label + (file.size ? " · " + file.size : "");
      card.title = file.name + " (" + (file.mime || "unknown type")
        + (file.size ? ", " + file.size : "") + ")";
      card.setAttribute("aria-label", "Queued attachment: " + file.name + ", " + summary);
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>';
      const name = document.createElement("span");
      name.className = "ghrc-message-queue-file-name";
      name.textContent = file.name;
      const meta = document.createElement("span");
      meta.className = "ghrc-message-queue-file-meta";
      meta.textContent = summary;
      card.append(icon, name, meta);
      return card;
    }));
  }

  function createItemRow(item, index) {
    const row = document.createElement("article");
    row.className = "ghrc-message-queue-item";
    row.dataset.queueId = item.id;
    if (item.id === sendingItemId) row.dataset.sending = "true";

    const ordinal = document.createElement("span");
    ordinal.className = "ghrc-message-queue-index";
    ordinal.textContent = index === 0 ? "Next" : String(index + 1);

    const textarea = document.createElement("textarea");
    textarea.className = "ghrc-message-queue-editor";
    textarea.value = item.text;
    textarea.rows = 1;
    textarea.spellcheck = true;
    textarea.disabled = item.id === sendingItemId;
    textarea.setAttribute("aria-label", `Queued message ${index + 1}`);
    textarea.addEventListener("input", () => {
      const target = queue.find((candidate) => candidate.id === item.id);
      if (!target) return;
      target.mentions = moveMentions(target.mentions || [], target.text, textarea.value);
      target.text = textarea.value;
      autosizeTextarea(textarea);
      schedulePersist();
    });
    requestAnimationFrame(() => autosizeTextarea(textarea));

    const controls = document.createElement("div");
    controls.className = "ghrc-message-queue-controls";

    const up = document.createElement("button");
    up.type = "button";
    up.textContent = "↑";
    up.title = "Move earlier";
    up.setAttribute("aria-label", "Move queued message earlier");
    up.disabled = index === 0 || item.id === sendingItemId;
    up.addEventListener("click", () => moveItem(item.id, -1));

    const down = document.createElement("button");
    down.type = "button";
    down.textContent = "↓";
    down.title = "Move later";
    down.setAttribute("aria-label", "Move queued message later");
    down.disabled = index === queue.length - 1 || item.id === sendingItemId;
    down.addEventListener("click", () => moveItem(item.id, 1));

    const moveControls = document.createElement("span");
    moveControls.className = "ghrc-message-queue-move-controls";
    moveControls.append(up, down);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Remove queued message";
    remove.setAttribute("aria-label", "Remove queued message");
    remove.disabled = item.id === sendingItemId;
    remove.addEventListener("click", () => removeItem(item.id));

    const steer = document.createElement("button");
    steer.type = "button";
    steer.className = "ghrc-message-queue-steer";
    steer.textContent = "Steer";
    steer.title = "Interrupt and send this queued message";
    steer.setAttribute("aria-label", "Steer queued message");
    steer.disabled = Boolean(sendingItemId) || interruptRunning || enqueueRunning || routeSyncRunning;
    steer.addEventListener("click", () => void context.run(() => sendQueueHead(item.id, true)));

    controls.append(steer, moveControls, remove);
    if (item.attachments?.length) {
      const names = item.attachments.map(file => file.name).join(", ");
      textarea.setAttribute("aria-description", `Attachments: ${names}`);
      row.title = `Attachments: ${names}`;
    }
    row.append(ordinal, textarea, controls);
    return row;
  }

  function createPanel() {
    const panel = document.createElement("section");
    panel.id = PANEL_ID;
    panel.setAttribute("aria-label", "Queued messages");

    const header = document.createElement("header");
    header.className = "ghrc-message-queue-header";

    const title = document.createElement("strong");
    title.className = "ghrc-message-queue-title";

    const status = document.createElement("span");
    status.className = "ghrc-message-queue-status";
    status.hidden = true;

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "ghrc-message-queue-toggle";
    toggle.addEventListener("click", () => {
      queuePaused = !queuePaused;
      completionCandidateSince = null;
      void context.run(() => persistQueue());
      renderQueue();
      schedulePump();
    });
    header.append(title, status, toggle);

    const list = document.createElement("div");
    list.className = "ghrc-message-queue-list";
    panel.append(header, list);
    return panel;
  }

  function alignQueuePanel(panel, composer = findComposerInput()) {
    if (!panel?.isConnected || !composer) return;
    const textStart = composer.querySelector("p") || composer;
    const style = getComputedStyle(textStart);
    const textLeft = textStart.getBoundingClientRect().left
      + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0);

    // Align with the composer text, but never let that offset push the panel
    // past the form, its containing column, or the viewport edge.
    // ChatGPT wraps the composer in display: contents elements. Those have
    // no layout box, so using their zero-width rect collapses the saved queue.
    let container = panel.parentElement;
    while (container?.parentElement && getComputedStyle(container).display === "contents") {
      container = container.parentElement;
    }
    const parentRect = container.getBoundingClientRect();
    const formRight = findComposerForm(composer)?.getBoundingClientRect().right ?? parentRect.right;
    const leftBoundary = Math.max(14, parentRect.left);
    const rightBoundary = Math.min(window.innerWidth - 14, parentRect.right, formRight);
    const alignedLeft = Math.min(Math.max(textLeft, leftBoundary), rightBoundary);
    const availableWidth = `${Math.max(0, Math.round((rightBoundary - alignedLeft) * 100) / 100)}px`;
    if (panel.style.getPropertyValue("--ghrc-queue-available-width") !== availableWidth) {
      panel.style.setProperty("--ghrc-queue-available-width", availableWidth);
    }

    const currentOffset = parseFloat(panel.style.getPropertyValue("--ghrc-queue-left-offset")) || 0;
    const offset = Math.round((currentOffset + alignedLeft - panel.getBoundingClientRect().left) * 100) / 100;
    const value = `${offset}px`;
    if (panel.style.getPropertyValue("--ghrc-queue-left-offset") !== value) {
      panel.style.setProperty("--ghrc-queue-left-offset", value);
    }
    queueResizeObserver?.observe(composer);
    queueResizeObserver?.observe(container);
  }

  const queueResizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(scheduleMount) : null;

  function renderQueue() {
    let panel = document.getElementById(PANEL_ID);
    if (!queue.length) {
      panel?.remove();
      queueResizeObserver?.disconnect();
      return;
    }
    if (!panel) panel = createPanel();
    const maxHeight = `${queueMaxHeightPercent}dvh`;
    if (panel.style.getPropertyValue("--ghrc-queue-max-height") !== maxHeight) {
      panel.style.setProperty("--ghrc-queue-max-height", maxHeight);
    }
    const title = panel.querySelector(".ghrc-message-queue-title");
    const list = panel.querySelector(".ghrc-message-queue-list");
    title.textContent = `Queue · ${queue.length}`;
    const status = panel.querySelector(".ghrc-message-queue-status");
    status.hidden = !queuePaused;
    status.textContent = queuePaused ? "Stopped - messages saved" : "";
    const toggle = panel.querySelector(".ghrc-message-queue-toggle");
    toggle.textContent = queuePaused ? "Resume" : "Wait";
    toggle.setAttribute("aria-label", toggle.textContent);
    // Storage updates can arrive while typing (including saves from other tabs).
    // Keep each editor mounted so focus, selection and IME composition survive.
    const rows = new Map([...list.children].map(row => [row.dataset.queueId, row]));
    const ids = new Set(queue.map(item => item.id));
    for (const [id, row] of rows) {
      if (!ids.has(id)) row.remove();
    }
    queue.forEach((item, index) => {
      const row = rows.get(item.id) || createItemRow(item, index);
      const sending = item.id === sendingItemId;
      if (sending) row.dataset.sending = "true";
      else delete row.dataset.sending;
      row.querySelector(".ghrc-message-queue-index").textContent = index === 0 ? "Next" : String(index + 1);
      const editor = row.querySelector("textarea");
      if (editor.value !== item.text) {
        const { selectionStart, selectionEnd, selectionDirection } = editor;
        editor.value = item.text;
        editor.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
        autosizeTextarea(editor);
      }
      editor.disabled = sending;
      editor.setAttribute("aria-label", `Queued message ${index + 1}`);
      const names = item.attachments?.map(file => file.name).join(", ");
      if (names) editor.setAttribute("aria-description", `Attachments: ${names}`);
      else editor.removeAttribute("aria-description");
      row.title = names ? `Attachments: ${names}` : "";
      updateAttachmentThumbnails(row, item);
      updateAttachmentCards(row, item);
      const rail = row.querySelector(".ghrc-message-queue-attachments");
      if (rail && !rail.childElementCount) rail.remove();
      const [up, down] = row.querySelectorAll(".ghrc-message-queue-move-controls button");
      up.disabled = index === 0 || sending;
      down.disabled = index === queue.length - 1 || sending;
      row.querySelector('[aria-label="Remove queued message"]').disabled = sending;
      row.querySelector(".ghrc-message-queue-steer").disabled = Boolean(sendingItemId)
        || interruptRunning || enqueueRunning || routeSyncRunning;
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });

    const form = findComposerForm();
    if (form?.parentElement && panel.parentElement !== form.parentElement) {
      form.parentElement.insertBefore(panel, form);
    } else if (form && panel.nextElementSibling !== form) {
      form.before(panel);
    }
    alignQueuePanel(panel);
  }

  function createQueueButton() {
    const button = document.createElement("button");
    button.id = QUEUE_BUTTON_ID;
    button.type = "button";
    button.title = "Queue current message";
    button.setAttribute("aria-label", "Queue current message");
    button.innerHTML = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7 6h10M7 11h10M7 16h6M18 14v6m-3-3h6" />
      </svg>
      <span class="ghrc-message-queue-badge" aria-hidden="true"></span>
    `;
    button.addEventListener("click", () => {
      void context.run(() => enqueueComposerMessage());
    });
    return button;
  }

  function mountQueueUi() {
    if (!context.active()) return;
    mountScheduled = false;
    const steeringBusy = Boolean(sendingItemId) || interruptRunning || enqueueRunning || routeSyncRunning;
    for (const steer of document.querySelectorAll(".ghrc-message-queue-steer")) {
      if (steer.disabled !== steeringBusy) steer.disabled = steeringBusy;
    }
    const composer = findComposerInput();
    const actionButton = findActionButton(composer);
    if (!composer || !actionButton?.parentElement) {
      document.getElementById(QUEUE_BUTTON_ID)?.remove();
      document.getElementById(INTERRUPT_BUTTON_ID)?.remove();
      return;
    }

    let button = document.getElementById(QUEUE_BUTTON_ID);
    if (showQueueButton) {
      if (!button) button = createQueueButton();
      const queueDisabled = !stateLoaded || steeringBusy || Boolean(enterPending);
      if (button.disabled !== queueDisabled) button.disabled = queueDisabled;

      const badge = button.querySelector(".ghrc-message-queue-badge");
      const badgeText = queue.length ? String(queue.length) : "";
      if (badge.textContent !== badgeText) badge.textContent = badgeText;
      if (badge.hidden !== (queue.length === 0)) badge.hidden = queue.length === 0;
      const title = queue.length
        ? `Queue current message (${queue.length} waiting)`
        : "Queue current message";
      if (button.title !== title) button.title = title;
    } else {
      button?.remove();
      button = null;
    }

    let interruptButton = document.getElementById(INTERRUPT_BUTTON_ID);
    const hasDraft = Boolean(composerText(composer).trim());
    const activeResponse = responseIsActive(composer);
    const nativeSend = findSendButton(composer);
    const nativeStop = findStopButton(composer);
    // Native Send wins over the custom hat, even if a stale Stop remains.
    // Without a real Stop, an interrupt action cannot safely run.
    const showInterrupt = activeResponse && hasDraft && Boolean(nativeStop) && !nativeSend;
    const voiceAction = /voice|dictat|speech/i.test(
      `${actionButton.getAttribute("aria-label") || ""} ${actionButton.getAttribute("data-testid") || ""}`
    );
    const emptyHat = !activeResponse && !hasDraft && !nativeSend && voiceAction
      && document.documentElement.hasAttribute("data-ghrc-hide-dictation");
    if (showInterrupt || emptyHat) {
      if (!interruptButton) {
        interruptButton = document.createElement("button");
        interruptButton.id = INTERRUPT_BUTTON_ID;
        interruptButton.type = "button";
        interruptButton.addEventListener("click", () => void context.run(interruptAndSend));
      }
      const title = emptyHat ? "Write a message to send" : "Interrupt response and send now";
      const label = emptyHat ? "Send message" : "Interrupt and send";
      if (interruptButton.title !== title) interruptButton.title = title;
      if (interruptButton.getAttribute("aria-label") !== label) interruptButton.setAttribute("aria-label", label);
      const interruptDisabled = emptyHat || interruptRunning || Boolean(sendingItemId) || enqueueRunning;
      if (interruptButton.disabled !== interruptDisabled) interruptButton.disabled = interruptDisabled;
      if (interruptButton.parentElement !== actionButton.parentElement
        || interruptButton.nextElementSibling !== actionButton) {
        actionButton.before(interruptButton);
      }
    } else {
      interruptButton?.remove();
      interruptButton = null;
    }
    // Keep the same order as clipboard-send: queue, clipboard, URL, hat, Send.
    // Ignoring either clipboard control makes both observers move buttons every frame.
    const nextButton = [
      document.getElementById("ghrc-clipboard-send-button"),
      document.getElementById("ghrc-clipboard-open-url-button"),
      interruptButton,
      document.getElementById("ghrc-extra-high-send-button"),
    ].find(candidate => candidate?.parentElement === actionButton.parentElement) || actionButton;
    if (button && (button.parentElement !== actionButton.parentElement || button.nextElementSibling !== nextButton)) {
      nextButton.before(button);
    }

    if (queue.length) {
      const panel = document.getElementById(PANEL_ID);
      const form = findComposerForm(composer);
      if (!panel) {
        renderQueue();
      } else if (form?.parentElement && panel.parentElement !== form.parentElement) {
        form.parentElement.insertBefore(panel, form);
      } else if (form && panel.nextElementSibling !== form) {
        form.before(panel);
      }
      alignQueuePanel(document.getElementById(PANEL_ID), composer);
    }
  }

  function scheduleMount() {
    if (!context.active()) return;
    if (mountScheduled) return;
    mountScheduled = true;
    requestAnimationFrame(mountQueueUi);
  }

  async function interruptAndSend() {
    if (!context.active()) return false;
    if (interruptRunning || sendingItemId || enqueueRunning || routeSyncRunning) return;
    const composer = findComposerInput();
    const text = composerText(composer);
    const key = activeKey;
    if (!composer || !text.trim()) return;

    interruptRunning = true;
    completionCandidateSince = null;
    scheduleMount();
    try {
      if (responseIsActive(composer)) {
        const stop = findStopButton(composer);
        if (!stop || stop.disabled || stop.getAttribute("aria-disabled") === "true") return;
        stop.click();
      }
      const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (!context.active() || key !== activeKey || conversationKey() !== key || routeSyncRunning
          || composer !== findComposerInput() || !composer.isConnected
          || !textMatchesComposer(composer, text)) return;

        const sendButton = findSendButton(composer);
        if (!responseIsActive(composer) && sendButton && !sendButton.disabled
          && sendButton.getAttribute("aria-disabled") !== "true") {
          if (!await prepareNormalReasoning(composer) || key !== activeKey || conversationKey() !== key
            || composer !== findComposerInput() || !textMatchesComposer(composer, text)
            || responseIsActive(composer) || sendButton !== findSendButton(composer)) return;
          const beforeUserTurns = roleTurns("user").length;
          if (!clickNormalSend(sendButton)) return;
          await waitForSubmission(composer, text, beforeUserTurns);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
    } finally {
      interruptRunning = false;
      scheduleMount();
      schedulePump();
    }
  }

  async function enqueueText(text, attachments = [], mentions = []) {
    if (!context.active()) return false;
    if (!stateLoaded || routeSyncRunning || conversationKey() !== activeKey) return false;
    text = normalizedText(text);
    if (!text.trim() && !attachments.length) return false;
    const item = { id: itemId(), text, attachments, mentions, createdAt: Date.now() };
    queue.push(item);
    completionCandidateSince = null;
    renderQueue();
    scheduleMount();
    try {
      await persistQueue();
    } catch (error) {
      queue = queue.filter(entry => entry.id !== item.id);
      renderQueue();
      scheduleMount();
      throw error;
    }
    if (!context.active()) return false;
    schedulePump();
    return true;
  }

  async function sendClipboardText(text, mentions = [], attachments = []) {
    if (!context.active() || !stateLoaded || routeSyncRunning || conversationKey() !== activeKey) return false;
    text = normalizedText(text);
    const validMentions = normalizeMentions(mentions, text);
    if (validMentions.length !== mentions.length) return false;
    mentions = validMentions;
    if (!text.trim() && !attachments.length) return false;
    const composer = findComposerInput();
    if (!composer) return false;
    // Use the existing attachment-aware FIFO even when idle. Its pump waits
    // for upload confirmation and restores the user's draft after submission.
    if (attachments.length) return enqueueText(text, attachments, mentions);
    // Work can keep an enabled Send control while its response is unfinished.
    // Use the same completion gate as the FIFO, rather than treating a missing
    // Stop/streaming indicator as permission to submit and interrupt that work.
    if (queue.length || !queueCanAdvance(lifecycleSnapshot(), COMPLETE_SETTLE_MS) || nativeSubmissionPending()
      || sendingItemId || enqueueRunning || interruptRunning) return enqueueText(text, [], mentions);
    // Preserve attachments and selected context for the existing draft.
    if (hasComposerContext(composer)) return enqueueText(text, [], mentions);

    const key = activeKey;
    const draft = composerText(composer);
    const draftMentions = composerMentions(composer);
    const focused = document.activeElement;
    const beforeUserTurns = roleTurns("user").length;
    let replaced = false;
    interruptRunning = true;
    window.dispatchEvent(new Event("ghrc:before-composer-send"));
    scheduleMount();
    try {
      replaced = true;
      if (!await replaceComposerText(composer, text, mentions)) return false;
      const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (!context.active() || key !== activeKey || conversationKey() !== key || routeSyncRunning
          || composer !== findComposerInput() || !composer.isConnected
          || !textMatchesComposer(composer, text) || !mentionsMatch(composer, mentions)
          || hasComposerContext(composer)) return false;
        if (!queueCanAdvance(lifecycleSnapshot(), COMPLETE_SETTLE_MS) || queue.length) return enqueueText(text, [], mentions);
        const sendButton = findSendButton(composer);
        if (sendButton && !sendButton.disabled && sendButton.getAttribute("aria-disabled") !== "true") {
          if (!await prepareNormalReasoning(composer) || key !== activeKey || conversationKey() !== key
            || composer !== findComposerInput() || !textMatchesComposer(composer, text)
            || !mentionsMatch(composer, mentions) || hasComposerContext(composer)
            || !queueCanAdvance(lifecycleSnapshot(), COMPLETE_SETTLE_MS) || queue.length
            || sendButton !== findSendButton(composer)) return false;
          if (!clickNormalSend(sendButton)) return false;
          return await waitForSubmission(composer, text, beforeUserTurns);
        }
        await new Promise(resolve => window.setTimeout(resolve, 80));
      }
      return false;
    } finally {
      const sameConversation = key === activeKey || (key.startsWith("new:")
        && activeKey.startsWith("conversation:") && conversationKey() === activeKey);
      if (replaced && context.active() && sameConversation && conversationKey() === activeKey
        && composer === findComposerInput()) {
        const current = composerText(composer);
        const restored = !current.trim() || textMatchesComposer(composer, text)
          ? draft : (draft ? `${draft}\n${current}` : current);
        await replaceComposerText(composer, restored, moveMentions(draftMentions, draft, restored));
        if (focused?.isConnected) focused.focus({ preventScroll: true });
      }
      interruptRunning = false;
      scheduleMount();
      schedulePump();
    }
  }

  // PR sending is an explicit foreground operation, not a FIFO job.
  function prComposerReady(composer) {
    return Boolean(context.active() && composer && composer === findComposerInput()
      && stateLoaded && !routeSyncRunning && activeKey === conversationKey()
      && conversationIdFromPath() && !queue.length && !nativeSubmissionPending()
      && !sendingItemId && !enqueueRunning && !interruptRunning
      && queueCanAdvance(lifecycleSnapshot(), COMPLETE_SETTLE_MS)
      && !hasComposerContext(composer) && !composerMentions(composer).length
      && !composer.querySelector('[data-prompt-link-href], [app-mention-path]'));
  }

  function getPrComposerDraft() {
    const composer = findComposerInput();
    if (!prComposerReady(composer)) return null;
    const text = composerText(composer);
    return { composer, text, route: location.href, key: activeKey,
      userTurns: roleTurns("user").length, assistantTurns: roleTurns("assistant").length };
  }

  async function sendPrComposerPrompt(draft, suffix) {
    const composer = draft?.composer;
    const same = () => prComposerReady(composer) && location.href === draft.route
      && activeKey === draft.key && roleTurns("user").length === draft.userTurns
      && roleTurns("assistant").length === draft.assistantTurns;
    if (!same() || composerText(composer) !== draft.text || typeof suffix !== "string" || !suffix.trim()) return false;
    const prompt = draft.text.trim() ? draft.text + "\n\n" + suffix : suffix;
    // Prepare reasoning before changing the user's draft.
    if (!await prepareNormalReasoning(composer) || !same() || composerText(composer) !== draft.text) return false;
    window.dispatchEvent(new Event("ghrc:before-composer-send"));
    if (!same() || composerText(composer) !== draft.text) return false;
    if (!await replaceComposerText(composer, prompt)) return false;
    const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!same() || !textMatchesComposer(composer, prompt)) return false;
      const send = findSendButton(composer);
      if (send && !send.disabled && send.getAttribute("aria-disabled") !== "true"
        && !/stop|interrupt|steer/i.test(send.getAttribute("aria-label") || "")
        && !/stop|interrupt|steer/i.test(send.getAttribute("data-testid") || "")) {
        if (!clickNormalSend(send)) return false;
        return await waitForSubmission(composer, prompt, draft.userTurns);
      }
      await new Promise(resolve => window.setTimeout(resolve, 80));
    }
    return false;
  }

  // Content scripts share an isolated world; clipboard sends bypass the queue
  // when idle, and otherwise join the FIFO without clicking Stop.
  globalThis.__ghrcMessageQueue = {
    enqueueText: text => context.run(() => enqueueText(text)),
    sendClipboardText: (text, mentions, attachments) => context.run(() => sendClipboardText(text, mentions, attachments)),
    enqueueComposerMessage: () => context.run(enqueueComposerMessage),
    // Research spellcheck yields to the FIFO while ChatGPT is still busy.
    shouldQueueResearchPrompt: composer => Boolean(composer === findComposerInput()
      && stateLoaded && activeKey === conversationKey() && !routeSyncRunning
      && (queue.length || (conversationIdFromPath() && (
        nativeSubmissionPending()
        || !queueCanAdvance(lifecycleSnapshot(), COMPLETE_SETTLE_MS))))),
    composerAutocompleteIsOpen,
    findComposerInput,
    findActionButton,
    findNativeSend: findSendButton,
    getPrComposerDraft,
    sendPrComposerPrompt: (draft, suffix) => context.run(() => sendPrComposerPrompt(draft, suffix)),
    getDispatcherLifecycle() {
      const composer = findComposerInput();
      return {
        ...lifecycleSnapshot(),
        stateReady: stateLoaded && !routeSyncRunning && activeKey === conversationKey(),
        queueLength: queue.length,
        submissionPending: nativeSubmissionPending() || Boolean(sendingItemId)
          || enqueueRunning || interruptRunning || Boolean(enterPending),
        hasContext: Boolean(composer && hasComposerContext(composer)),
      };
    },
  };

  async function enqueueComposerMessage() {
    if (!context.active()) return false;
    if (!stateLoaded || enqueueRunning || sendingItemId || routeSyncRunning || interruptRunning) return false;
    window.dispatchEvent(new Event("ghrc:before-composer-send"));
    enqueueRunning = true;
    scheduleMount();
    try {
      const composer = findComposerInput();
      const text = normalizedText(composerText(composer));
      if (!composer) return false;
      const snapshot = await captureComposerContext(composer);
      if (!snapshot || !contextMatches(snapshot.state, composer)) return false;
      const payload = queuedComposerPayload(text, snapshot);
      const queued = await enqueueText(payload.text, snapshot.attachments, payload.mentions);
      if (queued && !await clearComposerContext(snapshot, composer)) {
        queuePaused = true;
        await persistQueue();
      }
      // Keep the draft until storage accepts it, and preserve edits made while saving.
      if (queued && composer === findComposerInput() && textMatchesComposer(composer, text)
        && mentionsMatch(composer, snapshot.mentions)) {
        // replaceComposerText already focuses the composer before clearing it.
        // Do not reclaim focus after its asynchronous settle delay.
        await replaceComposerText(composer, "");
      }
      return queued;
    } finally {
      enqueueRunning = false;
      scheduleMount();
      schedulePump();
    }
  }

  async function waitForSubmission(composer, originalText, beforeUserTurns) {
    const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 80));
      const userTurns = roleTurns("user").length;
      if (userTurns > beforeUserTurns) return true;
      if (!textMatchesComposer(composer, originalText) && responseIsActive()) return true;
    }
    return false;
  }


  // A temporary draft textarea sits above the native editor while a queued
  // message is submitted. Match the visible composer surface instead of using
  // the primary page surface (white in some dark/colored themes).
  function sendingDraftSurface(composer) {
    const form = findComposerForm(composer);
    const parent = composer.closest(".composer-parent") || form?.closest(".composer-parent");
    const backdrop = (parent || form)?.querySelector("#composer-background");
    const layers = [];
    for (let element = composer; element && element !== document.body; element = element.parentElement) {
      // ChatGPT sometimes paints the composer on a sibling backdrop rather
      // than the form; inspect that layer before its enclosing parent.
      if (backdrop && (element === parent || (!parent && element === form))) layers.push(backdrop);
      layers.push(element);
    }
    for (const element of layers) {
      const color = getComputedStyle(element).backgroundColor;
      if (color && color !== "transparent" && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color)) return color;
    }
    const root = document.documentElement;
    if (root.hasAttribute("data-ghrc-color-surface")) {
      const custom = getComputedStyle(root).getPropertyValue("--ghrc-composer-surface").trim();
      if (custom) return custom;
    }
    return root.matches(".dark, [data-theme='dark']") ? "#303030" : "#f7f7f8";
  }

  // No supported background submission API exists for ChatGPT. Keep the live
  // draft independent while queued prompts briefly use the native editor.
  function createSendingDraft(composer) {
    const focused = document.activeElement === composer || composer.contains(document.activeElement);
    const value = composerText(composer);
    if (!focused && !value.trim()) return null;
    const field = document.createElement("textarea");
    field.className = "ghrc-queue-live-draft";
    field.setAttribute("aria-label", "Draft while queued message sends");
    field.value = value;
    field.spellcheck = composer.spellcheck;
    field.style.cssText = "position:fixed;z-index:2147483000;box-sizing:border-box;margin:0;border:0;resize:none;outline:none;overflow-y:auto;white-space:pre-wrap;overflow-wrap:anywhere;caret-color:currentColor";
    const appearance = getComputedStyle(composer);
    for (const property of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing",
      "textAlign", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]) {
      field.style[property] = appearance[property];
    }
    field.style.color = appearance.color;
    field.style.backgroundColor = sendingDraftSurface(composer);
    const sizingProperties = ["box-sizing", "height", "min-height", "max-height", "overflow-y"];
    const originalSizing = sizingProperties.map(property => [property,
      composer.style.getPropertyValue(property), composer.style.getPropertyPriority(property)]);
    const minimumHeight = Math.max(parseFloat(appearance.minHeight) || 0,
      (parseFloat(appearance.lineHeight) || parseFloat(appearance.fontSize) * 1.5)
      + (parseFloat(appearance.paddingTop) || 0) + (parseFloat(appearance.paddingBottom) || 0));
    const originalMaximumHeight = appearance.maxHeight.endsWith("px") ? parseFloat(appearance.maxHeight) : 240;
    const position = () => {
      if (!composer.isConnected) return;
      const rect = composer.getBoundingClientRect();
      field.style.width = `${rect.width}px`;
      // The native editor temporarily contains the queued payload. Reserve
      // space for the independent draft instead, including as the user types.
      const scrollTop = field.scrollTop;
      field.style.height = "0px";
      const maximumHeight = Math.max(minimumHeight,
        Math.min(originalMaximumHeight, window.innerHeight * 0.4));
      const height = `${Math.min(maximumHeight, Math.max(minimumHeight, field.scrollHeight))}px`;
      field.style.height = height;
      field.scrollTop = scrollTop;
      composer.style.setProperty("box-sizing", "border-box");
      for (const property of ["height", "min-height", "max-height"]) {
        if (composer.style.getPropertyValue(property) !== height) composer.style.setProperty(property, height);
      }
      composer.style.setProperty("overflow-y", "hidden");
      const positioned = composer.getBoundingClientRect();
      field.style.left = `${positioned.left}px`;
      field.style.top = `${positioned.top}px`;
    };
    document.body.append(field);
    position();
    field.addEventListener("input", position);
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
    resize?.observe(composer);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    let activeDraft = focused;
    field.addEventListener("focus", () => { activeDraft = true; });
    if (focused) {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range && composer.contains(range.startContainer) && composer.contains(range.endContainer)) {
        const prefix = range.cloneRange();
        prefix.selectNodeContents(composer);
        prefix.setEnd(range.startContainer, range.startOffset);
        const start = Math.min(prefix.toString().length, field.value.length);
        prefix.setEnd(range.endContainer, range.endOffset);
        field.setSelectionRange(start, Math.min(prefix.toString().length, field.value.length));
      } else if (composer instanceof HTMLTextAreaElement) {
        field.setSelectionRange(composer.selectionStart, composer.selectionEnd);
      } else {
        field.setSelectionRange(field.value.length, field.value.length);
      }
      field.focus({ preventScroll: true });
    }
    const pendingEntries = new Set();
    field.addEventListener("keydown", event => {
      if (!shouldQueueComposerEnter(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || !field.value.trim()) return;
      const entered = field.value;
      // Reset immediately so subsequent typing is a distinct message, but
      // recover the text if persistence fails before this overlay is closed.
      field.value = "";
      position();
      const request = Promise.resolve().then(() => context.run(() => enqueueText(entered)))
        .then(saved => {
          if (!saved && field.isConnected) {
            field.value = entered + (field.value ? `\n${field.value}` : "");
            position();
          }
        }, () => {
          if (field.isConnected) {
            field.value = entered + (field.value ? `\n${field.value}` : "");
            position();
          }
        });
      pendingEntries.add(request);
      void request.finally(() => pendingEntries.delete(request));
    });
    return {
      field,
      async whenQuiescent() { await Promise.allSettled([...pendingEntries]); },
      get focused() { return activeDraft; },
      resume() {
        if (activeDraft && field.isConnected && document.activeElement !== field) {
          field.focus({ preventScroll: true });
        }
      },
      close() {
        resize?.disconnect();
        window.removeEventListener("resize", position);
        window.removeEventListener("scroll", position, true);
        for (const [property, value, priority] of originalSizing) {
          if (value) composer.style.setProperty(property, value, priority);
          else composer.style.removeProperty(property);
        }
        field.remove();
      },
    };
  }

  async function sendQueueHead(id = queue[0]?.id, steer = false) {
    if (!context.active()) return false;
    if (!stateLoaded || sendingItemId || enqueueRunning || interruptRunning
      || routeSyncRunning || conversationKey() !== activeKey || (queuePaused && !steer)) return;

    const key = activeKey;
    const item = queue.find(candidate => candidate.id === id);
    if (!item) return;
    if (!item.text.trim() && !item.attachments?.length) {
      queue = queue.filter(candidate => candidate.id !== item.id);
      await persistQueue();
      renderQueue();
      schedulePump();
      return;
    }

    const composer = findComposerInput();
    if (!composer || hasComposerContext(composer)) return;
    const readySnapshot = lifecycleSnapshot();
    if (!steer && (nativeSubmissionPending()
      || !queueCanAdvance(readySnapshot, COMPLETE_SETTLE_MS))) return;
    // A focused app mention contains structured editor nodes; wait for blur
    // rather than flattening it into a temporary plain-text draft field.
    if (composerMentions(composer).length && (document.activeElement === composer
      || composer.contains(document.activeElement))) return;
    let sendingDraft = null;
    let draft = composerText(composer);
    let draftMentions = composerMentions(composer);
    let composerReplaced = false;
    let restoredContext = null;
    const focused = document.activeElement;
    window.dispatchEvent(new Event("ghrc:before-composer-send"));
    sendingItemId = item.id;
    renderQueue();

    try {
      if (steer && responseIsActive(composer)) {
        const stop = findStopButton(composer);
        if (!stop || stop.disabled || stop.getAttribute("aria-disabled") === "true") return;
        stop.click();
        const stopDeadline = Date.now() + SUBMIT_TIMEOUT_MS;
        while (Date.now() < stopDeadline) {
          if (!context.active() || key !== activeKey || conversationKey() !== key || routeSyncRunning
            || composer !== findComposerInput() || !composer.isConnected) return;
          const sendButton = findSendButton(composer);
          const sendReady = Boolean(sendButton && !sendButton.disabled
            && sendButton.getAttribute("aria-disabled") !== "true");
          if (queueSendCanProceed(responseIsActive(composer), sendReady, true)) break;
          await new Promise(resolve => window.setTimeout(resolve, 80));
        }
        const sendButton = findSendButton(composer);
        const sendReady = Boolean(sendButton && !sendButton.disabled
          && sendButton.getAttribute("aria-disabled") !== "true");
        if (!queueSendCanProceed(responseIsActive(composer), sendReady, true)) return;
      }
      if (!context.active() || key !== activeKey || conversationKey() !== key || routeSyncRunning
        || composer !== findComposerInput() || !composer.isConnected
        || !queue.some(candidate => candidate.id === item.id)) return;
      draft = composerText(composer);
      draftMentions = composerMentions(composer);
      const beforeUserTurns = roleTurns("user").length;
      if (hasComposerContext(composer)) return;
      sendingDraft = createSendingDraft(composer);
      composerReplaced = true;
      if (!await restoreAttachments(item, composer)) return;
      restoredContext = composerContext(composer);
      if (!await replaceComposerText(composer, item.text, item.mentions || [], () => sendingDraft?.resume())) return;
      restoredContext.mentions = item.mentions || [];

      const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
      let sendButton = findSendButton(composer);
      while (
        Date.now() < deadline
        && (
          !sendButton
          || sendButton.disabled
          || sendButton.getAttribute("aria-disabled") === "true"
        )
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 80));
        sendButton = findSendButton(composer);
      }

      if (
        !sendButton
        || sendButton.disabled
        || sendButton.getAttribute("aria-disabled") === "true"
      ) {
        return;
      }

      if (!await prepareNormalReasoning(composer)) return;
      if (!context.active() || (queuePaused && !steer) || key !== activeKey || conversationKey() !== key
        || sendButton !== findSendButton(composer)
        || routeSyncRunning || !queueSendCanProceed(responseIsActive(composer), true, steer)
        || !textMatchesComposer(composer, item.text)
        || !mentionsMatch(composer, item.mentions || [])
        || !contextMatches(restoredContext, composer)) return;
      if (!steer) {
        // Restoring attachments/text yields to React. Work or a newer turn can
        // appear during that gap, even while a Send button remains enabled.
        const currentSnapshot = lifecycleSnapshot();
        if (nativeSubmissionPending()
          || !queueCanAdvance(currentSnapshot, COMPLETE_SETTLE_MS)
          || currentSnapshot.latestUser !== readySnapshot.latestUser
          || currentSnapshot.latestAssistant !== readySnapshot.latestAssistant) return;
      }
      if (!clickNormalSend(sendButton)) return;

      if (!await waitForSubmission(composer, item.text, beforeUserTurns)) return;

      // A first send can create a conversation while submission is pending.
      // Only acknowledge the same item if it migrated with that new chat.
      if (key !== activeKey && !(key.startsWith("new:")
        && activeKey.startsWith("conversation:")
        && queue.some((candidate) => candidate.id === item.id))) return;
      if (queue[0]?.id === item.id) queue.shift();
      else queue = queue.filter((candidate) => candidate.id !== item.id);
      completionCandidateSince = null;
      await persistQueue();
    } finally {
      const sameConversation = key === activeKey || (key.startsWith("new:")
        && activeKey.startsWith("conversation:") && conversationKey() === activeKey);
      if (composerReplaced && item.attachments?.length && sameConversation
        && composer === findComposerInput() && queue.some(candidate => candidate.id === item.id)) {
        for (const button of restoredContext?.files || []) {
          if (button.isConnected) button.click();
        }
      }
      try {
        // Never restore a draft while an overlay Enter is still persisting.
        await sendingDraft?.whenQuiescent();
        if (composerReplaced && sameConversation && conversationKey() === activeKey
          && composer === findComposerInput()) {
          const current = composerText(composer);
          const extra = current.trim() && !textMatchesComposer(composer, item.text) ? current : "";
          // An overlay's text is authoritative; retry restoration if the user
          // typed another character while the native editor was being updated.
          for (let attempt = 0; attempt < 12; attempt++) {
            const latest = sendingDraft?.field.value ?? draft;
            const restored = extra ? (latest ? `${latest}\n${extra}` : extra) : latest;
            await replaceComposerText(composer, restored, moveMentions(draftMentions, draft, restored),
              () => sendingDraft?.resume());
            if (!sendingDraft || latest === sendingDraft.field.value) break;
          }
          if (sendingDraft?.focused || focused === composer) {
            composer.focus({ preventScroll: true });
          } else if (focused?.isConnected && focused !== sendingDraft?.field) {
            focused.focus({ preventScroll: true });
          }
        }
      } finally {
        sendingDraft?.close();
      }
      if (sameConversation && queue.some((candidate) => candidate.id === item.id)) {
        // An unconfirmed send must require a deliberate retry, even if the
        // site cleared the composer. Preserve any draft typed in the meantime.
        queuePaused = true;
        await persistQueue();
      }
      sendingItemId = null;
      renderQueue();
      scheduleMount();
      schedulePump();
    }
  }

  function evaluatePump() {
    if (!context.active()) return;
    reconcileEnterDraft();
    if (!stateLoaded || !queue.length || sendingItemId || queuePaused || routeSyncRunning || enqueueRunning || enterPending || interruptRunning
      || globalThis.__ghrcReasoningPolicy?.isSelecting()) {
      completionCandidateSince = null;
      return;
    }

    const composer = findComposerInput();
    if (!composer || nativeSubmissionPending()) {
      completionCandidateSince = null;
      return;
    }

    const snapshot = lifecycleSnapshot();
    const structurallyReady = queueCanAdvance(snapshot, COMPLETE_SETTLE_MS);
    if (!structurallyReady) {
      completionCandidateSince = null;
      return;
    }

    if (completionCandidateSince === null
      || completionCandidateUser !== snapshot.latestUser
      || completionCandidateAssistant !== snapshot.latestAssistant) {
      completionCandidateSince = Date.now();
      completionCandidateUser = snapshot.latestUser;
      completionCandidateAssistant = snapshot.latestAssistant;
      return;
    }

    const settledMs = Date.now() - completionCandidateSince;
    if (!queueCanAdvance(snapshot, settledMs)) return;
    void context.run(() => sendQueueHead());
  }

  function schedulePump() {
    if (!context.active() || pumpScheduleHandle !== null) return;
    // An occluded window can stop rendering frames while its tab is still visible.
    // Keep queue delivery independent of the UI's animation-frame callbacks.
    pumpScheduleHandle = window.setTimeout(() => {
      pumpScheduleHandle = null;
      evaluatePump();
    }, 0);
  }

  async function queueComposerEnter(composer, text, key, startingChat, appendedTo) {
    const contextRequest = captureComposerContext(composer);
    enterPending++;
    pendingEnterTexts.add(text);
    const request = enterChain.catch(() => {}).then(async () => {
      await queueStateRequest;
      // Native submission may still leave its text in the editor when the
      // user starts typing the next message. Keep the full text if it failed.
      const submitted = appendedTo && (roleTurns("user").length > appendedTo.userTurns
        || await waitForSubmission(composer, appendedTo.text, appendedTo.userTurns));
      const deadline = Date.now() + SUBMIT_TIMEOUT_MS;
      while (context.active() && routeSyncRunning && Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 20));
      }
      const currentKey = conversationKey();
      if (startingChat && currentKey.startsWith("conversation:")) key = currentKey;
      if (!context.active() || !stateLoaded || routeSyncRunning
        || conversationKey() !== key || composer !== findComposerInput()) return;
      if (activeKey !== key) await syncConversationKey();
      if (context.active() && activeKey === key && composer === findComposerInput()) {
        const snapshot = await contextRequest;
        if (!snapshot || !contextMatches(snapshot.state, composer)) return;
        const payload = queuedComposerPayload(submitted ? text.slice(appendedTo.text.length) : text, snapshot);
        const queued = await enqueueText(payload.text, snapshot.attachments, payload.mentions);
        if (queued && !await clearComposerContext(snapshot, composer)) {
          queuePaused = true;
          await persistQueue();
        }
        if (queued && composer === findComposerInput() && textMatchesComposer(composer, text)
          && mentionsMatch(composer, snapshot.mentions)) {
          // Preserve any focus change during the asynchronous clear.
          await replaceComposerText(composer, "");
        }
      }
    });
    enterChain = request;
    try {
      await request;
    } finally {
      enterPending--;
      pendingEnterTexts.delete(text);
      scheduleMount();
      schedulePump();
    }
  }

  function nativeSubmissionPending() {
    if (!nativeSubmission) return false;
    const key = conversationKey();
    if ((nativeSubmission.key !== key && !(nativeSubmission.key.startsWith("new:") && key.startsWith("conversation:")))
      || Date.now() >= nativeSubmission.deadline || roleTurns("user").length > nativeSubmission.userTurns) {
      nativeSubmission = null;
      return false;
    }
    nativeSubmission.key = key;
    return true;
  }

  function observeNativeSend(event) {
    if (!context.active() || event.defaultPrevented) return;
    const button = event.target?.closest?.("button");
    if (!button || !findComposerForm(button)) return;
    const composer = findComposerInput();
    const send = findSendButton(composer);
    if (button !== send || send.disabled || send.getAttribute("aria-disabled") === "true") return;
    nativeSubmission = {
      key: conversationKey(),
      userTurns: roleTurns("user").length,
      deadline: Date.now() + SUBMIT_TIMEOUT_MS,
    };
    const text = normalizedText(composerText(composer));
    nativeDraft = text && !hasComposerContext(composer) && !composerMentions(composer).length
      ? { ...nativeSubmission, composer, text, appended: false } : null;
    if (!event.isTrusted) window.dispatchEvent(new Event("ghrc:composer-submission"));
  }

  function reconcileEnterDraft() {
    if (!enterDraft) return;
    const { composer, text, key, pathname, turns, until } = enterDraft;
    const currentKey = conversationKey();
    const firstConversation = pathname === "/" && !turns.length
      && currentKey.startsWith("conversation:");
    if (Date.now() >= until || composer !== findComposerInput()
      || !textMatchesComposer(composer, text) || hasComposerContext(composer)
      || composerMentions(composer).length
      || (currentKey !== key && !firstConversation)
      || (currentKey === key && location.pathname !== pathname)) {
      enterDraft = null;
      return;
    }

    // Require a new, exact user turn. A Stop button, an old identical prompt,
    // or an editor that the host never acknowledged is not proof of delivery.
    const after = roleTurns("user");
    if (after.length <= turns.length) return;
    if (after.length !== turns.length + 1 || turns.some((turn, index) => after[index] !== turn)) {
      enterDraft = null;
      return;
    }
    const latest = after.at(-1);
    const selector = '[data-message-author-role="user"]';
    const body = latest.matches(selector) ? latest : latest.querySelector(selector);
    if (normalizedText(body?.innerText).trim() !== text.trim()) return;
    if (!composer.contains(document.activeElement)) {
      enterDraft = null;
      return;
    }
    // Give ChatGPT its normal opportunity to clear first, then use its undoable
    // editor transaction. Any intervening input invalidates this snapshot.
    const clearAt = enterDraft.clearAt ??= Date.now() + PUMP_INTERVAL_MS;
    if (Date.now() < clearAt) return;
    enterDraft = null;
    void context.run(() => replaceComposerText(composer, ""));
  }

  function observeDraftAppend(event) {
    if (enterDraft?.composer.contains(event.target)) enterDraft = null;
    if (!context.active() || !nativeDraft || !nativeDraft.composer.contains(event.target)
      || nativeDraft.appended) return;
    const { composer, text, deadline } = nativeDraft;
    // Keep the full draft when the user replaces or edits the submitted text.
    // Only a real edit at the end of the still-visible submitted draft starts
    // a distinct follow-up before ChatGPT has cleared its editor.
    const selection = window.getSelection();
    let atEnd = composer.selectionStart === text.length && composer.selectionEnd === text.length;
    if (composer.isContentEditable && selection?.isCollapsed && composer.contains(selection.anchorNode)) {
      const tail = selection.getRangeAt(0).cloneRange();
      tail.setEnd(composer, composer.childNodes.length);
      atEnd = !tail.toString();
    }
    if (event.isTrusted && event.inputType?.startsWith("insert") && atEnd
      && Date.now() < deadline && textMatchesComposer(composer, text)) nativeDraft.appended = true;
    else nativeDraft = null;
  }

  function composerAutocompleteIsOpen(composer) {
    // The composer owns Enter while its plugin/file suggestions are open.
    // Modern ChatGPT portals use plain buttons rather than ARIA menu items.
    const activeOption = document.getElementById(composer.getAttribute('aria-activedescendant') || '');
    if (isVisible(activeOption) && !activeOption.closest('[inert]')) return true;
    if (composer.getAttribute('aria-expanded') === 'true') {
      for (const id of (composer.getAttribute('aria-controls') || '').split(/\s+/)) {
        const popup = document.getElementById(id);
        if (isVisible(popup) && !popup.closest('[inert]')) return true;
      }
    }
    return [...document.querySelectorAll('[data-mention-list-scroll-area]')]
      .some(popup => isVisible(popup) && !popup.closest('[inert]')
        && getComputedStyle(popup).visibility !== 'hidden');
  }

  function focusLowestPriorityQueuedMessage() {
    const item = queue.at(-1);
    if (!item) return false;

    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      renderQueue();
      panel = document.getElementById(PANEL_ID);
    }
    const row = [...(panel?.querySelectorAll(".ghrc-message-queue-item") || [])]
      .find(candidate => candidate.dataset.queueId === item.id);
    const editor = row?.querySelector(".ghrc-message-queue-editor");
    if (!editor || editor.disabled) return false;

    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
    return true;
  }

  function handleComposerKeydown(event) {
    if (!context.active()) return;
    const composer = event.target?.closest?.('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
    if (!composer || composer !== findComposerInput()) return;

    if (event.key === "ArrowUp") {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing
        || composerAutocompleteIsOpen(composer) || composerText(composer).trim() || hasComposerContext(composer)
        || !stateLoaded || routeSyncRunning || activeKey !== conversationKey() || !queue.length) return;
      if (!focusLowestPriorityQueuedMessage()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (!shouldQueueComposerEnter(event)) return;
    if (composerAutocompleteIsOpen(composer)) return;
    const text = normalizedText(composerText(composer));
    if (event.repeat || sendingItemId || pendingEnterTexts.has(text) || enqueueRunning || interruptRunning) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const snapshot = lifecycleSnapshot();
    const composerState = composerContext(composer);
    const hasMessage = Boolean(text.trim() || composerState.files.length || composerState.quote
      || composerState.selections.length || composerState.standaloneMentions.length);
    const submissionPending = nativeSubmissionPending();
    // An idle overview must send its first prompt natively, even before storage
    // loads or while placeholder turn markup is present. A temporary chat or a
    // newly submitted conversation can already be busy without a conversation ID.
    const firstOverviewPrompt = !conversationIdFromPath() && !snapshot.responseActive
      && !snapshot.userTurns && !submissionPending && !queue.length && !enterPending;
    const idleConversation = !submissionPending && stateLoaded
      && activeKey === conversationKey() && !queue.length && !enterPending && !routeSyncRunning
      && queueCanAdvance(snapshot, COMPLETE_SETTLE_MS);
    const send = (firstOverviewPrompt || idleConversation) && hasMessage && findSendButton(composer);
    if (send && !send.disabled && send.getAttribute("aria-disabled") !== "true") {
      if (globalThis.__ghrcReasoningPolicy?.deferEnter(event, composer)) return;
      window.dispatchEvent(new Event("ghrc:before-composer-send"));
      event.preventDefault();
      event.stopImmediatePropagation();
      // Invoke the verified Send control. ChatGPT's Enter handler can take
      // a different action from the control displayed by the composer.
      enterDraft = text.trim() && !hasComposerContext(composer) && !composerMentions(composer).length
        ? { composer, text, key: conversationKey(), pathname: location.pathname,
            turns: roleTurns("user"), until: Date.now() + SUBMIT_TIMEOUT_MS }
        : null;
      if (!clickNormalSend(send)) enterDraft = null;
      return;
    }

    window.dispatchEvent(new Event("ghrc:before-composer-send"));
    event.preventDefault();
    event.stopImmediatePropagation();
    const key = conversationKey();
    const startingChat = key.startsWith("new:") && (submissionPending || snapshot.userTurns > 0);
    if (submissionPending && nativeDraft?.composer === composer && text === nativeDraft.text
      && !hasComposerContext(composer)) return;
    const appendedTo = nativeDraft?.appended && nativeDraft.composer === composer
      && text.startsWith(nativeDraft.text) && !composerState.mentions.length ? nativeDraft : null;
    if (hasMessage) void context.run(() => queueComposerEnter(composer, text, key, startingChat, appendedTo));
  }
  // Capture before React's document/composer handlers can turn Enter into Stop
  // or ArrowUp into editing already-sent history.
  window.addEventListener("keydown", handleComposerKeydown, true);
  window.addEventListener("click", observeNativeSend, true);
  window.addEventListener("beforeinput", observeDraftAppend, true);
  window.addEventListener("ghrc:reasoning-selection-complete", schedulePump);

  document.addEventListener("input", (event) => {
    // A host clear is already handled; any edit (even a replacement with the
    // same text) means the user or another feature owns the current draft.
    if (enterDraft?.composer.contains(event.target)) enterDraft = null;
    if (nativeDraft?.composer.contains(event.target)
      && !normalizedText(composerText(nativeDraft.composer)).startsWith(nativeDraft.text)) nativeDraft = null;
    if (event.target?.closest?.('#prompt-textarea, [data-composer-markdown][contenteditable="true"]')) scheduleMount();
  }, true);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[QUEUE_BUTTON_SETTING_KEY]) {
      showQueueButton = Boolean(changes[QUEUE_BUTTON_SETTING_KEY].newValue);
      scheduleMount();
    }
    if (changes[QUEUE_MAX_HEIGHT_SETTING_KEY]) {
      queueMaxHeightPercent = normalizeQueueMaxHeightPercent(changes[QUEUE_MAX_HEIGHT_SETTING_KEY].newValue);
      renderQueue();
    }
    if (changes[PAUSED_STORAGE_KEY]
      && queuePaused !== Boolean(changes[PAUSED_STORAGE_KEY].newValue?.[activeKey])) {
      queuePaused = Boolean(changes[PAUSED_STORAGE_KEY].newValue?.[activeKey]);
      completionCandidateSince = null;
      renderQueue();
      schedulePump();
    }
    if (!changes[STORAGE_KEY]) return;
    const nextState = changes[STORAGE_KEY].newValue;
    if (!nextState || typeof nextState !== "object") return;
    const nextQueue = normalizeQueueItems(nextState[activeKey]);
    const queueWriteSignature = queueStorageSignature(nextState);
    if (pendingQueueStorageWrites.delete(queueWriteSignature)) {
      return;
    }
    if (JSON.stringify(nextQueue) === JSON.stringify(storageCopy())) return;

    queue = nextQueue;
    completionCandidateSince = null;
    renderQueue();
    schedulePump();
  });

  const observer = new MutationObserver(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      void context.run(() => syncConversationKey());
    }
    if (pendingImagePaste) composerContext();
    scheduleMount();
    schedulePump();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-disabled", "aria-label", "disabled", "data-testid", "data-message-status", "data-state", "data-ghrc-hide-dictation"],
  });

  const pumpInterval = window.setInterval(schedulePump, PUMP_INTERVAL_MS);
  window.addEventListener("resize", scheduleMount);
  document.addEventListener("visibilitychange", schedulePump);
  context.onStop(() => {
    // An extension reload stops observers while React keeps updating the page.
    // Do not leave an empty/interrupt hat beside a later native Send button.
    document.getElementById(INTERRUPT_BUTTON_ID)?.remove();
    document.getElementById(QUEUE_BUTTON_ID)?.remove();
    window.removeEventListener("keydown", handleComposerKeydown, true);
    window.removeEventListener("click", observeNativeSend, true);
    window.removeEventListener("beforeinput", observeDraftAppend, true);
    observer.disconnect();
    queueResizeObserver?.disconnect();
    window.removeEventListener("resize", scheduleMount);
    clearInterval(pumpInterval);
    if (capturedFilesSweepTimer !== null) clearTimeout(capturedFilesSweepTimer);
    capturedFiles.clear();
    pendingImagePaste = null;
    if (pumpScheduleHandle !== null) window.clearTimeout(pumpScheduleHandle);
    document.removeEventListener("visibilitychange", schedulePump);
    if (saveTimer !== null) clearTimeout(saveTimer);
  });
  window.addEventListener("popstate", () => void context.run(syncConversationKey));
  window.addEventListener("ghrc:route-change", () => void context.run(syncConversationKey));
  window.addEventListener("pageshow", () => {
    void context.run(() => syncConversationKey());
    scheduleMount();
    schedulePump();
  });

  queueStateRequest = context.run(() => loadQueueState());
})();
