# agent-model-orchestrator

[English](README.md) | 简体中文

面向 **Claude Code** 与 **Codex** 的零运行时依赖 **Node.js + TypeScript** 多模型子代理一键安装包。安装时直接传入各角色对应的 `<model>:<effort>`，即可生成 5 个专用角色文件，并自动为 Claude Code 安装、挂载确定性的 `PreToolUse` 硬卡口 hook（`agent-guard.mjs`）。

配套仓库：[dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator)（用于 DeepSeek Harness 的同轨迹运行时切换插件）。

## 工作与 Hook 流程

这套安装包不改写你的 `CLAUDE.md` / `AGENTS.md`，而是借助两个 CLI 原生的 hook 与角色文件，把**策略注入**、**硬卡口拦截**和**子代理执行**串起来：

```mermaid
flowchart TB
    U["用户提问"] --> SS["SessionStart Hook<br/>agent-context.mjs"]
    SS -. "静态 additionalContext<br/>(不改 CLAUDE.md / AGENTS.md)" .-> M["主会话<br/>(短链路 / 强耦合直接完成)"]

    M --> |"Claude Code: Agent"| G["PreToolUse Hook<br/>agent-guard.mjs"]
    G --> |"拦截: 禁用模型/缺参数/满仓盲扫"| M
    G --> |"放行"| CR["~/.claude/agents/*.md<br/>(scout, worker, reviewer,<br/>reviewer-logic, writer)"]

    M --> |"Codex: spawn_agent"| GX["PreToolUse Hook<br/>agent-guard.mjs"]
    GX --> |"拦截: 禁用模型/缺参数/满仓盲扫"| M
    GX --> |"放行"| XR["~/.codex/agents/*.toml<br/>(scout / reviewer / reviewer-logic<br/>自动加只读沙盒)"]

    M -. "Claude: fork (锁同模型)<br/>Codex: fork_turns='all' (可换模型)" .-> F["历史继承旁路"]
    CR --> |"5 要素短打包 + 路径/Diff 指针"| R["真实证据回传<br/>(文件、Diff、命令输出)"]
    XR --> |"5 要素短打包 + 路径/Diff 指针"| R
    R --> M
```

- **`SessionStart`（`agent-context.mjs`）**：只在 `startup | resume | clear | compact | fork` 注入一次完全相同的静态策略，不污染规则文件、不每轮重复耗 Token，`--uninstall` 一键摘除。
- **`PreToolUse`（`agent-guard.mjs`，Claude Code & Codex）**：在真正发出子代理请求前，硬拦截禁用模型/档位、通用调用缺参、信息不全的 `worker` 和满仓盲扫的 `reviewer`（分别匹配 Claude Code `Agent` 与 Codex `spawn_agent`）。
- **只读沙盒（Codex）**：`scout`、`reviewer`、`reviewer-logic` 自动写入 `sandbox_mode = "read-only"`。

派发决策树、冷启动权衡与上下文传递原理见设计文档：[docs/DESIGN.zh-CN.md](docs/DESIGN.zh-CN.md) | [docs/DESIGN.md](docs/DESIGN.md)。

## 环境要求

- Node.js `>= 20`
- 零运行时 npm 依赖（仅开发与构建期使用 `typescript` 和 `@types/node`）

## 安装内容

- **5 个角色模板**（按安装参数渲染模型与推理档位）：
  - `scout`：只读侦察、日志与轨迹排查、配置依赖扫描、调用链摸底（约 12 轮止损）
  - `worker`：限定范围实现与单测，内置连败 2 次/约 12 轮停手与原文回传 Diff/报错契约
  - `reviewer`：只读审查跨文件契约、配置默认/非法值回退与数据兼容
  - `reviewer-logic`：只读审查逻辑、并发、错误处理与安全边界，可跑定向测试或在 `/tmp` 写最小复现
  - `writer`：技术报告与方案文档撰写（不改业务源码）
