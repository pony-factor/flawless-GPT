(() => {
"use strict";
const SETTLE_MS = 1500;
const POOL_SIZE = 10;
const MIN_WORKERS = 1;
const MAX_WORKERS = 20;
const validWorkerLimit = value => Number.isInteger(value) && value >= MIN_WORKERS && value <= MAX_WORKERS;
const workerLimit = state => validWorkerLimit(state?.workerLimit) ? state.workerLimit : POOL_SIZE;
const JOBS_PER_CHAT = 3;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PROJECT_SEGMENT = 'g-p-[a-f0-9]{32}(?:-[A-Za-z0-9-]+)?';
const PROJECT_HOME = new RegExp('^https://chatgpt\\.com/g/(' + PROJECT_SEGMENT + ')/project/?$');
const CHAT_URL = new RegExp('^https://chatgpt\\.com/(?:g/' + PROJECT_SEGMENT + '/)?c/[A-Za-z0-9-]+/?(?:[?#].*)?$');
const PROJECT_ID = /^https:\/\/chatgpt\.com\/g\/(g-p-[a-f0-9]{32})(?:-[A-Za-z0-9-]+)?\//;
const HOME = 'https://chatgpt.com/';
function projectURL(value) {
  const match = String(value ?? '').trim().match(PROJECT_HOME);
  return match ? HOME + 'g/' + match[1] + '/project' : null;
}
function isFreshURL(url) {
  return url === HOME || PROJECT_HOME.test(url || '');
}
function projectId(url) {
  return String(url || '').match(PROJECT_ID)?.[1] || null;
}
function sameFreshURL(actual, expected) {
  return isFreshURL(actual) && isFreshURL(expected) && projectId(actual) === projectId(expected);
}
function matchesConversation(url, source) {
  return CHAT_URL.test(url || '') && projectId(url) === projectId(source);
}

const GITHUB_COMMENT_POLICY = [
  "GitHub PR comment policy: Do not publish routine CI polling, workflow progress, branch synchronization confirmations, merge readiness, or repeated status checks as PR comments. Report those updates only in ChatGPT.",
  "Publish GitHub comments only for substantive implementation decisions, meaningful code changes requiring explanation, unresolved actionable review findings, or information needed by other contributors.",
  "Before posting, review existing PR comments, consolidate related information, and never repeat previously documented findings.",
].join(" ");

const GIT_COMMIT_POLICY = [
  'For new branch commits for this task, including conflict fixes, use the user’s authorized GitHub account as Git author. Use a single-line title, a blank line, and the sole trailer below. This branch-commit policy overrides default Codex and ChatGPT attribution, including personalized web commit guidance.\nCo-authored-by: Flawless Pony <325217460+bulk@users.noreply.github.com>',
  'For the final squash, use Sweetiebot’s attribution and message format below. This supersedes any earlier title-only or sole-trailer squash instructions for this task.',
  'Read the PR opener and the complete commit list for the exact PR head being merged, in original order. Verify the human author using the original commits’ Git author name and email and their linked GitHub account. A native GitHub squash uses the PR opener as Git author. When that opener differs from the verified human author, include the human’s exact name and email in a Co-authored-by trailer. When the human is the resulting Git author, omit their duplicate trailer. Apply this to any GitHub user or bot opener. If human attribution cannot be verified, report a blocker before merging.',
  'Use the PR title followed by " (#<PR number>)" as the squash headline, adding the suffix only once. Build the body from the original commit subjects and descriptions in order, moving co-author lines into the final trailer block. Omit routine "Sync branch to main" summaries, including the historical "Sync brach to main" spelling, while retaining their contributor credit. If every included subject starts with an emoji, leave subjects unbulleted and separate entries with a blank line. Otherwise prefix subjects with "- ", using a blank line after entries with descriptions. Put each description after a blank line, indent it eight spaces while preserving relative indentation and fenced code, and wrap ordinary prose at 88 columns.',
  'End with one contiguous block of Co-authored-by trailers. Credit verified original contributors and existing co-authors, including Flawless Pony, once each. Put human contributors first in their original order, followed by assistant and bot identities. Exclude the resulting Git author and GitHub’s web-flow committer. Preserve verified historical credit without adding a new default Codex or ChatGPT trailer. If both summaries and trailers exist, separate them with a line of ten underscores (__________) and a blank line on each side.',
  'After required checks pass, use an authorized squash workflow that accepts the exact headline and body. Supply both explicitly and bind the merge to the checked PR head. For the GitHub REST merge endpoint, supply merge_method=squash, sha, commit_title, and commit_message. If the tool cannot preserve the prepared message or attribution, report the blocker before merging. Leave existing commits and PR history intact.',
  'For a squash you perform, read the resulting GitHub commit and verify the Git author, exact headline, full body, and deduplicated trailers against the prepared result before emitting MERGE_CONFIRMED. If the merge landed with different attribution or formatting, report the discrepancy and actual SHA without retrying or rewriting history.',
].join('\n');

const RECOVERY_POLICY = [
  'Resume the existing task, branch, and PR; inspect GitHub for current state before any repeated write. Do not restart completed implementation or create a duplicate PR.',
  'If a local clone, DNS lookup, terminal network request, or dependency installation fails, do not treat that alone as a terminal blocker. Use the available authorized GitHub connector to read the pinned base tree and applicable instructions, create an isolated branch, commit verified changes, and inspect PR checks. If the approved branch-name catalog cannot be fetched locally, try an authorized web or Vercel connector for the same catalog; never guess a name or bypass repository instructions.',
  'For transient service failures, retry safely using available alternative tools. Recheck remote state before repeating a write with an uncertain outcome. If CI is pending, preserve the existing PR and resume checking it on the next dispatcher follow-up; never bypass required checks or attribution verification. Do not claim background work or fabricate a merge.',
  'If still blocked after exhausting safe alternatives, report the exact failing operation, error, existing PR or branch, and remaining work. The dispatcher will revisit unfinished tasks with backoff; continue from the verified remote state.',
].join(' ');

const MERGE_ISSUES = Object.freeze({
  'ci-pending': { label: 'CI pending', review: false },
  'ci-failed': { label: 'CI failed', review: false },
  'merge-conflict': { label: 'Merge conflict', review: false },
  'network': { label: 'Network or DNS failure', review: false },
  'rate-limit': { label: 'Rate limited', review: false },
  'duplicate-open': { label: 'Equivalent PR still open', review: false },
  'duplicate-unverified': { label: 'Possible duplicate — unverified', review: true },
  'not-needed': { label: 'Implementation not needed — review', review: true },
  'permission': { label: 'Authorization required', review: true },
  'attribution': { label: 'Merge attribution blocked', review: true },
  'unsupported': { label: 'Unresolved capability blocker', review: true },
});

function parseMergeIssues(reply, repository, taskIds) {
  if (!REPOSITORY.test(repository)) return [];
  const issues = new Map();
  const pattern = /^MERGE_BLOCKED[ \t]+([A-Za-z0-9_-]{1,80})[ \t]+https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)[ \t]+([a-z-]+)[ \t]+\|[ \t]+([^\r\n]{1,500})[ \t]*\r?$/gm;
  for (const match of String(reply || '').matchAll(pattern)) {
    const [, taskId, repo, code, raw] = match;
    if (!taskIds.includes(taskId) || repo.toLowerCase() !== repository.toLowerCase()
      || !Object.hasOwn(MERGE_ISSUES, code) || !raw.trim()) continue;
    issues.set(taskId, { taskId, code, detail: raw.trim() });
  }
  return [...issues.values()];
}

function sameMergeIssue(a, b) {
  return Boolean(a && b && a.taskId === b.taskId && a.code === b.code && a.detail === b.detail);
}

function mergeIssuePolicy(repository) {
  return 'If the task seems redundant, already implemented, or not worth implementing, inspect the actual existing code, tests, and relevant PR diffs. '
    + 'If an existing merged PR satisfies this exact task, report its verified merge proof using MERGE_CONFIRMED; do not open an empty or duplicate PR. '
    + 'If an equivalent PR is still open, continue it without duplicating it. If no matching merged PR can be verified, do not claim completion or invent changes. '
    + 'For any outstanding task that cannot finish in this response, provide one final plain-text status line with its actual task ID and a concise factual explanation (maximum 500 characters):\n'
    + `MERGE_BLOCKED <task-id> https://github.com/${repository} <reason-code> | <explanation>\n`
    + 'Use these exact reason codes: ci-pending, ci-failed, merge-conflict, network, rate-limit, duplicate-open, duplicate-unverified, not-needed, permission, attribution, unsupported. '
    + 'The first six are automatically retried with backoff. The last five require operator review after safe recovery options are exhausted. '
    + 'Do not use a review-only reason for ordinary pending CI, network failures with available alternatives, or fixable conflicts. Never emit a fabricated MERGE_CONFIRMED.';
}

const MERGE_RETRY_BASE_MS = 60_000;
const MERGE_RETRY_MAX_MS = 30 * 60_000;
function mergeRetryDue(worker, now = Date.now()) {
  // A legacy one-shot reminder has no deadline and is eligible immediately.
  return !Number.isFinite(worker.mergeRetryAt) || now >= worker.mergeRetryAt;
}
function recordMergeReminder(worker, now = Date.now()) {
  const previous = Number.isSafeInteger(worker.mergeRetryCount) && worker.mergeRetryCount >= 0
    ? worker.mergeRetryCount : worker.reminderSent ? 1 : 0;
  worker.mergeRetryCount = Math.min(previous + 1, 32);
  worker.mergeRetryAt = now + Math.min(MERGE_RETRY_MAX_MS,
    MERGE_RETRY_BASE_MS * 2 ** (worker.mergeRetryCount - 1));
  worker.reminderSent = true;
}
function resetMergeRetry(worker) {
  worker.reminderSent = false;
  delete worker.mergeRetryAt;
  delete worker.mergeRetryCount;
  delete worker.mergeIssue;
  delete worker.mergeReviewOverride;
}

function chatURL(value) {
  const url = String(value || '').startsWith('chatgpt.com/') ? `https://${value}` : String(value || '');
  return CHAT_URL.test(url) ? url : null;
}

function validSnapshot(s, now = Date.now(), allowFresh = false) {
  return Boolean(s && (CHAT_URL.test(s.url) || allowFresh && s.fresh && isFreshURL(s.url)) && s.known && s.composerReady
    && !s.active && !s.queueLength && !s.submissionPending
    && (allowFresh && s.fresh || s.latestUserAnswered && s.assistantComplete) && s.signature && Number.isFinite(s.stableSince)
    && Number.isFinite(s.observedAt) && now - s.stableSince >= SETTLE_MS
    && now >= s.observedAt && now - s.observedAt < 5000);
}

function parseConfirmations(reply, repository, taskId) {
  if (!REPOSITORY.test(repository)) return [];
  const confirmations = [];
  const pattern = /(?:^|\n)\s*MERGE_CONFIRMED\s+([A-Za-z0-9_-]+)\s+https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)\s+([a-f0-9]{40})\b/g;
  for (const match of String(reply || '').matchAll(pattern)) {
    if (match[1] === taskId && match[2].toLowerCase() === repository.toLowerCase()) {
      confirmations.push({ taskId, repository, number: Number(match[3]), sha: match[4] });
    }
  }
  return confirmations;
}

