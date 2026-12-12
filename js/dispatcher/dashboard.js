const connected = Boolean(globalThis.chrome?.runtime?.id);
const { MERGE_ISSUES } = globalThis.__ghrcDispatcherCore;
const $ = id => document.getElementById(id);
const pageUrl = new URL(location.href);
const suppliedId = pageUrl.searchParams.get('session');
const sessionId = /^(?:legacy|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(suppliedId || '')
  ? suppliedId : crypto.randomUUID();
let state = { paused: true, tasks: [], workers: [], events: [] };
let sessions = [];
let renderedRepository;
let deleted = false;
let sessionsRefresh;
let sessionsDirty = false;
let stateRevision = 0;
let pendingWorkerLimit = null;
let savingWorkerLimit = false;
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
const shortenCommitHashes = value => String(value ?? '').replace(/\b[0-9a-f]{40}\b/gi, sha => `${sha.slice(0, 10)}…`);
const notice = text => { $('notice').textContent = text; $('notice').hidden = !text; };
function markDeleted() {
  deleted = true;
  $('run-status').textContent = 'Deleted';
  $('run-status').classList.remove('live');
  for (const control of document.querySelectorAll('button, input, textarea')) control.disabled = true;
  notice('This dispatcher session was deleted. Open another dispatcher to continue.');
}
async function request(message) {
  if (!connected) throw Error('Preview only. Open this dashboard from Flawless to connect your chats.');
  const response = await chrome.runtime.sendMessage({ ...message, sessionId, type: `ghrc-chat-dispatcher:${message.type}` });
  if (!response?.ok) {
    if (response?.error === 'This dispatcher session was deleted.') markDeleted();
    throw Error(response?.error || 'The dispatcher did not respond.');
  }
  return response;
}
async function action(message) {
  try { await request(message); notice(''); await refresh(); } catch (error) { notice(error.message); }
}

const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function formatEventTime(value, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - new Date(value).getTime()) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return 'Just now';
  for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (seconds >= size) return relativeTime.format(-Math.floor(seconds / size), unit);
  }
}
function refreshEventTimes() {
  for (const time of $('events').querySelectorAll('time[datetime]')) time.textContent = formatEventTime(time.dateTime);
}

