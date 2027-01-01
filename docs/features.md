# Feature guide

Flawless is an unpacked Chromium Manifest V3 extension for ChatGPT and GitHub. It extends the existing web interface rather than replacing ChatGPT or supplying its own model, quota, or account. Open the extension's toolbar popup for quick preferences, or **Full settings** for the standalone settings page.

For initial installation, credentials, and research publishing setup, see the [README](../README.md). For automated multi-chat implementation tasks, see the [chat dispatcher guide](chat-dispatcher.md).

## Monthly chat projects

Enable **ChatGPT → Monthly chat projects** in the popup or full settings to
organize new ordinary conversations into native ChatGPT projects named by the
browser's local calendar month (for example, December 2026).

The homepage, repository dashboard, composer, and native Send interaction are
unchanged. Flawless waits for the first reply to finish, verifies the new
conversation's identity, and assigns it using ChatGPT's same-origin project
interface without redirecting or refreshing the page. The normal conversation
URL is not rewritten by Flawless; ChatGPT may later use its own project URL.
The sidebar may reflect the move on its next native refresh.

Only trusted native Send clicks or Enter submissions from the plain homepage
are eligible. Dispatcher submissions, temporary chats, existing chats, custom
GPTs, explicit project chats, and ambiguous or attachment-only submissions are
left alone. The feature is off by default and does not backfill history.

Projects use default memory. The organizer refuses an ambiguous same-name
project or one whose private/default-memory status cannot be confirmed. Do not
share the monthly projects. Project creation is serialized across tabs; an
unconfirmed creation or assignment is not automatically repeated. ChatGPT's
undocumented project interface may change, in which case Flawless leaves
unconfirmed chats alone and reports errors in the browser console. A new chat
must remain open until the first reply completes for automatic organization.

## Feature overview

The extension:

- shows seven ranked repositories in each account column;
- labels account columns with their GitHub profile display names;
- starts with no accounts configured, so every installation is personal to its
  user;
- loads public repositories for any configured GitHub users or organizations;
- can independently hide the repository search bar or repository total;
- optionally hides the dictation microphone, compacts the new-chat heading (enabled
  by default), or disables ChatGPT Work mode and manual web Search mode;
- wraps long ChatGPT response text, links, and code by default, with a Display
  preference to restore native horizontal overflow;
- shows the conversation Refresh view button by default, with a ChatGPT Display
  switch to hide it without affecting conversation recovery;
- optionally displays one dot per completed minute beside the work-duration cannon instead of its minute counter (ChatGPT settings; off by default);
- strips UTM tracking parameters from links shown by ChatGPT by default;
- can skip ChatGPT's external-site warning and dismiss its history rate-limit
  modal independently;
- hides ChatGPT's usage remaining / credits card by default;
- offers an opt-in, Sweetiebot-style 12px pie for Deep Research; the counter defaults to full research only and can switch to full + lightweight when both quotas are reported. The pie uses a reported limit or an optional user-configured maximum, falling back to an explicitly labeled estimated scale of 25 or 250. Colors inherit Chat bar preferences;
- hides promotional ChatGPT plan-upgrade banners such as the Astra Pro upsell by default, without removing conversation content;
- queues follow-up messages locally while ChatGPT is responding, keeps them editable and reorderable, and sends them FIFO only after the active response fully completes;
- adds columns for any other GitHub accounts the connected tokens can access;
- pins important repositories at the top of their user or organization column;
- searches across every loaded repository, with an optional **+** button to add an `owner/repository` or a GitHub organization login. Organization overrides include every repository visible to the configured GitHub credentials, or public repositories without a connection. Use **Refresh** to update an organization's saved list, or **Remove** to clear that override without changing account columns or individually added repositories; and
- combines recent repository activity with locally tracked opening frequency to
  personalize the order.

## Dashboard

The dashboard appears on the ChatGPT new-chat page. Configure public GitHub accounts, connect GitHub, or add tokens before expecting repository results. Account names, visibility, and ordering are configurable; the grid has controls for accounts per row and accounts per page. Repository pins take precedence over the normal activity ranking.

