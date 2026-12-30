# dsh-async-tools

[中文](README.md) · [Troubleshooting and limitations (Chinese)](docs/issues.md)

Let the agent work on something else while a long build, test suite, or training run finishes. Output and exit status return to the original conversation. Optional asynchronous questions let the agent continue other work when time runs out. You can answer later, one question at a time.

## Install and enable

Plugin `1.0.1+dsh.0.4.0` (tag `v1.0.1`, branch `adapt/dsh-0.4.0`) works with DSH `>=0.4.0-rc.1 <0.5.0` (verified on Windows with `0.4.0-rc.1` and `0.4.0-rc.2`) and requires Node.js `^24.22.3 || >=26.13.1`.

> Before upgrading from DSH 0.3.0, finish or stop active jobs and save important results and drafts; settings from 0.3.0 are not migrated. If you stay on DSH 0.3.0, keep the matching plugin from the `adapt/dsh-0.3.0-alpha` branch.

1. Install using either the GUI or the CLI:

   - **GUI**: In DSH, open **Plugins** → **Add plugin**, paste the address below, and install (you can also paste the absolute path to a local `.tgz` archive):

     ```text
     github:MC5Spear/dsh-async-tools#v1.0.1
     ```

   - **CLI** (using the `web` profile as an example):

     ```sh
     dsh plugin --profile web add github:MC5Spear/dsh-async-tools#v1.0.1
     ```

     To install a local `.tgz` archive instead, replace the quoted placeholder with its absolute path:

     ```sh
     dsh plugin --profile web add --ignore-scripts --save-exact "<absolute path to the .tgz>"
     ```

2. Open **Async tools** (`dsh-async-tools`) under **Plugins**, check the version, and make sure it is enabled. Edit defaults in **Settings**, then save or discard your changes using the bar at the bottom.
3. Start a conversation with **异步模式** (Async mode, `dsh-async`) for everyday coding or **异步创造模式** (Async creation mode, `dsh-async-create`) for developing DSH plugins and presets. Try this prompt.

   > Run the full test suite and wait up to five seconds. If it's still running, read the contribution guide while you wait. Summarize any failures when the results arrive.

## Monitor and stop jobs

By default, `async_run` waits 20 seconds. If the command finishes in that time, you get the result in the terminal card. If the wait expires, you steer the agent, or you cancel the turn, a running command moves to the background jobs list in the top bar. **Ending the wait leaves the command running.** To terminate it, select Stop in the jobs list or ask the agent to use `job_kill`. Destroying the session also terminates its jobs.

Long results show the beginning and end of the output. When an output file is available, the result includes its path so the agent can read the relevant sections. If the result reports lost output, only the retained portions are available. For durable logs, have the command save a separate copy in your project.

Both presets keep DSH's built-in subagents and model selection. For a custom preset, follow `presets/dsh-async.patch.yml`. Add one `dsh-async-tools` entry per tool and set `toolName` to `async_run` or `async_wait`. Each tool takes effect automatically. Adding `async_wait` replaces `job_output` and `wait_agent`.

| Tool | Purpose |
| --- | --- |
| `async_run` | Runs a shell command with an initial wait; if it takes longer, it continues in the background and sends the result back later. Supports a custom working directory (relative to the session directory or absolute) and a custom initial wait. Only broader sandbox permissions require a justification and go through DSH's approval policy. |
| `async_wait` | Waits for up to 10 background jobs or subagents at once, or checks their current status immediately. Returns on the first completion, a subagent message, or user input, and returns right away if nothing is running. |
| `async_goal` | Off by default (turn on **Allow the agent to resume paused goals** in Settings). When enabled, the top-level agent can resume a paused goal that still has rounds left, **including one you paused manually**. It cannot resume blocked goals, change the goal text, or raise the round limit. |

## Answer on your own schedule

Asynchronous questions are off by default and work even with presets that lack asynchronous commands. In Settings, choose **All presets** or **By preset**. Click a preset name to select it and click again to deselect it. Scroll within the list or use **Select all** and **Clear**. Click **Refresh** to update the list. If a deleted preset is still selected, click its ID to remove it.

