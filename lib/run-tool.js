import { resolve } from 'node:path'
import {
  ESCALATION_SCHEMA_FIELDS, WIDER_MODES, approveEscalation,
  sandboxDenialMarker, validateEscalationArgs,
} from '@deepseek-ai/dsh-sandbox'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import { defineTool, TOOL_ABORTED, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { readResult } from './delivery.js'
import { t } from './i18n.js'
import { isUserInput } from './wait.js'

async function commandPolicy(ctx, args, exec, lang) {
  const requestedMode = args.sandbox_permissions ?? undefined
  const justification = args.justification ?? undefined
  if (ctx.shell.sandboxMode === undefined) {
    if (requestedMode || justification) throw new ToolArgsError([t(lang, 'run.noSandbox')])
    return
  }
  const current = ctx.get('sandboxPolicy')?.resolve({ session: exec.agent.session, parent: exec.parent?.token })
  if (!current) throw new ToolContextUnavailableError(t(lang, 'run.noPolicy'))
  if (!requestedMode || requestedMode === current.mode || WIDER_MODES[requestedMode]?.includes(current.mode)) {
    return current
  }
  validateEscalationArgs(requestedMode, justification)
  const mode = await approveEscalation(
    { requestedMode, justification, effectiveMode: current.mode, subject: 'command' },
    { approver: ctx.get('approval'), agent: exec.agent, callId: exec.callId, signal: exec.signal, toolName: 'async_run' },
  )
  return { ...current, mode }
}

function startCommand(ctx, spec, label, exec, lang) {
  // 作业独占进程的取消信号。回合取消只能结束下方的等待。
  const lifetime = new AbortController()
  let proc
  let failure
  const output = ['stdout', 'stderr'].map(channel => ({
    channel,
    read: offset => proc?.observed[channel].readFrom(offset) ?? { text: '', nextOffset: offset, lossy: false },
  }))
  async function run() {
    try {
      proc = await ctx.shell.execute({ ...spec, signal: lifetime.signal })
      if (lifetime.signal.aborted) proc.kill()
      await proc.done
      if (proc.status === 'killed') return { status: 'killed', detail: proc.signal ?? 'killed' }
      if (proc.sandbox?.runnerFailed) return { status: 'failed', detail: t(lang, 'run.runnerFailed') }
      const detail = proc.sandbox?.denied ? sandboxDenialMarker(proc.sandbox.mode) : `exit code: ${proc.exitCode}`
      return { status: 'completed', exitCode: proc.exitCode, detail }
    } catch (error) {
      if (lifetime.signal.aborted) return { status: 'killed', detail: String(error) }
      failure = { error }
      return { status: 'failed', detail: String(error) }
    }
  }
  const id = ctx.jobs.start({
    kind: 'async-command', owner: exec.agent.id, label, attached: true, output,
    toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
    run: () => ({
      done: run(),
      cancel(reason) {
        lifetime.abort(reason)
        proc?.kill()
      },
    }),
  })
  return { id, failure: () => failure }
}

async function waitForCommand(ctx, id, ms, exec) {
  const { agent } = exec
  const steer = new AbortController()
  const signal = AbortSignal.any([exec.signal, steer.signal])
  const check = () => {
    if (agent.inbox.nextStep.some(isUserInput)) steer.abort()
  }
  const off = ctx.on('agent/inbox/inserted', event => {
    if (event.agent === agent) check()
  })
  try {
    check()
    return await ctx.jobs.wait(id, ms, agent.id, signal)
  } catch (error) {
    if (!signal.aborted) throw error
    return ctx.jobs.get(id, agent.id)
  } finally {
    off()
  }
}

export function registerRun(ctx, getConfig) {
  const detached = new WeakMap()
  const copy = key => t(getConfig().agentLang, 'run.' + key, { shell: ctx.shell.program?.dialect ?? 'shell' })
  const escalation = ctx.shell.sandboxMode === undefined ? undefined : ESCALATION_SCHEMA_FIELDS.command
  const tool = defineTool({
    name: 'async_run',
    description: copy('description'),
    parameters: {
      description: { type: 'string', required: true, description: copy('label') },
      command: { type: 'string', required: true, description: copy('command') },
      workdir: { type: 'string', description: copy('workdir') },
      yield_ms: { type: 'number', description: copy('yield') },
      ...escalation && {
        sandbox_permissions: { oneOf: [escalation.sandbox_permissions, { type: 'null' }, { type: 'string', const: 'read-only' }] },
        justification: { oneOf: [escalation.justification, { type: 'null' }] },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          status: { type: 'string', required: true },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          job_id: { type: 'string' },
        },
      },
      render: (_, value) => [{ type: 'text', text: value.text }],
      presentationMeta: (_, value) => ({
        status: value.status,
        ...(value.exitCode !== undefined && { exitCode: value.exitCode }),
      }),
    },
    async execute(args, exec) {
      if (!exec.agent) throw new ToolContextUnavailableError(copy('noAgent'))
      if (!args.command.trim() || !args.description.trim()) throw new ToolArgsError([copy('invalid')])
      const config = getConfig()
      const policy = await commandPolicy(ctx, args, exec, config.agentLang)
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const spec = ctx.shell.resolve({
        command: args.command, workdir: args.workdir ? resolve(cwd, args.workdir) : cwd,
        dshEnv: ctx.shellEnv.collect(exec), sandboxPolicy: policy, onExpiry: 'none',
      })
      exec.signal.throwIfAborted()
      const ms = Math.max(1000, Math.min(args.yield_ms ?? config.defaultYieldSec * 1000, config.maxWaitSec * 1000))
      const started = startCommand(ctx, spec, args.description.trim(), exec, config.agentLang)
      const job = await waitForCommand(ctx, started.id, ms, exec)
      if (job.status === 'running' || job.status === 'stopping') {
        ctx.jobs.detach(started.id, exec.agent.id)
        const text = t(config.agentLang, 'run.detached', { id: started.id })
        detached.set(exec, text)
        return { status: job.status, job_id: started.id, text }
      }
      try {
        if (job.status === 'failed') {
          const cause = started.failure()
          if (cause) throw cause.error instanceof Error ? cause.error : new Error(String(cause.error))
          throw new Error(await readResult(ctx, job, config))
        }
        return {
          status: job.status,
          ...(job.exitCode !== undefined && { exitCode: job.exitCode }),
          text: await readResult(ctx, job, config),
        }
      } finally {
        ctx.jobs.remove(started.id, exec.agent.id)
      }
    },
    finalizeContent(exec, result) {
      // 宿主会把已取消回合的返回值换成中止提示，保留后台作业编号供下次查询。
      const text = detached.get(exec)
      if (text && result.error?.info?.code === TOOL_ABORTED) return [...result.content, { type: 'text', text }]
    },
    presentCall: args => ({
      card: 'terminal', title: args.command, description: args.description,
      ...args.workdir && { cwd: args.workdir },
    }),
    presentResult(_, result) {
      const block = result.content[0]
      if (result.isError || (result.meta && result.meta.status !== 'completed')) return { card: 'generic' }
      if (block?.type !== 'text') return
      const { body, ...exit } = parseExitStatus(block.text)
      return { card: 'terminal', output: body, ...exit }
    },
  })
  // 对模型保留宿主标准的升权参数，执行与回放也接受模型填入的 null。
  const parameters = { ...tool.parameters, properties: { ...tool.parameters.properties, ...escalation } }
  return ctx.tools.register({ ...tool, parameters })
}
