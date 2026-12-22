# dsh-async-tools 设计

本文供维护者查阅。产品行为、默认值、合法范围和文案以[需求](<requirements.md>)为准。目标宿主为 `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 和 `0.3.0-rc.4`，四版共用 `+dsh.0.3.0` 兼容标识，用同一安装件逐版核对；配套包的实际版本按每份宿主安装取值（1.4），不按 RC 编号反推。

## 0. 阅读约定

- 「当前」指本线代码的做法；「开发目标」和各节的处理规则说明要实现的行为，不代表安装件已经通过。宿主接口旁的「已核实」指读过指定版本源码；运行时的证据方法另列。未注明版本的宿主行号以 rc.2 为定位起点。
- 文中的「两版」指 rc.1 与 rc.2 的源码核实依据，不随四版准入自动扩展为四版结论。rc.3、rc.4 只对明确标注的条目核实过：1.2 的 `allow` 根、11.1 的 `timeout` 交回、1.4 的配套包版本与四版相同的预设基线、编辑器 `lib/index.js` 摘要、`RETIRED_BUNDLES`、`dsh-app-boot` 导出集合，2.1 的 CUA 迁移（rc.2 起存在、rc.1 没有），以及测试所用的 `dsh-agent-default-model` 和预设注册表 `dsh-agent-preset-registry` 在四版均存在且导出相同。其余源码定位在 rc.3、rc.4 仍待复核，复核前以 rc.2 行号为起点。验证条目（2.5、第 16 章）按 16.1 在四版各做一遍。
- 第 1–3 章说明装载、保存及逐步生效。目标继续先看 2.3 的设置确认，再看第 10 章的请求许可。命令、等待、结果交付见第 4–7 章，委派和编排见第 8–9 章。提问的服务端和浏览器分别见第 11、13 章。第 14–17 章列出诊断、源码入口、验证办法和未解决的限制。
- 本文未加「需求」前缀的节号指本文。源码定位用于复核契约，接口变化时先核实使用者仍能完成的任务，不为保留现有写法改变承诺。

## 1. 组合、宿主基线与生命周期

### 1.1 单包两角色

宿主把插件配置组织成「行」。本包同一个入口按行配置是否有 `toolName` 分派角色（沿用）：

- 无 `toolName`：宿主配置角色。持有生效配置快照、浏览器入口、提问接管、轻量模型 Token 消耗优化的指引注入、`job_output`/`wait_agent` 隐藏、异步纪律提示段和结果交付账本；不注册任何基础工具，也不关闭任何工具。目标继续由此行的独立子功能按会话提供（第 10 章），不要求预设另挂工具行。
- 有 `toolName`：工具角色。每行只注册指定的那个工具；工具行只在挂载它的预设范围内可见（需求 3.2）。

`cordis.patch.yml` 的宿主行 `id` 必须是 `async-tools-host`，`name` 是平名 `dsh-async-tools` 且不带 `toolName`：带 `toolName` 会把它变成工具行，宿主侧工具进入全局工具层，每个预设都会带上（已核实：`dsh-tools` 的注册按作用域分层，根层注册对所有作用域可见）。行 `id` 是设置与 RPC 的标识：`dsh-settings.describe()` 生成的配置节、本包的保存与只读 RPC、客户端设置页的 `configForms.get('async-tools-host')`（13.1）都按行 `id` 定位宿主行；`name` 只用于模块与入口解析，不作为设置标识。

**依赖按功能取得。** `lib/index.js` 不给两种角色声明一组共同的静态服务。`lib/host.js` 在宿主行建立分层设置、RPC 和指引；按 `jobs` 接入交付，按 `timer`、`sessions` 接入提问，按 `agents`、`tools`、`goals`、`systemPrompt` 接入目标继续。设置页依赖 `settings` 和 `configEditor`，预设目录依赖 `agentPresets`。缺少可选服务只影响相应功能，不用备用设置授予目标许可。工具行按实际工具读取执行服务，不要求设置页所在的组合也提供命令执行器或编排引擎。

### 1.2 两份预设声明

预设使用宿主的声明行 `@deepseek-ai/dsh-agent-preset`（已核实：`dsh-agent-preset/src/index.ts`，`Config = {id, name?, description?, order?, plugins}`，构造时向 `ctx.agentPresets.register` 提交，`plugins` 是完整的子行清单）。

**基线。** `dsh-async` 以随宿主发布的 `standard.patch.yml` 为基线，`dsh-async-create` 以 `cordis.patch.yml` 为基线（需求 3.1、7.3.2）。两份基线在 rc.1 至 rc.4 逐字节相同（已核实：四版的 `standard.patch.yml`、`cordis.patch.yml` 摘要一致）。本包的两份预设文件把基线子行逐字复制，只做下列改动；每条改动给出依据。`tools/validate-preset.mjs`按目标宿主读取 shipped 基线，核对本包预设与基线的差异恰好等于下表。

| 改动 | 依据 |
| --- | --- |
| 禁用 `tool-bash`（`disabled: true`）与 `tool-pwsh` | 需求 3.1：两预设只由 `async_run` 执行命令。rc.2 基线中 `tool-bash` 带 win32 条件、`tool-pwsh` 带非 win32 条件；本包两行都无条件禁用，使 Windows 与 Linux 的工具清单一致。 |
| 禁用 `tool-subagent`（单发 `subagent`）与 `tool-subagent-fork` | 需求 3.1：子代理创建入口唯一为 `async_agent`。 |
| 禁用 `tool-workflow` | 需求 3.1：编排入口唯一为 `async_workflow`。`workflow-ptc` 保留，设置 `maxConcurrentAgents: 8`（9.1），`async_workflow` 行放在同一隔离组内才能取得 `workflowEngine`（已核实：`isolate: workflowEngine` 使该服务只在组内可见）。 |
| 新增四个顶层工具行：`async_run`、`async_wait`、`async_agent`、`async_list_subagent_models` | 需求 3.1、3.2。路由查询不依赖隔离组内的引擎，放顶层。 |
| 在 delegation 隔离组内、`tool-workflow` 行之后新增 `async_workflow` 行 | 需求 2.4、3.2：编排工具需要组内的 `workflowEngine`。 |
| 本包两预设保留 `tool-jobs`，仅将 `inlineOutputBytes` 设为 0（7.2），其余配置和启用条件不变。保留 `tool-schedule`、`tool-goal`、`tool-plugin-manager`、`tool-plugin-market`、`tool-cordis` 等基线行，逐字保留它们的配置与启用条件：standard 基线的 `tool-plugin-manager` 带 `disabled: !!js "!ctx.get('profileContext')"`、`tool-plugin-market` 带 `disabled: true`；cordis 基线的两者都带 `disabled: !!js "!ctx.get('profileContext')"` | 需求 3.1：保留非阻塞管理入口；3.6 明确不再提供按预设动态关闭工具，本包既不改写这些行的启用条件，也不在运行时限制它们，设置页不扫描其供应状态。 |
| `tool-subagent-control` 的配置改为 `{interrupt: true}`（基线为 `false`） | 需求 3.1、3.6 要求保留停止管理入口。基线把 `interrupt_agent` 关掉；本包两预设开启它，使 `list_agents`/`wait_agent`/`send_message`/`interrupt_agent` 中除被隐藏的 `wait_agent` 外都可见。这是本包与基线的一处有意差异，`validate-preset.mjs` 把它列入差异表。 |
| **不写 `agents` 键** | 已核实：rc.1 的 `dsh-agent-loop` 对 `Config.agents` 用 `z.never()`，配置了即校验失败；rc.2 改为弃用并忽略。两预设都不写这个键，两版行为一致。 |
| 不写 `disabled` 护栏表达式 | 已核实：loader 的 `refresh()` 在服务就绪前求值 `disabled`，`agentPresets` 缺席时静默跳过 init；`dsh-agent-preset` 自带 `inject = ['agentPresets']`，注册表缺席时行以 pending 等待。 |
| 两条预设声明行加 `inject: [asyncToolsHost]`，`config` 不变 | 宿主组件 `async-tools-host` 关闭或启动失败时，两份预设要一起停止提供给新会话。已核实：loader 把行级 `inject` 与模块静态 `inject` 合并（`cordis-plugin-loader/src/index.ts:149–155`），依赖的服务缺席时行保持 pending、不调用 `agentPresets.register`；宿主行退出时服务撤回，已注册的声明被解除。`disabled` 表达式做不到这一点，理由见上一行。 |
| 预设行 `id`/`name`/`description` 取需求 5.7.3 原文；`order` 取 5 | `order` 只影响目录排序，不抢默认预设（需求 7.1）。 |

**目标继续不增加预设行。** 保留基线的原生 `tool-goal`，由宿主配置行按第 10 章独立提供 `async_goal`。不要求任何内置或自建预设添加该行；同一步重试的声明限制见 10.3。

**隐藏 `job_output` 与 `wait_agent`：按实际组合是否采纳本包的等待与交付组合判定。** 需求 3.1 要求两预设不向模型提供这两个入口；需求 3.2 要求「自建预设只有在明确采用本包等待和交付组合时才应用对应可见性规则，单独挂载本包查询工具不改变既有工具或消息交付」。所以判定不按预设 ID，而按该 Agent 所在组合实际提供的入口（开发目标）：

```
adopted(agent): boolean
  = 清单含 async_wait
    且清单含交付执行入口（async_run 或 async_workflow）
  清单 = 该 Agent 当前可见的本包注册入口；本包不关闭任何工具，清单无需扣除本包的设置
```

- 两预设的清单天然满足（1.2 差异表：四个顶层行 + `async_workflow` 行），所以两预设下 `deny` 生效。
- **先确认组合，再施加隐藏。** `adoptionOf(agent)` 核对本包登记的定义（`shared.asyncDefinitions`）与该 Agent 实际可见的入口：Native 用实际根 `get(name, viewer)`，PTC 先确认实际程序入口再取 `bindings(viewer)`（见下方「PTC 根的三种清单」）。本包不再施加任何工具关闭限制，没有「被本包自身限制遮住」的定义，不做补回判定。其他插件对 `async_workflow` 或 `async_wait` 的 `restrict`/`allow` 使入口对该 Agent 不可见时按未采用处理：两个入口恢复可见、通知走宿主原生路径、`async_wait` 仍可按 7.2 交付本包作业；限制撤销后下一次重算恢复采用（`test/delivery-host.test.mjs` 的四种限制对照）。
- `adopted` 判定的是隐藏入口和接管其他生产者的条件，不决定本包是否交付自己创建的作业。单挂 `async_run` 或 `async_workflow` 时仍按 7.2 交付本工具的结果，不隐藏原生工具、不接管其他作业。
- 只挂 `async_list_subagent_models`（或只挂某个不产生内容的工具）的自建预设：清单没有 `async_wait` 或没有交付入口 → 不隐藏，既有工具与消息交付不变。
- 宿主原生预设 `standard`/`cordis`：不含本包工具 → 不隐藏。
- 判定在每次重算时现读（第 3.2 节的快照），所以首轮前 `agentPresets.select` 切换预设、`tools/change` 重组合后都会重算：没有已捕获清单时立即施加，已捕获步骤的变化记为 `pending`、在该步 `step/end` 施加；不在旧步骤中撤下或新增。仅保存 Token 消耗优化的设置不改变采纳状态。真正的预设切换、工具行或根被替换后重新核实；不借旧快照接管新组合。

施加方式：在 `agent.ctx` 上调用 `tools.restrict({ deny: ['job_output', 'wait_agent'] })`。已核实的约束：

- `restrict` 只限制**继承**的贡献，`deny` 可以命名尚不存在的工具（`dsh-tools/src/index.ts:263–296`）；`job_output` 由预设子行 `tool-jobs` 注册，对 Agent 作用域是继承项，可以限制。`run_code` 不可命名。
- 必须在 `agent.ctx` 上调用；在根上下文调用会抛错（`index.ts:276`）。
- 每次工具执行用当前 `root.get(name, scope)` 与 `toolStep.declares(entry)` 两项核对（`index.ts:559–561`）：`restrict` 立即影响当前步骤尚未执行的调用，所以只在步骤边界施加（第 3.2 节）；`agent/created` 发生在任何步骤之前，新 Agent 第一步就看不到这两个工具。
- 限制使 PTC 程序的绑定同步消失：PTC 注册表的绑定经 `ctx.tools.setRoot` 取本作用域的注册，`bindingEntries.get(name, agentScope)` 走同一受限视图（已核实：`dsh-tool-registry-ptc/src/index.ts:53–99,196–205`）。

**PTC 根的三种清单。** 随包两预设使用 Native 根；宿主 `ptc` 使用程序根。`preset-binding.js` 的 `toolView` 用 `selectBaseRoot(scope)` 和 `PtcToolRegistry` 识别程序根，核对 `declaredBy` 后取实际绑定。须区分模型可直接调用的入口、Agent 所在作用域的注册和本步程序绑定，不能按 `run_code` 这个名字判断。两版 `dsh-tools/src/index.ts:435–496` 按作用域选最近根并将 `registrations` 接给它；外层执行宿主还可派生入口。`dsh-tool-registry-ptc/src/index.ts:103–145,174–209` 的 `getAll()` 只有程序入口，`bindings` 才给出程序能调用的定义。

- **组合与动作。** 以实际根、作用域及确认的本包定义判定 1.2 的组合，不以名字或仅挂查询工具判定。当前 PTC 组合无法由顶层清单确认；取得可靠绑定时按相同采纳条件核对。读不到绑定时不猜测、不改原通知；应支持却不能确认的组合仍需处理。PTC 下始终不提供 `async_goal`。
- **根和步骤。** 两版没有公开的根对象查询。经版本及宿主实现核验后，在注册表查询之外只读 `ToolsService.selectBaseRoot(scope)`，核实实际根为当前宿主导出的 `PtcToolRegistry`，再用其公开 `declaredBy(toolStep)` 和 `bindings(agent, toolStep)`，不解析 SDK 文字。`declaredBy` 识别派生入口；`bindings` 首查会固定这一步的定义，须在本步已确定清单、限制已按 3.2 施加的正常组稿阶段读取，与宿主 `tools:sdk` 共用同一 `ToolStep`。不得为设置页预先固定运行步骤。
- **只读视图。** 重算采纳状态和指引适用性时只读无 `toolStep` 的当前视图。`selectBaseRoot`、`registrations` 属 TypeScript 私有实现，只用于核对根与定义身份，不替换根或服务。无法确认根、工具身份或当前绑定时按未采用处理，不因入口改名报缺失，也不新增任何限制。
- **rc.3/4 的按名过滤根。** `dsh-tool-registry-native` 新增 `allow`（已核实 rc.3、rc.4 `src/index.ts:14–44` 相同；rc.1、rc.2 没有此项）：省略时仍是 `NativeToolRegistry`，`[]` 全关；配置后 `setRoot` 收到普通对象，`register`、`include` 转给内部的 `NativeToolRegistry`，`get` 只放行名单内的名字，`getAll` 按名字过滤。随包只有 `chat` 配置了 `[web_search, web_fetch]`，standard、cordis、ptc 未配置。本包不按 `instanceof` 识别该对象，`toolView` 以实际视图为准：无步骤时读 `tools.getAll(scope)`，有步骤时取 `toolStep.declarations` 并用 `declares` 核对同一对象，两者都已经过该过滤。名单滤掉 `async_wait` 或交付入口的会话按未采用处理。`registrations`、PTC `bindings` 的注册来源和 10.1 的临时比较根不经该过滤，只用于核对身份，不能证明可见，也不改变名单。

**以会话实际预设为准。** 用 `agentPresets.composedPreset(agent.ctx)` 读会话**实际**组合（已核实：`dsh-agent-preset-registry/src/index.ts:360`；`presetForSession(session)` 读的是日志记录，恢复会话时才有值）。未独立选择预设的子代理经 `composeFrom` 加入父预设的同一修订（`index.ts:340–354`），独立选择则由 `dsh-subagent/src/child-agent.ts:182–197` 调用 `mount`——这意味着绑定名单对子代理同样成立，提问接管要另外用 `session.header.origin !== 'subagent'` 排除（第 11 章）。

### 1.3 功能绑定（boundPresets）

「适用预设」名单是 3.4 表中所有功能的共同条件（需求 3.4、3.6）：异步纪律提示段、静默失败防护、提问接管、轻量模型 Token 消耗优化的指引注入。统一实现为一个**预设判定器**（开发目标）：

```
bound(agent): boolean
  = boundPresets（当前生效设置）包含 agentPresets.composedPreset(agent.ctx)
```

`bound(agent)` 在每次重算时现读，不跨步骤缓存：第 3 章的快照在步骤边界切换，所以设置保存后，空闲会话立即生效、运行中会话从下一步骤生效（需求 3.6.2）；静默失败防护与提问接管在每次调用时现读。空数组表示不绑定任何预设，不停止异步工具本身。

`composedPreset` 在 Agent 组合尚未绑定时返回 `undefined`（例如无预设的自由组合），判定为未绑定。

### 1.4 安装、升级、停用、卸载

**安装。** 包经宿主安装通道装载后，`cordis.patch.yml` 的宿主行和两份预设声明同时进入组合；预设与设置可见，工具在选择了它们的新会话中可用（需求 7.1）。开发目标：

- `host.js` 的 `configureSettingsRow` 在注入回调中调用 `child.settings.configure({ auto: false }, ctx.fiber)`，明确指定所属行而不是注入子功能，随作用域释放（`dsh-settings/src/index.ts:266–277`）。`auto: false` 只关闭自动页。`describe()` 仍对有 volatile 字段的活动行执行 `volatileForm(schema)` 和 `schema.toJSON()`（`:304–343`），所以宽松 schema 必须能往返转换（2.2）。逐版核对对应行的 `presentations` 与 `autoGenerate`，并确认只有 `plugins.bundle.config` 自定义设置页（第 13 章）。
- `dsh.client.inject` 列出客户端依赖；宿主把平名包纳入客户端模块图。客户端模块导出 `inject` 与 `apply`（已核实：`dsh-client-ui-settings/src/client/index.ts` 形态）。

**依赖、来源与拒载**（需求 7.1.1、7.3）。包版本形如 `X.Y.Z-alpha.N+dsh.0.3.0`。`package.json` 把随 DSH 发布的对等依赖限定在 `0.3.0-rc.4 || 0.3.0-rc.3 || 0.3.0-rc.2 || 0.3.0-rc.1`，并标为可选，避免开启 `autoInstallPeers` 时重复安装宿主。配套对等依赖 `cordis ~4.2.0`、`cordis-plugin-timer ~1.3.0`、`cordis-plugin-include ~1.2.0`、`schemastery ~3.20.0` 同样是可选 peer：运行时必需，但由宿主安装提供，不随本包安装。四份宿主的实际版本：rc.1、rc.2 为 4.2.0 / 1.3.0 / 1.2.0 / 3.20.0，rc.3、rc.4 为 4.2.1 / 1.3.1 / 1.2.1 / 3.20.1；`@deepseek-ai/dsh` 自身对这些包声明的 `~` 范围与本包的 peer 范围处于同一小版本线。唯一直接依赖是 `zod 4.6.6`（提问记录校验），与宿主 `dsh-agent` 声明并解析的版本相同。本包没有安装期脚本，不自动批准依赖脚本。

**schema 的来源。** `lib/config.js` 不导入宿主模块，默认值与自检可离线加载。装载器用的 schema 在 `lib/host-schema.js` 构造：先以 `import.meta.resolve('@deepseek-ai/dsh/package.json')` 定位正在加载本包的 DSH 主包，用该真实文件作 `createRequire` 锚点解析 `@deepseek-ai/schemastery/package.json`，核主包名、库名、版本同时满足本包 peer 范围与主包自身声明的 `~` 下界、`exports['.'].import` 为 `./lib/index.mjs` 且入口归属该包目录，再以真实 file URL 导入 ESM。本包不再裸导入 schemastery，旧 profile 残留的副本不会被误用；实际使用的来源记录在 `schemaSource`。

**激活核对。** `lib/host-compat.js` 在宿主行和每个工具行注册前运行 `assertHostCompatibility`，核对 `getDshRuntimeVersion()` 属于准入集合、DSH 主包清单、可取得的 `profileContext.installAnchor`、`pluginPackages.resolution` 安装表及其声明者，并复核初次装载与本次激活的模块入口一致（热替换后入口漂移即拒载）。随 DSH 发布的对等依赖须与运行版本一致并解析到安装树；有表时每个所消费的 peer 都必须是表中的安装条目且与版本、真实路径相符，表缺主包、任一所消费 peer 或 zod 条目、`entries` 不是数组均拒载，不转记未验；没有安装表时，所消费的 peer 须等于 CLI 主包自身解析到的文件，同版异树拒载。schemastery 重新按锚点解析并与 `schemaSource` 逐字段比对。

直接依赖 zod 另按宿主声明者锚定：`dsh-agent` 的清单声明 zod 且其范围接受所解析的版本，从其 `package.json` 位置解析到的副本是宿主的 zod，版本须等于本包精确声明，且与本包实际解析的 zod 同版、与初次解析同入口。实际副本只接受三种位置：本包自己的 `node_modules`、承载本包的 `node_modules` 同层（npm 或 pnpm 布局）、官方通道提升到 profile 的 `node_modules`；其他祖先或任意外部路径拒载。有表时再核 zod 条目的 `scope`（`installation` 或 `profile`，作为 `direct.zod.scope` 返回）、版本、真实路径，以及 `declarer` 的清单声明 zod 且其范围接受该版本；表的声明者是广度优先的首个声明者，可能不是 `dsh-agent`，与本包锚定分查。副本位于 profile 而表未列出时返回 `profile`。没有安装表（服务缺席或 `resolution` 未发布）时只凭声明者锚定，副本位置规则与有表时相同，`direct.zod.scope` 记为 `declarer`、`installationVersion` 取宿主锚定的版本，不冒充表的实证。错误信息只含包名，不含本机路径。

同一 RC 的其他安装若使用不同补丁版，可能与精确声明冲突。新装和更新分别核对宿主实际依赖、方案锁文件、自动补依赖、待批准脚本和插件加载来源（V-LIFE-1、2）；不能只根据 RC 编号或方案顶层清单判断。

**停用与卸载**（需求 7.2）：

- **撤下声明。** 两条预设声明行注入 `applyHost` 提供的 `asyncToolsHost`。只关闭 `async-tools-host`、启动失败或更新时暂失该服务，声明行仍在，管理页显示「等待依赖」；服务恢复后重新注册。关闭或移除整包则从根 Include 移除本包各行。两种情况都不能再按退役声明创建或重新打开会话，`resume` 经 `presets.resolve` 会报 `agent-preset/not-found`，直到有效声明重新注册（`dsh-api-session-controller/src/agent.ts:263–276,300–320`）。整份复制声明的自建预设也依赖此服务；去掉该注入才独立注册（`test/preset-cascade.test.mjs` 的 N1）。
- **已挂载的组合。** 预设注册表持有独立的 `PresetTree`。撤下声明只将对应修订标为 `retired`，旧 Agent 可继续使用其工具行；新注册的同名修订另有作用域。退役修订在最后一个引用释放后才销毁。读取历史会话也可短暂持有引用，不能据此推断还有 Agent（`dsh-agent-preset-registry/src/mount.ts:9–24`、`src/index.ts:123–158,190–194,293–317,428–437`）。
- **目标继续随宿主行启停。** 停用宿主行或整个包，原会话即使保留预设修订，新请求也拿不到 `async_goal`。重新启用时，新宿主行按 2.3 读取当前设置，按 10.1 重新核实已有会话。不要求先打开随包预设或重新保存开关。
- 作业归发起会话，由 `dsh-jobs` 的 owner 管理。卸载本包或关闭宿主行时，交付账本中尚未确认送达的恢复副本随行消失（第 7.5 节），`job_output`/`wait_agent` 的限制、`tool:jobs` 提示段的遮蔽（3.3）随宿主行释放；工具行由各自预设修订持有，旧会话可能继续使用；已启动的命令继续运行。宿主仍提供 `tool-jobs` 时，预期新步骤由宿主 `job_output` 恢复可用，`tool:jobs` 段恢复宿主原句（含收集句），本包不再拦截宿主通知，结算由宿主 `dsh-tool-jobs` 通知并指向 `job_output`；已捕获步骤中只有实际撤下的定义才会在派发时得到 `UNKNOWN_TOOL`（17.2 L-3）。
- 停用或卸载时，停止接收新批次，对本包仍持有的请求逐一明确取消（11.5），不以部分答案或空答案正常结束。后续提问走宿主流程。已经结束的请求不再交还；内存中的补答入口随服务消失，已写入原会话的历史保留。关闭接管开关或移出绑定名单只影响新提问，已接管的批次仍按原规则处理（需求 3.4、4.4）。
- 默认预设风险：用户把默认预设选成本包预设后，移除、停用该预设或关闭宿主行都会使 `agentPresets.select` 抛 `agent-preset/not-found`（已核实 `dsh-agent-preset-registry/src/index.ts:130–139,275–291`：退役或损坏的定义不能被 retain，错误码按 id 查无给出，不是 `invalid`）。设置页按需求 5.7.4 的原文提示；补救不依赖已卸载的插件。

**升级中的热更失败恢复**（需求 7.3.2）。开发目标：宿主更新通道替换生产者行时，本包各功能的监听都挂在行上下文的 `effect` 上，Cordis 在旧 fiber 退出时逐一调用 disposer；后台作业由 `dsh-jobs-local` 持有，不归生产者行，所以行替换不杀作业。需要核实的是：旧 fiber 的 disposer 跑完到新 fiber 注册完成之间，同一事件的监听不会重复（证据待补，第 16 章 V-LIFE-3）。

### 1.5 证据方法

- 预设差异：`npm run check:preset` 在四版基线上各跑一次，将差异与 1.2 表逐条对照；测试把「差异恰好等于表中条目」写成断言，任一基线漂移都会使测试失败并指出漂移行。两条声明行的 `inject: [asyncToolsHost]` 也在差异清单里。
- 级联停用：`test/preset-cascade.test.mjs` 走真实 `boot` 与 `reconcileProfilePatches`，覆盖“启动后已注册、关闭宿主行后解除注册且行保持 pending、重新打开后恢复、带着覆盖冷启动”四种状态；在四版的隔离实例按本节第 1.4 条各做一遍组件开关，核对新会话的工具清单、已打开会话仍能 `async_wait` 取回已有作业且不再自动送达、关闭期间旧会话打不开并在重新打开后恢复；从上一版候选保留原配置升级到本候选，核对设置读数不变。
- 四版加载：在四版的隔离实例各装一次同一安装件，核对预设目录（`agentPresets.list()` 的 `id/name/description/order`，无 `broken`）、管理页完整版本、设置页、五个基础工具可见。
- `async_goal` 单列：两随包预设、`standard`、`cordis` 和自建预设都不加该行。开启后仅合资格直调请求可用；PTC 模型清单、程序绑定、指引均无此工具。新步骤与同一步重试分开核对（10.2、10.5）。
- 隐藏生效：在两预设的新会话里让模型调用 `job_output`、`wait_agent`，预期 `UNKNOWN_TOOL`；`interrupt_agent` 可见且能停止子代理（`interrupt: true`）；在宿主 `standard` 预设的会话里预期 `job_output` 可调用。自建预设三种对照（需求 3.2）：同时挂 `async_wait` + `async_run` 的自建预设 → 隐藏；只挂 `async_list_subagent_models` → 不隐藏、既有工具与消息交付不变；只挂 `async_wait` 不挂交付入口 → 不隐藏。同一组会话核对组稿：采用组合的 Agent 的 `tool:jobs` 段只含宿主前两句与本包收集句，不含 `job_output`；`standard` 会话的 `tool:jobs` 段是宿主原句。
- 控制器：自建预设只挂 `async_run`、只挂 `async_workflow`（都没有 `tool-jobs` 行）各一例，作业能启动并在结算后交付一次（4.1）。
- rc.3/4 过滤根：自建预设挂 `native-tool-registry` 并配置 `allow`，名单内外各取本包工具，核对 `tools.getAll` 与模型清单一致、名单外调用得 `UNKNOWN_TOOL`；随包 `chat` 会话不出现本包工具。
- 采用判定（`test/delivery-host.test.mjs:89–162`，四版各跑一次）：只挂 `async_wait` + `async_workflow` 的自建预设，依次核 (a) 无其他限制：采用，`job_output`/`wait_agent` 隐藏，本包交付；(b) 另一插件在同一 Agent 上 `restrict({ deny: ['async_workflow'] })`：不采用，两个入口恢复、按宿主原生通知读取，`async_wait` 仍可用；(c) 撤销该限制：恢复采用；(d) 同一 Agent 上限制 `async_wait`：不采用也不能等待，撤销后恢复；(e) rc.3/4 在 `agent.ctx` 另选更近的 `allow` 根：名单不含 `async_workflow` 时不采用，含时采用。本包不施加工具关闭，没有需要补回的本包限制。
- 生命周期：V-LIFE-1～4（第 16 章）。

## 2. 配置与设置界面

### 2.1 字段、来源与优先级

**按字段合并，按来源保存。** 宿主的补丁整段替换 `config`（`cordis-plugin-include/src/patch.ts:165–170`）。例如，当前配置方案（profile）开启了目标继续，DSH 用户配置（HOME）只设界面语言。Loader 收到的行只含语言，解析时会给开关补上默认值。插件必须先从各层原始设置选出字段，再补默认值，才能同时采用方案的开关和 HOME 的语言。

`settings-layers.js` 的 `loadLayers` 和 `project` 负责取值与定位，运行时同步和保存预演共用同一算法：

1. **定位宿主行。** 按 `profileContext` 读取包、profile、HOME 和命令行补丁，对副本调用 `applyEntryPatches`。`index.entry(id)` 定位声明，`index.key(id, 'config')` 定位实际提供配置的记录。声明在 HOME 之前且 HOME 覆盖了本行 `config` 时写 HOME，否则写 profile。`configEditor.configuration()` 返回的 `override` 是写入层的原始覆盖，`inherited` 是去掉该层匹配配置后的整行。插件按本次激活的 `entry` 找到对应记录，写入层未被接管时核对这两项与分层结果一致。命令行接管整行时只用实际最高行和默认值，不从被遮住的用户设置补值，也不允许在本页保存。
2. **逐项取值。** 每份文件只取本行最后一条提供 `config` 的匹配记录，较早记录不构成另一层。依次从 HOME、profile、包提供的宿主配置行查找每个字段自身的键，均未设置才用默认值。显式 `false`、空名单和与继承值相同的选择都保留。来自 HOME 或 profile 覆盖记录的键标为自定义，`insert` 声明本身不算覆盖；能否改值和清除分别按 2.2 判断。`boundPresets` 取整份名单，`guidanceAndTools` 按下文的子项取值。遇到损坏的设置段不再从更低层补值。
3. **区分读取与采用。** 分层结果包含原始行、字段来源、值及有序记录位置。草稿预演只改副本，保存前读盘用于发现冲突；运行值由 2.3 的 `adopt` 更新。读取开关时不加载方案。无法核实的表达式不作为设置值，也不从下层猜值。

**避免读取时改写方案。** `loadProfileDirectory` 可能移除退役包，rc.2 起还可能迁移旧 CUA 配置。`configuration()`、`settings.describe()` 也会间接加载方案。`readOnlyProfile` 在调用前检查清单：四版均拦截已选退役包，rc.2 起也拦截已选或仍列在 `dependencies` 的旧 CUA 包。迁移留给宿主启动。查看详情、复制说明和预览不触发重新加载；保存时在锁内核实当前文件，不能凭缓存写入。

宿主依据：`dsh-app-boot/src/profile-context.ts:63–85`、`src/profile.ts`（rc.1:780–786、rc.2:781–789）、rc.2 `src/migrate-cua.ts:41–77`、`dsh-config-editor/src/index.ts:64–128,215–230,363–381`、`dsh-settings/src/index.ts:304–307`。

**装载与运行值。**

- `lib/host-schema.js` 只在 `settings` 上标一次 `.volatile()`，不在子字段重复标记。`loose(schema)` 用 `z.union([schema, z.any()])` 接收损坏原值供修复；不使用会丢失原值的异常回退或无法序列化的 `transform`。即使设置页为 `auto: false`，`describe()` 仍要序列化 schema（`schemastery/src/index.ts:488–552`、`dsh-settings/src/index.ts:304–343`）。
- `lib/config.js` 定义默认值、合法范围、字段间约束和校验方法。描述、等待预算和提问计时按各自约定的时点读运行快照；Token 消耗优化的指引段按第 3 章逐步切换，目标继续按第 10 章逐次请求判断。
- `agentLang`、`uiLang` 两个语言字段各自生效（需求 5.3）。

**「轻量模型 Token 消耗优化」与各预设选择。** 以下是合并并补齐默认值后的运行形态，不是一次保存的数据：

```
guidanceAndTools: {
  mode: 'off' | 'all' | 'perPreset',   // 顶部三选一模式，默认 off
  presets: {                           // 键为预设 ID；只在 mode 为 perPreset 时参与取值
    [presetId]: { mode: 'off' | 'all' | 'custom', guidance: { [短句ID]: boolean } }
  }
}
```

- **存储键沿用 `guidanceAndTools`。** 需求 5.2 要求「读取旧版 `guidanceAndTools` 配置时平滑兼容，忽略已移除的关闭工具字段」：同一键才能让旧文件里的记录继续被读到；换键会让这些记录变成无人读取的未知键，还得写迁移。分层取值、`_asyncToolsOverride` 标记、按叶子编辑、整批清除和嵌套修复都按这个组名工作，形状改变只发生在组内。不迁移、不改写旧文件，兼容只是下文的读取规则。
- 三个叶子。顶部 `mode` 是一项；`all` 对名单内全部预设备注全部适用指引，`perPreset` 按各预设自己的记录取值，未列出记录的预设按 `off`。预设记录的 `mode` 与 `guidance` 各是一项：`guidance` 只在 `custom` 时读取，稀疏写法 `{ [短句ID]: boolean }` 按 `lib/config.js` 的 `GUIDANCE_IDS` 校验、按需求 5.7.13 原文顺序生成运行数组，不保存原文；`custom` 下全部未选是合法状态，该预设不注入任何短句。以预设 ID 而非名称或列表序号区分每份记录。不得把原来的明确取消读成缺省。修改已有旧数组时只在本层把原选择等价展开为这 16 项，再应用单项修改；不从其他层展开。只改模式时，原选择不变。
- **旧文件读取规则。** 顶部模式按层从高到低取第一个出现的 `mode`；某层 `mode` 缺席而 `enabled` 是布尔值时由它换算：`false` → `off`，`true` → `perPreset`（每个预设注入的内容与换算前一致：有选择的预设为 `custom`，其余为 `off`）；同一层同时有 `mode` 与 `enabled` 只读 `mode`，`enabled` 不是布尔值时当作缺席，不产生诊断。预设记录的模式同样按层取第一个出现的 `mode`；各层都没有时，按叶子规则合并后的 `guidance` 选择非空 → `custom`，否则 → `off`。旧版 `tools` 子对象不是本包字段：不校验、不产生诊断、不形成叶子、不施加任何限制；该层因其他编辑被改写时随原记录保留，整批清除或移除该预设记录时一并删除（需求 3.6.1、8.6 第 4 条）。
- 按各层原始键的并集取预设，逐项从高到低查找：先看有没有记录，再按 `mode`、`guidance` 各自的叶子取值。`false`、`off` 和明确空选都是自身值，缺项才继承。逐层校验容器与已出现的键，合并后再校验完整形态。不能仅因片段缺 `mode`、`presets`、预设记录的 `mode` 或部分 `guidance` 就视为损坏；类型错误、重复或非法 ID 仍按 2.2 处理。旧数组（包括空数组 `[]`）读取时展开为 16 个显式布尔值，空数组同样遮住下层的 `true`；稀疏对象只展开出现的键，缺失键才继承。保留名单外或目录暂缺的记录，运行时按 3.1 筛选，不迁移同名记录。旧的完整配置无需重写即可使用，不能事后猜测哪些显式键曾由旧表单补齐。
- 例如 A、B 两个方案的 `standard` 选择不同，HOME 只覆盖语言。A 只选「全部开启」时，HOME 在原值上只增加 `guidanceAndTools: { mode: 'all' }`。B 也可能开启，但只能应用 B 自己已绑定的预设记录，不能收到 A 的指引。A 再把 `standard` 改为「自选条目」并勾选两条时，HOME 只新增 `presets.standard.mode` 与两个短句路径；B 的同一项可能受影响，其他预设继续分别继承。共享影响在操作前提示（13.1）。

### 2.2 校验策略：装载期放宽，保存期拒绝

**装载。** `fiber.resolveConfig` 在 `apply` 前抛错会使本行无法激活，设置页也就没有修复入口。插件因此按 2.1 接收原值，再校验类型、范围、字段关系、预设 ID 和嵌套选择。`settings` 缺省或为 `null` 时本层没有设置；字符串、数组等整段损坏只报一项 `corrupt`。显式 `agentManageGoal: null` 是非法开关，`project` 在 schema 补默认值后还原这个原值。不能安全传给页面的原值标 `rawReadable: false`，不用默认值代替。

**自检。** `createSettingsState` 对启动时非法的字段用合法默认值，对运行中失效的字段保留上一合法值并告警，合法字段照常更新。恢复关联字段后再检查约束。修复后撤下相应诊断，降级不改写文件。开关本身非法或设置段损坏时，即使回退值为真，也不能用它继续目标；其他字段的单项错误不影响合法开关（2.3）。

**字段关系三处一致（SET-03）。** 服务端 `lib/config.js` 的 `CHAIN_INEQUALITIES`、`lib/budget-limits.js` 的 `CHAIN_INEQUALITIES` 与客户端 `CHAIN_PAIRS` 必须包含同一组关系：`minYieldMs ≤ defaultYieldMs ≤ maxYieldMs`、`minWaitMs ≤ maxWaitMs`、`pollIntervalMs ≤ maxWaitMs`。现有 `lib/config.js` 与 `lib/budget-limits.js` 都缺少 `{ lower: 'minWaitMs', upper: 'maxWaitMs' }`（`budget-limits.js` 为 `['minWaitMs', 'maxWaitMs']` 形式），导致手改配置文件把下限设得大于上限时页面校验会报错而装载与运行期不报错；两处都补回该对（`validateSettingsRelations` 已支持只有 `lower`/`upper` 的条目），并在测试中核对三处关系集合一致。保存、装载与运行期共用这一份关系表，不再各写一套。

**保存入口。** 设置页只暂存草稿，清空数值框暂存为 `unset`，而非空串或 `null`。`async-tools-settings/save` 经同一宿主 Gateway 调用，普通操作只含本包明确允许的 `['settings', 字段]`，Token 消耗优化只接受下文列出的子项。清除与设置是不同操作。普通提交只接受变化的字段，不接受客户端指派其他行、任意嵌套路径、未知键或表达式。只有 `settings` 整段损坏、原值确属本次可编辑的用户覆盖，并且用户明确暂存整项清除时，才接受 `unset ['settings']`。服务端在锁内重查损坏类型、原值、来源和版本，先移除损坏项；如有同时明确设置的业务字段，以这些 `set` 重建稀疏对象。没有业务字段也可以单独清除，不要求修改无关字段。不得以此替换合法对象或清空仅个别字段损坏的对象，也不接受客户端传入任意整段配置。原有未知键和无关配置照旧保留。客户端入口和反馈见 13.1。

**指引只提交明确操作。** 正常编辑 `settings.guidanceAndTools` 时只允许 `mode`、`presets → 预设 ID → mode` 和 `presets → 预设 ID → guidance → 短句 ID`。用分段数组传路径，预设 ID 是不拆分的非空字符串，按自身键存取；不能经点号解路径或沿原型链写入。禁止整组替换和重复、重叠操作。按 5.4.2 保留暂时取消绑定前已编辑的草稿，保存时同一份提交处理名单及各预设的变更。预览、限制、锁内重查、写后核实和冲突判断都用这些独立路径，不用规范化后的整组对象作差异。保存不等待任何工具供应读取：`settings-state.js` 的 `state`、`preview`、`save` 都不再调用 `toolStatus`/`toolSupply`，回执里没有 `toolStatus` 与 `operations`。

- `set` 只建立必要的本层容器和指定键，不补同组其他子项，也不改写同层的旧 `enabled` 或 `tools`。`unset` 只删该键，再从内到外移除已空的本层容器。清除同预设的一条指引，不能清除其余指引；清除模式也不能删除任何预设。用户取消选择是明确的 `false`，不是清除。
- 保留 5.7.13 的全部预设清除，另行确认。客户端提交明确的批量清除意图而非通配路径；服务端在锁内从原始记录枚举所有相关子项，包括写入层的顶部 `mode`、旧 `enabled`、未勾选或目录缺席的预设记录及其旧 `tools` 子对象。只有本次能完整移除全部相应自定义选择、不遗留下层自定义时才显示该入口和全部清除原文；跨层检查同样覆盖顶部 `mode` 与旧 `enabled`；否则保留各项确实可执行的操作。清除后本组与所有预设恢复默认关闭（需求 5.4.2、5.7.13 的清除前说明）。不得用一次全组删除代替单项清除或删掉未确认的草稿。

**嵌套损坏只修复出错的部分。** 按当前原始层查明哪个键或旧数组元素不合法，再生成降级和修复记录，不能先把坏值规范化为空选。判定不依赖预设是否已勾选或目录能否读到。每条记录有本次分层版本内唯一且重读时稳定的 `issueId`。同一旧数组的所有错误元素合为一条记录，完整列出每处原下标与原值。服务端保留实际来源、原始分段路径、原值及错误种类；客户端只得到允许展示的原值、定位信息和适用操作。降级也以该范围为限，其他合法选择照常按第 3 章使用。旧 `enabled`、`tools` 不在修复范围：前者只在是布尔值时参与换算，后者不读取。

| 原始输入 | 最小修复单位和结果 |
| --- | --- |
| `mode`（顶部或某份预设记录）不是三个合法值之一 | 仅移除本层的这个 `mode` 键，预览它将继承的模式；下层只有旧 `enabled` 时按换算结果显示 |
| `presets[p].guidance` 为字符串等无法解释的内容 | 仅移除本层预设 `p` 的 `guidance` 键，预览它将继承的选择。保留同一预设的 `mode`、其他预设、顶部模式和名单 |
| `guidance` 是旧数组，夹有未知 ID、非字符串或重复项 | 以本次原数组和原始下标定位错误元素。移除非法元素及重复项中后出现的副本，保留首次出现的合法选择、原顺序和旧数组的完整选择语义。若原数组非空且全是坏项，清除的是无有效内容的 `guidance` 覆盖，预览继承；原来合法的空数组不属故障，不能改动 |
| `guidance` 为稀疏对象，个别短句 ID 非法或值不是布尔值 | 只处理对应错误键。可正常编辑的合法 ID 仍能单独改值；不因出现错误删除其他合法键，保留格式允许的无关扩展 |
| `guidanceAndTools`、`presets` 或某份预设记录本身非对象 | 只移除该损坏容器；若能逐项识别，必须继续向下定位。不能将能识别的合法对象登记成整段损坏 |

1. **明确暂存。** 除普通叶子操作外，`preview` 和 `save` 接受专用的 `clearInvalid(issueId)`，只表示用户要求清除已标出的非法原值。错误数组按同一预设的这一份数组集中列出所有坏项和各自位置，一次确认只处理列出的错误。除去错误后不得带入未编辑的继承值或默认键。内容、范围或原始位置变化就要求重新核对，不能指向新露出的下层值。无需切换预设、改变名单或另改一个合法字段。
2. **先预演，锁内再核实。** 按下文同一版本在原始副本上先执行最小修复，再合并不重叠的明确修改；按写后层次重新校验，返回保留项、继承项、实际生效与待保存的区别，以及剩余问题。宿主编辑锁内重新定位本行、原层、路径、整份原数组及错误下标，重跑校验，确认该项仍坏且本次可原位修复。拒绝任意路径、客户端传入的替换对象、已合法项、重复标识，以及与整批清除、祖先或后代修改重叠的操作。`issueId` 由客户端看到的分层版本、来源、路径和原值算出：提交的版本已过期时仍整次不写，但锁内按同一来源、路径和原值能重新找到的坏项继续参与校验，使拒绝原因反映当下能核实的限制（跨层、位置或连删）；已消失或已变化的标识跳过，不指向新露出的值；没有任何修复能匹配时按冲突拒绝。任一项受限或仍有非法输入时整次不写；跨文件、只读和来源不明按下表处理。
3. **写后核对。** 在原文件层核实只移除了指定坏项，保留的合法元素、兄弟键、无关记录与预演一致；再核对实际继承来源、诊断和运行结果。预设未关联时只修正记录，不在会话中启用。只有确认原错误已消失才撤下该条诊断；失败或未确认时保留草稿供核对，不能把旧下标套在重读后的数组上重试。

**写哪个文件、文件里的哪一条。** 同一文件可以有多条补丁指向本行。两版 `configEditor.edit` 只允许传一份原始 `config`，不能指定补丁位置。读取时最后一条带 `config` 的匹配记录提供覆盖；改写时最后一条匹配记录接收整份新值，哪怕它原来只有 `disabled: false`；删除时又可能同时删除多条记录的 `config`。要保护被遮住的旧记录，也要确保真正移除用户指定的原键，不能只比较保存前后的运行值。

- **记下原位。** 逐文件保留有序原始记录，用实际 `entry.options.id`、`insert === undefined` 及名称为空或与本行相同的规则找出所有匹配项 `M`；其中自身具有 `config` 键的是 `C`，不按真值过滤。记录每条的原序号、原始内容和非配置键。以组合索引 `index.key(id, 'config')` 核对最后生效记录，不能把同名、不同模块的行、插入声明或未应用的早期补丁当作来源。每个自定义项及损坏项绑定文件、具体记录、分段路径和原值；旧数组另含元素位置。被遮住的补丁不参与业务继承，但仍须保护。依据：`cordis-plugin-include/src/patch.ts:136–170`、`dsh-config-editor/src/index.ts:81–104,363–381`。
- **按编辑器的实际写法选择入口。** 公开方法在 `next` 与 `inherited` 深相等时会清除 `C` 中全部 `config`，只剩 `id` 和可选 `name` 的记录也会删除；否则只写 `M` 末项，没有匹配记录才追加。`planEdit` 据此选择下表中的入口，在写入层副本预演修改，保留其他行、未改键和相对次序。若 YAML 别名等使位置无法核实，则不猜位置（`dsh-config-editor/src/index.ts:236–252,305–346`）。

**先选择能表达这次操作的宿主入口。** `settings-layers.js` 按同一层的 `M`、`C` 和目标位置判断操作。公开 `edit` 能完成的修改优先走公开入口。需指定记录时，只有 `supportsPosition` 核实当前编辑器后，才为预演和保存生成含 `position` 的计划；无法安全改原位或会连删时，分别报 `position` 或 `multiple`。

| 原位操作 | 使用公开 `edit` 的条件 | 需要指定记录的情况 |
| --- | --- | --- |
| 新增覆盖 | 没有 `C`，按编辑器规则添加到末条匹配记录或新记录，不动其他键 | 位置不明不写 |
| 改值、部分清除、修复，仍有配置 | `C` 末项就是 `M` 末项，而且按下文保留同值后只替换原位 | 后面另有只含 `disabled` 等键的记录时，只改 `C` 末项，不在后条新建覆盖 |
| 清空当前覆盖 | `C` 只有一项，删除后确实得到 `inherited` | `C` 有多项时，只去掉生效记录的 `config`，保留该记录的其他键和较早的所有记录 |

清空后重新组合。若较早的 `config` 重新生效，`collateral` 核对是否会连带改变未编辑项；不能只因露出的也是合法值就允许保存。预演须说明实际来源、共享范围及开关风险，尤其是目标开关可能从关闭变为开启。较早记录与其他行的原始内容必须保持不变。不能用空 `config`、孤立标记或复制继承值来遮住它。如果会改变非设置行为、露出非法输入、授予未预览的权限或不能完成所称的全部清除，整次不写。`editRow` 与 `settings.mutate` 最终仍用相同替换规则，删除行再插入既改变声明又跨多次提交，不作备用写法。

**指定记录的宿主事务（`settings-transaction.js`）。** 两版 `dsh-config-editor/src/index.ts:215–358` 的 `replaceConfig` 把锁、同步和提交分成 `exclusive`、`synchronize` 和 `commit`。这三个 TypeScript 私有方法在两版随包的 `lib/index.js:232–327` 仍可定位，非公开契约。仅当公开入口的实际改动与用户意图不等、差异确因同文件位置或删除集合造成时，才经 `editPosition` 使用它们。不能在 `edit` 失败后换入口重试。

1. **限定实现。** 确认是宿主当前提供的 `ConfigEditor` 实例及对应原型实现，服务、构造器和当前作用域一致。核对实际入口、版本和经验证的构建摘要；四个目标版本所核入口的 SHA-256 均为 `344dc25df017178e8ee6be56d0b96ef93deefc9531ea87da5dd3b044e37b0d3c`。不能只查属性存在、函数参数个数或版本号。方法被覆盖或实现无法核实时，不采用指定记录入口。代码检查不等于已验证实际写入和恢复；四版分别按 2.5 对照，宿主更新后重核。
2. **复用原事务。** 按 13.1 核实 Gateway 写权限及 `settings.writable`。在同一服务上进入一次 `exclusive`，由宿主按 HMR、profile、HOME 的顺序互斥；在锁内 `await synchronize(entry)`，保留返回的 `beforePatches`。用编辑器的 `load`、`target` 与本包分层结果核对完整有序输入和写入层。复用下文第 3 项全部检查，连同 `replaceConfig` 对声明位置、高层覆盖和活动 fiber 的检查。预检 `entry.fiber.resolveConfig(写后实际整行)`；不把预检当发布。
3. **只交给宿主改一处。** 在同一锁内调用一次 `commit(beforePatches, new Map([[id, 写后实际整行]]), rewrite, home)`。HOME 才传该次 `load` 的 `{prefix, patches: loaded.home}`。写后整行取预演重新组合的 `after.facts.current`，不一定是 `inherited`。在同步 `rewrite(document, items)` 中重核权限、版本、实际文件与宿主解析出的有序节点；按服务端核定的原序号处理目标映射。只改允许的键，空记录仅剩 `id/name` 时按编辑器规则移除并保留头注释，不重建其他节点。按宿主实际的 `!!js` 转换、序列化、路径解析及 HOME 插入项还原规则试算，逐项比较预演；别名、共享锚点、相对插入路径、隐式类型等导致语义不能证明不变时，在回调返回前抛错。不得让客户端指定序号、任意路径或 YAML。
4. **由宿主核对组合、原子替换、重载及失败恢复。** 不直接写文件，不调用第二次加载，不替换宿主方法。`commit` 成功返回后仍在锁内执行下文第 4 项，离锁后核实本代仍有效；失败或结果不明时按相同规则保留草稿。此处原子性指宿主协调的写者一次提交完整文件；不保证未遵守宿主锁的外部编辑器与其互斥。发现文件被替换或恢复失败时不自行覆盖。

**两种入口使用同一份修改计划。**

1. **保留草稿起点。** 宿主 `revision` 只比较 `fiber.uid`、schema 和 `entry.options.config`（`dsh-settings/src/index.ts:304–334`）。插件另给本次激活的分层结果分配 `layerVersion`。下层、来源、写入层、同文件匹配记录或位置改变都能使分层版本变化。草稿保留两者。例如恢复默认模型时，删除前面的模型记录可使本行前移。旧草稿不能再按原位置写，已采用的开关却没有改变。
2. **预演整次保存。** `unset` 按原键来源定位，`set` 在当前写入层只改指定键。保留其他配置和未知键；清空、修复和同值覆盖按本节规则处理。重新组合写后副本，重新确定写入层与字段来源，校验完整结果。不把补齐默认值的对象写回文件。
3. **锁内重算。** 公开 `edit` 与热更新互斥，锁定 profile 和 HOME，先同步当前文件再调用 `change(current, inherited)`。两种入口都复查服务、本行、可写性、两个版本、当前行和继承行。按实时记录重新生成计划，核对原位、写后分层结果和原始配置；指定记录入口还要比较完整有序输入。不一致则整次不写（`dsh-config-editor/src/index.ts:215–280`）。
4. **核实结果。** 编辑器预检后核对最终组合，原子写入并重载，失败时尝试恢复原文件和组合。插件将写后通知对应的本行解析、当前发布值、分层结果及原写入层的有序记录与计划核对，确认后采用新值，返回修订和分层版本。只有核实指定记录已移除，才用 `removedOverrideFrom` 返回删除前的分层版本。若清除后另一条同名选择重新生效，不能再删除这条记录。明确拒绝与结果未确认分别反馈，均保留草稿，不自动重试（13.1）。

**保留显式同值（需求 5.1）。** 两版编辑器在 `isDeepStrictEqual(next, inherited)` 时删除该层本行所有匹配的 `config`（`dsh-config-editor/src/index.ts:236–251`）。例如原为自定义开启，改为关闭时下层也恰好只有关闭这一项，直接保存会丢掉用户选择。

- 保留 `config.settings` 内的 `_asyncToolsOverride` 作为内部来源标记，取固定字符串 `v1:profile` 或 `v1:home`，只表示这份覆盖所在的层。**字段是否自定义只看该层实际业务键**。标记不控制取值、默认值、权限或保存位置；它和设置共用一次 volatile 更新，不加非 volatile 的行级字段，以免一次保存导致重挂。表单、工具、诊断原值、预览和允许提交的路径都只按业务键生成。宿主原始配置中可见标记，按需求 5.1 在两语用户参考说明用途、手动编辑只改业务键、清空本层时去掉多余标记。
- 每次在写入层副本先去掉本包标记，再应用全部操作。若仍有显式业务设置且候选与原始 `inherited` 深相等，才加本层标记，再核实确实不相等；否则不添加。若只剩无关扩展且恰好与继承行深相等，删除会丢掉原扩展。若扩展本身要求保留这条 `config`，且只保留空的 `settings` 对象就能区分两者，并能确认不改变任何其他行为、继承和写入范围，可原位保留扩展与该空子对象；否则按无法原位保存处理。不得为此在没有业务设置时留下来源标记。继承行自身带标记时，候选不带标记已经不同，不能先把继承行的标记也去掉再比较。删除本层最后一个业务键时移除本层标记和空 `settings`；没有其他内容时按上表移除本条覆盖，不连同其他记录一起清。保留与本次无关的原始键；保留键撞名且不能确认是本包标记时不擅自删除或替换，按保存冲突处理。读取、重启、升级和停用不主动整理用户文件。

**能改值不等于能清除（需求 5.4）。** 服务端按真实写入层、记录位置和操作分别计算。下表以同文件位置核对已通过为前提。`state` 返回每项的业务键、实际来源、自定义状态、可否改值、可否原位清除、限制原因及写入范围。`preview` 和 `save` 使用同一判断。未知、只读、被更高层覆盖和确实跨文件分别处理。无用户键时清除不适用，不计为受限。浏览器只按 13.1 决定入口，不指定目标文件。

| 事实 | 改值 | 清除 |
| --- | --- | --- |
| 本页可写，该项就在当前写入层 | 在该层替换这一项 | 删除该层原键；若下层也自定义，保存后仍标自定义，告知本次已清的是哪一层 |
| 当前方案（profile）有该项，DSH 用户配置（HOME）只覆盖其他项，编辑器选 HOME | 可在 HOME 显式设置；原方案值仍在。改值前提示可能影响共用 HOME 的其他方案 | 不能清除方案原键；保留改值入口。即使同时清除 HOME 最后一项，本次仍不能跨文件 |
| 尚无该项覆盖 | 可在编辑器所选层新设；凡写入 HOME 都说明共享影响，不把它说成只改当前方案 | 无清除动作 |
| 来源、实际写入目标或覆盖效果不明 | 只有能核实该操作及其范围时才提供 | 无法定位原键时不清除，不把未知归因为分散保存 |

仅在两份文件确有本插件用户设置且至少一个操作**因分散而受限**时，返回顶部提示所需的共同原因。纯标记、无关行、下层被完全遮蔽且没有受限操作、共享范围提示本身都不足以触发。拆分与合并操作均不得跨层写两次、移动配置或复制继承值。保存前一次列出全部不能完成的操作；锁内变化导致跨层时也返回当下能核实的受限项和原因，不能只报版本冲突。

### 2.3 生效确认

**运行设置只有一份。** `settings-runtime.js` 的 `synchronize` 读取并核对各层设置，`adopt` 负责采用结果。输入改变时，`adopt` 先用 `createSettingsState` 更新运行快照和诊断，再通知工具、指引和提问服务。`settingsState.get/read` 只读快照。`agentManageGoal` 与其他字段同时取值，不以模型、预设、设置页是否打开或其他组件是否加载成功为条件。

**区分本行发布与试算。** `apply` 保存宿主行的 `owner = ctx.fiber`、`entry` 和 `pluginConfig.settings` 引用。`entry.fiber` 可能是包装对象，故用 `owner.entry === entry`、`entry.fiber?.ctx.fiber === owner` 和活动状态核对本次激活。Loader 先保留 `rawConfig`，再解析并更新运行引用。`observe` 在 `internal/config` 中区分实际留存的输入与编辑器单独试算的副本；`matches` 检查留存输入未变、与 `entry.options.config` 及组合出的最高行一致，并核对 `owner.effectiveConfig.settings` 仍是本次激活的引用，`ref.get()` 与本次解析值一致。仅有新的原始输入，或还能读到旧引用，都不足以确认新设置（`cordis/src/registry.ts:330–335`、`src/fiber.ts:670–700`、`cordis-plugin-loader/src/config/entry.ts:155–211`）。

| 时点 | 插件如何处理 |
| --- | --- |
| 冷启动、重新启用或替换宿主行 | 每次 `apply` 先分层读取，转为 ACTIVE 时同步核对。`appReady.onReady` 和相关服务恢复时再同步。行退出后旧实例不能继续提供开关，重新挂载从当前配置开始。 |
| 外部更新本行 | `loader/volatile-update` 后核对并采用新值。解析值相同时可能没有该事件，故在同步提交后的微任务中复核仍属本次解析的输入。解析失败或发布不符时不能沿用旧开关。 |
| 重载，包括只改下层 | `app-boot/config-reload` 触发重新分层。例如 HOME 只设语言，修改 profile 开关不一定改变 Loader 看到的行或宿主修订。插件按本次实际采用的值切换；不必等整个 DSH 重载成功。其他监听器随后报错不撤销已采用值。若后来发生恢复，则以恢复后重新采用的值为准。 |
| 本包保存 | 编辑器先同步现有配置。锁内确定修改计划后，插件暂不采用候选值。原设置仍可核实时继续使用；本行解析已变、尚未核实新值时，开关为 `unknown`。按 2.2 验证后才采用写入结果。 |

**保存结果与当前运行值分开核对。** 预检拒绝本身不改变运行值。提交失败时，若已收到写后通知或本行解析已变化，插件在事务结束后重新同步当前行，可能读到恢复后的原值。即使能核实此时的运行值，也不据此宣称这次保存成功。普通字段的回退基准 `baseline` 与运行快照分开：仅收到 volatile 更新或原生编辑器正在试修已降级的配置时，不立即替换基准，以免把后来撤销的值当成上次合法值。

**同步失败。** 插件无法读取或核实分层结果时，清除本次采用记录和表单缓存。此时普通字段可保留合法值，目标继续不能使用回退值。若只是在采用之后调用 `settings.describe()` 失败，则只清除表单缓存，已采用的运行值仍有效。

**新请求读取什么。** `ordinaryConfirmed()` 检查当前活动行和本次采用的解析是否仍相符。`readGoalSetting()` 还检查诊断：整段损坏、开关非法或无法确认当前运行设置时返回 `unknown`；否则按布尔值返回 `on` 或 `off`，缺省为关。文件已改但插件尚未采用时，仍按能确认的当前运行值判断；新请求和重试都不为此读盘或触发重载。只有 `on` 才可能向新请求提供工具，具体资格和在途请求见第 10 章。

### 2.4 预设目录与「适用预设」的显示

设置页的预设列表来自 `agentPresets.list()`（已核实：返回 `{id, name?, description?, order?, broken?}`，排序按 `order` 再按 `id`）。客户端经宿主已有的 `remote.agentPresets.list()` 读取（已核实：`@Remote('list')` 导出 `remoteExportList`，`dsh-api-remotes` 转发 `agent-preset/selected`、`settings/document-updated`、`plugin-manager/changed` 事件）。显示规则按需求 5.7.6：已保存的 `boundPresets` 与目录分别呈现——目录读取失败时只显示已保存项与草稿项；目录中不存在的 ID 显示「当前列表中没有此预设」，但只有在一次成功读取的完整目录里确知缺席才显示；`broken` 的预设显示「此预设未能加载」，诊断由宿主提供。刷新按钮重新调用 `list()`。块内排版：条目是“复选框｜文字”两列网格，注记每句一行并位于文字列；说明摘要、读取状态行与标签文字同一列；“当前适用”与“保存后适用”各成一段，名单折行时悬挂对齐，待保存句用主要文字色并与摘要段分开。

### 2.5 证据方法

按 16.1 在四个目标宿主分别核对；目标继续的九项进程内用例及实装范围见 16.2，逐次请求与目标写入见 10.5。

- **装载与修复。** 用持久配置中的非法字段、关联冲突、非法开关和损坏的 `settings` 分别冷启动和热更新。核对活动行、可用的修复入口、实际运行值、原值和诊断。比较仅语言非法、开关为字符串或 `null`、整段损坏且下层为真。分别改为显式关闭、清除、撤销；核对开关风险预览、文件差异、下一请求和重启结果。检查单层 volatile 标记、schema 可序列化及等值更新、解析失败和恢复。入口：`test/settings-damage.test.mjs`、`test/settings-layers.test.mjs`。
- **采用时点。** 重挂后不打开设置页，核对原会话首个请求、指引、等待预算和提问计时。对照仅改文件、预演、写入中、本行已采用后其他组件报错，以及编辑器恢复旧值。检查只改下层时同修订通知仍刷新页面；反复查询不触发方案读取、迁移或额外模型请求。入口：`test/settings-remount.test.mjs`。
- **原子保存。** 分别在 profile 和 HOME 验证同值覆盖、最后一项清除、同文件多条记录和只含 `disabled` 的末项。比较写前、写后各原始记录及实际来源，核实只改目标位置。验证直接提交非法输入、并发换序、旧草稿、跨层清除和会连带恢复无关设置的删除均不误写。对照写前拒绝、写后恢复、恢复失败和响应丢失，核对反馈、草稿及运行值。入口：`test/settings-position.test.mjs`、`test/settings-save.test.mjs`。
- **分散保存。** 两个方案共用 HOME，核对界面语言、各自开关及等待时长。只改语言不得复制方案开关。用两语真实页面对照单文件、跨层受限、限制解除和读不到来源；检查操作前的共享影响、单项撤销、复制内容与手动取文、草稿和焦点。用有权和只读账户核对实际返回的位置。按同版参考完成备份、修改及恢复。
- **按预设编辑。** 分别修改顶部模式、预设模式和指引，逐项及整批清除。覆盖未关联预设、同名不同 ID、旧数组与稀疏选择、只含旧 `enabled`/`tools` 的文件、损坏项与合法兄弟项并存。核对旧 `tools` 不产生诊断或限制、最小修复、撤销、预演、原层差异及关联后真实注入的指引；比较目录缺席、读取失败、预设损坏和恢复。入口：`test/settings-sparse.test.mjs`。

## 3. 轻量模型 Token 消耗优化

### 3.1 输入事实与归属

用户在「适用预设」勾选的预设上保存一份模式选择：顶部三选一（`off`/`all`/`perPreset`），`perPreset` 下各预设自己的 `off`/`all`/`custom` 与自选短句（2.1 的形状）。插件只在顶部模式不是 `off`、会话实际预设在名单内时注入（需求 3.6）。对象按会话**实际组合**确认，不按预设文件推断：某条短句依赖的工具是否对该 Agent 可用，以 1.2 的实际视图为准。本包不再提供按预设动态关闭工具（需求 3.6）：预设的工具清单只由预设文件和其他插件决定，本包对工具清单的唯一干预是异步核心所需的 `job_output`/`wait_agent` 隐藏（1.2）和工作流子代理的 `send_message`/`interrupt_agent` 限制（3.2 第 4 条）。

### 3.2 状态变化：按步骤边界切换

每个 Agent 独立维护一份「已施加状态」（开发目标，参照 `dsh-timeline/src/guidance.ts:146–191` 的按 Agent 维护方式）：

```
Map<Agent, {
  applied: SettingsSnapshot | null,        // 当前步骤的指引段、隐藏与子代理限制共用的已施加快照
  disposers: Map<'adopted' | 'workflowChild', () => void>,
  pending: SettingsSnapshot | null          // 运行中收到的新快照，等步骤边界再施加
}>
```

`SettingsSnapshot` 含：顶部模式、绑定名单、该预设的模式与短句选择、`agentLang`、`adopted(agent)` 与 `workflow.has(agent)` 的判定结果。它在一次重算内一次性读取并冻结；同一步骤的组稿与限制都读这一份。

**为什么必须在步骤边界。** 已核实 `dsh-tools/src/index.ts:559–561`：每次工具执行都用**当前** `root.get(name, scope)` 与 `toolStep.declares(entry)` 两项核对；PTC 的程序内绑定同样按当前 scope 解析（`dsh-tool-registry-ptc/src/index.ts:196–205`）。`ToolStep.capture` 只冻结「声明过哪些工具」，不冻结 `restrict` 视图。所以对运行中的步骤立即 `restrict()` 或解除，会让已捕获步骤中尚未执行的调用（Native 与 PTC 程序绑定都一样）以 `UNKNOWN_TOOL` 失败——这违反需求 3.6.2「当前已开始的步骤和同一步重试沿用原提示」。附录 B 第 5 条说的就是这个。

**重算规则：**

1. **尚未捕获清单时立即施加。** `guidance.js` 的 `refreshState` 在允许延迟、Agent 正运行且已有捕获记录或回合尚不明确时暂存 `pending`。`turn/start`、`step/end` 与 `turn/end` 清除捕获标记并处理待应用的设置。两版 `dsh-agent-loop/src/agent.ts:375–383` 在 `step/end` 后仍可等待 `agent/turn-stopping`，收到下一步消息后不经过 `turn/start` 就再次捕获。因此空闲、首次捕获前及两步之间都应同步施加最新确认设置；不能把整个运行回合当成一个步骤。
2. **从捕获到步骤结束保持不变。** 按实际 Agent、Session、活动回合和 `ToolStep` 保存已捕获状态。`agent.ts:286–311,324–349` 捕获后同步进入 `assemble`；在常驻指引段的同步提供者入口、任何空段提前返回之前，以组稿携带的 `toolStep` 和同一活动主体标记已捕获（两版 `dsh-system-prompt/src/index.ts:762–805`），不能等 `agent/pre-step` 或 `step/start`。不把工具目录查询、无 `toolStep` 的上下文刷新和非运行预览当作捕获。组稿异步等待、模型请求、同一步重试与工具执行期间只更新 `pending`。`step/start` 关联当步序号；匹配的 `step/end` 同步清掉已捕获状态并施加最新选择，即使没有 `pending` 也要解除该步占用。拒绝提案、空输入、异常未开步时在 `turn/end` 或离开运行状态时清理并重算；重挂时已有活动步骤先核实实际步骤边界，不把未知的在途调用当作空闲。
3. **Agent 创建时**（`agent/created`，全局监听）：新 Agent 尚未捕获步骤，按第 1 条立即施加——两预设的新 Agent 第一步就看不到 `job_output`/`wait_agent`，指引段在第一次组稿就已存在。
4. **工作流子代理**：`workflow-identity.js` 按 9.2 的实际运行和子 Agent 实例登记身份；`guidance.js` 通过 `workflow.has(agent)` 判定，在首个 `ToolStep.capture` 前施加 `send_message`、`interrupt_agent` 限制和 3.3 的身份说明。普通委派的描述可以与工作流任务相同，所以不按描述判定。普通委派、后续恢复的同 ID 实例和原生工作流分别对照。
5. **预设切换**（`agent-preset/selected`）：按第 1 或第 2 条处理，取决于是否已有未结束的捕获步骤。切换预设会发 `tools/change`，重算读切换后的 `composedPreset`。
6. **Agent 结束**（`agent/disposed`）：释放全部 disposer，删除记录。`pending` 未施加的随记录丢弃（Agent 已结束，没有下一次步骤）。
7. **触发源**：第 2 章确认生效的配置变化、`tools/change`、预设切换和 Agent 创建。目标继续独立核对许可，不随本节的 `pending` 状态切换（10.2）。

**重入保护。** `restrict()` 的施加与解除都同步发 `tools/change`（已核实 `dsh-scope/src/store.ts:257–262`、`dsh-tools/src/index.ts:121–122,295`），而 `tools/change` 本身是重算触发源：disposer 尚未返回时，本包的重算监听器会被再次调用。规则：

- 同步事件派发中不重入：监听器持有「正在施加」标记，期间到达的 `tools/change` 只记一次「需再核对」，不立即重算。
- disposer 登记进 `disposers` 之后才视为已施加；调用解除并从 `disposers` 移除之后才视为已解除。中途抛错的名字不算已施加，写 stderr 一行。
- 每次重算以**实际限制集合**（`disposers` 的键集）与目标集合做差集后决定施加或解除，不拿上一次的意图集合比较，所以被重入打断的半成品在下一次核对时被修正。
- 「需再核对」在当前派发结束后处理一次；实际清单与目标一致时无事发生。
- Agent 结束、预设切换或行卸载时按 `disposers` 逐项释放；同一 disposer 重复释放无副作用。

**同一快照同时决定指引与隐藏。** 已核实：每步的顺序是 `ToolStep.capture` → `systemPrompt.assemble` → `agent/pre-step` → 模型请求（`dsh-agent-loop/src/agent.ts` 的 `preStep`）。指引段 `text` 函数在 `assemble` 时求值；若它直接读 volatile 配置而限制在别处切换，保存恰好落在「捕获之后、组稿之前」时，会出现新指引配旧清单。所以指引段 `text(agent)` 读的是该 Agent 的 `applied` 快照（不是 volatile 当前值），与该步骤的限制来源相同；`pending` 在步骤边界一并切换两者。空闲 Agent 没有 `applied` 时，`text` 现算一份快照并缓存为 `applied`——这与第 1 条的「立即施加」是同一次读取。

**重算内容（一次读取、一份快照）：**

1. 先按 1.2 取 `adopted`。采纳时在 `agent.ctx` 上 `restrict({ deny: ['job_output', 'wait_agent'] })`，并在同一 Agent 作用域注册 `tool:jobs` 的遮蔽段（3.3）；两者由同一个 disposer 释放，键为 `adopted`。保留收集指引、既有作业交付和恢复；不受 Token 消耗优化的绑定或模式影响。`adopted` 由真变假时（预设切换、其他插件限制或根变化），这两项在步骤边界解除。
2. `bound(agent)` 为假、顶部模式为 `off`，或顶部模式为 `perPreset` 而该预设记录不是 `custom`/`all` → 指引段为空；`all` → 全部适用短句；`custom` → 读该预设的 `guidance` 选择。适用性按需求 3.6.2：短句依赖的工具在本步不可用时省略该短句（`text.js` 的 `GUIDANCE_TOOL_REQS`：`inspectFiles` 需 `glob`/`grep`/`read`，`targetedEdits` 需 `edit`，`delegateClearly` 需本步有可用的委派入口——本包定义的 `async_agent`/`async_workflow`，或该 Agent 父作用域登记了名为 `subagent`/`workflow` 的工具（用 `registrations.get(name, viewer)` 核对父链上确有该名字，不声称提供者一定是宿主原生行；不读 fiber 或注册表效果））；「合并独立调用」与「合并 PTC 调用」都启用时，直调只发通用句，PTC 只发 PTC 句；只启用通用句且适用时，PTC 也发通用句（`selectTokenGuidance`）。
3. `workflow.has(agent)` 为真时施加 `send_message`、`interrupt_agent` 的 `deny` 并遮蔽 `subagent:identity`（3.3），同一个 disposer 释放，键为 `workflowChild`。此规则与用户的指引选择分开。
4. 与当前实际限制集合比较后施加或解除；`job_output`/`wait_agent` 与工作流子代理的两组限制各有自己的 disposer，便于分别解除。

**不设 `tools.guard` 拒绝当前步骤的调用。** 清单已确定的步骤里，隐藏与限制保持该步骤开始时的状态直到该步骤结束；用 guard 拒绝会与步骤边界矛盾。设置变化不取消运行中的命令、编排、子代理或提问。

### 3.3 指引的注入与撤回

指引通过 `systemPrompt.section` 注入（已核实 `dsh-system-prompt/src/index.ts:550`，`PromptSection = {name, order, text | (ctx) => string, interpolate?, replacement?, retirement?}`）。开发目标：

- 本包注册一个固定名的段，例如 `dsh-async-tools:guidance`，`order` 取 `getSectionOrder('TOOL_PWSH')` 之后、产品段之前的位置（沿用旧实现的 order 常量）。`text` 是函数，`AssembleContext` 提供 `agent` 与 `toolStep`：它读该 Agent 的 `applied` 快照（3.2，不读 volatile 当前值），按 `agentLang` 取原文、按需求 5.7.13 的行序合成一段，只发选中的适用短句；原文已在 `text.js` 的 `GUIDANCE_TEXTS`，与需求 5.7.13 的表逐句相同。
- **本步适用条件。** 直调按 `toolStep.declarations` 和 `declares` 核实；顶层声明不能证明程序内可调用哪些工具。PTC 按 1.2 取同一步程序绑定，核对短句依赖的全部工具；缺失或身份不明时不宣称可用。通用和 PTC 合并指引都适用时只发对应模式一句；仅通用句适用时两种模式都发（`selectTokenGuidance`，按需求 3.6.2）。
- 撤回：当 `applied` 快照的 `bound(agent)` 为假、顶部模式为 `off` 或该预设的选择为空时，`text` 返回空串。宿主的准入逻辑会把「之前有正文、现在为空」的段记为退休，并在**下一次组稿**追加一条「The earlier instructions from X no longer apply.」的通知（已核实 `dsh-system-prompt/src/admission.ts:54–66,180–194`；`retirement` 字段只在注册被释放时用，本包的段常驻，走的是空文本路径）。历史记录不改写，不另发变更消息，不唤醒空闲 Agent，不增加模型请求——这些都由宿主准入逻辑保证。

**生效时机（需求 3.6.2）。** 每次成功保存后，第一次新捕获同时使用新隐藏状态和新指引。已捕获步骤在 `step/end` 切换，两步之间的保存立即生效，不等下一回合。

**异步纪律提示段。** 需求 3.1 的任务书指引、等待纪律和 ASK-01 的提问角色纪律是另一段（例如 `dsh-async-tools:discipline`），只对 `applied.bound(agent)` 为真的 Agent 发送，语言随 `applied.agentLang`。需求 4.2.4、5.7.13 和 5.8 未固定原文的 Agent-only 执行纪律、结构化返回与目标继续指引，由开发按需求 5.7.1 和 5.3 的行为契约撰写并核对，受 `agentLang` 控制，不改动已有核准原文。它不随用户的指引勾选变化，但与指引段共用同一份 `applied` 快照，保证「是否绑定」的判定一致。工作流子代理的纪律段把与委派和等待有关的句子换成与 9.3 一致的返回说明：普通任务给最终文字，结构化任务按 schema 调用 `structured_output`，不能用最后一条文字代替提交；提问与代词一句照旧，命令纪律一句按 `silentFailureGuard` 开关照旧。不发委派、等待其他代理与结束回合的说明。预设未绑定时整段为空是现有行为。

**接管提问的补充说明。** ASK-01 对绑定预设始终适用。另在根 Agent 已绑定、启用 `askTakeover`、本步提供 `ask_user_question` 时，按 `agentLang` 说明：接管后，提问本身由插件计时和加时，不用原生 `timeout`（包括 `-1`）；外层取消仍有效。`answers` 只有真实答案，主动跳过与到期未答看独立状态通知，都不是许可。尽量给出不同的选项标签；同标签以同一调用、同一题的已选序号和说明为准，未取得区分依据不得猜测或据此行动。

PTC 根无法确认子工具时，用条件句说明上述规则，不宣称工具可用。若程序可调用提问，宜单独发起。指引列出本步读取的初始等待、自动加时和单次手动加时的实际毫秒数作为参考（配置变更按 11.2 生效），不要写死默认值。按本步 `run_code` 声明的 `timeoutMs` 及上限安排总预算：至少包含初始等待、预计的一次自动加时和每次手动加时，并给其他嵌套调用、审批及程序开销留出余量。明确 `await` 提问并按运行时说明呈现真实结果（两版 Node 为 `inspect(await tools.ask_user_question(...))`）；在发起提问的模型请求中，按 `agentLang` 提供需求 4.2.4 关于同一程序立即行动的完整对应原句，不以答案到达后的通知代替。预算不足或未提供调节参数时不承诺等满。此说明不改原生声明、审批及计划评审，实际接管按调用时的配置判断（11.1）。

**遮蔽宿主 `tool:jobs` 的收集句。** 宿主 `dsh-tool-jobs` 的提示段 `tool:jobs`（已核实 rc.2 `dsh-tool-jobs/src/index.ts:317–320`，`order` 取 `getSectionOrder('TOOL_JOBS')`）固定要求「Before giving a final answer, collect every still-relevant job with job_output …」。采用本包组合的会话里 `job_output` 已隐藏，这句话把模型指向不存在的入口，违反需求 8.3 第 9 条「无失效指路」。本包对 `adopted(agent)` 为真的 Agent 作用域遮蔽该段（开发目标）：

- 前两句保留宿主原句，英文、逐字：「Track every background job id you start.」「You are notified in-session when a job finishes — do not busy-poll or sleep on one; keep working on independent steps and do not duplicate a running job's work.」实现时重新核实 rc.2 文本仍适用才保留；宿主改句则按当时的原句保留。
- 第三句由本包生成：随 `agentLang`，按 5.3 语义撰写，说明作业结果随 `async_wait` 的返回与完成消息到达、结算前用 `async_wait` 等待，不指向 `job_output`。空串禁止。
- 遮蔽与隐藏/限制同生命周期：在 Agent 作用域注册同名同序的段覆盖宿主段（`lib/guidance.js`），随 `adopted` 的 disposer 一并释放；卸载或退出组合时宿主原句在下次组稿恢复。未采用组合的会话不受影响。

**遮蔽宿主 `subagent:identity` 的报告指令（仅工作流子代理）。** 宿主 `dsh-tool-subagent-control` 的动态上下文 `subagent:identity`（`order` 取 `getContextOrder('SUBAGENT_DELEGATION')`，`required: true`，`src/index.ts:87–119`）要求每个有父代理的子代理在完成时用 `send_message` 向委派方报告，不看结果交付方式。需求 2.3.3「不接管宿主的回传提示」约束的是 `async_agent` 派生的子代理；工作流子代理的结果应原样返回脚本（需求 2.4.2），所以只对 `applied.workflowChild` 为真的 Agent，本包在其 Agent 作用域注册同名同序的上下文覆盖宿主定义（同名条目由内层作用域遮蔽外层，`dsh-scope/src/store.ts:208–217`）。该遮蔽与开关和预设绑定无关。正文先给身份三行（取 `ctx.subagents.namesOf(agent)`，与宿主同源；`UNAUTHORIZED` 时用不带名称的备用正文，其他错误照常抛出），再说明按 9.3 的方式向脚本交付，不发消息、不等待其他代理也不派生。身份说明和纪律共用返回条件：有结构化任务要求时遵循宿主 `structured_output` 说明，仅普通任务以最终文字回答；无法提前辨明时明确两种条件，不能一律要求最后一条回复；随快照撤销或 `agent/disposed` 释放。`async_agent` 创建的子代理与根 Agent 不遮蔽，仍按需求 2.3.3 用 `send_message` 回报。宿主原生 `workflow` 工具启动的工作流不在范围。

### 3.4 用户与 Agent 看到什么

- 用户：设置页「轻量模型 Token 消耗优化」组的两语原文按需求 5.7.13；「原文 ▾」按 `agentLang` 预览注入原文，预览使用草稿语言时显示「预览使用的是尚未保存的提示语言」。保存后，空闲会话下次发言起生效；运行中会话从当前步骤结束后的下一步起生效。
- Agent：下一步的系统提示里多一段选中短句，或少一段已撤回的短句（带宿主的退休通知）。工具清单不受本设置影响：本包只按 1.2 隐藏 `job_output`/`wait_agent`、按 3.2 限制工作流子代理的 `send_message`/`interrupt_agent`，两者都在步骤边界切换。模型适配器是否生成「移除记录」由宿主决定（`buildRequest` 比对相邻 `request/header`，有变化才记 `developer/message`），本包不干预。

### 3.5 失败与恢复

| 失败 | 处理 |
| --- | --- |
| `restrict` 抛「names unknown inherited tool」 | 只会在用 `allow` 时发生；本包只用 `deny`。若因宿主实现变化抛错，该项不施加，写 stderr 一行；`adopted` 与 `workflowChild` 两组各自独立，一组失败不撤另一组（见 3.2）。作业交付不依赖隐藏是否成功。 |
| 短句依赖的工具在本步不可用 | 按 3.2 第 2 条省略该短句，不宣称可用；选择保留，工具恢复可用后的下一步照常发送。 |
| 重入（`restrict()` 的同步 `tools/change`） | 按 3.2 重入保护：不重入、以实际限制集合做差集、失败项逐项记录且保留已成功项、释放幂等。 |
| 预设切换（首轮前 `agentPresets.select`） | `agent-preset/selected` 事件触发重算；新预设的已保存选择（如果有）被应用。 |
| 插件停用 | 所有 disposer 随行退出调用，限制全部解除；提示段随行消失，宿主在下次组稿发退休通知。 |

### 3.6 证据方法

- 组稿：在 Native 与 PTC 两种组合下，顶部模式分别取 `off`、`all`、`perPreset`（预设 `off`/`all`/`custom` 各一例），`custom` 下分别只选通用句、只选 PTC 句、两者都选，核对系统提示段内容与需求 5.7.13 的行序；取消适用预设或切回 `off` 后，核对下一步组稿含退休通知且不再含短句。短句依赖的工具不可用（去掉 `edit`、去掉全部委派入口）时核对省略，恢复后核对重新发送。
- 旧配置：含 `enabled: true` + `guidance` 选择 + `tools` 关闭记录的文件冷启动，核对无启动错误、注入内容与旧版一致、任何预设的工具清单与不装本包时相同；保存一次模式后再读，核对 `tools` 原样保留、不产生诊断。
- 步骤边界：在同一会话、同一回合内先成功调用 `job_output`（自建预设）或先运行一项工作流，再切换预设或让另一插件施加/撤销 `restrict`，分别在清单已确定但调用未开始、正在执行、同一步重试时发生，核对原步骤的调用结果不受影响（Native 与 PTC 程序绑定各一例）与下一步的可见性（需求 8.6 第 3 条）。反向对照：把施加改为保存即 `restrict()`，预期同一步骤未执行的调用以 `UNKNOWN_TOOL` 失败——用这个对照证明「步骤边界」是必要的。
- 指引与隐藏同步：分别在 `system-prompt/assemble` 已进入异步等待、组稿结束后的 `agent/pre-step` 和 `step/end` 后尚在等待的 `agent/turn-stopping` 保存。前两者原步不变；最后一种保存后再插话或注入 `next-step`，不发新 `turn/start`，核对同回合下一步已使用新指引。另测撤回、连续保存、同一步重试及组稿被拒后的下一回合。
- 重入：在 `restrict()` 的同步 `tools/change` 中再次触发保存与预设切换，核对重算不重入、`disposers` 与目标集合一致、无重复释放；注入一个施加失败项，检查 stderr 与真实调用，再恢复并核对同预设与其他会话。
- 触发源：`tool-jobs` 行热更触发 `tools/change` 后隐藏仍正确；设置变化不影响第 10 章的独立许可。
- PTC 根：对照官方预设、使用相同注册表的自建组合、改名入口、同名替换和读取失败。对比本步实际 SDK、选中指引、旧程序调用和恢复后的结果；`delegateClearly` 只在本步确有委派入口时发送。
- 自建组合只挂 `async_wait` 与 `async_workflow`，先运行一项长工作流，再由另一插件限制并撤销 `async_workflow`，多次触发 `tools/change`、跨步骤和重启。核对限制期间原生读取和等待入口可见、通知走宿主原生路径，撤销后恢复隐藏；已启动任务、其他作业与未确认副本始终能按原编号交付。改换仅挂查询的预设作反向对照。
- 不干扰：连续保存多次、模式来回切换、重载，核对没有新增模型请求、空闲 Agent 未被唤醒、已启动作业仍能停止与交付。
- 保存速度：设置回执、预演和保存不再读取任何预设作用域或工具供应；用含两份预设和大量工具的 profile 核对 `state`/`save` 的耗时与不含 Token 优化设置时相同。

## 4. 命令执行（`async_run`）

### 4.1 输入事实与归属

`async_run` 的参数、目录解析、权限与首次等待规则以需求 2.2.1、6.1 为准。已核实的宿主参考实现是 `dsh-tool-pwsh/src/index.ts`（同步 PowerShell 工具），本包的执行序列与之同形（沿用旧实现 `lib/jobs.js` 的序列，按 0.3.0 接口重构）：

1. `validateArgs`：`command`、`description` 必填；`yield_ms` 夹紧到 `[minYieldMs, maxYieldMs]`（需求 5.2）；`workdir` 可选。旧调用若带 `cwd` 之类的未知键，`ToolArgsError` 拒绝并列出支持键。
2. `resolveSandboxPolicy(exec)`：`ctx.get('sandboxPolicy')`，有执行器限定时必须存在。
3. 若请求 `sandbox_permissions`/`justification`（成对、理由非空、严格加宽）：`approveEscalation({requestedMode, justification, effectiveMode, subject: 'command'}, {approver, agent, callId, toolName, signal})`。拒绝、取消、审批服务缺席、不是严格加宽 → 可读错误，零作业注册、零进程启动（需求 6.1）。
4. `cwd = ctx.workingDirectory.ensure(agent, signal)` 取会话当前有效目录，再解析 `workdir`（省略/相对/绝对三种，需求 2.2.1 的表）。解析失败 → 可读错误，零启动。
5. `shellEnv.collect(exec)`、`shell.resolve({...request, onExpiry: 'none'})`。环境集合由宿主提供，本包不追加或剥离键（需求 6.2）。
6. 作业注册与准入：`ctx.jobs.start(JobSpec)`（已核实 `dsh-jobs/src/types.ts`：`JobSpec{kind, label, owner: SessionId, toolCall?, outputLimitBytes?, output?: JobOutputSource[], run(job) => JobHooks}`；`start()` 要求作用域链至少一个控制器，否则 `JOB_CONTROLLER_UNAVAILABLE`（已核实 `dsh-jobs-local/src/index.ts:217–224`；控制器经 `attachController(name)` 登记，`:361–367`）；每 owner 活跃上限默认 10，触顶 `JOB_LIMIT_REACHED`）。**本包自己登记控制器**：`index.js` 在 `async_run` 与 `async_workflow` 工具行注册时分别调用 `ctx.jobs.attachController('async-tools:async_run')` / `('async-tools:async_workflow')`，行卸载时由 effect 释放。两预设保留宿主 `tool-jobs` 行自身的 `attachController('tool-jobs')`，内联设置见 7.2；本包登记是为了自建预设只挂 `async_run` 或只挂 `async_workflow`、没有 `tool-jobs` 行时作业也能启动与交付（V-DELIV-1）。
7. **作业准入与命令启动。** 两版 `dsh-jobs-local/src/index.ts:217–322` 先检查准入，再调用 `spec.run(handle)`，之后才 `store.set`、发 `registered`、安装输出读取并返回 ID。取得 `handle` 不等于登记成功。`jobs.js` 在 `run` 中建立 `processJob`，等一个微任务后核对 `jobs.start` 返回的 ID 与 `handle.id` 一致、作业信号未取消，才调用 `shell.execute`。登记抛错时撤销本次交付预约；实际进程尚不可用时，`processSources` 返回原偏移。取消作业与停止等待分开处理。工作流启动时序不同，见 9.2。
8. 首次等待以本次作业为唯一目标，调用 `jobs.wait(id, 剩余预算, owner, 等待信号)`。预算内结算直接交付；用户插话、调用取消或预算到期只结束等待，返回能确认的句柄和原因。入口消息和等待中的新消息按 5.2 同一条件判断。

`kind` 取 `jobKind` 设置（默认 `async-command`）；`label` 取 `description`（活动期的进度说明，需求 2.2.4），命令原文只进宿主的调用记录，不进 label——`fullCommandEcho` 开启时原文作为附加内容随结果交付（第 7 章），不在多个载体重复。命令和工作流登记 `JobSpec` 时均省略可选的 `outputLimitBytes`。两版 `dsh-tool-jobs/src/index.ts:161–182` 在未设该值时保留完整通知前缀和作业 ID，避免 `maxResultChars=1` 时只剩 `job`。宿主环形缓冲由 `dsh-jobs-local` 的 `retainBytes` 控制（`src/index.ts:565`）；本包仅在交付正文时按第 7 章共享字符预算。

### 4.2 状态变化

| 时点 | 作业状态 | 账本 |
| --- | --- | --- |
| 注册成功 | `running` | 登记为「本包创建」的作业，记录 `owner`、`kind`、`label`、创建调用 `callId` |
| 首次等待内结算 | `completed`/`killed`/`failed` | 共用读取入口 → 随创建调用返回 → 按 7.4 确认送达 |
| 首次等待到期 | `running` | 等待者退出；作业继续，结算时由第 7 章直接交付 |
| 用户或 Agent 请求停止 | 请求被接受才进 `stopping`，以实际 `settled` 为准 | `cancel` 抛错不改状态，先自然结束可为 `completed/failed`。模型自己 `job_kill` 的作业不补发完成消息；界面停止按实际结局交付 |

「`stopping` 不是终态」按需求 2.2.2：等待目标处于 `stopping` 时继续等终态。

**作业结局与命令是否启动分开记录。** `jobs-common.js` 的 `spawnRejected` 核对 `ENOENT` 或 `EACCES`、实际可执行程序、系统调用和工作目录；`processOutcome` 另看 `sandbox.runnerFailed`。`jobs-render.js` 的 `jobOutcomeLines` 分别追加非零码、信号及未启动或执行未确认的说明。两版依据为 `dsh-shell/src/types.ts:41–55,235–248`、`dsh-jobs-local/src/index.ts:500–504,619–650`。

- 注册前的参数、目录、审批和并发拒绝不产生进程。已注册后，只有已核实的启动前准备失败、明确的可执行文件创建失败或宿主确认 `sandbox.runnerFailed` 时才报未启动；即使作业是 `killed` 也保留这一事实和原始诊断。`sandbox.denied` 只证明文件操作被拒，不能单独证明进程没运行。两版 `dsh-pwsh-sandbox/src/index.ts:165–182` 明确指出后端拒绝本身不提供失败阶段；`helpers.ts:28–56` 另核可执行程序、工作目录和系统调用。因此不能只凭 `shell.execute` 抛错、`done`、`result()` 拒绝或某段 stderr 判定没有执行。尤其 Windows 运行器可能在命令产生副作用后通信中断；缺少可靠阶段时保留作业结局和原始错误，说明命令执行未确认，不建议重跑。
- 有真实退出码且执行正常结束时，0 为 `completed`，非零为 `failed`，`exitCode` 保留实际整数。实际被停止或信号终止为 `killed`，另列已知信号、退出码和终止原因；`stopping`、用户请求停止与已经停止不等价。取不到退出码且无法证实结局时不写 0，不报成功或未启动。用生产者身份区分命令、工作流和外部作业，不能由相同 `kind` 推断。
- 把上述事实写进终态可读取的 `status/exitCode/detail`，按 7.3 在创建返回、后续等待、完成消息和无账本返回中共用；不能只存在临时进程句柄里。工作流的结局见 9.3。

### 4.3 用户与 Agent 看到什么

- 用户：命令从执行开始出现在会话面板的活动列表（原生 `dsh-client-ui-jobs` 经 `sessionPanelActivities` 列出本会话的作业，带运行时长、实时输出展开与两段式停止确认，已核实 `dsh-client-ui-jobs/src/client/JobActivityViews.tsx:115–138`）。停止入口是宿主的，本包不另建面板（需求 2.2.4，JOB-UI-STOP-030）。`label` 显示 `description`；原始命令在调用记录里按权限可查。
- Agent：首次等待内完成的，工具结果是增量输出 + 换行（如需）+ 最终结果；非零退出有「命令已结束，退出码为 N。」，信号终止有终止说明，未启动有「命令没有启动。」，结局不明有「作业已结束，但无法确认执行结果。」，正常退出不加任何失败标记（需求 2.2.3）。转后台的，结果是 `job_id` 与等待结束原因，后续内容按第 7 章自动到达。

### 4.4 失败与恢复

| 失败 | 处理 | 依据 |
| --- | --- | --- |
| 子进程创建失败 | 按 4.2 分开报告作业状态、未启动和实际错误；保存可核对的原始诊断 | 不能把 `done` 已结束当作进程已运行 |
| 沙箱拒绝 | 按是否实际启动分别选用需求 5.7.9 的原文，只有确实支持升权时附一次申请指引 | 需求 6.1 |
| 并发触顶 | `JOB_LIMIT_REACHED` → 说明生效上限、存活作业与出路；无进程运行 | 需求 2.2.1 |
| 调用取消/停止回合 | 只结束等待，不把信号接到命令取消；宿主可能把可见结果改为取消错误，本包不据此宣称命令已停 | 需求 2.2.1 |
| 宿主编码前置在受限语言模式下报错 | 宿主执行器把编码语句加在每条命令前（`dsh-pwsh-local/src/index.ts:48、198–199`），本包无法跳过或改写；PowerShell 处于受限语言模式时两句各报一条错。本包在模型可见文本中把它们换成一行说明。过滤签名已按 rc.2 只读会话取得的 5.1 默认视图真实样本（CRLF）核对；PowerShell 7 简洁视图仍为推断形态，真实样本尚缺（附录 B 第 29 条）。签名匹配才替换，签名与真实样本不符时只登记差异、保留原文；命令自身的错误原样保留，界面与记录里的原始 stderr 不变 | `dsh-pwsh-local/src/index.ts:48、198–199`；rc.2 只读会话样本 |
| 读取抛错 | 模型可见的读失败标记 + `async_wait` 重试出路；不伪装成空输出 | 需求 2.2.3 |
| 输出丢失 | 以消费读取的 `lossy` 和实际 `spillPaths` 判断；环已裁短可能只是此前已经读过 | `dsh-jobs-local/src/index.ts:486–497` |

### 4.5 证据方法

- 目录：会话切目录后，省略/相对/绝对三种 `workdir` 的实际执行目录；解析失败时零作业注册、零进程（用进程表与 `jobs.list` 核对）。
- 权限：批准、拒绝、取消、无审批入口；另验沙箱运行器未启动、进程已运行但部分操作被拒、信号终止和不可确认的结局。对照宿主事实、预期副作用、列表、详情及模型实际输入。 对照一次可确认的创建前拒绝和一次先产生可核实副作用、再断开运行器通信的执行；后者不得显示未启动。
- 首次等待：秒级命令与长命令各一，核对直接结果与 `job_id` 两种形态；插话与取消后作业仍在 `jobs.list` 中。分别记录执行器、引擎入口和脚本实际开始时的 `jobs.get`、`jobs.list` 与 `registered` 顺序，另测调用过 `run` 后注册抛错、登记通知中同步停止及停止早于句柄返回，核对启动次数、终态与输出起点。
- 停止：界面停止与 `job_kill` 分别核对请求被拒、确已停止和收到请求前后自然终止的不同结局。

## 5. 统一等待（`async_wait`）

### 5.1 输入事实与归属

`wait_ms` 必填、有限、非负：0 只检查，正值是总预算并夹紧到 `[minWaitMs, maxWaitMs]`；缺省、负数、非数值、非有限值可读拒绝（需求 2.1.4）。`targets` 省略或 `[]` 表示不指定目标；非空列表每项 `{kind: 'job' | 'agent', id}`。目标的必要类型、可见性和关系校验不因某一目标已满足而跳过。

**可等待工作的判定**全部用宿主公开状态（需求 2.1.4「可等待工作与检查范围」）：

- 作业：`ctx.jobs.list(owner)` 中状态为非终态（`running`/`stopping`）且 `owner` 等于调用 Agent 的会话；已终态、目录中仅有记录的不算。
- 子代理：本主体**直接创建**的子代理中处于运行状态的。关系核实用 `ctx.subagents.listDescendants(rootSessionId, signal)` 的公开目录和 `ctx.agents.get(id)?.status`（已核实 `dsh-subagent/src/index.ts`、`dsh-agent/src/runtime-types.ts`），只保留父为本主体的直接子代理；不用内部运行记录当读取答案的入口（需求 2.3.3）。`async_wait.targets[].id` 用创建回执里的稳定 `agent_id`，不用名称或路径。

### 5.2 状态变化

一次调用经历：校验 → 入口检查 → （可能）挂起 → 交回。

**入口检查**（共用预算，不重新计时）：

1. 校验参数与所有目标的类型、可见性、关系。空标识、未知类型、查无、无权 → 可读拒绝；查询失败 ≠ 查无。
2. 对入口已有的消息、终态、变化和可交付内容按下列唤醒条件检查。任一命中，在总预算内完成必要校验后立即交回，不再挂起；尚未证实的目标不提供结果。
3. 确认可等待工作：有 → 在剩余预算内挂起；确认没有 → 立即返回「本次未进入等待：没有可等待工作」；无法确认且没有其他已确认对象 → 「本次未进入等待：无法确认等待条件」及原因、重查方式。
4. `wait_ms=0`：各查询只发起一次，全部检查共用短时总上限（5.4 的值），不重试不轮询；慢查询返回「未确认」，不猜对象不存在或已完成。合法可见的运行中作业可交付当前未交付增量。

**挂起与唤醒。** 先订阅再读状态。`agent/inbox/inserted` 只接收原 Agent 且已进入 `nextStep` 的消息，用户排队的 `nextTurn` 不唤醒。目标作业按真实 owner、完整 ID 及 `settled` 判定，子代理按第 6 章核实。入口已有消息与后来到达的消息使用同一条件：

- 指定目标时，只有指定作业终态、指定直接子代理发来的可处理消息或该代理已证实的新变化、用户插话能提前唤醒。命令和编排的首次等待相当于只点名本次作业，其他作业、代理、提醒或补答消息均不提前结束它。
- 未指定目标时，本主体任一可在下一模型步骤处理的消息或可交付的作业结果均可唤醒。普通状态刷新、日志及无权读取的内容不算消息。
- 所有等待都响应取消和预算到期。`async_wait` 挂起后若确认已无可等待工作也要交回，未知状态不当终态。多目标任一满足即返回，说明触发者及其余目标的已知状态。唤醒不代替目标校验，也不限制返回时顺带交付的已就绪内容。

**本包完成消息是特殊的唤醒源**（需求 8.3 WAIT-01 第 2 条）。7.2 的完成消息经宿主 `inject`/`followup` 进入收件箱时也发 `agent/inbox/inserted`。未指定目标时，就绪内容可唤醒等待；指定目标时，非目标作业的完成消息不唤醒等待。两者交回时都按 7.2 汇集已就绪内容，按 7.4 确认送达。

「检查与订阅的交接不遗漏」的实现（开发目标）：先订阅事件再读状态；订阅建立后到达的事件先进入本次调用的本地队列，入口检查与挂起阶段共用这个队列，不存在无监听的间隙。

### 5.3 用户与 Agent 看到什么

返回区分（需求 2.1.3）：目标事件、用户插话、其他消息、调用取消、预算到期、未进入等待（无工作 / 条件未确认）、挂起后已无可等待工作。字段形状由本包定义（开发目标）：

```
{
  text: string, waited: boolean, trigger_id?: string,
  reason: 'target-settled' | 'agent-change' | 'message' | 'user-steer' | 'cancelled' | 'budget' | 'no-work' | 'unconfirmed' | 'drained' | 'checked',
  targets: [{ kind, id, state: 'completed'|'killed'|'failed'|'running'|'stopping'|'idle'|'unknown' }],
  deliveries: [ …第 7 章的条目… ],
  notes: [ …预算外说明… ]
}
```

`waited` 只表示确实挂起，`no-work` 结合它区分未进入和挂起后已无工作。零等待没有其他触发时以 `checked` 或 `drained` 区分是否带回结果。

`lib/descriptions.js` 的 `waitText` 在需求 5.8.3 的示例中用本次已生效的 `defaultWaitMs`，和 `minWaitMs/maxWaitMs`、`agentLang` 一起经 `rebuildText` 刷新。它不设参数默认值，不代替 `wait_ms`，不改变零等待或已经开始的等待。两版对照未保存、保存、清除回继承及重启后真正发出的工具声明，并验证省略仍被拒绝。

`targets[].state` 取宿主 `JobView.status`。本包命令非零退出登记为 `failed`，外部生产者可以给出 `completed` 和非零 `exitCode`，意为作业结束但命令报告失败（两版 `dsh-jobs/src/types.ts:69–83`）。两者都要显示真实退出码；不改写外部状态，不从 `kind`、标签或无退出码推断生产者或成功。只有有据的本包命令才用 4.2 的命令专属诊断。`job_list` 的文本只含 ID、类型、状态和标签；结构化 `publicJob` 的 `detail` 取 `progress ?? detail`，没有独立 `exitCode` 字段（`dsh-tool-jobs/src/index.ts:550–569`、`src/render.ts:12–49`）。等待与完成消息使用原作业视图，不靠解析列表补齐结局。

### 5.4 时间预算与检查窗口（设计值）

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `ZERO_WAIT_CHECK_MS` | 1000 ms | 零等待的检查总上限。覆盖一次 `jobs.list`、一次子代理目录读取和一次收件箱读取的 p99 之和要留出余量。实现后按 V-WAIT-3 在 rc.2 实例上测量三项读取的时延分布；若 p99 之和超过 700 ms 则调整此值并更新附录 A。 |
| `ZERO_WAIT_TOLERANCE_MS` | 250 ms | 定时器与事件循环的固定调度容差：实测耗时允许比上限多出这个值。 |
| `POLL_INTERVAL_MS` | 设置 `pollIntervalMs`，默认 500 | 子代理公开状态变化的备用检查间隔；实际调用不因此越出总预算。 |
| `READ_DEADLINE_MS` | 2000 ms | 正等待的入口或单次查询窗口，与剩余总预算取小值；零等待仍受 1000 ms 总上限约束。`jobs.wait` 挂起可用剩余等待预算，已发起的读取超时不是已证实读失败或任务失败 |

零等待流程：总上限内完成校验、读取与返回构造；到期时未完成的查询按「未确认」返回；准备查询阶段同样响应取消与已到消息。账本里已就绪的条目（含等待期间被拦截的本包完成消息）同样纳入返回并撤下其收件箱副本，不另留副本。

**响应时延。** 以宿主把符合条件的事件交给本包监听器或调用信号被取消的单调时刻起算，到本包结束等待并交回调用为止，设计容差 250 ms；入口已有有效消息从识别时起算。包括尚在检查关系或等待异步读取的阶段。以中断信号结束尚未完成的查询等待，仍给每个必要目标一次校验机会；在该窗口内不能完成时如实返回未确认，不释放未核实的内容。窗口不叠加在预算之后；到期立即进入返回流程，最迟为原截止时间加调度容差 250 ms。仅靠备用查询发现的状态变化，另从宿主公开状态实际变化到发起查询计不超过一个 `pollIntervalMs` 加调度容差，查询仍受剩余总预算和单次窗口限制。不得以查询时长延后已收到的事件或取消。

### 5.5 失败与恢复

| 失败 | 处理 |
| --- | --- |
| 目标查无 / 无权 | 可读拒绝，零等待，不改为未指定目标调用 |
| 查询失败 | 「未确认」及重查方式，不暗示重跑原任务 |
| 挂起中无可等待工作 | 及时交回，能确认的终态按规则报告，未知状态不当作已结束 |
| 取消 / 到期 | 结束本次等待，返回实际原因；等待登记与监听在返回前释放；后台工作继续 |
| 读取失败 | 读失败标记 + 重试出路；不改变作业结局 |

### 5.6 证据方法

- 对照 WAIT-01（需求 8.3）：无工作不挂起、有工作挂起、目标外工作不代替指定目标、用户插话打断、排队消息不打断、零等待只检查一次（用事件订阅计数核对）。等待 A 时同主体 B 结算：指定 A 的等待不提前交回、B 的完成消息下一步领取一次；未指定目标的等待只返回一次且收件箱无副本（7.2 完成消息与活动等待的配合）。
- 容差：零等待在慢查询替身下的实际耗时落在 `[0, ZERO_WAIT_CHECK_MS + ZERO_WAIT_TOLERANCE_MS]`。 各自在慢入口、慢读取、挂起和预算边缘插入合格消息、非目标消息、排队消息与取消。核对触发时间、实际返回时间、未确认项、监听释放和后台存活；首次等待同测。
- 子代理关系：深层后代、恢复会话、历史无名链；同树消息不扩大等待范围。

## 6. 子代理作为等待目标

需求 2.3.3 的规则在第 5 章的流程内执行，这里补充子代理特有的三项；创建与选模见第 8 章。

**关系核实。** 等待范围是本主体**直接创建**的子代理（需求 2.3.3）。核实用公开目录：`ctx.subagents.listDescendants(agent.id, signal)` 读取目录，按 `depth === 1` 和 `parentId === agent.id` 核实；`namesOf` 和 `resolveName` 仅用于寻址；本包只接受父为调用 Agent 的直接子代理，同树其他消息与深层后代不扩大范围。查无与查询失败分开报告；短暂尚不可见（刚创建、目录尚未收录）的重查受总预算约束。

**变化通知。** 等待子代理表示等待目标产生需要父主体处理的变化，不表示领取结果（需求 2.3.3）。可交回的变化：目标发给本主体的可处理消息（普通转达、提问、结算通知，经 `agent/inbox/inserted` 观察）、公开状态事件证明的状态变化（`agent/status`、`agent/disposed`）。目录中存在记录本身不算变化。本包为每个 `(父, 目标)` 维护「已向本主体报告的最后一次观察」：入口先比较该观察与当前状态，能证明两次等待之间有未报告的新变化时立即报告一次；没有可比较的观察时才以入口状态建立基准。没有事件时按 `pollIntervalMs` 备用检查公开状态，受总预算约束。

**交付边界。** 等待返回只说明变化来源、目标标识和已证实的状态；消息正文、最终回答与结算由宿主和 `send_message` 等工具自行交付。本包不读取子代理私有会话日志取结果，不对宿主或子代理的多条消息做合并或相似度去重。

证据方法：同树消息不扩大等待范围；慢分支、目录失败、大量后代不越过总预算、不泄漏其他主体状态；普通会话 fork 不被误认成合法子代理（需求 7.3.3、7.3.4）。

## 7. 作业结果直接交付与有限恢复

### 7.1 输入事实与归属

本包始终负责交付 `async_run` 和 `async_workflow` 创建的作业。创建时在 `JobSpec.run(handle)` 中按实际 Agent 和 `handle.id` 登记归属，不凭 `kind` 或标签推断。只有采用组合的主体才额外接管该主体有权访问的其他作业（例如原生 `run_in_background`、terminal），并按 17.1 替代失效通知。交付的事实来源只有两个：`ctx.jobs` 的公开读取（`read()` 消费式、`readAt()` 非消费、`view`）和本包的**交付账本**（内存，不落盘）。

**已核实的宿主约束**决定了账本的形状：

- `jobs.read()` 的 `result` 只在结算后**第一次**读交付，并移动 `modelCursor`（`dsh-jobs-local/src/index.ts:486–497`）。读取是消费式的：谁先读，谁拿到 `chunks` 与 `result`。内部读成功 ≠ 模型已收到，所以账本必须在读之后、确认送达之前保留正文副本。
- 宿主 `dsh-tool-jobs` 在结算时同步 `jobs.read()` 的条件是 `inlineOutputBytes > 0 && job.output.total <= inlineOutputBytes`（默认 2048），**不是**正文能否装下：完整内联通知含头部与 `result`，装不下时只存 `pending.held`，模型要靠 `job_output` 取回；读取后环形缓冲被 `dsh-jobs-local` 的 `ring.trim` 截断（`dsh-jobs-local/src/index.ts:491,645`）。所以 `output.total` 不能预测宿主能否内联——工作流空流 + 大 `result`、约 2 KB 的命令输出或较小的 `outputLimitBytes` 都可能让宿主只存下 `held`，正文不进模型。
- 订阅顺序（已核实 `dsh-jobs-local/src/events.ts:81–93`）：`jobs.events` 先派发给 `unscoped` 订阅，再派发给全局及所属作用域链的 `scoped` 订阅。本包根 context 的 `{ owners: 'all' }` 因此前于预设子行 `tool-jobs` 的 `{ owners: 'scope' }`，不靠注册早晚。
- 宿主完成通知（已核实 `dsh-tool-jobs/src/index.ts:155–181,240–300,415`）：来源 `tool-jobs`、形态 `notice`、摘要 `kind label status`；读到正文时内联，读不到时是 `background job <id> (kind: label) finished <status>. Read its output with job_output.`，看到已消费的空环时是 `No new output.`。它跳过三种结算：模型自己 `job_kill` 的、`awaited`（结算时释放了等待者）的、以及它自己释放的读取将携带的。
- `job_output` 读取会撤回待投递的通知；结算事件带 `awaited=true` 时它也不发。
- `dsh-tool-jobs` 的提示段 `tool:jobs` 固定要求用 `job_output` 收集（3.3 的遮蔽）。

### 7.2 状态变化

**账本条目。** `delivery.js` 按活 Agent 实例和作业 ID 管理。每项有当前宿主视图、是否正在读取、是否已消费终态和一组读取记录 `slots`。每份普通读取记录包含原始结果、尚未分配的正文区间 `pending`、已分配载体 `carrier`、未确认区间 `unconfirmed` 及留存路径进度。仅供恢复时可改存未确认区间的字节块（7.4）。主体另有载体集合、同批额度和到期记录。`consumed` 只表示读过终态；`deferred` 只表示尚待取得读取空位。两者均不代表已经送达。

**显式记录确认，不从空集合倒推。** 每次保留的消费读取都有作业内的顺序号。`settleCarrier` 仅在该次读取没有待发内容、路径或未确认区间后，才把它计入 `confirmed` 一次。`receipt` 先检查读取失败、在途、缺失和仍需恢复的内容，仅在终态已消费、确认次数非零且与读取次数相同、无已知损失时报告已交付。重挂后没有本代证据时，宿主空读不证明已经送达。

**交付批次**（需求 2.2.5）。每个主体维护一份尚未进入模型输入的交付清单。每笔记录包含作业、输出区间或最终结果、载体（消息 ID 或工具调用 ID）、实际正文和各项预算用量。同一作业可有多段处于不同状态，不能用整条作业的 `state` 代替逐段记录。首次分配时固定本批 `maxResultChars`。完成消息、首次等待和后续等待在构造正文前同步扣减同一份余额；按取得分配权的顺序处理，不等未来调用。`ordered` 优先列本次目标，组内按作业的 `order` 排列；结算和取得一次分配都会更新这个序号。先筛选展示内容，再按剩余字符、条目和说明额度裁剪，同一作业的原文每批只回显一次。已占用的片段不再分配。

**何时开始下一批。** 两个 RC 的 `dsh-agent-loop/src/inbox.ts:201–206` 取走全部 `next-step`，轮首另取至多一条 `next-turn`，逐条发 `agent/inbox/claimed`，空队列不发。`agent.ts:290–348,442–472,710–725` 先领取再组稿，组稿可拒绝；开步后才追加 `user/message` 并构造请求。因此只在 `llm/stream` 观察到本主体的 `isAgentLoopRequest(options)` 时，按 7.4 核销实际进入 `options.messages` 的新载体，余下仍可能进入后续请求的载体原额转入下一批，先扣再分配。无领取事件的纯工具步骤同样处理。历史消息、同一步请求重试不重复核销；若本步未发请求，不重置预算。设置调小时，已构造且不可撤回的载体沿用分配时的额度，新分配不得突破新上限。监听只读，照常调用 `next()`（两版 `dsh-llm/src/index.ts:57,69–78,1169–1179`）。

**并发读取。** `jobs.wait` 只返回视图，`awaited` 只说明宿主有等待者。按主体和作业共用一个消费读取入口：先登记读取权，再调 `jobs.read`，先存副本和读取游标，再让等待或消息选择片段。并发调用复用同一读取，不各自消费；跨异步操作返回后重新检查片段归属、取消和剩余额度，分配与登记载体之间不让出执行权。调用到期不等待读取，迟到的结果仍入账；失败释放读取权供重试。运行中增量只在准备交回时读取。已读位置与已确认区间分开，前者不能用来跳过未交付片段。

**结算捕获与宿主通知的接管**（开发目标）。目标：采用本包等待与交付组合的 Agent，无论宿主能否内联、无论作业由谁创建，模型只收到一次完整正文，且没有指向 `job_output` 的指路；未采用组合的会话保持宿主原通知不动。

1. **先于宿主捕获。** 本包在宿主行根 context 订阅 `jobs.events`（`{ owners: 'all' }`；按作用域派发，同一结算先到本包，7.1）。先排除第 4 条所述已有原生读取、主体离场和 teardown 等情形，单挂创建工具且有原生通知行时用第 5 条的独立记录，经共用入口直接读入该记录，不另等空位；读取失败的处理见 7.4。其余情况按 7.4 预留空位后，对满足下列条件的结算事件同步调用 `jobs.read(job.id, owner)`，把 `chunks` 与 `result` 捕获进账本（本包用 `slots`，宿主的 `pending.held` 不是本包副本）：(a) 本主体已采用组合，或作业由本包创建。单挂创建工具时按第 5 条保留宿主原通知；(b) `event.type === 'settled'`；(c) `event.awaited !== true`——有宿主等待者时不抢读。本包首次等待优先领取本次作业；本包最后一个等待者退出时复查终态，若结算与退出重叠且尚无载体，仍经共用入口接续读取和投递。仅订阅事件的等待不使 `awaited` 为真；(d) 不是模型自己经宿主 `job_kill` 终止的作业——跟踪 `job_kill` 的调用和 `tools/result`，仅在 `cause` 为 `kill` 且取消已请求或仍待判明时暂不主动发通知，不能因此拦截点名读取。捕获不依赖宿主内联阈值，也不等待宿主监听器。
2. **由宿主决定何时投递。** 本包两预设仅关闭 `tool-jobs` 内联（`inlineOutputBytes: 0`）。两个 RC 的 `dsh-tool-jobs/src/index.ts:74,382–384` 只在阈值大于零时读取，零不是无限制。这样即使本包读取失败，结果仍在作业服务，可由原主体重试。保留管理工具、`completionDelivery` 和 `maxConsecutiveWakes`。自建预设采用等待与交付组合且挂载 `tool-jobs` 时，维护者必须显式配置 `inlineOutputBytes: 0`；省略或正值不受支持。本包不修改全局或用户预设，不重新开放 `job_output`。没有可靠公开配置读数时只在用户文档说明，不从通知反推配置。单独使用创建、查询等功能不受此要求限制。
3. **原位替换，不另行唤醒。** 监听 `agent/inbox/inserted`，包括延迟到达的通知。核对当前 Agent、采用组合的快照、`jobs.list(owner)` 中同一归属的终态作业及通知来源 `tool-jobs`、形态 `notice`。来源无结构化作业 ID，只接受单文本开头 `background job ` 后完整 ID 与已知通知格式匹配的记录，不从摘要、标签或正文中搜编号。先保留结果或可重试的读取位置，再用 `agent.inbox.replace(message.id, replacement)` 原位换成本包消息；若同一结果已有载体才撤去多余状态通知。监听须防止替换重入；失败时重查原消息是否仍在队列，不盲目另投。宿主决定队列、静默和唤醒次数（`:400–412`）。原通知已有实际正文时保留并按 7.4 跟踪，不复制。外部生产者限制过小会使通知连 ID 也没有（`:161–182`）。这类 `tool-jobs` 短通知没有正文，也不可能含隐藏入口指引。保留原件，不猜配。以其入队为契机，按当前主体汇集结算记录：逐条复核归属与读取权限，只对已结算、未被其他载体占用且没有活动读取的结果分配预算，按真实作业 ID 合成一条本包消息。用 `agent.inject` 放入 `next-step`，不启动新轮次；原件在 `next-turn` 时宿主随后启动的轮首也会领取 `next-step`。静默时两者同等候，重复触发无新内容则不发。这样无活动等待也能收到正文，不根据短通知推断任何具体作业的状态。
4. **无通知不等于无通知服务。** `releasedReads` 可推迟通知，原生读取成功则不再通知（`:330–354,426–431,527–535`）。已有原生读取时，按工具调用的主体和作业跟踪实际返回，不与之抢读；取消后仍接收延迟通知。不能根据同步派发结束、超时或工具暂不可见补发。只有从实际挂载组合确认没有原生通知行时，才由本包对仍在场的原主体自行投递一次（运行中 `inject`，空闲 `followup`）。`cause === 'teardown'`、归属不明或主体已离场时不读、不投；在第 1 条之前检查这些条件。
5. **单挂创建工具。** 未采用组合时，其他生产者的作业不读、不拦截。本包作业首次等待内完成仍直接返回。转入后台后，没有原生通知行时按第 4 条自行交付；有原生通知行时保留原通知和可用的 `job_output`。本包只为自己创建的作业在 `JobSpec.run(handle)` 中预留独立的首次交付记录（7.4）。收到带完整 ID 的原通知时，将尚未交付的正文 `inject`，不撤原件、不重复唤醒；已有正文不再投递。单挂时没有 `async_wait`，不得提示调用不存在的入口；尚有缺口时按后续模型步骤剩余额度用本包消息续送，不自动重发未确认片段。模型主动 `job_kill` 的作业：宿主不发通知，本包也不补发完成消息（V-DELIV-2 核对）。卸载后本包退出，宿主通知与 `tool:jobs` 原句恢复（1.4）。

**完成消息与活动等待的配合**（需求 8.3 WAIT-01 第 2 条）。本包完成消息进入收件箱时也会发 `agent/inbox/inserted`，而它是 5.2 的等待唤醒源。同主体有运行中的 `async_wait` 时：

- **唤醒**：未指定目标时，就绪内容可立即唤醒等待；指定目标时，非目标作业的通知不提前结束等待。只看目标范围来判断作业是否唤醒等待，不用它筛选返回内容。
- **返回**：任何等待正常交回时都汇集本主体已就绪内容。未指定目标时优先把本包待投消息移入 `deliveries`：锁定对应片段，按 ID 调 `agent.inbox.remove`，成功才把原额转给返回，撤回事件不另行释放额度。指定目标时已安排随下一步进入的消息可保留。尚留在后续轮次的本包消息也优先尝试移入本次返回。撤回失败不得复制，继续跟踪原载体。宿主或其他工具已有正文保持原样，不占本包预算，按作业与片段去重；纯状态消息不算正文。
- **退出**：取消或到期时未分配的内容仍为 `ready`，已有消息保留；已撤回且确定未提交的内容恢复待投。已构造返回但无法确认去向的按 7.4 恢复，不自动补发。

替代范围见 17.1，验证见 V-DELIV-1～3 与 V-WAIT-1。组合的内联配置条件见 L-6，单挂创建工具不要求修改配置。

### 7.3 用户与 Agent 看到什么

- Agent：完成消息（本包来源 `dsh-async-tools`，形态按需求 5.7.10 折叠标题「作业结果：{作业}」/「{数量} 份作业结果」/「作业结果待领取」/「作业结果更新」）；等待返回里的 `deliveries`；首次等待返回里的直接结果。同一片段只出现一次。采用组合的会话里（含其他生产者的作业），真实模型输入中的完成消息不含 `job_output` 指引，原生无 ID 短通知可保留，正文仍按实际作业交付；等待返回里的 `deliveries` 交付过的正文，下一步收件箱不再有副本。
- 用户：会话里能看到本包完成消息的折叠标题与条目状态行（需求 5.7.9、5.7.10 原文）。
- 点名重查已确认交付的作业时，保留已交付说明，目标清单里该作业的状态行之后附结局行；不重复正文。

**结局与交付去向分开。** `delivery.js` 的 `firstReturn` 取得终态后调用 `select`。有正文时使用已分配的文本；没有正文时仍用 `statusLines` 保留编号、状态和已知结局，再附 `receipt` 给出的交付说明。点名等待从 `JobView` 核对结局。读取中、未取得读取位、读取失败、载体待收、尚可恢复或已过期都不能解释为没有输出。

- **必要回执。** 首次返回、点名等待及无人等待的后台完成消息共用主体的作业表，展示额度按批次计算。以完整不透明 ID 为键，保留最新可证状态、实际结局和交付去向，不用名字或显示顺序代替。`dsh-jobs-local/src/index.ts:241–246` 的 ID 含完整 `kind`；`jobKind` 可很长且无固定长度上限，不能截短、按分隔符拆解或收紧输入。正文和说明引用表中同一项，不再另附 `kind`、命令或长标签。
- **同批去重。** `select` 不重复分配已有载体的正文，相邻片段属于同一作业且状态相同时省去重复状态行。点名目标按作业 ID 收集回执，附带项按 `batch.deferred` 避免反复列出。转移队列消息须先撤回原件，沿用原占用和期限。当前没有跨载体的短序号表，不能假定同一长编号在实际输入中只出现一次。
- **附带说明的限额。** 点名回执与附带说明分开。`addNote` 对附带说明逐行和合计计量，带编号的首行状态不计入该项。超出单项说明数量或字符额度时，只为仍有待发内容且可以等待的项尝试合并提示。汇总也须有剩余额度，没有预留最后 200 个单位。说明用完不能改判为已送达；须核对正常路径仍能找到尚未交付的内容。
- **按 `String.length` 计量。** `delivery-slices.js` 与无账本的 `renderJobRead` 共用切片算法。按展示筛选后的流、必要换行、最终结果确定顺序；内容、余额、范围和省略量统一用 UTF-16 代码单元。内部半开区间，显示从 1 开始的实际范围。首块保留首尾，尽量按行切；不足相应额度一半时按字符边界切。切点不得拆开代理对。仅剩 1 单位不能容纳下一个双单位字符时，完整保留该字符，未展示区间不前移、不计已交付，不为展示它超额。若只是同批余额不足，后续批次按原编号续取；若上限本身只有 1，先给宿主已提供且实际覆盖该区间的完整读取位置；没有时保留待取范围，能续取才按需求 5.7.10 提示可调整上限后用原编号继续。没有对应位置时，不改设置又原样返回单个代理对需要至少 2 个单位，与上限 1 冲突，尚未解决。不能拆成孤立代理、用说明夹带正文、另存结果或强制改设置。没有实际尾段时不显示已到结尾。说明不冒充正文，剩余额度不冒充设置上限。只在有实际留存及可用入口时提示续取。
- `renderSlice` 在续取原来省略的区间时，若本次不是恢复、没有后续片段或未确认区间且队列只剩该项，才添加这段内容的结束说明。它不证明别的读取记录均已确认；运行中增量也不是作业终态。

**必要回执的总量仍有缺口。** 7.4 表中这项独立限额是设计值，当前没有按整批累计所有编号和必要状态。即使另行计量，一个合法 ID 也可能超过整个标识额度，多个首次调用还可能各有须立即返回的句柄。两版 `dsh-tools/src/batch.ts` 限制并发，不限制同一步的调用总数，不能把活跃上限 10 当作回执上限。核对总量时要计入实际进入模型输入的结构化内容、重复编号和分隔符。不能截号、丢掉结局、悄悄拒绝合法输入、另起模型请求或改成不能调用的别名。

### 7.4 有限恢复的规则（设计值）

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `RECOVERY_TTL_MS` | 30 分钟 | 每段首次绑定载体时定下未确认恢复期限，转存于内存、重试或重新分段都不续期。已确定从未提交的正常片段回到待发。按操作和最近到期时刻清理，退出释放计时器 |
| `RECOVERY_MAX_ITEMS` | 每主体 10 个共用读取位 | 在途消费读取和仍需占位的已读记录合计；不含已转入下行额度的记录。单挂创建工具的独立记录另算。先预留，不逐出唯一副本 |
| `RECOVERY_BYTES` | 每主体 16 MiB（16777216 字节） | 按所留正文的实际字节和下文规定的记录、区间开销计量。与读取位、每批展示额度独立，不另存文件 |
| `RECOVERY_LOST_MAX` | 20 | 每主体至多记住 20 个有区间过期的作业 ID。移出这份清单不撤销作业的 `incomplete` 标志，也不表示已送达 |
| `MAX_BATCH_ITEMS` | 10 | 同批正文条目上限，包括首次、等待和完成消息 |
| 必要回执（设计值，未实施） | 每批 32 项、完整标识合计 65536、其余状态合计 16384 个 UTF-16 单位 | 本包控制的可见回执和后台通知共用。每项除 ID 外至多 512 单位，含短序号、分隔符、状态、退出码或终止原因及必要动作；重复引用也占状态额度。完整编号按实际出现次数计入额度，超长原始诊断另按正文处理。结构化投影若实际进入模型输入也按实计入，不凭字段位置豁免 |
| `MAX_NOTE_CHARS` / `MAX_NOTES_TOTAL` | 200 / 2000 | `addNote` 的单行及同批附加说明额度；片段说明和诊断也占同批余额。不是必要回执、全部附加字段的统一上限 |
| `MAX_SPILL_TOTAL` | 2000 | 宿主报告的路径按整条依次提供，放不下时保留未发位置并提示继续；单条超长时按带位置的连续片段续取，拼齐前不把片段当路径。不得用路径预算携带结果内容 |
| `MAX_DEFERRED_NOTE_ITEMS` / `MAX_DEFERRED_NOTE_SUMMARIES` | 3 / 1 | 每批延后说明配额：至多 3 条逐条 + 1 条聚合，同批同作业去重。 |
| 取消窗口 | 等待返回构造后到 `tools/result` 事件之间 | 结果构造后被宿主替换为取消错误（`tools/result` 里 `result.isError` 且 code 为取消）时，不视为已送达，副本保留。等待被取消或预算到期释放后作业才结算的，若没有其他等待者，按 7.2 第 1 条处理未被等待的结算；账本里该作业的游标与副本在等待释放时保留，不因等待结束而清除。 |

现有交付常量见 `lib/delivery.js` 和 `lib/delivery-recovery.js`。原主体用 `async_wait` 点名原作业并传 `wait_ms=0` 恢复；正文前标明作业和可能重复（需求 5.7.10）。

**送达确认**只证明内容进入宿主构造的模型输入，不证明模型读懂或远端请求成功。

- 完成消息按主体、来源和消息 ID 记录领取。组稿拒绝或开步前中断时，宿主可把原消息退回 `next-turn`（`inbox.ts:159–179`）；同 ID 再领取沿用原记录，不重复占用额度或补发。`step/start` 后核对 `session/event` 的 `user/message` 与实际正文。已领取却未写入、被组稿过滤或清除的消息不算送达。
- 首次等待与后续等待按调用 ID 跟踪。`tools/result` 只用于发现取消或替换，再核对会话实际追加的 `tool/result` 和正文；成功标志不足以确认。被替换的原文不再占用未来输入额度，恢复副本仍保留。
- `delivery.js` 的 `stream` 在每步首次模型请求中核对消息。上次请求末条 ID 仍在原位置时只查新增部分，否则要求消息 ID 可核实。按角色、已记载的正文和相应的调用或消息标识唯一匹配，每条消息只用一次；无消息 ID 的投影必须有连续边界。没有唯一匹配、正文被替换或载体已丢弃时不确认。尚未领取且未丢弃的队列消息继续跟踪，不并发补发。对照历史同文、同 ID 重放、取消和没有后续请求的情形检查释放与恢复。
- **PTC 子调用的实际交付。** `dsh-tool-registry-ptc/src/ptc.ts:568–625,702–726,778–791` 给脚本的结果与日志、模型所见并不相同。`inspect` 可选用呈现文本；脚本可只取一个值、不显示结果或被取消，外层输出也可能截断。为 `async_run`、`async_workflow`、`async_wait` 的每个子调用绑定同一 Agent、Session、步骤、根调用起始序号、父与子执行 `token`、子开始序号和 `subCallId`。按实际父子关系向上跟踪到唯一根调用，不能把 `tool/ptc-dispatch` 当作顶层 `tool/result`。保留分配时的区间与原始期限；子调用成功、日志落盘或外层成功均不足以核销。
- `delivery-ptc.js` 逐层核对原始子调用、日志与父结果。子结果须完整对应，父日志未截断且与展示块一致，子文本按 `inspect` 的换行规则在父日志中唯一出现、顺序可核实。用 `sourceEventSeqs` 关联根调用，核对追加型结果并把可确认的子载体转到根结果。`stream` 还须核对实际 `options.messages` 中的完整块或宿主对纯文本模型的图片投影。只取字段、重复同文、顺序冲突、失败或截断导致无法核实的部分保持未确认。未转入根结果的子载体在执行或步骤边界清理，沿用原恢复期限。

**唯一正文与续取。** 两版 `dsh-jobs-local/src/index.ts:482–495,635–650` 只在首次终态消费时交出 `result`，随后裁短环。先按读取顺序交付未分配部分，点名零等待才恢复未确认部分，已确认区间不回放。只保留同一份原始正文和区间索引，分段时只提取当前所需范围；流的留存路径不能替代最终结果。

**让新结果可读，同时保住未确认的旧结果。** PTC 程序只取 `value.status` 时，程序拿到值，不代表模型看到了正文。若每次读取都长期占用共用位置，连续十次这样的读取就会挡住新结果。完整呈现且确已进入模型输入的结果按上文确认并释放；不能为了腾出位置放宽确认条件。

1. **按读取记录转移占用。** 在 `settleCarrier` 完成整次确认或回滚后、`sweep` 清理后以及 `capture` 准备判满前检查。该次读取无在途载体、没有待发正文或未交付路径、只剩未过期的 `unconfirmed` 时，才可转入仅供恢复的额度。逐次判断已读增量，不要求整个作业结束。运行中作业只剩未确认副本时，零等待可按剩余额度读取新增量，空读不占位；先交付新内容，再按点名恢复规则处理旧副本。不为恢复旧副本重读原文。作业已结束时按结算顺序，同一作业或仍在运行时按读取顺序尝试，过大的一项不挡后面的较小项。原记录仍由原作业及 `sequence` 定位，只转换保存形式和计量类别，不另建第二份可投递队列。`available` 只统计尚未转出的记录与在途预约；`reads`、`confirmed`、终态消费标记及丢失事实均不因转换改变。
2. **先核算，再转换。** 每条计 1024 字节固定开销，每个独立区间另计 128 字节，变长数据按实际保留字节加计。只保存恢复所需的原文区间、原始偏移和各自的绝对到期时间；已在原作业中的 ID、结局和归属不复制。以 UTF-16LE 的独立定长字节块保存正文，每个代码单元 2 字节；计入实际分配的完整缓冲区，不能用共享大串的小切片冒充已释放大串。先核对区间合法、不重叠及总成本，容量足够才复制所需范围，核对长度与内容后同步替换，解除对原 `parts`、`read.chunks`、旧载体等大对象的引用。失败保留原件和原占用。清理已无其他用途的命令、脚本和进程引用。固定开销是计量值而非引擎堆大小，实测另看实际内存峰值。
3. **恢复不再申请消费读取位。** 同一活主体点名零等待时，复核宿主当前作业、归属和读取权。先处理正常待发部分，再从原记录按剩余批次额度读取未确认区间，不再调用 `jobs.read`。保留原始字符坐标、可能重复标记和原期限；只解码当前片段及判断切点所需的相邻单位。每个区间按前缀顺序恢复，一次只允许一个在途载体。发送前锁住该段，保留原块和全部占用，不为同一段另申请空间。确认后才推进起点，整块无需再用时释放；部分确认仍按整块计费。取消、替换、回滚或仍未确认时恢复原区间和截止时间，不转成自动待发、不重复增加计数。到期清理不得因在途恢复延长期限，迟到回调不能复活已过期或已移除的内容。
4. **达到上限时先保护唯一副本。** 转不下的记录仍占原读取位，可直接点名恢复；既不逐出也不只留摘要。`refill` 在有空位时按 `ordered` 重查已延后的终态记录，先复核主体和作业开始时间。释放位置不等于立即投递或额外唤醒。两类空间均不足时按下文处理未读作业。已保留的结果不能因新作业无空位而无法恢复。`readAt` 仅能回读宿主仍保留的流，首读后可能已裁短，也没有最终 `result`，不能据此释放唯一副本。

**容量与验证。** 例如每次终态读取只剩一个 1024 个代码单元的未确认区间时，每条计 3200 字节，16 MiB 可容纳 5242 条；这不是可以无限持续消费的保证。十个超大唯一副本、尚有待发内容或载体一直未结，也可能占满读取位。共用位各保留一次宿主读取，含流（`retainBytes` 默认 256 KiB）、最终结果字符串及必要诊断和路径。其大小不受 16 MiB 或 `maxResultChars` 限制；还须另计在途载体、原作业索引和单挂记录。两版连续多步只显示 PTC `value.status`，在第 11 项及以后核实新作业可正常读取，点名首项仍能恢复；对照完整展示、部分展示、两主体、同号重建、重复恢复与取消。再测刚好装满、差一个单位、超大最终值、十位全满、空闲到期和移除后重查。逐项比对实际模型输入、原期限、确认次数、两类占用及释放，不记录用户正文。

**单挂创建工具的首次交付。** 已挂原生通知行时，不能靠增加十个读取空位解决抢读：已结束作业不再占用并发名额，上一批尚未送完时还能继续创建。未采用组合时，每个本包作业在创建时预留一条随作业存续的记录，不占十个消费读取空位，不增加创建条件。记录按实际 Agent 和作业 ID 索引，启动失败即撤销。生产者交给宿主的 `JobHooks.done` 在返回原 `JobOutcome` 前暂存这份结局，不修改结果；正常结算时优先保存共用入口返回的 `JobRead`，释放生产者的额外引用。若 `jobs.read` 抛错，在原生通知处理前复核权限，同步 `jobs.readAt(id, 0, owner)` 引用宿主仍保留的流块和丢失标志（`dsh-jobs-local/src/index.ts:339–345,635–650`）。`readAt` 不消费游标，也不返回最终结果，所以两者缺一不可。仅当生产者结局的状态与宿主终态一致时取其中的 `result`；读取失败且没有可核实的结果时不能补造正文。首次等待已读取的、原生返回已携带的、通知实际内联的区间均按 7.4 去重；只剩状态时，即使宿主已把正文放进私有 `held`，也从该记录自动交付，绝不要求另调 `job_output`。

每个仍有首次交付缺口的本包作业最多引用一份保留环和一个原始结果，不额外复制全文，不随每次续送增加记录。按结算顺序轮流续送，确认后释放已交付部分，缺口送完即释放首次交付记录。取消后仅剩未确认片段时转入有期限的恢复管理；作业移除、主体销毁或插件卸载时清理。首次交付记录数量以宿主仍登记的本包作业数为界，不把十个活跃作业误当成历史结算数上限。

**单挂的恢复限制。** 单挂创建工具且当前没有 `async_wait` 时，只续送确定尚未发送的部分。不自动重发可能已收到的结果，不增加查询工具或恢复已确认历史。仅在宿主确有可用原始位置时给出原位置。若唯一正文已消费且原载体被替换或送达不明，原生读取不能重建该部分，本组合也无显式恢复入口。这时保留有限副本、如实说明去向未确认；缺少可执行的恢复途径仍属缺口。

**共用读取位仍满时**不消费新结果。登记未读作业和终态，按原权限和 `ordered` 顺序重查，在到期清理、作业移除、后续读取和新批次时尝试补读，避免后来的任务一直插队。保留本次编号、已知结局及未读说明，不声称已送达、已保留本地副本、没有输出或任务失败。只在仍有可用入口时给出后续办法；若所有位置都受保护且此刻无法取回新正文，明确这是当前容量极限，不让点名等待继续挂起。已采用组合时原生内联为零，未读结果仍由宿主持有。只有已回执或可追踪的后续交付安排才能替换无效原生通知，不能因延后提示用完就把作业当作已送达。保留原有静默、延迟和唤醒次数，不为续送额外启动回合。未分配的中段不因恢复期限而提前删除。队列原件仍在时不重复发；未确认区间到期后不再提供恢复；`sweep` 记下缺失事实。

`removed` 表示宿主已删除作业（`dsh-jobs-local/src/index.ts:679–685`），此后不能再用原 ID 证明读取权。停止分配，释放关联读取、待发和恢复引用，阻止迟到回调重建；已在队列中的载体仍计预算，不能据清理推断送达。原主体销毁、服务退出或插件卸载时清理相应记录。恢复期限以这些生命周期和原授权仍有效为前提，不跨主体提供历史回放。

### 7.5 失败与恢复

| 失败 | 处理 |
| --- | --- |
| 等待取消、读取后尚未提交 | 副本保留，不视为送达；下次点名或续批从游标续取 |
| 预算耗尽 | 结局照常报告，单独说明正文是否已保留及可执行的后续办法（7.3） |
| 读取失败 | 保留终态和读取位置，已识别的失效通知换成真实结局、读取失败与 `async_wait` 重试方式。原主体重试时核对权限，空读不作送达证明；单挂时按 7.2 第 5 条处理 |
| 未识别或未能替换通知 | 不撤下未知消息，不另行唤醒。无 ID 的原生短通知按 7.2 第 3 条当次汇集；替换失败时重查原件和已提供正文，只补齐可确认的缺口 |
| 模型主动 `job_kill` 的作业 | 不补发完成消息；观察点失效时最多多一条本包状态消息（无正文），V-DELIV-2 核对 |
| 副本到期或逐出 | 清理后说明副本已过期或不可用，不伪称早已送达；丢失清单有界 |
| 插件卸载 | 副本随行消失；已启动作业按 1.4 的卸载行为继续（第 17 章 L-3） |

### 7.6 证据方法

- 交付矩阵（V-DELIV-1～3）：工作流大 `result`（> 1.9 KB，默认空流）、命令输出在 2048 字节两侧、小 `maxResultChars`、组合无 `tool-jobs` 行（只挂 `async_run` / 只挂 `async_workflow`，宿主不注入通知）、`completionDelivery: quiet`（宿主注入不唤醒）、模型 `job_kill`、等待取消或预算到期释放后结算、短输出、无输出、失败、界面停止、其他生产者创建的外部作业（采用组合会话：正文可达且无 `job_output` 指路；未采用组合会话：宿主原通知不动）。命令和工作流分别取 `maxResultChars=1`，核对宿主仍提供完整作业 ID。采用组合时核对真实模型输入只收到一次完整正文、无 `job_output` 指引、仅替代可确认归属的失效通知，保留已有正文和无 ID 短通知。
- 与活动等待的配合（V-WAIT-1）：等待 A 时同主体 B 结算——指定目标 A 的等待不提前交回，B 的完成消息留在收件箱、下一步领取一次；未指定目标的等待只返回一次，`deliveries` 含 B 的正文且收件箱无副本；取消前尚未撤回的 B 由收件箱交付，已构造返回被替换时按 7.4 恢复。
- 恢复：构造「等待返回构造后被取消」与「领取前会话停止」，核对 `async_wait` 零等待恢复带「可能重复」标记；TTL 到期后核对过期说明。
- 预算：在两版宿主记录实际请求，把并行首次等待、多等待争读和多条消息合并核算正文、条目及说明。覆盖零条或多条领取、组稿拒绝后退回、跨步未领、开步后未写消息、请求重试及截断续取；核对未领载体仍占额度，已确认片段不重发。
- 同一步先用完字符额度，再让另一作业非零退出；再分别耗尽 10 个读取空位、3 个单项提示、1 个汇总和全部说明额度。逐编号跟踪原命令执行次数、载体和实际请求，跨批释放后取回，不重复、不误报已送达。补测额度 1、2、完整不透明长 ID、长 `jobKind`、仅含一个代理对且额度由 1 改为 2 后续取、表情符号、多次运行增量、首尾省略、中段末块、失败后恢复、重试不续期、长时间空闲和 `removed`；按真实区间拼回原文，量取清理前后的留存。
- 按尚未实施的设计值，分别在必要回执 32 项、标识 65536、状态 16384 及其前后一单位核算实际输入，再用一个超长 ID、重复点名、跨载体取消、无人等待、外部 `completed` 加非零码及同名工作流核对。PTC 分别完整呈现、只取字段、并发同文、转存、父调用中止和同一子调用 ID 跨步复用；对照子值、实际外层结果、模型输入与后续恢复次数。单挂时另查无入口是否误导。

## 8. 子代理派生、选模与路由查询

### 8.1 `async_agent` 的输入事实与归属

公共参数与 0.3.0 原生 `subagent` 工具一致（需求 2.3.1）：`description`、`prompt` 必填；`name`、`provider`、`model`、`reasoning_effort`、`agent_preset` 可选。**不接受 `cwd`**：旧调用带 `cwd` 时在创建前拒绝并列出支持键（`ToolArgsError`），不启动子代理。任务书说明按后端是否继承上下文二选一（spawn 后端 `inheritsParentContext=false`，已核实 `dsh-subagent-spawn-in-process/src/index.ts` 的 capabilities）。

已核实的创建接口：`ctx.subagents.startActivation(spec)`，`spec = {provider, label, name?, childId?, signal, delivery, parent, …}`；父必须是注册表同一活 Agent；返回 `SubagentActivation{childId, name, messageId?, result: Promise<SubagentResult>, dispose()}`。创建成功即返回，不等 `result`；`result` 的拒绝由本包接住并记日志（需求 2.3.1「不遗留未承接的异步拒绝」），不重复投递最终回答——结算通知由宿主按 `delivery` 规则投递创建方。

### 8.2 实时选模策略

显式选择才实时读 `ctx.subagentModelSelection.allowedRoutes()`；`defaultRoute()` 是独立的默认路由读取，不受该开关及允许名单控制。两版 `dsh-tool-subagent/src/model-selection-settings.ts:45–70`、`src/index.ts:199–208,295–318` 与本包 `agent.js` 的优先关系如下：

| 条件 | 行为 |
| --- | --- |
| 全部省略 | 工具行的 `agentOptions` 逐字段覆盖后端 `agentRouteDefaults`。仅后端未提供这份默认对象且工具行没有 provider、model 时，读取宿主 `defaultRoute()`；有默认路由则清除继承及配置中的强度，使用该模型默认。其余缺项按 `resolveChildAgentOptions` 的父路由与兼容强度规则补齐。预检后核对实际来源与选择未变，不因显式允许名单变化拒绝 |
| 显式 `provider`+`model`（`reasoning_effort` 可选，必须同时有路由） | `allowedRoutes()` 为 `undefined` → 拒绝「开关关闭」；为空或畸形 → 拒绝并说明名单问题；服务缺席或读取失败 → 拒绝「策略尚无法读取」；路由不在名单 → `MODEL_ROUTE_NOT_ALLOWED`；附「可调用 `async_list_subagent_models` 查询」的指引 |
| 显式路由但省略 `reasoning_effort` | 用 `llm.resolveModelInfo(provider, model)` 的默认强度，不沿用父代理或配置的强度 |

**显式请求的启动界限（需求 2.3.2）。** `agent.js` 在调用 `startActivation` 前复核，调用期间仍由 `watchSelection` 观察撤权。两版 `dsh-subagent/src/manager.ts:371–396,727–737` 随后还会等待 `llm.resolveCallConfig`、工作目录解析和子任务锁；`materialize` 可先创建本地 Agent，`subagent/start` 先于初始任务入队。`submitAdmitted` 才在同步投递前最后检查 `options.signal`（`:818–830,1495–1542`）。不能把启动方法已调用、身份已发布或收到最终句柄当作检查的截止点。目标是在撤权时阻止尚未获准的实际派生，尤其不能把任务交给已撤销的路由；初始消息已接收后的名单变化不停止已有任务。

1. 只对显式选模建立一次启动保护。先订阅再读取当前 `subagentModelSelection.allowedRoutes()`，核实开关、准确路由、强度和服务身份；在本包每次异步校验后及调用宿主前重核。按本次创建使用独立 `AbortController`，与 `exec.signal` 合并后作为 `spec.signal`，随同本地可续后端支持的唯一预留 `childId` 传入。普通省略路由的请求不依赖该许可，不改宿主原生创建工具或工作流的路由规则。
2. 在创建尚未结算时全局同步观察 `loader/volatile-update`（普通监听只到所属 fiber）、相关 `internal/service`、提供者退出及实际更换，按本次父作用域重读生效策略。仅预演、无关设置变化不撤权。禁用、移除目标、读取失败或服务归属变化时立即中止本次信号，撤回后又恢复不复用旧决定。`subagent/start` 按本次预留 ID、父会话 ID 和本地标记在初始投递前再核一次，不用描述配对。两版在目录解析后、创建中、发布及最终投递前均消费该信号。宿主拒绝时不报成功、不改路由或重派；初始消息已获接收则按真实句柄报告，不能事后宣称未启动。始终在 `finally` 释放临时监听，不借 `dispose` 追杀已接收任务。
3. **限制与验证。** `SubagentActivationSpec` 没有供调用者传入的最终授权回调。撤权通知必须在宿主投递前同步传至本次信号；仅 `settings/document-updated`、方法返回后重查或轮询不够。若服务能静默换值、信号未传递或发布阶段已产生不可撤销副作用，记录实际缺口，不把取消当成零创建。分别在两版挂起本包预检、宿主路由校验、目录解析、创建及 `subagent/start` 后到入队前，撤销并重开；对照未变许可、无显式路由和已接收后的撤销。核对是否建立临时实例、是否写入目录、子任务入队次数、实际模型请求及路由，不能只看创建工具的错误。

### 8.3 用户与 Agent 看到什么

返回 `{ started: true, agent_id: childId, address: 完整名称路径或会话 ID, route: {provider, model, reasoningEffort?} }`；当前可用 `async_wait` 时才附有界等待指引（需求 5.8.4）。`address` 取 `startActivation` 回执的 `name`，缺失时用 `childId`；历史链中存在无名节点时保留宿主返回的会话 ID。用户在宿主的子代理活动列表看到该子代理（原生 `dsh-client-ui-subagent`，本包不重复列为作业）。

### 8.4 `async_list_subagent_models`

独立只读工具，名称独立于原生 `list_subagent_models`（需求 2.3.4）。数据来自 `ctx.llm.listProviders()`、`listModels(providerId)`、`resolveModelInfo(provider, model, signal)`（已核实 `dsh-tool-subagent/src/list-models.ts` 的用法），策略来自 `allowedRoutes()`。分页参数 `page`（≥1）、`page_size`（1–100，默认 20）、`version`（页码 >1 必填）；版本令牌 = 「目录摘要 + 策略摘要 + 目标适用性摘要」的哈希，任一变化即失效并提示从第 1 页重查。

**给定 `provider` 时只读该供应商。** `readCatalog` 现在对 `listProviders()` 排序后的每个供应商都串行 `await llm.listModels(id)`，与查询是否限定供应商无关。开发目标：`query.provider` 给定时仍先 `listProviders()`（用它判定该供应商「未列出」），但只对这一个 id 调用 `listModels`，`catalog.models` 只含它的模型；`failedProviders` 只可能是这一个（部分失败的措辞与「目录不完整」语义不变，需求 2.3.4）。版本令牌仍对完整 `providers` 列表和本次实际读到的目录摘要取哈希：供应商增删、改名或该供应商的模型变化都使令牌失效，其他供应商的模型变化不影响限定查询的翻页。未给定 `provider` 时行为不变。

**目标适用性三步（需求 2.3.4）。** `resolveTarget` 按 `exec.agent` 取 `toolView`，直接调用时查所属作用域，PTC 另核 `programBindings`。两版 `dsh-tools/src/index.ts:341–388` 的无作用域查询只看全局根，不能证明某份预设没有注册工具。

1. 以当前实际预设代、作用域链和提供者注册的确切定义确认目标，包括原生配置的别名。工具名、描述、`guidance.section` 或参数结构只能筛选候选，不能代替提供者身份。没查到全局定义不等于没有该预设定义。
2. 判断本 Agent 可见性，直接调用时用 `tools.get(name, agent)`，程序根用 1.2 的 `bindings(agent)`。未指定目标时仅在当前可见的可信创建工具唯一时自动确定。存在多个、仅挂查询或来源不明时不猜，仍允许查目录。
3. 判断该步是否允许调用。直调要求 `exec.toolStep.declares(本步实际定义)`；PTC 要求确属声明了该程序入口的实际父执行，`declaredBy(toolStep)` 成立，且 `bindings(agent, toolStep)` 固定的定义与当前绑定是同一个对象，不能对程序子工具直接用顶层 `declares`。已证实不可见或本步未声明即不可用；无对应步骤、读取失败、歧义或取消时报告未确认。按目标实际后端、参数和实时策略独立筛选；原生工具策略关闭时可能仍允许父路由，不套用本包的显式拒绝。确认前不生成允许调用的示例，不重跑宿主启用条件。

### 8.5 失败与恢复

| 失败 | 处理 |
| --- | --- |
| 后端未注册 / 不支持可续派生 | 可读拒绝，不派生 |
| `name` 非法或同级冲突 | 派生前拒绝，不擅自改名 |
| 一次合法请求只启动一个子代理 | 不「试派一次再靠捕获错误重试」探测接口（需求 7.3.4） |
| 父不是活 Agent（`UNAUTHORIZED`） | `ToolContextUnavailableError` |
| 所选模型不支持指定的推理强度 | 宿主在 `llm.resolveCallConfig` 抛 `UNSUPPORTED_REASONING_EFFORT`（`dsh-llm/src/index.ts:907–941`），模型没有推理信息时同码。本包直接说明「模型 X/Y 不支持推理强度 Z。子代理没有启动。」，按是否取到可用值分三种措辞：列出可用强度并建议改用或去掉 `reasoning_effort`；说明模型没有可选强度并建议去掉；读不到时建议去掉并给出保留路由的查询方式 `async_list_subagent_models({"provider","model"})`。零派生，不换模型重试（需求 2.3.1） |

### 8.6 证据方法

- 默认、显式、撤回、深度、取消、实际路由与工作区各一例；`list_agents` 树内地址与 `agent_id` 的分工（需求 7.3.4）。
- 选模实时生效：保存名单后已有会话、新会话、恢复会话与子代理的后续调用；开关关闭时显式选择被拒、全省略不拒。
- 路由查询：三步适用性分别核实；条件为真/假、读取失败、取消、步骤之外、目标移除/遮蔽（需求 7.3.3 第一行）。 另测全局根无同名定义、预设内原生别名和 PTC 实际绑定，目标换代后旧步骤不能误报新定义可用；分开核对工具行、后端、宿主默认和父路由。
- 单供应商查询：用两个供应商、其中一个 `listModels` 抛错的夹具核对——给定 `provider` 为正常一方时 `listModels` 只被调用一次、结果完整、失败方不出现在 `failedProviders`；给定失败一方时结果标为不完整并只列它；未给定时两者都读。给定 `provider` 的翻页令牌在另一供应商模型变化后仍有效，在供应商列表或本供应商模型变化后失效。

## 9. 后台编排（`async_workflow`）

### 9.1 输入事实与归属

`script`、`meta`、可选 `args`、`yield_ms`（需求 2.4）。已核实接口：`ctx.workflowEngine.start({script, meta, args, parent, signal})` 返回 `WorkflowRun{id, meta, result, cancel, dispose}`，`result` 永不拒绝，`WorkflowResult{value, stopReason, error?, errorCode?, agentsStarted}`；`META_INVALID`/`SCRIPT_PARSE` 同步抛出（`dsh-workflow-ptc/src/index.ts:136–140`）。脚本契约（钩子、schema、致命误用）由引擎实现，本包不重写（需求 2.4.1）。

引擎并发：两份随包预设的 `workflow-ptc` 行设 `maxConcurrentAgents: 8`，与宿主 `dsh-subagent` 的默认 `maxActiveSubagents`（8）一致。超过引擎并发数的调用在引擎内排队（`dsh-workflow-ptc/src/runtime.ts:140–158`）。同树其他任务也占用宿主名额，`capacityOf` 不能预订，仍可能因宿主上限而失败。`maxConcurrentAgents` 是引擎行配置，`engine.start` 只接受按次的 `maxTotalAgents`（`src/index.ts:110、140–147`），本包不按次调整。预设校验器的批准改动列表同步这一条。

### 9.2 状态变化

1. 校验参数与作业准入（引擎启动前）：无主体、入口已取消、引擎缺席、`JOB_LIMIT_REACHED` → 可读错误，不假装已启动。
2. `workflow.js` 用 `kind: workflow`、`label: meta.name` 调用 `jobs.start`，不设 `outputLimitBytes`。与命令共用作业准入，但在 `JobSpec.run` 中就经 `startWorkflow` 同步调用 `engine.start`。此时宿主还没有登记作业。引擎同步校验抛错会退出这次注册并返回工具错误，不会生成一个已登记的失败作业。引擎安排脚本执行与宿主完成登记是两个时点；仍须验证启动后登记异常、停止与脚本首次实际执行的先后，不能据正常返回推断登记失败时没有副作用。作业取消转给 `WorkflowRun.cancel`，仅停止等待不取消引擎。
3. 首次等待同 `async_run`：预算内完成 → 直接返回完整可裁剪结果；到期/插话/取消 → 返回作业句柄。
4. 活动日志承接 `workflow/start`、`phase`、`log`、`agent-start`、`agent-end`、`end` 事件；`workflowProgressLog` 关闭时日志只进界面与记录，不进 Agent 正文。记录写入失败时告警并停止该次运行的后续记录，作业与结果不受影响（需求 2.4.2）。

**在首次请求前绑定实际运行（`workflow-identity.js`）。** 两版 `dsh-workflow-ptc/src/host.ts:159,193–242,295–335` 在 `start` 内安排微任务驱动脚本，通过宿主绑定调用 `startActivation({delivery: 'caller', parent, …})`。`dsh-ptc-runtime-node/src/worker.ts:151,371–388` 用 `AsyncLocalStorage.bind` 捕获每次求值的宿主上下文，收到子进程调用时通过 `evaluation.invoke` 恢复；无须在脚本、标签或任务书中写入识别码。

1. 在同一宿主根下为每次 `async_workflow` 创建独立的不透明令牌，用 `AsyncLocalStorage.run` 只包围本次 `engine.start`。返回后同步把运行 ID、实际父 Agent 和作业登记到令牌对应的活动表，再交回控制。上下文本身只带令牌；普通 `async_agent` 走 `delivery: 'parent'`，派生时退出工作流上下文，避免由其他回调继承标记。运行间不按工作流名共享状态。
2. 在宿主根订阅 `subagent/start`。`dsh-subagent/src/index.ts:153–169` 保证本地子代理此时可用 `agents.get(info.id)` 取得；`manager.ts:396–434,1079–1126` 表明该事件在 `agent/created` 之后、初始任务提交之前。要求令牌仍属本次活动运行、`info.parentSessionId` 与登记的活父实例一致、子实例和会话头相符。按子 Agent 对象、`info.runId` 绑定本次驻留期，同步重算并施加 3.2 的快照。不能等 `workflow/agent-start` 才处理首步。外部后端无本地 Agent，不更改本地工具。缺失或冲突不剥夺普通代理通信；若实际工作流无法可靠识别，登记失败而非回退到描述匹配。
3. `subagent/end` 和 `agent/disposed` 只清对应实例；引擎同步抛错、运行结束、宿主退出均释放本次登记，迟到事件不污染新代。不能把旧 Agent 的限制套到恢复后的同 ID 会话。工作流子代理由引擎取得结果；本包不读子会话日志补答，不篡改普通委派的转达和结算规则。

### 9.3 用户与 Agent 看到什么

工具卡、进度及回放用需求 5.7.9。`dsh-subagent/src/assistant-output.ts` 选最后一条非空助手消息，无该消息才用累积流文本；`activation.ts:209–220` 收集它，引擎 `runtime.ts:191–220` 对普通成功返回 `extractTextContent(result.output)`，有 schema 时返回实际校验对象。普通失败按钩子规则返回 `null`。脚本所得不受日志开关或作业显示额度影响；最终脚本结果由第 7 章交付。

**结构化任务。** `dsh-subagent/src/manager.ts:1039–1044` 在创建时按 `outputSchema` 接入 `structured_output`；`structured.ts:76–153` 由工具校验参数并在实际 `tools/result` 成功后确认，嵌套调用还须外层成功。保留宿主该工具和系统指引，身份与纪律不得要求改用文字回复。没有已确认结构化值时不从文字解析对象或补造成功。分别测试合法提交、非法后修正、只回复 JSON 文本、外层失败与普通文本任务同时运行。

**计数按事实而非相减。** `runtime.ts:172–192` 在排队前增加 `agentsStarted`；`host.ts:217–241` 也在启动完成前计数；工作流进度事件晚于取得句柄。`workflow.js` 的 `startedCount` 只把可核实的计数交给 `mapOutcome`，不以两个计数相减推断未启动数量。按活动 `run.id` 接收 `workflow/agent-start`，用唯一 `(seq, childId)` 登记，重复事件不加数，冲突或漏报标为不完整。`subagent/start` 表明实例已发布，不证明任务已被接收、模型调用已经开始或实际执行结束。正常完成且引擎调用数与完整、无冲突的已接收记录一一对应，才报告启动总数；否则只报完成。录制开始前的漏项、不等待钩子就返回、取消及并发失败，均不拿推算数补齐。持久记录和回放遵循同一判据，不能把旧记录的 `agentsStarted` 当作实际启动数。

**失败与停止。** 仅在有明确的引擎启动失败和宿主并发错误依据时，使用 5.7.9 的并发限制提示，先核实已执行任务，不猜未启动数量；脚本自行抛出相似文字不作依据。其他错误展示真实摘要。保留原始错误、位置和标识供有权用户在回放中主动展开，不把堆栈、绝对路径或嵌套原因直接拼进标题、普通结果或默认日志。停止请求、引擎取消和各子任务终止各按自己的证据显示。

### 9.4 证据方法

- 首次等待内完成与转后台两种形态；`pipeline`/`parallel` 的局部 `null` 与致命误用的区分（引擎行为，本包只核对透传）。
- 停止：界面停止后 `stopping` → `killed`，子代理被引擎取消。
- 进度日志开关两态的 Agent 正文差异。
- 两版实际运行同父同名的两个工作流，同时普通委派使用与子任务相同的描述；另验延迟启动、取消、嵌套委派和同名恢复。核对首步实际身份说明、工具清单、普通子代理发送消息和停止入口、工作流无额外转达。用不同的多行文字及结构化值逐一比较子代理结果、脚本实际取得的值、作业交付和回放，不以父模型复述代替。
- 树内有足够空位时并发 9 项，核对引擎排队和实际完成数。降低宿主上限、另有普通委派占用、在进度事件前失败、重复事件、脚本提前返回各作对照；核实实际子任务与副作用、失败摘要和展开详情。

## 10. 目标继续（`async_goal`）

### 10.1 哪些会话可以使用

`agentManageGoal` 默认关闭。开启后，`standard`、`cordis`、本包两预设和自建组合都按同一个条件判断：原会话的顶层 Agent 能直接使用 DSH 原生 `get_goal` 和同一目标服务。无需挂载任何本包工具行，也不查「适用预设」、3.6 的 Token 消耗优化模式、暂停来源或本回合是否有人发言。原生 `update_goal` 的权限不变。暂停状态和剩余轮次是**写入条件**（10.4），不把组稿时的目标状态或修订当作调用参数。

**核实原生来源。** 以下依据在 `0.3.0-rc.1` 和 `0.3.0-rc.2` 一致；rc.3、rc.4 的 `allow` 根按 1.2 过滤 `tools.get/getAll`，对目标继续的影响见本节末，其余定位仍待在 rc.3、rc.4 复核。两版 Web 的目标服务在宿主层，`tool-goal` 由预设提供。不能拿预设名、行名、同名工具、描述或参数形状证明来源。按 1.4 从当前宿主模块树解析下列公开导出，按对象身份核对：

1. 用 `ctx.registry.get(toolGoal.apply)` 取得 `@deepseek-ai/dsh-tool-goal` 的运行记录。只取已激活且未退出的 fiber；用 `scopeOf(fiber.ctx)` 在 `scopeChainOf(agent)` 和全局层中查找，就近判断，不混用另一个同名预设修订。对照子功能与该 fiber 的 `committed`，`tools`、`agents`、`goals` 必须分别指向同一服务实现记录。`goals` 的提供者还须是 `ctx.registry.get(GoalService)` 中的活动实例，确有该项 `provisions`。按实现记录比较，不比较不同上下文返回的服务代理。依据：Cordis 4.2.0 `registry.ts:135–145,222–240`、`fiber.ts:169–184,214–228,703–732`；`FiberState` 为编译期枚举，JS 适配按该版 `ACTIVE = 2` 核对，不作运行时具名导入。
2. `dsh-tool-goal/src/index.ts:196–219` 激活成功必在该层注册 `get_goal`；同一层直接注册重名失败，外层限制不能遮住本层定义（`dsh-tools/src/index.ts:55–64,168–178,347–375`）。因此用 `tools.get('get_goal', 该层作用域键)` 取原生定义，再要求 `tools.get('get_goal', agent)` 返回**同一对象**，组稿时还要由 `toolStep.declares` 确认。原生定义与本包定义均为 `host: 'independent'`，宿主执行位置选择不改其身份（`dsh-tool-exec-host/src/style.ts:8–16,96–104`）。若 Agent 可直调而原生注册层的根为 PTC，该层 `get` 看不到绑定，按下文另取定义作比较。
3. 认准 `agents.get(agent.id) === agent`、`agent.session` 原对象和同一会话 ID。宿主会话头必须存在，`origin` 不是 `subagent`，`delegationDepth` 缺省或为零；不因 `parentSession` 存在就排除普通 fork（`dsh-session/src/types.ts:113–139`）。组稿和执行还核对 `status === 'running'`、`agents.currentInitiator() === agent` 和 `agents.turnBoundaryOf(session)` 的活动回合。发起者只能佐证归属，不能单独授权。

**注册层与 Agent 使用不同根。** 仅在 Agent 确实能直调 `get_goal`、但原生注册层因所选根不能直接列出该定义时，建立一个无 Agent 的独立查询作用域。用 `createScope(child, key, { parent: 注册层键 })`，全局注册则省略父键；只在该新作用域上用 `tools.setRoot(new NativeToolRegistry())` 读取 `tools.get('get_goal', key)`，不在其中注册工具、执行调用或发起模型请求（`dsh-scope/src/index.ts:129–147`、`dsh-tools/src/index.ts:435–473`）。该层继承注册者的定义而不继承 Agent 的局部遮蔽。必须仍与实际 Agent 可见定义相同；查询受限、歧义或异常不授予资格。每个需要比较的注册层共用一个视图，建立和释放会同步发 `tools/change`，按 3.2 防重入；先标记正在建立，完成后核对一次，随注册者或本包退出释放。不在工具查询中建视图。

**按名过滤根下的可见性（rc.3/4）。** `allow` 根使 `tools.get('get_goal', agent)`、`tools.getAll(agent)` 和由其捕获的 `toolStep.declarations` 都按名单过滤。名单不含 `get_goal` 时 10.1 查不到原生定义，不建立来源，`async_goal` 不提供、指引为空；名单含 `get_goal` 而不含 `async_goal` 时来源成立，但本步未声明本包定义，`contextText` 返回空串，手调也被 `consume` 拒绝。只有两者都在名单内，正常直调才继续提供定义、指引和写入。`[]`、`chat` 的名单和 PTC 根都不提供写入或独立指引。`registeredReader` 的临时 `NativeToolRegistry` 比较根只核对身份，不证明 Agent 可见；本包经 `tools.include` 接入的 `get/getAll` 只查来源记录和设置，不回读 `ctx.tools`。

### 10.2 申请、保留及撤销一次请求的许可

**先核实会话，再按请求读取开关。** 宿主行通过 `ctx.inject` 取得 `agents`、`tools`、`goals`、`systemPrompt`。`goal-source.js` 初次接入时遍历 `agents.list()`，在 Agent 创建、切换预设、工具变化、原生提供者状态变化、`turn/start` 和 `step/end` 时重新核对 10.1 的资格。`tools/change` 可能早于提供者激活，因此还要监听 `internal/status`。来源未变的请求不因无关工具变化失效。切到 PTC、来源消失或无法核实时，撤下定义并清理对应记录。

`goal-request.js` 通过 `tools.include` 提供 `get/getAll`，查询时不再进入 `ctx.tools`。`offered` 对新步骤同步调用 `shared.readGoalSetting()`（2.3），只有 `on` 才返回按 `agentLang` 选择的定义。中英文各用一个固定的定义对象。普通目录查询不产生请求许可。

1. **首次选择。** `ToolStep.capture` 先取工具清单，随后 `systemPrompt.assemble` 组稿，最后才到 `agent/pre-step` 和 `step/start`（`dsh-agent-loop/src/agent.ts:286–311,324–349`）。`contextText` 在组稿时核对 `context.agent === context.scope === toolStep.agent`、原会话、活动回合及信号，确认 `toolStep` 声明了原生 `get_goal` 和本次加载的 `async_goal`，记录本步选择并提供独立指引。
2. **进入步骤。** `agent/pre-step` 把该记录与同一 Agent、会话、信号和 `turn/step` 对应，以 `session/event` 中的 `step/start` 序号核实步骤开始。预览、被拒绝或未进入步骤的组稿不授权。首次请求沿用选清单时的决定，即使尚未发出也不重新判断开关。派发仍会核对定义对象，因此关闭开关或更换语言不替换本步保留的定义。
3. **再次尝试。** 独立指引用 `systemPrompt.context`（`required: true`、`interpolate: false`），每次请求前由 `refreshContext` 更新（`agent.ts:429–461`）。确认本次尝试以 `assistant/attempt` 结束后，清空独立指引、作废该次许可。重试准备时，`contextText` 再读当前开关并核对原生和本包定义，另作一次决定；关闭、未确认或资格不符时不给指引。重复刷新不重复授权，重开不追认旧请求。声明与许可的区别见 10.3。

**绑定实际请求，不假定两种通知的先后。** 两版 `agent.ts:461–480` 构造流后先发 `start` 再迭代。默认 `dsh-session-checkpoint-policy/src/index.ts:29–37,64–68` 返回异步生成器，首次迭代等 `sessions.flush` 完成才调用下游 `next()`。本包在该监听器之后时先见 `start`；在它之前时则先见 `llm/stream`。不得跳过持久化、阻塞任一回调等待另一项或在迟到的回调里重读开关。

- 每次请求准备时为当前 Agent 唯一活动的这一步创建一份记录，含 Session、回合信号、开放回合与步骤的起始序号、`turn/step`、`toolStep` 和本次选择的许可。`refreshContext` 已固定本次结果，尚未收齐通知时不能派发。两次尝试不会重叠；下一份只在上次失败结束并重新准备后建立。
- `llm/stream` 只读：用 `isAgentLoopRequest(options)` 排除非驱动请求，按会话 ID、实际 Agent 与发起者、同一回合信号和活动边界定位该记录，核对当前 `options.tools` 与该次声明，记下请求对象，立即原样 `return next()`。`agent/assistant-stream` 的 `start` 按同一 Agent、Session、活动边界及 `turn/step` 记下 `attemptId`。二者各填自己的一项，不覆盖先到的一项，也不从其他记录借用；同一尝试重复、冲突或重放则不授权。已见过的请求对象不能参与下一次匹配；按 Agent 实例记录已消费的开始帧修订号，拒绝旧帧重放。
- `end` 只结算同一 `attemptId`。用 `outcome.eventType` 与 `outcome.seq` 核对该 Session 刚提交的 `assistant/message` 或 `assistant/attempt`，不从持久流数组猜尝试编号。只有两项都收到且匹配、已提交未中断回答时，才把本次尝试的结论与其工具调用对应，按 10.4 核对派发。已拒绝的尝试只能得到拒绝结果，不能变成已许可。失败、放弃、取消、缺项均不产生调用许可；例如持久化失败可能只到 `start` 而未到本包的 `llm/stream`。结算后不接收迟到项，不跨次保留半份记录（`agent.ts:481–575,708–725`、`assistant-stream.ts:49–109`）。

**清理。** 调用、请求和步骤的记录只在本次加载的内存中有效。单次拒绝只消费对应调用的派发记录，不撤下同一步其他调用仍需的原定义。`step/end` 释放保留定义和当步记录；取消、`turn/end`、Agent 或 Session 退出、子功能卸载清理对应记录和监听。升级或重载不从旧工具清单、旧会话事件或同一 ID 恢复许可。一次设置保存不触发模型请求或目标写入。

### 10.3 同一步自动重试只沿用清单，不沿用许可

**适用条件（需求 3.5、5.8.7，L-5 已批准）。** 两版 `step()` 的 `continue` 原样复用同一个 `ToolStep` 和 `assembly.tools`。`refreshContext` 不更新工具或系统段，`systemUpdates(true)` 只处理压缩后的必要重建（`dsh-system-prompt/src/index.ts:655–683,762–805,837–842`）。`agent/request` 只处理配置且明确禁止新增监听；`llm/stream` 的请求已深冻结，按接口只能读取，不能改写（`dsh-agent/src/runtime-types.ts:352–374`、`dsh-llm/src/index.ts:65–78`）。仅在原本合资格的直调会话中、宿主确实原样复用同一步旧清单且插件无法更新声明时，允许重试看见旧声明及其中的说明。另有不能撤下却能改写的定义时，必须用 5.8.7 的不可用描述。两种例外都不能保留独立调用指引或授予许可，也都不适用于 PTC。

- 开启时捕获，关闭或无法确认后才准备的重试不提供独立指引，不得写入。仍是同一合资格直调步骤时，`get/getAll` 保留该步声明的原定义对象以接收宿主派发。两版均在准备时按 `root.get` 和 `toolStep.declares` 确定定义，在进入本体前再次比较对象。撤下或换成另一个拒绝定义会使有效格式的重试调用得到宿主 `UNKNOWN_TOOL`，无法由本包按 `agentLang` 说明拒绝原因（`dsh-tools/src/index.ts:556–574`、`pipeline.ts:126–144,191–205,378–398`）。不按名称拦截别的工具，也不改变宿主既有审批、限制或取消结果。
- 关闭时捕获，开启后重试仍没有声明，不追加或补发许可。原步骤已声明、关闭后又重开时，只有重开后**重新准备**且再次满足条件的尝试才可能取得新许可。切到 PTC 或丧失 10.1 资格，立即撤下原定义，不能为了提示拒绝而向程序暴露。
- `step/end` 后不再保留旧定义；下一步按最新条件选清单、说明和独立指引。不得停掉宿主重试、另起请求、改会话历史或把正常可撤的定义长期留在清单中。设置页的展开帮助用需求 5.7.5「关闭何时生效」原文。

### 10.4 派发和写入

1. 通过 `session/event` 对照上述回答和同一会话随后提交的 `tool/call`：核对活动 `turn/step`、调用 ID、工具名及原始参数，再将解析后的参数与 `exec.arguments` 比较，按调用逐项登记，重复或无法对应时拒绝。`dsh-tools/src/batch.ts:154–165,247–249` 先记调用，再进入工具管线。只在 `tools/execute` 包围的 `next()` 期间为匹配的执行对象和宿主分配的 `exec.token` 保留一次派发记录，`finally` 撤销；名称或参数相同不等于已派发。
2. 在工具的 `execute` 入口核对并消费该记录，要求是同一 `exec`、`token`、Agent、Session、`toolStep` 和本次加载的 `exec.definition`，`parent` 缺省且 `rootCallId === callId`。重核 10.1 及 `turnBoundaryOf` 的 `openTurnStartSeq`、`lastTurn`、`lastStepBoundary.kind === 'start'` 和该步序号；回合信号及 `exec.signal` 都未取消。后者可能由管线合并，不能要求两个信号对象相同（`dsh-tools/src/pipeline.ts:182–245,378–398,421–429`）。身份及派发匹配后，必须另查该次尝试的许可。无许可重试按该次拒绝原因和 `agentLang` 返回错误，不查写入参数、不调用目标服务；重开后仍应说明当次请求未获许可，不能把已重开说成现在仍关闭。记录缺失、手调定义、步骤外派发、程序内调用、跨会话、旧请求及重复派发也不能进入第 3 项。
3. `expected` 只含非空且无首尾空白的字符串 `id` 和正安全整数 `revision`。同步读 `goals.get(agent)`，仅当 ID 和修订逐项相等、`phase === 'paused'` 且 `roundsStarted < maxGoalRounds` 时，再检查取消并立即调用一次 `goals.resume(agent, expected)`。不替换修订，不清零轮次，不调整上限。该服务还接受未启用自动续轮的 `active` 和 `blocked`，因此插件必须主动拒绝它们及 `complete`。不受原生工具同回合恢复权限约束，提醒和后台结果保留原来源。
4. 两版 `resume` 都同步复核引用和轮次、追加 `goal/change`、发 `goal/changed` 并返回 `GoalView`（`dsh-goal/src/index.ts:367–385,553–625`）。核对返回为同一目标的新修订、`active`、`armed` 且轮次及上限未变，才报告已继续。入口检查和调用之间不插入等待；服务不接收许可或取消信号，最后核对后发生的变化仍可能来不及阻止写入（L-2）。拒绝原因随 `agentLang` 说明；写入结果不明时先查原目标状态，不重试、不换工具。确认写入不等于已观察到实际续轮。

### 10.5 证据方法

- 四版分别按需求 8.5 用最终安装件记录实际模型输入、派发、目标变更和后续轮次。`standard`、`cordis`、两份随包预设和未挂本包工具行的自建直调组合均核对正例：在原会话调用 `get_goal`，继续同一暂停目标，保留轮次和上限。覆盖手动暂停、提醒或后台结果触发、空名单及 Token 消耗优化关闭。另按 16.2 核对恢复默认模型、整包停启和原配置更新、重启，不重存开关。
- rc.3/4 `allow` 根：自建预设挂 `native-tool-registry` 并配置名单，分别取同时含 `get_goal`、`async_goal`，只含其一，`[]` 和 `[web_search, web_fetch]`（即随包 `chat`），核对模型清单、SDK、指引和一次真实继续：仅前者提供定义、指引和写入，其余手调得到本包拒绝且目标不变。
- 核实活动原生注册与服务身份；对照原生注册层为 PTC 而 Agent 直调、仅同名工具、原生被近层同名定义遮蔽、另一预设修订、服务缺失、子代理、普通 fork、跨会话、旧步骤、伪造或重放调用、取消、轮次用尽、目标被替换或修订和各非暂停状态。按需求 8.5 核对终端开、关、启动失败时两会话实际写入；PTC 根及切换前后核对模型清单、SDK、程序调用和指引，原生目标操作、普通程序调用保持不变。
- 清单已选未发、已发未回、已回未派发、已入工具未写入四处分别关闭，已许可请求不因关闭本身失效。首处在 `system-prompt/assemble` 异步等待期间改变设置；另测失败后同一步多次重试、反向开启、重新关闭、开关不可读、仅其他字段降级及下一步恢复。对照首次请求、重试和下一步的实际模型输入，确认是否复用原清单及说明、独立指引何时撤下。让无许可重试发出一次有效格式的调用，核对中英文拒绝原因均来自本包而不是 `UNKNOWN_TOOL`，目标状态、修订、轮次和续轮不因该调用发生变化。下一次允许的请求仍须能正常继续。
- 保留默认持久化插件，分别验证 `start` 先到与 `llm/stream` 先到时都能继续；两者之间关闭不撤当次许可。对照持久化失败、跨会话交错、缺项、重复和迟到通知，不能给另一尝试授权。结合 2.5 的外部更新和恢复，在无会话时先确认开关，再用下一合资格请求核对实际效果。

## 11. 提问接管与计时

### 11.1 输入事实与归属

总开关 `askTakeover` 默认关闭；只接管绑定名单内预设的根 Agent 普通提问（需求 4.1）。已核实的宿主机制：

- `ctx.userQuestions.ask(request)` 经 `scopeTarget(agent, agent)` 派发 Agent 作用域的 waterfall 事件 `user-questions/request`；监听器返回答案即接管，调用 `next()` 交还给下一监听器（`dsh-user-questions/src/index.ts:372–391`）。
- 浏览器端原生 UI 通过 `dsh-api-remotes` 的转发器接入同一事件：转发器用普通 `ctx.on`（无 `prepend`）注册在根上下文（`dsh-api-remotes/src/index.ts:49–79`）。Cordis 4 的事件分发按监听器上下文做作用域过滤，`prepend: true` 使监听器排在转发器之前（`cordis/src/events.ts:184–194,319`）。所以本包的接管监听器注册在**宿主行上下文**（所有 Agent 的祖先）、带 `prepend: true`：合格的请求由本包处理，不调用 `next()`；不合格的调用 `next()` 交原生 UI。
- 核对 `request.agent` 是 `agents.get(agent.id)` 指向的活跃根主体，`session.header.origin !== 'subagent'`、实际预设在名单内、开关开启、整批均为普通题（逐题查 `intent`，排除 `approval`、`plan-review` 和未知用途）。不合格则 `next()`，不另登记。宿主可能先拒绝已失效或从属的 Agent（`dsh-user-questions/src/index.ts:137–150,315–324`）。
- **rc.3/4 原样交回宿主自有的两类请求。** 带 `timeoutMs` 的 `ask()` 由宿主自建阻塞期限并以 `timeout: { id }` 派发（已核实 rc.3、rc.4 `dsh-user-questions/src/index.ts:414–438` 相同；与 `wait.timed` 不同，rc.1、rc.2 没有此路径），`watchTimeout`、`holdTimeout` 是宿主给客户端的接口。宿主协议（`src/types.ts:153–168`）规定 `wait` 与 `timeout: { id }` 二选一、`id` 运行时为字符串；`shouldTakeover` 对满足该协议的 `request.timeout` 在建立批次前直接交回 `next()`，不建批次、不记录、不计时，也不调用 `holdTimeout`。Computer Use 的首次介绍告知（`dsh-cua/src/application-access.ts:224–269`）是宿主发出的单题确认，带或不带上述期限都会到达，且不带 `wait`；按 `dsh-cua/src/first-use.ts:31–41` 识别：`id` 为 `cua-first-use`、`question` 为 `New feature: computer use`、`detail` 为两种宿主专用原文之一、唯一选项 `Got it`、非多选、无 `intent`。本包在 `ask-takeover.js` 内嵌这些原文比对，不依赖 `dsh-cua` 源码或额外安装；带 `wait` 的 legacy、timed 提问即使复用文本也按普通题接管，只复用该 id 的提问同样照常接管。应用访问审批仍由 `intent` 排除；无期限的普通服务问题和同名普通题的接管不变。
- 绑定原调用：在 `tools/execute` 用 Node `AsyncLocalStorage.run` 包住 `next()`，为根程序登记 `token` 到实际根开始事件的映射；只为本次 `ask_user_question` 另保存执行对象、`token`、Agent、`callId`、`rootCallId` 和 `parent.token`（若有），不改参数、信号或结果。waterfall 中核实仍在执行、同一 Agent 和题目、具名请求的 `wait.callId` 相符，按 `token` 关联批次与 `tools/result`。不靠共享的取消信号、题干或最近调用猜配；并发、嵌套和重试不得复用旧批。`callId` 和 PTC 的 `subCallId` 均可能跨步重用，不是记录主键。按 13.2 绑定同一会话内本次实际开始、结束的事件序号。服务直接发起的普通题没有工具行时按独立批次处理，不冒用别的工具记录；应有工具行却无法关联时登记记录缺口。

**两版宿主的计时权。** `dsh-tool-ask-user/src/index.ts:23–38,100–119`、`src/timed.ts:196–209` 和 `dsh-user-questions/src/index.ts:242–294` 在 rc.1、rc.2 相同。两份随包预设用默认 `legacy`，无 `wait`；自建预设可选 `timed`。两种模式的普通题都按需求 4.1 接管，接管前后不换工具。rc.3、rc.4 另有上条交回的 `timeout` 阻塞期限，由宿主自行计时，不进入下列两种模式。

1. 无 `wait` 或只有 `wait.callId`（`timeout=-1`）时，宿主没有并行计时器。直接用 11.2 的期限。
2. `wait.timed === true` 时，宿主已启动无人接手计时（正数 `timeout`，省略默认 120 秒）。进入监听器即记录开始时刻和设置，先登记取消处理，立即在服务端以原 Agent、`callId` 和本包释放信号调用 `ctx.userQuestions.attachWait`，取异步迭代器首帧。`timed-wait.ts:45–68` 在首次迭代时检查旧期限并登记持有者；只有取得有效帧且请求仍有效才发布题目。保持迭代器打开，不用浏览器连接或焦点维持它。此时宿主暂停自身计时，面板显示从接管开始算的插件期限，不把首帧的原生剩余时间加进去。只读客户端既不持有等待，也不能延长它。
3. 首帧前若原等待已经到期、被取消或无帧结束，不开本包卡、不重建等待，保留原 `signal.reason`；宿主已超时的由 `askTimed` 自行返回 `pending` 并提供原生补答，按接管缺口登记，不当作插件正常超时。取得失败又未终结的请求只在确认未接管、原生路径仍可用时交 `next()`；否则明确取消。已持有时按 11.2 返回真实答案（可为空），不抛 `ASK_TIMED_OUT`。由 `askTimed` 的 `finally` 关闭等待、释放持有者；不要在返回前关闭流，否则可能重启已经过期的宿主计时器。正常退出先解除本包取消监听，再于宿主关闭信号到达时释放迭代器；异常退出见 11.5。宿主投影 `open` 不单独开卡，`continued` 才会创建补答卡（`dsh-client-ui-user-questions/src/client/index.ts:329–342`）。

**PTC 父程序另有期限。** 两版 `dsh-tool-registry-ptc/src/ptc.ts:114–119,560–579,729–736,778–805` 和 `dsh-ptc-runtime-node/src/config.ts:29–32,55–56`、`execution.ts:81,159`、`worker.ts:128–132,171` 显示，`run_code.timeoutMs` 包括嵌套工具与审批等待。Node 出厂默认 120 秒，上限 600 秒，部署可改；以本步声明和实际生效预算为准。插件的 180 秒初始等待加一次默认自动、一次默认手动共需 540 秒，单次 600 秒的程序还要留出其余开销。默认 120 秒连初始等待都不足；初始设置为 600 秒时，出厂上限更无法保证额外加时。`attachWait` 不暂停父程序。

插件只延长提问自己的期限，不改父程序参数、不脱离其取消信号，也不把提问转到另一个调用。父程序先超时、被取消或结束且子调用未结，按 11.5 立即停止该批，不改记为正常到期；保留父程序的实际结局。嵌套提问已经正常结算、父程序随后失败时，保留已确认的子结果，不能据它宣称父程序成功或模型已收到。前者以 `tool/ptc-dispatch` 核实；后者须比较父程序实际返回和模型输入，子调用日志本身不进入模型。面板依据本次 `parent.token` 对应的实际程序执行和运行时限标记该批，不靠预设名、`askTimed` 或工具名猜测。两版 `dsh-ptc-runtime/src/index.ts:161–162` 的 `timeout` 与 `dsh-tool-registry-ptc/src/ptc.ts:116–118,390–395,778–793` 提供限时依据；按该执行的运行时及实际配置核验，不能仅凭 `parent` 存在就认定限时。只向有权查看的会话返回该批是否已确认由限时程序发起，供 13.2 在倒计时旁展示 5.7.7 的提示（17.2 L-9）。

### 11.2 状态变化

**一次调用一批。** 服务端为每批分配不复用的 `batchId`，绑定服务代、原 Agent 实例和会话。冻结题序、题号、选项及说明；题号不唯一、同题选项的标签和说明均相同则整批拒绝（需求 5.7.11）。每题从 `open` 进入 `answered` 或 `skipped`。服务端按需求 4.2.4 校验选项序号、互斥关系和非空白自定义项；同名不同说明的选项按原序号区分，保留自定义原文。只有仍为 `open` 的题可操作。

**同名选项（需求 4.2.4、5.7.8）。** 服务端以题号和原始选项下标标识每项，按原题序生成选中列表。序号从 1 起，不按标签去重，不靠拆分拼接后的句子还原。选项标签相同但说明不同（包括一项没有说明）仍可单独选择或同时选择。自定义文本另存 `custom`，哪怕与标签、序号或状态同文，也不参加选项匹配。

- 原生 `selected: string[]` 的含义是选中的标签（`dsh-user-questions/src/types.ts:72–80`、`dsh-tool-ask-user/src/timed.ts:182–186`）。只写原标签，一项一个元素，不改原题或把说明、序号塞进标签。两项都叫 A，说明分别为甲、乙时，单选乙返回 `["A"]`，多选两项返回 `["A","A"]`。标签数组保留数量，但不编码每个选项的身份；不能把第一次出现的 A 默认认作甲。
- 只要选中了有重名的项，**即使整批都已答**，也把该题的完整可选项与实际选择分栏写进本批独立通知的模型可读正文（11.2 末）。按 13.2 的执行归属关联原调用，通知中用题号、题干与对应的提问区分；逐项用真实序号、原标签和原说明表示，用结构化数组或独立字段保留换行、引号等数据边界。上例的已选部分分别是第 2 项 A／乙，以及第 1 项 A／甲和第 2 项 A／乙；同时有自定义项则另列原文。按需求 5.7.8 的区分标签显示，不用内部事件号代替用户说明。原生数组和对应通知必须一起核对，只有日志序号不算交付。
- 面板、只读记录及补答的选项区和答案区使用相同的原序号。补答一次发全，不再另发同名说明。通知写入失败、被截断或关联不明时，原标签仍是已提交的事实，但不能据此确定具体决定，按 11.5 登记未能区分的缺口，不把歧义当许可。

**批次期限与暂停（需求 4.3、5.1）。** `publish()` 把 `expiresAt` 设为 `receivedAt + askTimeoutMs`，`arm()` 用宿主 `timer` 在到期时结算：每次定时回调和写入前都先检查原请求取消及服务端当前时间，`now >= expiresAt` 即结算；旧定时器不能提前结束新期限，超出单次定时器范围时分段唤醒复查。每次加时都从当前 `expiresAt` 累加，再排定时器，按批次递增修订并发布已确认期限。新增批次字段 `paused = { at, remainingMs }`，只存在于内存（批次对象与 `session.history`），不写入任何持久存储，不跨重启或卸载（需求 4.4「暂存题、计时和接管监听由插件管理」）。暂停期间等待保持，直到提交整批、全部跳过、点「恢复计时」或取消当前回合（需求 4.3）。

- `pause`：批次 `phase === 'open'` 且未暂停时，记 `remainingMs = max(0, expiresAt - now)`，清掉计时器（`batch.stop?.(); batch.stop = undefined`），置 `history.paused = true`、`history.pauseClicked = true`，并写回 `history.revision = changed(sessionId)`（与 `resume`/`extend` 相同，避免回执后旧帧按旧修订把 `paused`/`remainingMs` 翻转回运行态）。`paused` 表示当前是否暂停；`pauseClicked` 是一次性标记，该批此后不再自动加时（4.3「已点击暂停则跳过自动加时」），恢复计时后也不重新获得这次机会。
- `resume`：批次 `open` 且已暂停时，`expiresAt = now + remainingMs`，清 `paused`，`history.paused = false`，写回 `history.expiresAt` 的新值，并把本次修订号写入 `history.revision`（与 `extend()` 相同：`revision = changed()`，只调用一次），把新 `expiresAt` 推入 `history.deadlines`，`arm()`。期限从恢复时刻起平移剩余时长：暂停期间既不计入已等待，也不补算。回执行里的 `expiresAt` 与 `revision` 取这两个新值。
- `check(batch)`：`paused` 的批次只检查取消信号，不按 `expiresAt` 结算；其余照旧。这样 `state()`、`follow` 帧和手动加时循环里的 `check()` 都不会把暂停批次误判为到期。
- `state()` 与 `follow` 帧的题项增加四个字段：`paused`（布尔）、`remainingMs`（仅暂停时出现）、`manualExtended`（布尔，本批是否手动加过时）、`pauseClicked`（布尔）。`expiresAt` 在暂停期间保持暂停前的值（可能已经过去）；客户端以 `paused` 判断该批是否仍在等待（13.2.5）。
- `discover()`：只按未暂停的开放批次取各会话最早期限。会话里仍有等待题但全部暂停时，该行 `expiresAt: null`：仍须提醒，但没有可计时的期限。
- `seal()`：`history.ended` 取 `batch.paused ? now : min(now, expiresAt)`，暂停后被取消的批次不会记下早于实际结束的时刻。
- 取消、停止当前回合、父程序结束、卸载（`cancel()`、`disposeAll()`）不看 `paused`，照常结算。已取消、已结算或已到期的批次收到 `pause`/`resume` 时回执 `rejected`，不恢复等待；`expired` 批次没有可暂停的期限，同样 `rejected`。

**手动加时与自动加时（需求 4.3）。** 两种加时独立，均不提交草稿。

- 手动加时（`extend`）：每次明确点击单独编号，按点击时刻固定本会话等待集合，不限于显示的那一批；只给点击时刻仍在等待且**未暂停**的批次各延长一次（4.3）。客户端保留最后确认的会话修订、服务端取时、对应请求往返的本地单调时间，以及点击时刻和配置修订，由此计算点击对应的服务端时间区间，不能把单程延迟当零；断线、时钟跳变、旧修订被清理或无法界定误差时不编造精确先后。服务端按自己记录的批次开始、历次截止时间和结算时刻核对，纳入点击时已存在但页面尚未显示的批次，排除确认后来才到的批次；自动、手动分别取触发当时的 `askAutoExtendMs`、`askExtendMs`，不信任客户端自报的时长。`extend()` 循环里，已暂停的批次回执行 `excluded`：`excluded` 是现有状态，客户端不为它显示故障行（13.2.4）。成功的行标 `history.manual = true`，并带 `amount`（毫秒），供客户端显示按钮短标签与轻提示。
- 自动加时（`autoExtend`）：仅对可作答且仍在等的批次，作答区首次主动聚焦或编辑共用一次机会；触发事件与发送条件见 13.2.4。触发前检查权限，触发时同步登记批次和操作，再发送一次；后续输入、换题、重连或重绘不补发。服务端按批次保存唯一自动操作：目标批次的 `history.automatic`、`history.manual`、`history.pauseClicked` 任一为真时回执行 `excluded`，不延长——客户端在同样条件下不发送，服务端这条只处理多页面与竞态；多页同时触发只处理第一笔，不再次延长或谎报失败。
- 逐批处理。判明点击时在等待且受理时仍在等待的才延长。点击时在等、受理时已齐答、取消或到期的，明确回报该批未加时，不复活。开始、期限或设置变更落在误差区间且不能由已确认的修订判明先后时，对受影响者明确不执行，不用新值追算，也不宣称它一定在点击前或之后。保留本次纳入、明确排除和无法判序的依据，重查不重新计算。时间次序不明造成的漏加按 17.2 L-12 登记。
- 先后关系：手动加时后仍可暂停；暂停恢复后仍可手动加时；自动加时只看三个一次性标记，与当前是否暂停无关。

**新远程方法。** `async-tools-ask` 命名空间增加 `pause`、`resume`，与 `autoExtend` 同类：会话方法（`resources: { session }`）、非流式、`operate()` 白名单加入这两个动作并要求 `batchId`。提交体 `{ action: 'pause' | 'resume', sessionId, generation, operationId, batchId }`，不带 `earliest`/`latest`/`revision`：目标批次由客户端已见到的 `batchId` 指定，受理时批次已结束就拒绝，不需要点击时刻与批次起止的排序证据。回执沿用加时的多行形态：

```
{ ...identity, status: 'accepted' | 'rejected' | 'unknown',
  results: [{ batchId, question, status: 'paused' | 'resumed' | 'rejected' | 'uncertain',
              expiresAt, revision, remainingMs? }] }
```

同一 `operationId` 重发返回原回执（`operations` 去重不变）。不同 `operationId` 对已暂停批次再 `pause`、或对运行中批次 `resume`，按幂等处理返回当前状态（`accepted`，不改期限）。`ask-operations.js` 新增 `toggle(registry, input, receipt)`，由 `operate()` 在 `single` 为假且动作不是加时时调用；`toggle()` 先对该批次执行 `check()`，已过期限但尚未结算的 `open` 批次按到期结算后回 `rejected`（不以 `remainingMs = 0` 暂停），与「已到期的批次 `rejected`」一致；异常路径与 `extend` 相同（`status: 'unknown'`，`gap('operation')`）。

**授权。** `ask-remote.js` 的 `authorize()`：`pause`、`resume` 与 `autoExtend` 一样要求 `${namespace}/state` 与 `session/state`；分享视图另要求持有 `${namespace}/extend`，暂停是与加时同类的计时控制，不另立权限名。四个 RC 的 `remoteAccess` 对这两个新端点的默认判定须与 `extend` 相同（16.2 V-ASK-P1）。

**持久化。** 暂停状态只在内存。重启或卸载时未结请求按 11.5 交还或取消，不存在「重启后仍暂停」的批次。

**操作确认（需求 4.2.5、5.7.7）。** 提交、跳过、自动和手动加时、暂停与恢复计时共用以下协议：

1. 以服务代、主体、会话、动作、目标和操作 ID 关联回执。主体以网关身份为准，读写权限和撤权清理见 13.2。客户端写请求前，在本页签 `sessionStorage` 分会话保存核对所需的标识（含已核实的本次开始序号）、触发时刻和操作位置；不保存凭据，也不为自动重发保存已发出操作的载荷。无法保存恢复信息则不发请求，按未发出处理；草稿写不下不触发这一条，只降级为不存草稿（13.2）。未提交的选择与自定义草稿按题随同一条记录留存，不写宿主持久化。立即禁止同题重复操作和重复点击同次加时、暂停或恢复，不锁其他题；手动加时与暂停/恢复计时共用会话级在途锁（13.2.5）；锁定期间按钮带禁用外观，原因行写明正在核对。自动操作待核对时手动加时仍是独立决定，不作为重试建议。
2. 服务端 `ask-operations.js` 核实服务代、网关主体和目标后，以主体、会话、操作 ID 登记，另核动作、目标摘要和写载荷摘要。在同一同步处理段内登记、修改、保存回执；同一请求只回放原结论，不同载荷不套用。`receipt` 是只读查询，`absent` 只说明此刻没查到。`ask-takeover.js` 在清理过期回执时保留本代去重标识。`client.js` 的 `issue` 只在调用前无法取得所需时间依据、保存最小核对记录失败或远程方法不可用时报告未发出。调用抛错后按原键只读核对。调用后的超时、抛错、断线、查无、换代和回执被清理都不证明操作未生效，不据此解锁或建议重试。
3. 很快返回直接显示结果。超过 300 ms 仍在等待，在预留位置显示不改变按钮布局的进度标记，关联原动作并标记 `aria-busy`。断线、无效回执或 2 秒无结果即只读查原操作；等待与核对期间题卡内显示核对句，按钮的 `aria-describedby` 指向它。仍无结论在 5 秒时显示对应未确认并附核对句。重连和同页签整页刷新先恢复再核对，不自动展开或重发。任何可靠结果到达即取消等待反馈；迟到回执可确认旧操作，但不覆盖更新的期限。列表读取、题目消失或倒计时变化都不能确认操作。同一操作只允许更强的结论替换未决状态。把是否继续查询、是否显示、是否可重试和结果是否明确分开；已阅或停止查询不设为已确认。原写请求的迟到回执只要主体、权限、操作和原代仍可核实就接受，不能让更早的查询倒改新结论。过期读取或旧代响应不能写入新代题目。
4. 两种加时均按 5.7.7 立即区分确定未发出、明确拒绝、确认全会话无等待批次。自动目标已结束但另有批次仍等待时用本次未加时，不说整个会话无题。自动故障与原作答区关联，手动故障与会话加时动作关联。确认全部无可加时题时才用会话无题句；当前确有补答入口才附相应说明。读取失败和操作故障分别保留，已阅不解除防重复。
5. 手动加时部分生效时，成功批次只更新剩余时间；未延长的批次各在会话级 headrows 显示「未能延长等待。」并关联原动作，确有刷新才附刷新后查看的句子。结果不明的批次分别核对，不建议再点一次。服务端回执以原批次逐一记录，题已离场仍按原题干、提问及操作时间保留区别；权限有效才读回题干，用户不必识别内部编号。缺失分项或不能核实归属的回执按未确认处理，不能给成功批次标失败。面板外不另发通知。

**单题受理不等于整批返回。** 每次提交或跳过分别记本题操作和所属批次结局。单题受理只显示 5.7.7 的简短确认，停止对该题的重复提交，不宣称已交给 Agent；同页签保留只读核对标识到整批有结论。整批工具成功、整批明确取消或失败、整批仍未确认互不替代。窗口内整批未返回的恢复见 11.5；工具成功但通知异常不能反过来判已答题未提交。

**结束与通知。** 全部题已答或主动跳过时提前结束；否则到期将仍未处理的题记为 `expired`。冻结这次结算，撤计时器，按原题序返回 `{answers}`，只为 `answered` 写真实 `id/selected/custom`，整批无答案即空数组。`skipped` 与 `expired` 均不占答案项。等待最终结果期间不再写原批次。仅 `expired` 题进入内存补答列表，新批接管时才清扫过期超过 24 小时的未处理题，不跨重启或卸载。

仅在最终成功后发布补答入口。`tools/result` 才是经取消和策略处理后的最终工具结果（两版 `dsh-tools/src/pipeline.ts:471–523`）。核对同一执行、成功且真实返回与冻结结算一致；失败、取消不得发布正常结算。无对应工具的服务调用在正常返回时处理。

在同一同步回调里用 `agent.inject` 把本批主动跳过、到期未答及必须区分的同名选择合为一条独立通知，放入原 Agent 的 `next-step`；没有这些事实则不发。`source` 附 13.2 所需的结构化事实，正文另按 13.4 呈现。不在 `session/event` 发布中重入写日志。按来源、批次及消息 ID 跟踪。`agent/inbox/claimed` 仅证明领取；退回、组稿过滤、取消或投递异常均不得盲目重发。`ask-notices.js` 在原 Agent 空闲时检查出错或中止的回合。若宿主已把原件退回下一轮，核对唯一原件、批次和正文后才把它移回 `next-step`。没有退回原件时，只有已开步、事件连续、该步已结束、未追加原消息且未观察到助手尝试或回复，才尝试重新放入原件。尚未开步又未退回原件时只记录缺口。此处理不证明后来已送达。分别核对只读记录与首次实际模型输入，后者无法确认则记录缺口，不报告送达。

### 11.3 迟到作答

迟到内容按需求 4.4 送往原发问主体，正文包含题号、题干、全部选项与说明、多选属性、实际答案或主动跳过状态、时间，不冒充用户发言。运行中用 `steer`；空闲时，已有未领取的补答消息用 `inject`，否则用 `followup`。领取后还要核对同一会话实际追加的 `user/message`、来源、批次、题号、消息类型和正文，匹配后才将这次补答标为 `returned`。这不是模型已处理的证明。原 Agent 空闲时，若队列中仍有未提醒的补答消息，合并发送一次需求 5.7.8 的待处理提醒，不重复正文。无法确认时保留未确认，题目已清扫或主体不可接收时显示未送达。运行中的 `async_wait` 按需求 2.1.4 判断是否交回；无目标等待按实际通知种类返回，指定目标不因非目标通知交回。通知不进作业交付账本，不重发初次状态。

### 11.4 用户与 Agent 看到什么

- 用户：在所属会话的输入框上方处理问题，仍能编辑和排队发送消息；会话列表沿用原生「待回答」，暂停批次仍在等待、仍触发提醒。头部倒计时、暂停状态文案、自动加时轻提示、收起时标题里的剩余时间见 13.2.4、13.2.5。暂停或恢复确认后直接更新读数（4.3「反馈」）；无法确认时按 4.2.5 只读核对原操作，不自动重发。提问记录只在有跳过、到期未答、迟到补答或同名消歧时补充显示，见 13.2.9。加时与暂停都不改变 PTC 父程序预算（11.1）。
- Agent：工具结果只含实际答案；独立通知区分主动跳过与到期未答，必要时标明选中的同名项；迟到答案以自包含通知到达。暂停不改变工具结果、初次状态通知与迟到通知的内容和时序，只让批次晚些到期。消息标明来源，不与用户发言混淆，不授予许可。

### 11.5 失败与恢复

| 失败 | 处理 |
| --- | --- |
| 浏览器未连接（无接管客户端） | 服务端仍计时；到期以现有答案结束；没有面板时用户看不到题——这是能力限制（第 17 章 L-4），不是不接管的理由 |
| 提交时批次或题记录缺席 | 同判未送达 |
| 同题重复提交/跳过/加时 | 受理后立即防重复；按批次、题与操作键 |
| 浏览器与 DSH 的连接断开（断网或宿主重启） | 面板标题与正文显示断开状态，不显示缓存题数和读秒，期限显示上次确认的截止时间；提交、跳过、加时、暂停与恢复计时、停止暂不可用，不发请求；自动加时不发出，恢复后仅仍在等待且未用过机会的批次可由新的主动操作触发；会话项提醒沿用上次确认的期限；已打开面板保留题目与草稿 |
| 恢复连接 | 作废旧查询，重新授权并读取新帧、按原键只读核对未决操作。只在实际核对期间附核对提示，结束后立即撤下；重连说明可短暂保留，不以固定时间决定是否可操作。新帧只恢复已核实的可用动作，不解除未决操作的防重复限制，不自动重发或补加时 |
| 重连/刷新 | 只读核对原操作结果，不自动重发，不因恢复提示自动展开；草稿、选择和开合状态按题恢复，不自动提交 |
| 页面从隐藏回到可见 | 末帧已超过 15 秒或尚无首帧时重新读取；读取失败显示读取失败说明并保留上次读取的题目，不按断线与恢复两行处理，不凭缓存提交 |
| 调用取消（含 PTC 外层先终止） | 原请求信号已取消时立即停止计时和受理，拒绝未结的 waterfall（保留原原因，按宿主 `ASK_ABORTED` 处理），不生成正常记录、补答或状态消息；不重试父程序 |
| 后台通知或记录缺失 | 保留真实答案，不改成提交失败。按调用分别记录通知、首次模型输入、只读记录缺口；同名选择无法确认时不得代为选择，禁止对同一事实自动补发 |
| 停用或卸载 | 先阻止新接管，包括尚在取首帧的请求；逐批撤计时器和面板，未结的以 `UserQuestionError` 的 `ASK_CANCELLED` 拒绝。已到期且正常结算的不得重新交回或取消。释放顺序见下文 |

接管时登记一次性的结束函数。取消、到期、齐答和卸载竞争只允许一个取得结束权；先封闭该批再兑现或拒绝 Promise。`timed` 已取得持有权时，卸载同样先拒绝请求，由宿主关闭等待后再收回迭代器，不先撤持有权。尚未取得首帧时，若宿主已经关闭则以宿主原因结束，否则按卸载取消；迟到的首帧只清理。释放本包监听、内存题目、回执与浏览器订阅，已写入会话的记录仍归宿主。只退出页面不取消服务端请求。

**已收一部分题后整批取消。** 仍有题未处理时，插件已收的回答或跳过只在该批内生效。原请求、PTC 外层程序或插件停用先取消尚未结算的请求，按操作键更新受影响的单题回执，并在原会话对应批次旁撤下单题成功提示。仅当确认整批取消、没有返回答案且没有发出跳过通知时，使用 5.7.7 的整批取消未送达句。结算与取消先后、答案或跳过通知是否送达不能证实时，使用整批未确认句；不以题目消失、停止请求被接受或单题提交成功代替依据。子调用已正常结算后父程序失败，保留真实子结果，分别核对通知和实际模型输入。取消的题不转为补答，不自动改投。

按 13.2 保存未解决的故障、相关草稿和选择，题已离场只读。服务退出前尽可能发布终止结果；未取得依据仍标未确认，不为恢复未送达回答另存跨卸载副本，不用历史归属索引保存未交付内容。

- 断线时在途的 `pause`/`resume` 与加时同样登记为未确认操作。恢复后 `check()` 只读核对原回执，不重发；查无则保持未确认（「暂时无法确认是否已暂停计时。」或「暂时无法确认是否已恢复计时。」加「正在核对结果。」），帧里该批的实际 `paused` 状态照常显示。
- 断线期间服务端保持暂停（没有计时器，不会到期）。重连首帧带 `paused`、`remainingMs`，客户端据此显示「已暂停 · 等待回答」，不按缓存时间跑倒计时。
- 服务换代：旧代的暂停回执只影响旧操作，不继承到新代（现有 `generation` 规则）。
- **跨会话归属校验（ASK-02）。** `lib/ask-operations.js` 的 `toggle` 在取 `batch.history` 与调用 `registry.check(batch)` 前必须先确认 `batch.sessionId === sessionId`：不属于当前会话的批次与查无批次同样按拒绝处理，回执 `status: 'rejected'`，`results` 只保留 `{ batchId, status: 'rejected' }`，不得带出 `question`、`expiresAt`、`revision` 或 `remainingMs`；也不调用 `check` 或改变另一会话的批次/历史。`extend` 已只遍历 `session.history`，不会带出其他会话；`decide` 已先核对 `current?.sessionId !== sessionId`。客户端按现有拒绝回执显示「未能暂停计时。」／「未能恢复计时。」，不出现其他会话的题干或时间。核对同会话正常暂停/恢复不变，跨会话（含已知另一批 `batchId` 的请求）拒绝且回执与后续查询均无泄露字段。

### 11.6 证据方法

- 接管与未接管分别验证：原生题卡不出现在被接管的请求上（浏览器核对）、未被接管的走原生流程。
- rc.3/4 交回：启用 Computer Use 后让首次介绍告知带与不带 `timeoutMs` 各到达一次，另构造任一带 `timeout: { id }` 的宿主请求，核对三者走原生 UI、本包没有批次、记录和计时，`holdTimeout` 未被调用；同会话的无期限普通服务问题、只复用 `cua-first-use` id 的普通题，以及逐字复用告知文本但带 `wait` 的 legacy、timed 提问仍被接管。
- 计时：初始、手动加时、自动加时各一例；手动加时覆盖会话内全部运行批次，已暂停批次 `excluded`；自动加时在 `manualExtended`、`pauseClicked`、`paused` 三种情况下客户端不发送、服务端回 `excluded`；到期后补答。
- 暂停：V-ASK-P1 至 V-ASK-P7（16.2）。
- 送达：核对正常结算后第一份实际模型输入。分别查看原生行和 13.2.9 的只读记录：完整作答且无同名项时只有原生回复气泡；混合状态、整批未答、主动跳过、同名项时在原调用旁显示只读记录。真实答案与状态通知同文时仍显示为答案。不能用发给模型的通知代替只读记录，反之亦然。
- 视觉：独立盲测者按 13.5 在真实浏览器核对选中效果、44 CSS 像素点击区域、390px 窄屏下头部与底部固定可见。
- 让写请求在途超过 15 秒，连续查无后再收到成功、拒绝或部分加时结果；交错断线、同页签刷新、切换会话、换代、已阅、旧帧和撤权。核对每次动作的真实写入次数、期限、原会话内容、故障入口与草稿，不能只看按钮是否解锁。

## 12. 可选静默失败防护

`silentFailureGuard` 默认关闭，只对绑定名单内预设生效，同时控制结果诊断、命令描述警示和沙箱执行纪律提示（需求 6.3）。沿用旧实现 `lib/silent-failure.js` 的捕获形清单与受限拒绝特征，按 0.3.0 的错误形态复核：

- 触发条件：受限执行、未提权、存在约束执行器（`ctx.get('sandboxPolicy')` 有执行器限定）、命令含捕获输出写法（清单由本设计维护：PowerShell 的 `$(...)`、`2>&1`、`>`/`>>` 重定向、`| Out-Null` 等；普通管道不纳入）且无可见输出。只提示「执行尚未确认」，不判定失败；先查退出信息与预期变化。
- 明确拒绝特征：`dsh-pwsh-sandbox`/`dsh-bash-sandbox` 的拒绝错误码与消息前缀作为特征来源（证据待补：rc.2 的实际错误文本，第 16 章 V-SF-1）。附诊断时说明如何用不捕获输出的独立命令核实。
- 命令描述的警示只在声明 `sandbox_permissions` 的部署显示；执行纪律紧凑，随开关与 `agentLang` 更新。

证据方法：三类样本（捕获形空输出、明确拒绝、良性 cmdlet 空输出）在受限 profile 上的实际结果与提示；关闭开关后三处都不产生本包内容。

## 13. 客户端界面

### 13.1 设置页

宿主 `dsh-client-ui-plugin-manager` 为每个 bundle 声明了 keyed 槽位 `plugins.bundle.config`：插件管理页在 bundle 详情里按包名 `renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey: pkg.name })`（已核实 `PluginManagerPage.tsx:898`；`slot-contract.ts:27–32` 的 owner props **只有 `{view}`**，契约里的 `form` 是可选 prop，页面不传）。所以本包不能从 owner props 拿表单控制器，而要像官方 timeline 一样：客户端 `inject` 列出 `configForms`，`ctx.configForms.get('async-tools-host')` 取本包宿主行的控制器（已核实 `dsh-timeline/src/client/index.ts:44,99` 用 `configForms.get(TIMELINE_CONFIG_ID)`）。`async-tools-host` 是宿主行的 `id`（1.1），`describe`、本包的分层读取和保存、设置页的 `get` 都用这个行 `id`；`name`（`dsh-async-tools`）只用于模块与入口解析。控制器的 `getSnapshot()` 给出 `status/revision/base/user/value/writable`（已核实 `dsh-client-ui-settings/src/client/config-form.ts:89–148`）。详情页把 README 文档区渲染在设置分区之前，并限高滚动（`DetailDocument.module.css` 的 `min(560px, 60vh)`）。本包用只匹配本包详情页的规则把这个框限到 `min(320px, 40vh)`（数值按实测定稿），让设置入口进入首屏；选择器依赖宿主的 `data-plugin-detail`、`data-detail-document` 与 `role="region"`，这些是宿主的定位点而不是契约，宿主改动时规则自然失效，不影响其他插件的页面。

设置页用宿主共享表单管理分组、草稿、清除和错误定位（需求 5.4、5.7.4～5.7.6）。分层来源、实际运行值、诊断和 `goalConfirmed` 都取自同一份 `async-tools-settings/state` 回执，不能用宿主的单层 `value` 或预览值替代。

- **运行值与编辑条件。** `ordinaryConfirmed` 表示能核实当前采用的设置。`confirmed` 还要求表单缓存及相关服务可用，且没有正在提交的编辑；可否写入另看 `writable` 及具体字段限制。表单暂不可编辑时，仍可显示能核实的运行值和界面语言。
- **目标继续。** `goalConfirmed` 表示能确认开关，开启和关闭时都为真。页面读取状态为 `ready` 且该项为假时，在目标继续组内提示未确认，不把回退值当作生效值，也不提示仍按旧开关执行。页面读取失败与服务端确认开关未知是两种情况。保留 `asyncToolsGoal.state()`（`async-tools-goal/state`），按 2.3 返回 `on`、`off` 或 `unknown`，不依赖是否有会话或已暂停目标。设置页不单独调用这个接口。
- **刷新。** 下层改变可能只更新 `layerVersion`。服务端按本行和实际修订发 `settings/document-updated`，即使 `revision` 不变，页面也重新读取。读取期间又来通知时合并重读，丢弃过期结果；插件变更和重连也刷新目录和设置。保留已有草稿与起始版本，版本不符先重读。确认原键已清除而下层另有自定义值时，报告仍在使用的来源，不重复清除；结果不明则保留草稿。

- **分组与首屏（需求 5.5）。** `FIELD_GROUPS` 的顺序固定为：适用预设；待答问题；命令与等待；发送给 Agent 的内容；轻量模型 Token 消耗优化；目标继续；高级设置；语言。默认展开适用预设、待答问题（三项计时子组默认收起）、Token 消耗优化和目标继续；命令与等待（含组说明）、发送给 Agent 的内容、高级设置和语言默认收起，`commands` 组的 `helpOpen` 改为 `false`。`pollIntervalMs` 从命令与等待移到高级设置。适用预设列表左对齐、紧凑并带刷新，只保留一层折叠、一个标题和一个帮助入口；长列表和异常项按需求 5.4.1 展示。收起的组在标题处按 5.7.4 标出「有未保存的修改」或「有设置需要修正」，开合不改变草稿。取消勾选会影响已生效的 Token 优化指引时，在该预设**行内文字列**显示 5.7.6 的「保存后，插件将不再为该预设注入轻量模型优化指引。」（保存前说明；判定用生效值，不看草稿；取消勾选的预设虽从 Token 列表消失，这条提示仍留在适用预设组对应行）。
- **帮助与折叠的键盘和视觉。** 问号帮助按 Escape 收起，焦点留在问号上。Token 消耗优化块里的「查看全部指引原文」和每条「原文 ▾」与分组、待答子组同款：箭头加标题，`aria-expanded` 控制箭头方向。预设行和指引条目是“复选框｜文字”两列网格，标签 13px 常规字重，注记在文字列。
- **秒输入（需求 5.2、5.5）。** `askTimeoutMs`、`askExtendMs`、`askAutoExtendMs`、`defaultYieldMs`、`minYieldMs`、`maxYieldMs`、`minWaitMs`、`maxWaitMs` 八个字段的输入框以秒为单位：标签改为「…（秒）」（5.7.5 原文），`format(ms)` 返回秒文本，`parse(text)` 把秒换算成毫秒后交给原有范围校验（最小值、最大值都在毫秒空间比较：`askTimeoutMs` 10000–600000 ms，其余 1–2147483647 ms）。换算用十进制字符串移动小数点三位，不经浮点乘除；输入只接受普通十进制数字（可带小数点，不接受指数记法），解析结果四舍五入到整数毫秒；显示按 5.4 格式保留最多两位小数，低于 0.01 秒的正值显示 5.7.4 的「小于 0.01 秒」／“Less than 0.01 s”备用项，不用精确小数让该项永不出现；换算后的毫秒值再按原有最小值、最大值判定，不合法的输入段标红并禁用保存。`draftNumber` 对这八个字段返回换算后的毫秒数，`CHAIN_PAIRS` 的不等式在毫秒空间比较。存储仍是毫秒：旧配置不改写，显示时按同一规则换算为秒文本；`pollIntervalMs` 保留毫秒单位并移到高级设置。`defaultWaitMs` 不再有编辑位置：从 `FIELDS`、`FIELD_GROUPS`、`SCHEMA_DEFAULTS`、`FIELD_DEFAULTS`、`FIELD_MAX/MIN` 和 `CHAIN_PAIRS` 移除；`lib/config.js` 的 `CHAIN_INEQUALITIES` 与 `lib/budget-limits.js` 同步删除 `minWaitMs ≤ defaultWaitMs ≤ maxWaitMs` 这条链，只保留 `minYieldMs ≤ defaultYieldMs ≤ maxYieldMs`、`minWaitMs ≤ maxWaitMs`、`pollIntervalMs ≤ maxWaitMs`；`defaultWaitMs` 留在 `DEFAULTS`、`LIMITS` 和宿主 schema 中作为旧配置兼容，`descriptions.js` 给 `wait_ms` 示例代入的值改为夹紧到生效 `[minWaitMs, maxWaitMs]` 后的 `defaultWaitMs`（`tool-refresh.test.mjs` 按此核对）。客户端按 `FIELDS` 遍历的循环（标签、读数、默认值、`stillCustom` 行）从此不再处理它；服务端 `stillCustom` 只列本次暂存清除的字段，不会为它查找标签。旧配置里非法的 `defaultWaitMs` 仍作为启动损坏项列出：在修复区以「defaultWaitMs（仅内部兼容）」显示原值，其清除动作走 `unset ['settings','defaultWaitMs']`，可访问名称为「清除自定义值：defaultWaitMs（仅内部兼容）」；不隐藏该项、不阻塞无关保存。读数行「生效：{值}」「待保存：{值}」继续显示秒文本（5.7.4），文本与输入框共用同一个 `format(ms)` 结果，不另做精确换算或两位小数截断；`pollIntervalMs` 仍以毫秒输入，读数沿用 `formatSeconds`。
- **留空与读数。** 文本和数值框留空且没有暂存修改时，说明行末尾注明“此项没有自定义值，留空不会保存修改。”。秒输入的读数只在毫秒值不超过 2147483647 时换算；超出时输入段显示“—”并带非法标记，原因行给出上限。
- **数值读数去复读（本轮抛光）。** `composeHint` 对数值字段（八个秒输入字段、`maxResultChars` 与毫秒输入的 `pollIntervalMs`）在以下条件同时成立时只返回字段说明（`hint.<键>`，无说明则为 `undefined`），不再追加「生效：{值}」：无草稿/未暂存清除或恢复默认、运行快照可核实且未降级、字段本身无错误、当前框内显示文本与生效值的 `format` 文本一致，且字段不是跨单位的 `pollIntervalMs`。有草稿、无法解析、暂存清除/恢复默认、来源变化、值不可核实或降级时仍按现有格式显示「生效：{值} · 待保存：{值}」；`pollIntervalMs` 因毫秒输入与秒读数属跨单位换算，无论是否修改都保留换算行（现有 `formatSeconds` 输出）。字段说明文字本身（5.7.5 的 `hint.*`）不得随读数一起去掉；`maxResultChars` 去复读后仍保留其说明。

- **表单入口。** 同时要求 `ctx.remote.$host.isLoopback === true`、快照 `status === 'ready'`、`writable === true` 和本包保存服务可用。显示和操作入口都检查，发起保存前再核对，不把只读与读取失败混为一谈。回环标识由客户端连接按页面主机名或宿主自有传输确定，提供者 `writable` 不是回环判断（`dsh-client-connection/src/client/index.ts:155–158,275`、`dsh-api-gateway/src/client/index.ts:205–212`、`dsh-api-settings-controller/src/index.ts:101–109`）。
- **服务端。** 保留宿主 Typert Gateway 的调用身份及逐端点权限检查；不增加自建传输、不把客户端传入的可写或回环标志当作授权。宿主 `settings/mutate` 和本包 `async-tools-settings/save` 各按自身端点受控，不能以成功读取推断有写权限。本包入口和实际提交前都核实宿主设置服务在场且 `writable === true`。两版原生设置控制器和 Gateway 未把客户端 `$host.isLoopback` 作为服务端条件；这是设置页入口限制，不是服务端能独立证明调用方网络位置的承诺（`dsh-api-gateway/src/index.ts:777–804`、`dsh-api-settings-controller/src/index.ts:191–217`）。
- **操作和回执。** 复用 `SettingsFormModel` 的字段控件、编辑和撤销。由表单适配层在调用公开动作时记录各字段最后一次明确的操作和原始输入，按字段规格解析，生成同一份用于预览、错误、未保存标记和提交的差集。不用私有 `plan()`，也不能只在 `scope.mutate` 中补项：宿主在格式化后同值时会跳过该项，没有其他操作就根本不会调用 `mutate`（`dsh-client-ui-primitives/src/client/settings-form/form-model.ts:235–245,274–319,331–351,385–388`）。一次保存只由适配层提交这份差集，不另调宿主 `save`。核实回执成功后更新基线、清除已提交的草稿，失败或未确认时留在原处。撤销与离页同时清掉两边对应的暂存记录。
- **同值不一定是未修改。** 合法开关来回切换回原值不产生操作。把显式开启改为与下层相同的关闭值是 `set false`，明确清除才是 `unset`。若原开关非法，即使控件显示为关，用户仍可通过来回切换明确提交 `false`，也可撤销。比较的是原始输入，不是回退值；初次显示、折叠、重读和切换语言都不算编辑。
- **整段损坏。** 例如用户保存了字符串而非对象，没有业务键可供逐个清除。在分组外把 `settings` 作为一个需修复的配置项，用 5.7.4 的对象类型错误、原值或原值不可读说明。确认损坏项属于可编辑的用户覆盖时，在此项旁用现有「清除自定义值」，暂存后用「保存后将移除自定义值」，不另增替换按钮。此操作单独就形成有效草稿，可撤销，也能再明确设置个别字段。保存前预览清除后从下层取得的值和另行设置的值，尤其要标明目标继续是否将开启及其风险。未清除前不因改了无关字段自动覆盖损坏项。按 2.2 读回原层已移除或已重建并核实实际运行值后撤下原错误，开关未确认时仍按上文提示；不把有意重建的业务键当成整段清除失败。只读或损坏不在可编辑的用户层时，指出能核实的实际修复位置，不展示不起作用的清除按钮；跨层限制见 2.2。
- **修复嵌套损坏。** 在同一表单的启动降级提示后、折叠组和预设选择器外，列出 2.2 确认的最小损坏项。保存区的「转到第一个错误」可直接定位该项及其操作。按 5.7.13 的组名、子组名、预设名称和真实 ID 标明归属；目录缺席时只按实际 ID 定位。已关联且可在原控件修正的叶子，定位到原控件而不再设第二个编辑处。未关联时只处理已损坏的持久值，不提供新增选择或普通编辑入口，不要求先关联。服务端 `state` 与 `preview` 只返回平铺的 `info` 字段、`settings` 和 `issues`，不另附顶层 `nestedIssues`；`issues` 已把匹配的嵌套明细（`issueId`、带 `settings` 前缀的路径、来源、可否清除、错误下标）并入对应条目。客户端 `collectNestedIssues` 从 `runtime.issues` 逐条规范化并按 `issueId` 去重重建嵌套条目，只把不能在原控件修正的条目列入修复区。顶层 `guidanceAndTools` 本身非对象时也作为一项损坏项列出：原值照常显示，不因控件已按降级值显示就算修复；按 2.2 只移除该容器，暂存对应 `issueId` 的清除（等价于该字段的 `unset`）；暂存前阻止无关保存，也不接受其下的新选择。
- 每项分行显示原因、「需要修正的原值」或无法读取说明、「生效」或「未知」，再列下标原值和操作。原因按路径形状选用原文：开关叶子用布尔原文，顶部或预设记录的 `mode` 叶子、旧版数组里的非法或重复 ID、未知键用允许值原文列出实际合法值（`mode` 的合法值为 `off, all, perPreset` 或 `off, all, custom`，按路径位置选取），容器用对象类型原文，`guidance` 容器用专用说明（它同时接受对象和旧版列表，不能说成只接受对象），空字符串预设 ID 另有说明。形状都不匹配时直接显示真实原始诊断。服务端的英文原因经本项「查看原因」展开后原样显示，不把短句 ID 说成预设 ID。原值或生效值超过 60 个字符时只显示开头，经按钮查看全文；叶子标量不折叠。整份 `settings` 不是对象时，卡级行和保存区清单的标签用「整份设置」，不用技术键，清除按钮的可访问名称同样是「清除自定义值：整份设置」，原值同样折叠，英文原因同样进「查看原因」。旧数组只给错误项关联「清除自定义值」；合法选择另列，不能让人误以为要清掉该预设的所有选择。
- 清除时只暂存对应 `issueId`，按本项关联「保存后将移除自定义值」、预演后的「待保存」和原有撤销入口。撤销仅恢复该项先前的输入和错误。实际不能清除时显示对应限制及可核实的修复位置，已暂存则按 5.7.4 提供「撤销清除」。保存前就近显示共享范围；配置尚未实际修复前不能用预演替换运行值或撤下原值。

- **保存反馈。** 成功、拒绝和未确认的文字沿用 5.7.4。失败与未确认的说明放在表单尾的红框里，分三段：说明与下一步、「查看原因」展开入口、可核实的修复位置。修复位置行用 5.7.4 的「配置文件：{位置}」作前缀，路径可选取；原始错误码、错误消息和位置键名只在展开区域里原样显示（5.7.1 保留原始诊断）。展开入口是一个共用组件（按钮加 `role="region"`，带 `aria-expanded`、`aria-controls`；没有错误码、消息和位置键名可展示时不出现），预设列表读取失败与单个预设装载失败的「查看详情」同用。`save-failed` 与自动恢复失败的 `conflict` 各接一行有依据的下一步（`saveFailure.notWritten`、`saveFailure.changed`）；其余拒绝码没有实测样本，不补原因。保存条不带失败标签，避免同一句说明上下重复；红框带 `role="status"` 承担播报。
- **预览。** 涉及清除时由服务端只读预演整个差集（2.2），以编辑起点的两个版本和本次草稿标识关联结果；只返回允许展示的来源、值及问题，不返回原始补丁。过期回执丢弃，未确认前不显示猜测的继承值或允许按旧预览提交。保存 RPC 只提交操作和版本，不接受预览作为写入依据。仅数值相同而来源变化时也要显示清除或设置动作。

预设目录按 2.4 读取，降级清单由本包的设置回执提供。回执不再含工具供应状态和操作结果：本包不关闭工具，设置读取、预演和保存都不读取预设作用域或 `compositionInventory()`，`SettingsStateService` 不再接收 `toolStatus`/`toolSupply`/`toolSupplyVersion`。

**按项呈现限制。** 在同一宿主表单中消费 2.2 的结果，不从路径数量、键是否相同或请求失败推断权限。全部文字、选用条件和中英文顺序以需求 5.7.4 为准，按实际生效的 `uiLang` 切换；语言草稿不改变当前提示和剪贴板文字。

- **同一文件有多条匹配记录。** 服务端分开报告会移除其他记录、写入位置不是原位及位置无法核实。已有值仍按真实来源和自定义状态显示。先按单项判断，再随每份草稿重算整次修改；单项可做但合并后会连删时，只标明造成冲突的组合，允许撤销其中一项后重新预演。反过来，单独清除一个键会写错位置、而明确清空所有原键能恰好移除唯一覆盖时，不能因为每个单项都受限就断定合并也不安全。保留能完整执行的已批准整批入口；没有对应操作时交 17.2 处理，不要求用户多删其他键。只因同文件受限时不展示分散保存信息框、另一文件说明或分散求助复制。按 5.7.4 复用实际适用的操作限制、来源、可见位置与配置项、撤销、定位及保存反馈；`multiple`、`position` 仅作内部分类，不替代清除或写入位置的具体原因。另有真实跨文件受限项时，按各自原因呈现。
- 顶部只在 2.2 确认分散且受限时显示一个低强调信息框，位于设置标题后、第一组前。沿用宿主信息图标和次要操作样式。默认显示标题、限制标识、影响和下一步；只有当前值可用时才说明无需立即处理。详情含适用范围、单文件写入原因、按相同范围集中管理的建议及详细步骤入口。按安装件完整版本和界面语言核实目标章节，不能可靠直达时按 5.7.4 给出同版用户参考的查找方法。文档须确有该节，不能链接默认分支或以前版本。限制解除即撤下。
- 保留字段的自定义状态。按可改、可清分别呈现控件；不能清除时用短提示和本项展开按钮替换清除按钮，不能改也不能清才整项只读。可能影响其他方案的说明必须在操作前可见；与清除限制合并，连续同范围项可共用一条明确关联的提示。未受限项保持原样。用稳定字段标识关联标签、说明和操作，展开按钮有含名称的可访问名及 `aria-expanded`、`aria-controls`。聚焦只改变强调样式，不移位或展开。详情紧跟控件，按事实分列来源、写入位置和本项操作。仅对经 Gateway 核准读取位置的调用返回实际路径和配置键；使用 `profileContext.patchPath` 和 `join(profileContext.home, PROFILE_PATCH_FILENAME)` 结合来源核实，不能拿 `settings.documentPath` 代替 HOME，或读编辑器私有属性。权限不明省略路径；长路径可换行选取，不能挤压相邻控件。来源不明用专用提示，不显示分散结论。
- 留空或清除时记下**该项**操作前的草稿和目标来源。后来发现清除受限，保留这次操作但撤下将移除的预告，就近说明并提供单项撤销。撤销只还原先前该项输入、选择和错误；如无先前草稿则重新显示已保存值。宿主只有整表 `discard` 时，用适配层保留的其他操作重建暂存状态，不把清除改写为 `set`。保存区按项列名称、短原因和定位入口。服务端才发现限制时按 2.2 整次不写，区分拒绝和未确认。原版本变化后，重新核实其余草稿的值、来源、写入范围和关联约束；不受影响者可在新版本预览后一起保存，冲突者保留并提示用户核对，不能静默改到另一文件。未确认的旧清除不自动改指新露出的键。
- **轻量模型 Token 消耗优化（需求 5.4.2、5.7.13）。** `GuidanceToolsBlock` 改为 `TokenGuidanceBlock`，字段键仍是 `guidanceAndTools`，组名和可见文案改为「轻量模型 Token 消耗优化」。顶部是三选一分段外观（关闭／全部开启／按预设自定义），自绘 `role="radiogroup"`（见下），不用原生下拉框；每一档是一次 `setLeaf(['settings','guidanceAndTools','mode'], …)`，模式下方常驻说明（省 Token、强模型慎用、参考 `dsh-flash-presets` 及完整版建议，含项目链接）。`perPreset` 的每个预设立行也用同一自绘 `role="radiogroup"`（三个 `role="radio"`），可访问名称为该预设的显示名，方向键与空格切换。`all` 时只显示一句摘要和一个默认收起的「查看全部指引原文（16 条）」，按 `GUIDANCE_IDS` 顺序列出预览语言原文。`perPreset` 时按 `boundPresets` 的草稿（含本页刚勾选尚未保存的预设）逐行列出预设，每行一组三档分段（关闭／全部开启／自选条目 → `presets[id].mode`），没有勾选任何预设时显示 5.7.13 的先到「适用预设」勾选提示；只有 `custom` 的行向下展开 16 条复选框（`presets[id].guidance[短句ID]`），每条右侧一个「原文 ▾」展开预览语言原文。清除入口「清除本组全部自定义设置」沿用 2.2 的 `clearPresets` 批量操作：确认前显示 5.7.13 的说明（本组与所有预设恢复默认关闭），可访问名称含同一范围，未勾选预设也在预览中；服务端连同写入层顶部 `mode` 与旧 `enabled` 一并移除；撤销或恢复这次批量清除时，顶部 `mode`/旧 `enabled` 与被移除的预设记录一并恢复，不能只恢复预设而留下被清掉的模式。顶部模式控件用自绘 `role="radiogroup"`：三个 `role="radio"` 按钮（`aria-checked`、方向键与空格切换），用宿主 `--dsw-alias-*` 选中底纹/边框变量画分段外观，不用原生 `<select>` 或旧式外框；每个按钮是一次 `setLeaf(['settings','guidanceAndTools','mode'], …)`，不生成虚拟面板。预览语言取草稿 `agentLang`（空草稿取生效值），草稿语言与生效语言不同时显示「预览使用的是尚未保存的提示语言」；有未保存修改时常驻「保存后，从原会话 Agent 的下一步起生效」。取消勾选会影响已生效的 Token 优化指引时，按 5.7.6 在该预设旁显示「保存后，插件将不再为该预设注入轻量模型优化指引。」：判断用**生效值**（顶部 `all` 时为全部名单内预设；`perPreset` 时该预设为 `all`，或为 `custom` 且至少一条选中短句），不看草稿，也不按当前工具组合逐句核对（设置页没有每会话每步的工具视图）；取消勾选的预设从列表消失，只保留记录，不产生 `unset`。把顶部模式、各预设模式和各条指引分别登记为字段；按预设 ID 保存草稿、错误、来源、共享提示及撤销记录。字段控件只生成自己的一项操作，切换预设或模式不会把显示中的整组值写回。共同写入 HOME 时在操作前提示影响共享该文件的其他方案，即使当前方案没有同名的另一项也不能省略。核对触屏、键盘、读屏下的暂存、确认和撤销。
- **吸底保存条（需求 5.4、5.7.4）。** 宿主 `SettingsForm` 的页脚只有「保存」且不吸底，也不提供「放弃」（已核实 rc.4 `dsh-client-ui-primitives/src/client/settings-form/SettingsForm.tsx`），所以本包不再把 `P.SettingsForm` 用作表单外壳，改为自己的 `SettingsShell`：保留宿主外壳的三个行为——`available` 为假时只显示 `unavailable` 一行、`writable` 为假时在控件上方显示 `readOnly` 一行（`role="status"`）、卸载时调用一次 `discard`（`useEffect` 清理，与宿主 `discard.current()` 写法相同）；字段控件优先复用宿主共享控件与现有自绘控件（开关、枚举按现行方式，作为宿主外壳内的子控件）。外壳本身不再直接包含保存条；保存条 `.ats-save-bar` 在浏览器可用时经 portal 挂到宿主滚动容器 `[data-plugin-body]` 末尾（见下 SET-02），无 DOM/portal 时回退为外壳末尾的正常流子项；背景取 `--dsw-alias-bg-layer-1`（深浅主题各自核实），上边框用宿主分隔线变量，内边距与宿主页脚一致；只在 `anyDirty` 或有真实校验错误时渲染，干净时不存在。条内从左到右：状态文字（有修改「有未保存的修改」，有错误「请先修正这些设置。」+「转到第一个错误」按钮，两者都有时错误优先，`role="status"`，`aria-live="polite"`）、「离开此页会丢弃未保存的修改。」、`「放弃」`（`actions.discard`，只在有修改时出现）、「保存」（`actions.save`，有真实错误、正在预演或正在保存时禁用；正在保存时文字为「正在保存…」；预演等待中不显示错误文案）。错误清单仍对一对冲突只列左值字段一行（按 `CHAIN_PAIRS` 分左右），字段旁的行内提示不变；「转到第一个错误」沿用现有 `goToFirstError`（展开组与子组、滚动到中心、聚焦）。窄屏时状态文字换行、按钮保持同一行并在条内右对齐。键盘：条内元素按 DOM 顺序进入 Tab 序列，`Escape` 不处理；读屏：状态变化经 `role="status"` 播报一次，保存成功后条消失并在原位留下现有的「已保存」提示（右对齐、13px，`savedNoteVisible` 判定不变）。现有针对宿主页脚的结构选择器 `.ats-settings-form > div:last-child > div:last-child` 随外壳替换一起删除，「已保存」提示的位置由 `SettingsShell` 自己的样式给出。

**保存条贴底与只读不误报（SET-02）。** 真机定位（rc.4 实测）：宿主插件详情页的滚动容器是 `.pageBody`（`data-plugin-body`，rc.1–rc.4 相同），`padding: 0 var(--plugin-page-inset) 48px; overflow-y:auto; display:flex; flex-direction:column; align-items:center`；其下 `.detail[data-plugin-detail]` 是普通子项。Chromium 下滚动容器带 `padding-bottom` 或粘性元素受较小的父块（表单/设置区）约束时，`position: sticky; bottom: 0` 会悬在可见底边上方或随父块滚走后不再贴底：内联在 `.ats-settings-shell` 末尾的保存条在滚过设置区进入宿主「包含的组件/来源信息」后落到文档流中（1440 下停在 y≈259–308 而非视口底，390px 深浅色下甚至 top=-99/bottom=3.5、按钮在视口外）。设计采用**把保存条挂到宿主滚动容器的末尾作为直系子项**：

1. **首选：portal 到 `[data-plugin-body]` 末尾。** 浏览器环境且 `require('react-dom').createPortal` 可用时，`SettingsShell` 创建并复用一个自有槽位 `div[data-ats-save-bar-slot]`，作为当前详情页滚动容器 `[data-plugin-body]` 的最后一个直系子项（滚动容器由 `[data-plugin-detail="dsh-async-tools"]` 向上 `closest('[data-plugin-body]')` 取得；找不到详情或滚动容器、或在测试 mock 无 `react-dom`/无 DOM 环境时不启用），用 `createPortal(barNode, slot)` 渲染 `.ats-save-bar`。槽位使用宿主 `pageBody > *` 已有的 `flex:none; width:100%; max-width:960px` 居中列宽，并设 `.ats-save-bar` 所在槽位 `position:sticky; bottom:0; z-index:2; align-self:center; box-sizing:border-box`。包含块因此是整个 `pageBody` 的滚动内容（覆盖设置区与宿主后续组件/来源信息），滚到任意设置组乃至页面底部时条都贴住可见滚动底边；滚到底时槽位停在详情内容之后（正常流位置），最后一项控件/宿主末节在它上方，不被遮挡。**需要保持的宿主兼容与清理**：槽位只增删本包自有节点，不改宿主节点；用 `MutationObserver` 监听 `[data-plugin-body]` 的 `childList`，若宿主重渲染移除或替换了槽位则重新追加到末尾（并重新核对滚动容器是否仍是同一节点）；仅当保存条应显示时才保留槽位，条不渲染（干净、只读无错误无草稿）时移除槽位，避免留下空直系子项；`SettingsShell` 卸载、路由/详情切换、账本不可用或异常时断开观察器并移除槽位；同一滚动容器只保留一个槽位（多实例时按绑定元素去重/清理旧槽位），异常捕获后回退内联而不抛错。
2. **旧 DOM/测试回退：** 无浏览器 DOM、无 `createPortal`、找不到 `[data-plugin-body]` 或 portal 创建失败时，沿用内联方式把 `.ats-save-bar` 作为 `.ats-settings-content` 之后的最后一个正常流子项；回退形态保留既有测试与 SSR 断言，样式与内容一致，不因环境差异改变可访问名称或行为。
3. **宿主容器底部留白：** 用 `section[data-plugin-panel] div[data-plugin-body]:has([data-plugin-detail="dsh-async-tools"]) { padding-bottom: 0 }` 清零滚动容器底部内边距（依赖 `data-plugin-panel`、`data-plugin-body`、`data-plugin-detail` 定位点；比宿主 `.page > .pageBody` 类选择器特异度高，若实测被覆盖则再加一个 `[data-plugin-body]` 属性或对本条用 `!important`，不依赖样式加载顺序；宿主改名时规则失效但不破坏功能）；用 `[data-plugin-detail="dsh-async-tools"] { padding-bottom: 48px }` 在详情末尾保留页面留白（`.detail` 是 CSS Module 哈希类名，不能作为选择器）。portal 条作为 `pageBody` 最后子项，滚到底时其底边与滚动视口底边对齐（页面底部 padding-bottom 为 0），`[data-plugin-detail]` 的 48px 内边距位于条上方/详情内，不产生条底漏字。删除 `.ats-settings-form` 原 `padding-bottom: 64px`，`.ats-settings-content` 包住设置内容并保留下方间距（内联回退时保存条仍紧跟内容，portal 时内容不因条存在而多出底部空白）。
4. **只读/干净不误报与预览等待不显示错误：** `state.shell.invalid` 目前把 `!state.hostWritable` 计入，导致无修改的只读页也进入「请先修正这些设置」；同时 `state.previewPending`（正在预演/等待预览返回）被算入 `validationInvalid` 与保存条 `invalid`，会在全选/清空等刚改草稿后的 17–20ms 内闪现「请先修正这些设置。」。修正：把只读/不可写与校验错误拆开，且 `previewPending` 不是校验错误：`shell.validationInvalid` 只含真实校验问题（`newLocation`、`restricted`、`blockingKeys`、`corrupt && !clearRoot`、`preview.issues`、字段非法）加保存条的 `pairViolated(state)`/`blocking.length > 0`；`shell.pendingPreview = previewPending` 独立；`shell.invalid`（用于通用保存禁用）包含 `!hostWritable || pendingPreview || validationInvalid`。保存条渲染条件仍为 `anyDirty || shell.validationInvalid || pairViolated || blocking.length > 0`（`previewPending` 单独不渲染条；有草稿时才已渲染）；状态文字只有真实校验错误（`validationInvalid || pairViolated || blocking.length > 0`）才显示「请先修正这些设置。」+「转到第一个错误」，`previewPending` 期间保持「有未保存的修改」（不显示任何错误文案/错误按钮）；「保存」按钮 `disabled` 始终为 `!state.hostWritable || saving || pendingPreview || validationInvalid || pairViolated || blocking.length > 0`（预览未完成时仍禁用，预览返回无错误后恢复可保存，有真实错误时保持禁用）。保存条可保留单独的 `invalid` 显示标志（真实错误）与 `saveDisabled`（含 pendingPreview/只读）或由 `makeSaveBar` 接收 `validationInvalid`、`pendingPreview`、`writable`、`saving` 分别计算。只读且无修改、无真实校验错误时不渲染保存条也不创建槽位；只读确有持久配置校验错误时按 5.4 显示修正说明（保存按钮保持禁用），不伪造可写。只读页存在未保存草稿时保存条可以出现（供查看/放弃），但「保存」按钮始终禁用，「放弃」按现有行为可用。槽位与条保留深/浅色与 390px 样式，按钮始终在条内、条底贴滚动视口底。
5. **真机验证点：** 四版 Windows DSH（至少 rc.1 与 rc.4，其余版核对同一定位点与行为）真实 Chrome 浅/深色、1440px 与 390px：在设置页中段滚动、滚过设置区进入宿主后续分组、以及滚到页面最底部时，保存条底边与滚动视口底边差值 0px（无漏字缝隙），「放弃」「保存」按钮完整在视口内可点；滚到页面底部不遮挡设置最后一项与宿主末尾信息；页面底部时条停在 detail 之后、不覆盖内容；从草稿到保存/放弃/错误定位往返时槽位随条出现/移除，宿主重渲染（切换详情、刷新目录）后条仍可见且只有一个；离开详情页、卸载插件后槽位与观察器清理，不残留空节点；只读页无修改/无真实错误无条，有草稿时保存禁用。
- **复制处理说明。** 仅在已确认分散的受限项详情提供，按钮旁说明用途。点击时用固定业务键查两语名称与配置键，枚举映射已核实的位置类别和限制。涉及动态预设的路径，详情可按权限列实际键，复制只用固定设置标签与可独立核实的静态键；需要用户 ID 才能写出完整键时省略该行。按 5.7.4 依次拼首段、限制及共享影响（各一次）、可核实的键与类别、分析请求、操作边界。最后两段不可删；不能取 DOM 文本、路径、原始诊断、值、草稿、预设 ID 或其他用户文字。
- 仅这次用户动作调用一次 `navigator.clipboard.writeText(text)`。无可用接口或明确拒绝时就近显示失败；超过 3 秒仍未结算则显示未确认，不等待浏览器结束授权提示。两种情况均提供同一份只读、可选取正文，计时结束不等于写入已取消，不自动再写。只有写入成功返回才报成功。用字段、语言、来源版本及本次复制序号隔离迟到结果，不能覆盖另一次操作的反馈或收走手动选择的文字；用本项状态区播报。查看和复制不改表单或会话草稿，也不粘贴、发送或调模型。

#### 13.1.1 本轮设置页修复与界面抛光

**新勾选预设即可设 Token 优化（SET-01）。** 触发：在「适用预设」刚勾选一个此前无保存记录的预设，未保存就在「轻量模型 Token 优化 → 按预设自定义」里为该预设点选「关闭／全部开启／自选条目」或勾选条目。原因：`stageLeaf` 用 `fieldAccess(runtime, path)` 判断 `canSet`，而 `runtime.fields` 由服务端 `fieldInfo` 按已保存的 `boundPresets` 与已有 `presets` 记录生成；新预设的 `presets[id].mode`（路径长 5）不在 `fields` 中，客户端只对路径长 6 的指引叶子提供了 `view.newPreset` 回退（`client.js` `fieldAccess` 现有 `path.length === 6 && view.newPreset`），于是模式点击被 `permission?.canSet !== true` 静默丢弃。修复：`fieldAccess` 对 `['settings','guidanceAndTools','presets',<非空id>,'mode']` 与 `['settings','guidanceAndTools','presets',<非空id>,'guidance',<GUIDANCE_ID>]` 两种叶子在 `fields` 未命中且 `view.newPreset` 存在时都返回 `{ ...view.newPreset, path, custom: false, canUnset: false }`（`canSet`/`setReason`/`writeLayer` 取服务端已算好的新预设写入权限）。服务端 `planEdit`/`fieldInfo` 已允许新预设 ID 的 set 路径并在预演后把它纳入 `fields`，无需改协议。`TokenGuidanceBlock` 继续用草稿 `boundPresets` 生成预设行（含刚勾选未保存项）；一次保存的差集同时包含 `boundPresets` 与该预设的 `mode`/`guidance` 叶子，预演与保存按现有嵌套操作原子写入。核对：新勾选预设→选「自选条目」→勾选条目→一次保存后重新打开，预设记录、模式与条目均持久化；仅勾选不设模式时不生成多余记录。

**「适用预设」对齐与刷新（抛光）。** 删除 `.ats-preset-summary,.ats-preset-draft,.ats-preset-status,.ats-preset-reason{padding-left:calc(var(--ats-check-col) + 8px)}` 这条缩进规则，使说明、当前范围摘要、待保存句和状态行与下方复选框列左缘对齐（列表行内文字列仍保持“复选框｜文字”两列网格的既有对齐）。「刷新」按钮从标题行移到摘要行右侧：该行改为 flex（摘要/说明 `flex:1;min-width:0`，刷新按钮 `flex:none`），按钮使用新增类 `.ats-preset-refresh` 的轻量次级按钮样式（`border:.5px solid var(--dsw-alias-border-l4)`、`border-radius:6px`、`padding:2px 9px`、`font-size:12px`、`background:var(--dsw-alias-bg-layer-2)`、文字 `label-secondary`，hover 用 `interactive-bg-hover`，禁用态 opacity 降低），不再复用无边框纯文本的 `.ats-enum-reset`；加载中禁用，错误态的「重试」同用该次级按钮样式。窄屏下按钮随摘要换行但不挤占复选框列。原型：`.preset-summary-row` / `.btn-refresh-after`。

**Token 分段胶囊与自选条目快捷操作（抛光）。** 顶部模式和每预设模式共用 `TokenModeControl`，样式统一：`.ats-token-modes` 改为 `display:inline-flex; flex-wrap:wrap; align-self:flex-start; width:fit-content; max-width:100%; gap:2px; padding:3px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-3)`（`align-self:flex-start` 解决父级 flex column 把 inline-flex 拉满整卡空槽的问题）；未选中 `.ats-token-mode` 透明底、`label-secondary`；选中 `.ats-token-mode-on` 用 `background:var(--dsw-alias-bg-layer-1); border:.5px solid var(--dsw-alias-border-l3); border-radius:6px; color:var(--dsw-alias-label-primary); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,.08)`；按钮 `padding:3px 10px; font-size:12.5px; min-height:26px; white-space:nowrap`。浅色下槽底（layer-3）与选中项（layer-1）可辨，深色下槽底只包住按钮、不拉满整卡；390px 下允许换行。`custom` 行展开条目列表的头部（或预设行三档控件右侧）增加轻量文字按钮「全选」／「清空」（键 `guidance.selectAll`/`guidance.clearAll`，5.7.13 原文），仅在该预设 `mode === 'custom'` 且未受批量清除/只读限制时显示。点击「全选／清空」用一次同组批量草稿操作完成：在同一个 `edits` 批次里为 16 个 `GUIDANCE_IDS` 写入 `{nested:true, path:[...presets,id,'guidance',gid], op:{op:'set',...}}`（或一个批量 helper 一次写入全部叶子），只调用一次 `requestPreview`/预演提交，不逐项 `stageLeaf` 触发 16 次预览；各叶子仍保留独立草稿与撤销语义（可逐条取消或整组撤销），只影响该预设，不改变 `mode`，不写服务端；无改动或只读时禁用。首次切入「自选条目」保持默认全空（现有 `applyLeaf` 默认 `guidance: {}` 已满足，不预选任何条目）。全选/清空后仍显示现有未保存标记，保存时按现有差集提交；测试核对一次点击只产生一次预览请求与最终保存的 16 条 `set` 操作。

**保存条与只读（SET-02）** 见 13.1 上文；**数值去复读** 见 13.1 上文。

### 13.2 待答面板

本节先说明挂载、权限、断线、提醒、草稿保存与只读记录的归属核对，面板的结构、单题节奏、视觉、倒计时与加时、暂停、反馈和文案见 13.2.1–13.2.10。

**从会话列表发现并按权限读取。** 页面不必先打开每个会话。客户端在 `async-tools-ask` 的同一份 Typert 贡献中登记以下方法。Host 使用模块级共享 `Remote` 标记，参数 `submission` 与客户端 wire 同名；流用 `mode: 'stream'`，Host 方法最后的 `signal` 由载体带外注入，客户端描述符同步声明 `cancellation: {parameter:'signal'}`。不要把 `signal` 编入 JSON。两版 `dsh-api-gateway/src/index.ts:770–835,896–915,977–988`、`src/access.ts:40–80` 先按已校验参数确定资源及端点，再经本次调用专有的 `this.ctx.invocation` 进入方法。

| 端点（前缀 `async-tools-ask/`） | 所需资源及实际用途 |
| --- | --- |
| `discover` | 无会话参数的发现流。Gateway 先判 `global` 上的本端点；服务端在同一调用中对 `global` 和每个 `session` 再判本端点。先订阅再发全量，之后只发经筛选且有变化的会话集合。只含仍在等的会话身份、必要修订及最近截止时刻，不含题目、操作、回答或不可见会话的计数。 |
| `state`、`follow` | 各自授权到一个 `session`。前者取当下待答及可补答快照，后者订阅同一会话，首帧给当前状态，后续只告知该会话的更新，含服务代和单调修订。它们不提供他人的回执、草稿或写权限。 |
| `receipt`、`record` | 各自是独立的会话只读端点。`receipt` 仅核本调用主体、原会话、服务代、操作与批次，返回原操作及整批结局，不带可重发答案；`record` 只查本会话实际结算事件对应的只读记录，不能查待答或补答。 |
| `answer`、`ignore`、`extend`、`autoExtend` | 分别授权提交、主动跳过、会话手动加时、单批自动加时。由服务端根据原题状态判定窗口内或迟到，不能让载荷改换动作。手动加时只查该会话，不接受跨会话批次。自动加时另要求可作答；只读者不能借聚焦加时。 |
| `pause`、`resume` | 分别授权暂停、恢复计时，与 `autoExtend` 同类：会话方法、非流式、要求 `batchId`，受理时批次已结束即拒绝（11.2）。与 `autoExtend` 一样要求本包 `state` 与 `session/state`；分享视图另要求持有本包 `extend` 授权，不另立权限名。 |

除发现流外，均显式使用 `resources: {session: submission => submission.sessionId}`，各方法验证自身载荷并查目标属于该会话，跨会话与不存在同形。绑定回执用调用方 `invocation.peer.principal` 的稳定身份，不用断线即变的连接号或客户端自报值。`remoteAccess.decide` 只供网关；`this.ctx.remoteAccess.allows({kind:'session',id})` 仅回答**本次端点**在该资源上无参数时是否获准，不能用它查另一个动作。每次在 Remote 接收者内现取，缺失调用上下文、调用方、服务或核验依据时拒绝；方法外 `allows` 会返回真。自动加时的可作答前提还需按当前主体 `snapshotFor(principal)` 核对同会话 `answer` 授予；快照不含参数条件，不能代替任何一次写入的网关检查。只查看会话、原生 `userQuestions/answer` 或 `global` 授权均不赋予六个写动作。本包不授予角色，不给模型提供代答入口。对非 owner，发现另核同一主体有该会话的 `session/list` 和本包 `state` 授予；返回题干、回执或执行动作前另核 `session/state` 与本包 `state`；`record` 只给同时可读原始会话事件（`session/events`）的主体。查询其他动作的无参授予用 `snapshotFor` 的本次快照，不把授予快照当作带参数调用的成功证明。只在本包所需具体端点的权限独立满足时响应。两版 Live Share 的 `viewer-access-policy.ts:135–165` 将原生回答列入读取角色，并不自动开放本包动作。

- **流与撤权。** 参照两版 `dsh-client-ui-session-status/src/index.ts:88–119`，为流同时观察本次 `remoteAccess.follow(signal)`；访问改变或观察失败即结束旧代并重新授权。每次发帧前重判资源，异步读取后及修改前也重判本次动作；取消或失去授权立即丢弃待发数据。关闭流时释放观察与 `AbortSignal` 监听，断线后重建而不续用旧队列。按参数细分的权限不能靠无参快照断定，涉及具体参数的读取与写入重新走网关，不以客户端缓存替代。
- **客户端。** 用 `ctx.remoteAccess.whenAccess` 管理发现流，结合宿主可见会话列表与 `ctx.uiSession.whenAccess` 验证对应会话的发现及读取资格，不必先创建会话视图。只凭最新已授权的发现结果发布尚未打开会话的提醒；到最近期限先撤已失去依据的状态，按新结果更新。未获发现权限不列其他会话，仍可按单会话授权打开面板。所属会话用 `useAccess` 分别控制读取、回执、记录、提交、跳过、两种加时和暂停与恢复计时。没有 `follow` 授权不得开流，允许单独 `state` 时可在打开和用户刷新时核对。没有可靠回执核对途径不开放需要它的操作。只读界面不触发任何写调用。
- **失去访问。** 发现权撤销只撤其贡献的提醒；会话或读取权撤销时，终止相应流和请求，撤提醒并清理题目、草稿、归属、回执、页签保存项及内存缓存，断开旧绑定，禁止离场响应重新写入。只撤某项写权立即禁止该动作，不撤销其他人的等待或已确认结果；仍有回执读取权可继续只读核对。普通断线不等于撤权：恢复前不允许用旧状态提交，保留已打开面板内上次可看的内容；断线期间（含宿主重启）标题与正文显示断开状态，不显示缓存题数和读秒，期限显示上次确认的截止时间，提交、跳过、加时、暂停与恢复计时与停止按 11.5 暂不可用；恢复后作废断线前未结束的核对，重新读取并核对在途操作，重连须先重验权限。授权恢复从新基线开始，不重发旧操作。两版 `dsh-api-remote-access/README.zh.md` 的 Host 服务和 Client 部分说明快照与权限变化边界。

**在所属会话作答。** 两版 `dsh-agent-preset/skills/dsh-doc/references/practices.md:21,33–39`、`ui-plugin.md:13` 要求只在获分配的槽内渲染，不读其他组件的 DOM、样式或源码推算位置，不向组件外写入。通过 `ctx.slots.inject` 和 `register` 向会话级列表 `conversation.input.dock` 添加独立条目，`id` 用包名，`order: 30`。使用槽分配的宽度及继承的 `--dsh-composer-side-clearance`、`--dsh-composer-card-max-width` 布局，居中、宽度取可用空间的 100%。以实际左右外沿核对收起、展开、主会话及嵌入会话，不测量或改动宿主控件。

**只在输入框上方显示。** 本包只向这个 dock 注册一次提问面板，排在任务清单和排队消息之后；无题且无待处理回执时撤下。三层结构、头部与底部的固定方式见 13.2.1。应在真实页面检查每个控件和倒计时是否可见、可操作，不能只看样式定义；不以透明覆盖层截取点击。

**回执关闭后的焦点。** 只处理本面板内持有焦点的操作。键盘关闭或 Escape 只关闭当前回执，不触发宿主停止；还有内容时让焦点落到相邻可操作回执或当前面板标题，并滚到可见位置。最后一条关闭且面板随之撤下时，在同一会话绑定仍有效、输入栏可见且未切走焦点的条件下，用槽的 `inputActions.focus()` 回到原会话编辑器（两版 `contract/slots.ts:409–416`、`contract/input.ts:235`、`input/facade.ts:691–692`）。不查询宿主 DOM，不改选区，不把程序恢复焦点算作自动加时。新题、倒计时、回执自动消失和审批切换不得抢走正在编辑的焦点。

**消息编辑与输入法。** 读 `useInput` 的最小状态，草稿非空（含空格）、有附件、命令编辑或发送等非 `plain` 阶段均按用户在处理消息。桌面输入框的自动聚焦不等于正在编辑。`InputState` 没有输入法组合状态（两版 `contract/input.ts:319–338`）。在客户端 `apply` 的 `ctx.effect` 内对 `document` 安装一组只读、捕获阶段的被动监听，可信 `compositionstart` 与 `compositionend` 只置位和清除页内组合标志，`beforeinput` 的 `isComposing` 可补足迟挂载时的信号；组合结束的本次输入事件处理完前仍按编辑中。卸载移除监听。只用此标志阻止自动展开；切勿把它当作该题的组合状态。监听器不读取事件目标、输入内容、宿主 DOM 或键值，不推定所属会话，不改变事件传播或默认行为，也不由此判定一次作答或加时。宿主编辑与本包输入都可能触发此标志。

- 题目到达、更新、读秒和审批状态变化只更新本包组件；保持槽条目、标题、每道题和多行编辑器的键稳定。不得通过重新挂载、调用 `inputActions`、读写选区、聚焦后再还原光标等方式干预消息编辑。保持宿主 Enter 配置、输入法选字和原生排队动作；不监听会话快捷键来代答或审批。用户选择排队发送仍由宿主入队一次，留到下一轮，不当作插话、授权或对当前提问的处理（需求 2.1.2）。反向也一样：面板操作不发送、清空或改写会话消息。
- 每道题的自定义编辑器独立跟踪组合期，保留输入原文、选中状态和换行。`Enter` 换行或确认候选，不提交。在本包提交控件的指针按下或键盘动作开始时就记住该题是否在组合中；组合中只禁用提交与按 5.7.7 提示，直至最终输入落定再校验，拒绝同一手势因失焦产生的后续点击；「跳过」仍是独立操作，不受答案有效性或组合期限制（需求 4.2.4）。下一次明确操作才可提交。仅在本包作答区按 13.2.4 识别主动聚焦或编辑，页面组合标志不授权、也不屏蔽用户实际发起的答题加时。

**同页签恢复。** `askRecord` 按会话保存三类独立信息：开合与已见批次、操作及分项结论、题目草稿与选择。`askRecord` 从仍在跟踪的操作中排除结局为 `returned` 的项，不凭单题已受理或 `complete` 删除待核对信息。`askStoredDrafts` 优先保存尚未恢复的草稿集合，否则保存当前集合。`sessionStorage` 使用附录 A 的键；服务端 `ask-remote.js` 按 owner 或分享身份生成主体标记，恢复前核实本次实际权限、主体、会话及题目所属代。不能将不同分享访问者混为一人。首帧前不得用空集合覆盖已有记录。

- `pending`、单题已受理但整批未返回、`unknown`、部分加时未明及未处理的失败，都保留核对键、动作、原时间、受理与送达状态、已阅标志及必要批次范围。即使没有题卡，未阅故障仍有面板入口和可辨认的动作。已阅只关闭提示，不清除仍需防重复的依据；后来取得不同的可靠结论可更新提示。换代时旧操作保留原代、按原动作说明未确认；不把旧操作绑定到新题，不阻塞无关新批。
- 草稿每次编辑同步写入，不等回执。保留范围为当前题及失败或未确认操作关联的题；同页签重连、服务重新接入和刷新后，获准时可核对原草稿和选择。换代后不能确定原题仍有效时只读，不自动提交，不依据草稿反推已发送的载荷。保留主动收起状态，恢复不自动展开。撤权、主体改变或明确停用、卸载时按 11.5 及本节权限规则清理；不能将短暂断流、会话视图卸载当成卸载插件。按题释放：收到该操作的 `returned` 后，只有当前草稿仍与操作时的 `actionDraft` 一致才自动清除；提交之后编辑的内容不是这份回执确认的内容。已脱离题卡的草稿另有主动删除操作。到期可补答、失败或未确认的题、单题已受理但整批尚未返回的题，均保留草稿和选择。不能从题卡消失或同批其他题成功推断本题已完成。题干不另存，原操作仍用时间和动作定位。
- 存储不足时先保核对键，草稿留在内存，按需求 5.7.7 提示刷新风险，不改变本次操作结果。最小核对键也无法保存时才在发送前停止，明确请求未发出。不得用写入草稿成功代替回执。

**开合与提醒按新题决定一次。**

1. 以已授权的会话快照确认新题，同一批合并一次。主会话按 `useSessionRetainInfo(sessionId, s => s?.retainedBy.mainView)`、会话打开状态与页面是否可见判断；嵌入会话以其自己的槽绑定承接交互，不把当前主会话的状态套给嵌入项。只给正在查看的会话主动播报 5.7.7 的新增数量，用独立的礼貌播报区，不读题干或倒计时。同一会话有多个视图时只播一次。其他会话只发布会话项提醒；进入后从标题查看，不切换会话或补播。
2. 每批第一次确认到达时记录已提示和当时是否允许自动展开。发现流先到时就按该会话的新修订暂记阻止展开的条件，详情读回时按题目身份去重；两次之间发生编辑、切换会话或用户主动收起时，同样不展开。只有当前会话的用户空闲、没有手动收起、没有编辑、答题、补答或其他交互才自动展开，不聚焦。这里的空闲不是 Agent 停止运行。其他交互通过 `useSessionStatus` 的非本包 `pendingInteraction`、本包活跃作答及操作状态判断。写消息或处理其他交互时只更新醒目的紧凑标题和提醒，面板本来打开就保持原题、输入与滚动位置；新批排在后面，不切题。失焦、暂停输入、结束组合、发送、收回审批卡或倒计时变化均不重新做这次决定。
3. 切换、刷新和重连按已见身份恢复，不能把新挂载当成新题。首次进入已有问题的会话只恢复标题与用户选择；重连前后始终在看的会话可以按上条处理确实新增的题。读失败不报缓存计数，不新开卡、不清草稿；恢复读取只清读取故障，不清未解决的操作。确认无题且无待处理故障时撤入口及本包提醒，只有原本打开的面板可短暂显示收尾空态。
4. 从等待转为可补答只处理一次：该批默认收起；正在作答的题保留原编辑器、焦点、选择和草稿，原地改为补答，不移动到另一棵组件树。另有等待中或正在编辑的题，面板保持原状；只剩默认收起项时保留可展开标题。主动展开补答后按批次记住，不因审批、刷新或新任务再收起。补答和待答各计正数，不把跳过、已提交和未确认的操作算作新增题。
5. 标题收起时也显示剩余时间或暂停状态，取哪一批按 13.2.4。期限不齐时不猜最早值，用 5.7.7 的上次确认或未确认提示。读秒不重复播报，成功加时或恢复计时只改读数。

**原生提醒与并存。** 本包使用 `uiSession.registerPendingInteraction(() => -1)` 建独立域，每个会话至多发布一个不可变提醒 `{key, sessionId, kind: 'question', questions: []}`，按发布实例辨认归属。`questions` 是交给原生卡片处理的题目，固定为空，不是插件待答数；不附题目、答题接口或审批意图。两版 `dsh-cua/src/client/ApplicationApproval.tsx:12–16` 都先读取 `questions.length`，空数组使选择器正常跳过，只有前三个字段会抛错。提醒不是原生 `PendingQuestion` 实例，不触发原生题卡（`dsh-client-ui-user-questions/src/client/index.ts:384–388`），本包不注册 `conversation.composer`。仅在确认有仍在等待的题时发布；确认到期、仅可补答、失去读取依据或权限时用该实例的释放函数撤下，不撤别人的提醒。卸载委托只清本域的提醒，不代答、不重发请求。`dsh-client-ui-workspace/src/client/tree.ts:390–396` 和 `rows/Rows.tsx:320–341` 按种类显示原生状态。两版都只选优先级最高的交互，同值后注册者胜出；原生审批 0、普通提问 1、计划评审 2 均先于本包，原生之间仍由宿主选择。

**原生 `timed` 行仍有自己的按钮。** 原生行按 `userQuestions.active` 判断能否回答，不认识接管归属。等待中的接管题可出现原生回答按钮，但没有原生卡可供 `reveal`，此时只切换工具详情，不会打开本包面板或提交答案。原生行能完整配对并打开只读回看时，宿主仍会以 `kind: 'question'`、优先级 1 发布回看卡；会话列表可能再次显示「待回答」，即使本包已无待答题。回看卡同样会占用输入区，按下文处理。该状态不是待答证据，不能重建本包提醒、计时或作答入口，也不能压下原生回看卡。两版依据：`ask-question-row.tsx:218–242,272–275,320–331`、`QuestionToolRow.tsx:40`、`dsh-client-ui-user-questions/src/client/index.ts:117–126,165–191,373–388`。影响见 17.2 L-11。

**审批仍由原处理方处理。** 两版 `ConversationContent.tsx:190–203` 以 `overlay: true` 呈现 `conversation.composer`。根据 `dsh-client-ui-slots/src/client/index.ts:279–286`，原生卡获选时宿主用 `display:none` 暂时隐藏后备输入栏和 dock，原组件不卸载。本包不竞争该槽，不把提问转到聊天区或浮窗，不新增输入框。审批插件原来保留输入框时，继续保留编辑、排队与本包作答功能。非本包交互优先只决定提醒和自动展开，不是隐藏整个面板或停用输入框的条件；不读取审批内容，不依赖特定审批插件。

暂时隐藏只改变可见性，不作答、不取消、不触发加时。订阅、计时、草稿、选择、主动开合和未确认操作由原会话模型继续管理。处理审批期间到达的题只更新提醒；正编辑的补答不强制收起。恢复时按实际期限和服务端最新快照更新，核对未确认动作再开放相应入口，不重发或自动展开。原生普通问题、计划评审及只读回看占用输入区时也由宿主负责隐藏和恢复。实际会话绑定换代时解绑旧视图，失效响应不得写入新会话；插件卸载时释放流、回执核对、浏览器监听、计时器与本包提醒。

**保留草稿时停止本轮。** 两版 `stop-shortcut.ts:46–51` 只要存在任何 `pendingInteraction` 就不处理连续两次 Esc，本包提醒也在内。`InputBar.tsx:379–386,552–569` 在运行中草稿非空或带附件时可把主按钮改为发送；发送过程中才另外提供停止。不能依靠双 Esc、清空草稿或发送草稿来停止。无待答提醒后，宿主按原规则恢复快捷键。

仅当该会话的有效 `pendingInteraction` 正是本包发布的实例、确有仍在等待的题、根会话仍在运行、有 `session/cancel` 权限且原生停止入口不可用时，才在紧凑标题旁补充 5.7.7 的「停止当前回合」。两版默认输入栏在草稿去空白后非空或有附件、`phase !== 'sending'` 且没有 `ctx.conversation.blocks.storeFor(sessionId)` 给出的阻止原因时没有停止按钮。空草稿、发送中、已有原生停止或仅有补答时不补。不得因审批暂时隐藏 dock 另建入口。

首次点击只在本包区域展开 5.7.7 的完整后果说明，确认按钮与该说明关联；再明确点击「停止当前回合」才执行。保留打开说明时的原会话绑定和 `ctx.uiConversation.binding(binding).openTurn`，执行前重核轮次、运行状态、权限、提醒及等待批次；已变更就撤下旧确认，不停止后来的回合。使用 `ctx.sessions.scope(sessionId).conversation.cancel()`，与原生停止调用相同（`dsh-client-ui-conversation/src/client/service.ts:61–65,553–577`）。不改键位、不拦截 Esc，不发送或清空消息草稿、附件及排队消息，不停止后台作业。拒绝由宿主 `promptError` 呈现，不自动重试。请求被接受不等于回合已停，按真实轮次结局和 11.5 的整批送达依据更新；不影响已经到期的补答。

**按原调用展示只读记录（需求 4.1、4.2、5.7.8）。** 两版 `dsh-client-ui-tool/src/client/tool/toolviews/ask-question-row.tsx:123–173,316–331` 和 `dsh-client-ui-user-questions/src/client/question-reply.ts:180–203` 都要求题数与回答数相等才逐题展示。`tool.call.toolview` 的键只有工具名，替换会影响所有会话，不能对未接管调用逐次委托原视图；`conversation.chat.node` 的 `tool-call` 键还拥有整个调用树。本包不覆盖这两个键、不取私有组件、不在原生行插入内容，不向结果塞 `meta`（`pipeline.ts:704–719` 对成功结果按工具声明重建）。

1. **使用宿主已有事件。** 不新增 Session 事件类型，未知类型可能导致会话重开失败，也不用实验包专用的 `appendPluginRecord`。11.2 的独立通知使用可扩展的 `MessageSourceMap`；除正文外，在本包 `source` 上附版本、初次结算标记、批次、调用种类、根与实际调用 ID、逐题 ID、`answered/skipped/expired` 和各题已选序号。不得把补答或草稿混入。`agent.inject` 将该消息作为单项 `inserted` 写入 `agent/inbox/spliced`（`dsh-agent-loop/src/inbox.ts:299–315`）。此事件可证明状态来源，不证明送达。完整且无需消歧的正常作答不增加消息，归属按下文核对。原生 `ask-question-row.tsx:138–145` 和 `QuestionReplyView.tsx:38–44` 都把预设选择与自定义文本合并显示，不能据此区分选中 A 和自定义填写 A。
2. **一个结果事件对应一个节点。** 用 `uiConversation.events.register` 注册非独占的 Chat 定义。将当前页成功的追加型 `tool/result` 和名称为 `ask_user_question` 的成功 `tool/ptc-dispatch` 作为可查询候选，按序号分批向原会话查归属；只有核实后才登记各自独立的 `start`。`askRecordCandidate` 允许只有一个文本块的直调成功结果进入核对，不要求预览能解析成答案。归属未核实前 `match` 不返回节点，避免改变其他工具的原生分组。取当前绑定中 `种类 + 结果事件 seq` 作 `id`；另由下文的授权查询确认归属。`match(event)` 只能看当前事件，PTC 结果也没有开始序号，不能把开始、入队与结果按相同的 `callId` 或 `subCallId` 折到一个 Context。新旧步骤即使调用 ID、题号和正文完全相同也会保留两条记录。模型消息、重新入队、后续取消和补答不修改这些节点；分页只增补当前页出现的结果，不因上一页没有开始事件就猜配或丢失。
3. **原调用旁直接显示真实计数。** 使用 `conversation.chat.node` 独立键和原步骤的 `location`，按宿主 `question-reply.ts:246–251` 以 `groupTree: 'turn'` 让记录位于过程详情之外。以本次结算为记录身份。`anchorSeq` 取本次结果序号，沿用宿主的工具回答位置；直调核实它对应的 `sourceEventSeqs`，PTC 在原程序同一步按子结果顺序列出，不放入需展开的子调用区。并发时另核实际位置与归属，不能凭同属一轮就认定记录出现在原调用旁。保留原始题号、题干和提问时间，便于同一步多批提问时核对。按 5.7.8 显示「提问记录：共 {总题数} 题，已答 {已答题数} 题」，是否生成这张卡按 13.2.9；总数取原题数，已答数只计有真实答案的题，多选或合选自定义也只算一题。原生行可能显示 `1/1` 或 `0/0` 时紧邻标题显示原生摘要只统计收到答案的说明。既不能要求展开详情或父程序才知道总数，也不能把下一步通知当作记录。记录卡与待答面板用同一翻译函数：显式 zh、en 读本包字典，auto 跟随宿主语言。原生工具行的步骤文字与原生摘要跟随宿主语言，本包不改写。
4. **按题分列。** 记录生成时（13.2.9 判定需要显示），可选项、选中项和原样自定义回答分别呈现；同一题选 A 又自填 A 分列两处。按真实序号与说明区分同名项，原生回看可能多勾选时在该题实际答案旁显示 5.7.8 的核对说明。主动跳过和到期未答分别显示对应状态，不能用未选中的选项或空自定义答案占位。标签随 `uiLang`，同文答案不转成状态，补答不改过去。记录没有消息角色、定位或提交动作，不写入模型；无工具行的请求不冒用其他记录。分别检验原生行、本包记录、13.4 的通知和模型输入。

**按实际执行核对接管归属。** 同一份 `{answers}` 可来自原生流程或其他提供方，不能靠工具名、当前设置、题干或答案形状判定接管。给所有完整结果增加通用视图会改变未接管题的展示；为标记归属多发一条通知又会重复答案。两版基础组合均提供 `ctx.storageDomain`（`dsh-base/cordis.patch.yml:189–204`）。用它为所有能证实的接管结算保存无正文索引，不改变模型输入、答题权或期限。

- **绑定开始。** 在 `session/event` 只处理新到的相关事件。直调按会话实例、`turn/step` 和 `tool/call.seq` 区分，保存本次 `callId`；PTC 另以实际根调用开始 `seq` 和本次 `tool/ptc-dispatch-start.seq` 区分，核对 `rootCallId/parentCallId/subCallId`。在 `tools/execute` 绑定当前唯一未配对的开始、Agent 和执行 `token`，嵌套执行核对 `parent.token`；父调用也需登记，不把根的 `token` 当子调用。无开始、同一在途范围存在歧义或无法确认父调用时不配对，不取最近一条顶替。记录只在本次接管成立后才有资格展示。
- **绑定结果。** `tools/result` 按原 `token` 核验最终结算。需要通知时在 `source` 另附实际开始 `seq`，记录本次消息 ID 和首次 `agent/inbox/spliced.seq`；仅有消息不能代替工具结果。直调只接收 `sourceEventSeqs` 对应本次开始、同轮同一步同调用的追加型结果。PTC 只接受仍在同一实际根执行区间、子调用身份和原参数匹配且唯一的结算，不能按完成顺序配对。`ptc.ts:587–625` 允许异步写入预览；核对真实内容和已冻结结果，不能从 spill 定位符、截短的 JSON 或计数推断答案。执行归属或事件无法配对时保留原生显示，记录缺口。已确认归属而仅缺答案全文时按下文处理。失败、取消和未知结果均不发布正常记录。结算即清本次配对状态；根执行结束、轮次结束或主体销毁时释放对应未配对项，不让后续步骤继承。
- **长答与转存。** 两版 `dsh-spill-policy/src/index.ts:91–156` 可把直调结果的 `content` 换成预览；纯文字 PTC 先给程序完整值，再异步限制 `tools/ptc-dispatch-log`。`dsh-tools/src/pipeline.ts:622–661,723–737` 保留成功结算的规范 `value`，而 `batch.ts:252–265` 和 `ptc.ts:603–623` 的持久事件只保存展示内容及已有元数据。`ask-execution.js` 在 `tools/result` 核对执行身份、成功状态及 `value` 与本批冻结答案是否一致。`ask-records.js` 用此值核对题目和答案，另核实际事件的展示内容。仍须等唯一匹配的直调结果或 PTC 日志实际写入，原始事件摘要使用真实的预览事件，不能把内存答案伪装成落盘事件。
- **读取与边界。** 展示内容与规范值不同，可能是截短，也可能是保护性过滤。此时只在事件索引中增加 `incomplete: { total, answered }`，不另存规范值供回读，即使原 Session 仍存活也一样。授权查询从原事件核对题目、题数和已答数；若有可核实的初次通知，另核各题状态和选中序号。无通知时，只有已答数等于总数才将各题列为已答，不能据此推断选中了哪一项或自定义文字是什么。按需求 5.7.8 显示记录不完整提示，保留其他可核实的状态；缺原文不表示未答或未送达。
- **尚无通用回读接口。** `dsh-spill/src/index.ts:8–12,45–55` 的 `spillStore` 只有 `saveText`，`dsh-spill-policy/src/notice.ts:39–46` 的提示识别不认证来源。禁止从通知、预览或日志解析路径读文件、推算私有目录、另存持久答案、修改转存策略或追加到模型消息。只有预览且没有同权限完整记录时，当前会话及重开后都无法据此取得全文；须由宿主提供按原会话授权和原记录生命周期读取规范值的接口，或另有获准办法。不能把原调用成功、部分记录或内存展示当成跨重启恢复。
- **写什么。** 按需注入 `storageDomain`，插件宿主行单独持有一个域句柄，开关关闭或预设解绑后仍能读取历史。用 `defineDomain` 建 `dsh_async_tools_ask`，版本 1，`layout: 'per-record'`，表 `owners` 用 `domainTable` 配合 `zod` 校验。键为版本、会话 ID、创建时间、结果种类与结果 `seq` 的定序 JSON 数组的 SHA-256 小写十六进制。每个键仅存会话身份、实际根开始、提问开始、必要的首次入队、结果的各自序号及事件校验摘要；原文不全时另存已核题数和已答数，按可选字段兼容现有标记，读写按相同字段和稳定键序计算。不存正文、选项、草稿、过期题列表或令牌。单记录布局不为每次回答重写全部历史。
- **怎样读。** 组件在 `record` 获准时合并同一页的结果序号发起查询。服务端从实际会话身份和结果序号查标记，按 `readEvents(seq, seq + 1)` 核对原始事件、顺序、类型和摘要，不采信客户端自报的题目或配对。无活动会话时用 `ctx.sessionData.open(id,{mode:'read',signal})` 的只读快照，不启动 Agent、不取得写权；同页复用一次读取。只对已确认归属的项返回呈现所需事实。题号须唯一，结果中有且仅有已答题，选中序号反查的原标签逐项一致。没有入队标记时，只有完整真实作答且每个已选标签都能唯一反查才返回完整记录；已证实归属而缺全文的按上文显示可核实部分；有未答或同名消歧需求时须核实本包来源、批次及本次开始序号，不能靠文本推断。无标记的旧记录、分叉继承内容不推定接管。换代、撤权或会话切换丢弃旧响应。接管归属未确认时 `match` 返回 `null`，不得出现空标题、改变原生分组、折叠或未接管题展示。
- **写入竞争与恢复。** 服务端在结果事件的同步观察阶段登记本代内存标记，随后异步 `put` 并捕获失败。客户端按结果节点读取；服务端先等本次域打开及会话事件发布完成再答复。已有 `follow` 授权的会话另可在更新后复核，重连后按当前页重新查询，不轮询。写成功后由存储域提供查询，对应的临时内存索引项释放。停用、卸载或服务换代时停止新增，等已登记写入结束后 `close()`；重开会话、重启或重装后按同一域和原会话重新核实，不恢复计时或补答。域缺席、读写失败或进程在持久化前退出时，仅本代仍有可靠归属的记录可以展示；无依据保留原生展示，登记受影响宿主和记录缺口，不补投消息或误报用户操作失败。
- **清理。** 标记随原会话历史保留，不随解绑、普通归档、24 小时补答清扫或卸载删除。域打开后按会话分批清理，按 `ctx.sessionPersistence.stat` 核对身份；仅对已确认原会话不存在或已被另一创建时间取代，且 `ctx.sessions.get` 无同一活跃实例、无在途写入的旧标记调用 `deleteMany`。只处理本域已读快照中的旧键；服务缺席、换代、无法确认、查询失败时不删。会话存在但两端事件未持久化的孤立标记不用于展示；下次核对相应会话时，仅在确证两端不再匹配且无在途写入后删除。

#### 13.2.1 三层固定结构

面板仍是 `conversation.input.dock` 里唯一的 `dsh-async-tools` 条目（`apply` 内 8853 的注册不变），`.ats-ask-dock` 负责让面板左右外沿与下方输入框一致（不变）。展开态固定为三层：

```
section.ats-ask-panel[data-open]
├ .ats-ask-head                          固定头部，flex:none
│  ├ button.ats-ask-title[aria-expanded]  收起态：整条标题按钮（可访问名称「展开提问面板」）
│  │                                      展开态：静态标题「提问」，不可聚焦
│  ├ .ats-ask-summary                     「{题数} 题待回答」；「还剩 {时间}」/「最早一批还剩 {时间}」/
│  │                                      「已暂停 · 等待回答」；可补答入口；离线与读取失败说明（现有）
│  ├ .ats-ask-extend                      手动加时，可见「+3 分钟」，可访问名称「延长等待」
│  ├ .ats-ask-pause                       「暂停」或「恢复计时」
│  ├ AskStop                              「停止当前回合」，条件与说明不变
│  └ .ats-ask-collapse                    「收起提问面板」，仅展开态
├ .ats-ask-headrows                      会话级手动动作回执行（加时、暂停/恢复的确认与故障）；展开与收起态都渲染
├ .ats-ask-toastrow                      自动加时轻提示，flex:none，只在有提示时占一行
├ .ats-ask-body[hidden]                   中部单题滚动区，flex:1 1 auto；min-height:0；overflow-y:auto
│  ├ 全局说明行（断线、恢复、存储失败、读取失败、暂时无法提交、限时程序提示）
│  ├ 当前题的回执行（faultNodes）
│  ├ section.ats-ask-q                    当前这一题：题干、题型语境、选项、内联自定义输入、原因行
│  ├ 原题已离场的回执行、未提交的答题草稿（现有）
└ .ats-ask-foot                          固定底部操作栏，flex:none，仅展开且有当前题时渲染
   ├ .ats-ask-pager                       多题时：.ats-ask-pagebtn「上一题，第 {n} 题」· .ats-ask-progress「1 / N」· .ats-ask-pagebtn「下一题，第 {n} 题」
   ├ .ats-ask-skip                        「跳过」
   └ .ats-ask-submit                      「下一题」或「提交」
```

- 收起态：只渲染头部（标题按钮、摘要、剩余时间或暂停状态、加时、暂停/恢复）与会话级 `.ats-ask-headrows` 回执行，`max-height:none`，正文与底部不渲染。切换会话、刷新或重连不撤销收起选择（现有）。收起态点加时或暂停/恢复失败时，回执行仍渲染在头部的 `.ats-ask-headrows`，不依赖正文；现有测试对会话级加时回执行的断言保留并扩展到暂停/恢复。
- 头部与底部 `flex:none`，正文是唯一的滚动容器：题目再长、视口再矮（390px 窄屏或手机键盘弹出），头部和底部都在卡片内可见。卡片 `max-height:min(60dvh,520px)`、`overflow:hidden`、`display:flex; flex-direction:column`。不再让整个面板滚动。
- 底部一行不换行：`flex-wrap:nowrap`，进度文字可收缩，按钮 `white-space:nowrap`。390px 下 pager（约 100px）加「跳过」「下一题」（各约 70px）加间距仍在一行内。
- 回执行（提交、跳过、加时、暂停的确认与故障）分两类位置：会话级手动动作（加时、暂停/恢复）的确认与故障进头部 `.ats-ask-headrows`，展开态与收起态都可见；提交、跳过的逐题结果仍在所属题下方，原题离场时归到正文顶部。它们不进入底部，也不改变按钮尺寸或位置（4.2.5）。
- 删除「下方还有 {题数} 题」提示、`askMoreBelow()` 及其测量与 `ResizeObserver`：题位由 pager 承担。

#### 13.2.2 单题节奏与草稿

**显示集合与游标。** `shown` 沿用现行定义（等待题加已展开的可补答题），顺序按帧顺序：批次到达顺序，题号顺序。新增会话状态 `s.cursor`（当前题的 `askKey`），随 `saveAsk` 写入 `sessionStorage`（可缺省），刷新、重连、切换会话后保留。当前题离开集合时移到下一题，没有则移到上一题，集合为空时清空；游标移到另一题或当前题离开集合时，清 `s.editing`、`attempted` 等按题临时标记，不让它们影响其他题的占用判断与自动展开。`N = shown.length`；`N === 1` 不渲染 pager。

**草稿与跳过。** `s.drafts` 每题 `{ selected, custom, draft, skipped }`，`skipped` 为新增，`askSavedDrafts` 把缺省视为 `false`。切题、收起、刷新都从草稿恢复选择、自定义选中位与文字；不预选任何选项，包括带「推荐」后缀的项（与官方在活动卡上预选推荐项不同，按需求 4.2.1）。**任何作答编辑（点选预设项、输入或修改非空白自定义文字、切换多选的自定义选中位）都立即清除该题的 `skipped`**；跳过只保留用于返回查看与改答的选择、文字和显示，不阻止用户返回改答。再次点「跳过」重新标为跳过（已标跳过时保持）；提交时**只看 `skipped` 是否为真**：为真发 `ignore`，为假发 `answer`（作答载荷由当时的选择与有效自定义决定）。不存在「跳过又作答」同时成立、却按跳过发送的状态。

**单选。** 点选预设项沿用现行 reducer：替换选择、清自定义选中位，并清 `skipped`。之后若本题不是本批在 `shown` 里的最后一题，`cursor` 移到本批下一题；是本批末题则停留，底部主按钮变「提交」。自动切题只响应指针点击（`event.detail > 0`）；键盘激活（`detail === 0`）不切题，键盘用户按「下一题」。切题不移动焦点、不触碰会话输入框；进度文字 `aria-live="polite"` 播报题位变化。

**多选与自定义。** 点选切换；在自定义输入框输入非空白文字选中自定义项（单选同时清预设，多选保留预设，现行 `customOn` 语义）；这些编辑同样清除 `skipped`（见草稿规则）。经「下一题」推进；末题主按钮为「提交」。

**跳过。** 「跳过」把当前题标为 `skipped`（保留选择与文字供返回查看与改答，提交时发送 `ignore`）；跳过不是开关，按钮不设 `aria-pressed`，也不提供「取消跳过」的按压态——返回该题后作任何作答编辑才会清除跳过。因保留旧选择高亮可能让人以为提交的是答案，已跳过的题在原因行上方显示一条轻量状态 `ask.skipDraft`「已跳过这道题，提交后发送。」（逐字），任何作答编辑清除跳过后消失。非末题移到本批下一题；末题按 13.2.11 的「跳过并提交」规则处理。

**提交。** 底部主按钮为「提交」时只处理当前题所属批次：本批每道仍在等待的题都必须有作答或跳过草稿（`askDraftValid`：`skipped` 为真或存在有效作答即有效，不能把已跳过当成「还没选」），否则不发送，移到本批第一道未处理的题并显示该题的原因行（引导色）。满足时对每道题并行发送一个操作：作答发 `answer`（载荷同现行：选中序号加选中且有效的自定义原文；`skipped` 已由任何作答编辑清除），跳过发 `ignore`。在途期间底部与 pager 按现行在途锁锁定（`aria-disabled`、`data-locked="waiting"`，不用原生禁用，焦点留在按钮上）。某题被拒时该题仍在集合中、草稿保留、回执行给出原因；再按「提交」只发送仍在等待且有草稿的题。全部受理后题项离开集合，回执行按题显示「回答已提交。」或「已跳过这道题。」（逐字，替换现行 `ask.submitted`、`ask.skipped`）；服务端按 4.1 提前结算本批。

**只有一道题时。** `N === 1`：底部只有「跳过」与「提交」，提交即发送这一题的操作。

**可补答题。** 按 13.2.11：主按钮「补答此题」只发送当前题的有效作答；「跳过此题」只发送当前题的 `ignore`；均不触碰同批其他题及其草稿。

**多批并存。** pager 跨批次移动；自动切题、「下一题」、「提交」只作用于当前题所属批次；提交完一批后 `cursor` 移到下一批第一道 `shown` 题。头部倒计时与「暂停／恢复计时」跟随当前题的批次（13.2.5）。

**键盘。** 自定义输入框内 Enter 换行，不推进、不提交（需求 4.2.2、5.7.7 保留；与官方 Enter 推进不同）。输入法组合期只禁用提交；「跳过」仍可独立使用，不受答案有效性或组合期限制（需求 4.2.4）。`AskItem` 把当前题是否处于组合期上报 `AskPanel`，面板在底部按钮的指针按下或键盘动作开始时读取该值并据此禁用提交（跳过不读此值）；`AskItem` 现有手势组合位复查保留，提交按钮移到面板后不能依赖题内按钮状态。Tab 顺序：头部控件、选项、自定义输入、原因行、pager、「跳过」、主按钮。

#### 13.2.3 视觉：与官方 0.3.0 保持一致

参照 `dsh-client-ui-user-questions/src/client/QuestionComposer.module.css`（rc.4，四个 RC 的 0.3.0 主题变量同名）。本包不能直接引用该模块的类名（CSS Module 哈希），按下列变量与数值在 `ASK_CSS` 内实现；宿主变量在四个 RC 中是否齐全由实现者核实（16.2 V-ASK-V1），缺席处用 `var(--x, 回退值)` 回退到现行 `--dsw-alias-*` 变量。

| 部位 | 现行 | 改为（参照官方类） |
| --- | --- | --- |
| 卡片 `.ats-ask-panel` | `.5px` 边框、`bg-layer-3`、12px 圆角、整体滚动 | 无边框；`background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-3))`；`box-shadow: var(--dsw-elevation-panel, none)`；`border-radius: var(--dsw-radius-xl, 12px)`；`max-height:min(60dvh,520px)`；`overflow:hidden`（`.card`） |
| 头部 `.ats-ask-head` | `.ats-ask-headrow`，可换行 | `display:flex; align-items:center; gap:8px; flex:none; flex-wrap:wrap; padding:12px 16px 0 20px`；`≤720px` 时 `10px 12px 0 18px`，标题 15px（`.header`、`.title`） |
| 选项行 `.ats-ask-opt` | 24px 最小高、6px 8px 内边距、单选圆点 `.ats-ask-mark` | `min-height:40px; padding:8px 12px 8px 8px; gap:8px; border:.5px solid transparent; border-radius: var(--dsw-radius-md, 8px); background:transparent; transition: background-color 120ms ease, border-color 120ms ease`（`.optionRow`、`.option`；减少动态效果时无过渡） |
| 选中底纹 | `color-mix(brand 21%, bg)` 加品牌色边框 | `background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l2)`（`.optionSelected`）；悬停同底纹（`.optionRowInteractive:hover`） |
| 序号徽章 `.ats-ask-num` | `.ats-ask-mark` 空心圆或方框 | `flex:0 0 20px; width/height:20px; margin-top:2px; display:grid; place-items:center; border-radius: var(--dsw-radius-xs, 4px); background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); font-size:12px; font-weight:500; line-height:18px`（`.number`）。多选同样用序号徽章，与本包记录和通知的题内序号一致；单选与多选选中后徽章都以 `--dsw-alias-label-primary` 填充、数字取 `--dsw-alias-label-primary-foreground`（`.checkboxChecked` 的配色，需求 4.2.3 要求醒目的单选/勾选标记；官方单选另以行底纹与边框表达选中，这里两种标记叠加） |
| 「推荐」标签 `.ats-ask-badge` | 无 | `padding:0 4px; border-radius: var(--dsw-radius-xs); background: var(--dsw-specific-sidebar-nav-item-active-accent, var(--dsw-alias-button-info-fill)); color: var(--dsw-alias-button-info-fill); font-size:11px; line-height:18px; font-weight:600`（`.badge`） |
| 选项文字 | 13px | 标签 14px/24px、字重 500；说明 13px/20px、`--dsw-alias-label-tertiary`，完整显示不截断（官方截到两行并给展开按钮，本包正文可滚动，不隐藏文字） |
| 内联自定义行 `.ats-ask-customrow` | `.ats-ask-custom`：复选按钮一行、三行文本框另起一行 | 与选项行同款外框与内边距；左侧同 20px 徽章位（单选留空、多选为可切换的徽章），右侧文本框 `flex:1`；`:focus-within`、`[data-selected='true']` 显示选中底纹与边框（`.customRow`、`.customInline`） |
| 无预设题 `.ats-ask-customblock` | 同上 | 独立外框：`margin:0 12px; min-height:64px; padding:8px 12px; border:.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-module-platform)`；聚焦边框 `--dsw-alias-state-business-primary`（`.customBlock`） |
| 文本框 `.ats-ask-input` | 16px 基础档、细指针 13px；`rows=3` | 字号规则原样保留（触屏与窄屏 ≥16px，防止 iOS 聚焦放大）；`rows=3`、`min-height:72px`（需求 4.2.2 要求初始可见至少两至三行；官方用 `rows=1` 自动增高，此处按需求取三行）、`max-height:144px`，按内容增高（`scrollHeight`），超出后框内滚动；占位色 `--dsw-alias-label-caption`（`.fieldInput`、`.fieldMirror`） |
| 底部 `.ats-ask-foot` | 每题一行 `.ats-ask-row` | `display:flex; align-items:center; justify-content:space-between; gap:12px; flex:none; flex-wrap:nowrap; margin-top:12px; padding:0 24px 0 19px`（`.footer`，pager 在左、操作组在右）；`≤720px` 时 `align-items:flex-end; padding:0 10px`；pager 24px 图标按钮、进度 14px/24px 字重 500（`.pager`、`.progress`、`.iconButton`） |
| 按钮 | 「提交」实心、「跳过」描边，44px | 不变：主按钮（下一题/提交）与「跳过」同排同高 44px；禁用态样式规则不变 |

保留的类：`.ats-ask-dock`、`.ats-ask-panel`、`.ats-ask-title`、`.ats-ask-summary`、`.ats-ask-extend`、`.ats-ask-note`、`.ats-ask-dismiss`、`.ats-ask-wait`、`.ats-ask-label`、`.ats-ask-left`（只用于可补答与结算中的状态行）、`.ats-ask-expired`、`.ats-ask-late`、`.ats-ask-transcript`、`.ats-ask-latenote`、`.ats-ask-reason`、`.ats-ask-input`、`.ats-ask-optbody`、`.ats-ask-optlabel`、`.ats-ask-optdesc`、`.ats-ask-sr`、`.ats-ask-hintslot`、`.ats-ask-reserve`、`.ats-ask-slotbody`、`.ats-ask-howto`、`.ats-ask-failed`、`.ats-ask-submit`、`.ats-ask-skip`。

新增的类：`.ats-ask-head`、`.ats-ask-collapse`、`.ats-ask-pause`（与 `.ats-ask-extend` 同款外观与锁态）、`.ats-ask-toastrow`、`.ats-ask-foot`、`.ats-ask-pager`、`.ats-ask-pagebtn`、`.ats-ask-progress`、`.ats-ask-num`、`.ats-ask-badge`、`.ats-ask-customrow`、`.ats-ask-customblock`、`.ats-ask-egg`。

**顶栏收起按钮右对齐（本轮第 4 处界面抛光）。** 展开态头部 `.ats-ask-head` 是 `flex-wrap:wrap`，`.ats-ask-collapse` 加 `margin-left:auto; flex:none`（必要时 `align-self:center`），宽屏下靠右对齐到头部右缘；窄屏换行时仍由 `margin-left:auto` 靠右，不挤占标题/倒计时/加时按钮。收起态不渲染该按钮。390px 与桌面、浅/深色下核对实际位置（按钮右缘与面板右内边距对齐、不溢出、不遮挡其他头部控件）。

删除的类与代码：`.ats-ask-headrow`（更名）、`.ats-ask-row`、`.ats-ask-mark`、`.ats-ask-optctl`、`.ats-ask-custom`、`.ats-ask-q + .ats-ask-q` 题间分隔、`.ats-ask-morebelow`、`askMoreBelow()`、`AskPanel` 内 `moreBelow`/`measureBelow` 及对应 `ResizeObserver`。

**「推荐」标签。** 选项标签以 `(recommended)`、`（recommended）`、`(推荐)`、`（推荐）` 结尾时（与官方 `parseRecommendedLabel` 同一正则），显示去掉后缀的标签并紧跟浅蓝「推荐」徽章；只改显示，提交给模型的仍是服务端 `q.options[i].label` 原文，不改协议、不改标签。

**内联自定义入口。** 有预设选项时，选项列表底部紧跟一行内联自定义输入；没有预设选项时正文只有 `.ats-ask-customblock` 文本框。**所有题型**在自定义输入框左侧都有一个可点击的选择开关 `.ats-ask-customtoggle`：未选中显示编辑图标（内联 SVG 铅笔，`aria-hidden`），选中显示「✓」，不使用空白灰方块；按钮的可访问名称包含「自定义回答」，并带 `aria-pressed`/`aria-checked`（单选按 radio、多选与纯文本按 checkbox）与 `aria-controls` 指向输入框。点击开关只切换自定义选中位：取消选中时保留已输入草稿文字，不清空；再次点击开关、点击输入框或输入非空白文字会重新选中。清空输入框（去首尾空白为空）时自动取消自定义选中，不恢复旧预设选择；仅聚焦/恢复草稿/刷新展示不改变选中位。单选点选预设项取消自定义选中（现有 reducer），多选预设与自定义互不影响。占位文案不变：未选中且为空「输入你的答案」／`ask.customEntry`，选中后为空「输入回答」／`ask.customPlaceholder`。

#### 13.2.4 倒计时与加时

**读数格式。** `formatCountdown(ms, t)` 对非有限值（`undefined`/`NaN`/`Infinity`）返回空串，避免全暂停或空集合时显示异常读数；`ms <= 0` 返回空串；`s = max(1, ceil(ms/1000))`；`s < 60` 显示「{秒} 秒」（如「45 秒」），否则显示「{分} 分 {两位秒} 秒」（如「2 分 05 秒」），秒两位补零（需求 8.2「整数秒或 m 分 ss 秒」）；英文分别为「{s}s」（如「45s」）与「{m}m {ss}s」（如「2m 05s」）（13.2.10）。不再调用 `formatSeconds`（设置页读数仍用它）。向上取整保证最后一秒显示「还剩 1 秒」而不是「0 秒」。读数元素 `font-variant-numeric: tabular-nums`，不显示小数；`AskPanel` 的重绘定时器安排在下一个整秒边界触发，每秒最多重绘一次。

**显示位置。** 展开态头部显示当前题所属批次的剩余时间；收起态显示最早到期的运行批次（多批时用「最早一批还剩 {时间}」）；所有等待批次都暂停时显示「已暂停 · 等待回答」。离线或读取失败时沿用「上次确认的截止时间：{截止时间}」（现有）。限时程序提示（`ask.timedProgram`）按批次在正文第一行提示一次（现有条件：所显示批次 `timedProgram` 且在线、非 stale）。

**手动加时按钮。** 可见文字「+3 分钟」这类短标签（按生效 `askExtendMs` 换算：整分钟用「+{分} 分钟」，否则用「+{秒} 秒」；取自 `ask.scope` 设置快照），可访问名称「延长等待」（逐字）。行为与逐批反馈不变（4.3、11.2）；已暂停批次回执 `excluded`，不显示行。点击时若会话内没有**未暂停**的等待批次（例如全部暂停），按钮按 `data-locked="paused"` 不发送，避免把「没有可以加时的问题」与暂停状态混在一起显示；该锁定态的按钮用 `aria-describedby` 指向头部「已暂停 · 等待回答」状态；任一运行批次存在时仍按点击时刻的全会话集合加时。

**自动加时的触发（4.3）。** 当前批次第一次出现以下任一**可信**事件时触发一次：`focusin` 落在当前题作答区内（选项、自定义输入；不含回执行与原因行）、点选选项、自定义输入框的聚焦、输入、粘贴、输入法组合开始。程序派发的事件（`isTrusted === false`）、`view.restoreFocus` 等程序恢复焦点、草稿恢复、阅读提醒、自动展开、收起都不触发。发送条件：批次仍等待、未 `autoExtended`、`s.automatic` 没有该批、未 `manualExtended`、未 `pauseClicked`、未 `paused`、有 `autoExtend` 权限、在线且非 stale。校准流程不变（首帧校准服务端时钟；到期或换代取消未发送的动作）。

**轻提示。** `autoExtend` 回执行 `extended` 时，头部下方 `.ats-ask-toastrow` 显示「已为你自动延长 {时间}」（逐字；`{时间}` 由行内 `amount` 经 `formatDuration` 换算），`role="status"`，4 秒后淡出（`prefers-reduced-motion` 下到时直接消失）。同批只出现一次。回执 `excluded`、`empty`、`rejected` 既不显示提示也不显示故障行：这些是预期情况（已手动加时、已暂停、批次已结束）。手动加时的逐批回执行照旧。

`formatDuration(ms, t)`：用于加时按钮短标签与轻提示时长——整分钟显示「{分} 分钟」／`{m} min`（如「+3 分钟」「已为你自动延长 3 分钟」），否则显示整数秒「{秒} 秒」／`{s}s`；倒计时仍用 `formatCountdown`（m 分 ss 秒），不另造时长句式。

#### 13.2.5 暂停与恢复（客户端）

- **按钮。** 头部 `.ats-ask-pause`，与加时按钮同款。目标批次是头部倒计时所示的那一批：展开态为当前题的批次；收起态为最早到期的运行批次，全部暂停时为第一暂停批次。目标批次 `paused` 时显示「恢复计时」，否则「暂停」（逐字）。只对 `phase` 为等待的批次渲染；可补答题没有可暂停的期限。
- **启用条件。** 有 `pause`/`resume` 与 `receipt` 权限、在线、非 stale、没有在途手动操作（`askManualPending`，与加时共用会话级锁）。离线时与加时同样 `data-locked="offline"`，不用原生禁用，焦点留在按钮上。
- **点击。** `issue(s, 'pause' | 'resume', item)` 生成 `operationId`、登记为手动操作，按 11.2 的提交体发送；不等时钟校准。回执行 `paused` 时头部立即显示「已暂停 · 等待回答」；`resumed` 时按行内 `expiresAt` 恢复读数。随后帧到达时以帧为准。
- **反馈。** 确认成功不另加行，头部状态就是反馈。`rejected`（批次已不再等待）显示「未能暂停计时。」或「未能恢复计时。」并可「关闭」；`uncertain`、`unknown` 或超时显示「暂时无法确认是否已暂停计时。」或「暂时无法确认是否已恢复计时。」加「正在核对结果。」；确认未发出显示「暂停请求未发出。」或「恢复计时请求未发出。」加可重试句（13.2.10）。这些行渲染在头部 `.ats-ask-headrows`，收起态同样可见，不依赖正文。断线期间保持未确认，恢复后只读核对，不重发（11.5）。
- **显示。** 暂停批次所在题区没有额外标记，头部已说明。多批时其他批次照常倒计时，收起态标题按 13.2.4 取最早运行批次；当前题批次暂停而另有运行批次时，头部暂停状态只表示当前题批次，收起态仍显示运行批次的最早期限，不让用户误以为全会话都停了。会话列表的「待回答」提醒保留：暂停批次仍在等待；`syncReminders`、`remaining`、`lastDeadline` 与限时程序提示的批次选择都只把 `askDeadline` 有限且未过的运行批次计入最早期限，暂停批次不进任何 `Math.min`，也不作为「上次确认的截止时间」；`discover` 行 `expiresAt: null` 按「无期限」处理，到期定时器只按运行批次计算。
- **与自动加时。** 点过「暂停」的批次不再自动加时，恢复后也一样（11.2）。
- **底线。** 聚焦、点选、输入、切题、收起、断线都不会自动暂停；暂停只有这一个入口（需求 4.3、8.2）。

#### 13.2.6 趣味彩蛋

自定义草稿与 `Skipped by the user` 完全相等（不去空白、不改大小写）时，在输入框下方 `.ats-ask-egg` 显示需求 5.7.7 的彩蛋行（逐字）；文字一变即消失。不改变有效性、不改变提交内容、不进入服务端、不做协议转义或鉴别，也不加测试替身（需求 9.1）。

#### 13.2.7 反馈、故障与焦点

本节前文的回执关闭焦点、组合期、同页签恢复与 11.2 的操作确认规则不变：回执行按动作与结果分档（5.7.7 表），`aria-describedby` 关联、`Escape` 关闭最后一条回执行后焦点回编辑器、`AskStop` 的事前说明与两段式确认、断线时 `data-locked` 而非原生禁用、读取失败时不凭缓存提交。位置：会话级手动动作（加时、暂停/恢复）的回执行在头部 `.ats-ask-headrows`，两种状态都可见；提交、跳过的逐题回执行在正文内所属题下方，原题离场时归正文顶部；全局说明行在正文顶部，倒计时在头部。`AskItem` 的尝试位（`attempted`）与组合位改由 `AskPanel` 持有并传入：指针按在禁用的主按钮上才置位，原因行据此转错误色；提交手势开始时组合位由题上报的当前值决定，跳过手势不读组合位。

#### 13.2.8 文件级改动清单

以下按 `client.js` 的常量、函数与组件名定位现行代码，行号随改动漂移，不作为契约。

**`client.js`**

- `ASK_REMOTE.descriptors`：方法列表加入 `pause`、`resume`。
- `askWriteActions`/`askIsBatchOp`/`askWaiting`/`askDeadline` 常量与函数：`askWriteActions` 加入两个动作；`askIsExtension` 改为 `askIsBatchOp`（`extend`、`autoExtend`、`pause`、`resume`），原调用处一并改名；`askWaiting` 保留等待语义（`item.phase !== 'expired' && item.phase !== 'settling'`，`paused` 也算等待），另新增 `askDeadline(item, frame)`：`paused` 返回 `Infinity`，否则返回 `item.expiresAt`。
- `createAskModel`：
  - `apply()`：题项合并 `paused`、`remainingMs`、`manualExtended`、`pauseClicked`。
  - `syncReminders()`：所有「最早期限、剩余时间、到期定时器」只对 `askDeadline` 有限且不早于当前服务端时间的**运行**批次计算；暂停批次既不参与 `Math.min`，也不进入到期回调。`discover` 行 `expiresAt === null` 的组装在 discovery row 处，不在 `syncReminders()` 本体；`arm()` 对 `paused` 批次直接返回、不排定时器，同样进本文件清单。没有运行中的等待批次（含全部暂停、一暂停一运行但运行批次已过原期限尚未结算）时 `until = Infinity`，不设到期定时器；一暂停一运行的混合状态只按运行批次安排一次定时器，不得用暂停批次的过去期限触发 1ms 重绘。
  - `issue()`：`pause`/`resume` 按加时类动作处理，要求 `askPath('pause')`/`askPath('resume')` 与 `receipt` 权限，不走校准等待，直接发送；`autoExtend` 的跳过条件加入 `item.manualExtended`、`item.pauseClicked`、`item.paused`。
  - `receive()`：动作集合与行状态集合加入 `paused`、`resumed`；`paused` 行要求 `remainingMs`，`resumed` 行要求 `expiresAt` 与 `revision`；`extended` 行可带 `amount`。客户端把 `row.revision` 写回 `item.revision`，`apply()` 合并时对 `paused`/`remainingMs`/`expiresAt` 按修订保护：修订更旧的帧不得把已暂停翻回运行、也不得把已恢复翻回暂停。
  - `askFeedback()`：按 13.2.5 生成暂停/恢复行；`autoExtend` 受理不生成行，改写 `s.toast = { text, until }`。
  - `askSaved`/`askRecord`/`askSavedDrafts`：草稿条目增加 `skipped`，记录增加 `cursor`，缺省兼容。
  - `askManualPending`、`askRetryKey`：覆盖两个新动作。
- `AskPanel`：按 13.2.1 重排为 head/toastrow/body/foot；`s.cursor` 管理；pager、跳过、下一题/提交与并行提交逻辑（13.2.2）；暂停按钮与目标批次选择（13.2.5）；读数与标题（13.2.4）；删除 `moreBelow` 相关代码；`formatCountdown`、`formatDuration` 新函数（放在 `formatSeconds` 旁）。
- `AskItem`：删除 `.ats-ask-row`、两个动作按钮、`deadlineNode` 中的运行态读数（保留结算中与可补答两态）；新增 `onFocusin` 自动加时触发、`.ats-ask-num`、`.ats-ask-badge`、`.ats-ask-customrow`/`.ats-ask-customblock`、`.ats-ask-egg`；`attempted` 改为 props；`askDraftValid(item, draft)` 抽成纯函数供面板与题共用。
- `ASK_CSS`：按 13.2.3 替换与增删。
- `DICTIONARIES`（zh/en）：按 13.2.9、13.2.10 更新键值。
- `askRecordCandidate`/`installAskRecords`/`AskRecordView`：`buildViewNode` 按 13.2.9 判定。
- `module.exports`：移除 `askMoreBelow`，加入测试需要的 `formatCountdown`、`askDraftValid`。

**`lib/ask-takeover.js`**：`check`、`arm`（暂停时不设计时器）、`state`、`discover`、`seal`、`publish`（`history` 初始字段加 `paused: false`、`manual: false`、`pauseClicked: false`）。

**`lib/ask-operations.js`**：`operate()` 白名单与 `batchId` 要求；新增 `toggle()`；`extend()` 对暂停批次 `excluded`、成功行写 `history.manual = true` 并带 `amount`；`autoExtend` 对 `manual`/`pauseClicked` 目标 `excluded`。

**`lib/ask-remote.js`**：`markers` 加入 `pause`、`resume`；`authorize()` 的分享视图条件；`AskTakeoverService.pause/resume`。

**`lib/ask-notices.js`**：为 ASK-03 的 `ask-status` 消息增加结构化 `source.records`（每题题干/选项/状态/已选/自定义/同名标记；不改 `content[0].text` 与 `entries`/`questions`/`text` 的模型侧内容）；其余初次状态、补答、提醒的正文与时序不变。**`lib/ask-records.js`**：不改；`lib/host.js`、`lib/ask-execution.js`：不改。

#### 13.2.9 只读提问记录的显示判定

只读记录的存储、归属核对与清理见本节「按原调用展示只读记录」与「按实际执行核对接管归属」各段；是否在原调用旁生成记录节点按本节判定，不再常显。

- **判定在客户端哪一层。** `installAskRecords` 注册的节点定义（本节「按原调用展示只读记录」第 2 条），在 `record` 查询获准、`entry.row` 已核实后，`buildViewNode` 先算 `clean`；`clean` 为真时返回 `null`：不生成节点，也不拆分原生分组。服务端不判定，存储标记（`owners`）与 `record` 查询照旧，重连或重开会话后仍可核实。
- **数据来源。** 现有 `row` 足够，不新增字段：`row.incomplete`；`row.questions[].state`（`answered`、`skipped`、`expired`）；`row.questions[].selected` 与 `options[].label/description`（同名判定）；`custom`。同名判定沿用 `AskRecordView` 现行规则：某选中项的标签与另一**未选中**项的标签相同而说明不同。服务端 `ask-notices.js` 的 `ambiguous()` 在两项都选中时也发消歧通知，那是给模型的说明，不影响用户是否需要这张卡。
- **判定式。** `clean = !row.incomplete && row.questions.length > 0 && row.questions.every(q => q.state === 'answered') && !row.questions.some(ambiguous)`。
- **四种补充来源。** 跳过 → `skipped`；到期未答 → `expired`；迟到补答 → 原批次含 `expired` 题，记录照旧显示（补答通知另列，13.4；补答不改过去）；同名消歧 → `ambiguous`。
- **原生侧为何可以不重复。** 宿主 `question-reply.ts` 的 `answeredQuestionDefinition` 只在工具结果是 JSON、`answers.length === questions.length` 且不是 `pending` 时生成回复气泡（`resultReply`，`question-reply.ts:180–203`），气泡按题列出题干与答案值；有跳过或到期时本包只返回已答的题，原生改显通用工具行，此时本包记录是用户能看到逐题状态的唯一位置，与需求 4.1「补充显示」一致。
- **不误删真实记录。** 只影响渲染：`AskRecordView` 不变；「提问记录不完整」「每道题的实际结果如下（已回答、已跳过或已超时）。」两句按 5.7.8 修订后的原文随卡片显示；无可核实记录（`row` 缺席）时维持现状（不生成节点，原生行单独显示），这是既有缺口（17.2），不因本改动改变。

#### 13.2.10 文案

需求 5.7.7、5.7.8 表内已有的键直接逐字替换：`ask.ignore`「跳过」/「Skip」；`ask.skipAndSubmit`「跳过并提交」/「Skip & submit」；`ask.skipThis`「跳过此题」/「Skip this」；`ask.answerThis`「补答此题」/「Answer this」；`ask.next`「下一题」/「Next」（新增键）；`ask.skipDraft`「已跳过这道题，提交后发送。」/「Skipped; it will be sent when you submit.」（新增键）；`ask.answer`「提交」/「Submit」沿用为等待窗口末题主按钮文字与回执行动作名；`ask.submitted`「回答已提交。」/「Answer submitted.」；`ask.skipped`「已跳过这道题。」/「Question skipped.」；`ask.cancelled` 按 5.7.7 整批取消句；`ask.extend`「延长等待」/「Extend wait」（可访问名称）；`ask.pause`「暂停」/「Pause」、`ask.resume`「恢复计时」/「Resume」、`ask.paused`「已暂停 · 等待回答」/「Paused · waiting for answer」；`ask.autoExtended`「已为你自动延长 {时间}」/「Wait extended by {时间}」；`ask.recommended`「推荐」/「Recommended」；`ask.customEntry`「输入你的答案」/「Type your answer」（入口占位），`ask.customPlaceholder`「输入回答」/「Enter your answer」；`ask.egg` 彩蛋行改用中文直角引号「Skipped by the user」、英文弯引号 “Skipped by the user”，不露源码反引号（5.7.7 原文）；设置页偶发「您」统一为「你」；`reuseMaterial` 英文为 `the current decision`（需求 5.7.13/相关英文原文）。`ask.ignoreRejected`、`ask.retry.ignore`、`ask.notSent.ignore`、`ask.ignoreFailed` 与加时各键按 5.7.7 表，动作名统一为「跳过」「延长等待」。`ask.record.*` 按修订后的 5.7.8：标题「提问结果：共 {总题数} 题，已答 {已答题数} 题」／“Question results: {已答题数} of {总题数} answered”；`ask.record.summary` 改为「每道题的实际结果如下（已回答、已跳过或已超时）。」／“Here is the outcome for each question (answered, skipped, or timed out).”；`ask.record.skipped`「已跳过」／“Skipped”；`ask.record.expired`「已超时（未作答）」／“Timed out (no answer)”；`ask.transcriptSkipped` 同「已跳过」、`ask.transcriptExpired` 同「已超时（未作答）」，删除「用户选择不答」「未作答（等待已结束）」「DSH 摘要只统计收到的答案……」等旧句；补答/补答后不答标题沿用 5.7.8 的「收到补答 · 问题 {题号}」／“Late answer · Question {题号}”、“用户选择不答 · 问题 {题号}”／“Skipped after time ran out · Question {题号}”。

需求表中没有、已核准的键：

| 键 | 中文 | English |
| --- | --- | --- |
| `ask.prev` | 上一题 | Previous |
| `ask.pager.prev` / `ask.pager.next` | 上一题，第 {题号} 题；下一题，第 {题号} 题（分页按钮的可访问名） | Previous, question {题号}; Next, question {题号} |
| `ask.countdown.seconds` / `.minutes` | {秒} 秒；{分} 分 {两位秒} 秒 | {s}s；{m}m {ss}s |
| `ask.pauseRejected` / `ask.resumeRejected` | 未能暂停计时。；未能恢复计时。 | Couldn’t pause the timer.; Couldn’t resume the timer. |
| `ask.pauseFailed` / `ask.resumeFailed` | 暂时无法确认是否已暂停计时。；暂时无法确认是否已恢复计时。 | Couldn’t confirm whether the timer was paused.; Couldn’t confirm whether the timer resumed. |
| `ask.notSent.pause` / `ask.notSent.resume` | 暂停请求未发出。；恢复计时请求未发出。 | The request to pause wasn’t sent.; The request to resume wasn’t sent. |
| `ask.retry.pause` / `ask.retry.resume` | 可以再次点击「暂停」。；可以再次点击「恢复计时」。 | You can try pausing again.; You can try resuming again. |

倒计时读数配 `tabular-nums`，不显示小数；`{时间}` 在轻提示与回执行里经 `formatDuration` 换算（整分钟「3 分钟」、否则整数秒「45 秒」），倒计时经 `formatCountdown` 换算（`ask.countdown.*`），按钮短标签按需求 5.7.7 的示例（如「+3 分钟」）；不另造时长文案。

#### 13.2.11 本轮返修：跳过并提交、逐题补答、自定义开关与干净收起（ASK-01A/01B、ASK-03）

**判定数据。** `AskPanel` 以当前帧的 `shown` 为准：`batchItems = shown` 中与当前题同 `batchId`、`phase !== 'settling'` 且未被已受理操作覆盖的题；`previous = batchItems` 中位于当前题之前、排除当前题的项；`lastInBatch` 仍按 `batchItems` 中当前题是否为最后一项。每题草稿统一用 `askDraftValid`（见下）判断。等待窗口指 `current.phase === 'open'`；补答期指 `current.phase === 'expired'`（`settling` 仍不可提交/跳过）。

**末题「跳过并提交」（ASK-01A，等待窗口）。** `skipLabel = current.phase === 'expired' ? t('ask.skipThis') : current.phase === 'open' && lastInBatch && previous.length > 0 && previous.every(item => askDraftValid(item, draftOf(item))) ? t('ask.skipAndSubmit') : t('ask.ignore')`；中文「跳过并提交」/英文 `Skip & submit`，否则「跳过」/`Skip`。`previous.every(askDraftValid)` 包含已标为跳过的前题（`skipped` 视为有效草稿，与 4.2 及问题描述「已有有效答案或已标为跳过」一致）；只有 1 题（`previous.length === 0`）或前题存在漏填/空白自定义（`askDraftValid` 为假）时显示「跳过」。点击行为：等待窗口内先 `ask.actions.skip(s, current)` 把当前题标为 `skipped`（保留草稿）；若有下一题则移游标；否则（末题）检查 `previous` 中第一道 `askDraftValid` 为假的题——存在则只把当前题标为跳过并 `moveCursor` 到该漏填题、显示其尝试原因，不发送任何操作；不存在（单题或前题全部有效）才调用 `submitBatch()` 整批提交（前题有效草稿按答案/跳过发送，当前题按 `ignore` 发送）。漏填前题补完后返回末题，按钮按上述条件变为「跳过并提交」（末题仍保持已跳过草稿，点击后提交整批）。等待窗口内非末题点「跳过」仍只标跳过并前进，不发请求。

**补答期逐题独立处理（ASK-01A）。** `current.phase === 'expired'` 时：底部主按钮固定显示「补答此题」/`Answer this`，跳过按钮显示「跳过此题」/`Skip this`（不再显示「提交」「跳过」）；主按钮只提交当前题的有效作答，其禁用条件使用独立的 `answerDraftValid(draft) = draft.skipped !== true && (selected.length > 0 || (draft.custom === true && typeof draft.draft === 'string' && draft.draft.trim() !== ''))`（**不能**使用会把 `skipped` 判为有效的 `askDraftValid`；补答期已标跳过的草稿不算作答，需编辑清除跳过或改点跳过），满足时调用 `ask.actions.answer(current, …)` 生成仅含当前题的 `answer` 请求；跳过按钮直接调用 `ask.actions.ignore(current)` 发送仅含当前题的 `ignore` 请求，不先写 `skipped` 草稿、不调用 `submitBatch`、不读取或发送同批其他题的草稿。任一操作受理后该题从 `shown` 离开，游标按现有规则移到下一道可补答题；其余题及草稿保持原状，等待用户逐题决定。补答期不因 `lastInBatch` 或前题草稿改变按钮文案与请求范围。

**多选空白自定义校验与自定义开关（ASK-01B）。** `askDraftValid(item, draft)` 改为：`draft.skipped === true` 返回真；否则若 `draft.custom === true`，仅当 `typeof draft.draft === 'string' && draft.draft.trim() !== ''` 才有效（即使 `selected.length > 0`，多选题同时勾选普通项与空白自定义项也判无效）；否则返回 `selected.length > 0`。`AskItem` 内部 `valid` 用同一规则（删除与 `askDraftValid` 不一致的独立判断或改为调用同一函数），底部「下一题／提交」据此禁用；纯文本题未选中自定义但有文字时无效，并显示「要提交这段文字，请选中「自定义回答」。」。`AskItem` 所有题型（单选、多选、纯文本）在自定义输入框左侧渲染同一个可点击开关 `.ats-ask-customtoggle`（见 13.2.3）：未选显示编辑图标、选中显示「✓」；点击切换 `customOn`/`customOff` 并保留 `draft` 文字；`onChange` 中 `value.trim() === ''` 时若当前已选中则 dispatch `customOff`（不恢复预设项），非空白输入时 `customOn`；点击输入框 `onClick` 仍 `customOn`，`onFocus`/草稿恢复/刷新不改变选中位；单选点预设项沿用 reducer 清自定义，多选保留自定义。任何作答编辑（含开关切换）清除 `skipped` 并写回草稿。提交载荷只带选中预设序号与选中且非空的自定义原文；服务端 `validate` 规则不变。

**草稿有效性即时同步（ASK-01B 候选修）。** 现状 `actions.noteDraft` 更新 `s.drafts` 后只在 `storageFailed` 变化时 `notify()`，`AskPanel` 的 `currentDraft`/`currentValid`/`submitDisabled` 停在旧快照，导致多选已勾预设后点空白自定义开关时本地 `AskItem` 已禁用而父级按钮最长约 900ms 才禁用（点击处理会重校验不误发，但视觉与可访问状态短暂错误）。修正：给 `noteDraft` 的草稿定义面板可见投影签名 `{ selected 排序/去重后的序号集合, custom, skipped, nonEmpty: draft.trim() !== '' }`（`draft` 文字只在空与非空之间变化才影响本题/前题有效性与跳过提交标签；具体文字内容由 `AskItem` 本地受控输入显示），比较旧草稿与新草稿的签名；签名变化时立即 `notify()`（不再只等 `storageFailed` 变化），签名不变时（例如非空文字继续键入、尾部空白增减）不额外触发整面板重渲染。这样 `askDraftValid`/`answerDraftValid`、前题「跳过并提交」判定、`submitDisabled` 与当前题选择/自定义开关在同一事件循环内同步到父级；`AskItem` 的本地选择态/有效性仍即时更新。测试新增：多选先勾普通项再点空白自定义开关，`notify` 后同一快照内 `submitDisabled === true`（无需等待 350/900ms），点开关取消或输入非空白文本后立即恢复 `false`，清空输入（自定义已选）立即回到 `true`；单选/纯文本开关同样即时；连续输入非空文字只在首次进入非空与清空时触发 `notify`（不逐键重渲染整面板）。

**整批完成后的干净收起（ASK-03）。** 触发：一次 `apply` 或 `receive` 后，按**原始 `s.frame.items` 排除已被已受理操作覆盖的题**判断当前会话已没有待答题或可补答题（不能用 `shown` 判断，`shown` 会隐藏未展开的 `expired` 可补答题，误收起可补答入口）；只有该剩余集合为空，且没有未确认/失败/待处理的操作行、没有未提交的离场草稿、没有需要保留的说明时才收起。处理：清除已确认成功（`outcome === 'returned'` 或 `complete` 且非失败/未确认）的 `s.ops` 记录，不再保留 `op.until` 的 3.5 秒确认行；清空 `s.toast`（自动加时轻提示）并取消其定时；设置 `s.open = false`、释放焦点（沿用 `releaseAskFocus(s, true)`），使 `askHasContent(s)` 为假、面板入口撤下，不渲染带时间戳/多个「关闭」按钮的过渡操作流水。**最终整批完成时不显示成功确认行（直接收起）**；仅当面板因其他题、未确认/失败操作或离场草稿继续存在时，才对已确认操作显示 5.7.7 的简短成功确认行，且同一批完成后不靠这些行维持面板。若仍有未确认、拒绝、待核对或失败操作，或存在离场草稿/需查看的故障，则保留面板与相应行（4.2.5），只清掉已确认的成功行和过期自动加时提示；用户仍可据此处理。核对：整批全答、混合跳过/超时并逐题补答完、单题补答完成三条路径，面板均直接收起且不出现操作流水/过期轻提示；存在未确认提交时面板保留；只处理了部分到期题、仍有未展开的 `expired` 可补答题时面板保留可补答入口，不收起。

### 13.3 作业、工作流与后台运行状态的呈现

作业行由原生 `dsh-client-ui-jobs` 渲染，本包只提供可辨认的名称（`label`）、进度（`updateProgress`）与真实结局（`JobOutcome.status/detail/exitCode`）。工作流的活动记录（子代理开始/结束、运行结束）按需求 5.7.9 的原文，由本包客户端在 `conversation.chat.node` 注册的记录视图渲染；宿主若提供通用回放标题与控制，保留其原文。

**后台运行状态不另建界面。** 本包客户端只在 `conversation.input.dock` 注册了一个条目（`client.js` 8853，提问面板，`order: 30`），在 `conversation.chat.node` 注册了 `async-tools-message`、`async-workflow-run` 两个节点视图和 `async_workflow` 工具行；`lib/` 下没有客户端入口，输入框上方没有本包自建的「运行中」状态条。宿主 0.3.0 已在顶栏显示这些状态：`dsh-client-ui-jobs` 向 `sessionPanelActivities` 登记 `background-jobs`（标题「后台任务」，`src/client/index.ts:52–56`），`dsh-client-ui-subagent` 登记 `subagents`（标题「子智能体」，`src/client/index.ts:71–75`）；`SessionPanelToggle`（挂在 `conversation.session.header.utilities`）在会话面板收起且有运行中工作时逐源显示图标与数量，单源运行时附标题（`SessionPanelToggle.tsx:54–120`，`'island.part': '{title} {count}'`）；会话列表行显示「{n} 个子智能体运行中」（`dsh-client-ui-workspace/src/client/rows/Rows.tsx:314–315`，`locales.ts:122–123`）。本包的后台命令经 `jobs` 服务、子代理经宿主子代理树进入同一来源，因此顶栏已覆盖；不改宿主原生通知，也不改 `jobs-render.js`。

### 13.4 完成消息与状态消息

用 `createUserMessage` 承载插件通知，`MessageSourceMap` 扩展来源 `dsh-async-tools`，结构化标明消息种类、批次和原始身份。宿主用 `user/message` 存这类上下文，`source.kind` 不是 `user`；正文也标明插件系统状态而非用户发言，不把来源字段当作模型一定能看见的文字。客户端为本包可验证的消息注册专有 `uiConversation.events` 定义，按消息 ID 只对该消息在 `chat` 目标上独占匹配，用自己的 `conversation.chat.node` 键展示，不覆盖其他来源。完成消息按需求 5.7.10 和下文的完成卡片；提问按需求 5.7.8，初次状态逐题列题号、题干和状态，可补答时附相应说明；有同名选择时按 11.2 列出带真实序号的可选项和实际选择，单独消歧时不加任何未答状态。补答与到期后跳过用各自标题。共用正文按需求 5.7.2 取 `agentLang`，独立界面取 `uiLang`。只读记录按 13.2.9 按需显示，与通知分别验证。

**完成卡片按 `uiLang` 显示标题与状态行（需求 5.7.10）。** 当前基线（本设计修订前）：服务端 `completionMessage` 已在 `source.entries[i]` 写入 `statusLine`、`label`、`jobId`、`status`、`text`，并在 `source.jobs`/`jobIds` 去重；`source.noteEntries[i]` 已写 `{jobId,status,statusLine}`；客户端 `AsyncToolsMessageNodeView` 已按 `uiLang` 显示标题、从整段正文中删除所有 `statusLine` 行并把所有状态行集中放在正文顶部。本轮真正改动是：服务端 `select()` 为 `noteEntries` 增补 `label`（取自 `job.view?.label`），`completionMessage` 对 `entries`/`noteEntries` 统一规范化名称（非空 label 否则 jobId）并增补 `text`（供逐条配对）；客户端改为按 `entries`/`noteEntries` 逐作业成对渲染（名称 + 编号/状态行紧贴各自正文，同一作业多段合并为一组），旧消息缺 `label` 时名称回退 `jobId`，并修正 `noteEntries` 的正文配对与附加说明归属；模型收到的正文一字不改：

1. **服务端记下它发出的状态行与作业名称。** `delivery-slices.js` 的 `renderSlice` 在 `!sameJob` 时把首行 `jobLine(lang, job.id, job.status)` 同时写入返回值的 `statusLine`（`sameJob` 时为 `undefined`）；`delivery.js` 的 `allocate()` 把它复制到 `delivery.statusLine`，并把 `view.label` 复制到 `delivery.label`（名称缺失或为空串时仍退回 `job_id`，标题算法见第 3 条）；`delivery-notice.js` 的 `completionMessage` 在 `source.entries[i]` 增加 `statusLine`，`source.jobs`/`jobIds` 在写入前按 `job_id` 去重（同一作业分两段交付时只保留一份身份）；`source.entries` 仍按 `deliveries` 逐份构造，每份带 `jobId`、`label`、`status`、`statusLine`、`text`，**不能**用去重后 `jobs` 的同下标取字段（否则同作业第二段会丢身份/状态）。`content[0].text`、`source.text`、`entries[i].text` 与现在逐字节相同（会话历史与模型输入不变，7.4 的去重键也不变）。
2. **客户端按 `source.entries` 成对渲染（JOB-01）。** `AsyncToolsMessageNodeView` 对 `note.kind === "result"` 且 `source.entries` 含 `statusLine` 的消息，不再把整段正文拆开后把所有状态行集中挪到顶部。改为按 `source.entries` 原顺序归并作业组：有 `statusLine` 的 entry 开启一个新组（记录 `jobId`、`label`、`status`、`statusLine`）；**同一作业分多段时后续 entry 的 `statusLine` 为 `undefined`（`sameJob`），必须并入当前同 `jobId` 的组，只渲染一条状态行**，其正文依次追加在组内，不新开组、不另起状态行；若出现无 `statusLine` 且找不到前一组的 entry，则按原 `entry.jobId` 归组或在无法归属时退回旧渲染。每个组先渲染一行标题：作业名称（`entry.label`，缺失或为空时退回 `jobId`）与 uiLang 状态行「作业 {作业编号}：{状态}」（`t("msg.job")`，编号用稳定 `jobId`，状态用 `asyncJobStatusLabel(t, status)`），名称与状态行紧贴该组正文上方（原型：名称 + 状态 + 编号一行）；名称与编号相同（无名称）时只显示一次编号。正文取组内各 entry 的 `text` 拼接，逐段按 `\n` 精确删除该 entry 自己的 `statusLine` 行（仅首行相等时删除，保留其余原字符与 CRLF，不用 `/\r?\n/`）；某段为空时只保留状态行/其余段。`source.jobs`/`jobIds` 仍用于标题计数与单作业标题（取 `delivery.label ?? job_id`），不再生成顶部状态行列表。没有 `statusLine` 的旧消息（升级前已写入会话的）沿用旧的 `asyncContentTextOf(data.content)`/`asyncResultLines` 显示路径，不改写历史；正文不是由 entries 覆盖的附加说明按原顺序放在所有作业组之后。发给模型的 `content[0].text`、`source.text`、`entries[i].text` 与现在逐字节相同（会话历史与模型输入不变，7.4 的去重键也不变）。
3. **状态行与名称改为 uiLang 成对显示。** 每个作业组按当前 `uiLang` 渲染名称与状态行（状态词取 5.7.9）；名称是数据，不翻译；正常有名称时编号只在状态行出现一次，不重复打印。标题「作业结果：{作业}」用实际简短名称或 ID（需求 5.7.10）。不把状态行混入模型正文。
4. **正文其余部分仍按 `agentLang`。** 退出码、终止原因、省略字符数、转存路径、延后与读取失败提示都是模型正文的一部分，随 `entries[i].text` 原样显示；需求点名的混排（中文折叠标题配英文 `Job xxx: Finished`）由第 2、3、5 条消除。要把这些事实行也改成 `uiLang`，需要服务端把它们结构化进 `source.entries[i]` 并由客户端重新渲染，本设计不做，见 17.2 L-15。
5. **延后与读取失败的作业也按 uiLang 并成对。** `delivery.js` 在没有本次交付、或某作业只延后未交付时，把 `statusLines(job)` 放进 `notes`；`select()` 在 `noteEntries.push(...)` 时写入 `label: job.view?.label`（与 `entries` 一样来自实际作业视图）；`completionMessage` 对 `entries` 与 `noteEntries` 统一规范化 `label`：非空字符串用原值，缺失/空串退回 `jobId`（与 `entries` 的 `label: d.label || d.job_id` 一致），写入 `source.noteEntries[i].label`；`source.noteEntries` 记录 `{jobId, label, status, statusLine, text}`。**仅靠现有三个字段无法把 `notes` 里每段多行文本可靠配对到条目**（`notes` 还含汇总句和其他说明），因此服务端 `completionMessage` 为每个 noteEntry 增补 `text`（该条写入 `notes` 的完整文本，即 `[...statusLines(job), ...receipt].join('\n')`；`statusLine` 仍是其首行原文），不改变 `content[0].text` 与 `notes` 本身。客户端对 `entries` 与 `noteEntries` 都按 `item.label || item.jobId` 取名称（缺 `label` 的旧消息回退编号，与 entries 现有规则一致），按 `jobId` 归并、渲染「名称 + 作业 {编号}：{状态}」的 uiLang 状态行（名称与编号相同时编号只出现一次），正文取该 noteEntry 的 `text` 删除其 `statusLine` 首行后的剩余行；`notes` 中不属于任何 noteEntry 的条目（例如「还有 N 份作业结果可稍后读取」汇总）作为附加说明按原顺序放在所有作业组之后，不猜测归属。只有 notes 的卡片（标题「作业结果待领取」或「作业结果更新」）因此也按名称+编号+状态行成对显示；已交付与延后混合的卡片按 `entries`、`noteEntries` 的原有顺序分别成组，作业编号只出现一次。没有 `statusLine` 的旧消息照原样显示。

**混合结果聊天卡（ASK-03）。** 现有 `ask-status` 的 `source.entries` 只收录跳过/到期/同名消歧的题，`source.questions` 只有 `{id,state,selected}`，缺少题干、选项、已选标签与自定义原文，客户端无法按 `uiLang` 还原每题状态与答案；因此服务端在 `lib/ask-notices.js` 的 `initial()` 为状态消息增加结构化 `source.records`（仅新增字段，不改 `content[0].text`、`source.text`、`source.entries`、`source.questions` 与模型侧 `agentLang` 正文）：按原题顺序为**每道题**记录 `{ id, question, header?, detail?, options: [{label, description?}], multiSelect, state: 'answered'|'skipped'|'expired', selected: [序号...], selectedOptions: [{number,label,description?}], custom?: string, ambiguous: boolean }`，数据来自结算时的批次真实题目与答案状态，不把状态写成用户答案、不推断未记录的自定义原文；`source.questions` 保留供记录查询核对。客户端 `asyncChatNoteOf` 对 `kind === "ask-status"` 用 `records` 按 `uiLang` 生成聊天卡：标题/摘要用 5.7.8 修订后的「每道题的实际结果如下（已回答、已跳过或已超时）。」；每题显示题干、状态（`answered`→「已回答」/“Answered”，`skipped`→「已跳过」/“Skipped”，`expired`→「已超时（未作答）」/“Timed out (no answer)”）及可核实的答案（已选序号/标签/说明、自定义原文）；同名消歧按 5.7.8 原文显示；不出现英文 `Skipped by the user` 框或「DSH 摘要只统计收到的答案」内部术语。旧消息没有 `records` 时退回用现有 `entries`/`questions` 按 `uiLang` 显示能核实的状态（缺原文不伪造答案）。`AsyncToolsMessageNodeView` 对 `source.text` 的覆盖仅限 `kind === "ask-status"`：用户卡片改用上述 uiLang 结构渲染，模型侧消息内容不变；`late`/`reminder` 仍保持现有 `uiLang`/`agentLang` 分工与 `source.text` 处理，不扩大改动。`AskRecordView` 的标题、`ask.record.summary`、`ask.record.skipped`/`expired` 同步改为 5.7.8 修订原文，中文界面不再混入英文跳过框。

### 13.5 证据方法

- 设置页：两语、深浅主题、窄屏、键盘和触屏。检查分组开合（默认折叠的命令与等待、语言；默认展开的适用预设、Token 消耗优化）、只读显示、修复入口、错误定位和草稿保留。秒输入：含小数的旧毫秒配置（如 `defaultYieldMs: 1500`、`askTimeoutMs: 90500`）打开页面显示 `1.5`、`90.5`，不改直接保存后文件仍是原值；输入 `0.5` 保存后为 `500`；低于 `0.01` 秒的正值显示「小于 0.01 秒」；隐藏 `defaultWaitMs` 后只改等待上下限能保存，`wait_ms` 示例随夹紧值变化。Token 消耗优化：三档切换、按预设三档、`custom` 展开 16 条与「原文 ▾」、取消勾选预设后记录保留、清除前说明与保存后本组为默认关闭、取消勾选已生效指引时显示 5.7.6 提示、`all` 的折叠原文入口；预览语言标注。吸底保存条：有修改或错误时在设置区域底部可见，滚到任一组都能保存或放弃；干净时不存在；窄屏换行、键盘 Tab 顺序、读屏播报一次；保存成功后条消失并留下「已保存」。核对目标继续开关旁的手动暂停风险、清除后可能开启的预览，以及已关闭、开关未确认、页面读取失败三种不同反馈。重连后对照运行值与实际新请求。
- 完成卡片：真实浏览器里 `uiLang` 与 `agentLang` 不同的组合（zh/en、en/zh 各一），单作业与多作业完成消息各一例，另加「只有延后/读取失败」与「已交付加延后」两例；对照卡片（uiLang 标题用实际名称、状态行显示该作业的稳定编号、正常有名称时编号只出现一次、其后是正文）与同一消息进入模型输入的原文（逐字节等于 `content[0].text`，仍为 agentLang，首行仍是 `Job {id}: {status}`）；升级前写入会话的旧完成消息（无 `statusLine`）照原样显示。
- 面板：独立盲测者从正常入口编辑和排队发送消息、作答、跳过、加时、暂停与恢复、补答及停止回合，比较页面、下一轮收到的消息、真实期限和结算结果。核对审批前后、回看、重连和恢复（需求 8.2，V-ASK-5 至 V-ASK-17）；键盘关闭中间和最后一条回执后继续操作，检查消息草稿与输入法；跳过后返回改选并按提交送达的是答案而非跳过。
- 三层结构：桌面与 390px 窄屏、深浅主题各一遍。用长题干、长选项说明和 5 道题核对：中部滚动时头部与底部始终可见，底部不换行；自定义输入框初始可见至少两行；当前题批次暂停而另有运行批次时，头部只表示当前题、收起态仍显示运行批次期限；操作后以回执行与下一轮模型输入确认实际结果，不以 DOM 数量或截图代替。
- 单题节奏：单选点选后自动切题且不发请求；返回改选后提交的答案是改后答案（含跳过后改选）；多选与自定义经「下一题」；提交前有未处理题时不发送并定位到该题；跳过后提交，服务端返回空答案并发用户主动跳过的状态消息。
- 暂停：点「暂停」后头部显示「已暂停 · 等待回答」，等待超过原期限仍可作答；点「恢复计时」后从剩余时间继续；聚焦、点选、输入、收起、断线都不暂停；已暂停批次手动加时不延长。
- 倒计时：无两位小数；秒到分进位时读数不跳动错位；收起态标题显示剩余时间或暂停状态。
- 自动加时：首次点选或聚焦后出现一次轻提示并在 4 秒后消失；已手动加时或已暂停的批次不出现；程序恢复焦点不触发。
- 记录：完整作答的原调用旁只有原生回复气泡；跳过、到期、补答、同名各一例在原调用旁显示只读记录并显示正确总数与已答数。
- 作业行：运行时长、实时输出、两段式停止在原生面板可见。

### 13.6 客户端维护入口

`client.js` 是随包客户端入口。沿 `configForms` 与 `SettingsFormModel` 查字段草稿及保存，沿 `SettingsShell`、`makeSaveBar` 查保存条与错误定位，沿 `TokenGuidanceBlock` 查 Token 消耗优化的三档与按预设编辑，沿 `ASK_REMOTE`、`saveAsk`、`receive`、`AskPanel` 与 `ask-operations.js` 的 `toggle` 查回执、暂停与页签恢复，沿 `asyncWorkflowRunNoteOf` 查工作流回放，沿 `AsyncToolsMessageNodeView` 查完成卡片（`statusLine` 删除与 uiLang 状态行）。保留宿主共享控件和原生行，不从卡片文字反推执行状态。中英文按需求 5.7、5.8 的出现条件核对；模板调整不能让依赖表格序号的无关分支误用其他行的文案。

## 14. 诊断与信息暴露

- 内部异步拒绝与取消回调错误都接住并写 stderr，不成为进程级未处理异常（需求 6.2）；退出路径释放本包的监听、计时器与等待登记。
- 模型可控值进日志前单行化；注册失败的宿主原文在模型结果中单行化并最多 500 字符，完整诊断留在操作者日志。
- 环境集合、spill 位置、路由目录全部委托宿主；本包不发网络请求、不读写凭据。
- 生命周期诊断写 stderr，不污染启动 stdout。

证据方法：用一条会抛未处理拒绝的作业 `run()` 核对进程不退出且 stderr 有记录。

## 15. 模块与宿主接口

### 15.1 运行入口

| 职责 | `lib/` 下的入口 | 核对重点 |
| --- | --- | --- |
| 行与服务 | `index.js`、`host.js`、`host-compat.js`、`shared.js` | 角色分派、注册前的宿主与依赖来源核对、按宿主隔离和退出释放 |
| 设置 | `config.js`、`host-schema.js`、`settings-layers.js`、`settings-runtime.js` | 默认值与校验、宿主 schema、分层来源、运行快照与开关读数（2.1–2.3） |
| 设置页读写 | `settings-state.js`、`settings-layers.js`、`settings-transaction.js` | 状态回执、整次预演、原位保存和结果核对；提交由 `settings-runtime.js` 的 `commit` 协调 |
| 预设 | `preset-binding.js`、`guidance.js` | 实际组合与采纳判定、步骤边界、指引注入与两组限制；`tool-providers.js` 已删除，`host.js` 不再向设置服务注入 `toolStatus`/`toolSupply` |
| 命令与等待 | `jobs.js`、`jobs-common.js`、`wait.js`、`interrupts.js` | 启动、真实结局、预算和消息归属；等待执行以 `wait.js` 为准，`interrupts.js` 只保留常量与 `wakesWait`/`isLateAnswerSource` 两个判定（`classifyWake`、`watch*`、`preexistingWakeMessage`、`unclaimed*` 已删除） |
| 交付 | `delivery.js`、`delivery-slices.js`、`delivery-notice.js`、`delivery-ptc.js`、`delivery-recovery.js`、`jobs-echo.js` | 读取、分段（含 `statusLine`）、通知（`source.entries[i].statusLine`）、回显与确认 |
| 委派与编排 | `agent.js`、`list-models.js`、`workflow.js`、`workflow-identity.js` | 实时策略、创建回执、引擎与作业结算；`list-models.js` 的 `readCatalog` 在给定 `provider` 时只读取该供应商 |
| 目标继续 | `goal-source.js`、`goal-request.js`、`goal.js` | 原生来源、会话资格、逐请求许可、派发与同一目标的修订检查；只读状态沿用设置运行时的判断 |
| 提问 | `ask-takeover.js`、`ask-execution.js`、`ask-operations.js`、`ask-remote.js`、`ask-notices.js`、`ask-records.js` | 批次、原调用、操作、授权、通知和只读记录 |
| 诊断及文案 | `silent-failure.js`、`descriptions.js`、`text.js`、`copy-tables.js` | 语言、动态值、触发条件和真实诊断 |

### 15.2 维护边界

同一事实只在负责该状态的模块判定，浏览器和模型使用相同的结局及不同的呈现。私有成员的依赖限于已核实的版本和用途，异常时按各节规定处理；不能为绕开检查修改宿主。新增直接导入（含动态导入）时，同时核对依赖声明、运行来源、离线加载及四个版本的实际接口，并把实际入口登记到 `host-compat.js` 的 `imports` 清单，激活时按 1.4 核对漂移。

### 15.3 本包消费的宿主契约（逐项核对的对象）

| 包 | 契约 | 本文核实位置 |
| --- | --- | --- |
| `@deepseek-ai/dsh-tools` | `register/get/getAll/restrict`、`ToolStep.capture/declares/declarations`、`ToolExecution{callId, agent, toolStep, parent, signal}`、`tools/change`、`tools/result`、`tools/pre-execute`；`registrations.getAll(scope)`（TypeScript 私有成员，运行时可达，与 `selectBaseRoot` 的使用边界见 1.2） | `src/index.ts:138–141,263–296,305–321,556–600`、`src/step.ts`、`src/contracts.ts:249–360`、`src/events.ts` |
| `@deepseek-ai/dsh-tools/pipeline` | `ToolStep.capture` 只保存当步定义对象；目标继续另用 `NativeToolRegistry`、`tools.include`、`tools/execute` 和执行对象的 `token`、`definition`；`toolView` 只用 `PtcToolRegistry` 做 `instanceof` 区分 PTC，Native 根按 1.2 的可见性核对，不对其做 `instanceof` | `src/step.ts:30–46`、`src/index.ts:215–233`、`src/pipeline.ts:378–429`、`preset-binding.js:16–24` |
| `@deepseek-ai/dsh-tool-goal`、`@deepseek-ai/cordis` | 原生 `apply` 的运行记录、活动 fiber、`committed`、`provisions` 与本层定义身份（10.1） | `dsh-tool-goal/src/index.ts:196–219`、`cordis/src/registry.ts:222–240`、`cordis/src/fiber.ts:214–228` |
| `@deepseek-ai/dsh-jobs` | `start/wait/read/readAt/kill/remove/list/events.subscribe`、`attachController(name)`（`dsh-jobs-local`，返回释放函数）、`JobSpec/JobView/JobOutcome` | `src/types.ts`、`src/index.ts`、`dsh-jobs-local/src/index.ts:217–224,361–367`、`dsh-jobs-local/src/events.ts:81–93` |
| `@deepseek-ai/dsh-agent` | `agents.get/list/turnBoundaryOf/currentInitiator`、`agent.ctx/session/inbox/status/cancel/steer/inject/followup`、`agent.inbox.replace/remove`、`agent/created`、`agent/disposed` | `src/runtime-types.ts` |
| `@deepseek-ai/dsh-agent-loop` | `agent/pre-step`、`agent/assistant-stream`、`agent/inbox/inserted`/`claimed`、`step/start`、`step/end`、`turn/end`、`request/header`、步骤边界处的清单读取 | `src/agent.ts:295–299,375,430–575`、`src/assistant-stream.ts:49–109` |
| `@deepseek-ai/dsh-llm` | `isAgentLoopRequest`、只读 `llm/stream` | `src/index.ts:57–78`、`src/call-config.ts:78–95` |
| `@deepseek-ai/dsh-tool-jobs`（只读其行为与提示段） | `tool:jobs` 提示段原句与 `order`、完成通知文本与跳过条件、`inlineOutputBytes` 内联条件、`attachController('tool-jobs')` | `src/index.ts:74,155–181,240–300,314–320,415` |
| `@deepseek-ai/dsh-tool-ask-user`、`@deepseek-ai/dsh-user-questions`（只读） | timed 请求带 `wait`、waterfall 派发 | `dsh-tool-ask-user/src/timed.ts`、`dsh-user-questions/src/index.ts:357–391` |
| `@deepseek-ai/dsh-scope` | `scopeOf`、`scopeChainOf` 确定实际注册层，`scopeParentOf` 核对 Agent 持有的修订，`createScope` 隔离查询；`restrict` 施加/解除同步发 `tools/change` | `src/index.ts:85–102,149–156`、`src/store.ts:257–262`、`dsh-tools/src/index.ts:121–122,295` |
| `@deepseek-ai/dsh-tool-registry-ptc`（只读） | `bindings(scope?)`、`include` 走同一受限视图；注册表不作为服务暴露 | `src/index.ts:99–121,174–233` |
| `@deepseek-ai/dsh-subagent` | `startActivation/listDescendants/namesOf/resolveName`、spawn 后端 capabilities | `src/types.ts`、`src/index.ts` |
| `@deepseek-ai/dsh-tool-subagent`（只读其服务用法） | `subagentModelSelection.allowedRoutes()`、`llm.listProviders/listModels/resolveModelInfo` | `src/model-selection-settings.ts`、`src/list-models.ts` |
| `@deepseek-ai/dsh-workflow` | `workflowEngine.start`、`WorkflowRun/WorkflowResult`、`workflow/*` 事件 | `src/index.ts`、`src/runtime-types.ts`、`src/types.ts` |
| `@deepseek-ai/dsh-goal` | `GoalService`、`goals.get/resume`、`GoalView`；会话事件 `goal/change`、Agent 通知 `goal/changed` | `src/index.ts:237–283,367–385,553–625` |
| `@deepseek-ai/dsh-user-questions` | `ask`、`attachWait`、`UserQuestionError`、`user-questions/request` waterfall、`AskUserQuestionAnswer`；rc.3/4 带 `timeoutMs` 的 `ask` 以 `timeout: { id }` 派发，本包交回，不碰 `watchTimeout`/`holdTimeout` | `src/index.ts:45–59,242–295,315–391`、`src/types.ts`、`src/timed-wait.ts:45–82`；rc.3/4 `src/index.ts:414–438`、`src/types.ts:146–168` |
| `@deepseek-ai/dsh-tool-registry-native`（只读其行为；peer 声明随补回判定一起删除，见 15.4） | rc.3/4 `allow` 省略全开、`[]` 全关，配置后为按名过滤 `get/getAll` 的普通对象；随包 `chat` 只允许 `web_search`、`web_fetch`；rc.1/2 无此项。本包运行时不再导入它；`test/delivery-host.test.mjs`、`test/goal.test.mjs` 直接导入它构造 rc.3/4 的 `allow` 根，经 `_host-resolve.mjs` 的锚点解析 | `src/index.ts:14–44`（rc.3、rc.4 相同） |
| `@deepseek-ai/dsh-cua`（只读其首次告知契约，不导入） | `cua-first-use` 单题、固定 `question`、两种宿主专用 `detail`、唯一 `Got it`、非多选、无 `intent`；原文内嵌于 `ask-takeover.js` | `src/first-use.ts:5–41`、`src/application-access.ts:224–269`（rc.3、rc.4 相同） |
| `@deepseek-ai/dsh-session`、`dsh-tools`、`dsh-tool-registry-ptc` | `tools/execute`、`tools/result`，原调用、`agent/inbox/spliced` 及结果配对 | `dsh-tools/src/events.ts:19–49`、`src/batch.ts:243–269`、`dsh-tool-registry-ptc/src/ptc.ts:560–645`、`dsh-agent-loop/src/inbox.ts:299–315` |
| `@deepseek-ai/dsh-storage-domain`、`dsh-session-persistence`、`dsh-session-data` | 13.2 的提问归属索引：`defineDomain`、`domainTable`、`storageDomain.open`、`sessionPersistence.stat`；按会话 `readEvents` 核实，未挂载历史只读 `sessionData.open` | `dsh-storage-domain/src/spec.ts:34–71`、`src/domain.ts:43–98`、`dsh-session-persistence/src/index.ts:212–226`、`dsh-session-data/src/data.ts:159–177,360–366,594` |
| `@deepseek-ai/dsh-api-remote-access`、`dsh-api-gateway` | 提问各 Remote 的资源、主体、访问流与按项核对：`allows`、`follow`、`snapshotFor`；`decide` 仅供网关 | `dsh-api-remote-access/src/index.ts:183–298`、`dsh-api-gateway/src/access.ts:40–80`、`src/index.ts:770–835` |
| 客户端：`dsh-client-ui-conversation`、`dsh-client-ui-chat`、`dsh-client-ui-session-status`、`dsh-client-ui-slots` | `uiConversation.events.register`、`conversation.chat.node`、`conversation.input.dock`、`useSessionStatus`、`useSessionRetainInfo`、`useInput`、`conversation.cancel()`、`openTurn` | `dsh/docs/subsystems/conversation.zh.md:56–268`、`dsh-client-ui-slots/src/client/index.ts:279–286`、`dsh-client-ui-conversation/src/client/contract/slots.ts:305–309,409–415`、`src/client/service.ts:553–577`、`src/client/conversation/assembly.ts:45–51`、`dsh-client-ui-session/src/client/index.ts:58–82` |
| `@deepseek-ai/dsh-system-prompt` | `section`、`getSectionOrder`、准入与退休通知；目标继续用 `context`、`refreshContext` 与 `system-prompt/assemble` 的组稿顺序 | `src/index.ts:65–101,550,595–604,655–683,762–805`、`src/admission.ts` |
| `@deepseek-ai/dsh-agent-preset-registry` | `composedPreset/presetForSession/list/select`、`agent-preset/selected` | `src/index.ts:115–117,219–231,360,404–422`；包在四版均存在，`exports` 相同 |
| `@deepseek-ai/dsh-settings`、`@deepseek-ai/cosmokit`（Volatile） | `settings` 节点单次 volatile 与 `Volatile.get()` 快照、`configure(presentation, owner: Fiber)`、`writable`、`describe()`、`settings/document-updated`；原生 `mutate` 的 `unset` 会复制继承值，本包按 2.2 处理 | `dsh-settings/src/index.ts:86–104,266–277,304–426`；`cosmokit/src/volatile.ts:9–86`；`schemastery/src/index.ts:488–529` |
| `@deepseek-ai/dsh-app-boot`、`@deepseek-ai/cordis-plugin-include`、`@deepseek-ai/dsh-config-editor` | `app-boot/config-reload`、`loadProfileDirectory`、`readProfilePatches`、`applyEntryPatches`、`configuration()`、`edit(entry, change)`；分层来源、互斥、预检、重载和失败恢复。直接导入时按 1.4 核实依赖；配套 `cordis-plugin-include` 在 rc.1、rc.2 为 1.2.0，rc.3、rc.4 为 1.2.1 | `dsh-app-boot/src/index.ts:404–427`、`dsh-config-editor/src/index.ts:64–141,215–280,342–381` |
| `@deepseek-ai/dsh-cmdline`、`dsh-plugin-manager` | `appReady.onReady` 触发设置同步（2.3）；`plugin-manager/changed` 通知页面刷新（13.1）。本包不再监听 `plugin-manager/operation` 刷新工具供应 | `dsh-cmdline/src/index.ts:44–63`、`dsh-plugin-manager/src/index.ts:1026–1031,1348–1368` |
| `@deepseek-ai/cordis-plugin-loader`、`cordis`、`schemastery` | 保存预检与实际加载的区分；`internal/status`、`internal/service`、`internal/config`、`rawConfig`、`effectiveConfig`、`loader/volatile-update` 及无事件时的核对（2.2、2.3） | `cordis-plugin-loader/src/config/entry.ts:155–211`、`cordis/src/fiber.ts:670–701`、`cordis/src/events.ts:178–181,299–324`、`schemastery/src/index.ts:515–554,668–707,812–835` |
| `@deepseek-ai/dsh-sandbox-policy`、`dsh-user-approval`、`dsh-shell`、`dsh-shell-env`、`dsh-working-directory` | `resolve/approveEscalation/collect/resolve/ensure` | `dsh-tool-pwsh/src/index.ts` 的用法 |
| 客户端：`dsh-client-ui-plugin-manager`（`plugins.bundle.config` owner props `{view}`）、`dsh-client-ui-settings`（`configForms.get(id)` 控制器快照）、`dsh-client-ui-session`（`registerPendingInteraction` precedence 规则）、`dsh-client-ui-conversation`（`conversation.input.dock` list 槽、`conversation.chat.node`） | 各 `src/client/` | 13.1、13.2 |

### 15.4 本轮删除的代码

设置服务与补回判定的删除源于同一前提——本包不再关闭工具；`interrupts.js` 的订阅封装与 `list-models.js` 的单供应商读取已在基线提交 `2511991` 完成，本轮只剩 `interrupts.js` 的残留死常量。删除后以现有测试的改写（第 16 章）核对，不新增只为删除而设的测试。

- **设置服务不再等待工具供应。** `settings-state.js`：`SettingsStateService(ctx, options)` 不再接收 `toolStatus`、`toolSupply`、`toolSupplyVersion`；`state()` 不再 `await this.host.toolStatus?.()`，`submit()` 不再在预演前 `await toolSupply()`/`toolStatus()`；删除 `checkSupply`、`newRestrictions` 与回执里的 `toolStatus`、`operations`、`supplyEpoch` 字段。`host.js` 相应地不再把 guidance 引擎的供应方法传给设置服务。`guidance.js` 删除 `TOOL_MAP`、`SELECTION_TOOLS`、`TOOL_STATUS_KEYS`、`TOOL_PROVIDERS`、`computeToolStatusRows`、`inheritedNames`、`selectedToolNames`、`offersDelegation` 的 fiber/注册表读取、`withOperations`、`release`、`supplyEpoch`、`toolStatus`/`toolSupply`/`toolSupplyVersion` 及其对 `plugin-manager/operation` 的监听；`applySnapshot` 只按 3.2 第 1、3 条施加两组 `deny`，不再逐工具比较。`offersDelegation` 改为 3.2 第 2 条的 `registrations.get(name, viewer)` 核对。`lib/tool-providers.js` 整个删除。
- **`preset-binding.js` 的补回判定。** 删除 `restrictionObjects`、`addedDeny`、`solelyHiddenBy`、`officialAllowRoot` 与 `dsh-tool-registry-native` 的动态导入；`adoptionOf(agent)` 不再接收 `hiddenWorkflow`，只做 1.2 的可见性核对。`lib/host-compat.js` 的 `imports` 去掉 `tool-registry-native`。`package.json` 删除只被供应状态或补回判定消费的六个可选对等依赖声明及其 `peerDependenciesMeta`：`dsh-tool-schedule`、`dsh-tool-workflow`、`dsh-plugin-manager`、`dsh-plugin-market`、`dsh-tool-cordis`、`dsh-tool-registry-native`（运行时不再导入它们；`test/delivery-host.test.mjs`、`test/goal.test.mjs`、`test/settings-goal-loader.test.mjs` 直接导入其中两个，经 `_host-resolve.mjs` 的锚点解析，不依赖 peer 声明）。删除后 `npm run check:host-compat` 与 V-LIFE-1 重新核对。
- **`interrupts.js` 只留常量与两个判定。** 基线 `2511991` 已删至第 98 行并保留 `USER_MESSAGE_SOURCE`、`PACKAGE_SOURCE`、`LATE_ANSWER_SOURCE`、`LATE_SKIP_MESSAGE_TYPE`、`LATE_ANSWER_MESSAGE_TYPE`、`JOB_RESULT_MESSAGE_TYPE`、`ASK_STATUS_MESSAGE_TYPE`、`ASK_REMINDER_MESSAGE_TYPE`、`ASK_STATUS_SOURCE`、`isLateAnswerSource`、`LATE_ANSWER_EVENT`、`wakesWait` 及文件内 `CONTEXT_FORMS`；本轮再删残留的 `SETTLED`、`RELAY` 两个未用常量（`WAKE_FORMS`、`import { t }` 与 `classifyWake`/`watch*` 已随基线删除）。调用方核对：`wait.js` 用 `LATE_ANSWER_EVENT`、`LATE_SKIP_MESSAGE_TYPE`、`ASK_STATUS_MESSAGE_TYPE`、`PACKAGE_SOURCE`、`wakesWait`、`isLateAnswerSource`；`ask-notices.js` 用 `ASK_*`、`LATE_*` 常量；`delivery.js` 用 `PACKAGE_SOURCE`；`delivery-notice.js` 用 `PACKAGE_SOURCE`、`JOB_RESULT_MESSAGE_TYPE`；没有测试导入被删除的函数。`wait.js` 的唤醒判定、迟到答案与补答行为不变，以现有 `delivery-wait`、`ask-*` 用例核对。
- **`list-models.js` 单供应商读取**见 8.4；基线 `2511991` 已实现 `readCatalog` 的 `onlyProvider` 过滤，本轮只补测试与设计对齐。

### 15.5 本轮文件级改动

| 文件 | 改动 | 核对入口 |
| --- | --- | --- |
| `lib/config.js` | `DEFAULTS.guidanceAndTools` 改为 `{ mode: 'off', presets: {} }`；新增 `TOKEN_MODES`、`PRESET_MODES`，删除 `TOOL_DEFAULTS`；`validateGuidanceAndTools` 改为校验两处 `mode` 枚举、`guidance` 短句 ID 与布尔值，旧 `enabled` 只在是布尔值时参与换算，`tools` 不校验；`guidanceLayers` 实现 2.1 的旧文件读取规则，叶子路径改为 `[…, 'mode']`、`[…, 'presets', id, 'mode']`、`[…, 'presets', id, 'guidance', 短句ID]`，返回的 `value` 是规范化后的运行形态；`CHAIN_INEQUALITIES` 删除 `defaultWaitMs` 链并补回 `{ lower: 'minWaitMs', upper: 'maxWaitMs' }`（SET-03） | `settings-sparse`、`settings-damage`、V-LEG-1、SET-03 用例 |
| `lib/budget-limits.js` | 同步删除 `defaultWaitMs` 链并补回 `['minWaitMs', 'maxWaitMs']`（与 `config.js`、`client.js` 三处一致，SET-03） | `settings-save` 的配对用例、三处关系一致性核对 |
| `lib/host-schema.js` | `guidanceAndToolsSchema` 内层改为 `{ mode: z.union(['off','all','perPreset']).default('off'), presets: z.any().default({}) }`，外层 `.default({ mode: 'off', presets: {} })`，`loose` 保持使旧键照旧放行；运行值只取本包分层结果（2.1），宿主 `settings.get()` 填出的 `mode` 不参与注入 | `settings-damage`（`describe().schema` 可往返） |
| `lib/settings-layers.js` | `allowedPath` 删除 `tools` 分支，加入两条 `mode` 叶子；`fieldInfo` 只遍历 `GUIDANCE_IDS`；`planEdit` 的 `presetChanges` 处理预设 `mode`；`clearPresets` 枚举时连同顶部 `mode`、旧 `enabled` 和旧 `tools` 子对象一起移除；嵌套损坏按 2.2 的新表（含 `mode` 行） | `settings-sparse`、`settings-position` |
| `lib/settings-state.js` | 见 15.4 第 1 条；`checkRequest` 对两处 `mode` 做枚举检查、对短句 ID 做布尔检查 | `settings-save`、V-CLN-1 |
| `lib/guidance.js` | 见 15.4 第 1 条；`SettingsSnapshot` 改为顶部模式、预设模式与短句选择；`applySnapshot` 只施加 `adopted`、`workflowChild` 两组 `deny` 与两处遮蔽；`offersDelegation` 改为 `registrations.get(name, viewer)` 核对 | `guidance-step`、`guidance-capture` |
| `lib/preset-binding.js` | 删除 `restrictionObjects`、`addedDeny`、`solelyHiddenBy`、`officialAllowRoot`、`nativeRegistry` 导入及随之无用的 `NativeToolRegistry`、`scopeChainOf`/`scopeOf`、`UNAVAILABLE`，并删除不再被调用的 `await import('@deepseek-ai/dsh-tools/pipeline')`；`adoptionOf(agent)` 单参 | `delivery-host:89–162`、`guard-binding` |
| `lib/tool-providers.js` | 删除 | 无调用方 |
| `lib/host.js` | `createGuidanceEngine` 与 `SettingsStateService` 的接线去掉供应相关参数；其余不变 | `settings-remount` |
| `lib/host-compat.js`、`package.json` | 见 15.4 第 2 条 | `check:host-compat`、`preset-cascade`、V-LIFE-1 |
| `lib/interrupts.js` | 见 15.4 第 3 条（基线已删订阅封装，本轮删 `SETTLED`/`RELAY`） | `delivery-wait`、`ask-*` 不改断言 |
| `lib/list-models.js` | 基线已按 `query.provider` 只读一个供应商；本轮补 V-LM-1 测试 | `routing` |
| `lib/delivery-slices.js`、`delivery.js`、`delivery-notice.js` | `renderSlice` 返回 `statusLine`，`allocate` 复制 `delivery.statusLine` 与 `delivery.label`（`view.label`，空时退回 `job_id`），`completionMessage` 写入 `source.entries[i].statusLine` 与 `source.noteEntries[i].statusLine`，为 `noteEntries[i]` 增补 `label`（`select()` 写入 `job.view?.label`，`completionMessage` 规范化为非空原值否则 `jobId`，与 `entries` 一致）与 `text`（该条写入 `notes` 的完整文本，供客户端逐条配对）、`source.jobs`/`jobIds` 按 `job_id` 去重，标题取 `label ?? job_id`；正文逐字节不变 | `delivery-slices`、`delivery-notice`、V-CARD-1 |
| `lib/descriptions.js` | `wait_ms` 示例代入夹紧到 `[minWaitMs, maxWaitMs]` 的 `defaultWaitMs` | `tool-refresh` |
| `lib/copy-tables.js` | 由 `tools/sync-approved-copy.mjs` 按需求当前表格重新生成（5.7.x/5.8.x），不再依赖旧行号；生成结果包含按稳定语义键索引的文案行（见 15.6） | `node tools/sync-approved-copy.mjs --check`、`settings-save` 的词典核对、`guidance-controls` |
| `lib/text.js`、`tools/sync-approved-copy.mjs`、`lib/workflow.js`、`lib/list-models.js`、`lib/delivery*.js`、`lib/agent.js`、`lib/wait.js`、`lib/descriptions.js` | 取词改为按稳定语义键（见 15.6）；`reuseMaterial` 英文 `the current decision`；彩蛋引号；`node tools/sync-approved-copy.mjs --check` 通过 | 离线文案/工具声明/等待/交付用例 |
| `client.js` | `FIELDS`/`FIELD_GROUPS`/`SCHEMA_DEFAULTS`/`FIELD_DEFAULTS`/`FIELD_MAX`/`FIELD_MIN`/`CHAIN_PAIRS` 按 13.1 调整；`boundedNumberSpec` 的 `format`/`parse` 与 `draftNumber` 改为秒；`normalizeGuidanceTools`→`normalizeTokenGuidance`、`guidanceToolsProblem` 改为新形状、`ENABLED_PATH`→`MODE_PATH`；`GuidanceToolsBlock`→`TokenGuidanceBlock`（自绘 `role="radiogroup"`）；`P.SettingsForm` 外壳→`SettingsShell` + `makeSaveBar`，`makeSaveBlock` 并入保存条，新增 `.ats-save-bar` 样式；`fieldAccess` 新预设模式回退（SET-01）；保存条贴底与只读判定（SET-02）；`composeHint` 数值去复读；预设对齐/刷新、Token 分段胶囊与全选/清空；`askDraftValid`、`AskItem` 自定义开关、`AskPanel` 跳过并提交/逐题补答/干净收起（13.2.11）；`AsyncToolsMessageNodeView` 按 `source.entries` 成对渲染与混合结果卡按 `uiLang`（13.4）；两语词典按需求 5.7.4–5.7.8、5.7.13 更新（含 `ask.skipAndSubmit`/`ask.skipThis`/`ask.answerThis`、`ask.record.*`、彩蛋引号、「您」→「你」） | `guidance-controls`、`settings-save`、`ask-client`、`ask-record-ui`、13.5 实测 |
| `lib/ask-operations.js` | `toggle` 增加 `batch.sessionId === sessionId` 归属校验，跨会话拒绝回执不带题干/期限/剩余时长（ASK-02） | `ask-server` 跨会话用例 |
| `lib/ask-notices.js` | `initial()` 为 `ask-status` 消息增加结构化 `source.records`（每题题干/选项/状态/已选/自定义/同名标记；`content[0].text`、`entries`、`questions`、`text` 模型侧内容不变），供 ASK-03 按 `uiLang` 渲染；补答/提醒正文与时序不变 | `ask-server`、`ask-notice-view` |
| `test/cases.json` | 用例增删改名后 `npm run test:record` 重录（16.1 第 4 条） | 四版与离线报告 |
| `docs/user-reference*.md`、`README*.md`、`CHANGELOG.md`、`docs/issues.md` | 由验收主代理维护，清单见 16.5 | — |

### 15.6 文案表同步与稳定取词（COPY-01）

**问题。** `tools/sync-approved-copy.mjs` 从 `docs/requirements.md` 的 5.7.x/5.8.x 表格重新生成 `lib/copy-tables.js`，但 `lib/text.js` 与 `lib/workflow.js`、`lib/list-models.js`、`lib/delivery*.js`、`lib/agent.js`、`lib/wait.js`、`lib/descriptions.js` 等按固定行号调用 `text(lang, '5.7.x', 0, row, …)`。需求表插入/调整行后重新生成，旧行号会指向其他文案；`--check` 也因此失败。

**稳定语义键。** 新增 `tools/copy-keys.mjs`（仅构建期使用，清单由开发随每次取词迁移维护，来源为需求 5.7.x/5.8.x 当前表格的语义位置；新增/删除引用时同步维护该清单），为每个实际被引用的语义位置登记一个稳定键（如 `ask.title`、`ask.skipAndSubmit`、`ask.skipThis`、`ask.answerThis`、`ask.record.title`、`job.line`、`record.questionLabel`、`wait.zeroWait` 等），并给出用于在当前需求表中定位该行的**唯一锚点**（该行首列出现条件或中/英文模板中的稳定片段/占位符组合，不依赖行号或表序）。`sync-approved-copy.mjs` 读取需求表后对每个键解析：命中恰好一行则把该行写入生成结果；命中 0 行或多行立即抛错并报告键与章节（不静默偏移）；未登记键的新增行仍保留在原始 `tables` 中供后续登记。若需求修改了锚点文案，同步会显式失败，由开发者更新锚点后再生成，而不是让运行时取错文案；`--check` 每次从需求重新生成并与磁盘 `copy-tables.js` 逐字节比较，重复运行结果稳定（排序/键序固定）。生成的 `lib/copy-tables.js` 保留 `COPY[id].title/tables` 供检查，并增加 `COPY[id].named`（键→`{zh, en, row}` 或行数组）或扁平 `NAMED` 映射；`lib/text.js` 提供 `namedText(lang, key, variant, vars)`（沿用 zh 按 `；`、en 按 `; ` 与 ` / ` 拆变体的现有规则），现有具名 helper 改为调用稳定键，所有按数字行号取词的调用点一并改为具名键：包括 `text(lang, '5.7.x', 0, index)`、`raw(lang, …)`、`copyRow(key, table, index)` 及直接读取 `COPY[...].tables[...].rows[index]` 的写法（例如 `lib/workflow.js` 的 `copyRow(row)`/`textRow(lang,row,...)` 改为具名键，`lib/list-models.js` 的 `line(lang,row,...)` 同样处理；5.8.5 参数说明按参数名登记键，不再按循环下标取行）。删除对旧行号的硬编码；静态检查覆盖 `lib/` 与 `test/`：源码和测试中不得再出现 `text/raw/copyRow` 的数字行号参数或 `COPY[...].tables[...].rows[数字]` 直接索引（测试改为调用具名 helper 或 `namedText` 断言，避免测试也随表序漂移）；`node tools/sync-approved-copy.mjs --check` 重新生成后必须逐字节一致并可通过重复执行验证。同步内容包含本轮所有需求表更新（5.7.7/5.7.8/5.7.10/5.7.13 等）；`reuseMaterial` 英文改为 `the current decision`；`client.js` 词典中彩蛋引号与「您」→「你」按 13.2.10 同步。

## 16. 验证设计

### 16.1 离线、四个宿主与真实安装

`tools/_host-resolve.mjs` 区分明确指定的宿主与整套缺席两种环境。`test/_host-gate.mjs` 按环境核对宿主用例的登记，不靠异常消息决定跳过。宿主包缺损、混用不同版本或模块初始化失败不能转成离线成功。

1. **共同前提。** 固定源码提交、包清单、安装工具及版本、实际 Node 可执行文件和版本（`^24.22.3 || >=26.13.1`），核对直接依赖、精确准入集合和可选 peer 声明。有锁文件按锁安装并核对摘要；无锁时记录本次实际解析版本和依赖树，不称已锁定。先运行 `npm run check`、`npm run check:encoding` 及不需要宿主的清单校验。离线也不能让缺少宿主掩盖声明错误。
2. **纯离线。** 在干净目录只安装声明的直接依赖及其依赖，不挂宿主解析钩子，排除上级目录、全局安装和环境注入的 DSH 包。不设置 `DSAT_HOST_MODULES`、`DSAT_HOST_VERSION`、`NODE_PATH` 或 `NODE_OPTIONS`。`npm run test:offline` 和 `npm run check:offline` 通过 `_offline.mjs` 核对模块查找路径、宿主专用包（含可选 peer `schemastery`）的缺席及直接依赖 `zod` 能否加载。纯数据校验、分段与预算计算、无需宿主的客户端状态、键盘操作及文案条件必须真跑。把纯逻辑与宿主导入分离，不能因同文件还有宿主测试就整文件跳过。确实依赖真实服务、预设基线或宿主包的用例先登记，再按需动态导入。只有事先分类的这些用例可跳过，每项带明确的缺席理由。`check:offline` 分别调用兼容检查和预设校验脚本，要求二者各退出 2 且给出指定缺席诊断；外层 `check:offline` 本身须退出 0。
3. **分别指定四个版本。** 每次用新进程设置 `DSAT_HOST_VERSION` 为完整 RC 版本（`0.3.0-rc.4`、`0.3.0-rc.3`、`0.3.0-rc.2`、`0.3.0-rc.1`）、`DSAT_HOST_MODULES` 为对应安装的 `node_modules` 目录。`npm test` 通过 `_host-hooks.mjs` 注册解析钩子，不回退查找其他宿主。读取实际 `@deepseek-ai/dsh` 的名称与版本和安装根，预期参数不能覆盖实测值。对照声明、导入和测试夹具枚举实际用到的包，核实 ESM、`createRequire`、动态导入、测试专用包和预设读取最终解析到的真实文件与所属版本。包含 `dsh-web-app` 的 `standard/cordis` 基线、解析它们的 `js-yaml`、编辑器及其 `yaml`。按该安装的依赖解析关系识别符号链接和包管理器存储，不只比较路径前缀。记录宿主安装清单、可用锁定信息、基线和受限适配入口摘要。错版、混树、指定目录无效、单包或内部依赖缺失、模块执行失败均失败，不转离线。每版 `npm run check:host-compat`、`npm run check:preset`、`npm test` 全部退出 0，所有用例实际运行，无跳过、取消或待办。
4. **按用例身份核对。** `tools/test-reporter.mjs` 按测试文件、完整层级和用例名登记身份，另计 `[host:文件名]` 分类。只有离线环境中的宿主用例可以按 `_test-policy.mjs` 指定的理由跳过。缺项、重复、空文件、错误跳过、待办或运行失败均不能通过。每份文件的排序结果与 `test/cases.json` 中的 SHA-256 对照；同名用例内部行为是否改变仍须查断言。`npm run test:record` 是更新清单的写入入口，不是普通验证步骤；仅在核实用例变化后使用，须有指定宿主、完整成功的汇总、无跳过且退出码为 0。变更后用同一清单核对四版和离线报告。界面用例另按 13.5 实测。
5. **实际安装。** 测试解析钩子不代表部署来源。四版用同一包，分别核对包内版本、安装来源与摘要、实际激活包和宿主依赖。用独立 HOME、随机回环端口和专用浏览器检查安装、升级、重启、停用与恢复；核对工具调用及最终结果，不能以源码、替身或静态样式代替。

**本轮返修的最小真实验证点（未触碰命令执行、沙箱与进程管理层）。** 新候选仍需在四版 Windows DSH `0.3.0-rc.1`–`0.3.0-rc.4` 上实际安装并核对包内版本、安装来源、摘要与实际加载插件身份（7.3、16.1 第 5 条），不能复用旧候选的安装结论；本轮受影响项逐项验证：① 设置页：浅/深色与 390px 窄屏，真实插件详情页滚动容器下保存条在设置区中段、滚过设置区进入宿主后续分组及页面最底部均贴齐可见滚动视口底（条底=视口底 0 像素漏字，390px 下按钮仍在视口内可点，用实际滚动容器 `padding-bottom` 与滚动位置截图/坐标核对）、滚到底不遮设置最后一项与宿主末尾信息、槽位随条出现/移除且宿主重渲染/离开详情后清理、无 DOM 测试环境走内联回退；只读页无修改无真实错误不出现保存条、只读页有草稿时保存按钮仍禁用（真机不可达时用 `hostWritable=false` 组件测试覆盖并在 16.3 记录缺口）；新勾选预设后立即设 Token 模式并一次保存生效；「全选／清空」一次批量编辑只触发一次预览、保存后生效；未修改合法数值框不显示复读行、`pollIntervalMs` 仍显示换算行；适用预设左对齐与刷新按钮样式。② 待答面板（**同样覆盖浅/深色与 390px 窄屏**）：多题等待窗口末题前题有效时显示「跳过并提交」并整批提交、前题漏填时显示「跳过」且只跳回漏填题；超时后逐题「补答此题／跳过此题」只提交当前题、未处理完的到期题保留可补答入口；多选空白自定义禁用提交、单选/多选/纯文本自定义开关点击取消与清空自动取消；宽屏与 390px 下顶栏「收起提问面板」靠右对齐；混合结果聊天卡按界面语言显示每题状态、无英文 `Skipped by the user` 框与内部术语、整批完成后面板干净收起（最终批次无成功确认行）。③ 完成卡：多作业合并卡每项名称/编号/状态行紧贴各自正文上方、同一作业多段只一条状态行、不重复编号，模型实际输入仍为 `agentLang` 原文；延后/读取失败卡同样成对显示。④ 真实模型冒烟：用选定测试模型完成一次多题提问（含跳过/超时补答）与一次双作业后台命令合并完成卡，核对下一轮实际模型输入、会话记录与页面显示一致。若本轮未改命令执行、沙箱与进程管理层，可直接复用上一轮 Linux 虚拟机、Docker 与无根 Podman 的命令/停止/等待/授权结论，不重跑 16 套 Linux/容器矩阵。

### 16.2 关键正反对照

| 编号 | 核对项 | 正例 | 反例 |
| --- | --- | --- | --- |
| V-PRESET-1 | 预设差异 | 差异恰好等于 1.2 表（含 `interrupt: true`） | 基线漂移、多出 `agents` 键、宿主行带 `toolName`、额外挂 `async_goal` 行 |
| V-VIS-1 | 隐藏入口按采纳判定 | 两预设新会话调 `job_output`/`wait_agent` 得 `UNKNOWN_TOOL`；自建预设同时挂 `async_wait` + 交付入口 → 隐藏；采用组合的 Agent 组稿里 `tool:jobs` 段是宿主前两句 + 本包收集句，无 `job_output` | `standard` 会话可调用；只挂 `async_list_subagent_models` 或只挂 `async_wait` 的自建预设被隐藏；宿主收集句进入采用组合的组稿；rc.3/4 `allow` 根滤掉 `async_workflow` 后仍按采用组合隐藏 |
| V-GOAL-VIS | `async_goal` 可见性 | 所有合资格内置和自建直调组合无需另挂工具行，按开关选择；PTC 清单、SDK、指引和调用路径都不提供；rc.3/4 `allow` 同时含 `get_goal`、`async_goal` 时直调照常继续 | 同名替换被当作原生；终端改变另一会话的可用性；PTC 暴露；关闭后新步骤仍含；rc.3/4 `allow` 只含其一、`[]` 或 `chat` 名单仍提供写入或指引 |
| V-D1-1 | 指引 | 顶部 `off` 时不发；`all` 对名单内预设发全部适用短句；`perPreset` 下预设 `off`/`all`/`custom` 各按其选择；只选通用句时 Native/PTC 都发，只选 PTC 句仅 PTC 发；依赖工具不可用的短句省略 | 名单外预设有记录仍发送；取消适用预设后仍发送；改写历史消息；`tools` 记录造成任何限制或诊断 |
| V-D1-2 | 隐藏与指引的步骤边界 | 自建预设切换、另一插件施加/撤销 `restrict` 发生在同一步骤内时，该步骤未执行的调用与重试都按原可见性成功，下一步按新状态；指引与隐藏来自同一快照；任何预设的工具清单与不装本包时只差 `job_output`/`wait_agent`（采用时）和工作流子代理的 `send_message`/`interrupt_agent` | 保存即 `restrict()` 使同一步骤调用 `UNKNOWN_TOOL`；新指引配旧隐藏状态；本包关闭 `schedule`/`workflow`/`plugin_*`/`cordis_inspect` 或据此拒收保存 |
| V-LEG-1 | 旧配置兼容 | 含 `enabled: true`、`guidance` 选择与 `tools` 关闭记录的文件冷启动不报错，注入与旧版一致，无任何工具限制；保存一次模式后 `tools` 原样保留、无诊断；`enabled` 非布尔值被忽略 | 启动错误；设置页出现修复项；旧 `tools` 仍生效或被静默删除 |
| V-SET-1 | 秒输入与隐藏字段 | 旧毫秒值含小数（`askTimeoutMs: 90500`、`defaultYieldMs: 1500`）显示 `90.5`、`1.5`，不改直接保存文件仍是原值；输入 `0.5` 保存为 `500`；只改 `minWaitMs`/`maxWaitMs` 可保存；`wait_ms` 示例等于夹紧后的 `defaultWaitMs`；`pollIntervalMs` 在高级设置且仍以毫秒输入 | 显示四舍五入后保存改值；`defaultWaitMs` 仍出现在编辑位置或阻塞无关保存；链式校验仍含 `defaultWaitMs` |
| V-CARD-1 | 完成卡片 | `uiLang`≠`agentLang` 时卡片折叠标题用实际简短名称（`label`，缺失才用 ID），每作业状态行用该作业的稳定 ID、同一作业只一行；同一消息进入模型输入的原文逐字节等于 `content[0].text`（正文本身未被改写，首行仍是 agentLang 的 `Job {id}: {status}`）；延后/读取失败卡片（只有 notes）同样按 uiLang 显示状态行；旧消息（无 `statusLine`）照原样显示 | 中文标题下仍有英文 `Job xxx: Finished`；卡片上没有稳定作业编号；正常有名称时同一编号在标题和状态行各出现一次；同一作业分两段时渲染两行；模型输入被改写；`sameJob` 的续取消息被误删首行 |
| V-LM-1 | 单供应商查询 | 给定 `provider` 时 `listModels` 只调用一次，结果完整或只标该供应商失败；翻页令牌在另一供应商变化后仍有效、在供应商列表或本供应商模型变化后失效 | 仍读取全部供应商；未列出供应商被当成目录为空；限定查询的失败被写成零匹配 |
| V-CLN-1 | 删除后的行为 | 设置 `state`/`preview`/`save` 回执无 `toolStatus`/`operations`；`wait.js` 的唤醒、迟到答案、补答与交付用例不改断言全部通过；`package.json` 不含六个对等依赖且 `check:host-compat`、V-LIFE-1 通过 | 删除后仍有调用方导入被删符号；等待或交付行为变化；安装时仍提示已删依赖 |
| V-RUN-1 | 目录与权限 | 三种 `workdir` 的实际目录；拒绝零启动 | 解析失败时在其他目录执行 |
| V-WAIT-1 | WAIT-01 与完成消息的配合 | 无工作不挂起、有工作挂起、插话打断；等待 A 时 B 结算：指定 A 不提前交回、B 的消息下一步领取一次；未指定目标只返回一次且收件箱无副本 | 排队消息打断等待；非目标作业的本包完成消息唤醒指定目标的等待；未指定目标的等待返回后下一步又出现同一正文 |
| V-WAIT-2 | 零等待 | 每个查询一次；总耗时 ≤ 上限 + 容差 | 零等待被夹到 `minWaitMs` |
| V-WAIT-3 | 时延测量 | rc.2 上三项读取的 p99 落在 1000 ms 的余量内 | p99 之和超过 700 ms 时调整设计值并更新附录 A |
| V-DELIV-1 | 首次等待与先于宿主捕获 | 直接结果含增量与最终结果；转后台后结算由本包先于宿主捕获：工作流大 `result`（> 1.9 KB，默认空流）、命令输出在 2048 字节两侧、小 `maxResultChars` 各一例，模型收到完整正文；自建预设只挂 `async_run` / 只挂 `async_workflow`（无 `tool-jobs` 行）时作业能启动并交付一次 | 转后台后重复正文；大 `result` 只剩宿主 `held`、模型收不到正文；无 `tool-jobs` 行时 `JOB_CONTROLLER_UNAVAILABLE` |
| V-DELIV-2 | 接管宿主通知 | 真实模型输入只收到一次完整正文、无 `job_output` 指引、仅替代可确认归属的失效通知，保留已有正文和无 ID 短通知；模型 `job_kill`、界面停止、组合无 `tool-jobs` 行、`completionDelivery: quiet`、等待取消或预算到期释放后结算、短输出、无输出、失败各一例；采用组合会话里其他生产者（原生 `run_in_background`、terminal）的作业同样接管；未采用组合会话的作业保持宿主原通知 | 重复正文或重复唤醒；采用组合时 `No new output.` 或 `Read its output with job_output.` 进入模型输入；采用组合会话里其他生产者的作业出现 `job_output` 指路；未采用组合会话的宿主通知被撤下；模型 `job_kill` 后仍收到本包完成消息 |
| V-DELIV-3 | 恢复 | 取消后点名恢复带「可能重复」；小预算续取超过两倍额度的无留存结果，逐段拼回原文；分别单挂命令和工作流，保留原生正内联阈值，十份缺口未续完时再创建并结算大结果，验证不拒绝创建、不要求另调工具、自动续送且正文不重复；读取失败可重试。关闭原生内联后首次读取失败，大结果仍须可取；核对延迟通知、无 ID、静默、唤醒次数与 teardown | 唯一正文被淘汰；重试只剩空读或隐藏工具指路；误撤、重复唤醒或仅报告未确认而无恢复途径 |
| V-AGENT-1 | 选模实时 | 保存名单后已有会话的下一次调用生效 | 用会话开始时的策略记录拒绝 |
| V-AGENT-2 | 路由查询三步 | 注册/可见/步骤允许分别报告 | 以目录可见冒充许可 |
| V-GOAL-1 | 逐请求许可 | 四处关闭不撤已获许可；按 L-5 对照原请求、同一步自动重试和下一步，核对重开、拒绝原因、目标写入及实际续轮 | 无许可重试仍有独立指引或写入；返回 `UNKNOWN_TOOL` 代替插件拒绝；向旧请求补发；只验证拒绝 |
| V-ASK-1 | 接管 | 两版直调和 PTC，默认 legacy、自建 timed 正值及 -1；插件期限能短于和长于原生期限；未接管沿用原生 | 原生无人接手期限提前结束；重复开卡；接管审批或计划评审；接管 rc.3/4 的 `timeout` 阻塞期限或 Computer Use 首次告知 |
| V-ASK-2 | 计时 | 改配置、同批手动和自动交错、多批和多页、触发后新批、超长计时；到期后补答 | 刷新后重复加时；新批继承加时；到期复活 |
| V-ASK-3 | 送达 | 有未答或主动跳过时，原调用正常结束后的第一次实际模型输入含一份独立状态；全答无未答状态，可能有同名项说明；取消无结算通知 | 只入队或领取即报告送达；通知冒充授权 |
| V-ASK-4 | 输入法与加时触发 | 组合期禁止提交，失焦不补发；两批分别首次主动聚焦和直接编辑，各延长一次 | 组合期误提交；恢复焦点、只读、自动展开或手动加时触发自动加时 |
| V-ASK-5 | 只读记录 | 一批三题分别自定义、主动跳过、到期未答，另批三题均未答。直调和 PTC 在原步骤不展开详情即能读出共三题、已答一题或零题，核逐题状态和原生摘要说明；对照模型输入、重连、翻页、嵌入、停用重装及其他提供方 | 只见原生分母或消息；须展开程序才能知题数；跨会话错配；取消误标；补答覆盖初次结算 |
| V-ASK-6 | 审批与补答 | 先收一道到期题，再让同会话执行需审批的操作，对比启用前后的详情与操作。分原生隐藏输入区、原组合保留输入区两种，核草稿、开合、未确认动作、排队、期限及恢复；另核计划评审和原生题。有真实待答并存时核优先级 | 遮挡审批或误操作；提问移入聊天区；强制收起正在编辑的补答；原能使用的输入、排队或恢复失效 |
| V-ASK-7 | 操作确认 | 两种加时、提交、跳过与暂停/恢复分别核对快慢、未发出、拒绝、回执丢失、断线、刷新、题离场、稍后确认和无可加时；自动与手动结果可辨 | 倒计时变了就判成功；提示消失或误导重发；后台通知异常冒充用户操作失败 |
| V-ASK-8 | 终止 | 首帧前已到期、持有后越过原生期限、正常释放、取消、停用和卸载，检查实得结果及残留等待 | 正常结束误报取消；提前释放触发原生超时；取消被改成空答案成功 |
| V-ASK-9 | 同名选择 | 两版直调与 PTC：单选同名第二项、同名多选两项及自定义、混合未答、超时后补答；对照选择、工具原标签、记录、原生回看、通知和首次实际模型输入，比较完整同名题与普通全答题；另验同一程序能按不同名称执行正确分支，名称相同时核实提问前的两语指引和程序当时收到的结果 | 凭同名选项猜测许可；只在元数据里能区分；按标签合并；原生可能多勾选时缺少实际序号、说明或核对提示；补答再发初次状态 |
| V-ASK-10 | PTC 总预算 | 对照两版直调及限时程序的倒计时提示，按实际 `run_code` 声明和三个时长验证足额预算下的等满、加时和提前答完，显式呈现结果；再验外层先超时、主动取消、程序先退出与子结果已结后父程序失败 | 用子调用日志冒充模型输入；加时延长父程序；父取消产生可补答或未答通知；未设预算却保证等满 |
| V-ASK-11 | 全答与归属 | 两版直调和 PTC 对照接管与未接管的同一题及相同返回，分别选 A、自填 A、多选两者；核对初次显示、存储失败、断线重开、重装、跨会话、清理和撤权 | 同文被合并；普通全答多发通知；未接管的记录新增展示、改变原生分组或折叠；持久化题目正文或补答队列 |
| V-ASK-12 | 原生提醒的其他消费者 | 两版启用 CUA 时核对本包待答、实际原生审批、计划评审及原生普通题；`timed` 分别查等待中的原生回答按钮和结算后的只读回看，比较原生提醒与真实待答 | 选择器抛错；误进审批；将回看误判为本包待答或二次提交；掩盖原生按钮的实际结果 |
| V-ASK-13 | 发现和权限 | 两版真实网关对照 owner、只读、按动作授权和无权主体；未打开会话的新题、同时可见与不可见的会话、撤权、换代、断线、旧帧晚到，核对发现、详情流、回执、记录、提交、跳过、两种加时、暂停与恢复计时 | 未授权会话或题目泄露；读权变写权；跨主体取回执；列表按全局权限放行所有项；撤权后出现旧内容或继续加时 |
| V-ASK-14 | 实际执行归属 | 直调跨步重复调用 ID，PTC 跨步重复根与子 ID；同题同文不同选择，前次成功后次取消及反向，换页仅有结果、补齐开始、重开及超出实际转存上限的完整自定义回答，分别核对直调与 PTC 程序、已授权会话、撤权、正常刷新、会话退出和重启后可恢复范围 | 合并两次结果、串批、伪造答案、把截断结果当作完整记录、按伪造定位文字读取文件、绕开保护性过滤或泄漏其他主体答案 |
| V-ASK-15 | 部分加时与中途终止 | 多批手动加时核成功、失败、未确认各批反馈及实际期限。多题先交一题再取消或停用，区分确未送达与不明。保留草稿、附件及排队消息时停止，核事前说明、原回合、运行中作业、无权限、原生按钮和快捷键恢复 | 全局失败掩盖成功；已结束批次复活；单题受理冒充整批已返回；自动改投；必须发出或清空草稿才能停止；误停后台作业 |
| V-ASK-16 | 连续编辑与排队 | 普通文字选区、中文输入法选字及尚无已确认文字时分别收到新题。核标题、时间、焦点、选区、候选文字和后续编辑，保持收起及展开各排队一次，核实际入队次数与下一轮收到的原文，再作答时保留另条消息 | 抢焦点、改选区或候选；暂停、失焦或发出后又打开；排队误作答、加时、审批或唤醒；消息重复或丢失 |
| V-ASK-17 | 开合与提醒 | 当前会话空闲收新题、主动收起后再来题、切换回来、刷新与断线恢复；另一会话和同一会话多批，检查标题分别计数、最早期限、播报、旧题不重开、编辑原题不切换。到期默认收起与作答中到期分别核实 | 缓存冒充实时计数；新题撤销用户收起；已展开补答反复开合；补答触发待答提醒；其他会话抢焦点或重复播报 |
| V-CONF-1 | 装载期放宽 | 非法持久值冷启动后行仍 ACTIVE、设置页可打开、降级清单含原值与生效值；`settings` 只标一次 volatile、`describe().schema` 可 JSON 往返 | 范围校验或子字段 `.volatile()` 放回 schema 后行失败、设置页消失；`transform` 回调使 `describe()` 失败 |
| V-CONF-2 | 来源、保存与清除 | 按 2.5、13.1 核实同值自定义、原层键删除、分散保存提示与单项撤销、复制结果和修复后生效 | 用继承值填回；误删另一层；把预览或回退值当成有效开关；只验拒绝 |
| V-CONF-3 | 原子保存与目录 | 两个浏览器冲突时后保存者恢复并保留草稿；目录读取失败仍显示已保存项和未保存的勾选，能查看、取消选择或撤销草稿；目录恢复后逐项核对 | 默认值冒充生效值、失败显示为空列表或丢失草稿 |
| V-LIFE-1 | 安装与依赖复用 | 开启 `autoInstallPeers` 的 profile 无重复宿主树、无脚本授权 | 靠删除声明消除提示 |
| V-LIFE-2 | 四版加载 | rc.4、rc.3、rc.2、rc.1 各一轮完整核对 | 用一个版本的证据代替另一版本；按 RC 编号反推配套包版本 |
| V-LIFE-3 | 热更 | 监听不重复注册、作业不被误杀；`tool-jobs` 行热更触发 `tools/change` 后限制与段遮蔽仍正确 | 生产者行替换杀后台任务；重入使限制重复施加或半数解除 |
| V-LIFE-4 | 整包停启与目标继续 | 只打开标准或自建直调会话也能在重新启用后按当前开关继续原目标；多个预设并存时不依赖打开顺序 | 停用时新请求仍能写入；需重存或先开随包预设；停用期间改为关，重新启用仍按开处理 |
| V-SF-1 | 静默失败 | 三类样本的实际提示 | 把空输出判定为失败 |

**设置与目标继续的九项进程内用例。** `test/settings-goal-loader.test.mjs` 通过宿主 Agent 循环和目标服务核对原会话的请求。对照模型适配器收到的清单和独立指引、原生 `get_goal` 返回的引用与尝试调用 `async_goal` 后的目标。允许时要求同一 ID、修订加一、`active/armed`、已用轮次和上限不变；不允许时目标不变。

| 用例 | 关键对照 |
| --- | --- |
| 1. 恢复默认模型 | 另选模型后开启，再选回原默认模型。本行前移不影响继续目标，旧版本草稿不能写入。请求中途关闭不撤销当次许可，后续请求按关闭、再开启分别判断。 |
| 2. 设置分散保存 | profile 开启，HOME 只设语言。只改下层开关，在重新加载前后分别发请求；再改 HOME 语言，核对两项来源与实际效果。 |
| 3. 尚未采用 | 对照草稿预览、`resolveConfig` 试算、编辑器已写入但尚未加载和保存完成后的请求。 |
| 4. 非法值与修复 | 开关改成字符串或整段设置损坏，不能沿用上次的开启值；修复并采用后恢复。 |
| 5. 本行已采用 | 本行从关改为开，后续重载监听器抛错；对照实际运行值与新请求。 |
| 6. 自建直调预设 | 不挂本包基础工具，保留分散设置，分别停启整包和宿主行；再在整包停用期间改为关闭，核对重新启用后的请求。 |
| 7. 无关兼容记录 | 保留其他包的版本豁免记录，停启整包，核对记录和原会话的目标操作。 |
| 8、9. 两会话并存 | 用 `dsh-async-create` 和 `dsh-async` 各建一个会话，两次测试交换创建顺序。停用 `dsh-async-create` 声明后停启整包，核对已有 `dsh-async` 会话的请求、另一声明的停用状态、方案补丁和会话退出后的预设修订数。 |

**实装另验。** 上述用例使用脚本化模型传输和内存会话，未驱动自动续轮，也不开启方案文件监听。按 16.1 在四版保留真实文件监听，用正常入口完成需求 8.5 的三项任务。分别只用 `standard`、自建直调预设和多会话组合停启整包，核对停用期间及恢复后的首个请求。保留 profile 与 HOME 两处原配置更新插件、重启同一实例，再从设置页和文件分别改值。核对两份文件、页面反馈、实际模型输入、原目标写入和后续轮次。连续停启、更新失败恢复及卸载另查监听释放，不从预设修订数推断。

**提问面板与暂停的核对项。** 以下各项逐项核实：

- V-ASK-P1：四个 RC 的 `remoteAccess` 对 `pause`/`resume` 端点的默认判定与 `extend` 相同。
- V-ASK-V1：`--dsw-specific-input-major`、`--dsw-elevation-panel`、`--dsw-radius-xl/md/lg/xs`、`--dsw-alias-bg-module-platform`、`--dsw-specific-sidebar-nav-item-active-accent`、`--dsw-alias-button-info-fill`、`--dsw-alias-label-primary-foreground`、`--dsw-alias-label-caption` 在 rc.1–rc.4 主题中存在。
- V-ASK-P2：限时程序（PTC）内提问暂停不延长外层程序时限，程序先结束时批次取消且不可恢复。
- V-ASK-P3：多页面同时暂停/恢复同一批，各自回执正确、期限只平移一次。
- V-ASK-P4：暂停期间刷新页签，重连首帧显示暂停状态且不重发在途操作。
- V-ASK-P5：暂停批次在 `askStopTarget` 的批次集合内，停止当前回合仍取消它。
- V-ASK-P6：`ask.notices` 在暂停批次结算时的初次状态通知与未暂停时相同。
- V-ASK-P7：`autoExtend` 的 `amount` 与设置快照一致，设置在点击后变更不影响已受理的量。

### 16.3 证据的边界

- 源码审读不证明运行行为。宿主相关机制用对应版本的进程内测试或实际安装核实；需要真实操作和最终结果时不能只用替身。
- 复用运行证据须核对运行代码、宿主接口及相关配置条件（需求 7.3.2）。局部成功不外推为四个版本整体通过，未取得的正向结果仍须验证。
- Linux、真实读屏与输入法、精确取消窗口等缺口按需求 7.3.2 如实保留。
- **本轮验证缺口（不记为实现缺陷）：** ① 盲测环境中的 Windows 受限沙箱/ACL 限制直接启动命令，JOB-01 的多作业合并完成卡（含同作业多段合并、名称+编号+状态行成对、延后候选卡）尚待补齐真实模型/真实完成消息的盲测画面与模型输入对照；设计与组件测试覆盖 `source.entries`/`noteEntries` 结构，真实完成卡以补测为准，不据此判实现失败。② 真实机只读插件详情页在测试条件下不可达（回环本机页面可写），SET-02 的只读页无修改不渲染保存条、只读有草稿保存禁用、只读有真实校验错误仍显示修正说明由 `hostWritable=false` 的组件测试（`react-dom/server`/现有夹具）覆盖，待有真实只读部署条件时按 13.1 验证点补真机核对；该验证缺口不阻断其他已实测项。

### 16.4 测试同步清单

按文件列出删、改、增；需求 9.1 列明的极端情况不补用例。改写后的文件用原名，便于 `cases.json` 对照。

| 文件 | 删除 | 改写 | 新增 |
| --- | --- | --- | --- |
| `guidance-controls.test.mjs` | 「both workflows have independent controls…」「operation feedback identifies each affected entry…」「unavailable tools allow only undo…」及所有 `tools`/`schedule`/`toolStatus` 夹具 | Escape 关闭帮助、三种清除的可访问名称、撤销与范围、`boundPresets` 取消勾选后草稿保留、只读视图、损坏项清除控件——改为 `TokenGuidanceBlock` 的顶部模式、预设模式与短句夹具 | 三档分段切换只写 `mode` 一条操作；`perPreset` 列表随草稿 `boundPresets` 变化且取消勾选不产生 `unset`；`custom` 才展开 16 条；「原文 ▾」与预览语言标注；清除前说明与实际保存后 `mode=off`；取消勾选已生效指引的预设时显示 5.7.6 提示（按生效值判定，勾选/取消草稿往返仍正确） |
| `guidance-step.test.mjs` | 「inventory follows injected services…」「stock PTC offers first-use controls…」「opaque program bindings cannot establish query availability」「operation reports isolate presets…」「tool supply snapshots become untrusted…」「stock PTC snapshots stay stable…」 | 「turn/start applies recovered settings…」的夹具改为新形状；「step declarations gate instructions…」加 `delegateClearly` 的父作用域核对 | `all` 发全部适用短句、`perPreset` 预设三档、依赖工具缺失时省略；任何设置下工具清单不变 |
| `settings-sparse.test.mjs` | 「unavailable tools reject new restrictions…」「an inherited equal value cannot authorize a new HOME restriction…」「new restrictions are refused while tool supply changes…」 | 「legacy complete arrays… clearing all choices preserves the switch」改为清除后顶部 `mode` 为 `off`；「invalid nested records…」加 `mode` 行；「runtime invalid guidance arrays…」加非法 `mode` | 含旧 `enabled`/`tools` 的文件：换算、忽略、保存后 `tools` 保留；`clearPresets` 连旧 `enabled`、`tools` 与顶部 `mode` 一起移除，保存后本组为默认关闭 |
| `settings-save.test.mjs` | 词典断言中 `guidanceAndTools.enabled`、`.schedule` 两行；`millisecond readouts…` 用例改为秒输入 | 「a damaged guidanceAndTools value…」「a real-shape degraded top-level guidanceAndTools issue…」夹具改形状；「the footer save-failed label stays empty…」改为保存条无失败标签；「one save-block row per conflict…」并入保存条 | 秒输入往返（`1500`↔`1.5`、`0.5`→`500`、`1.5`ms 显示「小于 0.01 秒」）；保存条在有修改/有错误/干净三态的渲染与可访问名；保存条 portal 槽位（有 DOM/createPortal 时挂到滚动容器末尾、条不渲染时移除、宿主移除槽位后重连、卸载清理；无 react-dom/DOM 走内联回退）；「放弃」调用 `discard`；5.7.6 四句替换旧键，词典不含 `preset.impact.guidance`/`tools`/`both` 与「工作指引和工具设置」；SET-01 新勾选预设的 mode/guidance 草稿经 `fieldAccess` 可写并一次保存；SET-02 只读无修改无真实错误不渲染保存条、只读有草稿时保存禁用、有真实错误仍显示修正；`previewPending` 期间（如全选/清空或切换预设后的等待预览）保存条保持「有未保存的修改」、不出现「请先修正这些设置。」/转到按钮、保存按钮禁用，预览完成无错误即可保存、有真实错误才显示修正（状态投影/组件测试覆盖，若无法直接触发状态则以 `makeSaveBar` 投影用例覆盖）；数值去复读（干净隐藏、脏值/非法/未知/换算保留）；「全选／清空」一次批量编辑只触发一次预览、草稿与撤销；适用预设左对齐/刷新按钮结构；`node tools/sync-approved-copy.mjs --check` 与稳定键解析；SET-03 手改 `minWaitMs > maxWaitMs` 在页面、装载与运行期均报冲突 |
| `settings-layers.test.mjs`、`settings-position.test.mjs`、`settings-goal-loader.test.mjs`、`repair-lines.test.mjs`、`settings-damage.test.mjs`、`guidance-capture.test.mjs`、`route-bindings.test.mjs` | `guidance-capture` 的「关闭工作流」对照（`entry.tools.asyncWorkflow = closed`） | 夹具中的 `enabled: true`/`tools` 改为 `mode` 形状（`settings-layers:48`、`settings-position:121–141`、`guidance-capture:36–46`、`route-bindings:129–130`、`repair-lines:61–92,193,225`）；`repair-lines` 的 `schedule` 枚举行改为 `mode` 枚举，`normalizeGuidanceTools` 改为 `normalizeTokenGuidance` | `repair-lines`：`mode` 叶子的允许值原文 |
| `delivery-host.test.mjs` | 「only the plugin workflow switch preserves delivery…」中「关闭工作流」前置与「只有本包限制」的补回断言 | 同名用例改为 1.5 采用判定的 (a)–(e)（无本包限制的四种对照） | — |
| `tool-refresh.test.mjs` | — | `wait_ms` 示例断言改为夹紧值（`minWaitMs`/`maxWaitMs` 不同于 `defaultWaitMs` 的夹具） | — |
| `routing.test.mjs` | — | 「catalog failures are incomplete…」改用单供应商夹具 | V-LM-1 的三组对照与令牌 |
| `delivery-slices.test.mjs`、`delivery-ptc.test.mjs`、`delivery-notice.test.mjs` | — | 断言 `statusLine` 在 `!sameJob` 时等于正文首行、`sameJob` 时为 `undefined`；`noteEntries[i]` 增加 `label` 与 `text` 且正文逐字节不变；`label` 为空白/缺失时规范化为 `jobId`，非空时取 `view.label` | 多份交付的 `completionMessage`：`entries[i].statusLine`/`label` 与正文逐字节不变、同作业多段合并为一组且只一条状态行；只有延后的 `notes` 卡片写入 `noteEntries[i]` 的 `label`+`statusLine`+`text`，名称+编号+状态行成对渲染、附加汇总句不配对；无 `label` 的旧消息回退编号；已交付加延后的混合卡片两类条目齐全；模型输入逐字节不变 |
| `ask-server.test.mjs` | — | — | 暂停与恢复（`timerStub` 推进时间）：暂停后推进超过原期限不结算、`state()` 带 `paused`/`remainingMs`；暂停后触发已排队的 `arm` 回调不重排、不结算，且 `history.revision` 递增；恢复后新期限等于恢复时刻加剩余时长，`history.revision` 递增且 `history.expiresAt` 等于新期限；重复 `pause`、对运行批次 `resume` 幂等；已过期限未结算的 `open` 批次 `pause` 回执 `rejected` 且批次转 `expired`。多批：只暂停目标批次，其他批次照常到期；`discover()` 全部暂停时 `expiresAt: null`，否则取最早运行批次。到期、取消、停止当前回合、父程序结束：已到期批次 `pause` 回执 `rejected`；暂停中取消仍结算为 `cancelled`，之后 `resume` 回执 `rejected`。加时：暂停批次手动加时 `excluded` 且期限不变；`manual`、`pauseClicked` 批次的 `autoExtend` 回执 `excluded`；`extended` 行带 `amount`；`history.manual` 在手动加时成功后为真。帧与回执：`follow` 帧携带四个新字段；`pause`/`resume` 的 `operationId` 去重与 `receipt` 查询；`toggle()` 先 `check()`；`authorize` 对无 `extend` 授权的分享视图拒绝 `pause`；ASK-02 `toggle` 跨会话拒绝回执不含 `question`/`expiresAt`/`revision`/`remainingMs`、同会话正常；ASK-03 `ask-status` 的 `source.records` 含每题结构化状态/答案且 `content[0].text` 与 `entries` 不变 |
| `ask-client.test.mjs` | `askMoreBelow` 两条用例与「the question list scrolls independently of the title and below-list hint」 | 凡在 `AskItem` 内查找 `ats-ask-submit`/`ats-ask-skip` 的现有用例改为渲染 `AskPanel`（沿用 `setup()` 与 `flatten()`）；`Typert descriptors` 用例的方法列表加入两个新方法（仍只有两个可取消流）；旧「用户选择不答」词典断言改为 5.7.8 修订文案（`ask.record.*`/`ask.transcript*` 等） | 单题渲染：正文只有一个 `ats-ask-q`；pager 的 `1 / N`；单题无 pager；当前题离开集合后游标后移；pager「上一题/下一题」移动游标且不发写请求。自动切题：单选指针点击后游标到下一题、无写请求；末题不切；键盘激活不切；多选与自定义不切。草稿：切题往返后选择、自定义文字、跳过位保留；刷新后从 `sessionStorage` 恢复 `skipped` 与 `cursor`；跳过后返回改选或输入会清除 `skipped` 并按 `answer` 发送，多选自定义徽章切换同样清除 `skipped`，再次点「跳过」仍按 `ignore`。提交：当前题无效时主按钮禁用；本批有未处理题时点击不发送并定位；有效时并行发出 `answer`/`ignore`，`operationId` 各异；一题被拒后再提交只发该题；全部受理后回执行逐字。读数：`formatCountdown` 对 59 900、60 000、61 000、125 000 毫秒的显示结果；无小数；标题收起态显示；`formatDuration` 对 180 000、45 000 毫秒分别显示「3 分钟」「45 秒」。暂停：目标批次选择（展开态当前题、收起态最早运行批次、全暂停时第一暂停批次）；`paused` 帧后头部「已暂停 · 等待回答」且不显示倒计时；`pause` 在途锁住加时与暂停按钮；离线 `data-locked="offline"`；`rejected`/`unknown`/未发出各自的行与可重试句；断线后在途 `pause` 不重发，重连后只读核对；一暂停一运行混合批次时提醒定时器只按运行批次安排，暂停批次的过去期限不触发 1ms 重绘；全暂停的 `discover` 行不设到期定时器。自动加时：首次可信 `focusin`/点选触发一次并写 `s.toast`；`manualExtended`、`pauseClicked`、`paused` 不发送；程序 `focus` 与草稿恢复不触发；`excluded` 回执无行无提示。彩蛋：精确相等显示、改一字消失、不影响有效性。输入法：组合期点「跳过」发送 `ignore`，点「提交」被禁用并显示 5.7.7 提示。输入框：初始高度不小于 72px（三行）且 `rows>=3`。词典：5.7.7/5.7.8 新键（`ask.skipAndSubmit`、`ask.skipThis`、`ask.answerThis`、`ask.record.*` 修订值、彩蛋直角/弯引号等）逐字正向断言，旧「用户选择不答」/「DSH 摘要…」键不再存在；13.2.10 新键（`ask.prev`、`ask.pager.prev/next`、`ask.countdown.seconds/minutes`、`ask.pause/resume/paused`、暂停/恢复八句、`ask.skipDraft`、`ask.customEntry`）逐字正向断言。收起态：现有会话级加时回执行用例（`ask-client.test.mjs:219`、`:943–946`）保留，并扩展到收起态 `pause`/`resume` 的 rejected/unknown/未发出仍显示在 `.ats-ask-headrows`。恢复与旧帧：`resumed` 回执先按行内 `expiresAt` 恢复读数，随后旧帧到达不得把已恢复的批次翻回暂停态（按 `history.revision` 丢弃更旧帧）；已跳过末题按 `askDraftValid` 可提交；已跳过的题显示 `ask.skipDraft` 状态行、任何作答编辑后消失；游标跨批次移动只换当前题、不清其他批草稿。权限：无 `pause` 权限不渲染按钮。本轮新增：ASK-01A 末题「跳过并提交」文案与整批提交、前题漏填只标跳过并跳回；补答期「补答此题／跳过此题」仅当前题请求且不发送同批其他草稿、`answerDraftValid` 排除 `skipped`；ASK-01B 多选空白自定义禁用提交与 `askDraftValid` 真值表、单选/多选/纯文本自定义开关点击取消保留文字与清空自动取消；`noteDraft` 投影签名变化立即 `notify`——多选已勾预设+空白自定义开关后同一快照 `submitDisabled` 即 true，取消/补非空文本即恢复，清空自定义输入即禁用，非空文字续输不逐键通知；ASK-03 混合结果聊天卡按 `uiLang` 展示每题状态（来自 `source.records`）、无英文跳过框与内部术语、整批完成后面板直接收起且无操作流水/过期轻提示、仍有未展开 `expired` 题时保留可补答入口；收起按钮 `.ats-ask-collapse` 的 `margin-left:auto` 结构断言 |
| `ask-record-ui.test.mjs`、`ask-notice-view.test.mjs` | — | — | `buildViewNode` 对完整作答且无同名的记录返回 `null`；`skipped`、`expired`、`incomplete`、同名四种各返回节点，文案按 5.7.8 修订原文（`ask.record.*`/`ask.transcript*`）；混合结果卡按 `uiLang` 展示每题状态、无内部术语/英文跳过框；`late`/`reminder` 仍按现有 `source.text`/`agentLang` 分工不变 |
| `guard-binding.test.mjs`、`preset-ui.test.mjs`、`preset-cascade.test.mjs`、`tool-refresh` 其余、`delivery-wait/recovery`、`workflow*`、`goal`、`baseline`、`command-boundaries`、`job-slices-offline`、`validate-preset` | — | 取词改稳定键后原断言不变（文案逐字一致）；`workflow.test.mjs` 与 `routing.test.mjs` 不再按行号取词，改用 `namedText` 或具名 helper 断言 | — |

**本轮边界（不纳入必交）。** 不改命令执行、沙箱与 Linux 进程管理层；不改 `docs/requirements.md` 与面向用户的公开文档（`README.md`、`README.en.md`、`CHANGELOG.md`、`docs/user-reference*.md`、`docs/issues.md`，后者由验收主代理维护）；不恢复已删除功能、不扩大 §9.1 排除范围；SET-04（手改损坏 YAML 且全局关/全开时定位隐藏预设行）仅在「转到第一个错误」可顺手切到自定义视图且不增加状态机时作为可选；L-15（混语完成卡附注提示词随界面语言）仅在按现有字段轻量映射且不大改服务端协议时作为可选；两项均不阻断发版。

客户端新用例（保存条、秒输入、完成卡片、Token 块、提问面板）用 `react-dom/server` 或现有 `settings-save`、`ask-client` 夹具做结构断言；真实浏览器核对按 13.5。提问面板的真机盲测（独立盲测者，桌面与 390px、深浅主题）按 13.5 逐项操作并核对实际状态：提交后下一轮模型输入含答案；跳过后收到状态消息；暂停后超过原期限仍能作答并送达；恢复后倒计时从剩余时间继续；记录卡只在四种情况下出现；顶栏显示后台任务与子智能体数量而输入框上方没有第二条状态条。改写后 `npm run test:record` 重录 `test/cases.json`，核对只有预期文件变化，再按 16.1 在四版与离线各跑一遍。

### 16.5 公开文档改动清单（交验收主代理）

当前公开文档描述的是 0.2.14-alpha.2 的动态关闭工具与毫秒设置页。需要更新的位置：

- `README.md`、`README.en.md`：功能列表中「工作指引与工具关闭」改为「轻量模型 Token 消耗优化」（三种模式、只对适用预设立即生效、默认关闭、参考 `dsh-flash-presets`）；删除按预设关闭定时任务/工作流/插件管理/插件市场/Cordis 工具的说明与截图；设置页说明改为秒输入与吸底保存条；完成消息说明补「卡片按界面语言显示状态」；对等依赖列表如有列举，删除六个已删项。
- `docs/user-reference.md`、`docs/user-reference.en.md`：设置页章节（分组顺序与默认折叠、八个秒输入字段、`pollIntervalMs` 在高级设置、`defaultWaitMs` 不再显示、三档模式与按预设自定义、清除本组全部自定义设置、取消勾选已生效预设时的提示）；Token 消耗优化章节替换工作指引与工具章节（旧配置兼容一句：旧 `enabled`/`tools` 记录继续读取、`tools` 不再生效）；完成卡片章节（含延后/读取失败卡片按界面语言显示状态）；提问面板章节补单题节奏、草稿须点「提交」才发送、切题/刷新只保留草稿、暂停与恢复计时；`async_list_subagent_models` 的 `provider` 参数说明补「只读取该供应商」；故障排查中删除「设置已保存，但插件未能关闭这个工具」与供应状态相关条目。
- `CHANGELOG.md`：0.3.0 线条目——移除动态关闭工具、新增三档模式、设置页秒输入与吸底保存条、完成卡片按界面语言、`async_list_subagent_models` 单供应商读取、删除六个对等依赖；旧配置兼容说明。
- `docs/issues.md`：删除供应状态与补回判定的未结项（如 L-14 对应条目）；新增 L-15（完成卡片事实行仍按 `agentLang`）、`ask-status` 系统通知显示模型 JSON 原文的既有缺口、修复区旧内部字段 `defaultWaitMs` 的名称确认（现用「defaultWaitMs（仅内部兼容）」，需验收方定名或补 5.7.4 文案），以及「`askTakeover` 说明去掉审批免责句」的核对项。

## 17. 适用范围与未解决的限制

### 17.1 通知替代范围

仅对已采用本包等待与交付组合、所属会话有权访问的作业，按需求 2.2.5 替代失效的原生完成通知。原通知的静默、延迟和唤醒不变，已有正文不重复，撤下失效指引不丢结果。自建预设的维护者决定采用哪些工具，不由插件改写组合。

### 17.2 宿主限制与待解决事项

- **同文件多条记录。** 公开保存方法不能指定记录。2.2 的适配限定了编辑器版本、实现和可修改的记录。别名、共享锚点、会改变未编辑项的清除或无法确定原位的操作可能被拒绝。四版实际安装后分别核对保存、回滚、草稿撤销及重启；不把手工编辑当作正常入口。
- **文件与运行值可能暂时不同。** 宿主若在通知插件前读取文件失败，插件不会仅因文件变化而切换开关。应区分尚未采用的文件内容与本行同步时发现的损坏或读取失败（2.3）。目标写入和同一步重试另有 L-2、L-5 的限制。
- **必要回执及恢复。** 7.3–7.4 说明超长不可截编号、不可延后回执总量、上限 1 的双单位字符及单挂缺少显式恢复入口的冲突。长答若只剩转存预览，当前会话与重开后的读取限制见 13.2。这些均非已批准的范围例外。

| 编号 | 限制 | 用户所见 | 恢复或替代 |
| --- | --- | --- | --- |
| L-1 | PTC 顶层不列程序绑定，实际根查询依赖两版内部实现（1.2） | 无法核实根或绑定时，不能从单一入口推断某条指引适用或组合已采用：该短句省略、按未采用处理 | 分别核实预设供应、本步 SDK 和真实调用。未知时不宣称工具可用，也不新增限制；自建组合的正常使用仍须验证 |
| L-2 | `goals.resume` 不接收调用许可和取消信号（10.4） | 入口核对后发生的取消或资格变化可能来不及阻止写入；关闭本就不撤销该次许可 | 执行入口核实后同步调用，宿主仍检查目标引用和轮次。结果不明先查状态，不重试 |
| L-3 | 卸载后已启动的作业继续运行，宿主 `dsh-tool-jobs` 对它们发完成通知（7.5） | 通知正文指向 `job_output`：卸载后新步骤该工具恢复可用，`tool:jobs` 段恢复宿主原句；已捕获步骤派发已撤下的定义时得到 `UNKNOWN_TOOL` | 作业本身不受影响；用户参考按实际行为说明 |
| L-4 | 无浏览器连接时提问接管仍到期结束并只返回现有答案（11.5） | 没有面板的用户看不到题，Agent 得到「等待已结束，用户没有回答」 | 这是能力限制；有浏览器时面板是唯一作答入口 |
| L-5 | 两版在同一步自动重试时原样复用清单且不能更新声明（10.3） | 需求 3.5 已批准：仅原合资格直调重试可保留旧声明及其中的说明，不沿用旧许可；无许可时撤下独立指引，按 `agentLang` 拒绝调用，不写入 | 按需求 8.5 核对清单确实复用、许可和实际结果，下一步按新设置；PTC 无例外 |
| L-6 | `tool-jobs` 启用内联时可独占 `pending.held`，只有 `job_output` 可取（`:527–535`），`tools.execute` 仍按当前主体可见入口解析 | 已批准：自建预设采用组合并挂载该行时须显式设 `inlineOutputBytes: 0`，省略或正值不受支持；独立功能不要求改配置 | 两随包预设直接设零，不改用户配置或全局行为。另测外部无 ID 短通知：无等待时正文可达，同名作业互不混淆，静默不额外唤醒 |
| L-7 | 两版原生摘要只统计 `answers`，`timed` 回看按标签勾选（`QuestionComposer.tsx:72–99,725`） | 三题只答一题可见 `1/1`，全未答可见 `0/0`；同名项可能多勾选，预设和自填同文也难区分 | 按需求 4.1、5.7.8：完整作答且无同名项时沿用原生回复气泡；其余情况在同一步另列只读记录（13.2.9），显示真实总数和已答数，分别标明实际选择与自定义答案，同名项加序号核对说明 |
| L-8 | 两版原生卡可隐藏输入框及其 dock（13.2） | 原生审批期间可能同时看不到补答面板，期限照常计算 | 仅随原输入区隐藏和恢复；不移往聊天区。原组合未隐藏输入框时保留编辑、排队和答题，不强制收起补答 |
| L-9 | 两版 PTC 外层程序可早于提问期限结束（11.1） | 默认预算可能在倒计时结束前取消提问，加时不能延长 `run_code` | Agent 指引按实际声明预留预算；限时程序发起的待答题按 5.7.7 提示一次，取消不转补答 |
| L-10 | 两版 PTC 程序只取得原生 `selected` 标签数组（`ptc.ts:587–596,722–726`），拿不到下一步才进入模型的同名项说明 | 当前程序不能凭单个 A 判断选了哪一个 A。即使模型在下一步能区分，也不证明同一程序已能据此分支 | 需求 4.2.4 已明确：提问前按 3.3 指引，需立即采取不同动作时用不同名称。不能区分就不按该答案行动，不视作许可。保留合法同名题及原生返回；首次后续模型输入另按 11.2 说明真实选择 |
| L-11 | 两版 `timed` 原生行仍可显示回答按钮；原生只读回看发布优先级 1 的交互（13.2） | 接管期间该按钮只能切换详情；原生回看时会话项可能显示「待回答」，不代表能再提交 | 原生交互由宿主处理。只读记录不触发本包提醒，不提供提交入口；按真实等待状态发布或撤回本包提醒，不撤别人的提醒 |
| L-12 | 客户端点击与服务端到题、结算及设置变更没有共同的原子顺序（11.2） | 误差区间内可能少加一批；已结束的题不能复活 | 按点击时刻取目标和配置；无法判序时不执行受影响项并注明该批未加时，部分成功按 4.3 逐批反馈。漏加按未满足原目标登记，不改用请求到达时间 |
| L-13 | 本包提醒生效期间双 Esc 不生效，有消息草稿时原生主按钮可变为发送。卸载后本包面板消失 | 停止当前回合可取消尚在等待的整批提问，单题受理不证明 Agent 已收到 | 原生停止不可用时按 13.2 补充有权限的停止动作和事前说明。按 11.5 区分确认未送达与无法确认，不为未送达答案保存跨卸载副本 |
| L-14 | 采纳判定读取 `selectBaseRoot`、`registrations` 两处 TypeScript 私有实现（1.2、3.2）；本包已不施加工具关闭，补回判定随之删除 | 根无法确认、根是普通对象而原生根模块不可导入、或根是 PTC 之外的执行器时，按未采用处理：`job_output`/`wait_agent` 可见，通知走宿主原生路径；本包作业仍能创建、等待和直接交付 | 宿主接口变化时先跑 `test/delivery-host.test.mjs:89–162`。只影响隐藏与接管，不影响本包作业本身 |
| L-15 | 完成卡片只把状态行改为 `uiLang`（13.4）；退出码、终止原因、省略字符数、转存路径与延后提示仍是模型正文的一部分，随正文按 `agentLang` 显示 | `uiLang` 与 `agentLang` 不同时，这些事实行与卡片标题语言不同；输出正文本身的语言由作业决定 | 需求点名的混排（中文标题配英文状态行）已消除。若验收方要求事实行也按 `uiLang`，需把这些事实结构化进 `source.entries[i]` 并由客户端重新渲染，本轮未做 |
| L-16 | 草稿在提交前只存客户端，不逐题即时发送（13.2.2） | 用户答完前几题后离开、未按「提交」，这些答案不会在到期前送达 Agent，到期后只能补答；旧版每题即时发送，没有这个损失 | 需求 4.2「整批送出、可返回改选」的直接后果。首次作答自动加时（4.3）与显式暂停（13.2.5）是缓解手段。要改为离开每题即发送，须服务端允许替换已答未结算题的答案并重新定义回执行与答案一致性（4.2.4），本设计不采用 |

## 附录 A：设计常量

| 常量 | 值 | 出处 |
| --- | --- | --- |
| `ZERO_WAIT_CHECK_MS` | 1000 ms | 5.4，实现后按 V-WAIT-3 校准 |
| `ZERO_WAIT_TOLERANCE_MS` | 250 ms | 5.4 |
| `READ_DEADLINE_MS` | 2000 ms | 5.4 |
| `RECOVERY_TTL_MS` | 30 min | 7.4 |
| `RECOVERY_MAX_ITEMS` | 10 / 主体 | 7.4 |
| `RECOVERY_BYTES` | 16 MiB / 主体；每条 1024 字节、每区间 128 字节，另计缓冲区 | 7.4 |
| `RECOVERY_LOST_MAX` | 20 | 7.4 |
| `MAX_BATCH_ITEMS` | 10 | 7.4 |
| 必要回执（设计值，未实施） | 32 项；标识 65536、状态 16384，单项状态 512 | 7.3、7.4 |
| `MAX_NOTE_CHARS` / `MAX_NOTES_TOTAL` | 200 / 2000 | 7.4 |
| `MAX_SPILL_TOTAL` | 2000 | 7.4 |
| `MAX_DEFERRED_NOTE_ITEMS` / `MAX_DEFERRED_NOTE_SUMMARIES` | 3 / 1 | 7.4 |
| 迟到题清扫阈值 | 24 h（新批接管时清扫） | 11.2，需求 4.4 |
| 核对键版本 | `dsh-async-tools:ask:v4:<会话 ID>` | 11.2、13.2 |
| `ASK_TOAST_MS` | 4000 ms | 13.2.4，自动加时轻提示停留时间 |
| 连接回退失败次数 | 3 | 11.5 |
| `JobSpec.outputLimitBytes` | 命令和工作流均省略，不从正文预算换算 | 4.1、9.2 |
| 作业控制器名 | `async-tools:async_run`、`async-tools:async_workflow` | 4.1 |
| 宿主内联阈值（只读参考，不用于预测） | `inlineOutputBytes` 默认 2048 | 7.1 |
| 预设 `order` | 5 | 1.2 |

## 附录 B：已核实的 0.3.0 宿主限制与接口风险

1. `agents` 配置键在 rc.1 为 `z.never()`、rc.2 为弃用忽略 → 两预设都不写。
2. `dsh-tool-jobs` 在结算时只在 `inlineOutputBytes > 0 && job.output.total <= inlineOutputBytes`（默认 2048）时同步 `jobs.read()`，读取消费 `modelCursor` 与 `result` 并被 `ring.trim` 截断；完整通知装不下时只存 `pending.held`，模型要靠 `job_output` 取回。`jobs.events` 先派发给 `unscoped` 再派发给 `scoped` 订阅 → 采用组合时按 7.2 先捕获并替代失效通知。
3. `jobs.read()` 的 `result` 只交付一次 → 恢复副本由本包账本承担（7.4）；本包先读后宿主看到空环。
4. `jobs.start()` 要求作用域链至少一个控制器（`dsh-jobs-local/src/index.ts:217–224`，`attachController` `:361–367`），否则 `JOB_CONTROLLER_UNAVAILABLE`；本包两个工具行各自登记控制器（4.1）；每 owner 活跃上限默认 10。
5. `restrict` 只限继承贡献、须在 `agent.ctx` 调用、`deny` 可预命名、`allow` 不可；每次执行用当前 `root.get(name, scope)` + `toolStep.declares(entry)` 核对（`dsh-tools/src/index.ts:559–561`），所以步骤中施加或撤下限制都立即影响该步骤未执行的调用 → 本包的两组 `deny`（采用组合的 `job_output`/`wait_agent`、工作流子代理的 `send_message`/`interrupt_agent`）只在步骤边界切换（3.2）。
6. PTC 的 `bindings(agent, toolStep)` 与 SDK 使用同一份步骤绑定，执行时还核对当前定义；作用域候选不足以证明实际声明。读取和身份检查见 1.2、3.2、3.3。
7. 目标继续按 10.1、10.2 核实原生工具来源、顶层执行者、回合和尝试，不使用原生恢复所需的 `turn.directHuman`。
8. `goals.resume` 同步检查引用与轮次，不复核许可和取消；它接受未启用自动续轮的 `active` 和 `blocked`，本包只允许 `paused`（10.4）。
9. 两版同一步重试复用 `ToolStep` 和 `assembly.tools`，可刷新动态上下文、独立核对许可，不能重选声明（10.2、10.3）。
10. volatile 只标在整个宽松的 `settings` 联合类型上。`.get()` 取已发布的冻结快照；原始输入先于解析留存在 `rawConfig`，解析失败或快照未变都不发 `loader/volatile-update`（`cordis-plugin-loader/src/config/entry.ts:155–211`）。采用时点见 2.3。
11. 启动、保存预检和外部更新共用 `resolveConfig`，失败后果不同（2.2）。`settings.configure(presentation, owner: Fiber)` 第二参是所属行 fiber（`dsh-settings/src/index.ts:266–277`）；`describe()` 只列活动行，并且即使 `auto: false` 也执行 `schema.toJSON()`。
12. schemastery 的 min/max/step/pattern 会抛错不回落（`schemastery/src/index.ts:668–707,825–835`）；对象非 strict 时未知键保留（`:821`）；`dsh-settings` 的 `unset` 在继承层有值时改写为 `set 继承值`（`dsh-settings/src/index.ts:373–376`）。
13. 接管提问：Host 侧监听器须在宿主行上下文、`prepend: true` 才先于 `dsh-api-remotes` 转发器；legacy 模式的请求不进入宿主 continued 投影，超时与补答由本包管理。
14. `agentPreset` 读取用 `composedPreset(agent.ctx)`；`presetForSession` 只读日志记录。
15. `workflowEngine` 只在 delegation 隔离组内可取得。
16. 子代理经 `composeFrom` 加入父预设的同一修订，绑定名单对子代理同样成立。
17. 预设行不带 `disabled` 护栏（loader `refresh()` 服务就绪前求值会静默跳过）。
18. 四版基线逐字节相同（已核摘要）：standard 的 `tool-plugin-manager` 带 `disabled: !!js "!ctx.get('profileContext')"`、`tool-plugin-market` 带 `disabled: true`；cordis 的两者都带 `disabled: !!js "!ctx.get('profileContext')"`。两预设逐字保留这些条件（本包不关闭这些工具，设置页不显示其供应状态）。基线 `tool-subagent-control` 带 `interrupt: false`，本包两预设改为 `true`（1.2）。
19. `plugins.bundle.config` 的 owner props 只有 `{view}`（`PluginManagerPage.tsx:898`），表单控制器须经 `configForms.get(宿主行 id)` 取（`dsh-timeline/src/client/index.ts:44,99`）。
20. `conversation.input.dock` 是输入框上方的列表槽（`slots.ts:305–309`），是提问面板唯一位置。`conversation.composer` 获选时以 `overlay: true` 隐藏但不卸载原输入区（`ConversationContent.tsx:190–203`）。审批结束后随输入框恢复，见 13.2、17.2 L-8。
21. `registerPendingInteraction` 按会话取一个最高 precedence 者，同值时后注册的域胜出（`dsh-client-ui-session/src/client/index.ts:468–488`）；本包 -1、审批 0、普通提问 1、计划评审 2。会话列表以 `kind` 选择状态（13.2）。
22. `restrict()` 的施加与解除都同步发 `tools/change`（`dsh-scope/src/store.ts:257–262`、`dsh-tools/src/index.ts:121–122,295`），disposer 返回前重算器可能被重入 → 重入保护（3.2）。
23. `dsh-tool-jobs` 的 `tool:jobs` 提示段固定要求用 `job_output` 收集（`index.ts:317–320`）→ 采用组合下按 Agent 作用域遮蔽（3.3）。
24. `tools.include` 可按具体作用域查询，查询中不能再读 `ctx.tools`；目标继续独立提供定义，原生工具身份在查询外核实（10.1、10.2）。
25. `agentPresets.select` 对查无的 id 抛 `agent-preset/not-found`（`dsh-agent-preset-registry/src/index.ts:130–139,275–291`），不是 `invalid`（1.4）。
26. `wait` 表示具名请求，不是排除接管的条件。只有 `wait.timed === true` 需要通过 `attachWait` 接手计时，`timeout=-1` 和默认 legacy 都没有宿主倒计时（11.1）。
27. 工作流的绑定回调由每次求值自己的 `AsyncLocalStorage.bind` 调用，`subagent/start` 先于初始任务提交。须逐版验证该执行顺序和运行身份；描述与标签不是身份（9.2）。
28. `job_list` 文本和结构化结果的区别见 5.3；真实 `exitCode` 查 `JobView`，不能从 `detail` 或 `kind` 反推。
29. 编码前置属宿主行为：`ENCODING_PREAMBLE` 由 `dsh-pwsh-local` 的 `argv()` 拼接，`dsh-pwsh-sandbox` 的 `confine()` 沿用（`:194–196`），宿主原生 `tool-pwsh` 同样带这段报错。只读会话的子进程处于受限语言模式，正常写权限会话未出现。过滤签名已用 rc.2 只读会话的真实 stderr 样本核对：样本为 5.1 默认视图、CRLF、UTF-8、1221 字节，原始样本 SHA-256 `de2513922f6f9548208bdce42b81fea4396fd6c956d0b1661a390affe78dba17`，其记录边界、位置行、折行与命令自身错误见 `test/fixtures/clm-preamble-51.txt`（仓库要求 LF，用例再转回 CRLF）。PowerShell 7 简洁视图（`test/fixtures/clm-preamble-7c.txt`）仍按推断形态构造，真实样本尚缺。签名与真实样本不符时只登记差异、不做过滤，行为与不加过滤时一致；命令自身的 stderr 原样保留。
30. 子代理并发上限 `maxActiveSubagents` 默认 8，整棵子代理树共用（`dsh-subagent/src/manager.ts:894`）。`capacityOf` 只读，不能预约；随包预设的引擎并发数独立于用户调整的宿主上限。计数依据见 9.3。
31. 预设声明行依赖宿主行提供的 `asyncToolsHost` 服务（两条声明行 `inject: [asyncToolsHost]`，`applyHost` 最前面 `ctx.provide`，值为 `async-tools-host`）。宿主行关闭或启动失败时两份预设为 pending、注册表解除已注册声明；关闭期间用这两份预设创建的旧会话打不开（`agent-preset/not-found`），重新打开宿主行即恢复。自建预设若整份复制随包预设即带该行并跟随开关，删去该行则不受影响（1.2、1.4）。
32. rc.3/4 `native-tool-registry` 的 `allow` 配置使根成为按名过滤 `get/getAll` 的普通对象（`src/index.ts:14–44`，rc.3、rc.4 相同）：省略全开、`[]` 全关；随包只有 `chat` 配置 `[web_search, web_fetch]`。`registrations`、PTC `bindings` 的注册来源和 10.1 的临时比较根不经该过滤，只能核对身份；可见性以 Agent 实际根下的 `tools.get/getAll` 与 `toolStep.declares` 为准（1.2、10.1）。
33. rc.3/4 `userQuestions.ask({timeoutMs})` 由宿主计时并以 `timeout: { id }` 派发（`dsh-user-questions/src/index.ts:414–438`）；Computer Use 首次介绍告知是宿主发出的单题 ACK，可带该期限（`dsh-cua/src/application-access.ts:224–269`）。两者在 `shouldTakeover` 交回 `next()`，不建批次、不调用 `holdTimeout`（11.1）；rc.1、rc.2 没有这两条路径。
