# dsh-async-tools 1.0 架构设计

插件 `1.0.1+dsh.0.4.0` 面向 DSH `>=0.4.0-rc.1 <0.5.0`，以 `0.4.0-rc.2` 为当前测试基线并同步兼容 `0.4.0-rc.1`。命令由 DSH 作业服务管理。一次等待结束时，作业可以继续运行。提问由宿主进程计时，用户关掉浏览器后，未暂停的问题仍会按时返回。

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
2. 将 `yield_ms` 或默认秒数换算到 1 秒至 `maxWaitSec` 秒之间。用户插话、补答或跳过已超时的问题、取消回合时，都只中断 `jobs.wait`。
3. 若命令已结束，清理作业后返回结果。命令未能启动（如沙箱准备或执行器启动失败）时，清理作业并抛出错误以标为工具失败；正常跑完的命令无论退出码是否为 0，都返回输出、退出状态与包含 `status` 和 `exitCode` 的结果元数据。若仍在运行，调用 `jobs.detach`，让作业出现在后台列表并向模型返回 `job_id`。回合取消时在宿主的中止提示后保留作业编号。
4. 用户在顶栏停止、模型调用 `job_kill` 或会话销毁时，由作业的取消回调终止进程。

### 等待多个目标

`lib/wait-tool.js` 接受至多 10 个作业或子代理目标。通过 `subagents.rootOf` 和 `listDescendants` 查找当前会话树内的子代理路径或会话 ID。不传目标时检查本会话未领取的作业和仍在运行的子代理。

`lib/wait.js` 的 `waitBudget` 将正数 `wait_ms` 限制在 1 秒至 `maxWaitSec` 秒之间。工具执行和标题生成共用这一计算。`wait_ms: 0` 只检查和领取，标题显示「立即检查」。`waitTitle` 最多列出两个目标，其余显示数量。标题中的秒数表示本次最多等多久，任务提前完成时可立即返回。

若有未知目标、结果已就绪、已收到用户或子代理消息，或没有工作可等，工具直接返回。需要等待时，同时监听作业、子代理状态和收件箱。任一目标结束、用户插话、子代理来信或等待到期时清理监听，并取消其余等待。作业和子代理继续运行。

两种等待都通过 `isUserInput` 检查下一步收件箱。除普通用户消息外，来源为 `dsh-async-tools` 且 `messageType` 为 `ask-late` 或 `ask-skipped` 的消息也会立即结束等待。单纯的超时通知 `ask-expired` 不触发这一行为。

### 结果只交付一次

`lib/delivery.js` 订阅作业结算事件。首次等待中的作业、由等待者领取的结果和会话销毁产生的事件由各自的调用方处理。其他结果在所属会话启用了本插件的运行或等待工具时自动发回。忙时用 `inject` 送到下一步，空闲时用 `followup` 唤醒会话。插件撤下同一会话中排队的官方作业通知，避免再要求模型调用已隐藏的工具。

每个活会话只记录已领取的作业编号。若投递消息仍在下一步队列中，`async_wait` 可直接取出该消息。输出长度按 JavaScript 字符串长度计算。超过上限时，先为文件路径和退出状态留出空间，再截取正文首尾。路径和状态本身过长时，插件会保留这些信息，结果可能超过设置的上限。

截取首尾时保留完整的 Unicode 字符。截断提示按 Unicode 码点计数，省略字数等于原文的码点数减去最终保留的首尾码点数。若数字位数增加，截断提示会多占空间，需要重新计算可保留的长度。

宿主按输出流分别写文件。两路内容都在时，必要时用 `spillStore` 保存合并文本。有输出文件时附上路径（`spillPath`），没有可用文件时说明无法提供完整输出。若宿主已经丢弃部分内容，即使附有路径，也只能读取仍保留的片段。

## 4. 异步提问

### 按预设决定默认值，按会话保存选择

`lib/ask/service.js` 只接管顶层活会话中的普通问题。请求或任一问题带有 `intent`，或宿主已为请求设置期限（`request.timeout !== undefined`）时，交给 DSH 处理。模型给普通提问工具的 `timeout` 参数即使是 `-1`，接管后也按插件设置计时。对于官方 timed 工具，用 `attachWait` 暂停其计时，避免两套计时器先后结算。