function render() {
  $('session-name').textContent = sessionId === 'legacy' ? 'Previous dispatcher' : `Dispatcher ${sessionId.slice(0, 8)}`;
  $('session-list').replaceChildren();
  for (const session of sessions) {
    if (session.id === sessionId) continue;
    const link = el('a', `${session.repository} · ${session.paused ? 'Paused' : 'Running'} · ${session.merged}/${session.tasks} merged`);
    link.href = `chat-dispatcher.html?session=${encodeURIComponent(session.id)}`;
    const group = el('div', undefined, 'session-entry');
    const remove = el('button', undefined, 'session-delete');
    remove.type = 'button';
    remove.disabled = !session.paused;
    const name = session.repository || 'empty dispatcher';
    remove.title = session.paused ? 'Delete ' + name : 'Pause this dispatcher before deleting it';
    remove.setAttribute('aria-label', 'Delete dispatcher ' + name + ' ' + session.id.slice(0, 8));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m5 4v6m4-6v6');
    svg.append(path);
    remove.append(svg);
    remove.addEventListener('click', () => {
      if (confirm('Delete the dispatcher for ' + name + '? Its task list and activity will be removed. ChatGPT conversations and open worker tabs will not be deleted.')) {
        remove.disabled = true;
        action({ type: 'delete-session', targetId: session.id }).finally(() => {
          if (remove.isConnected) remove.disabled = !session.paused;
        });
      }
    });
    group.append(link, remove);
    $('session-list').append(group);
  }
  if (!sessions.some(session => session.id !== sessionId)) $('session-list').append(el('span', 'No other dispatcher sessions yet.'));
  const destination = $('project-destination');
  if (destination) destination.textContent = state.workers.length
    ? state.projectUrl ? 'Project pool: ' + state.projectUrl.split('/')[4] : 'Ordinary ChatGPT pool'
    : 'New pools use your Flawless Project setting.';
  $('worker-window-status').textContent = state.windowIssue || (Number.isInteger(state.workerWindowId)
    ? 'New worker tabs stay in the pinned browser window.'
    : 'The first Start pins the worker window.');
  $('confirm-window').hidden = !state.windowIssue;
  $('confirm-window').disabled = !connected || !state.paused;
  $('run-status').textContent = state.paused ? 'Paused' : 'Running';
  $('run-status').classList.toggle('live', !state.paused);
  const repository = state.repository || '';
  if (renderedRepository !== repository) {
    $('repository').value = repository;
    renderedRepository = repository;
  }
  $('repository').disabled = !state.paused;
  const limit = state.workerLimit || 10;
  // Storage and session refreshes must not overwrite an in-progress adjustment.
  if (!state.paused && !savingWorkerLimit) pendingWorkerLimit = null;
  const selectedLimit = pendingWorkerLimit ?? limit;
  $('worker-limit').value = String(selectedLimit);
  $('worker-limit-value').textContent = String(selectedLimit);
  $('worker-limit').disabled = !state.paused || !connected || savingWorkerLimit;
  $('worker-limit-note').textContent = state.workers.length > limit
    ? `Draining to ${limit} workers on Start; existing assignments finish and detached tabs stay open.`
    : state.workers.length && state.workers.length < limit
      ? `Start opens ${limit - state.workers.length} additional worker tabs.`
      : 'Pause to change concurrency. Existing conversations stay open when reducing the pool.';
  $('prefer-codex-pony').checked = Boolean(state.preferCodexPony);
  $('prefer-codex-pony').disabled = !state.paused || !connected;
  $('replace-existing-drafts').checked = state.replaceExistingDrafts === true;
  $('replace-existing-drafts').disabled = !state.paused || !connected;
  $('manifest').disabled = !state.paused || !connected;
  $('checklist-text').disabled = !state.paused || !connected;
  $('import-checklist').disabled = !state.paused || !connected;
  $('start').disabled = !connected || !state.paused || savingWorkerLimit || Boolean(state.windowIssue) || !state.tasks.length || state.workers.some(worker => worker.phase === 'opening' || !worker.tabId);
  $('pause').disabled = !connected || state.paused;
  $('reset').disabled = !connected || !state.paused || !state.workers.length;
  const mergedCount = state.tasks.filter(t => t.status === 'merged').length;
  $('merged-count').textContent = mergedCount;
  $('dispatch-success').hidden = mergedCount === 0 || mergedCount !== state.tasks.length;
  $('active-count').textContent = `${state.workers.length} / ${limit}`;
  $('pending-count').textContent = state.tasks.filter(t => t.status === 'pending').length;
  $('review-count').textContent = state.workers.filter(w => ['review', 'dispatching', 'merge-review'].includes(w.phase) || w.error).length;
  $('workers').replaceChildren();
  const workers = [...state.workers];
  const usedSlots = new Set(workers.map(worker => worker.slot));
  for (let slot = 1; workers.length < limit; slot++) {
    if (!usedSlots.has(slot)) workers.push({ slot, unbound: true });
  }
  workers.sort((a, b) => (a.slot || 0) - (b.slot || 0));
  for (const [i, entry] of workers.entries()) {
    const worker = entry.unbound ? null : entry;
    const card = el('article', undefined, `worker ${worker?.phase || ''}`);
    const top = el('div', undefined, 'worker-top');
    top.append(el('span', `CHAT ${String(entry.slot || i + 1).padStart(2, '0')}`), el('span', undefined, 'dot'));
    card.append(top, el('strong', worker?.taskId || 'Unbound chat'));
    card.append(el('p', worker ? worker.activity || worker.phase.replaceAll('-', ' ') : 'Start creates a fresh chat for this slot.'));
    if (worker?.url) {
      const link = el('a', 'Open chat ↗'); link.href = worker.url; link.target = '_blank'; link.rel = 'noopener'; card.append(link);
    }
    if (worker?.merge) {
      const link = el('a', `Merged PR #${worker.merge.number} ↗`); link.href = worker.merge.url; link.target = '_blank'; link.rel = 'noopener'; card.append(link);
    }
    if (worker?.mergeIssue && Object.hasOwn(MERGE_ISSUES, worker.mergeIssue.code)) {
      const issue = worker.mergeIssue;
      const label = MERGE_ISSUES[issue.code].label;
      const message = `${issue.taskId}: ${label} — ${issue.detail}`;
      const detail = el('p', shortenCommitHashes(message), 'error');
      detail.title = message;
      detail.setAttribute('aria-label', message);
      card.append(detail);
      if (worker.phase === 'merge-review') {
        const controls = el('div', undefined, 'review-actions');
        const retry = el('button', 'Retry existing task');
        retry.disabled = !connected;
        retry.addEventListener('click', () => action({ type: 'retry-merge-review', slot: worker.slot, issue }));
        controls.append(retry);
        card.append(controls);
      }
    }
    if (worker?.error) card.append(el('p', worker.error, 'error'));
    if (worker && ['review', 'dispatching'].includes(worker.phase)) {
      const controls = el('div', undefined, 'review-actions');
      for (const [decision, title] of [['sent', 'I confirmed it sent'], ['not-sent', 'I confirmed it did not send']]) {
        const button = el('button', title); button.disabled = !state.paused;
        button.addEventListener('click', () => action({ type: 'review', slot: worker.slot, decision })); controls.append(button);
      }
      card.append(controls);
    }
    $('workers').append(card);
  }
  $('events').replaceChildren();
  if (!state.events.length) $('events').append(el('li', 'No tasks have been sent.'));
  for (const event of state.events) {
    const row = el('li'); const time = el('time', formatEventTime(event.time)); time.dateTime = event.time; time.title = new Date(event.time).toLocaleString();
    row.append(time, document.createTextNode(event.text)); $('events').append(row);
  }
}

