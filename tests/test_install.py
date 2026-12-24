import json
import pathlib
import subprocess
import sys
import tempfile
import tomllib
import unittest

REPO = pathlib.Path(__file__).resolve().parent.parent
INSTALL = REPO / "install.py"


class TestAgentModelOrchestrator(unittest.TestCase):
    def run_install(self, *args):
        return subprocess.run(
            [sys.executable, str(INSTALL), *args],
            text=True,
            capture_output=True,
            check=True,
        )

    def run_hook(self, hook_path, payload):
        r = subprocess.run(
            [sys.executable, str(hook_path)],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            check=True,
        )
        return json.loads(r.stdout) if r.stdout.strip() else None

    def test_claude_dry_run_writes_nothing(self):
        with tempfile.TemporaryDirectory() as td:
            ch = pathlib.Path(td) / "claude"
            r = self.run_install("--target", "claude", "--claude-home", str(ch), "--dry-run")
            self.assertIn("[dry-run]", r.stdout)
            self.assertFalse(ch.exists())

    def test_claude_install_idempotent_hook_and_uninstall(self):
        with tempfile.TemporaryDirectory() as td:
            ch = pathlib.Path(td) / "claude"
            ch.mkdir()
            settings = ch / "settings.json"
            existing_hook = {"matcher": "Bash", "hooks": [{"type": "command", "command": "echo keep"}]}
            settings.write_text(json.dumps({"hooks": {"PreToolUse": [existing_hook]}}), encoding="utf-8")

            self.run_install(
                "--target", "claude",
                "--claude-home", str(ch),
                "--scout", "fast:medium",
                "--worker", "fast:high",
                "--reviewer", "strong:high",
                "--reviewer-logic", "strong:high",
                "--writer", "balanced:high",
                "--ban-model", "deprecated-alias",
                "--ban-pair", "strong:low",
                "--language", "Chinese-simplified",
            )
            # Re-run with identical flags should be idempotent (no duplicate hook entry, keeps custom models)
            self.run_install(
                "--target", "claude",
                "--claude-home", str(ch),
                "--scout", "fast:medium",
                "--worker", "fast:high",
                "--reviewer", "strong:high",
                "--reviewer-logic", "strong:high",
                "--writer", "balanced:high",
                "--ban-model", "deprecated-alias",
                "--ban-pair", "strong:low",
                "--language", "Chinese-simplified",
            )

            data = json.loads(settings.read_text(encoding="utf-8"))
            pre = data["hooks"]["PreToolUse"]
            self.assertEqual(len(pre), 2)
            self.assertEqual(pre[0], existing_hook)
            self.assertTrue((ch / "settings.json.bak-orchestrator").exists())
            self.assertIn("model: fast", (ch / "agents" / "worker.md").read_text(encoding="utf-8"))

            hook_path = ch / "hooks" / "agent-guard.py"
            # Banned model denied
            res = self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "general-purpose", "model": "deprecated-alias", "effort": "high", "prompt": "x"}})
            self.assertEqual(res["hookSpecificOutput"]["permissionDecision"], "deny")

            # Banned pair denied
            res = self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "general-purpose", "model": "strong", "effort": "low", "prompt": "x"}})
            self.assertEqual(res["hookSpecificOutput"]["permissionDecision"], "deny")

            # Generic missing model/effort denied
            res = self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"prompt": "hi"}})
            self.assertEqual(res["hookSpecificOutput"]["permissionDecision"], "deny")

            # fork and scout allowed without explicit model/effort
            self.assertIsNone(self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "fork", "prompt": "run"}}))
            self.assertIsNone(self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "scout", "prompt": "scan"}}))

            # Vague worker denied, structured worker allowed
            res = self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "worker", "prompt": "fix the bug"}})
            self.assertEqual(res["hookSpecificOutput"]["permissionDecision"], "deny")
            self.assertIsNone(self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "worker", "prompt": "Update src/app.py to validate empty input and keep existing behavior intact; run python3 -m unittest tests/test_app.py and return diff verbatim."}}))

            # Blind reviewer denied, targeted reviewer allowed
            res = self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "reviewer", "prompt": "review everything in this repository"}})
            self.assertEqual(res["hookSpecificOutput"]["permissionDecision"], "deny")
            self.assertIsNone(self.run_hook(hook_path, {"tool_name": "Agent", "tool_input": {"subagent_type": "reviewer", "prompt": "Review src/auth.py:10-80 for fallback bugs"}}))

            # Malformed stdin fails open
            bad = subprocess.run([sys.executable, str(hook_path)], input="{bad", text=True, capture_output=True)
            self.assertEqual(bad.returncode, 0)
            self.assertEqual(bad.stdout, "")

            # Uninstall removes only our files and keeps existing user hook
            self.run_install("--target", "claude", "--claude-home", str(ch), "--uninstall")
            after = json.loads(settings.read_text(encoding="utf-8"))
            self.assertEqual(after["hooks"]["PreToolUse"], [existing_hook])
            self.assertFalse(hook_path.exists())
            self.assertFalse((ch / "agents" / "worker.md").exists())

    def test_codex_install_valid_toml_and_uninstall(self):
        with tempfile.TemporaryDirectory() as td:
            cx = pathlib.Path(td) / "codex"
            self.run_install(
                "--target", "codex",
                "--codex-home", str(cx),
                "--scout", "fast-m:medium",
                "--worker", "fast-m:high",
                "--reviewer", "strong-m:high",
                "--reviewer-logic", "strong-m:high",
                "--writer", "mid-m:high",
            )
            for role, expected_model in [
                ("scout", "fast-m"),
                ("worker", "fast-m"),
                ("reviewer", "strong-m"),
                ("reviewer-logic", "strong-m"),
                ("writer", "mid-m"),
            ]:
                p = cx / "agents" / f"{role}.toml"
                parsed = tomllib.loads(p.read_text(encoding="utf-8"))
                self.assertEqual(parsed["name"], role)
                self.assertEqual(parsed["model"], expected_model)
                self.assertIn("developer_instructions", parsed)

            self.run_install("--target", "codex", "--codex-home", str(cx), "--uninstall")
            for role in ("scout", "worker", "reviewer", "reviewer-logic", "writer"):
                self.assertFalse((cx / "agents" / f"{role}.toml").exists())


if __name__ == "__main__":
    unittest.main()
