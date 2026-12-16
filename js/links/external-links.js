(() => {
  const EXTERNAL_WARNING_SETTING_KEY = "skipExternalSiteWarning";
  const HISTORY_MODAL_SETTING_KEY = "dismissHistoryRateLimitModal";
  const STRIP_UTM_TRACKING_SETTING_KEY = "stripUtmTracking";
  const USER_MESSAGE_SELECTOR = '[data-message-author-role="user"], [data-conversation-role="user"], [data-author-role="user"], [data-testid="user-message"], [data-markdown-text-tone="user-message"]';
  const TEXT_FLOW_SELECTOR = 'span[data-d-text-flow="word"], span[data-d-text-flow="run"]';
  const MODAL_ID = "modal-conversation-history-rate-limit";
  const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';
  const EXTERNAL_DIALOG_TITLE = "External site";
  const OPEN_LINK_LABEL = "Open link";
  const HISTORY_MODAL_DISMISS_LABEL = "Got it";
  const handledExternalDialogs = new WeakSet();
  const handledHistoryModals = new WeakSet();
  let externalWarningEnabled = false;
  let historyModalEnabled = false;
  let stripUtmTrackingEnabled = false;
  let modalWasSuppressed = false;
  let newTabsEnabled = true;
  let splitViewEnabled = false;
  let splitViewOnLeft = false;
  let previewPanel = null;
  let previewLink = null;
  let nativeSplitRequest = 0;
  let previewWatch = null;
  // Open tabs retain their content scripts after an extension reload. Resolve
  // this stable URL now, while getURL still has a valid extension context.
  const previewHostURL = chrome.runtime.getURL("link-preview.html");
  let previewWidthPx = null;
  let githubPreviewGeneration = 0;
  const cleanedLinkHrefs = new WeakMap();
  const linkActions = new WeakMap();
  const actionSources = new WeakMap();
  const linkPunctuation = new WeakMap();

  async function savePreviewWidth() {
    if (!Number.isFinite(previewWidthPx)) return;
    try {
      await chrome.storage.local.set({ linkPreviewWidth: Math.round(previewWidthPx) });
    } catch {
      // A reloaded extension can invalidate this tab's storage API synchronously.
    }
  }

  async function unwatchLinkPreview(previewId) {
    try {
      await chrome.runtime.sendMessage({ type: "unwatch-link-preview", previewId });
    } catch {
      // Local preview cleanup must still work after an extension reload.
    }
  }

  function normalizedText(element) {
    return (element.textContent || "").replace(/\s+/g, " ").trim();
  }

  function findExactControl(dialog, label) {
    return [...dialog.querySelectorAll('button, a[href], [role="button"]')]
      .find((control) => normalizedText(control) === label);
  }

  function approveExternalSiteDialog(dialog) {
    if (!externalWarningEnabled || handledExternalDialogs.has(dialog)) return;

    const title = [...dialog.querySelectorAll('h1, h2, h3, h4, [role="heading"]')]
      .find((heading) => normalizedText(heading) === EXTERNAL_DIALOG_TITLE);
    const openLink = findExactControl(dialog, OPEN_LINK_LABEL);
    if (!title || !openLink) return;

    handledExternalDialogs.add(dialog);
    openLink.click();
  }

  function inspectDialogs(node) {
    if (!externalWarningEnabled || !(node instanceof Element)) return;
    const dialogs = new Set();
    if (node.matches(DIALOG_SELECTOR)) dialogs.add(node);
    const containingDialog = node.closest(DIALOG_SELECTOR);
    if (containingDialog) dialogs.add(containingDialog);
    for (const dialog of node.querySelectorAll(DIALOG_SELECTOR)) dialogs.add(dialog);
    for (const dialog of dialogs) approveExternalSiteDialog(dialog);
  }

  function suppressHistoryRateLimitModal() {
    if (!historyModalEnabled) return;
    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;

    modalWasSuppressed = true;
    const dismissControl = findExactControl(modal, HISTORY_MODAL_DISMISS_LABEL);
    if (dismissControl && !handledHistoryModals.has(modal)) {
      handledHistoryModals.add(modal);
      dismissControl.click();
    }
    modal.style.setProperty("display", "none", "important");
    for (const element of [document.documentElement, document.body]) {
      if (!element) continue;
      element.style.setProperty("overflow", "auto", "important");
      element.style.setProperty("pointer-events", "auto", "important");
      element.style.setProperty("touch-action", "auto", "important");
    }
    if (document.body) {
      document.body.removeAttribute("data-scroll-locked");
      document.body.removeAttribute("data-scroll-lock");
      document.body.removeAttribute("inert");
    }
    for (const element of document.querySelectorAll("body > div")) {
      if (element === modal) continue;
      if (getComputedStyle(element).pointerEvents === "none") {
        element.style.setProperty("pointer-events", "auto", "important");
      }
    }
  }

  function stripTrackingFromUrl(url) {
    if (!stripUtmTrackingEnabled || !["http:", "https:"].includes(url.protocol)) return url;

    const parts = url.search.slice(1).split("&");
    const clean = parts.filter((part) => {
      const key = part.split("=", 1)[0];
      let name = key;
      try { name = decodeURIComponent(key); } catch { /* Keep the undecodable name. */ }
      return !name.toLowerCase().startsWith("utm_");
    });
    if (clean.length !== parts.length) url.search = clean.join("&");
    return url;
  }

  function copyDestination(href) {
    if (!stripUtmTrackingEnabled) return href;
    try {
      return stripTrackingFromUrl(new URL(href)).href;
    } catch {
      return href;
    }
  }

  function stripTrackingFromLink(link) {
    if (!stripUtmTrackingEnabled || !(link instanceof HTMLAnchorElement)) return;

    let url;
    try {
      url = new URL(link.href);
    } catch {
      return;
    }
    const cleanHref = stripTrackingFromUrl(url).href;
    if (cleanHref !== link.href) {
      cleanedLinkHrefs.set(link, { original: link.getAttribute("href"), clean: cleanHref });
      link.href = cleanHref;
    }
  }

  function stripTrackingFromLinks(node) {
    if (!stripUtmTrackingEnabled || !(node instanceof Element)) return;
    if (node.matches("a[href]")) stripTrackingFromLink(node);
    node.querySelectorAll("a[href]").forEach(stripTrackingFromLink);
  }

  function isPlainPrimaryActivation(event) {
    return event.button === 0
      && !event.metaKey
      && !event.ctrlKey
      && !event.shiftKey
      && !event.altKey;
  }

  function externalUrlForLink(link) {
    if (
      !(link instanceof HTMLAnchorElement)
      || link.hasAttribute("download")
      || link.closest("#github-repositories-for-chatgpt, #ghrc-pinned-issues, #ghrc-highlighted-pages, #ghrc-link-preview, .ghrc-link-actions")
    ) return null;

    let url;
    try {
      url = new URL(link.href, window.location.href);
    } catch {
      return null;
    }
    if (!["http:", "https:"].includes(url.protocol) || url.origin === window.location.origin) return null;
    return url;
  }

  function openExternalLink(event, link) {
    if (
      (!externalWarningEnabled && !newTabsEnabled)
      || !isPlainPrimaryActivation(event)
    ) return false;

    const url = externalUrlForLink(link);
    if (!url) return false;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (newTabsEnabled) window.open(url.href, "_blank", "noopener,noreferrer");
    else window.location.assign(url.href);
    return true;
  }

  // DIL document/source cards are React pressables without an href. When the
  // same document is already open beside chat, React can treat another card
  // click as selecting the current item instead of opening its external URL.
  function openExternalCard(event) {
    if (!newTabsEnabled || !isPlainPrimaryActivation(event)) return false;
    const card = event.target.closest?.('[data-d-component="pressable"]');
    if (!card || !card.closest('main, [role="dialog"]')
        || card.closest('#ghrc-link-preview, .ghrc-link-actions')
        || event.target.closest?.('a[href], input, textarea, select, [contenteditable="true"]')) return false;
    // Nested buttons retain their own actions, such as expanding card details.
    const control = event.target.closest?.('button, [role="button"]');
    if (control && control !== card) return false;

    card.dispatchEvent(new Event(card.closest('[role="dialog"]')
      ? "ghrc-resolve-citation-url" : "ghrc-resolve-item-url", { bubbles: true }));
    let url;
    try { url = new URL(card.getAttribute("data-ghrc-citation-url")); } catch { return false; }
    if (!["http:", "https:"].includes(url.protocol) || url.origin === window.location.origin
        || url.username || url.password) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.open(stripTrackingFromUrl(url).href, "_blank", "noopener,noreferrer");
    return true;
  }

  function closeLinkPreview(restoreFocus = true) {
    const hadPreview = Boolean(previewPanel);
    nativeSplitRequest += 1;
    githubPreviewGeneration += 1;
    if (previewWatch) {
      void unwatchLinkPreview(previewWatch.id);
      previewWatch = null;
    }
    previewPanel?.remove();
    previewPanel = null;
    // Only touch the host document when a preview actually existed.
    if (hadPreview) document.documentElement.style.removeProperty("--ghrc-preview-width");
    document.documentElement.removeAttribute("data-ghrc-link-preview");
    if (restoreFocus && previewLink?.isConnected) {
      try {
        previewLink.focus({ preventScroll: true });
      } catch {
        previewLink.focus();
      }
    }
    previewLink = null;
  }

  function preserveReadingPosition(anchor, change) {
    const before = anchor?.isConnected ? anchor.getBoundingClientRect().top : null;
    change();
    if (before === null) return;
    requestAnimationFrame(() => {
      if (!anchor?.isConnected) return;
      const delta = anchor.getBoundingClientRect().top - before;
      if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
    });
  }

  // Browser-native split view narrows the *tab* rather than our page panel.
  // ChatGPT can reflow messages or replace its scroll pane at that breakpoint.
  // Keep the first visible reading block in place across that brief transition.
  function preserveConversationScrollForNativeSplit(link) {
    const blocksSelector = "p, li, pre, h1, h2, h3, h4, h5, h6";
    const conversationRoot = () => document.querySelector('[aria-label="Conversation"]')
      || link?.closest?.("main") || document.querySelector("main");
    const scrollContainer = element => {
      for (let node = element; node; node = node.parentElement) {
        if (node === document.scrollingElement) return node;
        const overflow = getComputedStyle(node).overflowY;
        if (/^(auto|scroll|overlay)$/.test(overflow) && node.scrollHeight > node.clientHeight + 1) {
          return node;
        }
      }
      return document.scrollingElement;
    };
    const root = conversationRoot();
    if (!root) return { restore() {}, stop() {} };
    const originalContainer = scrollContainer(link?.closest?.("main") ? link : root);
    const viewport = originalContainer === document.scrollingElement
      ? { top: 0, bottom: innerHeight } : originalContainer.getBoundingClientRect();
    const blocks = [...root.querySelectorAll(blocksSelector)];
    const anchor = blocks.find(block => {
      const rect = block.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > viewport.top + 8 && rect.top < viewport.bottom - 8;
    }) || (link?.isConnected ? link : null);
    if (!anchor) return { restore() {}, stop() {} };

    const originalTop = anchor.getBoundingClientRect().top;
    const originalScrollTop = originalContainer.scrollTop;
    const path = location.pathname;
    const turn = anchor.closest('[data-testid^="conversation-turn-"]');
    const turnId = turn?.getAttribute("data-testid");
    const turnIndex = turn ? [...turn.querySelectorAll(blocksSelector)].indexOf(anchor) : -1;
    const blockIndex = blocks.indexOf(anchor);
    const currentAnchor = () => {
      if (anchor.isConnected) return anchor;
      if (turnId && turnIndex >= 0) {
        const matchingTurn = [...document.querySelectorAll('[data-testid^="conversation-turn-"]')]
          .find(node => node.getAttribute("data-testid") === turnId);
        const matchingBlock = matchingTurn?.querySelectorAll(blocksSelector)[turnIndex];
        if (matchingBlock) return matchingBlock;
      }
      return conversationRoot()?.querySelectorAll(blocksSelector)[blockIndex] || null;
    };

    let stopped = false;
    let scheduled = false;
    const abort = new AbortController();
    let observer;
    let timeout;
    function stop() {
      if (stopped) return;
      stopped = true;
      abort.abort();
      observer?.disconnect();
      clearTimeout(timeout);
    }
    function apply() {
      if (stopped) return;
      if (location.pathname !== path) { stop(); return; }
      const block = currentAnchor();
      const container = scrollContainer(block || conversationRoot());
      if (!container) return;
      if (!block) {
        if (container !== originalContainer) container.scrollTop = originalScrollTop;
        return;
      }
      const delta = block.getBoundingClientRect().top - originalTop;
      if (Math.abs(delta) > 1) container.scrollTop += delta / (container.currentCSSZoom || 1);
    }
    function restore() {
      if (stopped || scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => { scheduled = false; apply(); });
    }
    window.addEventListener("resize", restore, { signal: abort.signal });
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      window.addEventListener(type, stop, { capture: true, signal: abort.signal });
    }
    // Observe replacement of the conversation DOM as well as resize. The
    // bounded timeout prevents a delayed split from pinning subsequent reads.
    observer = new MutationObserver(restore);
    observer.observe(document.body, { childList: true, subtree: true });
    timeout = setTimeout(stop, 1600);
    for (const delay of [0, 80, 250, 600, 1100]) setTimeout(restore, delay);
    return { restore, stop };
  }

  function previewWidthBounds() {
    const min = Math.min(360, Math.max(260, window.innerWidth * 0.35));
    const max = Math.max(min, window.innerWidth - Math.min(420, window.innerWidth * 0.35));
    return { min, max };
  }

  function clampPreviewWidth(value) {
    const { min, max } = previewWidthBounds();
    return Math.min(max, Math.max(min, value));
  }

  function applyPreviewWidth() {
    // Changing a root-level custom property forces ChatGPT to recalculate
    // styles even when our sidebar is closed. Defer until there is a panel.
    if (!previewPanel) return;
    if (!Number.isFinite(previewWidthPx)) {
      document.documentElement.style.removeProperty("--ghrc-preview-width");
      return;
    }
    previewWidthPx = clampPreviewWidth(previewWidthPx);
    document.documentElement.style.setProperty("--ghrc-preview-width", `${Math.round(previewWidthPx)}px`);
  }

  function resizePreview(width, handle) {
    preserveReadingPosition(previewLink, () => {
      previewWidthPx = clampPreviewWidth(width);
      applyPreviewWidth();
      handle?.setAttribute("aria-valuenow", String(Math.round(previewWidthPx)));
    });
  }

  function createPreviewResizer() {
    const handle = document.createElement("div");
    handle.className = "ghrc-preview-resizer";
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", "Resize website sidebar");
    handle.tabIndex = 0;

    const currentWidth = () => previewPanel?.getBoundingClientRect().width
      || (Number.isFinite(previewWidthPx) ? previewWidthPx : Math.min(window.innerWidth * 0.48, 800));
    handle.setAttribute("aria-valuemin", String(Math.round(previewWidthBounds().min)));
    handle.setAttribute("aria-valuemax", String(Math.round(previewWidthBounds().max)));
    handle.setAttribute("aria-valuenow", String(Math.round(currentWidth())));

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const onMove = (moveEvent) => resizePreview(
        splitViewOnLeft ? moveEvent.clientX : window.innerWidth - moveEvent.clientX,
        handle,
      );
      const onUp = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        void savePreviewWidth();
      };
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
    });

    handle.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const delta = splitViewOnLeft ? direction * 24 : -direction * 24;
      resizePreview(currentWidth() + delta, handle);
      void savePreviewWidth();
    });

    return handle;
  }

  function showLinkPreview(href, link, nativeGuide = false) {
    closeLinkPreview(false);
    previewLink = link;
    const panel = document.createElement("aside");
    panel.id = "ghrc-link-preview";
    panel.setAttribute("aria-label", "Linked website preview");
    const resizer = createPreviewResizer();
    const header = document.createElement("header");
    const url = new URL(href);
    let currentPreviewHref = href;
    const destination = document.createElement("a");
    destination.className = "ghrc-preview-destination";
    destination.href = href;
    destination.target = "_blank";
    destination.rel = "noopener noreferrer";
    const favicon = document.createElement("img");
    favicon.className = "ghrc-preview-favicon";
    favicon.src = new URL("/favicon.ico", url.origin).href;
    favicon.alt = "";
    favicon.referrerPolicy = "no-referrer";
    favicon.addEventListener("error", () => favicon.remove());
    const urlLabel = document.createElement("span");
    const displayHost = url.hostname.replace(/^www\./i, "");
    urlLabel.textContent = `${displayHost}${url.pathname === "/" ? "" : url.pathname}${url.hash}`;
    destination.append(favicon, urlLabel);
    destination.title = urlLabel.textContent;
    const copy = document.createElement("button");
    copy.className = "ghrc-preview-control";
    copy.type = "button";
    copy.title = "Copy link";
    copy.setAttribute("aria-label", "Copy link");
    copy.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg>';
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(copyDestination(currentPreviewHref));
      } catch {
        // Leave the preview open if clipboard access is unavailable.
      }
    });
    const open = document.createElement("a");
    open.className = "ghrc-preview-control";
    open.href = href;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.title = "Open in new tab";
    open.setAttribute("aria-label", "Open in new tab");
    open.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3h7v7M21 3l-11 11M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/></svg>';
    for (const control of [destination, open]) {
      control.addEventListener("click", (event) => {
        if (!isPlainPrimaryActivation(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        window.open(currentPreviewHref, "_blank", "noopener,noreferrer");
        if (control === open) closeLinkPreview(false);
      });
    }
    const close = document.createElement("button");
    close.className = "ghrc-preview-control";
    close.type = "button";
    close.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>';
    close.title = "Close website preview";
    close.setAttribute("aria-label", "Close website preview");
    close.addEventListener("click", closeLinkPreview);
    header.append(close, copy, open, destination);
    panel.append(resizer, header);


    if (nativeGuide) {
      const content = document.createElement("div");
      content.className = "ghrc-preview-content";
      content.setAttribute("aria-live", "polite");
      panel.append(content);
      showNativeSplitGuide(href, content);
    } else if (["github.com", "www.github.com"].includes(url.hostname)) {
      // GitHub blocks iframes; use its API immediately rather than waiting for a failed embed.
      const history = [];
      let index = -1;
      const navigation = document.createElement("nav");
      navigation.className = "ghrc-preview-navigation";
      navigation.setAttribute("aria-label", "Preview history");
      const back = document.createElement("button");
      const forward = document.createElement("button");
      for (const [button, label, path] of [
        [back, "Back", '<path d="M15 18l-6-6 6-6"/>'],
        [forward, "Forward", '<path d="M9 18l6-6-6-6"/>'],
      ]) {
        button.type = "button";
        button.className = "ghrc-preview-control";
        button.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
        button.title = label;
        button.setAttribute("aria-label", label);
        navigation.append(button);
      }
      header.insertBefore(navigation, destination);
      const content = document.createElement("div");
      content.className = "ghrc-preview-content";
      content.setAttribute("aria-live", "polite");
      panel.append(content);
      const visit = (nextHref, delta = 0) => {
        if (delta) {
          const target = index + delta;
          if (target < 0 || target >= history.length) return;
          index = target;
          nextHref = history[index];
        } else {
          const target = new URL(nextHref);
          if (target.protocol !== "https:" || !["github.com", "www.github.com"].includes(target.hostname)) return;
          history.splice(index + 1);
          history.push(target.href);
          index = history.length - 1;
        }
        currentPreviewHref = nextHref;
        destination.href = nextHref;
        destination.title = nextHref;
        open.href = nextHref;
        const target = new URL(nextHref);
        urlLabel.textContent = target.hostname.replace(/^www\./i, "") + target.pathname + target.hash;
        back.disabled = index === 0;
        forward.disabled = index >= history.length - 1;
        void loadGitHubPreview(nextHref, content, next => visit(next));
      };
      back.addEventListener("click", () => visit(null, -1));
      forward.addEventListener("click", () => visit(null, 1));
      visit(href);
    } else {
      const frame = document.createElement("iframe");
      frame.title = "Website preview: " + url.hostname;
      frame.referrerPolicy = "no-referrer";
      const watch = { id: `${Date.now()}:${nativeSplitRequest}`, href, link, panel };
      previewWatch = watch;
      // Mount the panel before checking isConnected, including when the API
      // throws synchronously after an extension reload.
      void Promise.resolve().then(async () => {
        try {
          await chrome.runtime.sendMessage({ type: "watch-link-preview", url: href, previewId: watch.id });
        } catch {
          // Keep usable embedded previews available if the worker is restarting.
        }
        if (previewWatch === watch && panel.isConnected) {
          // Host the remote frame in an extension page so ChatGPT's
          // frame-src policy does not reject ordinary sites and PDF viewers.
          try {
            frame.src = `${previewHostURL}#${encodeURIComponent(href)}`;
            panel.append(frame);
          } catch {
            const content = document.createElement("div");
            content.className = "ghrc-preview-content";
            content.setAttribute("role", "status");
            content.textContent = "Reload this chat to restore website previews.";
            panel.append(content);
          }
        }
      });
      frame.addEventListener("error", () => {
        if (previewWatch === watch) handleBlockedPreview();
      });
    }

    preserveReadingPosition(link, () => {
      previewPanel = panel;
      applyPreviewWidth();
      document.body.append(panel);
      document.documentElement.setAttribute("data-ghrc-link-preview", splitViewOnLeft ? "left" : "right");
    });
  }

  function handleBlockedPreview(error, destinationUrl) {
    if (!previewWatch) return;
    const { href, panel } = previewWatch;
    const hostname = new URL(href).hostname;
    if (hostname !== "github.com" && hostname !== "www.github.com") {
      const watch = previewWatch;
      previewWatch = null;
      void (async () => {
        try {
          const result = await chrome.runtime.sendMessage({
            type: "open-blocked-link-preview", url: href, previewId: watch.id,
          });
          if (!result?.ok) throw new Error("Could not open this website in a separate tab.");
          if (previewPanel === panel) closeLinkPreview(false);
        } catch {
          if (!panel.isConnected) return;
          panel.querySelector("iframe")?.remove();
          const content = document.createElement("div");
          content.className = "ghrc-preview-content";
          content.setAttribute("role", "status");
          content.textContent = "This website cannot load in the sidebar. Use Open in new tab to complete verification or view the page.";
          try {
            const target = new URL(destinationUrl || href);
            if (["https:", "http:"].includes(target.protocol) && !target.username && !target.password) {
              const open = document.createElement("a");
              open.href = target.href;
              open.target = "_blank";
              open.rel = "noopener noreferrer";
              open.textContent = "Open this link in a new tab";
              content.append(document.createElement("br"), open);
            }
          } catch {
            // The existing header control remains usable for the original URL.
          }
          panel.append(content);
        } finally {
          void unwatchLinkPreview(watch.id);
        }
      })();
      return;
    }
    if (!["net::ERR_BLOCKED_BY_RESPONSE", "net::ERR_BLOCKED_BY_CSP"].includes(error)) return;
    // GitHub's API is a fallback for a rejected embed, not the default view.
    void unwatchLinkPreview(previewWatch.id);
    previewWatch = null;
    panel.querySelector("iframe")?.remove();
    const content = document.createElement("div");
    content.className = "ghrc-preview-content";
    content.setAttribute("aria-live", "polite");
    content.textContent = "Loading GitHub preview…";
    panel.append(content);
    void loadGitHubPreview(href, content);
  }

  function githubPreviewLink(parent, title, href, navigate) {
    try {
      const url = new URL(href);
      if (!["http:", "https:"].includes(url.protocol)) return false;
      const anchor = document.createElement("a");
      anchor.href = url.href;
      anchor.textContent = title;
      anchor.rel = "noopener noreferrer";
      if (navigate && ["github.com", "www.github.com"].includes(url.hostname)) {
        anchor.addEventListener("click", event => {
          if (!isPlainPrimaryActivation(event)) return;
          event.preventDefault();
          navigate(url.href);
        });
      } else anchor.target = "_blank";
      parent.append(anchor);
      return true;
    } catch {
      return false;
    }
  }

  // Treat all remote Markdown and code as text, never injectable HTML.
  function githubPreviewMarkdown(parent, body, href, navigate) {
    const block = document.createElement("div");
    block.className = "ghrc-preview-markdown";
    parent.append(block);
    let code = null;
    for (const line of body.split(/\r?\n/).slice(0, 1800)) {
      if (/^\s*(\x60{3}|~~~)/.test(line)) {
        if (code) code = null;
        else {
          code = document.createElement("pre");
          block.append(code);
        }
        continue;
      }
      if (code) {
        code.append(document.createTextNode(line + "\n"));
        continue;
      }
      if (!line.trim()) continue;
      const heading = /^(#{1,6})\s+(.*)/.exec(line);
      const tag = heading ? "h" + Math.min(6, heading[1].length + 1) : "p";
      const element = document.createElement(tag);
      const value = heading ? heading[2] : line.replace(/^\s*[-*+]\s+/, "• ")
        .replace(/^\s*\d+\.\s+/, "• ").replace(/^>\s*/, "❯ ");
      // Linkify Markdown links; leave embedded HTML and images inert.
      const links = /(?<!!)\[([^\]]+)\]\((https?:\/\/[^)\s]+|(?:\.\.?\/)?[^)\s]+)\)/g;
      let position = 0;
      for (const match of value.matchAll(links)) {
        element.append(document.createTextNode(value.slice(position, match.index)));
        try {
          const target = new URL(match[2], href);
          if (!githubPreviewLink(element, match[1], target.href, navigate)) {
            element.append(document.createTextNode(match[0]));
          }
        } catch {
          element.append(document.createTextNode(match[0]));
        }
        position = match.index + match[0].length;
      }
      element.append(document.createTextNode(value.slice(position)));
      block.append(element);
    }
    if (body.split(/\r?\n/).length > 1800) {
      const note = document.createElement("p");
      note.textContent = "Markdown preview truncated. Open the full page for remaining lines.";
      block.append(note);
    }
  }

  async function loadGitHubPreview(href, content, navigate = null) {
    const generation = ++githubPreviewGeneration;
    content.textContent = "Loading GitHub preview…";
    try {
      const result = await chrome.runtime.sendMessage({ type: "load-github-link-preview", url: href });
      if (!content.isConnected || generation !== githubPreviewGeneration) return;
      if (!result?.ok) throw new Error(result?.error || "GitHub preview is unavailable.");
      content.replaceChildren();
      const appendText = (tag, value, parent = content) => {
        const element = document.createElement(tag);
        element.textContent = value;
        parent.append(element);
        return element;
      };
      if (result.subtitle) appendText("p", result.subtitle).className = "ghrc-preview-meta";
      if (result.title) appendText("h2", result.title);
      if (result.details) appendText("p", result.details);
      if (result.parentUrl) {
        const parent = document.createElement("p");
        githubPreviewLink(parent, "← Parent directory", result.parentUrl, navigate);
        content.append(parent);
      }
      if (result.body) githubPreviewMarkdown(content, result.body, href, navigate);
      if (result.image) {
        const image = document.createElement("img");
        image.src = result.image;
        image.alt = result.title || "GitHub image";
        image.className = "ghrc-preview-image";
        content.append(image);
      } else if (typeof result.text === "string") {
        if (result.markdown) githubPreviewMarkdown(content, result.text, href, navigate);
        else appendText("pre", result.text).className = "ghrc-preview-code";
      }
      if (result.entries?.length) {
        const entries = document.createElement("ul");
        entries.className = "ghrc-preview-entries";
        for (const entry of result.entries) {
          const item = document.createElement("li");
          if (!githubPreviewLink(item, entry.title, entry.url, navigate)) appendText("span", entry.title, item);
          if (entry.detail) appendText("small", entry.detail, item);
          entries.append(item);
        }
        content.append(entries);
      }
      for (const file of result.files || []) {
        const section = document.createElement("details");
        section.open = true;
        appendText("summary", file.filename + " (+" + file.additions + " −" + file.deletions + ")", section);
        appendText("pre", file.patch || "Diff unavailable. Open the full page to view this file.", section);
        content.append(section);
      }
      for (const comment of result.comments || []) {
        const section = document.createElement("section");
        section.className = "ghrc-preview-comment";
        githubPreviewLink(section, "@" + comment.author, comment.url, navigate);
        githubPreviewMarkdown(section, comment.body, href, navigate);
        content.append(section);
      }
      if (result.note) appendText("p", result.note);
    } catch (error) {
      if (!content.isConnected || generation !== githubPreviewGeneration) return;
      content.replaceChildren();
      appendError();
      function appendError() {
        const message = document.createElement("p");
        message.textContent = error.message + " Use Open in new tab to view the full GitHub page.";
        content.append(message);
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry preview";
        retry.addEventListener("click", () => { void loadGitHubPreview(href, content, navigate); });
        content.append(retry);
      }
    }
  }

  async function openNativeSplitView(href, link, nativeGuide = true) {
    href = stripTrackingFromUrl(new URL(href)).href;
    closeLinkPreview(false);
    const request = ++nativeSplitRequest;
    const readingPosition = preserveConversationScrollForNativeSplit(link);
    try {
      const result = await chrome.runtime.sendMessage({
        type: "open-native-split-view", url: href, onLeft: splitViewOnLeft,
      });
      if (request !== nativeSplitRequest) { readingPosition.stop(); return; }
      if (result?.ok) { readingPosition.restore(); return; }
    } catch {
      // Older browsers cannot create a native split through the extension API.
    }
    readingPosition.stop();
    if (request === nativeSplitRequest) showLinkPreview(href, link, nativeGuide);
  }

  function showNativeSplitGuide(href, content) {
    content.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = `Open ${new URL(href).hostname} in split view`;
    const instructions = document.createElement("p");
    instructions.textContent = 'Right-click the link below and choose “Open link in split view” to view the full website beside this chat.';
    const destination = document.createElement("a");
    destination.href = href;
    destination.target = "_blank";
    destination.rel = "noopener noreferrer";
    destination.textContent = href;
    const note = document.createElement("p");
    note.textContent = "This browser does not support automatic split-view opening from the extension yet.";
    content.append(title, instructions, destination, note);
  }

  function createLinkActions(link, url, includeCopy = false) {
    const actions = document.createElement("span");
    actions.className = "ghrc-link-actions";
    actions.setAttribute("contenteditable", "false");

    const sidebar = document.createElement("button");
    sidebar.className = "ghrc-link-sidebar-button";
    sidebar.type = "button";
    sidebar.title = "Open beside chat";
    sidebar.setAttribute("aria-label", "Open link beside chat");
    sidebar.innerHTML = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2"/><path d="M11 3v14"/></svg>';

    if (includeCopy) {
      const copy = document.createElement("button");
      copy.className = "ghrc-link-copy-button";
      copy.type = "button";
      copy.title = "Copy source link";
      copy.setAttribute("aria-label", "Copy source link");
      copy.innerHTML = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>';
      actions.append(copy);
    }
    actions.append(sidebar);
    linkActions.set(link, actions);
    actionSources.set(actions, link);
    updateLinkActions(link, url, actions);
    return actions;
  }

  function updateLinkActions(link, url, actions = linkActions.get(link)) {
    const sidebar = actions?.querySelector(".ghrc-link-sidebar-button");
    if (!sidebar) return;
    const href = stripTrackingFromUrl(url).href;
    sidebar.dataset.href = href;
    const copy = actions.querySelector(".ghrc-link-copy-button");
    if (copy) copy.dataset.href = href;
  }

  function removeLinkActions(link, actions) {
    restoreLinkPunctuation(link);
    const group = actions?.parentElement;
    actions?.remove();
    if (group?.classList.contains("ghrc-link-with-actions")) {
      group.remove();
    }
  }

  function restoreLinkPunctuation(link, restoreText = true) {
    const punctuation = linkPunctuation.get(link);
    if (!punctuation) return;
    // React may have replaced the original text node during hydration. Never
    // reinsert punctuation into detached nodes or duplicate newly rendered text.
    if (restoreText && punctuation.span.isConnected
        && punctuation.parts.every(({ node, parent }) => node.isConnected && node.parentNode === parent)) {
      for (const { node, text } of punctuation.parts) node.data = text + node.data;
    }
    punctuation.span.remove();
    linkActions.get(link)?.parentElement?.classList.remove('ghrc-link-has-punctuation');
    linkPunctuation.delete(link);
  }

  function findLinkPunctuation(group) {
    let tail = group;
    // A citation's popover can wrap the link, and React may hydrate its
    // whitespace and sentence punctuation into separate text nodes.
    for (let depth = 0; depth <= 5; depth += 1) {
      const parts = [];
      let blocked = false;
      for (let node = tail.nextSibling, count = 0; node && count < 8; node = node.nextSibling, count += 1) {
        if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains('ghrc-link-with-actions')) continue;
        // ChatGPT wraps words and runs of prose in spans. Read their text
        // without moving React's spans.
        const textNode = node.nodeType === Node.TEXT_NODE ? node
          : node.nodeType === Node.ELEMENT_NODE && node.matches(TEXT_FLOW_SELECTOR)
            && node.childNodes.length === 1 && node.firstChild.nodeType === Node.TEXT_NODE
            ? node.firstChild : null;
        if (!textNode) {
          blocked = true;
          break;
        }
        const match = /^(\s*)([.,;:!?…\)\]\}"'»”’]+)/u.exec(textNode.data);
        if (match) {
          parts.push({ node: textNode, parent: textNode.parentNode, anchor: node, text: match[0] });
          return { tail, parts, text: match[2] };
        }
        if (!/^\s*$/u.test(textNode.data)) {
          blocked = true;
          break;
        }
        parts.push({ node: textNode, parent: textNode.parentNode, anchor: node, text: textNode.data });
      }
      if (blocked || !tail.parentElement?.matches('span')) break;
      tail = tail.parentElement;
    }
    return null;
  }

  function placeLinkActionsAfterPunctuation(link, actions) {
    const group = actions.parentElement;
    if (!group?.classList.contains('ghrc-link-with-actions')) return;
    const match = findLinkPunctuation(link);
    const current = linkPunctuation.get(link);
    if (current) {
      if (!match && current.span.parentElement === group && current.span.nextSibling === actions
          && current.tail.isConnected && (current.tail.nextSibling === group ? group.nextSibling : current.tail.nextSibling) === current.parts[0].anchor
          && current.parts.every(({ node, parent }) => node.isConnected && node.parentNode === parent)) return;
      // Prefer the newly hydrated text over a stale relocation.
      restoreLinkPunctuation(link, !match);
    }
    if (!match) return;
    const span = document.createElement('span');
    span.className = 'ghrc-link-trailing-punctuation';
    span.textContent = match.text;
    for (const { node, text } of match.parts) node.data = node.data.slice(text.length);
    linkPunctuation.set(link, { ...match, span });
    actions.before(span);
    group.classList.add('ghrc-link-has-punctuation');
  }

  function isUserMessageContent(element) {
    return Boolean(element.closest(USER_MESSAGE_SELECTOR));
  }

  function ensureLinkActions(link) {
    const existing = linkActions.get(link);
    const url = externalUrlForLink(link);
    const userAuthored = isUserMessageContent(link);
    // ChatGPT's user bubbles contain ordinary external links, not citations to
    // decorate with beside-chat actions or hidden native link arrows.
    if (userAuthored) {
      link.querySelectorAll('[data-ghrc-external-link-arrow]').forEach(arrow =>
        arrow.removeAttribute('data-ghrc-external-link-arrow'));
    }
    // Details-panel source chips contain their own logo, label and count.
    // Preserve that layout instead of treating the whole chip as prose.
    link.classList.toggle('ghrc-source-citation', Boolean(!userAuthored && url
      && link.matches('[data-testid="chatgpt-citation"]')));
    if (!userAuthored && url && link.closest('main') && link.textContent.trim()
        && !link.querySelector('img, picture, video, canvas')) {
      // Native text links append their new-tab SVG after the link label.
      const icons = link.querySelectorAll('svg');
      if (icons.length === 1) {
        const icon = icons[0];
        const wrapper = icon.parentElement;
        // Hide the icon's empty layout wrapper too; hiding only its SVG can
        // leave a reserved icon-width gap before the sentence punctuation.
        const arrow = wrapper !== link && wrapper.childElementCount === 1
          && [...wrapper.childNodes].every(node => node === icon || (node.nodeType === 3 && !node.textContent.trim()))
          ? wrapper : icon;
        arrow.setAttribute('data-ghrc-external-link-arrow', '');
      }
    }
    // Native hover cards repeat the URL in a portal outside the conversation.
    // Only decorate the original chat link, not its popup copy.
    if (!splitViewEnabled || userAuthored || !url || !link.closest('main')
        || link.closest('[role="tooltip"], [data-radix-popper-content-wrapper]')) {
      removeLinkActions(link, existing);
      return;
    }
    if (existing?.isConnected) {
      updateLinkActions(link, url, existing);
      placeLinkActionsAfterPunctuation(link, existing);
      return;
    }
    // Keep React-owned anchors under their original parent. Reparenting a
    // native link makes React's next removeChild fail inside the Markdown
    // error boundary during hydration or response updates.
    const actions = createLinkActions(link, url);
    const group = document.createElement("span");
    group.className = "ghrc-link-with-actions";
    group.append(actions);
    link.after(group);
    placeLinkActionsAfterPunctuation(link, actions);
  }

  function decorateExternalLinks(node) {
    if (!(node instanceof Element)) return;
    if (node.matches("a[href]")) ensureLinkActions(node);
    node.querySelectorAll("a[href]").forEach(ensureLinkActions);
    const selector = 'button[data-d-component="pressable"][aria-label^="Open "], [data-d-component="popover-trigger"]';
    if (node.matches(selector)) ensureCitationActions(node);
    node.querySelectorAll(selector).forEach(ensureCitationActions);
  }

  function ensureCitationActions(button) {
    const inline = button.matches('[data-d-component="popover-trigger"]')
      && Boolean(button.closest('main')) && !button.querySelector('a[href]');
    if (!splitViewEnabled || isUserMessageContent(button) || (!inline && !button.closest('[role="dialog"]'))) {
      linkActions.get(button)?.remove();
      button.classList.remove("ghrc-citation-source");
      return;
    }
    button.dispatchEvent(new Event("ghrc-resolve-citation-url", { bubbles: true }));
    const href = button.getAttribute("data-ghrc-citation-url");
    let url;
    try { url = new URL(href); } catch {
      linkActions.get(button)?.remove();
      button.classList.remove("ghrc-citation-source");
      return;
    }
    if (!["http:", "https:"].includes(url.protocol)) return;
    let actions = linkActions.get(button);
    if (!actions?.isConnected) {
      actions = createLinkActions(button, url, !inline);
      actions.classList.add(inline ? "ghrc-inline-citation-actions" : "ghrc-citation-actions");
      button.after(actions);
    } else updateLinkActions(button, url, actions);
    button.classList.add("ghrc-citation-source");
    if (!inline) {
      button.parentElement.classList.add("ghrc-citation-sources");
      actions.style.top = `${button.offsetTop + 12}px`;
    }
  }

  function refreshLinkActions() {
    document.querySelectorAll(".ghrc-link-actions").forEach((actions) => {
      if (!actionSources.get(actions)?.isConnected) {
        const group = actions.parentElement;
        if (group?.classList.contains("ghrc-link-with-actions")) group.remove();
        else actions.remove();
      }
    });
    if (!splitViewEnabled) {
      document.querySelectorAll(".ghrc-link-with-actions").forEach(group => {
        const link = group.previousElementSibling;
        if (link) restoreLinkPunctuation(link);
        group.remove();
      });
      document.querySelectorAll(".ghrc-link-actions").forEach(actions => actions.remove());
      document.querySelectorAll('.ghrc-citation-source').forEach(button => button.classList.remove('ghrc-citation-source'));
      return;
    }
    if (document.documentElement) decorateExternalLinks(document.documentElement);
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type !== "link-preview-navigation-error" || !previewWatch
        || message.previewId !== previewWatch.id || message.url !== previewWatch.href) return;
    handleBlockedPreview(message.error, message.destinationUrl);
  });

  function preserveNativeScroll(event) {
    if (!historyModalEnabled || !modalWasSuppressed) return;
    const modal = document.getElementById(MODAL_ID);
    if (!modal || getComputedStyle(modal).display !== "none") return;
    event.stopImmediatePropagation();
  }

  window.addEventListener("wheel", preserveNativeScroll, { capture: true, passive: true });
  window.addEventListener("touchmove", preserveNativeScroll, { capture: true, passive: true });

  const pendingMutationNodes = new Set();
  let mutationFlushScheduled = false;

  function inspectMutationNode(node) {
    if (!(node instanceof Element)) return;
    if (node.matches(TEXT_FLOW_SELECTOR)) node = node.parentElement;
    if (!node) return;
    if (node.matches('.ghrc-link-with-actions') && node.previousElementSibling?.matches('a[href]')) {
      ensureLinkActions(node.previousElementSibling);
    }
    const containingLink = node.closest('a[href]');
    if (containingLink) ensureLinkActions(containingLink);
    inspectDialogs(node);
    decorateExternalLinks(node);
  }

  function queueMutationNode(node) {
    if (!(node instanceof Element)) return;

    for (const pending of pendingMutationNodes) {
      if (pending.contains(node)) return;
      if (node.contains(pending)) pendingMutationNodes.delete(pending);
    }
    pendingMutationNodes.add(node);
    if (mutationFlushScheduled) return;

    mutationFlushScheduled = true;
    requestAnimationFrame(() => {
      mutationFlushScheduled = false;
      const nodes = [...pendingMutationNodes];
      pendingMutationNodes.clear();
      suppressHistoryRateLimitModal();
      for (const candidate of nodes) inspectMutationNode(candidate);
    });
  }

  function watchChatGPTInterruptions() {
    if (!document.documentElement) {
      requestAnimationFrame(watchChatGPTInterruptions);
      return;
    }
    inspectDialogs(document.documentElement);
    suppressHistoryRateLimitModal();
    stripTrackingFromLinks(document.documentElement);
    decorateExternalLinks(document.documentElement);
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.target.matches?.(TEXT_FLOW_SELECTOR)) {
          queueMutationNode(mutation.target);
        }
        if (mutation.type === "characterData") {
          queueMutationNode(mutation.target.parentElement);
          continue;
        }
        if (mutation.type === "attributes") {
          if (mutation.attributeName === "href") stripTrackingFromLink(mutation.target);
          queueMutationNode(mutation.target);
          continue;
        }
        // A native Markdown replacement may leave our sibling action group
        // in the old parent. Clean up only removed sources, not the whole chat.
        for (const node of mutation.removedNodes) {
          if (!(node instanceof Element) || node.isConnected) continue;
          const removed = [node, ...node.querySelectorAll('a[href], button, [data-d-component="popover-trigger"]')];
          for (const source of removed) {
            if (!source.isConnected && linkActions.has(source)) {
              removeLinkActions(source, linkActions.get(source));
              linkActions.delete(source);
            }
          }
        }
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            // Hydration can add the punctuation *after* a previously enhanced
            // link. A text node is not an Element, so the normal queue skips it.
            // Revisit only the adjacent link instead of rescanning the chat.
            const previous = node.previousElementSibling;
            if (previous?.matches('a[href], .ghrc-link-with-actions')
                || previous?.querySelector('a[href]')) queueMutationNode(previous);
          } else {
            stripTrackingFromLinks(node);
            queueMutationNode(node);
          }
        }
      }
    }).observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "data-message-author-role", "data-conversation-role", "data-author-role", "data-testid", "data-markdown-text-tone"],
    });
  }

  async function loadSettings() {
    const settings = await chrome.storage.local.get({
      [EXTERNAL_WARNING_SETTING_KEY]: true,
      openExternalLinksInNewTabs: true,
      openExternalLinksInSplitView: false,
      openExternalLinksInSplitViewOnLeft: false,
      linkPreviewWidth: null,
      [HISTORY_MODAL_SETTING_KEY]: true,
      [STRIP_UTM_TRACKING_SETTING_KEY]: true,
      hideExternalLinkArrows: false,
    });
    newTabsEnabled = settings.openExternalLinksInNewTabs !== false;
    splitViewEnabled = Boolean(settings.openExternalLinksInSplitView);
    splitViewOnLeft = Boolean(settings.openExternalLinksInSplitViewOnLeft);
    previewWidthPx = Number.isFinite(settings.linkPreviewWidth) ? Number(settings.linkPreviewWidth) : null;
    applyPreviewWidth();
    externalWarningEnabled = Boolean(settings[EXTERNAL_WARNING_SETTING_KEY]);
    historyModalEnabled = Boolean(settings[HISTORY_MODAL_SETTING_KEY]);
    stripUtmTrackingEnabled = Boolean(settings[STRIP_UTM_TRACKING_SETTING_KEY]);
    document.documentElement.toggleAttribute('data-ghrc-hide-external-link-arrows', Boolean(settings.hideExternalLinkArrows));
    if (document.documentElement) {
      inspectDialogs(document.documentElement);
      suppressHistoryRateLimitModal();
      stripTrackingFromLinks(document.documentElement);
      decorateExternalLinks(document.documentElement);
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.hideExternalLinkArrows) {
      document.documentElement.toggleAttribute('data-ghrc-hide-external-link-arrows', Boolean(changes.hideExternalLinkArrows.newValue));
    }
    if (changes.openExternalLinksInNewTabs) {
      newTabsEnabled = changes.openExternalLinksInNewTabs.newValue !== false;
      refreshLinkActions();
    }
    if (changes.openExternalLinksInSplitView) {
      splitViewEnabled = Boolean(changes.openExternalLinksInSplitView.newValue);
      if (!splitViewEnabled) closeLinkPreview();
      refreshLinkActions();
    }
    if (changes.openExternalLinksInSplitViewOnLeft) {
      splitViewOnLeft = Boolean(changes.openExternalLinksInSplitViewOnLeft.newValue);
      if (previewPanel) {
        document.documentElement.setAttribute("data-ghrc-link-preview", splitViewOnLeft ? "left" : "right");
      }
    }
    if (changes.linkPreviewWidth) {
      previewWidthPx = Number.isFinite(changes.linkPreviewWidth.newValue) ? Number(changes.linkPreviewWidth.newValue) : null;
      applyPreviewWidth();
    }
    if (changes[EXTERNAL_WARNING_SETTING_KEY]) {
      externalWarningEnabled = Boolean(changes[EXTERNAL_WARNING_SETTING_KEY].newValue);
      if (externalWarningEnabled && document.documentElement) inspectDialogs(document.documentElement);
    }
    if (changes[HISTORY_MODAL_SETTING_KEY]) {
      historyModalEnabled = Boolean(changes[HISTORY_MODAL_SETTING_KEY].newValue);
      if (historyModalEnabled) suppressHistoryRateLimitModal();
    }
    if (changes[STRIP_UTM_TRACKING_SETTING_KEY]) {
      stripUtmTrackingEnabled = Boolean(changes[STRIP_UTM_TRACKING_SETTING_KEY].newValue);
      if (stripUtmTrackingEnabled) {
        stripTrackingFromLinks(document.documentElement);
      } else {
        for (const link of document.querySelectorAll("a[href]")) {
          const saved = cleanedLinkHrefs.get(link);
          if (!saved) continue;
          cleanedLinkHrefs.delete(link);
          if (link.getAttribute("href") === saved.clean) link.setAttribute("href", saved.original);
        }
      }
      refreshLinkActions();
    }
  });

  document.addEventListener("contextmenu", (event) => {
    // The browser reads href directly for its native Copy link address action.
    stripTrackingFromLink(event.target.closest?.("a[href]"));
  }, true);

  document.addEventListener("click", (event) => {
    const copy = event.target.closest?.(".ghrc-link-copy-button");
    if (copy) {
      // React-owned source cards intercept clicks during capture; copying must
      // not trigger their navigation or the adjacent split-view action.
      event.preventDefault();
      event.stopImmediatePropagation();
      const href = copy.dataset.href;
      if (href && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(copyDestination(href)).catch(() => {});
      }
      return;
    }
    const sidebar = event.target.closest?.(".ghrc-link-sidebar-button");
    if (sidebar) {
      // Image cards handle clicks during React's capture phase. Intercept the
      // sidebar action before the card can open its image viewer.
      event.preventDefault();
      event.stopImmediatePropagation();
      const href = sidebar.dataset.href;
      const source = actionSources.get(sidebar.closest(".ghrc-link-actions"));
      if (href) void openNativeSplitView(href, source, false);
      return;
    }
    const link = event.target.closest?.("a[href]");
    stripTrackingFromLink(link);
    if (!openExternalLink(event, link)) openExternalCard(event);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && previewPanel) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeLinkPreview();
    }
  }, true);

  watchChatGPTInterruptions();
  void loadSettings();
})();
