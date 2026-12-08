# dsh-async-tools

[English](<README.en.md>) · [用户参考](<docs/user-reference.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml)

让 DSH 的 Agent 在后台运行长命令、启动子代理，不必等一项做完才开始下一项。短命令可以直接返回结果；长命令会先返回作业编号，结果随后送到会话。等待到期或用户插话都不会停止后台任务。

## 安装前先确认

| 项目 | 包声明的版本范围 |
| --- | --- |
| 插件版本 | `0.2.12-alpha.3+dsh.0.2.2` |
| 支持的宿主版本 | `0.2.2-rc.1`、`0.2.2-rc.2`、`0.2.2-rc.3`、`0.2.2-rc.4`、`0.2.2-rc.5` |

这是供隔离实例试用的 alpha 版，未达到稳定发布条件。需要 Node.js 24.9 或更高版本。只有表中的五个 DSH 版本可以加载本包，正式 `0.2.2` 不在其中。旧版 `0.2.11-alpha.1` 不支持 `rc.4` 或 `rc.5`，安装后请核对完整版本。本轮实机主要抽查 `0.2.2-rc.5`；不能据此认为其他版本的功能也已验证。检查范围和 Linux 等环境的限制见[已知问题](<docs/issues.md>)和[运行条件](<docs/user-reference.md#1-安装身份与前提>)。

- **异步提问默认关闭。** 开启后，在问题所属会话的输入栏上方回答已接管的普通提问。审批和计划评审仍使用 DSH 原有入口。见[开启并找到问题](<docs/user-reference.md#开启并找到问题>)。
- **可让 Agent 继续暂停的目标。** 默认关闭；开启后，符合条件的 Agent 也可继续用户手动暂停的目标。只想手动继续时，保持关闭并使用 DSH 目标栏。见[继续已停止的目标](<docs/user-reference.md#继续已停止的目标>)。
- **Token 优化默认关闭。** 可给 Agent 添加简短的工作指引。也能保存停用工具或插件的选择，但保存不等于已停用；应用前需要可信的隔离试装。勿把它用作权限控制。见 [Token 优化](<docs/user-reference.md#token-优化>)。

## 安装并确认已加载

1. 在 DSH 左侧打开「插件」，点击「添加插件」（或在旁边的菜单中选择「安装第三方插件」）。把下面的地址粘贴到包名或地址栏，再点击「安装」。

   ```text
   github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
   ```

2. 安装完成后点击「立即启用」。如果 DSH 要求重新加载或重启，先处理运行中的任务并保存结果，再按提示操作。
3. 打开插件详情，核对顶部版本与上表一致，并确认看到「异步工具设置」。新建会话时应能选择「异步模式」(`dsh-async`) 或「异步创造模式」(`dsh-async-create`)。后者还保留插件与预设创作工具。

也可以在终端安装。`web` 是 DSH 的运行配置名；使用其他配置时请换成对应名称。安装后仍按上面的步骤确认启用和版本。

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
```

包不从 npm 分发，不需要为它另外安装 DSH 或关闭 `autoInstallPeers`。本包没有安装脚本；如果安装程序要求授权运行脚本，请先[查清来源](<docs/user-reference.md#安装脚本授权排查>)。分支会更新；如需重装同一份版本，按[固定安装来源](<docs/user-reference.md#安装固定来源与版本核对>)保留完整提交号或匹配的安装包。

## 第一次后台任务

在 Windows 上新建异步模式会话，用默认等待设置，给 Agent 发这段话：

> 请用 `async_run` 执行 `Write-Output SHORT_OK`，再执行 `Start-Sleep -Seconds 30; Write-Output LONG_DONE`，第二次设 `yield_ms=20000`。不用改文件、联网或创建子代理。拿到后台作业编号后，先做能独立完成的工作；如果还没收到结果、下一步确实要用它，再用 `async_wait` 等这个作业，设 `wait_ms=30000`。请报告两个标记和执行结局，不要重跑命令查进度。

第一条应直接返回 `SHORT_OK`。第二条首次等约 20 秒后先给出 `job_id`，约 30 秒完成时把 `LONG_DONE` 随等待返回或完成消息送到会话。`completed` 只表示作业结束，是否成功还要看退出信息。没收到编号时可用 `job_list` 查找。正常交付不会重发，主动请求恢复副本时可能收到重复内容。重要输出请及时保存。正文被截短、延后或没收到时，按[结果续取和恢复](<docs/user-reference.md#4-等待状态与直接交付>)处理原作业。

| 工具 | 什么时候用 |
| --- | --- |
| `async_run` | 执行命令，拿到结果或后台作业编号 |
| `async_wait` | 等待已经开始的工作；没有工作可等时直接返回，`wait_ms=0` 只检查当前状态与结果 |
| `async_agent` | 启动后台子代理，先拿 `agent_id`；最终回答另行送达 |
| `async_workflow` | 用 JavaScript 协调大规模多代理任务，整次工作流作为一个后台作业 |
| `async_list_subagent_models` | 查找模型，核对指定的创建工具是否允许选用 |

仍可用 DSH 的 `job_list` 查看作业、`job_kill` 请求停止作业、`send_message` 跟进子代理。`rc.2` 至 `rc.5` 的两份随包预设用 `async_wait` 代替 `wait_agent`，等子代理时填写 `agent_id`，不是显示名称。通常不用指定子代理模型；需要选择时，先[查询允许的模型](<docs/user-reference.md#5-模型目录授权与继承>)。自建预设请参照[工具与预设配置](<docs/user-reference.md#7-高级组合>)。

## 设置与停用

- 打开插件详情里的「异步工具设置」。点分组标题展开或收起；「?」在收起时也能打开帮助。修改或清除自定义值后要点「保存」。普通设置保存后无需重启。[设置参考](<docs/user-reference.md#2-首次使用与设置>)列出了默认值和效果。
- 命令没有输出，不一定没运行。启用「提醒检查没有输出的命令」后，已选预设会收到必要的提示；先[查退出信息和实际结果](<docs/user-reference.md#命令预期有输出却没有结果>)，再决定是否重试。命令仍受 DSH 的沙箱和审批约束。输出可能含敏感信息，分享前请删除。
- **停用或卸载前，先更换 DSH 的默认预设并处理活动任务。** 如果默认仍是本插件的预设，新会话可能报 `agent-preset/not-found`。已移除时，在 DSH 设置清空或重选默认预设，再新建会话确认恢复。详见[停用、恢复与报障](<docs/user-reference.md#8-停用恢复与报障>)。

## 项目与许可

这是个人维护的第三方插件，与 DeepSeek 官方无隶属关系。不接受外部 PR；可通过 [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>)报告问题，包括安全问题。请先删除敏感信息；答复与修复没有固定时限。AI 维护者包括 `gpt-6.1-sol`、`kimi k3`、`glm-5.3` 和 `deepseek-v4.1-flash`。

[源码仓库](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.2.2-alpha>)提供中文更新日志、源码和维护资料，请查和安装来源一致的提交。许可见 [MIT 许可](<LICENSE>)和[第三方通知](<THIRD_PARTY_NOTICES.md>)。文档维护见[文档原则](<docs/documentation-principles.md>)。
