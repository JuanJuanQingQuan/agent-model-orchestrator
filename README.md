# agent-model-orchestrator

English | [简体中文](README.zh-CN.md)

Zero-runtime-dependency **Node.js + TypeScript** installer for **Claude Code** and **Codex** multi-model subagent orchestration. Specify your own models and effort tiers at install time to generate all 5 role definitions (`scout`, `worker`, `reviewer`, `reviewer-logic`, `writer`) and, for Claude Code, install and register a deterministic `PreToolUse` guard hook (`agent-guard.mjs`).

Companion to [dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator) (which provides runtime same-trajectory switching for DeepSeek Harness).

## How It Works

### 1. Non-Invasive Hook & Role Architecture

Unlike rule-template scripts that rewrite your `CLAUDE.md` or `AGENTS.md`, `agent-model-orchestrator` separates **policy injection**, **hard guardrails**, and **role execution** using each CLI's native hooks and subagent files:

```mermaid
flowchart TB
    U["User Prompt"] --> SS["SessionStart Hook<br/>agent-context.mjs"]
    SS -. "static additionalContext<br/>(CLAUDE.md / AGENTS.md untouched)" .-> M["Main Session<br/>(Coupled / Short Tasks Inline)"]

    M --> |"Claude Code: Agent"| G["PreToolUse Hook<br/>agent-guard.mjs"]
    G --> |"deny: banned / missing args / blind scan"| M
    G --> |"allow"| CR["~/.claude/agents/*.md<br/>(scout, worker, reviewer,<br/>reviewer-logic, writer)"]

    M --> |"Codex: spawn_agent"| XR["~/.codex/agents/*.toml<br/>(read-only sandbox on<br/>scout / reviewer / reviewer-logic)"]

    M -. "same-model full history" .-> F["fork (Claude Code)"]
    CR --> |"5-item brief + file:line / diff pointers"| R["Verified Evidence<br/>(Files, Diffs, Command Output)"]
    XR --> |"5-item brief + file:line / diff pointers"| R
    R --> M
```

- **Static `SessionStart` injection**: Emits the exact same `additionalContext` on `startup`, `resume`, `clear`, `compact`, and `fork` — zero per-turn token waste, prefix-cache friendly, and completely removable on `--uninstall`.
- **Deterministic `PreToolUse` gate (Claude Code)**: Blocks banned models/pairs, missing explicit `model`/`effort` on generic calls, under-specified `worker` briefs, and blind full-repo `reviewer` scans before tokens are spent.
- **OS-level read-only boundary (Codex)**: `scout`, `reviewer`, and `reviewer-logic` emit `sandbox_mode = "read-only"` directly in TOML.
- **Pointer-first handoffs**: Model-switched subagents start with a fresh window, so the parent sends target paths/diffs and a 5-item brief instead of dumping chat history, and requires real files/diffs/command output back.

### 2. When to Dispatch (and When Not To)

Splitting every tiny task across subagents burns cold-start prefill without real gain. Use this decision path to decide whether work stays inline or gets delegated:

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

- **Keep it inline** for single-file tweaks, tightly coupled debugging, or tasks where the main session already runs on a fast executor-tier model.
- **Use `fork`** (Claude Code) when you want background/parallel execution on the *same* model while inheriting the full conversation and prompt cache.
- **Pick a specialized role** only when isolation, parallelism across disjoint write sets, or an independent strong-model review pays for the cold start.

## Requirements

- Node.js `>= 20`
- Zero runtime npm dependencies (`typescript` and `@types/node` are dev-only)

## What Gets Installed

- **5 focused roles** (rendered with your chosen `<model>:<effort>`):
  - `scout` — read-only reconnaissance, logs, configs, and call-chain lookup (~12-call cap)
  - `worker` — scoped edits & unit tests with stop-on-2-failures and verbatim diff/error return contract
  - `reviewer` — read-only cross-file contract, config fallback, and persistence compatibility review
  - `reviewer-logic` — read-only logic, concurrency, error-handling, security, and `/tmp` repro review
  - `writer` — technical reports and docs (never edits business source code)
- **Claude Code `PreToolUse` hook (`~/.claude/hooks/agent-guard.mjs`)**:
  - Compiled as a standalone ESM file (no `package.json` required under `~/.claude/hooks/`);
  - Blocks optional banned models / `model:effort` pairs configured via `--ban-model` / `--ban-pair`;
  - Requires explicit `model` and `effort` on generic / unnamed `Agent` calls (skips custom agents and `fork`);
  - Requires `worker` prompts to include target file pointers and verification hints;
  - Requires `reviewer` / `reviewer-logic` prompts to include exact file or `diff` pointers (no blind full-repo scans);
  - Fails open on malformed input and preserves existing user hooks on install/uninstall.
- **Non-invasive `SessionStart` context hook (`hooks/agent-context.mjs`)**:
  - Emits static `hookSpecificOutput.additionalContext` on `startup | resume | clear | compact | fork` for both Claude Code (`settings.json`) and Codex (`hooks.json`) without modifying `CLAUDE.md` or `AGENTS.md`;
  - Pass `--no-context-hook` if you already maintain custom orchestration rules in your own instruction file;
  - On Codex, the installer never fabricates `[hooks.state] trusted_hash` — approve the new hook once inside Codex.
- **Read-only sandboxing on Codex**: `scout`, `reviewer`, and `reviewer-logic` automatically emit `sandbox_mode = "read-only"`.
- **Optional rule snippet**: [rules/snippet.md](rules/snippet.md) (manual reference only; never auto-applied).

## Let Your Agent Install It

Paste this prompt into Claude Code or Codex:

```text
Read https://github.com/JuanJuanQingQuan/agent-model-orchestrator/blob/main/AGENT_INSTALL.md, inspect my local Claude Code / Codex config and available models, propose a role mapping for my confirmation, then build, install, and verify it without overwriting my existing hooks or rules.
```

See the full playbook in [AGENT_INSTALL.md](AGENT_INSTALL.md).

## Quick Start

```bash
npm install
npm run build
```

### Claude Code

```bash
node dist/cli.js --target claude \
  --scout haiku:medium \
  --worker haiku:high \
  --reviewer opus:high \
  --reviewer-logic opus:high \
  --writer sonnet:high \
  --ban-model deprecated-alias \
  --ban-pair opus:low
```

### Codex

```bash
node dist/cli.js --target codex \
  --scout <fast-model>:medium \
  --worker <fast-model>:high \
  --reviewer <strong-model>:high \
  --reviewer-logic <strong-model>:high \
  --writer <balanced-model>:high
```

Or use `--default-codex-model <model>` for any role you don't override individually. Ensure `[features] multi_agent = true` is enabled in `~/.codex/config.toml`.

### Both Targets, Preview, and Uninstall

```bash
node dist/cli.js --target all --default-codex-model <model> --dry-run
node dist/cli.js --target claude --uninstall
node dist/cli.js --target codex --uninstall
```

## Development & Tests

```bash
npm run typecheck
npm test
```

## License

MIT
