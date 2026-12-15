const DEFAULT_OWNER_ORDER = [];
const DEFAULT_HIDDEN_OWNERS = [];
const DEFAULT_OWNER_GROUPS_PER_PAGE = 6;
const DEFAULT_MESSAGE_QUEUE_MAX_HEIGHT_PERCENT = 60;
const form = document.getElementById("settings-form");
const tokenSettings = document.getElementById("token-settings");
const tokenSummary = document.getElementById("token-summary");
const tokenList = document.getElementById("github-tokens");
const tokenRowTemplate = document.getElementById("token-row-template");
const addTokenButton = document.getElementById("add-token");
const githubAccountList = document.getElementById("github-accounts");
const githubAccountTemplate = document.getElementById("github-account-template");
const ownerGroupsPerPageInput = document.getElementById("owner-groups-per-page");
const enableRepositoryDashboardInput = document.getElementById("enable-repository-dashboard");
const showRepositorySearchInput = document.getElementById("show-repository-search");
const searchShortcutUtils = globalThis.__ghrcRepositorySearchShortcut;
const searchShortcutButton = document.getElementById("repository-search-shortcut");
const searchShortcutResetButton = document.getElementById("repository-search-shortcut-reset");
const searchShortcutHelp = document.getElementById("repository-search-shortcut-help");
let repositorySearchShortcut = searchShortcutUtils.normalize();
let recordingRepositoryShortcut = false;

function renderRepositorySearchShortcut() {
  searchShortcutButton.textContent = recordingRepositoryShortcut
    ? "Press a key…" : searchShortcutUtils.format(repositorySearchShortcut);
  searchShortcutButton.setAttribute("aria-pressed", String(recordingRepositoryShortcut));
  searchShortcutHelp.textContent = recordingRepositoryShortcut
    ? "Press a non-modifier key with any modifiers, or click the button again to cancel."
    : "Click the shortcut, then press any non-modifier key or key combination. Unmodified keys won't interrupt typing in a text field.";
}

searchShortcutButton.addEventListener("click", () => {
  recordingRepositoryShortcut = !recordingRepositoryShortcut;
  renderRepositorySearchShortcut();
  if (recordingRepositoryShortcut) searchShortcutButton.focus();
});

searchShortcutButton.addEventListener("keydown", (event) => {
  if (!recordingRepositoryShortcut) return;
  event.preventDefault();
  event.stopPropagation();
  const recorded = searchShortcutUtils.fromEvent(event);
  if (!recorded) return; // Wait for the actual key, not modifier-only presses.
  repositorySearchShortcut = recorded;
  recordingRepositoryShortcut = false;
  renderRepositorySearchShortcut();
  void queueSettingsSave();
});

searchShortcutButton.addEventListener("blur", () => {
  if (!recordingRepositoryShortcut) return;
  recordingRepositoryShortcut = false;
  renderRepositorySearchShortcut();
});

searchShortcutResetButton.addEventListener("click", () => {
  recordingRepositoryShortcut = false;
  repositorySearchShortcut = searchShortcutUtils.normalize();
  renderRepositorySearchShortcut();
  void queueSettingsSave();
});
const enableCustomRepositorySearchInput = document.getElementById("enable-custom-repository-search");
const showRepositoryTotalInput = document.getElementById("show-repository-total");
const showBulkMergeButtonInput = document.getElementById("show-bulk-merge-button");
const chatDispatcherProjectInput = document.getElementById("chat-dispatcher-project-url");
const showWootenLinkSearchInput = document.getElementById("show-wooten-link-search");
const showYoutubeSearchInput = document.getElementById("show-youtube-search");
const pinnedRepositoryList = document.getElementById("pinned-repositories");
const pinnedRepositoryTemplate = document.getElementById("pinned-repository-template");
const hideDictationButtonInput = document.getElementById("hide-dictation-button");
const hideAttachmentButtonInput = document.getElementById("hide-attachment-button");
const preserveScrollPositionOnSendInput = document.getElementById("preserve-scroll-position-on-send");
const showBranchSendButtonInput = document.getElementById("show-branch-send-button");
const ludicrousModeInput = document.getElementById("ludicrous-mode");
const messageQueueMaxHeightPercentInput = document.getElementById("message-queue-max-height-percent");
const hideShareLabelInput = document.getElementById("hide-share-label");
const compactNewChatHeaderInput = document.getElementById("compact-new-chat-header");
const hideNewChatComposerInput = document.getElementById("hide-new-chat-composer");
const disableWorkModeInput = document.getElementById("disable-work-mode");
const disableManualWebSearchInput = document.getElementById("disable-manual-web-search");
const showSpellcheckGptLauncherInput = document.getElementById("show-spellcheck-gpt-launcher");
const show2048LauncherInput = document.getElementById("show-2048-launcher");
const deepResearchSpellcheckEnabledInput = document.getElementById("deep-research-spellcheck-enabled");
const showDeepResearchTrackerInput = document.getElementById("show-deep-research-tracker");
const showResearchHomepageLauncherInput = document.getElementById("show-research-homepage-launcher");
const showDeepResearchHomepageInput = document.getElementById("show-deep-research-homepage");
const showDeepResearchComposerInput = document.getElementById("show-deep-research-composer");
const showDeepResearchHomepageCountInput = document.getElementById("show-deep-research-homepage-count");
const showDeepResearchHomepageResetInput = document.getElementById("show-deep-research-homepage-reset");
const showDeepResearchComposerCountInput = document.getElementById("show-deep-research-composer-count");
const showDeepResearchComposerResetInput = document.getElementById("show-deep-research-composer-reset");
const showDeepResearchHomepagePieInput = document.getElementById("show-deep-research-homepage-pie");
const showDeepResearchComposerPieInput = document.getElementById("show-deep-research-composer-pie");
const deepResearchUsagePieTotalInput = document.getElementById("deep-research-usage-pie-total");
const deepResearchAllowanceModeInput = document.getElementById("deep-research-allowance-mode");
let researchPieTotals = { full: null, all: null };

