(() => {
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;

  const EDITOR = '#prompt-textarea, [data-composer-markdown][contenteditable="true"]';
  const TURNS = '[data-message-author-role], [data-content-search-unit-key$=":user"], [data-content-search-unit-key$=":assistant"]';
  const BOOT_ATTR = 'data-ghrc-homepage-booting';
  const EDIT_EVENTS = ['beforeinput', 'input', 'paste', 'drop', 'compositionstart'];
  let route = freshRoute();
  let watching = Boolean(route && !['reload', 'back_forward'].includes(
    performance.getEntriesByType('navigation')[0]?.type));
  let clearing = false;
  let lastAttempt;

  function freshRoute() {
    if (location.pathname !== '/' && !/^\/g\/g-[^/]+\/?$/.test(location.pathname)) return null;
    const query = new URLSearchParams(location.search);
    if (query.has('q') || query.has('prompt')) return null;
    return `${location.pathname}:${query.get('temporary-chat') === 'true'}`;
  }

  function composer() {
    if (document.querySelector(TURNS)) return null;
    return [...document.querySelectorAll(EDITOR)].find(input =>
      input.matches('textarea, [contenteditable="true"]')
      && !input.closest('[hidden], [inert], [aria-hidden="true"]')
      && !input.matches(':disabled, [aria-disabled="true"], [readonly]')
      && input.getClientRects().length);
  }

  function clearRestoredDraft() {
    if (!watching || clearing || route !== freshRoute() || !context.active()
      || document.documentElement?.hasAttribute(BOOT_ATTR)) return;
    const input = composer();
    const text = input?.value ?? input?.textContent;
    if (!text?.trim()) {
      lastAttempt = undefined;
      return;
    }
    if (lastAttempt?.input === input && lastAttempt.text === text) return;
    const form = input.closest('form, [data-type="unified-composer"]');
    if (!form || getComputedStyle(input).visibility !== 'visible'
      || input.querySelector('[app-mention-path], [data-prompt-link-href]')
      || form.querySelector('[data-testid*="attachment" i], [data-testid*="file-preview" i], [app-mention-path], blockquote')
      || [...form.querySelectorAll('input[type="file"]')].some(field => field.files?.length)) return;

    lastAttempt = { input, text };
    clearing = true;
    try {
      if (input instanceof HTMLTextAreaElement) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        return;
      }

      // Use the host editor's delete transaction. Changing innerHTML directly
      // leaves ChatGPT's editor state and cached draft out of sync.
      const selection = getSelection();
      if (!selection || typeof document.execCommand !== 'function') return;
      const previous = document.activeElement;
      const savedSelection = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      input.focus({ preventScroll: true });
      if (document.activeElement !== input) return;
      try {
        if (input.textContent !== text || route !== freshRoute() || input !== composer()) return;
        const range = document.createRange();
        range.selectNodeContents(input);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete', false);
      } finally {
        if (previous !== input && document.activeElement === input) {
          if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
          else input.blur();
          selection.removeAllRanges();
          if (savedSelection?.commonAncestorContainer.isConnected) selection.addRange(savedSelection);
        }
      }
    } finally {
      clearing = false;
    }
  }

  function reserveEditedDraft(event) {
    if (!watching || clearing || route !== freshRoute()) return;
    // Automated extension handoffs use the same editor events as typed drafts.
    if (event.target.closest?.(EDITOR)) watching = false;
  }

  function onRouteChange(event) {
    const next = freshRoute();
    if (next === route && event.type !== 'popstate') return;
    route = next;
    watching = Boolean(route && event.type !== 'popstate');
    lastAttempt = undefined;
    queueMicrotask(clearRestoredDraft);
  }

  function onClick(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !freshRoute()) return;
    const link = event.target.closest?.('a[href="/"], [data-testid="create-new-chat-button"]');
    const label = link?.getAttribute('aria-label') || link?.getAttribute('title') || link?.textContent;
    if (!link || !(link.dataset.testid === 'create-new-chat-button' || /^new chat\b/i.test(label?.trim() || ''))) {
      const control = event.target.closest?.('button, [role="button"]');
      if (control && composer()?.closest('form, [data-type="unified-composer"]')?.contains(control)) watching = false;
      return;
    }
    watching = true;
    lastAttempt = undefined;
    queueMicrotask(clearRestoredDraft);
  }

  function onVisible() {
    if (document.hidden) return;
    lastAttempt = undefined;
    clearRestoredDraft();
  }

  const observer = new MutationObserver(clearRestoredDraft);
  observer.observe(document, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: [BOOT_ATTR, 'contenteditable'],
  });
  for (const type of EDIT_EVENTS) document.addEventListener(type, reserveEditedDraft, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('ghrc:route-change', onRouteChange);
  window.addEventListener('popstate', onRouteChange, true);
  context.onStop(() => {
    observer.disconnect();
    for (const type of EDIT_EVENTS) document.removeEventListener(type, reserveEditedDraft, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('ghrc:route-change', onRouteChange);
    window.removeEventListener('popstate', onRouteChange, true);
  });
  clearRestoredDraft();
})();
