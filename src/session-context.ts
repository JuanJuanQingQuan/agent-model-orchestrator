#!/usr/bin/env node
/**
 * Non-invasive SessionStart hook emitting static `hookSpecificOutput.additionalContext`
 * for both Claude Code and Codex without modifying CLAUDE.md or AGENTS.md.
 *
 * Reads `agent-context.config.json` from the same directory (written by install).
 * Output is strictly static for a given config so prefix KV caches stay warm across
 * startup, resume, clear, compact, and fork events.
 *
 * Fails open on malformed config/input so session startup is never blocked.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface RoleSummary {
  model: string;
  effort: string;
  readOnly: boolean;
  purpose: string;
}

export interface SessionContextConfig {
  runtime: "claude" | "codex";
  roles: Record<string, RoleSummary>;
  autoDelegate?: boolean;
  bannedModels?: string[];
  bannedPairs?: string[];
  language?: string;
}

function loadConfig(): SessionContextConfig | null {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const cfgPath = path.join(selfDir, "agent-context.config.json");
  if (!fs.existsSync(cfgPath)) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const obj = raw as Record<string, unknown>;
    if (obj.runtime !== "claude" && obj.runtime !== "codex") {
      return null;
    }
    if (!obj.roles || typeof obj.roles !== "object" || Array.isArray(obj.roles)) {
      return null;
    }
    return obj as unknown as SessionContextConfig;
  } catch {
    return null;
  }
}

function renderContext(cfg: SessionContextConfig): string {
  const roleLines = Object.entries(cfg.roles).map(([name, info]) => {
    const ro = info.readOnly ? ", read-only" : "";
    return `- \`${name}\` (\`${info.model}:${info.effort}\`${ro}): ${info.purpose}`;
  });

  const isClaude = cfg.runtime === "claude";
  const dispatchTool = isClaude ? "`Agent`" : "`spawn_agent`";
  const resumeTool = isClaude ? "`SendMessage`" : "`send_input`";
  const forkNote = isClaude
    ? " For same-model parallel/background work needing full history and prompt cache, use `subagent_type: \"fork\"`."
    : " Codex supports `fork_turns` on `spawn_agent` (`\"all\"` inherits parent history even when switching to the role's model, paying one cold-start prefill; `\"none\"` starts a clean isolated window). Use `fork_turns: \"none\"` for noisy log/repo scans (`scout`) or independent `worker` tasks, and keep `\"all\"` when parent context is directly needed (e.g. targeted `reviewer` / continuation).";

  const roleParam = isClaude ? "`subagent_type`" : "`agent_type`";
  const defaultRuleNote = isClaude
    ? "this overrides the default reluctance to spawn subagents"
    : "this overrides the default prohibition on spawning sub-agents";

  const headerLines =
    cfg.autoDelegate === true
      ? [
          `[agent-model-orchestrator] Multi-model subagent orchestration is active. The user has explicitly authorized and requested automatic subagent delegation via ${dispatchTool} for the matching scenarios below (${defaultRuleNote}).`,
          `Dispatch ${dispatchTool} (pass ${roleParam} directly; do NOT override model/effort) when a task matches one of these scenarios:`,
          "- `scout`: read-only log/trace triage, multi-file config/env/dependency scans, or call-chain discovery.",
          "- `worker`: well-defined feature/bugfix + unit tests within explicit target files and contracts; spawn multiple `worker` agents in parallel in the same turn for 2+ independent disjoint tasks.",
          "- `reviewer` / `reviewer-logic`: targeted read-only review on exact files or diffs — use `reviewer` for architecture/cross-file contracts/config fallback/data compatibility, and `reviewer-logic` for logic/concurrency/error-handling/security/repro tests; default to 1 best-fit reviewer (use both only for large cross-cutting or explicit dual-dimension reviews).",
          "- `writer`: technical reports, architecture audits, or design docs without modifying business source code — let `writer` read source files directly instead of chaining multiple scout hops first.",
          "Hand off early once target files and scope are clear; do NOT pre-solve or duplicate the full implementation or review in the main session before delegating.",
          "Do NOT dispatch for single-file trivial fixes, tightly coupled tiny refactors, or 1-2 direct file reads — complete those directly in the main session.",
        ]
      : [
          "[agent-model-orchestrator] Multi-model subagent orchestration is active.",
          `Default to completing coupled or short tasks directly in the main session. Dispatch ${dispatchTool} only for high-volume read-only reconnaissance, 2+ independent parallel tasks with disjoint write sets, or a focused final review.`,
          "When delegating, hand off early once target files and scope are clear rather than pre-solving or duplicating the full work in the main session first.",
        ];

  const lines = [
    ...headerLines,
    "Configured roles:",
    ...roleLines,
    `Context-passing protocol:${forkNote} When switching models, pack 5 items (target files, key snippets/contracts, exact verification command, allowed scope, stop/re-plan conditions) and pass pointers (\`file:line\` / \`git diff\`) instead of pasting long history. Reuse an active subagent via ${resumeTool} for follow-ups.`,
    "Never accept unverified \"done\" claims; ground completion in exact file paths, diffs, and command output.",
  ];

  const bannedModels = (cfg.bannedModels ?? []).filter(Boolean);
  const bannedPairs = (cfg.bannedPairs ?? []).filter(Boolean);
  if (bannedModels.length > 0 || bannedPairs.length > 0) {
    const parts: string[] = [];
    if (bannedModels.length > 0) parts.push(`models: ${bannedModels.join(", ")}`);
    if (bannedPairs.length > 0) parts.push(`pairs: ${bannedPairs.join(", ")}`);
    lines.push(`Disallowed by guard policy — ${parts.join("; ")}.`);
  }

  if (cfg.language) {
    lines.push(`Preferred response language: ${cfg.language}.`);
  }

  return lines.join("\n");
}

function main(): void {
  const cfg = loadConfig();
  if (!cfg) {
    process.exit(0);
  }
  const output = {
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: renderContext(cfg),
    },
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  main();
} catch {
  process.exit(0);
}
