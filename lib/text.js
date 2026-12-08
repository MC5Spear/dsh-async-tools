/**
 * 模型侧文案的双语表与取值函数（需求 §5.3，设计 §5.2）。
 *
 * 表里只放**文案**；数字与条件分支留在原构建逻辑里，经 `t(lang, key, vars)`
 * 的 `{name}` 占位插值进入句子。
 *
 * 键集纪律：两档（`en` / `zh`）的键集必须**完全相等**——少一个键就是少一句提示，
 * `tools/check-model-text.mjs` 的静态层按这条判红。
 *
 * 操作者一侧（stderr 通告、logger、注释）**不进本表**：它维持中文，不属于
 * `agentLang` 的开关范围（需求 §5.3）。
 *
 * @module dsh-async-tools/text
 */

/** 支持的语言档（`agentLang` 的值域；`uiLang` 的 "auto" 不在此列）。 */
export const LANGS = ['en', 'zh'];

// ── 执行器称呼按实际平台组装（DOC-SHELL-01）──────────────────────────
// 命令文案不再把 PowerShell 写成所有部署的固定事实：Windows 宿主的现役执行器
// 是受限 pwsh（设计 3.1）；其余平台的现役执行器是 bash 家族（设计 3.1.1
// 「win32 默认 pwsh；其余平台默认 bash」），主描述统称 shell、内置对照面写
// bash。取 `process.platform`（进程内平台不变，模块装载时定稿即可）；Linux
// 侧的实际文案与行为待对应环境实测后修订（issues 清单 DOC-SHELL-01）。
const ON_WINDOWS = process.platform === 'win32';
/** 主描述与参数说明里的执行器称呼（win32＝PowerShell，其余平台统称 shell）。 */
const SHELL_LABEL = ON_WINDOWS ? 'PowerShell' : 'shell';
/** 内置同步 shell 工具的对照名（win32＝pwsh，其余平台＝bash）。 */
const BUILTIN_SHELL_TOOL = ON_WINDOWS ? 'pwsh' : 'bash';

/**
 * 双语文案表。键用点分命名：
 * `tool.<名>.<段>` / `param.<名>.<参数>` / `note.<用例>` / `error.<用例>` /
 * `render.<标记>` / `digest.<段>` / `detail.<段>` / `verdict.<用例>` / `route.<用例>` /
 * `discipline.<段>`（纪律段：`discipline.jobsCollect` 是 tool:jobs 遮蔽段的收集句，
 * 由 lib/jobs-shadow.js 的 jobsShadowText 随 agentLang 组稿；同族其余键为静默失败
 * c 防线常驻纪律段，宿主侧 systemPrompt 注入用） / `token.guidance.<id>`（Token
 * 优化 16 条可选纪律原文，注入与设置页预览共用；`token.guidance.<id>.label` 为
 * 设置页条目标签，不进提示段——需求 §5.7.13，客户端词典同键运行副本经测试逐字互锚） /
 * `goal.<组>.<名>`（目标继续 async_goal 的工具定义、组稿指引段与执行期拒绝原因，
 * 需求 3.5/5.7.4，设计 §3.7/§5.6.1——19 键两语逐字锁定，不得改写或增删）。
 *
 * 占位符豁免：`{plural}` 仅 en 档需要（英文复数屈折，`render.workflowCompleted`/
 * `detail.workflowAgents` 两键）；zh 档无屈折、模板不含该占位符，调用方多传无害
 * （`t()` 只做模板替换）。其余键的占位符集合两档必须一致。
 */