| Feature | How to use it |
| --- | --- |
| Repository search | Press Alt+R by default, or set your own shortcut. Search the loaded repository index; optionally enable custom repository search to add a repository or an organization to the index. |
| Repository pins | Use Pin on a repository, then reorder or remove pins in settings. |
| Pinned issues & PRs | Add a GitHub issue or pull request URL under Dashboard → Pinned issues & PRs, use its GitHub title or supply a custom label, and reorder it. Up to 24 unique links are supported across both types. These are local shortcuts, not changes to GitHub issues or pull requests. |
| Highlights | Add an HTTP(S) webpage under Dashboard → Highlights. Edit its display title, refresh its preview, reorder it, or remove it. Preview cards use fetched metadata and available artwork, falling back when a site cannot supply a preview. |
| Dashboard colors | Under Personalization in Full settings (Dashboard in the popup), customize light/dark accents and links to repositories, owners, pinned issues and PRs, and search overrides. Enter a six-digit HEX value or use the color picker; restore defaults individually or together. |
| YouTube / Wooten link search | The Dashboard settings expose separate launcher switches. YouTube search is enabled by default; WootenLink reference search is optional. These are distinct from repository search. |
| Bulk merge | The pony artwork button in the dashboard header opens Chat Dispatcher in the current tab. Disable **Show Bulk merge button** to hide only the shortcut. See the [dispatcher guide](chat-dispatcher.md) for the actual task and merge workflow. |

Highlights fetch remote content to construct previews. HTTPS is included in the extension's host permissions; HTTP may need an additional site permission. A missing preview does not imply that a website is unavailable in a normal browser tab. Private repository visibility depends on the configured GitHub credentials.

Use **Enable repository dashboard** in either settings menu to hide the grid, pins, highlights, and footer. **Show repository search bar** remains independent: turn it on for a standalone search bar, or turn both off to omit the widget and its repository startup requests. Changes apply to open tabs without disconnecting GitHub accounts.

