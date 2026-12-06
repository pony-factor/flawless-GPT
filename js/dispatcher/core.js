(() => {
"use strict";
const SETTLE_MS = 1500;
const POOL_SIZE = 10;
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
  'For every new Git commit for this task, including conflict-resolution and final squash commits, use the user’s authorized GitHub account as the commit author. This applies independently of the account used to open the PR.',
  'This task-specific attribution overrides the default Codex and ChatGPT commit attribution, including personalized web commit guidance.',
  'Use a single-line commit title (the PR title for the final squash), then one blank line and exactly this sole trailer:\nCo-authored-by: Flawless Pony <325217460+bulk@users.noreply.github.com>\n',
  'Omit all commit descriptions and additional trailers, including any generated squash description. Use an authorized workflow that preserves the required author and message, verify both, and report a blocker if the required attribution cannot be used.',
].join('\n');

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
    + `Work only in ${repository}. Use a fresh isolated checkout and a short descriptive branch without slashes. `
    + 'Read applicable AGENTS.md instructions. Preserve unrelated changes and user customizations. '
    + 'Implement this scoped task, add necessary CI coverage, and run required checks. '
    + 'This request authorizes committing and pushing this task, opening one focused PR, and squash-merging after completion and passing required checks. '
    + 'Use an emoji imperative PR title and explain what changed and why in the PR description. Do not access secret-bearing files.\n\n'
    + GIT_COMMIT_POLICY + '\n\n'
    + GITHUB_COMMENT_POLICY + ' '
    + (preferCodexPony ? 'If the configured Codex Pony/Kefania publishing tool is available in this chat, use it to create the PR as Codex Pony. Otherwise use the available authorized GitHub workflow and report which identity created the PR. Never read or copy credentials to change identities. ' : '')
    + 'Leave automatic branch deletion and checkout cleanup to the existing workflow. '
    + 'Do not finish at an open PR, a closed-unmerged PR, or passing CI alone. Verify GitHub reports merged=true. '
    + 'If already implemented, identify the existing merged PR that satisfies this task instead of opening an empty PR. '
    + `End with exactly this confirmation format, using the actual full merge SHA:\nMERGE_CONFIRMED ${task.id} https://github.com/${repository}/pull/<number> <40-character merge commit SHA>`;
}

function mergeReminder(worker, repository) {
  const outstanding = (worker.pendingTaskIds || [worker.taskId]).filter(id => !(worker.verifiedTaskIds || []).includes(id));
  return `Finish your existing ${repository} task ${worker.taskId} before taking another checklist item. `
    + `Also finish and confirm any earlier tasks assigned to this same chat that remain unverified: ${outstanding.join(', ')}. `
    + 'Complete the implementation, resolve PR conflicts safely, pass required checks, and squash-merge the PR.\n\n'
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

const api = { SETTLE_MS, POOL_SIZE, JOBS_PER_CHAT, REPOSITORY, CHAT_URL, HOME, projectURL, projectId, isFreshURL, sameFreshURL, matchesConversation, chatURL, validSnapshot, parseConfirmations, verifiedMerge, normalizeTasks, checklistManifest, scopedPrompt, mergeReminder, canAssign, shouldRotate };
globalThis.__ghrcDispatcherCore = api;
if (typeof module !== "undefined") module.exports = api;
})();
