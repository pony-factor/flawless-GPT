(() => {
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;
  const WIDGET_ID = "github-repositories-for-chatgpt";
  const COMPOSER_SWAP_GRACE_MS = 1500;
  const REPOSITORIES_READY_ATTR = "data-ghrc-repositories-ready";
  const NEW_CHAT_ATTR = "data-ghrc-new-chat";
  const HIDE_DICTATION_ATTR = "data-ghrc-hide-dictation";
  const HIDE_ATTACHMENT_ATTR = "data-ghrc-hide-attachment";
  const COMPACT_HEADER_ATTR = "data-ghrc-compact-header";
  const COMPOSER_READY_ATTR = "data-ghrc-composer-ready";
  const HIDDEN_WELCOME_CLASS = "ghrc-hidden-welcome";
  const USAGE_STORAGE_KEY = "repositoryUsage";
  const PINNED_STORAGE_KEY = "pinnedRepositories";
  const HIDDEN_OWNERS_KEY = "hiddenOwners";
  const OWNER_GROUPS_PER_PAGE_KEY = "ownerGroupsPerPage";
  const SHOW_REPOSITORY_SEARCH_KEY = "showRepositorySearch";
  const REPOSITORY_SEARCH_SHORTCUT_KEY = "repositorySearchShortcut";
  const searchShortcutUtils = globalThis.__ghrcRepositorySearchShortcut;
  let repositorySearchShortcut = searchShortcutUtils.normalize();
  const ENABLE_CUSTOM_REPOSITORIES_KEY = "enableCustomRepositorySearch";
  const CUSTOM_REPOSITORIES_KEY = "customRepositorySearchOverrides";
  const CUSTOM_ORGANIZATIONS_KEY = "customRepositorySearchOrganizations";
  const ORGANIZATION_LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;
  const SHOW_REPOSITORY_TOTAL_KEY = "showRepositoryTotal";
  const SHOW_BULK_MERGE_BUTTON_KEY = "showBulkMergeButton";
  const PERSONAL_REPOSITORY_COLUMN_TITLE_KEY = "personalRepositoryColumnTitle";
  const SHOW_WOOTEN_LINK_SEARCH_KEY = "showWootenLinkSearch";
  const DEFAULT_OWNER_GROUPS_PER_PAGE = 6;
  const REPOSITORIES_PER_COLUMN = 7;
  const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
  let mountScheduled = false;
  let composerSwapTimer = null;
  let dashboardPreferences = null;
  let dashboardPreferenceRevision = 0;
  let repositoryRequest = null;
  let repositorySearchQuery = "";
  let repositoryOverrideDraft = null;
  let repositoryOverrideStatus = "";
  let repositoryOverridePending = false;
  let restoreRepositorySearchFocus = false;
  let wootenLinkEntriesRequest = null;
  let layoutObserver = null;
  let observedLayoutContainer = null;

  function githubIcon(className = "ghrc-github-icon") {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("class", className);
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      "M12 .7a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2.23c-3.22.7-3.9-1.37-3.9-1.37-.52-1.34-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.57-.29-5.27-1.28-5.27-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.16 1.18A10.9 10.9 0 0 1 12 6.19c.98 0 1.95.13 2.87.39 2.19-1.49 3.15-1.18 3.15-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.71 5.38-5.29 5.67.42.36.79 1.07.79 2.16v3.18c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .7Z",
    );
    icon.append(path);
    return icon;
  }

  function repositoryIcon() {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("class", "ghrc-repository-icon");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      "M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-8.5a1.25 1.25 0 0 0 0 2h8.5a.75.75 0 0 1 0 1.5h-8.5A2.75 2.75 0 0 1 2 14.75Zm2.5-1A1 1 0 0 0 3.5 2.5v9.87c.38-.24.81-.37 1.25-.37h7.75V1.5Z",
    );
    icon.append(path);
    return icon;
  }

  function isDashboardPage() {
    return location.pathname === "/";
  }

  function findComposer() {
    const prompt = document.querySelector('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
    if (!prompt) return null;

    return prompt.closest("form") || prompt.closest('[data-type="unified-composer"]');
  }

  function clearPageAdjustments() {
    document.documentElement.removeAttribute(NEW_CHAT_ATTR);
    document.querySelectorAll(`.${HIDDEN_WELCOME_CLASS}`).forEach((element) => {
      element.classList.remove(HIDDEN_WELCOME_CLASS);
    });
  }

  function updateWelcomeHeading(composer) {
    if (
      !document.documentElement.hasAttribute(COMPACT_HEADER_ATTR)
    ) {
      document.querySelectorAll(`.${HIDDEN_WELCOME_CLASS}`).forEach((element) => {
        element.classList.remove(HIDDEN_WELCOME_CLASS);
      });
      return;
    }

    const hiddenHeading = document.querySelector(`.${HIDDEN_WELCOME_CLASS}`);
    if (hiddenHeading?.isConnected && !hiddenHeading.contains(composer)) return;

    const main = composer.closest("main") || document.querySelector("main");
    if (!main) return;

    const composerBounds = composer.getBoundingClientRect();
    const candidates = [...main.querySelectorAll('h1, h2, [role="heading"]')]
      .filter((heading) => {
        if (!heading.textContent.trim() || heading.closest(`#${WIDGET_ID}`)) return false;

        const bounds = heading.getBoundingClientRect();
        const headingCenter = bounds.left + (bounds.width / 2);
        const composerCenter = composerBounds.left + (composerBounds.width / 2);
        const isAboveComposer = bounds.bottom <= composerBounds.top + 8
          && composerBounds.top - bounds.bottom < 320;
        const isHorizontallyAligned = Math.abs(headingCenter - composerCenter)
          < Math.max(160, composerBounds.width / 2);
        return isAboveComposer && isHorizontallyAligned;
      })
      .sort((first, second) => (
        second.getBoundingClientRect().bottom - first.getBoundingClientRect().bottom
      ));

    if (candidates[0]) {
      candidates[0].classList.add(HIDDEN_WELCOME_CLASS);
      return;
    }

    const thread = composer.closest("#thread");
    if (!thread) return;

    let composerRegion = composer;
    while (composerRegion.parentElement && composerRegion.parentElement !== thread) {
      composerRegion = composerRegion.parentElement;
    }

    if (composerRegion.parentElement === thread) {
      composerRegion.previousElementSibling?.classList.add(HIDDEN_WELCOME_CLASS);
    }
  }

  function applyPageAdjustments(composer) {
    if (!document.documentElement.hasAttribute(NEW_CHAT_ATTR)) {
      document.documentElement.setAttribute(NEW_CHAT_ATTR, "true");
    }
    updateWelcomeHeading(composer);
  }

  function updateWidgetLayout(widget, composer) {
    const content = composer.closest("main");
    let parent = widget.parentElement;
    // display: contents wrappers have no box; offsets use the nearest layout box.
    while (parent && getComputedStyle(parent).display === "contents") {
      parent = parent.parentElement;
    }
    if (!content || !parent) return;

    const contentBounds = content.getBoundingClientRect();
    const parentBounds = parent.getBoundingClientRect();
    const contentCenter = contentBounds.left + (contentBounds.width / 2);
    const parentCenter = parentBounds.left + (parentBounds.width / 2);
    const availableWidth = Math.max(0, Math.floor(contentBounds.width - 40));

    widget.style.setProperty("--ghrc-available-width", `${availableWidth}px`);
    widget.toggleAttribute("data-ghrc-stacked", availableWidth <= 840);
    widget.style.setProperty(
      "--ghrc-center-offset",
      `${Math.round(contentCenter - parentCenter)}px`,
    );

    if (observedLayoutContainer === content) return;
    layoutObserver ??= new ResizeObserver(scheduleMount);
    layoutObserver.disconnect();
    layoutObserver.observe(content);
    observedLayoutContainer = content;
  }

  async function loadDisplayPreferences() {
    const preferences = await chrome.storage.local.get({
      hideDictationButton: false,
      hideAttachmentButton: false,
      compactNewChatHeader: true,
    });
    if (!context.active()) return;
    document.documentElement.toggleAttribute(
      HIDE_DICTATION_ATTR,
      Boolean(preferences.hideDictationButton),
    );
    document.documentElement.toggleAttribute(
      HIDE_ATTACHMENT_ATTR,
      preferences.hideAttachmentButton === true,
    );
    document.documentElement.toggleAttribute(
      COMPACT_HEADER_ATTR,
      Boolean(preferences.compactNewChatHeader),
    );
    scheduleMount();
  }

  function daysSince(timestamp) {
    if (!timestamp) return 3650;
    return Math.max(0, (Date.now() - new Date(timestamp).getTime()) / DAY_IN_MILLISECONDS);
  }

  function repositoryScore(repository, usage) {
    const repositoryUsage = usage[repository.fullName.toLowerCase()] || {};
    const freshness = Math.exp(-daysSince(repository.pushedAt) / 120);
    const frequency = Math.min(1, Math.log2((repositoryUsage.opens || 0) + 1) / 4);
    const recentlyOpened = repositoryUsage.lastOpened
      ? Math.exp(-daysSince(repositoryUsage.lastOpened) / 30)
      : 0;

    return (freshness * 0.6) + (frequency * 0.27) + (recentlyOpened * 0.13);
  }

  function normalizedPins(pinnedRepositories) {
    const seen = new Set();
    return (Array.isArray(pinnedRepositories) ? pinnedRepositories : [])
      .filter((fullName) => typeof fullName === "string" && fullName.includes("/"))
      .map((fullName) => fullName.trim())
      .filter((fullName) => {
        const key = fullName.toLowerCase();
        if (!fullName || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function normalizedHiddenOwners(owners) {
    const seen = new Set();
    return (Array.isArray(owners) ? owners : [])
      .map((owner) => typeof owner === "string" ? owner.trim() : "")
      .filter((owner) => {
        const key = owner.toLowerCase();
        if (!owner || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function normalizedOwnerGroupsPerPage(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_OWNER_GROUPS_PER_PAGE;
    return Math.min(24, Math.max(1, parsed));
  }

  function rankRepositories(repositories, usage, pinnedRepositories = []) {
    const pinOrder = new Map(
      normalizedPins(pinnedRepositories).map((fullName, index) => [fullName.toLowerCase(), index]),
    );

    return [...repositories].sort((first, second) => {
      const firstPin = pinOrder.get(first.fullName.toLowerCase());
      const secondPin = pinOrder.get(second.fullName.toLowerCase());

      if (firstPin !== undefined || secondPin !== undefined) {
        return (firstPin ?? Number.MAX_SAFE_INTEGER) - (secondPin ?? Number.MAX_SAFE_INTEGER);
      }

      const scoreDifference = repositoryScore(second, usage) - repositoryScore(first, usage);
      if (Math.abs(scoreDifference) > 0.0001) return scoreDifference;

      return new Date(second.pushedAt).getTime() - new Date(first.pushedAt).getTime();
    });
  }

  function groupRepositories(
    repositories,
    ownerOrder,
    usage,
    pinnedRepositories,
    hiddenOwners = [],
  ) {
    const groups = new Map();
    const seenRepositories = new Set();
    const hiddenOwnerKeys = new Set(
      normalizedHiddenOwners(hiddenOwners).map((owner) => owner.toLowerCase()),
    );

    for (const repository of repositories) {
      const ownerKey = repository.owner.login.toLowerCase();
      if (hiddenOwnerKeys.has(ownerKey)) continue;

      const repositoryKey = repository.fullName.toLowerCase();
      if (seenRepositories.has(repositoryKey)) continue;
      seenRepositories.add(repositoryKey);

      if (!groups.has(ownerKey)) {
        groups.set(ownerKey, {
          owner: repository.owner,
          repositories: [],
        });
      }
      groups.get(ownerKey).repositories.push(repository);
    }

    const priority = new Map(ownerOrder.map((owner, index) => [owner.toLowerCase(), index]));
    return [...groups.values()]
      .map((group) => ({
        ...group,
        repositories: rankRepositories(group.repositories, usage, pinnedRepositories),
      }))
      .sort((first, second) => {
        const firstPriority = priority.get(first.owner.login.toLowerCase());
        const secondPriority = priority.get(second.owner.login.toLowerCase());

        if (firstPriority !== undefined || secondPriority !== undefined) {
          return (firstPriority ?? Number.MAX_SAFE_INTEGER)
            - (secondPriority ?? Number.MAX_SAFE_INTEGER);
        }

        return first.owner.login.localeCompare(second.owner.login);
      });
  }

  async function recordRepositoryUse(fullName) {
    const stored = await chrome.storage.local.get({ [USAGE_STORAGE_KEY]: {} });
    const usage = stored[USAGE_STORAGE_KEY];
    const key = fullName.toLowerCase();
    const current = usage[key] || { opens: 0, lastOpened: null };

    usage[key] = {
      opens: current.opens + 1,
      lastOpened: new Date().toISOString(),
    };
    await chrome.storage.local.set({ [USAGE_STORAGE_KEY]: usage });
  }

  async function toggleRepositoryPin(fullName) {
    const stored = await chrome.storage.local.get({ [PINNED_STORAGE_KEY]: [] });
    const pinnedRepositories = normalizedPins(stored[PINNED_STORAGE_KEY]);
    const key = fullName.toLowerCase();
    const existingIndex = pinnedRepositories.findIndex((pin) => pin.toLowerCase() === key);

    if (existingIndex === -1) {
      pinnedRepositories.push(fullName);
    } else {
      pinnedRepositories.splice(existingIndex, 1);
    }

    await chrome.storage.local.set({ [PINNED_STORAGE_KEY]: pinnedRepositories });
  }

  function repositoriesForColumn(repositories, pinnedRepositories) {
    const pinnedKeys = new Set(
      normalizedPins(pinnedRepositories).map((fullName) => fullName.toLowerCase()),
    );
    const pinnedCount = repositories.filter(
      (repository) => pinnedKeys.has(repository.fullName.toLowerCase()),
    ).length;
    return repositories.slice(0, Math.max(REPOSITORIES_PER_COLUMN, pinnedCount));
  }

  function ownerRepositoriesUrl(owner) {
    const login = encodeURIComponent(owner.login);
    return owner.type === "Organization"
      ? `https://github.com/orgs/${login}/repositories`
      : `https://github.com/${login}?tab=repositories`;
  }

  function createRepositoryItem(repository, includeOwner, pinnedRepositories) {
    const item = document.createElement("div");
    item.className = "ghrc-repository";
    item.dataset.ownerRepositoriesUrl = ownerRepositoriesUrl(repository.owner);
    const isPinned = normalizedPins(pinnedRepositories)
      .some((fullName) => fullName.toLowerCase() === repository.fullName.toLowerCase());
    item.dataset.pinned = String(isPinned);

    const link = document.createElement("a");
    link.className = "ghrc-repository-link";
    link.href = repository.url;
    link.addEventListener("click", () => {
      void context.run(() => recordRepositoryUse(repository.fullName));
    });

    const titleRow = document.createElement("span");
    titleRow.className = "ghrc-repository-title";
    titleRow.append(repositoryIcon());

    const name = document.createElement("span");
    name.className = "ghrc-repository-name";
    name.textContent = includeOwner ? repository.fullName : repository.name;
    titleRow.append(name);

    if (repository.isPrivate) {
      const visibility = document.createElement("span");
      visibility.className = "ghrc-visibility";
      visibility.textContent = "Private";
      titleRow.append(visibility);
    }

    link.append(titleRow);

    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "ghrc-pin";
    pin.textContent = isPinned ? "Pinned" : "Pin";
    pin.setAttribute(
      "aria-label",
      `${isPinned ? "Unpin" : "Pin"} ${repository.fullName}`,
    );
    pin.title = isPinned ? "Unpin repository" : "Pin repository";
    pin.addEventListener("click", async () => {
      // Keep empty search results open while the pin button is disabled and
      // the storage change rebuilds the dashboard.
      if (includeOwner) item.closest(".ghrc-search-area")?.querySelector(".ghrc-search input")?.focus({ preventScroll: true });
      pin.disabled = true;
      try {
        await toggleRepositoryPin(repository.fullName);
      } catch (error) {
        context.handleError(error);
      } finally {
        pin.disabled = false;
      }
    });

    item.append(link, pin);
    return item;
  }

  function createOwnerColumn(group, pinnedRepositories, personalRepositoryColumnTitle) {
    const column = document.createElement("section");
    column.className = "ghrc-owner-column";
    const displayName = group.owner.displayName || group.owner.login;
    const personalTitle = typeof personalRepositoryColumnTitle === "string"
      ? personalRepositoryColumnTitle.trim()
      : "";
    const columnTitle = group.owner.type === "Organization" || !personalTitle
      ? displayName
      : personalTitle;
    column.setAttribute("aria-label", `${displayName} repositories`);

    const header = document.createElement("header");
    header.className = "ghrc-owner-header";
    header.dataset.ownerRepositoriesUrl = ownerRepositoriesUrl(group.owner);

    const avatar = document.createElement("img");
    avatar.className = "ghrc-owner-avatar";
    avatar.src = group.owner.avatarUrl;
    avatar.alt = "";

    const heading = document.createElement("div");
    const name = document.createElement("h3");
    name.textContent = columnTitle;
    if (columnTitle !== group.owner.login) name.title = group.owner.login;
    const type = document.createElement("span");
    type.textContent = group.owner.type === "Organization" ? "Organization" : "Personal";
    heading.append(name, type);
    header.append(avatar, heading);

    const list = document.createElement("div");
    list.className = "ghrc-repository-list";
    for (const repository of repositoriesForColumn(group.repositories, pinnedRepositories)) {
      list.append(createRepositoryItem(repository, false, pinnedRepositories));
    }

    column.append(header, list);
    return column;
  }

  function normalizeRepositorySearchText(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[-_.\\/]+/g, " ")
      .replace(/\\s+/g, " ")
      .trim();
  }

  function repositoryMatchesSearch(repository, query) {
    const terms = normalizeRepositorySearchText(query).split(" ").filter(Boolean);
    if (!terms.length) return false;
    const searchable = normalizeRepositorySearchText([
      repository.fullName,
      repository.name,
      repository.owner?.login,
      repository.owner?.displayName,
      repository.description,
      repository.language,
    ].join(" "));
    return terms.every((term) => searchable.includes(term));
  }

  function renderSearchResults(container, repositories, query, pinnedRepositories, externalPins, focused = false) {
    container.replaceChildren();
    const hasQuery = Boolean(normalizeRepositorySearchText(query));
    const matches = hasQuery
      ? repositories.filter((repository) => repositoryMatchesSearch(repository, query))
      : focused ? externalPins : [];
    if (!hasQuery && !matches.length) {
      container.hidden = true;
      return;
    }

    if (!matches.length) {
      const empty = document.createElement("p");
      empty.className = "ghrc-search-empty";
      empty.textContent = "No indexed repositories match this search.";
      container.append(empty);
    } else if (!hasQuery && new Set(matches.map(repository => repository.owner.login.toLowerCase())).size > 1) {
      // Empty search shows saved external pins grouped in first-seen owner order.
      // Preserve each owner's pin order, including pins with fallback metadata.
      const groups = new Map();
      for (const repository of matches) {
        const ownerKey = repository.owner.login.toLowerCase();
        if (!groups.has(ownerKey)) {
          const group = document.createElement("section");
          group.className = "ghrc-search-category";
          const heading = document.createElement("div");
          heading.className = "ghrc-search-category-heading";
          heading.textContent = repository.owner.login;
          group.append(heading);
          container.append(group);
          groups.set(ownerKey, group);
        }
        groups.get(ownerKey).append(createRepositoryItem(repository, true, pinnedRepositories));
      }
    } else {
      for (const repository of matches) {
        container.append(createRepositoryItem(repository, true, pinnedRepositories));
      }
    }

    container.hidden = false;
  }

  function normalizedCustomRepositories(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).filter((repository) => {
      const fullName = repository?.fullName;
      const key = typeof fullName === "string" ? fullName.toLowerCase() : "";
      if (!/^[a-z0-9-]{1,39}\/[a-z0-9._-]{1,100}$/i.test(fullName || "")
        || !repository?.owner?.login || !repository?.url || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function normalizedCustomOrganizations(value) {
    const seen = new Set();
    const organizations = [];
    for (const group of Array.isArray(value) ? value : []) {
      if (typeof group?.login !== "string" || !ORGANIZATION_LOGIN.test(group.login)) continue;
      const key = group.login.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      organizations.push({
        login: group.login,
        repositories: normalizedCustomRepositories(group.repositories).filter(repository => (
          repository.fullName.split("/")[0].toLowerCase() === key
          && typeof repository.owner.login === "string" && repository.owner.login.toLowerCase() === key
        )),
      });
    }
    return organizations;
  }

  function requestOptionsPage(connectGithub = false) {
    try {
      chrome.runtime.sendMessage({ type: "open-options", connectGithub }, () => {
        // Consume lastError so a stale/missing worker does not surface as an unchecked error.
        void chrome.runtime.lastError;
      });
    } catch {
      // A content script from before an extension reload cannot reach the new worker.
    }
  }

  function createToolbar(
    widget,
    repositories,
    searchRepositories,
    mode,
    pinnedRepositories,
    showRepositorySearch,
    showRepositoryTotal,
    showBulkMergeButton,
    customRepositories,
    customOrganizations,
    searchShortcut,
    enableCustomRepositorySearch,
    externalPins,
  ) {
    const toolbar = document.createElement("header");
    toolbar.className = showRepositorySearch
      ? "ghrc-toolbar ghrc-toolbar-with-search"
      : "ghrc-toolbar";

    if (showRepositoryTotal) {
      const identity = document.createElement("div");
      identity.className = "ghrc-identity";
      identity.append(githubIcon());

      const heading = document.createElement("div");
      const title = document.createElement("h2");
      title.textContent = "Repositories";
      const summary = document.createElement("span");
      summary.textContent = `${repositories.length} ${mode === "authenticated" ? "accessible" : "public"}`;
      heading.append(title, summary);
      identity.append(heading);
      toolbar.append(identity);
    }

    const actions = document.createElement("div");
    actions.className = "ghrc-actions";
    if (mode === "public" && showRepositoryTotal) {
      const notice = document.createElement("span");
      notice.className = "ghrc-public-notice";
      notice.textContent = "Public repositories only";
      actions.append(notice);
    }
    if (showBulkMergeButton) {
      const dispatcher = document.createElement("button");
      dispatcher.type = "button";
      dispatcher.className = "ghrc-chat-dispatcher";
      dispatcher.setAttribute("aria-label", "Bulk merge");
      dispatcher.title = "Open Chat Dispatcher in this tab";

      const icon = document.createElement("img");
      icon.className = "ghrc-dispatcher-art";
      icon.src = chrome.runtime.getURL("artwork/dispatcher-headshot.png");
      icon.alt = "";
      icon.setAttribute("aria-hidden", "true");
      dispatcher.append(icon);
      dispatcher.addEventListener("click", () => {
        if (!context.active()) return;
        try {
          chrome.runtime.sendMessage({ type: "open-chat-dispatcher", sameTab: true }, () => {
            void chrome.runtime.lastError;
          });
        } catch (error) {
          context.handleError(error);
        }
      });
      actions.append(dispatcher);
    }
    toolbar.append(actions);
    if (!widget.hasAttribute("data-ghrc-search-only")) widget.append(toolbar);

    if (showRepositorySearch) {
      const searchArea = document.createElement("div");
      searchArea.className = "ghrc-search-area";

      const searchLabel = document.createElement("label");
      searchLabel.className = "ghrc-search";
      searchLabel.append(githubIcon("ghrc-search-github-icon"));

      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "Find a repository…";
      search.setAttribute("aria-label", "Find a GitHub repository");
      search.autocomplete = "off";
      search.spellcheck = false;
      searchLabel.append(search);

      const shortcut = document.createElement("kbd");
      shortcut.textContent = searchShortcutUtils.format(searchShortcut);
      searchLabel.append(shortcut);

      const overrideButton = document.createElement("button");
      overrideButton.type = "button";
      overrideButton.className = "ghrc-search-override-toggle";
      overrideButton.textContent = "+";
      overrideButton.setAttribute("aria-label", "Add or remove a custom GitHub repository search override");

      const controls = document.createElement("div");
      controls.className = "ghrc-search-controls";
      controls.append(searchLabel);
      if (enableCustomRepositorySearch) controls.append(overrideButton);

      const form = document.createElement("form");
      form.className = "ghrc-search-override-form";
      form.id = "ghrc-search-override-form";
      form.setAttribute("aria-label", "Custom repository overrides");
      overrideButton.setAttribute("aria-controls", form.id);
      if (!enableCustomRepositorySearch) repositoryOverrideDraft = null;
      form.hidden = repositoryOverrideDraft === null;
      overrideButton.setAttribute("aria-expanded", String(!form.hidden));
      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = "owner/repository or organization";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.required = true;
      input.maxLength = 140;
      input.setAttribute("aria-label", "GitHub repository or organization");
      input.value = repositoryOverrideDraft ?? "";
      input.addEventListener("input", () => { repositoryOverrideDraft = input.value; });
      const add = document.createElement("button");
      add.type = "submit";
      add.textContent = "Add to search";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", closeOverride);
      const status = document.createElement("p");
      status.className = "ghrc-search-override-status";
      status.setAttribute("role", "status");
      status.textContent = repositoryOverrideStatus;
      const list = document.createElement("div");
      list.className = "ghrc-search-override-list";
      for (const repository of normalizedCustomRepositories(customRepositories)) {
        const item = document.createElement("div");
        const name = document.createElement("a");
        name.textContent = repository.fullName;
        name.href = repository.url;
        name.target = "_blank";
        name.rel = "noopener noreferrer";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove custom repository ${repository.fullName}`);
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            const stored = await chrome.storage.local.get({ [CUSTOM_REPOSITORIES_KEY]: [] });
            const next = normalizedCustomRepositories(stored[CUSTOM_REPOSITORIES_KEY])
              .filter((entry) => entry.fullName.toLowerCase() !== repository.fullName.toLowerCase());
            await chrome.storage.local.set({ [CUSTOM_REPOSITORIES_KEY]: next });
          } catch (error) {
            status.textContent = error.message || "Could not remove repository.";
            remove.disabled = false;
          }
        });
        item.append(name, remove);
        list.append(item);
      }
      for (const organization of normalizedCustomOrganizations(customOrganizations)) {
        const item = document.createElement("div");
        const name = document.createElement("a");
        name.textContent = `${organization.login} · ${organization.repositories.length} repos`;
        name.href = `https://github.com/orgs/${encodeURIComponent(organization.login)}/repositories`;
        name.target = "_blank";
        name.rel = "noopener noreferrer";
        const refresh = document.createElement("button");
        refresh.type = "button";
        refresh.textContent = "Refresh";
        refresh.setAttribute("aria-label", `Refresh ${organization.login} organization repositories`);
        refresh.addEventListener("click", () => void saveOverride(organization.login, refresh));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${organization.login} organization from search`);
        remove.addEventListener("click", async () => {
          if (repositoryOverridePending) return;
          remove.disabled = true;
          try {
            const stored = await chrome.storage.local.get({ [CUSTOM_ORGANIZATIONS_KEY]: [] });
            const next = normalizedCustomOrganizations(stored[CUSTOM_ORGANIZATIONS_KEY])
              .filter(entry => entry.login.toLowerCase() !== organization.login.toLowerCase());
            await chrome.storage.local.set({ [CUSTOM_ORGANIZATIONS_KEY]: next });
          } catch {
            setStatus("Could not remove organization.");
            remove.disabled = false;
          }
        });
        item.append(name, refresh, remove);
        list.append(item);
      }
      function setStatus(message) {
        repositoryOverrideStatus = message;
        status.textContent = message;
      }
      form.append(input, add, cancel, status, list);
      function closeOverride() {
        repositoryOverrideDraft = null;
        setStatus("");
        form.hidden = true;
        overrideButton.setAttribute("aria-expanded", "false");
        search.focus({ preventScroll: true });
      }
      overrideButton.addEventListener("click", () => {
        if (!form.hidden) {
          closeOverride();
          return;
        }
        results.hidden = true;
        form.hidden = false;
        overrideButton.setAttribute("aria-expanded", "true");
        input.value = /^(?:[a-z0-9-]+\/[a-z0-9._*-]+|[a-z0-9-]+)$/i.test(search.value.trim())
          ? search.value.trim() : "";
        repositoryOverrideDraft = input.value;
        input.focus({ preventScroll: true });
      });
      form.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeOverride();
      });
      async function saveOverride(raw, control) {
        if (repositoryOverridePending) return;
        const entry = raw.trim();
        const login = entry.replace(/\/\*$/, "");
        const organizationLookup = ORGANIZATION_LOGIN.test(login) && (entry === login || entry === `${login}/*`);
        repositoryOverridePending = true;
        control.disabled = true;
        setStatus(organizationLookup ? "Loading organization repositories…" : "");
        try {
          if (organizationLookup) {
            const response = await chrome.runtime.sendMessage({ type: "lookup-custom-search-organization", login });
            const organization = normalizedCustomOrganizations([response?.organization])[0];
            if (!response?.ok || !organization) {
              throw new Error(response?.error || "Could not find that organization.");
            }
            const stored = await chrome.storage.local.get({ [CUSTOM_ORGANIZATIONS_KEY]: [] });
            const groups = normalizedCustomOrganizations(stored[CUSTOM_ORGANIZATIONS_KEY]);
            const next = groups.filter(entry => entry.login.toLowerCase() !== organization.login.toLowerCase());
            next.push(organization);
            const count = organization.repositories.length;
            const visibility = response.organization.publicOnly ? " public" : "";
            const notice = response.organization.unavailableTokens
              ? " Some GitHub connections were unavailable." : "";
            setStatus(`Indexed ${count}${visibility} ${count === 1 ? "repository" : "repositories"} from ${organization.login}.${notice}`);
            await chrome.storage.local.set({ [CUSTOM_ORGANIZATIONS_KEY]: next });
          } else {
            const response = await chrome.runtime.sendMessage({ type: "lookup-custom-search-repository", fullName: entry });
            if (!response?.ok || !response.repository) {
              throw new Error(response?.error || "Could not find that repository.");
            }
            const stored = await chrome.storage.local.get({ [CUSTOM_REPOSITORIES_KEY]: [] });
            const previous = normalizedCustomRepositories(stored[CUSTOM_REPOSITORIES_KEY]);
            const additions = previous.filter(entry => (
              entry.fullName.toLowerCase() !== response.repository.fullName.toLowerCase()
            ));
            additions.push(response.repository);
            setStatus("Repository added to search overrides.");
            await chrome.storage.local.set({ [CUSTOM_REPOSITORIES_KEY]: additions.slice(-50) });
          }
        } catch (error) {
          setStatus(error.message || "Repository lookup failed.");
        } finally {
          control.disabled = false;
          repositoryOverridePending = false;
        }
      }
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void saveOverride(input.value, add);
      });

      const results = document.createElement("div");
      results.className = "ghrc-search-results";
      results.hidden = true;
      const render = (focused = searchArea.contains(document.activeElement)) => {
        if (!form.hidden) return;
        renderSearchResults(results, searchRepositories, search.value, pinnedRepositories, externalPins, focused);
      };
      search.addEventListener("focus", () => {
        // Returning from a result must not replace the clicked row.
        if (results.hidden) render(true);
      });
      search.addEventListener("input", () => {
        repositorySearchQuery = search.value;
        render(true);
      });
      searchArea.addEventListener("focusout", (event) => {
        if (!searchArea.contains(event.relatedTarget) && !normalizeRepositorySearchText(search.value)) {
          render(false);
        }
      });
      // Some platforms do not focus links or buttons on pointer activation.
      // Focus the result before the input blurs so its click can still run.
      results.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.target.closest("a, button")?.focus({ preventScroll: true });
      });
      searchArea.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && (event.target === search || results.contains(event.target))) {
          search.value = "";
          repositorySearchQuery = "";
          const active = document.activeElement;
          render(false);
          active?.blur();
        }
      });
      searchArea.append(controls);
      if (enableCustomRepositorySearch) searchArea.append(form);
      searchArea.append(results);
      search.value = repositorySearchQuery;
      render(false);
      widget.append(searchArea);
      if (restoreRepositorySearchFocus) (form.hidden ? search : input).focus({ preventScroll: true });
      restoreRepositorySearchFocus = false;
    }
  }

  function normalizeWootenLinkText(value) {
    return String(value || "")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[#?&_=/%:+.-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function wootenLinkTopic(href) {
    try {
      const url = new URL(href);
      return normalizeWootenLinkText(
        decodeURIComponent(`${url.hostname} ${url.pathname} ${url.search} ${url.hash}`),
      );
    } catch {
      return normalizeWootenLinkText(href);
    }
  }

  function createWootenLinkEntry(key, href, comment = "") {
    const topic = normalizeWootenLinkText(`${comment} ${wootenLinkTopic(href)}`);
    return {
      key,
      href,
      topic,
      searchText: normalizeWootenLinkText(`${key} ${href} ${topic}`).toLowerCase(),
    };
  }

  async function loadWootenLinkEntries() {
    wootenLinkEntriesRequest ||= fetch("https://wooten.link/search-index.json", {
      cache: "no-store",
    }).then((response) => {
      if (!response.ok) throw new Error("wooten.link index could not be loaded");
      return response.json();
    }).then((entries) => entries.map(({ key, href, comment }) => {
      if (typeof key !== "string" || typeof href !== "string") {
        throw new Error("wooten.link index contains an invalid reference");
      }
      return createWootenLinkEntry(key, href, comment);
    }));

    try {
      return await wootenLinkEntriesRequest;
    } catch {
      wootenLinkEntriesRequest = null;
      return null;
    }
  }

  function matchingWootenLinkEntries(entries, query) {
    const term = query.trim().toLowerCase();
    const normalizedTerm = normalizeWootenLinkText(term).toLowerCase();
    if (!term) return [];

    return entries.filter((entry) => (
      entry.searchText.includes(normalizedTerm)
      || entry.key.toLowerCase().includes(term)
      || entry.href.toLowerCase().includes(term)
    )).sort((first, second) => {
      const firstKey = first.key.toLowerCase();
      const secondKey = second.key.toLowerCase();
      if (firstKey === term && secondKey !== term) return -1;
      if (secondKey === term && firstKey !== term) return 1;
      if (firstKey.startsWith(term) && !secondKey.startsWith(term)) return -1;
      if (secondKey.startsWith(term) && !firstKey.startsWith(term)) return 1;
      return first.key.localeCompare(second.key);
    });
  }

  async function openWootenLink(url) {
    const response = await chrome.runtime.sendMessage({ type: "open-wooten-link", url });
    if (!response?.ok) {
      throw new Error(response?.error || "wooten.link could not be opened");
    }
  }

  function chooseWootenLinkPlacement(bounds, contentHeight, viewportHeight) {
    // Keep the dropdown inside the viewport, preferring the space below the footer.
    const availableBelow = Math.max(0, viewportHeight - bounds.bottom - 14);
    const availableAbove = Math.max(0, bounds.top - 14);
    const desiredHeight = Math.min(contentHeight, 320, viewportHeight * 0.45);
    const upward = availableBelow < desiredHeight && availableAbove > availableBelow;
    return {
      upward,
      maxHeight: Math.floor(Math.min(desiredHeight, upward ? availableAbove : availableBelow)),
    };
  }

  function createWootenLinkSearch() {
    const form = document.createElement("form");
    form.className = "ghrc-wooten-link-search";

    const markLink = document.createElement("a");
    markLink.href = "https://wooten.link/";
    markLink.className = "ghrc-wooten-link-mark-link";
    markLink.setAttribute("aria-label", "Open WootenLink homepage");
    markLink.title = "Open WootenLink homepage";
    const mark = document.createElement("img");
    mark.className = "ghrc-wooten-link-mark";
    mark.src = chrome.runtime.getURL("artwork/calligraphy-initials.png");
    mark.alt = "";
    markLink.append(mark);

    const field = document.createElement("div");
    field.className = "ghrc-wooten-link-field";
    const input = document.createElement("input");
    input.type = "search";
    input.name = "q";
    input.placeholder = "hrefs";
    input.setAttribute("aria-label", "Search wooten.link references");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", "ghrc-wooten-link-results");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("role", "combobox");
    input.autocomplete = "off";

    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "ghrc-wooten-link-submit";
    submit.textContent = "Search";

    const results = document.createElement("div");
    results.id = "ghrc-wooten-link-results";
    results.className = "ghrc-wooten-link-results";
    results.setAttribute("role", "listbox");
    results.hidden = true;

    let visibleEntries = [];
    let activeIndex = -1;
    function stopTrackingResultsPlacement() {
      window.removeEventListener("resize", updateResultsPlacement);
      window.removeEventListener("scroll", updateResultsPlacement, true);
    }
    function updateResultsPlacement() {
      if (!form.isConnected || results.hidden) {
        stopTrackingResultsPlacement();
        return;
      }
      const { upward, maxHeight } = chooseWootenLinkPlacement(
        form.getBoundingClientRect(),
        results.scrollHeight,
        window.innerHeight,
      );
      results.classList.toggle("ghrc-open-upward", upward);
      results.style.maxHeight = `${maxHeight}px`;
    }
    const setActiveEntry = (index) => {
      activeIndex = index;
      [...results.querySelectorAll('[role="option"]')].forEach((option, optionIndex) => {
        const active = optionIndex === activeIndex;
        option.classList.toggle("ghrc-active", active);
        option.setAttribute("aria-selected", String(active));
        if (active) {
          input.setAttribute("aria-activedescendant", option.id);
          option.scrollIntoView({ block: "nearest" });
        }
      });
      if (activeIndex < 0) input.removeAttribute("aria-activedescendant");
    };
    const hideResults = () => {
      results.hidden = true;
      stopTrackingResultsPlacement();
      input.setAttribute("aria-expanded", "false");
      setActiveEntry(-1);
    };
    const openEntry = async (entry) => {
      hideResults();
      await openWootenLink(`https://wooten.link/${encodeURIComponent(entry.key)}`);
    };
    const renderResults = async () => {
      const query = input.value;
      if (!query.trim()) {
        hideResults();
        return;
      }

      const entries = await loadWootenLinkEntries();
      if (input.value !== query) return;
      visibleEntries = entries ? matchingWootenLinkEntries(entries, query).slice(0, 8) : [];
      results.replaceChildren();
      setActiveEntry(-1);

      if (!visibleEntries.length) {
        const empty = document.createElement("p");
        empty.className = "ghrc-wooten-link-empty";
        empty.textContent = entries ? "No matching references" : "Could not load references";
        results.append(empty);
      } else {
        visibleEntries.forEach((entry, index) => {
          const option = document.createElement("button");
          option.type = "button";
          option.id = `ghrc-wooten-link-option-${index}`;
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", "false");

          const key = document.createElement("strong");
          key.textContent = entry.key;
          const href = document.createElement("span");
          href.textContent = entry.href;
          option.append(key, href);
          option.addEventListener("pointermove", () => setActiveEntry(index));
          option.addEventListener("click", () => {
            void context.run(() => openEntry(entry));
          });
          results.append(option);
        });
      }
      results.hidden = false;
      input.setAttribute("aria-expanded", "true");
      updateResultsPlacement();
      window.addEventListener("resize", updateResultsPlacement);
      window.addEventListener("scroll", updateResultsPlacement, true);
    };

    input.addEventListener("input", () => {
      void renderResults();
    });
    input.addEventListener("focus", () => {
      if (input.value.trim()) void renderResults();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        hideResults();
        return;
      }
      if (!visibleEntries.length || results.hidden) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex = activeIndex < 0
          ? (direction > 0 ? 0 : visibleEntries.length - 1)
          : (activeIndex + direction + visibleEntries.length) % visibleEntries.length;
        setActiveEntry(nextIndex);
      } else if (event.key === "Enter" && activeIndex >= 0) {
        event.preventDefault();
        void context.run(() => openEntry(visibleEntries[activeIndex]));
      }
    });
    form.addEventListener("focusout", () => {
      requestAnimationFrame(() => {
        if (!form.contains(document.activeElement)) hideResults();
      });
    });

    field.append(input, submit);
    form.append(markLink, field, results);
    void loadWootenLinkEntries();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const query = input.value.trim();
      if (!query) {
        input.focus();
        return;
      }

      const searchUrl = new URL("https://wooten.link/search");
      searchUrl.searchParams.set("q", query);
      const entries = await loadWootenLinkEntries();
      const exactEntry = entries?.find(
        (entry) => entry.key.toLowerCase() === query.toLowerCase(),
      );
      const url = exactEntry
        ? `https://wooten.link/${encodeURIComponent(exactEntry.key)}`
        : searchUrl.toString();
      hideResults();
      await openWootenLink(url);
    });
    return form;
  }

  function createDashboardFooter(pagination = null, showWootenLinkSearch = false) {
    const footer = document.createElement("footer");
    footer.className = "ghrc-dashboard-footer";
    if (showWootenLinkSearch) footer.append(createWootenLinkSearch());
    if (pagination) {
      const navigation = document.createElement("div");
      navigation.className = "ghrc-footer-navigation";
      navigation.append(pagination);
      footer.append(navigation);
    }
    return footer;
  }

  function createPagination(pageCount, onPageChange) {
    const pagination = document.createElement("nav");
    pagination.className = "ghrc-pagination";
    pagination.setAttribute("aria-label", "GitHub account pages");

    const previous = document.createElement("button");
    previous.type = "button";
    previous.setAttribute("aria-label", "Previous page");
    previous.textContent = "←";

    const next = document.createElement("button");
    next.type = "button";
    next.setAttribute("aria-label", "Next page");
    next.textContent = "→";

    let pageIndex = 0;
    const update = () => {
      previous.disabled = pageIndex === 0;
      next.disabled = pageIndex === pageCount - 1;
      pagination.setAttribute(
        "aria-label",
        `GitHub account pages, page ${pageIndex + 1} of ${pageCount}`,
      );
      onPageChange(pageIndex);
    };

    previous.addEventListener("click", () => {
      if (pageIndex === 0) return;
      pageIndex -= 1;
      update();
    });

    next.addEventListener("click", () => {
      if (pageIndex === pageCount - 1) return;
      pageIndex += 1;
      update();
    });

    pagination.append(previous, next);
    update();
    return pagination;
  }

  function renderRepositories(
    widget,
    payload,
    usage,
    pinnedRepositories,
    hiddenOwners,
    ownerGroupsPerPage,
    showRepositorySearch,
    showRepositoryTotal,
    showBulkMergeButton,
    personalRepositoryColumnTitle,
    showWootenLinkSearch,
    customRepositories,
    customOrganizations,
    searchShortcut,
    enableCustomRepositorySearch,
  ) {
    restoreRepositorySearchFocus ||= Boolean(document.activeElement?.closest(`#${WIDGET_ID} .ghrc-search-area`));
    widget.replaceChildren();
    const knownRepositories = new Map();
    for (const repository of [
      ...payload.repositories,
      ...(payload.searchRepositories || []),
      ...normalizedCustomRepositories(enableCustomRepositorySearch ? customRepositories : []),
      ...(enableCustomRepositorySearch ? normalizedCustomOrganizations(customOrganizations).flatMap(group => group.repositories) : []),
    ]) {
      const key = repository.fullName.toLowerCase();
      if (!knownRepositories.has(key)) knownRepositories.set(key, repository);
    }
    const dashboardRepositories = [...payload.repositories];
    const dashboardNames = new Set(dashboardRepositories.map((repository) => repository.fullName.toLowerCase()));
    const dashboardOwners = new Set([
      ...payload.ownerOrder.map((owner) => owner.toLowerCase()),
      ...dashboardRepositories.map((repository) => repository.owner.login.toLowerCase()),
    ]);
    const hiddenOwnerKeys = new Set(normalizedHiddenOwners(hiddenOwners).map((owner) => owner.toLowerCase()));
    const externalPins = [];
    for (const fullName of normalizedPins(pinnedRepositories)) {
      const key = fullName.toLowerCase();
      if (dashboardNames.has(key)) {
        const repository = knownRepositories.get(key);
        if (!hiddenOwnerKeys.has(repository.owner.login.toLowerCase())) continue;
      }
      let repository = knownRepositories.get(key);
      if (!repository) {
        // A saved pin is still a useful link even before interaction history loads.
        if (!/^[a-z0-9-]{1,39}\/[a-z0-9._-]{1,100}$/i.test(fullName)) continue;
        const [login, name] = fullName.split("/");
        const owner = dashboardRepositories.find((entry) => entry.owner.login.toLowerCase() === login.toLowerCase())?.owner;
        repository = {
          fullName, name, url: `https://github.com/${encodeURIComponent(login)}/${encodeURIComponent(name)}`,
          owner: owner || { login, displayName: login }, pushedAt: "",
        };
        knownRepositories.set(key, repository);
      }
      const ownerKey = repository.owner.login.toLowerCase();
      if (dashboardOwners.has(ownerKey) && !hiddenOwnerKeys.has(ownerKey)) {
        if (!dashboardNames.has(key)) {
          dashboardRepositories.push(repository);
          dashboardNames.add(key);
        }
      } else {
        externalPins.push(repository);
      }
    }
    const rankedRepositories = rankRepositories(dashboardRepositories, usage, pinnedRepositories);
    const rankedSearchRepositories = rankRepositories([...knownRepositories.values()], usage, pinnedRepositories);
    createToolbar(
      widget,
      rankedRepositories,
      rankedSearchRepositories,
      payload.mode,
      pinnedRepositories,
      showRepositorySearch,
      !widget.hasAttribute("data-ghrc-search-only") && showRepositoryTotal,
      !widget.hasAttribute("data-ghrc-search-only") && showBulkMergeButton,
      customRepositories,
      customOrganizations,
      searchShortcut,
      enableCustomRepositorySearch,
      externalPins,
    );

    if (widget.hasAttribute("data-ghrc-search-only")) return;

    const groups = groupRepositories(
      dashboardRepositories,
      payload.ownerOrder,
      usage,
      pinnedRepositories,
      hiddenOwners,
    );
    const columns = document.createElement("div");
    columns.className = "ghrc-columns";

    if (!groups.length) {
      const empty = document.createElement("div");
      empty.className = "ghrc-state ghrc-empty";
      const message = document.createElement("span");
      message.textContent = "Add a GitHub token or account to show repositories here.";
      empty.append(message);
      columns.append(empty);
      widget.append(
        columns,
        createDashboardFooter(null, showWootenLinkSearch),
      );
      return;
    }

    const groupsPerPage = normalizedOwnerGroupsPerPage(ownerGroupsPerPage);
    const pageCount = Math.ceil(groups.length / groupsPerPage);
    const renderPage = (pageIndex) => {
      const firstGroup = pageIndex * groupsPerPage;
      const pageGroups = groups.slice(firstGroup, firstGroup + groupsPerPage);
      columns.replaceChildren(
        ...pageGroups.map((group) => createOwnerColumn(
          group,
          pinnedRepositories,
          personalRepositoryColumnTitle,
        )),
      );
    };

    widget.append(columns);

    let pagination = null;
    if (pageCount > 1) {
      pagination = createPagination(pageCount, renderPage);
    } else {
      renderPage(0);
    }
    widget.append(createDashboardFooter(pagination, showWootenLinkSearch));
  }

  function renderError(widget, message) {
    widget.replaceChildren();
    const state = document.createElement("div");
    state.className = "ghrc-state ghrc-error";

    const title = document.createElement("strong");
    title.textContent = "Repositories could not be loaded";
    const detail = document.createElement("span");
    detail.textContent = message;
    const settings = document.createElement("button");
    settings.type = "button";
    settings.textContent = "Open settings";
    settings.addEventListener("click", () => {
      requestOptionsPage();
    });
    state.append(title, detail, settings);
    widget.append(state);
  }

  function requestRepositories() {
    repositoryRequest ||= chrome.runtime.sendMessage({ type: "load-repositories" });
    return repositoryRequest;
  }

  async function loadRepositories(widget) {
    try {
      const [payload, stored] = await Promise.all([
        requestRepositories(),
        chrome.storage.local.get({
          [USAGE_STORAGE_KEY]: {},
          [PINNED_STORAGE_KEY]: [],
          [HIDDEN_OWNERS_KEY]: [],
          [OWNER_GROUPS_PER_PAGE_KEY]: DEFAULT_OWNER_GROUPS_PER_PAGE,
          [SHOW_REPOSITORY_SEARCH_KEY]: true,
          [REPOSITORY_SEARCH_SHORTCUT_KEY]: searchShortcutUtils.DEFAULT,
          [CUSTOM_REPOSITORIES_KEY]: [],
          [CUSTOM_ORGANIZATIONS_KEY]: [],
          [ENABLE_CUSTOM_REPOSITORIES_KEY]: false,
          [SHOW_REPOSITORY_TOTAL_KEY]: true,
          [SHOW_BULK_MERGE_BUTTON_KEY]: true,
          [PERSONAL_REPOSITORY_COLUMN_TITLE_KEY]: "Personal Repos",
          [SHOW_WOOTEN_LINK_SEARCH_KEY]: false,
        }),
      ]);

      if (!context.active()) return;
      if (!payload.ok) {
        throw new Error(payload.error);
      }

      repositorySearchShortcut = searchShortcutUtils.normalize(stored[REPOSITORY_SEARCH_SHORTCUT_KEY]);
      if (widget.isConnected) {
        renderRepositories(
          widget,
          payload,
          stored[USAGE_STORAGE_KEY],
          stored[PINNED_STORAGE_KEY],
          stored[HIDDEN_OWNERS_KEY],
          stored[OWNER_GROUPS_PER_PAGE_KEY],
          Boolean(stored[SHOW_REPOSITORY_SEARCH_KEY]),
          Boolean(stored[SHOW_REPOSITORY_TOTAL_KEY]),
          stored[SHOW_BULK_MERGE_BUTTON_KEY] !== false,
          stored[PERSONAL_REPOSITORY_COLUMN_TITLE_KEY],
          Boolean(stored[SHOW_WOOTEN_LINK_SEARCH_KEY]),
          stored[CUSTOM_REPOSITORIES_KEY],
          stored[CUSTOM_ORGANIZATIONS_KEY],
          repositorySearchShortcut,
          Boolean(stored[ENABLE_CUSTOM_REPOSITORIES_KEY]),
        );
        widget.setAttribute(REPOSITORIES_READY_ATTR, "true");
      }
    } catch (error) {
      if (/extension context invalidated/i.test(error?.message || "") || !context.active()) {
        context.handleError(error);
        return;
      }
      repositoryRequest = null;
      if (widget.isConnected) {
        renderError(widget, error.message);
        widget.setAttribute(REPOSITORIES_READY_ATTR, "true");
      }
    }
  }

  function createWidget() {
    const widget = document.createElement("section");
    widget.id = WIDGET_ID;
    widget.toggleAttribute("data-ghrc-search-only", dashboardPreferences.hideRepositoryDashboard);
    widget.setAttribute("aria-label", dashboardPreferences.hideRepositoryDashboard
      ? "GitHub repository search" : "GitHub repositories");

    const loading = document.createElement("p");
    loading.className = "ghrc-state";
    loading.textContent = "Loading repositories…";
    widget.append(loading);
    void loadRepositories(widget);
    return widget;
  }

  function stopWaitingForComposer() {
    if (composerSwapTimer !== null) clearTimeout(composerSwapTimer);
    composerSwapTimer = null;
  }

  function removeWidget(widget) {
    widget?.remove();
    layoutObserver?.disconnect();
    observedLayoutContainer = null;
  }

  function waitForComposer(widget) {
    if (!widget || composerSwapTimer !== null) return;
    // React can briefly unmount the editor when it replaces the filled
    // composer with a blank one. Don't collapse an otherwise ready homepage
    // dashboard, or rebuild and refetch its controls, in that gap.
    composerSwapTimer = window.setTimeout(() => {
      composerSwapTimer = null;
      if (context.active() && isDashboardPage() && !findComposer()) {
        removeWidget(document.getElementById(WIDGET_ID));
      }
    }, COMPOSER_SWAP_GRACE_MS);
  }

  function mountWidget() {
    if (!context.active()) return;
    const existingWidget = document.getElementById(WIDGET_ID);

    if (!isDashboardPage()) {
      stopWaitingForComposer();
      restoreRepositorySearchFocus = false;
      removeWidget(existingWidget);
      clearPageAdjustments();
      return;
    }

    const composer = findComposer();
    if (!composer) {
      waitForComposer(existingWidget);
      return;
    }
    stopWaitingForComposer();
    applyPageAdjustments(composer);

    if (!dashboardPreferences || (dashboardPreferences.hideRepositoryDashboard && !dashboardPreferences.showRepositorySearch)) {
      removeWidget(existingWidget);
      return;
    }

    if (existingWidget) {
      if (existingWidget.previousElementSibling !== composer) {
        composer.insertAdjacentElement("afterend", existingWidget);
      }
      updateWidgetLayout(existingWidget, composer);
      return;
    }

    const widget = createWidget();
    composer.insertAdjacentElement("afterend", widget);
    updateWidgetLayout(widget, composer);
  }

  function scheduleMount() {
    if (!context.active()) return;
    if (mountScheduled) return;
    mountScheduled = true;

    requestAnimationFrame(() => {
      mountScheduled = false;
      mountWidget();
    });
  }

  document.addEventListener("keydown", (event) => {
    if (!dashboardPreferences?.showRepositorySearch || !searchShortcutUtils.matches(event, repositorySearchShortcut)) return;
    if (!searchShortcutUtils.hasModifiers(repositorySearchShortcut)
      && searchShortcutUtils.isEditable(event, document)
      && !searchShortcutUtils.isEmptyComposer(event, repositorySearchShortcut)) return;
    if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
    const search = document.querySelector(`#${WIDGET_ID} input[type="search"]`);
    if (!search) return;
    event.preventDefault();
    search.focus();
  });

  window.addEventListener("resize", scheduleMount);
  window.addEventListener("ghrc:route-change", scheduleMount);
  window.addEventListener("popstate", scheduleMount);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "repository-cache-updated") return false;
    repositoryRequest = null;
    const widget = document.getElementById(WIDGET_ID);
    if (widget?.isConnected) void loadRepositories(widget);
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;

    if (changes.hideRepositoryDashboard || changes.showRepositorySearch) {
      void context.run(loadDashboardPreferences);
    }

    if (changes.repositorySearchShortcut) {
      repositorySearchShortcut = searchShortcutUtils.normalize(changes.repositorySearchShortcut.newValue);
      const hint = document.querySelector(`#${WIDGET_ID} .ghrc-search kbd`);
      if (hint) hint.textContent = searchShortcutUtils.format(repositorySearchShortcut);
    }

    if (changes.hideDictationButton || changes.hideAttachmentButton || changes.compactNewChatHeader) {
      void context.run(loadDisplayPreferences);
    }

    if (
      changes.githubToken
      || changes.githubTokens
      || changes.ownerOrder
      || changes.hiddenOwners
      || changes.ownerGroupsPerPage
      || changes.enableCustomRepositorySearch
      || changes.customRepositorySearchOverrides
      || changes[CUSTOM_ORGANIZATIONS_KEY]
      || changes.showRepositoryTotal
      || changes.showBulkMergeButton
      || changes.personalRepositoryColumnTitle
      || changes.showWootenLinkSearch
    ) {
      restoreRepositorySearchFocus ||= Boolean(document.activeElement?.closest(`#${WIDGET_ID} .ghrc-search-area`));
      repositoryRequest = null;
      document.getElementById(WIDGET_ID)?.remove();
      scheduleMount();
    }

    if (changes.pinnedRepositories) {
      restoreRepositorySearchFocus ||= Boolean(document.activeElement?.closest(`#${WIDGET_ID} .ghrc-search-area`));
      document.getElementById(WIDGET_ID)?.remove();
      scheduleMount();
    }
  });

  async function loadDashboardPreferences() {
    const revision = ++dashboardPreferenceRevision;
    const next = await chrome.storage.local.get({ hideRepositoryDashboard: false, showRepositorySearch: true });
    if (!context.active() || revision !== dashboardPreferenceRevision) return;
    const previous = dashboardPreferences;
    dashboardPreferences = { hideRepositoryDashboard: Boolean(next.hideRepositoryDashboard), showRepositorySearch: next.showRepositorySearch !== false };
    if (previous && previous.hideRepositoryDashboard === dashboardPreferences.hideRepositoryDashboard
      && previous.showRepositorySearch === dashboardPreferences.showRepositorySearch) return;
    restoreRepositorySearchFocus ||= Boolean(document.activeElement?.closest(`#${WIDGET_ID} .ghrc-search-area`));
    document.getElementById(WIDGET_ID)?.remove();
    if (dashboardPreferences.hideRepositoryDashboard && !dashboardPreferences.showRepositorySearch) {
      repositoryRequest = null;
      restoreRepositorySearchFocus = false;
    } else if (!previous) {
      // Warm the cache only when the dashboard or search is enabled.
      void requestRepositories().catch(error => {
        repositoryRequest = null;
        if (/extension context invalidated/i.test(error?.message || "") || !context.active()) context.handleError(error);
      });
    }
    scheduleMount();
  }

  void context.run(loadDashboardPreferences);

  void context.run(loadDisplayPreferences);
  scheduleMount();
  const observer = new MutationObserver(scheduleMount);
  context.onStop(() => {
    stopWaitingForComposer();
    observer.disconnect();
    layoutObserver?.disconnect();
    window.removeEventListener("resize", scheduleMount);
    window.removeEventListener("ghrc:route-change", scheduleMount);
    window.removeEventListener("popstate", scheduleMount);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [COMPOSER_READY_ATTR],
  });
})();
