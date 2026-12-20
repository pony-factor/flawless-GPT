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
  const SPELLCHECK_HEADING = /^\s*(Spellcheck Only\s*)?(?:Spellcheck this GitHub issue or pull request (?:draft|comment)|Generate a title and proofread this GitHub issue or pull request draft)\./i;
  const BOOT_ATTR = 'data-ghrc-homepage-booting';
  const EDIT_EVENTS = ['beforeinput', 'input', 'paste', 'drop', 'compositionstart'];
  const WATCH_MS = 15000;
  const POLL_MS = 100;
  let route = routeKey();
  let watching = false;
  let initialHome = false;
  let clearing = false;
  let lastAttempt;
  let nextFocusAttempt = 0;
  let previousDraft;
  let knownRestore;
  let timer;
  let deadline;
  let freshTabClaimed = false;
  let recovery;

  function dropRecovery() {
    recovery?.button.remove();
    recovery = undefined;
  }

  function updateRecovery(text) {
    const disabled = Boolean(text.trim());
    if (recovery && recovery.button.disabled !== disabled) recovery.button.disabled = disabled;
  }

  function rememberDraft(form, draft, plainText) {
    if (recovery) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Restore previous draft';
    button.title = 'Put the cleared text back into this empty composer.';
    button.dataset.ghrcRestoreFreshDraft = '';
    form.after(button);
    recovery = { button, draft };
    button.addEventListener('click', () => {
      const target = composer();
      if (!target || read(target).trim() || route !== routeKey()) return;
      disarm();
      target.focus({ preventScroll: true });
      if (target instanceof HTMLTextAreaElement) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(target, plainText);
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: plainText }));
      } else {
        document.execCommand('insertText', false, plainText);
      }
      if (read(target).trim()) dropRecovery();
    });
  }

  async function claimFreshTab() {
    // A navigation timing entry alone cannot distinguish a new tab from a
    // later typed URL or a duplicate. Require the worker's one-use document ID.
    if (location.href !== 'https://chatgpt.com/' || window.opener
      || document.referrer || !globalThis.chrome?.runtime?.sendMessage) return;
    try {
      const settings = await chrome.storage.local.get({ blankNewBrowserTabs: false });
      if (settings.blankNewBrowserTabs !== true || !watching || !initialHome || !context.active()) return;
      const result = await chrome.runtime.sendMessage({ action: 'claimFreshChatTab' });
      if (result?.allowed !== true || !watching || !initialHome || !context.active()) return;
      freshTabClaimed = true;
      check();
    } catch {
      // Reloaded extensions and older browsers fail closed.
    }
  }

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

  function isPlainDraft(input) {
    const generatedLinkAttrs = new Set([
      'class', 'data-appearance', 'data-breakable-url', 'data-font-weight', 'data-layout',
      'data-rich-text-generated-autolink', 'data-tone', 'data-underline-on-hover',
      'rich-link-source-app-id', 'text-link-href',
    ]);
    const generatedIconAttrs = new Set([
      'aria-hidden', 'class', 'contenteditable', 'data-appearance', 'data-font-weight',
      'data-inline-url-icon', 'data-layout', 'data-tone', 'data-underline-on-hover',
    ]);
    const hasOnlyAttrs = (node, names) => [...node.attributes].every(attr => names.has(attr.name));
    const generatedLink = node => {
      if (!node?.matches('span[data-rich-text-generated-autolink][text-link-href]')
        || !hasOnlyAttrs(node, generatedLinkAttrs)) return false;
      try {
        const href = new URL(node.getAttribute('text-link-href'));
        const visible = new URL(node.textContent.trim());
        // Never turn named or edited links into plain text during recovery.
        return ['http:', 'https:'].includes(href.protocol) && visible.href === href.href;
      } catch {
        return false;
      }
    };
    const generatedSelector = 'span[data-rich-text-generated-autolink][text-link-href]';
    const iconSelector = 'span[aria-hidden="true"][contenteditable="false"][data-inline-url-icon].ProseMirror-widget';
    const iconPaintAttrs = new Set([
      'aria-hidden', 'class', 'd', 'fill', 'fill-rule', 'clip-rule', 'color', 'focusable',
      'height', 'role', 'stroke', 'stroke-linecap', 'stroke-linejoin', 'stroke-width',
      'transform', 'viewBox', 'width', 'xmlns',
    ]);
    const inertIconChild = node => {
      if (node.tagName === 'SPAN') return node.attributes.length === 1 && node.hasAttribute('class');
      if (!['svg', 'g', 'path'].includes(node.localName)
        || node.namespaceURI !== 'http://www.w3.org/2000/svg' || !hasOnlyAttrs(node, iconPaintAttrs)) return false;
      const safePaint = value => !value || /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(value);
      return safePaint(node.getAttribute('fill')) && safePaint(node.getAttribute('stroke'))
        && safePaint(node.getAttribute('color'))
        && (!node.hasAttribute('aria-hidden') || node.getAttribute('aria-hidden') === 'true')
        && (!node.hasAttribute('focusable') || node.getAttribute('focusable') === 'false')
        && (!node.hasAttribute('role') || ['presentation', 'img'].includes(node.getAttribute('role')));
    };
    const inertIcon = node => {
      if (node.textContent || !hasOnlyAttrs(node, generatedIconAttrs)
        || ![...node.querySelectorAll('*')].every(inertIconChild)) return false;
      const parentLink = node.parentElement?.closest(generatedSelector);
      return [parentLink, node.previousElementSibling, node.nextElementSibling].some(generatedLink);
    };
    return [...input.querySelectorAll('*')].every(node => {
      if (node.tagName === 'P') return !node.attributes.length;
      if (node.tagName === 'BR') {
        return !node.attributes.length
          || (node.attributes.length === 1 && node.className === 'ProseMirror-trailingBreak');
      }
      const icon = node.closest(iconSelector);
      if (icon) return icon === node ? inertIcon(icon) : inertIconChild(node);
      if (node.tagName !== 'SPAN') return false;
      if (node.attributes.length === 1 && node.hasAttribute('data-prompt-literal-paste')) return true;
      if (node.matches(generatedSelector)) return generatedLink(node);
      const parentLink = node.parentElement?.closest(generatedSelector);
      return Boolean(generatedLink(parentLink) && node.attributes.length === 1 && node.hasAttribute('class'));
    });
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
    freshTabClaimed = false;
    knownRestore = undefined;
    lastAttempt = undefined;
    nextFocusAttempt = 0;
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
    // The opt-in only handles plain text and is authorized by the browser
    // for this exact startup document, not merely by being at the homepage.
    const optedIn = initialHome && freshTabClaimed && !staleSpellcheck;
    if (initialHome && !staleSpellcheck && !optedIn) return;
    if (optedIn && ((recovery && text !== recovery.draft) || !isPlainDraft(input))) {
      disarm();
      return;
    }
    const plainText = optedIn ? (input.value ?? input.innerText ?? text) : null;
    // A route change alone does not prove that newly hydrated text is stale:
    // allow deletion only for an exact match to the observed prior draft.
    if (!initialHome && (!knownRestore || text !== knownRestore)) return;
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

    clearing = true;
    try {
      if (input instanceof HTMLTextAreaElement) {
        lastAttempt = { input, text };
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        return;
      }

      // Keep the host editor's transaction and native undo history intact.
      const selection = getSelection();
      if (!selection || typeof document.execCommand !== 'function') return;
      const previous = document.activeElement;
      const savedSelection = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      // Mutation callbacks can fire more often than the startup poll.
      // Retry transient focus failures at most on the existing poll cadence.
      const now = performance.now();
      if (now < nextFocusAttempt) return;
      nextFocusAttempt = now + POLL_MS;
      input.focus({ preventScroll: true });
      try {
        if (document.activeElement !== input || read(input) !== text
          || route !== routeKey() || input !== composer()) return;
        const range = document.createRange();
        range.selectNodeContents(input);
        selection.removeAllRanges();
        selection.addRange(range);
        // Focus can be unavailable during hydration. Only suppress repeat
        // attempts after the native deletion has actually been requested.
        lastAttempt = { input, text };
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
      if (optedIn && !read(input).trim()) rememberDraft(form, text, plainText);
    }
  }

  function check() {
    if (!context.active() || route !== routeKey() || clearing) return;
    if (watching && performance.now() >= deadline) disarm();
    if (watching) clearRestoredDraft();
    else previousDraft = read(editor());
    if (recovery) updateRecovery(read(composer()));
  }

  function onRouteChange(event) {
    const next = routeKey();
    if (next === route && event.type !== 'popstate') return;
    const stale = previousDraft;
    dropRecovery();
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
    if (recovery) updateRecovery(previousDraft);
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
    dropRecovery();
    observer.disconnect();
    for (const type of EDIT_EVENTS) document.removeEventListener(type, reserveEditedDraft, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('ghrc:route-change', onRouteChange);
    window.removeEventListener('popstate', onRouteChange, true);
  });
  if (!['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type)) {
    arm(undefined, true);
    void claimFreshTab();
  }
  check();
})();