function normalizedResearchPieTotal(value) {
  const input = String(value ?? "").trim();
  const total = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(total) && total >= 1 && total <= 10000
    ? total : null;
}

function loadedResearchPieTotals(settings) {
  const scoped = settings.deepResearchUsagePieTotals;
  if (scoped && typeof scoped === "object" && !Array.isArray(scoped)) {
    return { full: normalizedResearchPieTotal(scoped.full), all: normalizedResearchPieTotal(scoped.all) };
  }
  // Migrate the old total only to the previously selected allowance mode.
  const mode = settings.deepResearchAllowanceMode === "all" ? "all" : "full";
  return { full: mode === "full" ? normalizedResearchPieTotal(settings.deepResearchUsagePieTotal) : null,
    all: mode === "all" ? normalizedResearchPieTotal(settings.deepResearchUsagePieTotal) : null };
}

function renderSelectedResearchPieTotal() {
  deepResearchUsagePieTotalInput.value = researchPieTotals[deepResearchAllowanceModeInput.value] ?? "";
}
const deepResearchHomepageVisibilityInput = document.getElementById("deep-research-homepage-visibility");
const deepResearchHomepageWindowDaysInput = document.getElementById("deep-research-homepage-window-days");
const stripUtmTrackingInput = document.getElementById("strip-utm-tracking");
const hideExternalLinkArrowsInput = document.getElementById("hide-external-link-arrows");
const stripCopiedBoldInput = document.getElementById("strip-copied-bold");
const normalizeCopiedQuotesInput = document.getElementById("normalize-copied-quotes");
const underscoreCopiedItalicsInput = document.getElementById("underscore-copied-italics");
const openExternalLinksInNewTabsInput = document.getElementById("open-external-links-in-new-tabs");
const openExternalLinksInSplitViewInput = document.getElementById("open-external-links-in-split-view");
const openExternalLinksInSplitViewOnLeftInput = document.getElementById("open-external-links-in-split-view-on-left");
const skipExternalSiteWarningInput = document.getElementById("skip-external-site-warning");
const dismissHistoryRateLimitModalInput = document.getElementById("dismiss-history-rate-limit-modal");
const showGithubProfileShortcutInput = document.getElementById("show-github-profile-shortcut");
const hideUsageCardInput = document.getElementById("hide-usage-card");
const hideUpgradePromotionsInput = document.getElementById("hide-upgrade-promotions");
const hideComposerBannersInput = document.getElementById("hide-composer-banners");
const hideScheduledRecommendationsInput = document.getElementById("hide-scheduled-recommendations");
const blockChatgptDesktopNotificationsInput = document.getElementById("block-chatgpt-desktop-notifications");
const hideHomeSuggestionsInput = document.getElementById("hide-home-suggestions");
const hideModelControlsInput = document.getElementById("hide-model-controls");
const hideConversationFeedbackPromptInput = document.getElementById("hide-conversation-feedback-prompt");
const hideChatTimestampsInput = document.getElementById("hide-chat-timestamps");
const workedDurationDotsInput = document.getElementById("worked-duration-dots");
const wrapChatResponsesInput = document.getElementById("wrap-chat-responses");
const showRefreshViewInput = document.getElementById("show-refresh-view");
const composerPlaceholderInput = document.getElementById("composer-placeholder");
const hideChatgptDisclaimerInput = document.getElementById("hide-chatgpt-disclaimer");
const hideCookiePreferencesInput = document.getElementById("hide-cookie-preferences");
const clearTokensButton = document.getElementById("clear-tokens");
const status = document.getElementById("status");
let saveQueue = Promise.resolve();
let tokenStateLoaded = false;
let tokenInputsDirty = false;
let ownerListDirty = false;

