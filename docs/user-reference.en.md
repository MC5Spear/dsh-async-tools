# User reference

[中文](<user-reference.md>) · [English home](<../README.en.md>)

This guide covers `0.2.15-alpha.1+dsh.0.3.0`. This is an alpha trial candidate; try it in an isolated instance first. Read the [known issues (Chinese)](<issues.md>) before installing. Settings from DSH 0.2.x are not migrated.

Jump to a topic:

- [Installation and prerequisites](<#1-installation-identity-and-prerequisites>) · [First task and settings](<#2-first-use-and-settings>)
- [Five core tools and `async_goal`](<#3-tool-arguments-and-results-for-the-five-tools>) · [Wait states, continuation, and recovery](<#4-wait-states-and-direct-delivery>)
- [Model discovery and subagent delegation](<#5-model-catalogs-authorization-and-inheritance>) · [Async questions and silent failures](<#6-question-takeover-and-silent-failures>)
- [Goal continuation](<#resume-a-paused-goal>) · [Token optimization for lightweight models](<#token-optimization-for-lightweight-models>)
- [Custom presets and file config](<#7-advanced-composition>) · [Disable, uninstall, and bug reports](<#8-disable-recover-and-report-problems>)

## 1. Installation identity and prerequisites

| Item | Requirement |
| --- | --- |
| Plugin version | `0.2.15-alpha.1+dsh.0.3.0` (alpha trial candidate) |
| DSH versions allowed to load the plugin | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` (same archive; later RCs and final `0.3.0` are not included) |
| Node.js | `^24.22.3 \|\| >=26.13.1` (Node 25 is not supported) |

### Prerequisites for reusing host dependencies

The plugin reuses dependencies already shipped with DSH (such as `@deepseek-ai/schemastery`), listing them as optional peer dependencies so the package manager won’t install a duplicate host tree. Its only direct dependency is `zod@4.6.6`, and it defines no install scripts (`preinstall`, `install`, `postinstall`, or `prepare`).

> **Testing layout note:** Keep a new instance’s `DSH_HOME` outside any source folder also named `dsh-async-tools`. If `async-tools-host` starts disabled and you enable it later from the plugin manager, DSH may try to load the parent source directory instead of the installed package.

### Usage limits and saving results

A few boundaries to keep in mind before relying on this alpha:

- **Platform coverage:** All four RCs were tested for installation and updates on Windows. On a Debian 13 VM, all four were tested for installation, command execution, background results, stopping individual jobs and one-time permission changes. The Linux tests used the actual DSH host, plugin and sandbox. A local program issued tool calls and answered approval requests; browser interactions and external model inference weren’t tested on Linux. macOS and remote execution are outside the tested scope.
- **Async questions:** On the last question, **Skip & submit** can appear during the waiting window; review earlier drafts before clicking it. The button label and the jump back to an unanswered question distinguish it from a plain Skip. Single-choice, multiple-choice and text-only questions all have a custom toggle that deselects a custom answer while keeping its text. See [Answer, navigate and skip](<#answer-navigate-and-skip>).
- **Save important outputs early:** If a call is cancelled or output is truncated, the plugin keeps a temporary [recovery copy](<#a-tool-result-may-not-have-arrived-request-a-recovery-copy>) (up to 30 minutes), which does not survive restarts, uninstalls, or session cleanup.
- **Continue reading instead of rerunning:** If a background command finished with truncated output, a pending-result notice, or a read error, follow up with the original `job_id` or check the session transcript. Don’t infer output from the job name, and avoid rerunning commands with side effects.
- See [known issues (Chinese)](<issues.md>) for the full status list.

### Install, pin a source, and check the version

You can use a local `.tgz` archive or install the published alpha from the GitHub source below. For a local archive, open **Plugins** → **Add plugin**, paste the absolute `.tgz` path into **Package name or address**, click **Install**, then **Enable now**. If you have the source, run `npm pack --ignore-scripts` at its root to build the archive. See [CLI installation](<../README.en.md#install-and-enable>) for the command-line alternative. After installation, use the documentation for the version shown at the top of the plugin details.

- **Latest alpha:**
  ```text
  github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
  ```
- **Pin `0.2.14-alpha.2`:**
  ```text
  github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
  ```

Or install from the CLI (using the `web` profile as an example):

```powershell
# Latest alpha
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# Pin 0.2.14-alpha.2
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

To pin a different build, copy its 40-character commit ID from the [branch commit history](<https://github.com/MC5Spear/dsh-async-tools/commits/adapt/dsh-0.3.0-alpha>) and put it after `#`.

### Update the plugin on this line

**Review tools you turned off before updating.** The plugin no longer hides scheduling, workflow, plugin management, marketplace or Cordis tools based on per-preset `tools` entries. Check your preset and DSH permissions first if you need to restrict access. Saved guidance choices carry over; see [Token optimization for lightweight models](<#token-optimization-for-lightweight-models>).

**Before either type of update**, finish active tasks, save important results and drafts, note the installed version and source, and keep the old archive or pinned commit. Back up any `cordis.patch.yml` files in the current profile and shared DSH user configuration. To roll back, reinstall the old build in the same profile and restore the matching settings without overwriting later changes for other profiles. Check whether the old tool restrictions apply again.

- **GitHub installs** do not auto-update with the branch. If DSH says the plugin is already installed, [uninstall the old build](<#8-disable-recover-and-report-problems>), then install the new one.
- **Local `.tgz` archives:** Stop the isolated instance, then run the command below with the same `DSH_HOME` and profile. Replace `web` with your profile name if different. If upgrading from `0.2.13-alpha.3`, update the plugin on `rc.1`/`rc.2` before upgrading DSH.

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

> Demonstrate background execution without modifying files, accessing the network, or creating subagents. Run `Write-Output SHORT_OK` with `async_run`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with `yield_ms=20000`. Tell me the `job_id`, wait for it with `async_wait` (`wait_ms=30000`), and report both outputs and exit codes.

For Bash on Linux, use `echo SHORT_OK` and `sleep 30 && echo LONG_DONE` instead. Keep the same wait arguments.

Here are the agent tool calls for the Windows example, not terminal commands:

```text
async_run(command="Write-Output SHORT_OK", description="Print a harmless test marker")
async_run(command="Start-Sleep -Seconds 30; Write-Output LONG_DONE",
          description="Wait then print completion marker", yield_ms=20000)
async_wait(targets=[{kind:"job", id:"<returned job_id>"}], wait_ms=30000)
```

The short command returns `SHORT_OK` immediately. The long command returns a `job_id` after 20 seconds, and `LONG_DONE` arrives once it finishes. `completed` means exit code 0; nonzero exits report `failed` along with the exit code.

### Edit and save settings

1. Open the plugin in **Plugins** and scroll to **Async tool settings**.
2. Click any group heading to expand or collapse it, and click **?** for inline help.
3. After editing, use the bar at the bottom of the settings area. Click **Save** to apply changes or **Discard** to undo unsaved edits. If a value is invalid, use **Go to first error** to check the field.
4. Check that the pending indicator clears and reopen settings to verify the saved value. Ordinary changes don’t require restarting DSH. The save bar stays flush with the visible bottom edge as you scroll through the page, so you can still save or discard there without covering the last item.

If the page says you can only view settings, it shows no save bar or **Fix these settings first** message when nothing was edited. If a real configuration error is present, the bar lists it and keeps Save disabled; check the reason beside the field, since a launch configuration may control the value, and ask the instance administrator if you can’t change it.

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
- **Per preset**: Choose **Off**, **All on**, or **Custom** for each row. Choose **Custom** to select individual guidelines, starting with none selected; use **Select all** or **Clear all** to change the set at once, and **Text** to preview the wording in the current preview language. If you changed the preview language without saving, the preview says so. For example, choose **All on** for a preset you use with a lightweight model and leave others off.

Click **Save**. Changes apply on the agent’s next step in existing sessions. An enabled legacy configuration maps to **Per preset**; a disabled one stays off. Unchecking a preset stops its guidance but keeps the choices for later. To remove choices across all presets, click **Clear custom token optimization settings**, confirm, and save.

Guidance uses `agentLang`. Instructions that require a tool are omitted when that tool is unavailable. With both call-grouping guidelines selected, direct calls get only the general wording and programmatic tool calling (PTC) gets only the PTC wording. If only the general guideline is selected, both modes can use it.

### Settings warnings and recovery

When the plugin detects an invalid value, it uses the default at startup or the last valid value at runtime. Other valid settings still apply. An invalid goal switch never reuses a previously enabled value. **defaultWaitMs (internal compatibility only)** refers to an invalid wait example from an older configuration, not the maximum wait. Check the source, clear the invalid override in the repair section and save.

If you edited a file, check that the minimum wait does not exceed the maximum. When the minimum is larger than the maximum, the page, configuration loading and save all report “The minimum wait per call cannot exceed the maximum wait per call” and block saving until you fix it. If **Go to first error** fails to locate an invalid preset mode, inspect **Per preset** and double-check the global mode before saving.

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

For structured output, pass an object-rooted JSON Schema in `opts.schema` (`type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf`, plus `description`/`title`/`default`/`examples`); the child must submit via `structured_output`. The example keeps a `null` for an ordinary failure so results stay in the order of `args.items`. Structured workflow results have not been verified with a live model on this candidate.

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

Optional tool controlled by [goal continuation](<#resume-a-paused-goal>) for direct top-level agent calls only (not subagents or PTC). If a preset on `0.3.0-rc.3`/`rc.4` uses `allow` to restrict direct tools, include both `get_goal` and `async_goal`.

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

Open the background tasks list at the top of the session, expand the job, click the stop icon, and confirm the red **Stop** button (or ask the agent to call `job_kill`). Stopping one job doesn’t stop the session; stopping a workflow may cancel its children.

### Normal results arrive directly

Use the session’s top bar to check running jobs and subagents. Output arrives with the initial call, an `async_wait` result or a completion message. No separate retrieval tool is needed. Completion cards show each job’s name, stable ID and status in the interface language directly above that job’s own output; this pairing also applies when one card lists several jobs or shows **Job results pending**. Task descriptions and command output stay as written, and content sent to the model stays in the agent language. Normal output is delivered once, so save important results early. On a read error, recheck the same ID instead of rerunning a command with side effects.

### Shortened output or deferred entries: continue reading

Each delivery batch shares `maxResultChars` (12,000 by default, up to 10 entries). When output is truncated or deferred, ask the agent to read more using zero wait (inserting middle chunks at their reported positions when start and end already arrived):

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

DSH handles questions by default. Select a preset under **Presets**, turn on **Enable async questions**, and save. The main agent’s ordinary questions will appear above the message box in the session where they were asked. Subagent questions, plan reviews, approvals, Computer Use first-use notices (`0.3.0-rc.3`/`rc.4`), and third-party host-timed requests stay on DSH’s native controls.

- Click **Questions** above the message box to expand the panel and **Collapse question panel** to hide it. Collapsing neither pauses the timer nor submits answers.
- You can keep typing and queueing messages for the next turn without submitting or extending questions. Switching questions or collapsing the panel keeps your drafts. After reloading the same tab, check the restored choices and text before acting.
- If a native approval temporarily hides the message box, check the session again once the approval closes.
- Normally, use the stop icon next to the message box. If a draft hides it and **Stop current turn** appears in the panel, click once to read the consequences and again to confirm. This cancels the waiting batch without stopping background jobs.

### Answer, navigate and skip

The panel shows one question at a time. Use the arrows beside the question number to move back and forth. During the waiting window, the last question’s Skip button follows earlier drafts: when every earlier question is answered or marked skipped, it reads **Skip & submit** and sends those confirmed answers plus the current skip; when an earlier question is still unanswered, it reads **Skip**, marks only the current question skipped and jumps back to the unanswered one, without sending the others.

1. **Single choice:** Clicking an option advances to the next question. Recommended options aren’t preselected. Use the left arrow to change a previous choice.
2. **Multiple choice or custom text:** Select several options, type a separate answer in **Type your answer**, or do both. Enter inserts a line break; finish composing your text before clicking **Next**. Single-choice, multiple-choice and text-only questions all have a custom toggle to the left of the text field. Clicking the field or toggle selects the custom answer; to exclude custom text, click the toggle to deselect it while keeping the typed text. Emptying the field also deselects the custom answer. While the custom answer is selected but blank, **Next / Submit** stays disabled and asks you to fill it in; filling it or deselecting the custom answer re-enables the button.
3. **Submit:** On the last question, click **Submit** to send the batch. For a single question, **Submit** sends your answer and **Skip** immediately declines to answer. On earlier questions, **Skip** marks a draft decision. Go back and edit the answer to undo it.
4. **Check the result:** For complete, on-time answers with distinct options, look at the reply bubble. For skips, timeouts or duplicate labels, the session shows a **Question results: M of N answered** card listing each question as **Answered**, **Skipped** or **Timed out (no answer)** with any verifiable options and custom answer; later answers don’t rewrite that record. Look for the subsequent **Late answer** or **Skipped after time ran out** notice; the panel keeps an entry while late questions remain. Save very long answers separately before submitting; DSH may retain only a preview.

### Deadlines, extensions, and late answers

Questions asked together share a timer (180 seconds by default). Drafts and navigation aren’t submissions. Only submitted answers are returned at the deadline. Skips and timeouts are reported separately and never grant permission.

- **Pause:** **Paused · waiting for answer** means this batch’s countdown has stopped. You can answer or click **Resume**. Pausing doesn’t extend the outer program’s deadline or prevent cancellation. Don’t leave the timer paused if you expect the agent to move on while you’re away.
- **Extend:** The time button adds three minutes by default to each running timer in that session. You can extend repeatedly. Paused and expired batches are unaffected.
- **Automatic extension:** The first focus, selection or edit adds time once per batch (180 seconds by default), unless you already extended manually or paused. Focusing or typing never pauses the timer.
- **Late answers:** Expand **Can still answer** to see each expired question separately. **Answer this** submits only the current question’s answer, and **Skip this** skips only the current question, without affecting other late questions in the batch. The panel closes once all expired questions are resolved. The original session gets a notice that can wake an idle agent; the original wait does not resume. If you haven’t decided on a question, you don’t have to skip it—send the answer you know in chat.
- A new batch clears unresolved questions that expired more than 24 hours ago. Restarting, disabling or uninstalling also clears temporary questions. You can still reply in the original session.
- **Timed PTC programs:** Extending a question does not extend an outer PTC script’s time limit. Ask for distinct option labels if a script branches immediately on the answer.

### Missing acknowledgement or failed submission

- **Answer submitted** confirms acceptance of one answer only. On a multiple-choice question with both regular and custom options selected, a blank custom answer disables **Next / Submit** and asks you to fill it in, so the blank answer isn’t sent; fill it in or deselect the custom answer to continue. For other rejected questions (such as duplicate option labels or an unconfirmed action after a disconnect), check each question’s feedback and correct only pending questions, then verify the reply or late-answer notice in the original session.
- **On disconnect or unconfirmed actions**, keep your draft and don’t click repeatedly. After reconnecting or reloading the same tab, the panel checks the previous action read-only without auto-resending; retry only if confirmed unsent.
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
2. **Tool allowlist (`rc.3`/`rc.4`):** If `@deepseek-ai/dsh-tool-registry-native` defines `config.allow`, include the five async tools and needed management tools.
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

`agent_preset` is exposed only when `allowedAgentPresets` is configured and the backend supports preset selection. Route precedence when arguments are omitted: explicit call args (policy-checked) → tool row `agentOptions` → backend default → DSH default subagent route → host inheritance.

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
