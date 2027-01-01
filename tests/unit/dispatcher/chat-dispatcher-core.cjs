const test = require('node:test');
const assert = require('node:assert/strict');
const { validSnapshot, parseConfirmations, verifiedMerge, normalizeTasks, checklistManifest, scopedPrompt, mergeReminder, MERGE_ISSUES, parseMergeIssues, mergeRetryDue, recordMergeReminder, resetMergeRetry, canAssign } = require('../../../js/dispatcher/core.js');

const sha = 'a'.repeat(40);
const snapshot = () => ({ url: 'https://chatgpt.com/c/thread-1', known: true, composerReady: true, active: false,
  queueLength: 0, submissionPending: false, latestUserAnswered: true, assistantComplete: true,
  signature: 'finished-turn', stableSince: 1000, observedAt: 2600 });

test('bulk merge prompts and continuation reminders suppress redundant PR comments', () => {
  const task = { id: 'task-0059', prompt: 'Preserve integrity.' };
  const worker = { taskId: task.id, pendingTaskIds: [task.id], verifiedTaskIds: [] };
  const prompts = [
    scopedPrompt(task, 'example/project'),
    scopedPrompt(task, 'example/project', { preferCodexPony: true }),
    mergeReminder(worker, 'example/project'),
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /Do not publish routine CI polling/);
    assert.match(prompt, /branch synchronization confirmations, merge readiness/);
    assert.match(prompt, /Report those updates only in ChatGPT/);
    assert.match(prompt, /substantive implementation decisions/);
    assert.match(prompt, /review existing PR comments/);
    assert.match(prompt, /never repeat previously documented findings/);
  }
});

test('bulk merge prompts use branch attribution and Sweetiebot squash attribution', () => {
  const task = { id: 'task-0059', prompt: 'Preserve integrity.' };
  const prompts = [
    scopedPrompt(task, 'example/project'),
    scopedPrompt(task, 'example/project', { preferCodexPony: true }),
    mergeReminder({ taskId: task.id }, 'example/project'),
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /For new branch commits.*use the user’s authorized GitHub account as Git author/);
    assert.match(prompt, /overrides default Codex and ChatGPT attribution/);
    assert.match(prompt, /sole trailer below\..*\nCo-authored-by: Flawless Pony <325217460\+bulk@users\.noreply\.github\.com>\n/);
    assert.match(prompt, /When that opener differs from the verified human author, include the human’s exact name and email/);
    assert.match(prompt, /When the human is the resulting Git author, omit their duplicate trailer/);
    assert.match(prompt, /Apply this to any GitHub user or bot opener/);
    assert.match(prompt, /PR title followed by " \(#<PR number>\)" as the squash headline, adding the suffix only once/);
    assert.match(prompt, /original commit subjects and descriptions in order/);
    assert.match(prompt, /Omit routine "Sync branch to main" summaries, including the historical "Sync brach to main" spelling, while retaining their contributor credit/);
    assert.match(prompt, /leave subjects unbulleted and separate entries with a blank line/);
    assert.match(prompt, /one contiguous block of Co-authored-by trailers/);
    assert.match(prompt, /ten underscores \(__________\)/);
    assert.match(prompt, /Supply both explicitly and bind the merge to the checked PR head/);
    assert.match(prompt, /verify the Git author, exact headline, full body, and deduplicated trailers against the prepared result before emitting MERGE_CONFIRMED/);
  }
});

test('initial and recovery prompts require safe connector fallback and resume existing PRs', () => {
  const task = { id: 'task-0059', prompt: 'Preserve integrity.' };
  for (const prompt of [scopedPrompt(task, 'example/project'), mergeReminder({ taskId: task.id }, 'example/project')]) {
    assert.match(prompt, /Resume the existing task, branch, and PR/);
    assert.match(prompt, /local clone, DNS lookup/);
    assert.match(prompt, /authorized GitHub connector/);
    assert.match(prompt, /authorized web or Vercel connector/);
    assert.match(prompt, /never guess a name/);
    assert.match(prompt, /Recheck remote state before repeating a write/);
    assert.match(prompt, /never bypass required checks/);
  }
});