会话开关用 `appendPluginRecord(session, 'plugin:async-tools/ask-takeover', { enabled })` 写入当前会话事件流。插件记录带有 `ignorable: true`，移除插件后 DSH 仍可跳过这条记录并恢复会话。读取时跳过继承的事件，取本会话最后一次选择，包括显式的 `false`。没有选择时按 `askTakeover.mode` 和预设列表判断。开关变化只影响之后发起的问题。

### 状态订阅

`lib/ask/contract.js` 定义 `asyncToolsAsk` 的四个远程方法。服务端用 `state` 组装会话快照。`watch` 订阅时先发送一份快照，之后在会话、配置或问题变化时发送新快照。客户端通过 `setSessionOverride` 设置开关，通过 `operate` 提交批次操作，显示状态取自 `watch` 的首帧和后续更新。

`client/ask/askStore.js` 让同一会话的工具栏和提问面板共用一个订阅。最后一个组件退订时中止该流。切回会话或收到 `connection/reset` 后重新订阅。若流意外中断，工具栏提供重新连接的入口。

### 批次、草稿与补答

`lib/ask/registry.js` 为一批问题维护一个截止时间。首次输入或点选可自动加时一次。手动加时或暂停后取消自动加时资格。暂停时保存剩余时长并撤销定时器，恢复时重新计算截止时间。浏览器只显示倒计时，聚焦、打开和收起面板均不暂停。

前端草稿、`watch` 和 `operate` 中的 `selected` 保存从 0 开始的选项索引，使同名选项可以独立选中。返回官方提问工具或生成补答时，服务端将索引转回选项名称。同题重名时附上选项说明，没有说明则附上从 1 开始的序号。界面将选项的 `recommended` 标记或标签末尾的推荐字样显示为推荐标识。

鼠标点击非末题的单选项会确认并翻页，键盘选择后留在本题。点击「下一题」或在有答案的输入框中按 Enter 可以确认，修改已确认的答案会撤销原确认。左右箭头只翻页。提问面板单独记录用户明确跳过的题目，提交整批前检查是否漏题，有遗漏时定位到第一道并提示作答。服务端逐题校验提交记录，明确跳过的题目带空选择，缺少记录则拒绝整批提交。

`askStore.js` 用模块内的 `Map` 按会话和批次暂存草稿。切换会话时释放订阅，保留草稿。再次收到快照时，删除已不在快照中的批次及对应的空会话记录。刷新页面后，只有服务端已确认的回答和跳过记录仍可恢复。

到期时只向官方提问工具返回已确认的回答和明确跳过的题目，另用 `inject` 提醒模型未回答不代表授权。剩余题目进入补答面板，保留尚未确认的输入。发送补答或跳过时，面板根据 `busyIds` 只禁用对应题目的控件。回合取消、会话销毁和插件卸载会清理对应的等待。

用户补答或跳过后，原会话空闲时用 `followup` 唤醒，运行时用 `steer` 插话。消息的 `source.reply` 分开保存题头和题干，补答时还保存答案。超时通知、补答或跳过的正文与气泡共用 `questionTitle`，有题头时显示「题头 · 题干」。

## 5. 目标继续

`lib/goal-tool.js` 通过 `tools.include` 按当前开关和会话身份提供 `async_goal`。执行时再次确认调用方为正在运行的顶层会话，当前目标与 `expected.id`、`expected.revision` 相符，状态为 `paused` 且仍有剩余轮次。唯一写操作是 `goals.resume(agent, expected)`。受阻目标、目标正文和轮次上限均由 DSH 管理。

## 6. Web 界面与构建

`scripts/build-client.mjs` 用 esbuild 将浏览器代码和样式合成 `client.js`，交给 DSH 模块加载器。React、JSX 运行时和官方控件由宿主提供。中英文文案分别保存在 `locale/zh.json` 和 `locale/en.json`。界面语言可跟随 DSH，模型语言独立设置。

