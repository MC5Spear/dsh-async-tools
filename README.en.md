# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>) · [Known issues (Chinese)](<docs/issues.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

Run long commands and subagents in the background so your DSH agent can keep working. You can send messages anytime, and results come back to the original session when done.

| Plugin version | DSH versions accepted by the installer | Node.js |
| --- | --- | --- |
| `0.2.15-alpha.2+dsh.0.3.0` | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5` | Node 24 from `24.22.3`, or `26.13.1` and later |

Update the plugin before moving to DSH `0.3.0-rc.5`. If you’re staying on `rc.1` through `rc.4`, you can keep using `0.2.15-alpha.1`. [See what was tested on each platform](<docs/user-reference.en.md#usage-limits-and-saving-results>).

Before updating, finish active tasks, [save important results and drafts, and back up your settings](<docs/user-reference.en.md#update-the-plugin-on-this-line>). **If you’re upgrading from a version older than `0.2.15-alpha.1`, also check your presets and DSH permissions.** Tools you disabled through this plugin may become available again.

## Install and enable

Install the current pre-release tag from GitHub (for future alpha updates, switch to the newer tag to update in place while keeping your settings, avoiding the “already installed” error from reusing a branch name; to pin a specific commit, see [Install, pin a source, and check the version](<docs/user-reference.en.md#install-pin-a-source-and-check-the-version>)):

- **Interface:** Open **Plugins** → **Add plugin**, paste the address below into **Package name or address**, click **Install**, then **Enable now**.

```text
github:MC5Spear/dsh-async-tools#v0.2.15-alpha.2
```

- **CLI** (using the `web` profile as an example):

```powershell
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#v0.2.15-alpha.2
```

To follow the latest commit on the alpha branch for a first-time install (use a new tag or commit ID for later updates), or to install a local `.tgz` archive (build one from source with `npm pack --ignore-scripts`):

```powershell
# Follow the alpha branch (for a first-time install)
dsh plugin --profile web add github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha

# Install a local .tgz archive (or paste its absolute path in the interface)
dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the archive>"
```

Check the full version at the top of the plugin details, confirm **Async tools** is enabled, and look for **Async tool settings**. If DSH requests permission to run scripts, see [installation script troubleshooting](<docs/user-reference.en.md#installation-script-approval-troubleshooting>) first.

## Quick start

Start a new session with **异步模式** (Async mode, `dsh-async`), or choose **异步创造模式** (Async creator mode, `dsh-async-create`) if you also author DSH plugins and presets.

For example, on Windows, ask the agent:

> Use `async_run` to run `Start-Sleep -Seconds 30; Write-Output LONG_DONE` in the background with a 20-second initial wait. Tell me the job ID when it arrives, then report the result once it finishes.

For Bash on Linux, use `sleep 30 && echo LONG_DONE` instead. With the default settings, the agent gets a job ID after about 20 seconds and `LONG_DONE` arrives in the original session after about 30 seconds. Short commands return directly in one call.

| Tool | Purpose |
| --- | --- |
| `async_run` | Run a command; returns output directly or a background job ID if it keeps running |
| `async_wait` | Bounded wait for jobs or subagents, or use `wait_ms=0` to pull ready results |
| `async_agent` | Launch a resumable background subagent and return its `agent_id` immediately |
| `async_workflow` | Orchestrate parallel or staged subagents with JavaScript |
| `async_list_subagent_models` | Browse available subagent providers, models, and reasoning effort levels |

Check **Background tasks** in the session. To stop one job, expand it, click the stop icon, confirm and check its final status. Completion cards pair each job’s name, ID and status with its output. If you see **Job result pending** or truncated output, ask the agent in the original session: “Use this job ID to read the missing part. Don’t rerun the job.”

## Common optional features

After editing **Async tool settings**, use the bar at the bottom of the page to save or discard changes. Enter waits and extensions in seconds; the subagent status check interval under **Advanced settings** still uses milliseconds.

- **[Async questions](<docs/user-reference.en.md#enable-the-panel-and-find-questions>)**: Off by default. For selected presets, the main agent can ask questions above the message box while you keep typing. On the last question, **Skip & submit** sends earlier answers too. After a timeout, you can answer or skip one question at a time.
- **[Goal continuation](<docs/user-reference.en.md#resume-a-paused-goal>)**: Off by default. Lets the agent resume a paused goal automatically (including goals you paused yourself) the next time the session runs—useful for unattended long runs.
- **[Token optimization for lightweight models](<docs/user-reference.en.md#token-optimization-for-lightweight-models>)**: Add concise instructions to selected presets to reduce repeated work; choose all guidelines or a custom set per preset. Off by default; stronger models may work better without them.

More guides: [Update the plugin](<docs/user-reference.en.md#update-the-plugin-on-this-line>) · [Disable and uninstall](<docs/user-reference.en.md#8-disable-recover-and-report-problems>) · [Source and changelog](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## Project and license

This is an independently maintained third-party DSH plugin, not affiliated with DeepSeek. Please report bugs or security issues on [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) (remove tokens, keys, and other secrets first). External pull requests are not accepted. AI contributors include `gpt-6.1-sol`, `gpt-6.3-astra`, `kimi k3`, `glm-5.3`, `glm-5.4`, `deepseek-v4.1-flash`, and `Gemini Neon`.

[MIT license](<LICENSE>) · [Third-party notices](<THIRD_PARTY_NOTICES.md>) · [Documentation principles (Chinese)](<docs/documentation-principles.md>)
