import {
  DisclosureRow, IconApiOutlineRegular, InspectButton, Tag, TerminalBlock,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useChatText } from './CompletionCard.jsx'
import { commandView } from './terminal.js'

function terminalLabels(t) {
  return {
    commandLine: n => t('terminal.commandLine', { n }),
    signal: signal => t('terminal.signal', { signal }),
    exitCode: code => t('terminal.exitCode', { code }),
    expandAria: n => t('terminal.expandAria', { n }),
    expand: n => t('terminal.expandRest', { n }),
    noExitCode: t('terminal.noExitCode'), noOutput: t('terminal.noOutput'),
    running: t('terminal.running'), failed: t('terminal.failed'), done: t('terminal.done'),
    collapseAria: t('terminal.collapseAria'), collapse: t('collapse'),
    copy: t('copy'), copied: t('copied'),
  }
}

export function installRunRow(ctx) {
  function RunRow({ phase, block, cwd, home, t, useDisclosure, inspect }) {
    const text = useChatText(ctx)
    const { expanded, toggle } = useDisclosure()
    const { description, card, badge } = commandView(phase, block)
    const open = expanded && phase !== 'preparing'
    return <DisclosureRow title={text('chat.run')} icon={<IconApiOutlineRegular size={14} />}
      running={card.running} expandable={phase !== 'preparing'} expandOnRowClick keepContentWhenOpen
      open={open} onToggle={toggle} collapsedContent={<>
        {description && <span className="dsat-command-label">· {description}</span>}
        {badge && <Tag tone="neutral">{text('chat.' + badge, { code: card.exitCode })}</Tag>}
      </>}>
      {open && <div data-inspect-scope>
        <TerminalBlock {...card} cwd={card.cwd || cwd} home={home} className="dsat-terminal"
          background={card.background || badge === 'waitEnded'} labels={terminalLabels(t)} />
        {inspect && <InspectButton label={t('row.inspect')} onClick={inspect} />}
      </div>}
    </DisclosureRow>
  }
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'async_run', locale: 'conversation' }, RunRow,
  ))
}
