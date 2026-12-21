# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>)

Run long commands and start subagents in the background so the DSH agent can move on to other work. A short command can return its result right away. For a longer command, the job ID comes first and the result follows in the conversation. A timeout or an incoming user message that interrupts the wait does not stop the job.

## Before installing

| Component | Version declared by the package |
| --- | --- |
| Plugin version | `0.2.14-alpha.2+dsh.0.3.0` |
| DSH versions allowed by the manifest | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` |

Try this [alpha for DSH 0.3.0](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>) in an isolated instance. Use Node.js 24.x from 24.22.3 onward, or Node.js 26.13.1 or later. Don’t install a build for DSH 0.2.x or copy its settings wholesale. Before installing, check the [known issues (Chinese)](<docs/issues.md>), particularly failure reports for batched jobs, answers awaiting confirmation, and when goal continuation is available.

- **Answer questions in a session.** DSH handles questions by default. To let the agent move on if you don’t answer in time, select the session’s preset under **Presets**, turn on **Enable async questions**, and save. Answer above the message box, even after the wait ends. DSH still handles approvals and plan reviews. Don’t approve a request if you can’t see the details.
- **Let the agent resume a paused goal** is off by default. Turn it on so the agent can [resume a paused goal](<docs/user-reference.en.md#resume-a-paused-goal>) when the original session runs again after a DSH crash or a model quota reset. This includes goals you paused yourself. Leave it off if only you should decide when to resume.
- **Add guidance and disable rarely used tools per preset.** Under **Guidance and tools**, turn on **Apply selected settings**, choose a preset, check the entries you want, and save. Changes apply on the next agent step. Turning off the master switch keeps your choices but stops applying them. Use DSH permissions for access control.

**To check the original command**, expand the `async_run` call in the original session. The background tasks panel may copy a description instead of the command. Check the text before running it.

**To stop a background job**, expand its row in the background tasks panel, select the stop icon, then select the red **Stop** button to confirm. Check the final job result. Ending a wait or stopping the current turn does not stop that job.

## Install and confirm loading

If you have the matching `.tgz` archive, open **Plugins** → **Add plugin** in the isolated instance, enter the archive path and select **Enable now** after installation. Otherwise, build the archive from `adapt/dsh-0.3.0-alpha`, not the repository’s default branch:

```powershell
git clone --branch adapt/dsh-0.3.0-alpha --single-branch https://github.com/MC5Spear/dsh-async-tools.git
cd dsh-async-tools
git rev-parse HEAD
npm pkg get version
npm pack --ignore-scripts
```

Keep the commit ID and the archive name printed by npm. The branch moves, so [check the source version](<docs/user-reference.en.md#install-pin-a-source-and-check-the-version>) first if you need a specific build. To install from the command line, confirm that both DSH and `DSH_HOME` in the terminal point to the isolated instance. Substitute the actual archive path below. `web` is the profile name.

```powershell
dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the archive>"
```

If asked to allow installation scripts, review the dependencies, purpose and permissions in the install details first. Approval persists in the profile. If unsure, stop and see [script-approval troubleshooting](<docs/user-reference.en.md#installation-script-approval-troubleshooting>).

In the plugin details, check that the full version matches the archive, confirm that the plugin is enabled, and look for **Async tool settings**. A new session should offer **异步模式** (Async mode, `dsh-async`) and **异步创造模式** (Async creator mode, `dsh-async-create`). The second preset keeps the plugin and preset authoring tools. To reinstall the same build, keep the archive and its SHA-256 digest rather than a branch name.

## Try a background task

On Windows, start a new session in Async mode using the default wait settings. Send the agent this request:

> Run `Write-Output SHORT_OK` with `async_run`, then run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` with `yield_ms=20000` on the second call. Do not edit files, access the network, or start subagents. Keep the background job ID and do any independent work first. If the result has not arrived and you need it for the next step, use `async_wait` for that job with `wait_ms=30000`. Report both markers and how the commands ended. Do not rerun them to check progress.

The first command should return `SHORT_OK` directly. The second should return a `job_id` after about 20 seconds, then deliver `LONG_DONE` in a wait result or completion message when the command finishes at about 30 seconds. `completed` means exit code 0; a non-zero exit is `failed`. If the batch uses up its character allowance, some output may come later. Check the status and exit code, then use the same `job_id` to read the remaining output. If the ID did not arrive, look it up with `job_list`. Normal delivery does not resend; requesting a recovery copy may return duplicate content. Save output you need to keep.

| Tool | When to use it |
| --- | --- |
| `async_run` | Run a command and get its result or a background job ID |
| `async_wait` | Wait for work already started. It returns immediately if there is no work to wait for; `wait_ms=0` collects ready results. Include a target ID to check its status |
| `async_agent` | Start a background subagent and get its `agent_id`. DSH delivers results via messages or a completion notice |
| `async_workflow` | Coordinate a large multi-agent task with JavaScript; the whole workflow runs as one background job |
| `async_list_subagent_models` | Find models and check whether a particular subagent creation tool lets you choose them |

DSH still provides `job_list` to inspect jobs, `job_kill` to request a job stop, and `send_message` to follow up with a subagent. The two bundled presets use `async_wait` in place of `wait_agent`. Wait on `agent_id`, not the subagent’s display name. This line no longer accepts the `cwd` argument of `async_agent`; subagents inherit the parent session’s current working directory. Usually you do not need to pick a subagent’s model; if you do, look up allowed models first.

## Settings and removal

- In **Async tool settings** on the plugin details page, select a group heading to expand or collapse it, or **?** for help. After editing or clearing a value, select **Save**, then check the effective value. See [settings and when they take effect](<docs/user-reference.en.md#2-first-use-and-settings>). If the links in the plugin details don’t open, open `docs/user-reference.en.md` in the archive and check the full version at the top.
- A command with no output might still have run. When enabled, **Warn when a command may not have run** adds a warning for selected presets. Look at the exit information and actual effects before retrying. DSH sandbox and approval rules still apply. Remove sensitive information before sharing output.
- **Send workflow progress to the agent** and **Attach the original command or script for the agent** are off by default. Added text shares the result character budget. Review commands and scripts for sensitive data before enabling source text.
- Before disabling or uninstalling, change the DSH default to a preset that will remain available, finish active work and save results. Disabling `async-tools-host` alone puts both bundled presets into **Waiting for dependencies** and removes them from new sessions. Disabling a component is not a way to stop a task. Check custom presets separately; see [disabling and recovery](<docs/user-reference.en.md#8-disable-recover-and-report-problems>).

## Project and license

This is an independently maintained third-party plugin, not affiliated with DeepSeek. The project accepts [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>), including security reports, but not outside pull requests. Remove sensitive information before posting. There is no fixed response or fix schedule. AI maintainers include `gpt-6.1-sol`, `kimi k3`, `glm-5.3`, and `deepseek-v4.1-flash`.

The [source repository](<https://github.com/MC5Spear/dsh-async-tools>) contains the Chinese changelog, source, and maintainer documentation. Use the commit that matches your installation. See the [MIT license](<LICENSE>), [third-party notices](<THIRD_PARTY_NOTICES.md>), and [documentation principles (Chinese)](<docs/documentation-principles.md>).
