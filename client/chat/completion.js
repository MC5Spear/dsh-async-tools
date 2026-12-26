export const completion = {
  kind: 'async-tools-result',
  target: 'chat',
  match(event) {
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return null
    const { source, id } = event.data
    return source.kind === 'dsh-async-tools' && (source.messageType === 'job-result' || source.reply)
      ? { id: String(id), role: 'start', exclusive: true }
      : null
  },
  start(_context, { event }) {
    const { source, content } = event.data
    if (source.reply) return { seq: event.seq, reply: source.reply }
    // The first line identifies the job to the model. The card has its own title.
    const text = content.find(block => block.type === 'text')?.text ?? ''
    const status = source.status === 'completed' && source.exitCode ? 'failed' : source.status
    return {
      seq: event.seq, label: source.label, status, durationMs: source.durationMs,
      ...(source.exitCode !== undefined && { exitCode: source.exitCode }),
      output: text.slice(text.indexOf('\n') + 1),
    }
  },
  update: context => context.state,
  buildViewNode({ key, id, state, start }) {
    if (!state) return null
    return {
      key, id, kind: completion.kind, target: 'chat', anchorSeq: state.seq,
      location: start?.location ?? { kind: 'unresolved' },
      groupTree: 'input', visibility: 'visible', data: state,
    }
  },
}