export const TEXT = {
  en: {
    // ── 描述片段：digest（async_run 独有 yield；等待入口共用 wait） ──────────
    'digest.yield': 'The first wait defaults to {defaultYieldMs} ms (pass yield_ms, range {minYieldMs}–{maxYieldMs} ms);',
    'digest.wait': 'Per-call wait budgets must be passed explicitly, range {minWaitMs}–{maxWaitMs} ms;',

    // ── async_run 主描述 ─────────────────────────────────────────────
    'tool.run.p1': `Run a ${SHELL_LABEL} command with a first-wait budget. `,
    'tool.run.p2': `If it finishes within the {defaultYieldMs} ms default first wait you get its output, like a normal command tool; if it outlives the first wait the command is NOT killed — it keeps running in the background and you immediately get a job id (job_id): continue other work; when the job settles, its result body is delivered directly — attached to an async_wait return you have in flight, or as a completion message (no extra retrieve call). During the first wait a user steering message ends only the wait, never the command — the same job id comes back right away; a stop of the turn also ends only the wait, but the host may replace the visible result with a cancellation error, so the job id may not reach you — recover it from job_list or the completion message. Difference from the built-in ${BUILTIN_SHELL_TOOL}: the built-in foreground mode kills the process tree at the deadline; this tool only does a first wait. `,
    // b 防线警示段（需求 §6.3）：只在「有约束执行器 且 开关开 且 读取描述的会话
    // 实际预设 ∈ 当场绑定名单」时拼到 async_run 描述尾部（第三项按会话经
    // lib/index.js 的遮蔽定义现算传入，PRESET-ISOLATION-02——共享基础文本不含
    // 本段）；前导 \n\n 自带（buildToolText 是空串 join，无前导空白会与前段粘连）。
    // 按平台组装（DOC-SHELL-01，U3——与 discipline.block 的平台两态同一模式）：
    // Windows 部署的现役执行器是 pwsh，判别特征含 $LASTEXITCODE 逐字保留；其余
    // 平台不预设执行器——去掉 pwsh 专有变量，保留退出码标记与副作用核实。
    'tool.run.warnCapture': ON_WINDOWS
      ? '\n\nCaution (this deployment): a command in capture form (2>&1, $(...), a variable assignment, or output redirection) can die silently at process creation under the restricted sandbox — nothing executes and the capture stays empty; an executed command can also leave an empty capture when the redirection consumes all output. Empty output alone proves neither reading: check the exit-code marker and $LASTEXITCODE first (exit code 0 is one possible reading — a legitimately empty output; judge against what this command was expected to produce), then probe the execution channel with a separate, harmless command that carries no capture form.'
      : '\n\nCaution (this deployment): a command in capture form (2>&1, $(...), a variable assignment, or output redirection) can die silently at process creation under the restricted sandbox — nothing executes and the capture stays empty; an executed command can also leave an empty capture when the redirection consumes all output. Empty output alone proves neither reading: check the exit-code marker and any expected side effects first (exit code 0 is one possible reading — a legitimately empty output; judge against what this command was expected to produce), then probe the execution channel with a separate, harmless command that carries no capture form.',

    // ── async_agent 主描述 ────────────────────────────────────────────
    // p5 两套按当前后端 inheritsParentContext 取用（需求 §2.3.1：任务说明按后端
    // 是否继承上下文如实编写；设计 §5.2 两套文案随同一重算点切换）。
    'tool.agent.p1': 'Delegate a self-contained task to a NEW background subagent; returns immediately with its agent_id. ',
    'tool.agent.p2': 'Background-only by construction: there is no run_in_background parameter, it never waits and never polls. ',
    'tool.agent.p3': 'Delegates via the configured subagent provider (currently: {provider}). ',
    'tool.agent.p4': 'Optionally supply provider and model together to select the subagent\'s LLM route; the pair is checked against the CURRENT dsh model-selection settings at call time (route changes made between calls take effect on the next call). Omit both to use configured defaults or inherit the parent route. Call async_list_subagent_models to list or search available routes before choosing. ',
    'tool.agent.p4NoRoute': 'The currently configured subagent backend does not declare support for agent route options, so provider, model and reasoning_effort are not accepted here; the subagent runs on the backend\'s own route. ',
    'tool.agent.p5': 'The subagent does not see this conversation — pass a complete, self-contained prompt. ',
    'tool.agent.p5Inherit': 'This subagent backend inherits the parent conversation context (the subagent can read this dialogue); the task brief should still be self-contained and may refer to paths and conventions already established in this session. ',
    'tool.agent.p6': 'Wait for it with async_wait(targets=[{kind:"agent", id:...}], wait_ms=...): bounded; a user steer interrupts the wait while the subagent keeps running; its final answer arrives as its own message. ',

    // ── async_workflow（需求 §2.4；p1 的脚本契约与宿主 tool-workflow 的 DESCRIPTION
    //    同源——它是模型侧规格，两套措辞会漂移）───────────────────────────
    'tool.workflow.p1': 'Run a JavaScript workflow script that orchestrates subagents at scale. Use this for work that fans out across many independent pieces — an audit over many files, a migration, multi-angle research, adversarial verification of findings — where you write the orchestration as a script instead of delegating turn by turn.\n\nThe workflow\'s identity rides the `meta` parameter as JSON: required `name` (short kebab-case) and `description` strings, optional `whenToUse` string and `phases` array (`{title, detail?, provider?, model?}`). The `script` parameter is the plain JavaScript body ONLY (NOT TypeScript, and NO `export const meta` statement — meta is a parameter, not code), running with top-level await; end with `return <value>` — the value must be JSON-serializable and is this tool\'s result.\n\nScript-body hooks:\n- `agent(prompt, opts?): Promise<any>` — run one subagent to completion. Without `opts.schema` it resolves to the child\'s final text; with `opts.schema` (an object-rooted JSON Schema using ONLY type/properties/required/additionalProperties/items/enum/const/oneOf — no pattern/format/numeric bounds) it resolves to the validated object. Resolves `null` when the child fails (filter with `.filter(Boolean)`). Other opts: `label` (display), `phase` (progress group), and independent `provider`/`model` LLM target overrides (either may be provided alone). Anything else (`effort`/`isolation`/`agentType`) is rejected loudly.\n- `pipeline(items, ...stages): Promise<any[]>` — run each item through the stages independently with NO barrier between stages (prefer this for multi-stage work). Each stage receives `(prev, item, index)`. An ordinary stage throw drops that ITEM to `null` and skips its remaining stages.\n- `parallel(thunks): Promise<any[]>` — run zero-argument functions concurrently and await ALL of them (a barrier; use only when a stage genuinely needs every prior result together). A throwing thunk resolves to `null`.\n- `phase(title)` — start a progress phase; `log(message)` — narrate progress; `args` — the tool call\'s `args` input, verbatim.\n\nMisused hooks (bad arguments, unknown options, unsupported schemas, tripped caps) throw errors that ALWAYS kill the script — they never dissolve into a per-item `null`.\n\nConstraints: concurrency and total-agent caps apply; no filesystem, network, timers, or Node.js APIs are provided — the agents do the work, the script only coordinates them. ',
    'tool.workflow.p2': 'Use this tool ONLY when the user explicitly asks for a workflow or for large multi-agent orchestration; for one or two delegations prefer async_agent. The run is ALWAYS a background job — there is no run_in_background parameter. If it settles within the {defaultYieldMs} ms default first wait you get the full, truncatable result, like a foreground call; if it outlives the first wait the run is NOT cancelled — it keeps running in the background and you immediately get a job id (job_id): continue other work; when the run settles, its result body is delivered directly — attached to an async_wait return you have in flight, or as a completion message. During the first wait a user steering message ends only the wait, never the run — the same job id comes back right away; a stop of the turn also ends only the wait, but the host may replace the visible result with a cancellation error, so the job id may not reach you — recover it from job_list or the completion message. To actually cancel an orchestration, stop it with job_kill.',

    // ── 参数说明 ──────────────────────────────────────────────────────
    'param.run.command': `The ${SHELL_LABEL} command to execute.`,
    'param.run.description': 'Clear, concise description of what this command does in active voice, 5-10 words.',
    'param.run.yield_ms': 'First wait in milliseconds ({minYieldMs}-{maxYieldMs}). Defaults to {defaultYieldMs}. On expiry the command moves to the background and a job id (job_id) is returned.',
    'param.run.workdir': 'Working directory. Defaults to the session working directory.',
    'param.run.sandbox_permissions': 'The wider sandbox mode this command needs. Only valid as a one-shot retry of a command the sandbox just denied; requires justification and user approval.',
    'param.run.justification': 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access.',
    'param.agent.description': '3-5 word label for display.',
    // prompt 两套同 p5：继承上下文的后端如实说明可见性（需求 §2.3.1）。
    'param.agent.prompt': 'The complete, self-contained task for the subagent (it cannot see this conversation).',
    'param.agent.promptInherit': 'The task brief for the subagent. This backend inherits this conversation\'s context, so the brief may refer to paths and conventions already established here; keep it self-contained.',
    'param.agent.cwd': 'Initial working directory for the subagent. Relative paths resolve against your current effective directory; omitted, the subagent inherits it. Directory changes afterwards do not affect each other.',
    // name 仅扁平形态（rc.2+ 宿主）暴露（设计 §7.4.3）：规则与宿主名称层一致。
    'param.agent.name': 'Optional short name for the subagent (this host supports it): 1-32 characters, lowercase letters/digits/hyphens, starting with a letter; `lead` is reserved for the root agent; unique among this creator\'s subagents (including in-flight reservations); omitted, the host assigns the first free agent-N. Invalid or conflicting names are rejected before the derivation — no silent renaming.',
    'param.agent.provider': 'LLM provider route for the subagent. Supply together with model; omit both to use configured defaults or inherit the parent route; backend route defaults participate only when preflight merging is triggered (an explicit selection or row-configured route fields).',
    'param.agent.model': 'Exact model id under the provider. Supply together with provider; omit both to use configured defaults or inherit the parent route; backend route defaults participate only when preflight merging is triggered (an explicit selection or row-configured route fields).',
    // reasoning_effort 键按宿主契约形态分档（COPY-RC-EFFORT-01，设计 §7.4.3）：
    // 嵌套形态（rc.1）可单独提供；扁平形态（rc.2+）显式指定强度必须在同一调用
    // 里同时提供 provider 与 model，只显式选择路由而省略强度时使用所选模型
    // 默认值，三者全省略按配置默认与兼容继承处理——正断言口径，不写成
    // 「三键齐备或全省略」的排他句。消费点在 descriptions.js 按
    // subagentContract() 形态选键（与 param.wait.targets.idFlat 同款分档）。
    'param.agent.reasoning_effort.nested': 'Reasoning effort for the effective child route. May be supplied alone; validated against the finally effective route.',
    'param.agent.reasoning_effort.flat': "Reasoning effort for the effective child route. When set explicitly, provider and model must be supplied in the same call; naming the route while omitting the effort uses the selected model's default effort (the parent's or the config's effort is not carried over even when the route is unchanged); omitting all three falls back to configured defaults and compat inheritance rules.",
    'param.agent.agent_preset': 'Agent preset for this child. Omit to use the configured default or inherit the parent preset.',
    'param.agent.agentPresetChoices': ' Allowed presets: {choices}.',
    'param.workflow.script': 'The plain-JS workflow script body (top-level await allowed; NO `export const meta` statement; end with `return <json-value>`).',
    'param.workflow.meta': 'The workflow identity block (plain JSON — never code).',
    'param.workflow.meta.name': 'Short kebab-case workflow name.',
    'param.workflow.meta.description': 'One-line description of what the workflow does.',
    'param.workflow.meta.whenToUse': 'Optional guidance on when this workflow applies.',
    'param.workflow.meta.phases': 'Optional phase declarations matched by phase() calls.',
    'param.workflow.meta.phases.title': 'The phase title phase() calls match by exact string.',
    'param.workflow.meta.phases.detail': 'Optional one-line description of the phase.',
    'param.workflow.meta.phases.provider': 'Optional provider override this phase is expected to use.',
    'param.workflow.meta.phases.model': 'Optional model override this phase is expected to use.',
    'param.workflow.args': 'Optional JSON input exposed to the script as the `args` global (wrap a bare list as a field, e.g. {"files": [...]}).',
    'param.workflow.yield_ms': 'First wait in milliseconds ({minYieldMs}-{maxYieldMs}). Defaults to {defaultYieldMs}. On expiry the orchestration moves to the background and a job id (job_id) is returned.',

    // ── note / 句柄文案 ──────────────────────────────────────────────
    // 共享首次等待模板的主体称谓（设计 §2.5）：按路径取「命令」或「工作流／编排」，
    // 编排不得误称命令。{subject} 由 output.js 的 yieldNote 按 kind 注入。
    'subject.command': 'command',
    'subject.workflow': 'workflow',
    'note.yield.running': 'The {subject} is still running: it outlived the {yieldMs} ms first wait (about {elapsedMs} ms elapsed). It was NOT terminated.',
    'note.yield.keepWorking': 'Keep working on other things; do not idle-wait. When you need its output, call:',
    'note.yield.cap': 'Per-call wait cap is {maxWaitMs} ms. The {subject} is unaffected; its result arrives on its own — with a later wait return, or as a completion message — so no retrieve call is needed. If a later wait returns status:"running", reassess whether you still need it before choosing to keep working, wait again, check, or finish the turn.',
    'note.yield.earlyByUser': 'The first wait ended early: a user message arrived (about {elapsedMs} ms in); the {subject} itself is unaffected.',
    'note.yield.budgetUnverified': 'The {subject} outlived the {yieldMs} ms first wait (about {elapsedMs} ms elapsed), but the follow-up check could not confirm its current state — the job list read failed or the job is no longer listed. It may have settled; use the handle below to re-check instead of assuming it is still running.',
    'note.yield.userUnverified': 'The first wait ended early: a user message arrived (about {elapsedMs} ms in); ending the wait did not stop the {subject}. The follow-up check could not confirm its current state — use the handle below to re-check instead of assuming it is still running.',
    'note.yield.unverified': 'The follow-up check could not confirm the {subject}\'s current state (the job list read failed or the job is no longer listed); it may have settled — use the handle below to re-check instead of assuming it is still running.',
    // 取消口径（需求 §2.1.2：取消与预算到期分别说明——被取消不等同于超出预算）。
    'note.yield.cancelled': 'The call was cancelled during the first wait (about {elapsedMs} ms of the {yieldMs} ms budget); the {subject} was not terminated by the cancellation.',
    // 首等内已结算但条目额度已满（WAIT-ITEMS-01 残余）：真实结局＋整条延后——
    // 状态行与正文都不在本输入交付，不是 0 字符直付。领取出口只承诺真实可用的
    // 续取：显式零等待点名或下一等待载体的批次装配（WAIT-FIRST-DEFER-COPY-01
    //——完成消息重投按剩余额度到达的旧承诺已删除，那是宿主投递节奏、非本包
    // 可控的续取出口）。
    'note.yield.settledDeferred': 'The {subject} settled within the first wait (outcome: {status}), but this input already carries its full quota of result entries — the whole entry is deferred: no body and no status line are delivered here, and nothing is lost. Collect it with the call below, or with the next wait-carrier batch.',
    // 上键超长 id 的降级档（WAIT-DEFER-ID-022）：定向示例行放不下完整编号时，
    // 示例不再承载截短编号（照抄＝无效调用串），出路改不带 targets 的零等待
    // ——按下一模型输入的剩余额度领取（额度耗尽时本条继续延后、不丢失，
    // 不承诺本次或全部交付），完整编号可从 job_list 取回后再定向点名。
    'note.yield.settledDeferred.noTarget': '  async_wait(wait_ms=0) — collects ready results as the next model input\'s remaining budget allows; an exhausted budget keeps this entry deferred (not lost). job_list shows the full id.',
    // 首等直付被份额裁剪（WAIT-S01）：直付结果不带 job_id，这里直接附句柄与
    // 续取调用；中段已交账本缓冲保留，不承诺零等待一次取齐。超长编号落
    // .noTarget 档（WAIT-DEFER-ID-022 同款）。
    'note.firstWaitTruncated': 'Job {jobId}: the omitted middle of this output is kept, not lost. To continue reading it, call:',
    'note.firstWaitTruncated.noTarget': '  async_wait(wait_ms=0) with no targets — ready results, including this kept middle, are delivered as the next model input\'s remaining budget allows; job_list shows the full id.',
    'note.waitAgain': 'Waited {waitedMs} ms; the job is still running (unaffected). You can work on other things and call async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...) later; per-call wait cap is {maxWaitMs} ms.',
    'note.agentWaitAgain': 'Waited {waitedMs} ms; the subagent has not changed yet (unaffected, still running). You can work on other things and call async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms=...) later; per-call wait cap is {maxWaitMs} ms.',
    // 到期/收敛后的复查读取失败（需求 §2.2.2：无法证实时不得宣称目标仍在运行）——
    // 与确认仍在运行的 waitAgain 分开；只陈述未证实并给重试出路。
    'note.recheckFailed': 'Waited {waitedMs} ms; the follow-up status check could not confirm this job\'s state (the job list read failed, or the job is no longer listed for this caller), so it is unverified — the job may have settled in the meantime. Call async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...) again to re-check; per-call wait cap is {maxWaitMs} ms.',
    'note.agentRecheckFailed': 'Waited {waitedMs} ms; the follow-up status check could not observe the subagent, so its current state is unverified — it may have stopped running. Call async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms=...) again to re-check; per-call wait cap is {maxWaitMs} ms.',
    'note.interrupted': 'Wait interrupted: a user message has arrived and will appear in your next input (waited {waitedMs} ms). Ending the wait did not stop the background work you were waiting on. Handle the user message first; to resume waiting later, call {resume} again.',
    'note.interruptedPreexisting': 'Wait not started: a user message had already arrived before this wait began and will appear in your next input. Ending the wait did not stop the background work you were waiting on. Handle the user message first; to wait later, call {resume} again.',
    'note.cancelled': 'The wait was cancelled after {waitedMs} ms; the cancellation did not stop the background work you were waiting on. To wait again later, call {resume}.',
    'note.cancelledPreexisting': 'The call was cancelled before the wait began; the cancellation did not stop the background work you were waiting on. To wait again later, call {resume}.',
    'note.settled': 'Subagent {agentId} is no longer observed running. Its final answer will arrive as a separate message in the conversation; it is not part of this return value.',
    'note.agentStarted': 'Subagent delegated in the background. When you need its result, wait with async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms={defaultWaitMs}) (an example wait value; wait_ms is still required and errors when omitted); a user steer interrupts the wait while the subagent keeps running. Its final answer arrives as its own message in the conversation; list_agents shows progress at any time. ',
    // 扁平形态（rc.2+）的地址行（设计 §7.4.3 回执三概念）：agent_id 恒为稳定 ID，
    // 地址＝宿主确认的 activation.name（无名链回退为同一 id）。注意（§7.4.4）：
    // 未来任何提及 send_message／interrupt_agent 的指引文案必须按形态分派参数
    // 口径（rc.1 用 agent_id、rc.2+ 用 agent），不得写死单一形态。
    'note.agentAddress': 'Subagent address: {address} — send_message / interrupt_agent take this address (or a bare single-token id); async_wait keeps taking the agent_id above.',
    // 静默失败防线（需求 §6.3＋9.4 绑定名单；ACCEPT-SILENT-01 两步核实语义）：
    // 签名 1 条件式 + 签名 2 直陈式，两键只在「开关开 且 调用主体的会话实际
    // 预设 ∈ 绑定名单」时出（判定＝lib/jobs.js 的 guardPresetFor，按结算时刻
    // 现读）。DOC-SILENT-RETRY-CAPABILITY：提权指路只在当前组合确实声明提权
    // 目标（escalationModes 非空）时给——无约束执行器组合改用
    // silentDeniedNoEscalation，不指不存在的参数。
    'note.silentCapture': 'No command output is visible, so it’s not yet clear whether the command ran. The sandbox may have blocked it before startup, or it may have run and sent its output to a variable or file. If the line contained several commands, some may already have run. First check the [exit code] marker, PowerShell’s $LASTEXITCODE if available, and any expected changes. If output was redirected to a file, check that file first. If it’s still unclear, test with a separate short command that changes nothing and prints directly. Only consider rerunning the original command after checking what happened, confirming it is safe to repeat, and getting any permission required for this retry.',
    'note.silentDenied': 'Silent-failure guard: the output matches the visible denial signature of this deployment\'s restricted sandbox — a real refusal, not a capture artifact. A bare call to see the underlying error is a verification step, not permission to rerun the original; rerunning the original command as-is depends on the verification result, reproducibility, and the current authorization, and may use sandbox_permissions when the rerun genuinely needs the wider mode.',
    'note.silentDeniedNoEscalation': 'Silent-failure guard: the output matches the visible denial signature of this deployment\'s restricted sandbox — a real refusal, not a capture artifact. A bare call to see the underlying error is a verification step. This composition offers no sandbox_permissions escalation; decide the next step from the bare-call result and do not expect an escalation path that does not exist.',

    // ── 路由回执（async_agent 的 note 末行；设计 §3.3 四档来源标注） ──────
    'route.requested': 'Child LLM route: {provider}/{model} (requested).',
    'route.configured': 'Child LLM route: {provider}/{model} (tool-configured default).',
    'route.backendDefault': 'Child LLM route: {provider}/{model} (backend route default).',
    'route.mixed': 'Child LLM route: provider {providerPart}; model {modelPart}.',
    'route.partMissing': 'no concrete value read',
    'route.source.configured': '(tool-configured default)',
    'route.source.backendDefault': '(backend route default)',
    'route.source.inherited': '(inherited from this agent)',
    'route.inherits': 'Child LLM route: inherits parent route.',
    'route.inherited': 'Child LLM route: {route} (inherited from this agent).',
    // 推理强度附注同款四档（显式请求 / 工具配置默认 / 后端默认 / 父继承）。
    'route.effortSuffix': ' (reasoning effort: {effort})',
    'route.effortConfigured': ' (reasoning effort: {effort}, tool-configured default)',
    'route.effortBackend': ' (reasoning effort: {effort}, backend default)',
    'route.effortInherited': ' (reasoning effort: {effort}, inherited)',

    // ── render 文本 ──────────────────────────────────────────────────
    'render.truncated': '[output truncated: {omitted} chars omitted]',
    // 裁剪事实的当次上限与定位（COPY-RESULT-LOCATION-01；需求 5.7.10 表两语
    // 原文的运行副本）：确因可调结果字符上限裁剪的载体随裁剪事实携带，{limit}
    // 为本次实际生效字符数（份额或配置值，不取当前编辑值）。en 档占位符按本
    // 词典惯例用 ASCII 名——需求表 en 原文的 {上限} 是两列共享的表格占位名，
    // 花括号本身不进显示（需求 5.7.2），且模型侧 en 档零 CJK 判据不以占位名
    // 破例；zh 档保留 {上限} 原名、由调用点字面替换（output.charLimitLines）。
    'truncation.limit': 'Character limit for this result: {limit}',
    // 定位行用路径档：文本载体没有可点击的直达动作（「View …」动作名属可
    // 点 UI），路径三段与设置页组名/字段标签逐字同源（需求 5.7.4/5.7.5）。
    'truncation.limitLocate': 'Async tool settings → What the agent receives → Result character limit',
    // 子代理后端三态摘要与定位（需求 5.7.11 表两语原文）：后端归因的
    // async_agent 失败首行先给表定事实（宿主工具卡直接显示第一行错误），
    // 再附模型侧细节；{provider} 显示实际后端 ID（zh 档 {后端} 同名替换）。
    'backend.unavailable': 'The subagent backend is unavailable.',
    'backend.unsupported': 'The subagent backend doesn’t support this request.',
    'backend.unverified': 'Couldn’t verify whether the subagent backend is available.',
    'backend.locate': 'Backend for this request: {provider}',
    // 编排结算渲染头（需求 §2.4/§2.2.3）：en 档与宿主 renderResult 同形；
    // 截断走 output.truncate 保首尾（标记在正文中），本键只承担头部说明。
    'render.workflowCompleted': 'workflow "{name}" completed ({count} agent{plural}).\nReturn value:\n',
    'render.exitCode': '[exit code: {code}]',
    'render.killedBySignal': '[killed by signal: {signal}]',
    'render.spillDisk': "[some output exceeded the shell's in-memory limit; retained at the host-reported path(s): {paths}]",
    'render.spillNone': "[some output exceeded the shell's in-memory limit and was dropped; no spill file was reported, so that portion cannot be recovered from this run. If you still need it, recollecting means running a command again — first confirm the command is safe to repeat and still authorized; redirecting output to a file avoids losing it again]",
    'render.lossyPrefix': '[earlier output was partially dropped from memory]',
    'render.spillPaths': '[the host reports spill files for this job (bytes dropped from the memory buffer may be recoverable there): {paths}]',
    // 终态状态行（需求 §2.2.2：终态在模型可见文本中区分 completed/failed/killed，
    // 不依赖可选详情；状态提示不占 maxResultChars 内容预算）。
    'render.jobStatus.completed': '[job completed]',
    'render.jobStatus.failed': '[job failed]',
    'render.jobStatus.killed': '[job killed]',
    'render.readFailed': '[reading the job output failed; the output below is empty — call async_wait(targets=[{kind:"job", id:"..."}], wait_ms=...) again to retry]',
    'render.agentStarted': 'async_agent started.\nagent_id="{agentId}"\n',
    'render.notFound': 'unknown subagent "{agentId}". Known children:\n{children}',

    // ── 作业结局 detail ───────────────────────────────────────────────
    'detail.exitCode': 'exit code: {code}',
    'detail.signal': 'signal: {signal}',
    'detail.lossy': 'output partially dropped from memory',
    'detail.lossyNone': '; no spill file reported',
    'detail.lossyAt': '; retained at the host-reported path(s): {paths}',
    'detail.userArrivedFinished': '(a user message arrived during the wait; the job finished in the meantime)',
    // 编排完成支的作业 detail（随完成快照进入交付读取的终态文本）。
    'detail.workflowAgents': '{count} agent{plural}',

    // ── 子代理状态判定说明 ────────────────────────────────────────────
    'verdict.goneFromList': 'This subagent is no longer in the subagent list (it is no longer observed running).',
    'verdict.notRunning': 'The subagent list no longer reads this subagent as running ({activity}); it is no longer observed running.',
    // DOC-IDLE-COMPLETION：idle 只是公开运行状态（宿主把 maintenance、异常后
    // catch 也映射为 idle）——只述已证状态，不把停止提升为任务完成；任务成败
    // 以宿主真实结算消息与其后的正文判断（settledNote 另行说明领取方式）。
    'via.idle': 'The subagent\'s status turned idle; it is no longer observed running.',
    'via.recheck': 'A follow-up check no longer reads this subagent as running.',
    'via.notice': 'A settlement notice for this subagent was received.',
    'via.noticePreexisting': 'A settlement notice for this subagent had already arrived before the wait started.',
    // 结算通知已见但静止未证实时的前缀说明（WAIT-SETTLE-GATE-01 结算交付前
    // 的注册表复核）：复核未通过期间收到过通知、经翻转出口交付 settled 时注明
    // 通知已见——与 via.idle/via.noResident 拼接使用。
    'via.settleNoticeSeen': 'A settlement notice for this subagent had already been received; ',
    // via.textFallback 已随正文匹配回退档删除（WAIT-NOTICE-ID-01）：结算通知归属
    // 只认 senderSessionId，正文匹配不再产生独立的 via 档。
    'list.diagnostic': '{id} (diagnostic: {reason})',
    'note.agent.interruptedDuringSettle': ' (a user message arrived during the wait)',

    // ── 抛给模型的错误 ────────────────────────────────────────────────
    'error.escalationUnavailable': 'sandbox_permissions is not available in this composition (no sandboxing executor to escalate)',
    // 非严格加宽的启动前拒绝（需求 §6.1）：宿主助手对同级免审批放行，本包口径更严——
    // 同级／更窄／不支持的目标都在进程启动前可读拒绝、零注册零启动。
    'error.escalationSameLevel': 'sandbox_permissions "{mode}" equals this call\'s current sandbox mode, so it is not a widening request; drop the escalation fields and run the command as-is, or request a strictly wider mode.',
    'error.escalationNotWider': 'sandbox_permissions "{requested}" is not strictly wider than this call\'s current "{effective}" mode; choose a strictly wider mode or run without escalation.',
    'error.sandboxPolicyMissing': 'async-tools: the mounted shell executor confines but ctx.sandboxPolicy is missing',
    'error.startRefused': 'async-tools: the command was refused before the process launched — nothing is running{limitNote}: {detail} {aliveNote} Use job_kill to stop an unneeded job, or wait for it to finish, then retry.',
    'error.startRefusedPlain': 'async-tools: the command was refused before the process launched — nothing is running: {detail} This is not a capacity limit; stopping other jobs will not help.',
    // 显式 workdir 的 shell 准备失败诊断（设计 §3.1）：真实原错由调用处以原文
    // 独立拼接（不进占位模板；killed 触发形态的原错已在输出中，不再拼接）；
    // 核实结论四态键见下。
    'error.workdirPrep': 'async-tools: the command process could not start. Requested workdir: {requested}; resolved path: {resolved}; session working directory: {cwd}. {verdict} {action}',
    'error.workdirPrepMissing': 'The resolved directory does not exist.',
    'error.workdirPrepExists': 'The resolved directory exists, so the failure has another cause — check the command and how it launches.',
    'error.workdirPrepNotDirectory': 'The resolved path exists but is not a directory — workdir must point to a directory.',
    'error.workdirPrepUnverified': 'Could not verify whether the resolved directory exists.',
    'error.workdirPrepAction': 'Correct workdir and retry, or check the target directory first.',
    'error.noAgentRun': 'async-tools: async_run must be called from a model turn — it registers the command as an owned background job whose completion notice is the recovery channel, and there is no agent context here. For a one-off synchronous command, use a session whose preset provides a synchronous shell.',
    'error.noAgentWorkflow': 'async-tools: async_workflow must be called from a model turn — it registers the orchestration as an owned background job whose completion notice is the recovery channel, and there is no agent context here. For a one-off orchestration, use a session whose preset provides the native workflow entry.',
    'error.workflowEngineMissing': 'async-tools: the workflowEngine service is not available in this composition — load a workflow engine provider (e.g. @deepseek-ai/dsh-workflow-ptc) inside the delegation group.',
    'error.workflowEmptyName': 'async-tools: meta.name must be a non-empty string — it becomes the job label shown in job listings (short kebab-case is customary)',
    // 根值守卫（B-SOL-01，需求 §2.4.1）：脚本层抛错文案（包装进脚本）与结算防御支
    // 的失败 detail——两者都到达模型，两语一致。
    'error.workflowRootGuard': 'workflow script returned no JSON-serializable value (undefined root); return an explicit value, or null if null is intended',
    'error.workflowRootUndefined': 'workflow script returned an unserializable root value (undefined)',
    'error.currentLimit': ' (current limit: {limit})',
    'error.noLiveJobs': 'No other live jobs were found.',
    'error.liveJobs': 'Live jobs: {jobs}.',
    'error.unknownJob': 'unknown job "{jobId}"; call job_list to see live job ids',
    'error.queryFailed': 'async-tools: reading the job list failed (the job may still exist); retry async_wait later — this is not "unknown job"',
    'error.unknownAgent': 'unknown subagent "{agentId}"; it is not a child of this session. Known children:\n{children}',
    'error.waitMsInvalid': 'wait_ms must be a finite number >= 0',
    'error.targetsInvalid': 'targets must be an array of { kind, id } objects',
    'error.targetKindInvalid': 'each target kind must be "job" or "agent"',
    'error.targetIdInvalid': 'each target id must be a non-empty string',
    'error.noAgentContext': 'async_wait requires an agent context (session) to wait in',
    // 行装载配置解析的拒绝（抛错通道无语言上下文，线上形态取英文档；词典
    // 两语成对供诊断与核对，设计 §5.1 空数组与原生同形拒绝）。
    'error.config.allowedPresetsEmpty': 'allowedAgentPresets must contain at least one preset id when present; an explicit empty array is invalid',
    // wait_ms 缺省的必填参数错误（经 execute 抛给模型，需求 §2.1.1/§5.3 双语）。
    'error.waitRequired': 'wait_ms is required and bounded: pass an explicit budget between {minWaitMs} and {maxWaitMs} ms',
    'error.listingUnavailable': 'subagent listing unavailable; cannot observe subagent state',
    'error.requiresAgent': 'async_agent requires an initiator agent; this tool must run inside an agent-driven session',
    'error.unsupportedArgs': 'async_agent got unsupported argument(s): {keys} — supported: {supported}; for other delegation options, follow the host rules and use a new session whose preset provides them',
    'error.pairTogether': 'child LLM `provider` and `model` must be supplied together',
    'error.providerNonEmpty': 'child LLM `provider` must be non-empty',
    'error.modelNonEmpty': 'child LLM `model` must be non-empty',
    'error.effortNonEmpty': 'child LLM `reasoning_effort` must be non-empty',
    // 扁平形态（rc.2+）成对强制（设计 §7.4.3，与宿主同口径）。
    'error.effortRequiresRoute': 'specify both the provider and the model when setting reasoning effort',
    // name 的本地语法预校验与宿主拒绝包裹（设计 §7.4.3；仅扁平形态）。
    'error.nameInvalid': '`name` must be 1-32 characters of lowercase letters/digits/hyphens starting with a letter, and `lead` is reserved for the root agent',
    'error.nameRejected': 'the host rejected this subagent `name` (likely a conflict with an existing or in-flight name): {reason}',
    // 宿主契约形态未知（@deepseek-ai/dsh-subagent 版本不可读，设计 §7.4.1）。
    'error.hostContractUnknown': 'the host subagent contract form could not be determined (host module version unreadable); derivation refused — report this to the operator',
    // 以下四类拒绝都可用更换路由或重试解决（设计 §3.3）：保留真实原因，指引查询并
    // 保留目标工具条件（target_tool="async_agent"），不指路其他创建工具。
    // 启动前重读（步 12）三分各用一档：读取失败带原错给重试出路（routeRecheckReadFailed）、
    // 开关关闭复用 selectionDisabled、名单撤销才用撤销口径（routeRecheckFailed）。
    'error.routeNotAllowed': 'child LLM route "{provider}/{model}" is not allowed by the current model-selection settings; call async_list_subagent_models (target_tool="async_agent", optionally with query="{provider}") to list or search the allowed routes',
    'error.selectionDisabled': 'explicit child model selection is currently disabled in the dsh model-selection settings; omit provider, model, and reasoning_effort to use configured defaults or inherit the parent route',
    'error.policyUnavailable': 'explicit child model selection cannot be checked here: the host composition does not provide the subagentModelSelection service',
    'error.policyReadFailed': 'the model-selection settings could not be read: {reason}',
    // 策略服务契约外坏形状的承接（RA-ROBUSTNESS）：{shape} 是无空格紧凑记号
    // （如 allowedModels=missing），不改写成开关关闭或名单拒绝口径。
    'error.policyShapeRejected': 'the model-selection settings could not be read: subagentModelSelection.current() returned {shape} instead of a policy object with an allowedModels array; no subagent was started',
    'error.routeRecheckReadFailed': 're-reading the model-selection settings right before the start failed: {reason}; no subagent was started — retry the call, or re-check the current routes with async_list_subagent_models (target_tool="async_agent")',
    'error.routeRecheckFailed': 'the allowed list re-read immediately before the start no longer contains the selected route; no subagent was started — re-check the current routes with async_list_subagent_models (target_tool="async_agent") and call again',
    // 预检拒绝（llm.resolveCallConfig 报模型或推理强度不受支持）：{reason} 是按
    // 需求 §6.2 口径单行化并截断的宿主原文，完整原因进操作者日志。
    'error.preflightRejected': 'the selected child LLM route was rejected before creation: {reason}; call async_list_subagent_models (target_tool="async_agent") to list or search available routes',
    'error.presetNotConfigured': 'agent_preset selection is not configured for this tool row (no allowed preset set); omit agent_preset to inherit the parent preset',
    'error.presetNotAllowed': 'agent_preset must be one of: {choices}',
    'error.presetNoBackend': 'subagent provider "{provider}" does not support independent agent preset selection',
    'error.noEffectiveRoute': 'cannot select child LLM values without an effective provider and model',
    'error.llmUnavailable': 'cannot resolve the selected child LLM route because the llm service is unavailable in this composition',
    'error.providerChanged': 'subagent provider "{provider}" changed while resolving the child LLM route; no subagent was started — call again',
    'error.providerNotRegistered': 'subagent provider "{provider}" is not registered — check the async-tools setting \'subagentProvider\' (the default is "spawn")',
    // 后端查询抛错的承接（RA-ROBUSTNESS）：{reason} 承载原始错误文本（单行化
    // 截断），不改写成「未注册」的正常宿主口径。
    'error.providerQueryFailed': 'looking up subagent provider "{provider}" failed: {reason}; no subagent was started',
    'error.noContinuable': 'subagent provider "{provider}" does not support background delegation (missing prepareContinuable)',
    'error.noAgentOptions': 'subagent provider "{provider}" does not honor agentOptions — the requested route would be silently ignored',
    // 委派深度上限（AG-01，设计 §3.3）：maxDepth 来自宿主用户设置，逐次解析、
    // 条件携带；三类失败各自成键，深度字段缺席退通用文案、不编造数字。
    'error.maxDepthResolveFailed': 'resolving the host delegation-depth limit failed: {reason}; no subagent was started — fix the dsh "subagent.maxDepth" setting or retry the call',
    'error.noDepthLimit': 'subagent provider "{provider}" cannot enforce the delegation-depth limit (no depthLimit capability); no subagent was started — check the async-tools setting \'subagentProvider\'',
    'error.depthExceeded': 'starting this subagent would reach delegation depth {attempted}, above the host limit {max}; no subagent was started — carry out the work directly, or state in your reply that deeper delegation is needed',
    'error.depthExceededGeneric': 'starting this subagent would exceed the host delegation-depth limit; no subagent was started — carry out the work directly, or state in your reply that deeper delegation is needed',

    // ── 路由查询工具 async_list_subagent_models（需求 §2.3.4，设计 §3.6） ──
    'tool.list.p1': 'Read-only catalog of the LLM providers/models usable for subagents, with paging and search. It creates no agent, sends no model request, and changes no route or setting. ',
    'tool.list.p2': 'Omit provider and query to page through providers; pass provider to page its models; pass query (case-insensitive, matches ids and display names) to search across providers or within one; pass provider and model together for that exact model and its reasoning efforts. ',
    'tool.list.p3': 'target_tool scopes the applicability verdict and the example arguments to one subagent-creation tool; the verdict distinguishes "allowed", "not allowed", and "unconfirmed" and always states its basis. ',
    'tool.list.p4': 'Pagination: page_size defaults to 20 (1-100); page > 1 also passes the version token returned with the previous page; a stale version means policy or catalog changed — re-query from page 1. ',
    'param.list.provider': 'Provider id. Omit to list providers (or to search across providers together with query).',
    'param.list.model': 'Exact model id for the model-detail view. Requires provider.',
    'param.list.query': 'Search term, matched case-insensitively against provider/model ids and display names; whitespace-only counts as absent.',
    'param.list.target_tool': 'Name of the subagent-creation tool the applicability verdict is scoped to (async_agent or a host tool name, including user-configured ones). Omitted: the single recognized creation tool is used; with several or none, applicability is reported unconfirmed. A named tool that is not visible reports "not allowed" with the reason. Being registered and session-visible still does not by itself prove the current step permits it: a false step condition reports "not allowed" with the basis stating why, and a missing or failed permission check reports "unconfirmed". The catalog is still returned.',
    'param.list.page': '1-based page number. Page > 1 requires the version token from the previous response.',
    'param.list.page_size': 'Entries per page, default 20, range 1-100.',
    'param.list.version': 'Version token from the previous response, required for page > 1; a mismatch rejects stitching and asks for a fresh query.',
    // 参数示例的占位串（exampleArguments 生成；efforts 为逗号连接的强度 id）。
    'param.list.exampleDescription': '<3-5 word label>',
    'param.list.examplePrompt': '<complete self-contained task>',
    'param.list.exampleEffort': '<one of: {efforts}>',
    'list.verdict.allowed': 'explicit route selection allowed',
    'list.verdict.notAllowed': 'NOT allowed',
    'list.verdict.unconfirmed': 'unconfirmed',
    'list.basis.asyncCurrent': 'current dsh model-selection settings: enabled, {count} allowed route(s)',
    'list.basis.asyncDisabled': 'model selection is disabled in the current dsh model-selection settings; explicit provider/model/reasoning_effort would be rejected (configured defaults and parent inheritance still work)',
    'list.basis.asyncReadFailed': 'the model-selection settings could not be read: {reason}',
    'list.basis.asyncNoService': 'the subagentModelSelection service is absent in this composition',
    'list.basis.noRouteParams': 'this tool does not expose route-selection parameters in this session',
    'list.basis.nativeProjection': 'session model-selection projection: {count} route(s) recorded when the session was created (sampled from the settings then in effect; subagent sessions inherit the parent policy)',
    // §3.6.6 三态：键未注册＝身份依据①不成立（未确认），不是已确认限制；
    // 已注册而无名单（null）走缺席回退（nativeParentFallback／nativeNoListNoParent）。
    'list.basis.nativeNoProjection': 'the subagentModelSelectionPolicy projection key is not registered in this composition, so the native subagent plugin is not proven active here and the target identity is unconfirmed (no policy verdict is attempted)',
    'list.basis.nativeProjectionFailed': 'the session model-selection projection could not be read: {reason}',
    'list.basis.nativeParentFailed': 'no session route list is recorded and the parent route could not be read to apply the absent-list fallback: {reason}',
    'list.basis.nativeNoListNoParent': 'no session route list is recorded (the absent-list fallback limits explicit selection to the parent route) and this subject has no parent-side route, so no route can be selected',
    'list.basis.nativeParentFallback': 'no session route list is recorded; explicit selection (including reasoning_effort) is limited to the exact parent route {provider}/{model} (the absent-list fallback, same rule as the native creation tool)',
    'list.basis.nativeNoAgent': 'no calling agent to read the session projection',
    'list.basis.nativeAssembleFailed': 'the caller-scope prompt assembly could not be read to prove the target identity: {reason}',
    'list.basis.nativeSectionEmpty': 'the caller-scope prompt assembly has no non-empty "tool:<name>" section for this target, so the visible definition is not proven to be the natively registered one (not loaded, renamed by row config, or shadowed by a same-name registration)',
    'list.basis.multiCandidates': 'several creation tools are visible ({candidates}); pass target_tool to scope the verdict',
    'list.basis.noneCandidates': 'no subagent-creation tool is visible in this session',
    'list.basis.targetNotVisible': 'target_tool "{tool}" is not a subagent-creation tool visible in this session (visible: {candidates}); the catalog is returned without a confirmed target',
    'list.basis.asyncNoRegistry': 'the subagents service is unavailable in this composition, so the subagent backend cannot be confirmed',
    'list.basis.asyncForeignName': 'the visible "async_agent" definition is not registered by this package (same-name registration, shadowing, or registration in another module instance), so its identity, parameters, and configuration cannot be confirmed',
    'list.basis.asyncIdentityUnreadable': 'the visible tool definition could not be read to prove this package registered it: {reason}',
    'list.basis.asyncBackendFailed': 'the subagent provider registry could not be read: {reason}',
    'list.basis.asyncBackendMissing': 'the configured subagent provider "{provider}" is not registered, so explicit route selection would be rejected at execution',
    'list.basis.asyncBackendNoOptions': 'the configured subagent provider "{provider}" does not support child model selection (no agentOptions capability), so explicit route selection would be rejected at execution',
    'list.basis.asyncBackendNotContinuable': 'the configured subagent provider "{provider}" provides no continuable support (no prepareContinuable), so explicit route selection would be rejected at execution',
    'list.basis.asyncBackendNoPreset': 'the creation row defaults to an agent preset, but the configured subagent provider "{provider}" does not support standalone presets, so creation would be rejected before any subagent is spawned',
    'list.basis.routeNotAllowed': 'the route {provider}/{model} is not in the confirmed allowed set for this target',
    'list.basis.stepOutside': 'the call carries no resolved step tool set (outside a model step, or the host has not resolved one), so current-step permission for the target cannot be judged',
    'list.basis.stepExecutableUnavailable': 'the tools service exposes no executable(name, scope, toolSet) in this composition, so current-step permission for the target cannot be judged',
    'list.basis.stepCheckFailed': 'the current-step permission check threw: {reason}',
    'list.basis.stepConditionFalse': "the target's step condition is not met in the current model step, so it cannot be selected in this step",
    'render.list.providersHeader': 'Subagent LLM providers (page {page}, {total} total{partialNote}):',
    'render.list.modelsHeader': 'Models of {provider} (page {page}, {total} total{partialNote}):',
    // 供应商内搜索（provider+query，mode='models' 且 query 在场）：搜索条件是
    // 筛选前提，模型唯一可见正文必须回显（需求 §2.3.4 每页回显筛选与搜索条件）
    // ——结构化 value 里的 query 字段不替代可见正文回显。
    'render.list.modelsQueryHeader': 'Models of {provider} matching "{query}" (page {page}, {total} total{partialNote}):',
    'render.list.searchHeader': 'Routes matching "{query}" (page {page}, {total} total{partialNote}):',
    'render.list.detailHeader': 'Model {provider}/{model}:',
    'render.list.providerLine': '{provider} — {name}',
    'render.list.modelLine': '{provider}/{model} — {name}',
    // 供应商浏览的数量段（需求 §2.3.4：确认目标策略后标允许模型数，未确认标目录已知数）。
    'render.list.countAllowed': '{count} allowed model(s)',
    'render.list.countCatalog': '{count} model(s) in catalog',
    'render.list.countUnknown': 'model count unavailable (listing failed)',
    'render.list.unlistedProvider': '(provider "{provider}" is not in the current catalog; it has no listed models here)',
    'render.list.unlistedProviderAllowed': '(provider "{provider}" is not in the current catalog; the entries below come from the confirmed allow list)',
    'render.list.unlistedProviderNoMatch': '(provider "{provider}" is not in the current catalog; its allow-list routes are present but none match "{query}")',
    'render.list.allowedListMark': ' (allow-list route)',
    'render.list.notInAllowList': ' (not in the allow list)',
    'render.list.readFailed': '(listing failed for: {failed}; this is a read failure, not an empty catalog — retry the same query, or query one provider at a time)',
    'render.list.emptyProviders': '(no LLM providers registered)',
    'render.list.emptyModels': '(no advertised models for {provider})',
    'render.list.noMatches': '(no matches for "{query}")',
    'render.list.effortsHeader': 'Reasoning efforts:',
    'render.list.effortLine': '{id}{defaultMark} — {name}',
    'render.list.defaultEffort': ' (default)',
    'render.list.noEfforts': '(no advertised reasoning efforts)',
    'render.list.pageFooter': ' | page {page} of {lastPage}, {total} entries total{partialNote}{nextHint}',
    'render.list.nextHint': ' | next page: continue with {next}',
    'render.list.beyondEnd': 'Page {page} is beyond the last page ({lastPage}); nothing to show here. {total} entries match the current filters — start a new query to continue.',
    'render.list.applicability': '\nTarget {target}: {verdict} — {basis}.',
    'render.list.example': ' Example arguments for {target}: {example}',
    'render.list.partialNote': ' — incomplete: {failed} provider listing(s) failed',
    'error.list.llmUnavailable': 'async_list_subagent_models: the llm service is unavailable in this composition — the catalog cannot be read; nothing was queried or changed',
    'error.list.modelNeedsProvider': 'async_list_subagent_models: model requires provider',
    'error.list.providerEmpty': 'async_list_subagent_models: provider must be non-empty',
    'error.list.modelEmpty': 'async_list_subagent_models: model must be non-empty',
    'error.list.pageSize': 'async_list_subagent_models: page_size must be an integer between 1 and 100 (default 20)',
    'error.list.page': 'async_list_subagent_models: page must be a positive integer',
    'error.list.versionRequired': 'async_list_subagent_models: page {page} requires the version token returned with the previous page; re-query from page 1 with the current filters',
    'error.list.versionStale': 'async_list_subagent_models: the result version changed since the previous page (policy or catalog updated); the pages cannot be stitched — re-query from page 1 with the same filters',
    'error.list.queryDetailConflict': 'async_list_subagent_models: a non-empty query cannot be combined with an exact model detail lookup (provider+model); drop the query, or drop provider+model to search',
    'error.list.targetEmpty': 'async_list_subagent_models: target_tool must be a non-empty string',
    'error.list.providersFailed': 'async_list_subagent_models: reading the provider list failed: {reason}',
    'list.reason.systemPromptUnavailable': 'the systemPrompt service is unavailable in this composition',
    'list.reason.toolsGetUnavailable': 'the tools service exposes no get(name, scope) in this composition',
    'list.reason.schemasGetMismatch': 'visible in schemas but tools.get returned none',
    'error.list.detailUnsupported': 'async_list_subagent_models: the model directory reports model {provider}/{model} as nonexistent or unsupported',
    'error.list.detailFailed': 'async_list_subagent_models: reading the details of model {provider}/{model} failed: {reason}',

    // ── c 防线常驻纪律段（需求 §6.3，宿主侧 systemPrompt 注入） ───────────
    // 按平台组装（DOC-SHELL-01）：Windows 部署的受限沙箱现役执行器是 pwsh，
    // 两条纪律按实证形态逐字保留；其余平台不预设执行器——标题以 shell 通称，
    // 第 1 条以同一防线复述（判别特征去 pwsh 专有的 $LASTEXITCODE），第 2 条
    // （本机杀软击杀隐藏 PowerShell 的形态）是 Windows 实测的部署特有规则，
    // 不写成其他平台的通用事实（需求 §6.3「部署特有的杀毒软件规则不能宣传为
    // 所有机器的通用事实」）。Linux 侧文案与行为待对应环境实测后修订。
    'discipline.block': ON_WINDOWS
      ? 'Execution discipline for this deployment (pwsh under a restricted sandbox):\n1. Captured commands can die silently. A command in capture form (2>&1, $(...), a variable assignment, or output redirection >) can be killed at process creation under the restricted sandbox: nothing executes and the capture stays empty; an executed command can also leave an empty capture when the redirection consumes all output. Telltale signs of the kill form: empty output, no [exit code] marker, $LASTEXITCODE unset. Empty output alone proves neither reading. Verify in order: check the exit-code marker, $LASTEXITCODE, and any expected side effects (exit code 0 is one possible reading — a legitimately empty output; judge against what this command was expected to produce, and keep verifying when the expected output is missing); then probe the execution channel with a separate, harmless command without a capture form. Rerunning the original command depends on the verification result, reproducibility, and the current authorization — it is not itself the channel check; to keep the capture form across a genuinely authorized rerun, use sandbox_permissions.\n2. Some deployments run a local antivirus rule that kills hidden PowerShell launches at process creation (it matches a standalone -W/-w switch or -WindowStyle Hidden in the command line). That exact pattern — exit code 4294967295 with no other output — means the whole pwsh died before any statement ran; elevation does not help. Rewrite the command instead (-Width, or pass the value through a variable).'
      : 'Execution discipline for this deployment (the shell under a restricted sandbox):\n1. Captured commands can die silently. A command in capture form (2>&1, $(...), a variable assignment, or output redirection >) can be killed at process creation under the restricted sandbox: nothing executes and the capture stays empty; an executed command can also leave an empty capture when the redirection consumes all output. Empty output alone proves neither reading. Verify in order: check the exit-code marker and any expected side effects (exit code 0 is one possible reading — a legitimately empty output; judge against what this command was expected to produce, and keep verifying when the expected output is missing); then probe the execution channel with a separate, harmless command without a capture form. Rerunning the original command depends on the verification result, reproducibility, and the current authorization — it is not itself the channel check; to keep the capture form across a genuinely authorized rerun, use sandbox_permissions.',

    // ── 预设执行纪律段（需求 §5.3/§9.1 ASK-01，宿主半边注册的 systemPrompt
    // section 运行时注入；agentLang 管语言档、按目标会话实际预设选变体，设计
    // §3.6）。en 档为两份预设原 persona 前缀里身份句之后的纪律原文（逐字不
    // 重写）；zh 档为等义译文。两变体差异：dsh-async 档含前台委托禁句，
    // create 档为宿主创建入口已禁用、不要调用。
    'discipline.preset.dsh-async': 'This deployment runs commands ASYNCHRONOUSLY. `async_run` returns a job_id instead of blocking when a command outlives its yield budget: when that happens, keep working on other things — when the job settles, its result body is delivered directly (attached to an in-flight async_wait return, or as a completion message); do not wait idly or re-run the command. When you need a background subagent\'s outcome, use async_wait (bounded, interruptible) rather than polling. async_wait suspends only when wait-worthy work exists; when your current stage is complete and you are only waiting for later assignments or materials, report and end your turn — later messages reach you on their own. Never treat a returned job_id as a failure.\nDELEGATION RULES (hard rules, not advice):\n1) Delegations are ALWAYS background. async_agent is the ONLY delegation entry in this preset (it has no foreground mode); the host subagent / subagent_fork tools are disabled here. A foreground delegation blocks the entire tool batch — never pass run_in_background: false.\n2) When you need a subagent\'s result, wait with async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) (bounded). Do not poll in a loop; do not re-delegate just to check progress; the final answer arrives as its own message. Do not re-issue waits or create sleep jobs with no real task just to stay active; when a stage is done, report and end your turn.\nASKING RULES (hard rules, not advice):\n1) Questions and their options use no personal pronouns for the actor, authorizer, or owner; use explicit, distinguishable role names instead.\n2) An option that involves a role spells out the role plus the action.\n3) After a selection, keep role references consistent with the chosen role name.',
    'discipline.preset.dsh-async-create': 'This deployment runs commands ASYNCHRONOUSLY. `async_run` returns a job_id instead of blocking when a command outlives its yield budget: when that happens, keep working on other things — when the job settles, its result body is delivered directly (attached to an in-flight async_wait return, or as a completion message); do not wait idly or re-run the command. When you need a background subagent\'s outcome, use async_wait (bounded, interruptible) rather than polling. async_wait suspends only when wait-worthy work exists; when your current stage is complete and you are only waiting for later assignments or materials, report and end your turn — later messages reach you on their own. Never treat a returned job_id as a failure.\nDELEGATION RULES (hard rules, not advice):\n1) Delegations are ALWAYS background. async_agent is the ONLY delegation entry in this preset — it has no foreground mode. subagent / subagent_fork are disabled here; do not call them.\n2) When you need a subagent\'s result, wait with async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) (bounded). Do not poll in a loop; do not re-delegate just to check progress; the final answer arrives as its own message. Do not re-issue waits or create sleep jobs with no real task just to stay active; when a stage is done, report and end your turn.\nASKING RULES (hard rules, not advice):\n1) Questions and their options use no personal pronouns for the actor, authorizer, or owner; use explicit, distinguishable role names instead.\n2) An option that involves a role spells out the role plus the action.\n3) After a selection, keep role references consistent with the chosen role name.',
    // 通用纪律变体（需求 9.4.1：绑定到两内置之外的自建预设时使用）：只写行为
    // 规则与条件形首句——不写「哪些工具已禁用」类组合事实（各预设组合的工具
    // 可见性由组合自身决定，本包不代述），也不写「本部署异步执行命令」类部署
    // 级总起断言（自建预设可保留同步 shell 或不挂本包工具，那两类断言在其中
    // 不真实）；委托规则用指令式表达，不用「宿主工具已禁用」的事实式声明。
    'discipline.preset.generic': 'Commands started with async_run run asynchronously: async_run returns a job_id instead of blocking when a command outlives its yield budget — when that happens, keep working on other things; when the job settles, its result body is delivered directly (attached to an in-flight async_wait return, or as a completion message); do not wait idly or re-run the command. When you need a background subagent\'s outcome, use async_wait (bounded, interruptible) rather than polling. async_wait suspends only when wait-worthy work exists; when your current stage is complete and you are only waiting for later assignments or materials, report and end your turn — later messages reach you on their own. Never treat a returned job_id as a failure.\nDELEGATION RULES (hard rules, not advice):\n1) Delegations are created with async_agent in the background and return immediately; do not block a tool batch waiting for a delegated result, and never pass run_in_background: false.\n2) When you need a subagent\'s result, wait with async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) (bounded). Do not poll in a loop; do not re-delegate just to check progress; the final answer arrives as its own message. Do not re-issue waits or create sleep jobs with no real task just to stay active; when a stage is done, report and end your turn.\nASKING RULES (hard rules, not advice):\n1) Questions and their options use no personal pronouns for the actor, authorizer, or owner; use explicit, distinguishable role names instead.\n2) An option that involves a role spells out the role plus the action.\n3) After a selection, keep role references consistent with the chosen role name.',

    // tool:jobs 遮蔽段收集句（AGENT-LANG-01；组装见 lib/jobs-shadow.js：宿主前缀
    // 逐字保留宿主语言，本键随 agentLang）。en 档保留宿主句 3 的头尾逐字锚
    // （Before giving a final answer, ／ and job_kill jobs that stopped mattering.），
    // 只改写中间收集指路；「已交付不再领取」的事实独立成句（T20b 锚定头尾两段）。
    'discipline.jobsCollect': 'Before giving a final answer, collect with async_wait (wait_ms=0 returns immediately with any ready results) only what has not been delivered to you yet: a result deferred by the batch budget, the omitted middle of a truncated result, a failed read worth retrying, or a settled job whose delivery you could not confirm — and job_kill jobs that stopped mattering. Already-delivered bodies do not repeat and need no re-fetch.',

    // ── 提问接管（需求 §4.1/§4.4：超时合成与迟到注入的模型侧文案） ─────
    // 迟到注入是通知形（followup + 自声明 kind）：正文自含完整题目内容（用户决定）——压缩或长对话后模型不依赖对原工具调用的记忆即可行动。
    'ask.timeoutCustom': 'The user has not answered within {seconds} s: proceed with your best judgment. An unanswered necessary decision is not permission — do not treat this timeout as approval and do not answer for the user; where a required decision is missing, say what is blocked and continue without it. If the user answers later, the answer arrives as a notice (timed-out records are swept lazily when a later question batch takes over, and only records that are more than 24 hours past their timeout are swept; until then a late answer is still possible).',
    'ask.windowSkip': 'The user chose to skip this question while the pending window was open.',
    // 结算系统通知（设计 §4.1 状态载体；ASK-TRANSCRIPT-STATUS-01）：未答/不答的
    // 状态事实独立成通知，不写用户 custom——answers 只含真实作答项。逐题定性句
    // ＋题号＋题干，按批聚合一条；summary 是通知 source 的摘要串（模型可见）。
    // 定性句后紧跟一行边界句（ASK-TRANSCRIPT-STATUS-01 返修）：宿主工具结果对到期
    // 与不答同为空 answers，模型易把到期说成用户跳过——到期句明写「不是用户选择
    // 不答」，两句都明写「不是许可」（需求 4.1：不授予许可）。首行保持不变，
    // 探针与只读判读的锚句不受影响。
    'ask.statusSkip': '[Question status] The user chose to skip this question while the pending window was open.\nThis is not permission.\nQuestion id: {qid}\nQuestion: {question}',
    'ask.statusTimeout': '[Question status] The pending window ended without an answer to this question.\nThis is not the user choosing to skip, and it is not permission.\nQuestion id: {qid}\nQuestion: {question}\nYou can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions.',
    'ask.statusSummary': 'question status notices x {count}',
    'ask.lateAnswer': '[Late answer] The user answered the pending question after the timeout.\nQuestion id: {qid}\nQuestion: {question}\nOptions (multiSelect={multiSelect}): {options}\nAnswer: {answer}\nDelay: {delay} s after the question was asked.',
    'ask.lateIgnore': '[Late answer] The user chose not to answer the pending question after the timeout.\nQuestion id: {qid}\nQuestion: {question}\nOptions (multiSelect={multiSelect}): {options}\nDecision: not answered\nDelay: {delay} s after the question was asked.',
    'ask.lateSummary': 'Late answer for {qid}: {answer}',
    'ask.lateIgnoreSummary': 'Late skip for {qid}',
    'ask.lateCustomAnswer': 'custom answer: {custom}',
    // 作答拒绝（需求 §4.2.4：非法作答可见拒绝）——RPC 错误回执的原因文案。
    'ask.answerRejectedError': '[async-tools] answer rejected: {reason}',
    'ask.rejectUnknownOption': 'the selected options are not offered by this question',
    'ask.rejectSingleMultiple': 'a single-select question accepts at most one option',
    'ask.rejectBlankCustom': 'the custom answer is selected but its text is blank',
    'ask.rejectSingleBoth': 'a single-select question accepts either an option or a custom answer, not both',
    'ask.rejectNothing': 'nothing selected: choose an option or provide a custom answer',
    // 接单入口拒绝（接管之前，载荷不成立；ask-takeover 的 take 接单校验）：
    // questions 形状防御与选项联合唯一性（ASK-DUPLICATE-01：同标签且说明相同、
    // 或同标签且均无说明 → 拒绝整次载荷并指明重复项；
    // 同标签异说明放行——design §4.4「以 description 区分」条款保留）。
    'ask.rejectQuestionsShape': 'the question batch was rejected before takeover: questions must be an array (host contract); nothing was taken over',
    'ask.rejectDuplicateOptionLabels': 'the question batch was rejected before takeover: question {qid} repeats option(s) {labels}; options within one question must not repeat the same label with the same description (or with no description at all) — change them and ask again',
    'wait.lateArrived': 'A late answer has arrived ({summary}); the notice will enter your context at the next claim point. This wait did not stop the target.',
    'wait.wokeByMessage': 'A processable message arrived ({summary}); it will enter your context at the next claim point. This wait did not stop the target.',
    'wait.targetMessage': 'A message from target subagent ({summary}); it will enter your context at the next claim point.',
    'wait.agentResumed': 'Subagent {agentId}, previously confirmed stopped, is running again.',
    'wait.readyWoke': 'Job results became deliverable; see the delivered entries below.',
    'wait.budgetTargets': 'The wait budget expired after {waitedMs} ms with no target condition met; every listed target is confirmed still executing (non-terminal) and unaffected. Each target\'s proven status and any deliverable entries are listed below. Re-assess before waiting again: continue only if the targets are still worth waiting on.',
    'wait.budgetTargetsMixed': 'The wait budget expired after {waitedMs} ms with no target condition met. Not every listed target is confirmed still executing — {tally}. The lines below give each target\'s proven status, or mark it unconfirmed; deliverable entries are attached. Re-assess before waiting again: continue only if the targets are still worth waiting on.',
    'wait.budgetTargetsNone': 'The wait budget expired after {waitedMs} ms with no target condition met; no listed target is confirmed still executing — {tally}. The lines below give each target\'s proven status, or mark it unconfirmed; deliverable entries are attached. Re-assess what to do next; do not keep waiting on targets that have finished or are no longer running.',
    // 到期三档的分类计数串（§3.2.6 到期提示）：由代码从 provenTargets 行分类
    // 组合，至多 5 段；running＋stopping 归仍在执行（词表外状态保守同计，
    // 行内原词照显）。
    'wait.tally.executing': '{count} still executing',
    'wait.tally.finished': '{count} finished',
    'wait.tally.stopped': '{count} no longer running',
    'wait.tally.notFound': '{count} not found',
    'wait.tally.unconfirmed': '{count} unconfirmed',
    // 逐目标状态行（§3.2.6 render 镜像）：状态词沿用 provenTargets 现行词汇
    // 原词、两语同词；unknown 行用专属键附行内限定（未知原因不依赖档位总述）。
    'wait.targetLine.job': 'job {id}: {status}',
    'wait.targetLine.agent': 'agent {id}: {status}',
    'wait.targetLine.jobUnknown': 'job {id}: unknown (read failed)',
    'wait.targetLine.agentUnknown': 'agent {id}: unknown (read failed)',
    // 超上限目标的汇总行（WAIT_TARGET_LINES_MAX=8 之后只保留计数）。
    'wait.targetsMore': '…and {count} more targets ({tally})',
    'wait.budgetNoTargets': 'The wait budget expired after {waitedMs} ms with no processable message. Re-assess what to do next; do not re-issue the wait just to stay active. When your current stage is complete, report and end your turn — later messages will reach you on their own.',
    // 无目标到期且最近一次资格检查带未证实读数的注记（§3.2.5 周期复查）：
    // 泛化口径（不点名单一来源，与 unconfirmedWork 同框）；计数单位为「项状态
    // 读取」——清单失败时受影响目标数未知，按读取失败项计量。
    'wait.budgetNoTargetsUnknown': 'Note: in the most recently completed eligibility check in this wait, {count} status read(s) could not be confirmed or did not finish (job listing or subagent status); whether that work is still running is unconfirmed.',
    'wait.noWork': 'Nothing to wait for: no running jobs or subagents need attention in this session. If your current work is done, report it and end the turn. Don’t wait just for a later message.',
    'wait.unconfirmedWork': 'Did not start waiting: a job or subagent status check failed or timed out. If you need to check again, use async_wait(wait_ms=0) without restarting the task.',
    'wait.targetsSettled': 'All listed agent targets remain settled as last reported (no state flip since; ids: {ids}), so this call did not suspend. A later restart will surface as a change the next time you wait on it.',
    'wait.unconfirmedTargets': 'The listing needed to confirm target {ids} did not answer within this budget, so target eligibility is unconfirmed and nothing was waited for. Re-assess; you may re-check with async_wait(wait_ms=0).',
    'wait.readyCollect': 'Ready job results were collected at the wait entry and are attached below; no suspension was needed.',
    'wait.partialDelivered': 'Job {jobId} delivered a truncated head/tail earlier; the omitted middle (about {chars} chars) is attached with this batch.',
    'wait.partialPending': 'Job {jobId} delivered a truncated head/tail earlier; about {chars} chars of the omitted middle were not attached this time and remain undelivered; retrieve them with async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0).',
    'wait.zeroWaitTargets': 'Zero-wait check only: no target condition met yet. Each target\'s current proven status (unconfirmed ones marked as such) and any current increments are listed below.',
    'wait.alreadyDelivered': 'Job {jobId} already finished and its result was delivered earlier (in a previous wait return, or in a completion message — possibly one arriving in this same input); the result does not repeat. Output above is empty for that reason, not because the job produced nothing.',
    // 恢复份额标记行（RESULT-RECOVERY-01 §2.6 恢复出口第 1 档）：重发正文的
    // 首行——与首次交付可区分（模型据此不把重发当成新产出）。
    'delivery.recoveryMarker': '[recovery copy of job {jobId}: re-delivering unconfirmed output — it may duplicate what was already received]',
    // 恢复位置说明行（§2.6 恢复流装配）：份额序、本批字符区间、是否还有后续
    // ——与标记行同层（必要说明层，不裁剪、不占内容预算）。
    'delivery.recoveryPosition': '[portion {index}: characters {from}–{to}; {state}]',
    'delivery.recoveryMore': 'more characters remain in this portion; repeat the zero-wait call to receive them',
    'delivery.recoveryDone': 'this portion is now fully re-delivered',
    // 流取尽、待回合收尾定案的重复恢复请求（§2.6）：状态说明，不带正文。
    'wait.recoveryAwaitingConfirm': 'Re-delivered output of job {jobId} was already sent within this turn and awaits end-of-turn confirmation; if it did not arrive with this turn, repeat the zero-wait call after this turn ends.',
    // 恢复出口第 3 档注记（§2.6）：份额过期/不可用——如实说明＋终态事实＋
    // 丢失份额序号，留存线索（如有）经既有 delivery.spill 追加。
    'wait.recoveryExpired': 'Job {jobId} was delivered earlier but its delivery was never confirmed, and the recovery portions have expired or are unavailable; only the terminal facts are attached and the body cannot be re-delivered.',
    // SOL-RC-02（份额聚合确认）：此前另有份额已确认送达、其余份额到期丢失的
    // 第 3 档变体——已确认部分不再重发，缺失部分逐条如实说明。
    'wait.recoveryPartialConfirmed': 'Job {jobId} had some portions confirmed delivered earlier, but the remaining unconfirmed recovery portions have expired or are no longer retained; the confirmed portions are not re-delivered, and the missing portions are listed.',
    'wait.recoveryPortionsLost': 'Portions {ords} of this job were never confirmed delivered and are no longer retained.',
    // 运行中份额过期的缺失说明（§2.6 恢复出口第 3 档与交付事实解耦）：已知
    // 缺失不依赖终态交付事实——运行中作业登记的份额过期同样如实说明，报
    // 当前状态（仍在运行）＋已过期份额序号，不伪造终态、不伪称已送达，也
    // 不阻断后续增量照常装配。
    'wait.recoveryRunningLost': 'Job {jobId} is still running, but recovery portions previously assembled from it expired without delivery confirmation and are no longer retained; the lost portion numbers are listed below, and new output keeps being delivered as usual.',
    // 留存行续取计数行（RA-SPILL-LOCATOR，设计 §2.6）：报告本批列出量与
    // 总量、附点名该作业的零等待领取例句——模型可见渠道不依赖结构化字段在场
    //（结构化 spill_paths 仍全量携带，两通道并存）。
    'delivery.spillOverflow': 'Retained-path listing is paged: {listed} of {total} listed this batch; call async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0) to list the remaining {count}.',
    'delivery.detailOverflow': '({count} more diagnostic lines omitted; batch note budget reached)',
    'wait.zeroWaitNoTargets': 'Zero-wait check only: no processable message at this moment.',
    // 周期复查交回（WAIT-OBSERVE-01）：无目标挂起中可等待工作全部结束——与入口
    // 检查的 wait.noWork 分键（入口是「没有可等待工作、未挂起」）。
    'wait.workConcluded': 'During the wait, all wait-worthy work concluded (no running background job of yours remains, and no subagent of yours is still observed running); this wait returned early instead of running out its budget. Any deliverable entries are attached below. Later messages will start new turns on their own — report and end your turn when your current stage is done.',
    // 结算复核的入口现读档（WAIT-SETTLE-GATE-01）：通知已到、静止未证实——
    // 按 changed 交回、不作停止断言。
    'wait.settleNoticeArrived': 'A settlement notice for this target subagent has already arrived, but it is not confirmed to have stopped (the registry still reads running or the read failed); returning as a change without asserting a stop. The final answer still arrives as its own message.',
    // 结算复核的出口附注（WAIT-SETTLE-GATE-01）：返回时待确认标记仍在（静止未证实）。
    'wait.settleNoticePending': 'A settlement notice for {ids} arrived during the wait, but stillness remained unconfirmed until this return (the registry still read running or the read failed); no stop was asserted for {ids}.',

    // ── async_wait 主描述 ────────────────────────────────────────────
    'tool.wait.p1': 'Wait with one bounded budget. With no targets, ready job results are attached to the return first; the wait suspends only when wait-worthy work is confirmed (a running background job or a running subagent of yours) — with none, it returns at once instead of waiting for future messages. A processable message addressed to you, or a job result becoming deliverable, then ends the wait (the body is attached — no extra retrieve call). ',
    'tool.wait.p2': 'With targets, the wait ends when any target job reaches a terminal state (its output is attached), when a target subagent produces a change notice, or when a user steering message arrives; non-target notices do NOT end the wait. Waiting for a subagent means waiting for its changes — its final answer still arrives as its own message. ',
    'tool.wait.p3': 'While waiting, a **steering** user message (delivered into your very next input) returns status:"interrupted" immediately — background work is unaffected and keeps running; a **queued** message (delivered only after this turn ends) does not interrupt the wait. ',
    'tool.wait.p4': 'wait_ms=0 performs a single immediate check with no waiting, bounded by one short check window: a query that does not finish within it returns the affected targets as unconfirmed instead of blocking the call. When the budget expires you get the current state of every target; re-assess before waiting again, and when your current stage is done, report and end your turn — later messages will reach you on their own. Naming a delivered job explicitly in a zero-wait call is also the recovery exit: an output whose delivery was never confirmed is re-delivered marked as a recovery copy, a confirmed one returns only its status line. ',

    // ── async_wait 参数说明 ──────────────────────────────────────────
    'param.wait.wait_ms': 'Required per-call wait budget in milliseconds ({minWaitMs}-{maxWaitMs}); 0 means an immediate check without waiting.',
    'param.wait.targets': 'Optional wait targets; omit (or pass []) to collect ready results and wait for any processable message — the call returns immediately when no wait-worthy work exists.',
    'param.wait.targets.kind': '"job" or "agent".',
    'param.wait.targets.id': 'A job id (from async_run / async_workflow / job_list) or a subagent id (list_agents shows ids).',
    // 扁平形态（rc.2+）的 id 说明分档（设计 §7.4.4）：本宿主 list_agents 显示
    // 名称/树路径而非 id；等待目标仍填 async_agent 回执的稳定 agent_id。
    'param.wait.targets.idFlat': 'A job id (from async_run / async_workflow / job_list) or the agent_id from your async_agent receipt (on this host, list_agents shows names/paths rather than ids; a bare single-token id still works as an address for send_message / interrupt_agent, while async_wait takes the agent_id).',

    // ── 交付账本文案（完成消息与批次说明）─────────────────────────────
    // 延后说明三键按 §2.6「共同输入的预算记账」注明领取时机：内容预算按输入代
    // （代边界＝agent/pre-step，每次模型组稿，重置值为未领取尾部）记账，代内
    // 额度耗尽后延后的中段在下一次模型输入内**按剩余额度**交付（已注入未领取
    // 的完成消息继续占用额度，可能再顺延一次；延后内容仍需一次 async_wait
    // 领取，宿主不代为投递），不因预算结转永久滞留。delivery.deferred 键内
    // 无 id 插值、插值后恒 ≤200：完成消息路径的说明经 clampNote(200) 入界、
    // 等待返回路径（wait.js 的 note_deferred）直放——文案本体在界内两路同文。
    // 内嵌定向 async_wait(targets=[…]) 示例的键（deferredNotice／readFailed／
    // spillOverflow）按真实宿主作业编号形态（async-command-<16hex>＝30、
    // async-workflow-<16hex>＝31 字符）整行 ≤200；更长的不透明 id（合法长
    // jobKind／外来作业）由渲染点分档（delivery.js 的 directedNoteLine）：
    // 定向变体 → .noTarget（出路不带 targets）→ .minimal／聚合形——键本身
    // 保持纯模板，两语各档同义。
    'delivery.deferred': '{count} more result entry/entries deferred by the batch budget; call async_wait(targets=[...], wait_ms=0) to collect them; leftovers are collectable in the next model input while budget allows.',
    'delivery.readFailed': '[read failed] {jobId}: output unreadable (does not mean the output is empty). Retry async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...)',
    'delivery.deferredNotice': 'Job settled; result did not fit this delivery batch. Collect in the next model input while budget allows: call async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0).',
    // 长说明键（WAIT-NOTE-ID-01）：定向示例因长 id 超过单行说明上限时的降级档
    // ——出路不带 targets（行内作业标识承担点名），与 021 线共用措辞。
    'delivery.deferredNotice.noTarget': 'Job {jobId} settled; result did not fit this delivery batch. Collect in the next model input while budget allows: call async_wait(wait_ms=0) with no targets.',
    'delivery.readFailed.noTarget': '[read failed] {jobId}: output unreadable (does not mean the output is empty). Retry by naming this job in async_wait(wait_ms=...), or take the full id from job_list and retry targeted.',
    'delivery.spillOverflow.noTarget': 'Retained-path listing is paged: {listed} of {total} listed; page the rest by naming this job in async_wait(wait_ms=0), or take the full id from job_list.',
    // 末档（同上）：noTarget 仍超限（id 更长）时使用——不内嵌作业标识，出路
    // 只指「状态行可见编号＋不带 targets 的零等待」。
    'delivery.readFailed.minimal': "[read failed]: a job's output is unreadable (does not mean the output is empty); job_list shows the full id — retry async_wait naming that id.",
    'delivery.spillOverflow.minimal': 'Retained-path listing is paged; job_list shows the full id — async_wait(wait_ms=0) naming that id pages the rest.',
    // 聚合摘要（REL-NOTES-01）：逐条配额用尽后的延后作业合并为一条计数摘要；恢复
    // 动作不带 targets——一并领取就绪内容（对读取失败条目返回状态行与重试出路、
    // 不重读正文；定向零等待才触发重试读取）；deferredNotice 超长 id 的第三档
    // 复用本键（{count:1} 插值，en 实测 ≤200 紧界、改动须复算）。
    'delivery.deferredAggregate': '{count} more settled job(s) were also deferred (per-job notices capped); call async_wait(wait_ms=0) with no targets; leftovers are collectable in the next model input while budget allows.',
    // §2.3 正文去向结论（ACCEPT-FOREIGN-RESULT-022）：结算未经在册 waiter 观察
    // 且读取无可消费正文（无增量且无 result）时的如实说明三档——已随宿主完成
    // 通知在场／留存宿主通知层（预设内恢复通道未取得留存副本时，正文不能再经
    // 本预设读取；本组合未隐藏原生 job_output 的场合以 _native 变体指路）／
    // 无法确认。绝不写成「完成且输出为空」。
    'delivery.body_arrived': 'Job {jobId}: the final body already reached the conversation with the host completion notice; it is not duplicated here.',
    'delivery.body_held': 'Job {jobId}: the body is held in the host notice layer (its settlement preread consumed it); the in-preset recovery channel retrieved no retained copy (it may have been consumed elsewhere or lost on a reload), so the body is no longer readable through this preset.',
    'delivery.body_held_native': 'Job {jobId}: the body is held in the host notice layer (its settlement preread consumed it); this composition keeps the native job_output visible — read it there (this package does not read on the model\'s behalf).',
    'delivery.body_unknown': 'Job {jobId}: the body\'s whereabouts cannot be confirmed (the host notice layer may have consumed it at settlement); the in-preset recovery channel retrieved no retained copy, so the body is no longer readable through this preset.',
    'delivery.body_unknown_native': 'Job {jobId}: the body\'s whereabouts cannot be confirmed (the host notice layer may have consumed it at settlement); the native job_output route applies when the composition exposes it.',
    'delivery.completionItem': 'Background job {jobId} settled: {status} ({chars} chars).',
    // 运行中增量条目（零等待 includeRunning，设计 §3.2.3）：与终态状态行分键，
    // 不沿用 settled 前缀——「settled: running」读作自相矛盾。
    'delivery.completionItemRunning': 'Background job {jobId} is still running; current increment ({chars} chars).',
    // 完成消息折叠标题（需求 5.7.10 表）：只数实际呈现的已就绪结果，延后说明与
    // 读取失败注记不计；单个结果点名作业，多份报数量；仅延后提醒＝待领取，其余＝更新。
    'delivery.completionSummary.one': 'Job result: {jobId}',
    'delivery.completionSummary.many': '{count} job results',
    'delivery.completionSummary.pending': 'Job result pending',
    'delivery.completionSummary.update': 'Job result update',
    'delivery.lossy': '[earlier output was dropped by the buffer limit]',
    // lossy 找回说明（需求 9.3.2「提供现有完整输出位置或继续取得尚未交付内容
    // 的可执行方式；没有可用副本时如实说明缺失范围」）：丢弃标记恒附；留存位置
    // 由 delivery.spill 行单独携带，无论是否 lossy 都随批交付。
    'delivery.lossyUnrecoverable': '[earlier output was dropped by the buffer limit; the host reported no retained-copy location, and this package has no known way to recover that portion]',
    'delivery.spill': 'Retained at the host-reported path: {path}',
    // ECHO-WORKFLOW-01（需求 9.3.4）：完整命令回显——批次类交付载体在条目内
    // 附上的命令／工作流脚本原文：类别标签行两键、截断标注行、预算未附注记行。
    'delivery.echoLabel.command': 'Command:',
    'delivery.echoLabel.script': 'Script:',
    'delivery.echoTruncated': '[original text truncated: {omitted} chars omitted]',
    'delivery.echoSkipped': '[original text not attached: batch result budget exhausted]',
    'wake.noSummaryFallback': 'a relayed child message (no summary provided)',
    // 带来源身份的回退文案：宿主契约里 relay / 结算通知的
    // source 恒带 senderSessionId（服务侧推导的归属，非权限）——有它就点名。
    'wake.noSummaryFrom': 'a relayed child message from {sender} (no summary provided)',
    // 降级警示段（需求 §5.1 模型可见侧）：前导 \n\n 自带；{detail} 是自检失败原文（数据，不翻译）。
    // 回退来源两态并列：启动失败＝出厂默认值（此时不存在上一合法快照），运行中失败＝上一合法值。
    'desc.degraded': '\n\n[async-tools] Live config self-check failed ({detail}); until the settings are corrected, the numbers above are fallback values (factory defaults when this happened at startup, otherwise the last valid values) and settings edits do not take effect. Fixing and saving on the settings page clears this warning automatically.',
    'via.noResident': 'The subagent is no longer resident in the agent registry (it is no longer observed running).',
    'ask.lateReminder': '[Reminder] A late-answer notice is pending; it will enter your context in the turn now opening.',
    'ask.lateReminderSummary': 'Late-answer claim reminder',
    // 仅状态通知滞留时的补醒（P2·71e656ec）：中性、按实际种类（不点名迟到
    // 作答、不承诺「本回合」进入——状态通知本体在收件箱，随下一次领取进
    // 入上下文）。
    'ask.statusReminder': '[Reminder] A question-status notice is pending in your inbox; it will be read when messages are next claimed into your context.',

    // ── Token 优化可选纪律原文（需求 §3.6.1/§5.7.13，设计 §3.8.1）。──────
    // 值逐字取需求 5.7.13 表「English text sent to the agent」列（含行内代码
    // 标记与弯撇号）；`token.guidance.<id>` 是注入与预览共用的原文，
    // `token.guidance.<id>.label` 是设置页条目标签（需求表「English label」列，
    // 只进设置页、不进提示段）。行序＝注入顺序，见 TOKEN_GUIDANCE_IDS。
    'token.guidance.reassessEffort': 'Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next.',
    'token.guidance.reassessEffort.label': 'Reassess effort',
    'token.guidance.checkKeyFact': 'If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision.',
    'token.guidance.checkKeyFact.label': 'Check the key fact first',
    'token.guidance.deliverableFirst': 'Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value.',
    'token.guidance.deliverableFirst.label': 'Start with a deliverable version',
    'token.guidance.verifyBeforeDelivery': 'Before delivery, check the result against the acceptance criteria and report what the checks showed.',
    'token.guidance.verifyBeforeDelivery.label': 'Verify before delivery',
    'token.guidance.reuseVerification': 'Reuse verification results that still apply, and focus retesting on what changed or was affected.',
    'token.guidance.reuseVerification.label': 'Reuse verification results',
    'token.guidance.inspectFiles': 'Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections.',
    'token.guidance.inspectFiles.label': 'Use file inspection tools',
    'token.guidance.groupIndependent': 'Group independent calls that belong to the same step.',
    'token.guidance.groupIndependent.label': 'Group independent calls',
    'token.guidance.focusLongResults': 'For long results, keep what the current decision needs, including key findings and diagnostics.',
    'token.guidance.focusLongResults.label': 'Focus long results',
    'token.guidance.groupPtc': 'In PTC mode, put calls from the same step that can be grouped into one `run_code` program.',
    'token.guidance.groupPtc.label': 'Group PTC calls',
    'token.guidance.reuseMaterial': 'Use material you’ve already read when it’s enough for your current decision. If you need more, read only the relevant new material.',
    'token.guidance.reuseMaterial.label': 'Reuse material already read',
    'token.guidance.recordEvidence': 'Record the facts and evidence locations that later steps will need.',
    'token.guidance.recordEvidence.label': 'Record evidence for later steps',
    'token.guidance.targetedEdits': 'Use `edit` to update the parts of an existing file that need to change.',
    'token.guidance.targetedEdits.label': 'Make targeted edits',
    'token.guidance.replyLanguage': 'Reply in the language the user requests.',
    'token.guidance.replyLanguage.label': 'Follow the requested language',
    'token.guidance.stayInScope': 'Use sources and take steps that serve the user’s stated objective and scope.',
    'token.guidance.stayInScope.label': 'Work within the requested scope',
    'token.guidance.delegateClearly': 'When delegating, give subagents a clear task and deliverable.',
    'token.guidance.delegateClearly.label': 'Give subagents well-defined work',
    'token.guidance.tryDifferentApproach': 'If the current approach keeps failing, try a different one.',
    'token.guidance.tryDifferentApproach.label': 'Try a different approach',

    // ── 目标继续 async_goal（需求 3.5/5.7.4，设计 §3.7/§8.3）。────────────
    // 值按设计 §8.3 的语义锁定（Agent 面文案，非用户文案）：3 个工具定义键、2 个
    // 指引键（组稿进 async-tools:goal-continuation 段）、14 个错误键（八条执行期
    // 拒绝原因、六条参数违例，随 agentLang）。goal.authUnknown 是人用键，在
    // client.js 词典，不在本表。
    'goal.tool.description': 'Resume this session\'s current paused goal; read the state, id, and revision with the host\'s get_goal first, and treat only a host-confirmed write as success.',
    'goal.tool.expected': 'The expected goal ref {id,revision} as read from the most recent get_goal.',
    'goal.tool.unavailable': 'Goal continuation is off. This definition is kept only because the host cannot remove it; no resume is provided.',
    'goal.guidance.scope': 'With goal continuation enabled for this session, resume the current paused goal in the original session\'s current active turn, including a turn opened by a scheduled reminder or a background result; keep message sources truthful.',
    'goal.guidance.conditions': 'Only a goal whose current phase is paused can be resumed, regardless of who paused it or why; the same goal and its used rounds are kept. A goal that is still active, blocked, completed, or out of rounds cannot be resumed. Never auto-retry an unconfirmed write or fall back to native tools.',
    'goal.error.authorizationUnknown': 'Goal-continuation authorization cannot be confirmed as currently valid; no resume is performed.',
    'goal.error.disabled': 'Goal continuation is currently disabled; no resume is provided.',
    'goal.error.ineligible': 'The goal cannot be resumed: this session has no confirmed host goal capability, or this call is not a direct tool invocation; no resume is performed.',
    'goal.error.stale': 'The expected goal ref is stale (goal or revision changed); read again and retry without silently adopting a newer revision.',
    'goal.error.notResumable': 'The goal cannot be resumed with this tool right now: it is active (even if automatic continuation has stopped), blocked, completed, or out of rounds.',
    'goal.error.newTurnRequired': 'This call is not part of the same active turn in the original session; no resume is performed.',
    'goal.error.unavailable': 'The host goal service is unavailable; the goal was not changed.',
    'goal.error.unconfirmed': 'The goal write is unconfirmed; verify the current state with get_goal and do not auto-retry.',
    // 以下六条参数违例句末不加句号：它们是 ToolArgsError.violations 的数组元素，
    // 宿主以 `; ` 连接成一条消息（与宿主同通道违例的写法一致）；`{keys}` 是回显
    // 的实际键名，属数据，两档相同。
    'goal.error.argsNotObject': 'parameters must be an object',
    'goal.error.argsKeysInvalid': 'parameters must contain only "expected", got [{keys}]',
    'goal.error.expectedNotObject': 'expected must be an object',
    'goal.error.expectedKeysInvalid': 'expected must contain only id and revision, got [{keys}]',
    'goal.error.expectedIdInvalid': 'expected.id must be a non-empty string without surrounding whitespace',
    'goal.error.expectedRevisionInvalid': 'expected.revision must be a positive safe integer'
  },

  zh: {
    'digest.yield': '首次等待默认 {defaultYieldMs} ms（可传 yield_ms，范围 {minYieldMs}–{maxYieldMs} ms）；',
    'digest.wait': '单次等待预算必须显式传入，范围 {minWaitMs}–{maxWaitMs} ms；',

    'tool.run.p1': `以首次等待预算运行一条 ${SHELL_LABEL} 命令。 `,
    'tool.run.p2': `若命令在 {defaultYieldMs} ms 的默认首次等待内结束，你会拿到命令输出，与普通命令工具一样；若超出首次等待，命令不会被杀死——它在后台继续运行，你立即得到一个作业编号（job_id）：Agent 可继续其他工作；作业结算时结果正文直接交付——附在你进行中的 async_wait 返回里，或作为一条完成消息到达，无需再调用取回。首次等待期间用户插话只结束等待、绝不终止命令——你会立刻拿到同一个作业编号；停止本轮也只结束等待，但宿主可能把模型可见结果改写为取消错误，作业编号不一定到达你——可从 job_list 或完成消息找回编号。与内置 ${BUILTIN_SHELL_TOOL} 的差别：内置前台模式会在截止时杀死进程树；本工具只是首次等待。 `,
    // b 防线警示段（需求 §6.3）：只在「有约束执行器 且 开关开 且 读取描述的会话
    // 实际预设 ∈ 当场绑定名单」时拼到 async_run 描述尾部（第三项按会话经
    // lib/index.js 的遮蔽定义现算传入，PRESET-ISOLATION-02——共享基础文本不含
    // 本段）；前导 \n\n 自带（buildToolText 是空串 join，无前导空白会与前段粘连）。
    // 按平台组装（DOC-SHELL-01，U3——与 discipline.block 的平台两态同一模式、
    // 与 en 档同构）：Windows 部署的现役执行器是 pwsh，判别特征含 $LASTEXITCODE
    // 逐字保留；其余平台不预设执行器——去掉 pwsh 专有变量，保留退出码标记与
    // 副作用核实。
    'tool.run.warnCapture': ON_WINDOWS
      ? '\n\n注意（本部署）：带捕获形（2>&1、$(...)、变量赋值或输出重定向）的命令在受限沙箱下可能在进程创建层被杀——什么都没执行、捕获结果为空；已执行的命令也可能因重定向吞掉全部输出而留下空捕获。空输出本身不证明任何一种解释：先核对 [exit code] 标记与 $LASTEXITCODE（退出码 0＝合法空输出的可能形态之一，按该命令预期产出判断），再用一条独立、无副作用、不带捕获形的探针命令核实执行通道。'
      : '\n\n注意（本部署）：带捕获形（2>&1、$(...)、变量赋值或输出重定向）的命令在受限沙箱下可能在进程创建层被杀——什么都没执行、捕获结果为空；已执行的命令也可能因重定向吞掉全部输出而留下空捕获。空输出本身不证明任何一种解释：先核对 [exit code] 标记与预期副作用（退出码 0＝合法空输出的可能形态之一，按该命令预期产出判断），再用一条独立、无副作用、不带捕获形的探针命令核实执行通道。',

    // p5 两套按当前后端 inheritsParentContext 取用（同 en 档注释）。
    'tool.agent.p1': '把一个自包含任务委托给一个**新的**后台子代理；立即返回其 agent_id。 ',
    'tool.agent.p2': '构造上就是纯后台：没有 run_in_background 参数，它从不等待、从不轮询。 ',
    'tool.agent.p3': '经配置的子代理后端派生（当前：{provider}）。 ',
    'tool.agent.p4': '可选地同时提供 provider 与 model 来选择子代理的 LLM 路由；这一对值按**调用时刻的 dsh 模型选择设置**校验（调用之间改动的路由名单，下一次调用即生效）。两者都不传时按配置默认或继承父路由。选择前可调用 async_list_subagent_models 列出或搜索可用路由。 ',
    'tool.agent.p4NoRoute': '当前配置的子代理后端未声明支持 agent 路由参数，这里不接受 provider、model 与 reasoning_effort；子代理按后端自身的路由运行。 ',
    'tool.agent.p5': '子代理看不到本对话——请给一份完整、自包含的任务书。 ',
    'tool.agent.p5Inherit': '本子代理后端继承父对话上下文（子代理可以读到本对话）；任务书仍应自包含，可引用本会话已建立的路径与约定。 ',
    'tool.agent.p6': '用 async_wait(targets=[{kind:"agent", id:...}], wait_ms=...) 等待变化：有界；用户插话会打断等待而子代理继续运行；它的最终回答会作为独立消息到达。 ',

    // ── async_workflow（zh 档受控中文，与 en 档同义）───────────────
    'tool.workflow.p1': '运行一段 JavaScript workflow 脚本，大规模编排子代理。适用于需要向许多独立部分铺开的工作——对大量文件的审计、一项迁移、多角度调研、对发现的对抗性核查——这类工作你把编排写成脚本，而不是逐回合委托。\n\nworkflow 的身份信息以 JSON 形式放在 `meta` 参数：必填 `name`（短 kebab-case）与 `description` 字符串，可选 `whenToUse` 字符串与 `phases` 数组（`{title, detail?, provider?, model?}`）。`script` 参数**只是纯 JavaScript 脚本体**（不是 TypeScript，也不要 `export const meta` 语句——meta 是参数不是代码），允许顶层 await；以 `return <值>` 结尾——值必须可 JSON 序列化，它就是本工具的结果。\n\n脚本体内的钩子：\n- `agent(prompt, opts?): Promise<any>` ——把一个子代理跑到结束。不带 `opts.schema` 时按子代理的最终文本 resolve；带 `opts.schema`（只用 type/properties/required/additionalProperties/items/enum/const/oneOf 的对象根 JSON Schema——不支持 pattern/format/数值边界）时按校验后的对象 resolve。子代理失败时 resolve `null`（用 `.filter(Boolean)` 过滤）。其他 opts：`label`（展示）、`phase`（进度组）、相互独立的 `provider`/`model` LLM 目标覆盖（可只传其一）。其他选项（`effort`/`isolation`/`agentType`）一律报错拒绝。\n- `pipeline(items, ...stages): Promise<any[]>` ——每个条目独立流过各阶段，阶段之间没有屏障（多阶段工作优先用它）。每个阶段收到 `(prev, item, index)`。普通阶段抛错只把该条目降为 `null` 并跳过其余阶段。\n- `parallel(thunks): Promise<any[]>` ——并发运行零参函数并全部 await（屏障；仅当某一步真的需要全部前序结果时才用）。抛错的 thunk resolve 为 `null`。\n- `phase(title)` ——开始一个进度阶段；`log(message)` ——叙述进度；`args` ——本次调用的 `args` 输入原样。\n\n误用的钩子（坏参数、未知选项、不支持的 schema、触发上限）抛出的错误**总是终止整个脚本**——不会化成单个条目的 `null`。\n\n约束：并发与子代理总量上限适用；不提供文件系统、网络、定时器或 Node.js API——子代理干活，脚本只做协调。 ',
    'tool.workflow.p2': '仅在用户明确要求 workflow 或大规模多代理编排时使用本工具；一两个委托用 async_agent。编排**永远是后台作业**——没有 run_in_background 参数。若在 {defaultYieldMs} ms 默认首次等待内结算，你会拿到完整、可能被截断的结果，与前台调用一样；若超出首次等待，run 不会被取消——它在后台继续运行，你立即得到一个作业编号（job_id）：Agent 可继续其他工作；run 结算时结果正文直接交付——附在你进行中的 async_wait 返回里，或作为一条完成消息到达。首次等待期间用户插话只结束等待、绝不终止 run——你会立刻拿到同一个作业编号；停止本轮也只结束等待，但宿主可能把模型可见结果改写为取消错误，作业编号不一定到达你——可从 job_list 或完成消息找回编号。要真正取消一个编排，用 job_kill 停掉它。',

    'param.run.command': `要执行的 ${SHELL_LABEL} 命令。`,
    'param.run.description': '用主动语态简洁描述这条命令做什么，5-10 个词。',
    'param.run.yield_ms': '首次等待（毫秒），范围 {minYieldMs}-{maxYieldMs}。默认 {defaultYieldMs}。到期后命令转入后台并返回作业编号（job_id）。',
    'param.run.workdir': '工作目录。默认取会话工作目录。',
    'param.run.sandbox_permissions': '这条命令需要的更宽沙箱模式。只在对刚被沙箱拒绝的命令做同轮一次性重试时有效；需要说明理由并经用户批准。',
    'param.run.justification': '与 sandbox_permissions 一起必填：向用户解释为什么这条命令需要更宽权限的一句话。',
    'param.agent.description': '3-5 个词的展示标签。',
    // prompt 两套同 p5（同 en 档注释）。
    'param.agent.prompt': '交给子代理的完整、自包含任务书（它看不到本对话）。',
    'param.agent.promptInherit': '交给子代理的任务书。该后端继承本对话的上下文，任务书可引用此处已建立的路径与约定；请保持自包含。',
    'param.agent.cwd': '子代理的初始工作目录。相对路径以调用方当前有效目录解析；缺省继承该目录。此后任一侧切换目录互不影响。',
    // name 仅扁平形态（rc.2+ 宿主）暴露（设计 §7.4.3）：规则与宿主名称层一致。
    'param.agent.name': '子代理的可选短名（本宿主支持）：1–32 个字符，小写字母／数字／连字符，以字母开头；`lead` 保留给根代理；同一创建方的子代理内唯一（含在途保留名）；省缺时宿主分配首个空闲的 agent-N。非法或冲突名称在派生前被拒绝，不擅自改名。',
    'param.agent.provider': '子代理的 LLM provider 路由。与 model 一起提供；两者都不传时按配置默认或继承父路由；后端路由默认仅在触发预检合并的条件（显式选择或行配置路由字段）下参与。',
    'param.agent.model': '该 provider 下的精确模型 id。与 provider 一起提供；两者都不传时按配置默认或继承父路由；后端路由默认仅在触发预检合并的条件（显式选择或行配置路由字段）下参与。',
    'param.agent.reasoning_effort.nested': '最终生效路由的推理强度。可单独提供；按最终生效路由校验。',
    'param.agent.reasoning_effort.flat': '最终生效路由的推理强度。显式指定时必须在同一调用里同时提供 provider 与 model；只显式选择路由而省略强度时使用所选模型的默认值（即使路由未变也不沿用父代理或配置中的推理强度）；三者全省略时按配置默认与兼容继承规则处理。',
    'param.agent.agent_preset': '子代理使用的 Agent 预设。缺省用配置默认或继承父预设。',
    'param.agent.agentPresetChoices': '可选预设：{choices}。',
    'param.workflow.script': '纯 JS 的 workflow 脚本体（允许顶层 await；不要 `export const meta` 语句；以 `return <json 值>` 结尾）。',
    'param.workflow.meta': 'workflow 的身份信息块（纯 JSON——绝不是代码）。',
    'param.workflow.meta.name': '短 kebab-case 的 workflow 名。',
    'param.workflow.meta.description': '一行说明这个 workflow 做什么。',
    'param.workflow.meta.whenToUse': '可选：关于何时适用本 workflow 的提示。',
    'param.workflow.meta.phases': '可选：与 phase() 调用相匹配的阶段声明。',
    'param.workflow.meta.phases.title': 'phase() 调用按精确字符串匹配的阶段标题。',
    'param.workflow.meta.phases.detail': '可选：该阶段的一行说明。',
    'param.workflow.meta.phases.provider': '可选：该阶段预期使用的 provider 覆盖。',
    'param.workflow.meta.phases.model': '可选：该阶段预期使用的 model 覆盖。',
    'param.workflow.args': '可选：以 `args` 全局暴露给脚本的 JSON 输入（裸列表包一层字段，如 {"files": [...]}）。',
    'param.workflow.yield_ms': '首次等待（毫秒），范围 {minYieldMs}-{maxYieldMs}。默认 {defaultYieldMs}。到期后编排转入后台并返回作业编号（job_id）。',

    'subject.command': '命令',
    'subject.workflow': '工作流',
    'note.yield.running': '{subject}仍在运行：它超出了 {yieldMs} ms 的首次等待（已运行约 {elapsedMs} ms）。它没有被终止。',
    'note.yield.keepWorking': '继续做别的事；不要空等。需要输出时调用：',
    'note.yield.cap': '单次等待上限为 {maxWaitMs} ms。{subject}不受影响，结果会自动送达——随此后某次等待返回，或以完成消息到达，不需要专门领取。后续等待若返回 status:"running"，先重新判断是否仍需要该结果，再决定继续其他工作、再次等待、检查状态或结束回合。',
    'note.yield.earlyByUser': '首次等待提前结束：有用户消息到达（已运行约 {elapsedMs} ms）；{subject}本身不受影响。',
    'note.yield.budgetUnverified': '{subject}超出了 {yieldMs} ms 的首次等待（已运行约 {elapsedMs} ms），但随后的状态复查未能确认它的当前状态——读取作业列表失败，或该作业已不在可见清单里。它可能已经结算；请用下面的句柄复查，不要按"仍在运行"处理。',
    'note.yield.userUnverified': '首次等待提前结束：有用户消息到达（已运行约 {elapsedMs} ms）；结束等待没有终止{subject}。随后的状态复查未能确认它的当前状态——请用下面的句柄复查，不要按"仍在运行"处理。',
    'note.yield.unverified': '随后的状态复查未能确认{subject}的当前状态（读取作业列表失败，或该作业已不在可见清单里）——它可能已经结算；请用下面的句柄复查，不要按"仍在运行"处理。',
    // 取消口径（需求 §2.1.2：取消与预算到期分别说明——被取消不等同于超出预算）。
    'note.yield.cancelled': '调用在首次等待期间被取消（预算 {yieldMs} ms，已运行约 {elapsedMs} ms）；取消没有终止{subject}。',
    // 首等内已结算但条目额度已满（WAIT-ITEMS-01 残余）：真实结局＋整条延后——
    // 状态行与正文都不在本输入交付，不是 0 字符直付。领取出口只承诺真实可用的
    // 续取（WAIT-FIRST-DEFER-COPY-01——「也会随完成消息到达」旧句已删除）。
    'note.yield.settledDeferred': '{subject}已在首次等待内结算（结局：{status}），但本输入的结果条目额度已满——整条延后：本次不交付正文与状态行，内容不丢失。按下方调用领取，或随下一次等待载体的批次装配。',
    // 上键超长 id 的降级档（WAIT-DEFER-ID-022，同 en 档注释）：定向示例放不下
    // 完整编号时不给截短编号示例，出路改零等待按下一模型输入的剩余额度领取
    // （额度耗尽时本条继续延后、内容不丢失，不承诺本次或全部交付）＋
    // job_list 取完整编号。
    'note.yield.settledDeferred.noTarget': '  async_wait(wait_ms=0)——就绪结果按下一模型输入的剩余额度领取；额度耗尽时本条继续延后（内容不丢失）。需要定向点名时，完整编号可从 job_list 取回。',
    // 首等直付被份额裁剪（WAIT-S01）：直接附句柄与续取调用；中段已保留。
    'note.firstWaitTruncated': '作业 {jobId}：本次输出省略的中段已保留，没有丢失。需要继续读取时调用：',
    'note.firstWaitTruncated.noTarget': '  async_wait(wait_ms=0)（不带 targets）——就绪结果（含这段保留的中段）按下一模型输入的剩余额度交付；完整编号可从 job_list 取回。',
    'note.waitAgain': '已等待 {waitedMs} ms；作业仍在运行（不受影响）。你可以先做别的事，稍后调用 async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...)；单次等待上限为 {maxWaitMs} ms。',
    'note.agentWaitAgain': '已等待 {waitedMs} ms；子代理暂无变化（不受影响，仍在运行）。你可以先做别的事，稍后调用 async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms=...)；单次等待上限为 {maxWaitMs} ms。',
    // 到期/收敛后的复查读取失败（需求 §2.2.2：无法证实时不得宣称目标仍在运行）——
    // 与确认仍在运行的 waitAgain 分开；只陈述未证实并给重试出路。
    'note.recheckFailed': '已等待 {waitedMs} ms；随后的状态复查无法确认该作业的状态（读取作业列表失败，或该作业已不在本调用方可见的清单里），当前状态未证实——它可能已经结算。请再次调用 async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...) 复查；单次等待上限为 {maxWaitMs} ms。',
    'note.agentRecheckFailed': '已等待 {waitedMs} ms；随后的状态复查未能观察到该子代理，其当前状态未证实——它可能已停止运行。请再次调用 async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms=...) 复查；单次等待上限为 {maxWaitMs} ms。',
    'note.interrupted': '等待被打断：一条用户消息已到达，将出现在你的下一条输入里（已等待 {waitedMs} ms）。结束等待没有终止被等待的后台工作。先处理用户消息；之后要恢复等待，再次调用 {resume} 即可。',
    'note.interruptedPreexisting': '等待未开始：一条用户消息在本次等待开始前就已到达，将出现在你的下一条输入里。结束等待没有终止被等待的后台工作。先处理用户消息；之后要恢复等待，再次调用 {resume} 即可。',
    'note.cancelled': '本次等待在 {waitedMs} ms 后被取消；取消没有终止被等待的后台工作。之后要继续等待，再次调用 {resume} 即可。',
    'note.cancelledPreexisting': '本次调用在等待开始前已被取消；取消没有终止被等待的后台工作。之后要继续等待，再次调用 {resume} 即可。',
    'note.settled': '子代理 {agentId} 不再被观察到在运行。它的最终回答会作为独立消息出现在对话里；不在本返回值中。',
    'note.agentStarted': '子代理已在后台派生。需要它的结果时，用 async_wait(targets=[{kind:"agent", id:"{agentIdEsc}"}], wait_ms={defaultWaitMs}) 等待（wait_ms 为等待示例值，仍必填、省略时报错）；用户插话会打断等待而子代理继续运行。它的最终回答会作为独立消息出现在对话里；list_agents 随时可查看进展。 ',
    // 扁平形态（rc.2+）的地址行（设计 §7.4.3 回执三概念）：agent_id 恒为稳定 ID，
    // 地址＝宿主确认的 activation.name（无名链回退为同一 id）。
    'note.agentAddress': '子代理地址：{address}——send_message／interrupt_agent 用该地址（或单 token id）；async_wait 仍用上面的 agent_id。',
    // 静默失败防线（需求 §6.3＋9.4 绑定名单；ACCEPT-SILENT-01 两步核实语义）：
    // 签名 1 条件式 + 签名 2 直陈式，两键只在「开关开 且 调用主体的会话实际
    // 预设 ∈ 绑定名单」时出（判定＝lib/jobs.js 的 guardPresetFor，按结算时刻
    // 现读）。DOC-SILENT-RETRY-CAPABILITY：提权指路只在当前组合确实声明提权
    // 目标时给；无提权入口组合用 silentDeniedNoEscalation（同 en 档注释）。
    'note.silentCapture': '没有看到命令输出，暂时不能确定命令是否执行。沙箱可能在启动前阻止了命令，也可能是命令已经执行，但输出被变量或文件接收了。一行有多条命令时，前面的命令可能已经执行。请先检查 [exit code] 标记、PowerShell 的 $LASTEXITCODE（若可用）和预期变化；如果重定向到文件，先检查该文件。仍不能判断时，另用一条不会改动数据、直接显示输出的短命令检查。只有核实情况、确认可安全重复并得到本次所需授权后，才考虑重跑原命令。',
    'note.silentDenied': '静默失败防线：输出与本部署受限沙箱的可见拒绝签名一致——这是真实拒绝，不是捕获假象。裸调用一次看真实报错是核实动作，不是重跑原命令的许可；是否按原样重跑取决于核实结果、可重复性与本次授权，确需更宽模式重跑时可用 sandbox_permissions。',
    'note.silentDeniedNoEscalation': '静默失败防线：输出与本部署受限沙箱的可见拒绝签名一致——这是真实拒绝，不是捕获假象。裸调用一次看真实报错是核实动作。当前组合没有 sandbox_permissions 提权入口，以裸调用的真实报错核实原因后再决定下一步；不要预期一条不存在的提权路径。',

    'route.requested': '子代理 LLM 路由：{provider}/{model}（按请求）。',
    'route.configured': '子代理 LLM 路由：{provider}/{model}（工具配置默认）。',
    'route.backendDefault': '子代理 LLM 路由：{provider}/{model}（后端路由默认）。',
    'route.mixed': '子代理 LLM 路由：供应商 {providerPart}；模型 {modelPart}。',
    'route.partMissing': '未读到具体值',
    'route.source.configured': '（工具配置默认）',
    'route.source.backendDefault': '（后端路由默认）',
    'route.source.inherited': '（继承自本代理）',
    'route.inherits': '子代理 LLM 路由：继承父路由。',
    'route.inherited': '子代理 LLM 路由：{route}（继承自本代理）。',
    'route.effortSuffix': '（推理强度：{effort}）',
    'route.effortConfigured': '（推理强度：{effort}，工具配置默认）',
    'route.effortBackend': '（推理强度：{effort}，后端默认）',
    'route.effortInherited': '（推理强度：{effort}，继承）',

    'render.truncated': '[输出已截断：省略 {omitted} 字符]',
    // 裁剪事实的当次上限与定位（COPY-RESULT-LOCATION-01；需求 5.7.10 表
    // 原文逐字，占位符保留 {上限} 原名、由 output.charLimitLines 字面替换——
    // t() 的占位符插值只认 ASCII 名，中文占位名不经 vars 走调用点 replace）。
    'truncation.limit': '本次结果字符上限：{上限}',
    // 定位行用路径档（文本载体无直达动作）：三段与设置页组名/字段标签逐字
    // 同源（需求 5.7.4/5.7.5 的「发送给 Agent 的内容」/「结果字符上限」）。
    'truncation.limitLocate': '异步工具设置 → 发送给 Agent 的内容 → 结果字符上限',
    // 子代理后端三态摘要与定位（需求 5.7.11 表原文逐字；{后端} 占位名同上由
    // agent.js 调用点字面替换）。
    'backend.unavailable': '当前子代理后端不可用。',
    'backend.unsupported': '当前子代理后端不支持这项请求。',
    'backend.unverified': '暂时无法确认子代理后端是否可用。',
    'backend.locate': '本次后端：{后端}',
    // 编排结算渲染头（需求 §2.4/§2.2.3）：en 档与宿主 renderResult 同形；
    // 截断走 output.truncate 保首尾（标记在正文中），本键只承担头部说明。
    'render.workflowCompleted': 'workflow「{name}」已完成（{count} 个子代理）。\n返回值：\n',
    'render.exitCode': '[退出码: {code}]',
    'render.killedBySignal': '[被信号终止: {signal}]',
    'render.spillDisk': '[部分输出超出了 shell 的内存上限；宿主报告的留存位置：{paths}]',
    'render.spillNone': '[部分输出超出了 shell 的内存上限并被丢弃；宿主没有报告留存文件，本次运行无法找回该部分内容。仍需要这部分内容时，重新采集意味着再次执行命令：先确认该命令可以安全重复、且当前仍有执行授权，再决定是否重跑；重定向输出到文件可避免再次丢失]',
    'render.lossyPrefix': '[更早的输出已部分从内存中丢弃]',
    'render.spillPaths': '[宿主报告了本作业的输出留存文件（从内存缓冲丢弃的字节可能仍可从中找回）：{paths}]',
    // 终态状态行（需求 §2.2.2：终态在模型可见文本中区分 completed/failed/killed，
    // 不依赖可选详情；状态提示不占 maxResultChars 内容预算）。
    'render.jobStatus.completed': '[作业已完成]',
    'render.jobStatus.failed': '[作业失败]',
    'render.jobStatus.killed': '[作业已终止]',
    'render.readFailed': '[读取该作业的输出失败；下方输出为空——可再次调用 async_wait(targets=[{kind:"job", id:"..."}], wait_ms=...) 重试]',
    'render.agentStarted': 'async_agent 已启动。\nagent_id="{agentId}"\n',
    'render.notFound': '未知的子代理 "{agentId}"。已知子代理：\n{children}',

    'detail.exitCode': '退出码: {code}',
    'detail.signal': '信号: {signal}',
    'detail.lossy': '输出已部分从内存丢弃',
    'detail.lossyNone': '；没有报告落盘文件',
    'detail.lossyAt': '；宿主报告的留存位置：{paths}',
    'detail.userArrivedFinished': '（等待期间到达了一条用户消息；作业在此期间结束了）',
    // 编排完成支的作业 detail（随完成快照进入交付读取的终态文本）。
    'detail.workflowAgents': '{count} 个子代理',

    'verdict.goneFromList': '该子代理已不在子代理列表里（不再被观察到在运行）。',
    'verdict.notRunning': '子代理列表不再把该子代理读作运行中（{activity}）；不再被观察到在运行。',
    // 同 en 档 DOC-IDLE-COMPLETION 注释：idle 只是公开运行状态，不把停止提升
    // 为任务完成。
    'via.idle': '该子代理状态转为 idle，不再被观察到在运行。',
    'via.recheck': '复查不再把该子代理读作运行中。',
    'via.notice': '收到了该子代理的结算通知。',
    'via.noticePreexisting': '在等待开始前就已收到该子代理的结算通知。',
    // 结算通知已见但静止未证实时的前缀说明（同 en 档注释）：复核未通过期间
    // 收到过通知、经翻转出口交付 settled 时注明通知已见。
    'via.settleNoticeSeen': '该子代理的结算通知此前已见；',
    // via.textFallback 已随正文匹配回退档删除（WAIT-NOTICE-ID-01，同 en 档注释）。
    'list.diagnostic': '{id}（诊断：{reason}）',
    'note.agent.interruptedDuringSettle': '（等待期间收到了一条用户消息）',

    'error.escalationUnavailable': '本组合中 sandbox_permissions 不可用（没有可提权的沙箱执行器）',
    // 非严格加宽的启动前拒绝（需求 §6.1）：宿主助手对同级免审批放行，本包口径更严——
    // 同级／更窄／不支持的目标都在进程启动前可读拒绝、零注册零启动。
    'error.escalationSameLevel': 'sandbox_permissions「{mode}」与本次调用的当前沙箱模式相同，不是加宽请求；请去掉提权参数直接运行命令，或改选严格更宽的目标模式。',
    'error.escalationNotWider': 'sandbox_permissions「{requested}」不比本次调用的当前模式「{effective}」严格更宽；请改选严格更宽的目标模式，或去掉提权参数运行。',
    'error.sandboxPolicyMissing': 'async-tools: 挂载的 shell 执行器有约束，但 ctx.sandboxPolicy 缺席',
    'error.startRefused': 'async-tools: 命令在进程启动前被拒绝——没有进程在运行{limitNote}: {detail} {aliveNote} 用 job_kill 停掉不需要的作业，或等它结束后再重试。',
    'error.startRefusedPlain': 'async-tools: 命令在进程启动前被拒绝——没有进程在运行：{detail} 这不是并发上限；停掉其他作业不会有帮助。',
    // 显式 workdir 的 shell 准备失败诊断（设计 §3.1）：真实原错由调用处以原文
    // 独立拼接（不进占位模板；killed 触发形态的原错已在输出中，不再拼接）；
    // 核实结论四态键见下。
    'error.workdirPrep': 'async-tools: 命令进程未能启动。请求的 workdir：{requested}；解析后路径：{resolved}；会话当前目录：{cwd}。{verdict} {action}',
    'error.workdirPrepMissing': '解析后的目录不存在。',
    'error.workdirPrepExists': '解析后的目录存在，失败原因在别处——检查命令及其启动方式。',
    'error.workdirPrepNotDirectory': '解析后的路径已存在但不是目录——workdir 必须指向目录。',
    'error.workdirPrepUnverified': '无法核实解析后的目录是否存在。',
    'error.workdirPrepAction': '修正 workdir 后重试，或先核实目标目录。',
    'error.noAgentRun': 'async-tools: async_run 必须在模型回合内调用——它把命令注册为有主后台作业（完成通知是恢复通道），而当前没有 agent 语境。需要一次性同步命令时，请在提供同步 shell 的预设会话中使用。',
    'error.noAgentWorkflow': 'async-tools: async_workflow 必须在模型回合内调用——它把编排注册为有主后台作业（完成通知是恢复通道），而当前没有 agent 语境。需要一次性编排时，请在提供原生编排入口的预设会话中使用。',
    'error.workflowEngineMissing': 'async-tools: 当前组合里没有 workflowEngine 服务——请在 delegation 组内装载 workflow 引擎提供方（例如 @deepseek-ai/dsh-workflow-ptc）。',
    'error.workflowEmptyName': 'async-tools: meta.name 必须是非空字符串——它将成为作业列表里展示的作业标签（惯例为短 kebab-case）',
    // 根值守卫（B-SOL-01，需求 §2.4.1）：脚本层抛错文案（包装进脚本）与结算防御支
    // 的失败 detail——两者都到达模型，两语一致。
    'error.workflowRootGuard': 'workflow 脚本没有返回可 JSON 序列化的值（根值为 undefined）；请显式 return 一个值，若意图是返回 null 请显式写出',
    'error.workflowRootUndefined': 'workflow 脚本返回了不可序列化的根值（undefined）',
    'error.currentLimit': '（当前上限: {limit}）',
    'error.noLiveJobs': '没有找到其他存活的作业。',
    'error.liveJobs': '存活的作业：{jobs}。',
    'error.unknownJob': '未知作业 "{jobId}"；调用 job_list 查看存活的作业 id',
    'error.queryFailed': 'async-tools: 读取作业列表失败（该作业可能仍在）；请稍后重试 async_wait——这不是「未知作业」',
    'error.unknownAgent': '未知子代理 "{agentId}"；它不是本会话的子代理。已知子代理：\n{children}',
    'error.waitMsInvalid': 'wait_ms 必须是不小于 0 的有限数值',
    'error.targetsInvalid': 'targets 必须是 { kind, id } 对象的数组',
    'error.targetKindInvalid': '每个目标的 kind 必须是 "job" 或 "agent"',
    'error.targetIdInvalid': '每个目标的 id 必须是非空字符串',
    'error.noAgentContext': 'async_wait 需要会话（agent）上下文才能等待',
    'error.config.allowedPresetsEmpty': 'allowedAgentPresets 在场时必须至少含一个预设 id；显式空数组非法',
    // wait_ms 缺省的必填参数错误（经 execute 抛给模型，需求 §2.1.1/§5.3 双语）。
    'error.waitRequired': 'wait_ms 必填且有界：请显式传入 {minWaitMs}–{maxWaitMs} ms 范围内的单次等待预算',
    'error.listingUnavailable': '子代理列表不可用；无法观察子代理状态',
    'error.requiresAgent': 'async_agent 需要一个发起 agent；本工具必须在 agent 驱动的会话内运行',
    'error.unsupportedArgs': 'async_agent 收到不支持的参数：{keys} —— 支持的参数：{supported}；需要其他委托选项时，请按宿主规则在提供这些选项的预设新会话中使用',
    'error.pairTogether': '子代理 LLM 的 `provider` 与 `model` 必须一起提供',
    'error.providerNonEmpty': '子代理 LLM 的 `provider` 必须非空',
    'error.modelNonEmpty': '子代理 LLM 的 `model` 必须非空',
    'error.effortNonEmpty': '子代理 LLM 的 `reasoning_effort` 必须非空',
    // 扁平形态（rc.2+）成对强制（设计 §7.4.3，与宿主同口径）。
    'error.effortRequiresRoute': '指定推理强度时，请同时指定模型供应商和模型。',
    // name 的本地语法预校验与宿主拒绝包裹（设计 §7.4.3；仅扁平形态）。
    'error.nameInvalid': '`name` 须为 1–32 个小写字母／数字／连字符且以字母开头；`lead` 保留给根代理',
    'error.nameRejected': '宿主拒绝了该子代理 `name`（多半与既有或在途名称冲突）：{reason}',
    // 宿主契约形态未知（@deepseek-ai/dsh-subagent 版本不可读，设计 §7.4.1）。
    'error.hostContractUnknown': '无法判定宿主子代理契约形态（宿主模块版本不可读）；拒绝派生——请报告操作者',
    // 以下四类拒绝都可用更换路由或重试解决（设计 §3.3；同 en 档注释）：保留真实
    // 原因，指引查询并保留目标工具条件（target_tool="async_agent"），不指路其他
    // 创建工具。启动前重读（步 12）三分各用一档：读取失败带原错给重试出路
    // （routeRecheckReadFailed）、开关关闭复用 selectionDisabled、名单撤销才用
    // 撤销口径（routeRecheckFailed）。
    'error.routeNotAllowed': '子代理 LLM 路由 "{provider}/{model}" 不在当前模型选择设置允许的名单内；可调用 async_list_subagent_models（target_tool="async_agent"，可带 query="{provider}"）列出或搜索允许的路由',
    'error.selectionDisabled': 'dsh 模型选择设置当前未开启显式子模型选择；省略 provider、model 与 reasoning_effort 即按配置默认或继承父路由',
    'error.policyUnavailable': '这里无法校验显式子模型选择：宿主组合未提供 subagentModelSelection 服务',
    'error.policyReadFailed': '模型选择设置读取失败：{reason}',
    // 策略服务契约外坏形状的承接（RA-ROBUSTNESS）：{shape} 是无空格紧凑记号
    // （如 allowedModels=missing），不改写成开关关闭或名单拒绝口径。
    'error.policyShapeRejected': '模型选择设置读取失败：subagentModelSelection.current() 返回 {shape}，不是带 allowedModels 数组的策略对象；未启动任何子代理',
    'error.routeRecheckReadFailed': '启动前重读模型选择设置失败：{reason}；未启动任何子代理——请重试调用，或用 async_list_subagent_models（target_tool="async_agent"）复核当前路由',
    'error.routeRecheckFailed': '启动前重读的允许名单已不含所选路由；未启动任何子代理——请先用 async_list_subagent_models（target_tool="async_agent"）复核当前路由，再重新调用',
    // 预检拒绝（同 en 档注释：{reason} 为单行化截断的宿主原文）。
    'error.preflightRejected': '所选子代理 LLM 路由在创建前被拒：{reason}；可调用 async_list_subagent_models（target_tool="async_agent"）列出或搜索可用路由',
    'error.presetNotConfigured': '本工具行未配置可选预设集合（agent_preset 选择不可用）；省略 agent_preset 即用配置默认或继承父预设',
    'error.presetNotAllowed': 'agent_preset 必须是以下之一：{choices}',
    'error.presetNoBackend': '子代理后端 "{provider}" 不支持独立预设选择',
    'error.noEffectiveRoute': '没有可用的有效 provider 与 model，无法选择子代理 LLM 值',
    'error.llmUnavailable': '本组合没有 llm 服务，无法解析所选的子代理 LLM 路由',
    'error.providerChanged': '解析子代理 LLM 路由期间后端 "{provider}" 发生变化；未启动任何子代理——请重新调用',
    'error.providerNotRegistered': '子代理后端 "{provider}" 未注册——请检查 async-tools 的设置项 \'subagentProvider\'（默认是 "spawn"）',
    // 后端查询抛错的承接（RA-ROBUSTNESS）：{reason} 承载原始错误文本（单行化
    // 截断），不改写成「未注册」的正常宿主口径。
    'error.providerQueryFailed': '查询子代理后端 "{provider}" 失败：{reason}；未启动任何子代理',
    'error.noContinuable': '子代理后端 "{provider}" 不支持后台委托（缺少 prepareContinuable）',
    'error.noAgentOptions': '子代理后端 "{provider}" 不处理 agentOptions——请求的路由会被静默忽略',
    // 委派深度上限（AG-01，设计 §3.3）：占位符与英文档一致；{reason} 单行化
    // 截断、{attempted}／{max} 来自宿主 SubagentDepthError 字段。
    'error.maxDepthResolveFailed': '解析宿主委派深度上限失败：{reason}；未启动任何子代理——请修正 dsh 的 "subagent.maxDepth" 设置或重试调用',
    'error.noDepthLimit': '子代理后端 "{provider}" 无法执行委派深度上限（缺少 depthLimit 能力）；未启动任何子代理——请检查 async-tools 的设置项 \'subagentProvider\'',
    'error.depthExceeded': '启动该子代理将达到委派深度 {attempted}，超过宿主上限 {max}；未启动任何子代理——请直接完成该工作，或在回复中说明需要更深的委派',
    'error.depthExceededGeneric': '启动该子代理将超过宿主委派深度上限；未启动任何子代理——请直接完成该工作，或在回复中说明需要更深的委派',

    // ── 路由查询工具 async_list_subagent_models（需求 §2.3.4，设计 §3.6） ──
    'tool.list.p1': '只读列出当前会话可用于子代理的 LLM 供应商／模型，支持分页与搜索。不创建代理、不发起模型请求、不改任何路由或设置。',
    'tool.list.p2': '不传 provider 与 query 时分页浏览供应商；传 provider 时分页浏览其模型；传 query（忽略大小写，匹配 ID 与显示名称）跨供应商或在指定供应商内搜索；provider 与 model 一起传时查看该精确模型及其推理强度。',
    'tool.list.p3': 'target_tool 把适用性判断与参数示例限定到某个子代理创建工具；判断区分「允许选择」「不允许选择」「适用性未确认」并始终说明依据。',
    'tool.list.p4': '分页：page_size 默认 20（范围 1-100）；page 大于 1 需同时传上一页返回的版本令牌；版本失效说明策略或目录已变化——请从第 1 页重新查询。',
    'param.list.provider': '供应商 id。缺省列出供应商（或与 query 一起跨供应商搜索）。',
    'param.list.model': '精确模型 id，查看模型详情。需要 provider。',
    'param.list.query': '搜索词，忽略大小写匹配供应商／模型的 ID 与显示名称；纯空白等同未提供。',
    'param.list.target_tool': '适用性判断面向的子代理创建工具名（async_agent 或宿主工具名，含用户配置名）。缺省时仅有一个可识别创建工具则采用它；有多个或无法识别时报适用性未确认。具名但不可见的工具按「不允许选择」报告原因；已注册且对会话可见也不单独证明本步骤允许——步骤条件为假按「不允许选择」、basis 说明原因，无法核对步骤许可（接口缺席或核对失败）按「适用性未确认」。目录照常返回。',
    'param.list.page': '从 1 起的页码。page 大于 1 需要上一页响应中的版本令牌。',
    'param.list.page_size': '每页条目数，默认 20，范围 1-100。',
    'param.list.version': '上一页响应返回的版本令牌，page 大于 1 时必填；不匹配时拒绝拼接并提示重新查询。',
    // 参数示例的占位串（exampleArguments 生成；efforts 为逗号连接的强度 id）。
    'param.list.exampleDescription': '<3-5 个词的标签>',
    'param.list.examplePrompt': '<完整的自含任务说明>',
    'param.list.exampleEffort': '<取值之一：{efforts}>',
    'list.verdict.allowed': '允许选择',
    'list.verdict.notAllowed': '不允许选择',
    'list.verdict.unconfirmed': '适用性未确认',
    'list.basis.asyncCurrent': '当前 dsh 模型选择设置：已开启，允许 {count} 条路由',
    'list.basis.asyncDisabled': '当前 dsh 模型选择设置未开启；显式 provider/model/reasoning_effort 会被拒绝（配置默认与父继承不受影响）',
    'list.basis.asyncReadFailed': '模型选择设置读取失败：{reason}',
    'list.basis.asyncNoService': '本组合未提供 subagentModelSelection 服务',
    'list.basis.noRouteParams': '该工具在当前会话不暴露路由选择参数',
    'list.basis.nativeProjection': '会话模型选择投影：会话建立时（agent/created 采样，取当时生效的设置；子会话继承父会话策略）记录了 {count} 条路由',
    // §3.6.6 三态：键未注册＝身份依据①不成立（未确认），不是已确认限制；
    // 已注册而无名单（null）走缺席回退（nativeParentFallback／nativeNoListNoParent）。
    'list.basis.nativeNoProjection': '本会话组合中 subagentModelSelectionPolicy 投影键未注册，原生子代理插件在此活跃未被证明，目标身份未确认（不进入策略判定）',
    'list.basis.nativeProjectionFailed': '会话模型选择投影读取失败：{reason}',
    'list.basis.nativeParentFailed': '本会话无名单记录，缺席回退所需的父路由读取失败：{reason}',
    'list.basis.nativeNoListNoParent': '本会话无名单记录（缺席回退把显式选择限于父路由），而该主体没有父侧路由——没有可选路由',
    'list.basis.nativeParentFallback': '本会话无名单记录；显式选择（含 reasoning_effort）限于准确父路由 {provider}/{model}（缺席回退，与原生创建工具同规则）',
    'list.basis.nativeNoAgent': '没有发起调用的 agent，读不到会话投影',
    'list.basis.nativeAssembleFailed': '读取调用方作用域的提示词组装失败，无法证明目标身份：{reason}',
    'list.basis.nativeSectionEmpty': '调用方作用域的提示词组装中没有该目标的非空 "tool:<名>" 段，可见定义无法证明是原生注册的那个（未装载、行配置了别名或被同名登记遮蔽）',
    'list.basis.multiCandidates': '当前可见多个创建工具（{candidates}）；请传 target_tool 限定判断对象',
    'list.basis.noneCandidates': '当前会话没有可见的子代理创建工具',
    'list.basis.targetNotVisible': 'target_tool "{tool}" 不是当前会话可见的子代理创建工具（可见：{candidates}）；目录按无已确认目标返回',
    'list.basis.asyncNoRegistry': '本组合未提供 subagents 服务，子代理后端现状无法确认',
    'list.basis.asyncForeignName': '名下可见的 async_agent 定义不是本包注册的（同名登记、被遮蔽，或登记在另一模块实例），其身份、参数与配置无法确认',
    'list.basis.asyncIdentityUnreadable': '可见工具定义读取失败，无法证实该 async_agent 由本包注册：{reason}',
    'list.basis.asyncBackendFailed': '子代理后端注册表读取失败：{reason}',
    'list.basis.asyncBackendMissing': '配置的子代理后端 "{provider}" 未注册，显式路由选择在执行期会被拒绝',
    'list.basis.asyncBackendNoOptions': '配置的子代理后端 "{provider}" 不支持子模型选择（未声明 agentOptions），显式路由选择在执行期会被拒绝',
    'list.basis.asyncBackendNotContinuable': '配置的子代理后端 "{provider}" 未提供可续支持（缺 prepareContinuable），显式路由选择在执行期会被拒绝',
    'list.basis.asyncBackendNoPreset': '创建行配置了默认子代理预设，但配置的子代理后端 "{provider}" 不支持独立预设，创建会在派生子代理前被拒绝',
    'list.basis.routeNotAllowed': '路由 {provider}/{model} 不在该目标已确认的允许集合内',
    'list.basis.stepOutside': '本次调用未携带已解析的步骤工具集（调用在模型步骤之外，或宿主未解析），无法判定目标在当前步骤的许可',
    'list.basis.stepExecutableUnavailable': '本组合的 tools 服务未提供 executable(name, scope, toolSet)，无法判定目标在当前步骤的许可',
    'list.basis.stepCheckFailed': '当前步骤许可核对抛错：{reason}',
    'list.basis.stepConditionFalse': '目标在当前模型步骤的条件不满足，本步骤内不可选择',
    'render.list.providersHeader': '子代理 LLM 供应商（第 {page} 页，共 {total} 个{partialNote}）：',
    'render.list.modelsHeader': '{provider} 的模型（第 {page} 页，共 {total} 个{partialNote}）：',
    // 同 en 档注释：供应商内搜索的可见正文必须回显搜索条件（需求 §2.3.4）。
    'render.list.modelsQueryHeader': '{provider} 中匹配 "{query}" 的模型（第 {page} 页，共 {total} 个{partialNote}）：',
    'render.list.searchHeader': '匹配 "{query}" 的路由（第 {page} 页，共 {total} 个{partialNote}）：',
    'render.list.detailHeader': '模型 {provider}/{model}：',
    'render.list.providerLine': '供应商 {provider}——{name}',
    'render.list.modelLine': '模型 {provider}/{model}——{name}',
    // 供应商浏览的数量段（需求 §2.3.4：确认目标策略后标允许模型数，未确认标目录已知数）。
    'render.list.countAllowed': '{count} 个允许模型',
    'render.list.countCatalog': '目录已知 {count} 个模型',
    'render.list.countUnknown': '模型数未知（列举失败）',
    'render.list.unlistedProvider': '（供应商 "{provider}" 不在当前目录中；这里没有它的已列模型）',
    'render.list.unlistedProviderAllowed': '（供应商 "{provider}" 不在当前目录中；以下条目来自已确认的允许名单）',
    'render.list.unlistedProviderNoMatch': '（供应商 "{provider}" 不在当前目录中；它的允许名单路由均在，但没有匹配 "{query}" 的条目）',
    'render.list.allowedListMark': '（来自允许名单）',
    'render.list.notInAllowList': '（不在允许名单）',
    'render.list.readFailed': '（以下供应商的列举失败：{failed}；这是读取失败，不是空目录——请重试同一查询，或逐个供应商查询）',
    'render.list.emptyProviders': '（没有已注册的 LLM 供应商）',
    'render.list.emptyModels': '（{provider} 没有已列出的模型）',
    'render.list.noMatches': '（没有匹配 "{query}" 的结果）',
    'render.list.effortsHeader': '推理强度：',
    'render.list.effortLine': '强度 {id}{defaultMark}——{name}',
    'render.list.defaultEffort': '（默认）',
    'render.list.noEfforts': '（没有已列出的推理强度）',
    'render.list.pageFooter': ' ｜ 第 {page}／{lastPage} 页，共 {total} 条{partialNote}{nextHint}',
    'render.list.nextHint': ' ｜ 下一页：用参数 {next} 续查',
    'render.list.beyondEnd': '第 {page} 页已越过末页（{lastPage}），这里没有条目。当前筛选条件共匹配 {total} 条——请重新查询继续。',
    'render.list.applicability': '\n目标 {target}：{verdict}——{basis}。',
    'render.list.example': ' {target} 的参数示例：{example}',
    'render.list.partialNote': '——不完整：{failed} 个供应商的列举失败',
    'error.list.llmUnavailable': 'async_list_subagent_models：本组合没有 llm 服务，目录无法读取；未查询也未改动任何内容',
    'error.list.modelNeedsProvider': 'async_list_subagent_models：model 需要 provider',
    'error.list.providerEmpty': 'async_list_subagent_models：provider 必须非空',
    'error.list.modelEmpty': 'async_list_subagent_models：model 必须非空',
    'error.list.pageSize': 'async_list_subagent_models：page_size 须为 1-100 的整数（默认 20）',
    'error.list.page': 'async_list_subagent_models：page 须为正整数',
    'error.list.versionRequired': 'async_list_subagent_models：第 {page} 页需要上一页响应返回的版本令牌；请按当前筛选条件从第 1 页重新查询',
    'error.list.versionStale': 'async_list_subagent_models：上一页之后结果版本已变化（策略或目录更新）；两页不能拼接——请按相同筛选条件从第 1 页重新查询',
    'error.list.queryDetailConflict': 'async_list_subagent_models：非空搜索词不能与准确模型详情（provider+model）同时请求；去掉搜索词查详情，或去掉 provider+model 做搜索',
    'error.list.targetEmpty': 'async_list_subagent_models：target_tool 必须是非空字符串',
    'error.list.providersFailed': 'async_list_subagent_models：读取供应商列表失败：{reason}',
    'list.reason.systemPromptUnavailable': '本组合没有 systemPrompt 服务',
    'list.reason.toolsGetUnavailable': '本组合的 tools 服务未提供 get(name, scope)',
    'list.reason.schemasGetMismatch': 'schemas 枚举可见而 tools.get 查无',
    'error.list.detailUnsupported': 'async_list_subagent_models：模型目录报告 {provider}/{model} 不存在或不受支持',
    'error.list.detailFailed': 'async_list_subagent_models：读取模型 {provider}/{model} 详情失败：{reason}',

    // ── c 防线常驻纪律段（需求 §6.3，宿主侧 systemPrompt 注入） ───────────
    // zh 档等义译文；平台两态的取舍见 en 档同键注释（DOC-SHELL-01）。
    'discipline.block': ON_WINDOWS
      ? '本部署执行纪律（受限沙箱下的 pwsh）：\n1. 捕获形命令可能静默死。带捕获形（2>&1、$(...)、变量赋值或输出重定向 >）的命令在受限沙箱下可能在进程创建层被杀：什么都没执行、捕获结果为空；已执行的命令也可能因重定向吞掉全部输出而留下空捕获。空输出本身不证明任何一种解释。核实次序：先查 [exit code] 标记、$LASTEXITCODE 与预期副作用（退出码 0＝合法空输出的可能形态之一，按该命令预期产出判断；预期输出缺失时继续核实）；再用一条独立、无副作用、不带捕获形的探针命令核实执行通道。是否重跑原命令取决于核实结果、可重复性与本次授权三条件——重跑原命令本身不是通道核实；确需保留捕获形重跑时用 sandbox_permissions。\n2. 部分部署的本机杀毒软件会在进程创建层击杀隐藏执行的 PowerShell（按命令行文本命中独立的 -W/-w 开关或 -WindowStyle Hidden）。命中这一确切形态——退出码 4294967295 且无其他输出——时，整个 pwsh 在任何语句运行前就死掉了；提权无用。应改写命令（-Width、或经变量传值）。'
      : '本部署执行纪律（受限沙箱下的 shell）：\n1. 捕获形命令可能静默死。带捕获形（2>&1、$(...)、变量赋值或输出重定向 >）的命令在受限沙箱下可能在进程创建层被杀：什么都没执行、捕获结果为空；已执行的命令也可能因重定向吞掉全部输出而留下空捕获。空输出本身不证明任何一种解释。核实次序：先查 [exit code] 标记与预期副作用（退出码 0＝合法空输出的可能形态之一，按该命令预期产出判断；预期输出缺失时继续核实）；再用一条独立、无副作用、不带捕获形的探针命令核实执行通道。是否重跑原命令取决于核实结果、可重复性与本次授权三条件——重跑原命令本身不是通道核实；确需保留捕获形重跑时用 sandbox_permissions。',

    // ── 预设执行纪律段（需求 §5.3/§9.1 ASK-01，宿主半边注册的 systemPrompt
    // section 运行时注入；agentLang 管语言档、按目标会话实际预设选变体，设计
    // §3.6）。zh 档与 en 档语义、约束相同（等义译文）；两变体差异同 en 档。
    'discipline.preset.dsh-async': '本部署异步执行命令。`async_run` 的命令超出首次等待预算时返回 job_id 而不阻塞：此时先做别的事——作业结算时结果正文直接交付（附在进行中的 async_wait 返回里，或作为一条完成消息到达），不要空等、也不要重跑同一条命令。需要后台子代理的结果时用 async_wait（有界、用户插话会打断等待），不要轮询。async_wait 仅在存在可等待工作时挂起；当前阶段完成、只等后续派工或转交材料时，报告并结束回合——后续消息会自行到达。绝不能把返回的 job_id 当作失败。\n委托规则（硬性规则，不是建议）：\n1) 委托一律在后台。async_agent 是本预设唯一的委托入口（它没有前台模式）；宿主的 subagent / subagent_fork 工具在本预设已禁用。前台委托会挡住整批工具调用——绝不要传 run_in_background: false。\n2) 需要子代理的结果时，用 async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) 有界等待。不要循环轮询；不要为查看进度重新委托；最终回答会作为独立消息到达。不为保持活跃而重复发起等待或创建无实际任务的睡眠作业；阶段完成即报告并结束回合。\n提问规则（硬性规则，不是建议）：\n1) 提问及其选项不使用指代执行者、授权者或归属对象的人称代词；改用明确、可区分的角色名称。\n2) 涉及角色的选项要写清角色与动作。\n3) 选择之后，对角色的指向与所选角色名称保持一致。',
    'discipline.preset.dsh-async-create': '本部署异步执行命令。`async_run` 的命令超出首次等待预算时返回 job_id 而不阻塞：此时先做别的事——作业结算时结果正文直接交付（附在进行中的 async_wait 返回里，或作为一条完成消息到达），不要空等、也不要重跑同一条命令。需要后台子代理的结果时用 async_wait（有界、用户插话会打断等待），不要轮询。async_wait 仅在存在可等待工作时挂起；当前阶段完成、只等后续派工或转交材料时，报告并结束回合——后续消息会自行到达。绝不能把返回的 job_id 当作失败。\n委托规则（硬性规则，不是建议）：\n1) 委托一律在后台。async_agent 是本预设唯一的委托入口——它没有前台模式。subagent / subagent_fork 在本预设已禁用，不要调用。\n2) 需要子代理的结果时，用 async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) 有界等待。不要循环轮询；不要为查看进度重新委托；最终回答会作为独立消息到达。不为保持活跃而重复发起等待或创建无实际任务的睡眠作业；阶段完成即报告并结束回合。\n提问规则（硬性规则，不是建议）：\n1) 提问及其选项不使用指代执行者、授权者或归属对象的人称代词；改用明确、可区分的角色名称。\n2) 涉及角色的选项要写清角色与动作。\n3) 选择之后，对角色的指向与所选角色名称保持一致。',
    // 通用纪律变体（需求 9.4.1，zh 档等义译文；不真实声明的排除口径见 en 档注释）。
    'discipline.preset.generic': '经 async_run 启动的命令按异步方式执行：超出首次等待预算时返回 job_id 而不阻塞——此时先做别的事，作业结算时结果正文直接交付（附在进行中的 async_wait 返回里，或作为一条完成消息到达），不要空等、也不要重跑同一条命令。需要后台子代理的结果时用 async_wait（有界、用户插话会打断等待），不要轮询。async_wait 仅在存在可等待工作时挂起；当前阶段完成、只等后续派工或转交材料时，报告并结束回合——后续消息会自行到达。绝不能把返回的 job_id 当作失败。\n委托规则（硬性规则，不是建议）：\n1) 委托一律经 async_agent 在后台创建并立即返回，不以前台方式阻塞等待委托结果，也不传 run_in_background: false。\n2) 需要子代理的结果时，用 async_wait(targets=[{kind:"agent", id:"..."}], wait_ms=...) 有界等待。不要循环轮询；不要为查看进度重新委托；最终回答会作为独立消息到达。不为保持活跃而重复发起等待或创建无实际任务的睡眠作业；阶段完成即报告并结束回合。\n提问规则（硬性规则，不是建议）：\n1) 提问及其选项不使用指代执行者、授权者或归属对象的人称代词；改用明确、可区分的角色名称。\n2) 涉及角色的选项要写清角色与动作。\n3) 选择之后，对角色的指向与所选角色名称保持一致。',

    // tool:jobs 遮蔽段收集句（zh 档整句翻译：收集句是改写单元，zh 不拼英文尾巴；
    // 英文前缀由组装层拼接，见 lib/jobs-shadow.js）。
    'discipline.jobsCollect': '给出最终回答前，只用 async_wait（wait_ms=0 立即返回现有就绪结果）领取尚未交付的内容——因批次预算延后的结果、截断结果省略的中段、值得重试的读取失败、或送达未能确认的已结算作业；已交付的正文不会重复出现，不必再次领取。不再需要的工作用 job_kill 终止。',

    // ── 提问接管（需求 §4.1/§4.4：超时合成与迟到注入的模型侧文案） ─────
    // 迟到注入是通知形（followup + 自声明 kind）：正文自含完整题目内容（用户决定）——压缩或长对话后模型不依赖对原工具调用的记忆即可行动。
    'ask.timeoutCustom': '用户暂未作答（等待 {seconds} 秒超时）：请按你的最佳判断继续。必要决定未获答复不构成许可——不要把本次超时当作用户同意，也不要代替用户作答；缺少必需决定时，说明受阻之处并在不依赖该决定的部分继续。用户稍后作答时，答案会以通知送达（超时记录在后续提问批次被接管时惰性清扫，只清超时已超过 24 小时的记录；在此之前仍可补答）。',
    'ask.windowSkip': '用户在等待窗口内选择跳过本题。',
    // 结算系统通知（设计 §4.1 状态载体；ASK-TRANSCRIPT-STATUS-01）：未答/不答的
    // 状态事实独立成通知，不写用户 custom——answers 只含真实作答项。逐题定性句
    // ＋题号＋题干，按批聚合一条；summary 是通知 source 的摘要串（模型可见）。
    // 定性句后紧跟一行边界句（ASK-TRANSCRIPT-STATUS-01 返修）：到期明写「不是用户
    // 选择不答」，两句都明写「不是许可」；首行保持不变，锚句不受影响。
    'ask.statusSkip': '［提问状态］用户在等待窗口内选择不答本题。\n这不是许可。\n问题 id：{qid}\n题干：{question}',
    'ask.statusTimeout': '［提问状态］等待窗口已结束，本题未获作答。\n这不是用户选择不答，也不是许可。\n问题 id：{qid}\n题干：{question}\n仍标为「可补答」时，可在原会话回答，答案会另行通知 Agent。下一批提问出现时，才会清除逾期超过 24 小时的记录。',
    'ask.statusSummary': '提问状态通知 × {count}',
    'ask.lateAnswer': '[迟到作答] 用户在超时后回答了挂起的问题。\n问题 id：{qid}\n题干：{question}\n选项（multiSelect={multiSelect}）：{options}\n作答：{answer}\n时延：提问后 {delay} 秒。',
    'ask.lateIgnore': '[迟到作答] 用户在超时后选择不答挂起的问题。\n问题 id：{qid}\n题干：{question}\n选项（multiSelect={multiSelect}）：{options}\n决定：不作答\n时延：提问后 {delay} 秒。',
    'ask.lateSummary': '问题 {qid} 的迟到作答：{answer}',
    'ask.lateIgnoreSummary': '问题 {qid} 的迟到跳过',
    'ask.lateCustomAnswer': '自定义回答：{custom}',
    // 作答拒绝（需求 §4.2.4：非法作答可见拒绝）——RPC 错误回执的原因文案。
    'ask.answerRejectedError': '[async-tools] 作答被拒：{reason}',
    'ask.rejectUnknownOption': '所选答案不在本题选项内',
    'ask.rejectSingleMultiple': '单选题只能选择一项答案',
    'ask.rejectBlankCustom': '自定义回答已选中但内容为空',
    'ask.rejectSingleBoth': '单选题在预设选项与自定义回答中只能选一项',
    'ask.rejectNothing': '未选择任何答案：请选择一项选项或填写自定义回答',
    // 接单入口拒绝（接管之前，载荷不成立；ask-takeover 的 take 接单校验）：
    // questions 形状防御与选项联合唯一性（ASK-DUPLICATE-01：同标签且说明相同、
    // 或同标签且均无说明 → 拒绝整次载荷并指明重复项；
    // 同标签异说明放行——design §4.4「以 description 区分」条款保留）。
    'ask.rejectQuestionsShape': '批次在接管前被拒绝：questions 必须是数组（宿主契约）；未接管任何批次',
    'ask.rejectDuplicateOptionLabels': '批次在接管前被拒绝：题目 {qid} 的选项重复（{labels}）；同一题内不得有标签与说明都相同（或都无说明）的选项，请修改后重新提问',
    'wait.lateArrived': '迟到作答已到（{summary}）；通知将在下一领取点进入你的上下文。本次等待没有终止目标的工作。',
    'wait.wokeByMessage': '一条可处理消息已到（{summary}）；它将在下一领取点进入你的上下文。本次等待没有终止目标的工作。',
    'wait.targetMessage': '目标子代理发来一条消息（{summary}）；它将在下一领取点进入你的上下文。',
    'wait.agentResumed': '此前已确认停止的子代理 {agentId} 又在运行了。',
    'wait.readyWoke': '后台作业结果可交付；交付条目见下方。',
    'wait.budgetTargets': '等待预算到期（已等待 {waitedMs} ms），目标条件未满足；列出的目标全部证实为仍在执行（非终态，不受影响）。下方逐目标列出已证状态，可交付条目随附。再次等待前先重新判断：仍值得等待这些目标时才继续等待。',
    'wait.budgetTargetsMixed': '等待预算到期（已等待 {waitedMs} ms），目标条件未满足。列出的目标并非全部证实为仍在执行——{tally}。下方逐目标给出已证状态，未能证实的如实标注；可交付条目随附。再次等待前先重新判断：仍值得等待这些目标时才继续等待。',
    'wait.budgetTargetsNone': '等待预算到期（已等待 {waitedMs} ms），目标条件未满足；列出的目标没有一个被证实仍在执行——{tally}。下方逐目标给出已证状态，未能证实的如实标注；可交付条目随附。请重新判断下一步；不再等待已结束或不再运行的目标。',
    // 到期三档的分类计数串（§3.2.6 到期提示）：由代码从 provenTargets 行分类
    // 组合，至多 5 段；running＋stopping 归仍在执行（词表外状态保守同计，
    // 行内原词照显）。
    'wait.tally.executing': '{count} 个仍在执行',
    'wait.tally.finished': '{count} 个已结束',
    'wait.tally.stopped': '{count} 个不再运行',
    'wait.tally.notFound': '{count} 个查无',
    'wait.tally.unconfirmed': '{count} 个未证实',
    // 逐目标状态行（§3.2.6 render 镜像）：状态词沿用 provenTargets 现行词汇
    // 原词、两语同词；类别标签按语言档（作业／子代理）；unknown 行用专属键附
    // 行内限定（未知原因不依赖档位总述）。
    'wait.targetLine.job': '作业 {id}：{status}',
    'wait.targetLine.agent': '子代理 {id}：{status}',
    'wait.targetLine.jobUnknown': '作业 {id}：unknown（读取失败）',
    'wait.targetLine.agentUnknown': '子代理 {id}：unknown（读取失败）',
    // 超上限目标的汇总行（WAIT_TARGET_LINES_MAX=8 之后只保留计数）。
    'wait.targetsMore': '……另有 {count} 个目标（{tally}）',
    'wait.budgetNoTargets': '等待预算到期（已等待 {waitedMs} ms），无可处理消息。请重新判断下一步，不为保持活跃而重复发起等待。当前阶段已完成时，报告结果并结束回合——后续消息会自行到达。',
    // 无目标到期且最近一次资格检查带未证实读数的注记（§3.2.5 周期复查）：
    // 泛化口径（不点名单一来源，与 unconfirmedWork 同框）；计数单位为「项状态
    // 读取」——清单失败时受影响目标数未知，按读取失败项计量。
    'wait.budgetNoTargetsUnknown': '注：本次等待最近一次完成的资格检查中，有 {count} 项状态读取无法确认或未完成（作业清单或子代理状态），该工作是否仍在运行未确认。',
    'wait.noWork': '无需等待：没有正在运行的作业或子代理需要在此会话处理。当前工作做完就报告并结束这一轮；不用为后续消息继续等。',
    'wait.unconfirmedWork': '没有开始等待：暂时查不到作业或子代理状态，可能是查询失败或超时。需要确认时可用 async_wait(wait_ms=0) 检查，不用重跑任务。',
    'wait.targetsSettled': '全部列出的子代理目标维持上次报告的停止态（此后无状态翻转；标识：{ids}），本次调用未挂起。目标再次启动后，下次等待会按变化交回。',
    'wait.unconfirmedTargets': '确认目标 {ids} 所需的清单在本次预算内没有应答，目标资格未证实，本次没有等待。请重新判断；可用 async_wait(wait_ms=0) 复查。',
    'wait.readyCollect': '等待入口已汇集就绪的作业结果并附在下方，无需挂起。',
    'wait.partialDelivered': '作业 {jobId} 此前交付了裁剪后的首尾，省略的中段约 {chars} 字符已随本批附带。',
    'wait.partialPending': '作业 {jobId} 此前交付了裁剪后的首尾，省略的中段约 {chars} 字符本次未随附、仍未交付；可用 async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0) 领取。',
    'wait.zeroWaitTargets': '零等待只做即时检查：目标条件暂未满足。下方逐目标列出当前已证状态（未能证实的如实标注）与当前增量。',
    'wait.alreadyDelivered': '作业 {jobId} 已完成，其结果先前已交付（此前的某次等待返回，或完成消息——也可能正随本输入的完成消息送达）；结果不重复出现。上方输出为空是这个原因，不是作业没有产出。',
    // 恢复份额标记行（同 en 档注释）：重发正文的首行——与首次交付可区分。
    'delivery.recoveryMarker': '[作业 {jobId} 恢复副本] 重发未经确认的输出——可能重复：无法排除原内容已随原载体到达',
    // 恢复位置说明行（同 en 档注释）：份额序、本批字符区间、是否还有后续。
    'delivery.recoveryPosition': '[份额 {index}：字符 {from}–{to}；{state}]',
    'delivery.recoveryMore': '本份额仍有后续字符，再次零等待点名继续领取',
    'delivery.recoveryDone': '本份额已交齐',
    // 流取尽、待回合收尾定案的重复恢复请求（同 en 档注释）：状态说明，不带正文。
    'wait.recoveryAwaitingConfirm': '作业 {jobId} 的恢复份额已在本回合重发、待回合收尾确认；若未随本回合到达，回合结束后再次零等待点名领取。',
    // 恢复出口第 3 档注记（同 en 档注释）：份额过期/不可用——如实说明＋终态
    // 事实＋丢失份额序号。
    'wait.recoveryExpired': '作业 {jobId} 此前已交付但送达未经确认，恢复份额已过期或不可用；仅附已知终态事实，正文无法重发。',
    // SOL-RC-02（份额聚合确认）：同 en 档注释——部分确认、其余份额缺失的
    // 第 3 档变体说明。
    'wait.recoveryPartialConfirmed': '作业 {jobId} 此前已有部分份额确认送达，但其余未经确认的恢复份额已过期或不再保留；已确认部分不再重发，缺失份额逐条列出。',
    'wait.recoveryPortionsLost': '该作业的份额 {ords} 未经确认送达且已不再保留。',
    // 运行中份额过期的缺失说明（同 en 档注释）：与终态交付事实解耦的如实说明。
    'wait.recoveryRunningLost': '作业 {jobId} 仍在运行，但其先前装配的恢复份额在送达确认前过期、不再保留；缺失份额序号在下方逐条列出，后续输出仍照常交付。',
    // 留存行续取计数行（同 en 档注释）。
    'delivery.spillOverflow': '留存路径分批列出：本批 {listed}／共 {total} 条；点名该作业零等待续取余下 {count} 条：async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0)。',
    'delivery.detailOverflow': '（另有 {count} 行诊断说明未随本批显示；已到批次说明预算）',
    'wait.zeroWaitNoTargets': '零等待只做即时检查：当前无可处理消息。',
    // 周期复查交回（同 en 档注释）：与入口检查的 wait.noWork 分键。
    'wait.workConcluded': '挂起期间可等待工作已全部结束（本主体已没有运行中的后台作业，运行中的子代理也不再被观察到在运行），本次等待提前交回、未耗尽预算。可交付条目见下方。后续消息会自行开启新回合——当前阶段完成即报告并结束回合。',
    // 结算复核的入口现读档（同 en 档注释）：按 changed 交回、不作停止断言。
    'wait.settleNoticeArrived': '目标子代理的结算通知已经到达，但静止尚未证实（注册表仍观察到运行或读取失败）；按变化交回、不作停止断言。最终回答仍作为独立消息到达。',
    // 结算复核的出口附注（同 en 档注释）：返回时待确认标记仍在（静止未证实）。
    'wait.settleNoticePending': '等待期间收到子代理 {ids} 的结算通知，但至本次返回其静止仍未证实（注册表仍观察到运行或读取失败）；未对其作出停止断言。',

    // ── async_wait 主描述 ────────────────────────────────────────────
    'tool.wait.p1': '以一份有界预算等待。不指定目标时，先汇集已就绪的作业结果并直接附在返回里；仅当确认存在可等待工作（自己的运行中后台作业或运行中子代理）时才挂起等待——没有可等待工作时立即返回，不等待未来消息。挂起后，任何发给你的可处理消息到达、或后台作业结果可交付时结束等待（结果正文直接附在返回里，不需要再调用领取）。 ',
    'tool.wait.p2': '指定目标时：任一目标作业进入终态（输出附在返回里）、任一目标子代理产生变化通知、或用户插话到达时结束等待；非目标通知不会提前结束等待。等待子代理表示等待它的变化——它的最终回答仍会作为独立消息到达。 ',
    'tool.wait.p3': '等待期间，用户**插话**（进入你的下一次输入）会立即以 status:"interrupted" 返回——后台工作不受影响、继续运行；**排队**消息（本轮结束后才送达）不会打断等待。 ',
    'tool.wait.p4': 'wait_ms=0 只做一次即时检查、不等待，且受单一短检查窗口约束：窗口内未完成的查询按「未确认」交回受影响目标，而不是阻塞本次调用。预算到期时返回各目标当前状态；再次等待前先重新判断。当前阶段已完成时，报告结果并结束回合——后续消息会自行到达。零等待显式点名一个已交付的作业同时是恢复出口：送达未经确认的输出副本会重发（带恢复副本标记行），已确认的只返回状态行。 ',

    // ── async_wait 参数说明 ──────────────────────────────────────────
    'param.wait.wait_ms': '必填，本次等待预算（毫秒，{minWaitMs}-{maxWaitMs}）；0 表示不等待、只做即时检查。',
    'param.wait.targets': '可选等待目标；省略（或传 []）表示先汇集就绪结果、再等待任何可处理消息——无可等待工作时立即返回。',
    'param.wait.targets.kind': '"job" 或 "agent"。',
    'param.wait.targets.id': '作业编号（来自 async_run / async_workflow / job_list）或子代理编号（list_agents 可见）。',
    // 扁平形态（rc.2+）的 id 说明分档（设计 §7.4.4）：本宿主 list_agents 显示
    // 名称/树路径而非编号；等待目标仍填 async_agent 回执的稳定 agent_id。
    'param.wait.targets.idFlat': '作业编号（来自 async_run / async_workflow / job_list）或 async_agent 回执里的 agent_id（本宿主的 list_agents 显示名称／路径而非编号；单 token id 仍可作 send_message／interrupt_agent 的地址，async_wait 则用 agent_id）。',

    // ── 交付账本文案（完成消息与批次说明）─────────────────────────────
    // 延后说明三键按 §2.6「共同输入的预算记账」注明领取时机（同 en 档注释）：
    // 时机句＝「在下一次模型输入内按剩余额度交付」（下一次组稿把输入代重置为
    // 未领取尾部——已注入未领取的完成消息继续占用额度，可能再顺延一次），不写
    // 回合结束自动跟随或自动补投——延后内容仍需一次 async_wait 领取。内嵌定向
    // 示例的键在长 id 下由渲染点分档降级（.noTarget／.minimal，键为纯模板）。
    'delivery.deferred': '另有 {count} 份结果因批次预算延后；可调用 async_wait(targets=[...], wait_ms=0) 领取。本输入额度耗尽时仍延后的部分，在下一次模型输入内按剩余额度交付（已注入未领取的完成消息继续占用额度，可能再顺延一次）。',
    'delivery.readFailed': '[读取失败] 作业 {jobId} 的输出此刻没能从注册表读出；这不代表结果为空。请重试 async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=...) 取回。',
    'delivery.deferredNotice': '作业 {jobId} 已结算；其结果没有排进当前交付批次。下一次模型输入内按剩余额度交付（已注入未领取的完成消息继续占用额度，可能再顺延一次）：调用 async_wait(targets=[{kind:"job", id:"{jobIdEsc}"}], wait_ms=0)。',
    // 长说明键（WAIT-NOTE-ID-01，同 en 档注释）：定向示例因长 id 超过单行说明
    // 上限时的降级档——出路不带 targets（行内作业标识承担点名）。
    'delivery.deferredNotice.noTarget': '作业 {jobId} 已结算；其结果没有排进当前交付批次。下一次模型输入内按剩余额度交付，可调用 async_wait(wait_ms=0)（不带 targets）领取。',
    'delivery.readFailed.noTarget': '[读取失败] 作业 {jobId} 的输出此刻没能从注册表读出；这不代表结果为空。点名该作业重试 async_wait(wait_ms=...)，或从 job_list 取完整编号后定向重试。',
    'delivery.spillOverflow.noTarget': '留存路径分批列出：本批 {listed}／共 {total} 条；点名该作业零等待续取余下条目，或从 job_list 取完整编号后点名续取。',
    // 末档（同上）：noTarget 仍超限（id 更长）时使用——不内嵌作业标识。
    'delivery.readFailed.minimal': '[读取失败]：某作业输出此刻未能读出（不代表结果为空）；job_list 可见完整编号——按编号定向 async_wait 重试。',
    'delivery.spillOverflow.minimal': '留存路径分批列出；job_list 可见该作业完整编号——按编号定向 async_wait(wait_ms=0) 续取余下条目。',
    // 聚合摘要（REL-NOTES-01）：逐条配额用尽后的延后作业合并为一条计数摘要；恢复
    // 动作不带 targets——一并领取就绪内容（对读取失败条目返回状态行与重试出路、
    // 不重读正文；定向零等待才触发重试读取）；deferredNotice 超长 id 的第三档
    // 复用本键（{count:1} 插值）。
    'delivery.deferredAggregate': '另有 {count} 个已结算作业的结果同样延后（逐条说明已到批次说明预算）；可调用 async_wait(wait_ms=0)（不带 targets）一并领取全部就绪结果；仍延后的部分在下一次模型输入内按剩余额度交付（可能再顺延一次）。',
    // §2.3 正文去向结论（同 en 档注释）：三档如实说明，绝不写成「完成且输出为空」。
    'delivery.body_arrived': '作业 {jobId}：最终正文已随宿主完成通知进入对话；此处不重复正文。',
    'delivery.body_held': '作业 {jobId}：正文留存宿主通知层（结算预读已消费）；本预设内恢复通道未取得留存副本（可能已被他处消费或随实例重载丢失），正文无法再经本预设读取。',
    'delivery.body_held_native': '作业 {jobId}：正文留存宿主通知层（结算预读已消费）；本组合未隐藏原生 job_output 入口——经 job_output 读取（本包不代读、不撤其通知）。',
    'delivery.body_unknown': '作业 {jobId}：正文去向无法确认（宿主通知层可能在结算时消费）；本预设内恢复通道未取得留存副本，正文无法再经本预设读取。',
    'delivery.body_unknown_native': '作业 {jobId}：正文去向无法确认（宿主通知层可能在结算时消费）；组合暴露原生 job_output 入口时经其读取。',
    'delivery.completionItem': '后台作业 {jobId} 已结算：{status}（{chars} 字符）。',
    // 运行中增量条目（同 en 档注释）：与终态状态行分键，避免「已结算：运行中」的自相矛盾。
    'delivery.completionItemRunning': '后台作业 {jobId} 仍在运行；当前增量（{chars} 字符）。',
    // 完成消息折叠标题（同 en 档注释；需求 5.7.10 表逐字）：单个结果点名作业，
    // 多份只数实际呈现的结果；仅延后提醒＝待领取，其余＝更新。
    'delivery.completionSummary.one': '作业结果：{jobId}',
    'delivery.completionSummary.many': '{count} 份作业结果',
    'delivery.completionSummary.pending': '作业结果待领取',
    'delivery.completionSummary.update': '作业结果更新',
    'delivery.lossy': '[更早的输出因缓冲上限被丢弃]',
    // lossy 找回说明（同 en 档注释）：丢弃标记恒附；留存位置由 delivery.spill
    // 行单独携带，无论是否 lossy 都随批交付。
    'delivery.lossyUnrecoverable': '[更早的输出因缓冲上限被丢弃；宿主未报告留存位置，本包没有已知的找回途径]',
    'delivery.spill': '宿主报告的留存位置：{path}',
    // ECHO-WORKFLOW-01（同 en 档注释）：批次条目附上的命令／工作流脚本原文。
    'delivery.echoLabel.command': '命令原文：',
    'delivery.echoLabel.script': '脚本原文：',
    'delivery.echoTruncated': '[原文已截断：省略 {omitted} 字符]',
    'delivery.echoSkipped': '[原文未附：本批结果字符预算已用尽]',
    'wake.noSummaryFallback': '子代理转达消息（未附摘要）',
    // 带来源身份的回退文案（同 en 档注释）。
    'wake.noSummaryFrom': '来自子代理 {sender} 的转达消息（未附摘要）',
    // 降级警示段（需求 §5.1 模型可见侧）：前导 \n\n 自带；{detail} 是自检失败原文（数据，不翻译）。
    // 回退来源两态并列（同 en 档注释）：启动失败＝出厂默认值，运行中失败＝上一合法值。
    'desc.degraded': '\n\n[async-tools] 生效配置自检失败（{detail}）；设置改正前，上文数字均为回退值（启动时回退出厂默认值，运行中保留上一合法值），设置页改动不生效。在设置页改正并保存后，本警示自动消失。',
    'via.noResident': '该子代理已不在代理注册表驻留（不再被观察到在运行）。',
    'ask.lateReminder': '[提醒] 迟到作答通知待领取，将在本回合进入你的上下文。',
    'ask.lateReminderSummary': '迟到作答领取提醒',
    // 仅状态通知滞留时的补醒（P2·71e656ec，zh 档）：中性、按实际种类。
    'ask.statusReminder': '[提醒] 提问状态通知待领取，已在你收件箱中；将在下一次领取时进入你的上下文。',

    // ── Token 优化可选纪律原文（zh 档；行序与键集与 en 档一致，值逐字取
    // 需求 5.7.13 表「中文注入原文」／「设置标签」列，含行内代码标记）。
    'token.guidance.reassessEffort': '优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。',
    'token.guidance.reassessEffort.label': '重新安排投入',
    'token.guidance.checkKeyFact': '下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。',
    'token.guidance.checkKeyFact.label': '先查关键事实',
    'token.guidance.deliverableFirst': '先做出满足交付条件的最小可用版本，再按实际收益完善。',
    'token.guidance.deliverableFirst.label': '先完成可交付版本',
    'token.guidance.verifyBeforeDelivery': '交付前围绕验收条件集中检查，并说明验证结果。',
    'token.guidance.verifyBeforeDelivery.label': '集中验证',
    'token.guidance.reuseVerification': '复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。',
    'token.guidance.reuseVerification.label': '复用验证结果',
    'token.guidance.inspectFiles': '用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。',
    'token.guidance.inspectFiles.label': '用专用工具查看文件',
    'token.guidance.groupIndependent': '把同一工作步骤中彼此独立的调用合在一起。',
    'token.guidance.groupIndependent.label': '合并独立调用',
    'token.guidance.focusLongResults': '结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。',
    'token.guidance.focusLongResults.label': '筛选长结果',
    'token.guidance.groupPtc': '在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。',
    'token.guidance.groupPtc.label': '合并 PTC 调用',
    'token.guidance.reuseMaterial': '已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。',
    'token.guidance.reuseMaterial.label': '复用已读内容',
    'token.guidance.recordEvidence': '记录后续步骤会用到的事实和证据位置。',
    'token.guidance.recordEvidence.label': '记录后续要用的证据',
    'token.guidance.targetedEdits': '修改已有文件时，用 `edit` 更新需要变动的部分。',
    'token.guidance.targetedEdits.label': '定点修改',
    'token.guidance.replyLanguage': '用用户要求的语言回复。',
    'token.guidance.replyLanguage.label': '按用户要求选择回复语言',
    'token.guidance.stayInScope': '围绕用户指定的目标和范围取材、推进。',
    'token.guidance.stayInScope.label': '围绕任务范围推进',
    'token.guidance.delegateClearly': '委派时，明确子代理的任务和交付物。',
    'token.guidance.delegateClearly.label': '明确委派任务',
    'token.guidance.tryDifferentApproach': '当前方法反复失败时，换一种方法尝试。',
    'token.guidance.tryDifferentApproach.label': '换一种方法',

    // ── 目标继续 async_goal（需求 3.5/5.7.4，设计 §3.7/§8.3）——与 en 档
    // 同一块，键集两档完全相等（check-model-text 静态层判据）。──
    'goal.tool.description': '继续本会话当前已暂停的目标；状态、ID 与修订先用宿主 get_goal 读取，成功仅以宿主确认的写入为准。',
    'goal.tool.expected': '目标期待值 {id,revision}，按最近一次 get_goal 读取结果填写。',
    'goal.tool.unavailable': '目标继续已关闭；本定义仅为宿主无法撤下时保留的占位，不提供继续操作。',
    'goal.guidance.scope': '本会话开启目标继续后，可在原会话当前的活动回合内继续已暂停的目标，包括定时提醒或后台结果开启的回合；消息来源保持真实。',
    'goal.guidance.conditions': '只有当前状态为已暂停的目标可以继续，不分暂停来源与原因；继续时保留同一目标与已用轮次。仍为活动状态、已受阻、已完成或轮次已用尽的目标不能继续。写入未确认时不自动重试，也不改调原生工具。',
    'goal.error.authorizationUnknown': '无法确认目标继续授权当前有效；本次不执行继续。',
    'goal.error.disabled': '目标继续开关当前为关闭；不提供继续操作。',
    'goal.error.ineligible': '无法继续目标：本会话未证实具备宿主目标功能资格，或本次调用不是直接工具调用；不提供继续操作。',
    'goal.error.stale': '目标期待值已过期（目标或修订已变化）；重新读取后再试，不自动换用新修订。',
    'goal.error.notResumable': '目标当前不可经本工具继续：仍为活动状态（即使已停止自动续轮）、已受阻、已完成或轮次已用尽。',
    'goal.error.newTurnRequired': '本次调用不属于原会话同一个活动回合；未继续目标。',
    'goal.error.unavailable': '宿主目标服务当前不可用；目标未变更。',
    'goal.error.unconfirmed': '目标写入结果未确认；以 get_goal 核实当前状态，不自动重试。',
    'goal.error.argsNotObject': '参数必须是一个对象',
    'goal.error.argsKeysInvalid': '参数只能包含 expected，实际为 [{keys}]',
    'goal.error.expectedNotObject': 'expected 必须是一个对象',
    'goal.error.expectedKeysInvalid': 'expected 只能包含 id 和 revision，实际为 [{keys}]',
    'goal.error.expectedIdInvalid': 'expected.id 必须是非空字符串，且首尾不含空白字符',
    'goal.error.expectedRevisionInvalid': 'expected.revision 必须是正的安全整数'
  }
};