test('merge outcome protocol scopes exact status lines to outstanding tasks and repository', () => {
  const prefix = 'MERGE_BLOCKED task-0059 https://github.com/example/project ';
  const reply = [
    prefix + 'network | DNS failed',
    prefix + 'duplicate-unverified | Existing implementation has no verified PR',
    'MERGE_BLOCKED task-0060 https://github.com/example/project ci-pending | checks running',
    prefix + 'unknown | ignored',
    'MERGE_BLOCKED task-0059 https://github.com/other/repo not-needed | wrong repository',
    'MERGE_BLOCKED other-task https://github.com/example/project not-needed | wrong task',
    'Quoted ' + prefix + 'not-needed | ignored',
    prefix + 'not-needed | ' + 'x'.repeat(501),
  ].join('\n');
  assert.deepEqual(parseMergeIssues(reply, 'example/project', ['task-0059', 'task-0060']), [
    { taskId: 'task-0059', code: 'duplicate-unverified', detail: 'Existing implementation has no verified PR' },
    { taskId: 'task-0060', code: 'ci-pending', detail: 'checks running' },
  ]);
  assert.equal(MERGE_ISSUES['duplicate-open'].review, false);
  assert.equal(MERGE_ISSUES['duplicate-unverified'].review, true);
  assert.equal(MERGE_ISSUES['not-needed'].review, true);
  assert.equal(MERGE_ISSUES['attribution'].review, true);
  for (const prompt of [scopedPrompt({ id: 'task-0059', prompt: 'Work' }, 'example/project'),
    mergeReminder({ taskId: 'task-0059', mergeIssue: { code: 'ci-pending' } }, 'example/project')]) {
    assert.match(prompt, /existing merged PR satisfies this exact task/);
    assert.match(prompt, /do not open an empty or duplicate PR/);
    assert.match(prompt, /MERGE_BLOCKED <task-id> https:\/\/github\.com\/example\/project/);
    assert.match(prompt, /duplicate-unverified, not-needed/);
  }
  assert.match(mergeReminder({ taskId: 'task-0059', mergeIssue: { code: 'ci-pending' } }, 'example/project'),
    /Previous outcome: CI pending/);
});

test('merge retry deadlines back off, cap, migrate legacy reminders, and reset', () => {
  const worker = { reminderSent: true };
  assert.equal(mergeRetryDue(worker, 1000), true);
  resetMergeRetry(worker);
  let now = 1000;
  for (const delay of [60000, 120000, 240000, 480000, 960000, 1800000, 1800000]) {
    assert.equal(mergeRetryDue(worker, now), true);
    recordMergeReminder(worker, now);
    assert.equal(worker.mergeRetryAt, now + delay);
    assert.equal(mergeRetryDue(worker, now + delay - 1), false);
    now += delay;
  }
  resetMergeRetry(worker);
  assert.deepEqual(worker, { reminderSent: false });
  assert.equal(mergeRetryDue(worker, now), true);
});

test('unknown, active, incomplete, queued, stale, and unsettled chats cannot send', () => {
  assert.equal(validSnapshot(snapshot(), 2600), true);
  for (const change of [{ known: false }, { active: true }, { composerReady: false }, { queueLength: 1 },
    { submissionPending: true }, { latestUserAnswered: false }, { assistantComplete: false },
    { stableSince: 2000 }, { observedAt: -5000 }, { url: 'https://chatgpt.com/' }]) {
    assert.equal(validSnapshot({ ...snapshot(), ...change }, 2600), false, JSON.stringify(change));
  }
});

test('only exact current-task merge confirmations in the scoped repository are accepted', () => {
  const line = `MERGE_CONFIRMED task-0059 https://github.com/example/project/pull/27 ${sha}`;
  const [confirmation] = parseConfirmations(line, 'example/project', 'task-0059');
  assert.equal(confirmation.number, 27);
  assert.deepEqual(parseConfirmations(line, 'example/project', 'task-0060'), []);
  assert.deepEqual(parseConfirmations(line, 'somewhere/else', 'task-0059'), []);
  assert.deepEqual(parseConfirmations(line.replace(sha, 'abc1234'), 'example/project', 'task-0059'), []);
  assert.deepEqual(parseConfirmations('Please write ' + line, 'example/project', 'task-0059'), []);
});

test('open and closed-unmerged PRs, wrong merge commits, and wrong repositories never release a slot', () => {
  const c = { repository: 'example/project', number: 27, sha };
  const actual = { repository: c.repository, number: 27, merged: true, state: 'closed', mergeCommit: sha, url: 'https://github.com/example/project/pull/27' };
  assert.equal(verifiedMerge(c, actual), true);
  for (const change of [{ state: 'open' }, { merged: false }, { mergeCommit: 'b'.repeat(40) }, { repository: 'other/repo' }, { number: 28 }]) {
    assert.equal(verifiedMerge(c, { ...actual, ...change }), false);
  }
  assert.equal(canAssign({ taskId: 'task-0059', phase: 'awaiting-merge' }), false);
  assert.equal(canAssign({ taskId: 'task-0059', phase: 'merged' }), true);
});

test('imports preserve already-sent exclusions and reject duplicates', () => {
  assert.deepEqual(normalizeTasks({ tasks: [{ task_id: 'a', prompt: 'one', status: 'sent' }, { task_id: 'b', prompt: 'two', status: 'prepared' }] }).map(t => t.status), ['previously-sent', 'pending']);
  assert.throws(() => normalizeTasks([{ id: 'a', prompt: 'x' }, { id: 'a', prompt: 'y' }]), /duplicate/);
  assert.equal(normalizeTasks([{ id: 'exported', prompt: 'Resume this', status: 'pending' }])[0].status, 'pending');
  const prompt = scopedPrompt({ id: 'task-0059', prompt: 'Preserve integrity.' }, 'example/project');
  assert.match(prompt, /squash-merging/);
  assert.match(prompt, /MERGE_CONFIRMED task-0059/);
  assert.doesNotMatch(prompt, /switch.*main|delete.*branch/);
  assert.doesNotMatch(prompt, /Codex Pony\/Kefania/);
  assert.match(scopedPrompt({ id: 'task-0059', prompt: 'Preserve integrity.' }, 'example/project', { preferCodexPony: true }), /configured Codex Pony\/Kefania publishing tool/);
});


