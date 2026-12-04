(() => {
  "use strict";

  const SETTING_KEY = "preserveScrollPositionOnSend";
  const SEND_BUTTON_SELECTOR = [
    'button[data-testid="send-button"]',
    'button[aria-label*="send" i]',
    'button[aria-label*="submit" i]',
  ].join(",");
  const STOP_BUTTON_SELECTOR = 'button[data-testid="stop-button"], button[aria-label="Stop" i], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]';
  const SCROLL_TO_BOTTOM_SELECTOR = 'button[data-testid="scroll-to-bottom-button"], button[aria-label="Scroll to bottom" i]';
  const SEND_START_TIMEOUT_MS = 10_000;
  const SETTLE_TIMEOUT_MS = 500;
  const MESSAGE_SELECTOR = '[data-turn-key], [data-testid^="conversation-turn-"], [data-message-author-role], [data-content-search-unit-key]';
  const ANCHOR_OWNER_SELECTOR = '[data-message-id], [data-turn-key], [data-testid^="conversation-turn-"], [data-content-search-unit-key]:not([data-content-search-unit-key^="fallback-turn-"])';
  const MESSAGE_ID_ATTRIBUTES = ["data-message-id", "data-turn-key", "data-content-search-unit-key", "data-testid"];
  const READING_BLOCK_SELECTOR = "p, li, pre, tr, h1, h2, h3, h4, h5, h6";
  const COMPOSER_SELECTOR = '#prompt-textarea, [contenteditable="true"]';
  const SIDEBAR_LABELS = /^(?:open|close|expand|collapse|show|hide) sidebar$/i;
  const SIDEBAR_SCROLL_SELECTOR = 'aside, nav, [role="navigation"], [data-testid*="sidebar" i], [data-testid*="history" i], #sidebar';
  const USER_SCROLL_KEYS = new Set([
    "ArrowUp",
    "ArrowDown",
    "PageUp",
    "PageDown",
    "Home",
    "End",
    " ",
  ]);

  let enabled = false;
  let guard = null;
  let restoreScheduled = false;
  let resizeObserver = null;
  let guardTimer = null;

  function isScrollableElement(element) {
    if (!element) return false;
    try {
      const overflowY = getComputedStyle(element).overflowY;
      return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
    } catch {
      return false;
    }
  }

  function scrollableAncestor(node) {
    let element = node instanceof Element ? node : node?.parentElement;
    let fallback = null;
    while (element) {
      if (isScrollableElement(element)) {
        if (element.scrollHeight > element.clientHeight) return element;
        // A horizontal overflow wrapper can compute to overflow-y: auto.
        fallback ??= element;
      }
      element = element.parentElement;
    }
    return fallback;
  }

  function findConversationScrollContainer() {
    // Details panes also render assistant messages. Keep the guard and wheel
    // handler bound to the main conversation, including when details opens
    // after a send has already captured the reading position.
    const conversation = document.querySelector('[aria-label="Conversation"]');
    const timeline = conversation?.closest('[data-app-action-timeline-scroll]')
      || conversation?.querySelector('[data-app-action-timeline-scroll]')
      || document.querySelector('[data-app-action-timeline-scroll]');
    if (timeline?.clientHeight && isScrollableElement(timeline)) return timeline;
    const conversationScroller = scrollableAncestor(conversation);
    if (conversationScroller) return conversationScroller;
    const turns = (conversation || document).querySelectorAll(MESSAGE_SELECTOR);
    const lastTurn = turns[turns.length - 1];
    const turnScroller = scrollableAncestor(lastTurn);
    if (turnScroller) return turnScroller;

    const mainScroller = scrollableAncestor(document.querySelector("main, [role='main']"));
    if (mainScroller) return mainScroller;

    // Only search the chat column. A sidebar with a longer history can
    // otherwise win the largest-scroll-range fallback and be mistaken for
    // the conversation scroll container on a new or empty chat.
    const main = document.querySelector('main, [role="main"]');
    const candidates = main ? [
      main,
      ...main.querySelectorAll('[class*="overflow-y-auto"], [class*="overflow-auto"]'),
    ].filter(isScrollableElement) : [];

    if (candidates.length) {
      return candidates.reduce((best, candidate) => {
        const bestRange = best.scrollHeight - best.clientHeight;
        const candidateRange = candidate.scrollHeight - candidate.clientHeight;
        return candidateRange > bestRange ? candidate : best;
      });
    }

    return document.scrollingElement || document.documentElement;
  }

  function isSendButtonTarget(target) {
    return Boolean(target?.closest?.(SEND_BUTTON_SELECTOR));
  }

  function isComposerTarget(target) {
    const composer = target?.closest?.(COMPOSER_SELECTOR);
    if (!composer) return false;
    if (composer.id === "prompt-textarea") return true;
    return Boolean(composer.closest?.("form"));
  }

  function shouldBeginForKeydown(event) {
    return (
      event.key === "Enter"
      && !event.shiftKey
      && !event.altKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.isComposing
      && isComposerTarget(event.target)
    );
  }

  function isUserScrollKey(event) {
    return USER_SCROLL_KEYS.has(event.key);
  }

  function isSidebarScrollTarget(target) {
    const element = target?.closest ? target : target?.parentElement;
    return Boolean(element?.closest?.(SIDEBAR_SCROLL_SELECTOR));
  }

  const api = {
    isSendButtonTarget,
    isComposerTarget,
    shouldBeginForKeydown,
    isUserScrollKey,
    isSidebarScrollTarget,
  };

  if (globalThis.__GHRC_TEST__) {
    Object.assign(globalThis.__GHRC_TEST__, api);
    return;
  }

  function currentGuardContainer() {
    if (!guard) return null;
    if (guard.container?.isConnected) return guard.container;

    const replacement = findConversationScrollContainer();
    if (!replacement) return null;
    for (const [property, value, priority] of guard.styles) {
      if (value) guard.container.style.setProperty(property, value, priority);
      else guard.container.style.removeProperty(property);
    }
    guard.container = replacement;
    protectContainer(replacement);
    return replacement;
  }

  function containerViewport(container) {
    return container === document.scrollingElement
      ? { top: 0, bottom: window.innerHeight }
      : container.getBoundingClientRect();
  }

  function anchorTop(element, container) {
    // A tall composer can scroll the outer document while the conversation
    // has its own scroller. Compensate layout movement, not that outer scroll.
    return element.getBoundingClientRect().top
      + (container === document.scrollingElement ? 0 : window.scrollY);
  }

  function renderedRect(element) {
    // A virtualized turn can still have a connected DOM node and a reserved
    // height while its contents have no layout box.
    if (!element?.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) return null;
    const rect = element.getBoundingClientRect();
    return rect.height ? rect : null;
  }

  function readingAnchor(container) {
    const viewport = containerViewport(container);
    for (const message of container.querySelectorAll(MESSAGE_SELECTOR)) {
      const rect = renderedRect(message);
      if (!rect || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const block = [...message.querySelectorAll(READING_BLOCK_SELECTOR)].find(element => {
        const rect = renderedRect(element);
        return rect && rect.bottom > viewport.top && rect.top < viewport.bottom;
      });
      const element = block || message;
      const owner = element.closest(ANCHOR_OWNER_SELECTOR);
      const attribute = owner && MESSAGE_ID_ATTRIBUTES.find(name => owner.getAttribute(name)
        && (name !== "data-testid" || owner.getAttribute(name).startsWith("conversation-turn-")));
      const selector = attribute && `[${attribute}="${CSS.escape(owner.getAttribute(attribute))}"]`;
      const blockIndex = block && owner && block !== owner
        ? Array.from(owner.querySelectorAll(READING_BLOCK_SELECTOR)).indexOf(block) : -1;
      return { element, top: anchorTop(element, container), selector, blockIndex };
    }
    return null;
  }

  function restorePosition() {
    restoreScheduled = false;
    if (!enabled || !guard) return;
    if (guard.path !== location.pathname) {
      // The first send assigns a conversation URL while its reply is streaming.
      if (guard.firstSend && /\/c\/[^/]+$/.test(location.pathname)) {
        guard.path = location.pathname;
        guard.firstSend = false;
      } else { stopGuard(); return; }
    }

    const container = currentGuardContainer();
    if (!container) return;
    if (guard.sending) updateResponseState();

    const anchor = guard.anchor;
    if (anchor?.selector && (!container.contains(anchor.element) || !anchor.element.closest(anchor.selector))) {
      const owner = container.querySelector(anchor.selector);
      const replacement = anchor.blockIndex < 0
        ? owner : owner?.querySelectorAll(READING_BLOCK_SELECTOR)[anchor.blockIndex];
      if (replacement?.tagName === anchor.element.tagName) anchor.element = replacement;
    }
    // Reverse-flex threads use negative offsets relative to the bottom. Keep
    // visible text at the same screen position as streaming adds content.
    const hasAnchor = anchor && container.contains(anchor.element)
      && (!anchor.selector || anchor.element.closest(anchor.selector)) && renderedRect(anchor.element);
    // Rects include CSS scaling; scrollTop remains in the element's own units.
    const scale = container.currentCSSZoom
      || container.getBoundingClientRect().height / container.offsetHeight || 1;
    const targetTop = hasAnchor
      ? container.scrollTop + (anchorTop(anchor.element, container) - anchor.top) / scale
      : guard.scrollTop;
    if (Math.abs(container.scrollTop - targetTop) > 0.01) {
      const previousTop = container.scrollTop;
      const previousError = hasAnchor ? Math.abs(anchorTop(anchor.element, container) - anchor.top) : 0;
      container.scrollTop = targetTop;
      // Chromium rounds scroll offsets to available pixels. At a half-pixel
      // boundary, do not turn a small drift into an equally large opposite one.
      if (hasAnchor && Math.abs(anchorTop(anchor.element, container) - anchor.top) >= previousError - 0.01) {
        container.scrollTop = previousTop;
      }
    }
    if (hasAnchor) guard.scrollTop = container.scrollTop;
    // A different visible turn is often just a temporary result of eviction.
    // Keep the original identity until it mounts again or the user scrolls.
    else if (!anchor) guard.anchor = readingAnchor(container);
    if (Math.abs(container.scrollLeft - guard.scrollLeft) > 0.5) {
      container.scrollLeft = guard.scrollLeft;
    }
  }

  function scheduleRestore() {
    if (!enabled || !guard || restoreScheduled) return;
    restoreScheduled = true;
    requestAnimationFrame(restorePosition);
  }

  function stopGuard() {
    clearTimeout(guardTimer);
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (guard?.container) {
      for (const [property, value, priority] of guard.styles) {
        if (value) guard.container.style.setProperty(property, value, priority);
        else guard.container.style.removeProperty(property);
      }
    }
    guard = null;
    restoreScheduled = false;
  }

  function protectContainer(container) {
    guard.styles = ["scroll-behavior", "overflow-anchor"].map(property => [
      property, container.style.getPropertyValue(property), container.style.getPropertyPriority(property),
    ]);
    container.style.setProperty("scroll-behavior", "auto", "important");
    container.style.setProperty("overflow-anchor", "none", "important");
    resizeObserver?.disconnect();
    // Restoring scroll can resize ChatGPT's virtualized response renderer.
    // Let resize delivery finish before writing scroll offsets, otherwise
    // its resize loop can repeatedly tear down and rebuild older replies.
    resizeObserver = new ResizeObserver(scheduleRestore);
    resizeObserver.observe(container);
    for (const child of container.children) resizeObserver.observe(child);
  }

  function updateResponseState() {
    const composer = document.querySelector('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
    const form = composer?.closest('form, [data-type="unified-composer"]');
    const generating = [...(form || document).querySelectorAll(STOP_BUTTON_SELECTOR)]
      .some(button => button.checkVisibility({ visibilityProperty: true }));
    if (generating === guard.generating) return;
    guard.generating = generating;
    clearTimeout(guardTimer);
    if (!generating) guardTimer = window.setTimeout(stopGuard, SETTLE_TIMEOUT_MS);
  }

  function isSidebarTarget(target) {
    return SIDEBAR_LABELS.test(target?.closest?.('button[aria-label]')?.getAttribute('aria-label')?.trim() || '');
  }

  function beginGuard(sending = false) {
    if (!enabled) return;
    // Enter, native click, submit and FIFO sends belong to the same reading
    // position. Never replace it with an intermediate native scroll offset.
    if (guard && guard.path === location.pathname) {
      if (sending && !guard.sending) {
        guard.sending = true;
        guard.firstSend = !/\/c\//.test(location.pathname);
        clearTimeout(guardTimer);
        guardTimer = window.setTimeout(stopGuard, SEND_START_TIMEOUT_MS);
      }
      scheduleRestore(); return;
    }
    stopGuard();

    const container = findConversationScrollContainer();
    if (!container) return;

    guard = {
      container,
      scrollTop: container.scrollTop,
      anchor: readingAnchor(container),
      scrollLeft: container.scrollLeft,
      path: location.pathname,
      sending,
      generating: false,
      firstSend: sending && !/\/c\//.test(location.pathname),
      styles: [],
    };
    protectContainer(container);
    guardTimer = window.setTimeout(stopGuard, sending ? SEND_START_TIMEOUT_MS : SETTLE_TIMEOUT_MS);

    queueMicrotask(scheduleRestore);
    requestAnimationFrame(scheduleRestore);
    window.setTimeout(scheduleRestore, 50);
    window.setTimeout(scheduleRestore, 150);
    window.setTimeout(scheduleRestore, 350);
  }

  async function loadPreference() {
    const settings = await chrome.storage.local.get({ [SETTING_KEY]: false });
    enabled = Boolean(settings[SETTING_KEY]);
    if (!enabled) stopGuard();
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[SETTING_KEY]) return;
    enabled = Boolean(changes[SETTING_KEY].newValue);
    if (!enabled) stopGuard();
  });

  document.addEventListener("click", (event) => {
    if (!enabled) return;
    if (event.target?.closest?.(SCROLL_TO_BOTTOM_SELECTOR)) { stopGuard(); return; }
    if (isSidebarTarget(event.target)) beginGuard();
    if (isSendButtonTarget(event.target)) beginGuard(true);
  }, true);

  document.addEventListener("submit", (event) => {
    if (!enabled) return;
    if (event.target?.querySelector?.('#prompt-textarea, [data-composer-markdown][contenteditable="true"]')) beginGuard(true);
  }, true);

  window.addEventListener("keydown", (event) => {
    if (guard && isUserScrollKey(event) && !isSidebarScrollTarget(event.target)
      && !event.target?.closest?.('input, textarea, [contenteditable="true"], [role="dialog"]')) {
      stopGuard();
      return;
    }
    if (enabled && shouldBeginForKeydown(event)) beginGuard(true);
  }, true);

  document.addEventListener("scroll", (event) => {
    if (!guard) return;
    const target = event.target === document ? document.scrollingElement : event.target;
    const container = currentGuardContainer();
    if (target === container) scheduleRestore();
  }, true);

  document.addEventListener("wheel", (event) => {
    if (!guard || !event.deltaY || event.ctrlKey || event.defaultPrevented || isSidebarScrollTarget(event.target)) return;
    const container = currentGuardContainer();
    if (!container?.contains(event.target)) return;
    // Horizontal source cards compute overflow-y:auto too, even when they
    // cannot scroll vertically. Only hand off to a pane with a vertical range.
    let nested = event.target instanceof Element ? event.target : event.target?.parentElement;
    while (nested && nested !== container) {
      if (isScrollableElement(nested) && nested.scrollHeight > nested.clientHeight + 1) {
        const style = getComputedStyle(nested);
        const range = nested.scrollHeight - nested.clientHeight;
        const reverse = style.flexDirection === "column-reverse";
        const top = nested.scrollTop;
        const canScroll = event.deltaY < 0
          ? top > (reverse ? -range : 0) + 1
          : event.deltaY > 0 && top < (reverse ? 0 : range) - 1;
        if (canScroll || style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") return;
      }
      nested = nested.parentElement;
    }
    // Once the user moves the conversation, hand control back to the browser.
    stopGuard();
  }, { capture: true, passive: true });
  document.addEventListener("touchmove", (event) => {
    if (guard && !isSidebarScrollTarget(event.target) && currentGuardContainer()?.contains(event.target)) stopGuard();
  }, { capture: true, passive: true });
  window.addEventListener("pointerdown", (event) => {
    if (isSidebarTarget(event.target)) { beginGuard(); return; }
    // Capture before focus can scroll a tall composer into view.
    if (isSendButtonTarget(event.target)) {
      beginGuard(true);
    } else if (guard && event.target === currentGuardContainer()) {
      // A click on the scrolling surface can be a scrollbar interaction.
      stopGuard();
    }
  }, true);
  window.addEventListener("ghrc:before-composer-send", () => beginGuard(true));
  new MutationObserver(scheduleRestore).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [...MESSAGE_ID_ATTRIBUTES, "aria-label", "hidden"],
  });

  void loadPreference();
})();
