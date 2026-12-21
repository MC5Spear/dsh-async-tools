# User reference

[中文](<user-reference.md>) · [English home](<../README.en.md>)

This guide covers `0.2.14-alpha.1+dsh.0.3.0`. Try it in an isolated instance and read the [known issues (Chinese)](<issues.md>) before installing. Packages and settings for DSH 0.2.x cannot be reused as-is.

Find the task you need:

- [Installation and version checks](<#1-installation-identity-and-prerequisites>), [first task and settings](<#2-first-use-and-settings>).
- [Five-tool argument reference](<#3-tool-arguments-and-results-for-the-five-tools>), [wait states, continued output, and recovery](<#4-wait-states-and-direct-delivery>).
- [Discover a model, then create a child](<#5-model-catalogs-authorization-and-inheritance>), [answer questions and diagnose missing command results](<#6-question-takeover-and-silent-failures>).
- [Goal continuation](<#resume-a-paused-goal>), [Guidance and tools](<#guidance-and-tools>).
- [Custom presets and file configuration](<#7-advanced-composition>), [remove the plugin or report a problem](<#8-disable-recover-and-report-problems>).

## 1. Installation identity and prerequisites

The alpha branch for DSH 0.3.0 is `adapt/dsh-0.3.0-alpha`. The table lists which DSH versions can load this package. See [known issues (Chinese)](<issues.md>) for test coverage. Keep the archive, commit ID and SHA-256 digest to reinstall the same build. This line does not migrate old settings.

| Component | Current applicable version |
| --- | --- |
| Plugin version | `0.2.14-alpha.1+dsh.0.3.0` |
| DSH versions allowed by the manifest | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` |

The host is the DSH instance that loads the plugin. Use the same archive for all four versions. Other versions, including later RCs and the final `0.3.0` release, are not covered.

Node.js `^24.22.3 || >=26.13.1` is required, matching the `engines` requirements of this package and the target DSH; Node 25 is not included.

### Prerequisites for reusing host dependencies

The plugin reuses dependencies supplied by DSH. For example, it now uses the host’s copy of `@deepseek-ai/schemastery` instead of installing a separate copy. The manifest marks shared dependencies as optional peers to prevent the package manager from installing them automatically. Required components still need to be present at runtime. The plugin also depends directly on `zod` 4.6.6. It has no `preinstall`, `install`, `postinstall`, or `prepare` installation scripts of its own.

A profile is a DSH runtime configuration. Check the target profile and actual dependencies when installing. Other dependencies can require script approval even though this package has no install scripts.

Existing profiles can retain old dependency copies, lockfiles, or installation scripts from other plugins. Before changing those items, ask the instance administrator to check their purpose and source; upgrading this package does not clean the entire profile. Follow [installation script-approval troubleshooting](<#installation-script-approval-troubleshooting>) if a script prompt appears.

**For development or test instances, check the directory layout.** Keep a new instance’s `DSH_HOME` outside any source project also named `dsh-async-tools`. If `async-tools-host` is disabled at startup, enabling it later in the plugin manager may cause DSH to load source from a parent directory instead of the installed package. If a dependency is reported missing, check the source directory in the error first. If it points to a different copy, don’t install dependencies there. Keep the installation details and ask the instance administrator to verify the source. Check which copy of each component is running before using it.

### Usage limits and saving results

Linux command execution and one-time permission escalation have not been tested on a real machine. macOS and remote environments have not been verified either. Check the command permissions, waiting, and result delivery you need in an isolated session first. The [known issues (Chinese)](<issues.md>) give the checks completed on each DSH version.

Check the question and button labels before acting, especially with several questions in a batch. After a disconnect, check the previous action before continuing. See [Missing acknowledgement or failed submission](<#missing-acknowledgement-or-failed-submission>). Testing with physical touchscreens, Chinese input methods and screen readers is incomplete.

When a tool call is canceled, DSH can replace its return with a cancellation error, leaving the Agent without the result body already generated. This line is designed to offer [limited recovery copies](<#a-tool-result-may-not-have-arrived-request-a-recovery-copy>), but recovery at the instant of cancellation has not been verified on a real 0.3.0 host. Save important output promptly. If recovery fails, inspect the original UI records and any retained-output paths attached to the result; do not automatically repeat a task with side effects.

**Jobs from other plugins:** In presets that adopt this package’s wait-and-delivery combination, the plugin can deliver a result when the job finishes without an active wait, and a job that already finished does not resend text already in the conversation. This replacement scope has not been tested on 0.3.0; see the [known issues (Chinese)](<issues.md>).

An outcome without output does not mean the job produced nothing. Keep the `job_id` and notice, check the original conversation, and ask the instance administrator whether the source of the job kept a copy. Do not change sessions to get around job access rules or rerun a job with side effects just to recover its output.

### Install, pin a source, and check the version

If you already have the matching `.tgz` archive, skip to installation below. To build one, use the `adapt/dsh-0.3.0-alpha` branch of `https://github.com/MC5Spear/dsh-async-tools.git`. Neither the default branch nor the older `adapt/dsh-0.2.2-alpha` branch is for DSH 0.3.0.

```powershell
git clone --branch adapt/dsh-0.3.0-alpha --single-branch https://github.com/MC5Spear/dsh-async-tools.git
cd dsh-async-tools
git rev-parse HEAD
npm pkg get version
```

The branch moves. If the version differs from the one you need, find the matching commit in the branch history, run `git switch --detach <full commit ID>` and check the commit and version again. Run `npm pack --ignore-scripts` in the source directory and note the absolute path of the resulting `.tgz` archive. Keep the DSH runtime directory separate from the source tree.

In the isolated instance, open **Plugins** → **Add plugin** and enter the archive path. To use the command line instead, first confirm that both DSH and `DSH_HOME` point to the isolated instance, then substitute the actual path below. If unsure, use the isolated instance’s plugin page.

```powershell
dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the archive>"
```

Replace `web` if the instance uses a different profile. After installing through **Plugins** → **Add plugin**, the page shows the installation result, a way to view details, and **Enable now**. In the GUI, select **Enable now** to ask DSH to start the plugin. The CLI’s `add` command includes a new dependency in the composition on first install. Updating an existing dependency doesn’t re-enable a disabled package. Check the component states and open the installation details if startup fails. If prompted to allow install scripts, see [script-approval troubleshooting](<#installation-script-approval-troubleshooting>). If the host asks for a restart or reload, deal with active tasks and save the results you need first.

### Update the plugin on this line

These steps update a plugin installed from a local archive. They do not upgrade DSH. If you use `0.2.13-alpha.3`, update the plugin on your existing DSH `0.3.0-rc.1` or `0.3.0-rc.2` instance first. The old package does not allow `0.3.0-rc.3` or `0.3.0-rc.4`. Don’t bypass version checks to load it.

Obtain the new archive, keep the old one and its checksum, and back up the instance configuration. You can’t update a local archive directly from the marketplace.

1. Finish active tasks, save important results and question drafts, then stop the isolated instance. Keep the same DSH installation, `DSH_HOME` and profile. A fresh instance does not test an upgrade.
2. If the original profile isn’t `web`, replace `web` with its name before running the command. Substitute the new archive’s absolute path. Check both paths if DSH reports a change of source. If it fails, review the installation details rather than clearing settings.

   ```powershell
   dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the new archive>"
   ```

3. Start the same instance as before. Check the source, version, presets, custom values and switches. If async workflows were disabled, check that the tool is still absent on the next step of that preset and that other tools work. If goal continuation was on, [check its effective state](<#resume-a-paused-goal>).

### Check what loaded

In the plugin details, check the source and full version and look for **Async tool settings**. The package enables `async-tools-host` and two presets by default. To let the agent resume paused goals, turn on [goal continuation](<#resume-a-paused-goal>) in settings.

With default settings, create a session, select `dsh-async` or `dsh-async-create`, and check that the agent has `async_run`, `async_wait`, `async_agent`, `async_workflow`, and `async_list_subagent_models`.

If the version differs, use the instructions for the installed version. Keep the pinned address, or keep the archive, commit ID, and SHA-256 checksum for reinstalls and problem reports.

### Installation troubleshooting

If you can’t find a `.tgz` archive, [build it from the 0.3.0 alpha branch](<#install-pin-a-source-and-check-the-version>). If you only find older builds, check the branch name and commit ID. Don’t bypass DSH’s version checks.

#### Installation script-approval troubleshooting

This package needs no installation scripts of its own. If installation fails, check the exact package names and versions in the details. Don’t approve all scripts simply to clear the error.

If installation or an upgrade shows **The plugin could not be installed / Install scripts need permission**, first consider the effects of approval. Scripts run with the permissions of the local account running DSH. Permission is saved in the current profile and remains applicable to later installations, even if this installation fails. Retrying may run already-allowed scripts again. **Installation-script approval is separate from sandbox approval for Agent commands.**

Then check the details and decide:

1. Select **Show install details** and read the full package names, versions, and error. If the list is incomplete, consult those details rather than approving truncated names. `ERR_PNPM_IGNORED_BUILDS` means installation scripts were blocked.
2. Check which version of this package is actually being installed, then identify the dependency introducing each script and whether execution is needed. This package has no installation scripts of its own and does not auto-install host dependencies. Other plugins or existing dependencies can still need scripts. A package belonging to the host is not, by itself, a reason to approve it.
3. If the source or need is unclear, cancel or defer installation and contact the plugin maintainer or instance administrator with full package names, versions, and sanitized installation details. When the scripts are understood and trusted and continuing is the intended choice, select **Allow these scripts and retry**. Investigate unknown packages or incomplete names first.

#### Missing settings, presets, or tools

Check in this order:

1. Confirm that DSH is a supported version. Inspect load logs and resolve version-mismatch or missing-dependency errors.
2. In the target profile's plugin manager, confirm that the package is installed and its bundle declaration is loaded. The dependency provides the package; the bundle loads the host configuration row and both presets. Installing the package without loading its composition may leave these entries absent.
3. If composition or client entries were just changed, reload the instance as instructed by DSH and reopen the page. A restart can terminate active processes, so save required results and arrange for tasks to finish first. Ordinary settings saves need no restart.

For normal use, install as above. Source editing and custom presets are covered under [advanced composition](<#7-advanced-composition>).

## 2. First use and settings

### A first task

Create a session with `dsh-async` for general coding, or `dsh-async-create` to retain plugin and preset authoring tools. By default both directly provide all five tools without modifying existing presets. Inspection, messaging, and stopping remain DSH management operations.

This demonstration uses factory wait settings. In a Windows PowerShell environment, send the Agent this request:

> Demonstrate background execution without modifying files, accessing the network, or creating children. First use async_run to run `Write-Output SHORT_OK`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with yield_ms=20000 on the second call. Keep the returned job_id. When the result is needed, use async_wait targeting that job with wait_ms=30000. Report both markers and actual exit information. Do not rerun the command to check progress; if no identifier arrived, check job_list first.

The short command should display `SHORT_OK` directly. The long command returns a `job_id` after an initial wait of at most 20 seconds. Its result, including `LONG_DONE`, then arrives in a wait return or completion message. Read the outcome and exit code separately: `completed` means exit code 0, while a non-zero exit is reported as `failed` with its exit code.

These are Agent tool-call examples, not terminal commands:

```text
async_run(command="Write-Output SHORT_OK", description="Print a harmless test marker")
async_run(command="Start-Sleep -Seconds 30; Write-Output LONG_DONE",
          description="Wait then print completion marker", yield_ms=20000)
async_wait(targets=[{kind:"job", id:"<returned job_id>"}], wait_ms=30000)
```

Do independent work while the task runs, and wait when its result is needed. Every call requires `wait_ms`. Factory bounds for positive waits are 20000–600000 ms; `wait_ms=0` checks without waiting. See [async_wait](<#32-async_wait>) for arguments.

### Edit and save settings

1. Open this plugin in **Plugins** and find **Async tool settings**. Scroll past the plugin description if needed.
2. Select a group heading to expand or collapse it. The heading still flags unsaved changes or settings that need attention when collapsed. Use **?** for help; the **Commands and waits** help opens by default even though its settings are collapsed.
3. Select **Save** at the bottom. If something needs fixing, use **Go to first error** to find the relevant control.
4. After **Settings saved**, check the effective values. Ordinary settings apply to later actions without a restart. If the connection drops or the save result is unclear, note your edits and check the effective values before saving again. To temporarily disable tools, see [Guidance and tools](<#guidance-and-tools>).

Writes are allowed only through the host’s local loopback address. If the page is read-only or uses another address, follow its guidance to a writable entry. A launch patch can fix a setting at a higher priority than the settings page. If a valid edit still won’t save, check whether the launch command specifies an additional configuration file. If you can’t identify the source, keep the current setting rather than saving repeatedly.

Settings can come from three places, in descending priority: **user overrides**, values in the DSH composition, and factory defaults. A user override may come from the shared DSH user configuration or the current profile. For the same key, the shared configuration takes precedence. A value equal to the default may still be an override.

To return to an inherited value, select **Clear custom value** beside the field, then save. For example, a composition value of `45000` overridden with `90000` should return to `45000`, not the factory `20000`. If you are restoring a minimum or maximum wait, also check the related default duration; you can save these edits together.

Read the note below a blank field. If no custom value exists, leaving it blank changes nothing. Otherwise a blank field can mean clearing the override. Check which settings will be removed before saving. If settings are [stored in multiple files](<#settings-stored-in-multiple-files>), check where each change will apply. After saving, check both the effective value and the **Customized** marker. Matching values alone don’t prove inheritance was restored.

### 2.1 All 22 settings shown in the interface

The eight groups, from top to bottom, are **Presets**, **Pending questions**, **Commands and waits**, **What the agent receives**, **Guidance and tools**, **Goal continuation**, **Advanced settings**, and **Language**. **Time limits and extensions** under **Pending questions** starts collapsed. The table lists 22 configuration keys by purpose. `guidanceAndTools` includes both the master switch and per-preset choices.

| # | Group | Key | Chinese label | English label | Default | Type | Saved range and unit | Effective time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Commands and waits | `defaultYieldMs` | 默认首次等待（毫秒） | Default first wait (ms) | `20000` | number | 1–2147483647, fractions allowed; ms | Initial wait budget for the next `async_run` or `async_workflow` call omitting `yield_ms`. Saving does not restart a wait already in progress |
| 2 | Commands and waits | `minYieldMs` | 首次等待下限（毫秒） | Minimum first wait (ms) | `20000` | number | Same | Lower bound for the next initial-wait request; lower requests use the minimum. Must satisfy `minYieldMs ≤ defaultYieldMs ≤ maxYieldMs` |
| 3 | Commands and waits | `maxYieldMs` | 首次等待上限（毫秒） | Maximum first wait (ms) | `600000` | number | Same | Upper bound for the next initial-wait request; higher requests use the maximum. Same group relation as #1 and #2 |
| 4 | Commands and waits | `defaultWaitMs` | 等待示例中的时长（毫秒） | Duration shown in wait examples (ms) | `30000` | number | Same | Saving changes the example in the `async_wait` parameter description, not the default duration. Every call still requires `wait_ms`. Must satisfy `minWaitMs ≤ defaultWaitMs ≤ maxWaitMs` |
| 5 | Commands and waits | `minWaitMs` | 单次等待下限（毫秒） | Minimum wait per call (ms) | `20000` | number | Same | Applies only to positive `async_wait` waits; `wait_ms=0` is not raised to the minimum. Same group relation as #4 and #6 |
| 6 | Commands and waits | `maxWaitMs` | 单次等待上限（毫秒） | Maximum wait per call (ms) | `600000` | number | Same | Positive waits clamp to this maximum; `pollIntervalMs` cannot exceed it. Same group relation as #4 and #5 |
| 7 | Commands and waits | `pollIntervalMs` | 子代理状态检查间隔（毫秒） | Subagent status check interval (ms) | `500` | number | Same | Controls periodic status checks and affects how long to recheck a newly started child missing from the directory; all share the call's total budget. Must satisfy `pollIntervalMs ≤ maxWaitMs` |
| 8 | What the agent receives | `maxResultChars` | 结果字符上限 | Result character limit | `12000` | integer | 1–1000000, counted with JavaScript `String.length` | Shared character allowance for one result batch sent to the agent, at most 10 entries; limits new deliveries and continuations, see section 4 |
| 9 | What the agent receives | `workflowProgressLog` | 向 Agent 发送工作流进度 | Send workflow progress to the agent | `false` | boolean | `true` / `false` | Whether background workflow results include stage progress lines; completion within the initial wait returns only the final result. Original UI records are unaffected |
| 10 | What the agent receives | `fullCommandEcho` | 向 Agent 附上命令和脚本原文 | Attach the original command or script for the agent | `false` | boolean | `true` / `false` | Allows source text, including potentially sensitive arguments, to accompany results. See section 4 |
| 11 | Advanced settings | `jobKind` | 命令作业类型标识 | Command job type | `async-command` | string | Nonempty string; an emptied field on the page clears a custom value | Kind identifier for new command jobs; does not change how commands run |
| 12 | Advanced settings | `subagentProvider` | 子代理创建后端 | Subagent backend | `spawn` | string | Backend name; trimmed empty falls back to `spawn` | Execution backend for later `async_agent` child creation, not the model provider; must be installed, resumable, and support the requested model options |
| 13 | Advanced settings | `silentFailureGuard` | 提醒检查没有输出的命令 | Warn when a command may not have run | `false` | boolean | `true` / `false` | Applies only to presets checked under **Presets**; diagnostics, tool-description warnings, and operating instructions for a command with no output. See section 6 |
| 14 | Language | `uiLang` | 插件界面语言 | Plugin interface language | `auto` | enum | `auto` / `zh` / `en` | Settings page, question panel, and other plugin-controlled interface text; `auto` follows DSH |
| 15 | Language | `agentLang` | 发给 Agent 的提示语言 | Language for agent instructions | `en` | enum | `en` / `zh` | Language of this package’s tool descriptions, argument descriptions, notices, errors, and optional guidance text, independent of `uiLang` |
| 16 | Presets | `boundPresets` | 适用预设 | Presets | `dsh-async`, `dsh-async-create` | string[] | Unique nonempty preset IDs; empty array allowed | Limits which presets receive async operating instructions, command diagnostics, async questions, and **Guidance and tools**, matched against the session’s current preset; see below |
| 17 | Pending questions | `askTakeover` | 启用异步提问 | Enable async questions | `false` | boolean | `true` / `false` | Ordinary questions from the root Agent of presets checked under **Presets**; approvals and plan reviews keep DSH’s own controls |
| 18 | Pending questions › Time limits and extensions | `askTimeoutMs` | 初始等待时间（毫秒） | Initial wait for answers (ms) | `180000` | number | 10000–600000, fractions allowed; ms | Initial deadline for a new question batch, shared by that batch; changing it does not change existing deadlines |
| 19 | Pending questions › Time limits and extensions | `askExtendMs` | 每次手动加时（毫秒） | Time added per manual extension (ms) | `180000` | number | 1–2147483647, fractions allowed; ms | Added on each selection of the extension control to every batch still waiting at that moment in this session; not added to expired batches or batches arriving later |
| 20 | Pending questions › Time limits and extensions | `askAutoExtendMs` | 作答时自动加时（毫秒） | Time added when you start answering (ms) | `180000` | number | 1–2147483647, fractions allowed; ms | Added once per batch when answering starts; trigger conditions are described in section 6 |
| 21 | Goal continuation | `agentManageGoal` | 允许 Agent 继续已暂停的目标 | Let the agent resume a paused goal | `false` | boolean | `true` / `false` | Lets the top-level Agent in the original session resume a paused goal, including one you paused yourself; independent of **Presets** and checked per request; see below |
| 22 | Guidance and tools | `guidanceAndTools` | 总开关「应用所选设置」；组标题「工作指引与工具」 | Apply selected settings; Guidance and tools | Master switch off; no guidance or disabled tools for any preset | object | Master switch is boolean; per-preset choices are saved by the page | When the master switch is on, adds selected guidance and disables selected tools per preset checked under **Presets**; takes effect from the agent’s next step after saving; see below |

Milliseconds (ms) are used for wait durations; 1000 ms is one second. The ranges describe **values that can be saved**. A tool call’s wait is bounded by the current bounds: values below the minimum use the minimum and values above the maximum use the maximum. New invalid settings are rejected, not changed to boundary values. Numbers must be finite and satisfy all three relations at once, or they cannot be saved:

- `minYieldMs ≤ defaultYieldMs ≤ maxYieldMs`
- `minWaitMs ≤ defaultWaitMs ≤ maxWaitMs`
- `pollIntervalMs ≤ maxWaitMs`

Completion, a relevant message, user steering or cancellation can end a wait early. Saving does not reset a wait already in progress. `pollIntervalMs` accepts values down to 1 ms; periodic checks during a suspended wait are at least 50 ms apart. The three question timers are independent.

The instruction language (`agentLang`) defaults to `en` and accepts `en` or `zh`. It controls the language of tool descriptions, argument descriptions, notices, errors, and optional guidance text sent to the agent; `uiLang` controls only interface text such as the settings page and question panel. They do not affect each other. Tool names, model routes, commands, and user input stay as provided.

### Applicable presets: the list and feature switches

The `boundPresets` list determines which presets receive the following features:

| Feature | Required conditions |
| --- | --- |
| Asynchronous operating instructions in the Agent’s system prompt | The session’s preset is listed; no separate switch |
| Silent-command-failure diagnostics and warnings | The preset is listed and **Warn when a command may not have run** is on |
| Ordinary questions handled by the pending panel | The preset is listed and **Enable async questions** is on |
| Guidance and tools | The preset is listed and the **Apply selected settings** master switch is on |

Both bundled presets are selected by default. The last three features are off. If you clear the list and save, DSH handles new questions and the plugin stops flagging commands for review. Starting with the next step, the plugin stops adding guidance and lifts this group’s tool restrictions without deleting your choices. Background jobs keep running, and you can still answer questions in the panel.

Selecting a preset does not install missing tools. [Configure the tools](<#7-advanced-composition>) first for a custom preset. This list does not control goal continuation.

Candidates come from the DSH preset registry. **Refresh** reads them again without saving changes. A checked ID that is currently missing can still be unchecked. Failed-to-load entries show the host’s reason and cannot be newly checked, but an existing check can be removed. A failed read keeps saved checks instead of showing an empty list. While the directory is loading or has failed to load, entries checked on this page but not yet saved are listed alongside saved checks with the current read state; a temporarily unreadable directory does not hide selections being edited. If loading keeps failing, keep the error details and ask the instance maintainer to check the preset directory service. Reopening or refreshing the page discards unsaved changes; note your draft first.

### Resume a paused goal

After a DSH crash or a model quota reset, the agent may be running again while the goal is still **Paused**. To let the agent resume it, open **Async tool settings → Goal continuation**, turn on **Let the agent resume a paused goal** (`agentManageGoal`), and save. **This includes goals you paused yourself.** If you want to decide when to resume, leave the switch off (the default) and use DSH’s goal bar.

The switch doesn’t wake the agent. When the original session runs again, its top-level agent can check the goal with `get_goal` and use `async_goal` to resume that same paused goal if it has rounds left. A model quota reset doesn’t reset the goal’s round count. Built-in and custom presets don’t need to be selected under **Presets**, but they must provide DSH’s native goal tools and service and allow direct calls to `get_goal` and `async_goal`. Subagents and programs using PTC (programmatic tool calling) can’t use this tool.

**When does the change take effect?** The plugin checks the active setting when preparing each new request’s tool list. A draft or a file edit that the plugin hasn’t applied yet doesn’t change that setting. A request authorized before you turned the switch off can still resume the goal. New requests and retries can’t reuse that permission.

You don’t need to save the switch again after switching back to the default model or re-enabling the package. If your profile enables goal continuation and your DSH user configuration sets only the interface language, both settings apply. If you see a warning about affecting other profiles, [check where the setting comes from and where changes will be saved](<#settings-stored-in-multiple-files>). **Customized** doesn’t identify the file.

**Still paused?** Check the goal bar in the original session for the status and remaining rounds. An active goal that stopped running automatic rounds isn’t paused. If the switch shows **Current: Unknown**, check the settings page for configuration errors or a lost connection. When the plugin can’t read a valid setting, it won’t offer the tool to new requests. Don’t keep saving or change other profiles. If you’re unsure whether a call succeeded, check the goal with `get_goal` rather than retrying. See [known issues with goals and settings (Chinese)](<issues.md#目标和设置>).

### Guidance and tools

Select presets under **Presets**, then turn on **Apply selected settings** under **Guidance and tools**. Choose a preset to edit. You can switch between presets and save the edits together. The master switch is off by default. When enabled, each selected preset gets its own saved choices.

- **Add guidance.** Under **Guidance and tools**, choose a preset and expand **Agent guidance** to check the entries you want. **View text sent to the agent** previews the wording in the selected instruction language and marks an unsaved language change. The checked guidance that applies to the tools of the request goes into the Agent’s system prompt. When both the general grouping guidance and the PTC grouping guidance are checked, direct mode sends only the general line and PTC mode sends only the PTC line; if only the general line is checked, PTC mode sends it too.
- **Disable rarely used tools.** Checking an entry under **Disable rarely used tools** **disables** that tool; nothing is checked by default. Scheduling tools default to **Don’t disable any**, with **Disable creation and management, keep queries only** and **Disable all scheduling tools** as alternatives. With the master switch on and saved, the tool leaves the preset’s available tool list and the Agent cannot call it through that entry. Unchecking and saving lifts the restriction and restores tools that were available before. Disabling a tool does not interrupt work in progress, disable plugins, or change permissions.
- **Effective time.** Once the master switch is on, saving it or changes to active settings takes effect from the agent’s next step in the original session; calls and retries in the current step whose tool list is already determined keep the previous settings.
- **Turning features off or unchecking a preset.** Unchecking a preset under **Presets** and saving affects only that preset. Turning off the master switch and saving stops the whole group for all presets. Both keep saved choices but withdraw this group’s guidance and lift the tool restrictions it imposed. Rechecking a preset or turning the master switch back on shows which choices will be restored before you save. Unconfigured presets never receive guidance or disabled tools automatically.
- **Clearing choices.** To pause these settings, turn the main switch off. **Clear the main switch’s custom value** restores the inherited switch value when you save, without clearing your choices. **Clear guidance and tool settings for all presets** affects even presets that aren’t currently checked. Check the scope, confirm, and save. Before saving, you can select **Undo clear**.

Disabling tools shortens the tool list; it is not access control. In programmatic tool calling (PTC), `run_code` remains available. Check the tools available *inside* the program. If a model still says a restored tool is missing, ask it to check its current tools and try a harmless call. Lifting a restriction doesn’t install a missing plugin or override another permission rule.

### Settings warnings and recovery

The plugin handles errors per setting. Invalid settings use defaults at startup and normally keep their last valid values while the plugin is running. Other valid changes can still take effect. For example, if you enable goal continuation in a file but mistype the interface language, the language may stay the same while goal continuation turns on. Check the current value of each setting. If the goal switch itself is invalid, new requests can’t rely on a previous on value to resume a goal.

Use save feedback or the instance’s load log to find and correct invalid fields, then save again. Saving the same invalid configuration repeatedly is not a repair. Then check a tool call or its description to verify the effective wait duration or other value. If values still disagree, give the affected fields and sanitized details to the instance administrator.

If a file contains several `async-tools-host` entries, clearing a value can reveal an earlier entry. **A custom value after saving doesn’t necessarily mean the clear failed.** Check the save result and current value before clearing again. The plugin rejects a clear that would change settings you didn’t edit. If it can’t confirm that the entry is still the original one, undo that clear, check the current value, and decide whether to try again. Undo just the affected item to keep your other changes. For separate files, see [Settings stored in multiple files](<#settings-stored-in-multiple-files>).

## 3. Tool arguments and results for the five tools

These arguments are for Agent tool calls, not terminal commands or DSH settings. Required arguments must be supplied every time. Do not pass unlisted host configuration keys as call arguments.

### 3.1 async_run

Runs a command. A short command returns its result in the same call. If it outlasts the initial wait, the call returns `job_id` and the command continues in the background.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `command` | string | Required | Exact command text, using the PowerShell or shell supplied by the host |
| `description` | string | Required | Active-voice progress description, 5–10 words |
| `yield_ms` | number | defaultYieldMs | Finite number, clamped to minYieldMs..maxYieldMs |
| `workdir` | string | Session's current directory | Relative paths resolve there; a started process keeps its directory |
| `sandbox_permissions` | string enum | Conditionally available | Exposed with a constrained executor; available modes come from the current tool declaration |
| `justification` | string | Required with sandbox_permissions | Explains why the original command just denied in this turn needs wider permissions for a retry |

Commands inherit session permissions and sandbox restrictions. Wider permissions are only for a one-shot retry of the original command just denied by the sandbox in the same turn, with host approval—not a different task. If these arguments are absent from the current tool, passing them does not create an escalation entry.

When using `workdir`, check where the command ran. If the directory is unavailable or the error is `ENOENT`, check the execution environment too. Without an exit code or signal, a directory message alone cannot establish that execution never started.

- `running` or `stopping`: keep the `job_id` and wait for that job. Use `job_list` to find it rather than rerunning it.
- `completed`: the command exited with code 0. Still check the actual result.
- `failed`: check the exit code and error. Refusal before launch is different from a failed command that ran. If unsure, check output and actual changes first. Don’t repeat a possible write.
- `killed`: check the termination message and any known signal or exit code. A stop request alone does not confirm termination.

**A command can finish before its output is available.** Check its status and exit code first, then [read the rest by ID](<#shortened-output-or-deferred-entries-continue-reading>). Jobs created by other tools can show `completed` with a nonzero exit code. In that case the command did not succeed.

### 3.2 async_wait

Use this when a background result or message is needed. Ending the call ends this wait, not the task.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `wait_ms` | number | Required; no default | Finite nonnegative number; fractions allowed. Negative or non-finite values are rejected. Positive values clamp to minWaitMs..maxWaitMs; 0 checks without waiting |
| `targets` | array | Optional; defaults to no targets | Each item has kind and a nonempty id; kind is job or agent; repeated targets are deduplicated; at most 10 distinct targets |

These are Agent tool calls:

| Needed outcome | Call |
| --- | --- |
| Any processable message or job result | `async_wait(wait_ms=30000)` |
| A job finishing | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=30000)` |
| A child changing | `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)` |
| Collect ready results, including deferred text | `async_wait(wait_ms=0)` |
| Check one job and read any available output now | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)` |

With a positive wait and no targets, the call delivers ready results first. With none ready, it waits for later messages only after confirming a running job or child belonging to the caller. Confirmed absence of work returns `no-work` immediately; it does not simply wait for future messages. Failed queries that prevent a decision return `unconfirmed`; recheck as instructed.

`targets` can include jobs and direct children. A target job finishing, a child changing state, a message from a target, user steering or the time limit can end the wait. Unrelated notices don’t end a targeted wait early.

**A child’s answer is separate from its status.** While the parent is online, DSH normally includes the final answer in the completion notice. If the child’s last action was a message to its parent, the notice omits the answer. Have the child include results and evidence in that message; don’t wait for another copy.

Check `job_list` for job IDs. For a direct child, look up `agent_id` in the original `async_agent` result. `list_agents` shows tree addresses and states and may include indirect descendants. Don’t pass an address as the wait ID. A positive wait can briefly retry a newly created child missing from the directory, within the original budget. A zero wait checks once within a shared 1000 ms window; it does not wait for progress.

The text sent to the agent lists the available results and states. In structured records, `reason` explains why the call returned and `waited` indicates whether it suspended, not how long it ran. Each entry in `targets` has a `state`. In `deliveries`, `job_id` identifies the job that produced each `text` body. Check `notes` for deferrals or read errors. Don’t confuse [why the wait ended](<#understand-why-the-wait-ended>) with how a job finished.

### 3.3 async_agent

Creates a resumable child in the background and immediately returns `agent_id`, without waiting for the final answer. There is no `run_in_background` argument. There is no `cwd` argument: a child inherits the parent session’s current working directory. For subdirectories, explain them in the prompt; for one command, use its `workdir` argument.

Before starting each child, the tool reads DSH’s `subagent.maxDepth` setting and passes it to the execution backend. This is neither a tool argument nor a plugin setting. A limit of 0 rejects creation. The host’s factory limit of 1 permits a root Agent to create a first-level child and rejects further delegation below that level. Saved changes apply to subsequent calls without restarting.

Reaching the limit, failing to read the setting, or using a backend unable to enforce the configured limit produces an error without a successful `agent_id`. Check the depth, setting, or backend support indicated by the error; do not switch entry points to bypass the limit. Real model-driven nested creation and restored sessions still have verification gaps. Check depth-dependent tasks in an isolated instance first; see [known issues and verification gaps (Chinese)](<issues.md>).

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `description` | string | Required | A 3–5-word display label |
| `prompt` | string | Required | Complete task, materials, conditions, and completion criteria; the default spawn child cannot see the parent conversation |
| `provider` | string | Conditionally available; paired with model | Exact LLM provider ID |
| `model` | string | Conditionally available; paired with provider | Exact model ID; query before use |
| `reasoning_effort` | string | Conditionally available; `provider` and `model` required | A nonempty effort ID supported by the effective model. You must also pass both `provider` and `model`; passing it without them is an error. You can select a model without effort and use that model's default |
| `name` | string | Optional | A host name for the child: 1–32 lowercase letters, digits, or hyphens, starting with a letter. `lead` is reserved for the root Agent. Duplicate or invalid names are rejected; choose another name if the host reports a conflict, or omit it to let the host assign one |
| `agent_preset` | string | Conditionally available | Selects a child preset from the allowed list; see section 7 for configuration |

The execution backend must support resumable children. A registered backend supporting only one-off external execution cannot be used by `async_agent`. Model arguments appear only if that backend also supports them; passing unsupported arguments is an error. The `subagentProvider` setting selects the execution backend, default `spawn`; the call's `provider` selects the model provider. These are different. With DSH’s `fork` backend, a child inherits only completed turns. On the first turn there’s no conversation to inherit. Include any paths, constraints, and decisions from the current turn in the prompt.

On success, `started` is `true`. Keep both identifiers. Use `agent_id` with `async_wait` for a direct child. Pass `address` as `agent` to `send_message` or `interrupt_agent`. The address is usually a full name path; for older sessions it may be the session ID returned by DSH. Check `route` for the model selection. Don’t assume a child started if there is no successful ID.

Ordinary subagents and workflows can run at the same time. A description is a label, not an address. If labels match, check each subagent’s ID and address rather than guessing or delegating again. A workflow child returns its result to the script and doesn’t need to send another copy to the parent session.

The shipped presets configure no selectable child presets, so they do not expose `agent_preset`. Section 5 explains explicit model choices, querying permission, and inheritance.

### 3.4 async_workflow

Use this only for an explicitly requested workflow or large-scale multi-agent orchestration. One or two delegations should use `async_agent` without a script.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `script` | string | Required | JavaScript script body with top-level await; use return for a JSON-serializable value |
| `meta` | object | Required | Run name, description, and optional phase declarations, as described below |
| `args` | object | Optional | Input available as args in the script; wrap a list in an object field |
| `yield_ms` | number | defaultYieldMs | Same initial-wait bounds as async_run |

`meta` is a JSON object in the tool arguments, not part of the script:

- `name` and `description` are required strings. A short kebab-case name is recommended.
- `whenToUse` is an optional string; `phases` is an optional array.
- Each phase requires `title` and optionally accepts string `detail`, `provider`, and `model`. Declaring phases supplies progress labels; it does not execute stages or switch models automatically.

Do not add other meta or phase fields: the current engine rejects them before startup with `META_INVALID`. The script is neither TypeScript nor a module; do not write `export const meta`.

Scripts coordinate work; children perform actual file and network operations. The script environment has no filesystem, network, timers, or Node.js API. Available functions are:

| Function | Usage and failure behavior |
| --- | --- |
| `agent(prompt, opts?)` | Waits for a child. Returns its final text without a schema or the validated object with a schema. Ordinary failure yields `null`. Ask the child to answer directly rather than messaging the root session. Options: `label`, `phase`, `provider`, `model`, `schema`. The two route options can be set independently |
| `pipeline(items, ...stages)` | Each item progresses independently, without waiting for every item to finish the preceding stage. Stages receive (prev, item, index), giving access to the previous result and current item. An ordinary stage exception makes that item null and skips its remaining stages |
| `parallel(thunks)` | Runs zero-argument functions concurrently and waits for all of them. Ordinary exceptions make the corresponding result null. Use when the next step genuinely needs all results |
| `phase(title)` | Marks current progress; declared phases in meta.phases are matched by exact title |
| `log(message)` | Records progress; workflowProgressLog controls inclusion when background job results are read. Completion within the initial wait does not attach these logs |

For a structured child result, provide an object-root JSON Schema as `opts.schema` to `agent`. Supported keywords are `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, and `oneOf`; `pattern`, `format`, and numeric bounds are unsupported. The annotations `description`, `title`, `default`, and `examples` are also allowed but do not affect validation. The first two must be strings; the other two must be fully representable as JSON. With a schema, the child must submit its result through DSH’s `structured_output` tool. Writing JSON in the final reply is not enough. On success, `agent` returns the validated object.

For example, give `args` an `items` list and use this script to review each item:

```javascript
const results = await pipeline(args.items,
  async (_, item) => agent(`Review this item: ${item}`, { label: 'Review item' }));
return results.filter(value => value !== null);
```

This example keeps only successful results. If failures must be reported, retain a separate association between items and failures. The script must explicitly return a root value. A missing `return` producing `undefined` is a runtime error; an intentional `return null` is valid.

Invalid hook arguments, unknown options, unsupported schemas and total limits can fail the entire script. When the workflow’s own concurrency slots are full, more work queues. DSH also limits active children. If other tasks occupy slots, the workflow can fail to start a child. Hitting the limit doesn’t mean none of the children started. Check the jobs, subagents, and any changes they made before retrying. In the workflow replay, expand **View original error** for details. Remove sensitive information before sharing it.

If the workflow finishes during the initial wait, read the returned value in the result text. Otherwise keep the `job_id` for later delivery. For omitted or deferred text, [continue reading](<#shortened-output-or-deferred-entries-continue-reading>). Ending a wait does not cancel the workflow. Use the background tasks panel or ask the agent to call `job_kill`, then check the final result.

### 3.5 async_list_subagent_models

Reads model catalogs and selection permission from DSH without creating children or running model inference. Do not substitute display names for IDs.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `provider` | string | Optional | Exact provider ID; omit for provider browsing or cross-provider search |
| `model` | string | Optional | Together with provider, gets exact model details including efforts; model alone asks for provider |
| `query` | string | Optional | Searches IDs and display names, ignoring case and surrounding whitespace; a nonempty query conflicts with model details |
| `target_tool` | string | Optional | Intended creation-tool name, including configured names; a tool invisible to the session or disallowed by this step's condition gives `notAllowed`; an unverifiable step permission gives `unconfirmed`. See `basis` for the reason |
| `page` | integer | 1 | At least 1; later pages require version |
| `page_size` | integer | 20 | 1..100 |
| `version` | string | Optional on first page | Continuation uses the preceding result's version and the same filters and target |

Omit provider and query to list providers, supply provider to list its models, or supply query to search. Whitespace-only query means omitted. Supplying only model asks for provider too.

```text
async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
async_list_subagent_models(provider="<exact ID>", model="<exact ID>", target_tool="async_agent")
```

Read these parts of the result:

- `entries` contains this page's items, `mode` identifies the query type, and `total` is the match count.
- `target` identifies the creation tool; `basis` explains the decision. Check each model entry’s `verdict`: `allowed`, `notAllowed`, or `unconfirmed`. A provider or page-wide verdict does not cover every route.
- For an exact model, check `provider`, `model` and available reasoning efforts. Supply the actual task separately; don’t pass the whole query to the creation tool.
- `complete=false` means some providers could not be read; `failed_providers` identifies them. total then counts only obtained results, not evidence that other providers have no models.
- For another page, reuse the returned `next` object in the next query. It already contains the page, size, version, and filters. If the version expires, restart on page 1 instead of merging old and new pages.

Results are stably ordered by ID within a version. Beyond-end requests return an empty page and the total, not page 1. Exact IDs in the allowed list can still be queried when not listed in the catalog; catalog absence alone does not mean unsupported.

### 3.6 async_goal

`async_goal` is an optional tool, separate from the five base tools. It doesn’t depend on **Presets** or **Guidance and tools**. The plugin uses the [active goal continuation setting](<#resume-a-paused-goal>) to decide whether to offer it to the top-level agent in the original session. Subagents and PTC (programmatic tool calling) scripts cannot call it. The plugin’s presets, DSH’s built-in presets and custom presets all need DSH’s native goal tools and service, with direct calls enabled. On DSH `0.3.0-rc.3` and `0.3.0-rc.4`, a preset can also restrict direct calls by setting `allow`. If it does, check that both `get_goal` and `async_goal` are on the list. Turning on goal continuation does not override the preset’s restrictions.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `expected` | object | Required, no default | Copy `id` and `revision` unchanged from the latest `get_goal` result; first use `get_goal` to confirm the goal is paused |

Tool description: "Only the top-level agent in this session may call this directly. Check `get_goal` for a paused goal, then resume that same goal. Only a host-confirmed write counts as success. If uncertain, check the state rather than retrying."

The goal must be the current goal and show as **Paused** in DSH, including goals you paused yourself. A **Running** (`active`) goal cannot be continued even when automatic rounds have stopped; **Blocked** (`blocked`) goals, completed goals, and goals with no rounds left are refused too. A successful resume returns the host-confirmed message and the host preserves rounds already used. The reason for the pause is not required. A goal’s remaining rounds and a model’s usage allowance are separate limits.

Permission is checked when DSH selects the tool list for each model request. A retry does not inherit permission that has been withdrawn; a failed or unconfirmed configuration read grants nothing. Turning the switch off does not interrupt a request that was already granted permission. If a write is uncertain, check the goal state with `get_goal` instead of calling `async_goal` again. After the switch is turned off or permission is withdrawn, requests in the next step no longer offer this tool or its calling guidance; if DSH prepares a retry within the same step after the switch is off, the plugin withdraws the separate guidance. If DSH retries the same step, the Agent may still see the old tool description, but the retry can’t reuse that permission. The plugin checks permission and cancellation on entry. A cancellation just afterward may be too late to prevent the write. Check the original goal again.

## 4. Wait states and direct delivery

### Understand why the wait ended

Check why the wait returned, then inspect each job or child separately. Common `reason` values in `async_wait` records are:

| Reason | What to do |
| --- | --- |
| `target-settled` | A target job ended. Check its status, exit information and output. It may have succeeded, failed or been stopped. |
| `drained`, `checked` | A zero-wait check ended. Read the available content. No new output does not mean failure. |
| `budget` | This wait ran out of time. Check attached results before deciding whether to wait again. |
| `user-steer`, `message`, `agent-change` | Handle the interruption, message or change in child activity. Queued messages don’t interrupt a wait. Work may still be running. |
| `no-work` | There is no work to wait for. If only future instructions are pending, report progress and end the turn rather than repeatedly waiting. |
| `unconfirmed` | A query failed or timed out. Check the same ID again instead of starting new work. |
| `cancelled` or a host cancellation error | The call was canceled. Background work may continue. Check the original session’s jobs first. |

A child can be `running` or `idle`. Neither is its final answer. `unknown` means the state is unconfirmed. Follow up with `send_message` or stop the child with `interrupt_agent`.

### Stopping a job

In the background tasks panel, expand the job row, select the stop icon, then select the red **Stop** button to confirm. You can also ask the agent to request a stop with `job_kill`. Wait for the final result or check by ID. Stopping a job does not stop the session. Stopping a workflow can cancel its own children.

### Normal results arrive directly

Job results arrive in the initial call's return, an in-flight `async_wait` return, or a completion message. No separate retrieval tool is needed. Normal reads send only content not already delivered; consumed history cannot be arbitrarily replayed. Save anything that must be kept.

A failed read does not mean the output was empty. Check the original `async_run` result and completion messages. If a read is in progress, wait for delivery. If the read failed or there is more text to retrieve, check the same job ID. If the result is still missing, check the original conversation and any retained-output location reported by the host, or give the job ID to the instance maintainer.

Read results in the session that owns the job. Don’t rely on another session being able to retrieve previously consumed text. Save what you need in the original session and review it before sharing.

### Shortened output or deferred entries: continue reading

If you know the job ID, ask the agent to check that job using `wait_ms=0`. If the first part included the start and end, insert each later part at its reported position rather than after the tail.

```text
async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)
```

Results share `maxResultChars` (12,000 by default, counted with JavaScript `String.length`, not bytes), with up to 10 entries in a batch. Read failures are separate notices. If you only see a completion or deferral notice, check the status and exit code by ID.

If the notice gives a job ID, use it to finish reading. If it does not, try `async_wait(wait_ms=0)` without a target, or find the full ID with `job_list`. Earlier results can use up the allowance, and completion messages still waiting to reach the agent can carry their share into later steps. The allowance is recalculated at each step. Unsent sections can still arrive automatically. Confirmed text is not sent again.

If a check still says the result is deferred, keep the ID and notice. Do other work or end the turn, then check again only when you need the result. Ask the instance administrator if it keeps happening. Deferral alone does not mean the output is lost. The setting limits result text, not the full model request: status, diagnostics, saved output locations and conversation history are separate. The exact total reaching a real model request still needs verification.

“The omitted section has now been read” refers to that section only. A running job can produce more output. Check the final state and output for the same ID rather than rerunning the job. At a character limit of `1`, reading can stall before a character that needs two units, such as some emoji. Check any reported output location first. If you can change the setting, you can also raise the limit to at least `2` and continue with the same job ID.

`fullCommandEcho` is off by default. When enabled, the original command or script may accompany an initial return, background result or continuation, and can be shortened. Leave it off for sensitive content. Open the original tool record with appropriate permissions to see the full source; continued result reads won’t restore omitted source text.

### A tool result may not have arrived: request a recovery copy

If a call was canceled and the Agent did not receive the expected body, find its ID with `job_list` and name it in a zero-wait call. Recovery uses the same available content allowance as normal continuation. If it remains deferred, follow the steps above rather than assuming recovery is guaranteed in the next input.

```text
async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)
```

When allowance is available, unread middle sections and deferred content arrive first. If none remains, the plugin can resend an unconfirmed copy marked “recovery copy / may duplicate”; its body also consumes the allowance. Large content continues across batches, subject to the exhaustion handling above. Already-confirmed content returns only status and an explanation, not the body. The plugin checks whether the complete text was included in a later model request. This requires no user action and doesn’t mean the model answered. If a PTC program shows only selected fields or the result is truncated, delivery of the full text can’t be assumed.

Unconfirmed copies are kept for up to 30 minutes. Checking again does not extend that time. Each agent has 10 read slots. Output awaiting only confirmation can move to a separate 16 MiB recovery area and free its slot. If the job is still running, you’ll get new output first. A targeted zero-wait check may then include a recovery copy of an earlier section. The 16 MiB includes record and segment overhead. It is not a limit on the session’s total memory.

If output is too large or the recovery area is full, earlier results can keep occupying read slots. If a notice says a job’s output hasn’t been read yet, use the earlier IDs to get any missing content first, then check the new job. Don’t rerun it. Save important results promptly. A copy may not survive a restart, uninstall, or session cleanup.

A job can have some text delivered and other text missing. Even if it is still running, the recovery reply can explain which part is no longer available. “May duplicate” means you might already have the text; compare it with the earlier result before using it. If text is still missing, keep the job ID, check the original conversation or known output files, and ask the instance administrator if needed. Do not rerun work with side effects just to recover a result.

### The host reports lost buffering: inspect known retained paths

Shortened display text is different from output the host has already lost. If the host reports saved files, check the reported locations. Listings share about 2,000 characters per batch. A long path can span several parts; don’t treat a fragment as a usable path.

Name the original job in a zero-wait call to continue listing its paths:

```text
async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)
```

Use the reported positions to assemble the complete path. This reads information about the original job without running the command again.

If the job or plugin delivery record has been cleared and continuation is unavailable, keep the job ID and existing note. Inspect accessible original records, or ask the instance maintainer to check host or producer retention information. Without usable records, omitted locations may not be recoverable.

Temporary files may be cleaned up and may not contain the full result. Without a usable path or copy, the plugin has no known recovery route. Do not assume a full disk copy exists or automatically repeat a command with side effects.

## 5. Model catalogs, authorization, and inheritance

### Discover, create, and wait

A model route is an exact provider ID and model ID pair. Usually omit model arguments to use a default or inherited model. When an explicit choice is needed and the current execution backend supports it, follow these steps. IDs below are placeholders.

1. Identify the intended creation tool before querying:

   ```text
   async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
   async_list_subagent_models(provider="<provider ID>", model="<model ID>", target_tool="async_agent")
   ```

2. Check the chosen model’s `verdict` and `basis`. Only `allowed` confirms permission now. It does not guarantee working credentials or availability. Use `next` for another page; if the version expires, start again on page 1.
3. Pass the exact provider and model IDs together and supply the task. For example:

   ```text
   async_agent(description="Review one isolated item", prompt="<complete task, materials, and completion criteria>",
               provider="<provider ID>", model="<model ID>")
   ```

   To select an effort, add a `reasoning_effort` value supported by that model and pass `provider` and `model` in the call even if a model is already configured for the tool. `reasoning_effort` cannot be supplied alone.
4. Keep the returned agent_id and do independent work first. For progress, call:

   ```text
   async_wait(targets=[{kind:"agent", id:"<returned agent_id>"}], wait_ms=30000)
   ```

   A wait reports changes. Check child messages and the completion notice. Don’t wait again for a result already delivered. Use `send_message` for a follow-up with the same child.

### Current policy and refusals

Permission comes from DSH's subagent model-selection switch and allowed list, not a duplicate list in this plugin's settings. For explicit model or effort choices, **each creation** through `async_agent` reads current policy and rechecks permission before launch, including in existing sessions. Saved changes affect subsequent creation, not running children.

Disabling model selection rejects explicit provider, model, or reasoning_effort. Omitting all three still uses defaults or inheritance. An invalid list, failed read, or withdrawn route reports its cause rather than automatically substituting a model. Damaged policy data needs repair by the instance maintainer; execution-backend lookup failures need investigation of the host error. Neither is solved by choosing an arbitrary replacement model.

Permission always applies to a particular creation tool. Without target_tool, exactly one recognizable entry can be selected automatically; multiple or no entries give unconfirmed. A named entry invisible to the session gives notAllowed, though catalog data can still be returned.

DSH also checks whether the target is callable in the current model step. Registration and session visibility alone do not establish this. If the step condition is false, the verdict is `notAllowed` and `basis` explains that the condition is not met. If the call has no resolved step tool set, the permission interface is unavailable, or the check fails, the verdict is `unconfirmed` and `basis` explains the cause in text. Catalog data can still be returned, but these outcomes supply no confirmed selectable routes or creation example.

When the current step condition is not met, wait for a legitimate step in which the target is permitted or ask the preset maintainer to check its conditions. For an outside-step query, have the Agent query again during a normal tool step. An unavailable interface or failed check needs investigation by the instance maintainer before retrying the same target. Do not create a task merely to change the verdict or switch tools to bypass the condition. A successful query does not replace the creation tool’s own validation and approvals.

Native DSH creation tools also read current settings, but their rules differ. For instance, with global selection off, a native tool supporting explicit routes may still allow the parent agent’s current route. `async_agent` rejects explicit selection in that case. The workflow `agent()` hook has separate rules too. After a refusal, recheck the original target. Don’t switch entry points to bypass restrictions.

For custom presets that supply child-model defaults, see [child defaults and selectable presets](<#child-defaults-and-selectable-presets>).

## 6. Question takeover and silent failures

### Enable the panel and find questions

By default DSH handles questions. Select the session’s preset under **Presets**, turn on **Enable async questions** and save. Only ordinary questions from the main agent use this panel. DSH still handles subagent questions, plan reviews and approvals. On `0.3.0-rc.3` and `0.3.0-rc.4`, DSH also shows the first-use notice for Computer Use. Acknowledging the notice does not grant access to an app. These versions also let other plugins send requests with a separate deadline enforced by DSH. Answer those in DSH’s own controls; this panel cannot extend that deadline. Ordinary timed questions from the question tool still use this panel.

An approval may temporarily hide late answers. Check the original session after the approval ends. Don’t approve a request if you can’t see its details.

Open the session that asked the question and answer in the plugin panel above the message box. If it’s collapsed, select **Questions** to expand it. The tool record is read-only and does not reopen the panel. If the session list does not show a waiting-for-answer indicator, check the session directly; a session you have not opened may not show an indicator. **Can still answer** means the agent has stopped waiting, but the question is still available.

For a batch of questions, scroll within the panel and check the count in the heading. On a narrow screen, another question can be below the visible area even when there’s no “more below” notice. If two rows of buttons are visible, scroll up to check the question and your selection before using **Submit** or **Skip** directly below it. Collapsing the panel neither pauses the countdown nor submits an answer.

If disconnected, keep your draft. Wait for the connection to return and check the original question and pending actions before continuing. The connection notice may linger for a few seconds. The panel, question records and receipts use the plugin interface language; DSH’s own step labels and summaries use the DSH language.

Save important long replies separately before switching sessions or reloading. In the same tab, return to the original session and check the question, selection and draft before submitting. Full or inaccessible browser storage can prevent recovery. Reloading or expanding the panel does not submit an answer. Queuing a chat message neither answers a question nor extends the wait. **Stop current turn** cancels the entire batch still waiting. Even a submitted answer may not reach the agent. Stopping a turn does not stop background jobs.

### Answer or ignore

Single-choice questions accept one preset option or the custom answer. Multiple-choice questions can combine choices; custom text is an independent answer, not a note appended to an option. Nothing starts selected, including recommendations.

For questions without preset options, type in the multiline field. If there’s text but **Submit** is unavailable, check that **Custom answer** is selected. If the question has options and the field is hidden, select **Custom answer** first. Clicking the field or entering nonblank text selects the custom option. Moving keyboard focus into it does not change the selection. Enter inserts a line break; use the button to submit. Submission is temporarily disabled during IME composition. After composition ends, submit explicitly again; nothing is sent automatically.

Deselecting the custom option can retain its draft without sending it. Clearing a selected custom answer keeps it selected, so enter valid text or deselect it. No selection, or a selected whitespace-only custom answer, prevents submission even when a multiple-choice question has other choices. Select the separate **Skip** button to leave a question unanswered.

The DSH summary counts answers received. Even **1/1 answered** can omit skipped or expired questions. Expand the plugin’s question record in the same step to check the total, selections and custom answers. If the agent mistakes an answer for a comment or a skip, correct it in the original session.

The plugin preserves submitted custom text and line breaks. Unselected options and drafts aren’t included. DSH may move a long answer out of the conversation and leave only a preview. An incomplete question record doesn’t mean the agent received nothing. Check the available counts and question statuses. Keep a separate copy of important long answers before submitting.

### Deadlines, extensions, and late answers

Questions from one call share a deadline, 180 seconds by default. When the wait ends, the tool returns only answers the user actually submitted. Expiry and an explicit skip produce a separate status notice. The tool result omits unanswered questions rather than inserting `selected=[]` placeholders. The read-only record may omit the notice, and the model may not be able to distinguish it from a user message by source. Neither expiry nor skipping grants permission. If a decision is needed, check the original session.

For more time, choose **Extend wait**. By default this adds 180 seconds to each batch still waiting in that session when you click. It does not reopen expired batches or extend new ones that arrive later. Check the updated countdown for each batch. With a slow connection, a batch that arrived just before you clicked may not get the extension.

**Each batch gets at most one automatic extension, 180 seconds by default.** Check the countdown when you first tab into the answer area, choose an option, open **Custom answer** or edit an answer. A manual extension doesn’t use this allowance. Switching questions or tabs, reloading or reconnecting won’t renew it.

The panel doesn’t request an automatic extension while disconnected. Restoring the draft or focus doesn’t trigger one. After reconnecting, actively entering the answer area or editing can trigger it only if the batch is still waiting, you can answer and the extension has not been used. Editing a draft neither submits it nor grants permission.

A timed PTC program can end before its question expires. Extending the answer window doesn’t extend the program’s time limit. Options with the same label can be indistinguishable within that program, even if their descriptions differ. Ask for distinct labels if the program will act immediately. It must not act on an ambiguous choice.

After the wait, expand a question that still accepts answers and submit or skip it. Check the original session for **Late answer** or **Skipped after time ran out** and the question ID. This can start another turn in an idle session. A running session can process it at a later step. If the notice is missing, check the original session instead of submitting again.

### Missing acknowledgement or failed submission

After submitting or skipping, check the notice for that question. Success notices are brief and may appear below the remaining questions. Scroll down inside the panel to see them. “Submitted” confirms acceptance for that question, not delivery of the whole batch to the agent. If you miss the notice, don’t submit again. Check the question record in the original session once the batch finishes normally. For a late answer, check its notification. For an extension, check the time left for each batch.

Select **Close** on a success notice or **Dismiss** on a failure or an unconfirmed result. A focused receipt with a close button also accepts Escape. Closing a notice doesn’t withdraw or resend the request. If you see only “Checking the result”, wait. After you close the last receipt, focus may not return to the message box. Tab to the message box or click in it before typing.

**If the outcome is unconfirmed, keep a copy and don’t click repeatedly.** After a reconnect or a reload in the same tab, the plugin checks the original action without automatically resending it. Check the question record and what the agent actually received. Retry only when the previous action is confirmed not to have taken effect and the panel allows it. Check the remaining time before trying another extension.

**Answer draft** shows the choices and text at the time of the action. Unselected custom text isn’t submitted. An **Unsubmitted answer draft** was never submitted. If you can no longer answer in the panel, copy what you need into a reply in the original session. To remove just that draft, select **Delete draft** and confirm.

Late answers are not permanent. When a new batch arrives, questions more than 24 hours past expiry are cleared. Disabling, uninstalling or restarting can remove questions too. Reply in the original session if an answer is still needed. A canceled question is not an active wait.

If a question call is rejected as a whole, check that questions is an array and that no question has duplicate options with identical labels and descriptions. The same label with different descriptions is allowed. A multi-question batch is not partially handled.

### A command should have produced output, but did not

`silentFailureGuard` is off by default. Enabling it adds command diagnostics, tool-description warnings, and operating instructions for presets in **Presets**. It reminds the Agent to check execution rather than replacing host execution logs.

Some restricted environments block commands before process startup when they capture output, for example through variable assignments, subexpressions, `2>&1`, or output redirection. An executed command can also leave no visible output because it was captured. Empty output alone proves neither success nor non-execution; a multi-statement command may have executed only its earlier statements.

When the guard is enabled, a command that captures output can report that execution was not confirmed if the output is empty and the other diagnostic conditions are met. A zero exit code does not suppress that warning. The warning is not a failure verdict; check the exit information and actual effects.

Check in this order:

1. Check the job’s exit information and expected effects. If output was redirected, check the destination first. PowerShell’s `$LASTEXITCODE` is useful for an external program only in the original process. A new command won’t retrieve the previous process’s value, and cmdlets need not set it.
2. If the execution channel is still in doubt, run a separate harmless probe without capture, such as `Write-Output EXEC_CHECK`, and inspect host logs as needed.
3. Decide what to do from the findings, whether the operation is safe to repeat, and the current authorization. Rerunning the original command is not the channel check. Wider permissions still require the current tool's escalation conditions and host approval; a warning does not add permission.

## 7. Advanced composition

This section is for authors editing DSH composition and custom presets. For ordinary installation, choose a shipped preset. Prefer the settings page for waiting, language, and question settings.

### File configuration and migration

In a DSH composition, each row declares a plugin by `name` and configures it through `config`. When writing a preset, distinguish these rows:

- **Host configuration row**, `async-tools-host`: provides shared settings, the settings page, and question handling. It has no `toolName`. Put default settings in this row’s `config.settings`.
- **Tool rows**: these belong in the preset’s plugin list. `config.toolName` selects the tool each row registers.

To supply defaults for settings in section 2, edit the target profile's overlay rather than installed package files. First establish the DSH_HOME actually used by the target instance. The default is `.dsh` under the OS user's home, but service launchers can set another directory; the current terminal's default does not establish the instance's directory.

1. Finish active work. Locate `<actual DSH_HOME>/profiles/<profile>/cordis.patch.yml` and back it up outside the configuration directory. Don’t edit the root configuration generated by DSH.
2. Find the overlay item with ID async-tools-host, or add the example below if it has no overlay yet. With an existing item, merge values into its config.settings and **retain other settings already present**. The host replaces the entire config rather than deep-merging it. Do not append a second overlay for the same ID that would discard existing defaults.

   ```yaml
   - id: async-tools-host
     config:
       settings:
         agentLang: zh
         defaultYieldMs: 30000
   ```

3. Finish active work before making changes. After saving, wait for DSH to load the edit, check the effective values and verify behavior in a new session. If there’s also a shared file, see [Settings stored in multiple files](<#settings-stored-in-multiple-files>). This line does not migrate 0.2.x fields. Use section 2 to choose settings afresh.

### Create a custom preset from the complete preset

If no custom preset exists yet, copy a complete shipped preset. This retains the basic services needed by commands, children, and workflows instead of building an empty shell from a few tool rows.

1. Open the packaged [complete asynchronous preset](<../presets/dsh-async.patch.yml>). Copy its entire `- insert:` declaration, including the complete config.plugins list inside it.
2. Locate the target profile overlay described above. Keep its existing contents and append the copied declaration as a new top-level list item; do not replace the file.
3. Change only the outer preset declaration's identity: replace its row id, preset-dsh-async, with a unique value such as preset-my-async. Change its config.id from dsh-async to my-async and config.name to a new display name; description can also be changed. Keep all contents of config.plugins. Do not globally replace dsh-async or insert another preset using the original IDs.
4. Finish active work, save, then reload as required by the host. Create a session with the new preset. Expect five tools at default settings; check any disabled entries against your saved choices.
5. Select my-async under **Presets** in the plugin settings and save to give the preset asynchronous operating instructions. Refresh the list if the new candidate has not appeared. Silent-failure warnings and the question panel still need their respective switches.

A complete copy keeps `inject: [asyncToolsHost]`, a dependency on the service provided by this plugin’s host component. If the component is off, a preset keeping this dependency waits for it. A custom preset need not be listed among the package’s components. Check the preset list and a new session separately.

### Mount all five tools in an existing custom preset

**Check job notifications first.** When adopting the plugin’s wait and result delivery together, explicitly set `config.inlineOutputBytes` to `0` on this preset’s `@deepseek-ai/dsh-tool-jobs` row. Preserve its other settings. Omitting this key or using a positive number can let the host consume a one-time result while preparing a notice. This change isn’t needed for a standalone tool such as model discovery. Restore the previous value if you stop using this combination.

Use these steps only with a direct-call preset. Refer to the [complete preset](<../presets/dsh-async.patch.yml>) in the same archive. First check that job management, child controls and the required services are already present. Otherwise copy the complete preset as described above.

**On rc.3 and rc.4, check the tool list too.** If the `@deepseek-ai/dsh-tool-registry-native` row sets `config.allow`, check that it lists the five tools and the management tools the preset needs. An empty list (`[]`) allows no direct tool calls. Omitting the list is different. Don’t remove existing restrictions just to make new tools appear.

1. Merge the complete `async_run`, `async_wait`, `async_agent` and `async_list_subagent_models` rows into `config.plugins`. Keep `name`, `inject` and `config` on each row. Copying `toolName` alone is insufficient.
2. Put the complete `async_workflow` row inside the `delegation` group that provides `workflowEngine`. Keep `workflow-ptc` and the isolation settings. The bundled engine uses `provider: spawn` and `maxConcurrentAgents: 8`. Merge existing rows or groups in place, without duplicating registrations. Adding async tools does not automatically disable synchronous creation tools.
3. Finish active work, save and reload. Start a new session. Check the five default tools against your current settings. Confirm `job_output` and `wait_agent` are hidden and `job_list` and `job_kill` still work. Don’t assume the same hiding applies inside a PTC preset that exposes only `run_code`.
4. Select the preset under **Presets** and save for usage guidance. Command diagnostics and async questions have separate switches. Selecting a preset doesn’t install tools.

### Child defaults and selectable presets

These fields belong in the **async_agent tool row's config**, alongside toolName—not inside settings or in Agent call arguments. Reload as required for composition changes.

| Field | Type and purpose |
| --- | --- |
| `agentOptions` | Object with optional provider, model, reasoningEffort strings and positive integer maxTokens, at most Number.MAX_SAFE_INTEGER |
| `agentPreset` | Nonempty default child preset ID; inherits the parent preset when absent |
| `allowedAgentPresets` | Selectable nonempty preset IDs; if provided, requires at least one entry with no duplicates. A simultaneously configured agentPreset must belong to it |

For example, retain the original `async_agent` row and its `inject` list. Merge the following into that row’s `config`. Both `reviewer` and `writer` must already exist, and the backend must support independent preset selection.

```yaml
toolName: async_agent
agentPreset: writer
allowedAgentPresets: [reviewer, writer]
agentOptions:
  maxTokens: 4096
```

The tool exposes agent_preset only with a configured allowed list and a backend supporting independent preset selection. This differs from boundPresets: the former lets the parent choose a child preset; the latter determines which sessions receive package auxiliary features. An absent allowedAgentPresets hides the choice; an empty array is invalid.

Look up the exact IDs before setting defaults. Use `provider`, `model` and `reasoningEffort` under `agentOptions` in the tool row. In call arguments, the effort is `reasoning_effort`.

1. An explicit provider and model take precedence and are checked against current permissions. Without an explicit effort, the selected model uses its default effort rather than inheriting the parent’s.
2. Otherwise, route fields in the tool row override backend defaults. When the row supplies neither provider nor model and the backend has no route defaults, the plugin also checks DSH’s default route for subagents.
3. If there is no applicable default route, DSH’s inheritance rules apply. Omitting arguments does not guarantee the parent’s model. Check the actual route in the creation receipt.

### Development links

Before editing the source, check out the commit on `adapt/dsh-0.3.0-alpha` that matches the installed archive. Link a checkout only in a dedicated instance where it can resolve the matching host dependencies. Never point a daily-use instance at a tree under active edits. Verify settings, presets and tools as in section 1.

## 8. Disable, recover, and report problems

**Check pending questions first.** If you just want DSH to handle new questions, turn off **Enable async questions** and save. You can still answer questions already in the panel. Disabling `async-tools-host`, disabling the whole package, or uninstalling the plugin cancels entire batches still waiting for answers. Even if the panel says **Answer submitted for this question**, the agent may not have received the batch. The late-answer panel also disappears. Finish any pending questions, check whether the entire batch reached the agent, and save a copy of any drafts you need.

Disable or uninstall in this order:

1. Use job_list to inspect active jobs, read and save needed results, and use job_kill to explicitly stop unwanted jobs. Stop children separately with interrupt_agent. Removing tools does not automatically stop session work.
2. Change the default preset in DSH settings. If it still points to dsh-async or dsh-async-create, new sessions fail with `agent-preset/not-found` after removal; the host does not clear the selection automatically.
3. In the target profile’s plugin manager, disable or remove the package’s bundle declaration and installed dependency, then follow the host’s prompts. Restarting can terminate active processes, so confirm that tasks are ready first. For CLI operations, use the management instructions for the exact DSH version.
4. Start a session and check that another preset works. For `agent-preset/not-found`, clear or reselect the default and start a new session.

Turning off `async-tools-host` puts previously enabled bundled presets into **Waiting for dependencies**. New sessions can’t select them. A custom preset follows this switch if it depends on `asyncToolsHost`. Open sessions may still be running. Don’t rely on automatic delivery after disabling the plugin. Deleting a development link does not unload a running plugin.

**Preset missing when you reopen a session?** Changing the default only helps new sessions. If DSH needs to reload an existing session, first restore its original preset and dependencies. For a bundled preset, check that the package is installed and enabled and that `async-tools-host` and the original preset are both active. Then reopen the session and check its tasks, goals, and [goal continuation permission](<#resume-a-paused-goal>).

Report through [project issues](<https://github.com/MC5Spear/dsh-async-tools/issues>). Include full plugin, DSH, and Node versions, OS, preset, relevant settings, and a minimal harmless reproduction. For background problems, keep job_id/agent_id, event order, actual exit information, and relevant logs. Do not repeat destructive commands just to gather a report.

Commands, output, and environment information can contain secrets. Remove tokens, cookies, passwords, private URLs, and secret environment values before publishing. Workflow error details can include local paths. Share only the sanitized excerpt needed for diagnosis.

The project is personally maintained: issues are accepted, external PRs are not, and there is no fixed response or repair schedule.

Documentation maintenance follows the [documentation principles (Chinese)](<documentation-principles.md>).

## Settings stored in multiple files

For example, if your profile enables goal continuation and your DSH user configuration sets only the interface language, the plugin uses both settings. A setting can take effect even when this page can’t remove it from its original file. See [known issues (Chinese)](<issues.md#目标和设置>).

**You don’t have to merge files.** If the current value works for you, keep it. If you emptied a field and now can’t save, select **Undo clear** beside that field. Check your remaining changes and the save location before saving.

If the save location changes while you’re editing, check the new location and affected items. Only value changes can move to a new location. Note any pending clears or repairs, undo them, and handle them at the original location separately.

If the remaining changes belong in the new location, select **Review edits for the new location**. This step does not write to disk. Select **Save** only after the review succeeds. If the button is unavailable or the review fails, keep a copy of the draft and check the current values and their sources. Changes to the DSH user configuration may affect other profiles. Don’t save there if you want to change only this profile.

### Why can I change a value but not clear it?

Settings in the current profile apply only to that profile. The DSH user configuration lives in the DSH home directory (`DSH_HOME`) and can be shared by several profiles. The settings page can save this plugin’s changes to only one file at a time.

Suppose the current profile turns off goal continuation and the user configuration sets only the language. If this page saves to the user configuration, changing the switch could affect other profiles, but it cannot remove the original setting from the current profile. **Turning the switch off** keeps the feature off. **Clearing the custom value** lets another configuration determine the value, which might turn the feature on. Setting the same value again doesn’t clear it.

### How can I ask an agent for help?

1. Under **Async tool settings**, select **See why** beside the affected setting. Compare **Setting comes from** with **This page saves to**. The first identifies the source of the saved value, the second the destination for edits.
2. Select **Copy help request**. If the browser can’t copy the text, select the text shown below and copy it manually.
3. Paste it into a conversation, review it, and add what you want to do. For example: “Restore inheritance for this profile only. Leave other profiles unchanged.” Send it when ready. You don’t need to attach the full configuration file.
4. The request asks the agent for advice first. Copying it doesn’t send anything or change settings. The agent might not be able to read local files. Leave the files unchanged if you’re unsure which profiles an edit would affect.

### How do I back up, clear and restore one setting?

1. Under **See why**, check the **original file** and **Setting key**. The profile directory and `DSH_HOME` may each contain a file named `cordis.patch.yml`. Check the full location, not just the filename. Don’t edit the copy in the plugin installation directory. Stop if the location or the value that would take effect is unclear.
2. Finish any other edits on the page and note the current effective value. In your file manager, copy the original file outside the configuration directory and note its original location. Don’t save settings from another page at the same time.
3. Open the original file in a text editor. Find `async-tools-host` and look under `config` → `settings` in that entry. For example, `agentManageGoal: false` explicitly disables goal continuation. If you intend to restore inheritance and there are other settings under `settings` besides `_asyncToolsOverride`, remove just that line. Leave other entries and indentation unchanged. If this is the last setting, the key occurs more than once, the value spans multiple lines or the structure differs from the example, stop before saving and ask an agent to review it as described above. Don’t delete the plugin entry.
4. Save the file, wait for DSH to load the configuration, then reopen the settings and check the source, **Customized** indicator and effective value. The value may stay the same after a successful clear. If loading fails, the result is uncertain or the change affects unexpected profiles, don’t edit more files.
5. To undo the edit, first confirm that nothing else has changed since the backup. Restore the backup to its original location and check the setting after DSH reloads. If there are other edits, compare the files and undo only your change rather than overwriting newer work.

### What is the configuration marker `_asyncToolsOverride`?

When an entire plugin configuration equals the inherited value, DSH may delete the user’s explicit selection from the file. This package keeps that source using an internal marker, `_asyncToolsOverride`, under `config.settings`: for example, when you explicitly chose `agentLang` equal to the inherited value, removing the marker could make DSH discard that explicit choice. It stores no setting values, is not an editable user setting, and does not appear on the settings page. Do not add or change it by hand.

When the last custom value is cleared and saved, the package removes the marker if it is no longer needed, and the entire plugin entry may disappear. When editing the configuration file by hand, do not delete the marker: an explicit selection equal to the inherited value could otherwise be treated as unset, and its source becomes hard to determine when restoring.

To simplify future edits, group settings that apply to the same profiles. Keep profile-specific settings in the current profile. Put only shared settings in the DSH user configuration.
