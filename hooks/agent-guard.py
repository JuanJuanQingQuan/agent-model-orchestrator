#!/usr/bin/env python3
"""Deterministic PreToolUse hook (matcher: Agent) for Claude Code subagent dispatch.

Reads optional policy config from `~/.claude/hooks/agent-guard.config.json`:
{
  "custom_agents": ["scout", "worker", "reviewer", "reviewer-logic", "writer"],
  "banned_models": [],
  "banned_model_efforts": [],   // e.g. ["opus:low"]
  "min_worker_prompt_chars": 60,
  "require_explicit_on_generic": true
}

Fails open on malformed input so a hook issue never blocks unrelated work.
"""

from __future__ import annotations

import json
import pathlib
import re
import sys

DEFAULT_CONFIG = {
    "custom_agents": ["scout", "worker", "reviewer", "reviewer-logic", "writer"],
    "banned_models": [],
    "banned_model_efforts": [],
    "min_worker_prompt_chars": 60,
    "require_explicit_on_generic": True,
}

FILE_POINTER_RE = re.compile(
    r"(?:[/\\]|\b[\w.-]+\.(?:py|js|mjs|cjs|ts|tsx|jsx|go|rs|java|kt|swift|c|cc|cpp|h|hpp|md|json|ya?ml|toml|sh|sql|css|html|xml)\b|`[^`\n]+`|\bgit\s+diff\b|\bdiff\b)",
    re.IGNORECASE,
)
VERIFY_HINT_RE = re.compile(
    r"(?:验收|验证|测试|单测|回归|编译|构建|检查|test|pytest|unittest|go\s+test|go\s+build|npm\s+|pnpm\s+|node\s+--|tsc|vitest|cargo\s+test|verify|check|build)",
    re.IGNORECASE,
)


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    cfg_path = pathlib.Path(__file__).with_name("agent-guard.config.json")
    if cfg_path.exists():
        try:
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                cfg.update(raw)
        except Exception:
            pass
    return cfg


def deny(reason: str) -> None:
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": f"[agent-guard] {reason}",
                }
            },
            ensure_ascii=False,
        )
    )
    sys.exit(0)


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except Exception:
        sys.exit(0)

    if payload.get("tool_name") != "Agent":
        sys.exit(0)

    inp = payload.get("tool_input") or {}
    if not isinstance(inp, dict):
        sys.exit(0)

    cfg = load_config()
    custom_agents = {str(x).strip() for x in cfg.get("custom_agents", []) if str(x).strip()}
    banned_models = {str(x).strip().lower() for x in cfg.get("banned_models", []) if str(x).strip()}
    banned_pairs = {str(x).strip().lower() for x in cfg.get("banned_model_efforts", []) if str(x).strip()}
    min_worker_chars = int(cfg.get("min_worker_prompt_chars", 60))

    subagent_type = str(inp.get("subagent_type") or "").strip()
    model = str(inp.get("model") or "").strip().lower()
    effort = str(inp.get("effort") or "").strip().lower()
    prompt = str(inp.get("prompt") or "").strip()

    if model and model in banned_models:
        deny(f'Model "{model}" is disallowed by agent-guard.config.json. Pick an enabled model alias instead.')

    if model and effort and f"{model}:{effort}" in banned_pairs:
        deny(f'Combination "{model}:{effort}" is disallowed by agent-guard.config.json. Use a higher effort tier.')

    if cfg.get("require_explicit_on_generic", True) and subagent_type not in custom_agents and subagent_type != "fork":
        missing = []
        if not model:
            missing.append("model")
        if not effort:
            missing.append("effort")
        if missing:
            deny(
                f"Generic Agent call is missing explicit {', '.join(missing)}. "
                "Specify both model and effort, or dispatch a configured custom agent "
                f"({', '.join(sorted(custom_agents))})."
            )

    if subagent_type == "worker":
        gaps = []
        if len(prompt) < min_worker_chars:
            gaps.append(f"prompt too short (<{min_worker_chars} chars)")
        if not FILE_POINTER_RE.search(prompt):
            gaps.append("missing target file/path pointer")
        if not VERIFY_HINT_RE.search(prompt):
            gaps.append("missing verification/test command")
        if gaps:
            deny(
                f"worker dispatch missing required context ({', '.join(gaps)}). "
                "Include target files, key code/contracts, verification command, scope bounds, and stop conditions."
            )

    if subagent_type in {"reviewer", "reviewer-logic"} and not FILE_POINTER_RE.search(prompt):
        deny(
            f"{subagent_type} dispatch missing targeted file or diff pointer (full-repo blind scans are blocked). "
            "Pass exact paths, line ranges, or `git diff` scope."
        )

    sys.exit(0)


if __name__ == "__main__":
    main()
