/**
 * `async_workflow`: background workflow orchestration tool.
 *
 * Starts a host workflow run as a background job, waits for its first-wait
 * budget, and maps the engine result into the shared job stream. The host
 * engine owns script execution, child agents and cancellation; this module
 * owns the job adapter, activity mirror/recorder and model-facing text.
 */
import { parameterSchemaSpecToJsonSchema, defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { startWorkflow } from './workflow-identity.js';
import { LOG_PREFIX, clampedYield } from './config.js';
import { buildToolText, stateFrom } from './descriptions.js';
import { launchFailure, renderJobRead, WORKFLOW_JOB_KIND } from './jobs-common.js';
import { waitForFirstJob } from './jobs.js';
import { appendEcho } from './jobs-echo.js';
import { getSharedBag } from './shared.js';
import {
  invalidParam, runningJobLines, waitReturnReasonLine, workflowTitle, text as copy,
  statusLabel, contextUnavailableLine, workflowUnavailableLine, workflowScriptFailedLine,
  jobFetchFailedLine, jobLine, jobReadRetryLine, workflowAgentLimitLine
} from './text.js';

import { cleanWorkflowError, wrapScriptWithRootGuard } from './workflow-pure.js';
export { cleanWorkflowError, wrapScriptWithRootGuard };

function rootUndefinedLine(lang) {
  return textRow(lang, 16, 0);
}
function rootNotSerializableLine(lang) {
  return textRow(lang, 16, 1);
}
function workflowFailedLine(lang) {
  return textRow(lang, 15, 0);
}
function workflowUnexpectedLine(lang, code) {
  return textRow(lang, 17, 0, { 状态码: code });
}
function agentStartedLine(lang, seq, label) {
  return textRow(lang, 12, label ? 1 : 0, { 序号: seq, 名称: label });
}
function agentEndedLine(lang, seq, status) {
  return textRow(lang, 13, 0, { 序号: seq, 状态: status });
}
function workflowFinishedLine(lang, count) {
  if (count === undefined) return lang === 'zh' ? '工作流已完成。' : 'Workflow finished.';
  const entry = copyRow(14);
  let template = entry[lang === 'zh' ? 1 : 2];
  if (lang !== 'zh') {
    const parts = template.split(' / ');
    template = parts[Math.max(0, Math.min(parts.length - 1, count === 1 ? 0 : 1))];
  }
  return String(template).replace(/\{数量\}/g, String(count));
}

import { COPY } from './copy-tables.js';

function copyRow(row) {
  return COPY['5.7.9'].tables[0].rows[row];
}
function textRow(lang, row, variant, vars) {
  const entry = copyRow(row);
  let template = entry[lang === 'zh' ? 1 : 2];
  const sep = lang === 'zh' ? '；' : '; ';
  if (variant !== undefined) {
    const parts = template.split(sep);
    template = parts[Math.max(0, Math.min(parts.length - 1, variant))];
  }
  return String(template).replace(/\{([^{}]+)\}/g, (whole, name) => {
    if (!(name in (vars ?? {}))) return whole;
    return String(vars[name]);
  });
}

function isTerminal(status) {
  return status === 'completed' || status === 'killed' || status === 'failed';
}

function createWorkflowRecorder(ctx) {
  const active = new Map();
  const append = (session, type, data) => {
    try {
      session.append(type, data);
      return true;
    } catch (error) {
      ctx.logger?.warn?.(`${LOG_PREFIX} disabled durable record after ${type} append failed: ${String(error)}`);
      return false;
    }
  };
  const started = (info, agent) => {
    const entry = active.get(info.id);
    if (entry === undefined) return;
    if (!append(entry.session, 'tool-workflow/agent-start', {
      runId: info.id, seq: agent.seq, label: agent.label,
      ...(agent.phase === undefined ? {} : { phase: agent.phase }), childId: agent.childId,
      asyncTools: true,
    })) active.delete(info.id);
  };
  const ended = (info, agent) => {
    const entry = active.get(info.id);
    if (entry === undefined) return;
    if (!append(entry.session, 'tool-workflow/agent-end', {
      runId: info.id, seq: agent.seq, outcome: agent.outcome,
      asyncTools: true,
    })) active.delete(info.id);
  };
  ctx.on('workflow/agent-start', started);
  ctx.on('workflow/agent-end', ended);
  return {
    start(session, run) {
      if (append(session, 'tool-workflow/run-start', { runId: run.id, name: run.meta.name, asyncTools: true })) {
        active.set(run.id, { session });
      }
    },
    finish(runId, stopReason, extra = {}) {
      const entry = active.get(runId);
      if (entry !== undefined) {
        append(entry.session, 'tool-workflow/run-end', {
          runId, stopReason, asyncTools: true, ...extra,
        });
      }
      active.delete(runId);
    },
    abandon(runId) { active.delete(runId); },
  };
}

function createMirror(ctx, langOf, configView) {
  const active = new Map();
  const log = (runId, line) => {
    const entry = active.get(runId);
    if (entry === undefined) return;
    entry.job.append(`${line}\n`, { channel: 'log' });
    if (configView.workflowProgressLog === true && Array.isArray(entry.visible)) entry.visible.push(line);
  };
  ctx.on('workflow/phase', (info, title) => {
    const entry = active.get(info.id);
    if (entry === undefined) return;
    entry.job.updateProgress(title);
    log(info.id, `▸ ${title}`);
  });
  ctx.on('workflow/log', (info, message) => log(info.id, message));
  ctx.on('workflow/agent-start', (info, agent) => {
    const entry = active.get(info.id);
    if (!entry) return;
    const { seq, childId } = agent;
    if (!Number.isSafeInteger(seq) || seq < 1 || typeof childId !== 'string' || !childId) {
      entry.incomplete = true;
      return;
    }
    if (entry.started.get(seq) === childId) return;
    if (entry.started.has(seq) || entry.children.has(childId)) {
      entry.incomplete = true;
      return;
    }
    entry.started.set(seq, childId);
    entry.children.add(childId);
    log(info.id, agentStartedLine(langOf(), agent.seq, agent.label));
  });
  ctx.on('workflow/agent-end', (info, agent) => {
    const entry = active.get(info.id);
    if (!entry) return;
    if (!entry.started.has(agent.seq) || (agent.childId && entry.started.get(agent.seq) !== agent.childId)) entry.incomplete = true;
    const status = statusLabel(langOf(), agent.outcome === 'cancelled' ? 'unknown' : agent.outcome);
    log(info.id, agentEndedLine(langOf(), agent.seq, status));
  });
  return {
    start(runId, job) {
      active.set(runId, { job, visible: [], started: new Map(), children: new Set(), incomplete: false });
    },
    visibleLines(runId) {
      const entry = active.get(runId);
      if (entry === undefined || configView.workflowProgressLog !== true) return [];
      return Array.isArray(entry.visible) ? [...entry.visible] : [];
    },
    startedCount(runId, result) {
      const entry = active.get(runId);
      if (!entry || entry.incomplete || result?.stopReason !== 'completed'
        || entry.started.size !== result.agentsStarted) return undefined;
      for (const seq of entry.started.keys()) if (seq > entry.started.size) return undefined;
      return entry.started.size;
    },
    stop(runId) {
      active.delete(runId);
    },
  };
}

const WORKFLOW_SUBAGENT_LIMIT = /subagent limit reached \(active child limit: (\d+)\)/;

function subagentLimitOf(text) {
  if (!text.includes('could not start a child')) return undefined;
  const match = WORKFLOW_SUBAGENT_LIMIT.exec(text);
  return match ? match[1] : undefined;
}

// The full diagnostic belongs in the expandable replay, not the job stream.
function errorSummary(error) {
  const first = cleanWorkflowError(error).split('\n')[0];
  return /(?:file:\/\/|[a-z]:[\\/]|(?:^|\s)\/(?!\/)|\\\\)/i.test(first) ? '' : first;
}

function mapOutcome(result, lang, name, visibleLines, { startedCount } = {}) {
  const lines = [];
  if (visibleLines.length > 0) lines.push(...visibleLines);
  if (result?.stopReason === 'completed') {
    if (result.value === undefined) {
      return {
        status: 'failed',
        detail: rootUndefinedLine(lang),
        text: [workflowTitle(lang, name), workflowFailedLine(lang), rootUndefinedLine(lang)].join('\n'),
      };
    }
    let rendered;
    try {
      rendered = JSON.stringify(result.value, null, 2);
    } catch {
      rendered = undefined;
    }
    if (rendered === undefined) {
      return {
        status: 'failed',
        detail: rootNotSerializableLine(lang),
        text: [workflowTitle(lang, name), workflowFailedLine(lang), rootNotSerializableLine(lang)].join('\n'),
      };
    }
    const finished = workflowFinishedLine(lang, startedCount);
    const text = [workflowTitle(lang, name), finished, ...lines].join('\n');
    return { status: 'completed', detail: undefined, text, rendered };
  }
  if (result?.stopReason === 'cancelled' || result?.stopReason === 'killed') {
    const tail = [textRow(lang, 18, 1)];
    return {
      status: 'killed',
      detail: tail[0],
      text: [workflowTitle(lang, name), ...lines, ...tail].join('\n'),
    };
  }
  if (result?.stopReason === 'error') {
    const detail = result.errorCode === 'RESULT_UNSERIALIZABLE' ? rootNotSerializableLine(lang) : errorSummary(result.error);
    if (result.errorCode === 'AGENT_START' && subagentLimitOf(cleanWorkflowError(result.error)) !== undefined) {
      const headline = workflowAgentLimitLine(lang);
      return {
        status: 'failed',
        detail: headline,
        agentLimit: true,
        rawError: String(result.error ?? ''),
        text: [workflowTitle(lang, name), workflowFailedLine(lang), ...lines, headline].join('\n'),
      };
    }
    return {
      status: 'failed',
      detail,
      rawError: String(result.error ?? ''),
      text: [workflowTitle(lang, name), workflowFailedLine(lang), ...lines, detail].join('\n'),
    };
  }
  const code = result?.stopReason ?? result?.errorCode;
  const detail = code ? workflowUnexpectedLine(lang, code) : workflowFailedLine(lang);
  return {
    status: 'failed',
    detail,
    text: [workflowTitle(lang, name), detail].join('\n'),
  };
}

/**
 * Create the `async_workflow` tool definition.
 * @param {object} ctx - Cordis context
 * @param {object} configView - live settings view
 * @returns {object} ToolDefinition
 */
export function createWorkflowTool(ctx, configView) {
  const langOf = () => (configView.agentLang === 'zh' || configView.lang === 'zh' ? 'zh' : 'en');
  const mirror = createMirror(ctx, langOf, configView);
  const recorder = createWorkflowRecorder(ctx);

  let built = buildToolText('async_workflow', stateFrom(configView));
  const tool = defineTool({
    name: 'async_workflow',
    description: built.description,
    parameters: built.parameters,
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: { text: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? '' }],
    },
    async execute(args, exec) {
      const lang = langOf();
      const agent = exec?.agent;
      if (agent === undefined) {
        throw new Error(contextUnavailableLine(lang));
      }
      if (exec.signal?.aborted) throw new Error(copy(lang, '5.7.11', 0, 5));
      const engine = ctx.get('workflowEngine');
      if (engine === undefined) {
        throw new Error(workflowUnavailableLine(lang));
      }
      const input = args ?? {};
      if (typeof input.script !== 'string' || input.script.length === 0) {
        throw new ToolArgsError([invalidParam(lang, 'script')]);
      }
      if (input.meta === null || typeof input.meta !== 'object' || Array.isArray(input.meta)
        || typeof input.meta.name !== 'string' || input.meta.name.length === 0
        || typeof input.meta.description !== 'string' || input.meta.description.length === 0) {
        throw new ToolArgsError([invalidParam(lang, 'meta')]);
      }
      let yieldMs;
      if (input.yield_ms !== undefined) {
        if (typeof input.yield_ms !== 'number' || !Number.isFinite(input.yield_ms)) {
          throw new ToolArgsError([invalidParam(lang, 'yield_ms')]);
        }
        yieldMs = clampedYield(configView.settings ?? configView, input.yield_ms);
      } else {
        yieldMs = clampedYield(configView.settings ?? configView, undefined);
      }
      const shared = getSharedBag(ctx);
      const owner = agent.id;
      let background = false;
      let engineError;
      let jobId;
      const guardMessage = rootUndefinedLine(lang);
      try {
        jobId = ctx.jobs.start({
          kind: WORKFLOW_JOB_KIND,
          label: input.meta.name,
          owner,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
          run: (job) => {
            const start = () => {
              if (typeof input.meta.description === 'string' && input.meta.description.length > 0) {
                job.updateProgress(input.meta.description);
              }
              let run, unregister;
              try {
                ({ run, unregister } = startWorkflow(shared, engine, {
                  script: wrapScriptWithRootGuard(input.script, guardMessage),
                  meta: input.meta,
                  ...(input.args === undefined ? {} : { args: input.args }),
                  parent: agent,
                }, job));
              } catch (error) {
                engineError = error;
                throw error;
              }
              let offRemoved;
              try {
                offRemoved = ctx.jobs?.events?.subscribe?.({ owners: 'all' }, (event) => {
                  if (event?.type === 'removed' && event.job?.id === jobId) {
                    unregister();
                    try { offRemoved?.(); } catch {}
                    offRemoved = undefined;
                  }
                });
              } catch {}
              mirror.start(run.id, job);
              if (exec.parent === undefined && agent.session !== undefined) {
                recorder.start(agent.session, run);
              }
              const done = run.result.then(async (result) => {
                unregister();
                try { offRemoved?.(); } catch {}
                offRemoved = undefined;
                try { await run.dispose(); } catch (error) {
                  ctx.logger?.warn?.(`${LOG_PREFIX} workflow run ${run.id} dispose failed: ${String(error)}`);
                }
                const visible = background ? mirror.visibleLines(run.id) : [];
                const startedCount = mirror.startedCount(run.id, result);
                mirror.stop(run.id);
                const mapped = mapOutcome(result, langOf(), input.meta.name, visible, { startedCount });
                if (exec.parent === undefined) {
                  const extra = {};
                  if (result?.stopReason === 'completed') {
                    if (result.value === undefined) extra.resultMissing = true;
                    else if (mapped.rendered === undefined) extra.resultUnserializable = true;
                    else extra.resultText = mapped.rendered;
                    if (startedCount !== undefined) extra.confirmedStarts = startedCount;
                  } else if (result?.stopReason === 'cancelled') {
                    if (result.error === undefined) extra.stopRequested = true;
                    else extra.error = String(result.error);
                  } else if (result?.stopReason === 'error') {
                    extra.error = mapped.rawError ?? String(result.error ?? mapped.detail ?? '');
                    if (result.errorCode !== undefined) extra.errorCode = result.errorCode;
                    if (mapped.agentLimit) extra.agentLimit = true;
                  } else if (result?.stopReason !== undefined) {
                    extra.error = String(mapped.detail ?? result.stopReason);
                  }
                  recorder.finish(run.id, result?.stopReason, extra);
                  recorder.abandon(run.id);
                }
                // Only the summary goes through the finite ring. The job result
                // owns the final value (or failure text), even if it exceeds it.
                if (mapped.status !== 'completed') return { status: mapped.status, result: mapped.text };
                job.append(`${mapped.text}\n`);
                return { status: mapped.status, result: mapped.rendered };
              }).catch((error) => {
                unregister();
                try { offRemoved?.(); } catch {}
                offRemoved = undefined;
                mirror.stop(run.id);
                const raw = String(error?.message ?? error);
                if (exec.parent === undefined) recorder.finish(run.id, 'error', { error: raw });
                const detail = errorSummary(raw);
                const text = [workflowTitle(lang, input.meta.name), workflowFailedLine(lang), detail].filter(Boolean).join('\n');
                return { status: 'failed', result: text };
              });
              return {
                cancel: (reason) => {
                  try { run.cancel(reason ?? 'async workflow job killed'); } catch { /* already settled */ }
                },
                done,
                failure: () => undefined,
              };
            };
            return shared.delivery ? shared.delivery.producer(agent, job, start, true) : start();
          },
        });
      } catch (error) {
        if (error === engineError) {
          throw new Error(`${workflowScriptFailedLine(lang)} ${errorSummary(error?.message ?? error)}`);
        }
        throw launchFailure(ctx, agent, lang, error, 'workflow');
      }
      if (!(shared.commands instanceof Map)) shared.commands = new Map();
      shared.commands.set(jobId, input.script);
      const ledger = shared.delivery;

      const waitStarted = performance.now();
      let winner;
      try {
        winner = await waitForFirstJob({
          ctx, agent, jobId, timeoutMs: yieldMs, signal: exec.signal, lang,
        });
      } catch (error) {
        // The job continues in the background; surface the wait failure as-is.
        throw error;
      }
      const reason = winner?.reason ?? 'budget';
      background = reason !== 'settled';
      if (ledger) {
        const direct = ledger.firstReturn(agent, jobId, exec.callId, winner.view);
        if (direct?.status === 'failed') throw new Error(direct.text);
        if (direct) return direct;
      }
      if (reason === 'settled') {
        let read;
        try {
          read = ctx.jobs.read(jobId, owner);
        } catch (error) {
          let status = 'unknown';
          try {
            const view = await Promise.resolve(ctx.jobs.get(jobId, owner));
            if (view?.status) status = view.status;
          } catch {}
          return {
            status,
            job_id: jobId,
            read_failed: true,
            read_error: String(error?.message ?? error),
            text: [jobLine(lang, jobId, status), jobFetchFailedLine(lang), jobReadRetryLine(lang, jobId)].join('\n'),
          };
        }
        const live = configView.settings ?? configView;
        const limit = live.maxResultChars;
        const rendered = renderJobRead(lang, jobId, read, live, {
          includeStatus: true, includeSpill: true, showLimitLine: true,
          ...(typeof limit === 'number' ? { limit } : {}),
        });
        const text = appendEcho(rendered.text, 'workflow', input.script, live, lang, limit);
        const status = read?.job?.status ?? 'unknown';
        if (status === 'failed') {
          throw new Error(text);
        }
        return {
          status,
          job_id: jobId,
          text,
          ...(read?.job?.detail === undefined ? {} : { detail: read.job.detail }),
        };
      }
      const live = configView.settings ?? configView;
      const status = winner.view?.status === 'stopping' ? 'stopping' : 'running';
      const lines = status === 'stopping' ? [jobLine(lang, jobId, status)] : runningJobLines(lang, jobId, reason !== 'budget');
      const reasonLine = waitReturnReasonLine(lang, reason);
      if (reasonLine) lines.push(reasonLine);
      const text = ledger ? ledger.runningReturn(agent, jobId, exec.callId, lines, false)
        : appendEcho(lines.join('\n'), 'workflow', input.script, live, lang);
      return {
        status,
        job_id: jobId,
        reason,
        elapsed_ms: Math.round(performance.now() - waitStarted),
        note: text,
        text,
      };
    },
  });
  tool.rebuildText = (state) => {
    built = buildToolText('async_workflow', state ?? stateFrom(configView));
    tool.description = built.description;
    tool.parameters = parameterSchemaSpecToJsonSchema(built.parameters);
    return built;
  };
  tool.rebuildState = () => stateFrom(configView);
  return tool;
}