/**
 * 拥有**专用**纪律变体（`discipline.preset.<预设 id>`）的预设集合（需求 9.4：
 * 名单内其余预设用 `discipline.preset.generic` 通用变体）。
 *
 * 导出判定集而不靠 `t()` 缺键回退：`t()` 缺键即抛（见下方），变体选择必须
 * 显式——绑定到自建预设的会话注入通用变体，不能因键缺席炸掉组稿。
 */
export const DISCIPLINE_PRESET_VARIANTS = new Set(['dsh-async', 'dsh-async-create']);

/**
 * Token 优化可选纪律的稳定 ID，**按注入顺序**（需求 §3.6.1：行序即注入顺序；
 * 表来源＝需求 5.7.13 的 16 行，设计 §3.8.1 适用条件表）。
 *
 * 该数组是三处消费的单一顺序来源：组稿注入的行序（`renderTokenGuidance`）、
 * `tokenPresetChoices.guidance` 的规范保存序（lib/config.js 的规范化与客户端
 * codec 同序互锚）以及设置页条目的呈现序。客户端引不到本文件（浏览器侧模块
 * 图限制），运行副本顺序由测试对账钉住相等。
 */
export const TOKEN_GUIDANCE_IDS = Object.freeze([
  'reassessEffort',
  'checkKeyFact',
  'deliverableFirst',
  'verifyBeforeDelivery',
  'reuseVerification',
  'inspectFiles',
  'groupIndependent',
  'focusLongResults',
  'groupPtc',
  'reuseMaterial',
  'recordEvidence',
  'targetedEdits',
  'replyLanguage',
  'stayInScope',
  'delegateClearly',
  'tryDifferentApproach'
]);

