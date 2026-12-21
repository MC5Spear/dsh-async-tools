# dsh-async-tools

[English](<README.en.md>) · [用户参考](<docs/user-reference.md>) · [已知问题](<docs/issues.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

让 DSH 的 Agent 在后台运行长命令、启动子代理。等待结果时，Agent 可以继续做其他事，你也可以随时插话。任务完成后，结果会送回原会话。

## 安装并确认已加载

| 插件版本 | 适用的 DSH 版本 | Node.js |
| --- | --- | --- |
| `0.2.14-alpha.2+dsh.0.3.0` | `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4` | 24 系列从 24.22.3 起，或 26.13.1 及以上 |

### 在 DSH 界面安装

打开「插件」→「添加插件」，在「包名或地址」中粘贴下面两个地址中的一个，点「安装」，再点「立即启用」。

**安装 0.3.0 分支最新的 alpha 版：**

```text
github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
```

**固定安装 `0.2.14-alpha.2`：**

```text
github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

### 用命令行安装

以下命令使用 `web` 运行配置，任选一条。

**最新 alpha 版：**

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
```

**固定安装 `0.2.14-alpha.2`：**

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

在插件详情中确认「异步工具」已启用，能看到「异步工具设置」。若 DSH 提示需要运行安装脚本，先查看[依赖和授权范围](<docs/user-reference.md#安装脚本授权排查>)。

## 开始使用

新建会话，选择「异步模式」(`dsh-async`)。如果还要开发插件或预设，选择「异步创造模式」(`dsh-async-create`)。

例如，在 Windows 上给 Agent 发一条消息：

> 用 `async_run` 在后台执行 `Start-Sleep -Seconds 30; Write-Output LONG_DONE`，首次等待设为 20 秒。拿到作业编号后，先告诉我编号，任务完成后再告诉我结果。

约 20 秒后，Agent 会拿到作业编号。约 30 秒后，原会话会收到 `LONG_DONE`。短命令通常直接返回结果。

| 工具 | 用途 |
| --- | --- |
| `async_run` | 执行命令，返回结果或后台作业编号 |
| `async_wait` | 等待作业或子代理，也可用 `wait_ms=0` 直接取已有结果 |
| `async_agent` | 启动后台子代理，返回 `agent_id` |
| `async_workflow` | 用 JavaScript 编排多个并行或分阶段的任务 |
| `async_list_subagent_models` | 查询子代理可选的供应商、模型和思考强度 |

要停止作业，在后台任务面板展开作业，点停止图标，再点红色的「停止」。要复制命令，请展开原会话的 `async_run` 调用记录；面板的复制按钮可能只复制任务说明。

## 常用设置

在「异步工具设置」中修改后点「保存」。

- **[异步提问](<docs/user-reference.md#开启并找到问题>)**：在「适用预设」选中会话所用的预设，打开「启用异步提问」。问题会出现在输入框上方，超时后还可以补答。
- **[继续已暂停的目标](<docs/user-reference.md#继续已暂停的目标>)**：默认关闭。开启后，原会话的 Agent 再次运行时可以继续目标，包括你手动暂停的目标，无需再次确认。
- **[工作指引与工具](<docs/user-reference.md#工作指引与工具>)**：按预设添加工作指引，或关闭不常用的工具。

[更新插件](<docs/user-reference.md#更新本线的插件包>) · [停用与恢复](<docs/user-reference.md#8-停用恢复与报障>) · [源码与更新日志](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## 项目与许可

这是个人维护的第三方插件，与 DeepSeek 官方无隶属关系。请通过 [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) 报告问题，包括安全问题。提交前请删除敏感信息。项目不接受外部 PR，答复与修复没有固定时限。AI 维护者包括 `gpt-6.1-sol`、`kimi k3`、`glm-5.3` 和 `deepseek-v4.1-flash`。

[MIT 许可](<LICENSE>) · [第三方通知](<THIRD_PARTY_NOTICES.md>) · [文档原则](<docs/documentation-principles.md>)
