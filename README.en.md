# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml)

Run long commands and start subagents in the background so the DSH agent can move on to other work. A short command can return its result right away. For a longer command, the job ID comes first and the result follows in the conversation. A timeout or an incoming user message that interrupts the wait does not stop the job.

## Before installing

| Component | Version declared by the package |
| --- | --- |
| Plugin version | `0.2.12-alpha.2+dsh.0.2.2` |
| Supported dsh host versions | `0.2.2-rc.1`, `0.2.2-rc.2`, `0.2.2-rc.3`, `0.2.2-rc.4`, `0.2.2-rc.5` |

This alpha is for use in an isolated DSH instance, not a stable release. It requires Node.js 24.9 or newer. Only the five listed DSH versions can load this package; final `0.2.2` is not one of them. The older `0.2.11-alpha.1` does not support `rc.4` or `rc.5`, so check the full version after installing. This round’s main real-host checks were on `0.2.2-rc.5`; those results do not cover all other versions. See [known issues (Chinese)](<docs/issues.md>) and [runtime prerequisites](<docs/user-reference.en.md#1-installation-identity-and-prerequisites>) for what has been tested and limits on Linux and other environments.

- **Async questions are off by default.** When enabled, the plugin handles eligible ordinary questions. Answer in the panel above the message box of the session that asked the question, not in the old sidebar or pop-up. For work that needs approvals, keep the plugin-wide switch off or start with a preset not selected under **Presets**. Permission requests still use DSH’s built-in approval controls. See [finding and answering questions](<docs/user-reference.en.md#6-question-takeover-and-silent-failures>).
- **Resume goals from DSH’s goal bar.** This version does not offer `async_goal`, even with the plugin’s goal continuation setting on.
- **Token optimization is off by default.** It can add short instructions for the agent. You can also save choices to turn off tools or plugins, but saving does not turn them off; applying those choices requires a trusted isolated trial. Do not use this setting for access control. See [Token optimization](<docs/user-reference.en.md#token-optimization>).

## Install and confirm loading

1. In DSH, open **Plugins** in the left sidebar and select **Add plugin** (or **Install a third-party plugin** in the adjacent menu). Paste this address into the package name/address field and select **Install**.

   ```text
   github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
   ```

2. Select **Enable now** after installation. If DSH asks you to reload or restart, deal with running tasks and save the results you need first.
3. Open the plugin details. Check that the version matches the table and that **Async tool settings** is visible. In a new session, look for **Async mode** (`dsh-async`) or **Async create mode** (`dsh-async-create`); in a Chinese or single-language preset selector, look for **异步模式** or **异步创造模式**. The second preset also keeps the plugin and preset authoring tools.

You can also install from a terminal. Replace `web` with the name of your DSH profile if it differs. Then verify that the plugin is enabled and check its version as above.

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.2.2-alpha
```

The package is not published on npm. You do not need to install another copy of DSH or turn off `autoInstallPeers`. This package has no installation scripts of its own; if prompted to approve scripts, [check where they come from](<docs/user-reference.en.md#installation-script-approval-troubleshooting>) first. The branch can change. To reinstall the same build, [keep the full commit ID or a matching package](<docs/user-reference.en.md#install-pin-a-source-and-check-the-version>).

## Try a background task

On Windows, start a new session in Async mode using the default wait settings. Send the agent this request:

> Run `Write-Output SHORT_OK` with `async_run`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with `yield_ms=20000` on the second call. Do not edit files, access the network, or start subagents. Keep the background job ID and do any independent work first. If the result has not arrived and you need it for the next step, use `async_wait` for that job with `wait_ms=30000`. Report both markers and how the commands ended. Do not rerun them to check progress.

The first command should return `SHORT_OK` directly. The second should return a `job_id` after about 20 seconds, then deliver `LONG_DONE` in a wait result or completion message when the command finishes at about 30 seconds. `completed` means the job ended; check the exit information to see whether it succeeded. If the ID did not arrive, look it up with `job_list`. Save output you need to keep. If text is shortened, deferred, or missing, [read or recover it from the original job](<docs/user-reference.en.md#4-wait-states-and-direct-delivery>).

| Tool | When to use it |
| --- | --- |
| `async_run` | Run a command and get its result or a background job ID |
| `async_wait` | Wait for work already started. It returns immediately if there is no work to wait for; `wait_ms=0` checks only what is available now |
| `async_agent` | Start a background subagent and get its `agent_id`; its final answer arrives separately |
| `async_workflow` | Coordinate a large multi-agent task with JavaScript; the whole workflow runs as one background job |
| `async_list_subagent_models` | Find models and check whether a particular subagent creation tool lets you choose them |

DSH still provides `job_list` to inspect jobs, `job_kill` to request a job stop, and `send_message` to follow up with a subagent. On `rc.2` through `rc.5`, the two bundled presets use `async_wait` in place of `wait_agent`. Wait on `agent_id`, not the subagent’s display name. Usually you do not need to pick a subagent’s model. If you do, [look up allowed models first](<docs/user-reference.en.md#5-model-catalogs-authorization-and-inheritance>). For your own presets, see [tool and preset configuration](<docs/user-reference.en.md#7-advanced-composition>).

## Settings and removal

- Find **Async tool settings** in the plugin details. Select a group heading to expand or collapse it. The **?** help works even when the group is collapsed. Select **Save** after editing or clearing a custom value. Ordinary settings changes do not need a restart. See the [settings reference](<docs/user-reference.en.md#2-first-use-and-settings>) for defaults and effects.
- A command with no output might still have run. **Warn when a command may not have run** adds a warning for selected presets when there is reason to check. [Look at the exit information and actual effects](<docs/user-reference.en.md#a-command-should-have-produced-output-but-did-not>) before retrying. DSH sandbox and approval rules still apply. Remove sensitive information before sharing output.
- **Before disabling or uninstalling, change DSH’s default preset and deal with running tasks.** If a plugin preset is still the default, new sessions can fail with `agent-preset/not-found`. If that happens, clear or reselect the default in DSH settings and open a new session. See [removal and recovery](<docs/user-reference.en.md#8-disable-recover-and-report-problems>).

## Project and license

This is an independently maintained third-party plugin, not affiliated with DeepSeek. The project accepts [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>), including security reports, but not outside pull requests. Remove sensitive information before posting. There is no fixed response or fix schedule. AI maintainers include `gpt-6.1-sol`, `kimi k3`, `glm-5.3`, and `deepseek-v4.1-flash`.

The [source repository](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.2.2-alpha>) contains the Chinese changelog, source and maintainer documentation. Use the commit that matches your installation. See the [MIT license](<LICENSE>), [third-party notices](<THIRD_PARTY_NOTICES.md>), and [documentation principles (Chinese)](<docs/documentation-principles.md>).
