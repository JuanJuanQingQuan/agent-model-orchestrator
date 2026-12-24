#!/usr/bin/env python3
"""Zero-dependency installer for Claude Code & Codex subagent orchestration roles + guard hooks.

Examples:
  # Install Claude Code agents + PreToolUse hook with custom model:effort pairs
  python3 install.py --target claude \
    --scout haiku:medium \
    --worker haiku:high \
    --reviewer opus:high \
    --reviewer-logic opus:high \
    --writer sonnet:high \
    --ban-model deprecated-alias \
    --ban-pair opus:low

  # Install Codex TOML agents
  python3 install.py --target codex \
    --scout fast-model:medium \
    --worker fast-model:high \
    --reviewer strong-model:high \
    --reviewer-logic strong-model:high \
    --writer balanced-model:high

  # Preview without writing, or uninstall cleanly
  python3 install.py --target claude --dry-run
  python3 install.py --target claude --uninstall
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import stat
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent
HOOK_SRC = REPO_ROOT / "hooks" / "agent-guard.py"

ROLES = {
    "scout": {
        "default_claude": ("haiku", "medium"),
        "default_codex": ("", "medium"),
        "description": "Read-only scout for logs, traces, config/dependency scans, CLI/MCP lookups, and fast call-chain discovery.",
        "disallowed_tools": "Edit, Write, NotebookEdit",
        "instructions": (
            "Operate strictly in read-only mode: gather verified facts from source code, configs, logs, traces, CLI tools, "
            "or MCP queries without modifying workspace files or triggering external mutations.\n"
            "- Parallelize independent reads/queries and stop once authoritative evidence answers the question "
            "(or after ~12 tool calls without converging — hand back partial facts and open gaps).\n"
            "- Read targeted paths and line ranges directly instead of relying on parent summaries.\n"
            "- Never recursively spawn subagents or alter the parent plan.\n"
            "- Return exact file:line references, verbatim outputs/counts/error lines, and explicit unknowns."
        ),
    },
    "worker": {
        "default_claude": ("haiku", "high"),
        "default_codex": ("", "high"),
        "description": "Scoped implementation worker for well-defined edits and unit tests within explicit target files and contracts.",
        "disallowed_tools": None,
        "instructions": (
            "Implement ONLY the requested behavior and unit tests within the explicit target files, contracts, and scope "
            "provided by the parent agent.\n"
            "- Pointer-first reads: read target files and diffs directly instead of assuming full contents were pasted.\n"
            "- Worktree safety: preserve unrelated dirty-worktree changes; never run destructive git commands or widen scope.\n"
            "- Never recursively spawn subagents or change the global plan.\n"
            "- Stop immediately and hand back if: (1) the same command/verification fails twice, "
            "(2) a key assumption breaks or scope must widen, or (3) ~12 tool calls elapse without converging.\n"
            "- Verify edge cases: default/unset config, invalid overrides, nil/empty inputs, and backward compatibility.\n"
            "- Verbatim return contract (never reply with only \"done\"): (1) exact changed files and key diff snippets, "
            "(2) exact verification commands and verbatim outputs/error lines, (3) open items or decisions needed."
        ),
    },
    "reviewer": {
        "default_claude": ("opus", "high"),
        "default_codex": ("", "high"),
        "description": "Read-only architecture, cross-file contract, config fallback, and persistence/snapshot compatibility reviewer.",
        "disallowed_tools": "Edit, Write, NotebookEdit",
        "instructions": (
            "Review proposed plans, diffs, or targeted files in read-only mode; never modify workspace files.\n"
            "- Pointer-first: inspect only exact target files or `git diff` scope; trace callers, callees, serialization, "
            "and config fallback paths across files instead of full-repo blind scans.\n"
            "- Stop and hand back after ~12 tool calls without new findings; never recursively spawn subagents.\n"
            "- Report ONLY evidence-backed P0-P2 defects ordered by severity with exact file:line, concrete trigger path, "
            "verbatim evidence, and minimal fix guidance. State explicitly if no defects are found."
        ),
    },
    "reviewer-logic": {
        "default_claude": ("opus", "high"),
        "default_codex": ("", "high"),
        "description": "Read-only logic, concurrency, error-handling, security, and active test-execution reviewer.",
        "disallowed_tools": "Edit, Write, NotebookEdit",
        "instructions": (
            "Review diffs and verify behavior without modifying workspace files. Write temporary reproduction probes "
            "strictly under /tmp if needed and clean them up afterward.\n"
            "- Pointer-first: inspect exact target files or `git diff` scope; never full-repo blind scan.\n"
            "- Focus on logic bugs, concurrency/race hazards, swallowed errors, nil/bounds safety, security boundaries, "
            "and missing edge-case test coverage. Run targeted tests to verify empirically instead of guessing.\n"
            "- Stop and hand back after ~12 tool calls without converging; never recursively spawn subagents.\n"
            "- Report ONLY evidence-backed P0-P2 defects ordered by severity with exact file:line, verbatim reproduction "
            "output, and concise fix guidance. State explicitly if no defects are found and list residual test gaps."
        ),
    },
    "writer": {
        "default_claude": ("sonnet", "high"),
        "default_codex": ("", "high"),
        "description": "Technical report, design doc, and documentation author; never modifies business source code.",
        "disallowed_tools": None,
        "instructions": (
            "Author or update technical reports, benchmark summaries, or design documents as requested by the parent agent; "
            "never modify business source code.\n"
            "- Ground every claim and number in verified inputs or read-only checks; state denominators and scope explicitly.\n"
            "- Keep prose clear, structured, and concise without filler or unverified extrapolation.\n"
            "- Never recursively spawn subagents or alter unrelated workspace files."
        ),
    },
}


def parse_model_effort(spec: str, role: str) -> tuple[str, str]:
    raw = spec.strip()
    if ":" in raw:
        model, effort = raw.rsplit(":", 1)
        model, effort = model.strip(), effort.strip().lower()
    else:
        model, effort = raw, "medium"
    if not model or not effort:
        raise ValueError(f"Invalid --{role} spec '{spec}': expected <model>:<effort>")
    return model, effort


def render_claude_agent(role: str, model: str, effort: str, language: str | None) -> str:
    meta = ROLES[role]
    lines = [
        "---",
        f"name: {role}",
        f"description: {meta['description']}",
        f"model: {model}",
        f"effort: {effort}",
    ]
    if meta["disallowed_tools"]:
        lines.append(f"disallowedTools: {meta['disallowed_tools']}")
    lines.append("---")
    lines.append("")
    lines.append(meta["instructions"])
    if language:
        lines.append(f"- Always respond in {language}.")
    lines.append("")
    return "\n".join(lines)


def render_codex_agent(role: str, model: str, effort: str, language: str | None) -> str:
    meta = ROLES[role]
    instr = meta["instructions"]
    if language:
        instr += f"\n- Always respond in {language}."
    # TOML triple-quoted literal keeps escaping clean and readable.
    safe_desc = meta["description"].replace('"', '\\"')
    return (
        f'name = "{role}"\n'
        f'description = "{safe_desc}"\n'
        f'model = "{model}"\n'
        f'model_reasoning_effort = "{effort}"\n'
        f'developer_instructions = """\n{instr}\n"""\n'
    )


def backup_file(path: pathlib.Path, dry_run: bool) -> None:
    if not path.exists():
        return
    bak = path.with_name(f"{path.name}.bak-orchestrator")
    if not dry_run:
        shutil.copy2(path, bak)


def write_text(path: pathlib.Path, content: str, dry_run: bool, executable: bool = False) -> None:
    if dry_run:
        print(f"[dry-run] write {path} ({len(content)} bytes)")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    if executable:
        mode = path.stat().st_mode
        path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    print(f"wrote {path}")


def install_claude(args: argparse.Namespace, claude_home: pathlib.Path) -> None:
    agents_dir = claude_home / "agents"
    hooks_dir = claude_home / "hooks"
    settings_path = claude_home / "settings.json"
    guard_dst = hooks_dir / "agent-guard.py"
    guard_cfg_dst = hooks_dir / "agent-guard.config.json"

    for role in ROLES:
        spec = getattr(args, role.replace("-", "_"))
        if spec:
            model, effort = parse_model_effort(spec, role)
        else:
            model, effort = ROLES[role]["default_claude"]
        content = render_claude_agent(role, model, effort, args.language)
        write_text(agents_dir / f"{role}.md", content, args.dry_run)

    if not args.no_hook:
        write_text(guard_dst, HOOK_SRC.read_text(encoding="utf-8"), args.dry_run, executable=True)
        guard_cfg = {
            "custom_agents": list(ROLES.keys()),
            "banned_models": args.ban_model or [],
            "banned_model_efforts": args.ban_pair or [],
            "min_worker_prompt_chars": args.min_worker_chars,
            "require_explicit_on_generic": not args.allow_implicit_generic,
        }
        write_text(guard_cfg_dst, json.dumps(guard_cfg, ensure_ascii=False, indent=2) + "\n", args.dry_run)

        hook_cmd = f"python3 {guard_dst}"
        if settings_path.exists():
            data = json.loads(settings_path.read_text(encoding="utf-8"))
        else:
            data = {}
        pre = data.setdefault("hooks", {}).setdefault("PreToolUse", [])
        already = any(
            entry.get("matcher") == "Agent"
            and any(h.get("command") == hook_cmd for h in entry.get("hooks", []))
            for entry in pre
        )
        if not already:
            pre.append({
                "matcher": "Agent",
                "hooks": [{"type": "command", "command": hook_cmd, "timeout": 5}],
            })
            backup_file(settings_path, args.dry_run)
            write_text(settings_path, json.dumps(data, ensure_ascii=False, indent=2) + "\n", args.dry_run)
        else:
            print(f"hook already registered in {settings_path}")


def uninstall_claude(dry_run: bool, claude_home: pathlib.Path) -> None:
    agents_dir = claude_home / "agents"
    hooks_dir = claude_home / "hooks"
    settings_path = claude_home / "settings.json"
    guard_dst = hooks_dir / "agent-guard.py"
    hook_cmd = f"python3 {guard_dst}"

    for target in [*(agents_dir / f"{r}.md" for r in ROLES), guard_dst, hooks_dir / "agent-guard.config.json"]:
        if target.exists():
            if dry_run:
                print(f"[dry-run] remove {target}")
            else:
                target.unlink()
                print(f"removed {target}")

    if settings_path.exists():
        data = json.loads(settings_path.read_text(encoding="utf-8"))
        pre = data.get("hooks", {}).get("PreToolUse")
        if isinstance(pre, list):
            new_pre = [
                entry for entry in pre
                if not (
                    entry.get("matcher") == "Agent"
                    and any(h.get("command") == hook_cmd for h in entry.get("hooks", []))
                )
            ]
            if len(new_pre) != len(pre):
                data["hooks"]["PreToolUse"] = new_pre
                backup_file(settings_path, dry_run)
                write_text(settings_path, json.dumps(data, ensure_ascii=False, indent=2) + "\n", dry_run)


def install_codex(args: argparse.Namespace, codex_home: pathlib.Path) -> None:
    agents_dir = codex_home / "agents"
    for role in ROLES:
        spec = getattr(args, role.replace("-", "_"))
        if spec:
            model, effort = parse_model_effort(spec, role)
        else:
            if not args.default_codex_model:
                raise ValueError(
                    f"Codex target requires --{role} <model>:<effort> or --default-codex-model <model>."
                )
            model, effort = args.default_codex_model, ROLES[role]["default_codex"][1]
        content = render_codex_agent(role, model, effort, args.language)
        write_text(agents_dir / f"{role}.toml", content, args.dry_run)


def uninstall_codex(dry_run: bool, codex_home: pathlib.Path) -> None:
    agents_dir = codex_home / "agents"
    for role in ROLES:
        target = agents_dir / f"{role}.toml"
        if target.exists():
            if dry_run:
                print(f"[dry-run] remove {target}")
            else:
                target.unlink()
                print(f"removed {target}")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Install Claude Code / Codex subagent roles and Agent PreToolUse guard.")
    ap.add_argument("--target", choices=["claude", "codex", "all"], default="claude")
    ap.add_argument("--claude-home", default=str(pathlib.Path.home() / ".claude"))
    ap.add_argument("--codex-home", default=str(pathlib.Path.home() / ".codex"))
    ap.add_argument("--scout", help="Model:effort for scout (e.g. haiku:medium)")
    ap.add_argument("--worker", help="Model:effort for worker (e.g. haiku:high)")
    ap.add_argument("--reviewer", help="Model:effort for reviewer (e.g. opus:high)")
    ap.add_argument("--reviewer-logic", dest="reviewer_logic", help="Model:effort for reviewer-logic (e.g. opus:high)")
    ap.add_argument("--writer", help="Model:effort for writer (e.g. sonnet:high)")
    ap.add_argument("--default-codex-model", help="Fallback model id for Codex roles not explicitly passed")
    ap.add_argument("--language", default=None, help="Optional response language constraint (e.g. Chinese-simplified)")
    ap.add_argument("--ban-model", action="append", default=[], help="Disallow a model alias in agent-guard (repeatable)")
    ap.add_argument("--ban-pair", action="append", default=[], help="Disallow a model:effort pair in agent-guard (repeatable)")
    ap.add_argument("--min-worker-chars", type=int, default=60)
    ap.add_argument("--allow-implicit-generic", action="store_true", help="Allow unnamed Agent calls without explicit model/effort")
    ap.add_argument("--no-hook", action="store_true", help="Skip installing Claude Code PreToolUse hook")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--uninstall", action="store_true")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    claude_home = pathlib.Path(args.claude_home).expanduser()
    codex_home = pathlib.Path(args.codex_home).expanduser()

    if args.uninstall:
        if args.target in {"claude", "all"}:
            uninstall_claude(args.dry_run, claude_home)
        if args.target in {"codex", "all"}:
            uninstall_codex(args.dry_run, codex_home)
        return 0

    if args.target in {"claude", "all"}:
        install_claude(args, claude_home)
    if args.target in {"codex", "all"}:
        install_codex(args, codex_home)

    print("\nOptional rule snippet (append to your CLAUDE.md / AGENTS.md manually if desired):")
    print(f"  See {REPO_ROOT / 'rules' / 'snippet.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
