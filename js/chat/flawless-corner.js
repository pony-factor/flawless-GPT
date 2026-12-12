(() => {
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;
  const TOGGLE_SELECTOR = 'button[aria-label="Show sidebar"], button[aria-label="Open sidebar"], button[aria-label="Expand sidebar"]';
  const HEADER_TOGGLE_SELECTOR = `${TOGGLE_SELECTOR}, button[aria-label="Hide sidebar"], button[aria-label="Close sidebar"], button[aria-label="Collapse sidebar"]`;
  const NEW_CHAT_SELECTOR = 'button[aria-label="New chat"], a[aria-label="New chat"], [data-testid="create-new-chat-button"]';
  const TOOLBAR_NEW_CHAT_SELECTOR = 'header button[aria-label="New chat"]';
  const RAIL_HOME_SELECTOR = '[data-app-navigation-rail] button[data-sidebar-destination="builtin:home"]';
  const COMPACT_HEADER_ATTR = "data-ghrc-compact-header";
  const toggles = new Set();
  const newChats = new Set();
  const wordmarks = new Set();
  let link = null;
  let nativeControl = null;
  let nativeIconSlot = null;
  let removeNativeMascot = null;
  const MASCOT_SIZE = 33;

  function centerOverToggle(toggle) {
    if (!link || !toggle) return;
    const rect = toggle.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // The mascot is a New chat link, but visually replaces the sidebar icon.
    // Match the native button center instead of guessing the rail's padding.
    const left = Math.round(rect.left + (rect.width - MASCOT_SIZE) / 2);
    const top = Math.round(rect.top + (rect.height - MASCOT_SIZE) / 2);
    link.style.left = `${Math.max(0, Math.min(window.innerWidth - MASCOT_SIZE, left))}px`;
    link.style.top = `${Math.max(0, top)}px`;
  }

  function concealSidebarWordmark(toggle) {
    for (const wordmark of wordmarks) {
      if (!wordmark.isConnected || wordmark.textContent.trim() !== 'ChatGPT') {
        wordmark.classList.remove('ghrc-flawless-hidden-wordmark');
        wordmarks.delete(wordmark);
      }
    }
    if (!toggle) return;
    const toggleBounds = toggle.getBoundingClientRect();
    const root = toggle.closest('aside, nav, [data-testid*="sidebar" i], [data-testid*="navigation" i]') || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.textContent.trim() !== 'ChatGPT') continue;
      const label = node.parentElement;
      if (!label || label === root || wordmarks.has(label)
        || label.matches('aside, nav, header, button, input, textarea')
        || label.querySelector('button, [role="button"]')
        || label.closest('main, article, [role="main"], #github-repositories-for-chatgpt, #ghrc-flawless-corner')) continue;
      const bounds = label.getBoundingClientRect();
      // Only the native title beside the sidebar control belongs to this
      // replacement. Chat titles and other occurrences must remain visible.
      if (!bounds.width || !bounds.height
        || bounds.top < toggleBounds.top - 36 || bounds.bottom > toggleBounds.bottom + 40
        || bounds.left < toggleBounds.left - 24 || bounds.right > toggleBounds.right + 320) continue;
      label.classList.add('ghrc-flawless-hidden-wordmark');
      wordmarks.add(label);
    }
  }

  function installMascot(control, slot = control) {
    const image = document.createElement("img");
    image.className = "ghrc-flawless-mascot-image";
    image.alt = "";
    image.draggable = false;
    const stillSource = chrome.runtime.getURL("artwork/flawless-headshot/SB-full.webp");
    const animatedSource = chrome.runtime.getURL("artwork/flawless-headshot/SB-full.gif");
    image.src = stillSource;
    // Warm the GIF cache so the first hover does not flash an empty image.
    const animatedPreload = new Image();
    animatedPreload.src = animatedSource;
    slot.append(image);
    const listeners = new AbortController();
    const updateMascotAnimation = () => {
      const source = control.matches(":hover, :focus-visible") ? animatedSource : stillSource;
      if (image.src !== source) image.src = source;
    };
    for (const eventName of ["mouseenter", "mouseleave", "focus", "blur"]) {
      control.addEventListener(eventName, updateMascotAnimation, { signal: listeners.signal });
    }
    updateMascotAnimation();
    return () => {
      listeners.abort();
      image.remove();
    };
  }

  function clearLegacyMascot() {
    link?.remove();
    link = null;
    toggles.forEach(toggle => toggle.classList.remove("ghrc-flawless-logo-button"));
    newChats.forEach(control => control.classList.remove("ghrc-flawless-hidden-new-chat"));
    wordmarks.forEach(wordmark => wordmark.classList.remove("ghrc-flawless-hidden-wordmark"));
    toggles.clear();
    newChats.clear();
    wordmarks.clear();
  }

  function setNativeMascot(control, slot = control) {
    if (control === nativeControl && slot === nativeIconSlot
      && (!slot || slot.querySelector(":scope > .ghrc-flawless-mascot-image"))) {
      slot?.classList.add("ghrc-flawless-native-icon-slot");
      return;
    }
    removeNativeMascot?.();
    nativeIconSlot?.classList.remove("ghrc-flawless-native-icon-slot");
    nativeControl = control;
    nativeIconSlot = slot;
    removeNativeMascot = null;
    if (control) {
      removeNativeMascot = installMascot(control, slot);
      slot.classList.add("ghrc-flawless-native-icon-slot");
    }
  }

  function isVisible(control) {
    // Avoid resolving ChatGPT's computed styles; doing so exposes deprecated
    // position-visibility declarations in the host page's current stylesheet.
    const bounds = control.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0;
  }

  function reconcile() {
    if (!context.active() || !document.body) return;
    if (/^\/(?:s|share)(?:\/|$)/.test(location.pathname)) {
      clearLegacyMascot();
      setNativeMascot(null);
      return;
    }
    const home = Array.from(document.querySelectorAll(RAIL_HOME_SELECTOR)).find(isVisible);
    if (home) {
      clearLegacyMascot();
      setNativeMascot(home, home.querySelector("svg")?.parentElement || home);
      return;
    }
    // The rail also has an invisible, full-area resize button with the same
    // label. Only the actual header control provides the mascot's row center.
    const headerControls = Array.from(document.querySelectorAll(HEADER_TOGGLE_SELECTOR))
      .filter(control => !control.matches(".absolute.inset-0"));
    const headerToggle = headerControls.find(isVisible);
    if (!headerToggle) {
      clearLegacyMascot();
      const button = Array.from(document.querySelectorAll(TOOLBAR_NEW_CHAT_SELECTOR)).find(isVisible);
      setNativeMascot(button || null);
      return;
    }

    setNativeMascot(null);
    if (location.pathname === "/" && document.documentElement.hasAttribute(COMPACT_HEADER_ATTR)) {
      clearLegacyMascot();
      return;
    }
    if (!link?.isConnected) {
      link = document.createElement("a");
      link.id = "ghrc-flawless-corner";
      link.href = "/";
      link.setAttribute("aria-label", "New chat");
      link.title = "New chat";
      installMascot(link);
      link.addEventListener("click", event => {
        const controls = Array.from(document.querySelectorAll(NEW_CHAT_SELECTOR)).filter(control => control !== link);
        const native = controls.find(control => control.getClientRects().length) || controls[0];
        if (!native) return;
        event.preventDefault();
        native.click();
      });
      document.body.append(link);
    }
    const collapsed = headerToggle.matches(TOGGLE_SELECTOR);
    centerOverToggle(headerToggle);
    concealSidebarWordmark(headerToggle);
    for (const toggle of headerControls) {
      toggle.classList.add("ghrc-flawless-logo-button");
      toggles.add(toggle);
    }
    for (const control of document.querySelectorAll(NEW_CHAT_SELECTOR)) {
      if (control !== link) newChats.add(control);
    }
    for (const control of newChats) {
      control.classList.toggle("ghrc-flawless-hidden-new-chat", collapsed);
      if (!control.isConnected) newChats.delete(control);
    }
    for (const toggle of toggles) {
      if (!toggle.isConnected || !headerControls.includes(toggle)) {
        toggle.classList.remove("ghrc-flawless-logo-button");
        toggles.delete(toggle);
      }
    }
  }

  const observer = new MutationObserver(reconcile);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label", "hidden", "data-app-navigation-rail", "data-sidebar-destination", COMPACT_HEADER_ATTR],
  });
  window.navigation?.addEventListener("currententrychange", reconcile);
  window.addEventListener("resize", reconcile);
  window.addEventListener("scroll", reconcile, true);
  reconcile();
  context.onStop(() => {
    observer.disconnect();
    window.navigation?.removeEventListener("currententrychange", reconcile);
    window.removeEventListener("resize", reconcile);
    window.removeEventListener("scroll", reconcile, true);
    clearLegacyMascot();
    setNativeMascot(null);
  });
})();
