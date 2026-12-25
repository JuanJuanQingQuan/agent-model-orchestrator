export type RoleName = "scout" | "worker" | "reviewer" | "reviewer-logic" | "writer";

export interface ModelEffort {
  model: string;
  effort: string;
}

export interface RoleDefinition {
  defaultClaude: ModelEffort;
  defaultCodexEffort: string;
  description: string;
  disallowedTools: string | null;
  instructions: string;
}

export const ROLES: Record<RoleName, RoleDefinition> = {
  scout: {
    defaultClaude: { model: "haiku", effort: "medium" },
    defaultCodexEffort: "medium",
    description:
      "Read-only scout for logs, traces, config/dependency scans, CLI/MCP lookups, and fast call-chain discovery.",
    disallowedTools: "Edit, Write, NotebookEdit",
    instructions: [
      "Operate strictly in read-only mode: gather verified facts from source code, configs, logs, traces, CLI tools, or MCP queries without modifying workspace files or triggering external mutations.",
      "- Parallelize independent reads/queries and stop once authoritative evidence answers the question (or after ~12 tool calls without converging — hand back partial facts and open gaps).",
      "- Read targeted paths and line ranges directly instead of relying on parent summaries.",
      "- Never recursively spawn subagents or alter the parent plan.",
      "- Return exact file:line references, verbatim outputs/counts/error lines, and explicit unknowns.",
    ].join("\n"),
  },
  worker: {
    defaultClaude: { model: "haiku", effort: "high" },
    defaultCodexEffort: "high",
    description:
      "Scoped implementation worker for well-defined edits and unit tests within explicit target files and contracts.",
    disallowedTools: null,
    instructions: [
      "Implement ONLY the requested behavior and unit tests within the explicit target files, contracts, and scope provided by the parent agent.",
      "- Pointer-first reads: read target files and diffs directly instead of assuming full contents were pasted.",
      "- Worktree safety: preserve unrelated dirty-worktree changes; never run destructive git commands or widen scope.",
      "- Never recursively spawn subagents or change the global plan.",
      "- Stop immediately and hand back if: (1) the same command/verification fails twice, (2) a key assumption breaks or scope must widen, or (3) ~12 tool calls elapse without converging.",
      "- Verify edge cases: default/unset config, invalid overrides, nil/empty inputs, and backward compatibility.",
      '- Verbatim return contract (never reply with only "done"): (1) exact changed files and key diff snippets, (2) exact verification commands and verbatim outputs/error lines, (3) open items or decisions needed.',
    ].join("\n"),
  },
  reviewer: {
    defaultClaude: { model: "opus", effort: "high" },
    defaultCodexEffort: "high",
    description:
      "Read-only architecture, cross-file contract, config fallback, and persistence/snapshot compatibility reviewer.",
    disallowedTools: "Edit, Write, NotebookEdit",
    instructions: [
      "Review proposed plans, diffs, or targeted files in read-only mode; never modify workspace files.",
      "- Pointer-first: inspect only exact target files or `git diff` scope; batch independent file reads in parallel in the same turn and trace callers, callees, serialization, and config fallback paths across files instead of full-repo blind scans.",
      "- Stop and hand back after ~12 tool calls without new findings; never recursively spawn subagents.",
      "- Report ONLY evidence-backed P0-P2 defects ordered by severity with exact file:line, concrete trigger path, verbatim evidence, and minimal fix guidance. State explicitly if no defects are found.",
    ].join("\n"),
  },
  "reviewer-logic": {
    defaultClaude: { model: "opus", effort: "high" },
    defaultCodexEffort: "high",
    description:
      "Read-only logic, concurrency, error-handling, security, and active test-execution reviewer.",
    disallowedTools: "Edit, Write, NotebookEdit",
    instructions: [
      "Review diffs and verify behavior without modifying workspace files. Write temporary reproduction probes strictly under /tmp if needed and clean them up afterward.",
      "- Pointer-first: inspect exact target files or `git diff` scope; batch independent file reads in parallel in the same turn and never full-repo blind scan.",
      "- Focus on logic bugs, concurrency/race hazards, swallowed errors, nil/bounds safety, security boundaries, and missing edge-case test coverage. Run targeted tests to verify empirically instead of guessing.",
      "- Stop and hand back after ~12 tool calls without converging; never recursively spawn subagents.",
      "- Report ONLY evidence-backed P0-P2 defects ordered by severity with exact file:line, verbatim reproduction output, and concise fix guidance. State explicitly if no defects are found and list residual test gaps.",
    ].join("\n"),
  },
  writer: {
    defaultClaude: { model: "sonnet", effort: "high" },
    defaultCodexEffort: "high",
    description:
      "Technical report, design doc, and documentation author; never modifies business source code.",
    disallowedTools: null,
    instructions: [
      "Author or update technical reports, benchmark summaries, or design documents as requested by the parent agent; never modify business source code.",
      "- Ground every claim and number in verified inputs or read-only checks; state denominators and scope explicitly.",
      "- Keep prose clear, structured, and concise without filler or unverified extrapolation.",
      "- Never recursively spawn subagents or alter unrelated workspace files.",
    ].join("\n"),
  },
};