/**
 * 适用条件依赖当步工具的纪律（设计 §3.8.1 适用条件表）：ID → 当步有效工具集
 * 必须**全部**包含的工具名。`inspectFiles` 要求 `glob`/`grep`/`read` 三者齐备；
 * `targetedEdits` 要求 `edit` 在场。真实空准入集（工具集在场但为空）时这些
 * 条目不适用，通用条目照常求值（需求 §3.6.1）。
 */
export const TOKEN_GUIDANCE_TOOL_REQS = Object.freeze({
  inspectFiles: Object.freeze(['glob', 'grep', 'read']),
  targetedEdits: Object.freeze(['edit'])
});

/**
 * Token 优化纪律注入的**通道 2（原生命中＋代内模块证据）**判据（需求 §3.6.1
 * 委派句的判据面，设计 §3 双通道；盲审 P3增量——名与模块**逐对对应**）：
 * `subagent`／`subagent_fork` 的证据模块是 `@deepseek-ai/dsh-tool-subagent`，
 * `workflow` 的证据模块是 `@deepseek-ai/dsh-tool-workflow`（均含子路径形态）；
 * 只有「当步准入名在场 **且 它自己的**证据模块在代内活跃行」才成立——单独
 * workflow 名搭配 tool-subagent 模块不成立。只看名字不发（遮蔽残留）、只看
 * 模块不发（当步未准入），两证齐备且同源才发。
 *
 * 残余（设计 §7 第 4 条，登记的良性方向）：近层同名遮蔽时两判据可能来自不同
 * 层而实际绑定入口与模块行不同源，句子仍发——方向良性：通用委派文案，不含
 * 工具名、不涉权限。通道异常（compositions 不可读）按不成立处理（失效安全
 * ＝不发），不冒充证据。
 *
 * @param {Iterable<string>|Set<string>} admittedNames - 当步有效准入名集合。
 * @param {object[]|null} compositions - `inspectCompositions` 读回的
 *   `[{id, modules: [{moduleName, …}]}]`；`null`＝读取失败或服务缺席。
 * @returns {boolean} 通道 2 是否成立。
 */