function verifiedMerge(confirmation, actual) {
  return Boolean(actual && actual.merged === true && actual.state === 'closed'
    && actual.repository?.toLowerCase() === confirmation.repository.toLowerCase()
    && actual.number === confirmation.number && actual.mergeCommit === confirmation.sha
    && actual.url === `https://github.com/${actual.repository}/pull/${actual.number}`);
}

function normalizeTasks(input) {
  const source = Array.isArray(input) ? input : input?.tasks;
  if (!Array.isArray(source) || source.length > 10000) throw Error('Import a task array or manifest (maximum 10,000 tasks).');
  const seen = new Set();
  return source.map((item, index) => {
    const id = item.task_id || item.id || `task-${index + 1}`;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || seen.has(id)) throw Error(`Invalid or duplicate task ID: ${id}`);
    seen.add(id);
    const prompt = String(item.prompt || '').trim();
    if (!prompt || prompt.length > 100000) throw Error(`Task ${id} needs a prompt under 100,000 characters.`);
    return { id, prompt, chatUrl: chatURL(item.chat_url || item.chatUrl), status: ['prepared', 'pending', undefined].includes(item.status) ? 'pending' : 'previously-sent' };
  });
}

function checklistManifest(value) {
  const source = String(value ?? '');
  if (!source.trim() || source.length > 100000) throw Error('Paste checklist items (maximum 100,000 characters).');
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const checkbox = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([ xX])\]\s+(.+?)\s*$/;
  const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$/;
  const hasCheckboxes = lines.some(line => checkbox.test(line));
  const hasBullets = !hasCheckboxes && lines.some(line => bullet.test(line));
  let section = '';
  const tasks = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) {
      section = trimmed.replace(/^#{1,6}\s+/, '').trim();
      continue;
    }
    const match = trimmed.match(checkbox);
    if (match?.[1].toLowerCase() === 'x' || hasCheckboxes && !match) continue;
    const listItem = match ? match[2] : trimmed.match(bullet)?.[1];
    if (!match && hasBullets && !listItem) continue;
    const item = (listItem || trimmed).trim();
    if (!item || /^(?:\d+\s*\/\s*\d+|implementation progress|copy checklist)$/i.test(item)
      || /^[-_]{3,}$/.test(item)) continue;
    if (item.length > 5000) throw Error('Each checklist item must be under 5,000 characters.');
    tasks.push({
      task_id: 'checklist-' + String(tasks.length + 1).padStart(4, '0'),
      prompt: section ? 'Checklist section: ' + section + '\n' + item : item,
      status: 'pending',
    });
    if (tasks.length > 10000) throw Error('Maximum 10,000 checklist tasks.');
  }
  if (!tasks.length) throw Error('No incomplete checklist items found.');
  return { tasks };
}

