# Subagent Orchestration Design

English | [简体中文](DESIGN.zh-CN.md)

## Why Separate Contexts Need Explicit Protocols

Unlike same-trajectory harnesses (such as [dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator)), **Claude Code** and **Codex** run each model-switched subagent in an **isolated context window**. That changes the engineering trade-offs:

- **Advantage**: High-volume logs, search dumps, and failed probes stay out of the main thread, and 2+ independent subtasks can run in parallel with disjoint write sets.
- **Cost**: Every model-switched subagent starts cold (extra prefill) and does **not** see the parent's conversation unless you pass what matters. Relying on prose reminders alone drifts over time, while rewriting `CLAUDE.md` or `AGENTS.md` mixes installer state with user preferences.

`agent-model-orchestrator` solves this with three clean boundaries:
1. **Non-invasive `SessionStart` injection (`agent-context.mjs`)** — supplies static role/routing guidance without editing `CLAUDE.md` or `AGENTS.md`.
2. **Deterministic `PreToolUse` guard (`agent-guard.mjs`, Claude Code)** & **read-only TOML sandbox (`sandbox_mode = "read-only"`, Codex)** — enforces constraints at the runtime boundary rather than hoping the model remembers.
3. **Structured, pointer-first handoffs** — passes `file:line` / `git diff` pointers and a 5-item brief so fresh windows stay lean and verifiable.

---

## Dispatch Decision Model

Splitting every tiny task across subagents burns cold-start prefill without real gain. Use this decision path to decide whether work stays inline, forks the current window, or delegates to a specialized role:

```mermaid
flowchart LR
    T["Incoming Subtask"] --> Q{"Coupled or short?"}
    Q --> |"Yes"| Main["Keep in Main Session"]
    Q --> |"No"| K{"Need same model<br/>+ full history?"}
    K --> |"Yes (Claude)"| Fork["subagent_type: fork"]
    K --> |"No"| Kind{"Work type"}
    Kind --> |"High-volume read-only scan"| Scout["scout (read-only)"]
    Kind --> |"Disjoint edits + tests"| Worker["worker (file + verify)"]
    Kind --> |"Contracts / logic / security diff"| Rev["reviewer / reviewer-logic<br/>(read-only)"]
    Kind --> |"Docs / reports only"| Writer["writer"]
```

- **Keep it inline** for single-file tweaks, tightly coupled debugging, or tasks where the main session already runs on a fast executor-tier model (e.g., no benefit in delegating a small script from a fast model to itself).
- **Use `fork` (Claude Code)** when you want parallel/background work on the **same model** while inheriting the full conversation and prompt cache byte-for-byte.
- **Pick a specialized role** only when context isolation, parallel disjoint edits, or an independent strong-model review justifies the cold start.

---

## Context-Passing & Verification Principles

| Scenario | Mechanism | What Gets Passed |
| --- | --- | --- |
| **Same model, needs full history** (Claude Code) | `subagent_type: "fork"` | Full parent history & prompt cache automatically (locked to same model) |
| **Codex history inheritance vs isolation** | `fork_turns: "all"` (default) / `"none"` | `"all"` inherits parent history even when switching to the role's model (pays one cold-start prefill; use for targeted `reviewer`/continuation); `"none"` starts isolated (use for noisy `scout` or independent `worker` tasks) |
| **Fresh window model switch** | Empty window + 5-item brief | Target files, key snippets/contracts, exact verification command, allowed scope, stop/re-plan conditions + `file:line` / `git diff` pointers |
| **Follow-up on same task** | `SendMessage` (Claude) / `send_input` (Codex) | Reuse the existing subagent window and cache instead of spawning fresh |

- **Why fail-open hooks?** `agent-guard.mjs` and `agent-context.mjs` fail open on malformed JSON so a broken payload never locks out unrelated user work.
- **Why `--no-context-hook`?** Users who already maintain curated orchestration rules in `CLAUDE.md` or `AGENTS.md` can opt out of `SessionStart` injection to avoid duplicate instructions.
- **Why never fabricate Codex `trusted_hash`?** Codex tracks hook trust inside `config.toml`; the installer writes `~/.codex/hooks.json` only and leaves trust approval to the user inside Codex.
- **Why verbatim evidence?** Subagents must return exact changed paths, key diffs, and command outputs/errors — never bare "done" claims.
