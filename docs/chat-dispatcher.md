# Chat dispatcher

Open the pony artwork button at the upper right of the Flawless repository dashboard (**Bulk merge**), or use **ChatGPT → Open chat dispatcher** from the Flawless popup or full settings. The dispatcher is part of Flawless and uses its existing GitHub connection. It does not need a separate extension, native app, terminal process, API key, or running Codex session.

## Optional Project destination

In Flawless settings or the popup, directly below **Show Bulk merge button**, paste the URL of an existing ChatGPT Project (ending in `/project`). Leave the field empty for ordinary ChatGPT chats. A new pool saves that destination for its configured worker tabs and subsequent rotations; changing the global setting does not move existing chats or change a running pool. Detach a paused pool and start a new one to apply a different destination. The dashboard shows the pool destination. If ChatGPT navigates a worker outside the expected Project, the slot stops for review rather than silently sending in an ordinary chat.

## Start or resume

1. Enter the target GitHub repository as `owner/repository`. While paused, either **paste checklist items** into the dashboard and select **Import incomplete items**, or import a JSON task manifest. The Studio manifest format remains supported; previously submitted tasks stay excluded from new assignments. A pasted Markdown checklist accepts `- [ ]` and `- [x]` entries, numbered checkboxes, ordinary bullet lists, and one task per line. Completed `[x]` items are skipped; Markdown headings are copied into each task as section context.
2. Press **Start**. On the first start, the dispatcher opens the configured number of fresh ChatGPT tabs (ten by default). It reuses those chats for later tasks after verified merges. Resuming an existing pool keeps its current chats. Every slot works independently: a busy chat stays untouched, while a completed chat can move to its next task after merge verification.

The dashboard displays the full artwork once GitHub has verified every task's merge. Once all tasks and outstanding worker assignments are verified, the session automatically pauses and disconnects its worker observers. Pausing also cancels pending observer wakes without closing chats or interrupting their work; Start enables observation again. Ordinary chats do not observe dispatcher mutations.

Under **Other dispatcher sessions**, select a saved session to switch to it in the current tab. **Open another dispatcher** still opens a new tab. Use the trash icon on the right of a paused session to remove its saved tasks and activity. Confirm the deletion when prompted. Running sessions must be paused first. Worker tabs, ChatGPT conversations, and other sessions are left untouched. Export a session before deleting it if you need its history.
**Pause** immediately prevents further submissions. Browser startup and extension updates leave the dispatcher paused. Closing the dashboard does not stop a running dispatcher; its extension worker and periodic alarm continue in the background.


The pasted checklist is **not** sent immediately. Import replaces the currently unassigned task list and Start controls dispatch. Each unchecked line becomes a separate implementation task and proposed PR. For changes with dependencies or shared files, consolidate related checklist lines into a focused task before importing; multiple slots can otherwise start concurrently. Input is preserved if validation or import fails. The JSON manifest import continues to work unchanged.

## When a slot advances

The dispatcher requires all of the following:

- The latest assistant reply is complete and unchanged for at least 1.5 seconds.
- No Stop, thinking, streaming, pending submission, existing queue entry, attachment, or selected context is present. Text drafts are protected by default; the paused-only **Replace existing text drafts** option permits replacing them with the dispatch prompt.
- The current task has a `MERGE_CONFIRMED` line naming its task ID, PR URL, and full merge commit SHA.
- GitHub independently reports that same repository, PR number, merged state, and merge SHA.

An open PR, a closed-unmerged PR, or passing CI alone does not count as completion. Earlier tasks associated with the adopted chat in the imported manifest must also have verified merge confirmations. Already implemented tasks can cite the existing merged PR rather than create an empty one.

New prompts request a focused PR, the needed CI checks, and squash merge after completion. They leave automatic branch deletion and checkout cleanup to the existing workflow. The dispatcher verifies merges; the implementation chats perform the authorized repository changes and PR operations.

Task prompts and merge follow-ups ask workers to use the user's authorized GitHub account for branch commits and credit Flawless Pony in the trailer. The Sweetiebot squash format uses the PR title and number, summaries of substantive commits in order, and a block of contributor trailers separated by ten underscores. A native GitHub squash credits the PR opener as Git author. If the opener differs from the verified human author of the source commits, the squash credits that human in a `Co-authored-by` trailer. Workers submit the headline and body explicitly and verify the resulting commit before reporting completion.

## GitHub comment policy

Bulk-merge task prompts and merge follow-ups tell ChatGPT to keep routine CI polling, workflow progress, branch synchronization, merge readiness, and repeated status checks in the ChatGPT conversation—not GitHub PR comments. Publish a PR comment only for a substantive implementation decision, a meaningful code change requiring explanation, an unresolved actionable review finding, or information other contributors need. Before commenting, review the existing PR discussion, consolidate related points, and do not repeat findings already documented.

The optional **Prefer Codex Pony** setting asks implementation chats to use their configured Codex Pony/Kefania publishing tool. It cannot change a chat's GitHub credentials or guarantee the author identity. If that tool is unavailable, the prompt permits the authorized GitHub workflow and asks the chat to report the identity it used.

An idle chat without verified confirmation receives a follow-up asking it to finish its existing task. If it remains unfinished, the dispatcher retries in the same conversation after persisted exponential backoff: one minute, two minutes, four minutes, and so on, capped at 30 minutes between sends. Existing one-shot reminders become eligible again after upgrading. The fallback alarm checks for elapsed deadlines even without new chat activity. The dispatcher verifies merge proofs on every eligible idle observation, including during backoff, and clears retry state when a task completes or a new assignment begins. No new checklist task is assigned until all outstanding merges are verified. Retries respect Pause, protected drafts, busy chats, and uncertain submission reservations; an unconfirmed send is never automatically replayed.