export function nativeDelegationEntry(admittedNames, compositions) {
  if (compositions === null || compositions === undefined || !Array.isArray(compositions)) return false;
  const admitted = admittedNames instanceof Set ? admittedNames : new Set(Array.isArray(admittedNames)
    ? admittedNames
    : [...(admittedNames ?? [])]);
  // 名 → 证据模块（逐对对应；「任一名 × 任一模块」的交叉会让 workflow 名吃
  // tool-subagent 的模块证据——盲审 P3 增量负例）。
  const PAIRS = [
    ['subagent', '@deepseek-ai/dsh-tool-subagent'],
    ['subagent_fork', '@deepseek-ai/dsh-tool-subagent'],
    ['workflow', '@deepseek-ai/dsh-tool-workflow']
  ];
  const wanted = PAIRS.filter(([name]) => admitted.has(name));
  if (wanted.length === 0) return false;
  return compositions.some((entry) => (Array.isArray(entry?.modules) ? entry.modules : []).some((row) => {
    const name = typeof row?.moduleName === 'string' ? row.moduleName : '';
    return wanted.some(([, prefix]) => name === prefix || name.startsWith(`${prefix}/`));
  }));
}

/**
 * 求值「纪律按当次请求求值」（需求 §3.6.1，设计 §3.8.1）。
 *
 * 互斥规则（表第 7/9 行）：PTC 专用合批句与通用合批句都选中且都适用 → 只发
 * PTC 句（省略 `groupIndependent`）；只选通用句且 PTC 适用 → 仍发通用句；
 * 两句都选中但 PTC 不适用（未确认是 PTC 模式）→ 只发通用句（`groupPtc` 的
 * 适用条件不满足，不参与互斥判定）。未知 ID（合法保存但不在表内）不注入。
 *
 * @param {Iterable<string>} selection - 该预设已保存的纪律 ID 集合。
 * @param {object} facts - 当次请求事实：`hasTool(name)` 查当步有效工具集
 *   （真实在场、允许为空）；`ptcConfirmed`＝PTC 两段证据齐备；`delegationEntry`
 *   ＝可确认的委派入口在场——双通道判据（设计 §3）：通道 1＝本包工具
 *   （`async_agent`／`async_workflow`）按登记对象同一性核对；通道 2＝
 *   原生命中（`subagent`／`subagent_fork`／`workflow`）＋代内模块证据
 *   （`nativeDelegationEntry`）。任一通道成立即发。
 * @returns {string[]} 适用且选中的 ID，按注入顺序。
 */
