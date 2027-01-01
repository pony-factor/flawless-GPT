(() => {
  "use strict";
  const context = globalThis.__ghrcExtensionContext;
  const model = globalThis.__ghrcWebsiteShortcuts;
  if (!context?.active() || !model) return;

  const widgetId = "github-repositories-for-chatgpt";
  let shortcuts = [];
  let section = null;
  let revision = 0;

  function createShortcut(entry) {
    const label = model.displayLabel(entry);
    const link = document.createElement("a");
    link.className = "ghrc-website-shortcut";
    link.href = entry.url;
    link.title = label;
    link.setAttribute("aria-label", label);
    link.rel = "noopener noreferrer";
    const fallback = document.createElement("span");
    fallback.className = "ghrc-website-shortcut-fallback";
    fallback.textContent = label.slice(0, 1).toUpperCase();
    fallback.setAttribute("aria-hidden", "true");
    link.append(fallback);
    if (entry.icon) {
      const image = document.createElement("img");
      image.src = entry.icon;
      image.alt = "";
      image.addEventListener("load", () => { fallback.hidden = true; }, { once: true });
      image.addEventListener("error", () => image.remove(), { once: true });
      link.append(image);
    }
    const caption = document.createElement("span");
    caption.textContent = label;
    caption.className = "ghrc-website-shortcut-label";
    link.append(caption);
    return link;
  }

  function mount() {
    if (!context.active()) return;
    const widget = document.getElementById(widgetId);
    if (!widget || widget.hasAttribute("data-ghrc-search-only") || !shortcuts.length) {
      section?.remove();
      return;
    }
    if (!section) {
      section = document.createElement("nav");
      section.className = "ghrc-website-shortcuts";
      section.setAttribute("aria-label", "Website shortcuts");
      section.append(...shortcuts.map(createShortcut));
    }
    if (widget.firstElementChild !== section) widget.prepend(section);
  }

  function update(value) {
    shortcuts = model.normalizedShortcuts(value);
    section?.remove();
    section = null;
    mount();
  }

  const observer = new MutationObserver(mount);
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-ghrc-search-only"] });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[model.KEY]) return;
    revision++;
    update(changes[model.KEY].newValue);
  });
  const initial = revision;
  void context.run(async () => {
    const stored = await chrome.storage.local.get({ [model.KEY]: [] });
    if (revision === initial) update(stored[model.KEY]);
  });
  context.onStop(() => {
    observer.disconnect();
    section?.remove();
  });
})();