function normalizedOwnerOrder(owners) {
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

function normalizedHiddenOwners(owners) {
  return normalizedOwnerOrder(owners);
}

function githubAccountOrderFromList() {
  return [...githubAccountList.querySelectorAll(".github-account")]
    .map((row) => row.dataset.owner)
    .filter(Boolean);
}

function hiddenOwnersFromList() {
  return [...githubAccountList.querySelectorAll(".github-account")]
    .filter((row) => !row.querySelector(".github-account-visible")?.checked)
    .map((row) => row.dataset.owner)
    .filter(Boolean);
}

function updateGithubAccountControls() {
  const rows = [...githubAccountList.querySelectorAll(".github-account")];
  rows.forEach((row, index) => {
    row.querySelector(".move-account-up").disabled = index === 0;
    row.querySelector(".move-account-down").disabled = index === rows.length - 1;
  });
}

function moveGithubAccount(row, direction) {
  const sibling = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
  if (!sibling?.classList.contains("github-account")) return;
  if (direction < 0) githubAccountList.insertBefore(row, sibling);
  else githubAccountList.insertBefore(sibling, row);
  ownerListDirty = true;
  updateGithubAccountControls();
  row.querySelector(direction < 0 ? ".move-account-up" : ".move-account-down").focus();
  void queueSettingsSave();
}

function createGithubAccountRow(owner, hiddenOwnerKeys) {
  const row = githubAccountTemplate.content.firstElementChild.cloneNode(true);
  row.dataset.owner = owner;
  row.querySelector("code").textContent = owner;
  row.querySelector(".github-account-visible").checked = !hiddenOwnerKeys.has(owner.toLowerCase());
  row.querySelector(".move-account-up").addEventListener("click", () => moveGithubAccount(row, -1));
  row.querySelector(".move-account-down").addEventListener("click", () => moveGithubAccount(row, 1));
  return row;
}

function renderGithubAccounts(ownerOrder, hiddenOwners = []) {
  const owners = normalizedOwnerOrder(ownerOrder);
  if (!owners.length) {
    const empty = document.createElement("p");
    empty.className = "github-accounts-empty";
    empty.textContent = "No GitHub accounts discovered yet.";
    githubAccountList.replaceChildren(empty);
    return;
  }

  const hiddenOwnerKeys = new Set(
    normalizedHiddenOwners(hiddenOwners).map((owner) => owner.toLowerCase()),
  );
  githubAccountList.replaceChildren(
    ...owners.map((owner) => createGithubAccountRow(owner, hiddenOwnerKeys)),
  );
  updateGithubAccountControls();
}

let draggedGithubAccount = null;
githubAccountList.addEventListener("dragstart", (event) => {
  const row = event.target.closest(".github-account");
  if (!row) return;
  draggedGithubAccount = row;
  row.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", row.dataset.owner);
});
githubAccountList.addEventListener("dragover", (event) => {
  const target = event.target.closest(".github-account");
  if (!draggedGithubAccount || !target || target === draggedGithubAccount) return;
  event.preventDefault();
  const bounds = target.getBoundingClientRect();
  const insertAfter = event.clientY > bounds.top + (bounds.height / 2);
  githubAccountList.insertBefore(
    draggedGithubAccount,
    insertAfter ? target.nextSibling : target,
  );
});
githubAccountList.addEventListener("drop", (event) => {
  if (!draggedGithubAccount) return;
  event.preventDefault();
  ownerListDirty = true;
  updateGithubAccountControls();
});
githubAccountList.addEventListener("dragend", () => {
  draggedGithubAccount?.classList.remove("dragging");
  draggedGithubAccount = null;
  ownerListDirty = true;
  updateGithubAccountControls();
  void queueSettingsSave();
});

function normalizedResearchWindowDays(value) {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : 5;
}

function updateResearchSettingsControls() {
  const enabled = showDeepResearchTrackerInput.checked;
  const homepage = enabled && showDeepResearchHomepageInput.checked;
  const composer = enabled && showDeepResearchComposerInput.checked;
  showDeepResearchHomepageInput.disabled = !enabled;
  showDeepResearchComposerInput.disabled = !enabled;
  showDeepResearchHomepageCountInput.disabled = !homepage;
  showDeepResearchHomepageResetInput.disabled = !homepage;
  showDeepResearchHomepagePieInput.disabled = !homepage;
  deepResearchHomepageVisibilityInput.disabled = !homepage;
  deepResearchHomepageWindowDaysInput.disabled = !homepage;
  showDeepResearchComposerCountInput.disabled = !composer;
  showDeepResearchComposerResetInput.disabled = !composer;
  showDeepResearchComposerPieInput.disabled = !composer;
  deepResearchAllowanceModeInput.disabled = !enabled;
  deepResearchUsagePieTotalInput.disabled = !enabled || !(homepage && showDeepResearchHomepagePieInput.checked
    || composer && showDeepResearchComposerPieInput.checked);
}

function normalizedOwnerGroupsPerPage(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_OWNER_GROUPS_PER_PAGE;
  return Math.min(24, Math.max(1, parsed));
}

function normalizedMessageQueueMaxHeightPercent(value) {
  const parsed = (typeof value === "number" || (typeof value === "string" && value.trim()))
    ? Number(value) : NaN;
  return Number.isFinite(parsed)
    ? Math.min(90, Math.max(20, Math.round(parsed)))
    : DEFAULT_MESSAGE_QUEUE_MAX_HEIGHT_PERCENT;
}

function showStatus(message, state = "") {
  status.textContent = message;
  status.dataset.state = state;
}

function updateTokenSummary() {
  const count = [...tokenList.querySelectorAll(".token-value")]
    .filter((input) => input.value.trim()).length;
  tokenSummary.textContent = count === 0
    ? "Not configured"
    : count === 1 ? "1 configured" : `${count} configured`;
}

function createTokenRow({ label = "", owner = "", token = "" } = {}) {
  const row = tokenRowTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector(".token-label").value = label || owner;
  row.querySelector(".token-value").value = token;
  row.querySelector(".remove-token").addEventListener("click", () => {
    row.remove();
    if (!tokenList.querySelector(".token-row")) {
      tokenList.append(createTokenRow());
    }
    tokenInputsDirty = true;
    updateTokenSummary();
    void queueSettingsSave();
  });
  return row;
}

function renderTokenRows(configuredTokens) {
  const tokenRows = configuredTokens.length ? configuredTokens : [{}];
  tokenList.replaceChildren(...tokenRows.map((token) => createTokenRow(token)));
  updateTokenSummary();
}

function tokensFromInput() {
  const tokens = [];
  const seenTokens = new Set();
  for (const row of tokenList.querySelectorAll(".token-row")) {
    const label = row.querySelector(".token-label").value.trim();
    const token = row.querySelector(".token-value").value.trim();
    if (!token) continue;
    if (seenTokens.has(token)) return null;
    seenTokens.add(token);
    tokens.push({ label: label || `Token ${tokens.length + 1}`, token });
  }
  return tokens;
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

function pinnedRepositoriesFromList() {
  return [...pinnedRepositoryList.querySelectorAll(".pinned-repository")]
    .map((row) => row.dataset.repository);
}

function updatePinControls() {
  const rows = [...pinnedRepositoryList.querySelectorAll(".pinned-repository")];
  rows.forEach((row, index) => {
    row.querySelector(".move-pin-up").disabled = index === 0;
    row.querySelector(".move-pin-down").disabled = index === rows.length - 1;
  });
}

function movePin(row, direction) {
  const sibling = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
  if (!sibling?.classList.contains("pinned-repository")) return;
  if (direction < 0) pinnedRepositoryList.insertBefore(row, sibling);
  else pinnedRepositoryList.insertBefore(sibling, row);
  updatePinControls();
  row.querySelector(direction < 0 ? ".move-pin-up" : ".move-pin-down").focus();
  void queueSettingsSave();
}

function createPinnedRepositoryRow(fullName) {
  const row = pinnedRepositoryTemplate.content.firstElementChild.cloneNode(true);
  row.dataset.repository = fullName;
  row.querySelector("code").textContent = fullName;
  row.querySelector(".move-pin-up").addEventListener("click", () => movePin(row, -1));
  row.querySelector(".move-pin-down").addEventListener("click", () => movePin(row, 1));
  row.querySelector(".remove-pin").addEventListener("click", () => {
    row.remove();
    if (!pinnedRepositoriesFromList().length) renderPinnedRepositories([]);
    updatePinControls();
    void queueSettingsSave();
  });
  return row;
}

function renderPinnedRepositories(pinnedRepositories) {
  const pins = normalizedPins(pinnedRepositories);
  if (!pins.length) {
    const empty = document.createElement("p");
    empty.className = "pinned-repositories-empty";
    empty.textContent = "No repositories pinned yet.";
    pinnedRepositoryList.replaceChildren(empty);
    return;
  }
  pinnedRepositoryList.replaceChildren(...pins.map(createPinnedRepositoryRow));
  updatePinControls();
}

let draggedPin = null;
pinnedRepositoryList.addEventListener("dragstart", (event) => {
  const row = event.target.closest(".pinned-repository");
  if (!row) return;
  draggedPin = row;
  row.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", row.dataset.repository);
});
pinnedRepositoryList.addEventListener("dragover", (event) => {
  const target = event.target.closest(".pinned-repository");
  if (!draggedPin || !target || target === draggedPin) return;
  event.preventDefault();
  const bounds = target.getBoundingClientRect();
  const insertAfter = event.clientY > bounds.top + (bounds.height / 2);
  pinnedRepositoryList.insertBefore(draggedPin, insertAfter ? target.nextSibling : target);
});
pinnedRepositoryList.addEventListener("drop", (event) => {
  event.preventDefault();
  updatePinControls();
});
pinnedRepositoryList.addEventListener("dragend", () => {
  draggedPin?.classList.remove("dragging");
  draggedPin = null;
  updatePinControls();
  void queueSettingsSave();
});

async function loadSettings() {
  const settings = await chrome.storage.local.get({
    ownerOrder: DEFAULT_OWNER_ORDER,
    hiddenOwners: DEFAULT_HIDDEN_OWNERS,
    ownerGroupsPerPage: DEFAULT_OWNER_GROUPS_PER_PAGE,
    hideRepositoryDashboard: false,
    showRepositorySearch: true,
    repositorySearchShortcut: searchShortcutUtils.DEFAULT,
    enableCustomRepositorySearch: false,
    showRepositoryTotal: true,
    showBulkMergeButton: true,
    chatDispatcherProjectUrl: "",
    showWootenLinkSearch: false,
    showYoutubeSearch: true,
    pinnedRepositories: [],
    hideDictationButton: false,
    hideAttachmentButton: false,
    preserveScrollPositionOnSend: false,
    showBranchSendButton: false,
    ludicrousMode: false,
    messageQueueMaxHeightPercent: DEFAULT_MESSAGE_QUEUE_MAX_HEIGHT_PERCENT,
    hideShareLabel: false,
    compactNewChatHeader: true,
    hideNewChatComposer: false,
    disableManualWebSearch: false,
    disableWorkMode: false,
    showSpellcheckGptLauncher: false,
    show2048Launcher: false,
    showResearchHomepageLauncher: true,
    deepResearchSpellcheckEnabled: true,
    showDeepResearchTracker: true,
    showDeepResearchHomepage: true,
    showDeepResearchComposer: true,
    showDeepResearchHomepageCount: true,
    showDeepResearchHomepageReset: true,
    showDeepResearchComposerCount: true,
    showDeepResearchComposerReset: true,
    showDeepResearchHomepagePie: null,
    showDeepResearchComposerPie: null,
    showDeepResearchUsagePie: false,
    deepResearchUsagePieTotal: null,
    deepResearchUsagePieTotals: null,
    deepResearchAllowanceMode: "full",
    deepResearchHomepageVisibility: "near-reset",
    deepResearchHomepageWindowDays: 5,
    stripUtmTracking: true,
    hideExternalLinkArrows: false,
    stripCopiedBold: true,
    normalizeCopiedQuotes: true,
    underscoreCopiedItalics: true,
    skipExternalSiteWarning: true,
    openExternalLinksInNewTabs: true,
    openExternalLinksInSplitView: false,
    openExternalLinksInSplitViewOnLeft: false,
    dismissHistoryRateLimitModal: true,
    showGithubProfileShortcut: false,
    hideUsageCard: true,
    hideUpgradePromotions: true,
    hideModelRetirementBanners: false,
    hideScheduledRecommendations: true,
    blockChatgptDesktopNotifications: true,
    hideCookiePreferences: false,
    showChatgptDisclaimer: false,
    hideHomeSuggestions: true,
    hideModelControls: true,
    hideConversationFeedbackPrompt: true,
    hideChatTimestamps: false,
    workedDurationDots: false,
    wrapChatResponses: true,
    showRefreshView: true,
    composerPlaceholder: "",
  });
  const storedOwnerOrder = normalizedOwnerOrder(settings.ownerOrder);
  let configuredTokens = [];

  try {
    configuredTokens = await TokenVault.loadTokens();
    tokenStateLoaded = true;
  } catch (error) {
    showStatus(error.message, "error");
  }

  renderTokenRows(configuredTokens);
  tokenInputsDirty = false;
  tokenSettings.open = configuredTokens.length === 0;
  renderPinnedRepositories(settings.pinnedRepositories);
  renderGithubAccounts(storedOwnerOrder, settings.hiddenOwners);
  ownerGroupsPerPageInput.value = normalizedOwnerGroupsPerPage(settings.ownerGroupsPerPage);
  enableRepositoryDashboardInput.checked = !settings.hideRepositoryDashboard;
  showRepositorySearchInput.checked = Boolean(settings.showRepositorySearch);
  repositorySearchShortcut = searchShortcutUtils.normalize(settings.repositorySearchShortcut);
  renderRepositorySearchShortcut();
  enableCustomRepositorySearchInput.checked = Boolean(settings.enableCustomRepositorySearch);
  showRepositoryTotalInput.checked = Boolean(settings.showRepositoryTotal);
  showBulkMergeButtonInput.checked = settings.showBulkMergeButton !== false;
  chatDispatcherProjectInput.value = settings.chatDispatcherProjectUrl || "";
  showWootenLinkSearchInput.checked = Boolean(settings.showWootenLinkSearch);
  showYoutubeSearchInput.checked = settings.showYoutubeSearch !== false;
  hideDictationButtonInput.checked = Boolean(settings.hideDictationButton);
  hideAttachmentButtonInput.checked = settings.hideAttachmentButton === true;
  preserveScrollPositionOnSendInput.checked = Boolean(settings.preserveScrollPositionOnSend);
  showBranchSendButtonInput.checked = settings.showBranchSendButton === true;
  ludicrousModeInput.checked = settings.ludicrousMode === true;
  messageQueueMaxHeightPercentInput.value = normalizedMessageQueueMaxHeightPercent(settings.messageQueueMaxHeightPercent);
  hideShareLabelInput.checked = Boolean(settings.hideShareLabel);
  compactNewChatHeaderInput.checked = Boolean(settings.compactNewChatHeader);
  hideNewChatComposerInput.checked = Boolean(settings.hideNewChatComposer);
  disableWorkModeInput.checked = Boolean(settings.disableWorkMode);
  disableManualWebSearchInput.checked = Boolean(settings.disableManualWebSearch);
  showSpellcheckGptLauncherInput.checked = Boolean(settings.showSpellcheckGptLauncher);
  show2048LauncherInput.checked = Boolean(settings.show2048Launcher);
  showResearchHomepageLauncherInput.checked = settings.showResearchHomepageLauncher !== false;
  deepResearchSpellcheckEnabledInput.checked = settings.deepResearchSpellcheckEnabled !== false;
  showDeepResearchTrackerInput.checked = settings.showDeepResearchTracker !== false;
  showDeepResearchHomepageInput.checked = settings.showDeepResearchHomepage !== false;
  showDeepResearchComposerInput.checked = settings.showDeepResearchComposer !== false;
  showDeepResearchHomepageCountInput.checked = settings.showDeepResearchHomepageCount !== false;
  showDeepResearchHomepageResetInput.checked = settings.showDeepResearchHomepageReset !== false;
  showDeepResearchComposerCountInput.checked = settings.showDeepResearchComposerCount !== false;
  showDeepResearchComposerResetInput.checked = settings.showDeepResearchComposerReset !== false;
  // Preserve the previous shared pie preference until the new controls save.
  showDeepResearchHomepagePieInput.checked = settings.showDeepResearchHomepagePie == null
    ? settings.showDeepResearchUsagePie === true : settings.showDeepResearchHomepagePie === true;
  showDeepResearchComposerPieInput.checked = settings.showDeepResearchComposerPie == null
    ? settings.showDeepResearchUsagePie === true : settings.showDeepResearchComposerPie === true;
  deepResearchAllowanceModeInput.value = settings.deepResearchAllowanceMode === "all" ? "all" : "full";
  researchPieTotals = loadedResearchPieTotals(settings);
  renderSelectedResearchPieTotal();
  deepResearchHomepageVisibilityInput.value =
    settings.deepResearchHomepageVisibility === "always" ? "always" : "near-reset";
  deepResearchHomepageWindowDaysInput.value = normalizedResearchWindowDays(settings.deepResearchHomepageWindowDays);
  updateResearchSettingsControls();
  stripUtmTrackingInput.checked = settings.stripUtmTracking !== false;
  hideExternalLinkArrowsInput.checked = Boolean(settings.hideExternalLinkArrows);
  stripCopiedBoldInput.checked = settings.stripCopiedBold !== false;
  normalizeCopiedQuotesInput.checked = settings.normalizeCopiedQuotes !== false;
  underscoreCopiedItalicsInput.checked = settings.underscoreCopiedItalics !== false;
  openExternalLinksInNewTabsInput.checked = settings.openExternalLinksInNewTabs !== false;
  openExternalLinksInSplitViewInput.checked = Boolean(settings.openExternalLinksInSplitView);
  openExternalLinksInSplitViewOnLeftInput.checked = Boolean(settings.openExternalLinksInSplitViewOnLeft);
  skipExternalSiteWarningInput.checked = Boolean(settings.skipExternalSiteWarning);
  dismissHistoryRateLimitModalInput.checked = Boolean(settings.dismissHistoryRateLimitModal);
  showGithubProfileShortcutInput.checked = settings.showGithubProfileShortcut === true;
  hideUsageCardInput.checked = settings.hideUsageCard !== false;
  hideUpgradePromotionsInput.checked = Boolean(settings.hideUpgradePromotions);
  hideComposerBannersInput.checked = settings.hideModelRetirementBanners === true;
  hideScheduledRecommendationsInput.checked = settings.hideScheduledRecommendations !== false;
  blockChatgptDesktopNotificationsInput.checked = settings.blockChatgptDesktopNotifications !== false;
  hideHomeSuggestionsInput.checked = settings.hideHomeSuggestions !== false;
  hideModelControlsInput.checked = settings.hideModelControls !== false;
  hideConversationFeedbackPromptInput.checked = settings.hideConversationFeedbackPrompt !== false;
  wrapChatResponsesInput.checked = settings.wrapChatResponses !== false;
  showRefreshViewInput.checked = settings.showRefreshView !== false;
  hideChatTimestampsInput.checked = Boolean(settings.hideChatTimestamps);
  workedDurationDotsInput.checked = Boolean(settings.workedDurationDots);
  composerPlaceholderInput.value = typeof settings.composerPlaceholder === "string" ? settings.composerPlaceholder : "";
  hideChatgptDisclaimerInput.checked = !Boolean(settings.showChatgptDisclaimer);
  hideCookiePreferencesInput.checked = Boolean(settings.hideCookiePreferences);

  try {
    const payload = await chrome.runtime.sendMessage({ type: "load-repositories" });
    if (payload?.ok && !ownerListDirty) {
      const discoveredOwners = Array.isArray(payload.repositories)
        ? payload.repositories.map((repository) => repository?.owner?.login)
        : [];
      const mergedOwnerOrder = normalizedOwnerOrder([
        ...githubAccountOrderFromList(),
        ...(Array.isArray(payload.ownerOrder) ? payload.ownerOrder : []),
        ...discoveredOwners,
      ]);
      renderGithubAccounts(mergedOwnerOrder, hiddenOwnersFromList());
    }
  } catch {
    // Keep the already-rendered settings if repository discovery is unavailable.
  }
}

addTokenButton.addEventListener("click", () => {
  tokenSettings.open = true;
  const row = createTokenRow();
  tokenList.append(row);
  updateTokenSummary();
  row.querySelector(".token-label").focus();
});

tokenList.addEventListener("input", () => {
  tokenInputsDirty = true;
  updateTokenSummary();
});

async function saveSettings() {
  if (globalThis.__ghrcSettingsContext?.active() === false) return;
  const enteredProject = chatDispatcherProjectInput.value.trim();
  const dispatcherProject = enteredProject ? globalThis.__ghrcDispatcherCore.projectURL(enteredProject) : "";
  if (enteredProject && !dispatcherProject) {
    showStatus("Enter a ChatGPT Project URL ending in /project, or leave it blank.", "error");
    return;
  }
  const enteredOwnerOrder = githubAccountOrderFromList();
  const hiddenOwners = hiddenOwnersFromList();
  const ownerGroupsPerPage = normalizedOwnerGroupsPerPage(ownerGroupsPerPageInput.value);
  let githubTokens = null;
  let shouldSaveTokens = false;

  if (tokenInputsDirty) {
    githubTokens = tokensFromInput();
    if (!githubTokens) {
      tokenSettings.open = true;
      showStatus("Remove the duplicate token before saving.", "error");
      return;
    }

    // A failed vault load renders an empty token row. Do not let an unrelated
    // settings change write that empty state over token data that may still be
    // recoverable. A non-empty token entry or Clear tokens remains explicit.
    shouldSaveTokens = tokenStateLoaded || githubTokens.length > 0;
  }

  try {
    if (shouldSaveTokens) {
      await TokenVault.saveTokens(githubTokens);
      tokenStateLoaded = true;
      tokenInputsDirty = false;
    }
    await chrome.storage.local.set({
      ownerOrder: enteredOwnerOrder,
      hiddenOwners,
      ownerGroupsPerPage,
      hideRepositoryDashboard: !enableRepositoryDashboardInput.checked,
      showRepositorySearch: showRepositorySearchInput.checked,
      repositorySearchShortcut: searchShortcutUtils.normalize(repositorySearchShortcut),
      enableCustomRepositorySearch: enableCustomRepositorySearchInput.checked,
      showRepositoryTotal: showRepositoryTotalInput.checked,
      showBulkMergeButton: showBulkMergeButtonInput.checked,
      chatDispatcherProjectUrl: dispatcherProject,
      showWootenLinkSearch: showWootenLinkSearchInput.checked,
      showYoutubeSearch: showYoutubeSearchInput.checked,
      pinnedRepositories: pinnedRepositoriesFromList(),
      hideDictationButton: hideDictationButtonInput.checked,
      hideAttachmentButton: hideAttachmentButtonInput.checked,
      preserveScrollPositionOnSend: preserveScrollPositionOnSendInput.checked,
      showBranchSendButton: showBranchSendButtonInput.checked,
      ludicrousMode: ludicrousModeInput.checked,
      messageQueueMaxHeightPercent: normalizedMessageQueueMaxHeightPercent(messageQueueMaxHeightPercentInput.value),
      hideShareLabel: hideShareLabelInput.checked,
      compactNewChatHeader: compactNewChatHeaderInput.checked,
      hideNewChatComposer: hideNewChatComposerInput.checked,
      disableWorkMode: disableWorkModeInput.checked,
      disableManualWebSearch: disableManualWebSearchInput.checked,
      showSpellcheckGptLauncher: showSpellcheckGptLauncherInput.checked,
      show2048Launcher: show2048LauncherInput.checked,
      showResearchHomepageLauncher: showResearchHomepageLauncherInput.checked,
      deepResearchSpellcheckEnabled: deepResearchSpellcheckEnabledInput.checked,
      showDeepResearchTracker: showDeepResearchTrackerInput.checked,
      showDeepResearchHomepage: showDeepResearchHomepageInput.checked,
      showDeepResearchComposer: showDeepResearchComposerInput.checked,
      showDeepResearchHomepageCount: showDeepResearchHomepageCountInput.checked,
      showDeepResearchHomepageReset: showDeepResearchHomepageResetInput.checked,
      showDeepResearchComposerCount: showDeepResearchComposerCountInput.checked,
      showDeepResearchComposerReset: showDeepResearchComposerResetInput.checked,
      showDeepResearchHomepagePie: showDeepResearchHomepagePieInput.checked,
      showDeepResearchComposerPie: showDeepResearchComposerPieInput.checked,
      deepResearchAllowanceMode: deepResearchAllowanceModeInput.value,
      deepResearchUsagePieTotals: { ...researchPieTotals },
      deepResearchUsagePieTotal: null, // Retire the legacy shared total.
      deepResearchHomepageVisibility: deepResearchHomepageVisibilityInput.value,
      deepResearchHomepageWindowDays: normalizedResearchWindowDays(deepResearchHomepageWindowDaysInput.value),
      stripUtmTracking: stripUtmTrackingInput.checked,
      hideExternalLinkArrows: hideExternalLinkArrowsInput.checked,
      stripCopiedBold: stripCopiedBoldInput.checked,
      normalizeCopiedQuotes: normalizeCopiedQuotesInput.checked,
      underscoreCopiedItalics: underscoreCopiedItalicsInput.checked,
      skipExternalSiteWarning: skipExternalSiteWarningInput.checked,
      openExternalLinksInNewTabs: openExternalLinksInNewTabsInput.checked,
      openExternalLinksInSplitView: openExternalLinksInSplitViewInput.checked,
      openExternalLinksInSplitViewOnLeft: openExternalLinksInSplitViewOnLeftInput.checked,
      dismissHistoryRateLimitModal: dismissHistoryRateLimitModalInput.checked,
      showGithubProfileShortcut: showGithubProfileShortcutInput.checked,
      hideUsageCard: hideUsageCardInput.checked,
      hideUpgradePromotions: hideUpgradePromotionsInput.checked,
      hideModelRetirementBanners: hideComposerBannersInput.checked,
      hideScheduledRecommendations: hideScheduledRecommendationsInput.checked,
      blockChatgptDesktopNotifications: blockChatgptDesktopNotificationsInput.checked,
      hideCookiePreferences: hideCookiePreferencesInput.checked,
      showChatgptDisclaimer: !hideChatgptDisclaimerInput.checked,
      hideHomeSuggestions: hideHomeSuggestionsInput.checked,
      hideModelControls: hideModelControlsInput.checked,
      hideConversationFeedbackPrompt: hideConversationFeedbackPromptInput.checked,
      hideChatTimestamps: hideChatTimestampsInput.checked,
      workedDurationDots: workedDurationDotsInput.checked,
      wrapChatResponses: wrapChatResponsesInput.checked,
      showRefreshView: showRefreshViewInput.checked,
      composerPlaceholder: composerPlaceholderInput.value.trim(),
    });
    ownerListDirty = false;
    ownerGroupsPerPageInput.value = ownerGroupsPerPage;
    messageQueueMaxHeightPercentInput.value = normalizedMessageQueueMaxHeightPercent(messageQueueMaxHeightPercentInput.value);
    deepResearchHomepageWindowDaysInput.value = normalizedResearchWindowDays(deepResearchHomepageWindowDaysInput.value);
    updateTokenSummary();
    showStatus(
      tokenStateLoaded
        ? "Settings saved automatically."
        : "Settings saved. Existing tokens were left untouched because the token vault could not be loaded.",
      tokenStateLoaded ? "success" : "error",
    );
  } catch (error) {
    showStatus(`Settings could not be saved: ${error.message}`, "error");
  }
}

function queueSettingsSave() {
  saveQueue = saveQueue.catch(() => {}).then(saveSettings);
  return saveQueue;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void queueSettingsSave();
});

form.addEventListener("change", (event) => {
  if (event.target === deepResearchUsagePieTotalInput) {
    researchPieTotals[deepResearchAllowanceModeInput.value] =
      normalizedResearchPieTotal(deepResearchUsagePieTotalInput.value);
  } else if (event.target === deepResearchAllowanceModeInput) {
    renderSelectedResearchPieTotal();
  }
  updateResearchSettingsControls();
  if (event.target.closest(".token-row")) tokenInputsDirty = true;
  if (event.target.closest(".github-account")) ownerListDirty = true;
  void queueSettingsSave();
});

clearTokensButton.addEventListener("click", async () => {
  try {
    renderTokenRows([]);
    tokenSettings.open = true;
    await TokenVault.clearTokens();
    tokenStateLoaded = true;
    tokenInputsDirty = false;
    showStatus("Tokens cleared. Only public repositories will be loaded.", "success");
  } catch (error) {
    showStatus(`Tokens could not be cleared: ${error.message}`, "error");
  }
});

if (globalThis.__ghrcSettingsContext?.active() !== false) {
  void loadSettings().catch((error) => {
    (globalThis.__ghrcSettingsContext?.report || console.error)(error);
    showStatus(`Settings could not be loaded: ${error.message}`, "error");
  });
}
