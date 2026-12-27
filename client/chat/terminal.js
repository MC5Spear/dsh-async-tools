export function commandView(phase, block) {
  const command = block.args.text('command') ?? ''
  const description = block.args.text('description') || command.split('\n', 1)[0]
  const cwd = block.meta?.cwd ?? block.args.text('workdir')
  const card = { command, cwd }
  if (phase !== 'result') return { card: { ...card, running: true }, description }

  const text = block.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const status = block.meta?.status
  // DSH drops the job status on cancellation but keeps the appended handoff message.
  const cancelled = !status && (block.error?.code === 'ABORTED' || block.error?.code === 'interrupted')
  if (status === 'running' || status === 'stopping' || (cancelled && /\bjob_id:\s*\S+/.test(text))) {
    return { card: { ...card, background: true }, description, badge: 'background' }
  }
  if (cancelled) return { card, description, badge: 'waitEnded' }
  if (block.isError || status === 'failed' || status === 'killed') {
    return { card: { ...card, exitCode: null, output: text }, description, badge: status === 'killed' ? 'killed' : 'failed' }
  }
  const exit = /\n\[exit code: (-?\d+|null)\]$/.exec(text)
  const output = exit ? text.slice(0, exit.index) : text
  const exitCode = exit && exit[1] !== 'null' ? Number(exit[1]) : null
  return { card: { ...card, output, exitCode }, description, badge: exitCode === null ? 'failed' : 'exit' }
}
