# dsh-async-tools 0.4.0 架构设计

本插件面向 DSH `>=0.4.0-rc.1 <0.5.0`，以 `0.4.0-rc.1` 为实现和测试基线。命令由 DSH 作业服务管理。一次等待结束时，作业可以继续运行。提问由宿主进程计时，用户关掉浏览器后，未暂停的问题仍会按时返回。

## 1. 装配与配置

`package.json` 的 `engines.dsh` 和所有 `@deepseek-ai/dsh*` 对等依赖共用上述版本范围。宿主还提供 Cordis `^4.3.0` 和 Schemastery `^3.21.0`。所有对等依赖都标为可选，安装插件时无需单独安装一套宿主包。顶层 `icon` 指向随包分发的 `./icon.svg`，供插件列表和详情页显示。

`lib/index.js` 是 Cordis 入口。安装包声明三份补丁，分别添加宿主行和两个预设行。

| 加载位置 | 职责 |
| --- | --- |
| `async-tools-host` | `lib/host.js` 安装提问服务、提示、作业结果投递和可选目标工具，提供 `asyncTools.getConfig()`。 |
| `preset-dsh-async` 与 `preset-dsh-async-create` | 官方预设插件注册各自的工具组合。两行都依赖 `asyncTools`，宿主行停用时 Cordis 同步撤销注册。 |
| 预设内的 `dsh-async-tools` 行 | `toolName` 选择 `async_run` 或 `async_wait`，每行注册一个工具。内置与自建预设用同一入口。 |

`lib/options.js` 定义 11 个设置的默认值、数值范围和 12 条可选指引的标识。`lib/config.js` 用 Schemastery 将这 11 项声明为可热更新字段。`toolName` 只供装配使用。工具执行和提示组装时读取当前配置。宿主通知 `loader/volatile-update` 时，提问服务刷新已订阅会话的状态，已经开始的批次沿用发起时的计时参数。只有修改发给 Agent 的语言时，才会重新注册命令与等待工具，更新模型看到的工具说明。

两份预设分别以官方 `standard` 和 `cordis` 为基线。除预设身份、名称、说明和服务依赖外，只做以下调整。

- 禁用 `tool-bash`、`tool-pwsh`，加入 `async_run` 和 `async_wait`。
- 将 `tool-jobs.inlineOutputBytes` 设为 0，避免官方通知先读取命令结果。
- 将 `tool-subagent-control.interrupt` 设为 `true`。保留官方 `subagent`、`subagent_fork`、模型发现、目标和提问工具。

`npm run check:preset` 默认从项目本地依赖读取宿主。可用 `npm run check:preset -- --host <发行目录>` 或 `DSH_HOST` 环境变量指定包含 `node_modules` 的发行目录，命令行参数优先。`scripts/check-presets.mjs` 打印实际读取的 DSH 版本，用所选宿主的两份预设构造预期配置，再与随包预设逐项比较。

## 2. 工具可见性与提示

`lib/presets.js` 用 `tools.getRegistration(name, agent)` 判断会话挂载了哪些工具。即使 PTC 只向模型展示 `run_code`，也能查到实际注册。预设策略优先读取当前组合的预设，必要时读取会话记录的选择。

`lib/guidance.js` 在会话创建和工具变化时更新该会话的限制。挂载 `async_wait` 后，调用 `agent.ctx.tools.restrict` 隐藏 `job_output` 和 `wait_agent`，并在该会话作用域内替换 `tool:jobs` 提示段。撤掉工具或卸载插件时释放限制和提示。单独挂载 `async_run` 也会获得命令指引和后台结果。

轻量模型指引独立读取 `tokenOptimization`。`off` 不添加指引，`all` 添加全部 12 条指引，`perPreset` 只读取当前预设对应的 `presets[id]`。规则保存为 `{ mode, items }`。`all` 采用全部指引，`custom` 只采用 `items` 中选定的条目。没有规则、规则已关闭或自选列表为空时，均不添加指引。这项设置只影响文字提示。

## 3. 命令与作业

### 首次等待