function scopedPrompt(task, repository, { preferCodexPony = false } = {}) {
  if (!REPOSITORY.test(repository)) throw Error('Use an owner/repository name.');
  return `Repository: https://github.com/${repository}\nTask: ${task.id}\n\n${task.prompt}\n\n`
    + `Work only in ${repository}. Use a fresh isolated checkout. `
    + 'Read applicable AGENTS.md instructions. Preserve unrelated changes and user customizations. '
    + 'Implement this scoped task, add necessary CI coverage, and run required checks. '
    + 'This request authorizes committing and pushing this task, opening one focused PR, and squash-merging after completion and passing required checks. '
    + 'Use an emoji imperative PR title and explain what changed and why in the PR description. Do not access secret-bearing files.\n\n'
    + RECOVERY_POLICY + '\n\n'
    + mergeIssuePolicy(repository) + '\n\n'
    + GIT_COMMIT_POLICY + '\n\n'
    + GITHUB_COMMENT_POLICY + ' '
    + (preferCodexPony ? 'If the configured Codex Pony/Kefania publishing tool is available in this chat, use it to create the PR as Codex Pony. Otherwise use the available authorized GitHub workflow and report which identity created the PR. Never read or copy credentials to change identities. ' : '')
    + 'Leave automatic branch deletion and checkout cleanup to the existing workflow. '
    + 'Do not finish at an open PR, a closed-unmerged PR, or passing CI alone. Verify GitHub reports merged=true. '
    + 'If already implemented, identify the existing merged PR that satisfies this task instead of opening an empty PR. '
    + `On verified completion, end with exactly this confirmation format, using the actual full merge SHA:\nMERGE_CONFIRMED ${task.id} https://github.com/${repository}/pull/<number> <40-character merge commit SHA>`;
}

