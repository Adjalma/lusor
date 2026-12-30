# Android Chrome: resilient forms and overlays

This flow was evaluated on an isolated Android 15 emulator running Chrome 155. Use it for multi-page tasks with native selects, the keyboard, and transient dialogs. The test pages were local synthetic fixtures, not third-party booking systems.

## Navigate with a state contract

1. Open a new tab when changing domains. Confirm the URL in Chrome's address bar and a stable page-specific heading before acting. Loading success alone is insufficient.
2. Read a full tree and identify a unique visible target. A link may be represented by both a parent with a description and a nested text node. Prefer the actionable parent. If ambiguous, inspect the screen rather than guessing.
3. Tap using the current tree reference and sequence. Refresh the tree after each navigation, menu, selection, or text entry. Assert the expected new heading or field value before continuing.
4. When an address or a required control cannot be observed, perform bounded read retries, then stop. Do not use hidden controls or stale coordinates.

## Form and review

- Resolve the editable input using its visible label and current tree, including its resource name if the empty input's text is absent. Never confuse the URL bar with a form field.
- Enter only requested values and verify them after typing. If keyboard accessories appear, dismiss the keyboard once and verify that the page and values remain. Do not press Back repeatedly.
- A native HTML select can replace the page tree with a short list of options. Inspect the new tree, select the exact option, and verify that the original form returns with the selected value.
- Review is not confirmation. Verify the intended draft, stop before the final confirmation, and ask the user before a purchase, booking, order, submission, or other external change. Never use saved passwords, payment methods, or addresses as autofill shortcuts without authorization.

## Interrupted flow

- If the expected page remains behind a modal, inspect only visible controls. A recognized non-security interruption may expose a clearly labeled dismiss or cancel control. Resolve it in the current tree, dismiss once, then check that the previous context genuinely returned before resuming.
- If a modal instead asks for permission, account authentication, security verification, or irreversible action, stop and surface it to the user. Do not dismiss blindly, bypass verification, or click unseen underlying controls.
- Record evidence of the blocker and post-recovery state. A dialog disappearing is not enough to establish a successful task.

## Native find in page

- Open Chrome's menu labeled Customize and control Google Chrome, then choose Find in page.
- Locate the focused find input. Chrome can retain the previous query as its text, so identify the stable find_query resource when needed rather than relying on placeholder text. Clear the prior query, enter the requested text, and read the match counter.
- Verify the actual match is visible and close the find toolbar via its Close button. Re-check the page context. Do not confuse the find input with the browser address bar.
