# User reference

[中文](<user-reference.md>) · [English home](<../README.en.md>)

Find the task you need:

- [Installation and version checks](<#1-installation-identity-and-prerequisites>), [first task and settings](<#2-first-use-and-settings>).
- [Five-tool argument reference](<#3-tool-arguments-and-results>), [wait states, continued output, and recovery](<#4-wait-states-and-direct-delivery>).
- [Discover a model, then create a child](<#5-model-catalogs-authorization-and-inheritance>), [answer questions and diagnose missing command results](<#6-question-takeover-and-silent-failures>).
- [Goal continuation](<#resume-a-stopped-goal>), [Token optimization](<#token-optimization>).
- [Custom presets and file configuration](<#7-advanced-composition>), [remove the plugin or report a problem](<#8-disable-recover-and-report-problems>).

## 1. Installation identity and prerequisites

This is an alpha for isolated instances. The table lists which DSH versions can load the package, not which features have passed testing. Read the [known issues (Chinese)](<issues.md>) before installing, and check the full version afterward. The branch can change; keep the full commit ID or a matching package if you need to reinstall the same build. Do not use the older `0.2.11-alpha.1` package on `rc.4` or `rc.5`.

| Component | Current applicable version |
| --- | --- |
| Plugin version | `0.2.12-alpha.3+dsh.0.2.2` |
| Supported dsh host versions | `0.2.2-rc.1`, `0.2.2-rc.2`, `0.2.2-rc.3`, `0.2.2-rc.4`, `0.2.2-rc.5` |

The host is the DSH instance that loads the plugin. One artifact can load on the five listed versions. It does not load on final `0.2.2`, unlisted prereleases, or the `0.2.1` and `0.2.0` lines.

Node.js `24.9.0` or newer is required, matching this package and the target DSH runtime requirements.

### Prerequisites for reusing host dependencies

At runtime, this package uses dependencies supplied by DSH; no separate host installation is needed. These shared dependencies are declared as peer dependencies in the package manifest. Since 0.2.9, they retain their compatible-version requirements but are marked optional to prevent automatic installation by the package manager. The package also directly depends on `@deepseek-ai/schemastery` and `zod`. It has no `preinstall`, `install`, `postinstall`, or `prepare` installation scripts of its own.

A profile is a DSH runtime configuration. On the supported `0.2.2-rc.1`, new profiles disable `autoInstallPeers` (automatic peer installation) by default; no configuration change is needed before installation. Since 0.2.9, installing or upgrading this package does not require disabling that option in an existing profile either.

Existing profiles can retain old dependency copies, lockfiles, or installation scripts from other plugins. Before changing those items, ask the instance administrator to check their purpose and source; upgrading this package does not clean the entire profile. Follow [installation script-approval troubleshooting](<#installation-script-approval-troubleshooting>) if a script prompt appears.

### Usage limits and saving results

Linux command execution and one-time permission escalation have not been tested on a real machine. macOS and remote environments have not been verified either. Check the command permissions, waiting, and result delivery you need in an isolated session first. The [known issues (Chinese)](<issues.md>) give the checks completed on each DSH version.

The question panel has not been fully tested with real input methods, screen readers, or touchscreens. Some disconnection and recovery cases have been tested, but result checks for submitting, skipping, and extending after reconnecting or refreshing are not fully verified. See [Missing acknowledgement or failed submission](<#missing-acknowledgement-or-failed-submission>) for connection problems.

When a tool call is canceled, DSH can replace its return with a cancellation error, leaving the Agent without the result body already generated. The plugin offers [limited recovery copies](<#a-tool-result-may-not-have-arrived-request-a-recovery-copy>), but cancellation and recovery at that instant have not been verified on a real host. Save important output promptly. If recovery fails, inspect the original UI records and any retained-output paths attached to the result; do not automatically repeat a task with side effects.

**Jobs from other plugins:** Once this plugin sees a running job, it can deliver the result when it finishes even if no wait is active. If the job has already finished when first seen, text already in the conversation is not duplicated. In presets where `job_output` is hidden, the plugin can also try to recover a copy kept by DSH’s original notification service. That copy may not survive a reload or be available in a different preset.

An outcome without output does not mean the job produced nothing. Keep the `job_id` and notice, check the original conversation, and ask the instance administrator whether the source of the job kept a copy. Do not change sessions to get around job access rules or rerun a job with side effects just to recover its output.

### Install, pin a source, and check the version

The package is not distributed through npm. Use the GUI steps below; dependency conditions are covered under [prerequisites for reusing host dependencies](<#prerequisites-for-reusing-host-dependencies>) above.

1. Open **Plugins** in DSH's left sidebar and select **Add plugin**. **Install a third-party plugin** in the adjacent dropdown opens the same flow.
2. Paste the following into the package name/address field, then select **Install**:

   ```text
   github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
   ```

3. Select **Enable now** after installation succeeds. If already enabled, confirm its enabled status instead. If installation requests permission to run scripts, follow [script-approval troubleshooting](<#installation-script-approval-troubleshooting>) first.
4. If the host requests a reload/restart, deal with active tasks and save needed results before following that prompt. A restart can terminate active processes.
5. Open the package's detail page in the plugin list and confirm that the settings form is visible.
6. Create a session and find `dsh-async` and `dsh-async-create` in the preset selector. Choose either and confirm that the Agent has all five tools: `async_run`, `async_wait`, `async_agent`, `async_workflow`, and `async_list_subagent_models`. Both presets are supplied with the package; no separate preset directory is needed.

Alternatively, install from a terminal:

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
```

`web` is the target profile's name; substitute the appropriate name for another profile. After installation, likewise confirm it is enabled and complete the loading checks above.

The address follows a moving maintenance branch. For repeatable installation:

1. Select a commit available from the repository. In an existing checkout of the intended source, run `git rev-parse HEAD` to obtain its full commit ID. A local commit not yet uploaded cannot serve as a remote installation source.
2. Replace the branch after `#` with that full commit ID and install. Keep the complete installation address for reinstalls and problem reports.
3. Open the package's detail page after installation. Check the version beside its title or the **Current version** row under **Source** at the bottom. The same area shows the installation source. The version should match the selected source, but several commits may share a version number, so retain the pinned installation address too.

### Installation troubleshooting

If source retrieval fails, check the repository address and branch or commit, then the network and proxy. If it still fails, ask the maintainer supplying the installation source about available artifacts. Omitting `#adapt/dsh-0.2.2-alpha` from the address does not automatically select the correct host adaptation.

#### Installation script-approval troubleshooting

Through 0.2.8, profiles with `autoInstallPeers` enabled could install duplicate host dependencies for this package and fail with `ERR_PNPM_IGNORED_BUILDS` when their scripts were blocked. When moving to one of the listed DSH 0.2.2 prereleases, use an available package source that admits the target host, not the 0.2.9 package for DSH 0.2.1. If no matching source is available, defer installation and contact the maintainer. There is no need to approve redundant dependency scripts merely to get past the older failure.

After installation succeeds, check the actual package version, settings, and both presets. Undecided approval entries from the failed attempt may disappear after successful installation. If an approval prompt remains, follow the steps below to check its cause.

If installation or an upgrade shows **The plugin could not be installed / Install scripts need permission**, first consider the effects of approval. Scripts run with the permissions of the local account running DSH. Permission is saved in the current profile and remains applicable to later installations, even if this installation fails. Retrying may run already-allowed scripts again. **Installation-script approval is separate from sandbox approval for Agent commands.**

Then check the details and decide:

1. Select **Show install details** and read the full package names, versions, and error. If the list is incomplete, consult those details rather than approving truncated names. `ERR_PNPM_IGNORED_BUILDS` means installation scripts were blocked.
2. Check which version of this package is actually being installed, then identify the dependency introducing each script and whether execution is needed. This package has no installation scripts of its own; since 0.2.9, including this candidate, it no longer auto-installs host dependencies. Other plugins or existing dependencies can still need scripts. A package belonging to the host is not, by itself, a reason to approve it.
3. If the source or need is unclear, cancel or defer installation and contact the plugin maintainer or instance administrator with full package names, versions, and sanitized installation details. When the scripts are understood and trusted and continuing is the intended choice, select **Allow these scripts and retry**. Investigate unknown packages or incomplete names first.

The table lists packages seen in older installation prompts and what their scripts do, for reference when checking those exact versions. Later versions may differ; use the actual installation details rather than allowing every listed script.

| Package and version | Script purpose |
| --- | --- |
| `@deepseek-ai/dsh-subprocess-local@0.2.2-rc.1` | `postinstall` only sets mode `0755` on node-pty's Unix `spawn-helper`; that file is usually absent on Windows. |
| `@google/genai@2.21.0` | `preinstall` only echoes a no-op message; it does not build anything. |
| `koffi@3.1.1` | Tries loading a precompiled binary first; only falls back to a CMake build if loading fails. |
| `node-pty@1.2.0-beta.15` | Checks for precompiled files and uses node-gyp if they are missing or a source build is explicitly requested. `postinstall` copies Windows ConPTY files and cleans the build directory. |
| `protobufjs@7.6.6` | `postinstall` only reads package manifests, checks version symbols, and issues warnings; it does not build anything. |

#### Missing settings, presets, or tools

Check in this order:

1. Confirm that DSH is a supported version. Inspect load logs and resolve version-mismatch or missing-dependency errors.
2. In the target profile's plugin manager, confirm that the package is installed and its bundle declaration is loaded. The dependency provides the package; the bundle enables its settings row and two presets. Installing the package without loading its composition may leave these entries absent.
3. If composition or client entries were just changed, reload the instance as instructed by DSH and reopen the page. A restart can terminate active processes, so save required results and arrange for tasks to finish first. Ordinary settings saves need no restart.

For normal use, install as above. Source editing and custom presets are covered under [advanced composition](<#7-advanced-composition>).

## 2. First use and settings

### A first task

Create a session with `dsh-async` for general coding, or `dsh-async-create` to retain plugin and preset authoring tools. Both directly provide all five tools without modifying existing presets. Inspection, messaging, and stopping remain DSH management operations.

This demonstration uses factory wait settings. In a Windows PowerShell environment, send the Agent this request:

> Demonstrate background execution without modifying files, accessing the network, or creating children. First use async_run to run `Write-Output SHORT_OK`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with yield_ms=20000 on the second call. Keep the returned job_id. When the result is needed, use async_wait targeting that job with wait_ms=30000. Report both markers and actual exit information. Do not rerun the command to check progress; if no identifier arrived, check job_list first.

The short command should display `SHORT_OK` directly. The long command returns a `job_id` after an initial wait of at most 20 seconds. Its result, including `LONG_DONE`, then arrives in a wait return or completion message. Still inspect exit information: execution ending does not imply exit code zero.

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
2. Select a group heading to expand or collapse it. A collapsed group still shows its description and any **Unsaved changes** or **Settings need attention** tags. You can open the group’s **?** help without expanding it.
3. Select **Save** at the bottom. If saving is blocked, use **Go to first error** to open the group and focus the field. A failed save keeps your edits on this page; note anything you need to keep before leaving or reloading.
4. After **Settings saved**, check the current values and **Customized** indicators. Ordinary settings apply to later actions without a restart. Check [Token optimization](<#token-optimization>) separately for whether tools or plugins actually turned off.

Writes are allowed only through the host’s local loopback address. If the page is read-only or uses another address, follow its guidance to a writable entry. A launch patch can fix a setting at a higher priority than the settings page. If a valid edit still will not save, ask the instance maintainer to check the launch patch and correct or remove that setting there first.

Settings can come from three places, in descending priority: **user overrides** saved through the form, preset values in DSH composition files, and plugin factory defaults. A field present in the user layer is an override even if it equals the default.

**Clear custom value** stages removal of that field's user override and still needs Save; other fields remain unchanged. The field then takes the composition value, using the factory default only when no composition value exists. For example, a composition value of `45000` overridden with `90000` returns to `45000`, not the factory `20000`.

When restoring a wait minimum or maximum, also check the related default duration against the field relationships below. Related fields can be edited and saved together. If saving fails, correct the retained draft as prompted.

To remove an override, prefer the field's **Clear custom value** action rather than manually emptying its input. This stages removal of the override, not an explicit write of the same number:

1. Select **Clear custom value** beside the field. If the input was already emptied manually, the button can disappear with the **Customized** indicator. First re-enter the field's previous effective override value without saving, then select the button when it reappears.
2. Check the restored value and related field relationships. Submit when the form permits saving, then check the effective value after success. The server validates the complete candidate, and failed saves retain the draft.
3. If a submission is still rejected by the server or the previous value is uncertain, defer removal and give the instance maintainer the field name, composition default, effective value, and validation message. To use a valid value in the meantime, enter and save it explicitly; that retains a user override rather than restoring the default.

### 2.1 All 22 settings shown in the interface

The old location control has been removed. Intercepted questions now appear in the session that asked them. No changes to the old configuration are needed on upgrade.

| Compatibility field | Type | Default | Accepted legacy values | Unit | Current purpose |
| --- | --- | --- | --- | --- | --- |
| `askUiSeat` | enum | `sidebar` | `sidebar` / `overlay` | — | Accepted in old file configuration or user overrides. It does not control the location or appear on the settings page. |

Wait durations use milliseconds (ms); 1000 ms is one second. The ranges below describe **settings that can be saved**. A tool call's duration is bounded by the current min/max: a value below the minimum becomes the minimum, and one above the maximum becomes the maximum. This is clamping. New invalid settings are rejected, not clamped.

#### Waiting and result length

| Field | Type | Default | Saved range | Unit | Purpose and effective time |
| --- | --- | --- | --- | --- | --- |
| `defaultYieldMs` | number | `20000` | 1..2147483647; fractions allowed | ms | Initial wait for the next run/workflow call omitting yield_ms |
| `minYieldMs` | number | `20000` | 1..2147483647; fractions allowed | ms | Lower request bound for the next run/workflow initial wait |
| `maxYieldMs` | number | `600000` | 1..2147483647; fractions allowed | ms | Upper request bound for the next run/workflow initial wait |
| `defaultWaitMs` | number | `30000` | 1..2147483647; fractions allowed | ms | Wait example in tool guidance; never fills in a missing wait_ms |
| `minWaitMs` | number | `20000` | 1..2147483647; fractions allowed | ms | Lower request bound for the next positive async_wait; zero-wait checks are exempt |
| `maxWaitMs` | number | `600000` | 1..2147483647; fractions allowed | ms | Upper request bound for the next positive async_wait |
| `pollIntervalMs` | number | `500` | 1..2147483647; fractions allowed | ms | Interval for fallback child-state checks, work rechecks in untargeted waits, and retries when a child is temporarily absent from the directory; all share the call's total budget |
| `maxResultChars` | integer | `12000` | 1..1000000 | JS String.length | Shared result-content accounting follows host step events; real-input limits and allowance recovery have limitations. See section 4 |

All numbers must be finite and satisfy:

- `minYieldMs <= defaultYieldMs <= maxYieldMs`
- `minWaitMs <= defaultWaitMs <= maxWaitMs`
- `pollIntervalMs <= maxWaitMs`

A minimum is not a mandatory delay. Completion or an eligible message still returns early. Configuration changes do not restart an in-flight wait.

`pollIntervalMs` accepts values as low as 1 ms. During a suspended wait, fallback child-state checks and untargeted work rechecks use a timer interval of at least 50 ms. Retries for a child temporarily absent from the directory use the configured interval between at most three query periods, without that 50 ms floor. Queries and intervals still share the call's total budget.

#### Execution, languages, and result presentation

| Field | Type | Default | Saved range | Unit | Purpose and effective time |
| --- | --- | --- | --- | --- | --- |
| `jobKind` | string | `async-command` | Nonempty string | — | Kind identifier for new command jobs, useful in job listings |
| `subagentProvider` | string | `spawn` | Backend name; trimmed empty value uses spawn | — | Execution backend for later child creation, not the model provider; first confirm that DSH has registered it and that it supports resumable children |
| `uiLang` | enum | `auto` | auto / zh / en | — | Package settings and question-panel language; auto follows the host |
| `agentLang` | enum | `en` | en / zh | — | Package tool descriptions, results, and operating instructions, independently of uiLang |
| `silentFailureGuard` | boolean | `false` | true / false | — | Silent-command-failure diagnostics and warnings for listed presets; see section 6 |
| `workflowProgressLog` | boolean | `false` | true / false | — | Whether background job results shown to the Agent include stage progress lines; completion within the initial wait returns only the final result, without these logs. Original UI records are unaffected |
| `fullCommandEcho` | boolean | `false` | true / false | — | Whether new delivery batches attach command or script source to Agent results, sharing the body allowance; see section 4 |

#### Questions and applicable presets

| Field | Type | Default | Saved range | Unit | Purpose and effective time |
| --- | --- | --- | --- | --- | --- |
| `askTakeover` | boolean | `false` | true / false | — | Sends later ordinary questions to the panel, only for root Agents (main-session Agents) on listed presets |
| `askTimeoutMs` | number | `60000` | 10000..600000; fractions allowed | ms | Initial wait for a new question batch; does not reset existing deadlines |
| `askExtendMs` | number | `60000` | 1..2147483647; fractions allowed | ms | Duration added to still-active batches' existing deadlines on each extension |
| `boundPresets` | string[] | `dsh-async, dsh-async-create` | Unique nonempty preset IDs; empty array allowed | — | Presets receiving operating instructions and auxiliary features, matched against each session's current preset |

#### Optional features

| Field | Type | Default | Saved range | Unit | Purpose and effective time |
| --- | --- | --- | --- | --- | --- |
| `agentManageGoal` | boolean | `false` | true / false | — | Lets eligible agents resume a paused goal in its original session; see [Goal continuation](<#resume-a-stopped-goal>) |
| `tokenOptimization` | boolean | `false` | true / false | — | Applies saved optional instructions for each preset to later requests |
| `tokenPresetChoices` | object | `{}` | Choices keyed by preset ID; an empty object is allowed | — | Choose instructions and tool or plugin stop selections per preset. Saving does not confirm that guidance was sent or that a stop took effect |

### Applicable presets and the two switches

`boundPresets` controls three features:

| Feature | Required conditions |
| --- | --- |
| Asynchronous instructions in the Agent's system prompt | Current preset is listed; no separate switch |
| Silent-command-failure diagnostics and warnings | Current preset is listed and silentFailureGuard is enabled |
| Ordinary questions handled by the pending panel | Current preset is listed and askTakeover is enabled |

The default list contains the two shipped presets; both switches default to off. Uncheck all entries and save the empty array `[]` to unbind all three features. **The list neither installs nor removes tools.** Custom presets still need [tools mounted first](<#7-advanced-composition>). An unlisted preset does not receive these auxiliary features even if it uses the same tool.

Candidates come from the DSH preset registry; Refresh reads them again. Bound IDs that are currently absent remain available for removal. Failed-to-load entries show the host's reason and cannot be newly selected, but existing bindings can be removed. A failed registry read preserves saved bindings instead of displaying the failure as an empty list. While the directory is loading or has failed to load, entries checked in this editing session but not yet saved are listed alongside saved bindings, annotated with the current read state; a temporarily unreadable directory does not hide selections being drafted.

Select Refresh to update the candidate list without saving settings or discarding selection drafts. If a read is in progress, wait for it to finish before trying again. Retry as prompted if an error appears; existing bindings remain removable. If loading persists or retries fail, keep the error details and ask the instance maintainer to check the preset directory service. Record unsaved drafts before reopening or reloading the page, because reloading discards them.

### Resume a stopped goal

In the plugin settings, turn on **Let the agent resume a paused goal** and save. In a session with DSH’s built-in goal tools, the original session’s main agent can use `async_goal` when it calls tools directly. The session does not need to be selected under **Presets**. The goal must show as **Paused** in DSH and have rounds left. The original session must run after saving; the switch does not start work or reset rounds.

This also applies to goals you paused yourself. If you want to decide when to resume, leave the switch off and use DSH’s goal bar. Turning it off prevents new model requests from using the feature; a request already granted permission can still finish. If the agent cannot confirm a resume, check the goal status in the original session.

### Token optimization

**Add instructions for the agent.** Open **Token optimization**, choose a preset, then expand **Agent guidance** and select the entries you want. The main switch is off and nothing is selected by default. **View text sent to the agent** previews the wording in the selected language and marks unsaved language changes. Once enabled and saved, only instructions relevant to a later request’s tools are included. A complete system prompt override can still replace them. If both grouping instructions apply in PTC (programmatic tool calling), the PTC-specific one takes precedence. Turning off the switch keeps your choices but stops adding the optional instructions. DSH’s built-in context compaction is unchanged.

**Choose tools and plugins to turn off.** Under **Tools and plugins**, choose a bundled preset, select the items, and save. For custom or other presets that this plugin doesn’t load, you can set optional instructions but can’t turn off tools or plugins here. The list normally shows items the preset provides. A saved selection for an item no longer provided also appears so you can undo it. `present` cannot currently be disabled on its own; if the diagnostic shows `pending-evidence`, it has not been shown that disabling that item alone works reliably.

A row switch shows whether you’ve selected the item to be turned off, not whether the tool is currently available. For example, selecting **Scheduled task details** requests that the tool be turned off; it does not turn the tool on. After saving, check whether the selection was applied under **Tools and plugins**:

- If the status says the choices were saved but the change is unconfirmed, **do not assume the tools are off**. The diagnostic code `trial-evidence-missing`, if shown, means no trusted trial result is available. A maintainer must test with the same DSH version and equivalent settings in an isolated instance before applying the change. Repeated saves do not replace that trial.
- Do not rely on a new session using the updated configuration until the status confirms it. Open sessions may still use the previous configuration. To request restoration, undo the selections or turn off the main switch, save, and check the status again.
- If the change failed to apply, do not rely on the selection. Share the status and diagnostic with the instance administrator.

Applying and restoring these choices still have [verification gaps (Chinese)](<issues.md>). Use this setting to reduce the list of tools and the instructions sent to the model, not to enforce permissions.

### Configuration warnings and recovery

The value shown on the page is not always the value a tool is using. If saved settings are invalid at startup, the plugin can temporarily use factory defaults. Rejected edits while it is running do not replace the last valid values. An out-of-range number or option can also stop the plugin from loading.

Use the save feedback or the instance’s load log to find and correct invalid fields before saving again. Resaving the same invalid configuration is not a repair. Check a later tool call or its description for the actual wait duration or other affected setting. If the values still disagree, send the affected fields and sanitized details to the instance administrator.

Editing files is needed only for composition defaults or old file-configuration migration; see [file configuration](<#file-configuration-and-migration>).

## 3. Tool arguments and results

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

A failed workdir resolution or preparation returns an error instead of silently running elsewhere. Correct the path or environment using the requested path, resolved path, and directory-check result in the error. `ENOENT` can also arise from the execution environment; that code alone does not establish that the working directory is absent.

Continue according to the return:

- `status=running`: keep `job_id`. `elapsed_ms` is elapsed time and `note` explains why the initial wait ended. Wait on that job when its result is needed; do not rerun the command. Jobs are registered from startup and can be found with `job_list`.
- `status=completed`: inspect `exit_code`, `signal`, and the explanation. Read the body if `output` is present. Completion does not imply exit zero; `signal` identifies process termination by signal.
- `status=killed`: retain `detail` and any `output`, then decide how to handle unfinished work.

If the initial return gives an outcome and `deferred`, the job has finished, but the entire entry was held back and no body is included. Keep `job_id` and follow [continued reading](<#shortened-output-or-deferred-entries-continue-reading>). `truncated` instead means part of the body has arrived and the omitted portion can be read later.

### 3.2 async_wait

Use this when a background result or message is needed. Ending the call ends this wait, not the task.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `wait_ms` | number | Required; no default | Finite nonnegative number; fractions allowed. Negative or non-finite values are rejected. Positive values clamp to minWaitMs..maxWaitMs; 0 checks without waiting |
| `targets` | array | Optional; defaults to no targets | Each item has kind and a nonempty id; kind is job or agent; repeated targets are deduplicated |

These are Agent tool calls:

| Needed outcome | Call |
| --- | --- |
| Any processable message or job result | `async_wait(wait_ms=30000)` |
| A job finishing | `async_wait(targets=[{kind:"job", id:"<job_id>"}], wait_ms=30000)` |
| A child changing | `async_wait(targets=[{kind:"agent", id:"<agent_id>"}], wait_ms=30000)` |
| Current states or continued undelivered content | `async_wait(wait_ms=0)` |

Without targets, the call delivers ready results first. With none ready, it waits for later messages only after confirming a running job or child belonging to the caller. Confirmed absence of work returns `no-work` immediately; it does not simply wait for future messages. Failed queries that prevent a decision return `unconfirmed`; recheck as instructed.

Targets can mix jobs and children. Any eligible target event, user steering, or budget expiry returns control; non-target notices do not end the wait early. Job targets wait for a terminal state. Child targets wait for state changes or target messages; **the child's final answer arrives separately**.

All targets are validated together before delivery. An invalid ID rejects the call, so correct it before waiting. For an absent job, check `job_list`; for a failed listing, recheck the same target rather than starting new work. A newly created child temporarily absent from the directory can be retried during a positive wait, for at most three query periods within the total budget. Zero-wait calls do not retry.

Section 4 explains `status`. `waited_ms` is actual checking and waiting time. `targets` gives per-target states; visible text shows at most 8 target lines and counts the rest.

The body location depends on the return branch. A `completed`, `failed`, or `killed` return triggered by a terminal job places that job's body in `output`; other jobs in the batch use `outputs[*].text`. Untargeted returns and zero-wait increments from running jobs provide bodies only through `outputs[*].text`, without necessarily having a top-level `output`. `delivered` contains batch metadata, not a replacement for the body.

Queries, retries, and waiting share one budget. A zero-wait call does not wait for future messages; its status-check window is 1000 ms, with unfinished queries marked `unconfirmed`. Positive waits allow 300 ms of scheduling tolerance. A slow read while retrieving an earlier job result can make the call return later; see [known issues (Chinese)](<issues.md>). Do not use this tool as a precision timer.

### 3.3 async_agent

Creates a resumable child in the background and immediately returns `agent_id`, without waiting for the final answer. There is no `run_in_background` argument.

Before starting each child, the tool reads DSH’s `subagent.maxDepth` setting and passes it to the execution backend. This is neither a tool argument nor a plugin setting. A limit of 0 rejects creation. The host’s factory limit of 1 permits a root Agent to create a first-level child and rejects further delegation below that level. Saved changes apply to subsequent calls without restarting.

Reaching the limit, failing to read the setting, or using a backend unable to enforce the configured limit produces an error without a successful `agent_id`. Check the depth, setting, or backend support indicated by the error; do not switch entry points to bypass the limit. Real model-driven nested creation and restored sessions still have verification gaps. Check depth-dependent tasks in an isolated instance first; see [known issues and verification gaps (Chinese)](<issues.md>).

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `description` | string | Required | A 3–5-word display label |
| `prompt` | string | Required | Complete task, materials, conditions, and completion criteria; the default spawn child cannot see the parent conversation |
| `cwd` | string | Parent's current directory | Initial child directory; relative paths resolve against the parent's current directory, and later changes are independent |
| `provider` | string | Conditionally available; paired with model | Exact LLM provider ID |
| `model` | string | Conditionally available; paired with provider | Exact model ID; query before use |
| `reasoning_effort` | string | Conditionally available | A nonempty effort ID supported by the effective model. May be supplied alone on `rc.1`. On `rc.2` through `rc.5`, pass both `provider` and `model` if you specify effort. You can select a model without effort and use that model's default |
| `name` | string | Optional on `rc.2` through `rc.5` only | A host name for the child: 1–32 lowercase letters, digits, or hyphens, starting with a letter. `lead` is reserved for the root Agent. Choose another name if the host reports a conflict, or omit it to let the host assign one |
| `agent_preset` | string | Conditionally available | Selects a child preset from the allowed list; see section 7 for configuration |

The execution backend must support resumable children. A registered backend supporting only one-off external execution cannot be used by `async_agent`. Model arguments appear only if that backend also supports them; passing unsupported arguments is an error. The `subagentProvider` setting selects the execution backend, default `spawn`; the call's `provider` selects the model provider. These are different. With a context-inheriting backend, the child's access to the parent conversation follows that backend.

A label and complete task are usually enough to use a default or inherited model. Success returns `status=started`, `agent_id`, and the source of the model choice; a rejected creation returns no successful ID. On `rc.2` through `rc.5`, the receipt also shows the host address. Pass it as `agent` to `send_message` or `interrupt_agent`. It is usually a full name path; if an older chain contains an unnamed node, use the session ID the host returns instead. `async_wait` accepts direct children only: always pass `agent_id`, not the host address. On `rc.2` through `rc.5`, the two shipped presets omit native `wait_agent`; other presets are unchanged.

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
| `agent(prompt, opts?)` | Returns a Promise for one child's completion. Normally yields final text; ordinary child failure yields null. opts accepts only label, phase, provider, model, and schema. provider and model can be overridden independently |
| `pipeline(items, ...stages)` | Each item progresses independently, without waiting for every item to finish the preceding stage. Stages receive (prev, item, index), giving access to the previous result and current item. An ordinary stage exception makes that item null and skips its remaining stages |
| `parallel(thunks)` | Runs zero-argument functions concurrently and waits for all of them. Ordinary exceptions make the corresponding result null. Use when the next step genuinely needs all results |
| `phase(title)` | Marks current progress; declared phases in meta.phases are matched by exact title |
| `log(message)` | Records progress; workflowProgressLog controls inclusion when background job results are read. Completion within the initial wait does not attach these logs |

For a structured child result, provide an object-root JSON Schema as `opts.schema` to `agent`. Supported keywords are `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, and `oneOf`; `pattern`, `format`, and numeric bounds are unsupported. The annotations `description`, `title`, `default`, and `examples` are also allowed but do not affect validation. The first two must be strings; the other two must be fully representable as JSON. With a schema, `agent` returns a validated object.

For example, give `args` an `items` list and use this script to review each item:

```javascript
const results = await pipeline(args.items,
  async (_, item) => agent(`Review this item: ${item}`, { label: 'Review item' }));
return results.filter(value => value !== null);
```

This example keeps only successful results. If failures must be reported, retain a separate association between items and failures. The script must explicitly return a root value. A missing `return` producing `undefined` is a runtime error; an intentional `return null` is valid.

Invalid arguments, unknown options such as `effort`, `isolation`, or `agentType`, unsupported schemas, and total/composition limits terminate the whole script rather than becoming local null values. The host defines concurrency and total limits; full concurrency slots queue work.

When a workflow finishes in the initial wait and there is room for its entry, `status=completed` includes `result` as a rendered string, not the original JSON object. If the return instead includes `deferred`, keep `job_id` and follow [continued reading](<#shortened-output-or-deferred-entries-continue-reading>) for the result. A background run returns `status=running` and `job_id`, with results arriving through wait returns or completion messages. `status=killed` means the run was terminated and may include `detail`. Ending a wait does not cancel orchestration; `job_kill` requests cancellation. A missing engine fails before startup without creating a job. Section 7 explains engine configuration for custom presets.

### 3.5 async_list_subagent_models

Reads model catalogs and selection permission from DSH without creating children or running model inference. Do not substitute display names for IDs.

| Argument | Type | Required/default | Rules |
| --- | --- | --- | --- |
| `provider` | string | Optional | Exact provider ID; omit for provider browsing or cross-provider search |
| `model` | string | Optional | Together with provider, gets exact model details including efforts |
| `query` | string | Optional | Searches IDs and display names, ignoring case and surrounding whitespace; a nonempty query conflicts with model details |
| `target_tool` | string | Optional | Intended creation-tool name, including configured names; a tool invisible to the session or disallowed by this step's condition gives `not-allowed`; an unverifiable step permission gives `unconfirmed`. See `basis` for the reason |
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
- When browsing models or searching, first inspect `target`, `verdict`, and `basis` to check whether the target supports explicit selection in this step. Then inspect each model entry's `selectable`: only `true` confirms that route is selectable for the target; `false` means it is outside the allowed list, and an absent field does not confirm permission.
- For exact-model details, `verdict` applies to the specific route queried. When selection is allowed, `example` is a template matching the target tool's argument structure. Browse and search examples use only selectable entries on the current page. Before reuse, supply the task and replace any `reasoning_effort` placeholder with one exact effort ID, or remove that field if no explicit effort is needed.
- `complete=false` means some providers could not be read; `failed_providers` identifies them. total then counts only obtained results, not evidence that other providers have no models.
- For another page, reuse the returned `next` object in the next query. It already contains the page, size, version, and filters. If the version expires, restart on page 1 instead of merging old and new pages.

Results are stably ordered by ID within a version. Beyond-end requests return an empty page and the total, not page 1. Exact IDs in the allowed list can still be queried when not listed in the catalog; catalog absence alone does not mean unsupported.

## 4. Wait states and direct delivery

### Understand why the wait ended

A wait ending does not mean a task ended. Check `status` before deciding whether to handle messages, continue other work, or wait again.

| State or observation | Meaning and next action |
| --- | --- |
| `running` in a command or workflow's initial return | The initial wait ended because of expiry, user steering, or cancellation; read `note` for the reason. Keep `job_id`. Ending the wait did not stop the task; use the returned query findings for its current state |
| `running` from `async_wait` with explicit targets | Usually means the wait budget expired; an internal spin guard can also return early. Inspect each target's state and `note` rather than assuming every target is still running. Wait again only when the original result is still needed |
| `budget` for an untargeted positive wait | The wait budget expired without an eligible message. Reassess whether waiting is still needed from known work states and the returned content |
| `budget` with wait_ms=0 | The immediate check finished; this is not a wait timeout. Decide what to do from the returned content and target states |
| `interrupted` / `message` | User steering or a processable message ended the wait early. Handle the new content; the target may still be unfinished |
| `cancelled` or a host cancellation error | This call was canceled, not the task. Find a missing identifier with job_list or a completion message |
| `no-work` | Checks confirmed there is no work to wait for, either at entry or after all work ended during the wait |
| `unconfirmed` | Failed or timed-out queries prevented confirmation. Recheck the original target as instructed, rather than creating new work |
| Job `completed` | Check the exit code and delivered output. If marked `deferred`, keep `job_id` and read the result later |
| Job `failed` / `killed` | Preserve the error, signal, and output already received. If marked `deferred`, read it later by job ID before deciding how to handle unfinished work |
| Child `changed` / `settled` | The target changed, or is not currently observed running. The final answer arrives separately; this state alone is not success |
| Query or read failure | Retry reading the original target, not running the task; a failed read does not mark unread content as read |

User steering ends a wait; queued messages stay for the next turn. Untargeted waits can also return for messages from agents, job notices, or late answers. With explicit targets, non-target messages remain for normal host processing.

Use `job_kill` to actually stop a job, `interrupt_agent` to stop a child, and `send_message` to continue its conversation. If a child is `settled` but its answer has not arrived, do other work. If none remains, report progress and end the turn so the separate message can arrive. Repeated waits on a static target return immediately rather than producing its final text; no sleep job is needed to keep waiting.

Multiple-target results report each known state separately. `not_found` means confirmed absence, while a failed read means unknown. Do not count unknown targets as running or finished.

### Normal results arrive directly

Job results arrive in the initial call's return, an in-flight `async_wait` return, or a completion message. No separate retrieval tool is needed. Normal reads send only content not already delivered; consumed history cannot be arbitrarily replayed. Save anything that must be kept.

A read failure is not an empty result. If a retry is available, check the same job ID. If `async_wait` reports an invalid return or gives no useful details, read the original `async_run` result or completion message first. Keep the job ID for troubleshooting; do not rerun the command just to recover its output.

Other plugins may provide jobs accessible to multiple sessions. Each authorized session can check status, but each does not receive its own copy of the body. The host supplies only unread content: once session A reads a portion, session B cannot retrieve that portion and can read only later content that no other session has consumed. Save needed content in the session that receives it before using it elsewhere.

Zero-wait calls can also read unread increments from public running jobs with no owning session. The plugin manages received content and reading allowances separately for each session; this does not copy body content already consumed from the host by another session.

### Shortened output or deferred entries: continue reading

For a result marked `truncated`, omitted middle sections, or deferred entries, use zero-wait once allowance is available. Deferred content stays buffered; an allowance reset alone does not resend it, and a new job’s completion message need not include older content.

```text
async_wait(wait_ms=0)
```

Results delivered together share `maxResultChars` (12,000 by default, counted with JavaScript `String.length`, not bytes) and a limit of 10 entries. Empty results, read-error notices and completion messages still waiting to reach the agent can all take up an entry. If there is no room, a command or workflow that finishes or is stopped during the initial wait may return its outcome first and keep the output for later. A failed workflow still returns its error directly. An oversized result displays the beginning and end first.

If the notice gives a job ID, use it to finish reading. If it does not, try `async_wait(wait_ms=0)` without a target, or find the full ID with `job_list`. Earlier results can use up the allowance, and completion messages still waiting to reach the agent can carry their share into later steps. A new step recalculates the allowance; it does not automatically resend old output.

If a check still says the result is deferred, keep the ID and notice. Do other work or end the turn, then check again only when you need the result. Ask the instance administrator if it keeps happening. Deferral alone does not mean the output is lost. The setting limits result text, not the full model request: status, diagnostics, saved output locations and conversation history are separate. The exact total reaching a real model request still needs verification.

Very long job IDs cause notices to use shorter instructions. The shortest form directs the Agent to obtain the full ID from `job_list`, then retry the original job explicitly; do not reconstruct it from a shortened status line. Targeted call examples escape quotes, backslashes, and other characters as string content. When filling a tool argument manually, use the original complete ID rather than treating its escaped display as a different ID. These calls read the original job; they do not rerun it.

With `fullCommandEcho=true`, background results attach command or script source. Result bodies use the allowance first. Source uses the remainder only when that delivery's body fits in full. Oversized source retains its head and tail in a 6:4 ratio with an omission count; no remaining allowance produces a note that source was not attached.

In normal delivery, each job's source is attached at most once, not again in later batches. **Omitted source cannot be continued through later reads**; inspect the original UI call record for the full command or script. Results completed directly in the initial call and job listings do not attach source. Original UI records are unaffected by this switch. Command listings use `description`, while workflows use `meta.name`.

### A tool result may not have arrived: request a recovery copy

If a call was canceled and the Agent did not receive the expected body, find its ID with `job_list` and name it in a zero-wait call. Recovery uses the same available content allowance as normal continuation. If it remains deferred, follow the steps above rather than assuming recovery is guaranteed in the next input.

```text
async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)
```

When allowance is available, unread middle sections and deferred content arrive first. If none remains, the plugin can resend an unconfirmed copy marked “recovery copy / may duplicate”; its body also consumes the allowance. Large content continues across batches, subject to the exhaustion handling above. Already-confirmed content returns only status and an explanation, not the body. The host handles delivery confirmation without an extra user action.

Copies are kept for up to 30 minutes by default, with at most 10 per session. When their total exceeds `2 × maxResultChars` characters, the plugin removes older copies first. A newly recorded copy can exceed that threshold if it is the only one. Unloading the corresponding plugin row also clears its copies. If a copy is unavailable, inspect original UI records and known retained-output paths. Without a body source, recovery cannot be guaranteed.

A job can have some text delivered and other text missing. Even if it is still running, the recovery reply can explain which part is no longer available. “May duplicate” means you might already have the text; compare it with the earlier result before using it. If text is still missing, keep the job ID, check the original conversation or known output files, and ask the instance administrator if needed. Do not rerun work with side effects just to recover a result.

### The host reports lost buffering: inspect known retained paths

`lossy` means the host actually lost some buffered content, unlike display shortening. The host reports retained-output file locations through `spillPaths`; this package keeps them with or without lossy. Open complete paths where authorized, save required content promptly, and redact before sharing.

Paths are listed in full, without shortening individual paths. Each return allocates about 2000 characters per job to path listings. If a single path exceeds that amount, at least one complete path is still listed. When more paths remain, the note gives the remaining count and continuation instructions.

Name the original job in a zero-wait call to continue listing its paths:

```text
async_wait(targets=[{kind:"job", id:"<original job_id>"}], wait_ms=0)
```

Check the remaining count after each return. If paths remain, repeat the same call until the listing is complete. This retrieves retained-output locations; it does not rerun the task or replay body content already confirmed delivered. Structured tool returns also carry the complete `spill_paths` array, but model-facing text and plain-text completion messages do not display that field directly. Normal continuation does not require finding it.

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

2. Read `verdict` and `basis`: `allowed` means the target permits explicit selection in this step, `not-allowed` means it does not, and `unconfirmed` means information is insufficient. In browse or search results, `allowed` does not authorize every listed model: choose an entry with `selectable=true`. An exact-detail verdict applies to the route queried. Use `next` for further pages, restarting on page 1 if its version expires. Permission checks do not validate credentials or remote availability.
3. After selecting a confirmed selectable route, pass its exact IDs together and provide the complete task. Alternatively, reuse the returned `example` template: supply the task, replace any `reasoning_effort` placeholder with one exact effort ID, or remove that field if no explicit effort is needed. A minimal call looks like:

   ```text
   async_agent(description="Review one isolated item", prompt="<complete task, materials, and completion criteria>",
               provider="<provider ID>", model="<model ID>")
   ```

   To select an effort, add a `reasoning_effort` value supported by that model. Only `rc.1` accepts this argument alone for a default or inherited model. On `rc.2` through `rc.5`, pass `provider` and `model` in the call even if a model is already configured for the tool.
4. Keep the returned agent_id and do independent work first. For progress, call:

   ```text
   async_wait(targets=[{kind:"agent", id:"<returned agent_id>"}], wait_ms=30000)
   ```

   This waits for a target change; the final answer arrives separately. For a follow-up, use send_message to continue the same child's conversation instead of creating a replacement.

### Current policy and refusals

Permission comes from DSH's subagent model-selection switch and allowed list, not a duplicate list in this plugin's settings. For explicit model or effort choices, **each creation** through `async_agent` reads current policy and rechecks permission before launch, including in existing sessions. Saved changes affect subsequent creation, not running children.

Disabling model selection rejects explicit provider, model, or reasoning_effort. Omitting all three still uses defaults or inheritance. An invalid list, failed read, or withdrawn route reports its cause rather than automatically substituting a model. Damaged policy data needs repair by the instance maintainer; execution-backend lookup failures need investigation of the host error. Neither is solved by choosing an arbitrary replacement model.

Permission always applies to a particular creation tool. Without target_tool, exactly one recognizable entry can be selected automatically; multiple or no entries give unconfirmed. A named entry invisible to the session gives not-allowed, though catalog data can still be returned.

DSH 0.2.2 also checks whether the target is callable in the current model step. Registration and session visibility alone do not establish this. If the step condition is false, the verdict is `not-allowed` and `basis` explains that the condition is not met. If the call has no resolved step tool set, the permission interface is unavailable, or the check fails, the verdict is `unconfirmed` and `basis` explains the cause in text. Catalog data can still be returned, but these outcomes supply no confirmed selectable routes or creation example.

When the current step condition is not met, wait for a legitimate step in which the target is permitted or ask the preset maintainer to check its conditions. For an outside-step query, have the Agent query again during a normal tool step. An unavailable interface or failed check needs investigation by the instance maintainer before retrying the same target. Do not create a task merely to change the verdict or switch tools to bypass the condition. A successful query does not replace the creation tool’s own validation and approvals.

Native creation tools use their own session policy, and workflow agent() has separate rules. Do not apply async_agent permission or argument requirements to other entries. Pagination and search arguments cannot be passed to creation either. After refusal, query again for the same target rather than changing entry points to bypass limits.

If a native creation tool permits model selection but the session has no recorded allowed list, explicit selection is limited to the exact provider and model currently used by the parent Agent. Discovery follows that rule; with a recorded list, it checks that list instead. The target's identity must still be confirmed: its name alone is not enough to apply the parent-model rule.

With several native creation aliases in one group, a later alias may receive only `unconfirmed` because it lacks an independent identity section, even though the native tool is legitimately present. Keep the target name and `basis` for the maintainer to investigate. Do not treat an unconfirmed result as permission or switch entry points to obtain an allowed verdict.

For custom presets that supply child-model defaults, see [child defaults and selectable presets](<#child-defaults-and-selectable-presets>).

## 6. Question takeover and silent failures

### Enable the panel and find questions

DSH handles questions by default. To use the plugin panel, select the session’s preset under **Presets**, then turn on **Enable async questions** and save. The plugin can handle new ordinary questions from the main agent. Subagent questions, plan reviews, and approvals still use DSH’s built-in controls. If you cannot find the approval card or see its details, leave it unapproved. For later work, use a preset not selected for takeover, or finish any pending questions before turning takeover off.

Open the session that asked the question. Look for **Questions** above the message box. This is the plugin’s panel, not DSH’s built-in question card, so do not use the built-in reopen button in the tool record to answer. If the session list does not show a waiting-for-answer indicator, check the session directly; a session you have not opened may not show an indicator. **Can still answer** means the agent has stopped waiting, but the question is still available.

The panel hides when there are no questions or results to review. Collapsing it neither stops the countdown nor submits an answer. Reopen it to continue with the same questions. If the connection drops, the panel can keep the last questions and drafts visible; it reads the questions again when the connection returns.

### Answer or ignore

Single-choice questions accept one preset option or the custom answer. Multiple-choice questions can combine choices; custom text is an independent answer, not a note appended to an option. Nothing starts selected, including recommendations.

Custom answers use a multiline field. If the question has options and the field is hidden, select **Custom answer** first. Clicking the field or entering nonblank text selects the custom option. Moving keyboard focus into it does not change the selection. Enter inserts a line break; use the button to submit. Submission is temporarily disabled during IME composition. After composition ends, submit explicitly again; nothing is sent automatically.

Deselecting the custom option can retain its draft without sending it. Clearing a selected custom answer keeps it selected, so enter valid text or deselect it. No selection, or a selected whitespace-only custom answer, prevents submission even when a multiple-choice question has other choices. Select the separate **Skip** button to leave a question unanswered.

Answer text and line breaks are delivered unchanged. Unselected options and drafts are not included.

### Deadlines, extensions, and late answers

Questions from one call share a deadline, 60 seconds by default. When takeover ends, the tool returns only answers the user actually submitted. Expiry and an explicit skip produce a separate status notice. The tool result omits unanswered questions rather than inserting `selected=[]` placeholders. The read-only record may omit the notice, and the model may not be able to distinguish it from a user message by source. Neither expiry nor skipping grants permission. If a decision is needed, check the original session.

For more time, choose **Extend wait** in the panel. By default, it adds 60 seconds to the deadline of each batch still waiting for an answer. It does not affect new questions or reopen expired calls. A successful extension updates the countdown without a separate confirmation message.

After expiry, questions can still be answered or ignored in the panel. A notification returns to the original session with the full question, options and descriptions, actual answer or ignore state, and time. If the session is idle with no pending late-answer notice, this answer starts a turn. If the session is running or already has such a notice waiting to start, the answer arrives at a later message-claim point. Untargeted async_wait calls wake only after the host accepts the notification; waits targeting jobs or children are not interrupted by unrelated answers.

### Missing acknowledgement or failed submission

After **Submit** or **Skip**, a quick result appears right away. If it takes longer, the button shows a waiting icon. While the panel is checking the result, it queries the same action without sending it again. Both **Submit** and **Skip** can be unavailable for that question for several minutes after a connection error. You can still handle other questions.

Retry only if you know the original action did not take effect and the question is still available. A connection error on a late answer can produce an incorrect failure notice. Dismissing an unconfirmed result does not mean the action failed. In particular, choosing **Extend wait** again can add more time if the first extension took effect. If the panel says it can no longer handle the question and an answer is still needed, send a message in the current session.

After refreshing the same tab, return to the session to check the original action instead of submitting again. The record is local to that tab; opening a new tab will not recover its notice. Restarting DSH clears pending questions kept in memory. The plugin clears unanswered questions more than 24 hours past expiry only when it handles a new batch. With no new batch, questions can remain longer; 24 hours is not a fixed deadline for late answers.

When the plugin is disabled or reloaded, questions still waiting for answers return to DSH when possible. Look for the built-in card in the session that asked the question. Expired questions do not return. If the session still needs an answer and there is no card, reply in the conversation.

If a question call is rejected as a whole, check that questions is an array and that no question has duplicate options with identical labels and descriptions. The same label with different descriptions is allowed. A multi-question batch is not partially handled.

### A command should have produced output, but did not

`silentFailureGuard` is off by default. Enabling it adds command diagnostics, tool-description warnings, and operating instructions for presets in boundPresets. It reminds the Agent to check execution rather than replacing host execution logs.

Some restricted environments block commands before process startup when they capture output, for example through variable assignments, subexpressions, `2>&1`, or output redirection. An executed command can also leave no visible output because it was captured. Empty output alone proves neither success nor non-execution; a multi-statement command may have executed only its earlier statements.

When the guard is enabled, a command that captures output can report that execution was not confirmed if the output is empty and the other diagnostic conditions are met. A zero exit code does not suppress that warning. The warning is not a failure verdict; check the exit information and actual effects.

Check in this order:

1. Inspect the tool's exit information and expected side effects, plus `$LASTEXITCODE` on PowerShell (pwsh) deployments; platforms whose executor is not PowerShell have no such variable — check the exit-code marker instead. For output redirection, check the target file first; no console output may be the intended result.
2. If the execution channel is still in doubt, run a separate harmless probe without capture, such as `Write-Output EXEC_CHECK`, and inspect host logs as needed.
3. Decide what to do from the findings, whether the operation is safe to repeat, and the current authorization. Rerunning the original command is not the channel check. Wider permissions still require the current tool's escalation conditions and host approval; a warning does not add permission.

## 7. Advanced composition

This section is for authors editing DSH composition and custom presets. For ordinary installation, choose a shipped preset. Prefer the settings page for waiting, language, and question settings.

### File configuration and migration

DSH composition consists of plugin rows: name chooses the plugin and config configures that row. This package uses two kinds:

- **Host configuration row**: async-tools-host, without toolName. It provides shared settings, the settings page, and question handling, and loads automatically with installation.
- **Tool rows**: placed in a preset's plugin list. config.toolName selects the tool registered by that row.

To supply defaults for settings in section 2, edit the target profile's overlay rather than installed package files. First establish the DSH_HOME actually used by the target instance. The default is `.dsh` under the OS user's home, but service launchers can set another directory; the current terminal's default does not establish the instance's directory.

1. Locate `<actual DSH_HOME>/profiles/<profile>/cordis.patch.yml`. To inspect the composition, use the same DSH installation and DSH_HOME to run `dsh --profile web --dump-config`, replacing web for another profile. This is read-only output, not a query to a running instance. It may contain private configuration; do not publish it as-is.
2. Find the overlay item with ID async-tools-host, or add the example below if it has no overlay yet. With an existing item, merge values into its config.settings and **retain other settings already present**. The host replaces the entire config rather than deep-merging it. Do not append a second overlay for the same ID that would discard existing defaults.

   ```yaml
   - id: async-tools-host
     config:
       settings:
         agentLang: zh
         defaultYieldMs: 30000
   ```

3. Save the file, arrange for active tasks to finish safely, then reload as required by the host. Check effective values in the settings page and a new session. User overrides saved through the form still take priority over file defaults.

Since 0.2.9, the plugin no longer reads the flat configuration used in 0.2.5, such as `config: { agentLang: zh }`. Before upgrading, change it to `config: { settings: { agentLang: zh } }` and move other settings likewise. Otherwise the row can load while language, wait durations, and switches fall back to defaults. Removing user overrides cannot fix misplaced values. Load logs may list ignored flat keys; still read values back after migration.

Tools normally use the host row's shared settings. Only when that row is not connected do tools use valid tool-row settings as fallback and report a warning. If the form saved but tools report disconnected settings, repair the host row rather than duplicating settings across tool rows.

### Create a custom preset from the complete preset

If no custom preset exists yet, copy a complete shipped preset. This retains the basic services needed by commands, children, and workflows instead of building an empty shell from a few tool rows.

1. Open the packaged [complete asynchronous preset](<../presets/dsh-async.patch.yml>). Copy its entire `- insert:` declaration, including the complete config.plugins list inside it.
2. Locate the target profile overlay described above. Keep its existing contents and append the copied declaration as a new top-level list item; do not replace the file.
3. Change only the outer preset declaration's identity: replace its row id, preset-dsh-async, with a unique value such as preset-my-async. Change its config.id from dsh-async to my-async and config.name to a new display name; description can also be changed. Keep all contents of config.plugins. Do not globally replace dsh-async or insert another preset using the original IDs.
4. Save, arrange for active tasks to finish, and reload as required by the host. Create a session, select the new display name or ID, and confirm all five tools are visible.
5. Select my-async under boundPresets in the plugin settings and save to give the preset asynchronous operating instructions. Refresh the list if the new candidate has not appeared. Silent-failure warnings and the question panel still need their respective switches.

Make subsequent tool and default changes only in the copied preset. It retains the original's basic services and asynchronous tools without changing the shipped preset.

### Mount all five tools in an existing custom preset

To retain an existing custom preset's composition, merge the following rows into its config.plugins list. This is a fragment, not a standalone preset or a replacement for the complete-copy path above. It does not automatically disable existing synchronous tools.

```yaml
- id: async-run
  name: dsh-async-tools
  config: { toolName: async_run }
- id: async-wait
  name: dsh-async-tools
  config: { toolName: async_wait }
- id: async-agent
  name: dsh-async-tools
  config: { toolName: async_agent }
- id: async-list-subagent-models
  name: dsh-async-tools
  config: { toolName: async_list_subagent_models }
- id: delegation
  name: cordis:group
  group: true
  isolate: { workflowEngine: true }
  config:
    - id: workflow-ptc
      name: '@deepseek-ai/dsh-workflow-ptc'
      config: { provider: spawn }
    - id: async-workflow
      name: dsh-async-tools
      config: { toolName: async_workflow }
```

The first four rows each mount a tool; the final group puts the workflow tool beside its engine. workflowEngine isolation makes the group's tools use that engine; placing async_workflow outside may leave it without an engine. If a delegation group already exists, merge into it rather than duplicating groups or tools.

The engine also needs DSH's subagents, ptcRuntime, sandboxPolicy, and workingDirectory services. Use composition and engine load logs to locate missing provider rows rather than removing dependency checks to force startup. If the engine cannot execute the current sandbox policy, choose an engine and host configuration supporting that policy or stop the workflow, without automatic escalation.

After a safe reload, create a session with the custom preset and confirm all five tools are visible. Add its ID to boundPresets and save if asynchronous instructions are wanted. Also enable silentFailureGuard or askTakeover for command warnings or the question panel. **Mounting is not binding, and binding does not mount tools.** Model discovery can coexist with native discovery.

### Child defaults and selectable presets

These fields belong in the **async_agent tool row's config**, alongside toolName—not inside settings or in Agent call arguments. Reload as required for composition changes.

| Field | Type and purpose |
| --- | --- |
| `agentOptions` | Object with optional provider, model, reasoningEffort strings and positive integer maxTokens, at most Number.MAX_SAFE_INTEGER |
| `agentPreset` | Nonempty default child preset ID; inherits the parent preset when absent |
| `allowedAgentPresets` | Selectable nonempty preset IDs; if provided, requires at least one entry with no duplicates. A simultaneously configured agentPreset must belong to it |

For example, replace the existing async-agent row with this configuration to allow reviewer or writer when the backend supports independent presets. Both IDs must already be registered in the target DSH:

```yaml
- id: async-agent
  name: dsh-async-tools
  config:
    toolName: async_agent
    agentPreset: writer
    allowedAgentPresets: [reviewer, writer]
    agentOptions:
      maxTokens: 4096
```

The tool exposes agent_preset only with a configured allowed list and a backend supporting independent preset selection. This differs from boundPresets: the former lets the parent choose a child preset; the latter determines which sessions receive package auxiliary features. An absent allowedAgentPresets hides the choice; an empty array is invalid.

Before supplying model defaults, query exact IDs and put them in agentOptions.provider/model. The configuration key reasoningEffort is camelCase; the call argument reasoning_effort uses an underscore. Model defaults resolve as follows:

1. Explicit call arguments take priority over tool-row defaults.
2. An explicit model/effort request, or provider, model, or reasoningEffort in the tool row, triggers an effective-model support check. The execution backend's agentRouteDefaults then contributes lower-priority defaults, with missing parts filled from the parent model.
3. With only non-model options such as maxTokens, or no defaults at all, backend model defaults are not additionally applied; the host inherits the parent model. When no options contribute, the creation request omits agentOptions as well.

Only explicit model choices undergo DSH's current allowed-list check. Tool-row defaults triggering a support check do not make the call explicit. On `rc.2` through `rc.5`, choosing a model explicitly without an effort uses that model’s default effort, even when the selected route is the same as the parent’s. On `rc.1`, temporary values used for support checks are not written into the creation request. To select an effort, follow the [creation arguments](<#33-async_agent>).

### Development links

Use a development link only when editing plugin source; do not link a stable deployment to a tree being edited:

```powershell
git clone https://github.com/MC5Spear/dsh-async-tools.git
cd dsh-async-tools
git checkout adapt/dsh-0.2.2-alpha
npm install
dsh plugin --profile web add <absolute-clone-directory>
```

The linked directory must resolve matching host dependencies. After installation, still confirm settings, presets, and tools as in section 1. Importing modules with Node alone does not confirm these entries.

## 8. Disable, recover, and report problems

Disable or uninstall in this order:

1. Use job_list to inspect active jobs, read and save needed results, and use job_kill to explicitly stop unwanted jobs. Stop children separately with interrupt_agent. Removing tools does not automatically stop session work.
2. Change the default preset in DSH settings. If it still points to dsh-async or dsh-async-create, new sessions fail with `agent-preset/not-found` after removal; the host does not clear the selection automatically.
3. In the target profile's plugin manager, disable or remove the package's bundle declaration and installed dependency, then reload as instructed. Restarting can terminate active processes, so confirm that tasks are ready first. For CLI operations, use the management instructions for the exact DSH version.
4. Create a session and confirm that an available preset works. If removal has already caused not-found, clear or reselect the default in host settings, then create another session.

Deleting a development-link directory does not unload modules already in memory. Existing sessions can also retain their original composition, so a deleted directory is not proof that tools are disabled.

Report through [project issues](<https://github.com/MC5Spear/dsh-async-tools/issues>). Include full plugin, DSH, and Node versions, OS, preset, relevant settings, and a minimal harmless reproduction. For background problems, keep job_id/agent_id, event order, actual exit information, and relevant logs. Do not repeat destructive commands just to gather a report.

Commands, output, and environment information can contain secrets. Remove tokens, cookies, passwords, private URLs, and secret environment values before publishing. Some model-visible errors are a single line limited to 500 characters; if the full cause is needed, the instance operator should inspect host logs and provide a sanitized excerpt.

The project is personally maintained: issues are accepted, external PRs are not, and there is no fixed response or repair schedule.

Documentation maintenance follows the [documentation principles (Chinese)](<documentation-principles.md>).
