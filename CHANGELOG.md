# Changelog

PyPI releases and GitHub source updates are listed separately. Installing from PyPI
does not automatically include newer changes on `main`.

## 0.3.0 — 2026-12-04 (GitHub source)

- Queue up to three follow-ups in the terminal or Web chat while Talos is responding.
- Edit a queued message or choose **Send now** to add it to the current run at its next step.
- Keep typing your next message even when the queue is full.

## 0.2.0 — 2026-12-03 (GitHub source)

- Answer Talos’s questions in the terminal or Web chat. Pick a numbered option or type your own, then continue the same conversation.
- Review actions before tools set up for approval run. Approve once, reject, or give feedback.
- The Web message box has smaller controls. Attachments are in the **+** menu, and the microphone is next to Send.
- Repository Intel in chat: select a GitHub repository, keep it selected for follow-up
  questions, inspect cited file chips, and download a Mermaid diagram.
- One-time token input for private GitHub repository imports.
- CLI `talos repo ask` and `talos repo hld`, with Mermaid and cited Markdown exports.
- Conversation-scoped repository selection and its database migration.
- Clearer SDK, terminal and browser onboarding, with an offline SDK check.
- Public contribution and security guidance, issue forms and a pull request template.

This version is available from the GitHub source release.

## 0.1.0 — 2026-10-12

First published release of the `talos-runtime` Python package.

- Python `TalosAgent` interface and `talos init` project setup.
- Separate optional dependencies for terminal support, PDF reading, branching
  workflows and external tracing.
- SDK installation without Docker, Git or a running browser.
- Source distribution for the local terminal and browser experience, with tools,
  skills, source retrieval and run diagnostics.

The default model uses OpenRouter and requires your own API key. The local terminal
and browser need the source repository and Docker. Windows was the tested development
platform; full first-time Mac/Linux onboarding was not validated for this release.

[PyPI 0.1.0](https://pypi.org/project/talos-runtime/0.1.0/) ·
[Source tag](https://github.com/SamarthKumar3/TalosAI/tree/v0.1.0)
