(() => {
  "use strict";

  const SETTING = "monthlyChatProjects";
  const EDITOR = '#prompt-textarea, [data-composer-markdown][contenteditable="true"]';
  const SEND = 'button[data-testid="composer-submit-button"], button[data-testid="send-button"], button#composer-submit-button, button[aria-label="Send" i], button[aria-label="Send prompt" i], button[aria-label="Send message" i]';
  const TURNS = '[data-message-author-role], [data-content-search-unit-key$=":user"], [data-content-search-unit-key$=":assistant"]';
  const MAX_WAIT = 30 * 60 * 1000;
  const PROJECT_ID = /^g-p-[a-f0-9]{32}$/i;
  const normalize = text => String(text || "").replace(/\s+/g, " ").trim();
  const monthName = date => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(date);

  function conversationId(path) {
    return /^\/c\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/?$/i.exec(path)?.[1] || null;
  }

  function eligibleConversation(data, candidate) {
    if (!data || (data.conversation_id || data.id) !== candidate.id
      || !Object.hasOwn(data, "gizmo_id") || data.gizmo_id || data.gizmo_type
      || data.conversation_template_id || data.is_archived || data.is_temporary
      || data.is_do_not_remember || data.is_visible === false) return false;
    const created = Number(data.create_time) * 1000;
    if (!Number.isFinite(created) || created < candidate.at - 5000
      || created > candidate.at + 120000 || !data.mapping) return false;
    const messages = Object.values(data.mapping).map(node => node?.message).filter(Boolean);
    const users = messages.filter(message => message.author?.role === "user"
      && !message.metadata?.is_visually_hidden_from_conversation);
    if (users.length !== 1) return false;
    const parts = users[0].content?.parts;
    return Array.isArray(parts) && normalize(parts.filter(part => typeof part === "string").join("\n")) === candidate.text
      && messages.some(message => message.author?.role === "assistant" && message.status === "finished_successfully"
        && !message.metadata?.is_visually_hidden_from_conversation);
  }

  function privateDefaultProject(project) {
    // ChatGPT switches shared projects to project-only memory. Never adopt
    // a project whose default-memory status is missing or ambiguous.
    return PROJECT_ID.test(project?.id || "")
      && ["global", "unset"].includes(project.memory_scope)
      && !project.is_shared && !project.shared && !project.is_public;
  }

  async function findMonthlyProject(request, name) {
    const seen = new Set();
    const matches = new Map();
    let cursor = null;
    for (let page = 0; page < 50; page++) {
      const query = new URLSearchParams({ conversations_per_gizmo: "0", limit: "20", owned_only: "true" });
      if (cursor !== null) query.set("cursor", cursor);
      const data = await request("/backend-api/gizmos/snorlax/sidebar?" + query);
      if (!Array.isArray(data?.items)) throw new Error("Unrecognized project list.");
      for (const item of data.items) {
        const project = item?.gizmo?.gizmo;
        if (!PROJECT_ID.test(project?.id || "") || typeof project.display?.name !== "string") {
          throw new Error("Unrecognized project entry.");
        }
        if (project.display.name === name) matches.set(project.id, project);
      }
      if (data.cursor === null || data.cursor === undefined || data.cursor === "") {
        if (matches.size > 1) throw new Error("Multiple projects have this month's name.");
        const project = [...matches.values()][0];
        if (project && !privateDefaultProject(project)) throw new Error("Monthly project is not confirmed private with default memory.");
        return project || null;
      }
      cursor = String(data.cursor);
      if (seen.has(cursor)) throw new Error("Project list pagination repeated.");
      seen.add(cursor);
    }
    throw new Error("Project list pagination was incomplete.");
  }

  async function organize({ request, storage, key, candidate, valid }) {
    const path = "/backend-api/conversation/" + candidate.id;
    if (!valid() || !eligibleConversation(await request(path), candidate) || !valid()) return false;
    const name = monthName(new Date(candidate.at));
    let project = await findMonthlyProject(request, name);
    if (!valid()) return false;
    if (!project) {
      // Persist an intent before creating a project. A lost response or
      // stale project list must not cause a second creation in another tab.
      const record = (await storage.get(key))[key];
      if (record) throw new Error("Monthly project creation is pending, or its project is no longer listed.");
      if (!valid()) return false;
      await storage.set({ [key]: { pending: true } });
      if (!valid()) {
        await storage.remove(key);
        return false;
      }
      const result = await request("/backend-api/projects", "POST", {
        name, instructions: "", memory_scope: "unset",
      });
      const created = result?.gizmo?.gizmo || result?.gizmo || result;
      const id = created?.id;
      if (!PROJECT_ID.test(id || "")) throw new Error("Project creation could not be confirmed.");
      await storage.set({ [key]: { id } });
      // Require the actual native project to be visible and safe before
      // placing any private conversation in it.
      if (!valid()) return false;
      project = await findMonthlyProject(request, name);
      if (project?.id !== id) throw new Error("New monthly project is not yet confirmed in the project list.");
    }
    const record = (await storage.get(key))[key];
    if (record?.id && record.id !== project.id) throw new Error("Monthly project identity changed.");
    if (!valid() || !eligibleConversation(await request(path), candidate) || !valid()) return false;
    await request(path, "PATCH", { gizmo_id: project.id });
    const verified = await request(path);
    if (verified?.gizmo_id !== project.id) throw new Error("Monthly project assignment could not be confirmed.");
    return true;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { monthName, conversationId, eligibleConversation, privateDefaultProject, findMonthlyProject, organize };
    return;
  }

  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;
  let enabled = false;
  let pending = null;
  let timer;
  let busy = false;

  function clear() {
    pending = null;
    clearInterval(timer);
    timer = undefined;
  }

  function fresh() {
    return location.pathname === "/" && !location.search && !location.hash
      && !document.querySelector(TURNS)
      && !document.querySelector('#ghrc-temporary-chat-inline[aria-pressed="true"], [data-testid*="temporary-chat" i][aria-pressed="true"]');
  }

  function editor() {
    const inputs = [...document.querySelectorAll(EDITOR)].filter(input =>
      input.getClientRects().length && !input.closest('[hidden], [inert], [aria-hidden="true"], [role="dialog"]'));
    return inputs.length === 1 ? inputs[0] : null;
  }

  function arm(event) {
    if (!enabled || !context.active() || !event.isTrusted || !fresh()) return;
    const input = editor();
    const form = input?.closest('form, [data-type="unified-composer"]');
    if (!form) return;
    const send = form.querySelector(SEND);
    if (!send || send.disabled || send.getAttribute("aria-disabled") === "true"
      || /stop|interrupt|steer/i.test(send.getAttribute("aria-label") || "")) return;
    if (event.type === "click") {
      if (event.button !== 0 || event.target.closest?.(SEND) !== send) return;
    } else if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
      || event.isComposing || event.repeat || !input.contains(event.target)) return;
    const text = normalize(input.value ?? input.innerText ?? input.textContent);
    if (!text || /\bDispatch reference:/i.test(text)) return;
    clear();
    pending = { text, at: Date.now(), id: null };
    timer = setInterval(check, 1000);
  }

  function ready(candidate) {
    if (!enabled || !context.active() || pending !== candidate || conversationId(location.pathname) !== candidate.id) return false;
    const snapshot = globalThis.__ghrcChatDispatcherAdapter?.snapshot?.();
    return Boolean(snapshot?.known && snapshot.latestUserAnswered && snapshot.assistantComplete
      && !snapshot.active && !snapshot.submissionPending && !snapshot.queueLength
      && Date.now() - snapshot.stableSince >= 1500);
  }

  async function assign(candidate) {
    const response = await fetch("/api/auth/session", { credentials: "include", cache: "no-store" });
    if (!response.ok) throw new Error("ChatGPT session unavailable.");
    const session = await response.json();
    if (!session?.accessToken || !session?.user?.id || !session?.account?.id) throw new Error("ChatGPT account unavailable.");
    const account = session.account.id;
    const headers = { accept: "application/json", authorization: "Bearer " + session.accessToken, "chatgpt-account-id": account };
    const request = async (path, method = "GET", body) => {
      const result = await fetch(path, {
        method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
        credentials: "include", cache: "no-store", ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!result.ok) throw new Error("Monthly project request failed (" + result.status + ").");
      return result.status === 204 ? null : result.json();
    };
    const key = "monthlyChatProject:" + session.user.id + ":" + account + ":" + monthName(new Date(candidate.at));
    // Native Web Locks serialize project discovery/creation between ChatGPT
    // tabs in this browser profile. No unsafe fallback if unavailable.
    if (!navigator.locks?.request) throw new Error("Monthly project locking unavailable.");
    return navigator.locks.request(key, () => organize({
      request, storage: chrome.storage.local, key, candidate, valid: () => ready(candidate),
    }));
  }

  function check() {
    if (!pending || !enabled || !context.active()) return clear();
    if (Date.now() - pending.at > MAX_WAIT) return clear();
    const id = conversationId(location.pathname);
    if (!id) {
      if (!fresh() && location.pathname !== "/") clear();
      return;
    }
    if (pending.id && pending.id !== id) return clear();
    pending.id = id;
    if (busy || !ready(pending)) return;
    const candidate = pending;
    busy = true;
    void assign(candidate).catch(error => {
      // Never redirect, reload, replay a send, or log conversation content.
      console.warn("Flawless monthly chat organization:", error.message);
    }).finally(() => {
      busy = false;
      if (pending === candidate) clear();
    });
  }

  function routeChanged() {
    if (!pending) return;
    if (pending.id && conversationId(location.pathname) !== pending.id) return clear();
    check();
  }

  function settingsChanged(changes, area) {
    if (area !== "local" || !changes[SETTING]) return;
    enabled = changes[SETTING].newValue === true;
    if (!enabled) clear();
  }

  chrome.storage.onChanged.addListener(settingsChanged);
  void context.run(async () => {
    enabled = (await chrome.storage.local.get({ [SETTING]: false }))[SETTING] === true;
  });
  window.addEventListener("click", arm, true);
  window.addEventListener("keydown", arm, true);
  window.addEventListener("ghrc:route-change", routeChanged);
  window.addEventListener("popstate", clear);
  context.onStop(() => {
    clear();
    window.removeEventListener("click", arm, true);
    window.removeEventListener("keydown", arm, true);
    window.removeEventListener("ghrc:route-change", routeChanged);
    window.removeEventListener("popstate", clear);
    chrome.storage.onChanged.removeListener(settingsChanged);
  });
})();