`lib/run-tool.js` 从会话工作目录解析 `workdir`，复用宿主的 shell、环境和沙箱策略。`sandbox_permissions` 与 `justification` 可传 `null`。同级或更弱的请求沿用当前权限。只有严格提权时才校验理由并调用 `approveEscalation`。

1. 用 `jobs.start` 登记归属当前会话的 `attached` 作业。进程使用作业自己的取消信号，执行器没有首次等待期限。
2. 将 `yield_ms` 或默认秒数换算到 1 秒至 `maxWaitSec` 之间。用户插话和回合取消只中断 `jobs.wait`。
3. 若命令已结束，读取输出和退出状态，再调用 `jobs.remove`。若仍在运行，调用 `jobs.detach`，让作业出现在后台列表并向模型返回 `job_id`。回合取消时在宿主的中止提示后保留作业编号。
4. 用户在顶栏停止、模型调用 `job_kill` 或会话销毁时，由作业的取消回调终止进程。

### 等待多个目标

`lib/wait-tool.js` 接受至多 10 个作业或子代理目标。通过 `subagents.rootOf` 和 `listDescendants` 查找当前会话树内的子代理路径或会话 ID。不传目标时检查本会话未领取的作业和仍在运行的子代理。

`wait_ms: 0` 只检查和领取。有未知目标、已有结果、收到消息或没有工作时立即返回。需要等待时，同时监听作业、子代理状态和收件箱。任一目标结束、用户插话、子代理来信或等待到期时清理监听，并取消其余等待。作业和子代理继续运行。

### 结果只交付一次

`lib/delivery.js` 订阅作业结算事件。首次等待中的作业、由等待者领取的结果和会话销毁产生的事件由各自的调用方处理。其他结果在所属会话启用了本插件的运行或等待工具时自动发回。忙时用 `inject` 送到下一步，空闲时用 `followup` 唤醒会话。插件撤下同一会话中排队的官方作业通知，避免再要求模型调用已隐藏的工具。

每个活会话只记录已领取的作业编号。若投递消息仍在下一步队列中，`async_wait` 可直接取出该消息。超过字符上限时保留首尾和退出状态，并给出 `spillPath`。宿主按输出流分别写文件。两路内容都在时，必要时用 `spillStore` 保存合并文本。若宿主已经丢弃部分内容，保留原文件路径并标明哪些片段仍可读取。

## 4. 异步提问

### 按预设决定默认值，按会话保存选择

`lib/ask/service.js` 只接管顶层活会话中的普通问题。有 `intent` 或显式 `request.timeout` 的请求继续交给 DSH。普通工具模型指定的等待参数不决定插件期限。对于官方 timed 工具，用 `attachWait` 暂停其计时，避免两套计时器先后结算。

会话开关用 `appendPluginRecord(session, 'plugin:async-tools/ask-takeover', { enabled })` 写入当前会话事件流。插件记录带有 `ignorable: true`，移除插件后 DSH 仍可跳过这条记录并恢复会话。读取时跳过继承的事件，取本会话最后一次选择，包括显式的 `false`。没有选择时按 `askTakeover.mode` 和预设列表判断。开关变化只影响之后发起的问题。

### 批次、草稿与补答

`lib/ask/registry.js` 为一批问题维护一个截止时间。首次输入或点选可自动加时一次。手动加时或暂停后取消自动加时资格。暂停时保存剩余时长并撤销定时器，恢复时重新计算截止时间。浏览器只显示倒计时，聚焦、打开和收起面板均不暂停。

单选自动翻页或点击「下一题」时，前端把该题答案发给宿主。回改会撤销之前的确认。提交时整批答案由官方提问工具返回，跳过的题目带空选择。超时只返回已确认的答案和明确跳过的题目，提醒模型未回答不代表授权。剩余问题逐题补答或跳过，消息包含原问题并送回原会话。未确认的输入保留在当前页面的补答框中。回合取消、会话销毁和插件卸载会清理对应的等待。

`lib/ask/contract.js` 定义 `asyncToolsAsk` 的四个远程方法。客户端用 `watch` 订阅会话状态，用 `state` 读取快照，用 `setSessionOverride` 设置开关，用 `operate` 提交批次操作。工具栏和提问面板共用一个订阅，断线后重新取得当前状态。

