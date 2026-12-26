# dsh-async-tools 0.4.0 架构设计

本设计对应 [需求规格书](./requirements.md)，面向 DSH `0.4.0` 系列（已核实基线：`0.4.0-alpha.2`），坚持**轻量、模块化、复用宿主标准 API、零历史包袱**。目标整包核心代码控制在 **3,500–5,000 行**以内（较 `0.3.0` 的 25,000+ 行瘦身约 80%）。

---

## 1. 目录与模块规划

告别 9,900 行单文件 `client.js` 与 240 KB `copy-tables.js`，按职责拆分为清晰小模块：

```text
dsh-async-tools/
├─ package.json                  # peerDependencies: @deepseek-ai/dsh ">=0.4.0-alpha.2 <0.5.0"
├─ cordis.patch.yml              # 仅挂载宿主行 async-tools-host
├─ presets/
│  ├─ dsh-async.patch.yml        # 基于 0.4.0 standard 基线（保留 subagent & subagent_fork）
│  └─ dsh-async-create.patch.yml # 基于 0.4.0 cordis 基线
├─ locale/
│  ├─ zh.json                    # 精简中文界面与模型文案（仅实际使用键）
│  └─ en.json                    # 精简英文界面与模型文案
├─ lib/                          # 后端（目标 ~1,800–2,400 行）
│  ├─ index.js                   # Cordis 入口：无 toolName 走 host，有 toolName 挂载工具
│  ├─ config.js                  # 标准 Config schema（11 项）、默认值与轻量校验
│  ├─ i18n.js                    # 从 locale/*.json 读取并插值，零冗余注释表
│  ├─ host.js                    # 宿主行装配：设置监听、纪律注入、结果投递、提问接管、goal 工具
│  ├─ presets.js                 # 读取当前会话预设名与工具自动采用判定（零 boundPresets 绑定）
│  ├─ guidance.js                # 自动异步纪律（按已挂载 async_run/async_wait 触发）+ 轻量模型三档纯文本指引 + tool:jobs 覆盖 + 隐藏 job_output/wait_agent
│  ├─ run-tool.js                # async_run（attached+detach、官方 approveEscalation、terminal 卡片）
│  ├─ wait-tool.js               # async_wait（多目标 job + 官方 subagent/fork、有工作才挂起）
│  ├─ delivery.js                # 简洁的结果直接交付（头尾截断 + spillPath，无恢复副本账本）
│  ├─ goal-tool.js               # async_goal（~80 行：实时查开关 + 顶层校验 + expected 比对）
│  └─ ask/
│     ├─ registry.js             # Host 有界计时器、暂停/加时、超时转补答队列
│     └─ service.js              # TypertRemoteService（state / operate / discover）与补答注入
├─ client/                       # 前端源码（目标 ~1,400–1,800 行，打包为 client.js）
│  ├─ index.js                   # 客户端入口：注册字典、设置页、提问面板、完成卡片
│  ├─ settings/
│  │  ├─ SettingsPage.jsx        # 挂 plugins.bundle.config，复用官方 SettingsForm / Switch / SegmentedControl
│  │  └─ TokenSection.jsx        # 三档模式与按预设自定义（默认全空 + 全选/清空）
│  ├─ ask/
│  │  ├─ askStore.js             # 会话态订阅、草稿保存、本会话开关状态与倒计时同步
│  │  ├─ AskToggleChip.jsx       # 挂 conversation.input.left，单会话一键切换异步提问
│  │  ├─ AskDock.jsx             # 挂 conversation.input.dock，紧凑单题翻页 + 暂停/加时 + 收起条
│  │  └─ LateAnswerList.jsx      # 超时后单题独立补答卡片
│  └─ chat/
│     └─ CompletionCard.jsx      # 后台作业完成精简卡片（去复读、弱化技术 ID）
├─ scripts/
│  └─ build-client.mjs           # 将 client/ 打包为 DSH 浏览器模块格式 client.js（零巨石手写）
└─ test/                         # 聚焦核心行为的清晰单测与 0.4.0 宿主集成测试
```

---

## 2. 关键宿主接口对接（DSH `0.4.0-alpha.2` 已核实）

### 2.1 `async_run`（`lib/run-tool.js`）
- **生命周期（使用 0.4.0 新 API `attached` + `detach`）**：
  1. `ctx.jobs.start({ kind: 'async-command', label: args.description, owner: agent.id, attached: true, toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId }, output: processSources(() => proc), run: ... })`。
  2. 首次等待上限 `yieldMs = clamp(args.yield_ms ?? defaultYieldMs, 1000, maxWaitMs)`。
  3. 同步监听 `agent/inbox/inserted`（用户 steer）与 `exec.signal`（回合取消）来提前中止等待控制器（**绝不调用 `jobs.kill`**）。
  4. 若在首次等待内结算：读取结果，调用 `ctx.jobs.remove(jobId, agent.id)` 移除已完成记录，直接返回输出与退出状态。
  5. 若超时、被 steer 或被取消而仍未结束：调用 `ctx.jobs.detach(jobId, agent.id)` 晋升到顶栏后台任务列表，返回 `job_id` 与简洁的运行中提示；进程继续在后台运行，由 `delivery.js` 负责完成后回传。
- **沙箱升权（严格对齐 `dsh-tool-pwsh`）**：
  - 将 `sandbox_permissions === null` / `justification === null` 归一化为 `undefined`。
  - 取 `standingPolicy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })`。
  - 若 `requestedMode === standingPolicy.mode || (WIDER_MODES[requestedMode] ?? []).includes(standingPolicy.mode)`，直接以 `standingPolicy` 执行，不校验 `justification`、不调审批。
  - 仅严格扩权时调用 `validateEscalationArgs` 与 `approveEscalation(...)`。