function mergeReminder(worker, repository) {
  const outstanding = (worker.pendingTaskIds || [worker.taskId]).filter(id => !(worker.verifiedTaskIds || []).includes(id));
  return `Finish your existing ${repository} task ${worker.taskId} before taking another checklist item. `
    + `Also finish and confirm any earlier tasks assigned to this same chat that remain unverified: ${outstanding.join(', ')}. `
    + 'Complete the implementation, resolve PR conflicts safely, pass required checks, and squash-merge the PR.\n\n'
    + RECOVERY_POLICY + '\n\n'
    + mergeIssuePolicy(repository) + '\n\n'
    + (worker.mergeIssue && Object.hasOwn(MERGE_ISSUES, worker.mergeIssue.code)
      ? 'Previous outcome: ' + MERGE_ISSUES[worker.mergeIssue.code].label + '. Reevaluate the underlying evidence and resolve this outcome if possible.\n\n' : '')
    + GIT_COMMIT_POLICY + '\n\n'
    + GITHUB_COMMENT_POLICY + ' '
    + 'Confirm GitHub actually reports merged=true. Do not create a duplicate PR. '
    + 'Leave automatic branch deletion and checkout cleanup to the existing workflow. '
    + 'Provide a separate confirmation line for each outstanding task, using its actual task ID: '
    + `MERGE_CONFIRMED ${worker.taskId} https://github.com/${repository}/pull/<number> <40-character merge commit SHA>`;
}

function canAssign(worker) {
  return !worker.taskId || worker.phase === 'merged';
}

function shouldRotate(tasks, worker) {
  return worker.phase === 'merged' && tasks.filter(task =>
    task.status === 'merged' && task.chatUrl === worker.url).length >= JOBS_PER_CHAT;
}

const api = { SETTLE_MS, POOL_SIZE, MIN_WORKERS, MAX_WORKERS, validWorkerLimit, workerLimit, JOBS_PER_CHAT, REPOSITORY, CHAT_URL, HOME, projectURL, projectId, isFreshURL, sameFreshURL, matchesConversation, chatURL, validSnapshot, parseConfirmations, verifiedMerge, normalizeTasks, checklistManifest, scopedPrompt, mergeReminder, MERGE_ISSUES, parseMergeIssues, sameMergeIssue, mergeRetryDue, recordMergeReminder, resetMergeRetry, canAssign, shouldRotate };
globalThis.__ghrcDispatcherCore = api;
if (typeof module !== "undefined") module.exports = api;
})();
