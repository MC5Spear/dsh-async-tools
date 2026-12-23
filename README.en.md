# dsh-async-tools

[中文](<README.md>) · [User reference](<docs/user-reference.en.md>) · [Known issues (Chinese)](<docs/issues.md>)

[![CI](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml/badge.svg?branch=adapt%2Fdsh-0.3.0-alpha)](https://github.com/MC5Spear/dsh-async-tools/actions/workflows/ci.yml?query=branch%3Aadapt%2Fdsh-0.3.0-alpha)

**Hold off on updating to this candidate.** With async questions enabled, sending a late answer just after editing can send older text. Clicking Submit while composing text can send unfinished input. Losing the connection during submission can also block other late answers.

Run long commands and subagents in the background so your DSH agent can keep working. You can send messages anytime, and results come back to the original session when done.

| Plugin version | DSH versions accepted by the installer | Node.js |
| --- | --- | --- |
| `0.2.15-alpha.1+dsh.0.3.0` | `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4` | Node 24 from `24.22.3`, or `26.13.1` and later |

**Already installed this build?** Under **Async tool settings → Pending questions**, turn off **Enable async questions** and save. Only new questions go back to DSH. See [what to do about existing answers](<docs/user-reference.en.md#missing-acknowledgement-or-failed-submission>) and [platform coverage](<docs/user-reference.en.md#usage-limits-and-saving-results>).

**Check your presets and DSH permissions before updating.** Tools you disabled through this plugin may become available again. Finish active tasks, [save important results and drafts, and back up your settings](<docs/user-reference.en.md#update-the-plugin-on-this-line>).

## Install and enable

To check this candidate in an isolated instance, use its `.tgz` archive or run `npm pack --ignore-scripts` from the root of that version’s source tree. **The GitHub branch below points to the latest published alpha, which may differ from this build.**

Install the local archive using either method:

- **Interface:** Open **Plugins** → **Add plugin**, enter the absolute archive path in **Package name or address**, click **Install**, then **Enable now**.
- **CLI:** Replace the path in quotes below. This example uses the `web` profile.

```powershell
dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the archive>"
```

Check the full version at the top of the plugin details, confirm **Async tools** is enabled and look for **Async tool settings**. If DSH requests permission to run scripts, see [installation script troubleshooting](<docs/user-reference.en.md#installation-script-approval-troubleshooting>) first.

You can also install the published alpha from GitHub: paste the following source into **Package name or address**, then [check the installed version](<docs/user-reference.en.md#install-pin-a-source-and-check-the-version>):

```text
github:MC5Spear/dsh-async-tools#adapt/dsh-0.3.0-alpha
```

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

After editing **Async tool settings**, use the bar at the bottom of the page to save or discard changes; it stays flush with the visible bottom edge and does not cover the last item when you scroll to the bottom. Enter waits and extensions in seconds. The subagent status check interval under **Advanced settings** still uses milliseconds.

- **[Async questions](<docs/user-reference.en.md#enable-the-panel-and-find-questions>)**: Off by default. Leave it off in this candidate. When enabled, a panel above the message box handles main-agent questions for selected presets. **Skip & submit** sends earlier answers too. After a timeout, you answer or skip one question at a time.
- **[Goal continuation](<docs/user-reference.en.md#resume-a-paused-goal>)**: Off by default. Lets the agent resume a paused goal automatically (including goals you paused yourself) the next time the session runs—useful for unattended long runs.
- **[Token optimization for lightweight models](<docs/user-reference.en.md#token-optimization-for-lightweight-models>)**: Add concise instructions to selected presets to reduce repeated work; choose all guidelines or a custom set per preset. Off by default; stronger models may work better without them.

More guides: [Update the plugin](<docs/user-reference.en.md#update-the-plugin-on-this-line>) · [Disable and uninstall](<docs/user-reference.en.md#8-disable-recover-and-report-problems>) · [Source and changelog](<https://github.com/MC5Spear/dsh-async-tools/tree/adapt/dsh-0.3.0-alpha>)

## Project and license

This is an independently maintained third-party DSH plugin, not affiliated with DeepSeek. Please report bugs or security issues on [GitHub Issues](<https://github.com/MC5Spear/dsh-async-tools/issues>) (remove tokens, keys, and other secrets first). External pull requests are not accepted. AI contributors include `gpt-6.1-sol`, `kimi k3`, `glm-5.3`, and `deepseek-v4.1-flash`.

[MIT license](<LICENSE>) · [Third-party notices](<THIRD_PARTY_NOTICES.md>) · [Documentation principles (Chinese)](<docs/documentation-principles.md>)