export function selectTokenGuidance(selection, facts) {
  const selected = new Set(selection ?? []);
  const hasTool = typeof facts?.hasTool === 'function' ? (name) => facts.hasTool(name) === true : () => false;
  const ptc = facts?.ptcConfirmed === true;
  const delegation = facts?.delegationEntry === true;
  const out = [];
  for (const id of TOKEN_GUIDANCE_IDS) {
    if (!selected.has(id)) continue;
    if (id === 'groupPtc') {
      if (!ptc) continue;
      out.push(id);
      continue;
    }
    if (id === 'groupIndependent') {
      // 两句都选且 PTC 句适用 → 只发 PTC 句（表第 7 行）。
      if (ptc && selected.has('groupPtc')) continue;
      out.push(id);
      continue;
    }
    const reqs = TOKEN_GUIDANCE_TOOL_REQS[id];
    if (reqs !== undefined) {
      if (!reqs.every((name) => hasTool(name))) continue;
      out.push(id);
      continue;
    }
    if (id === 'delegateClearly') {
      if (!delegation) continue;
      out.push(id);
      continue;
    }
    out.push(id);
  }
  return out;
}

/**
 * 把一组纪律 ID 排成规范序：表内 ID 按 `TOKEN_GUIDANCE_IDS` 顺序、表外 ID
 * （合法保存的未知项）按字典序随后。保存值与客户端 codec 共用该序（设计
 * §5.4.2 稳定规范序）。
 * @param {Iterable<string>} ids - 任意顺序的纪律 ID。
 * @returns {string[]} 规范序数组（去重）。
 */
