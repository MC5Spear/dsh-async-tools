# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>) · [Known issues (Chinese)](<docs/issues.md>) · [![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

Run long commands and subagents in the background so your DSH agent can keep working instead of sitting idle. You can send messages anytime, and results come back to the original session when done.

| Plugin version | Supported DSH versions | Node.js |
| --- | --- | --- |
| `0.2.14-alpha.2+dsh.0.3.0` | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` | `24.22.3+` or `26.13.1+` |

## Install and enable

### From the DSH interface

Open **Plugins** → **Add plugin**, paste one of the addresses below into **Package name or address**, click **Install**, then **Enable now**:

- **Latest 0.3.0 alpha**:
  ```text
  github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
  ```
- **Pin `0.2.14-alpha.2`**:
  ```text
  github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
  ```

### From the command line

Using the `web` profile as an example:

```powershell
# Latest alpha
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# Pin 0.2.14-alpha.2
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#3505d5c80e72fb04e4f48afce4019498a0a6df55
```

After installation, open the plugin details and confirm **Async tools** is enabled and **Async tool settings** appears. If DSH prompts for install-script approval, see [installation script troubleshooting](<docs/user-reference.en.md#installation-script-approval-troubleshooting>) first.

## Quick start

Start a new session with **异步模式** (Async mode, `dsh-async`), or choose **异步创造模式** (Async creator mode, `dsh-async-create`) if you also author DSH plugins and presets.

For example, on Windows, ask the agent:

> Use `async_run` to run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` in the background with a 20-second initial wait. Tell me the job ID when it arrives, then report the result once it finishes.

After about 20 seconds the agent gets a job ID, and after about 30 seconds `LONG_DONE` arrives in the original session. Short commands return directly in one call.

| Tool | Purpose |
| --- | --- |
| `async_run` | Run a command; returns output directly or a background job ID if it keeps running |
| `async_wait` | Bounded wait for jobs or subagents, or use `wait_ms=0` to pull ready results |
| `async_agent` | Launch a resumable background subagent and return its `agent_id` immediately |
| `async_workflow` | Orchestrate parallel or staged subagents with JavaScript |
| `async_list_subagent_models` | Browse available subagent providers, models, and reasoning effort levels |

To stop a running job, open the background tasks list at the top of the session, expand the job, and click the stop icon to confirm.

## Common optional features

Adjust these under **Async tool settings** and click **Save**:

- **[Async questions](<docs/user-reference.en.md#enable-the-panel-and-find-questions>)**: Handles main-agent questions for checked presets in a panel above the message box, so you can keep typing. If time runs out, the agent moves on and you can still answer later.
- **[Goal continuation](<docs/user-reference.en.md#resume-a-paused-goal>)**: Off by default. Lets the agent resume a paused goal automatically (including goals you paused yourself) the next time the session runs—useful for unattended long runs.
- **[Guidance and tools](<docs/user-reference.en.md#guidance-and-tools>)**: Add concise working guidance or disable rarely used tools per preset.

More guides: [Update the plugin](<docs/user-reference.en.md#update-the-plugin-on-this-line>) · [Disable and uninstall](<docs/user-reference.en.md#8-disable-recover-and-report-problems>) · [Source and changelog](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## Project and license

This is an independently maintained third-party DSH plugin, not affiliated with DeepSeek. Please report bugs or security issues on [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) (remove tokens, keys, and other secrets first). External pull requests are not accepted. AI contributors include `gpt-6.1-sol`, `kimi k3`, `glm-5.3`, and `deepseek-v4.1-flash`.

[MIT license](<LICENSE>) · [Third-party notices](<THIRD_PARTY_NOTICES.md>) · [Documentation principles (Chinese)](<docs/documentation-principles.md>)
