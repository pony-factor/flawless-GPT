(() => {
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;

  const EDITOR = '#prompt-textarea, [data-composer-markdown][contenteditable="true"]';
  const TURNS = '[data-message-author-role], [data-content-search-unit-key$=":user"], [data-content-search-unit-key$=":assistant"]';
  const ATTACHMENTS = [
    '[data-testid*="attachment" i]:not([data-testid="composer-attachment-button"], [data-testid="composer-attachments"])',
    '[data-testid="composer-attachments"]:has(> *)',
    '[data-composer-attachments]:has(> *)',
    '[data-testid*="file-preview" i]',
    '[data-filename]',
    '[data-file-name]',
  ].join(', ');
  const SPELLCHECK_MENTION = '[app-mention-path="app://plugin_43d792ea86848191ab2ffc62c8fcd3c7"]';
  const SPELLCHECK_HEADING = /^\s*(Spellcheck Only\s*)?Spellcheck this GitHub issue or pull request (?:draft|comment)\./i;
  const RESTORE_SETTING = "restoreSpellcheckDrafts";
  const storage = globalThis.chrome?.storage?.local;
  const BOOT_ATTR = 'data-ghrc-homepage-booting';
  const EDIT_EVENTS = ['beforeinput', 'input', 'paste', 'drop', 'compositionstart'];
  const WATCH_MS = 15000;
  const POLL_MS = 100;
  let route = routeKey();
  let watching = false;
  let initialHome = false;
  let restoreSpellcheck = storage ? undefined : false;
  let clearing = false;
  let lastAttempt;
  let previousDraft;
  let knownRestore;
  let timer;
  let deadline;

  function routeKey() {
    return location.pathname + location.search;
  }

  function freshRoute() {
    if (location.pathname !== '/' && !/^\/g\/g-[^/]+\/?$/.test(location.pathname)
      && !/^\/g\/g-p-[^/]+\/project\/?$/.test(location.pathname)) return false;
    const query = new URLSearchParams(location.search);
    return !query.has('q') && !query.has('prompt') && !query.has('fractured-spellcheck');
  }

  function editor() {
    const visible = [...document.querySelectorAll(EDITOR)].filter(input =>
      input.matches('textarea, [contenteditable="true"]')
      && !input.closest('[hidden], [inert], [aria-hidden="true"], [role="dialog"]')
      && !input.matches(':disabled, [aria-disabled="true"], [readonly]')
      && input.getClientRects().length
      && getComputedStyle(input).visibility === 'visible');
    // Ambiguous project or overlay composers are not safe to clear.
    return visible.length === 1 ? visible[0] : null;
  }

  function composer() {
    return document.querySelector(TURNS) ? null : editor();
  }

  function read(input) {
    return input?.value ?? input?.textContent ?? '';
  }

  function restoredSpellcheck(input) {
    if (!initialHome || location.pathname !== '/' || location.search || location.hash || !input) return null;
    const text = read(input);
    const heading = SPELLCHECK_HEADING.exec(text);
    if (!heading || !/Input JSON:\s*\{/.test(text)) return null;
    const mentions = [...input.querySelectorAll(SPELLCHECK_MENTION)];
    // Some composer versions restore the generated launch as plain text instead
    // of an inline app chip. Require its visible heading in that form.
    if (!mentions.length && !heading[1]) return null;
    return mentions;
  }

  function disarm() {
    watching = false;
    initialHome = false;
    knownRestore = undefined;
    lastAttempt = undefined;
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }

  function arm(stale, fromDocumentStart = false) {
    disarm();
    if (!freshRoute()) return;
    watching = true;
    initialHome = fromDocumentStart;
    knownRestore = stale?.trim() ? stale : undefined;
    deadline = performance.now() + WATCH_MS;
    // Textarea value setters need not mutate the DOM. Poll only during a
    // bounded fresh-start window, including background tabs and startup.
    timer = setInterval(check, POLL_MS);
  }

  function clearRestoredDraft() {
    if (!watching || clearing || route !== routeKey() || !context.active()
      || document.documentElement?.hasAttribute(BOOT_ATTR)) return;
    const input = composer();
    const text = read(input);
    if (!text.trim()) {
      lastAttempt = undefined;
      return;
    }
    if (lastAttempt?.input === input && lastAttempt.text === text) return;
    const form = input.closest('form, [data-type="unified-composer"]');
    if (!form) return;
    // Do not discard arbitrary rich drafts. A cold, unqualified home tab can
    // inherit a Fractured-generated Spellcheck job from another tab. Only
    // exempt that single recognized inline chip, never other embedded content.
    const staleSpellcheck = restoredSpellcheck(input);
    // A browser tab opened directly at the homepage has no authoritative
    // New Chat action. Do not clear an ordinary or unattributable draft there.
    if (initialHome && (restoreSpellcheck !== false || !staleSpellcheck)) return;
    const itsChip = node => staleSpellcheck?.some(chip =>
      node === chip || chip.contains(node) || (input.contains(node) && node.contains(chip))
    );
    if ([...input.querySelectorAll('[app-mention-path], [data-prompt-link-href], img')]
        .some(node => !itsChip(node))
      || [...input.querySelectorAll('[contenteditable="false"]')].some(node =>
        !node.closest('.ProseMirror-widget') && !itsChip(node))
      || form.querySelector(ATTACHMENTS)
      || [...form.querySelectorAll('[app-mention-path]')].some(node => !itsChip(node))
      || form.querySelector('blockquote')
      || [...form.querySelectorAll('input[type="file"]')].some(field => field.files?.length)) {
      disarm();
      return;
    }

    lastAttempt = { input, text };
    clearing = true;
    try {
      if (input instanceof HTMLTextAreaElement) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        return;
      }

      // Keep the host editor's transaction and native undo history intact.
      const selection = getSelection();
      if (!selection || typeof document.execCommand !== 'function') return;
      const previous = document.activeElement;
      const savedSelection = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      input.focus({ preventScroll: true });
      try {
        if (document.activeElement !== input || read(input) !== text
          || route !== routeKey() || input !== composer()) return;
        const range = document.createRange();
        range.selectNodeContents(input);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete', false);
        // A silent host rejection must not leave the user's text selected.
        if (read(input) === text) {
          selection.removeAllRanges();
          if (savedSelection?.commonAncestorContainer.isConnected) selection.addRange(savedSelection);
        }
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

  function check() {
    if (!context.active() || route !== routeKey() || clearing) return;
    if (watching && performance.now() >= deadline) disarm();
    if (watching) clearRestoredDraft();
    else previousDraft = read(editor());
  }

  function onRouteChange(event) {
    const next = routeKey();
    if (next === route && event.type !== 'popstate') return;
    const stale = previousDraft;
    route = next;
    previousDraft = undefined;
    if (event.type === 'popstate') disarm();
    else arm(stale);
    queueMicrotask(check);
  }

  function reserveEditedDraft(event) {
    if (clearing) return;
    if (route !== routeKey()) onRouteChange(event);
    const input = event.target.closest?.(EDITOR);
    if (!input) return;
    if (watching) {
      // During cold startup generic hydration notifications may precede the
      // full restored text. The actual deletion still requires attribution.
      // Never override typing, composition, paste, or a dispatcher insert.
      if (event.type === 'input' && !event.isTrusted && !event.inputType
        && event.data == null && (initialHome || (knownRestore && read(input) === knownRestore))) {
        queueMicrotask(check);
        return;
      }
      disarm();
    }
    previousDraft = read(input);
  }

  function onClick(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href="/"], [data-testid="create-new-chat-button"]');
    const label = link?.getAttribute('aria-label') || link?.getAttribute('title') || link?.textContent;
    if (link && (link.dataset.testid === 'create-new-chat-button' || /^new chat\b/i.test(label?.trim() || ''))) {
      // Same-URL New Chat does not emit a route event.
      if (freshRoute() && route === routeKey()) {
        arm(read(composer()));
        queueMicrotask(check);
      }
      return;
    }
    const control = event.target.closest?.('button, [role="button"]');
    if (watching && control && composer()?.closest('form, [data-type="unified-composer"]')?.contains(control)) disarm();
  }

  function onVisible() {
    if (!document.hidden) check();
  }

  const observer = new MutationObserver(check);
  observer.observe(document, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: [BOOT_ATTR, 'contenteditable', 'hidden', 'inert', 'aria-hidden', 'disabled', 'readonly', 'aria-disabled'],
  });
  for (const type of EDIT_EVENTS) document.addEventListener(type, reserveEditedDraft, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('ghrc:route-change', onRouteChange);
  window.addEventListener('popstate', onRouteChange, true);
  context.onStop(() => {
    disarm();
    observer.disconnect();
    for (const type of EDIT_EVENTS) document.removeEventListener(type, reserveEditedDraft, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('ghrc:route-change', onRouteChange);
    window.removeEventListener('popstate', onRouteChange, true);
  });
  if (!['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type)) arm(undefined, true);
  // Wait for the stored value before deleting startup text. If reading
  // preferences fails, preserve the draft rather than guessing.
  if (initialHome && storage) {
    void storage.get({ [RESTORE_SETTING]: false }).then(settings => {
      restoreSpellcheck = settings[RESTORE_SETTING] === true;
      check();
    }).catch(() => {});
  }
  check();
})();
