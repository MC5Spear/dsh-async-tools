# 用户参考

[English](<user-reference.en.md>) · [中文首页](<../README.md>)

本文对应 `0.2.15-alpha.1+dsh.0.3.0`。这是未通过验收的本地候选版，仅供隔离验证。安装前请先浏览[已知问题](<issues.md>)。本线不迁移 DSH 0.2.x 的旧设置。

按需直达：

- [安装与版本要求](<#1-安装身份与前提>) · [快速上手与设置总览](<#2-首次使用与设置>)
- [五个基础工具与 `async_goal`](<#3-五工具参数与返回>) · [等待状态、结果续取与恢复](<#4-等待状态与直接交付>)
- [查询模型与创建子代理](<#5-模型目录授权与继承>) · [异步提问与命令无输出诊断](<#6-提问接管与静默失败>)
- [继续已暂停的目标](<#继续已暂停的目标>) · [轻量模型 Token 消耗优化](<#轻量模型-token-消耗优化>)
- [自建预设与文件配置](<#7-高级组合>) · [停用、卸载与报障](<#8-停用恢复与报障>)

## 1. 安装身份与前提

| 项目 | 要求 |
| --- | --- |
| 插件版本 | `0.2.15-alpha.1+dsh.0.3.0`（本地候选，未推送） |
| 允许加载的 DSH 版本 | `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`（同一安装包，不含后续 RC 或正式版） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（不含 Node 25） |

### 依赖复用前提

本插件直接复用当前 DSH 自带的宿主依赖（如 `@deepseek-ai/schemastery` 等，在清单中标为可选 peer 依赖以防止包管理器重复安装整套宿主），仅额外直接依赖 `zod@4.6.6`，自身不包含任何安装脚本（`preinstall` / `install` / `postinstall` / `prepare`）。

> **测试环境提醒**：不要把新实例的 `DSH_HOME` 建在同名的 `dsh-async-tools` 源码目录里；若启动时停用 `async-tools-host` 再从管理器启用，DSH 可能误加载上级源码目录导致缺少依赖。

### 使用限制与结果保存

开始使用前，先留意几项当前范围与习惯：

- **平台验证范围**：四个 RC 均在 Windows 实测安装与更新，在 Debian 13 虚拟机实测安装、运行命令、取回后台结果、单独停止作业和单次提权。Linux 测试使用真实的 DSH、插件和沙箱，由本地程序发起工具调用并应答审批，未验证浏览器操作或外部模型推理。macOS 与远程执行环境不在验证范围内。
- **共享会话**：暂勿让权限不同的用户在本版共享提问操作。若已知另一会话的提问批次标识，被拒绝的计时请求也可能返回另一会话的题干。
- **异步提问**：单选题或纯文本题不能只取消自定义选择并保留文字。点末题「跳过」还可能发出前题草稿。请先[核对选择再提交或跳过](<#作答切题和跳过>)。
- **重要输出及时保存**：取消工具调用或超长输出截短时，插件提供有限的[恢复副本](<#调用结果可能未送达请求恢复副本>)（最多保留 30 分钟），但重启、卸载或清理会话后不保证可取。
- **不要靠重跑找回结果**：如果后台命令结束了但正文被截短或读取失败，先按原 `job_id` 续取或查看会话原始记录，避免重跑有副作用的命令。
- 更多详细限制见[已知问题](<issues.md>)。

### 安装、固定来源与版本核对

**本版请用本地安装包。** 在「插件」→「添加插件」的「包名或地址」中填入 `.tgz` 的绝对路径，点「安装」→「立即启用」。如需自行打包，在本候选源码根目录运行 `npm pack --ignore-scripts`。命令行安装见[首页](<../README.md#安装与启用>)。

**以下 GitHub 地址用于安装已公开的版本，不是本地候选。** 用地址替换上述路径即可。装好后按插件详情页顶端显示的版本选择对应说明。

- **最新 alpha 版**：
  ```text
  github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
  ```
- **固定 `0.2.14-alpha.2`**：
  ```text
  github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
  ```

也可以用命令行安装（以 `web` 配置方案为例）：

```powershell
# 最新 alpha 版
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# 固定 0.2.14-alpha.2
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

如需固定到其他提交，从[分支提交历史](<https://github.com/MC5Spear/dsh-async-tools/commits/adapt/dsh-0.3.0-alpha>)复制 40 位提交号替换 `#` 后内容即可。

### 更新本线的插件包

**先核对原来关闭过的工具。** 本版不再按预设关闭定时任务、工作流、插件管理、插件市场或 Cordis 接口；旧版 `tools` 记录不再生效。实际可用工具由预设和 DSH 权限决定。如需限制操作，请在更新前检查预设和权限。旧版工作指引的选择会保留，见[轻量模型 Token 消耗优化](<#轻量模型-token-消耗优化>)。

**两种来源都要先做准备。** 结束活动任务，保存重要结果和草稿，记下旧版本及来源，保留原安装包或固定提交。备份当前方案和共用 DSH 用户配置中已有的 `cordis.patch.yml`。若需退回旧版，在原方案重新安装旧包，按备份核对和恢复原设置，避免覆盖其他方案后来的修改。回到旧版后请检查原来关闭的工具是否又被隐藏。

- **GitHub 来源**：不会随分支自动更新。若提示已安装，按[停用与卸载](<#8-停用恢复与报障>)卸掉旧版，再重新添加。
- **本地 `.tgz` 更新**：停掉隔离实例，再在原 `DSH_HOME` 与原配置方案下执行。用其他方案时把 `web` 换成实际方案名。若仍在用 `0.2.13-alpha.3`，需先在 `rc.1`/`rc.2` 更新插件，再升级 DSH。

  ```powershell
  dsh plugin --profile web add --ignore-scripts --save-exact "<新安装包绝对路径>"
  ```

  重启后核对版本、预设和已保存设置。

### 确认加载结果

打开插件详情的「来源信息」，核对版本号与来源，确认能看到「异步工具设置」。默认会启用 `async-tools-host` 以及 `dsh-async`、`dsh-async-create` 两份预设。

新建会话并选择 `dsh-async` 或 `dsh-async-create`，在默认设置下应能看到 `async_run`、`async_wait`、`async_agent`、`async_workflow` 和 `async_list_subagent_models` 五个基础工具。

### 安装排查

如果从 GitHub 下载失败，核对 `#` 后的分支名或提交号，检查网络是否可访问 GitHub，或改用本地 `.tgz` 包。

#### 安装脚本授权排查

本插件自身没有安装脚本。如果安装时出现「需要允许安装脚本」（`ERR_PNPM_IGNORED_BUILDS`），通常是当前 profile 中其他依赖引入的脚本。请注意脚本授权以运行 DSH 的本机账户权限执行，并保存在当前 profile 中，与 Agent 的命令沙箱审批相互独立：

1. 点「查看安装详情」，看清完整包名、版本号和触发原因。
2. 确认该脚本来自哪个依赖、是否确实必要；不清楚来源时先取消安装并联系维护者或管理员。
3. 确认可信后再选择「允许这些脚本并重试」。

#### 设置、预设或工具缺失

按顺序检查三件事：

1. 核对 DSH 版本是否在支持列表中，检查装载日志是否有版本不匹配或依赖报错。
2. 在插件管理页确认插件已安装，且组合声明（bundle）已启用（仅安装依赖而不启用组合声明不会加载预设与设置）。
3. 如刚改动过组合声明，保存当前任务结果后按提示重载实例并刷新页面。普通设置保存无需重启。

## 2. 首次使用与设置

### 第一次任务

新建会话，选择 `dsh-async`（日常编程）或 `dsh-async-create`（包含 DSH 插件／预设开发工具）。两个预设默认提供五个异步工具，查询状态、发消息和停止任务继续使用 DSH 原生工具（`job_list`、`job_kill`、`send_message`、`interrupt_agent`）。

在 Windows PowerShell 环境下，可以把下面这段消息发给 Agent 试跑一次：

> 请演示后台执行，不改文件、不联网、不建子代理。先用 `async_run` 执行 `Write-Output SHORT_OK`，再执行 `Start-Sleep -Seconds 30; Write-Output LONG_DONE`（`yield_ms=20000`）。拿到 `job_id` 后先告诉我，再用 `async_wait` 等它完成（`wait_ms=30000`），最后汇报两个结果与退出码。

在 Linux 上用 Bash 时，把上面两条命令分别换成 `echo SHORT_OK` 和 `sleep 30 && echo LONG_DONE`，等待参数不变。

以下是 Windows 示例对应的 Agent 工具调用形式（不是终端命令）：

```text
async_run(command="Write-Output SHORT_OK", description="Print a harmless test marker")
async_run(command="Start-Sleep -Seconds 30; Write-Output LONG_DONE",
          description="Wait then print completion marker", yield_ms=20000)
async_wait(targets=[{kind:"job", id:"<返回的job_id>"}], wait_ms=30000)
```

短命令会直接返回 `SHORT_OK`；长命令在等待 20 秒后返回 `job_id`，约 30 秒后结果自动送回原会话。`completed` 表示退出码 0，非零退出会显示为 `failed` 并附退出码。

### 修改与保存设置

1. 在「插件」中打开本插件详情，向下找到「异步工具设置」。
2. 点分组标题展开或收起分组；点标题旁的「?」查看帮助。
3. 修改后，设置区底部会出现操作条。点「保存」应用修改，或点「放弃」撤销未保存的修改。若有校验错误，点「转到第一个错误」检查对应字段。
4. 保存后检查「待保存」标记是否消失，重新打开设置确认所选值。普通设置无需重启 DSH。若保存条遮住了预设名称，先滚动到能同时看清名称和选项的位置。

如果顶部写着「此处只能查看设置」，即使底部提示「请先修正这些设置」，也不要反复尝试保存。先点「查看原因」，确认是否由启动时指定的另一份配置决定；无权修改时联系实例管理员。

设置按优先级从高到低合并：**用户自定义值**（DSH 用户配置优先于当前方案）→ 组合预置值 → 插件出厂默认值。想让某项重新跟随继承值，点字段旁的「清除自定义值」再保存（留空已有自定义值的输入框同样会暂存清除）。

写入仅通过本机回环地址进行；如果启动命令用额外配置文件固定了某项设置，或同时存在多个配置文件，请见[设置分散保存](<#设置分散保存>)。

### 2.1 设置与配置键对照

「命令与等待」和「语言」默认收起。**页面上的等待和加时按秒填写**，可用小数。保存时乘以 1000 并四舍五入到整数毫秒，例如 `12.5` 秒存为 `12500`。读数最多显示两位小数，正值不足 0.01 秒显示「小于 0.01 秒」。只有「高级设置」里的子代理状态检查间隔仍按毫秒填写。

下表的默认值和范围按**配置文件**列出；工具参数 `yield_ms` 和 `wait_ms` 也仍用毫秒。`defaultWaitMs` 只用于兼容旧设置，不在页面上编辑。

| # | 分组 | 设置键 | 中文标签 | English label | 默认 | 类型 | 可保存范围与单位 | 生效时机 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 命令与等待 | `defaultYieldMs` | 默认首次等待（秒） | Default first wait (s) | `20000` | number | 1–2147483647 毫秒 | `async_run` / `async_workflow` 省略 `yield_ms` 时使用，默认 20 秒 |
| 2 | 命令与等待 | `minYieldMs` | 首次等待下限（秒） | Minimum first wait (s) | `20000` | number | 同上 | 默认 20 秒；任务提前完成立即返回 |
| 3 | 命令与等待 | `maxYieldMs` | 首次等待上限（秒） | Maximum first wait (s) | `600000` | number | 同上 | 默认 600 秒，到时未完成的作业继续运行 |
| 4 | 仅供兼容 | `defaultWaitMs` | — | — | `30000` | number | 同上 | 仅影响等待示例，示例按当前上下限调整；`wait_ms` 仍必填 |
| 5 | 命令与等待 | `minWaitMs` | 单次等待下限（秒） | Minimum wait per call (s) | `20000` | number | 同上 | 默认 20 秒；不影响 `wait_ms=0` |
| 6 | 命令与等待 | `maxWaitMs` | 单次等待上限（秒） | Maximum wait per call (s) | `600000` | number | 同上 | 默认 600 秒 |
| 7 | 高级设置 | `pollIntervalMs` | 子代理状态检查间隔（毫秒） | Subagent status check interval (ms) | `500` | number | 同上 | 备用状态复查间隔，等待中实际间隔不低于 50 毫秒 |
| 8 | 发送给 Agent 的内容 | `maxResultChars` | 结果字符上限 | Result character limit | `12000` | integer | 1–1000000（按 `String.length`） | 同批交付结果共享的字符额度（最多 10 条），见第 4 节 |
| 9 | 发送给 Agent 的内容 | `workflowProgressLog` | 向 Agent 发送工作流进度 | Send workflow progress to the agent | `false` | boolean | `true` / `false` | 后台工作流结果是否附阶段日志；界面原始记录不变 |
| 10 | 发送给 Agent 的内容 | `fullCommandEcho` | 向 Agent 附上命令和脚本原文 | Attach the original command or script for the agent | `false` | boolean | `true` / `false` | 是否随后台结果附命令／脚本原文（含敏感参数时保持关闭） |
| 11 | 高级设置 | `jobKind` | 命令作业类型标识 | Command job type | `async-command` | string | 非空字符串（页面留空即清除） | 标识命令作业类型，不改变执行方式 |
| 12 | 高级设置 | `subagentProvider` | 子代理创建后端 | Subagent backend | `spawn` | string | 后端名（留空用 `spawn`） | `async_agent` 使用的子代理后端，不是模型供应商 |
| 13 | 高级设置 | `silentFailureGuard` | 提醒检查没有输出的命令 | Warn when a command may not have run | `false` | boolean | `true` / `false` | 仅对「适用预设」生效；无输出命令诊断与警示，见第 6 节 |
| 14 | 语言 | `uiLang` | 插件界面语言 | Plugin interface language | `auto` | enum | `auto` / `zh` / `en` | 设置页、提问面板等插件界面文字（`auto` 跟随 DSH） |
| 15 | 语言 | `agentLang` | 发给 Agent 的提示语言 | Language for agent instructions | `en` | enum | `en` / `zh` | 工具描述、参数说明、错误和可选指引的语言，与 `uiLang` 独立 |
| 16 | 适用预设 | `boundPresets` | 适用预设 | Presets | `dsh-async`、`dsh-async-create` | string[] | 无重复非空预设 ID（可为空） | 限定异步操作指引、命令诊断、异步提问和轻量模型指引的生效范围 |
| 17 | 待答问题 | `askTakeover` | 启用异步提问 | Enable async questions | `false` | boolean | `true` / `false` | 仅对「适用预设」中根 Agent 的普通提问生效；审批与计划评审仍归 DSH |
| 18 | 待答问题 › 等待与加时 | `askTimeoutMs` | 初始等待时间（秒） | Initial wait for answers (s) | `180000` | number | 10000–600000 毫秒 | 默认 180 秒，页面可填 10–600 秒，只影响新问题 |
| 19 | 待答问题 › 等待与加时 | `askExtendMs` | 每次手动加时（秒） | Time added per manual extension (s) | `180000` | number | 1–2147483647 毫秒 | 每次给本会话仍在计时的各批问题追加的时长，默认 180 秒 |
| 20 | 待答问题 › 等待与加时 | `askAutoExtendMs` | 作答时自动加时（秒） | Time added when you start answering (s) | `180000` | number | 1–2147483647 毫秒 | 首次作答时最多追加一次，默认 180 秒，条件见第 6 节 |
| 21 | 目标继续 | `agentManageGoal` | 允许 Agent 继续已暂停的目标 | Let the agent resume a paused goal | `false` | boolean | `true` / `false` | 允许原会话顶层 Agent 继续已暂停目标（含手动暂停）；不依赖「适用预设」 |
| 22 | 轻量模型 Token 消耗优化 | `guidanceAndTools` | 关闭／全部开启／按预设自定义 | Off / On for all / Per preset | `mode: off` | object | `off` / `all` / `perPreset` 和各预设选择 | 从 Agent 下一步起应用于已勾选的预设 |

等待请求超出上下限时使用就近的边界值。设置时请保持 `minYieldMs ≤ defaultYieldMs ≤ maxYieldMs`、`minWaitMs ≤ maxWaitMs` 和 `pollIntervalMs ≤ maxWaitMs`。最后一项比较前要统一单位：例如单次等待上限是 `1` 秒，检查间隔最多填 `1000` 毫秒。

### 适用预设：名单与各项开关

`boundPresets` 控制四项功能对哪些预设生效（默认勾选随包的两个预设）：

| 功能 | 生效条件 |
| --- | --- |
| 异步执行纪律（系统提示） | 当前预设在名单内 |
| 命令静默失败诊断与提示 | 在名单内，且开启「提醒检查没有输出的命令」 |
| 异步提问面板 | 在名单内，且开启「启用异步提问」 |
| 轻量模型 Token 消耗优化 | 在名单内，且当前模式为该预设启用了适用的指引 |

勾选预设不会自动为它安装异步工具；自建预设需先按[第 7 节](<#7-高级组合>)挂载工具。取消勾选全部预设并保存后，新提问交回 DSH，后台运行中的作业和面板里已有问题不受影响。目标继续不受此名单限制。

点「刷新」可重新读取 DSH 预设列表，不会保存或清空当前草稿。已勾选但暂时缺席或加载失败的预设仍允许取消勾选。

### 继续已暂停的目标

当 DSH 异常退出或模型额度耗尽后，原会话再次运行时目标可能停在「已暂停」（`paused`）。在「异步工具设置 → 目标继续」开启「允许 Agent 继续已暂停的目标」（`agentManageGoal`）并保存后，原会话的顶层 Agent 就可以先用 `get_goal` 确认状态，再用 `async_goal` 继续同一个目标，无需等你手动点继续。

- **注意**：开启后，**你手动暂停的目标也会被 Agent 继续**。如果希望手动把关，保持默认关闭即可。
- 开关不会主动唤醒 Agent，也不重置目标已用轮次；「进行中」（`active`）、「受阻」（`blocked`）、已完成或轮次耗尽的目标不能用本工具继续。
- 仅限原会话顶层 Agent 直接调用，子代理和 PTC（程序化工具调用）不可用；不要求预设在「适用预设」名单中，但预设须提供 DSH 原生目标服务。
- 每次模型请求准备工具清单时按当前有效开关核对许可。关闭前已获许可的那次请求仍可继续，后续新请求和重试不能沿用。

如果目标没有继续，先看原会话目标栏的状态与剩余轮次；若开关旁显示「生效：未知」，检查设置页是否有配置报错或断线。切回默认模型或重新启用插件后，无需再次保存开关。

### 轻量模型 Token 消耗优化

这组指引用来减少轻量模型重复读文件、拆开执行独立操作等不必要的步骤。对强模型，额外指引有时反而会妨碍判断。指引文字参考了 [dsh-flash-presets](<https://github.com/LarryE135/dsh-flash-presets>)。需要提前压缩上下文等完整功能时，可直接安装该项目。

先在「适用预设」勾选要使用的预设并保存，再选择一种模式：

- **关闭**（默认）：不添加这组指引。已保存的各预设选择会保留。
- **全部开启**：对每个勾选的预设，从 16 条指引中使用当前步骤适用的条目。展开「查看全部指引原文」即可阅读。
- **按预设自定义**：每行分别选「关闭」「全部开启」或「自选条目」。选「自选条目」后勾选需要的指引，点「原文」可查看发给 Agent 的文字。例如，轻量模型常用的预设选「全部开启」，其他预设保持关闭。

点「保存」后，原会话从 Agent 下一步起使用新设置。原来开启了工作指引的配置按「按预设自定义」读取；原来关闭的仍关闭。取消勾选预设后，指引停止生效，重新勾选可恢复原选择。要删除所有预设的自定义选择，点「清除 Token 优化的自定义设置」，确认后再保存。

指引使用 `agentLang`。与工具有关的条目只在该工具可用时发送。通用和程序化工具调用（PTC）的合并指引同时勾选时，直接调用只发通用句，PTC 只发 PTC 句；只勾通用句时，两种方式都可用它。

### 设置告警与恢复

插件发现无效设置时，启动时对该项暂用默认值，运行中保留上次有效值；其他合法字段照常生效。目标继续开关无效时不会沿用旧的开启值。看到「defaultWaitMs（仅内部兼容）」表示旧的等待示例值需要修正，不是单次等待上限。核对来源后，可在修复区清除无效的自定义值并保存。

手动改过配置文件的用户还需检查单次等待下限是否大于上限，本版服务端可能不报告这种冲突。如果「转到第一个错误」没有找到某个预设的模式，先展开「按预设自定义」查看，保存前核对全局模式。

如果同一配置文件里存在多条 `async-tools-host` 记录，清除当前项后较早的记录可能重新浮现；看到清除后仍标「已自定义」时先核对当前生效值。跨文件限制见[设置分散保存](<#设置分散保存>)。

## 3. 五工具参数与返回

以下参数供 Agent 调用工具使用，不是终端命令。

### 3.1 async_run

启动命令。首次等待内完成直接返回结果；超时则返回 `job_id`，命令继续在后台运行。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `command` | string | 必填 | 要执行的 PowerShell 或 shell 命令 |
| `description` | string | 必填 | 5–10 词的简短进度说明 |
| `yield_ms` | number | `defaultYieldMs` | 首次等待预算（ms），按 `minYieldMs`..`maxYieldMs` 夹紧 |
| `workdir` | string | 会话当前目录 | 本次命令工作目录；相对路径基于会话当前目录解析 |
| `sandbox_permissions` | string enum | 条件可选 | 仅受限执行器提供，用于刚被沙箱拒绝的原命令单次提权重试 |
| `justification` | string | 与上项成对 | 一句话说明为何需要更宽权限 |

命令继承会话权限与沙箱，提权仍须经宿主审批且仅作用于本次调用。作业常见状态：`running` / `stopping`（保留 `job_id` 等待或用 `job_list` 查看）、`completed`（退出码 0）、`failed`（非零退出或启动前被拒）、`killed`（已终止）。若正文稍后才能读，先看状态和退出码，再按原编号[继续读取](<#正文截短或条目延后继续领取>)。

### 3.2 async_wait

有界等待运行中的作业或直接子代理，或用 `wait_ms=0` 立即取回已就绪内容。结束等待不会停止后台任务。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `wait_ms` | number | 必填，无默认 | 有限非负数；正数按 `minWaitMs`..`maxWaitMs` 夹紧，`0` 表示只检查不等待 |
| `targets` | array | 可选 | 目标列表，每项为 `{kind: "job" \| "agent", id: "..."}`，去重后最多 10 个 |

常用调用示例：

| 用途 | 调用 |
| --- | --- |
| 等任一消息或作业结果 | `async_wait(wait_ms=30000)` |
| 等指定作业结束 | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=30000)` |
| 等指定子代理有变化 | `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)` |
| 立刻领取已就绪或延后结果 | `async_wait(wait_ms=0)` |
| 立刻检查指定作业并取新输出 | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)` |

省略 `targets` 且 `wait_ms > 0` 时，先交付已就绪结果；仅当确认本主体确有运行中作业或子代理时才挂起等待，否则立即返回 `no-work`（不会空等未来消息）。`wait_ms=0` 共用 1000 ms 检查窗口，不重试不轮询。

等待子代理只报告状态变化或消息到达，最终回答由 DSH 随完成通知或子代理消息另行送达（如果子代理最后一步已发消息给父代理，完成通知不再附答复）。等待子代理必须传创建回执里的 `agent_id`，不要填 `list_agents` 的地址。

### 3.3 async_agent

在后台创建可续谈子代理，立即返回 `agent_id` 和 `address`。不接受 `cwd`（子代理继承父会话工作区，子目录写在任务书里即可）。

每次创建前会读取 DSH 的 `subagent.maxDepth`（出厂默认 `1`，即根 Agent 可派一层子代理，不可继续嵌套），保存新深度后对后续调用实时生效。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `description` | string | 必填 | 3–5 词的任务展示标签 |
| `prompt` | string | 必填 | 任务书；默认 `spawn` 后端看不到父对话，需写清背景与交付物；`fork` 后端仅继承已结束回合 |
| `provider` / `model` | string | 条件可选，成对 | 准确 LLM 供应商 ID 与模型 ID（需先查询） |
| `reasoning_effort` | string | 条件可选 | 推理强度 ID，须与 `provider`、`model` 一同提供；省略则用所选模型默认值 |
| `name` | string | 可选 | 1–32 个小写字母、数字或连字符，字母开头，`lead` 保留；省略自动分配 |
| `agent_preset` | string | 条件可选 | 从允许名单选择子代理预设（配置见第 7 节，随包预设默认未开放） |

请区分两个标识：`async_wait` 用 `agent_id`，`send_message` 续谈或 `interrupt_agent` 停止用 `address`。`subagentProvider` 设置选的是执行后端（默认 `spawn`），不同于调用里的模型供应商 `provider`。

### 3.4 async_workflow

仅用于用户明确要求的 workflow 或大规模多代理编排；一两项普通委托直接用 `async_agent`。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `script` | string | 必填 | 纯 JavaScript 脚本体，支持顶层 `await`，以 `return` 返回可 JSON 序列化值 |
| `meta` | object | 必填 | 含必填 `name`、`description`，可选 `whenToUse`、`phases`（每项必填 `title`，可选 `detail`/`provider`/`model`）；不写进脚本，不加未知字段 |
| `args` | object | 可选 | 脚本内通过 `args` 读取的 JSON 对象（列表需包进对象字段） |
| `yield_ms` | number | `defaultYieldMs` | 与 `async_run` 共用首次等待范围 |

脚本环境只做协调，无文件系统、网络、定时器或 Node.js API，提供五个内置函数：

| 函数 | 说明 |
| --- | --- |
| `agent(prompt, opts?)` | 等待子代理完成，返回文本或经 `schema` 校验的对象；普通失败返回 `null`。`opts` 仅支持 `label`、`phase`、`provider`、`model`、`schema`（路由字段可单独指定） |
| `pipeline(items, ...stages)` | 每条目独立流经各阶段 `(prev, item, index)`；普通阶段异常使该条目变为 `null` 并跳过后续阶段 |
| `parallel(thunks)` | 并发执行零参函数并等全部完成；普通异常对应 `null` |
| `phase(title)` | 标记当前阶段（匹配 `meta.phases` 的 `title`） |
| `log(message)` | 记录进度（后台结果是否附给 Agent 由 `workflowProgressLog` 控制） |

需要结构化结果时，在 `opts.schema` 传入以对象为根的 JSON Schema（支持 `type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`oneOf` 及 `description`/`title`/`default`/`examples` 注解），子代理须通过 `structured_output` 提交。以下脚本按 `args.items` 的顺序返回结果；普通失败保留 `null`，避免后续结果错位。当前候选尚未用真实模型验证工作流的结构化返回。

```javascript
const schema = {
  type: 'object', properties: { summary: { type: 'string' } },
  required: ['summary'], additionalProperties: false
};
return await pipeline(args.items,
  async (_, item) => agent(`Summarize this item: ${item}`, { label: 'Summarize item', schema }));
```

漏写 `return` 会报运行错误（返回空值请写 `return null`）。钩子误用、未知选项、非法 schema 或超总量上限会终止整个脚本；若遇并发上限失败，先核对已启动任务与副作用再决定是否重试。

### 3.5 async_list_subagent_models

只读浏览或搜索 DSH 子代理模型目录并检查目标工具的选用许可，不创建子代理，不调用推理。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `provider` | string | 可选 | 填准确供应商 ID 时只读取该供应商的模型目录；省略时列供应商或跨供应商搜索 |
| `model` | string | 可选 | 须与 `provider` 同填，查看准确模型详情与推理强度（不能同时填 `query`） |
| `query` | string | 可选 | 按 ID 和名称忽略大小写搜索 |
| `target_tool` | string | 可选 | 要检查的创建工具名（如 `async_agent`）；仅一个可识别入口时可省略 |
| `page` / `page_size` | integer | `1` / `20` | 分页参数，`page_size` 范围 1–100 |
| `version` | string | 翻页时提供 | 复用上一页 `next` 中的 `version`；失效则从第 1 页重查 |

```text
async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
async_list_subagent_models(provider="<准确ID>", model="<准确ID>", target_tool="async_agent")
```

看每个模型的 `verdict`：`allowed` 允许、`notAllowed` 不允许、`unconfirmed` 无法确认。整次查询的 `basis` 说明判断依据；`complete` 为 `false` 时，`failed_providers` 列出读取失败的供应商。允许名单中未列入目录的准确 ID 同样可查。

### 3.6 async_goal

可选工具，按[目标继续设置](<#继续已暂停的目标>)决定是否向原会话顶层 Agent 开放（子代理与 PTC 不可用）。DSH `0.3.0-rc.3`/`rc.4` 若在预设中用 `allow` 限制直调工具，需确保同时包含 `get_goal` 和 `async_goal`。

| 参数 | 类型 | 必填／默认 | 说明 |
| --- | --- | --- | --- |
| `expected` | object | 必填 | 原样填入最近一次 `get_goal` 返回的 `id` 与 `revision` |

仅能继续状态为 `paused` 且尚有剩余轮次的当前目标（包括你手动暂停的目标）。写入结果不明时先用 `get_goal` 核对，不要重复调用。

## 4. 等待状态与直接交付

### 先判断等待为什么结束

`async_wait` 返回记录中的 `reason` 说明本次等待为何结束（`waited` 表示是否真正挂起过，不是作业结局）：

| `reason` | 含义与处理 |
| --- | --- |
| `target-settled` | 目标作业已结束，核对状态、退出码和结果 |
| `drained` / `checked` | 零等待检查完成，无新输出不等于失败 |
| `budget` | 本次等待预算用完，按需处理已有结果再决定下一步 |
| `user-steer` / `message` / `agent-change` | 收到插话、消息或子代理变化（排队消息不打断等待） |
| `no-work` | 没有运行中的可等待工作；阶段完成就汇报并结束回合 |
| `unconfirmed` | 状态查询失败或超时，按原编号重查 |
| `cancelled` | 本次等待调用被取消，后台任务未必停止，先查 `job_list` |

子代理状态 `running`、`idle` 均不是最终回答，`unknown` 表示未确认。续谈用 `send_message`，停止用 `interrupt_agent`。

### 停止作业

在会话顶部的后台任务列表展开对应作业，点击停止图标并确认红色的「停止」；也可让 Agent 调用 `job_kill`。停止单个作业不影响整个会话；停止工作流会连带取消它派生的子任务。

### 正常结果直接送达

运行中可从会话顶栏查看后台任务和子代理。作业输出会随首次调用、`async_wait` 或完成消息送达原会话，无需再调用其他工具领取。完成卡片按插件界面语言显示作业状态和编号，任务说明与命令输出保留原文。**一张卡列出多个作业时，不要仅凭正文顺序判断归属**，请核对原调用记录和 `job_id`。正常内容只交付一次，重要输出请及时保存。读取失败时按原编号复查，不要重跑有副作用的任务。

### 正文截短或条目延后：继续领取

同批结果共用 `maxResultChars`（默认 12000 字符，最多 10 条）。内容被截短或延后时，让 Agent 点名原作业零等待续取（首尾已显示时，续取的中段按字符位置拼回）：

```text
async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)
```

没有完整编号时可调用 `async_wait(wait_ms=0)` 或先查 `job_list`。延后不代表丢失，后续步骤会重新分配额度；「此前省略的这一段已读完」仅针对该段，运行中的作业仍会产生新输出。

`fullCommandEcho` 默认关闭；开启后命令原文也计入字符额度，要看完整原文可直接展开界面上的调用记录。

### 调用结果可能未送达：请求恢复副本

若调用被取消导致 Agent 没看到已生成的正文，用 `job_list` 查到原 `job_id` 后调用零等待请求恢复副本：

```text
async_wait(targets=[{kind:"job", id:"<原job_id>"}], wait_ms=0)
```

- 尚未送达的未读内容会优先发出；没有未读内容时，若原内容送达未确认，插件会返回带「可能重复」提示的恢复副本（先与已有内容对照后再使用）。已确认送达的正文不会重放。
- 恢复副本最多保留 **30 分钟**，每个 Agent 最多占 10 个读取位置，转入单独恢复区的容量上限为 16 MiB。若提示读取位置已满，先按旧 `job_id` 补读旧结果再查新作业。重启、卸载或清理会话后副本不保留。

### 宿主报告缓冲丢失：检查已知留存位置

若宿主报告了输出留存文件（spill 路径），按提示路径检查即可。路径过长分批列出时（每批约 2000 字符），用原 `job_id` 调用 `async_wait(targets=[{kind:"job", id:"<原job_id>"}], wait_ms=0)` 取完剩余路径后再拼合。临时文件可能被清理，没有可用路径时不要直接重跑有副作用的命令。

## 5. 模型目录、授权与继承

### 从查询到创建、等待

通常省略模型参数让子代理按默认或继承路由运行即可。需要显式指定模型（且执行后端支持）时：

1. 指定目标创建工具查询可用模型：
   ```text
   async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
   async_list_subagent_models(provider="<供应商ID>", model="<模型ID>", target_tool="async_agent")
   ```
2. 确认目标条目的 `verdict` 为 `allowed`（仅代表配置允许，不保证远端凭据可用）。
3. 将准确的 `provider`、`model`（以及可选的 `reasoning_effort`）成对传给 `async_agent`：
   ```text
   async_agent(description="Review one isolated item", prompt="<完整任务与交付物>",
               provider="<供应商ID>", model="<模型ID>")
   ```
4. 保存返回的 `agent_id`，先做独立工作，需要进展时再调用 `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)`。

### 当前策略与拒绝

子代理模型选择开关和允许名单由 DSH 统一管理。`async_agent` 每次启动前都实时读取当前策略，修改配置后对已有会话的后续派生立刻生效，不影响已在运行的子代理。

- 关闭选模开关时，显式传 `provider`/`model`/`reasoning_effort` 会被拒绝；全部省略仍可走默认或继承路由。
- `verdict` 绑定具体目标工具和当前步骤许可：当前步骤不满足工具启用条件时返回 `notAllowed`，无法确认时返回 `unconfirmed`，仍可浏览目录但不会生成可用创建示例。
- `async_agent` 与 DSH 原生创建工具、工作流 `agent()` 钩子的许可细则相互独立，例如全局选模关闭时原生工具可能仍允许指定父路由，而 `async_agent` 会拒绝。

自建预设中预置默认模型的优先级见[子代理默认值与可选预设](<#子代理默认值与可选预设>)。

## 6. 提问接管与静默失败

### 开启并找到问题

默认由 DSH 处理提问。在「适用预设」勾选对应预设，打开「启用异步提问」并保存后，主 Agent 的普通提问会出现在发问会话的输入框上方。子代理提问、计划评审、审批，以及 DSH `0.3.0-rc.3`/`rc.4` 的首次电脑操作介绍和其他插件自带期限的请求，仍由 DSH 原生流程处理。

- 点输入框上方的「提问」展开，点「收起提问面板」收起。收起不会暂停计时或提交答案。
- 可以继续在消息框里打字、排队发送。消息留到下一轮，不会提交答案或加时。切题和收起面板会保留答题草稿；在同一页签刷新后，先核对恢复的选择和文字再操作。
- 如果原生审批暂时隐藏了输入框，审批结束后回原会话即可继续查看未结束的问题。
- 停止回合通常用消息框旁的停止图标。有消息草稿、看不到原停止入口时，如果面板出现「停止当前回合」，点一次查看影响，再点一次确认。停止会取消仍在等待的整批提问，不会停止后台作业。

### 作答、切题和跳过

一次只显示一道题。题号两侧的箭头可以前后切题。**点末题的「跳过」前先核对前面的草稿**：如果其他题都已有答案或标为跳过，这个按钮会直接发送整批，不会再让你点「提交」。

1. **单选**：点一个选项会自动进入下一题。「推荐」不代表已经选中。要改选，先用左箭头返回。
2. **多选或自己填写**：可以同时选多个选项，也可以在「输入你的答案」里填写一份独立回答。点输入框会选中自定义项，Enter 换行。先确认输入法候选文字，再点「下一题」。多选时若不想发送自定义文字，请点输入框旁的勾取消选择，别只把文字删空。
3. **提交**：在末题点「提交」发送整批。只有一道题时，点「提交」发送答案，点「跳过」直接表示不答。非末题点「跳过」会先保留标记，返回修改答案可撤销跳过。
4. **核对结果**：按时全部答完且选项不重名时，看会话里的回复气泡。有跳过、超时或重名选项时，展开「提问记录」核对等待结束时的状态、选项序号和说明。原记录不会改写为后来的答案。补答看后续的「收到补答」通知，到期后跳过看后续的「用户选择不答」通知。很长的回答可能只留下预览，请在提交前另存全文。

### 到期、加时与补答

同批问题共用一个倒计时，默认 180 秒。切题和填写草稿不等于提交。到期时只返回已提交的答案；跳过和到期未答会另行通知 Agent，都不表示同意或授权。

- **暂停**：点「暂停」，看到「已暂停 · 等待回答」后，本批倒计时停止。准备好后可直接作答或点「恢复计时」。暂停不会延长外层程序的时限，也不能阻止回合被取消。离开前如需 Agent 继续工作，请不要让问题一直停在暂停状态。
- **延长等待**：点「+3 分钟」（文字随设置变化），给本会话仍在计时的各批问题加时。可以多次点击，不影响已暂停或已到期的问题。
- **自动加时**：首次进入作答区、点选或输入时，自动延长一次，默认加 180 秒。已经手动加时或暂停过的批次不再自动加时。聚焦和输入不会暂停计时。
- **超时补答**：展开「可补答」后可以补交答案或跳过。原会话会收到通知，空闲时会唤醒 Agent，不恢复原来的等待。本版同一批有多道可补答题时，要全部处理才能提交。仍未决定的题不要勉强点「跳过」，可以在会话中单独说明已确定的答案。
- 新一批问题到来时，会清理到期超过 24 小时的旧题。重启、停用或卸载也会清空面板里的暂存题；需要补充时请直接在原会话回复。
- **限时程序（PTC）提问**：若提问由限时程序发起，给问题加时不会延长外层程序的时限；如果程序需要立刻按答案分支，建议让 Agent 给不同分支的选项起不同名称。

### 提交未确认或失败

- 单题「回答已提交」只表示这道题已受理。若多选题同时选了普通选项和自定义项，但自定义回答为空或全是空白，即使按钮能点，这道题也会被拒绝，其他题可能已经受理。先核对每道题的反馈，只修改仍待处理的题；再看原会话里的实际回复或补答通知。
- **遇到断线或结果未确认时**，先保留草稿，不要反复点提交。连接恢复或同页签刷新后，面板会自动只读核对原操作而不会重复发送；确认未生效且允许重试时再操作。
- 原题消失时，「答题草稿」只记录当时的选择和文字，可能已经发出，不能据此重发。只有标为「未提交的答题草稿」的内容才确定没有提交；仍需回答时可复制到原会话，之后点「删除草稿」并确认。
- 整批被拒绝时，检查 `questions` 格式及同题是否存在标签与说明完全相同的重复选项。

### 命令预期有输出，却没有结果

`silentFailureGuard` 默认关闭，开启后对「适用预设」名单内的预设生效。部分受限环境可能在启动前拦下带输出捕获的命令（如变量赋值、子表达式、`2>&1` 或重定向），但正常执行且输出被捕获时也会呈现空输出。

出现「无法确认命令是否执行」提示时，按三步排查：

1. 先核对作业退出码与预期副作用（做过重定向就先检查目标文件；PowerShell 的 `$LASTEXITCODE` 仅在原进程有效）。
2. 仍不确定执行通道是否正常时，单独跑一条无副作用、不捕获输出的探针（如 `Write-Output EXEC_CHECK`）。
3. 确认结果、可重复性与授权后再决定是否重试，不要直接重跑原命令充当检查。

## 7. 高级组合

本节面向编写 DSH 组合或自建预设的作者；日常使用直接选随包预设并用设置页调整即可。

### 文件配置与旧配置迁移

在 DSH 组合声明中，区分两类行：

- **宿主配置行** `async-tools-host`：承载共享设置、设置页与提问服务，不带 `toolName`，预置设置写在 `config.settings`。
- **工具行**：放在预设的 `config.plugins` 中，通过 `config.toolName` 指定注册哪个工具。

如需在文件中预置设置，先确认目标实例实际使用的 `DSH_HOME`（默认用户目录 `.dsh`，服务启动器可能另行指定），再编辑 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml`（先备份，不改 DSH 自动生成的根配置）：

```yaml
- id: async-tools-host
  config:
    settings:
      agentLang: zh
      defaultYieldMs: 30000
```

若该文件已有 `async-tools-host` 覆盖项，请在原项的 `config.settings` 中合入字段并保留其他配置，不要追加第二份同 ID 覆盖。保存后等 DSH 加载并在设置页核对。本线不迁移 0.2.x 旧字段。

### 从完整预设创建自建预设

尚无自建预设时，直接基于随包的[完整异步预设](<../presets/dsh-async.patch.yml>)复制最稳妥：

1. 复制其中的整份 `- insert:` 声明（含完整 `config.plugins`）。
2. 追加到目标 profile 的 `cordis.patch.yml` 顶层列表中（保留原内容）。
3. 仅修改外层身份：`id` 改为唯一值（如 `preset-my-async`），`config.id` 改为 `my-async`，按需改 `config.name` 和 `description`，不要全局替换内部的 `dsh-async`。
4. 结束活动任务后保存并按提示重载，新建会话验证五个工具。
5. 到插件设置的「适用预设」勾选 `my-async` 并保存（新预设保留了 `inject: [asyncToolsHost]` 依赖）。

### 给已有自建预设挂入全部五工具

仅适用于直接调用工具的预设，开始前确认原预设已包含作业管理、子代理控制及所需服务：

1. **设置作业通知**：在预设的 `@deepseek-ai/dsh-tool-jobs` 行中将 `config.inlineOutputBytes` 显式设为 `0`（避免宿主在发通知时提前读走一次性结果；只挂模型查询工具时无需改此项）。
2. **核对工具白名单（rc.3 / rc.4）**：如果 `@deepseek-ai/dsh-tool-registry-native` 设置了 `config.allow`，确认其中包含五个异步工具和所需管理工具。
3. **合入工具行**：将 `async_run`、`async_wait`、`async_agent`、`async_list_subagent_models` 的完整声明（保留 `name`、`inject`、`config`）合入 `config.plugins`；将 `async_workflow` 完整声明放入提供 `workflowEngine` 的 `delegation` 组（保留 `workflow-ptc` 与隔离配置）。
4. 保存重载，新建会话确认五个工具可用且 `job_output`、`wait_agent` 已隐藏，再到「适用预设」勾选保存。

### 子代理默认值与可选预设

以下字段写在 **`async_agent` 工具行的 `config`** 下（与 `toolName` 同级，不是插件设置或调用参数），修改后需重载：

| 字段 | 说明 |
| --- | --- |
| `agentOptions` | 预置 `provider`、`model`、`reasoningEffort` 字符串及正整数 `maxTokens` |
| `agentPreset` | 子代理默认预设 ID（省略时继承父预设） |
| `allowedAgentPresets` | 允许父 Agent 选择的子代理预设 ID 数组（非空无重复；若配了 `agentPreset` 须在其中） |

```yaml
toolName: async_agent
agentPreset: writer
allowedAgentPresets: [reviewer, writer]
agentOptions:
  maxTokens: 4096
```

配置了 `allowedAgentPresets` 且后端支持独立选预设时，`async_agent` 才会暴露 `agent_preset` 参数。未显式传模型时，解析优先级为：调用显式参数（需过策略检查）→ 工具行 `agentOptions` → 后端默认 → DSH 默认子代理路由 → 宿主继承规则。

### 开发链接

已公开版本可从 `adapt/dsh-0.3.0-alpha` 检出对应提交。本地候选请使用与安装包一起提供的源码。开发链接仅用于专用测试实例，不要把日常实例指向正在编辑的工作树。

## 8. 停用、恢复与报障

如果只是想把新提问交回 DSH，关闭「启用异步提问」并保存即可（不影响面板里已有问题）。停用 `async-tools-host`、停用整包或卸载会取消仍在等待的提问并移除补答入口，请先收尾待答问题。

停用或卸载步骤：

1. 用 `job_list` 检查活动作业，保存需要的结果，用 `job_kill` 停掉不需要的作业（子代理用 `interrupt_agent`）。
2. 在 DSH 设置中把**默认预设**切换为其他预设。若仍指向 `dsh-async` 或 `dsh-async-create`，移除后新建会话会报 `agent-preset/not-found`。
3. 在插件管理页停用或移除本插件的组合声明与依赖，按提示操作。
4. 新建会话验证正常（若出现 `agent-preset/not-found`，在 DSH 设置中清除或重选默认预设即可）。

若重新打开旧会话时提示找不到预设，重新启用本插件及原预设即可恢复。只停用 `async-tools-host` 时，依赖它的预设会显示「等待依赖」。

报障请提交至 [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>)，附上插件／DSH／Node 完整版本、操作系统、预设、相关设置和最小复现步骤；提交前务必清除令牌、cookie、密钥、私有 URL 和敏感路径。项目由个人维护，接受 issue，暂不接受外部 PR。文档维护遵循[文档原则](<documentation-principles.md>)。

## 设置分散保存

当前配置方案（Profile）只对当前方案生效；DSH 用户配置（`DSH_HOME`）由多个方案共用。当本插件的设置同时分布在这两份文件里、而设置页当前一次只能写入其中一份时，页面会提示「设置分散保存」：

- **通常无需合并文件**：当前生效值合适就保持现状；如果清空了某项导致无法保存，点该项旁的「撤销清除」即可保存其余修改。
- **区分改值与清除**：「关闭开关」是显式保持关闭，「清除自定义值」是恢复跟随继承配置；设置页不能跨文件删除另一份配置里的自定义值。如果编辑期间保存位置有变，核对适用范围后点「按新位置核对修改」再保存。

### 请 Agent 帮忙排查

在受影响项旁点「查看原因」→「复制处理说明」（只会复制一段文字，不发送消息也不改文件），粘贴到会话里补充你的意图（例如「只想恢复当前方案继承，不动其他方案」），让 Agent 先给建议再确认操作。

### 手动清除单个配置项

1. 在「查看原因」记下**原文件完整路径**（注意区分方案目录与 `DSH_HOME` 下的 `cordis.patch.yml`）和「配置项」键名。
2. 先将原文件备份到配置目录之外。
3. 用文本编辑器打开原文件，定位 `async-tools-host` 下的 `config.settings`，确认除 `_asyncToolsOverride` 外还有其他设置项时，删除目标键那一行并保存（若它是最后一项或结构复杂，建议先按上节请 Agent 帮忙核对）。
4. 等 DSH 重载后回到设置页确认生效值与来源；如需撤销，用备份还原即可。

> **关于 `_asyncToolsOverride`**：当自定义值恰好与继承值相同时，插件会在 `config.settings` 中使用内部标记 `_asyncToolsOverride` 防止 DSH 误删该选择。它不存具体设置值，也不出现在界面中；手改配置文件时请勿手动编辑或删除它。

想减少今后分散保存的限制，可以把只用于当前方案的设置留在当前方案，多个方案共用的再放进 DSH 用户配置。
