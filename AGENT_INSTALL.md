# Agent-Guided Installation & Adaptation

Read this playbook when a user asks you to install and adapt `agent-model-orchestrator` for their machine. Execute steps conservatively: **never modify `CLAUDE.md` or `AGENTS.md` directly**, inspect first, preserve existing hooks and agents, ask the user for decisions you cannot verify, and verify every change.

## 1. Detect Runtimes & Existing State

Check read-only before changing anything:

- Node.js version (`node -v`, must be `>= 20`).
- Target CLIs & config directories:
  - Claude Code: `~/.claude/` (`agents/`, `hooks/`, `settings.json`, `CLAUDE.md`)
  - Codex: `~/.codex/` (`agents/`, `hooks/`, `hooks.json`, `config.toml`, `AGENTS.md`)
- Existing custom agents or hooks already registered — **never delete or overwrite unrelated entries**.
- Whether `CLAUDE.md` and/or `AGENTS.md` already contain multi-model / subagent orchestration rules (to avoid duplicate context injection).
- Configured models / aliases / providers available on this machine:
  - For Claude Code: inspect active provider config or ask which model aliases are enabled (and whether any alias or `model:effort` pair is deprecated/banned).
  - For Codex: inspect `~/.codex/config.toml` (check `[features] multi_agent = true`, `[features] hooks = true` / `codex_hooks = true`, and available model IDs). **Never print API keys or tokens.**

## 2. Propose Mapping & Ask the User Before Installing

Present a concise proposal and ask the user to confirm:

1. **Target(s)**: `claude`, `codex`, or `all`.
2. **Exact `<model>:<effort>` per role** (do not guess provider-specific IDs):
   - `scout`: fast/cheap tier, `medium` effort (read-only reconnaissance)
   - `worker`: fast/cheap tier, `high` effort (scoped edits + tests)
   - `reviewer` / `reviewer-logic`: strong tier, `high` effort (read-only contracts, logic, concurrency, security)
   - `writer`: balanced tier, `high` effort (docs/reports only)
3. **Guard & language options**: any `--ban-model` / `--ban-pair` rules (Claude Code only) and optional `--language`.
4. **Policy injection mode** (explicitly ask — do NOT silently edit `CLAUDE.md`/`AGENTS.md` or double-inject!):
   - **Recommended**: non-invasive `SessionStart` hook (`agent-context.mjs`, default) emitting static `hookSpecificOutput.additionalContext` on `startup | resume | clear | compact | fork` without touching `CLAUDE.md` or `AGENTS.md`.
   - If the user already maintains equivalent rules in `CLAUDE.md` or `AGENTS.md`, ask whether to pass `--no-context-hook` to avoid duplicate injection (or keep `SessionStart` and let the user manually trim their old section).
5. **Delegation mode** (explicitly ask for BOTH Claude Code and Codex — never assume authorization!):
   - **Auto-delegate (`--auto-delegate`)**: injects an explicit user-authorization statement, 5-role trigger matrix, anti-over-splitting bounds, and anti-over-fanout guidance (default to 1 best-fit reviewer; let `writer` read source directly) so `Agent` / `spawn_agent` actually fires when matched.
   - **Manual / conservative (default, omit `--auto-delegate`)**: injects role list and context protocol only, leaving delegation to the host's default discretion or explicit user prompts.
6. **Codex hook trust note**: if installing the Codex `SessionStart` hook, tell the user upfront that Codex tracks hook trust via `[hooks.state."..."] trusted_hash` in `~/.codex/config.toml`. This installer writes `~/.codex/hooks.json` only and **never fabricates `trusted_hash`** — the user approves the new hook once inside Codex.

## 3. Build & Dry-Run

```bash
npm install
npm run build
node dist/cli.js --target <claude|codex|all> ... --dry-run
```

Inspect the dry-run output and confirm no unintended file paths will be modified.

## 4. Install Safely

1. Run the exact confirmed command without `--dry-run`.
   - **Claude Code**: writes 5 `.md` roles, standalone `~/.claude/hooks/agent-guard.mjs` + config (`PreToolUse`), and (unless `--no-context-hook`) standalone `~/.claude/hooks/agent-context.mjs` + config (`SessionStart`), backing up `~/.claude/settings.json` to `settings.json.bak-orchestrator`.
   - **Codex**: writes 5 `.toml` roles (automatically setting `sandbox_mode = "read-only"` on `scout`, `reviewer`, and `reviewer-logic`), installs standalone `~/.codex/hooks/agent-guard.mjs` + config (`PreToolUse`, matcher `spawn_agent`, unless `--no-hook`), and (unless `--no-context-hook`) standalone `~/.codex/hooks/agent-context.mjs` + config (`SessionStart`), backing up `~/.codex/hooks.json` to `hooks.json.bak-orchestrator`.
2. **Never edit `CLAUDE.md` or `AGENTS.md`.** If the user explicitly chose `--no-context-hook`, point them to [rules/snippet.md](rules/snippet.md) for manual reference only.

## 5. Verify & Report

- Run `npm test` (confirm all tests pass).
- For Claude Code, run a quick stdin smoke check against `~/.claude/hooks/agent-guard.mjs` (one expected `deny`, one expected allow) and against `~/.claude/hooks/agent-context.mjs` if installed (verify valid `hookSpecificOutput.hookEventName === "SessionStart"`).
- For Codex, validate all 5 `.toml` files parse cleanly and verify `~/.codex/hooks.json` retained all existing user hooks (and remind the user to approve the new `SessionStart` trust prompt once inside Codex).
- Remind the user that already-open sessions need a restart or new session to pick up new role definitions and hooks.
- Report exact files created/modified, backups written, role mappings applied, and verification output verbatim.