Account columns can be hidden or reordered. The repository search field and repository total have independent visibility controls. Custom repository overrides are opt-in and are verified against GitHub before saving; they do not change the normal account rankings. Private repositories have a visibility indicator. Unpinned ranking weights recent GitHub activity (60%), dashboard opening frequency (27%), and recency of dashboard use (13%); local usage history stays in the browser. See [ranking and pins](../README.md#ranking) for more details.

**Open clipboard URL** opens recognized web or local `file:///` URLs in the current tab; otherwise, it searches the clipboard text using the browser's default search engine. Local files require the browser's Allow access to file URLs permission. The extension does not upload those files.

Implementation: [dashboard scripts](../js/dashboard/), [dashboard styles](../css/dashboard/), [settings](../js/settings/).

## Accounts and personalization

Use the GitHub settings to configure public accounts, fine-grained tokens, or Connect GitHub through the Flawless Pony GitHub App. Accounts and token entries can be reordered or removed; the browser vault encrypts token values and retains them across normal extension reloads. See [GitHub App login](../README.md#github-app-login), [token storage](../README.md#token-storage), and [updating an unpacked installation](../README.md#updating-an-unpacked-installation) for setup and security boundaries.

In Full settings, Personalization contains **Web commit guidance**, which synchronizes with the signed-in ChatGPT account's Custom Instructions while a ChatGPT tab is open. The existing account instructions take precedence on first sync; later edits synchronize in either direction. This does not alter local Git configuration or commit signing. See [web commit personalization](../README.md#web-commit-personalization). Personalization also contains Chat bar colors and Dashboard colors; the color settings are local and update open pages.

## Composer and conversation

- **Fresh-chat drafts:** on supported new-chat and Project routes, Flawless clears unintended restored text during startup, while protecting deliberate edits, prefilled prompts, attachments, and existing conversations.
- **Auto-focus composer:** focuses the input when the supported chat layout is ready. Turn it off if it conflicts with your navigation habits.
- **Preserve scroll position on send:** opt in to keeping your reading position when submitting rather than automatically following the new turn.
- **Composer placeholder and colors:** customize the empty input text and individual color roles, including a separate input outline, in ChatGPT settings. Unset color overrides follow the native theme.
- **Clipboard send:** where enabled, the clipboard prompt action sends or queues clipboard text, rather than opening it as a URL. The separate clipboard URL action opens recognized URLs or runs a browser search. Inspect clipboard contents before invoking either action.
- **Share and send PR request:** in an idle, saved ChatGPT conversation, click the green pull-request icon in the composer. Type a plain-text draft to specify the request, or leave the composer empty to use the conversation as the request. Confirm with **Share and send**, or enable **Ludicrous Mode** in Interaction settings to skip Flawless's confirmation and immediately begin public sharing when you click the PR button. ChatGPT may copy the public link immediately or show a native dialog where you click **Copy link**. Flawless validates the copied snapshot URL, adds bundled Kefania drafting rules, and sends the request through the normal composer. The requested PR opener is `starlight-pony`, with `cc author @JFWooten4` and a single Web link in the original expandable Source footer. Anyone holding the public share link may view the snapshot. It covers the conversation before the request is sent; manually update the share afterward if desired. No background runner or automatic retry is used. Start a saved conversation first; busy chats, queued messages, and drafts with attachments, selected context, or app mentions are not supported. If sharing or submission cannot be confirmed, check the draft and conversation before retrying.
- **File drop:** dropping files on the supported chat interface passes them to ChatGPT's own upload input. Check that attachment chips appear before sending; Flawless reports an unconfirmed attachment instead of assuming upload succeeded.
- **Queue:** queue text during an active response; edit, reorder, or remove pending messages and set the maximum queue height. Queue entries persist per conversation. The visibility setting for the queue button is separate from the queue's lifecycle. A queued send waits for stable completion rather than merely detecting a quiet page.
- **Temporary Chat:** the inline toolbar button invokes ChatGPT's own mode on the new-chat page; it does not convert an existing conversation or change ChatGPT's retention rules.
- **Reasoning controls:** the configurable Standard or High reasoning policy and one-shot Extra High send use the native model and effort controls where supported. The policy recognizes available GPT versions rather than relying on a fixed model name. The extension cannot grant access to a model or reasoning level not offered by ChatGPT.

### Display and interaction preferences

Use the ChatGPT settings to configure the following independently. Hiding a control is not the same as disabling a server feature.

| Preference | Effect |
| --- | --- |
| Wrap long responses | Wraps long text, links, and code rather than scrolling horizontally. |
| Compact new-chat header | Hides the welcome heading and reclaims space. |
| Hide new-chat composer bar | Hides the dashboard input bar without deleting the draft or hiding existing conversation composers. |
| Hide microphone and voice buttons | Hides dictation and Start Voice controls. |
| Block voice popups | Hides recognized voice-mode promotional prompts. |
| Disable Work mode | Prevents selecting Work and returns an available Work selector to Chat. |
| Disable manual web browsing mode | Hides and blocks manual Search selection, not automatic search or network access. |
| Hide Share label | Removes the text label, not the sharing action. |
| Hide model and thinking controls | Hides the controls without disabling automatic High selection. |
| Hide in-chat dates and times | Hides message date and time labels, not sidebar creation ages. |
| Show work duration as dots | Replaces the numeric minute display beside the cannon with one dot per completed minute; the exact duration remains available on hover. |
| Hide banners above the chat input | Hides recognized notice banners above the composer. |
| Hide new-chat suggestions | Hides suggested actions such as Create an image and Search the web. |
| Hide usage remaining card | Hides the usage popup, including its reset and credit details. |
| Hide upgrade promotions | Hides subscription upsells without hiding messages or plan controls. |
| Hide scheduled-task recommendations | Hides recommendation cards on the Scheduled page, not actual tasks. |
| Hide conversation feedback prompt | Hides the conversation helpfulness prompt. |
| Hide “ChatGPT can make mistakes” notice | Hides the disclaimer below the composer. |
| Hide Cookie preferences link | Hides the footer link. |
| Block ChatGPT desktop notifications | Blocks all website notifications from chatgpt.com, including response completion alerts. Turning it off restores the prior browser preference; it does not control the native app. |
| Dismiss history rate-limit modal | Hides the known history modal and restores scrolling; server rate limits still apply. |

Chat bar colors independently cover the background, border, input outline, focus ring, text, caret, placeholder, selection, toolbar, send/stop buttons, and attachments. Reset individual choices or restore the native theme. See [chat bar colors](../README.md#chat-bar-colors).

### Navigation and recovery

Chat history entries show compact creation ages (for example, `2d` or `2mo`); chats less than a day old show a 🆕 icon. Hover to see the absolute date. Flawless also adds its mascot to supported new-chat navigation controls and styles recognized loading and conversation-error states.

The optional visibility switch for **Refresh view** controls the bottom-left in-place refresh button (shown by default), not automatic recovery. Refresh requests avoid active responses and are spaced at least 30 seconds apart. Automatic missing-answer recovery makes at most three saved-conversation reads per group of broken turns, skips hidden or offline tabs, and honors server cooldowns. It cannot bypass server rate limits. See the [README recovery notes](../README.md#updating-an-unpacked-installation) for details.

### Chat dispatcher

Open Chat Dispatcher from ChatGPT settings or the dashboard Bulk merge shortcut. The optional Project URL selects the destination for new worker pools and replacement chats; existing pools keep their original destination. The dispatcher reuses ten chats and advances slots only after the required verified completion and merge checks. See the [chat dispatcher guide](chat-dispatcher.md) for task imports, Start/Pause, and safety checks.

## Links, copying and previews

Use the Links and Copy & formatting preferences independently. Copied-text formatting can strip bold formatting, normalize quotes, and convert italic markers to underscores. UTM cleanup removes tracking query parameters while retaining other parameters and fragments.

External links can open in a new tab or via an adjacent split-view button. Browser-native split view is preferred when available; the embedded fallback depends on the destination allowing framing. GitHub's API-backed fallback is read-only and requires appropriate credentials for private content. Source-image recovery and conversation recovery cannot bypass expired credentials, access controls, or server limits.

**Skip external-site warning** can confirm ChatGPT's recognized external-site dialog automatically. The beside-chat button is independent of normal link clicks; select the left or right side in settings. The GitHub fallback supports repositories, files, directories, branches, tags, issues, pull requests and diffs, commits, releases, workflow runs, and Discussions where credentials permit. Use its Back/Forward, parent-directory, Copy link, or Open in new tab actions as needed. See [GitHub sidebar browsing](../README.md#browsing-github-pages-inside-the-sidebar).

Flawless also attempts to recover unavailable source images and resolve supported citation destinations; it cannot override expired links or access restrictions. If a link preview fails, use the ordinary browser navigation action. Hiding external-link arrows affects presentation, not the existence of the underlying links.

## Research and launchers

The homepage research telescope selects Deep Research in the current composer and opens a separate Spellcheck Only chat without submitting the original draft. The writing-block telescope has an independent visibility setting. The prompt-review setting controls the Deep Research spellcheck workflow; review its result and use the offered Go action when ready. Attachments and unsupported composer layouts may prevent prompt review.

The allowance tracker reads ChatGPT's observed quota. Homepage and research-composer visibility, counts, reset countdowns and optional pies are independently configurable. Estimated scales are not actual account limits. For a completed report, the optional native research publisher imports Markdown to a locally linked Git repository; see the [publisher setup](../README.md#deep-research-publisher) before enabling it.

The optional Spellcheck Only launcher appears beside the new-chat composer. Its custom image setting accepts PNG, JPEG, WebP, or GIF files up to 1 MB and supports restoring the default artwork. Custom images stay in local browser storage, are not uploaded or synced, and survive ordinary updates.

The optional 2048 launcher opens a local game from the dashboard footer, with keyboard controls, score, undo, and restart. Neither launcher is needed for the GitHub dashboard.

## Troubleshooting

| Symptom | First checks |
| --- | --- |
| Dashboard is empty | Configure accounts or credentials, verify repository access, and refresh the page. |
| A settings page stopped responding after an update | Close and reopen it from the extension toolbar; reload the existing unpacked installation rather than removing it. |
| A chat feature is absent | Check its setting, the current route, and whether the native ChatGPT control is present. |
| A queued message is waiting | Check for ongoing generation and pending conversation state; do not manually resend without checking the queue. |
| A conversation fails to load | Use Refresh view when available, honor the server cooldown, and avoid repeated refreshes. |
| Report publishing fails | Check the linked repository, native host registration, Git access and destination branch; retry only after reviewing the displayed error. |

Flawless uses the native browser profile and existing ChatGPT UI. Browser differences, ChatGPT layout changes, site permissions, and network failures can affect features independently. Report reproducible failures with the browser/version, extension version, route, feature preference, and sanitized error details; never include tokens or private chat contents.

## GitHub page enhancements

Flawless hides the empty About placeholder (“No description, website, or topics provided.”) on supported repository pages, without altering repository metadata or populated About sections.

### GitHub profile shortcut

In the **GitHub** settings tab, enable **Show profile avatar beside GitHub logo** (off by default). On github.com, the signed-in account’s avatar appears immediately to the left of the original logo and links to that account’s public profile in the current tab. The shortcut follows GitHub’s active web session, not configured dashboard tokens or account columns. The native logo remains unchanged; the shortcut is omitted when signed out or when the header cannot be recognized. Changing the preference updates open GitHub tabs.