- **Claude Code `PreToolUse` 硬卡口（`~/.claude/hooks/agent-guard.mjs`）**：
  - 编译为独立 ESM 单文件（`~/.claude/hooks/` 下无需 `package.json` 即可运行）；
  - 禁止对已配置的自定义角色（`scout` / `worker` / `reviewer` / `reviewer-logic` / `writer`）覆写 `model` 或 `effort`，守住预设档位边界；
  - 按 `--ban-model` / `--ban-pair` 拦截禁用模型或 `model:effort` 组合；
  - 通用 / 未命名 `Agent` 调用强制显式传入 `model` 和 `effort`（自定义角色与 `fork` 放行）；
  - 派 `worker` 必须携带目标文件指针与验收/测试关键词；
  - 派 `reviewer` / `reviewer-logic` 必须携带精确文件或 `diff` 指针，挡住满仓盲扫；
  - **常开脱敏账本（`~/.claude/hooks/agent-guard-trace.jsonl`）**：每次 `Agent` 派发判定自动追加一行脱敏元数据（`ts`、`subagent_type`、`model`、`effort`、`decision`、`reason`、`prompt_chars`，绝不落盘 `prompt` 正文），失败静默吞错不阻断工具调用；
  - 安装期自动校验各角色 `effort` 合法档位，并在写入后对 hook 做冷启动自检；幂等写入 `~/.claude/settings.json` 并自动备份，异常输入 fail-open，绝不影响用户已有 hook。
- **无侵入 `SessionStart` 上下文注入 hook（`hooks/agent-context.mjs`）**：
  - 同时支持 Claude Code（`settings.json`）与 Codex（`hooks.json`），在 `startup | resume | clear | compact | fork` 注入静态 `hookSpecificOutput.additionalContext`，完全不改 `CLAUDE.md` / `AGENTS.md`；
  - 传入 `--auto-delegate`（默认关闭，需用户显式开启）后，才注入用户授权声明、5 角色正向触发矩阵及防误拆/防过度扇出约束，让 `Agent` / `spawn_agent` 按场景自动触发；
  - 若你已在自己的规则文件里维护了同等策略，传入 `--no-context-hook` 即可避免双份注入；
  - Codex 侧绝不伪造 `[hooks.state] trusted_hash`，安装后在 Codex 内确认一次信任即可。
- **Codex 只读角色自动加沙盒**：`scout`、`reviewer`、`reviewer-logic` 自动写入 `sandbox_mode = "read-only"`。
- **可选规则片段**：[rules/snippet.md](rules/snippet.md)（仅作手工参考，绝不自动写入）。

## 让 Agent 自主安装与适配

把下面这段话直接发给你的 Claude Code 或 Codex 即可：

```text
阅读 https://github.com/JuanJuanQingQuan/agent-model-orchestrator/blob/main/AGENT_INSTALL.md，先检查我本机的 Claude Code / Codex 配置与可用模型，给出角色映射方案等我确认，再编译、安装并验收，不要覆盖我原有的 hook 或规则。
```

完整引导见 [AGENT_INSTALL.md](AGENT_INSTALL.md)。

## 快速使用

```bash
npm install
npm run build
```

### 安装到 Claude Code

```bash
node dist/cli.js --target claude \
  --scout haiku:medium \
  --worker haiku:high \
  --reviewer opus:high \
  --reviewer-logic opus:high \
  --writer sonnet:high \
  --ban-model deprecated-alias \
  --ban-pair opus:low
```

### 安装到 Codex

```bash
node dist/cli.js --target codex \
  --scout <fast-model>:medium \
  --worker <fast-model>:high \
  --reviewer <strong-model>:high \
  --reviewer-logic <strong-model>:high \
  --writer <balanced-model>:high
```

也可传入 `--default-codex-model <model>` 统一填充未单独指定的角色；请确认 `~/.codex/config.toml` 中已开启 `[features] multi_agent = true`。

### 预览与卸载

```bash
node dist/cli.js --target all --default-codex-model <model> --dry-run
node dist/cli.js --target claude --uninstall
node dist/cli.js --target codex --uninstall
```

## 开发与测试

```bash
npm run typecheck
npm test
```

## 许可证

MIT
