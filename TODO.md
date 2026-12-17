# TODO

## Browser exception follow-up

The diagnostic and storage-handling changes in f63413112fbf4dd0665839c020ca9eb3f942aa7d address a reproducible session-storage failure and make other exceptions identifiable. The originally reported `[object DOMException]` has not yet been traced to a specific operation.

- [ ] Reload the unpacked extension and refresh ChatGPT; reproduce the reported action and capture the new exception name, message, originating action, and stack.
- [ ] If the reported exception persists, locate and fix its actual call site without hiding unexpected errors. Add a regression test for the exact failure.
- [ ] Verify normal manual research import and automatic disarming on a non-research draft in Chromium and Brave, including blocked session storage, navigation, and extension reload. The in-document fallback intentionally cannot persist across a full page reload.
- [ ] Run the complete browser regression suite and all Node tests (including those requiring jsdom); the targeted tests and 460 dependency-independent existing tests passed locally.
- [ ] Confirm the required regression aggregate is green for the fix: https://github.com/pony-factor/flawless-GPT/actions/runs/49971320584
