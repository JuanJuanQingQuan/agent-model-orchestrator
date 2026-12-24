# agent-model-orchestrator

[English](README.md) | 简体中文

面向 **Claude Code** 与 **Codex** 的零依赖多模型子代理一键安装包。安装时直接传入各角色对应的 `<model>:<effort>`，即可生成 5 个专用角色文件，并自动为 Claude Code 安装、挂载确定性的 `PreToolUse` 硬卡口 hook（`agent-guard.py`）。

配套仓库：[dsh-model-orchestrator](https://github.com/JuanJuanQingQuan/dsh-model-orchestrator)（用于 DeepSeek Harness 的同轨迹运行时切换插件）。

## 安装内容

- **5 个角色模板**（按安装参数渲染模型与推理档位）：
  - `scout`：只读侦察、日志与轨迹排查、配置依赖扫描、调用链摸底（约 12 轮止损）
  - `worker`：限定范围实现与单测，内置连败 2 次/约 12 轮停手与原文回传 Diff/报错契约
  - `reviewer`：只读审查跨文件契约、配置默认/非法值回退与数据兼容
  - `reviewer-logic`：只读审查逻辑、并发、错误处理与安全边界，可跑定向测试或在 `/tmp` 写最小复现
  - `writer`：技术报告与方案文档撰写（不改业务源码）
- **Claude Code `PreToolUse` 硬卡口（`hooks/agent-guard.py`）**：
  - 按 `--ban-model` / `--ban-pair` 拦截禁用模型或 `model:effort` 组合；
  - 通用 / 未命名 `Agent` 调用强制显式传入 `model` 和 `effort`（自定义角色与 `fork` 放行）；
  - 派 `worker` 必须携带目标文件指针与验收/测试关键词；
  - 派 `reviewer` / `reviewer-logic` 必须携带精确文件或 `diff` 指针，挡住满仓盲扫；
  - 幂等写入 `~/.claude/settings.json` 并自动备份，异常输入 fail-open，绝不影响用户已有 hook。
- **可选规则片段**：[rules/snippet.md](rules/snippet.md)（不会擅自覆盖你原有的 `CLAUDE.md` 或 `AGENTS.md`）。

## 快速使用

### 安装到 Claude Code

```bash
python3 install.py --target claude \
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
python3 install.py --target codex \
  --scout <fast-model>:medium \
  --worker <fast-model>:high \
  --reviewer <strong-model>:high \
  --reviewer-logic <strong-model>:high \
  --writer <balanced-model>:high
```

也可传入 `--default-codex-model <model>` 统一填充未单独指定的角色；请确认 `~/.codex/config.toml` 中已开启 `[features] multi_agent = true`。

### 预览与卸载

```bash
python3 install.py --target all --default-codex-model <model> --dry-run
python3 install.py --target claude --uninstall
python3 install.py --target codex --uninstall
```

## 运行测试

```bash
python3 -m unittest -v tests/test_install.py
```

## 许可证

MIT
