# User reference

[中文](<user-reference.md>) · [English home](<../README.en.md>)

This guide covers `0.2.15-alpha.2+dsh.0.3.0`. Before updating, [check your presets and tool permissions and back up your settings](<#update-the-plugin-on-this-line>). Settings from DSH 0.2.x are not migrated.

Jump to a topic:

- [Installation and prerequisites](<#1-installation-identity-and-prerequisites>) · [First task and settings](<#2-first-use-and-settings>)
- [Five core tools and `async_goal`](<#3-tool-arguments-and-results-for-the-five-tools>) · [Wait states, continuation, and recovery](<#4-wait-states-and-direct-delivery>)
- [Model discovery and subagent delegation](<#5-model-catalogs-authorization-and-inheritance>) · [Async questions and silent failures](<#6-question-takeover-and-silent-failures>)
- [Goal continuation](<#resume-a-paused-goal>) · [Token optimization for lightweight models](<#token-optimization-for-lightweight-models>)
- [Custom presets and file config](<#7-advanced-composition>) · [Disable, uninstall, and bug reports](<#8-disable-recover-and-report-problems>)

## 1. Installation identity and prerequisites

| Item | Requirement |
| --- | --- |
| Plugin version | `0.2.15-alpha.2+dsh.0.3.0` (alpha trial, pre-release tag `v0.2.15-alpha.2`) |
| DSH versions allowed to load the plugin | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5` (same archive; later RCs and final `0.3.0` are not included) |
| Node.js | `^24.22.3 \|\| >=26.13.1` (Node 25 is not supported) |

### Prerequisites for reusing host dependencies

The plugin reuses dependencies already shipped with DSH (such as `@deepseek-ai/schemastery`), listing them as optional peer dependencies so the package manager won’t install a duplicate host tree. Its only direct dependency is `zod@4.6.6`, and it defines no install scripts (`preinstall`, `install`, `postinstall`, or `prepare`).

> **Testing layout note:** Keep a new instance’s `DSH_HOME` outside any source folder also named `dsh-async-tools`. If `async-tools-host` starts disabled and you enable it later from the plugin manager, DSH may try to load the parent source directory instead of the installed package.

### Usage limits and saving results

**Tested for this update: DSH `0.3.0-rc.5` on Windows.** After installing `0.2.15-alpha.2` in an isolated instance, we checked the plugin and its settings in Chrome and selected each preset. When a live model ran a long command, **Background tasks** still showed it running after the initial wait ended. Once it finished, `async_wait` returned the same output shown on the page.

**Results for `rc.1` through `rc.4` and Linux come from `0.2.15-alpha.1`. We did not repeat those tests for this update.**

- On all four RCs, settings survived an update from `0.2.14-alpha.2` with DSH stopped on Windows, a Debian 13 VM, Docker, and rootless Podman.
- On `rc.4`, we tested questions with a live model in all four environments and background commands on Windows and both container engines. We tested the web interface mainly in Chrome on Windows, simulating IME composition in the browser. Linux question tests used the service API.
- Saving settings through the web interface in Docker and running background commands directly on the Debian VM remain unverified. We have not tested macOS or remote execution.

**Answering questions and saving results:**

- **Async questions:** On the last question, **Skip & submit** sends your earlier choices too. Use the arrows to review them first. See [Answer, navigate and skip](<#answer-navigate-and-skip>).
- **Save important results early:** For truncated output, [continue reading the missing part](<#shortened-output-or-deferred-entries-continue-reading>). A [recovery copy](<#a-tool-result-may-not-have-arrived-request-a-recovery-copy>) may be available only when delivery is uncertain, for up to 30 minutes. Don’t rely on it after restarting, uninstalling or clearing a session.
- **Continue reading instead of rerunning:** If a background command finished with truncated output, a pending-result notice, or a read error, follow up with the original `job_id` or check the session transcript. Don’t infer output from the job name, and avoid rerunning commands with side effects.
- See [known issues (Chinese)](<issues.md>) for the full status list.

### Install, pin a source, and check the version

Install the current pre-release tag from GitHub (switching to a newer tag updates in place while keeping your settings), or use the alpha branch or a local `.tgz` archive (open **Plugins** → **Add plugin**, paste the GitHub address or absolute `.tgz` path into **Package name or address**, click **Install**, then **Enable now**). To build an archive from source, run `npm pack --ignore-scripts` at the repository root. See [Install and enable](<../README.en.md#install-and-enable>) for CLI examples. After installation, follow the documentation for the version shown at the top of the plugin details.

- **Current pre-release tag (recommended for in-place updates):**
  ```text
  github:MC5Spear/dsh-async-tools#v0.2.15-alpha.2
  ```
- **Follow the alpha branch (for a first-time install):**
  ```text
  github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
  ```
- **Pin the older `0.2.14-alpha.2` build (`rc.1` through `rc.4` only):**
  ```text
  github:MC5Spear/dsh-async-tools#381e6d8126fa00643754cdd13de265dc4d5ae2f5
  ```

Or install from the CLI (using the `web` profile as an example):

```powershell
# Current pre-release tag (recommended)
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#v0.2.15-alpha.2

# Follow the alpha branch (for a first-time install)
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# For rc.1 through rc.4 only: pin the older 0.2.14-alpha.2 build
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#381e6d8126fa00643754cdd13de265dc4d5ae2f5
```

To pin a different build, copy its 40-character commit ID from the [branch commit history](<https://github.com/MC5Spear/dsh-async-tools/commits/adapt/dsh-0.3.0-alpha>) and put it after `#`.

### Update the plugin on this line

**Update the plugin to `0.2.15-alpha.2` before moving to DSH `0.3.0-rc.5`.** If you’re already on `rc.5`, install or keep `0.2.15-alpha.2`. Plugin `0.2.15-alpha.1` supports only `rc.1` through `rc.4`.

**If you’re updating from a version older than `0.2.15-alpha.1`, review tools you turned off.** Since `0.2.15-alpha.1`, the plugin no longer hides scheduling, workflow, plugin management, marketplace or Cordis tools based on per-preset `tools` entries. Check your preset and DSH permissions first if you need to restrict access. Saved guidance choices carry over; see [Token optimization for lightweight models](<#token-optimization-for-lightweight-models>).

**Before either type of update**, finish active tasks, save important results and drafts, note the installed version and source, and keep the old archive or pinned commit. Back up any `cordis.patch.yml` files in the current profile and shared DSH user configuration.

**Only roll back if the older plugin supports your current DSH version.** Reinstall that build in the same profile and restore the matching settings without overwriting later changes for other profiles. Check whether the old tool restrictions apply again.

- **GitHub installs** do not auto-update with the branch, and reusing the same branch address (`#adapt/dsh-0.3.0-alpha`) makes DSH report the plugin as already installed. To update in place while keeping your settings, replace the part after `#` with the newer pre-release tag (such as `#v0.2.15-alpha.2`) or a newer commit ID and install it again. To keep using the branch address instead, [uninstall the old build](<#8-disable-recover-and-report-problems>) first, then install again.
- **Local `.tgz` archives:** Stop the DSH instance you’re updating, then run the command below with the same `DSH_HOME` and profile. Replace `web` with your profile name if different. If upgrading from `0.2.13-alpha.3`, update the plugin on `rc.1`/`rc.2` before upgrading DSH.

  ```powershell
  dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the new archive>"
  ```

  Restart the instance and verify the version, presets, and saved settings.

### Check what loaded

Open the plugin’s source details to confirm the version and verify that **Async tool settings** appears. By default, `async-tools-host` and the two presets (`dsh-async` and `dsh-async-create`) are enabled.

Start a session in either preset and check that the agent sees the five core tools: `async_run`, `async_wait`, `async_agent`, `async_workflow`, and `async_list_subagent_models`.

### Installation troubleshooting

If downloading from GitHub fails, verify the [full address](<#install-pin-a-source-and-check-the-version>) (including everything after `#`), check network access to GitHub, or install from a local `.tgz` archive.

#### Installation script-approval troubleshooting

This plugin has no install scripts of its own. If DSH reports **Install scripts need permission** (`ERR_PNPM_IGNORED_BUILDS`), another dependency in your profile requested build scripts. Script approval runs with the local account running DSH and persists in the profile (separate from agent command sandbox approvals):

1. Click **Show install details** to inspect the exact package names, versions, and error.
2. Verify which dependency introduced each script and whether it’s needed; cancel and check with your administrator if unsure.
3. Only click **Allow these scripts and retry** once you trust the listed packages.

#### Missing settings, presets, or tools

Check in order:

1. Confirm your DSH version is supported and inspect load logs for version or dependency errors.
2. In the plugin manager, confirm both the installed package and its bundle declaration are enabled (installing the dependency without enabling the bundle omits the host row and presets).
3. If you just changed composition declarations, save work in progress, reload the instance as prompted, and reopen the page. Ordinary settings saves need no restart.

## 2. First use and settings

### A first task

Start a session with `dsh-async` (general coding) or `dsh-async-create` (includes DSH plugin and preset authoring tools). Both provide the five async tools while keeping DSH’s non-blocking management tools (`job_list`, `job_kill`, `send_message`, `interrupt_agent`).

On Windows PowerShell, try asking the agent:

> Demonstrate background execution without modifying files, accessing the network, or creating subagents. Run `Write-Output SHORT_OK` with `async_run`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with `yield_ms=20000`. Tell me the `job_id`, wait for it with `async_wait` (`wait_ms=30000`), and report the output and status of both commands. Include exit codes if shown.

For Bash on Linux, use `echo SHORT_OK` and `sleep 30 && echo LONG_DONE` instead. Keep the same wait arguments.

Here are the agent tool calls for the Windows example, not terminal commands:

```text
async_run(command="Write-Output SHORT_OK", description="Print a harmless test marker")
async_run(command="Start-Sleep -Seconds 30; Write-Output LONG_DONE",
          description="Wait then print completion marker", yield_ms=20000)
async_wait(targets=[{kind:"job", id:"<returned job_id>"}], wait_ms=30000)
```

The short command returns `SHORT_OK` immediately. The long command returns a `job_id` after 20 seconds, and `LONG_DONE` arrives once it finishes. A successful command may show **Finished** without an explicit exit code of `0`. For a nonzero exit, check both the status and code to distinguish a failure from a job someone stopped.

### Edit and save settings

1. Open the plugin in **Plugins** and scroll to **Async tool settings**.
2. Click any group heading to expand or collapse it, and click **?** for inline help.
3. After editing, use the bar at the bottom of the settings area. Click **Save** to apply changes or **Discard** to undo unsaved edits. If a value is invalid, use **Go to first error** to check the field.
4. Check that the pending indicator clears and reopen settings to verify the saved value. Ordinary changes don’t require restarting DSH.

If you see **Settings are read-only here**, don’t keep trying to save. For a configuration error, check which source supplies the affected setting. An extra file passed at startup can control the value. If you can’t identify the source or change it, ask the instance administrator.

Settings merge in descending priority: **user overrides** (shared DSH user config takes precedence over the current profile) → composition defaults → factory defaults. Click **Clear custom value** beside a field (or empty a customized input) and save to return to its inherited value.

Writes go only through DSH’s local loopback address. If a launch patch fixes a value or settings span multiple files, see [Settings stored in multiple files](<#settings-stored-in-multiple-files>).

### 2.1 Settings and configuration keys

**Commands and waits** and **Language** start collapsed. **Enter waits and extensions in seconds**, including fractions. Saving multiplies by 1,000 and rounds to whole milliseconds, so `12.5` seconds becomes `12500`. Readouts show up to two decimal places, or **Less than 0.01 s** for smaller positive values. Only the subagent status check interval under **Advanced settings** still takes milliseconds.

The table lists **file values** and ranges. The `yield_ms` and `wait_ms` tool arguments still take milliseconds. The legacy `defaultWaitMs` key is not an editable field.

| # | Group | Key | Chinese label | English label | Default | Type | Saved range & unit | When it applies |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Commands and waits | `defaultYieldMs` | 默认首次等待（秒） | Default first wait (s) | `20000` | number | 1–2147483647 ms | 20 seconds when `async_run` or `async_workflow` omits `yield_ms` |
| 2 | Commands and waits | `minYieldMs` | 首次等待下限（秒） | Minimum first wait (s) | `20000` | number | Same | 20 seconds by default; earlier completion returns immediately |
| 3 | Commands and waits | `maxYieldMs` | 首次等待上限（秒） | Maximum first wait (s) | `600000` | number | Same | 600 seconds by default; unfinished jobs continue running |
| 4 | Compatibility only | `defaultWaitMs` | — | — | `30000` | number | Same | Examples use this value within the current limits. `wait_ms` is still required |
| 5 | Commands and waits | `minWaitMs` | 单次等待下限（秒） | Minimum wait per call (s) | `20000` | number | Same | 20 seconds by default; `wait_ms=0` is unaffected |
| 6 | Commands and waits | `maxWaitMs` | 单次等待上限（秒） | Maximum wait per call (s) | `600000` | number | Same | 600 seconds by default |
| 7 | Advanced settings | `pollIntervalMs` | 子代理状态检查间隔（毫秒） | Subagent status check interval (ms) | `500` | number | Same | Fallback checks during a wait are at least 50 ms apart |
| 8 | What the agent receives | `maxResultChars` | 结果字符上限 | Result character limit | `12000` | integer | 1–1000000 (`String.length`) | Shared character budget per result batch (up to 10 entries), see section 4 |
| 9 | What the agent receives | `workflowProgressLog` | 向 Agent 发送工作流进度 | Send workflow progress to the agent | `false` | boolean | `true` / `false` | Include stage progress in background workflow results; UI records stay intact |
| 10 | What the agent receives | `fullCommandEcho` | 向 Agent 附上命令和脚本原文 | Attach the original command or script for the agent | `false` | boolean | `true` / `false` | Attach command/script text to background results (leave off for sensitive args) |
| 11 | Advanced settings | `jobKind` | 命令作业类型标识 | Command job type | `async-command` | string | Nonempty string (blank clears override) | Job type label for commands; doesn’t change execution |
| 12 | Advanced settings | `subagentProvider` | 子代理创建后端 | Subagent backend | `spawn` | string | Backend name (blank uses `spawn`) | Execution backend for `async_agent`, distinct from LLM provider |
| 13 | Advanced settings | `silentFailureGuard` | 提醒检查没有输出的命令 | Warn when a command may not have run | `false` | boolean | `true` / `false` | Checked presets only; empty-output diagnostics and warning, see section 6 |
| 14 | Language | `uiLang` | 插件界面语言 | Plugin interface language | `auto` | enum | `auto` / `zh` / `en` | Settings page, question panel, and other plugin UI (`auto` follows DSH) |
| 15 | Language | `agentLang` | 发给 Agent 的提示语言 | Language for agent instructions | `en` | enum | `en` / `zh` | Tool descriptions, parameter help, errors, and optional guidance; independent of `uiLang` |
| 16 | Presets | `boundPresets` | 适用预设 | Presets | `dsh-async`, `dsh-async-create` | string[] | Unique nonempty preset IDs (may be empty) | Selects presets for async instructions, diagnostics, async questions and lightweight-model guidance |
| 17 | Pending questions | `askTakeover` | 启用异步提问 | Enable async questions | `false` | boolean | `true` / `false` | Checked presets’ root-agent ordinary questions only; approvals/plan reviews stay with DSH |
| 18 | Pending questions › Time limits and extensions | `askTimeoutMs` | 初始等待时间（秒） | Initial wait for answers (s) | `180000` | number | 10000–600000 ms | 180 seconds by default. Enter 10–600 seconds for new batches |
| 19 | Pending questions › Time limits and extensions | `askExtendMs` | 每次手动加时（秒） | Time added per manual extension (s) | `180000` | number | 1–2147483647 ms | Adds 180 seconds by default to each running timer in this session |
| 20 | Pending questions › Time limits and extensions | `askAutoExtendMs` | 作答时自动加时（秒） | Time added when you start answering (s) | `180000` | number | 1–2147483647 ms | Up to once per batch, 180 seconds by default. See section 6 |
| 21 | Goal continuation | `agentManageGoal` | 允许 Agent 继续已暂停的目标 | Let the agent resume a paused goal | `false` | boolean | `true` / `false` | Lets top-level agent resume a paused goal (including user-paused); independent of **Presets** |
| 22 | Token optimization for lightweight models | `guidanceAndTools` | 关闭／全部开启／按预设自定义 | Off / On for all / Per preset | `mode: off` | object | `off` / `all` / `perPreset` and individual choices | Applies to checked presets starting with the agent’s next step |

Requests outside the configured range use the nearest limit. Keep `minYieldMs ≤ defaultYieldMs ≤ maxYieldMs`, `minWaitMs ≤ maxWaitMs`, and `pollIntervalMs ≤ maxWaitMs`. Compare the last two in the same unit: a maximum wait of `1` second allows a status check interval of at most `1000` milliseconds.

### Applicable presets: the list and feature switches

`boundPresets` controls which presets receive these four features (both bundled presets are checked by default):

| Feature | Required conditions |
| --- | --- |
| Async operating instructions (system prompt) | Preset is checked |
| Silent-command-failure diagnostics | Preset is checked and **Warn when a command may not have run** is on |
| Async question panel | Preset is checked and **Enable async questions** is on |
| Token optimization for lightweight models | Preset is checked and the chosen mode enables applicable guidance for it |

Checking a preset does not install tools—[mount the tools](<#7-advanced-composition>) first on custom presets. Clearing all presets and saving returns new questions to DSH without stopping running jobs or removing open questions in the panel. Goal continuation is independent of this list.

Click **Refresh** to reload DSH’s preset registry without saving or discarding edits. Missing or failed-to-load entries can still be unchecked.

### Resume a paused goal

After a DSH crash or model quota reset, an agent may resume running while its goal is still **Paused** (`paused`). Turn on **Async tool settings → Goal continuation → Let the agent resume a paused goal** (`agentManageGoal`) and save so the top-level agent in the original session can check with `get_goal` and resume that same goal with `async_goal` automatically.

- **Important:** This **includes goals you paused yourself**. Leave it off (the default) if you prefer resuming manually via DSH’s goal bar.
- The switch does not wake the agent or reset used rounds. Active (`active`), blocked (`blocked`), completed, or round-exhausted goals cannot be resumed.
- Available only to direct calls from the top-level agent (not subagents or PTC). It does not require checking the preset under **Presets**, as long as the preset exposes DSH’s native goal service.
- Checked fresh when preparing each request’s tool list. Turning it off won’t interrupt a request already authorized, while subsequent requests and retries won’t inherit permission.

If a goal stayed paused, check its status and remaining rounds in the goal bar, and confirm the setting doesn’t show **Current: Unknown** (config error or disconnect). Switching back to the default model or re-enabling the package does not require resaving the switch.

### Token optimization for lightweight models

These instructions can help lightweight models avoid reading the same file repeatedly or making separate calls for independent work. They may hinder stronger models. The text draws on [dsh-flash-presets](<https://github.com/LarryE135/dsh-flash-presets>). For the full feature set, including earlier context compression, install that project directly.

Select your presets under **Presets**, then choose a mode. A newly checked preset that hasn’t been saved yet appears in **Per preset** immediately, so you can set its mode and guidelines in one save:

- **Off** (default): Add no optional guidance. Saved per-preset choices are kept.
- **On for all**: For every checked preset, apply whichever of the 16 guidelines fit the current step. Expand **View all 16 guidelines** to read them.
- **Per preset**: Choose **Off**, **All on**, or **Custom** for each row. Choose **Custom** to select individual guidelines. If there’s no saved selection, you start with none checked; use **Select all** or **Clear all** to change the set at once, and **Text** to preview the wording in the current preview language. If you changed the preview language without saving, the preview says so. For example, choose **All on** for a preset you use with a lightweight model and leave others off.

Click **Save**. Changes apply on the agent’s next step in existing sessions. An enabled legacy configuration maps to **Per preset**; a disabled one stays off. Unchecking a preset stops its guidance but keeps the choices for later.

**To stop using guidance, select Off and save. Don’t clear the group.** Clearing the group removes the top-level mode, per-preset choices, and any legacy switch and tool restrictions stored with them. Rolling back the plugin won’t restore deleted restrictions. [Back up your settings](<#update-the-plugin-on-this-line>), then save or discard other changes before using **Clear custom token optimization settings**. Confirm and save the clear operation separately. The button may be unavailable when settings span multiple files.

Guidance uses `agentLang`. Instructions that require a tool are omitted when that tool is unavailable. With both call-grouping guidelines selected, direct calls get only the general wording and programmatic tool calling (PTC) gets only the PTC wording. If only the general guideline is selected, both modes can use it.

### Settings warnings and recovery

When the plugin detects an invalid value, it uses the default at startup or the last valid value at runtime. Other valid settings still apply. An invalid goal switch never reuses a previously enabled value. **defaultWaitMs (internal compatibility only)** refers to an invalid wait example from an older configuration, not the maximum wait. Check the source, clear the invalid override in the repair section and save.

If the minimum wait per call exceeds the maximum, lower the minimum or raise the maximum before saving. Files use milliseconds; the form uses seconds. For example, a saved wait value of `30000` marked for correction means 30 seconds, not 30,000. The input may already show the fallback in use, so check the original setting. If **Go to first error** doesn’t show the invalid preset mode, switch to **Per preset** to inspect it. Check the top-level mode again before saving.

If a config file contains multiple `async-tools-host` entries, clearing one value may reveal an earlier entry; check the effective value before clearing again. For cross-file limits, see [Settings stored in multiple files](<#settings-stored-in-multiple-files>).

## 3. Tool arguments and results for the five tools

These arguments are for agent tool calls, not terminal commands.

### 3.1 async_run

Runs a command. Short commands return output directly; longer commands return a `job_id` after the initial wait and keep running in the background.

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `command` | string | Required | Command string for the host’s PowerShell or shell |
| `description` | string | Required | 5–10 word progress summary |
| `yield_ms` | number | `defaultYieldMs` | Initial wait budget (ms), clamped to `minYieldMs`..`maxYieldMs` |
| `workdir` | string | Session current dir | Working directory for this command; relative paths resolve against the session dir |
| `sandbox_permissions` | string enum | Conditional | Exposed under a constrained executor for one-time retry of a just-denied command |
| `justification` | string | Paired with above | One-sentence reason wider access is needed |

Commands inherit session permissions and sandbox rules; escalation requires host approval and applies only to that call. Job states: `running` / `stopping` (keep `job_id` or check `job_list`), `completed` (exit 0), `failed` (nonzero exit or pre-launch denial), `killed` (terminated). If output is deferred, check status/exit code and [continue reading](<#shortened-output-or-deferred-entries-continue-reading>) by ID.

### 3.2 async_wait

Bounded wait for running jobs or direct subagents, or `wait_ms=0` to pull ready results immediately. Ending a wait never stops background work.

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `wait_ms` | number | Required, no default | Finite nonnegative number; positive values clamp to `minWaitMs`..`maxWaitMs`; `0` checks without waiting |
| `targets` | array | Optional | List of `{kind: "job" \| "agent", id: "..."}`, deduplicated up to 10 items |

Common calls:

| Goal | Call |
| --- | --- |
| Wait for any actionable message or job result | `async_wait(wait_ms=30000)` |
| Wait for a job to finish | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=30000)` |
| Wait for a subagent change | `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)` |
| Pull ready or deferred results now | `async_wait(wait_ms=0)` |
| Inspect one job and read new output now | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)` |

With `wait_ms > 0` and no targets, ready results return first; the call suspends only if active jobs or subagents exist for the caller, otherwise returning `no-work` right away. `wait_ms=0` shares a 1000 ms check window with no polling.

Waiting on a subagent reports state changes or incoming messages; the final answer arrives via DSH’s completion notice or child message (omitted from the notice if the child’s last action was messaging its parent). Always pass `agent_id` from `async_agent`, not a tree address from `list_agents`.

### 3.3 async_agent

Starts a resumable background subagent and returns `agent_id` and `address` immediately. Does not accept `cwd` (children start in the parent session’s workspace; mention subdirectories in `prompt`).

Each launch checks DSH’s live `subagent.maxDepth` setting (factory default `1`, allowing one level below root).

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `description` | string | Required | 3–5 word display label |
| `prompt` | string | Required | Task brief; default `spawn` children don’t see parent chat; `fork` children inherit completed turns only |
| `provider` / `model` | string | Conditional, paired | Exact LLM provider and model IDs (query first) |
| `reasoning_effort` | string | Conditional | Effort ID; requires both `provider` and `model` (omit for model default) |
| `name` | string | Optional | 1–32 lowercase letters, digits, or hyphens starting with a letter (`lead` reserved) |
| `agent_preset` | string | Conditional | Select from configured allowed presets (see section 7; off in bundled presets) |

Keep both identifiers straight: pass `agent_id` to `async_wait`, and `address` to `send_message` or `interrupt_agent`. The `subagentProvider` setting chooses the execution backend (default `spawn`), separate from the LLM `provider` argument.

### 3.4 async_workflow

Use only for explicitly requested workflows or large multi-agent orchestrations; use `async_agent` for one or two delegations.

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `script` | string | Required | Plain JS body with top-level `await` ending in `return` of JSON-serializable data |
| `meta` | object | Required | Required `name`, `description`; optional `whenToUse`, `phases` (`title`, optional `detail`/`provider`/`model`); no extra keys |
| `args` | object | Optional | JSON object exposed as `args` (wrap arrays in an object) |
| `yield_ms` | number | `defaultYieldMs` | Shares first-wait bounds with `async_run` |

Scripts coordinate subagents without filesystem, network, timer, or Node.js APIs, using five helpers:

| Helper | Behavior |
| --- | --- |
| `agent(prompt, opts?)` | Waits for a child and returns text or a schema-validated object (`null` on ordinary failure). `opts`: `label`, `phase`, `provider`, `model`, `schema` |
| `pipeline(items, ...stages)` | Streams each item independently through `(prev, item, index)`; ordinary failure sets the item to `null` and skips later stages |
| `parallel(thunks)` | Runs zero-arg functions concurrently and waits for all (`null` on ordinary failure) |
| `phase(title)` | Marks current stage (matching `meta.phases` `title`) |
| `log(message)` | Logs progress (included in background results only when `workflowProgressLog` is on) |

For structured output, pass an object-rooted JSON Schema in `opts.schema` (`type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf`, plus `description`/`title`/`default`/`examples`); the child must submit via `structured_output`. The example keeps a `null` for an ordinary failure so results stay in the order of `args.items`. Structured workflow results have not been verified with a live model in this release.

```javascript
const schema = {
  type: 'object', properties: { summary: { type: 'string' } },
  required: ['summary'], additionalProperties: false
};
return await pipeline(args.items,
  async (_, item) => agent(`Summarize this item: ${item}`, { label: 'Summarize item', schema }));
```

Missing `return` fails at runtime (use `return null` for an empty result). Hook misuse, unknown options, unsupported schemas, or exceeding total limits stops the script; after a concurrency failure, inspect started tasks before retrying.

### 3.5 async_list_subagent_models

Read-only browser and search for DSH’s subagent model catalog and per-tool selection permission. Never launches agents or runs inference.

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `provider` | string | Optional | An exact ID reads only that provider’s model catalog. Omit to list providers or search across all |
| `model` | string | Optional | Requires `provider`; returns exact details and reasoning efforts (omit `query`) |
| `query` | string | Optional | Case-insensitive match across IDs and names |
| `target_tool` | string | Optional | Creation tool to check (e.g. `async_agent`); optional if only one is recognizable |
| `page` / `page_size` | integer | `1` / `20` | Pagination, `page_size` 1–100 |
| `version` | string | On page 2+ | Pass `next.version` from the previous page; restart at page 1 if expired |

```text
async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
async_list_subagent_models(provider="<exact ID>", model="<exact ID>", target_tool="async_agent")
```

Check each model’s `verdict` (`allowed`, `notAllowed`, or `unconfirmed`). The query’s `basis` explains the decision. If `complete` is `false`, `failed_providers` lists providers that failed to load. Allowlisted IDs missing from the catalog can still be queried directly.

### 3.6 async_goal

Optional tool controlled by [goal continuation](<#resume-a-paused-goal>) for direct top-level agent calls only (not subagents or PTC). If a preset on `0.3.0-rc.3` through `0.3.0-rc.5` uses `allow` to restrict direct tools, include both `get_goal` and `async_goal`.

| Argument | Type | Required / default | Notes |
| --- | --- | --- | --- |
| `expected` | object | Required | Exact `id` and `revision` from the latest `get_goal` result |

Resumes only a `paused` current goal with remaining rounds (including user-paused goals). If a write outcome is uncertain, check with `get_goal` instead of retrying.

## 4. Wait states and direct delivery

### Understand why the wait ended

Check `reason` in `async_wait` records (`waited` shows whether the call suspended, not the job outcome):

| `reason` | Meaning and next step |
| --- | --- |
| `target-settled` | Target job ended; check its status, exit code, and output |
| `drained` / `checked` | Zero-wait check finished; no new output doesn’t mean failure |
| `budget` | Wait budget elapsed; review delivered output and decide next step |
| `user-steer` / `message` / `agent-change` | Interruption, message, or child update arrived (queued messages don’t interrupt) |
| `no-work` | No active work to wait for; report progress and end the turn if done |
| `unconfirmed` | Status check failed or timed out; recheck the same ID |
| `cancelled` | Wait call was cancelled; background work may still run—check `job_list` |

Child states `running` and `idle` aren’t final answers; `unknown` means unconfirmed. Follow up with `send_message` or stop with `interrupt_agent`.

### Stopping a job

Open **Background tasks** in the session (on the right in wide windows). Expand the job, click the stop icon, then click the red **Stop** button to confirm. You can also ask the agent to call `job_kill`. Check the final status for that job ID: a stop request alone doesn’t mean the job has stopped. Stopping one job doesn’t end the session. Stopping a workflow may also cancel its child tasks.

### Normal results arrive directly

Output arrives in the original session with the initial call, an `async_wait` result or a completion message. Each job’s name, ID and status appear above its output. Names can repeat, so use the ID to tell jobs apart. Titles and status lines follow the interface language. Command output stays as written; details such as exit codes may be explained in the agent instruction language. Normal output is delivered once, so save important results early.

### Shortened output or deferred entries: continue reading

If you see **Job result pending**, “characters omitted” or “Use async_wait”, there’s no need to type a command in a terminal. Tell the agent in the original session: “Use job ID … to read the missing part. Don’t rerun the job.” If you already have the beginning and end, the missing part goes in the middle. To adjust the limit for future results, open **Async tool settings → What the agent receives → Result character limit**.

Each batch contains up to 10 entries sharing `maxResultChars` (12,000 by default). The agent can request the missing part like this:

```text
async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=0)
```

Without a full ID, call `async_wait(wait_ms=0)` or look it up with `job_list`. Deferral isn’t data loss—the allowance refreshes on later steps, and “The omitted section has now been read” covers only that segment while a running job may keep emitting output. If a card only shows a truncated fragment or a pending-result placeholder, read more with the original ID instead of inferring output from the job name. Truncation, deferral and continue-reading hints follow the agent language, while card titles and status lines follow the interface language.

`fullCommandEcho` is off by default; when enabled, attached command text shares the character budget, and the full command always remains visible in the UI’s tool-call record.

### A tool result may not have arrived: request a recovery copy

If a call was cancelled before the agent received generated output, look up the `job_id` via `job_list` and request a recovery copy with zero wait:

```text
async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)
```

- Unread content arrives first; otherwise, unconfirmed deliveries return a copy marked “may duplicate” (compare with what you already have). Confirmed deliveries aren’t replayed.
- Recovery copies last up to **30 minutes** (10 read slots per agent; 16 MiB separate recovery buffer). If slots are full, read earlier pending `job_id`s first. Copies don’t survive restarts, uninstalls, or session cleanup.

### The host reports lost buffering: inspect known retained paths

If DSH reports retained spill files, inspect those paths. Long path lists split across batches (~2,000 chars each); call `async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)` to retrieve remaining chunks before assembling the path. Temporary files may be cleaned up, so avoid rerunning commands with side effects if no path remains.

## 5. Model catalogs, authorization, and inheritance

### Discover, create, and wait

Omit model arguments to use defaults or inheritance. When you need an explicit route (and the backend supports it):

1. Query for your target creation tool:
   ```text
   async_list_subagent_models(query="coding", target_tool="async_agent", page_size=20)
   async_list_subagent_models(provider="<provider ID>", model="<model ID>", target_tool="async_agent")
   ```
2. Verify `verdict` is `allowed` (policy permission only; doesn’t guarantee live credentials).
3. Pass exact `provider` and `model` (plus optional `reasoning_effort`) to `async_agent`:
   ```text
   async_agent(description="Review one isolated item", prompt="<complete task and deliverables>",
               provider="<provider ID>", model="<model ID>")
   ```
4. Keep `agent_id`, do independent work, and call `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)` when ready.

### Current policy and refusals

Subagent model selection is controlled by DSH’s global switch and allowlist. `async_agent` reads live policy before every launch, so saved changes apply immediately to existing sessions without affecting running children.

- With selection off, explicit `provider`/`model`/`reasoning_effort` calls are rejected; omitting all three still uses defaults or inheritance.
- Verdicts apply per target tool and current step: a tool disallowed in the current step returns `notAllowed` (or `unconfirmed` if unchecked), returning catalog info without runnable creation examples.
- `async_agent`, native DSH delegation tools, and workflow `agent()` hooks follow separate policy rules (for example, native tools may still permit the parent route when global selection is off, whereas `async_agent` rejects explicit selection).

See [child defaults and selectable presets](<#child-defaults-and-selectable-presets>) for preset-level defaults.

## 6. Question takeover and silent failures

### Enable the panel and find questions

DSH handles questions by default. To use the async panel, select the presets you use under **Async tool settings → Presets**. Under **Pending questions**, turn on **Enable async questions** and save. The main agent’s questions appear above the message box in the original session.

DSH still handles subagent questions, plan reviews, approvals, Computer Use first-use notices (`0.3.0-rc.3` through `0.3.0-rc.5`), and requests from other plugins that set their own deadlines.

- Click **Questions** above the message box to expand the panel and **Collapse question panel** to hide it. Collapsing neither pauses the timer nor submits answers.
- You can keep typing and queueing messages for the next turn without submitting answers or extending the timer.
- **Answer drafts are local to the browser tab.** When you switch sessions and come back or reload the same tab, check the restored choices and text. A new tab can show the same questions without your draft. Continue in the original tab and save important text before closing it.
- If a native approval temporarily hides the message box, check the session again once the approval closes.
- Normally, use the stop icon next to the message box. If a draft hides it and **Stop current turn** appears in the panel, click once to read the consequences and again to confirm. This cancels the waiting batch without stopping background jobs.

### Answer, navigate and skip

The panel shows one question at a time. Use the arrows by the question number to review your choices. **Moving to another question doesn’t send your answers.** Submit the batch before the timer runs out, or [answer one question at a time afterwards](<#deadlines-extensions-and-late-answers>).

- **Single choice:** Before the deadline, clicking a listed option advances to the next question if there is one. After choosing with the keyboard, select **Next** to continue. Recommendations aren’t preselected. A custom answer replaces your previous choice. Clearing the text won’t restore that choice.
- **Multiple choice:** You can select listed options and a custom answer together. Choose **Next** to move on and submit on the last question.
- **No listed options:** Type directly in the box. There’s nothing to check. An empty or whitespace-only answer doesn’t count.
- **Keep a draft on a question with options:** To keep custom text without sending it, deselect the toggle to its left. Clicking the text box or typing nonblank text selects it again. Clearing the text deselects it. If you select a blank custom answer, enter some text or deselect it to continue, even if you’ve also selected a listed option.

Enter inserts a line break in the answer box. Pressing the submit button while choosing characters with an input method won’t send your answer. Finish composing, check the text, then click **Submit** or **Answer this** again.

| What you want to do | What happens |
| --- | --- |
| Respond to a single question | **Submit** sends the answer. **Skip** immediately declines to answer. |
| Skip an earlier question | **Skip** marks it for now. You can go back and change your mind before submitting. |
| Skip the last question | **Skip & submit** immediately sends earlier selected answers and skips along with your decision to skip this question. If you’ve missed a question, **Skip** marks only the last question and takes you back to the missing one. |
| Send all answers | Click **Submit** on the last question. If anything is missing, answer or skip it and return to the last question to submit. |

**Check the result:** For complete, on-time answers with distinct labels, check the reply bubble. For skips, timeouts or duplicate labels, review each item on the **Question results** card. If you answered two questions and skipped one, the trace may show “2/2 answered” while the card lists all three. **Late answer** and **Skipped after time ran out** are separate notices; they don’t change the original record. Save very long answers separately before submitting, as DSH may retain only a preview.

### Deadlines, extensions, and late answers

Questions asked together share a timer (180 seconds by default). Drafts and navigation aren’t submissions. Only submitted answers are returned at the deadline. Skips and timeouts are reported separately and never grant permission.

- **Pause:** **Paused · waiting for answer** means this batch’s countdown has stopped. You can answer or click **Resume**. Pausing doesn’t extend the outer program’s deadline or prevent cancellation. Don’t leave the timer paused if you expect the agent to move on while you’re away.
- **Disconnects:** Losing the connection doesn’t pause an active timer or restart a paused one. The current offline message doesn’t distinguish the two. Check the panel once you reconnect.
- **Extend:** The time button adds three minutes by default to each running timer in that session. You can extend repeatedly. Paused and expired batches are unaffected.
- **Automatic extension:** The first focus, selection or edit adds time once per batch (180 seconds by default), unless you already extended manually or paused. Focusing or typing never pauses the timer.
- **Late answers:** Expand the panel marked **1 question can still be answered** or **N questions can still be answered**. Choosing a single option keeps you on that question. Check the answer, then click **Answer this** to send it. **Skip this** also applies only to the current question. While you wait for confirmation, use the arrows to answer or skip other questions.
- **Check a late answer:** Find the notice in the original session by its heading and question text. If some answers arrived before the deadline, the question numbers in late notices may differ from the original numbers. **Options** lists the choices you were offered. **Selected answers** and **Custom answer** show what you sent. **Skipped** means you declined to answer. The notice also shows how many seconds elapsed before your response arrived. It can wake an idle agent without restarting the original timer.
- A new batch clears unresolved questions that expired more than 24 hours ago. Restarting, disabling or uninstalling also clears temporary questions. You can still reply in the original session.
- **Timed PTC programs:** Extending a question does not extend an outer PTC script’s time limit. Ask for distinct option labels if a script branches immediately on the answer.

### Missing acknowledgement or failed submission

- **Answer submitted** means the panel accepted one answer. It doesn’t confirm the agent received the entire batch. If you stopped the turn, check the delivery status in the original session.
- **Need to correct an answer?** In the original session, identify the answer to disregard and give the correct one. A queued message waits for the next turn. If it’s urgent, interrupt the agent or stop the turn and [stop any related background jobs separately](<#stopping-a-job>). A correction doesn’t undo completed actions.
- **Disconnected or not sure the action went through?** Don’t keep clicking Submit. After reconnecting or reloading the same tab, the panel checks the original action without resending it. Retry only if the panel confirms it didn’t take effect and allows another attempt.
- **Identical option labels:** You can answer if the descriptions differ. DSH may show all options with that label as selected when you review the question. Check the numbers and descriptions in **Question results** instead.
- **Across sessions:** Timer actions check the session that owns the batch; a request from another session is rejected, and its response does not disclose another session’s question text or deadline.
- If the question disappears, **Answer draft** shows what you selected and typed. It may already have been sent. Don’t resend it just because it’s visible. Only **Unsubmitted answer draft** confirms it wasn’t submitted. You can copy that text into the original session if still needed, then click **Delete draft** and confirm.
- Whole-batch rejection usually means `questions` wasn’t an array or one question had duplicate options with identical labels and descriptions.

### A command should have produced output, but did not

`silentFailureGuard` is off by default and applies to presets under **Presets**. Some restricted environments block commands that capture output (variable assignment, subexpressions, `2>&1`, or redirection) before launch, while a command that ran normally and captured all output can also appear empty.

When warned that execution is unconfirmed:

1. Check the job’s exit info and expected side effects (e.g., redirected destination file; PowerShell’s `$LASTEXITCODE` is valid only inside the original process).
2. If the channel is still in doubt, run a separate harmless probe without capture such as `Write-Output EXEC_CHECK`.
3. Decide whether to retry based on those findings, idempotency, and authorization rather than rerunning the original command as a probe.

## 7. Advanced composition

For preset authors editing DSH compositions; regular users can stick with the bundled presets and the settings page.

### File configuration and migration

Distinguish two row kinds in a composition:

- **Host config row** (`async-tools-host`): provides shared settings, UI, and question handling (no `toolName`); place defaults in `config.settings`.
- **Tool rows**: placed inside a preset’s `config.plugins` with `config.toolName`.

To preconfigure defaults in a file, confirm the instance’s actual `DSH_HOME` (default `~/.dsh`, or whatever your service launcher sets), back up `<DSH_HOME>/profiles/<profile>/cordis.patch.yml`, and merge into the `async-tools-host` item (never edit DSH’s generated root config or add a duplicate ID row):

```yaml
- id: async-tools-host
  config:
    settings:
      agentLang: zh
      defaultYieldMs: 30000
```

Save, wait for DSH to reload, and check effective values on the settings page. Settings from 0.2.x are not migrated.

### Create a custom preset from the complete preset

Copy the packaged [complete async preset](<../presets/dsh-async.patch.yml>) so all required services stay intact:

1. Copy the entire `- insert:` block (including `config.plugins`).
2. Append it as a top-level item in your profile’s `cordis.patch.yml`.
3. Change only the outer identity: unique row `id` (e.g. `preset-my-async`), `config.id` (`my-async`), and `config.name`/`description`—don’t globally replace `dsh-async` inside `config.plugins`.
4. Finish active work, save, reload, and verify all five tools in a new session.
5. Check `my-async` under **Presets** in plugin settings and save (copied presets retain `inject: [asyncToolsHost]`).

### Mount all five tools in an existing custom preset

For direct-call presets that already include job management, subagent controls, and required services:

1. **Job notifications:** Explicitly set `config.inlineOutputBytes: 0` on `@deepseek-ai/dsh-tool-jobs` so DSH doesn’t consume one-time output when preparing notices (not needed if mounting only `async_list_subagent_models`).
2. **Tool allowlist (`rc.3`–`rc.5`):** If `@deepseek-ai/dsh-tool-registry-native` defines `config.allow`, include the five async tools and needed management tools.
3. **Merge tool rows:** Copy complete `async_run`, `async_wait`, `async_agent`, and `async_list_subagent_models` rows (`name`, `inject`, `config`) into `config.plugins`; place `async_workflow` inside the `delegation` group supplying `workflowEngine`.
4. Save, reload, verify the five tools work and `job_output`/`wait_agent` are hidden, then check the preset under **Presets**.

### Child defaults and selectable presets

Configure these inside the **`async_agent` tool row’s `config`** (alongside `toolName`, not in plugin settings), then reload:

| Field | Purpose |
| --- | --- |
| `agentOptions` | Preset `provider`, `model`, `reasoningEffort` strings and positive integer `maxTokens` |
| `agentPreset` | Default child preset ID (inherits parent when omitted) |
| `allowedAgentPresets` | Nonempty unique preset ID array the parent may pick (must include `agentPreset` if set) |

```yaml
toolName: async_agent
agentPreset: writer
allowedAgentPresets: [reviewer, writer]
agentOptions:
  maxTokens: 4096
```

`agent_preset` is available only when `allowedAgentPresets` is configured and the backend supports preset selection. DSH checks any explicit model choice against its policy. Otherwise, the tool uses the first applicable setting: the tool row’s `agentOptions`, backend default, DSH default subagent route, then host inheritance.

### Development links

For a published build, check out its commit on `adapt/dsh-0.3.0-alpha`; when using a local archive, follow the source and notes shipped with that archive. Use development links only in a dedicated test instance. Never point your daily instance at a working tree under active editing.

## 8. Disable, recover, and report problems

To return new questions to DSH without disrupting current ones, just turn off **Enable async questions** and save. Disabling `async-tools-host`, disabling the package, or uninstalling cancels active question waits and removes the late-answer panel, so finish pending questions first.

Steps to disable or uninstall:

1. Check active jobs with `job_list`, save needed outputs, and stop unwanted jobs with `job_kill` (and children with `interrupt_agent`).
2. Change the **default preset** in DSH settings if it points to `dsh-async` or `dsh-async-create`, otherwise new sessions fail with `agent-preset/not-found`.
3. Disable or remove the bundle declaration and dependency in the plugin manager and follow prompts.
4. Start a new session to confirm (if `agent-preset/not-found` appears, clear or reselect the default preset in DSH settings).

Reopening an older session whose preset was removed requires re-enabling the plugin and its preset. Disabling only `async-tools-host` puts dependent presets into **Waiting for dependencies**.

Report bugs on [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) with plugin/DSH/Node versions, OS, preset, relevant settings, and a minimal reproduction—strip tokens, cookies, keys, private URLs, and sensitive paths first. This is a personally maintained project (issues welcome, no external PRs). Documentation follows the [documentation principles (Chinese)](<documentation-principles.md>).

## Settings stored in multiple files

Settings in the **current profile** apply only to that profile, whereas the **DSH user configuration** (`DSH_HOME`) is shared across profiles. When this plugin’s settings span both files and the settings page can write to only one file at a time, you’ll see a **Settings stored in multiple files** banner:

- **You don’t need to merge files.** Keep working values as they are. If clearing a field blocks saving, click **Undo clear** beside it to save your other edits.
- **Changing vs. clearing:** Turning a switch off keeps it explicitly off; clearing a custom value restores inheritance. The page cannot delete an override stored in the other file. If the save target changes mid-edit, verify scope and click **Review edits for the new location** before saving.

### How can I ask an agent for help?

Click **See why** → **Copy help request** beside the affected setting (copies text only; never sends messages or edits files), paste it into a session with your goal (e.g. “restore inheritance for this profile only”), and let the agent advise before changing any file.

### How do I back up, clear and restore one setting?

1. Under **See why**, note the **full path** of the original file (distinguish the profile’s `cordis.patch.yml` from `DSH_HOME`’s) and the **Setting key**.
2. Back up that file outside the configuration directory.
3. Open it in a text editor, locate `config.settings` under `async-tools-host`, and if other settings exist besides `_asyncToolsOverride`, delete only that key’s line and save (if it’s the last key or nested, ask an agent first).
4. Wait for DSH to reload and check the setting’s source and effective value; restore your backup if needed.

> **About `_asyncToolsOverride`:** When a custom value matches the inherited value, the plugin stores an internal `_asyncToolsOverride` marker under `config.settings` so DSH doesn’t drop your explicit choice. It holds no values and isn’t shown in the UI—leave it untouched when editing files by hand.

To avoid cross-file restrictions later, keep profile-specific settings in the current profile and put only shared settings in the DSH user configuration.
