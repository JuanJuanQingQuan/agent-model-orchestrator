#!/usr/bin/env node
/**
 * Deterministic PreToolUse hook for subagent dispatch on BOTH Claude Code and Codex:
 * - Claude Code: matcher `Agent` (`subagent_type`, `model`, `effort`, `prompt`)
 * - Codex: matcher `spawn_agent` (`agent_type`, `model`, `reasoning_effort`, `message`)
 *
 * Reads optional policy config from `agent-guard.config.json` in the same directory:
 * {
 *   "custom_agents": ["scout", "worker", "reviewer", "reviewer-logic", "writer"],
 *   "banned_models": [],
 *   "banned_model_efforts": [],   // e.g. ["opus:low"]
 *   "min_worker_prompt_chars": 60,
 *   "require_explicit_on_generic": true
 * }
 *
 * Fails open on malformed input so a hook issue never blocks unrelated work.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface GuardConfig {
  custom_agents: string[];
  banned_models: string[];
  banned_model_efforts: string[];
  min_worker_prompt_chars: number;
  require_explicit_on_generic: boolean;
  trace_path: string;
}

interface HookPayload {
  tool_name?: unknown;
  tool_input?: unknown;
}

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TRACE_PATH = path.join(SELF_DIR, "agent-guard-trace.jsonl");

const DEFAULT_CONFIG: GuardConfig = {
  custom_agents: ["scout", "worker", "reviewer", "reviewer-logic", "writer"],
  banned_models: [],
  banned_model_efforts: [],
  min_worker_prompt_chars: 60,
  require_explicit_on_generic: true,
  trace_path: DEFAULT_TRACE_PATH,
};

const FILE_POINTER_RE =
  /(?:[/\\]|\b[\w.-]+\.(?:py|js|mjs|cjs|ts|tsx|jsx|go|rs|java|kt|swift|c|cc|cpp|h|hpp|md|json|ya?ml|toml|sh|sql|css|html|xml)\b|`[^`\n]+`|\bgit\s+diff\b|\bdiff\b)/i;

const VERIFY_HINT_RE =
  /(?:验收|验证|测试|单测|回归|编译|构建|检查|test|pytest|unittest|go\s+test|go\s+build|npm\s+|pnpm\s+|node\s+--|tsc|vitest|cargo\s+test|verify|check|build)/i;

function loadConfig(): GuardConfig {
  const cfg: GuardConfig = {
    ...DEFAULT_CONFIG,
    custom_agents: [...DEFAULT_CONFIG.custom_agents],
    banned_models: [...DEFAULT_CONFIG.banned_models],
    banned_model_efforts: [...DEFAULT_CONFIG.banned_model_efforts],
  };
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const cfgPath = path.join(selfDir, "agent-guard.config.json");
  if (!fs.existsSync(cfgPath)) {
    return cfg;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (Array.isArray(obj.custom_agents)) {
        cfg.custom_agents = obj.custom_agents.map(String);
      }
      if (Array.isArray(obj.banned_models)) {
        cfg.banned_models = obj.banned_models.map(String);
      }
      if (Array.isArray(obj.banned_model_efforts)) {
        cfg.banned_model_efforts = obj.banned_model_efforts.map(String);
      }
      if (
        typeof obj.min_worker_prompt_chars === "number" &&
        Number.isFinite(obj.min_worker_prompt_chars) &&
        obj.min_worker_prompt_chars >= 0
      ) {
        cfg.min_worker_prompt_chars = Math.floor(obj.min_worker_prompt_chars);
      }
      if (typeof obj.require_explicit_on_generic === "boolean") {
        cfg.require_explicit_on_generic = obj.require_explicit_on_generic;
      }
      if (typeof obj.trace_path === "string" && obj.trace_path.trim().length > 0) {
        cfg.trace_path = obj.trace_path.trim();
      }
    }
  } catch {
    // Keep defaults on malformed config so unrelated work is never blocked.
  }
  return cfg;
}

function appendGuardTrace(
  tracePath: string,
  entry: {
    subagent_type: string;
    model: string;
    effort: string;
    decision: "allow" | "deny";
    reason: string | null;
    prompt_chars: number;
  },
): void {
  try {
    fs.mkdirSync(path.dirname(tracePath), { recursive: true });
    const record = {
      ts: new Date().toISOString(),
      subagent_type: entry.subagent_type || null,
      model: entry.model || null,
      effort: entry.effort || null,
      decision: entry.decision,
      reason: entry.reason,
      prompt_chars: entry.prompt_chars,
    };
    fs.appendFileSync(tracePath, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    // Observability must never interrupt or fail a tool call.
  }
}

function deny(
  reason: string,
  tracePath: string,
  meta: { subagent_type: string; model: string; effort: string; prompt_chars: number },
): never {
  appendGuardTrace(tracePath, {
    ...meta,
    decision: "deny",
    reason,
  });
  const output = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `[agent-guard] ${reason}`,
    },
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
  process.exit(0);
}

function readStdin(): string {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function asTrimmedString(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function main(): void {
  let payload: HookPayload;
  try {
    const raw = readStdin();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      process.exit(0);
    }
    payload = parsed as HookPayload;
  } catch {
    process.exit(0);
  }

  const toolName = asTrimmedString(payload.tool_name);
  if (toolName !== "Agent" && toolName !== "spawn_agent") {
    process.exit(0);
  }
  const isCodex = toolName === "spawn_agent";

  if (!payload.tool_input || typeof payload.tool_input !== "object" || Array.isArray(payload.tool_input)) {
    process.exit(0);
  }
  const inp = payload.tool_input as Record<string, unknown>;

  const cfg = loadConfig();
  const customAgents = new Set(cfg.custom_agents.map((x) => x.trim()).filter(Boolean));
  const bannedModels = new Set(cfg.banned_models.map((x) => x.trim().toLowerCase()).filter(Boolean));
  const bannedPairs = new Set(
    cfg.banned_model_efforts.map((x) => x.trim().toLowerCase()).filter(Boolean),
  );
  const minWorkerChars = cfg.min_worker_prompt_chars;

  const subagentType = asTrimmedString(isCodex ? inp.agent_type : inp.subagent_type);
  const model = asTrimmedString(inp.model).toLowerCase();
  const effort = asTrimmedString(isCodex ? inp.reasoning_effort : inp.effort).toLowerCase();
  const prompt = asTrimmedString(isCodex ? inp.message : inp.prompt);
  const effortField = isCodex ? "reasoning_effort" : "effort";
  const meta = {
    subagent_type: subagentType,
    model,
    effort,
    prompt_chars: prompt.length,
  };
  const block = (reason: string): never => deny(reason, cfg.trace_path, meta);

  if (customAgents.has(subagentType) && (model || effort)) {
    const overrides: string[] = [];
    if (model) overrides.push(`model="${model}"`);
    if (effort) overrides.push(`${effortField}="${effort}"`);
    block(
      `Custom agent "${subagentType}" already pins its model/effort tier; remove ${overrides.join(" and ")} override.`,
    );
  }

  if (model && bannedModels.has(model)) {
    block(
      `Model "${model}" is disallowed by agent-guard.config.json. Pick an enabled model alias instead.`,
    );
  }

  if (model && effort && bannedPairs.has(`${model}:${effort}`)) {
    block(
      `Combination "${model}:${effort}" is disallowed by agent-guard.config.json. Use a higher effort tier.`,
    );
  }

  if (
    cfg.require_explicit_on_generic &&
    !customAgents.has(subagentType) &&
    (isCodex || subagentType !== "fork")
  ) {
    const missing: string[] = [];
    if (!model) missing.push("model");
    if (!effort) missing.push(isCodex ? "reasoning_effort" : "effort");
    if (missing.length > 0) {
      const allowed = [...customAgents].sort().join(", ");
      block(
        `Generic ${toolName} call is missing explicit ${missing.join(", ")}. ` +
          `Specify both model and ${effortField}, or dispatch a configured custom agent (${allowed}).`,
      );
    }
  }

  if (subagentType === "worker") {
    const gaps: string[] = [];
    if (prompt.length < minWorkerChars) {
      gaps.push(`prompt too short (<${minWorkerChars} chars)`);
    }
    if (!FILE_POINTER_RE.test(prompt)) {
      gaps.push("missing target file/path pointer");
    }
    if (!VERIFY_HINT_RE.test(prompt)) {
      gaps.push("missing verification/test command");
    }
    if (gaps.length > 0) {
      block(
        `worker dispatch missing required context (${gaps.join(", ")}). ` +
          "Include target files, key code/contracts, verification command, scope bounds, and stop conditions.",
      );
    }
  }

  if (
    (subagentType === "reviewer" || subagentType === "reviewer-logic") &&
    !FILE_POINTER_RE.test(prompt)
  ) {
    block(
      `${subagentType} dispatch missing targeted file or diff pointer (full-repo blind scans are blocked). ` +
        "Pass exact paths, line ranges, or `git diff` scope.",
    );
  }

  appendGuardTrace(cfg.trace_path, {
    ...meta,
    decision: "allow",
    reason: null,
  });
  process.exit(0);
}

main();
