(() => {
  "use strict";
  const MAX_ISSUES = 24;
  const PATH = /^\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/(issues|pull)\/([1-9][0-9]*)\/?$/i;
  function parseIssueUrl(value) {
    const raw = String(value || "").trim();
    let url;
    try { url = new URL(/^github\.com\//i.test(raw) ? "https://" + raw : raw); }
    catch { throw new Error("Enter a GitHub issue or pull request URL, such as https://github.com/owner/repo/issues/123."); }
    const parts = PATH.exec(url.pathname);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" ||
        url.port || url.username || url.password || !parts)
      throw new Error("Only GitHub issue and pull request URLs ending in /owner/repo/issues/123 or /owner/repo/pull/123 are supported.");
    const number = Number(parts[4]);
    if (!Number.isSafeInteger(number) || number < 1)
      throw new Error("The issue or pull request number must be a positive integer.");
    const [, owner, repository, path] = parts;
    const type = path.toLowerCase() === "pull" ? "pull" : "issues";
    return { url: `https://github.com/${owner}/${repository}/${type}/${number}`, owner, repository, number, type };
  }
  function normalizePinnedIssues(value) {
    const seen = new Set(), result = [];
    for (const entry of Array.isArray(value) ? value : []) {
      if (typeof entry?.url !== "string") continue;
      let issue;
      try { issue = parseIssueUrl(entry.url); } catch { continue; }
      const key = issue.url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ ...issue,
        label: typeof entry.label === "string" ? entry.label.trim().slice(0,120) : "",
        title: typeof entry.title === "string" ? entry.title.trim() : "",
      });
      if (result.length === MAX_ISSUES) break;
    }
    return result;
  }
  function displayTitle(issue) {
    return issue.label || issue.title || `${issue.repository} ${issue.type === "pull" ? "PR " : ""}#${issue.number}`;
  }
  async function fetchTitle(url) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "load-github-issue-title", url });
      return response?.ok && typeof response.title === "string" ? response.title.trim() : "";
    } catch {
      return "";
    }
  }
  const api = Object.freeze({ MAX_ISSUES, parseIssueUrl, normalizePinnedIssues, displayTitle, fetchTitle });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.__ghrcPinnedIssues = api;
})();
