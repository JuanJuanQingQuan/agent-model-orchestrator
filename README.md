# agent-model-orchestrator

English | [简体中文](README.zh-CN.md)

Zero-dependency installer for **Claude Code** and **Codex** multi-model subagent orchestration. Specify your own models and effort tiers at install time to generate all 5 role definitions (`scout`, `worker`, `reviewer`, `reviewer-logic`, `writer`) and, for Claude Code, install and register a deterministic `PreToolUse` guard hook (`agent-guard.py`).

Companion to [dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator) (which provides runtime same-trajectory switching for DeepSeek Harness).

## What Gets Installed

- **5 focused roles** (rendered with your chosen `<model>:<effort>`):
  - `scout` — read-only reconnaissance, logs, configs, and call-chain lookup (~12-call cap)
  - `worker` — scoped edits & unit tests with stop-on-2-failures and verbatim diff/error return contract
  - `reviewer` — read-only cross-file contract, config fallback, and persistence compatibility review
  - `reviewer-logic` — read-only logic, concurrency, error-handling, security, and `/tmp` repro review
  - `writer` — technical reports and docs (never edits business source code)
- **Claude Code `PreToolUse` hook (`hooks/agent-guard.py`)**:
  - Blocks optional banned models / `model:effort` pairs configured via `--ban-model` / `--ban-pair`;
  - Requires explicit `model` and `effort` on generic / unnamed `Agent` calls (skips custom agents and `fork`);
  - Requires `worker` prompts to include target file pointers and verification hints;
  - Requires `reviewer` / `reviewer-logic` prompts to include exact file or `diff` pointers (no blind full-repo scans);
  - Fails open on malformed input and preserves existing user hooks on install/uninstall.
- **Optional rule snippet**: [rules/snippet.md](rules/snippet.md) (never overwrites your existing `CLAUDE.md` or `AGENTS.md`).

## Quick Start

### Claude Code

```bash
python3 install.py --target claude \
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
python3 install.py --target codex \
  --scout <fast-model>:medium \
  --worker <fast-model>:high \
  --reviewer <strong-model>:high \
  --reviewer-logic <strong-model>:high \
  --writer <balanced-model>:high
```

Or use `--default-codex-model <model>` for any role you don't override individually. Ensure `[features] multi_agent = true` is enabled in `~/.codex/config.toml`.

### Both Targets, Preview, and Uninstall

```bash
python3 install.py --target all --default-codex-model <model> --dry-run
python3 install.py --target claude --uninstall
python3 install.py --target codex --uninstall
```

## Tests

```bash
python3 -m unittest -v tests/test_install.py
```

## License

MIT
