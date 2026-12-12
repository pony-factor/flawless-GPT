(() => {
"use strict";
const { POOL_SIZE, MIN_WORKERS, MAX_WORKERS, validWorkerLimit, workerLimit, CHAT_URL, HOME, projectURL, projectId, isFreshURL, sameFreshURL, matchesConversation, REPOSITORY, chatURL, validSnapshot, parseConfirmations, verifiedMerge, normalizeTasks, scopedPrompt, mergeReminder, MERGE_ISSUES, parseMergeIssues, sameMergeIssue, mergeRetryDue, recordMergeReminder, resetMergeRetry, canAssign, shouldRotate } = globalThis.__ghrcDispatcherCore;

const temporaryChat = url => /^https:\/\/chatgpt\.com\/(?:g\/g-p-[a-f0-9]{32}(?:-[A-Za-z0-9-]+)?\/)?c\/local-chatgpt(?:%3a|:)[A-Za-z0-9-]+(?:[?#].*)?$/i.test(url || '');
const workerHome = state => state.projectUrl || HOME;
const validWindowId = id => Number.isInteger(id) && id >= 0;
const WINDOW_EPOCH_KEY = 'chatDispatcherWindowEpoch';
let windowEpochPromise;
function browserWindowEpoch() {
  if (!windowEpochPromise) windowEpochPromise = (async () => {
    const values = await chrome.storage.session.get([WINDOW_EPOCH_KEY]);
    if (typeof values[WINDOW_EPOCH_KEY] === 'string') return values[WINDOW_EPOCH_KEY];
    const epoch = crypto.randomUUID();
    await chrome.storage.session.set({ [WINDOW_EPOCH_KEY]: epoch });
    return epoch;
  })().catch(error => { windowEpochPromise = undefined; throw error; });
  return windowEpochPromise;
}
async function availableWindow(id) {
  if (!validWindowId(id)) return false;
  try {
    const window = await chrome.windows.get(id);
    return window.id === id && window.type === 'normal';
  } catch { return false; }
}
async function pinWorkerWindow(state, id) {
  if (!await availableWindow(id)) throw Error('Open the dispatcher in the intended normal browser window.');
  state.workerWindowId = id;
  state.workerWindowEpoch = await browserWindowEpoch();
  state.windowIssue = null;
}
async function pauseForWindow(state, reason) {
  state.paused = true;
  if (state.windowIssue !== reason) log(state, reason);
  state.windowIssue = reason;
  await save(state);
  await deactivateObservers(state);
}
async function ensureWorkerWindow(state, dashboardWindowId) {
  if (state.windowIssue) throw Error(state.windowIssue);
  if (validWindowId(state.workerWindowId)) {
    if (state.workerWindowEpoch !== await browserWindowEpoch()) {
      const reason = 'The browser session changed. Confirm the worker window before resuming.';
      await pauseForWindow(state, reason);
      throw Error(reason);
    }
    if (!await availableWindow(state.workerWindowId)) {
      const reason = 'The original worker window is unavailable. Confirm a new window before resuming.';
      await pauseForWindow(state, reason);
      throw Error(reason);
    }
    return;
  }
  // Migrate legacy pools from the first surviving, identity-matched worker.
  // Never infer their destination from the focused window or a remote dashboard.
  let id = dashboardWindowId;
  if (state.workers.length) {
    id = undefined;
    for (const worker of [...state.workers].sort((a, b) => a.slot - b.slot)) {
      if (!worker.tabId) continue;
      const tab = await chrome.tabs.get(worker.tabId).catch(() => null);
      if (tab && (tab.url === worker.url || (worker.fresh && sameFreshURL(tab.url, worker.url)))
        && await availableWindow(tab.windowId)) { id = tab.windowId; break; }
    }
  }
  if (!await availableWindow(id)) {
    const reason = 'The original worker window could not be determined. Confirm a window before resuming.';
    await pauseForWindow(state, reason);
    throw Error(reason);
  }
  await pinWorkerWindow(state, id);
  await save(state);
}
async function createWorkerTab(state) {
  await ensureWorkerWindow(state);
  try {
    return await chrome.tabs.create({ url: workerHome(state), active: false, windowId: state.workerWindowId });
  } catch (error) {
    // The window can close between validation and tab creation. Never retry
    // without a windowId or redirect the task to the currently focused window.
    if (!await availableWindow(state.workerWindowId)) {
      await pauseForWindow(state, 'The original worker window closed during tab creation. Confirm a new window before resuming.');
    }
    throw error;
  }
}
async function configuredHome() {
  const { chatDispatcherProjectUrl } = await chrome.storage.local.get(['chatDispatcherProjectUrl']);
  const value = String(chatDispatcherProjectUrl || '').trim();
  if (!value) return HOME;
  const url = projectURL(value);
  if (!url) throw Error('Invalid Chat Dispatcher Project URL. Correct it in Flawless settings before starting.');
  return url;
}
const REGISTRY_KEY = 'chatDispatcherSessionIds';
const DELETED_KEY = 'chatDispatcherDeletedSessionIds';
const SESSION_ID = /^(?:legacy|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
const stateKey = id => id === 'legacy' ? 'chatDispatcherState' : `chatDispatcherState:${id}`;
const tasksKey = id => id === 'legacy' ? 'chatDispatcherTasks' : `chatDispatcherTasks:${id}`;
const pausedKey = id => id === 'legacy' ? 'chatDispatcherPaused' : `chatDispatcherPaused:${id}`;
const blank = id => ({ id, version: 2, paused: true, repository: '', replaceExistingDrafts: false, workerLimit: POOL_SIZE, tasks: [], workers: [], events: [] });
const serials = new Map();
const pauseRequested = new Set();
const pauseEpoch = new Map();
const persistedPauseEpoch = new Map();
let nextPauseEpoch = 0;
const dirtyTasks = new WeakSet();
const unsavedStates = new WeakSet();
const savedMetadata = new WeakMap();
let registrySerial = Promise.resolve();

function forgetPause(id) {
  pauseRequested.delete(id);
  pauseEpoch.delete(id);
  persistedPauseEpoch.delete(id);
}
function releaseIdleSession(id) {
  if (serials.has(id)) return;
  // Never forget an undurable Pause or reset an epoch while an older Start
  // is still queued. Once the durable pause gate is set, storage is sufficient.
  if (!pauseRequested.has(id) || persistedPauseEpoch.get(id) === pauseEpoch.get(id)) forgetPause(id);
}
function requestPause(id) {
  const epoch = ++nextPauseEpoch;
  pauseRequested.add(id);
  pauseEpoch.set(id, epoch);
  persistedPauseEpoch.delete(id);
  return epoch;
}
function acknowledgePause(id, epoch) {
  if (pauseEpoch.get(id) !== epoch) return;
  persistedPauseEpoch.set(id, epoch);
  releaseIdleSession(id);
}
const locked = (id, action) => {
  const next = (serials.get(id) || Promise.resolve()).then(action);
  const tail = next.catch(() => {});
  serials.set(id, tail);
  tail.then(() => {
    // A predecessor must not remove a newer queue tail.
    if (serials.get(id) !== tail) return;
    serials.delete(id);
    releaseIdleSession(id);
  });
  return next;
};
async function sessionIds() {
  const values = await chrome.storage.local.get([REGISTRY_KEY, DELETED_KEY, 'chatDispatcherState']);
  const ids = Array.isArray(values[REGISTRY_KEY]) ? values[REGISTRY_KEY] : [];
  // Older single-dispatcher sessions remain accessible and are never overwritten.
  return [...new Set([...(values.chatDispatcherState ? ['legacy'] : []), ...ids.filter(id => SESSION_ID.test(id))])]
    .filter(id => !(values[DELETED_KEY] || []).includes(id));
}
function withRegistry(action) {
  const next = registrySerial.then(action);
  const tail = next.catch(() => {});
  registrySerial = tail;
  tail.then(() => {
    if (registrySerial === tail) registrySerial = Promise.resolve();
  });
  return next;
}
async function requireUndeleted(id) {
  const values = await chrome.storage.local.get([DELETED_KEY]);
  if ((values[DELETED_KEY] || []).includes(id)) throw Error('This dispatcher session was deleted.');
}
function saveNewSession(id, values) {
  return withRegistry(async () => {
    await requireUndeleted(id);
    const ids = await sessionIds();
    // Publish the session and its first saved state together. Visiting an
    // unused dashboard must not create a persistent registry entry.
    await chrome.storage.local.set({
      ...values,
      ...(!ids.includes(id) ? { [REGISTRY_KEY]: [...ids, id] } : {})
    });
  });
}
function deleteSession(id, target) {
  if (typeof target !== 'string' || !SESSION_ID.test(target) || target === id) {
    throw Error('Choose another dispatcher session.');
  }
  // Serialize against Start, dispatch ticks, and other changes in the target,
  // not the requesting dashboard: two dashboards may delete concurrently.
  return locked(target, () => withRegistry(async () => {
    await requireUndeleted(id);
    const ids = await sessionIds();
    if (!ids.includes(target)) throw Error('Dispatcher session not found.');
    const state = await readMetadata(target);
    if (!state.paused) throw Error('Pause that dispatcher before deleting it.');
    await deactivateObservers(state);
    const values = await chrome.storage.local.get([DELETED_KEY]);
    // Keep a tombstone so an already-open dashboard cannot register it again.
    await chrome.storage.local.set({
      [REGISTRY_KEY]: ids.filter(candidate => candidate !== target),
      [DELETED_KEY]: [...(values[DELETED_KEY] || []), target]
    });
    await chrome.storage.local.remove([stateKey(target), tasksKey(target), pausedKey(target)]);
    forgetPause(target);
    return { ok: true };
  }));
}
// Explicit deletion tombstones authorize reclamation of saved records.
// Keep the tombstones themselves: old open dashboards must remain blocked.
let cleanupInFlight;
function cleanupDeletedSessions() {
  if (cleanupInFlight) return cleanupInFlight;
  const cleanup = withRegistry(async () => {
    const values = await chrome.storage.local.get([REGISTRY_KEY, DELETED_KEY]);
    const deleted = values[DELETED_KEY];
    if (!Array.isArray(deleted) || !deleted.length) return;
    const ids = [...new Set(deleted.filter(id => typeof id === 'string' && SESSION_ID.test(id)))];
    const registry = values[REGISTRY_KEY] || [];
    const remaining = registry.filter(id => !ids.includes(id));
    if (remaining.length !== registry.length) await chrome.storage.local.set({ [REGISTRY_KEY]: remaining });
    // Repair a deletion interrupted after the tombstone was saved.
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const keys = batch.flatMap(id => [stateKey(id), tasksKey(id), pausedKey(id)]);
      const records = await chrome.storage.local.get(keys);
      const existing = keys.filter(key => records[key] !== undefined);
      if (existing.length) await chrome.storage.local.remove(existing);
      for (const id of batch) if (!serials.has(id)) forgetPause(id);
    }
  });
  cleanupInFlight = cleanup.finally(() => { cleanupInFlight = undefined; });
  return cleanupInFlight;
}
function pruneWorkerBookkeeping(state) {
  for (const worker of state.workers) {
    delete worker.lastSeen; // Legacy observation timestamps are never used.
    if (!worker.reservation && ['ready', 'running', 'awaiting-merge', 'merge-review', 'merged'].includes(worker.phase)) {
      delete worker.dispatchNonce;
    }
  }
}

// Keep checklist records out of the hot worker-state path. Existing embedded
// checklists migrate on the next write, with both records saved together.
function metadataFrom(values, id) {
  const state = values[stateKey(id)] || blank(id);
  state.id = id;
  state.workerLimit = workerLimit(state);
  if (values[pausedKey(id)] || pauseRequested.has(id)) state.paused = true;
  return state;
}
async function readMetadata(id) {
  return metadataFrom(await chrome.storage.local.get([stateKey(id), pausedKey(id)]), id);
}
async function isPaused(id) {
  return pauseRequested.has(id) || (await readMetadata(id)).paused;
}
const markTasks = state => dirtyTasks.add(state);
const summarizeTasks = tasks => ({
  total: tasks.length,
  merged: tasks.filter(task => task.status === 'merged').length,
});
const readState = async (id = 'legacy') => {
  const values = await chrome.storage.local.get([stateKey(id), tasksKey(id), pausedKey(id)]);
  const state = metadataFrom(values, id);
  if (!values[stateKey(id)]) unsavedStates.add(state);
  if (Array.isArray(state.tasks)) {
    markTasks(state);
  } else {
    const tasks = values[tasksKey(id)];
    // Missing split data must block dispatch, not silently create an empty list.
    if (!Array.isArray(tasks)) throw Error('Dispatcher checklist storage is missing.');
    savedMetadata.set(state, JSON.stringify(state));
    state.tasks = tasks;
  }
  return state;
};
async function save(state) {
  if (pauseRequested.has(state.id)) state.paused = true;
  pruneWorkerBookkeeping(state);
  const writeTasks = dirtyTasks.has(state);
  if (writeTasks) {
    state.version = 3;
    state.taskSummary = summarizeTasks(state.tasks);
  }
  const { tasks, ...metadata } = state;
  const encoded = JSON.stringify(metadata);
  if (!writeTasks && savedMetadata.get(state) === encoded) return;
  const values = { [stateKey(state.id)]: metadata };
  if (writeTasks) values[tasksKey(state.id)] = tasks;
  if (unsavedStates.has(state)) {
    await saveNewSession(state.id, values);
    unsavedStates.delete(state);
  } else {
    await chrome.storage.local.set(values);
  }
  savedMetadata.set(state, encoded);
  dirtyTasks.delete(state);
}
const log = (state, text) => { state.events.unshift({ time: new Date().toISOString(), text }); state.events.length = Math.min(state.events.length, 200); };
const dashboardSession = sender => {
  if (sender.id !== chrome.runtime.id || !sender.url) return null;
  const url = new URL(sender.url);
  if (`${url.protocol}//${url.host}${url.pathname}` !== chrome.runtime.getURL('chat-dispatcher.html')) return null;
  const id = url.searchParams.get('session') || 'legacy';
  return SESSION_ID.test(id) ? id : null;
};
function listSessions() {
  return withRegistry(async () => {
    const sessions = [];
    const emptyIds = new Set();
    for (const id of await sessionIds()) {
      const values = await chrome.storage.local.get([stateKey(id), pausedKey(id)]);
      if (!values[stateKey(id)]) {
        // Earlier versions registered dashboard visits without saving state.
        // Preserve even orphaned checklist records for possible recovery.
        const records = await chrome.storage.local.get([tasksKey(id)]);
        if (records[tasksKey(id)] === undefined) emptyIds.add(id);
        continue;
      }
      const state = metadataFrom(values, id);
      const summary = state.taskSummary || summarizeTasks(state.tasks || []);
      sessions.push({ id, repository: state.repository, paused: state.paused, tasks: summary.total,
        merged: summary.merged, workers: state.workers.length, workerLimit: workerLimit(state) });
    }
    if (emptyIds.size) {
      const values = await chrome.storage.local.get([REGISTRY_KEY]);
      const registry = Array.isArray(values[REGISTRY_KEY]) ? values[REGISTRY_KEY] : [];
      // Hold the same registry lock as the first save, so cleanup cannot
      // remove a session while its real state is being published.
      await chrome.storage.local.remove([...emptyIds].map(pausedKey));
      await chrome.storage.local.set({ [REGISTRY_KEY]: registry.filter(id => !emptyIds.has(id)) });
      // No tombstone: a still-open blank dashboard can import tasks later.
    }
    return sessions;
  });
}

const sessionComplete = state => state.tasks.length > 0
  && state.tasks.every(task => task.status === 'merged')
  && state.workers.every(worker => !worker.reservation && !worker.rotation
    && (!worker.taskId || worker.phase === 'merged'));

async function deactivateObservers(state) {
  const ids = new Set(state.workers.flatMap(worker => [worker.tabId, worker.rotation?.newTabId, worker.rotation?.previousTabId]).filter(Boolean));
  await Promise.allSettled([...ids].map(tabId => chrome.tabs.sendMessage(tabId, {
    type: 'ghrc-chat-dispatcher:observe', enabled: false,
  })));
}

async function snapshot(tabId, allowFresh = false, observe = false) {
  const tab = await chrome.tabs.get(tabId);
  if (!CHAT_URL.test(tab.url || '') && !temporaryChat(tab.url) && !(allowFresh && isFreshURL(tab.url))) throw Error('The bound tab left its ChatGPT conversation. Rebind it explicitly.');
  let result;
  try { result = await chrome.tabs.sendMessage(tabId, { type: 'ghrc-chat-dispatcher:snapshot', ...(observe ? { observe: true } : {}) }); }
  catch {
    // Extension reloads invalidate old content listeners without reloading the chat.
    await chrome.scripting.executeScript({ target: { tabId }, files: ['js/composer/chat-dispatcher.js'] });
    result = await chrome.tabs.sendMessage(tabId, { type: 'ghrc-chat-dispatcher:snapshot', ...(observe ? { observe: true } : {}) });
  }
  if (result.url !== tab.url) {
    const frame = temporaryChat(tab.url) ? await chrome.webNavigation.getFrame({ tabId, frameId: 0 }) : null;
    if (frame?.url !== result.url || !CHAT_URL.test(result.url || '')) throw Error('Tab identity changed during observation.');
  }
  return result;
}

// A draft can only be replaced with explicit consent and positive evidence that
// it consists of ordinary text. Unknown/older adapters and contextual content block.
function draftBlocksDispatch(state, observed) {
  if (observed.hasContext === true) return true;
  if (!observed.draftPresent) return false;
  return !(state.replaceExistingDrafts === true && observed.draftTextPresent === true && observed.hasContext === false);
}

async function sendToWorker(state, worker, task, prompt) {
  const observed = await snapshot(worker.tabId, worker.fresh === true);
  if (!validSnapshot(observed, Date.now(), worker.fresh === true) || draftBlocksDispatch(state, observed)) return false;
  if (worker.url !== observed.url) {
    if (!worker.fresh || !sameFreshURL(observed.url, worker.url)) throw Error('Worker conversation changed.');
    worker.url = observed.url;
  }
  if (!await availableWindow(state.workerWindowId)) {
    await pauseForWindow(state, 'The original worker window closed before submission. Confirm a new window before resuming.');
    return false;
  }
  const nonce = crypto.randomUUID();
  // Persist the reservation before any UI mutation. A service-worker restart
  // leaves this slot blocked for review instead of replaying an uncertain send.
  const previousPhase = worker.phase;
  worker.phase = 'dispatching';
  worker.reservation = { nonce, taskId: task?.id || worker.taskId, kind: task ? 'task' : 'follow-up', previousPhase, time: Date.now() };
  if (task) { task.status = 'dispatching'; markTasks(state); }
  await save(state);
  const ready = await chrome.tabs.sendMessage(worker.tabId, { type: 'ghrc-chat-dispatcher:prepare', nonce, signature: observed.signature, replaceDraft: state.replaceExistingDrafts === true && observed.draftTextPresent === true && observed.hasContext === false, prompt: `${prompt}\n\nStart your response with this exact receipt line, then complete the task:\nDISPATCH_RECEIVED ${nonce}\n\nDispatch reference: ${nonce}` });
  if (!ready?.ok) {
    worker.phase = 'review';
    worker.error = ready?.reason || 'The composer refused the prompt.';
    log(state, `Slot ${worker.slot}: ${worker.error}`);
    await save(state);
    return false;
  }
  // Pause may have been pressed while prepare was in flight. Check persisted
  // state, not only the in-memory copy loaded at the start of this cycle.
  if (await isPaused(state.id)) {
    state.paused = true;
    worker.phase = 'review';
    worker.error = 'Paused after preparation; the draft was left unsent.';
    await save(state);
    return false;
  }
  if (!await availableWindow(state.workerWindowId)) {
    worker.phase = 'review';
    worker.error = 'The worker window closed after preparation; the draft was left unsent.';
    await pauseForWindow(state, worker.error);
    return false;
  }
  if (await isPaused(state.id)) {
    state.paused = true;
    worker.phase = 'review';
    worker.error = 'Paused after preparation; the draft was left unsent.';
    await save(state);
    return false;
  }
  const sent = await chrome.tabs.sendMessage(worker.tabId, { type: 'ghrc-chat-dispatcher:commit', nonce });
  if (!sent?.ok) {
    worker.phase = 'review';
    worker.error = sent?.reason || 'Send was not confirmed. Review before retrying.';
    if (task) { task.status = 'uncertain'; markTasks(state); }
    log(state, `Slot ${worker.slot}: ${worker.error}`);
    await save(state);
    return false;
  }
  if (task) {
    task.chatUrl = worker.url;
    task.status = 'running';
    markTasks(state);
    worker.taskId = task.id;
    resetMergeRetry(worker);
    worker.pendingTaskIds = [task.id];
    worker.verifiedTaskIds = [];
    delete worker.merge;
  } else {
    recordMergeReminder(worker);
    delete worker.mergeReviewOverride;
  }
  worker.phase = sent.pendingIdentity ? 'identifying' : 'running';
  worker.error = '';
  worker.activity = sent.pendingIdentity ? 'Waiting for the unique task receipt' : 'Working';
  if (sent.pendingIdentity) worker.dispatchNonce = nonce;
  else delete worker.reservation;
  log(state, `Slot ${worker.slot}: sent ${task ? task.id : `merge follow-up for ${worker.taskId}`}.`);
  await save(state);
  return true;
}

// Rotation is reserved before opening a tab. Once its replacement ID is saved,
 // a restarted service worker can complete the same handoff without creating
 // another chat or dispatching a fourth task to the old conversation.
async function finishRotation(state, worker) {
  const rotation = worker.rotation;
  if (!rotation?.newTabId) {
    worker.phase = 'review';
    worker.error = 'Chat rotation was interrupted before the replacement was recorded. Inspect open chats and rebind the slot.';
    await save(state);
    return false;
  }
  if (await isPaused(state.id)) {
    worker.activity = 'Rotation paused; original chat retained';
    await save(state);
    return false;
  }
  const replacement = await chrome.tabs.get(rotation.newTabId);
  if (replacement.windowId !== state.workerWindowId) {
    worker.phase = 'review';
    worker.error = 'Replacement chat is outside the pinned worker window. Original chat was not closed.';
    await pauseForWindow(state, worker.error);
    return false;
  }
  if (!replacement.url || replacement.pendingUrl) {
    worker.activity = 'Waiting for the replacement destination to load';
    await save(state);
    return false;
  }
  if (!sameFreshURL(replacement.url, workerHome(state))) {
    throw Error('Replacement tab left the configured new-chat destination. Original chat was not closed.');
  }
  const original = await chrome.tabs.get(rotation.previousTabId).catch(() => null);
  if (original) {
    if (original.url !== rotation.previousUrl || original.pendingUrl) {
      throw Error('Original chat navigated during rotation. It was not closed.');
    }
    const observed = await snapshot(rotation.previousTabId);
    if (!validSnapshot(observed) || observed.draftPresent) {
      worker.activity = 'Waiting for original chat to become idle before closing it';
      await save(state);
      return false;
    }
    await chrome.tabs.remove(rotation.previousTabId);
  }
  Object.assign(worker, {
    tabId: rotation.newTabId, url: replacement.url, title: 'New chat',
    fresh: true, phase: 'ready', taskId: null, reminderSent: false,
    pendingTaskIds: [], verifiedTaskIds: [], activity: 'Fresh chat ready', error: '',
  });
  resetMergeRetry(worker);
  delete worker.rotation;
  delete worker.reservation;
  delete worker.dispatchNonce;
  delete worker.merge;
  log(state, `Slot ${worker.slot}: detached and closed the previous chat after three verified jobs; opened a fresh chat.`);
  await save(state);
  return true;
}

async function rotateWorker(state, worker) {
  worker.phase = 'rotating';
  worker.activity = 'Opening a new chat after three verified jobs';
  worker.rotation = { previousTabId: worker.tabId, previousUrl: worker.url };
  await save(state);
  try {
    const replacement = await createWorkerTab(state);
    worker.rotation.newTabId = replacement.id;
    await save(state);
    if (replacement.windowId !== state.workerWindowId) {
      worker.phase = 'review';
      worker.error = 'Replacement chat opened outside the pinned worker window. Original chat was not closed.';
      await pauseForWindow(state, worker.error);
      return false;
    }
  } catch (error) {
    // If creating the replacement failed, leave the verified old chat intact.
    // Do not automatically repeat a possibly successful, unrecorded creation.
    worker.phase = 'review';
    worker.error = 'Could not record a replacement chat. Inspect browser tabs before retrying: ' + error.message;
    await save(state);
    return false;
  }
  return finishRotation(state, worker);
}

async function githubRead(repository, suffix = '') {
  if (!REPOSITORY.test(repository)) throw Error('Invalid repository.');
  const tokens = await TokenVault.loadTokens({ refresh: true });
  for (const token of [...tokens.map(entry => entry.token), '']) {
    try { return await fetchGitHub(`https://api.github.com/repos/${repository}${suffix}`, token); }
    catch { /* Try another existing Flawless connection, then public access. */ }
  }
  throw Error('GitHub verification failed. Check Flawless GitHub access and network connectivity; no task advanced.');
}

async function verify(confirmation) {
  const pr = await githubRead(confirmation.repository, `/pulls/${confirmation.number}`);
  return { repository: pr.base?.repo?.full_name || confirmation.repository, number: pr.number,
    url: pr.html_url, state: pr.state, merged: pr.merged === true,
    mergeCommit: pr.merged === true ? pr.merge_commit_sha : null };
}

// A smaller target drains the existing pool without discarding assignments or
// closing browser tabs. No new assignment is made while the pool is oversized.
const draining = state => state.workers.length > workerLimit(state);
async function retireWorker(state, worker) {
  if (!draining(state) || worker.reservation || worker.rotation
    || !(worker.phase === 'merged' || (worker.phase === 'ready' && !worker.taskId))
    || await isPaused(state.id)) return false;
  await deactivateObservers({ workers: [worker] });
  state.workers = state.workers.filter(candidate => candidate !== worker);
  log(state, `Slot ${worker.slot}: retired during pool reduction; chat left open at ${worker.url}.`);
  await save(state);
  return true;
}

async function tick(id = 'legacy') {
  const state = await readState(id);
  if (state.paused || state.workers.length < workerLimit(state)
    || state.workers.some(worker => worker.phase === 'opening' || !worker.tabId)) return;
  // Migrate once before repeated pause checks so they never load the checklist.
  if (dirtyTasks.has(state)) await save(state);
  try {
    try { await ensureWorkerWindow(state); }
    catch (error) { if (state.windowIssue) return; throw error; }
    const workers = draining(state) ? [...state.workers].sort((a, b) => b.slot - a.slot) : [...state.workers];
    for (const worker of workers) {
      if (await isPaused(id) || (!draining(state) && sessionComplete(state))) return;
      if (worker.phase === 'review' && worker.reservation?.kind === 'task') {
        // Recovery observes exact task merge proof only; it never retries a send.
        try {
          const tab = await chrome.tabs.get(worker.tabId);
          if (CHAT_URL.test(tab.url || '') && (!worker.fresh || matchesConversation(tab.url, worker.url))) {
            await chrome.scripting.executeScript({ target: { tabId: worker.tabId }, files: ['js/composer/chat-dispatcher.js'] });
            const proofSnapshot = await snapshot(worker.tabId, false, true);
            for (const proof of parseConfirmations(proofSnapshot.confirmationText || proofSnapshot.reply, state.repository, worker.reservation.taskId)) {
              if (!verifiedMerge(proof, await verify(proof))) continue;
              worker.taskId = worker.reservation.taskId; worker.pendingTaskIds = [worker.taskId]; worker.verifiedTaskIds = [];
              resetMergeRetry(worker);
              worker.url = proofSnapshot.url; worker.fresh = false; worker.phase = 'running'; worker.error = '';
              const task = state.tasks.find(task => task.id === worker.taskId);
              if (task) { task.status = 'running'; task.chatUrl = worker.url; markTasks(state); }
              delete worker.reservation;
              log(state, `Slot ${worker.slot}: recovered ${worker.taskId} using GitHub-verified merge proof; no prompt replayed.`);
              await save(state); break;
            }
          }
        } catch { /* Keep the uncertain slot blocked until its proof is available. */ }
      }
      if (worker.phase === 'rotating') {
        try { await finishRotation(state, worker); }
        catch (error) {
          worker.error = error.message;
          log(state, `Slot ${worker.slot}: ${error.message}`);
          await save(state);
        }
        continue;
      }
      if (['review', 'dispatching', 'opening'].includes(worker.phase)) continue;
      try {
        if (worker.phase === 'identifying') {
          const tab = await chrome.tabs.get(worker.tabId);
          if (sameFreshURL(tab.url, worker.url)) continue;
          if (!CHAT_URL.test(tab.url || '') && !temporaryChat(tab.url)) {
            if (tab.pendingUrl || temporaryChat(tab.url)) { worker.activity = 'Waiting for new-chat navigation'; await save(state); continue; }
            throw Error(`New chat left ChatGPT before its task receipt: ${tab.url || 'URL unavailable'}`);
          }
          await chrome.scripting.executeScript({ target: { tabId: worker.tabId }, files: ['js/composer/chat-dispatcher.js'] });
          const receipt = await snapshot(worker.tabId, false, true);
          if (!CHAT_URL.test(receipt.url || '')) { worker.activity = 'Waiting for the permanent conversation URL'; await save(state); continue; }
          if (!matchesConversation(receipt.url, worker.url)) throw Error('New conversation is outside the expected Project or ordinary chat destination. Review the slot.');
          if (!(receipt.confirmationText || receipt.reply || '').includes(`DISPATCH_RECEIVED ${worker.dispatchNonce}`)) {
            worker.activity = 'Waiting for the unique task receipt'; await save(state); continue;
          }
          const accepted = await chrome.tabs.sendMessage(worker.tabId, { type: 'ghrc-chat-dispatcher:review', nonce: worker.dispatchNonce, decision: 'sent' });
          if (!accepted?.ok) throw Error('The task receipt could not release its submission guard.');
          worker.url = receipt.url; worker.fresh = false; worker.phase = 'running'; worker.error = '';
          delete worker.reservation;
          const assigned = state.tasks.find(task => task.id === worker.taskId);
          if (assigned) { assigned.chatUrl = worker.url; markTasks(state); }
          log(state, `Slot ${worker.slot}: confirmed the unique receipt for ${worker.taskId}.`);
        }
        if (worker.fresh) {
          await chrome.scripting.executeScript({ target: { tabId: worker.tabId }, files: ['js/composer/chat-dispatcher.js'] });
        }
        const observed = await snapshot(worker.tabId, worker.fresh === true, true);
        if (observed.url !== worker.url) {
          if (!worker.fresh || !sameFreshURL(observed.url, worker.url)) throw Error('Worker URL changed; automatic reassignment is disabled.');
          worker.url = observed.url;
        }
        worker.error = '';
        if (!validSnapshot(observed, Date.now(), worker.fresh === true)) {
          worker.activity = observed.active ? 'Working' : 'Waiting for stable completion';
          await save(state);
          continue;
        }
        worker.activity = draftBlocksDispatch(state, observed) ? 'Draft or composer context present — left untouched' : 'Idle';
        if (worker.taskId && worker.phase !== 'merged') {
          worker.pendingTaskIds ||= [worker.taskId];
          worker.verifiedTaskIds ||= [];
          for (const taskId of worker.pendingTaskIds.filter(id => !worker.verifiedTaskIds.includes(id))) {
            const confirmations = parseConfirmations(observed.confirmationText || observed.reply, state.repository, taskId);
            for (const confirmation of confirmations) {
              const actual = await verify(confirmation);
              if (verifiedMerge(confirmation, actual)) {
                worker.verifiedTaskIds.push(taskId);
                worker.merge = actual;
                const finished = state.tasks.find(task => task.id === taskId);
                if (finished) { finished.status = 'merged'; finished.merge = actual; finished.chatUrl = worker.url; markTasks(state); }
                log(state, `Slot ${worker.slot}: GitHub verified ${taskId} merged as PR #${actual.number}.`);
                break;
              }
            }
          }
          const merged = worker.pendingTaskIds.every(id => worker.verifiedTaskIds.includes(id));
          if (merged) { worker.phase = 'merged'; resetMergeRetry(worker); }
          if (!draining(state) && sessionComplete(state)) {
            await save(state);
            return;
          }
          if (!merged) {
            const outstanding = worker.pendingTaskIds.filter(id => !worker.verifiedTaskIds.includes(id));
            // Only the latest stable reply can report a blocker. Historical
            // merge proofs are still verified first, even during review.
            const issues = parseMergeIssues(observed.reply, state.repository, outstanding);
            const review = issues.find(issue => MERGE_ISSUES[issue.code].review
              && !sameMergeIssue(issue, worker.mergeReviewOverride));
            const issue = review || issues[0];
            if (!sameMergeIssue(issue, worker.mergeIssue)) {
              if (issue) {
                worker.mergeIssue = issue;
                log(state, `Slot ${worker.slot}: ${issue.taskId} — ${MERGE_ISSUES[issue.code].label}: ${issue.detail}`);
              } else delete worker.mergeIssue;
            }
            if (!issues.some(candidate => sameMergeIssue(candidate, worker.mergeReviewOverride))) {
              delete worker.mergeReviewOverride;
            }
            if (review) {
              worker.phase = 'merge-review';
              worker.activity = MERGE_ISSUES[review.code].label;
              await save(state);
              continue;
            }
            worker.phase = 'awaiting-merge';
            if (!draftBlocksDispatch(state, observed)) {
              if (mergeRetryDue(worker)) {
                await sendToWorker(state, worker, null, mergeReminder(worker, state.repository));
              } else {
                worker.activity = (issue ? MERGE_ISSUES[issue.code].label : 'Awaiting GitHub-verified merge confirmation')
                  + '; retry after ' + new Date(worker.mergeRetryAt).toLocaleTimeString();
              }
            }
            await save(state);
            continue;
          }
        }
        if (draining(state)) {
          if (await retireWorker(state, worker)) continue;
          if (canAssign(worker)) worker.activity = 'Waiting for pool reduction';
          await save(state);
          continue;
        }
        if (canAssign(worker) && !draftBlocksDispatch(state, observed)) {
          if (shouldRotate(state.tasks, worker)) {
            // Replacing a draft for a send never authorizes deleting its tab.
            if (observed.draftPresent) {
              worker.activity = 'Draft present — waiting to rotate without closing it';
              await save(state);
              continue;
            }
            await rotateWorker(state, worker);
            continue;
          }
          const next = state.tasks.find(task => task.status === 'pending');
          if (next) await sendToWorker(state, worker, next, scopedPrompt(next, state.repository, { preferCodexPony: Boolean(state.preferCodexPony) }));
          else worker.activity = 'All imported tasks assigned';
        }
        await save(state);
      } catch (error) {
        worker.error = error.message;
        // A failed/uncertain send must never become a fresh dispatch after restart.
        if (worker.phase === 'dispatching') worker.phase = 'review';
        log(state, `Slot ${worker.slot}: ${error.message}`);
        await save(state);
      }
    }
  } finally {
    // Pause bypasses the session queue. Repeat cleanup after any in-flight tick
    // so a snapshot that raced with Pause cannot leave an observer enabled.
    if (!draining(state) && sessionComplete(state) && !state.paused && !pauseRequested.has(id)) {
      state.paused = true;
      log(state, 'All tasks verified. Dispatcher observation stopped.');
      await save(state);
    }
    if (state.paused || pauseRequested.has(id) || await isPaused(id)) {
      await deactivateObservers(state);
    }
  }
}

async function command(message, id = 'legacy') {
  if (!SESSION_ID.test(id)) throw Error('Invalid dispatcher session.');
  await requireUndeleted(id);
  if (message.type === 'sessions') return { ok: true, sessions: await listSessions() };
  const state = await readState(id);
  if (message.type === 'state') return { ok: true, state };
  if (message.type === 'preferences') {
    if (!state.paused) throw Error('Pause before changing dispatcher preferences.');
    if ('workerLimit' in message) {
      if (!validWorkerLimit(message.workerLimit)) throw Error(`Choose a whole number of workers from ${MIN_WORKERS} to ${MAX_WORKERS}.`);
      state.workerLimit = message.workerLimit;
    }
    if ('preferCodexPony' in message) {
      if (typeof message.preferCodexPony !== 'boolean') throw Error('Invalid publishing preference.');
      state.preferCodexPony = message.preferCodexPony;
    }
    if ('replaceExistingDrafts' in message) {
      if (typeof message.replaceExistingDrafts !== 'boolean') throw Error('Invalid draft replacement preference.');
      state.replaceExistingDrafts = message.replaceExistingDrafts;
    }
    await save(state);
    return { ok: true };
  }
  if (message.type === 'confirm-window') {
    if (!state.paused) throw Error('Pause before changing the worker window.');
    if (!state.windowIssue) throw Error('The worker window is already pinned.');
    await pinWorkerWindow(state, message.dashboardWindowId);
    log(state, 'Confirmed the worker window. Existing worker tabs and assignments were retained.');
    await save(state);
    return { ok: true };
  }
  if (message.type === 'tabs') {
    const tabs = (await chrome.tabs.query({ url: ['https://chatgpt.com/c/*', 'https://chatgpt.com/g/g-p-*/c/*'] })).filter(tab => CHAT_URL.test(tab.url || ''));
    return { ok: true, tabs: tabs.map(({ id, windowId, title, url }) => ({ id, windowId, title, url })) };
  }
  if (message.type === 'import') {
    if (!state.paused) throw Error('Pause before importing tasks.');
    if (state.workers.some(worker => worker.taskId)) throw Error('Export the current session and reset its pool before replacing tasks.');
    if (!REPOSITORY.test(message.repository || '')) throw Error('Enter owner/repository.');
    const tasks = normalizeTasks(message.manifest);
    state.repository = message.repository;
    state.tasks = tasks;
    markTasks(state);
    state.workerHints = (message.manifest?.worker_pool || []).map(worker => ({ ...worker, url: chatURL(worker.url) })).filter(worker => worker.url);
    log(state, `Imported ${tasks.length} tasks; previously sent tasks are excluded from new assignments.`);
    await save(state);
    return { ok: true };
  }
  if (message.type === 'bind') {
    if (!state.paused) throw Error('Pause before changing the pool.');
    if (state.workers.length) throw Error('Reset the existing pool before rebinding.');
    const limit = workerLimit(state);
    if (!Array.isArray(message.tabIds) || message.tabIds.length !== limit || new Set(message.tabIds).size !== limit) throw Error(`Select exactly ${limit} different conversation tabs.`);
    // Prevent two independent dispatchers from controlling the same browser tab.
    for (const otherId of await sessionIds()) {
      if (otherId === id) continue;
      const other = await readMetadata(otherId);
      if (other.workers.some(worker => message.tabIds.includes(worker.tabId)
        || message.tabIds.includes(worker.rotation?.newTabId))) {
        throw Error('A selected chat is already owned by another dispatcher.');
      }
    }
    const workers = [];
    let adoptedWindowId;
    for (const tabId of message.tabIds) {
      const tab = await chrome.tabs.get(tabId);
      if (!CHAT_URL.test(tab.url || '')) throw Error('Only existing ChatGPT conversation tabs can be bound.');
      if (adoptedWindowId === undefined) adoptedWindowId = tab.windowId;
      // Inject into already-open tabs without reloading or interrupting them.
      await chrome.scripting.executeScript({ target: { tabId }, files: ['js/composer/chat-dispatcher.js'] });
      const s = await snapshot(tabId);
      const taskId = message.assignments?.[tabId] || s.taskId;
      if (!taskId || !/^[A-Za-z0-9_-]{1,80}$/.test(taskId)) throw Error(`Identify the current task for ${tab.title} before adopting it.`);
      if (workers.some(worker => worker.taskId === taskId)) throw Error('Two selected chats have the same task. Resolve duplicates before starting.');
      const history = state.tasks.filter(task => task.chatUrl === tab.url && task.status !== 'pending').map(task => task.id);
      workers.push({ slot: workers.length + 1, tabId, url: tab.url, title: tab.title, taskId, phase: 'running', reminderSent: false,
        pendingTaskIds: [...new Set([...history, taskId])], verifiedTaskIds: [] });
      const task = state.tasks.find(candidate => candidate.id === taskId);
      if (task) { task.status = 'running'; task.chatUrl = tab.url; markTasks(state); }
    }
    await pinWorkerWindow(state, adoptedWindowId);
    state.workers = workers;
    const firstProject = projectId(workers[0].url);
    state.projectUrl = firstProject && workers.every(worker => matchesConversation(worker.url, workers[0].url)) ? HOME + 'g/' + firstProject + '/project' : '';
    log(state, `Adopted ${workers.length} existing chats. No prompts were sent.`);
    await save(state);
    return { ok: true };
  }
  if (message.type === 'start') {
    if (message.pauseEpoch !== undefined && message.pauseEpoch !== (pauseEpoch.get(id) || 0)) throw Error('Start was canceled by Pause.');
    if (state.workers.some(worker => worker.phase === 'opening' || !worker.tabId)) throw Error('Pool creation was interrupted. Pause and detach the incomplete pool before starting again.');
    if (!state.tasks.some(task => task.status === 'pending') && !state.workers.length) throw Error('Import checklist tasks first.');
    await githubRead(state.repository);
    await ensureWorkerWindow(state, message.dashboardWindowId);
    const limit = workerLimit(state);
    if (state.workers.length < limit) {
      if (!state.workers.length) {
        const home = await configuredHome();
        state.projectUrl = home === HOME ? '' : home;
      }
      // Reserve new slots durably before creating tabs. Existing worker IDs,
      // recovery records, and the original Project destination are retained.
      const used = new Set(state.workers.map(worker => worker.slot));
      const additions = [];
      for (let slot = 1; state.workers.length + additions.length < limit; slot++) {
        if (used.has(slot)) continue;
        additions.push({ slot, phase: 'opening', fresh: true });
      }
      state.workers.push(...additions);
      await save(state);
      for (const worker of additions) {
        if (message.pauseEpoch !== undefined && message.pauseEpoch !== (pauseEpoch.get(id) || 0)) throw Error('Start was canceled by Pause.');
        const tab = await createWorkerTab(state);
        Object.assign(worker, { tabId: tab.id, url: workerHome(state), phase: 'ready', reminderSent: false });
        if (tab.windowId !== state.workerWindowId) {
          worker.phase = 'review';
          worker.error = 'New worker opened outside the pinned window; inspect it before proceeding.';
          await pauseForWindow(state, worker.error);
          throw Error(worker.error);
        }
        await save(state);
      }
      log(state, `Created ${additions.length} fresh chats. Existing workers are retained.`);
    }
    if (draining(state)) log(state, `Reducing the pool to ${limit} workers after current assignments finish.`);
    if (message.pauseEpoch !== undefined && message.pauseEpoch !== (pauseEpoch.get(id) || 0)) throw Error('Start was canceled by Pause.');
    pauseRequested.delete(id);
    persistedPauseEpoch.delete(id);
    await chrome.storage.local.set({ [pausedKey(id)]: false });
    state.paused = false;
    log(state, 'Dispatching started. Busy chats are observation-only.');
    await save(state);
    return { ok: true };
  }
  if (message.type === 'reset-pool') {
    if (!state.paused) throw Error('Pause first.');
    await deactivateObservers(state);
    state.workers = [];
    state.workerWindowId = null;
    state.workerWindowEpoch = null;
    state.windowIssue = null;
    log(state, 'Pool detached. Browser tabs and their running work were left untouched.');
    await save(state);
    return { ok: true };
  }
  if (message.type === 'retry-merge-review') {
    const worker = state.workers.find(w => w.slot === message.slot);
    if (!worker || worker.phase !== 'merge-review' || !worker.mergeIssue
      || worker.reservation || worker.rotation
      || !sameMergeIssue(worker.mergeIssue, message.issue)) {
      throw Error('The merge review changed. Refresh the slot before retrying.');
    }
    // Authorize one new continuation, not a completion or a replay of a
    // potentially successful send. The usual snapshot guards still apply.
    worker.mergeReviewOverride = { ...worker.mergeIssue };
    worker.phase = 'awaiting-merge';
    worker.mergeRetryAt = 0;
    worker.activity = 'Merge retry requested';
    log(state, `Slot ${worker.slot}: operator requested a retry for ${worker.mergeIssue.taskId}.`);
    await save(state);
    return { ok: true };
  }
  if (message.type === 'review') {
    if (!state.paused) throw Error('Pause before resolving an uncertain slot.');
    const worker = state.workers.find(w => w.slot === message.slot);
    if (!worker || !['review', 'dispatching'].includes(worker.phase)) throw Error('This slot does not need review.');
    const held = worker.reservation;
    if (!held?.nonce) throw Error('No submission reference is recorded. Detach and re-adopt this chat after reviewing it.');
    await chrome.scripting.executeScript({ target: { tabId: worker.tabId }, files: ['js/composer/chat-dispatcher.js'] });
    const reviewed = await chrome.tabs.sendMessage(worker.tabId, { type: 'ghrc-chat-dispatcher:review', nonce: held.nonce, decision: message.decision });
    if (!reviewed?.ok && message.decision === 'sent') {
      const observed = await snapshot(worker.tabId);
      for (const proof of parseConfirmations(observed.confirmationText || observed.reply, state.repository, held.taskId)) {
        if (verifiedMerge(proof, await verify(proof))) { reviewed.ok = true; reviewed.url = observed.url; break; }
      }
    }
    if (!reviewed?.ok) throw Error(reviewed?.reason || 'The chat could not confirm that review decision.');
    const candidate = held.kind === 'task' ? state.tasks.find(t => t.id === held.taskId) : null;
    if (message.decision === 'sent') {
      if (worker.fresh) {
        const tab = await chrome.tabs.get(worker.tabId);
        if (!matchesConversation(reviewed.url, worker.url) || tab.url !== reviewed.url) throw Error('Review could not confirm the new conversation identity.');
        worker.url = reviewed.url; worker.fresh = false;
      }
      if (candidate) { candidate.status = 'running'; markTasks(state); worker.taskId = candidate.id; worker.pendingTaskIds = [candidate.id]; worker.verifiedTaskIds = []; resetMergeRetry(worker); delete worker.merge; }
      else recordMergeReminder(worker);
      worker.phase = 'running';
    } else if (message.decision === 'not-sent') {
      if (candidate) { candidate.status = 'pending'; markTasks(state); }
      worker.phase = held.previousPhase || 'awaiting-merge';
    } else throw Error('Review whether the message was sent first.');
    delete worker.reservation;
    worker.error = '';
    await save(state);
    return { ok: true };
  }
  throw Error('Unsupported command.');
}

// A tick reads current state, so duplicate wake requests need no separate
// queue entry. Reserve the trailing tick at its original position in the
// session FIFO; explicit commands still use locked() individually.
const pendingTicks = new Map();
function scheduleTick(id) {
  if (pendingTicks.has(id)) return pendingTicks.get(id);
  const next = locked(id, async () => {
    pendingTicks.delete(id);
    // A deletion could have been queued before this tick.
    await requireUndeleted(id);
    await tick(id);
  });
  pendingTicks.set(id, next);
  next.catch(() => {});
  return next;
}

// Batch wake routing as well: at most one active lookup and one accumulated
// batch. Routing never waits for a session's tick, so slow sessions cannot
// stall independent worker pools. An alarm covers every session in its batch.
let pendingSweep = null;
let routingSweep = null;
function tickAll(tabId = null) {
  if (!pendingSweep) pendingSweep = { all: false, tabs: new Set() };
  if (tabId === null) {
    pendingSweep.all = true;
    pendingSweep.tabs.clear();
  } else if (!pendingSweep.all) {
    pendingSweep.tabs.add(tabId);
    // Bound the routing batch even when many distinct tabs wake together.
    if (pendingSweep.tabs.size > 128) {
      pendingSweep.all = true;
      pendingSweep.tabs.clear();
    }
  }
  if (!routingSweep) {
    routingSweep = Promise.resolve().then(async () => {
      try {
        while (pendingSweep) {
          const batch = pendingSweep;
          pendingSweep = null;
          try {
            const ids = await sessionIds();
            await Promise.allSettled(ids.map(async id => {
              const state = await readMetadata(id);
              if (state.paused) return;
              if (!batch.all && !state.workers.some(worker => batch.tabs.has(worker.tabId)
                || batch.tabs.has(worker.rotation?.newTabId))) return;
              scheduleTick(id);
            }));
          } catch { /* The next wake or fallback alarm can retry routing. */ }
        }
      } finally {
        routingSweep = null;
      }
    });
  }
  return routingSweep;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'ghrc-chat-dispatcher:wake' && sender.id === chrome.runtime.id && sender.tab && (CHAT_URL.test(sender.url || '') || isFreshURL(sender.url))) {
    tickAll(sender.tab.id);
    respond({ ok: true });
    return;
  }
  const id = dashboardSession(sender);
  if (!id || !message?.type?.startsWith('ghrc-chat-dispatcher:')) return;
  if ((message.sessionId || 'legacy') !== id) {
    respond({ ok: false, error: 'Dispatcher session does not match its dashboard.' });
    return;
  }
  message = { ...message, type: message.type.slice('ghrc-chat-dispatcher:'.length) };
  // Pause bypasses the worker lock and applies only to this session.
  if (message.type === 'delete-session') {
    Promise.resolve().then(() => deleteSession(id, message.targetId))
      .then(respond, error => respond({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'pause') {
    const epoch = requestPause(id);
    withRegistry(async () => {
      await requireUndeleted(id);
      await chrome.storage.local.set({ [pausedKey(id)]: true });
      await deactivateObservers(await readMetadata(id));
      acknowledgePause(id, epoch);
    }).then(() => respond({ ok: true }), error => respond({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'start' || message.type === 'confirm-window') {
    // Use the actual extension-page sender, not a supplied window ID or focus.
    message = { ...message, dashboardWindowId: sender.tab?.windowId, pauseEpoch: pauseEpoch.get(id) || 0 };
  }
  locked(id, () => command(message, id)).then(result => {
    respond(result);
    if (message.type === 'start' || message.type === 'retry-merge-review') scheduleTick(id);
  }, error => respond({ ok: false, error: error.message }));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'chat-dispatcher') tickAll();
  if (alarm.name === 'chat-dispatcher-cleanup') cleanupDeletedSessions().catch(() => {});
});
chrome.windows.onRemoved.addListener(windowId => {
  sessionIds().then(async ids => {
    await Promise.allSettled(ids.map(async id => {
      const metadata = await readMetadata(id);
      if (metadata.workerWindowId !== windowId) return;
      await locked(id, async () => {
        await requireUndeleted(id);
        const state = await readState(id);
        if (state.workerWindowId !== windowId || state.windowIssue) return;
        await pauseForWindow(state, 'The original worker window closed. Confirm a new window before resuming.');
      });
    }));
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(tabId => {
  sessionIds().then(ids => Promise.all(ids.map(id => locked(id, async () => {
    const state = await readState(id);
    const worker = state.workers.find(w => w.tabId === tabId);
    if (worker && worker.phase === 'rotating' && worker.rotation?.previousTabId === tabId) return;
    if (worker) {
      worker.phase = 'review';
      worker.error = 'Bound tab was closed. Rebind explicitly; no replacement tab was opened.';
      await save(state);
    }
    const rotating = state.workers.find(w => w.phase === 'rotating' && w.rotation?.newTabId === tabId);
    if (rotating) {
      rotating.phase = 'review';
      rotating.error = 'Replacement chat was closed during rotation. Inspect the original tab and rebind.';
      await save(state);
    }
  })))).catch(() => {});
});
const pauseOnStartup = () => withRegistry(async () => {
  const ids = await sessionIds();
  const epochs = ids.map(id => [id, requestPause(id)]);
  await chrome.storage.local.set(Object.fromEntries(ids.map(id => [pausedKey(id), true])));
  await Promise.all(epochs.map(async ([id, epoch]) => {
    await deactivateObservers(await readMetadata(id));
    acknowledgePause(id, epoch);
  }));
});
chrome.runtime.onStartup.addListener(pauseOnStartup);
chrome.runtime.onInstalled.addListener(pauseOnStartup);
chrome.alarms.create('chat-dispatcher', { periodInMinutes: 0.5 }).catch(() => console.error('Could not schedule the dispatcher alarm.'));
// Do not reset the hourly schedule whenever the service worker wakes up.
Promise.resolve(chrome.alarms.get?.('chat-dispatcher-cleanup')).then(alarm => {
  if (!alarm) return chrome.alarms.create('chat-dispatcher-cleanup', { periodInMinutes: 60 });
}).catch(() => console.error('Could not schedule dispatcher cleanup.'));

if (globalThis.__GHRC_DISPATCHER_TEST__) Object.assign(globalThis.__GHRC_DISPATCHER_TEST__, {
  tick, tickAll, scheduleTick, command, sendToWorker, sessionIds, readState, listSessions, locked, cleanupDeletedSessions,
  drainWakeRouting: () => routingSweep || Promise.resolve(),
  runtimeCounts: () => ({ queues: serials.size, pendingTicks: pendingTicks.size, pauseRequests: pauseRequested.size, pauseEpochs: pauseEpoch.size }),
});

})();