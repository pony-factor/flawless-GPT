(() => {
  "use strict";

  const context = globalThis.__ghrcExtensionContext;
  if (context?.active() === false) return;

  const STYLE_ID = "ghrc-hide-upgrade-promotions-style";
  const ACTIONS = 'button, a, [role="button"]';
  const UPGRADE_ACTION = /^(?:upgrade to (?:plus|pro)|get (?:plus|pro)|try (?:plus|pro)|(?:view|see) (?:all )?plans)$/i;
  const PROMOTIONAL_COPY = /\b(?:built for work like this|stronger judgment|more polished results|upgrade to (?:plus|pro) for|unlock (?:more|advanced|premium)|(?:get|enjoy) more with (?:plus|pro)|try (?:plus|pro) for)\b/i;
  const PROTECTED_ANCESTORS = 'article, [data-message-author-role], [data-content-search-unit-key], [data-testid^="conversation-turn"], [role="dialog"], [role="alertdialog"]';
  const PROTECTED_CONTENT = 'article, [data-message-author-role], [data-content-search-unit-key], [data-testid^="conversation-turn"], form, textarea, [contenteditable="true"], [role="textbox"]';
  const PAGE_REGIONS = 'html, body, main, article, form, nav, header, footer, [role="navigation"]';
  const COMPOSER_INPUT = '#prompt-textarea, [data-composer-markdown][contenteditable="true"]';
  const COMPOSER_AUXILIARY = '#github-repositories-for-chatgpt, [data-composer-attachments], [data-testid="composer-attachments"], [data-composer-quote], [data-testid="composer-reply-preview"], [data-testid="composer-quote"], [role="menu"], [role="listbox"]';
  const COMPOSER_CONTENT = `${PROTECTED_CONTENT}, ${COMPOSER_AUXILIARY}`;
  const NOTICE = '[role="alert"], [role="status"], [data-banner], [data-notice], [data-testid*="banner" i], [data-testid*="notice" i]';
  const DISMISS = /^(?:close|dismiss)(?:\s|$)/i;
  const BANNER_MARKER = "data-ghrc-composer-banner";
  const filters = [
    { key: "hideUpgradePromotions", marker: "data-ghrc-upgrade-promotion", initial: true, find: findPromotionPanels },
    // Use the existing storage key so the broader setting retains the saved preference.
    { key: "hideModelRetirementBanners", marker: BANNER_MARKER, initial: false, find: findComposerBanners },
  ];
  let scanScheduled = false;

  function normalizedText(value) {
    return (value || "").replace(/\s+/g, " ").trim();
  }

  function controlLabel(element) {
    return normalizedText(element.textContent)
      || normalizedText(element.getAttribute("aria-label"))
      || normalizedText(element.getAttribute("title"));
  }

  function isPromotionPanel(element) {
    if (!element || element.matches(PAGE_REGIONS)) return false;
    if (element.closest(PROTECTED_ANCESTORS)) return false;
    if (element.querySelector(PROTECTED_CONTENT)) return false;
    const copy = normalizedText(element.textContent);
    if (copy.length < 25 || copy.length > 700 || !PROMOTIONAL_COPY.test(copy)) return false;
    return element.querySelectorAll('button, [role="button"]').length <= 5;
  }

  function findPromotionPanel(action) {
    if (!UPGRADE_ACTION.test(controlLabel(action))) return null;
    if (action.closest(PROTECTED_ANCESTORS)) return null;
    let match = null;
    let ancestor = action.parentElement;
    for (let depth = 0; ancestor && depth < 9; depth++, ancestor = ancestor.parentElement) {
      if (!isPromotionPanel(ancestor)) {
        if (match) break;
        continue;
      }
      // Prefer the enclosing card rather than a single text/button row.
      match = ancestor;
    }
    return match;
  }

  function findPromotionPanels() {
    return new Set([...document.querySelectorAll(ACTIONS)].map(findPromotionPanel).filter(Boolean));
  }

  function hasBannerCopy(element) {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (text.nextNode()) {
      if (/[\p{L}\p{N}]/u.test(text.currentNode.nodeValue) && !text.currentNode.parentElement.closest(ACTIONS)) return true;
    }
    return false;
  }

  function isComposerBanner(element, composerBounds) {
    if (element.closest(`${COMPOSER_AUXILIARY}, ${PROTECTED_ANCESTORS}`)
      || element.matches(`${PAGE_REGIONS}, .sr-only, [hidden], [aria-hidden="true"]`)
      || element.querySelector(COMPOSER_CONTENT)) return false;

    // A hidden banner has no layout box. Recheck its content and placement in the composer tree.
    if (!element.hasAttribute(BANNER_MARKER)) {
      const bounds = element.getBoundingClientRect();
      const overlap = Math.min(bounds.right, composerBounds.right) - Math.max(bounds.left, composerBounds.left);
      const gap = composerBounds.top - bounds.bottom;
      if (!bounds.height || gap < -4 || gap > 160 || overlap < composerBounds.width * 0.65) return false;
    }

    const notice = element.matches(NOTICE);
    const actions = [...element.querySelectorAll(ACTIONS)];
    const dismissible = actions.length <= 5 && actions.some(action => (
      DISMISS.test(action.getAttribute("aria-label") || action.getAttribute("title") || controlLabel(action))
    ));
    if (notice || dismissible) return hasBannerCopy(element);

    const style = getComputedStyle(element);
    const styledPanel = parseFloat(style.borderTopLeftRadius) >= 4
      && (parseFloat(style.borderTopWidth) > 0 || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor));
    return styledPanel && hasBannerCopy(element);
  }

  function findComposerBanners() {
    const banners = new Set();
    for (const input of document.querySelectorAll(COMPOSER_INPUT)) {
      if (input.closest(PROTECTED_ANCESTORS)) continue;
      const bounds = input.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      for (let branch = input; branch.parentElement && !branch.matches('main, [role="main"], body'); branch = branch.parentElement) {
        for (let sibling = branch.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
          if (sibling.matches(COMPOSER_CONTENT)) continue;
          const candidates = [sibling, ...sibling.querySelectorAll(`${NOTICE}, div, section, aside`)];
          for (const candidate of candidates) {
            if (candidate.parentElement?.closest(`[${BANNER_MARKER}]`) || [...banners].some(banner => banner.contains(candidate))) continue;
            if (isComposerBanner(candidate, bounds)) banners.add(candidate);
          }
        }
      }
    }
    return banners;
  }

  if (globalThis.__GHRC_TEST__) {
    Object.assign(globalThis.__GHRC_TEST__, { isPromotionPanel, findPromotionPanel });
    return;
  }

  function ensureStyle() {
    if (!document.documentElement || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `${filters.map(({ marker }) => `[${marker}]`).join(", ")} { display: none !important; }`;
    document.documentElement.append(style);
  }

  function updateMarkers(marker, matching = new Set()) {
    for (const previous of document.querySelectorAll(`[${marker}]`)) {
      if (!matching.has(previous)) previous.removeAttribute(marker);
    }
    for (const element of matching) {
      if (!element.hasAttribute(marker)) element.setAttribute(marker, "");
    }
  }

  function scan() {
    scanScheduled = false;
    if (context?.active() === false) return;
    ensureStyle();
    for (const filter of filters) {
      if (filter.enabled) updateMarkers(filter.marker, filter.find());
    }
  }

  function scheduleScan() {
    if (scanScheduled || context?.active() === false || !filters.some(({ enabled }) => enabled)) return;
    scanScheduled = true;
    requestAnimationFrame(scan);
  }

  function setEnabled(filter, value) {
    filter.enabled = Boolean(value);
    if (filter.enabled) scheduleScan();
    else updateMarkers(filter.marker);
  }

  const observer = new MutationObserver(scheduleScan);
  context?.onStop(() => {
    observer.disconnect();
    for (const { marker } of filters) updateMarkers(marker);
    document.getElementById(STYLE_ID)?.remove();
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label", "title", "role", "data-banner", "data-notice", "data-testid"],
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || context?.active() === false) return;
    for (const filter of filters) {
      if (changes[filter.key]) setEnabled(filter, changes[filter.key].newValue ?? filter.initial);
    }
  });

  const defaults = Object.fromEntries(filters.map(({ key, initial }) => [key, initial]));
  void chrome.storage.local.get(defaults).then((settings) => {
    if (context?.active() === false) return;
    for (const filter of filters) {
      if (filter.enabled === undefined) setEnabled(filter, settings[filter.key]);
    }
  }).catch((error) => context?.handleError(error));
})();