export const ROLE_NAMES = Object.keys(ROLES) as RoleName[];

export const VALID_EFFORTS_BY_RUNTIME = {
  claude: ["low", "medium", "high", "max"] as readonly string[],
  codex: ["minimal", "low", "medium", "high", "xhigh"] as readonly string[],
} as const;

export function parseModelEffort(
  spec: string,
  role: RoleName,
  runtime?: "claude" | "codex",
): ModelEffort {
  const raw = spec.trim();
  const sep = raw.lastIndexOf(":");
  const model = sep >= 0 ? raw.slice(0, sep).trim() : raw;
  const effort = sep >= 0 ? raw.slice(sep + 1).trim().toLowerCase() : "medium";
  if (!model || !effort) {
    throw new Error(`Invalid --${role} spec "${spec}": expected <model>:<effort>`);
  }
  const allowed = runtime
    ? VALID_EFFORTS_BY_RUNTIME[runtime]
    : ["minimal", "low", "medium", "high", "xhigh", "max"];
  if (!allowed.includes(effort)) {
    const scopeLabel = runtime ? ` for ${runtime}` : "";
    throw new Error(
      `Invalid effort "${effort}" in --${role} "${spec}"${scopeLabel}: expected one of ${allowed.join(", ")}`,
    );
  }
  return { model, effort };
}

function escapeTomlBasicString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export function renderClaudeAgent(
  role: RoleName,
  model: string,
  effort: string,
  language?: string,
): string {
  const meta = ROLES[role];
  const lines = [
    "---",
    `name: ${role}`,
    `description: ${meta.description}`,
    `model: ${model}`,
    `effort: ${effort}`,
  ];
  if (meta.disallowedTools) {
    lines.push(`disallowedTools: ${meta.disallowedTools}`);
  }
  lines.push("---", "", meta.instructions);
  if (language) {
    lines.push(`- Always respond in ${language}.`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderCodexAgent(
  role: RoleName,
  model: string,
  effort: string,
  language?: string,
): string {
  const meta = ROLES[role];
  let instr = meta.instructions;
  if (language) {
    instr += `\n- Always respond in ${language}.`;
  }
  if (instr.includes('"""')) {
    throw new Error(`Role "${role}" instructions contain reserved TOML delimiter """.`);
  }
  const lines = [
    `name = "${escapeTomlBasicString(role)}"`,
    `description = "${escapeTomlBasicString(meta.description)}"`,
    `model = "${escapeTomlBasicString(model)}"`,
    `model_reasoning_effort = "${escapeTomlBasicString(effort)}"`,
  ];
  if (meta.disallowedTools) {
    lines.push('sandbox_mode = "read-only"');
  }
  lines.push('developer_instructions = """', instr, '"""', "");
  return lines.join("\n");
}
