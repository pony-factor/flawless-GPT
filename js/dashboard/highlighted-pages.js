(() => {
  "use strict";
  const context = globalThis.__ghrcExtensionContext;
  if (context?.active() === false) return;

  const WIDGET_ID = "github-repositories-for-chatgpt";
  const SECTION_ID = "ghrc-highlighted-pages";
  const STORAGE_KEY = "highlightedPages";
  let mountScheduled = false;

  function normalizedPages(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).filter((page) => {
      if (!page || typeof page.url !== "string") return false;
      const key = page.url.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function createFallback(page) {
    const fallback = document.createElement("div");
    fallback.className = "ghrc-highlighted-page-fallback";
    if (page.faviconDataUrl) {
      const icon = document.createElement("img");
      icon.src = page.faviconDataUrl;
      icon.alt = "";
      fallback.append(icon);
    } else {
      fallback.textContent = (page.hostname || "?").slice(0, 1).toUpperCase();
    }
    return fallback;
  }

  function createCard(page) {
    const isPdf = page.documentType === "pdf";
    const card = document.createElement("a");
    card.className = "ghrc-highlighted-page";
    if (isPdf) card.classList.add("ghrc-highlighted-page-pdf");
    card.href = page.url;
    card.target = "_self";
    card.rel = "noopener noreferrer";
    card.title = page.url;

    const imageUrl = page.screenshotDataUrl || page.imageDataUrl;
    if (page.screenshotDataUrl) card.classList.add("ghrc-highlighted-page-screenshot");
    if (imageUrl) {
      const image = document.createElement("img");
      image.className = "ghrc-highlighted-page-image";
      image.src = imageUrl;
      image.alt = "";
      card.append(image);
    } else {
      card.append(createFallback(page));
    }

    const copy = document.createElement("span");
    copy.className = "ghrc-highlighted-page-copy";
    const title = document.createElement("strong");
    title.textContent = page.customTitle || page.title || page.url;
    const meta = document.createElement("span");
    meta.className = "ghrc-highlighted-page-meta";
    const host = document.createElement("small");
    host.textContent = page.siteName || page.hostname || new URL(page.url).hostname;
    meta.append(host);
    if (isPdf) {
      const tag = document.createElement("span");
      tag.className = "ghrc-highlighted-page-pdf-tag";
      tag.textContent = "PDF";
      meta.append(tag);
    }
    copy.append(title, meta);

    if (page.description && (!isPdf || page.description !== "PDF document")) {
      const description = document.createElement("span");
      description.className = "ghrc-highlighted-page-description";
      description.textContent = page.description;
      copy.append(description);
    }

    card.append(copy);
    return card;
  }

  async function mount() {
    if (context?.active() === false) return;
    const widget = document.getElementById(WIDGET_ID);
    if (!widget || widget.hasAttribute("data-ghrc-search-only")) {
      document.getElementById(SECTION_ID)?.remove();
      return;
    }

    const stored = await chrome.storage.local.get({ [STORAGE_KEY]: [] });
    if (!widget.isConnected || context?.active() === false) return;
    const pages = normalizedPages(stored[STORAGE_KEY]);
    document.getElementById(SECTION_ID)?.remove();
    if (!pages.length) return;

    const section = document.createElement("section");
    section.id = SECTION_ID;
    section.className = "ghrc-highlighted-pages";
    section.setAttribute("aria-label", "Highlights");

    const row = document.createElement("div");
    row.className = "ghrc-highlighted-pages-row";
    row.append(...pages.map(createCard));
    section.append(row);

    syncLayout(widget, section);
    const anchor = document.getElementById("ghrc-pinned-issues") || widget;
    anchor.insertAdjacentElement("afterend", section);
  }

  function syncLayout(widget, section) {
    for (const property of ["--ghrc-available-width", "--ghrc-center-offset"]) {
      const value = widget.style.getPropertyValue(property);
      if (section.style.getPropertyValue(property) === value) continue;
      if (value) section.style.setProperty(property, value);
      else section.style.removeProperty(property);
    }
  }

  function scheduleMount() {
    if (mountScheduled || context?.active() === false) return;
    mountScheduled = true;
    requestAnimationFrame(() => {
      mountScheduled = false;
      void mount().catch(error => context?.handleError(error));
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STORAGE_KEY]) scheduleMount();
  });

  const observer = new MutationObserver((mutations) => {
    const widget = document.getElementById(WIDGET_ID);
    const section = document.getElementById(SECTION_ID);
    if (!widget || widget.hasAttribute("data-ghrc-search-only")) {
      section?.remove();
      return;
    }
    const anchor = document.getElementById("ghrc-pinned-issues") || widget;
    if (section && anchor.nextElementSibling === section) {
      syncLayout(widget, section);
      return;
    }
    const widgetChanged = mutations.some((mutation) => (
      mutation.target === widget
      || [...mutation.addedNodes, ...mutation.removedNodes].some((node) => (
        node instanceof Element
        && ([WIDGET_ID, SECTION_ID, "ghrc-pinned-issues"].includes(node.id) || Boolean(node.querySelector?.(`#${WIDGET_ID}, #${SECTION_ID}, #ghrc-pinned-issues`)))
      ))
    ));
    if (widgetChanged) scheduleMount();
  });
  context?.onStop(() => observer.disconnect());
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
  scheduleMount();
})();
