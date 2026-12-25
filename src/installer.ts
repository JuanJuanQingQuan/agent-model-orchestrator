import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROLE_NAMES,
  ROLES,
  parseModelEffort,
  renderClaudeAgent,
  renderCodexAgent,
  type ModelEffort,
  type RoleName,
} from "./roles.js";

export type Target = "claude" | "codex" | "all";

export interface InstallOptions {
  target: Target;
  claudeHome: string;
  codexHome: string;
  roles: Partial<Record<RoleName, string>>;
  defaultCodexModel?: string;
  language?: string;
  banModel: string[];
  banPair: string[];
  minWorkerChars: number;
  allowImplicitGeneric: boolean;
  noHook: boolean;
  noContextHook: boolean;
  autoDelegate: boolean;
  dryRun: boolean;
  uninstall: boolean;
}

interface HookCommandEntry {
  type?: string;
  command?: string;
  timeout?: number;
  [key: string]: unknown;
}

interface HookMatcherEntry {
  matcher?: string;
  hooks?: HookCommandEntry[];
  [key: string]: unknown;
}

interface HooksConfigFile {
  hooks?: {
    PreToolUse?: HookMatcherEntry[];
    SessionStart?: HookMatcherEntry[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const GUARD_SRC_PATH = path.join(THIS_DIR, "agent-guard.js");
export const CONTEXT_SRC_PATH = path.join(THIS_DIR, "session-context.js");
export const SNIPPET_PATH = path.resolve(THIS_DIR, "..", "rules", "snippet.md");

export function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

function formatHookCommand(scriptPath: string): string {
  return /\s/.test(scriptPath) ? `node "${scriptPath}"` : `node ${scriptPath}`;
}

function backupFile(filePath: string, dryRun: boolean): void {
  if (!fs.existsSync(filePath) || dryRun) {
    return;
  }
  fs.copyFileSync(filePath, `${filePath}.bak-orchestrator`);
}

function writeText(
  filePath: string,
  content: string,
  dryRun: boolean,
  executable = false,
): void {
  if (dryRun) {
    console.log(`[dry-run] write ${filePath} (${Buffer.byteLength(content, "utf8")} bytes)`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  if (executable) {
    fs.chmodSync(filePath, 0o755);
  }
  console.log(`wrote ${filePath}`);
}

function removeFile(filePath: string, dryRun: boolean): void {
  if (!fs.existsSync(filePath)) {
    return;
  }
  if (dryRun) {
    console.log(`[dry-run] remove ${filePath}`);
    return;
  }
  fs.unlinkSync(filePath);
  console.log(`removed ${filePath}`);
}

function readJsonObject(filePath: string): HooksConfigFile {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed as HooksConfigFile;
}

function matchesCommandEntry(
  entry: HookMatcherEntry,
  hookCmd: string,
  matcher?: string,
): boolean {
  if (matcher !== undefined && entry.matcher !== matcher) {
    return false;
  }
  return Array.isArray(entry.hooks) && entry.hooks.some((h) => h.command === hookCmd);
}

function registerHookEntry(
  configPath: string,
  eventName: "PreToolUse" | "SessionStart",
  hookCmd: string,
  dryRun: boolean,
  matcher?: string,
): void {
  const data = readJsonObject(configPath);
  const hooks = data.hooks ?? {};
  const list = Array.isArray(hooks[eventName]) ? hooks[eventName]! : [];

  if (list.some((entry) => matchesCommandEntry(entry, hookCmd, matcher))) {
    console.log(`${eventName} hook already registered in ${configPath}`);
    return;
  }

  const newEntry: HookMatcherEntry = {
    ...(matcher !== undefined ? { matcher } : {}),
    hooks: [{ type: "command", command: hookCmd, timeout: 5 }],
  };
  list.push(newEntry);
  hooks[eventName] = list;
  data.hooks = hooks;

  backupFile(configPath, dryRun);
  writeText(configPath, `${JSON.stringify(data, null, 2)}\n`, dryRun);
}

function unregisterHookEntry(
  configPath: string,
  eventName: "PreToolUse" | "SessionStart",
  hookCmd: string,
  dryRun: boolean,
  matcher?: string,
): void {
  if (!fs.existsSync(configPath)) {
    return;
  }
  const data = readJsonObject(configPath);
  const list = data.hooks?.[eventName];
  if (!Array.isArray(list)) {
    return;
  }
  const nextList = list.filter((entry) => !matchesCommandEntry(entry, hookCmd, matcher));
  if (nextList.length !== list.length && data.hooks) {
    data.hooks[eventName] = nextList;
    backupFile(configPath, dryRun);
    writeText(configPath, `${JSON.stringify(data, null, 2)}\n`, dryRun);
  }
}

function buildContextConfig(
  runtime: "claude" | "codex",
  resolvedRoles: Record<RoleName, ModelEffort>,
  options: InstallOptions,
): Record<string, unknown> {
  const rolesSummary: Record<string, unknown> = {};
  for (const role of ROLE_NAMES) {
    const meta = ROLES[role];
    rolesSummary[role] = {
      model: resolvedRoles[role].model,
      effort: resolvedRoles[role].effort,
      readOnly: meta.disallowedTools !== null,
      purpose: meta.description,
    };
  }
  const cfg: Record<string, unknown> = {
    runtime,
    roles: rolesSummary,
    autoDelegate: options.autoDelegate,
  };
  if (runtime === "claude" || options.banModel.length > 0 || options.banPair.length > 0) {
    cfg.bannedModels = options.banModel;
    cfg.bannedPairs = options.banPair;
  }
  if (options.language) {
    cfg.language = options.language;
  }
  return cfg;
}

function verifyInstalledHook(
  hookPath: string,
  stdinPayload: unknown,
  expectJson: boolean,
): void {
  const res = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(stdinPayload),
    encoding: "utf8",
    timeout: 5000,
  });
  if (res.status !== 0) {
    throw new Error(
      `Hook verification failed for ${hookPath} (exit ${res.status}): ${res.stderr || res.error?.message || "unknown error"}`,
    );
  }
  if (expectJson) {
    const out = res.stdout.trim();
    if (!out) {
      throw new Error(`Hook verification failed for ${hookPath}: expected JSON output on stdout`);
    }
    try {
      JSON.parse(out);
    } catch (err) {
      throw new Error(
        `Hook verification failed for ${hookPath}: invalid JSON output (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
}

export function installClaude(options: InstallOptions): void {
  const claudeHome = expandHome(options.claudeHome);
  const agentsDir = path.join(claudeHome, "agents");
  const hooksDir = path.join(claudeHome, "hooks");
  const settingsPath = path.join(claudeHome, "settings.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const guardCfgDst = path.join(hooksDir, "agent-guard.config.json");
  const guardTraceDst = path.join(hooksDir, "agent-guard-trace.jsonl");
  const contextDst = path.join(hooksDir, "agent-context.mjs");
  const contextCfgDst = path.join(hooksDir, "agent-context.config.json");

  const resolvedRoles = {} as Record<RoleName, ModelEffort>;
  for (const role of ROLE_NAMES) {
    const spec = options.roles[role];
    const pair = spec ? parseModelEffort(spec, role, "claude") : ROLES[role].defaultClaude;
    resolvedRoles[role] = pair;
    const content = renderClaudeAgent(role, pair.model, pair.effort, options.language);
    writeText(path.join(agentsDir, `${role}.md`), content, options.dryRun);
  }

  if (!options.noHook) {
    const guardSrc = fs.readFileSync(GUARD_SRC_PATH, "utf8");
    writeText(guardDst, guardSrc, options.dryRun, true);

    const guardCfg = {
      custom_agents: [...ROLE_NAMES],
      banned_models: options.banModel,
      banned_model_efforts: options.banPair,
      min_worker_prompt_chars: options.minWorkerChars,
      require_explicit_on_generic: !options.allowImplicitGeneric,
      trace_path: guardTraceDst,
    };
    writeText(guardCfgDst, `${JSON.stringify(guardCfg, null, 2)}\n`, options.dryRun);

    registerHookEntry(settingsPath, "PreToolUse", formatHookCommand(guardDst), options.dryRun, "Agent");
    if (!options.dryRun) {
      // Probe non-Agent tool so guard exits cleanly without polluting trace with a synthetic dispatch.
      verifyInstalledHook(guardDst, { tool_name: "Read", tool_input: {} }, false);
    }
  }

  if (!options.noContextHook) {
    const contextSrc = fs.readFileSync(CONTEXT_SRC_PATH, "utf8");
    writeText(contextDst, contextSrc, options.dryRun, true);
    const contextCfg = buildContextConfig("claude", resolvedRoles, options);
    writeText(contextCfgDst, `${JSON.stringify(contextCfg, null, 2)}\n`, options.dryRun);
    registerHookEntry(settingsPath, "SessionStart", formatHookCommand(contextDst), options.dryRun);
    if (!options.dryRun) {
      verifyInstalledHook(contextDst, { hook_event_name: "SessionStart", source: "startup" }, true);
      console.log(
        `claude delegation mode: ${options.autoDelegate ? "auto-delegate (user-authorized)" : "manual (conservative)"}`,
      );
    }
  }
}

export function uninstallClaude(dryRun: boolean, rawClaudeHome: string): void {
  const claudeHome = expandHome(rawClaudeHome);
  const agentsDir = path.join(claudeHome, "agents");
  const hooksDir = path.join(claudeHome, "hooks");
  const settingsPath = path.join(claudeHome, "settings.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const contextDst = path.join(hooksDir, "agent-context.mjs");

  for (const role of ROLE_NAMES) {
    removeFile(path.join(agentsDir, `${role}.md`), dryRun);
  }
  removeFile(guardDst, dryRun);
  removeFile(path.join(hooksDir, "agent-guard.config.json"), dryRun);
  removeFile(contextDst, dryRun);
  removeFile(path.join(hooksDir, "agent-context.config.json"), dryRun);

  unregisterHookEntry(settingsPath, "PreToolUse", formatHookCommand(guardDst), dryRun, "Agent");
  unregisterHookEntry(settingsPath, "SessionStart", formatHookCommand(contextDst), dryRun);
}

export function installCodex(options: InstallOptions): void {
  const codexHome = expandHome(options.codexHome);
  const agentsDir = path.join(codexHome, "agents");
  const hooksDir = path.join(codexHome, "hooks");
  const hooksJsonPath = path.join(codexHome, "hooks.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const guardCfgDst = path.join(hooksDir, "agent-guard.config.json");
  const contextDst = path.join(hooksDir, "agent-context.mjs");
  const contextCfgDst = path.join(hooksDir, "agent-context.config.json");

  const resolvedRoles = {} as Record<RoleName, ModelEffort>;
  for (const role of ROLE_NAMES) {
    const spec = options.roles[role];
    let pair: ModelEffort;
    if (spec) {
      pair = parseModelEffort(spec, role, "codex");
    } else {
      if (!options.defaultCodexModel) {
        throw new Error(
          `Codex target requires --${role} <model>:<effort> or --default-codex-model <model>.`,
        );
      }
      pair = {
        model: options.defaultCodexModel,
        effort: ROLES[role].defaultCodexEffort,
      };
    }
    resolvedRoles[role] = pair;
    const content = renderCodexAgent(role, pair.model, pair.effort, options.language);
    writeText(path.join(agentsDir, `${role}.toml`), content, options.dryRun);
  }

  if (!options.noHook) {
    const guardSrc = fs.readFileSync(GUARD_SRC_PATH, "utf8");
    writeText(guardDst, guardSrc, options.dryRun, true);
    const guardCfg = {
      custom_agents: [...ROLE_NAMES],
      banned_models: options.banModel,
      banned_model_efforts: options.banPair,
      min_worker_prompt_chars: options.minWorkerChars,
      require_explicit_on_generic: !options.allowImplicitGeneric,
      trace_path: path.join(hooksDir, "agent-guard-trace.jsonl"),
    };
    writeText(guardCfgDst, `${JSON.stringify(guardCfg, null, 2)}\n`, options.dryRun);
    registerHookEntry(hooksJsonPath, "PreToolUse", formatHookCommand(guardDst), options.dryRun, "spawn_agent");
    if (!options.dryRun) {
      verifyInstalledHook(guardDst, { tool_name: "Read", tool_input: {} }, false);
    }
  }

  if (!options.noContextHook) {
    const contextSrc = fs.readFileSync(CONTEXT_SRC_PATH, "utf8");
    writeText(contextDst, contextSrc, options.dryRun, true);
    const contextCfg = buildContextConfig("codex", resolvedRoles, options);
    writeText(contextCfgDst, `${JSON.stringify(contextCfg, null, 2)}\n`, options.dryRun);
    registerHookEntry(hooksJsonPath, "SessionStart", formatHookCommand(contextDst), options.dryRun);
    if (!options.dryRun) {
      verifyInstalledHook(contextDst, { hook_event_name: "SessionStart", source: "startup" }, true);
      console.log(
        `codex delegation mode: ${options.autoDelegate ? "auto-delegate (user-authorized)" : "manual (conservative)"}`,
      );
    }
  }

  if (!options.dryRun && (!options.noHook || !options.noContextHook)) {
    console.log(
      "note: Codex tracks hook trust via [hooks.state] trusted_hash in config.toml. Approve the new hook(s) once inside Codex (this installer never fabricates trust hashes).",
    );
  }
}

export function uninstallCodex(dryRun: boolean, rawCodexHome: string): void {
  const codexHome = expandHome(rawCodexHome);
  const agentsDir = path.join(codexHome, "agents");
  const hooksDir = path.join(codexHome, "hooks");
  const hooksJsonPath = path.join(codexHome, "hooks.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const contextDst = path.join(hooksDir, "agent-context.mjs");

  for (const role of ROLE_NAMES) {
    removeFile(path.join(agentsDir, `${role}.toml`), dryRun);
  }
  removeFile(guardDst, dryRun);
  removeFile(path.join(hooksDir, "agent-guard.config.json"), dryRun);
  removeFile(contextDst, dryRun);
  removeFile(path.join(hooksDir, "agent-context.config.json"), dryRun);
  unregisterHookEntry(hooksJsonPath, "PreToolUse", formatHookCommand(guardDst), dryRun, "spawn_agent");
  unregisterHookEntry(hooksJsonPath, "SessionStart", formatHookCommand(contextDst), dryRun);
}
