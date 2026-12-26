export function commandView(phase, block) {
  const command = block.args.text('command') ?? ''
  const description = block.args.text('description') || command.split('\n', 1)[0]
  const cwd = block.meta?.cwd ?? block.args.text('workdir')
  const card = { command, cwd }
  if (phase !== 'result') return { card: { ...card, running: true }, description }

  const text = block.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
  const status = block.meta?.status
  if (status === 'running' || status === 'stopping') {
    return { card: { ...card, background: true }, description, badge: 'background' }
  }
  const stopped = status === 'killed' || block.error?.code === 'interrupted'
  if (block.isError || status === 'failed' || stopped) {
    return { card: { ...card, exitCode: null, output: text }, description, badge: stopped ? 'killed' : 'failed' }
  }
  const exit = /\n\[exit code: (-?\d+|null)\]$/.exec(text)
  const output = exit ? text.slice(0, exit.index) : text
  const exitCode = exit && exit[1] !== 'null' ? Number(exit[1]) : null
  return { card: { ...card, output, exitCode }, description, badge: exitCode === null ? 'failed' : 'exit' }
}