## 5. 目标继续

`lib/goal-tool.js` 通过 `tools.include` 按当前开关和会话身份提供 `async_goal`。执行时再次确认调用方为正在运行的顶层会话，当前目标与 `expected.id`、`expected.revision` 相符，状态为 `paused` 且仍有剩余轮次。唯一写操作是 `goals.resume(agent, expected)`。受阻目标、目标正文和轮次上限均由 DSH 管理。

## 6. Web 界面与构建

`scripts/build-client.mjs` 用 esbuild 将浏览器代码和样式合成 `client.js`，交给 DSH 模块加载器。React、JSX 运行时和官方控件由宿主提供。中英文文案分别保存在 `locale/zh.json` 和 `locale/en.json`。界面语言可跟随 DSH，模型语言独立设置。

| 插槽 | 用户操作与实现 |
| --- | --- |
| `plugins.bundle.config` | 以包名为键，使用 `configForms.get('async-tools-host')`。常用功能、命令与语言分两张卡片平铺。预设列表来自 `remote.agentPresets.list()`。仅在草稿有变化时显示保存和放弃按钮。保存提交变更字段与当前版本。 |
| `conversation.input.left` | 顶层会话显示异步提问开关。提示说明当前采用预设默认值还是会话内选择。 |
| `conversation.input.dock` | 提问面板在输入框上方，保留聊天输入。长内容可滚动，面板可收起。末题留空且前面已有回答时显示「跳过并提交」。 |
| `tool.call.toolview` | `async_run` 提供 `presentCall` 与 `presentResult`。Web 端还需按工具名注册 `DisclosureRow` 和 `TerminalBlock`，展示命令、后台状态与退出码。 |
| `conversation.chat.node` | 作业完成卡显示描述、状态和耗时，展开后仅显示输出。超时后的补答或跳过消息直接显示问题和用户的选择。正常提交仍由官方提问工具显示。 |

### 设置页与预设列表

`SettingsPage.jsx` 使用官方 `SettingsForm`、`SegmentedControl`、`Switch`、`Checkbox` 和 `Tooltip`。关闭异步提问时隐藏三个计时框，丢弃其中无效的输入，保留其余修改。`settings.css` 按设置容器宽度切换布局。约 460 px 宽的中栏内，每组三个数字框在同一行对齐，两个语言下拉框并排。容器宽度不超过 360 px 时，数字框和语言下拉框改为单列。

两项策略共用一份预设列表。任一策略选用 `perPreset` 时，`PresetOptions.jsx` 读取内置和自建预设，过滤损坏的预设。点击「刷新」只更新可选预设，保留表单草稿。胶囊按钮区和自选条目区的高度上限均为 144 px，内容超出时在各自区域内滚动。

- **异步提问**以 `askTakeover.presets` 中的 ID 判断选中状态。将可用预设和仍被选中的旧 ID 合并为一组自动换行的胶囊按钮。点击可切换单个预设，已从宿主删除的预设仍可取消选择。列表上方显示已选数量，支持全选和清空。
- **Token 优化**只显示 `tokenOptimization.presets` 中已开启的规则和规则总数。「+ 添加预设」取第一个尚未使用的可用预设，初始值为 `{ mode: 'all', items: [] }`。没有剩余预设时禁用添加按钮。预设和语言下拉框共用箭头和蓝色焦点边框。每行下拉框禁用其他行已用的 ID。`draft.js` 在更换预设时再次检查新 ID 是否已被占用，确认可用后把整条规则移到新 ID 下。删除时移除对应键，保存时只写入 `all` 和 `custom` 规则。
- **自选条目**在规则下方展开两列复选框，显示已选条数，支持全选和清空。新规则首次切换到 `custom` 时所有条目均未勾选。更换预设时保留已选条目。

### 对话样式

`completion.css` 用 `--dsh-chat-bubble-max-width` 限制补答气泡宽度。若宿主未设置该变量，按 `748px × 0.702` 计算上限。气泡最宽占父容器的 82%。作业完成卡中的命令输出使用 `--ds-font-family-code`，缺省字体为 `monospace`。
