# agent-model-orchestrator

[English](README.md) | 简体中文

面向 **Claude Code** 与 **Codex** 的零运行时依赖 **Node.js + TypeScript** 多模型子代理一键安装包。安装时直接传入各角色对应的 `<model>:<effort>`，即可生成 5 个专用角色文件，并自动为 Claude Code 安装、挂载确定性的 `PreToolUse` 硬卡口 hook（`agent-guard.mjs`）。

配套仓库：[dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator)（用于 DeepSeek Harness 的同轨迹运行时切换插件）。

## 工作原理

### 1. 无侵入 Hook 与角色协作架构

和直接改写 `CLAUDE.md` / `AGENTS.md` 的模板脚本不同，这套方案利用两个 CLI 原生的 hook 与子代理配置，把**策略注入**、**硬卡口拦截**和**角色执行**拆成三层：

```mermaid
flowchart TB
    U["用户提问"] --> SS["SessionStart Hook<br/>agent-context.mjs"]
    SS -. "静态 additionalContext<br/>(不改 CLAUDE.md / AGENTS.md)" .-> M["主会话<br/>(短链路 / 强耦合直接完成)"]

    M --> |"Claude Code: Agent"| G["PreToolUse Hook<br/>agent-guard.mjs"]
    G --> |"拦截: 禁用模型/缺参数/满仓盲扫"| M
    G --> |"放行"| CR["~/.claude/agents/*.md<br/>(scout, worker, reviewer,<br/>reviewer-logic, writer)"]

    M --> |"Codex: spawn_agent"| XR["~/.codex/agents/*.toml<br/>(scout / reviewer / reviewer-logic<br/>自动加只读沙盒)"]

    M -. "同模型继承全量上下文与缓存" .-> F["fork (Claude Code)"]
    CR --> |"5 要素短打包 + 路径/Diff 指针"| R["真实证据回传<br/>(文件、Diff、命令输出)"]
    XR --> |"5 要素短打包 + 路径/Diff 指针"| R
    R --> M
```

- **静态 `SessionStart` 注入**：只在 `startup`、`resume`、`clear`、`compact`、`fork` 注入一次完全相同的策略文本，不污染用户规则文件，也不会每轮重复塞上下文浪费 Token；卸载时一条记录删干净。
- **确定性 `PreToolUse` 硬卡口（Claude Code）**：在真正发出子代理请求前，直接拦掉禁用模型/档位、通用调用缺参、信息不全的 `worker` 以及满仓盲扫的 `reviewer`。
- **只读沙盒兜底（Codex）**：`scout`、`reviewer`、`reviewer-logic` 自动带上 `sandbox_mode = "read-only"`，不只靠提示词自觉。
- **传指针而非贴历史**：换模型派发时子代理从空窗口启动，父会话只需打包目标文件、关键契约、验收命令、范围边界与停手条件，并要求子代理回传真实文件、Diff 和命令输出。

### 2. 任务派发决策：什么时候该拆，什么时候别拆

不是所有任务都适合派子代理——小任务强行拆开只会白付冷启动 prefill。下面这张图给出默认判断路径：

```mermaid
flowchart LR
    T["待拆分子任务"] --> Q{"强耦合或短任务?"}
    Q --> |"是"| Main["主会话直接推进"]
    Q --> |"否"| K{"需要同模型 + 全量历史?"}
    K --> |"是 (Claude)"| Fork["subagent_type: fork"]
    K --> |"否"| Kind{"任务类型"}
    Kind --> |"海量只读侦察 / 日志扫描"| Scout["scout (只读)"]
    Kind --> |"写集互斥的实现与单测"| Worker["worker (目标文件 + 验收)"]
    Kind --> |"契约 / 逻辑 / 安全定向审查"| Rev["reviewer / reviewer-logic<br/>(只读)"]
    Kind --> |"技术文档 / 报告"| Writer["writer"]
```

- **留在主会话**：单文件小改、强耦合排障，或主会话本身已经跑在快模型档位上时，直接做通常更快也更省。
- **用 `fork`（Claude Code）**：不需要换模型，只想后台并行推进且保留完整历史与前缀缓存。
- **派专用角色**：只有在**隔离海量噪音**、**多模块无冲突并行改码**或**强模型独立终审**能盖过冷启动成本时，才触发跨模型子代理。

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
  - 按 `--ban-model` / `--ban-pair` 拦截禁用模型或 `model:effort` 组合；
  - 通用 / 未命名 `Agent` 调用强制显式传入 `model` 和 `effort`（自定义角色与 `fork` 放行）；
  - 派 `worker` 必须携带目标文件指针与验收/测试关键词；
  - 派 `reviewer` / `reviewer-logic` 必须携带精确文件或 `diff` 指针，挡住满仓盲扫；
  - 幂等写入 `~/.claude/settings.json` 并自动备份，异常输入 fail-open，绝不影响用户已有 hook。
- **无侵入 `SessionStart` 上下文注入 hook（`hooks/agent-context.mjs`）**：
  - 同时支持 Claude Code（`settings.json`）与 Codex（`hooks.json`），在 `startup | resume | clear | compact | fork` 注入静态 `hookSpecificOutput.additionalContext`，完全不改 `CLAUDE.md` / `AGENTS.md`；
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
