# Multi-Model Subagent Rules (Optional Snippet)

- Keep short tasks and tightly-coupled edits directly in the main session.
- For same-model background work needing full history, prefer `fork` (where supported).
- When dispatching a model-switched subagent:
  - Pack 5 items for `worker`: target files, key code/contract snippets, exact verification command, scope bounds, and stop conditions (`Re-plan if`).
  - Pass pointers (`file:line` / `git diff <file>`) instead of pasting long logs or full files.
  - Reuse the same subagent via follow-up messaging (`SendMessage` / `send_input`) instead of cold-starting a new one.
- Never trust bare "done" replies: require changed files, key diffs, and verbatim command outputs/error lines.