- **原生终端卡片**：
  - 实现 `presentCall(args)`（返回 `{ card: 'terminal', title: args.command, description: args.description, cwd: args.workdir }`）与 `presentResult(args, result)`（前景完成返回 `{ card: 'terminal', output, ...parseExitStatus(raw) }`，后台/报错返回 `generic` 卡片），直接复用 `@deepseek-ai/dsh-shell` 的 `parseExitStatus`。

### 2.2 `async_wait` 与结果直接交付（`lib/wait-tool.js`、`lib/delivery.js`）
- **子代理目标解析**：
  - 针对 `{ kind: 'agent', id }`，通过 `ctx.subagents.rootOf(agent)` 与 `await ctx.subagents.listDescendants(root.id, signal)` 解析官方子代理（同时匹配可读路径 `entry.path` 如 `reviewer`、`reviewer/checker` 与会话 ID `entry.id`），结合 `ctx.agents.get(childId)` 获取运行态，监听 `agent/status` 与 `agent/inbox/inserted`（子代理回信或用户 steer）。
- **简洁结果交付（告别 1,320 行账本）**：
  - 订阅 `ctx.jobs.events.subscribe({ owners: 'scope' }, ...)` 的 `settled` 事件：若 `event.awaited` 为真、或已被 `async_run`/`async_wait` 领走、或属于 teardown，直接跳过。
  - 调用一次 `ctx.jobs.read(job.id, owner)`，渲染 stdout/stderr + 退出状态；若正文超过 `maxResultChars`，按头尾截断并在末尾附 `spillPath` 文件路径与“不要重跑，直接读文件”提示。
  - 忙时调用 `agent.inject(msg)`，闲时调用 `agent.followup(msg)` 唤醒，消息 `source` 携带 `{ kind: 'dsh-async-tools', messageType: 'job-result', jobId, label, status, durationMs }` 供前端 `CompletionCard` 渲染。

### 2.3 异步提问接管（`lib/ask/` + `client/ask/`）
- **生效判定与会话级快捷覆盖**：
  - 后端提供 `setSessionOverride(sessionId, enabled)` 远程方法，直接调用 `session.append('async-tools/ask-takeover', { enabled })` 将本会话开关写入会话事件流（参考官方 `dsh-plan-mode` 的 `plan/mode` 事件模式，无需自建侧边文件，刷新与重启均持久保留）。
  - 有效状态计算顺序：`本会话最近一条 async-tools/ask-takeover 事件的 enabled（若有） ?? 按当前预设评估 settings.askTakeover（off / all / perPreset）`。
  - 前端 `AskToggleChip.jsx` 挂载到 `conversation.input.left`（输入框底部工具栏左侧、权限芯片旁），仅对顶层会话渲染，点击一键翻转本会话生效态，只影响后续新发起的提问，不打断进行中的批次。
- **后端**：
  - 前插 `user-questions/request`：仅当调用方是顶层活 Agent、有效异步提问状态为真、请求不含 `request.timeout` 且所有题目均不含 `intent` 时接管。
  - 维护 `Map<batchId, Batch>` 与每个 batch 的单一定时器：支持 `answer`、`skip`、`extend`、`autoExtend`（每批限一次，手动加时或暂停后禁用）、`pause`、`resume`。
  - 超时结算时：已答题目写入 Tool 返回值 `{ answers }`，未答题目转入 `expired` 补答集合，并向 Agent 注入一条清晰说明“未答题目不构成许可”的系统提示；后续用户单题补答或跳过时，通过 `steer`/`followup` 发回原会话。
- **前端**：
  - 挂载到 `conversation.input.dock`（位于输入框上方，绝不替换 `conversation.composer`）。
  - 组件与样式全面对齐 DSH 官方提问卡（参见交互原型）：单行顶栏 + 小字灰题头 + 粗体问题 + 轻盈单行选项 + 单行自定义输入（Shift+Enter 才自动撑高）+ 左下翻页器 + 右下跳过/主色提交（末题且前题有草稿时自动变「跳过并提交」）。

### 2.4 设置系统（`lib/config.js` + `client/settings/`）
- **完全基于宿主标准设置链路**：
  - 后端使用 `@deepseek-ai/schemastery` 声明扁平清晰的 `Config`（11 个字段，用 `.volatile()` 标记支持热更新），不再调用 `dsh-app-boot`、`cordis-plugin-include` 或直读 `profile/package.json`。
  - 前端注册 `plugins.bundle.config`（key = `'dsh-async-tools'`），通过宿主注入的 `props.form`（`{ state, mutate }`）或 `ctx.configForms.get('async-tools-host')` 读写配置，并使用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `SettingsForm`、`Switch`、`SegmentedControl`、`Checkbox`、`Tooltip` 渲染**两张视觉分区卡片（常用功能 3 项 / 命令、等待与语言 2 项，零折叠）**，异步提问为 `关闭` 时隐藏等待秒数输入框，动态注入 `remote.agentPresets` 读取所有可用预设（含用户自建预设）。

---

## 3. 预设维护策略

`presets/dsh-async.patch.yml` 与 `presets/dsh-async-create.patch.yml` 以 DSH `0.4.0-alpha.2` 的 `dsh-web-app/presets/standard.patch.yml` 和 `cordis.patch.yml` 为唯一基线同步构建（保留 `progress-updates`、`tool-subagent`、`tool-subagent-fork` 等 0.4.0 新能力），附带一条轻量校验脚本检查与宿主基线的一致性，避免落后脱节。