| 插槽 | 用户操作与实现 |
| --- | --- |
| `plugins.bundle.config` | 以包名为键，使用 `configForms.get('async-tools-host')`。常用功能、命令与语言分两张卡片平铺。预设列表来自 `remote.agentPresets.list()`。仅在草稿有变化时显示保存和放弃按钮。保存提交变更字段与当前版本。 |
| `conversation.input.left` | 顶层会话显示异步提问开关。提示说明当前采用预设默认值还是会话内选择。 |
| `conversation.input.dock` | 提问面板在输入框上方，保留聊天输入。长内容可滚动，面板可收起。末题的跳过按钮统一显示「跳过并提交」。 |
| `tool.call.toolview` | 按工具名分别注册 `RunRow` 和 `WaitRow`。两者都用 `DisclosureRow` 展开详情，用 `useChatText` 读取当前界面语言，并保留宿主的 `InspectButton`。 |
| `conversation.chat.node` | 作业完成卡显示描述、状态和耗时，展开后仅显示输出。超时后的补答或跳过消息直接显示问题和用户的选择。正常提交仍由官方提问工具显示。 |

### 设置页与预设列表

`SettingsPage.jsx` 使用官方 `SettingsForm`、`SegmentedControl`、`Switch`、`Checkbox` 和 `Tooltip`。关闭异步提问时隐藏三个计时框，丢弃其中无效的输入，保留其余修改。`settings.css` 按设置容器宽度切换布局。约 460px 宽的中栏内，每组三个数字框在同一行对齐，两个语言下拉框并排。容器宽度不超过 440px 时，Token 规则的预设下拉框独占首行，模式与删除按钮排到下一行。宽度不超过 360px 时，数字框和语言下拉框改为单列。

两项策略共用一份预设列表。任一策略选用 `perPreset` 时，`PresetOptions.jsx` 读取内置和自建预设，过滤损坏的预设。点击「刷新」只更新可选预设，保留表单草稿。胶囊按钮区和自选条目区的高度上限均为 144 px，内容超出时在各自区域内滚动。

- **异步提问**以 `askTakeover.presets` 中的 ID 判断选中状态。将可用预设和仍被选中的旧 ID 合并为一组自动换行的胶囊按钮。点击可切换单个预设，已从宿主删除的预设仍可取消选择。列表上方显示已选数量，支持全选和清空。
- **Token 优化**只显示 `tokenOptimization.presets` 中已开启的规则和规则总数。「+ 添加预设」取第一个尚未使用的可用预设，初始值为 `{ mode: 'all', items: [] }`。没有剩余预设时禁用添加按钮。预设和语言下拉框共用箭头和蓝色焦点边框。每行下拉框禁用其他行已用的 ID。`draft.js` 在更换预设时再次检查新 ID 是否已被占用，确认可用后把整条规则移到新 ID 下。删除时移除对应键，保存时只写入 `all` 和 `custom` 规则。
- **自选条目**在规则下方展开两列复选框，显示已选条数，支持全选和清空。新规则首次切换到 `custom` 时所有条目均未勾选。更换预设时保留已选条目。标签使用界面语言。悬停提示和服务端共用同一条字典键，按表单中的 `agentLang` 显示发给 Agent 的原文。

### 工具行与对话样式

`RunRow` 用 `TerminalBlock` 展示命令和退出状态。DSH 取消回合后可能把工具结果标为 `ABORTED` 并移除作业状态。`terminal.js` 在这类结果中检查后台提示的 `job_id`，有编号时显示「已转入后台」，否则显示「已结束等待」。有明确的进程状态时，仍按实际结果显示。

`WaitRow` 从工具调用中读取 `targets` 和 `wait_ms`，与服务端的 `presentCall` 共用 `waitTitle` 生成标题。开始等待时，界面取配置表单中的 `maxWaitSec`。服务端将执行时的上限写入结果的展示信息，之后修改设置不会改变已完成调用的时长。展开后可核对原始入参和工具输出。

`completion.css` 用 `--dsh-chat-bubble-max-width` 限制补答气泡宽度。若宿主未设置该变量，按 `748px × 0.702` 计算上限。气泡最宽占父容器的 82%。作业完成卡中的命令输出使用 `--ds-font-family-code`，缺省字体为 `monospace`。