export function canonicalTokenGuidanceIds(ids) {
  const set = new Set(ids ?? []);
  const known = TOKEN_GUIDANCE_IDS.filter((id) => set.has(id));
  const unknown = [...set].filter((id) => !TOKEN_GUIDANCE_IDS.includes(id)).sort();
  return [...known, ...unknown];
}

/**
 * 按注入顺序把已求值的纪律 ID 拼成一个提示段：每句单独一行（设计 §3.8.1），
 * 不加面向设置页的说明或额外模型指令。空数组返回空串（整段省略由调用方承担）。
 * @param {string} lang - 语言档（快照 `agentLang`）。
 * @param {string[]} ids - `selectTokenGuidance` 的求值结果。
 * @returns {string} 提示段正文。
 */
export function renderTokenGuidance(lang, ids) {
  return (ids ?? []).map((id) => t(lang, `token.guidance.${id}`)).join('\n');
}

/**
 * 取一句模型侧文案。
 *
 * - 未知 **key** 抛错：静默返回空串会让缺译看不见（需求 §5.3：遗漏翻译
 *   不能静默显示键名或另一语言）。
 * - 未知 **lang** 回退 `'en'`：语言字段缺省（如测试里的裸 Proxy 视图）时
 *   按默认档取文案，而不是炸掉整条构建链。
 * - `{name}` 占位按 `vars` 插值；不在 `vars` 里的占位按字面保留。
 *
 * @param {string} lang - 语言档（`config.agentLang`；未知名回退 'en'）。
 * @param {string} key - 点分键。
 * @param {object} [vars] - 占位值（数字按 String 插入）。
 * @returns {string} 文案。
 */
