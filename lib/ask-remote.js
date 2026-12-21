import { createHash } from 'node:crypto'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

const namespace = 'async-tools-ask'
const resources = { session: submission => submission?.sessionId }
const sessionMethod = Remote({ resources })
const markers = { discover: Remote({ mode: 'stream' }), follow: Remote({ mode: 'stream', resources }),
  state: sessionMethod, receipt: sessionMethod, record: sessionMethod, answer: sessionMethod,
  ignore: sessionMethod, extend: sessionMethod, autoExtend: sessionMethod, pause: sessionMethod, resume: sessionMethod }
const deny = () => { throw new RemoteError('async-tools/ask-unavailable', 'ASK_UNAVAILABLE') }
const id = value => typeof value === 'string' && value.length > 0
const principalTag = key => createHash('sha256').update(key).digest('hex').slice(0, 16)

function identity(principal) {
  if (principal?.kind === 'owner') return 'owner'
  if (principal?.kind === 'share-viewer') {
    const actor = principal.actor
    const key = [principal.kind, principal.shareId, actor?.providerId, actor?.tenantId, actor?.subjectId]
    if (key.every(id)) return JSON.stringify(key)
  }
  return deny()
}

// Access services are scoped to the invocation receiver. In particular, allows()
// outside that scope may return true even for an unauthorised caller.
function authorize(receiver, method, input) {
  const ctx = receiver.ctx, invocation = ctx.invocation
  if (receiver.registry.closed || invocation?.request?.namespace !== namespace || invocation.request.method !== method ||
      invocation.signal?.aborted !== false || input?.action !== method) deny()
  const principal = invocation.peer?.principal, key = identity(principal)
  const access = ctx.get('remoteAccess')
  if (!access || typeof access.allows !== 'function') deny()
  const session = sessionId => {
    if (!id(sessionId) || access.allows({ kind: 'session', id: sessionId }) !== true) return false
    if (key === 'owner') return true
    const grants = access.snapshotFor(principal)?.grants
    const actions = grants?.find(g => g.resource.kind === 'session' && g.resource.id === sessionId)?.actions
    return Array.isArray(actions) && actions.includes(`${namespace}/state`) &&
      actions.includes(method === 'discover' ? 'session/list' : 'session/state') &&
      (method !== 'record' || actions.includes('session/events')) &&
      (method !== 'autoExtend' || actions.includes(`${namespace}/answer`)) &&
      // Pause and resume time the wait like a manual extension; they share its
      // grant name rather than introducing one of their own (11.2).
      ((method !== 'pause' && method !== 'resume') || actions.includes(`${namespace}/extend`))
  }
  if (method === 'discover') {
    if (input.sessionId !== undefined || access.allows({ kind: 'global' }) !== true) deny()
  } else if (!session(input.sessionId)) deny()
  return { key, access, session, signal: invocation.signal }
}

function operation(receiver, method, submission) {
  const { key } = authorize(receiver, method, submission)
  return receiver.registry.operate(key, submission)
}

async function* frames(receiver, method, input, signal) {
  const { registry } = receiver
  const auth = authorize(receiver, method, input)
  const controller = new AbortController()
  const lifetime = AbortSignal.any([signal, auth.signal, controller.signal, registry.lifetime.signal])
  const changes = auth.access.follow(lifetime)[Symbol.asyncIterator]()
  let wake = Promise.withResolvers(), previous
  const notify = id => { if (method === 'discover' || id === input.sessionId) wake.resolve() }
  const stop = () => controller.abort()
  const interrupt = () => wake.resolve()
  registry.listeners.add(notify)
  lifetime.addEventListener('abort', interrupt, { once: true })
  try {
    const first = await changes.next()
    if (first.done || first.value?.type !== 'baseline') deny()
    void changes.next().then(stop, stop)
    while (!lifetime.aborted) {
      const current = authorize(receiver, method, input)
      if (current.key !== auth.key) deny()
      const frame = method === 'discover' ? registry.discover(current.session)
        : { ...registry.state(input.sessionId), principal: principalTag(current.key) }
      const version = method === 'discover' ? JSON.stringify(frame.sessions) : frame.revision
      if (version !== previous && !lifetime.aborted) {
        previous = version
        yield frame
      }
      await wake.promise
      wake = Promise.withResolvers()
    }
  } finally {
    registry.listeners.delete(notify)
    lifetime.removeEventListener('abort', interrupt)
    stop()
    await changes.return?.()
  }
}

export class AskTakeoverService extends TypertRemoteService {
  constructor(ctx, registry) {
    super(ctx, 'asyncToolsAsk', { namespace })
    this.registry = registry
    for (const [name, apply] of Object.entries(markers)) apply(this[name], {
      name, private: false, static: false, addInitializer: fn => fn.call(this),
    })
  }
  async *discover(submission, signal) { yield* frames(this, 'discover', submission, signal) }
  async *follow(submission, signal) { yield* frames(this, 'follow', submission, signal) }
  async state(submission) {
    const { key } = authorize(this, 'state', submission)
    return { ...this.registry.state(submission.sessionId), principal: principalTag(key) }
  }
  async receipt(submission) { return operation(this, 'receipt', submission) }
  async answer(submission) { return operation(this, 'answer', submission) }
  async ignore(submission) { return operation(this, 'ignore', submission) }
  async extend(submission) { return operation(this, 'extend', submission) }
  async autoExtend(submission) { return operation(this, 'autoExtend', submission) }
  async pause(submission) { return operation(this, 'pause', submission) }
  async resume(submission) { return operation(this, 'resume', submission) }
  async record(submission) {
    const { key, signal } = authorize(this, 'record', submission)
    const { sessionId, seqs } = submission
    if (!Array.isArray(seqs) || seqs.some(seq => !Number.isSafeInteger(seq) || seq < 0)) deny()
    const records = await this.registry.records?.read(sessionId, [...new Set(seqs)], AbortSignal.any([signal, this.registry.lifetime.signal]))
    if (authorize(this, 'record', submission).key !== key || submission.sessionId !== sessionId) deny()
    return records ?? []
  }
}
