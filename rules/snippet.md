# Multi-Model Subagent Rules (Optional Snippet)

- Keep short tasks and tightly-coupled edits directly in the main session.
- For same-model background work needing full history, prefer `fork` (where supported).
- When dispatching a model-switched subagent (`scout` / `worker` / `reviewer` / `reviewer-logic` / `writer`):
  - Pass the custom role directly without overriding `model` or `effort`, and hand off early once target files and scope are clear (do not pre-solve or duplicate the full review/implementation inline first).
  - Pack 5 items for `worker`: target files, key code/contract snippets, exact verification command, scope bounds, and stop conditions (`Re-plan if`).
  - Pick 1 best-fit reviewer by default (`reviewer` for contracts/config/compat; `reviewer-logic` for logic/concurrency/security/repro) with exact `file:line` or `git diff` pointers — no full-repo blind scans.
  - Reuse the same subagent via follow-up messaging (`SendMessage` / `send_input`) instead of cold-starting a new one.
- Never trust bare "done" replies: require changed files, key diffs, and verbatim command outputs/error lines.
