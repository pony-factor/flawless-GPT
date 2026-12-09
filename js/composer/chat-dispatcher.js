(() => {
  if (globalThis.__ghrcChatDispatcherAdapter?.isAlive?.()) return;
  const context = globalThis.__ghrcExtensionContext;
  const SETTLE_MS = 1500;
  const WAKE_DEBOUNCE_MS = 1700;
  const WAKE_INTERVAL_MS = 5000;
  const SEND_READY_MS = 5000;
  const HOMEPAGE_BOOT_ATTR = 'data-ghrc-homepage-booting';
  const projectHome = /^https:\/\/chatgpt\.com\/g\/g-p-[a-f0-9]{32}(?:-[A-Za-z0-9-]+)?\/project\/?$/;
  const isFreshURL = url => url === 'https://chatgpt.com/' || projectHome.test(url);
  const SEND_SELECTORS = [
    'button[data-testid="composer-submit-button"]',
    'button[data-testid="send-button"]',
    'button#composer-submit-button',
    'button[aria-label="Send" i], button[aria-label="Send prompt" i], button[aria-label="Send message" i]',
  ];
  let signature = '';
  let stableSince = Date.now();
  let reservation = null;
  let reservationTimer;
  let submissionPending = false;
  let pendingNonce = null;
  let wakeTimer;
  let observer = null;
  let lastWakeAt = -Infinity;
  const visible = node => Boolean(node?.isConnected && node.getClientRects().length
    && getComputedStyle(node).visibility !== 'hidden');
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const composer = () => globalThis.__ghrcMessageQueue?.findComposerInput?.() || all(document, '#prompt-textarea, [data-composer-markdown][contenteditable="true"]').at(-1);
  const form = input => input?.closest('form, [data-type="unified-composer"]');
  function read(input) {
    if (!input) return '';
    if (typeof input.value === 'string') return input.value;
    const paragraphs = [...input.children];
    if (paragraphs.length && paragraphs.every(node => node.tagName === 'P')) {
      const readNode = node => {
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
        if (node.nodeName === 'BR') return node.classList.contains('ProseMirror-trailingBreak') ? '' : '\n';
        return [...node.childNodes].map(readNode).join('');
      };
      return paragraphs.map(node => node.childNodes.length === 1 && node.firstChild.nodeName === 'BR'
        ? '' : readNode(node)).join('\n');
    }
    return input.innerText || input.textContent || '';
  }
  const composerText = text => text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\n+$/, '');
  const matchesDraft = (input, text) => composerText(read(input)) === composerText(text);
  function root() {
    // ChatGPT can leave an empty conversation pane mounted before the real one.
    const panes = all(document, '[aria-label="Conversation"], [data-app-action-timeline-scroll]');
    return panes.find(pane => pane.querySelector('[data-message-author-role], [data-content-search-unit-key], [data-testid="generated-image-gallery"]'))
      || panes.find(pane => pane.matches('[aria-label="Conversation"]')) || document;
  }
  const role = (name, transcript = root()) => [...transcript.querySelectorAll(`[data-message-author-role="${name}"], [data-content-search-unit-key$=":${name}"]`)].at(-1);
  const normalize = text => String(text || '').replace(/\s+/g, ' ').trim();
  const hasContext = input => {
    const container = form(input);
    return Boolean(container && ([...container.querySelectorAll('input[type="file"]')].some(node => node.files?.length)
      || all(container, '[data-testid*="attachment" i], [data-testid*="file-preview" i], button[aria-label*="Remove file" i], button[aria-label*="Remove attachment" i], blockquote').length));
  };
  const stopSelector = 'button[data-testid*="stop" i], button[aria-label="Stop" i], button[aria-label*="Stop generating" i], button[aria-label*="Stop response" i]';

  function nativeSend(input) {
    const scope = input?.closest('form') || form(input);
    if (!scope) return;
    for (const selector of SEND_SELECTORS) {
      const button = all(scope, selector).find(candidate =>
        !candidate.id.startsWith('ghrc-') && !String(candidate.className).includes('ghrc-')
        && !/stop|interrupt|steer|voice|dictat|speech|search/i.test(`${candidate.getAttribute('aria-label')} ${candidate.getAttribute('data-testid')}`)
        && !candidate.matches(':disabled, [aria-disabled="true"]'));
      if (button) return button;
    }
  }

  function compactExpiredReservation() {
    if (reservation?.input && Date.now() > reservation.expires) {
      reservation = { nonce: reservation.nonce, expires: reservation.expires };
      clearTimeout(reservationTimer);
      reservationTimer = undefined;
      if (!observer && !submissionPending) {
        signature = '';
        stableSince = Date.now();
      }
    }
  }
  function clearReservation() {
    clearTimeout(reservationTimer);
    reservationTimer = undefined;
    reservation = null;
  }
  function scheduleReservationCleanup() {
    clearTimeout(reservationTimer);
    if (!reservation?.input) return;
    reservationTimer = setTimeout(() => {
      reservationTimer = undefined;
      compactExpiredReservation();
      if (reservation?.input) scheduleReservationCleanup();
    }, Math.max(1, reservation.expires - Date.now() + 1));
  }
  // Observer wakes need only the same latest-turn stability sample as a full
  // snapshot. Do not read historical replies, drafts, attachments, or queues.
  function sampleStability() {
    compactExpiredReservation();
    const input = composer();
    const shared = globalThis.__ghrcMessageQueue?.getDispatcherLifecycle?.();
    const transcript = root();
    const assistant = role('assistant', transcript);
    const user = role('user', transcript);
    const turn = assistant?.closest('[data-testid^="conversation-turn-"], article, .group') || assistant;
    const reply = assistant?.innerText || '';
    const currentSignature = `${location.href}\n${user?.getAttribute('data-message-id') || user?.textContent || ''}\n${reply}`;
    const active = Boolean(shared?.responseActive || all(form(input) || document, stopSelector).length || (turn && (
      all(turn, '[data-message-status="in_progress"], [data-message-status="streaming"], [data-state="streaming"], [data-state="generating"], [data-testid*="streaming" i], [data-testid*="generating" i], [aria-label*="thinking" i], [aria-busy="true"], [role="progressbar"]').length
      || all(turn, 'button, [role="status"], [aria-live]').some(node => /^(?:thinking|working|generating|skip|\.{2,4}|…|[·•]{2,4})$/i.test(normalize(node.textContent)))
    )));
    if (currentSignature !== signature || active) {
      signature = currentSignature;
      stableSince = Date.now();
    }
    return { input, shared, transcript, assistant, user, turn, reply, active };
  }

  function snapshot() {
    const { input, shared, transcript, assistant, user, turn, reply, active } = sampleStability();
    const workOnly = !user && Boolean(assistant?.getAttribute('data-content-search-unit-key')?.startsWith('fallback-turn-'));
    const fresh = isFreshURL(location.href) && !user && !assistant;
    const latestUserAnswered = Boolean(user && assistant && (user.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING));
    // Completion controls must belong to the assistant, never to the user's toolbar.
    const assistantComplete = Boolean(assistant && (assistant.matches('[data-message-status="finished"], [data-state="complete"]')
      || all(assistant, 'button[data-testid="copy-turn-action-button"], button[aria-label="Copy"], button[aria-label*="Good response" i], button[aria-label*="Bad response" i], button[aria-label*="Regenerate" i]').length
      || (turn && all(turn, 'button[data-testid="copy-turn-action-button"], .turn-action-controls button[aria-label="Copy"], .turn-action-controls button[aria-label*="Regenerate" i]').length)));
    const queueLength = Math.max(shared?.queueLength || 0, all(document, '.ghrc-message-queue-item, [aria-label^="Queued message "]').length);
    const draft = read(input);
    const contextPresent = hasContext(input) || Boolean(shared?.hasContext);
    const inferredTask = [...(user?.textContent || '').matchAll(/\b(?:Task:\s*|task\s+)([A-Za-z0-9_-]+-\d+)\b/g)].at(-1)?.[1] || null;
    return {
      url: location.href, fresh, workOnly, known: fresh || Boolean((user || workOnly) && assistant) && (!shared || shared.stateReady && shared.roleStateKnown), active,
      assistantComplete: assistantComplete && (!shared || shared.latestAssistantComplete),
      latestUserAnswered: workOnly || latestUserAnswered && (!shared || shared.latestUserAnswered),
      composerReady: Boolean(input && !document.documentElement.hasAttribute(HOMEPAGE_BOOT_ATTR)
        && !input.disabled && input.getAttribute('aria-disabled') !== 'true'),
      queueLength, submissionPending: submissionPending || Boolean(shared?.submissionPending), signature, stableSince, observedAt: Date.now(), reply,
      draftPresent: Boolean(draft.trim()) || contextPresent, draftTextPresent: Boolean(draft.trim()), hasContext: contextPresent, taskId: inferredTask,
      confirmationText: all(transcript, '[data-message-author-role="assistant"], [data-content-search-unit-key$=":assistant"]').map(node => node.innerText || '').join('\n'),
    };
  }

  function idle(s) {
    return s.known && !s.active && s.composerReady && !s.queueLength && !s.submissionPending
      && (s.fresh || s.latestUserAnswered && s.assistantComplete) && Date.now() - s.stableSince >= SETTLE_MS;
  }

  function selectComposerText(input) {
    input.focus({ preventScroll: true });
    const selection = getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(input);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }

  async function write(input, text, original, canWrite) {
    if (input instanceof HTMLTextAreaElement) {
      input.focus({ preventScroll: true });
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      return matchesDraft(input, text);
    }
    if (!input.isContentEditable || !selectComposerText(input)) return false;
    document.execCommand('insertText', false, text);
    await new Promise(resolve => setTimeout(resolve, 50));
    if (matchesDraft(input, text)) return true;

    // A background tab can reject selection-based editing. Give the host
    // editor the prompt through its paste handler while the original is intact.
    if (!canWrite() || read(input) !== original || !selectComposerText(input)) return false;
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    await new Promise(resolve => setTimeout(resolve, 60));
    return matchesDraft(input, text);
  }

  async function prepare(message) {
    const before = snapshot();
    if (!idle(before) || before.signature !== message.signature || before.hasContext
      || (before.draftPresent && !(message.replaceDraft === true && before.draftTextPresent))) {
      return { ok: false, reason: 'Chat changed, is busy, or contains a protected draft or attachment.' };
    }
    if (typeof message.prompt !== 'string' || !message.prompt.trim() || message.prompt.length > 120000) return { ok: false, reason: 'Invalid prompt.' };
    const input = composer();
    const original = read(input);
    if (Boolean(original.trim()) !== before.draftTextPresent) return { ok: false, reason: 'Composer draft changed before replacement.' };
    const canWrite = () => {
      const current = snapshot();
      return idle(current) && !current.hasContext && current.signature === before.signature
        && composer() === input && current.url === before.url;
    };
    if (!await write(input, message.prompt, original, canWrite)) return { ok: false, reason: 'Composer did not accept text; draft retained for review.' };
    // Background tabs can render or enable the native Send after accepting text.
    // Wait in prepare so the dispatcher can still honor Pause before commit.
    const deadline = performance.now() + SEND_READY_MS;
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!canWrite() || !matchesDraft(input, message.prompt)) {
        return { ok: false, reason: 'Chat or draft changed after filling; prompt remains unsent.' };
      }
      if (nativeSend(input)) {
        reservation = { nonce: message.nonce, input, prompt: message.prompt, signature: before.signature, url: before.url, fresh: before.fresh, expires: Date.now() + 15000 };
        scheduleReservationCleanup();
        return { ok: true, nonce: message.nonce };
      }
    } while (performance.now() < deadline);
    return { ok: false, reason: 'No genuine native Send control; refusing interrupt/steer controls.' };
  }

  async function commit(message) {
    const held = reservation;
    const now = snapshot();
    if (!held || held.nonce !== message.nonce || Date.now() > held.expires || !idle(now) || now.hasContext
      || now.signature !== held.signature || now.url !== held.url || composer() !== held.input
      || !matchesDraft(held.input, held.prompt)) {
      return { ok: false, reason: 'Final activity/identity check failed; nothing sent.' };
    }
    const send = nativeSend(held.input);
    if (!send) return { ok: false, reason: 'No genuine native Send control; refusing interrupt/steer controls.' };
    const policy = globalThis.__ghrcReasoningPolicy;
    if (policy && !await policy.prepareHigh(held.input)) return { ok: false, reason: "High reasoning could not be confirmed; nothing sent." };
    // No await between the final lifecycle check and clicking this exact Send node.
    const final = snapshot();
    if (!idle(final) || final.signature !== held.signature || final.url !== held.url
      || composer() !== held.input || !matchesDraft(held.input, held.prompt) || final.hasContext || !send.isConnected
      || send !== nativeSend(held.input) || send.disabled || /stop|interrupt|steer/i.test(`${send.getAttribute('aria-label')} ${send.getAttribute('data-testid')}`)) {
      return { ok: false, reason: 'Send changed into an unsafe action; nothing sent.' };
    }
    clearReservation();
    submissionPending = true;
    pendingNonce = held.nonce;
    const previousUser = role('user');
    if (policy ? !policy.clickHigh(send) : (send.click(), false)) {
      submissionPending = false;
      pendingNonce = null;
      return { ok: false, reason: "High reasoning changed; nothing sent." };
    }
    if (held.fresh || now.workOnly) return { ok: true, pendingIdentity: true };
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const newConversation = held.fresh && /^https:\/\/chatgpt\.com\/(?:g\/g-p-[a-f0-9]{32}(?:-[A-Za-z0-9-]+)?\/)?c\/[A-Za-z0-9-]+\/?(?:[?#].*)?$/.test(location.href);
      if (location.href !== held.url && !newConversation && !(held.fresh && isFreshURL(location.href))) return { ok: false, uncertain: true, reason: 'Route changed during submission; review this slot before retrying.' };
      const latest = role('user');
      if (latest && latest !== previousUser && (!held.fresh || newConversation) && latest.textContent.includes(`Dispatch reference: ${held.nonce}`)) {
        submissionPending = false;
        pendingNonce = null;
        return { ok: true, url: location.href };
      }
    }
    return { ok: false, uncertain: true, reason: 'Submission was not confirmed. Automatic retry is blocked.' };
  }

  function review(message) {
    const s = snapshot();
    if (message.decision === 'not-sent') {
      if (s.active) return { ok: false, reason: 'Chat is active; review after it finishes.' };
      if (role('user')?.textContent.includes(`Dispatch reference: ${message.nonce}`)) return { ok: false, reason: 'This prompt appears in the conversation. Mark it as sent instead.' };
      if (pendingNonce && pendingNonce !== message.nonce) return { ok: false, reason: 'The submission reference changed.' };
      if (reservation && reservation.nonce !== message.nonce) return { ok: false, reason: 'A different draft is reserved.' };
      submissionPending = false;
      pendingNonce = null;
      clearReservation();
      if (!observer) { signature = ''; stableSince = Date.now(); }
      return { ok: true };
    }
    if (message.decision === 'sent') {
      if (!role('user')?.textContent.includes(`Dispatch reference: ${message.nonce}`) && !snapshot().confirmationText.includes(`DISPATCH_RECEIVED ${message.nonce}`)) return { ok: false, reason: 'Waiting for the task receipt or a verified merge confirmation.' };
      submissionPending = false;
      pendingNonce = null;
      clearReservation();
      if (!observer) { signature = ''; stableSince = Date.now(); }
      return { ok: true, url: location.href };
    }
    return { ok: false, reason: 'Unknown review decision.' };
  }

  let stopped = false;
  function runtimeAlive() {
    try { return Boolean(chrome.runtime.getManifest()); } catch { return false; }
  }
  const invalidated = error => /extension context invalidated/i.test(error?.message || '');
  const adapter = { snapshot, idle, nativeSend, prepare, commit, review, isAlive: () => !stopped && runtimeAlive() };
  globalThis.__ghrcChatDispatcherAdapter = adapter;
  const onMessage = (message, sender, respond) => {
    if (!adapter.isAlive() || (context && !context.active())) return;
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'ghrc-chat-dispatcher:observe') {
      setObserving(message.enabled === true);
      respond({ ok: true });
      return;
    }
    if (message?.type === 'ghrc-chat-dispatcher:snapshot' && message.observe === true) setObserving(true);
    const operation = message?.type === 'ghrc-chat-dispatcher:snapshot' ? Promise.resolve(snapshot())
      : message?.type === 'ghrc-chat-dispatcher:prepare' ? prepare(message)
      : message?.type === 'ghrc-chat-dispatcher:commit' ? commit(message)
      : message?.type === 'ghrc-chat-dispatcher:review' ? Promise.resolve(review(message)) : null;
    if (!operation) return;
    operation.then(respond, error => respond({ ok: false, reason: error.message }));
    return true;
  };
  chrome.runtime.onMessage.addListener(onMessage);
  function stopDispatcher() {
    if (stopped) return;
    stopped = true;
    setObserving(false);
    clearTimeout(reservationTimer);
    reservationTimer = undefined;
    if (reservation?.input) reservation = { nonce: reservation.nonce, expires: reservation.expires };
    signature = '';
    // Chrome may already have removed the listener when the context died.
    if (!runtimeAlive()) return;
    try { chrome.runtime.onMessage.removeListener(onMessage); }
    catch (error) { if (!invalidated(error) && runtimeAlive()) throw error; }
  }
  function canWake() {
    if (!adapter.isAlive() || (context && !context.active())) {
      stopDispatcher();
      return false;
    }
    return observer !== null;
  }
  function handleWakeError(error) {
    if (invalidated(error) || !runtimeAlive()) stopDispatcher();
  }
  function setObserving(enabled) {
    if (!enabled) {
      observer?.disconnect();
      observer = null;
      clearTimeout(wakeTimer);
      wakeTimer = undefined;
      compactExpiredReservation();
      if (!reservation?.input && !submissionPending) {
        signature = '';
        stableSince = Date.now();
      }
      return;
    }
    if (observer || stopped || !runtimeAlive() || (context && !context.active())) return;
    observer = new MutationObserver(() => {
      if (!canWake()) return;
      clearTimeout(wakeTimer);
      // Preserve the quiet period, but never send routine wakes less than five seconds apart.
      const delay = Math.max(WAKE_DEBOUNCE_MS, WAKE_INTERVAL_MS - (Date.now() - lastWakeAt));
      wakeTimer = setTimeout(() => {
        wakeTimer = undefined;
        if (!canWake()) return;
        sampleStability();
        lastWakeAt = Date.now();
        try { chrome.runtime.sendMessage({ type: 'ghrc-chat-dispatcher:wake' }).catch(handleWakeError); }
        catch (error) { handleWakeError(error); }
      }, delay);
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'data-state', 'data-message-status', 'aria-busy', HOMEPAGE_BOOT_ATTR] });
  }
  context?.onStop(stopDispatcher);
  snapshot();
})();
