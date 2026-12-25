# 多模型子代理编排设计说明

[English](DESIGN.md) | 简体中文

## 为什么独立窗口子代理需要显式协议

与同轨迹切换插件（如 [dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator)）不同，**Claude Code** 和 **Codex** 在跨模型派发子代理时，子代理运行在**独立的空窗口**里。这带来了完全不同的权衡：

- **优势**：海量日志、扫描结果和失败试探被隔离在子窗口里，不会污染主上下文；2 个以上写集互斥的子任务可以真正并行推进。
- **代价**：每次跨模型派发都要付一次冷启动 Prefill，而且子代理看不到主会话历史。如果只靠在提示词里写一句「记得合理分工」，执行很容易漂移；如果直接改写用户的 `CLAUDE.md` / `AGENTS.md`，又会把安装器状态和用户个人规则混在一起。

`agent-model-orchestrator` 用三条清晰边界把问题收住：
1. **无侵入 `SessionStart` 注入（`agent-context.mjs`）**：只在会话启动/恢复/压缩时注入静态策略，绝不修改 `CLAUDE.md` 或 `AGENTS.md`。
2. **运行时硬约束（Claude Code `agent-guard.mjs` + Codex `sandbox_mode = "read-only"`）**：把禁用模型、缺参调用、满仓盲扫和只读边界卡在工具/沙盒层，而不是全靠模型自觉。
3. **指针优先的 5 要素交接**：子代理从空窗口起步，父会话只传 `file:line` / `git diff` 指针和精炼契约，避免大段复述历史，并要求子代理回传真实文件、Diff 和命令输出。

---

## 任务派发决策：什么时候拆，什么时候别拆

不是所有任务都适合派子代理——强耦合或小体量任务强行拆开，只会白付冷启动 Prefill。下面这张决策树给出默认判断路径：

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

- **留在主会话**：单文件小改、强耦合排障，或主会话本身已经跑在快模型档位上时（没必要把一个小脚本再派给同档模型），直接做更快也更省。
- **用 `fork`（Claude Code）**：不需要换模型，只想后台/并行推进且字节级继承全量历史与前缀缓存。
- **派专用角色**：只有在**隔离海量噪音**、**多模块无冲突并行改码**或**强模型独立终审**带来的收益足以盖过冷启动开销时，才触发跨模型子代理。

---

## 上下文传递与边界取舍

| 场景 | 机制 | 传递内容 |
| --- | --- | --- |
| **同模型，需要完整历史**（Claude Code） | `subagent_type: "fork"` | 自动继承父会话完整历史与前缀缓存（锁定同模型） |
| **Codex 历史继承与隔离** | `fork_turns: "all"`（默认）/ `"none"` | `"all"` 可在切到目标角色模型的同时继承父历史（付一次冷启动 Prefill，适合定向 `reviewer` 或接力任务）；`"none"` 开干净空窗口（适合隔离噪音的 `scout` 或独立 `worker`） |
| **空窗口跨模型派发** | 空窗口 + 5 要素短打包 | 目标文件、关键代码片段/契约、精确验收命令、允许改动范围、停手条件 + `file:line` / `git diff` 指针 |
| **同一任务追问/返工** | `SendMessage`（Claude）/ `send_input`（Codex） | 复用原活跃子代理窗口与缓存，不重开新代理 |

- **为什么 hook 异常时 fail-open？**：`agent-guard.mjs` 与 `agent-context.mjs` 遇到异常 JSON 或缺失配置时直接放行，避免把用户无关工作卡死。
- **为什么保留 `--no-context-hook`？**：如果用户已经在自己的 `CLAUDE.md` / `AGENTS.md` 里维护了编排规则，可以关掉 `SessionStart` 注入避免双份重复。
- **为什么不伪造 Codex 的 `trusted_hash`？**：Codex 用 `config.toml` 的 `[hooks.state]` 管理 hook 信任边界；安装器只写 `~/.codex/hooks.json`，由用户在 Codex 客户端内确认信任一次。
- **为什么要求原文回传？**：子代理必须返回修改文件、关键 Diff 和真实命令输出/报错，不能只回一句「已完成」。