Both initial and recovery prompts instruct workers to inspect existing remote state, use authorized GitHub connector operations when local DNS or clone access fails, try authorized alternate access to the approved branch-name catalog, and preserve existing PRs while checks are pending. Persistent failures are reported in the conversation; no new task is opened to work around an unverified merge.

## Merge outcome states

Workers report an exact scoped status line when a merge remains unfinished: `MERGE_BLOCKED <task-id> https://github.com/<owner>/<repo> <reason-code> | <explanation>`. Only the latest stable reply and outstanding task IDs in the assigned repository are accepted. Pending or failed CI, conflicts, network errors, rate limits, and equivalent open PRs continue with automatic backoff and their specific reason in the worker card.

An unverified duplicate, a proposed no-op (`not-needed`), authorization or attribution problems, and unresolved capability blockers pause only the affected slot in merge review. The dashboard displays the task and reason. **Retry existing task** authorizes one continuation, still subject to the normal idle, draft, pause, and submission guards. A new verified merge proof is accepted even while reviewing. Other workers continue independently.

A duplicate task whose existing merged PR is verified needs no new PR: the usual `MERGE_CONFIRMED` line releases it. An unsupported duplicate claim or a recommendation not to implement does not become a merge or automatically skip the task. Never create empty commits or invent proof merely to advance the queue.

## Browser window destination

The first Start pins new workers to the dashboard's browser window. Expanding the pool or rotating chats opens inactive tabs in that same window, even when a different window is focused or the dashboard is opened elsewhere. Existing pools without a pin use the earliest surviving worker whose conversation identity matches; adopted pools use the first selected worker's window. Existing tabs are not moved. If the window closes or the browser session changes, dispatch pauses rather than opening tabs in an unrelated window. Open the dashboard in the intended window and select **Use this window for new workers**, then resume. Existing assignments and uncertain reservations remain intact; interrupted tab creation still requires review.

## Worker concurrency

Each session has a **Concurrent worker tabs** slider from one to twenty, with ten as the default for new and existing sessions. Pause before adjusting it, then press Start. Increasing the target opens only the missing tabs in the original pool destination. Decreasing it stops new assignments while the pool exceeds the target; running tasks and unresolved reservations stay protected until their workers can retire. Eligible idle or verified workers are detached, not closed, and their task history is retained. The dashboard shows both the actual and target counts during reduction. Close detached tabs manually if you want to reclaim their browser memory.

## Checklist storage

Checklist records and worker/session metadata are persisted separately. Existing sessions migrate automatically on their next write; imported prompts, task progress, and verified merges remain intact. Routine worker observations do not rewrite the checklist, and unchanged observations do not write storage at all. Task changes and their worker reservations are persisted together before dispatch or advancement. Session exports still include the full task list.

Wake events and fallback alarms share one pending tick per session, in addition to any executing tick. A burst of wakes requests only one trailing check of the latest state, while explicit dashboard commands retain their individual FIFO entries. Wake routing is also batched; unrelated tabs and paused sessions do not schedule work. Settled session queues and durable pause bookkeeping are released automatically. Disabled observers release their cached conversation signature when no submission needs it; expired prepared drafts retain their review nonce but release the cached prompt and DOM reference. Hourly maintenance removes only leftover storage records belonging to explicitly deleted sessions, keeping deletion guards and every saved session intact.

## Interruption protection

The content adapter reuses Flawless's composer selection, native Send lookup, and read-only lifecycle snapshot when available. It also retains its independent DOM checks for already-open tabs. It never invokes the queue, clipboard sender, Stop, Interrupt, or Steer actions.

Each send first reserves a particular tab, conversation, reply, and prompt. It checks completion before writing and again immediately before clicking the genuine native Send node. Activity resuming, a route change, a changed draft, or Send becoming Stop aborts the operation. Unsent text is preserved for review.

Reservations are saved before changing the composer. A crash or an unconfirmed submission blocks that slot instead of retrying a potentially successful send. In Work layouts that omit user prompts, each reply echoes a unique dispatch receipt before the slot is bound. An uncertain task can also recover automatically from its exact GitHub-verified merge proof, without replaying the prompt. While paused, review the chat and select the matching confirmation action in its card. Existing drafts are never erased by default.

To reuse a ChatGPT window with pre-filled text, pause that dispatcher and enable **Replace existing text drafts in worker ChatGPT windows**. This is an opt-in setting scoped to that dispatcher session, and the next permitted task or merge follow-up replaces the text rather than appending it. The original text is intentionally discarded, so copy anything you want to keep before enabling the option. Attachments, quoted or selected context, queued messages, active replies, and uncertain submissions remain protected. Draft replacement does not allow closing a drafted tab during chat rotation; if a submission is interrupted, the new unsent prompt remains available for review. Disable the setting while paused to restore the default behavior.

## Importing earlier Studio task manifests

The dispatcher is fully integrated into Flawless; the former standalone Brave extension, macOS launcher, and localhost GitHub verifier have been retired. No separate process, companion service, or local GitHub CLI is needed for dispatcher operation.

If the separate Studio extension is still installed on your computer, disable it to prevent two dispatchers from controlling the same chats. Flawless uses separate storage and its existing GitHub connection, so it does not import the other extension's local session state automatically. Unavailable GitHub access blocks merge verification and task advancement.

## Tests

Install the development-only DOM fixture dependency with `npm install --no-save --package-lock=false jsdom@26.1.0`, then run `node --test tests/unit/dispatcher/chat-dispatcher-*.cjs tests/unit/composer/message-queue.cjs tests/unit/settings/settings-markup.cjs`.

The regression workflow installs the same fixture dependency and includes dispatcher tests in the existing required unit-test step.
