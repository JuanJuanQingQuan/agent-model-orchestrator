import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..", "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");

function runCli(args: string[]) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `CLI exited ${res.status}: ${res.stderr}`);
  return res;
}

function runHook(hookPath: string, payload: unknown): Record<string, any> | null {
  const res = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `Hook exited ${res.status}: ${res.stderr}`);
  const out = res.stdout.trim();
  return out ? (JSON.parse(out) as Record<string, any>) : null;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agent-orch-test-"));
}

describe("agent-model-orchestrator", () => {
  it("supports claude dry-run without writing files", () => {
    const td = makeTempDir();
    try {
      const ch = path.join(td, "claude");
      const res = runCli(["--target", "claude", "--claude-home", ch, "--dry-run"]);
      assert.match(res.stdout, /\[dry-run\]/);
      assert.equal(fs.existsSync(ch), false);
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  });

  it("installs claude roles and idempotent PreToolUse hook, enforces rules, and uninstalls cleanly", () => {
    const td = makeTempDir();
    try {
      const ch = path.join(td, "claude dir");
      fs.mkdirSync(ch, { recursive: true });
      const settingsPath = path.join(ch, "settings.json");
      const existingHook = {
        matcher: "Bash",
        hooks: [{ type: "command", command: "echo keep" }],
      };
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ hooks: { PreToolUse: [existingHook] } }),
        "utf8",
      );

      const installArgs = [
        "--target", "claude",
        "--claude-home", ch,
        "--scout", "fast:medium",
        "--worker", "fast:high",
        "--reviewer", "strong:high",
        "--reviewer-logic", "strong:high",
        "--writer", "balanced:high",
        "--ban-model", "deprecated-alias",
        "--ban-pair", "strong:low",
        "--language", "Chinese-simplified",
      ];

      runCli(installArgs);
      // Re-run with identical flags must be idempotent and keep custom models.
      runCli(installArgs);

      const data = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        hooks: {
          PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }>;
          SessionStart: Array<{ hooks: Array<{ command: string }> }>;
        };
      };
      const pre = data.hooks.PreToolUse;
      assert.equal(pre.length, 2);
      assert.deepEqual(pre[0], existingHook);
      assert.match(pre[1]!.hooks[0]!.command, /^node ".*agent-guard\.mjs"$/);
      assert.equal(data.hooks.SessionStart.length, 1);
      assert.match(data.hooks.SessionStart[0]!.hooks[0]!.command, /^node ".*agent-context\.mjs"$/);
      assert.equal(fs.existsSync(path.join(ch, "settings.json.bak-orchestrator")), true);
      assert.match(
        fs.readFileSync(path.join(ch, "agents", "worker.md"), "utf8"),
        /model: fast/,
      );

      const contextHookPath = path.join(ch, "hooks", "agent-context.mjs");
      const ctxRes1 = runHook(contextHookPath, { hook_event_name: "SessionStart", source: "startup" });
      const ctxRes2 = runHook(contextHookPath, { hook_event_name: "SessionStart", source: "compact" });
      assert.equal(ctxRes1?.hookSpecificOutput.hookEventName, "SessionStart");
      assert.equal(ctxRes1?.hookSpecificOutput.additionalContext, ctxRes2?.hookSpecificOutput.additionalContext);
      assert.match(ctxRes1?.hookSpecificOutput.additionalContext, /worker.*fast:high/);
      assert.match(ctxRes1?.hookSpecificOutput.additionalContext, /deprecated-alias/);

      const hookPath = path.join(ch, "hooks", "agent-guard.mjs");

      // Banned model denied
      let res = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: {
          subagent_type: "general-purpose",
          model: "deprecated-alias",
          effort: "high",
          prompt: "x",
        },
      });
      assert.equal(res?.hookSpecificOutput.permissionDecision, "deny");

      // Banned pair denied
      res = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: {
          subagent_type: "general-purpose",
          model: "strong",
          effort: "low",
          prompt: "x",
        },
      });
      assert.equal(res?.hookSpecificOutput.permissionDecision, "deny");

      // Generic missing model/effort denied
      res = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: { prompt: "hi" },
      });
      assert.equal(res?.hookSpecificOutput.permissionDecision, "deny");

      // fork and scout allowed without explicit model/effort
      assert.equal(
        runHook(hookPath, {
          tool_name: "Agent",
          tool_input: { subagent_type: "fork", prompt: "run" },
        }),
        null,
      );
      assert.equal(
        runHook(hookPath, {
          tool_name: "Agent",
          tool_input: { subagent_type: "scout", prompt: "scan" },
        }),
        null,
      );

      // Vague worker denied, structured worker allowed
      res = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: { subagent_type: "worker", prompt: "fix the bug" },
      });
      assert.equal(res?.hookSpecificOutput.permissionDecision, "deny");
      assert.equal(
        runHook(hookPath, {
          tool_name: "Agent",
          tool_input: {
            subagent_type: "worker",
            prompt:
              "Update src/app.ts to validate empty input and keep existing behavior intact; run npm test and return diff verbatim.",
          },
        }),
        null,
      );

      // Blind reviewer denied, targeted reviewer allowed
      res = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: {
          subagent_type: "reviewer",
          prompt: "review everything in this repository",
        },
      });
      assert.equal(res?.hookSpecificOutput.permissionDecision, "deny");
      assert.equal(
        runHook(hookPath, {
          tool_name: "Agent",
          tool_input: {
            subagent_type: "reviewer",
            prompt: "Review src/auth.ts:10-80 for fallback bugs",
          },
        }),
        null,
      );

      // Malformed stdin fails open
      const bad = spawnSync(process.execPath, [hookPath], {
        input: "{bad",
        encoding: "utf8",
      });
      assert.equal(bad.status, 0);
      assert.equal(bad.stdout, "");

      // Uninstall removes only our files and preserves existing user hook
      runCli(["--target", "claude", "--claude-home", ch, "--uninstall"]);
      const after = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        hooks: { PreToolUse: unknown[]; SessionStart: unknown[] };
      };
      assert.deepEqual(after.hooks.PreToolUse, [existingHook]);
      assert.deepEqual(after.hooks.SessionStart, []);
      assert.equal(fs.existsSync(hookPath), false);
      assert.equal(fs.existsSync(contextHookPath), false);
      assert.equal(fs.existsSync(path.join(ch, "agents", "worker.md")), false);
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  });

  it("installs valid codex TOML agents and uninstalls cleanly", () => {
    const td = makeTempDir();
    try {
      const cx = path.join(td, "codex");
      fs.mkdirSync(cx, { recursive: true });
      const hooksJsonPath = path.join(cx, "hooks.json");
      const existingSessionHook = { hooks: [{ type: "command", command: "echo keep-codex", timeout: 5 }] };
      fs.writeFileSync(
        hooksJsonPath,
        JSON.stringify({ hooks: { SessionStart: [existingSessionHook] } }),
        "utf8",
      );

      const codexArgs = [
        "--target", "codex",
        "--codex-home", cx,
        "--scout", "fast-m:medium",
        "--worker", "fast-m:high",
        "--reviewer", "strong-m:high",
        "--reviewer-logic", "strong-m:high",
        "--writer", "mid-m:high",
      ];
      runCli(codexArgs);
      // Re-run must be idempotent
      runCli(codexArgs);

      const expected: Array<[string, string]> = [
        ["scout", "fast-m"],
        ["worker", "fast-m"],
        ["reviewer", "strong-m"],
        ["reviewer-logic", "strong-m"],
        ["writer", "mid-m"],
      ];
      for (const [role, model] of expected) {
        const p = path.join(cx, "agents", `${role}.toml`);
        const raw = fs.readFileSync(p, "utf8");
        assert.match(raw, new RegExp(`^name = "${role}"$`, "m"));
        assert.match(raw, new RegExp(`^model = "${model}"$`, "m"));
        assert.match(raw, /^model_reasoning_effort = "(medium|high)"$/m);
        if (role === "scout" || role === "reviewer" || role === "reviewer-logic") {
          assert.match(raw, /^sandbox_mode = "read-only"$/m);
        } else {
          assert.doesNotMatch(raw, /^sandbox_mode = /m);
        }
        assert.match(raw, /developer_instructions = """\n[\s\S]+\n"""\n$/);
      }

      const cxHooks = JSON.parse(fs.readFileSync(hooksJsonPath, "utf8")) as {
        hooks: {
          PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }>;
          SessionStart: Array<{ hooks: Array<{ command: string }> }>;
        };
      };
      assert.equal(cxHooks.hooks.SessionStart.length, 2);
      assert.deepEqual(cxHooks.hooks.SessionStart[0], existingSessionHook);
      assert.equal(cxHooks.hooks.PreToolUse.length, 1);
      assert.equal(cxHooks.hooks.PreToolUse[0]!.matcher, "spawn_agent");
      assert.match(cxHooks.hooks.PreToolUse[0]!.hooks[0]!.command, /agent-guard\.mjs/);

      const cxGuardPath = path.join(cx, "hooks", "agent-guard.mjs");
      // Codex generic spawn_agent without agent_type/model/reasoning_effort is denied
      const cxDenyGen = runHook(cxGuardPath, {
        tool_name: "spawn_agent",
        tool_input: { fork_context: false, message: "hi" },
      });
      assert.equal(cxDenyGen?.hookSpecificOutput.permissionDecision, "deny");
      assert.match(cxDenyGen?.hookSpecificOutput.permissionDecisionReason, /reasoning_effort/);
      // Codex configured custom agent allowed
      assert.equal(
        runHook(cxGuardPath, {
          tool_name: "spawn_agent",
          tool_input: { agent_type: "scout", fork_context: false, message: "scan config" },
        }),
        null,
      );
      // Codex blind reviewer denied, targeted reviewer allowed
      const cxDenyRev = runHook(cxGuardPath, {
        tool_name: "spawn_agent",
        tool_input: { agent_type: "reviewer", message: "review entire repo" },
      });
      assert.equal(cxDenyRev?.hookSpecificOutput.permissionDecision, "deny");
      assert.equal(
        runHook(cxGuardPath, {
          tool_name: "spawn_agent",
          tool_input: { agent_type: "reviewer", message: "Review src/auth.ts:10-80 for fallback bugs" },
        }),
        null,
      );
      // Codex vague worker denied, structured worker allowed
      const cxDenyWork = runHook(cxGuardPath, {
        tool_name: "spawn_agent",
        tool_input: { agent_type: "worker", message: "fix it" },
      });
      assert.equal(cxDenyWork?.hookSpecificOutput.permissionDecision, "deny");
      assert.equal(
        runHook(cxGuardPath, {
          tool_name: "spawn_agent",
          tool_input: {
            agent_type: "worker",
            message:
              "Update src/app.ts to validate empty input and keep existing behavior intact; run npm test and return diff verbatim.",
          },
        }),
        null,
      );

      const cxContextRes = runHook(path.join(cx, "hooks", "agent-context.mjs"), {
        hook_event_name: "SessionStart",
      });
      assert.equal(cxContextRes?.hookSpecificOutput.hookEventName, "SessionStart");
      assert.match(cxContextRes?.hookSpecificOutput.additionalContext, /spawn_agent/);
      assert.match(cxContextRes?.hookSpecificOutput.additionalContext, /send_input/);
      assert.match(cxContextRes?.hookSpecificOutput.additionalContext, /fork_turns/);

      runCli(["--target", "codex", "--codex-home", cx, "--uninstall"]);
      for (const [role] of expected) {
        assert.equal(fs.existsSync(path.join(cx, "agents", `${role}.toml`)), false);
      }
      assert.equal(fs.existsSync(cxGuardPath), false);
      assert.equal(fs.existsSync(path.join(cx, "hooks", "agent-context.mjs")), false);
      const cxAfter = JSON.parse(fs.readFileSync(hooksJsonPath, "utf8")) as {
        hooks: { PreToolUse: unknown[]; SessionStart: unknown[] };
      };
      assert.deepEqual(cxAfter.hooks.PreToolUse, []);
      assert.deepEqual(cxAfter.hooks.SessionStart, [existingSessionHook]);
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  });

  it("rejects invalid CLI arguments with non-zero exit", () => {
      const bad = spawnSync(process.execPath, [CLI_PATH, "--target", "unknown"], {
      encoding: "utf8",
    });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Invalid --target/);
  });

  it("emits explicit auto-delegate policy only when --auto-delegate is passed (claude & codex)", () => {
    const td = makeTempDir();
    try {
      const chDefault = path.join(td, "claude-default");
      const chAuto = path.join(td, "claude-auto");
      const cxDefault = path.join(td, "codex-default");
      const cxAuto = path.join(td, "codex-auto");

      runCli(["--target", "claude", "--claude-home", chDefault]);
      runCli(["--target", "claude", "--claude-home", chAuto, "--auto-delegate"]);
      runCli(["--target", "codex", "--codex-home", cxDefault, "--default-codex-model", "m1"]);
      runCli(["--target", "codex", "--codex-home", cxAuto, "--default-codex-model", "m1", "--auto-delegate"]);

      const cDefText = runHook(path.join(chDefault, "hooks", "agent-context.mjs"), {})!.hookSpecificOutput.additionalContext;
      const cAutoText = runHook(path.join(chAuto, "hooks", "agent-context.mjs"), {})!.hookSpecificOutput.additionalContext;
      const xDefText = runHook(path.join(cxDefault, "hooks", "agent-context.mjs"), {})!.hookSpecificOutput.additionalContext;
      const xAutoText = runHook(path.join(cxAuto, "hooks", "agent-context.mjs"), {})!.hookSpecificOutput.additionalContext;

      assert.doesNotMatch(cDefText, /explicitly authorized/);
      assert.doesNotMatch(xDefText, /explicitly authorized/);

      assert.match(cAutoText, /explicitly authorized/);
      assert.match(cAutoText, /`Agent`/);
      assert.match(cAutoText, /`subagent_type`/);
      assert.match(cAutoText, /default to 1 best-fit reviewer/);

      assert.match(xAutoText, /explicitly authorized/);
      assert.match(xAutoText, /`spawn_agent`/);
      assert.match(xAutoText, /`agent_type`/);
      assert.match(xAutoText, /overrides the default prohibition/);
      assert.match(cAutoText, /do NOT pre-solve or duplicate/);
      assert.match(cDefText, /hand off early/);
      assert.match(cAutoText, /architecture\/cross-file contracts/);
      assert.match(cAutoText, /logic\/concurrency\/error-handling\/security/);
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  });

  it("blocks custom-agent model/effort overrides, logs redacted always-on guard trace, and validates effort tiers", () => {
    const td = makeTempDir();
    try {
      const ch = path.join(td, "claude-trace");
      // Invalid effort for claude rejected at install time
      const badEffort = spawnSync(
        process.execPath,
        [CLI_PATH, "--target", "claude", "--claude-home", ch, "--scout", "haiku:minimal"],
        { encoding: "utf8" },
      );
      assert.notEqual(badEffort.status, 0);
      assert.match(badEffort.stderr, /Invalid effort "minimal".*for claude/);

      const badCodexEffort = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          "--target", "codex",
          "--codex-home", path.join(td, "codex-bad"),
          "--default-codex-model", "m1",
          "--reviewer", "m1:ultra",
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(badCodexEffort.status, 0);
      assert.match(badCodexEffort.stderr, /Invalid effort "ultra".*for codex/);

      runCli(["--target", "claude", "--claude-home", ch]);

      // Verify reviewer PE includes parallel read guidance
      assert.match(
        fs.readFileSync(path.join(ch, "agents", "reviewer.md"), "utf8"),
        /batch independent file reads in parallel/i,
      );
      assert.match(
        fs.readFileSync(path.join(ch, "agents", "reviewer-logic.md"), "utf8"),
        /batch independent file reads in parallel/i,
      );

      const hookPath = path.join(ch, "hooks", "agent-guard.mjs");
      const tracePath = path.join(ch, "hooks", "agent-guard-trace.jsonl");
      // Cold-start install verification used a non-Agent Read probe, so trace should not have synthetic entries yet
      assert.equal(fs.existsSync(tracePath), false);

      // Custom agent effort override is denied
      const overrideRes = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: {
          subagent_type: "reviewer",
          effort: "low",
          prompt: "Review src/auth.ts:1-50 SECRET_SHOULD_NOT_BE_LOGGED",
        },
      });
      assert.equal(overrideRes?.hookSpecificOutput.permissionDecision, "deny");
      assert.match(overrideRes?.hookSpecificOutput.permissionDecisionReason, /already pins its model\/effort tier/);

      // Clean custom agent dispatch allowed
      const okRes = runHook(hookPath, {
        tool_name: "Agent",
        tool_input: {
          subagent_type: "reviewer",
          prompt: "Review src/auth.ts:1-50 ANOTHER_SECRET_PROMPT_BODY",
        },
      });
      assert.equal(okRes, null);

      // Always-on trace file exists, captures both decisions, and never logs prompt text
      assert.equal(fs.existsSync(tracePath), true);
      const rawTrace = fs.readFileSync(tracePath, "utf8");
      assert.doesNotMatch(rawTrace, /SECRET_SHOULD_NOT_BE_LOGGED/);
      assert.doesNotMatch(rawTrace, /ANOTHER_SECRET_PROMPT_BODY/);
      const rows = rawTrace
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      assert.equal(rows.length, 2);
      assert.equal(rows[0]!.decision, "deny");
      assert.equal(rows[0]!.subagent_type, "reviewer");
      assert.equal(rows[0]!.effort, "low");
      assert.equal(rows[1]!.decision, "allow");
      assert.equal(rows[1]!.subagent_type, "reviewer");
      assert.equal(rows[1]!.reason, null);
      assert.equal(typeof rows[1]!.prompt_chars, "number");
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  });
});
