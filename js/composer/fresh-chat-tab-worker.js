(() => {
  const MAX_AGE_MS = 15000;
  const tabs = new Map();
  const blank = url => /^(?:about:blank|chrome:\/\/(?:newtab|new-tab-page)\/?|brave:\/\/newtab\/?)$/.test(url);
  const home = url => url === 'https://chatgpt.com/';
  const prune = () => {
    const now = Date.now();
    for (const [id, tab] of tabs) if (now - tab.created > MAX_AGE_MS) tabs.delete(id);
  };

  chrome.tabs.onCreated.addListener(tab => {
    prune();
    // Known openers include links and dispatcher tabs. Tab metadata can omit
    // restricted browser URLs, so a missing URL is not proof of a blank tab.
    if (!Number.isInteger(tab.id) || Number.isInteger(tab.openerTabId)) return;
    const starts = [tab.url, tab.pendingUrl].filter(Boolean);
    if (starts.some(url => !blank(url) && !home(url))) return;
    tabs.set(tab.id, { created: Date.now(), sawBlank: starts.some(blank) });
  });

  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ tabId }) => tabs.delete(tabId));
  chrome.webNavigation.onCommitted.addListener(event => {
    if (event.frameId !== 0) return;
    prune();
    const tab = tabs.get(event.tabId);
    if (!tab) return;
    if (tab.documentId) {
      tabs.delete(event.tabId);
      return;
    }
    if (blank(event.url)) {
      tab.sawBlank = true;
      return;
    }
    const qualifiers = event.transitionQualifiers || [];
    if (!home(event.url) || !event.documentId || event.transitionType === 'reload'
      || qualifiers.includes('forward_back') || qualifiers.includes('from_api')
      || (!tab.sawBlank && !['typed', 'generated'].includes(event.transitionType))) {
      tabs.delete(event.tabId);
      return;
    }
    tab.documentId = event.documentId;
  });

  chrome.tabs.onRemoved.addListener(tabId => tabs.delete(tabId));
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.action !== 'claimFreshChatTab') return;
    prune();
    const tab = tabs.get(sender.tab?.id);
    const allowed = home(sender.url) && sender.frameId === 0
      && Boolean(tab?.documentId && sender.documentId === tab.documentId);
    if (allowed) tabs.delete(sender.tab.id);
    respond({ allowed });
  });
})();