/**
 * 调用示例内嵌不透明标识的 JSON 字符串编码（WAIT-NOTE-ESCAPE-01）：宿主允许
 * 非空 jobKind 含引号、反斜杠，其参与生成的合法作业 ID 与子代理 ID 未编码
 * 直接置入双引号调用串会形成无效参数。仅用于 `id:"…"` 形态的调用示例占位
 * （`{jobIdEsc}`／`{agentIdEsc}`）；状态行等自然语言位置的 `{jobId}` 按宿主
 * 原文转述、不编码（与 job_list 同源可对照）。
 * @param {string} id - 作业或子代理标识（宿主不透明字符串）。
 * @returns {string} JSON 字符串去引号体内串（`"`→`\"`、`\`→`\\`、控制字符按 JSON）。
 */
export function escapeJobId(id) {
  return JSON.stringify(String(id ?? '')).slice(1, -1);
}

export function t(lang, key, vars) {
  const table = TEXT[LANGS.includes(lang) ? lang : 'en'];
  const text = table[key];
  if (typeof text !== 'string') {
    throw new Error(`[async-tools] missing text key ${JSON.stringify(key)} (lang ${JSON.stringify(lang)})`);
  }
  if (vars === undefined || vars === null) return text;
  // {jobIdEsc}／{agentIdEsc} 自动派生（WAIT-NOTE-ESCAPE-01）：携带 jobId／
  // agentId 的插值一律补编码形态——调用示例占位用它，不用该占位符的键不受影响。
  let withEsc = vars;
  if (typeof vars.jobId === 'string' && !Object.hasOwn(vars, 'jobIdEsc')) {
    withEsc = { ...withEsc, jobIdEsc: escapeJobId(vars.jobId) };
  }
  if (typeof vars.agentId === 'string' && !Object.hasOwn(vars, 'agentIdEsc')) {
    withEsc = { ...withEsc, agentIdEsc: escapeJobId(vars.agentId) };
  }
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (literal, name) => (
    Object.hasOwn(withEsc, name) ? String(withEsc[name]) : literal
  ));
}