function refreshSessions() {
  sessionsDirty = true;
  if (!sessionsRefresh) {
    sessionsRefresh = (async () => {
      while (sessionsDirty && !deleted) {
        sessionsDirty = false;
        sessions = (await request({ type: 'sessions' })).sessions;
        if (!deleted) render();
      }
    })().finally(() => { sessionsRefresh = undefined; });
  }
  return sessionsRefresh;
}
async function refresh() {
  if (deleted) return;
  if (connected) {
    // Storage notifications received during a request are newer than its snapshot.
    // Retry instead of replacing them with stale worker or task data.
    let revision;
    let next;
    do {
      revision = stateRevision;
      next = (await request({ type: 'state' })).state;
    } while (!deleted && revision !== stateRevision);
    if (deleted) return;
    state = next;
    await refreshSessions();
  }
  if (!deleted) render();
}

function initialize() {
  if (connected && suppliedId !== sessionId) {
    pageUrl.searchParams.set('session', sessionId);
    // Chromium uses the loaded document URL for runtime message senders.
    location.replace(pageUrl.href);
    return;
  }

  setInterval(refreshEventTimes, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshEventTimes(); });

  $('manifest').addEventListener('change', async event => {
    try {
      const file = event.target.files[0];
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) throw Error('Choose a task manifest under 20 MB.');
      const manifest = JSON.parse(await file.text());
      await action({ type: 'import', manifest, repository: $('repository').value.trim() });
    } catch (error) { notice(error.message); }
    event.target.value = '';
  });
  $('import-checklist').addEventListener('click', async () => {
    try {
      const manifest = globalThis.__ghrcDispatcherCore.checklistManifest($('checklist-text').value);
      await request({ type: 'import', manifest, repository: $('repository').value.trim() });
      $('checklist-text').value = '';
      await refresh();
      notice('Imported ' + manifest.tasks.length + ' incomplete checklist items. Start when ready.');
    } catch (error) { notice(error.message); }
  });
  $('start').addEventListener('click', () => action({ type: 'start' }));
  $('confirm-window').addEventListener('click', () => action({ type: 'confirm-window' }));
  $('pause').addEventListener('click', () => action({ type: 'pause' }));
  $('worker-limit').addEventListener('input', () => {
    pendingWorkerLimit = Number($('worker-limit').value);
    $('worker-limit-value').textContent = String(pendingWorkerLimit);
  });
  $('worker-limit').addEventListener('change', async () => {
    if (savingWorkerLimit || !state.paused) return;
    pendingWorkerLimit = Number($('worker-limit').value);
    savingWorkerLimit = true;
    render();
    try {
      await action({ type: 'preferences', workerLimit: pendingWorkerLimit });
    } finally {
      pendingWorkerLimit = null;
      savingWorkerLimit = false;
      if (!deleted) render();
    }
  });
  $('prefer-codex-pony').addEventListener('change', () => action({ type: 'preferences', preferCodexPony: $('prefer-codex-pony').checked }));
  $('replace-existing-drafts').addEventListener('change', () => action({ type: 'preferences', replaceExistingDrafts: $('replace-existing-drafts').checked }));
  $('reset').addEventListener('click', () => action({ type: 'reset-pool' }));
  $('export').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    const link = el('a'); link.href = url; link.download = 'chat-dispatcher-session.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  if (connected) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || deleted) return;
      if (changes.chatDispatcherDeletedSessionIds?.newValue?.includes(sessionId)) {
        markDeleted();
        return;
      }
      const currentKey = sessionId === 'legacy' ? 'chatDispatcherState' : `chatDispatcherState:${sessionId}`;
      const currentPauseKey = sessionId === 'legacy' ? 'chatDispatcherPaused' : `chatDispatcherPaused:${sessionId}`;
      const currentTasksKey = sessionId === 'legacy' ? 'chatDispatcherTasks' : `chatDispatcherTasks:${sessionId}`;
      const metadata = changes[currentKey]?.newValue;
      const tasks = changes[currentTasksKey]?.newValue;
      if (metadata || Array.isArray(tasks) || changes[currentPauseKey]) {
        stateRevision++;
        state = { ...state, ...metadata, tasks: tasks || metadata?.tasks || state.tasks };
        if (changes[currentPauseKey]?.newValue === true) state.paused = true;
        render();
      }
      if (changes[currentPauseKey] || changes.chatDispatcherSessionIds || changes.chatDispatcherDeletedSessionIds || Object.keys(changes).some(key =>
        key.startsWith('chatDispatcherState:') || key === 'chatDispatcherState'
        || key.startsWith('chatDispatcherTasks:') || key === 'chatDispatcherTasks')) {
        refreshSessions().catch(error => notice(error.message));
      }
    });
  } else {
    notice('Open the dispatcher from Flawless ChatGPT to bind chats and run it.');
  }
  refresh().catch(error => notice(error.message));
}

initialize();
