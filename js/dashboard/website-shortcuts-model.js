(() => {
  "use strict";
  const KEY = "websiteShortcuts";
  const MAX_SHORTCUTS = 20;
  const MAX_ICON_BYTES = 64 * 1024;
  const ICON_TYPES = /^image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;

  function parseUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) throw new Error("Enter a website URL.");
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Use a website URL without embedded credentials.");
    }
    return url;
  }

  function normalizedShortcuts(value) {
    const seen = new Set();
    const result = [];
    for (const entry of Array.isArray(value) ? value : []) {
      try {
        const url = parseUrl(entry?.url);
        if (seen.has(url.href)) continue;
        seen.add(url.href);
        const icon = typeof entry.icon === "string"
          && entry.icon.length <= Math.ceil(MAX_ICON_BYTES / 3) * 4 + 64
          && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[a-z0-9+/]+={0,2}$/i.test(entry.icon)
          ? entry.icon : "";
        result.push({ url: url.href, label: String(entry.label || "").trim().slice(0, 80), icon });
        if (result.length === MAX_SHORTCUTS) break;
      } catch {
        // Ignore invalid saved entries rather than rendering unsafe links.
      }
    }
    return result;
  }

  function displayLabel(entry) {
    return entry.label || new URL(entry.url).hostname.replace(/^www\./i, "");
  }

  async function readBounded(response, maxBytes) {
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body?.cancel();
      throw new Error("Response too large.");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) throw new Error("Response too large.");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  async function loadFavicon(value, fetchImpl = globalThis.fetch) {
    const url = parseUrl(value);
    const origin = url.origin;
    const signal = AbortSignal.timeout(5000);
    const fetchOptions = { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal };
    const candidates = [new URL("/favicon.ico", origin)];
    try {
      // Ask only the site's origin, never send the saved path or query.
      const response = await fetchImpl(origin + "/", fetchOptions);
      if (response.ok && /text\/html|application\/xhtml\+xml/i.test(response.headers.get("content-type") || "")) {
        const html = new TextDecoder().decode(await readBounded(response, 256 * 1024));
        const template = document.createElement("template");
        template.innerHTML = html;
        for (const link of template.content.querySelectorAll('link[rel~="icon"][href]')) {
          const icon = new URL(link.getAttribute("href"), origin + "/");
          if (icon.origin === origin && !icon.username && !icon.password) candidates.unshift(icon);
        }
      } else {
        await response.body?.cancel();
      }
    } catch {
      // A missing or inaccessible homepage does not prevent a shortcut.
    }
    for (const candidate of candidates.slice(0, 8)) {
      try {
        const response = await fetchImpl(candidate.href, fetchOptions);
        const type = (response.headers.get("content-type") || "").split(";")[0].trim();
        if (!response.ok || !ICON_TYPES.test(type)) {
          await response.body?.cancel();
          continue;
        }
        const bytes = await readBounded(response, MAX_ICON_BYTES);
        if (!bytes.length) continue;
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return `data:${type};base64,${btoa(binary)}`;
      } catch {
        // Try the next same-origin icon, or use the letter fallback.
      }
    }
    return "";
  }

  const model = { KEY, MAX_SHORTCUTS, parseUrl, normalizedShortcuts, displayLabel, loadFavicon };
  globalThis.__ghrcWebsiteShortcuts = model;
  if (typeof module !== "undefined") module.exports = model;
})();
