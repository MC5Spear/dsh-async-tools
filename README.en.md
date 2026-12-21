# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>) · [Known issues (Chinese)](<docs/issues.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

Run long commands and start subagents in the background. The DSH agent can keep working while it waits, and you can send a message at any time. Results come back to the original session.

## Install and confirm loading

| Plugin version | DSH versions | Node.js |
| --- | --- | --- |
| `0.2.14-alpha.2+dsh.0.3.0` | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` | 24.x from 24.22.3 onward, or 26.13.1 or later |

### From the DSH interface

Open **Plugins** → **Add plugin**. Paste one of the following into **Package name or address**, select **Install**, then **Enable now**.

**Latest alpha for DSH 0.3.0:**

```text
github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
```

**Pin `0.2.14-alpha.2` to a specific commit:**

```text
github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

### From the command line

Choose one command. Both examples use the `web` profile.

**Latest alpha:**

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
```

**Pin `0.2.14-alpha.2`:**

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

In the plugin details, check that the plugin is enabled and **Async tool settings** is visible. If DSH asks to run installation scripts, [check the dependencies and approval scope](<docs/user-reference.en.md#installation-script-approval-troubleshooting>) first.

## Get started

Start a session in **异步模式** (Async mode, `dsh-async`). To also use the plugin and preset authoring tools, choose **异步创造模式** (Async creator mode, `dsh-async-create`).

For example, on Windows, ask the agent:

> Use `async_run` to run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` in the background with a 20-second initial wait. Tell me the job ID when it arrives, then report the result when the job finishes.

The agent should get a job ID after about 20 seconds. After about 30 seconds, `LONG_DONE` should arrive in the original session. Short commands usually return their results directly.

| Tool | What it does |
| --- | --- |
| `async_run` | Runs a command and returns its result or a background job ID |
| `async_wait` | Waits for a job or subagent, or retrieves ready results with `wait_ms=0` |
| `async_agent` | Starts a background subagent and returns its `agent_id` |
| `async_workflow` | Uses JavaScript to run tasks in parallel or in stages |
| `async_list_subagent_models` | Lists available providers, models and reasoning levels for subagents |

To stop a job, expand it in the background tasks panel, select the stop icon, then select the red **Stop** button. To copy the command, expand the `async_run` call in the original session. The panel’s copy button may copy only the task description.

## Common settings

Make changes under **Async tool settings**, then select **Save**.

- **[Async questions](<docs/user-reference.en.md#enable-the-panel-and-find-questions>)**: Select your session’s preset under **Presets** and turn on **Enable async questions**. Questions appear above the message box, and you can still answer after the wait expires.
- **[Resume a paused goal](<docs/user-reference.en.md#resume-a-paused-goal>)**: Off by default. When enabled, the agent can resume a goal without asking again the next time it runs in the original session. This includes goals you paused yourself.
- **[Guidance and tools](<docs/user-reference.en.md#guidance-and-tools>)**: Add instructions or turn off rarely used tools for each preset.

[Update the plugin](<docs/user-reference.en.md#update-the-plugin-on-this-line>) · [Disable and recover](<docs/user-reference.en.md#8-disable-recover-and-report-problems>) · [Source and changelog](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## Project and license

This is an independently maintained third-party plugin, not affiliated with DeepSeek. Report issues, including security issues, through [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>). Remove sensitive information before posting. The project does not accept outside pull requests or set a fixed response or repair schedule. AI maintainers include `gpt-6.1-sol`, `kimi k3`, `glm-5.3`, and `deepseek-v4.1-flash`.

[MIT license](<LICENSE>) · [Third-party notices](<THIRD_PARTY_NOTICES.md>) · [Documentation principles (Chinese)](<docs/documentation-principles.md>)
