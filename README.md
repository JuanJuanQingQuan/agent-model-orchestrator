# agent-model-orchestrator

English | [简体中文](README.zh-CN.md)

Zero-runtime-dependency **Node.js + TypeScript** installer for **Claude Code** and **Codex** multi-model subagent orchestration. Specify your own models and effort tiers at install time to generate all 5 role definitions (`scout`, `worker`, `reviewer`, `reviewer-logic`, `writer`) and, for Claude Code, install and register a deterministic `PreToolUse` guard hook (`agent-guard.mjs`).

Companion to [dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator) (which provides runtime same-trajectory switching for DeepSeek Harness).

## Hook & Execution Flow

Instead of rewriting `CLAUDE.md` or `AGENTS.md`, `agent-model-orchestrator` wires static policy injection, hard dispatch guardrails, and role files through each CLI's native hooks:

```mermaid
flowchart TB
    U["User Prompt"] --> SS["SessionStart Hook<br/>agent-context.mjs"]
    SS -. "static additionalContext<br/>(CLAUDE.md / AGENTS.md untouched)" .-> M["Main Session<br/>(Coupled / Short Tasks Inline)"]

    M --> |"Claude Code: Agent"| G["PreToolUse Hook<br/>agent-guard.mjs"]
    G --> |"deny: banned / missing args / blind scan"| M
    G --> |"allow"| CR["~/.claude/agents/*.md<br/>(scout, worker, reviewer,<br/>reviewer-logic, writer)"]

    M --> |"Codex: spawn_agent"| GX["PreToolUse Hook<br/>agent-guard.mjs"]
    GX --> |"deny: banned / missing args / blind scan"| M
    GX --> |"allow"| XR["~/.codex/agents/*.toml<br/>(read-only sandbox on<br/>scout / reviewer / reviewer-logic)"]

    M -. "Claude: fork (same model)<br/>Codex: fork_turns='all' (can switch model)" .-> F["History Inheritance"]
    CR --> |"5-item brief + file:line / diff pointers"| R["Verified Evidence<br/>(Files, Diffs, Command Output)"]
    XR --> |"5-item brief + file:line / diff pointers"| R
    R --> M
```

- **`SessionStart` (`agent-context.mjs`)**: Runs once on `startup | resume | clear | compact | fork` with static text — zero per-turn token waste and cleanly removed on `--uninstall`.
- **`PreToolUse` (`agent-guard.mjs`, Claude Code & Codex)**: Blocks banned models/pairs, implicit generic calls, under-specified `worker` briefs, and blind full-repo `reviewer` scans before tokens are spent (matches `Agent` on Claude Code and `spawn_agent` on Codex).
- **Read-only sandbox (Codex)**: `scout`, `reviewer`, and `reviewer-logic` automatically emit `sandbox_mode = "read-only"`.

For the dispatch decision tree, cold-start trade-offs, and context-passing rationale, see [docs/DESIGN.md](docs/DESIGN.md) | [docs/DESIGN.zh-CN.md](docs/DESIGN.zh-CN.md).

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
  - Blocks `model` or `effort` overrides on configured custom roles (`scout`, `worker`, `reviewer`, `reviewer-logic`, `writer`) so role tiers cannot be silently downgraded;
  - Blocks optional banned models / `model:effort` pairs configured via `--ban-model` / `--ban-pair`;
  - Requires explicit `model` and `effort` on generic / unnamed `Agent` calls (skips custom agents and `fork`);
  - Requires `worker` prompts to include target file pointers and verification hints;
  - Requires `reviewer` / `reviewer-logic` prompts to include exact file or `diff` pointers (no blind full-repo scans);
  - **Always-on redacted telemetry (`~/.claude/hooks/agent-guard-trace.jsonl`)**: appends one metadata-only JSONL record per `Agent` decision (`ts`, `subagent_type`, `model`, `effort`, `decision`, `reason`, `prompt_chars` — never persists prompt text) with fail-open error handling;
  - Validates per-runtime `effort` tiers at install time, runs a cold-start smoke verification on installed hooks, fails open on malformed input, and preserves existing user hooks on install/uninstall.
- **Non-invasive `SessionStart` context hook (`hooks/agent-context.mjs`)**:
  - Emits static `hookSpecificOutput.additionalContext` on `startup | resume | clear | compact | fork` for both Claude Code (`settings.json`) and Codex (`hooks.json`) without modifying `CLAUDE.md` or `AGENTS.md`;
  - Pass `--auto-delegate` (opt-in, default `false`) only when you explicitly authorize automatic `Agent` / `spawn_agent` dispatch via the 5-role trigger matrix (includes anti-over-splitting and anti-over-fanout bounds);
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