To override the preset, click **Async questions · Off** or **Async questions · On** below the chat input. Your choice survives page reloads and DSH restarts. It applies to new questions only. Existing questions stay available, including those that timed out. Subagents have no toggle.

Questions appear above the composer. You can still send chat messages. Unconfirmed drafts survive switching conversations in the same tab. Reloading or closing the page clears them.

- **Browse and confirm.** The arrows only change pages. Click **Next** to confirm an answer. Clicking a single-choice option confirms it and advances automatically except on the last question. With the option focused, press Enter or Space to select it and stay on the page for review.
- **Type and submit.** With an answer in the text box, press Enter to confirm and advance, or to submit the batch on the last question. Shift+Enter inserts a line break. Enter never submits while you are composing text with an input method. **Skip and submit** discards the last answer and submits the earlier ones. If you left any question blank without choosing **Skip**, the panel first takes you back to the first missed question.
- **Manage the timer.** Each batch shares one countdown. The first selection or keystroke extends it once. Extending it manually or pausing prevents any later automatic extension. Pause holds the timer until you resume or finish answering. Collapsing the panel keeps the timer running.
- **Reply after timeout.** The agent receives confirmed answers and continues working. Reply to or skip each remaining question individually. Enter in an answer box sends just that reply. If the agent is waiting for a command or a subagent, a late reply or skip wakes it immediately. Background jobs keep running. **Silence never grants permission.**

DSH handles approvals, plan reviews, and requests with an explicit deadline set by DSH itself. When the plugin takes over an ordinary question, its own timer applies even if the model asks to wait indefinitely.

## Defaults

Settings use seconds. The initial command wait and positive tool waits are clamped to between one second and the configured maximum.

| Setting | Default and range |
| --- | --- |
| Async questions: **Initial wait**, **Manual extension**, **Auto-extension** | 180 seconds each. Ranges are 10–600, 10–3600, and 0–3600 seconds respectively. Set Auto-extension to 0 to disable it. Shown when Async questions is enabled. |
| **Token savings for lightweight models** | Off by default. Enable guidance for all presets or add rules for individual presets. These text instructions leave tools available and can hinder stronger models. |
| **Allow the agent to resume paused goals** | Off by default. When enabled, the agent can resume goals you paused once the conversation runs again (used rounds still count; blocked goals still need your attention). |
| Commands and waits: **Initial wait**, **Wait limit** | Initial wait is 20 seconds, adjustable from 1 second to the wait limit. Wait limit defaults to 600 seconds and accepts 5–3600 seconds. |
| **Characters per result** | 12,000 characters, adjustable to a whole number from 500 to 200,000. |
| Languages (**Interface language**, **Language for the agent**) | Interface language defaults to **Match DSH**. Language for the agent defaults to English. Both support English and Chinese. |

For **Token savings for lightweight models**, choose **By preset** and click **+ Add preset**. New rules use **All** instructions. The first time you switch to **Custom**, nothing is selected. Hover over an item to see the exact instruction in the selected agent language. Pick individual items, select all, or clear the selection. Changing the preset in the dropdown keeps the rule's settings. Each preset can have one rule. Only listed presets get guidance. Delete a rule to turn it off for that preset.

These instructions draw on [dsh-flash-presets](https://github.com/LarryE135/dsh-flash-presets). Install that project directly for the full set of token-saving features, including early context compaction.

## Disable or remove

Save important results and handle pending questions and running jobs first. If your default preset belongs to this plugin, switch to a built-in DSH preset. Disable the plugin in Plugins or run `dsh plugin --profile web remove dsh-async-tools` to uninstall it.

This independently maintained third-party plugin is unaffiliated with DeepSeek. Report problems on [GitHub Issues](https://github.com/MC5Spear/dsh-async-tools/issues) after removing tokens, keys, and personal information. The project currently does not accept external pull requests.

AI contributors include `gpt-6.1-sol`, `gpt-6.3-astra`, `kimi k3`, `glm-5.3`, `glm-5.4`, `deepseek-v4.1-flash`, and `Gemini Neon`.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
