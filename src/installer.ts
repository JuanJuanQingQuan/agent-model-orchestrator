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

interface ClaudeSettings {
  hooks?: {
    PreToolUse?: HookMatcherEntry[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const GUARD_SRC_PATH = path.join(THIS_DIR, "agent-guard.js");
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

function readSettings(settingsPath: string): ClaudeSettings {
  if (!fs.existsSync(settingsPath)) {
    return {};
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${settingsPath}`);
  }
  return parsed as ClaudeSettings;
}

function matchesHookEntry(entry: HookMatcherEntry, hookCmd: string): boolean {
  return (
    entry.matcher === "Agent" &&
    Array.isArray(entry.hooks) &&
    entry.hooks.some((h) => h.command === hookCmd)
  );
}

export function installClaude(options: InstallOptions): void {
  const claudeHome = expandHome(options.claudeHome);
  const agentsDir = path.join(claudeHome, "agents");
  const hooksDir = path.join(claudeHome, "hooks");
  const settingsPath = path.join(claudeHome, "settings.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const guardCfgDst = path.join(hooksDir, "agent-guard.config.json");

  for (const role of ROLE_NAMES) {
    const spec = options.roles[role];
    const { model, effort } = spec
      ? parseModelEffort(spec, role)
      : ROLES[role].defaultClaude;
    const content = renderClaudeAgent(role, model, effort, options.language);
    writeText(path.join(agentsDir, `${role}.md`), content, options.dryRun);
  }

  if (options.noHook) {
    return;
  }

  const guardSrc = fs.readFileSync(GUARD_SRC_PATH, "utf8");
  writeText(guardDst, guardSrc, options.dryRun, true);

  const guardCfg = {
    custom_agents: [...ROLE_NAMES],
    banned_models: options.banModel,
    banned_model_efforts: options.banPair,
    min_worker_prompt_chars: options.minWorkerChars,
    require_explicit_on_generic: !options.allowImplicitGeneric,
  };
  writeText(guardCfgDst, `${JSON.stringify(guardCfg, null, 2)}\n`, options.dryRun);

  const hookCmd = formatHookCommand(guardDst);
  const data = readSettings(settingsPath);
  const hooks = data.hooks ?? {};
  const pre = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];

  if (pre.some((entry) => matchesHookEntry(entry, hookCmd))) {
    console.log(`hook already registered in ${settingsPath}`);
    return;
  }

  pre.push({
    matcher: "Agent",
    hooks: [{ type: "command", command: hookCmd, timeout: 5 }],
  });
  hooks.PreToolUse = pre;
  data.hooks = hooks;

  backupFile(settingsPath, options.dryRun);
  writeText(settingsPath, `${JSON.stringify(data, null, 2)}\n`, options.dryRun);
}

export function uninstallClaude(dryRun: boolean, rawClaudeHome: string): void {
  const claudeHome = expandHome(rawClaudeHome);
  const agentsDir = path.join(claudeHome, "agents");
  const hooksDir = path.join(claudeHome, "hooks");
  const settingsPath = path.join(claudeHome, "settings.json");
  const guardDst = path.join(hooksDir, "agent-guard.mjs");
  const hookCmd = formatHookCommand(guardDst);

  for (const role of ROLE_NAMES) {
    removeFile(path.join(agentsDir, `${role}.md`), dryRun);
  }
  removeFile(guardDst, dryRun);
  removeFile(path.join(hooksDir, "agent-guard.config.json"), dryRun);

  if (!fs.existsSync(settingsPath)) {
    return;
  }
  const data = readSettings(settingsPath);
  const pre = data.hooks?.PreToolUse;
  if (!Array.isArray(pre)) {
    return;
  }
  const nextPre = pre.filter((entry) => !matchesHookEntry(entry, hookCmd));
  if (nextPre.length !== pre.length && data.hooks) {
    data.hooks.PreToolUse = nextPre;
    backupFile(settingsPath, dryRun);
    writeText(settingsPath, `${JSON.stringify(data, null, 2)}\n`, dryRun);
  }
}

export function installCodex(options: InstallOptions): void {
  const codexHome = expandHome(options.codexHome);
  const agentsDir = path.join(codexHome, "agents");

  for (const role of ROLE_NAMES) {
    const spec = options.roles[role];
    let model: string;
    let effort: string;
    if (spec) {
      ({ model, effort } = parseModelEffort(spec, role));
    } else {
      if (!options.defaultCodexModel) {
        throw new Error(
          `Codex target requires --${role} <model>:<effort> or --default-codex-model <model>.`,
        );
      }
      model = options.defaultCodexModel;
      effort = ROLES[role].defaultCodexEffort;
    }
    const content = renderCodexAgent(role, model, effort, options.language);
    writeText(path.join(agentsDir, `${role}.toml`), content, options.dryRun);
  }
}

export function uninstallCodex(dryRun: boolean, rawCodexHome: string): void {
  const codexHome = expandHome(rawCodexHome);
  const agentsDir = path.join(codexHome, "agents");
  for (const role of ROLE_NAMES) {
    removeFile(path.join(agentsDir, `${role}.toml`), dryRun);
  }
}
