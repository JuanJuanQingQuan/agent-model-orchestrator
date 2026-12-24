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
    : "";

  const lines = [
    "[agent-model-orchestrator] Multi-model subagent orchestration is active.",
    `Default to completing coupled or short tasks directly in the main session. Dispatch ${dispatchTool} only for high-volume read-only reconnaissance, 2+ independent parallel tasks with disjoint write sets, or a focused final review.`,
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
