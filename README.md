# dsh-async-tools

[English](<README.en.md>) · [用户参考](<docs/user-reference.md>) · [已知问题](<docs/issues.md>) · [![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

让 DSH 的 Agent 在后台运行长命令和子代理，不必一直干等结果。任务运行时，Agent 可以先处理其他工作，你也可以随时插话，完成后结果会自动送回原会话。

| 插件版本 | 适用 DSH 版本 | Node.js 要求 |
| --- | --- | --- |
| `0.2.14-alpha.2+dsh.0.3.0` | `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4` | `24.22.3+` 或 `26.13.1+` |

## 安装与启用

### 在 DSH 界面安装

打开「插件」→「添加插件」，把下面任一地址粘贴到「包名或地址」，点「安装」后点「立即启用」：

- **最新 0.3.0 alpha 版**：
  ```text
  github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
  ```
- **固定 `0.2.14-alpha.2` 版本**：
  ```text
  github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
  ```

### 用命令行安装

以 `web` 配置方案为例，任选一条执行：

```powershell
# 最新 alpha 版
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# 固定 0.2.14-alpha.2 版本
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

安装完成后，在插件详情确认「异步工具」已启用且能看到「异步工具设置」。如果 DSH 弹出安装脚本授权提示，请先查看[安装脚本授权排查](<docs/user-reference.md#安装脚本授权排查>)。

## 快速上手

新建会话，选择**异步模式**（`dsh-async`）；如果还要开发 DSH 插件或预设，选择**异步创造模式**（`dsh-async-create`）。

例如在 Windows 上可以直接让 Agent 试跑一条后台命令：

> 用 `async_run` 在后台运行 `Start-Sleep -Seconds 30; Write-Output LONG_DONE`，首次等待 20 秒。拿到作业编号后先告诉我，完成后再汇报结果。

约 20 秒后 Agent 会收到作业编号，约 30 秒后 `LONG_DONE` 会送回原会话；几秒内能跑完的短命令则会直接返回结果。

| 工具 | 作用 |
| --- | --- |
| `async_run` | 运行命令，超时未完则转后台并返回作业编号 |
| `async_wait` | 有界等待作业或子代理，或用 `wait_ms=0` 直接取已就绪结果 |
| `async_agent` | 启动后台可续谈子代理，立即返回 `agent_id` |
| `async_workflow` | 用 JavaScript 编排多个并行或分阶段子代理任务 |
| `async_list_subagent_models` | 查询子代理可用的模型供应商、模型与推理强度 |

需要停止运行中的作业时，在会话顶部的后台任务列表展开对应作业，点击停止图标并确认即可。

## 常用可选功能

在「异步工具设置」中按需调整后点「保存」生效：

- **[异步提问](<docs/user-reference.md#开启并找到问题>)**：为「适用预设」中勾选的预设接管主 Agent 提问。问题出现在输入框上方，不打断你写消息，超时后 Agent 可继续工作，你之后仍可补答。
- **[目标继续](<docs/user-reference.md#继续已暂停的目标>)**：默认关闭。开启后，原会话再次运行时 Agent 可自动继续「已暂停」的目标（包括你手动暂停的目标），适合无人值守的长任务。
- **[工作指引与工具](<docs/user-reference.md#工作指引与工具>)**：按预设添加精简工作指引，或关闭不常用的工具。

更多用法：[更新插件](<docs/user-reference.md#更新本线的插件包>) · [停用与卸载](<docs/user-reference.md#8-停用恢复与报障>) · [源码与更新日志](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## 项目信息与许可

本项目是个人维护的第三方 DSH 插件，与 DeepSeek 官方无关。欢迎在 [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) 反馈问题（提交前请先移除令牌、密钥等敏感信息）；暂不接受外部 PR。主要 AI 协作者包括 `gpt-6.1-sol`、`kimi k3`、`glm-5.3` 和 `deepseek-v4.1-flash`。

[MIT 许可](<LICENSE>) · [第三方通知](<THIRD_PARTY_NOTICES.md>) · [文档原则](<docs/documentation-principles.md>)