test('pasted Markdown checklists exclude checked items and keep section context', () => {
  const manifest = checklistManifest('# Tasks\n## Mnemonic generation\n- [x] Existing worker\n- [ ] Generate BIP-39 entropy\n- [ ] Derive SEP-5 keys\n## Browser UI\n1. [ ] Add mnemonic selector');
  assert.equal(manifest.tasks.length, 3);
  assert.deepEqual(manifest.tasks.map(task => task.task_id), ['checklist-0001', 'checklist-0002', 'checklist-0003']);
  assert.match(manifest.tasks[0].prompt, /Mnemonic generation\nGenerate BIP-39 entropy/);
  assert.match(manifest.tasks[2].prompt, /Browser UI\nAdd mnemonic selector/);
  assert.deepEqual(normalizeTasks(manifest).map(task => task.status), ['pending', 'pending', 'pending']);
});

test('pasted checklists accept plain lines or bullets and reject empty work', () => {
  assert.equal(checklistManifest('First action\nSecond action').tasks.length, 2);
  assert.equal(checklistManifest('- First action\n* Second action').tasks.length, 2);
  assert.throws(() => checklistManifest('- [x] Already complete'), /No incomplete/);
  assert.throws(() => checklistManifest('   '), /Paste checklist/);
  assert.throws(() => checklistManifest('a'.repeat(100001)), /100,000/);
  assert.throws(() => checklistManifest('a'.repeat(5001)), /5,000/);
  assert.equal(checklistManifest('## Context\n- [ ] Pending\nThis is not a checklist item').tasks.length, 1);
});

test('fresh startup snapshots require explicit dispatcher ownership', () => {
  const s = { url: 'https://chatgpt.com/', fresh: true, known: true, composerReady: true, active: false, queueLength: 0, submissionPending: false, signature: 'fresh', stableSince: Date.now() - 2000, observedAt: Date.now() };
  assert.equal(validSnapshot(s), false);
  assert.equal(validSnapshot(s, Date.now(), true), true);
});

test('three verified jobs in one conversation require a fresh worker chat', () => {
  const { JOBS_PER_CHAT, shouldRotate } = require('../../../js/dispatcher/core.js');
  assert.equal(JOBS_PER_CHAT, 3);
  const worker = { phase: 'merged', url: 'https://chatgpt.com/c/one' };
  const tasks = [
    { id: 'a', status: 'merged', chatUrl: worker.url },
    { id: 'b', status: 'merged', chatUrl: worker.url },
    { id: 'c', status: 'pending', chatUrl: worker.url },
    { id: 'd', status: 'merged', chatUrl: 'https://chatgpt.com/c/other' },
  ];
  assert.equal(shouldRotate(tasks, worker), false);
  tasks[2].status = 'merged';
  assert.equal(shouldRotate(tasks, worker), true);
  assert.equal(shouldRotate(tasks, { ...worker, phase: 'awaiting-merge' }), false);
  assert.equal(shouldRotate(tasks, { ...worker, url: 'https://chatgpt.com/c/new' }), false);
});

test('Project URLs are validated and conversations remain within the intended Project', () => {
  const { HOME, projectURL, isFreshURL, sameFreshURL, matchesConversation, chatURL } = require('../../../js/dispatcher/core.js');
  const id = 'g-p-' + 'a'.repeat(32);
  const home = HOME + 'g/' + id + '-my-project/project';
  const renamed = HOME + 'g/' + id + '-renamed/project';
  const conversation = HOME + 'g/' + id + '/c/thread-1';
  assert.equal(projectURL(home + '/'), home);
  assert.equal(isFreshURL(home), true);
  assert.equal(isFreshURL(conversation), false);
  assert.equal(sameFreshURL(home, renamed), true);
  assert.equal(sameFreshURL(home, HOME), false);
  assert.equal(chatURL(conversation), conversation);
  assert.equal(matchesConversation(conversation, home), true);
  assert.equal(matchesConversation(HOME + 'c/thread-1', home), false);
  assert.equal(matchesConversation(HOME + 'g/g-p-' + 'b'.repeat(32) + '/c/thread-1', home), false);
  for (const bad of [conversation, HOME, home + '?temporary-chat=true', home.replace('chatgpt.com', 'evil.example'), HOME + 'g/g-abc/project']) {
    assert.equal(projectURL(bad), null);
  }
  const now = Date.now();
  const fresh = { url: home, fresh: true, known: true, composerReady: true, active: false, queueLength: 0, submissionPending: false, signature: 'fresh', stableSince: now - 2000, observedAt: now };
  assert.equal(validSnapshot(fresh, now, true), true);
  assert.equal(validSnapshot(fresh, now, false), false);
});
