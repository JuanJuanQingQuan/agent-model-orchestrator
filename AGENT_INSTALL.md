# Agent-Guided Installation & Adaptation

Read this playbook when a user asks you to install and adapt `agent-model-orchestrator` for their machine. Execute steps conservatively: inspect first, preserve existing user config, ask only for decisions you cannot verify from the environment, and verify every change.

## 1. Detect Runtimes & Existing State

Check read-only before changing anything:

- Node.js version (`node -v`, must be `>= 20`).
- Target CLIs & config directories:
  - Claude Code: `~/.claude/` (`agents/`, `hooks/`, `settings.json`, `CLAUDE.md`)
  - Codex: `~/.codex/` (`agents/`, `config.toml`, `AGENTS.md`)
- Existing custom agents or `PreToolUse` hooks already registered — **never delete or overwrite unrelated entries**.
- Configured models / aliases / providers available on this machine:
  - For Claude Code: inspect active provider config or ask the user which model aliases are enabled (and whether any alias or `model:effort` pair is deprecated/banned).
  - For Codex: inspect `~/.codex/config.toml` (check whether `[features] multi_agent = true` is set, and note the user's available model IDs).

## 2. Propose Role Mapping & Confirm

Propose a concise table mapping the 5 roles (`scout`, `worker`, `reviewer`, `reviewer-logic`, `writer`) to `<model>:<effort>` pairs based on what you actually verified on the machine:

- **Cost/capability guidance**:
  - `scout`: fast/cheap tier, `medium` effort (read-only reconnaissance)
  - `worker`: fast/cheap tier, `high` effort (scoped edits + tests; avoid weak models for long unverified tasks)
  - `reviewer` / `reviewer-logic`: strong tier, `high` effort (contracts, logic, concurrency, security)
  - `writer`: balanced tier, `high` effort (docs/reports only)
- Ask the user to confirm:
  1. Target(s): `claude`, `codex`, or `all`;
  2. Exact `<model>:<effort>` mapping per role (do not guess provider-specific IDs);
  3. Any `--ban-model` / `--ban-pair` guard rules (Claude Code only) and optional `--language`.

## 3. Build & Dry-Run

```bash
npm install
npm run build
node dist/cli.js --target <claude|codex|all> ... --dry-run
```

Inspect the dry-run output. Confirm no unintended file paths will be overwritten.

## 4. Install & Merge Rules Safely

1. Run the exact install command without `--dry-run`.
   - For Claude Code, `install` backs up `~/.claude/settings.json` to `~/.claude/settings.json.bak-orchestrator`, installs standalone `~/.claude/hooks/agent-guard.mjs`, writes `agent-guard.config.json`, and registers the `Agent` `PreToolUse` hook idempotently.
   - For Codex, verify `[features] multi_agent = true` is enabled in `~/.codex/config.toml` (ask before editing if absent).
2. Read [rules/snippet.md](rules/snippet.md) and **adapt** it to the user's chosen model names and language. Append/merge into `~/.claude/CLAUDE.md` and/or `~/.codex/AGENTS.md` without overwriting existing unrelated instructions — show the user the diff first if those files already exist.

## 5. Verify & Report

- Run `npm test` (confirm all tests pass).
- For Claude Code, run a quick stdin check against `~/.claude/hooks/agent-guard.mjs` covering:
  - one expected `deny` (e.g., missing `model`/`effort` on a generic `Agent` call, or banned model if configured);
  - one expected allow (e.g., `subagent_type: "fork"` or targeted `reviewer`).
- Remind the user that Claude Code / Codex sessions started **before** installation may need a restart to load the newly created role files and hooks.
- Report exact files created/modified, backups written, model mappings applied, and verification output verbatim.
