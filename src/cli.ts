#!/usr/bin/env node
/**
 * Zero-dependency CLI installer for Claude Code & Codex subagent orchestration roles + guard hooks.
 */

import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  SNIPPET_PATH,
  installClaude,
  installCodex,
  uninstallClaude,
  uninstallCodex,
  type InstallOptions,
  type Target,
} from "./installer.js";
import type { RoleName } from "./roles.js";

const VALID_TARGETS = new Set<Target>(["claude", "codex", "all"]);

function printHelp(): void {
  console.log(`Usage: agent-model-orchestrator [options]

Install Claude Code / Codex subagent roles and Agent PreToolUse guard.

Options:
  --target <claude|codex|all>     Target runtime (default: claude)
  --claude-home <path>            Claude config dir (default: ~/.claude)
  --codex-home <path>             Codex config dir (default: ~/.codex)
  --scout <model:effort>          Model:effort for scout (e.g. haiku:medium)
  --worker <model:effort>         Model:effort for worker (e.g. haiku:high)
  --reviewer <model:effort>       Model:effort for reviewer (e.g. opus:high)
  --reviewer-logic <model:effort> Model:effort for reviewer-logic (e.g. opus:high)
  --writer <model:effort>         Model:effort for writer (e.g. sonnet:high)
  --default-codex-model <model>   Fallback model id for Codex roles not specified
  --language <name>               Optional response language constraint
  --ban-model <alias>             Disallow a model alias in agent-guard (repeatable)
  --ban-pair <model:effort>       Disallow a model:effort pair in agent-guard (repeatable)
  --min-worker-chars <n>          Minimum worker prompt length (default: 60)
  --allow-implicit-generic        Allow unnamed Agent calls without model/effort
  --no-hook                       Skip installing PreToolUse guard hook (Claude Code & Codex)
  --no-context-hook               Skip installing SessionStart policy-injection hook
  --auto-delegate                 Opt in to explicit auto-delegation policy in SessionStart (Claude & Codex)
  --dry-run                       Preview actions without writing files
  --uninstall                     Remove installed files and hook entry
  -h, --help                      Show this help message`);
}

function parseCliArgs(argv: string[]): InstallOptions | "help" {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      target: { type: "string", default: "claude" },
      "claude-home": { type: "string", default: path.join(os.homedir(), ".claude") },
      "codex-home": { type: "string", default: path.join(os.homedir(), ".codex") },
      scout: { type: "string" },
      worker: { type: "string" },
      reviewer: { type: "string" },
      "reviewer-logic": { type: "string" },
      writer: { type: "string" },
      "default-codex-model": { type: "string" },
      language: { type: "string" },
      "ban-model": { type: "string", multiple: true, default: [] },
      "ban-pair": { type: "string", multiple: true, default: [] },
      "min-worker-chars": { type: "string", default: "60" },
      "allow-implicit-generic": { type: "boolean", default: false },
      "no-hook": { type: "boolean", default: false },
      "no-context-hook": { type: "boolean", default: false },
      "auto-delegate": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      uninstall: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    return "help";
  }

  const target = values.target as Target;
  if (!VALID_TARGETS.has(target)) {
    throw new Error(`Invalid --target "${values.target}": expected claude, codex, or all.`);
  }

  const minWorkerChars = Number(values["min-worker-chars"]);
  if (!Number.isInteger(minWorkerChars) || minWorkerChars < 0) {
    throw new Error(
      `Invalid --min-worker-chars "${values["min-worker-chars"]}": expected a non-negative integer.`,
    );
  }

  const roles: Partial<Record<RoleName, string>> = {};
  if (values.scout !== undefined) roles.scout = values.scout;
  if (values.worker !== undefined) roles.worker = values.worker;
  if (values.reviewer !== undefined) roles.reviewer = values.reviewer;
  if (values["reviewer-logic"] !== undefined) roles["reviewer-logic"] = values["reviewer-logic"];
  if (values.writer !== undefined) roles.writer = values.writer;

  const opts: InstallOptions = {
    target,
    claudeHome: values["claude-home"],
    codexHome: values["codex-home"],
    roles,
    banModel: values["ban-model"],
    banPair: values["ban-pair"],
    minWorkerChars,
    allowImplicitGeneric: values["allow-implicit-generic"],
    noHook: values["no-hook"],
    noContextHook: values["no-context-hook"],
    autoDelegate: values["auto-delegate"],
    dryRun: values["dry-run"],
    uninstall: values.uninstall,
  };
  if (values["default-codex-model"] !== undefined) {
    opts.defaultCodexModel = values["default-codex-model"];
  }
  if (values.language !== undefined) {
    opts.language = values.language;
  }
  return opts;
}

function main(): void {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed === "help") {
    printHelp();
    return;
  }

  if (parsed.uninstall) {
    if (parsed.target === "claude" || parsed.target === "all") {
      uninstallClaude(parsed.dryRun, parsed.claudeHome);
    }
    if (parsed.target === "codex" || parsed.target === "all") {
      uninstallCodex(parsed.dryRun, parsed.codexHome);
    }
    return;
  }

  if (parsed.target === "claude" || parsed.target === "all") {
    installClaude(parsed);
  }
  if (parsed.target === "codex" || parsed.target === "all") {
    installCodex(parsed);
  }

  console.log(
    `\nNote: CLAUDE.md / AGENTS.md are never modified. ${parsed.noContextHook ? `Optional rule snippet: ${SNIPPET_PATH}` : "Static policy is injected non-invasively via SessionStart hook."}`,
  );
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`error: ${message}`);
  process.exit(1);
}
