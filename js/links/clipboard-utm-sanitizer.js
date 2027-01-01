(() => {
  const STRIP_UTM_TRACKING_ATTR = "data-ghrc-strip-utm-tracking";
  const STRIP_COPIED_BOLD_ATTR = "data-ghrc-strip-copied-bold";
  const NORMALIZE_COPIED_QUOTES_ATTR = "data-ghrc-normalize-copied-quotes";
  const UNDERSCORE_COPIED_ITALICS_ATTR = "data-ghrc-underscore-copied-italics";
  const URL_PATTERN = /https?:\/\/[^\s<>"'`\])}]+/gi;
  const CONTENT_REFERENCE_PATTERN = /:chatgpt-content-reference\{[^}\r\n]*\}/g;
  // Source-preview favicons are decoration, not cited images. The copied
  // Markdown may include the icon and a bare file name as an extra paragraph.
  const CITATION_PREVIEW_FILE_PATTERN = /^[a-z0-9][a-z0-9_.() -]{0,150}\.(?:docx?|pdf|rtf|txt|html?)$/i;
  const CITATION_PREVIEW_IMAGE_PATTERN = /^!?\[(?:image|favicon|thumbnail)\]\((https?:\/\/[^\s)]+)\)$/i;

  function isCitationFaviconUrl(value) {
    try {
      const url = new URL(value.replace(/\\&/g, "&").replace(/&amp;/gi, "&"));
      return url.protocol === "https:"
        && ["www.google.com", "google.com"].includes(url.hostname)
        && url.pathname === "/s2/favicons";
    } catch {
      return false;
    }
  }

  function isBlankPreviewLine(line) {
    return !line.replace(/^\s*(?:>\s*)+/, "").trim();
  }

  function stripCitationPreviewThumbnails(value) {
    if (typeof value !== "string" || !value) return value;
    const lines = value.split(/\r?\n/);
    const removed = new Set();
    for (let index = 0; index < lines.length; index += 1) {
      const content = lines[index].replace(/^\s*(?:>\s*)+/, "").trim();
      const match = content.match(CITATION_PREVIEW_IMAGE_PATTERN);
      if (!match || !isCitationFaviconUrl(match[1])) continue;
      removed.add(index);

      let captionIndex = index + 1;
      while (captionIndex < lines.length && captionIndex <= index + 4
        && isBlankPreviewLine(lines[captionIndex])) captionIndex++;
      const caption = lines[captionIndex]?.replace(/^\s*(?:>\s*)+/, "").trim();
      if (!caption || !CITATION_PREVIEW_FILE_PATTERN.test(caption)) continue;

      // Remove only a stand-alone filename directly following this known
      // favicon, not document titles, hyperlinks, or filenames in prose.
      for (let cursor = index + 1; cursor <= captionIndex; cursor++) removed.add(cursor);
      for (let cursor = captionIndex + 1; cursor <= captionIndex + 2
        && cursor < lines.length && isBlankPreviewLine(lines[cursor]); cursor++) {
        removed.add(cursor);
      }
    }
    if (!removed.size) return value;
    return lines.filter((_, index) => !removed.has(index))
      .join(value.includes("\r\n") ? "\r\n" : "\n");
  }

  function stripCitationPreviewHtml(value) {
    return value.replace(/<img\b[^>]*>/gi, (tag) => {
      const source = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      return source && isCitationFaviconUrl(source[1] ?? source[2] ?? source[3]) ? "" : tag;
    });
  }


  function stripTrackingFromUrlValue(value) {
    const htmlAmpersands = /&amp;/i.test(value);
    const parseValue = htmlAmpersands ? value.replace(/&amp;/gi, "&") : value;
    let url;
    try {
      url = new URL(parseValue);
    } catch {
      return value;
    }
    if (!["http:", "https:"].includes(url.protocol)) return value;

    const parts = url.search.slice(1).split("&");
    const clean = parts.filter((part) => {
      const key = part.split("=", 1)[0];
      let name = key;
      try { name = decodeURIComponent(key); } catch { /* Keep the undecodable name. */ }
      return !name.toLowerCase().startsWith("utm_");
    });
    if (clean.length === parts.length) return value;

    url.search = clean.join("&");
    const result = url.href;
    return htmlAmpersands ? result.replace(/&/g, "&amp;") : result;
  }

  function stripUtmFromText(value) {
    return typeof value === "string" ? value.replace(URL_PATTERN, stripTrackingFromUrlValue) : value;
  }

  function stripTrackingFromText(value) {
    if (typeof value !== "string" || !value) return value;
    return stripUtmFromText(value.replace(CONTENT_REFERENCE_PATTERN, ""));
  }

  function isUrlClipboardFormat(format) {
    return ["text/plain", "text/html", "text/uri-list", "text/x-moz-url"].includes(format);
  }

  function stripMarkdownBold(value) {
    if (typeof value !== "string" || !value) return value;
    return value
      .replace(/\*\*(?=\S)([^\r\n]*?\S)\*\*/g, "$1")
      .replace(/__(?=\S)([^\r\n]*?\S)__/g, "$1");
  }

  function normalizeSmartQuotes(value) {
    if (typeof value !== "string" || !value) return value;
    return value
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"');
  }

  function normalizeMarkdownItalics(value) {
    if (typeof value !== "string" || !value) return value;
    return value.replace(/(^|[^*])\*(?!\*)([^*\r\n]+?)\*(?!\*)/g, "$1_$2_");
  }

  function normalizedCopyOptions(options = {}) {
    if (typeof options === "boolean") {
      return {
        stripTracking: options,
        stripBold: true,
        plainQuotes: true,
        underscoreItalics: true,
      };
    }
    const source = options && typeof options === "object" ? options : {};
    return {
      stripTracking: source.stripTracking !== false,
      stripBold: source.stripBold !== false,
      plainQuotes: source.plainQuotes !== false,
      underscoreItalics: source.underscoreItalics !== false,
    };
  }

  function sanitizeCopiedHtml(value, options = {}, citations = []) {
    if (typeof value !== "string" || !value) return value;
    const settings = normalizedCopyOptions(options);
    let result = stripCitationPreviewHtml(value);
    if (citations.length && typeof DOMParser !== "undefined") {
      const parsed = new DOMParser().parseFromString(result, "text/html");
      const compact = text => text.replace(/\s+/g, "").trim();
      for (const citation of citations) {
        const candidates = [...parsed.body.querySelectorAll("*")].filter(node =>
          !node.closest("a, pre, code") && compact(node.textContent) === compact(citation.text));
        // Replace the outer chip once, keeping all of its additional sources.
        const node = candidates.find(node => !candidates.includes(node.parentElement));
        if (node) {
          const label = citation.text.replace(/\s*\+\s*\d+\s*$/, "").trim();
          if (citation.kind === "item") {
            const anchor = parsed.createElement("a");
            anchor.href = citation.urls[0];
            anchor.textContent = citation.text.trim();
            node.replaceChildren(anchor);
            continue;
          }
          let separator = node.previousSibling;
          while (separator && !separator.textContent.trim()) separator = separator.previousSibling;
          if (separator && separator.textContent.trim() === "·") {
            let preceding = separator.previousSibling;
            while (preceding && !preceding.textContent.trim()) preceding = preceding.previousSibling;
            if (preceding?.nodeType === 1 && (preceding.matches("a[href]") || preceding.querySelector("a[href]"))) separator.remove();
          }
          const list = parsed.createElement("ul");
          list.style.marginTop = "0";
          list.style.marginBottom = "0";
          citation.urls.forEach((url, index) => {
            const item = parsed.createElement("li");
            const anchor = parsed.createElement("a");
            anchor.href = url;
            anchor.textContent = citation.titles?.[index] || (index ? new URL(url).hostname : label);
            item.append(anchor);
            list.append(item);
          });
          node.replaceWith(list);
        }
      }
      result = parsed.body.innerHTML;
    }
    if (settings.stripBold) {
      result = result.replace(/<\/?(?:strong|b)\b[^>]*>/gi, "");
    }
    if (settings.underscoreItalics) {
      result = result
        .replace(/<(?:em|i)\b[^>]*>/gi, "_")
        .replace(/<\/(?:em|i)>/gi, "_");
    }
    if (settings.plainQuotes) result = normalizeSmartQuotes(result);
    if (settings.stripTracking) result = stripTrackingFromText(result);
    result = result.replace(/(\bhref=["'])github\.com\//gi, "$1https://github.com/");
    return result;
  }

  function normalizeReferenceLabel(label) {
    return label.trim().replace(/\s+/g, " ").toLowerCase();
  }

  function convertReferenceLinksToInlineMarkdown(value) {
    if (typeof value !== "string" || !value) return value;

    const lineEnding = value.includes("\r\n") ? "\r\n" : "\n";
    const lines = value.split(/\r?\n/);
    const definitions = new Map();

    lines.forEach((line, index) => {
      const match = line.match(
        /^[ \t]{0,3}\[([^\]\r\n]+)\]:[ \t]*(?:<([^>\r\n]+)>|(\S+))(?:[ \t]+(?:"([^"\r\n]*)"|'([^'\r\n]*)'|\(([^)\r\n]*)\)))?[ \t]*$/,
      );
      if (!match) return;

      const label = normalizeReferenceLabel(match[1]);
      if (!label || definitions.has(label)) return;
      const wrappedDestination = match[2] != null;
      definitions.set(label, {
        destination: wrappedDestination ? `<${match[2]}>` : match[3],
        title: match[4] ?? match[5] ?? match[6] ?? "",
        lineIndex: index,
      });
    });

    if (!definitions.size) return value;

    const usedDefinitions = new Set();
    const convertedLines = lines.map((line) => line.replace(
      /(!?)\[([^\]\r\n]+)\]\[([^\]\r\n]*)\]/g,
      (match, imagePrefix, text, referenceLabel) => {
        const label = normalizeReferenceLabel(referenceLabel || text);
        const definition = definitions.get(label);
        if (!definition) return match;

        usedDefinitions.add(label);
        const title = definition.title
          ? ` "${definition.title.replace(/"/g, '\\"')}"`
          : "";
        return `${imagePrefix}[${text}](${definition.destination}${title})`;
      },
    ));

    if (!usedDefinitions.size) return value;

    return convertedLines
      .filter((_, index) => {
        for (const label of usedDefinitions) {
          if (definitions.get(label)?.lineIndex === index) return false;
        }
        return true;
      })
      .join(lineEnding);
  }

  function restoreCopiedCitations(value, citations = [], stripTracking = true) {
    let cursor = 0;
    for (const { text, urls, titles, kind } of citations) {
      if (!text || !urls.length) continue;
      if (kind === "item") {
        const label = text.trim();
        const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const expression = new RegExp(`(^|\\n)([ \\t]{0,3}(?:#{1,6}[ \\t]+|[-*+][ \\t]+)?(?:\\*\\*|__)?)(?:${escaped})((?:\\*\\*|__)?[ \\t]*)(?=\\r?$|\\n)`, "m");
        const match = expression.exec(value.slice(cursor));
        if (!match) continue;
        const link = `[${label.replace(/([\\[\]])/g, "\\$1")}](${urls[0].replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
        const start = cursor + match.index;
        const replacement = match[1] + match[2] + link + match[3];
        value = value.slice(0, start) + replacement + value.slice(start + match[0].length);
        cursor = start + replacement.length;
        continue;
      }
      const label = text.replace(/\s*\+\s*\d+\s*$/, "").trim();
      // Native copy emits chips on their own lines, including the +N count.
      // Do not turn ordinary mentions of the publisher in prose into links.
      const escapeLabel = label.split(/\s+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
      const count = text.match(/\+\s*(\d+)\s*$/)?.[1];
      const pattern = escapeLabel + (count ? `\\s*\\+\\s*${count}` : "");
      const ending = value.includes("\r\n") ? "\r\n" : "\n";
      // The middle dot separated the original link and inline citation chip.
      // The citation is now a list, so that decorative separator has no role.
      const separator = new RegExp(`(\\]\\([^\\r\\n]*?\\)|\\]\\[[^\\]\\r\\n]*\\])[ \\t]*·[ \\t]*(?:\\r?\\n[ \\t]*)*(?=${pattern}[ \\t]*(?:\\r?$|\\n))`, "gm");
      value = value.slice(0, cursor) + value.slice(cursor).replace(separator, (_, link) => link + ending);
      const expression = new RegExp(`(^|(?:\\r?\\n[ \\t]*)+)[ \\t]*${pattern}[ \\t]*(?=\\r?$|\\n)${count ? "" : "(?!\\s*\\+\\s*\\d+)"}(?:\\r?\\n[ \\t]*)*`, "m");
      const tail = value.slice(cursor);
      const match = expression.exec(tail);
      if (!match) continue;
      const start = cursor + match.index;
      const before = Math.min(2, (match[1].match(/\n/g) || []).length);
      const trailing = match[0].match(/(?:\r?\n[ \t]*)+$/)?.[0] || "";
      const after = Math.min(2, (trailing.match(/\n/g) || []).length);
      const precedingLine = value.slice(0, start).trimEnd().split(/\r?\n/).pop();
      const preview = precedingLine?.match(CITATION_PREVIEW_IMAGE_PATTERN);
      const explicitLink = preview && isCitationFaviconUrl(preview[1])
        ? tail.slice(match.index + match[0].length).trimStart().split(/\r?\n/, 1)[0]
          .match(/^\[[^\]]+\]\((https?:\/\/\S+)\)[ \t]*$/i)?.[1]
        : null;
      const links = urls.map((url, index) => {
        const destination = url.replace(/\(/g, "%28").replace(/\)/g, "%29");
        if (explicitLink && (explicitLink === destination
          || (stripTracking && stripTrackingFromUrlValue(explicitLink) === stripTrackingFromUrlValue(destination)))) return "";
        const title = titles?.[index] || (index ? new URL(url).hostname : label);
        return `- [${title.replace(/([\\[\]])/g, "\\$1")}](${destination})`;
      }).filter(Boolean).join(ending);
      const replacement = links
        ? ending.repeat(before) + links + ending.repeat(after)
        : ending.repeat(Math.max(before, after));
      value = value.slice(0, start) + replacement + value.slice(start + match[0].length);
      cursor = start + replacement.length;
    }
    return value;
  }

  // A native user-message copy can wrap a bare URL in Markdown on every
  // round trip. Only collapse redundant self-links, not authored named links.
  function normalizeUserCopiedText(value) {
    if (typeof value !== "string" || !value) return value;
    const selfLink = /(?<![!\\])\[(https?:\/\/[^\s<>"'\x60\\[\]()]+)\]\\?\(\1\\?\)/g;
    const nestedSelfLink = /(?<![!\\])\[\[(https?:\/\/[^\s<>"'\x60\\[\]()]+)\]\\\(\1\\\)\]\(\1\]\\\(\1\\\)\)/g;
    let fence = null;
    return value.split(/(?<=\n)/).map(line => {
      const marker = line.match(/^[ \t]{0,3}(\x60{3,}|~{3,})/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
        return line;
      }
      if (fence || /^(?: {4}|\t)/.test(line)) return line;
      return line.split(/(\x60+[^\r\n]*?\x60+|\x60+)/).map((part, index) =>
        index % 2 ? part : part.replace(nestedSelfLink, "$1").replace(selfLink, "$1")
      ).join("");
    }).join("");
  }

  function normalizeUserCopiedHtml(value) {
    if (typeof value !== "string" || !value || typeof DOMParser === "undefined") return value;
    const parsed = new DOMParser().parseFromString(value, "text/html");
    let changed = false;
    for (const anchor of parsed.body.querySelectorAll("a[href]")) {
      if (anchor.closest("pre, code, [app-mention-path], [data-prompt-link-href]")) continue;
      const href = anchor.getAttribute("href");
      const label = normalizeUserCopiedText(anchor.textContent);
      if (!/^https?:\/\//i.test(href) || label !== href) continue;
      anchor.replaceWith(parsed.createTextNode(label));
      changed = true;
    }
    // Keep native rich clipboard metadata for named links and app mentions.
    return changed ? parsed.body.innerHTML : value;
  }

  function sanitizeCopiedText(value, options = {}, citations = []) {
    if (typeof value !== "string" || !value) return value;
    const settings = normalizedCopyOptions(options);
    // Some rich-text serializers expose encoded spaces in their Markdown output.
    const encodedSpace = /&#(?:x0*20|0*32);/gi;
    const decoded = value.split(/(?<=\n)/).map(line => {
      if (!line.match(encodedSpace)) return line;
      return line.replace(encodedSpace, " ").replace(/^[ \t]+|[ \t]+(?=\r?\n?$)/g, "");
    }).join("");
    const withLinks = convertReferenceLinksToInlineMarkdown(restoreCopiedCitations(decoded, citations, settings.stripTracking));
    let result = stripCitationPreviewThumbnails(withLinks);
    const removedPreviews = result !== withLinks;
    // Native card copies can prefix stand-alone links with two spaces. Keep
    // their lines flush left without changing list nesting or indented code.
    let fence = null;
    let previousBlank = false;
    result = result.split(/(?<=\n)/).map(line => {
      const marker = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      const blank = !line.trim();
      const extraBlank = removedPreviews && blank && previousBlank;
      previousBlank = blank;
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
        return line;
      }
      if (fence) return line;
      if (extraBlank) return "";
      return line.replace(/^ {1,3}(?=\[[^\]\r\n]+\]\(https?:\/\/)/, "");
    }).join("");
    if (settings.stripBold) result = stripMarkdownBold(result);
    if (settings.underscoreItalics) result = normalizeMarkdownItalics(result);
    if (settings.plainQuotes) result = normalizeSmartQuotes(result);
    if (settings.stripTracking) result = stripTrackingFromText(result);
    result = result.replace(/(\]\()github\.com\//gi, "$1https://github.com/");
    return result;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      stripTrackingFromUrlValue,
      stripTrackingFromText,
      stripMarkdownBold,
      normalizeSmartQuotes,
      normalizeMarkdownItalics,
      convertReferenceLinksToInlineMarkdown,
      stripCitationPreviewThumbnails,
      stripCitationPreviewHtml,
      sanitizeCopiedText,
      sanitizeCopiedHtml,
      normalizeUserCopiedText,
      normalizeUserCopiedHtml,
      restoreCopiedCitations,
    };
    return;
  }

  function attributeEnabled(name) {
    return document.documentElement?.getAttribute(name) !== "false";
  }

  function trackingRemovalEnabled() {
    return attributeEnabled(STRIP_UTM_TRACKING_ATTR);
  }

  function copyFormattingOptions() {
    return {
      stripTracking: trackingRemovalEnabled(),
      stripBold: attributeEnabled(STRIP_COPIED_BOLD_ATTR),
      plainQuotes: attributeEnabled(NORMALIZE_COPIED_QUOTES_ATTR),
      underscoreItalics: attributeEnabled(UNDERSCORE_COPIED_ITALICS_ATTR),
    };
  }

  function patchMethod(target, name, createReplacement) {
    const original = target?.[name];
    if (typeof original !== "function") return;
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: createReplacement(original),
      });
    } catch {
      // Leave the native behavior untouched if this browser does not allow patching it.
    }
  }

  patchMethod(window, "open", (original) => function open(url, ...args) {
    let value = url;
    if (trackingRemovalEnabled()) {
      if (typeof url === "string") {
        value = stripTrackingFromUrlValue(url);
      } else if (typeof URL !== "undefined" && url instanceof URL) {
        value = stripTrackingFromUrlValue(url.href);
      }
    }
    return original.call(this, value, ...args);
  });

  const clipboard = navigator.clipboard;
  const sourceControlSelector = '[data-d-component="popover-trigger"], [data-d-component="pressable"]';
  function sourceControls(parent) {
    return [...parent.querySelectorAll(sourceControlSelector)].filter(control => {
      const item = !control.matches('[data-d-component="popover-trigger"]');
      if (item && /^(?:Copy|Copy response|Share|More actions|Sources|Read aloud)$/i.test(control.getAttribute("aria-label") || control.textContent.trim())) return false;
      control.dispatchEvent(new Event(item ? "ghrc-resolve-item-url" : "ghrc-resolve-citation-url", { bubbles: true }));
      return control.hasAttribute("data-ghrc-citation-url");
    });
  }
  // Writing cards sometimes serialize their HTML document as text/plain.
  // Convert only that card's Copy action; selections and code copies keep
  // their native representation.
  let copyingWritingBlock = false;
  let copiedWritingMarkdown = null;
  function writingMarkdown(value, enabled, htmlFragment = false) {
    if (!enabled || typeof TurndownService === "undefined") return value;
    const isNode = value && typeof value.cloneNode === "function";
    if (!isNode && !htmlFragment && !/^\s*(?:<!doctype html[^>]*>\s*)?<html[\s>]/i.test(value)) return value;
    const root = isNode ? value.cloneNode(true) : new DOMParser().parseFromString(value, "text/html").body;
    root.querySelectorAll('button, script, style, [aria-hidden="true"], .ghrc-link-actions').forEach(node => node.remove());
    for (const item of root.querySelectorAll('li[data-checked]')) {
      if (item.querySelector('input[type="checkbox"]')) continue;
      const input = root.ownerDocument.createElement("input");
      input.type = "checkbox";
      input.checked = item.getAttribute("data-checked") === "true";
      item.prepend(input);
    }
    const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "_" });
    converter.use(turndownPluginGfm.gfm);
    for (const item of root.querySelectorAll("li")) {
      const checkbox = item.querySelector('input[type="checkbox"]');
      if (!checkbox || checkbox.closest("li") !== item) continue;
      const checked = checkbox.checked || checkbox.hasAttribute("checked");
      checkbox.remove();
      for (const span of item.querySelectorAll("span")) {
        if (!span.textContent.trim() && !span.children.length) span.remove();
      }
      const paragraph = item.querySelector("p");
      const marker = root.ownerDocument.createElement("span");
      marker.setAttribute("data-ghrc-task-marker", checked ? "x" : " ");
      marker.textContent = "task";
      (paragraph || item).prepend(marker);
      for (const wrapper of item.querySelectorAll("div")) wrapper.replaceWith(...wrapper.childNodes);
    }
    converter.addRule("writing-task-marker", {
      filter: node => node.hasAttribute("data-ghrc-task-marker"),
      replacement: (_, node) => `[${node.getAttribute("data-ghrc-task-marker")}] `,
    });
    converter.addRule("writing-github-link", {
      filter: node => node.nodeName === "A" && /^https?:\/\/github\.com\//i.test(node.getAttribute("href") || ""),
      replacement: (_, node) => node.getAttribute("href"),
    });
    return converter.turndown(root);
  }
  const dotButton = '[data-ghrc-dot-copy]';
  const dotResponse = 'article.message-row:not(.self)';
  const onDot = () => /^\/dots(?:\/|$)/.test(location.pathname);

  function syncDotButtons() {
    if (!onDot()) {
      document.querySelectorAll(dotButton).forEach(button => button.remove());
      return;
    }
    for (const actions of document.querySelectorAll('.message-inline-actions')) {
      const row = actions.closest(dotResponse);
      const existing = actions.querySelector(dotButton);
      if (!row?.querySelector('.message-text')) {
        existing?.remove();
        continue;
      }
      if (existing) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button ghost icon-button message-action-button';
      button.setAttribute('data-ghrc-dot-copy', '');
      button.setAttribute('aria-label', 'Copy as Markdown');
      button.title = 'Copy as Markdown';
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('width', '16');
      icon.setAttribute('height', '16');
      icon.setAttribute('viewBox', '0 0 16 16');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('stroke', 'currentColor');
      icon.setAttribute('stroke-width', '1.5');
      const outline = document.createElementNS(icon.namespaceURI, 'path');
      outline.setAttribute('d', 'M5 3H4a1.5 1.5 0 0 0-1.5 1.5V13A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V4.5A1.5 1.5 0 0 0 12 3h-1M5 1.5h6v3H5z');
      icon.append(outline);
      button.append(icon);
      button.addEventListener('click', async event => {
        event.stopPropagation();
        const content = row.querySelector('.message-text');
        if (!onDot() || !content) return;
        try {
          await clipboard.writeText(writingMarkdown(content, true));
          button.textContent = '✓';
          button.title = 'Copied';
        } catch {
          button.textContent = '!';
          button.title = 'Copy failed';
        }
        clearTimeout(button.resetTimer);
        button.resetTimer = setTimeout(() => {
          button.replaceChildren(icon);
          button.title = 'Copy as Markdown';
        }, 1600);
      });
      actions.append(button);
    }
  }

  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(syncDotButtons);
    function updateDotRoute() {
      observer.disconnect();
      if (onDot()) observer.observe(document, { childList: true, subtree: true });
      syncDotButtons();
    }
    window.addEventListener('ghrc:route-change', updateDotRoute);
    updateDotRoute();
  }
  let responseCopy = null;
  let commandCopy = null;
  const nativeCopies = new WeakMap();
  const nativeWritingCopies = new WeakMap();
  // ChatGPT's document-copy handler can stop the copy event at window
  // capture, before the document listener can associate its DataTransfer.
  if (typeof Document !== "undefined") {
    patchMethod(Document.prototype, "execCommand", (original) => function execCommand(command, ...args) {
      if (typeof command !== "string" || command.toLowerCase() !== "copy" || !responseCopy) {
        return original.call(this, command, ...args);
      }
      commandCopy = responseCopy;
      responseCopy = null;
      try {
        return original.call(this, command, ...args);
      } finally {
        commandCopy = null;
      }
    });
  }
  document.addEventListener?.("copy", (event) => {
    if (copyingWritingBlock && event.clipboardData) {
      nativeWritingCopies.set(event.clipboardData, copiedWritingMarkdown);
      copyingWritingBlock = false;
      copiedWritingMarkdown = null;
    }
    const copy = commandCopy || responseCopy;
    if (copy && event.clipboardData) {
      nativeCopies.set(event.clipboardData, copy);
      responseCopy = null;
    }
  }, true);
  if (typeof DataTransfer !== "undefined") {
    patchMethod(DataTransfer.prototype, "setData", (original) => function setData(type, value) {
      const copy = nativeCopies.get(this) || commandCopy;
      const mime = String(type).toLowerCase();
      const format = mime === "text" ? "text/plain" : mime === "url" ? "text/uri-list" : mime;
      if (copy) {
        // Keep the native Markdown flavor when both formats are available.
        // Rich-text paste can split tables with block content in their cells.
        if (copy.user) {
          if (format === "text/plain") value = normalizeUserCopiedText(value);
          if (format === "text/html") value = normalizeUserCopiedHtml(value);
        } else if (format === "text/plain") {
          value = sanitizeCopiedText(value, copyFormattingOptions(), copy.citations);
          if (!copy.writing && (copy.hasTable || /<table\b/i.test(this.getData("text/html")))) {
            this.clearData("text/html");
          }
        } else if (format === "text/html") {
          if (!copy.writing && (copy.hasTable || /<table\b/i.test(value)) && this.getData("text/plain")) return;
          value = sanitizeCopiedHtml(value, copyFormattingOptions(), copy.citations);
        }
      }
      if (trackingRemovalEnabled() && isUrlClipboardFormat(format)) value = stripUtmFromText(String(value));
      return original.call(this, type, value);
    });
  }
  document.addEventListener?.("click", (event) => {
    responseCopy = null;
    copyingWritingBlock = false;
    copiedWritingMarkdown = null;
    const button = event.target?.closest?.('button, [role="button"], [data-d-component="pressable"]');
    if (!button || button.closest("pre")) return;
    const label = button.getAttribute("aria-label") || button.textContent.trim();
    if (/^Copy message$/i.test(label)) {
      responseCopy = { user: true };
      return;
    }
    if (!(button.matches('[data-testid="copy-turn-btn"]') || /^(?:Copy|Copy response)$/i.test(label))) return;
    const writingBlock = button.closest("[data-oai-writing-block-surface]");
    copyingWritingBlock = Boolean(writingBlock);
    const editor = writingBlock?.querySelector('[contenteditable="true"]');
    if (editor) copiedWritingMarkdown = writingMarkdown(editor, true);
    let turn = button.closest('article, [data-testid^="conversation-turn-"], [data-turn="assistant"], [data-dil-message-id]');
    let controls = turn ? sourceControls(turn) : [];
    if (!turn || !controls.length) {
      // DIL places the toolbar outside its message element. Find the smallest
      // common container with citations and exactly this response's Copy control.
      for (let parent = button.parentElement; parent && !parent.matches("main, body"); parent = parent.parentElement) {
        const copies = [...parent.querySelectorAll('button, [role="button"]')].filter(control =>
          !control.closest("pre") && (control.matches('[data-testid="copy-turn-btn"]')
            || /^(?:Copy|Copy response)$/i.test(control.getAttribute("aria-label") || control.textContent.trim())));
        if (copies.length > 1) break;
        const sources = sourceControls(parent);
        if (sources.length || parent.querySelector("table")) {
          turn = parent;
          controls = sources;
          if (sources.length) break;
        }
      }
    }
    const citations = [];
    responseCopy = { citations, writing: copyingWritingBlock, hasTable: Boolean(turn?.querySelector("table")) };
    for (const chip of controls) {
      const item = !chip.matches('[data-d-component="popover-trigger"]');
      try {
        const urls = JSON.parse(chip.getAttribute("data-ghrc-citation-urls") || "[]");
        const sources = JSON.parse(chip.getAttribute("data-ghrc-citation-sources") || "[]");
        if (urls.length) citations.push({ text: chip.innerText || chip.textContent, urls,
          kind: item ? "item" : "citation",
          titles: urls.map(url => sources.find(source => source.url === url)?.title || "") });
      } catch { /* Unresolved citations retain the native copy output. */ }
    }
  }, true);
  window.addEventListener?.("copy", (event) => {
    if (event.clipboardData && nativeWritingCopies.has(event.clipboardData)) {
      const data = event.clipboardData;
      const markdown = nativeWritingCopies.get(data)
        ?? writingMarkdown(data.getData("text/html") || data.getData("text/plain"), true, Boolean(data.getData("text/html")));
      if (markdown) {
        data.clearData();
        data.setData("text/plain", sanitizeCopiedText(markdown, copyFormattingOptions(), nativeCopies.get(data)?.citations));
        event.preventDefault();
      }
      return;
    }
    const data = event.clipboardData;
    const copy = data && nativeCopies.get(data);
    if (!data || data.getData("text/plain")) return;
    // Native selection copy doesn't necessarily call setData. Only replace
    // its default output when UTM removal changes a selected URL.
    if (!copy && (!trackingRemovalEnabled() || event.defaultPrevented || data.types?.length)) return;
    const selection = window.getSelection();
    const field = document.activeElement;
    const fromField = typeof field?.value === "string" && field.selectionStart != null;
    const text = fromField ? field.value.slice(field.selectionStart, field.selectionEnd) : selection?.toString();
    if (!text) return;
    let html = data.getData("text/html");
    if (!html && !fromField && selection?.rangeCount) {
      const container = document.createElement("div");
      container.append(selection.getRangeAt(0).cloneContents());
      html = container.innerHTML;
    }
    const plain = copy ? text : stripUtmFromText(text);
    const rich = copy ? html : stripUtmFromText(html);
    if (!copy && plain === text && rich === html) return;
    data.setData("text/plain", plain);
    if (rich) data.setData("text/html", rich);
    event.preventDefault();
  });
  const clipboardPrototype = typeof Clipboard !== "undefined"
    ? Clipboard.prototype
    : (clipboard && Object.getPrototypeOf(clipboard));

  function sanitizedBlob(raw, type, format, stripTracking) {
    let value = raw;
    try {
      value = format(raw);
    } catch {
      // A formatting failure must not undo the independent tracking preference.
    }
    return new Blob([stripTracking ? stripUtmFromText(value) : value], { type });
  }

  if (clipboardPrototype) {
    patchMethod(clipboardPrototype, "writeText", (original) => function writeText(text) {
      const copy = responseCopy;
      const citations = copy?.citations;
      responseCopy = null;
      if (copy?.user) {
        const value = normalizeUserCopiedText(String(text));
        return original.call(this, trackingRemovalEnabled() ? stripUtmFromText(value) : value);
      }
      const writing = copyingWritingBlock;
      copyingWritingBlock = false;
      const value = sanitizeCopiedText(copiedWritingMarkdown ?? writingMarkdown(String(text), writing), copyFormattingOptions(), citations);
      copiedWritingMarkdown = null;
      return original.call(this, value);
    });

    if (typeof ClipboardItem !== "undefined" && typeof Blob !== "undefined") {
      patchMethod(clipboardPrototype, "write", (original) => function write(items) {
        const options = copyFormattingOptions();
        const copy = responseCopy;
        const citations = copy?.citations;
        responseCopy = null;
        const writing = copyingWritingBlock;
        copyingWritingBlock = false;
        const markdown = copiedWritingMarkdown;
        copiedWritingMarkdown = null;
        let sanitizedItems;
        try {
          sanitizedItems = Array.from(items, (item) => {
            if (!item.types.some(isUrlClipboardFormat)) return item;
            const data = {};
            const writingText = writing && (markdown !== null || item.types.includes("text/plain") || item.types.includes("text/html"));
            if (writingText) {
              // Prefer Markdown for writing blocks, but keep other MIME types.
              const html = item.types.includes("text/html");
              const source = markdown !== null ? Promise.resolve(markdown)
                : Promise.resolve(item.getType(html ? "text/html" : "text/plain"))
                  .then(async blob => {
                    const raw = await blob.text();
                    try {
                      return writingMarkdown(raw, true, html);
                    } catch {
                      return raw;
                    }
                  });
              data["text/plain"] = source.then(raw => sanitizedBlob(raw, "text/plain",
                text => sanitizeCopiedText(text, options, citations), options.stripTracking));
            }
            for (const type of item.types) {
              if (writingText && (type === "text/plain" || type === "text/html")) continue;
              if (type === "text/html" && copy?.hasTable && item.types.includes("text/plain")) continue;
              const blob = Promise.resolve(item.getType(type));
              if (!isUrlClipboardFormat(type)) {
                data[type] = blob;
                continue;
              }
              data[type] = blob.then(async value => sanitizedBlob(await value.text(), value.type || type, raw => {
                if (type === "text/plain") {
                  return copy?.user ? normalizeUserCopiedText(raw) : sanitizeCopiedText(raw, options, citations);
                }
                if (type === "text/html") {
                  return copy?.user ? normalizeUserCopiedHtml(raw) : sanitizeCopiedHtml(raw, options, citations);
                }
                return raw;
              }, options.stripTracking));
            }
            const itemOptions = item.presentationStyle
              ? { presentationStyle: item.presentationStyle }
              : undefined;
            return new ClipboardItem(data, itemOptions);
          });
        } catch (error) {
          // If a text flavor can't be wrapped, don't write the original with UTM.
          if (options.stripTracking) return Promise.reject(error);
          sanitizedItems = items;
        }
        return original.call(this, sanitizedItems);
      });
    }
  }
})();
